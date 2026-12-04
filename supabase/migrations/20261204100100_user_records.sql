-- 20261204100100_user_records.sql
-- Этап 2. Только добавления. Откат: supabase/rollback/20261204100100_user_records_down.sql
--
-- Данные синхронизации пользователя, привязанные к auth.users.
-- Почему отдельная таблица, а не колонка user_id в sync_records (отличие от эскиза tech spec §5):
--   * у sync_records PK (acc, k) и acc NOT NULL; строки пользователя без acc потребовали бы смены PK
--     и nullable acc — это ломающее изменение для работающего /api/sync (on_conflict=acc,k);
--   * новая таблица даёт NOT NULL user_id, PK (user_id, k), FK с каскадом и RLS без legacy-исключений;
--   * откат этапа = drop table; legacy-путь доказуемо не затронут (тест db.test.mjs).
-- Перенос старых разделов — claim_legacy_partition (миграция 20261204100500).
-- Контракт записей прежний: k, t, u, srv, d, data (ADR-0003).

begin;

create table if not exists public.user_records (
  user_id uuid    not null references auth.users (id) on delete cascade,
  k       text    not null,
  t       text    not null,
  u       bigint  not null,
  srv     bigint  not null default 0,
  d       boolean not null default false,
  data    jsonb,
  constraint user_records_pkey primary key (user_id, k),
  -- проверки на уровне таблицы: страхуют и прямую запись через REST, и перенос legacy-строк.
  -- Строгий формат ключа проверяет sync_push (rejected: bad_key); здесь — только инварианты,
  -- которым legacy-данные заведомо соответствуют (t — 1 символ, совпадает с префиксом k).
  constraint user_records_t_chk    check (t in ('i','n','f','c','t','s','m','p')),
  constraint user_records_k_chk    check (char_length(k) between 3 and 200 and substr(k, 1, 2) = t || ':'),
  constraint user_records_u_chk    check (u >= 0),
  constraint user_records_size_chk check (data is null or pg_column_size(data) <= 1048576)
);

comment on table public.user_records is
  'Записи синхронизации пользователя (LWW по записи, ADR-0003). Владелец — user_id = auth.uid(). Пишется через RPC sync_push.';
comment on column public.user_records.srv is
  'Серверный порядковый номер (мкс, строго возрастает в порядке коммита). Назначает триггер, значение клиента игнорируется.';

-- pull: where user_id = auth.uid() and srv > since order by srv limit n
create index if not exists user_records_user_srv_idx on public.user_records (user_id, srv);

-- srv назначает БД при каждой вставке и изменении (значение из запроса игнорируется)
create or replace function app_private.user_records_set_srv()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.srv := app_private.next_srv();
  return new;
end;
$$;
revoke all on function app_private.user_records_set_srv() from public;

drop trigger if exists user_records_set_srv on public.user_records;
create trigger user_records_set_srv
  before insert or update on public.user_records
  for each row execute function app_private.user_records_set_srv();

-- RLS: только свои строки. Удаление клиенту не нужно (надгробия d = true);
-- строки удаляются каскадом при удалении пользователя и задачей очистки (этап 7).
alter table public.user_records enable row level security;

drop policy if exists user_records_select_own on public.user_records;
create policy user_records_select_own on public.user_records
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists user_records_insert_own on public.user_records;
create policy user_records_insert_own on public.user_records
  for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists user_records_update_own on public.user_records;
create policy user_records_update_own on public.user_records
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Привилегии: Supabase по умолчанию выдаёт anon/authenticated всё на новые таблицы public.
revoke all on table public.user_records from public, anon, authenticated;
grant select, insert, update on table public.user_records to authenticated;
grant all on table public.user_records to service_role;

commit;
