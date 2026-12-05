-- 20261204100100_user_records.sql
-- Этап 2. Только добавления. Откат: supabase/rollback/20261204100100_user_records_down.sql
--
-- Данные синхронизации пользователя, привязанные к auth.users (ADR-0010, D1).
-- Отдельная таблица, а не колонка user_id в sync_records: PK (acc, k) и acc NOT NULL у legacy-таблицы
-- не позволяют добавить строки без acc, не ломая upsert on_conflict=acc,k в /api/sync.
--
-- Инварианты проверяются на уровне таблицы (S-4), поэтому прямой REST-запрос не обходит sync_push:
--   * CHECK: формат ключа (тот же regex, что в sync_push), t = первая буква k, 0 <= u < 2^53, data <= 1 MiB;
--   * BEFORE-триггер: u <= now + 5 мин (clock_skew), надгробие без data, srv назначает БД;
--   * AFTER-триггер: квота на пользователя (S-3) — 10 000 строк и 10 MiB (pg_column_size data),
--     и глобальный предохранитель — 250 MiB data на весь проект (quota_global, решение CEO D-7).
-- Обоснование квот — database/schema.md §3.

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
  constraint user_records_k_chk check (
    k ~ '^(?:[inftcm]:[A-Za-z0-9._-]{1,64}|s:[a-z_]{1,32}|p:[A-Za-z0-9._-]{1,64}:[0-9]{1,6})$'
    and t = left(k, 1)
  ),
  constraint user_records_u_chk    check (u between 0 and 9007199254740991),
  constraint user_records_size_chk check (data is null or pg_column_size(data) <= 1048576)
);

comment on table public.user_records is
  'Записи синхронизации пользователя (LWW по записи, ADR-0003). Владелец — user_id = auth.uid(). Пишется через RPC sync_push.';
comment on column public.user_records.srv is
  'Серверный порядковый номер (мкс, строго возрастает в порядке коммита). Назначает триггер, значение клиента игнорируется.';

-- pull: where user_id = auth.uid() and srv > since order by srv limit n
create index if not exists user_records_user_srv_idx on public.user_records (user_id, srv);

-- BEFORE: ограничение метки из будущего, нормализация надгробия, srv от БД
create or replace function app_private.user_records_before()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.u > ((extract(epoch from now()) + 300) * 1000)::bigint then
    raise exception 'clock_skew' using errcode = '22023', detail = 'u must be <= now + 5 min (ms)';
  end if;
  if new.d then new.data := null; end if;
  new.srv := app_private.next_srv();
  return new;
end;
$$;
revoke all on function app_private.user_records_before() from public;

drop trigger if exists user_records_set_srv on public.user_records;
drop trigger if exists user_records_before on public.user_records;
create trigger user_records_before
  before insert or update on public.user_records
  for each row execute function app_private.user_records_before();

-- Квота на пользователя (S-3). Счётчик в app_private, обновляется AFTER-триггером: он срабатывает только
-- на реально выполненные INSERT/UPDATE/DELETE (BEFORE INSERT срабатывает и для строк, ушедших в ON CONFLICT).
create table if not exists app_private.user_usage (
  user_id uuid   primary key references auth.users (id) on delete cascade,
  rows_n  int    not null default 0,
  bytes_n bigint not null default 0
);
comment on table app_private.user_usage is 'Число строк и байт data в user_records на пользователя (квота S-3).';

-- пересчёт с нуля: делает миграцию идемпотентной и на непустой таблице
insert into app_private.user_usage (user_id, rows_n, bytes_n)
select user_id, count(*), coalesce(sum(pg_column_size(data)), 0) from public.user_records group by user_id
on conflict (user_id) do update set rows_n = excluded.rows_n, bytes_n = excluded.bytes_n;

-- Глобальный предохранитель (решение CEO D-7, открытая регистрация): сумма data всех пользователей.
create table if not exists app_private.global_usage (
  id      boolean primary key default true check (id),
  bytes_n bigint  not null default 0
);
insert into app_private.global_usage (id, bytes_n)
select true, coalesce((select sum(pg_column_size(data)) from public.user_records), 0)
on conflict (id) do update set bytes_n = excluded.bytes_n;

create or replace function app_private.user_records_quota()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- на пользователя (консервативно для открытой регистрации, обоснование — schema.md §3)
  max_rows   constant int    := 10000;
  max_bytes  constant bigint := 10 * 1024 * 1024;
  -- на весь проект: 250 MiB data из 500 MB базы Free (остальное — индексы, TOAST, auth, legacy, запас)
  max_global constant bigint := 250 * 1024 * 1024;
  uid  uuid;
  dr   int    := 0;
  db_  bigint := 0;
  r    int;
  b    bigint;
  g    bigint;
begin
  if tg_op = 'INSERT' then
    uid := new.user_id; dr := 1; db_ := coalesce(pg_column_size(new.data), 0);
  elsif tg_op = 'UPDATE' then
    uid := new.user_id; db_ := coalesce(pg_column_size(new.data), 0) - coalesce(pg_column_size(old.data), 0);
  else
    uid := old.user_id; dr := -1; db_ := -coalesce(pg_column_size(old.data), 0);
  end if;

  update app_private.global_usage set bytes_n = greatest(bytes_n + db_, 0) where id returning bytes_n into g;

  if tg_op = 'DELETE' then
    update app_private.user_usage set rows_n = greatest(rows_n + dr, 0), bytes_n = greatest(bytes_n + db_, 0)
     where user_id = uid;
    return null;
  end if;

  insert into app_private.user_usage as q (user_id, rows_n, bytes_n) values (uid, dr, db_)
  on conflict (user_id) do update set rows_n = q.rows_n + dr, bytes_n = greatest(q.bytes_n + db_, 0)
  returning q.rows_n, q.bytes_n into r, b;

  -- рост сверх квоты запрещён; уменьшение (в том числе надгробие) разрешено всегда
  if db_ > 0 and g > max_global then
    raise exception 'quota_global' using errcode = 'P0001', detail = 'project-wide user_records limit reached';
  end if;
  if (dr > 0 and r > max_rows) or (db_ > 0 and b > max_bytes) then
    raise exception 'quota_exceeded' using errcode = 'P0001', detail = 'user_records quota: 10000 rows / 10 MiB';
  end if;
  return null;
end;
$$;
revoke all on function app_private.user_records_quota() from public;

drop trigger if exists user_records_quota on public.user_records;
create trigger user_records_quota
  after insert or update or delete on public.user_records
  for each row execute function app_private.user_records_quota();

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
