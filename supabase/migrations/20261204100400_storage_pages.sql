-- 20261204100400_storage_pages.sql
-- Этап 2. Только добавления. Откат: supabase/rollback/20261204100400_storage_pages_down.sql
--
-- Приватный бакет pages для изображений страниц (ADR-0004) и политики storage.objects.
-- Путь файла: <auth.uid()>/<sha256 64 hex>.<jpg|png|webp>. Читать, писать, удалять — только
-- в своей папке. Ограничения бакета: 10 MiB на файл, только image/jpeg, image/png, image/webp.
-- upsert в Supabase Storage требует SELECT + INSERT + UPDATE — поэтому политика UPDATE тоже есть
-- (повторная загрузка того же sha256 идемпотентна).
-- S-3, R-2: квота применяется в политиках INSERT и UPDATE — новый файл принимается, только пока занятый объём
-- пользователя меньше квоты. Размер нового файла политика не видит (Storage API проверяет права до
-- загрузки, metadata.size в этот момент может отсутствовать), поэтому превышение возможно не более
-- чем на один файл (<= 10 MiB лимита бакета).

begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pages', 'pages', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Объём файлов пользователя в бакете pages (ADR-0004 п. 4). SECURITY INVOKER: читает
-- storage.objects с правами пользователя, RLS ниже оставляет только его файлы.
-- quota — 100 MiB на пользователя: консервативно при открытой регистрации (решение CEO D-7) вместо
-- предложенных 200 MiB. max_files — 2000 файлов на пользователя (R-2: квота в байтах не видит
-- множество крошечных файлов, а каждый файл — строка storage.objects в базе 500 MB). 2000 = 1000 страниц
-- с фоном + 1000 фото; среднее 50 КБ при полной квоте. Числа меняются только здесь: политики берут их
-- из этой функции.
create or replace function public.storage_usage()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'bytes', coalesce(sum((o.metadata ->> 'size')::bigint), 0),
    'quota', 104857600,
    'files', count(*),
    'max_files', 2000
  )
  from storage.objects o
  where o.bucket_id = 'pages'
    and (storage.foldername(o.name))[1] = (select auth.uid()::text);
$$;

revoke all on function public.storage_usage() from public, anon;
grant execute on function public.storage_usage() to authenticated, service_role;

-- Глобальный предохранитель (D-7): все файлы бакета pages вместе < 700 MiB (70% Storage Free 1 GB,
-- https://supabase.com/pricing; порог перехода на Pro по ADR-0004). SECURITY DEFINER: пользователь
-- не видит чужих файлов, но политике нужна сумма по всем. Отдаёт только boolean.
create or replace function public.storage_global_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum((o.metadata ->> 'size')::bigint), 0) < 734003200
  from storage.objects o
  where o.bucket_id = 'pages';
$$;
revoke all on function public.storage_global_ok() from public, anon;
grant execute on function public.storage_global_ok() to authenticated, service_role;

drop policy if exists pages_select_own on storage.objects;
create policy pages_select_own on storage.objects
  for select to authenticated
  using (
    bucket_id = 'pages'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists pages_insert_own on storage.objects;
create policy pages_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'pages'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and name ~ '^[0-9a-f-]{36}/[0-9a-f]{64}\.(jpg|png|webp)$'
    and (select (u ->> 'bytes')::bigint < (u ->> 'quota')::bigint
                and (u ->> 'files')::int < (u ->> 'max_files')::int
           from public.storage_usage() u)
    and (select public.storage_global_ok())
  );

drop policy if exists pages_update_own on storage.objects;
create policy pages_update_own on storage.objects
  for update to authenticated
  using (
    bucket_id = 'pages'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  )
  with check (
    bucket_id = 'pages'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
    and name ~ '^[0-9a-f-]{36}/[0-9a-f]{64}\.(jpg|png|webp)$'
    -- R-2: перезапись (upsert) подчиняется той же квоте, что и новая загрузка
    and (select (u ->> 'bytes')::bigint < (u ->> 'quota')::bigint from public.storage_usage() u)
    and (select public.storage_global_ok())
  );

drop policy if exists pages_delete_own on storage.objects;
create policy pages_delete_own on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'pages'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

commit;
