-- 20261204100600_push_reminders.sql
-- Этап 2. Только добавления. Откат: supabase/rollback/20261204100600_push_reminders_down.sql
--
-- Напоминания (ADR-0005): push_subscriptions, reminders, RPC reminders_replace и claim_due_reminders.
-- pg_cron / pg_net и сами задачи планировщика — отдельная миграция этапа 7 (supabase/pending/).
--
-- Права:
--   push_subscriptions — клиент сам добавляет, читает, меняет (ключи, подпись) и удаляет свои строки.
--     Служебные поля fail_count, last_success_at клиенту не доступны (привилегии по колонкам).
--   reminders — клиент читает и удаляет свои строки; пишет только через reminders_replace.
--     status, attempts, sent_at — серверные поля, их меняет только диспетчер (service_role).
--   reminders_replace — SECURITY DEFINER (отличие от общего правила «invoker» в tech spec §7.2):
--     функция пишет строки, на которые у authenticated нет INSERT/UPDATE, чтобы клиент не мог
--     прямым REST-запросом выставить status = 'sent', обойти лимит 300 или проверку url.
--     user_id берётся только из auth.uid(), search_path = ''.
--   claim_due_reminders — SECURITY INVOKER, EXECUTE только у service_role (у роли есть BYPASSRLS;
--     definer не нужен, лишние права не выдаём).
--
-- Исправления по аудиту security-2026-12-04 и решению CEO D-7 (открытая регистрация):
--   S-2: endpoint — только https-адреса известных push-сервисов (хосты и источники — database/schema.md §3);
--        не больше 5 подписок на пользователя.
--   S-6: уникальность (user_id, endpoint) вместо глобальной: чужой endpoint нельзя «занять», и ошибка
--        23505 больше не подтверждает, что endpoint зарегистрирован у кого-то ещё.
--   S-7: окно reminders_replace привязано к now() (from >= now − 5 мин, to <= now + 15 дней);
--        клиент удаляет только pending — отправленную строку не пересоздать до очистки (24 ч).
--   S-10, R-6: в url запрещены сегменты . и .., обратный слэш, управляющие символы и %2e, %2f, %5c.
--   D-7: не больше 300 активных напоминаний на пользователя (14 дней × ~6 пар × 2 смещения ≈ 170 + задачи).

begin;

create table if not exists public.push_subscriptions (
  id              uuid        primary key default gen_random_uuid(),
  user_id         uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint        text        not null check (
                    char_length(endpoint) <= 1024
                    and endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/[^\s]+$'
                  ),
  p256dh          text        not null check (p256dh ~ '^[A-Za-z0-9_-]{80,96}=*$'),
  auth            text        not null check (auth ~ '^[A-Za-z0-9_-]{16,32}=*$'),
  device_label    text        not null default '' check (char_length(device_label) <= 40),
  created_at      timestamptz not null default now(),
  last_success_at timestamptz,
  fail_count      int         not null default 0 check (fail_count >= 0),
  constraint push_subscriptions_user_endpoint_key unique (user_id, endpoint)
);
comment on table public.push_subscriptions is
  'Web Push подписки (ADR-0005). Одна строка на устройство. Удаляется при выходе, отписке и ответе 404/410 push-сервиса.';

-- выборку подписок по user_id (диспетчер, FK-каскад) обслуживает префикс unique (user_id, endpoint)

-- не больше 5 подписок на пользователя (2–3 устройства по tech spec + запас)
create or replace function app_private.push_subscriptions_cap()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('push_subs:' || new.user_id::text, 0));
  -- F-1: BEFORE INSERT срабатывает и для upsert существующей пары (user_id, endpoint), которая уйдёт
  -- в ON CONFLICT DO UPDATE. Переподписка своего устройства новой строки не создаёт — лимит не считаем.
  if exists (select 1 from public.push_subscriptions s where s.user_id = new.user_id and s.endpoint = new.endpoint) then
    return new;
  end if;
  if (select count(*) from public.push_subscriptions s where s.user_id = new.user_id) >= 5 then
    raise exception 'too_many_subscriptions' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function app_private.push_subscriptions_cap() from public;

drop trigger if exists push_subscriptions_cap on public.push_subscriptions;
create trigger push_subscriptions_cap
  before insert on public.push_subscriptions
  for each row execute function app_private.push_subscriptions_cap();

alter table public.push_subscriptions enable row level security;

drop policy if exists push_subscriptions_select_own on public.push_subscriptions;
create policy push_subscriptions_select_own on public.push_subscriptions
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists push_subscriptions_insert_own on public.push_subscriptions;
create policy push_subscriptions_insert_own on public.push_subscriptions
  for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists push_subscriptions_update_own on public.push_subscriptions;
create policy push_subscriptions_update_own on public.push_subscriptions
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
drop policy if exists push_subscriptions_delete_own on public.push_subscriptions;
create policy push_subscriptions_delete_own on public.push_subscriptions
  for delete to authenticated using (user_id = (select auth.uid()));

