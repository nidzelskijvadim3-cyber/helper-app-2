-- 20261204100300_rate_limit.sql
-- Этап 2. Только добавления. Откат: supabase/rollback/20261204100300_rate_limit_down.sql
--
-- Лимит запросов на пользователя (tech spec §6.2, ADR-0007): rate_limit_hit(bucket, max, window_s).
-- Фиксированное окно. Возвращает true, если запрос укладывается в лимит (попадание засчитано),
-- и false, если лимит исчерпан. Числа лимитов задаёт вызывающий код (маршрут Vercel), не клиент.
--
-- SECURITY DEFINER: таблица счётчиков закрыта для authenticated полностью (иначе пользователь
-- мог бы обнулить свой счётчик через REST). user_id — только из auth.uid().
-- Ключ счётчика включает window_s: вызов с другим окном попадает в другой счётчик и не может
-- сбросить окно, которым пользуется сервер.

begin;

create table if not exists public.rate_counters (
  user_id      uuid        not null references auth.users (id) on delete cascade,
  bucket       text        not null check (bucket ~ '^[a-z_]{1,32}$'),
  window_s     int         not null check (window_s between 1 and 86400),
  window_start timestamptz not null,
  hits         int         not null default 0 check (hits >= 0),
  constraint rate_counters_pkey primary key (user_id, bucket, window_s)
);
comment on table public.rate_counters is
  'Счётчики rate_limit_hit. Доступ только через функцию (security definer); RLS без политик.';

alter table public.rate_counters enable row level security;
revoke all on table public.rate_counters from public, anon, authenticated;
grant all on table public.rate_counters to service_role;

create or replace function public.rate_limit_hit(bucket text, max int, window_s int)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  uid  uuid := auth.uid();
  h    int;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if bucket is null or bucket !~ '^[a-z_]{1,32}$'
     or max is null or max < 1 or max > 100000
     or window_s is null or window_s < 1 or window_s > 86400 then
    raise exception 'bad_request' using errcode = '22023';
  end if;

  insert into public.rate_counters as c (user_id, bucket, window_s, window_start, hits)
  values (uid, rate_limit_hit.bucket, rate_limit_hit.window_s, now(), 1)
  on conflict (user_id, bucket, window_s) do update
    set window_start = case when c.window_start <= now() - make_interval(secs => c.window_s)
                            then now() else c.window_start end,
        hits         = case when c.window_start <= now() - make_interval(secs => c.window_s)
                            then 1 else least(c.hits + 1, 1000000) end
  returning c.hits into h;

  return h <= max;
end;
$$;

comment on function public.rate_limit_hit(text, int, int) is
  'Засчитывает попадание в счётчик (auth.uid(), bucket, window_s). true — в пределах max, false — лимит исчерпан.';

revoke all on function public.rate_limit_hit(text, int, int) from public, anon;
grant execute on function public.rate_limit_hit(text, int, int) to authenticated, service_role;

commit;
