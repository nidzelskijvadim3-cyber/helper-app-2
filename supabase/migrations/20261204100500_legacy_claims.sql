-- 20261204100500_legacy_claims.sql
-- Этап 2. Только добавления. Откат: supabase/rollback/20261204100500_legacy_claims_down.sql
--
-- Перенос старых разделов sync_records.acc в аккаунт Supabase Auth.
-- ADR-0007, исправленный по ADR-0010 (D1, D4) и аудиту security-2026-12-04 (S-1, S-5, S-8, S-12).
--
-- claim_legacy_partition(p_user uuid, acc text) -> jsonb
--   * EXECUTE только у service_role (S-1). Функцию вызывает серверный маршрут этапа 4
--     (POST /api/legacy/claim): он проверяет JWT пользователя, второй фактор x-pass (APP_PASSWORD)
--     и лимит по IP, а p_user берёт из проверенного JWT. Клиент вызвать функцию не может.
--   * КОПИРУЕТ строки раздела в user_records, а не удаляет их (D1, PRD US-C05: перенос можно
--     повторить или откатить 30 дней). Раздел замораживается: триггер запрещает запись в него
--     через /api/sync. Legacy-строки удаляются на этапе 8 после бэкапа.
--   * Повторный claim тем же пользователем — идемпотентная перекопия по LWW; другим — already_claimed.
--   * Строки, которые не пройдут ограничения user_records (S-5), и строки data > 1 MiB (D4) не роняют
--     перенос: они пропускаются и считаются (skipped_invalid, skipped_oversize + ключи oversize).
--     Содержимое строк в ответ и в ошибки не попадает. u из будущего прижимается к now().
--   * Отпечаток раздела — HMAC-SHA256(ключ из Vault 'legacy_claim_hmac_key', 'legacy-acc:' || acc) (S-8):
--     без доступа к Vault по нему нельзя перебирать пароли по словарю.
--   * Журнал legacy_claim_log: кто, когда, отпечаток, результат, счётчики — для уведомления владельца.
--     Лимиты по журналу: 10 попыток в час на пользователя, 50 неудачных в сутки на весь проект.
--   Ответ: {"claimed": n, "skipped_oversize": n, "skipped_oversize_keys": [...], "skipped_invalid": n}
--   или {"claimed": 0, "error": code}. Отказ — не исключение, чтобы попытка попала в журнал и лимит.
--   Коды: not_authenticated, forbidden, rate_limited, bad_format, not_configured, key_mismatch, already_claimed,
--   not_found, quota_exceeded, quota_global, move_failed.
--
-- SECURITY DEFINER, search_path = ''. statement_timeout 10 с, lock_timeout 5 с (ADR-0010 D2).
-- Перед применением владелец создаёт секрет Vault 'legacy_claim_hmac_key' (apply-migrations.md §3.3).
-- Без секрета claim отвечает not_configured, а legacy-путь продолжает работать.

begin;

create table if not exists public.legacy_claims (
  acc_hmac       text        primary key check (acc_hmac ~ '^[0-9a-f]{64}$'),
  user_id        uuid        references auth.users (id) on delete set null,
  claimed_at     timestamptz not null default now(),
  last_copied_at timestamptz not null default now(),
  copied         int         not null default 0 check (copied >= 0)
);
comment on table public.legacy_claims is
  'Перенесённые legacy-разделы: HMAC(acc). Раздел заморожен для /api/sync. user_id = NULL после удаления аккаунта. Удалить целиком на этапе 8 (S-8).';

alter table public.legacy_claims enable row level security;
revoke all on table public.legacy_claims from public, anon, authenticated;
grant select, insert, update, delete on table public.legacy_claims to service_role;

create table if not exists public.legacy_claim_log (
  id               bigint      generated always as identity primary key,
  at               timestamptz not null default now(),
  user_id          uuid        references auth.users (id) on delete set null,
  acc_hmac         text        check (acc_hmac ~ '^[0-9a-f]{64}$'),
  result           text        not null check (result in ('claimed', 'not_authenticated', 'forbidden', 'rate_limited',
                                 'bad_format', 'not_configured', 'key_mismatch', 'already_claimed', 'not_found', 'quota_exceeded', 'quota_global', 'move_failed')),
  copied           int         not null default 0,
  skipped_oversize int         not null default 0,
  skipped_invalid  int         not null default 0
);
comment on table public.legacy_claim_log is
  'Журнал заявок claim_legacy_partition (S-1): кто, когда, HMAC раздела, результат. Читает сервер (уведомление владельца). Удалить на этапе 8.';
