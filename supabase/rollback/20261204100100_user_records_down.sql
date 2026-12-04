-- Откат 20261204100100_user_records.sql.
-- Деструктивно: удаляет таблицу user_records. Если в ней есть строки, откат останавливается —
-- это данные пользователей (в том числе скопированные из legacy-разделов). Без бэкапа не удалять.
begin;

do $$
begin
  if to_regclass('public.user_records') is not null and exists (select 1 from public.user_records) then
    raise exception 'rollback stopped: public.user_records is not empty';
  end if;
end $$;

drop table if exists public.user_records;
drop function if exists app_private.user_records_before();
drop function if exists app_private.user_records_quota();
drop table if exists app_private.user_usage;
drop table if exists app_private.global_usage;

commit;
