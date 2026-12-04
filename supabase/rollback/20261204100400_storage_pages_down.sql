-- Откат 20261204100400_storage_pages.sql.
-- Бакет удаляется, только если в нём нет файлов (иначе откат останавливается).
-- Если Supabase запретит прямое удаление из storage.buckets, удалите пустой бакет pages в
-- Dashboard → Storage и выполните остальную часть скрипта (политики и функции).
begin;

do $$
begin
  if exists (select 1 from storage.objects where bucket_id = 'pages') then
    raise exception 'rollback stopped: bucket pages is not empty';
  end if;
end $$;

drop policy if exists pages_select_own on storage.objects;
drop policy if exists pages_insert_own on storage.objects;
drop policy if exists pages_update_own on storage.objects;
drop policy if exists pages_delete_own on storage.objects;
drop function if exists public.storage_usage();
drop function if exists public.storage_global_ok();
delete from storage.buckets where id = 'pages';

commit;