-- лимит на пользователя: where user_id = ? and at > now() - 1 h
create index if not exists legacy_claim_log_user_at_idx on public.legacy_claim_log (user_id, at);
-- глобальный лимит неудачных попыток: where at > now() - 24 h
create index if not exists legacy_claim_log_at_idx on public.legacy_claim_log (at);

alter table public.legacy_claim_log enable row level security;
revoke all on table public.legacy_claim_log from public, anon, authenticated;
grant select on table public.legacy_claim_log to service_role;

-- S-12 (defense in depth): клиентам legacy-таблица не нужна. /api/sync работает с секретным ключом.
revoke all on table public.sync_records from anon, authenticated;

-- HMAC-SHA256 на встроенном sha256() (pgcrypto в PGlite нет; результат сверяется с node:crypto в тесте)
create or replace function app_private.hmac_sha256(key bytea, msg bytea)
returns bytea
language plpgsql
immutable
strict
set search_path = ''
as $$
declare
  k    bytea := key;
  ipad bytea;
  opad bytea;
begin
  if length(k) > 64 then k := sha256(k); end if;
  k := k || decode(repeat('00', 64 - length(k)), 'hex');
  ipad := k; opad := k;
  for i in 0..63 loop
    ipad := set_byte(ipad, i, get_byte(k, i) # 54);   -- 0x36
    opad := set_byte(opad, i, get_byte(k, i) # 92);   -- 0x5c
  end loop;
  return sha256(opad || sha256(ipad || msg));
end;
$$;
revoke all on function app_private.hmac_sha256(bytea, bytea) from public;

-- R-7 (повторный аудит): контрольный отпечаток ключа HMAC. Записывается при первом успешном claim.
-- Если значение секрета в Vault потом заменят, отпечаток не совпадёт: отпечатки разделов не считаются
-- (claim -> key_mismatch, триггер -> legacy_guard_misconfigured, статус -> unavailable), вместо того
-- чтобы молча «разморозить» заявленные разделы.
create table if not exists app_private.legacy_key_check (
  id     boolean     primary key default true check (id),
  fp     text        not null check (fp ~ '^[0-9a-f]{64}$'),
  set_at timestamptz not null default now()
);
comment on table app_private.legacy_key_check is
  'HMAC(ключ, ''legacy-key-check'') ключа legacy_claim_hmac_key на момент первого claim (R-7). Удалить на этапе 8.';

-- отпечаток текущего ключа из Vault; NULL, если секрета нет или он короче 32 символов
create or replace function app_private.legacy_key_fp()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  key text;
begin
  select s.decrypted_secret into key from vault.decrypted_secrets s where s.name = 'legacy_claim_hmac_key';
  if key is null or char_length(key) < 32 then
    return null;
  end if;
  return encode(app_private.hmac_sha256(convert_to(key, 'UTF8'), convert_to('legacy-key-check', 'UTF8')), 'hex');
end;
$$;
revoke all on function app_private.legacy_key_fp() from public;

-- missing — секрета нет; unset — отпечаток ещё не записан (заявок не было); mismatch — ключ заменён; ok
create or replace function app_private.legacy_key_state()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  cur    text := app_private.legacy_key_fp();
  stored text;
begin
  if cur is null then return 'missing'; end if;
  select k.fp into stored from app_private.legacy_key_check k;
  if stored is null then return 'unset'; end if;
  return case when stored = cur then 'ok' else 'mismatch' end;
end;
$$;
revoke all on function app_private.legacy_key_state() from public;

-- отпечаток раздела; NULL, если секрета нет или ключ заменён (R-7)
create or replace function app_private.legacy_acc_hmac(acc text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  key text;
begin
  if app_private.legacy_key_state() not in ('ok', 'unset') then
    return null;
  end if;
  select s.decrypted_secret into key from vault.decrypted_secrets s where s.name = 'legacy_claim_hmac_key';
  return encode(app_private.hmac_sha256(convert_to(key, 'UTF8'), convert_to('legacy-acc:' || acc, 'UTF8')), 'hex');
end;
$$;
revoke all on function app_private.legacy_acc_hmac(text) from public;

-- ключ advisory-блокировки раздела (одинаковый в claim и в триггере)
create or replace function app_private.legacy_lock_key(acc text)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select ('x' || substr(encode(sha256(convert_to('legacy:' || acc, 'UTF8')), 'hex'), 1, 16))::bit(64)::bigint;
$$;
revoke all on function app_private.legacy_lock_key(text) from public;

-- Триггер на legacy-таблицу: запись в перенесённый раздел запрещена.
create or replace function app_private.sync_records_guard_claimed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  h text;
begin
  if new.acc <> '' then
    -- shared-блокировка: записи старого клиента идут параллельно, claim ждёт их коммита
    perform pg_advisory_xact_lock_shared(app_private.legacy_lock_key(new.acc));
    if exists (select 1 from public.legacy_claims) then
      h := app_private.legacy_acc_hmac(new.acc);
      if h is null then
        -- заявки есть, а ключа нет: конфигурация сломана, писать в возможно замороженный раздел нельзя
        raise exception 'legacy_guard_misconfigured' using errcode = 'P0001';
      end if;
      if exists (select 1 from public.legacy_claims c where c.acc_hmac = h) then
        raise exception 'migrated' using errcode = 'P0001',
          detail = 'This sync partition was moved to an account. Update the app and sign in.';
      end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app_private.sync_records_guard_claimed() from public;

drop trigger if exists sync_records_guard_claimed on public.sync_records;
create trigger sync_records_guard_claimed
  before insert or update on public.sync_records
  for each row execute function app_private.sync_records_guard_claimed();

-- Для /api/sync (этап 4, секретный ключ): перенесён ли раздел -> 410 migrated до чтения и записи.
create or replace function public.legacy_partition_status(acc text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  h text;
begin
  if legacy_partition_status.acc is null or legacy_partition_status.acc !~ '^[0-9a-f]{64}$' then
    return 'open';
  end if;
  if not exists (select 1 from public.legacy_claims) then
    return 'open';
  end if;
  h := app_private.legacy_acc_hmac(legacy_partition_status.acc);
  if h is null then
    return 'unavailable';
  end if;
  return case when exists (select 1 from public.legacy_claims c where c.acc_hmac = h) then 'claimed' else 'open' end;
end;
$$;
revoke all on function public.legacy_partition_status(text) from public, anon, authenticated;
grant execute on function public.legacy_partition_status(text) to service_role;

create or replace function app_private.legacy_log(p_user uuid, h text, res text, n_copied int, n_over int, n_invalid int)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.legacy_claim_log (user_id, acc_hmac, result, copied, skipped_oversize, skipped_invalid)
  values (p_user, h, res, coalesce(n_copied, 0), coalesce(n_over, 0), coalesce(n_invalid, 0));
$$;
revoke all on function app_private.legacy_log(uuid, text, text, int, int, int) from public;

drop function if exists public.claim_legacy_partition(text);

create or replace function public.claim_legacy_partition(p_user uuid, acc text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set statement_timeout = '10s'
set lock_timeout = '5s'
as $$
declare
  now_ms     bigint := (extract(epoch from now()) * 1000)::bigint;
  h          text;
  owner_     uuid;
  owner_set  boolean;
  is_anon    boolean;
  n_copied   int := 0;
  n_over     int := 0;
  n_invalid  int := 0;
  over_keys  jsonb := '[]'::jsonb;
  res        text;
begin
  if p_user is null then
    perform app_private.legacy_log(null, null, 'not_authenticated', 0, 0, 0);
    return jsonb_build_object('claimed', 0, 'error', 'not_authenticated');
  end if;
  select coalesce(u.is_anonymous, false) into is_anon from auth.users u where u.id = p_user;
  if is_anon is null or is_anon then
    -- несуществующий пользователь — в журнал без user_id (FK)
    perform app_private.legacy_log(case when is_anon then p_user end, null, 'forbidden', 0, 0, 0);
    return jsonb_build_object('claimed', 0, 'error', 'forbidden');
  end if;
  -- лимиты по журналу:
  --   * 10 попыток в час на пользователя;
  --   * 50 содержательных отказов (not_found, bad_format, already_claimed) в сутки на проект, причём
  --     один пользователь даёт в этот счёт не больше 5 (R-5: доля на пользователя). Ответы
  --     rate_limited в глобальный счёт не входят и пишутся в журнал не чаще раза в минуту.
  if (select count(*) from public.legacy_claim_log l where l.user_id = p_user and l.at > now() - interval '1 hour') >= 10
     or (select coalesce(sum(least(c.n, 5)), 0) from (
           select count(*) as n from public.legacy_claim_log l
            where l.result in ('not_found', 'bad_format', 'already_claimed') and l.at > now() - interval '24 hours'
            group by l.user_id) c) >= 50 then
    if not exists (select 1 from public.legacy_claim_log l
                    where l.user_id = p_user and l.result = 'rate_limited' and l.at > now() - interval '1 minute') then
      perform app_private.legacy_log(p_user, null, 'rate_limited', 0, 0, 0);
    end if;
    return jsonb_build_object('claimed', 0, 'error', 'rate_limited');
  end if;
  if claim_legacy_partition.acc is null or claim_legacy_partition.acc !~ '^[0-9a-f]{64}$' then
    perform app_private.legacy_log(p_user, null, 'bad_format', 0, 0, 0);
    return jsonb_build_object('claimed', 0, 'error', 'bad_format');
  end if;
  case app_private.legacy_key_state()
    when 'missing' then
      perform app_private.legacy_log(p_user, null, 'not_configured', 0, 0, 0);
      return jsonb_build_object('claimed', 0, 'error', 'not_configured');
    when 'mismatch' then
      perform app_private.legacy_log(p_user, null, 'key_mismatch', 0, 0, 0);
      return jsonb_build_object('claimed', 0, 'error', 'key_mismatch');
    else null;
  end case;
  h := app_private.legacy_acc_hmac(claim_legacy_partition.acc);

  -- эксклюзивная блокировка раздела: ждём незакоммиченные записи /api/sync, новые ждут нас
  perform pg_advisory_xact_lock(app_private.legacy_lock_key(claim_legacy_partition.acc));

  select c.user_id, true into owner_, owner_set from public.legacy_claims c where c.acc_hmac = h;
  if owner_set and owner_ is distinct from p_user then
    perform app_private.legacy_log(p_user, h, 'already_claimed', 0, 0, 0);
    return jsonb_build_object('claimed', 0, 'error', 'already_claimed');
  end if;
  if not exists (select 1 from public.sync_records s where s.acc = claim_legacy_partition.acc) then
    perform app_private.legacy_log(p_user, h, 'not_found', 0, 0, 0);
    return jsonb_build_object('claimed', 0, 'error', 'not_found');
  end if;

  begin
    if owner_set is null then
      -- R-7: первая заявка закрепляет отпечаток ключа
      insert into app_private.legacy_key_check (id, fp) values (true, app_private.legacy_key_fp())
      on conflict (id) do nothing;
      -- одновременная заявка того же acc другим пользователем упрётся в PK
      insert into public.legacy_claims (acc_hmac, user_id) values (h, p_user);
    end if;

    with src as (
      select s.k, s.t, least(s.u, now_ms) as u, s.d,
             case when s.d then null else s.data end as data,
             (s.k ~ '^(?:[inftcm]:[A-Za-z0-9._-]{1,64}|s:[a-z_]{1,32}|p:[A-Za-z0-9._-]{1,64}:[0-9]{1,6})$'
               and s.t = left(s.k, 1) and s.u >= 0) as valid
        from public.sync_records s
       where s.acc = claim_legacy_partition.acc
    ), cls as (
      select src.*, (valid and data is not null and pg_column_size(data) > 1048576) as oversize from src
    ), ins as (
      insert into public.user_records as r (user_id, k, t, u, d, data)
      select p_user, c.k, c.t, c.u, c.d, c.data from cls c where c.valid and not c.oversize
      on conflict (user_id, k) do update
        set t = excluded.t, u = excluded.u, d = excluded.d, data = excluded.data
        where excluded.u > r.u
      returning 1
    )
    select count(*) filter (where valid and not oversize),
           count(*) filter (where oversize),
           count(*) filter (where not valid),
           coalesce(jsonb_agg(k order by k) filter (where oversize), '[]'::jsonb)
      into n_copied, n_over, n_invalid, over_keys
      from cls;

    update public.legacy_claims c set copied = n_copied, last_copied_at = now() where c.acc_hmac = h;
    res := 'claimed';
  exception
    when unique_violation then res := 'already_claimed';
    when raise_exception then res := case when sqlerrm in ('quota_exceeded', 'quota_global') then sqlerrm else 'move_failed' end;
    when others then res := 'move_failed';
  end;

  if res <> 'claimed' then
    perform app_private.legacy_log(p_user, h, res, 0, 0, 0);
    return jsonb_build_object('claimed', 0, 'error', res);
  end if;
  perform app_private.legacy_log(p_user, h, 'claimed', n_copied, n_over, n_invalid);
  return jsonb_build_object('claimed', n_copied, 'skipped_oversize', n_over,
                            'skipped_oversize_keys', over_keys, 'skipped_invalid', n_invalid);
end;
$$;

comment on function public.claim_legacy_partition(uuid, text) is
  'Копирование legacy-раздела sync_records.acc в user_records пользователя p_user (ADR-0007, ADR-0010). Только service_role (маршрут этапа 4 с JWT + x-pass). acc = '''' не переносится.';

revoke all on function public.claim_legacy_partition(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_legacy_partition(uuid, text) to service_role;

commit;
