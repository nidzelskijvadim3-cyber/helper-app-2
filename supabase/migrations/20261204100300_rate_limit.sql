-- 20261204100300_rate_limit.sql
-- Этап 2. Только добавления. Откат: supabase/rollback/20261204100300_rate_limit_down.sql
--
-- Лимит запросов к ИИ и iCal: rate_limit_hit(bucket) -> boolean (true — запрос разрешён и засчитан).
--
-- R-1 (повторный аудит): лимиты задаются в БД, а не аргументами. Вызывающий выбирает только bucket.
-- Почему так, а не «только service_role + p_user»:
--   * маршруты /api/chat и /api/ics уже проверяют JWT пользователя и могут звать RPC от его имени —
--     секретный ключ не попадает в горячий путь (tech spec §4: секретный ключ только у M9, M10);
--   * прямой вызов RPC пользователем расходует только его собственную долю: она та же, что он
--     израсходовал бы, просто отправляя запросы в маршрут. Нового рычага прямой вызов не даёт.
-- Доля на пользователя проверяется ДО глобального лимита: глобальный счётчик растёт только для
-- запросов в пределах личного лимита, поэтому один пользователь занимает не больше своей доли
-- (ai: 60 из 300 в час = 20%, ics: 30 из 150 в час = 20%). Выключить сервис для всех можно только
-- 5+ аккаунтами — это вопрос регистрации (R-3, решение CEO: Turnstile).
-- Окно фиксированное, 1 час. Устаревшие окна пользователя удаляются при каждом вызове (S-3).
-- SECURITY DEFINER: таблицы счётчиков закрыты для клиентских ролей. user_id — только из auth.uid().

begin;

create table if not exists app_private.rate_limits (
  bucket       text primary key check (bucket ~ '^[a-z_]{1,32}$'),
  window_s     int  not null check (window_s between 60 and 86400),
  per_user_max int  not null check (per_user_max > 0),
  global_max   int  not null check (global_max > 0),
  constraint rate_limits_share check (per_user_max <= global_max)
);
comment on table app_private.rate_limits is
  'Лимиты rate_limit_hit по bucket. Меняются только миграцией. Доля пользователя = per_user_max / global_max.';

insert into app_private.rate_limits (bucket, window_s, per_user_max, global_max) values
  ('ai',  3600, 60, 300),
  ('ics', 3600, 30, 150)
on conflict (bucket) do update
  set window_s = excluded.window_s, per_user_max = excluded.per_user_max, global_max = excluded.global_max;

create table if not exists public.rate_counters (
  user_id      uuid        not null references auth.users (id) on delete cascade,
  bucket       text        not null check (bucket in ('ai', 'ics')),
  window_start timestamptz not null,
  hits         int         not null default 0 check (hits >= 0),
  constraint rate_counters_pkey primary key (user_id, bucket)
);
comment on table public.rate_counters is
  'Счётчики rate_limit_hit на пользователя. Доступ только через функцию (security definer); RLS без политик.';

alter table public.rate_counters enable row level security;
revoke all on table public.rate_counters from public, anon, authenticated;
grant all on table public.rate_counters to service_role;

create table if not exists app_private.rate_global (
  bucket       text        primary key references app_private.rate_limits (bucket),
  window_start timestamptz not null,
  hits         int         not null default 0 check (hits >= 0)
);

drop function if exists public.rate_limit_hit(text, int, int);

create or replace function public.rate_limit_hit(bucket text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  uid  uuid := auth.uid();
  lim  app_private.rate_limits%rowtype;
  h    int;
  gh   int;
  ws   timestamptz;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  -- F-2: is_anonymous не проверяется, потому что анонимный вход в Supabase Auth выключен (решение CEO D-3,
  -- tech spec §7.1). Если его когда-нибудь включат, здесь нужен отказ для auth.jwt()->>'is_anonymous' = true
  -- (иначе анонимные аккаунты без email обходят R-3 дешевле), как в claim_legacy_partition.
  select * into lim from app_private.rate_limits l where l.bucket = rate_limit_hit.bucket;
  if not found then
    raise exception 'bad_request' using errcode = '22023';
  end if;
  ws := to_timestamp(floor(extract(epoch from now()) / lim.window_s) * lim.window_s);

  -- уборка: окна этого пользователя, которые уже закончились
  delete from public.rate_counters c where c.user_id = uid and c.window_start < ws;

  insert into public.rate_counters as c (user_id, bucket, window_start, hits)
  values (uid, lim.bucket, ws, 1)
  on conflict (user_id, bucket) do update
    set hits = least(c.hits + 1, 1000000)
  returning c.hits into h;

  -- сначала доля пользователя: сверх неё глобальный счётчик не трогаем
  if h > lim.per_user_max then
    return false;
  end if;

  insert into app_private.rate_global as g (bucket, window_start, hits)
  values (lim.bucket, ws, 1)
  on conflict (bucket) do update
    set hits = case when g.window_start < ws then 1 else least(g.hits + 1, 1000000) end,
        window_start = ws
  returning g.hits into gh;

  return gh <= lim.global_max;
end;
$$;

comment on function public.rate_limit_hit(text) is
  'Засчитывает запрос к bucket (ai | ics) для auth.uid(). Лимиты — app_private.rate_limits. true — разрешено, false — исчерпан личный или общий лимит.';

revoke all on function public.rate_limit_hit(text) from public, anon;
grant execute on function public.rate_limit_hit(text) to authenticated, service_role;

commit;
