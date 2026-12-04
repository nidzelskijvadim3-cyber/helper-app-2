-- Откат 20261204100500_legacy_claims.sql.
-- Если хотя бы один раздел уже перенесён (legacy_claims не пуста), откат останавливается:
-- строки раздела уже лежат в user_records, а запись о заявке — единственная защита от повторного
-- переноса. Откат этапа 2 допустим только до первого claim (до выпуска этапа 4).
-- Триггер на public.sync_records удаляется — legacy-таблица возвращается в исходное состояние.
begin;

do $$
begin
  if to_regclass('public.legacy_claims') is not null and exists (select 1 from public.legacy_claims) then
    raise exception 'rollback stopped: public.legacy_claims is not empty (partitions already moved)';
  end if;
end $$;

drop function if exists public.claim_legacy_partition(text);
drop trigger if exists sync_records_guard_claimed on public.sync_records;
drop function if exists app_private.sync_records_guard_claimed();
drop function if exists app_private.legacy_lock_key(text);
drop table if exists public.legacy_claims;

commit;
