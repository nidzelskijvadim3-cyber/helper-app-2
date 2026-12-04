-- 20261204100500_legacy_claims.sql
-- Этап 2. Только добавления. Откат: supabase/rollback/20261204100500_legacy_claims_down.sql
--
-- Перенос старых разделов sync_records.acc в аккаунт Supabase Auth (ADR-0007).
--
-- claim_legacy_partition(acc text) -> jsonb
--   Доказательство владения — знание acc (64 hex, PBKDF2, 256 бит): тот же уровень, что сейчас
--   у /api/sync. Раздел должен существовать (иначе not_found) и не быть перенесённым раньше
--   (иначе already_claimed). acc = '' не проходит формат (bad_format) — общий раздел без
--   владельца автоматически НЕ переносится.
--   Перенос — одна транзакция: строки раздела удаляются из sync_records и вставляются в
--   user_records (при совпадении k остаётся строка с большим u, srv назначается заново, чтобы
--   их получили все устройства пользователя). В legacy_claims пишется sha256(acc).
--   Повтор невозможен: PK legacy_claims(acc_hash) + запись остаётся и после удаления пользователя
--   (user_id -> NULL), иначе раздел можно было бы «заявить» снова.
--   Ответ: {"claimed": n} при успехе, {"claimed": 0, "error": code} при отказе. Отказ — не исключение,
--   чтобы попытка засчитывалась в rate limit (10 в час на пользователя, угроза T9).
--   Коды: not_authenticated, forbidden (анонимный пользователь), rate_limited, bad_format,
--   already_claimed, not_found.
--
-- SECURITY DEFINER: пользователь не имеет и не должен иметь прав на sync_records (RLS без
-- политик). search_path = '', user_id только из auth.uid().
--
-- Защита legacy-пути: триггер на sync_records запрещает INSERT/UPDATE в уже перенесённый раздел.
-- Для неперенесённых разделов поведение /api/sync не меняется (тест db.test.mjs). Старый клиент
-- с перенесённым acc получит ошибку 502 от /api/sync вместо тихой записи «в никуда»; на этапе 4
-- маршрут будет возвращать 410 migrated до обращения к БД (backend-developer).
-- Гонка claim ↔ запись старого клиента закрыта advisory-блокировкой по разделу.

begin;

create table if not exists public.legacy_claims (
  acc_hash   text        primary key check (acc_hash ~ '^[0-9a-f]{64}$'),
  user_id    uuid        references auth.users (id) on delete set null,
  claimed_at timestamptz not null default now(),
  moved      int         not null default 0 check (moved >= 0)
);
comment on table public.legacy_claims is
  'Перенесённые legacy-разделы: sha256(acc) в hex. user_id = NULL после удаления аккаунта (заявка остаётся, повтор невозможен).';
comment on column public.legacy_claims.user_id is
  'NULL только после удаления пользователя: заявка должна пережить удаление, иначе acc можно заявить повторно.';

alter table public.legacy_claims enable row level security;
revoke all on table public.legacy_claims from public, anon, authenticated;
grant select, insert, update, delete on table public.legacy_claims to service_role;
-- политик нет: клиенту таблица не нужна; /api/sync (секретный ключ) читает её для ответа 410.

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
begin
  if new.acc <> '' then
    -- shared-блокировка: несколько записей старого клиента идут параллельно, claim ждёт их коммита
    perform pg_advisory_xact_lock_shared(app_private.legacy_lock_key(new.acc));
    if exists (
      select 1 from public.legacy_claims c
       where c.acc_hash = encode(sha256(convert_to(new.acc, 'UTF8')), 'hex')
    ) then
      raise exception 'migrated' using errcode = 'P0001',
        detail = 'This sync partition was moved to an account. Update the app and sign in.';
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

create or replace function public.claim_legacy_partition(acc text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  uid      uuid := auth.uid();
  h        text;
  n_moved  int  := 0;
  n_rows   int  := 0;
  is_anon  boolean;
begin
  if uid is null then
    return jsonb_build_object('claimed', 0, 'error', 'not_authenticated');
  end if;
  select coalesce(u.is_anonymous, false) into is_anon from auth.users u where u.id = uid;
  if is_anon is null or is_anon then
    return jsonb_build_object('claimed', 0, 'error', 'forbidden');
  end if;
  if not public.rate_limit_hit('legacy_claim', 10, 3600) then
    return jsonb_build_object('claimed', 0, 'error', 'rate_limited');
  end if;
  if claim_legacy_partition.acc is null or claim_legacy_partition.acc !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('claimed', 0, 'error', 'bad_format');
  end if;

  -- эксклюзивная блокировка раздела: ждём незакоммиченные записи /api/sync, новые ждут нас
  perform pg_advisory_xact_lock(app_private.legacy_lock_key(claim_legacy_partition.acc));

  h := encode(sha256(convert_to(claim_legacy_partition.acc, 'UTF8')), 'hex');
  if exists (select 1 from public.legacy_claims c where c.acc_hash = h) then
    return jsonb_build_object('claimed', 0, 'error', 'already_claimed');
  end if;
  if not exists (select 1 from public.sync_records s where s.acc = claim_legacy_partition.acc) then
    return jsonb_build_object('claimed', 0, 'error', 'not_found');
  end if;

  -- одновременная заявка того же acc другим пользователем упрётся в PK и получит already_claimed
  insert into public.legacy_claims (acc_hash, user_id) values (h, uid)
  on conflict (acc_hash) do nothing;
  get diagnostics n_rows = row_count;
  if n_rows = 0 then
    return jsonb_build_object('claimed', 0, 'error', 'already_claimed');
  end if;

  with moved as (
    delete from public.sync_records s
     where s.acc = claim_legacy_partition.acc
    returning s.k, s.t, s.u, s.d, s.data
  ), ins as (
    insert into public.user_records as r (user_id, k, t, u, d, data)
    select uid, m.k, m.t, m.u, m.d, case when m.d then null else m.data end
      from moved m
    on conflict (user_id, k) do update
      set t = excluded.t, u = excluded.u, d = excluded.d, data = excluded.data
      where excluded.u > r.u
    returning 1
  )
  select count(*) into n_moved from moved;

  update public.legacy_claims set moved = n_moved where acc_hash = h;

  return jsonb_build_object('claimed', n_moved);
end;
$$;

comment on function public.claim_legacy_partition(text) is
  'Перенос legacy-раздела sync_records.acc в user_records текущего пользователя (ADR-0007). Один раз на acc. acc = '''' не переносится.';

revoke all on function public.claim_legacy_partition(text) from public, anon;
grant execute on function public.claim_legacy_partition(text) to authenticated;

commit;
