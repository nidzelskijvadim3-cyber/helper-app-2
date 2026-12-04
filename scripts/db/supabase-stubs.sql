-- Минимальные заглушки Supabase для тестового стенда PGlite (scripts/db.test.mjs).
-- НЕ миграция и НЕ для production. Повторяет только то, на что опираются наши миграции и политики:
--   * роли anon, authenticated, service_role (service_role с BYPASSRLS, как в Supabase);
--   * схема auth: таблица users (id, email, is_anonymous), функции uid(), role(), jwt();
--     auth.uid() читает request.jwt.claim.sub (как PostgREST/Supabase), с запасным вариантом
--     request.jwt.claims ->> 'sub';
--   * схема storage: buckets, objects (поля, которые используют политики), foldername();
--     RLS на storage.objects включён, как в Supabase;
--   * привилегии по умолчанию как в Supabase: новые таблицы и функции public получают
--     права для anon, authenticated, service_role (поэтому миграции явно делают revoke).
-- Отличия от настоящего Supabase: нет PostgREST, Storage API (проверки MIME и размера бакета
-- выполняет сервис Storage, а не SQL), GoTrue, pg_cron, pg_net, Vault.

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;

grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

create schema auth;
grant usage on schema auth to anon, authenticated, service_role;

create table auth.users (
  id           uuid primary key default gen_random_uuid(),
  email        text unique,
  is_anonymous boolean not null default false,
  created_at   timestamptz not null default now()
);

create function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
create function auth.role() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )
$$;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
grant execute on function auth.uid(), auth.role(), auth.jwt() to anon, authenticated, service_role;

create schema storage;
grant usage on schema storage to anon, authenticated, service_role;

create table storage.buckets (
  id                 text primary key,
  name               text not null unique,
  owner              uuid,
  public             boolean default false,
  file_size_limit    bigint,
  allowed_mime_types text[],
  created_at         timestamptz default now(),
  updated_at         timestamptz default now()
);

create table storage.objects (
  id         uuid primary key default gen_random_uuid(),
  bucket_id  text references storage.buckets (id),
  name       text,
  owner      uuid,
  owner_id   text,
  metadata   jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  constraint bucketid_objname unique (bucket_id, name)
);
alter table storage.objects enable row level security;
alter table storage.buckets enable row level security;

create function storage.foldername(name text) returns text[] language plpgsql as $$
declare _parts text[];
begin
  select string_to_array(name, '/') into _parts;
  return _parts[1:array_length(_parts, 1) - 1];
end
$$;

grant all on storage.objects, storage.buckets to anon, authenticated, service_role;
grant execute on function storage.foldername(text) to anon, authenticated, service_role;