revoke all on table public.push_subscriptions from public, anon, authenticated;
grant select, delete on table public.push_subscriptions to authenticated;
-- INSERT только через push_subscribe (R-4); UPDATE — подпись устройства и ключи своей подписки
grant update (p256dh, auth, device_label) on table public.push_subscriptions to authenticated;
grant all on table public.push_subscriptions to service_role;

-- R-4 (повторный аудит): одно устройство — один владелец подписки. Endpoint выдаёт push-сервис
-- конкретной регистрации service worker; кто сейчас подписывается с этого устройства, тот и владелец.
-- Функция удаляет строки с тем же endpoint у других пользователей и upsert'ит свою. Ответ одинаковый
-- (id своей строки), был ли endpoint у кого-то ещё, — существование чужой подписки не раскрывается.
-- Остаточный риск: зная чужой endpoint, можно вытеснить чужую подписку (DoS напоминаний одного
-- устройства до следующего запуска приложения, которое переподпишется) — принят как low в аудите.
-- SECURITY DEFINER: удалять чужие строки клиент не может; user_id — только auth.uid().
create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_device_label text default '')
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  sid uuid;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  delete from public.push_subscriptions s where s.endpoint = p_endpoint and s.user_id <> uid;

  insert into public.push_subscriptions as s (user_id, endpoint, p256dh, auth, device_label)
  values (uid, p_endpoint, p_p256dh, p_auth, coalesce(p_device_label, ''))
  on conflict (user_id, endpoint) do update
    set p256dh = excluded.p256dh, auth = excluded.auth, device_label = excluded.device_label,
        fail_count = 0
  returning s.id into sid;

  return sid;
end;
$$;
comment on function public.push_subscribe(text, text, text, text) is
  'Подписка текущего устройства (R-4): тот же endpoint у других пользователей удаляется, своя строка upsert. Ответ — id своей строки.';
revoke all on function public.push_subscribe(text, text, text, text) from public, anon;
grant execute on function public.push_subscribe(text, text, text, text) to authenticated;

create table if not exists public.reminders (
  id         uuid        primary key default gen_random_uuid(),
  user_id    uuid        not null references auth.users (id) on delete cascade,
  key        text        not null check (key ~ '^[0-9a-f]{64}$'),
  fire_at    timestamptz not null,
  event_at   timestamptz not null,
  title      text        not null default '' check (char_length(title) <= 80),
  body       text        not null default '' check (char_length(body) <= 120),
  url        text        not null check (
               (url ~ '^/[^/\\\s][^\s]*$' or url = '/')
               and url !~ '(^|/)\.\.?(/|\?|#|$)'
               and url !~ '[[:cntrl:]\\]'
               and url !~* '%(2e|2f|5c)'
               and char_length(url) <= 200
             ),
  status     text        not null default 'pending'
                         check (status in ('pending', 'sending', 'sent', 'expired', 'failed')),
  attempts   smallint    not null default 0 check (attempts between 0 and 10),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at    timestamptz,
  constraint reminders_fire_before_event check (fire_at <= event_at),
  constraint reminders_user_key unique (user_id, key)
);
comment on table public.reminders is
  'Задания напоминаний на 14 дней вперёд (ADR-0005). Считает клиент, пишет reminders_replace, отправляет /api/push/dispatch.';

-- диспетчер: where status = 'pending' and fire_at <= now() order by fire_at;
-- зависшие: status = 'sending' and updated_at < ...; очистка: status in (sent, expired, failed)
create index if not exists reminders_status_fire_idx on public.reminders (status, fire_at);

alter table public.reminders enable row level security;

drop policy if exists reminders_select_own on public.reminders;
create policy reminders_select_own on public.reminders
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists reminders_delete_own on public.reminders;
create policy reminders_delete_own on public.reminders
  for delete to authenticated using (user_id = (select auth.uid()) and status = 'pending');

revoke all on table public.reminders from public, anon, authenticated;
grant select, delete on table public.reminders to authenticated;
grant all on table public.reminders to service_role;

