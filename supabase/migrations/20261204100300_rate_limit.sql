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
-- S-3: bucket и window_s — только из фиксированных списков (не больше 2 × 3 = 6 строк на пользователя),
-- устаревшие окна пользователя удаляются при каждом вызове.
-- D-7 (открытая регистрация): кроме лимита на пользователя есть глобальный лимит на bucket за
-- календарный час (ai — 300, ics — 300), его не обойти регистрацией новых email. Глобальный счётчик
-- растёт только для запросов, прошедших лимит пользователя, поэтому один пользователь не выжжет его сам.

begin;

create table if not exists public.rate_counters (
  user_id      uuid        not null references auth.users (id) on delete cascade,
  bucket       text        not null check (bucket in ('ai', 'ics')),
  window_s     int         not null check (window_s in (60, 3600, 86400)),
  window_start timestamptz not null,
  hits         int         not null default 0 check (hits >= 0),
  constraint rate_counters_pkey primary key (user_id, bucket, window_s)
);
comment on table public.rate_counters is
  'Счётчики rate_limit_hit. Доступ только через функцию (security definer); RLS без политик.';

alter table public.rate_counters enable row level security;
revoke all on table public.rate_counters from public, anon, authenticated;
grant all on table public.rate_counters to service_role;

create table if not exists app_private.rate_global (
  bucket       text        primary key check (bucket in ('ai', 'ics')),
  window_start timestamptz not null,
  hits         int         not null default 0 check (hits >= 0)
);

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
  gh   int;
  gmax constant int := 300;
  hr   timestamptz := date_trunc('hour', now());
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if bucket is null or bucket not in ('ai', 'ics')
     or max is null or max < 1 or max > 100000
     or window_s is null or window_s not in (60, 3600, 86400) then
    raise exception 'bad_request' using errcode = '22023';
  end if;

  -- уборка: окна этого пользователя, которые уже закончились
  delete from public.rate_counters c
   where c.user_id = uid and c.window_start <= now() - make_interval(secs => c.window_s);

  insert into public.rate_counters as c (user_id, bucket, window_s, window_start, hits)
  values (uid, rate_limit_hit.bucket, rate_limit_hit.window_s, now(), 1)
  on conflict (user_id, bucket, window_s) do update
    set hits = least(c.hits + 1, 1000000)
  returning c.hits into h;

  if h > max then
    return false;
  end if;

  insert into app_private.rate_global as g (bucket, window_start, hits)
  values (rate_limit_hit.bucket, hr, 1)
  on conflict (bucket) do update
    set window_start = hr,
        hits = case when g.window_start < hr then 1 else least(g.hits + 1, 1000000) end
  returning g.hits into gh;

  return gh <= gmax;
end;
$$;

comment on function public.rate_limit_hit(text, int, int) is
  'Засчитывает попадание в счётчик (auth.uid(), bucket in (ai, ics), window_s in (60, 3600, 86400)). true — в пределах max, false — лимит исчерпан.';

revoke all on function public.rate_limit_hit(text, int, int) from public, anon;
grant execute on function public.rate_limit_hit(text, int, int) to authenticated, service_role;

commit;
