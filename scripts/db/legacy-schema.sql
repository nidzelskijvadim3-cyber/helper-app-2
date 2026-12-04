-- Копия текущей production-схемы public.sync_records для тестового стенда.
-- Источник: outputs/helper-app-2/database/current-schema.md (снято владельцем 2026-12-03/04).
-- Колонки, PK, индексы, RLS без политик — как в production. Данные — в scripts/db.test.mjs (заглушки).

create table public.sync_records (
  k    text    not null,
  t    text    not null,
  u    bigint  not null,
  srv  bigint  not null,
  d    boolean not null default false,
  data jsonb,
  acc  text    not null default '',
  constraint sync_records_pkey primary key (acc, k)
);
create index sync_records_srv_idx on public.sync_records (srv);
create index sync_records_acc_srv_idx on public.sync_records (acc, srv);
alter table public.sync_records enable row level security;