-- reminders_replace(window_from, window_to, jobs): в окне [window_from, window_to) удаляет
-- неотправленные (pending) задания с ключами не из jobs, остальные upsert'ит. Уже отправленные
-- и просроченные строки не воскрешаются. Ответ {upserted, deleted}.
-- Исключения (откат всей пачки): not_authenticated, bad_request, too_many, bad_url.
create or replace function public.reminders_replace(window_from timestamptz, window_to timestamptz, jobs jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set statement_timeout = '10s'
as $$
declare
  uid       uuid := auth.uid();
  job       jsonb;
  j_key     text;
  j_fire    timestamptz;
  j_event   timestamptz;
  j_title   text;
  j_body    text;
  j_url     text;
  keys      text[] := '{}';
  n         int;
  upserted  int := 0;
  deleted   int := 0;
  active    int;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if window_from is null or window_to is null or window_to <= window_from
     or window_from < now() - interval '5 minutes'
     or window_to > now() + interval '15 days' then
    raise exception 'bad_request' using errcode = '22023', detail = 'window must be within [now - 5 min, now + 15 days]';
  end if;
  if jobs is null or jsonb_typeof(jobs) <> 'array' then
    raise exception 'bad_request' using errcode = '22023', detail = 'jobs must be a JSON array';
  end if;
  if jsonb_array_length(jobs) > 300 then
    raise exception 'too_many' using errcode = '22023', detail = 'max 300 jobs';
  end if;

  for job in select value from jsonb_array_elements(jobs)
  loop
    j_key   := job ->> 'key';
    j_title := coalesce(job ->> 'title', '');
    j_body  := coalesce(job ->> 'body', '');
    j_url   := job ->> 'url';
    begin
      j_fire  := (job ->> 'fire_at')::timestamptz;
      j_event := (job ->> 'event_at')::timestamptz;
    exception when others then
      raise exception 'bad_request' using errcode = '22023', detail = 'fire_at/event_at must be ISO timestamps';
    end;

    if j_key is null or j_key !~ '^[0-9a-f]{64}$'
       or j_fire is null or j_event is null or j_fire > j_event
       or j_fire < window_from or j_fire >= window_to
       or char_length(j_title) > 80 or char_length(j_body) > 120 then
      raise exception 'bad_request' using errcode = '22023', detail = 'bad job ' || coalesce(j_key, '');
    end if;
    if j_url is null or char_length(j_url) > 200
       or not (j_url ~ '^/[^/\\\s][^\s]*$' or j_url = '/')
       or j_url ~ '(^|/)\.\.?(/|\?|#|$)'
       or j_url ~ '[[:cntrl:]\\]'
       or j_url ~* '%(2e|2f|5c)' then
      raise exception 'bad_url' using errcode = '22023', detail = 'url must be a same-origin path';
    end if;

    keys := keys || j_key;

    insert into public.reminders as r (user_id, key, fire_at, event_at, title, body, url)
    values (uid, j_key, j_fire, j_event, j_title, j_body, j_url)
    on conflict (user_id, key) do update
      set fire_at = excluded.fire_at, event_at = excluded.event_at,
          title = excluded.title, body = excluded.body, url = excluded.url,
          updated_at = now()
      where r.status = 'pending';
    get diagnostics n = row_count;
    upserted := upserted + n;
  end loop;

  delete from public.reminders r
   where r.user_id = uid
     and r.status = 'pending'
     and r.fire_at >= window_from and r.fire_at < window_to
     and not (r.key = any (keys));
  get diagnostics deleted = row_count;

  select count(*) into active from public.reminders r
   where r.user_id = uid and r.status in ('pending', 'sending');
  if active > 300 then
    raise exception 'too_many' using errcode = '22023', detail = 'max 300 active reminders per user';
  end if;

  return jsonb_build_object('upserted', upserted, 'deleted', deleted);
end;
$$;

comment on function public.reminders_replace(timestamptz, timestamptz, jsonb) is
  'Замена заданий напоминаний текущего пользователя в окне (ADR-0005 п. 3). security definer: клиент не имеет INSERT/UPDATE на reminders.';

revoke all on function public.reminders_replace(timestamptz, timestamptz, jsonb) from public, anon;
grant execute on function public.reminders_replace(timestamptz, timestamptz, jsonb) to authenticated;

-- claim_due_reminders(lim): только диспетчер (/api/push/dispatch, секретный ключ).
--   1) pending/sending с event_at <= now() -> expired (после начала события не шлём);
--   2) sending дольше 5 мин -> pending (attempts < 3) или failed;
--   3) до lim строк pending с fire_at <= now() -> sending, attempts + 1 (FOR UPDATE SKIP LOCKED).
-- Возвращает jsonb-массив заданий с подписками пользователя.
create or replace function public.claim_due_reminders(lim int default 200)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  cap    int := least(greatest(coalesce(lim, 200), 1), 500);
  result jsonb;
begin
  update public.reminders
     set status = 'expired', updated_at = now()
   where status in ('pending', 'sending') and event_at <= now();

  update public.reminders
     set status = case when attempts >= 3 then 'failed' else 'pending' end, updated_at = now()
   where status = 'sending' and updated_at < now() - interval '5 minutes';

  with due as (
    select r.id from public.reminders r
     where r.status = 'pending' and r.fire_at <= now() and r.attempts < 3
     order by r.fire_at
     limit cap
     for update skip locked
  ), claimed as (
    update public.reminders r
       set status = 'sending', attempts = r.attempts + 1, updated_at = now()
      from due
     where r.id = due.id
    returning r.id, r.user_id, r.key, r.fire_at, r.event_at, r.title, r.body, r.url, r.attempts
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'user_id', c.user_id, 'key', c.key, 'fire_at', c.fire_at, 'event_at', c.event_at,
           'title', c.title, 'body', c.body, 'url', c.url, 'attempts', c.attempts,
           'subscriptions', coalesce((
             select jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
               from public.push_subscriptions s where s.user_id = c.user_id), '[]'::jsonb)
         ) order by c.fire_at), '[]'::jsonb)
    into result
    from claimed c;

  return result;
end;
$$;

revoke all on function public.claim_due_reminders(int) from public, anon, authenticated;
grant execute on function public.claim_due_reminders(int) to service_role;

commit;
