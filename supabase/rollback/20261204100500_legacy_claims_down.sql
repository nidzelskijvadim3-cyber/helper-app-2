-- Откат 20261204100500_legacy_claims.sql.
-- Если хотя бы один раздел уже заявлен (legacy_claims не пуста), откат останавливается: заявка —
-- единственная защита от записи старых клиентов в замороженный раздел. Строки sync_records claim
-- не удаляет (копирует), поэтому legacy-данные при откате не страдают.
-- R-8: права anon/authenticated на sync_records откат НЕ возвращает. Клиентам таблица не нужна
-- ни до, ни после этапа 2 (/api/sync работает с секретным ключом); откат не должен расширять права.
-- Поэтому после отката ACL sync_records отличается от исходного только отсутствием этих прав.
-- Секрет Vault legacy_claim_hmac_key откат не трогает: удалите его вручную, если этап отменяется совсем.
begin;

do $$
begin
  if to_regclass('public.legacy_claims') is not null and exists (select 1 from public.legacy_claims) then
    raise exception 'rollback stopped: public.legacy_claims is not empty (partitions already claimed)';
  end if;
end $$;

drop function if exists public.claim_legacy_partition(uuid, text);
drop function if exists public.claim_legacy_partition(text);
drop function if exists public.legacy_partition_status(text);
drop trigger if exists sync_records_guard_claimed on public.sync_records;
drop function if exists app_private.sync_records_guard_claimed();
drop function if exists app_private.legacy_log(uuid, text, text, int, int, int);
drop function if exists app_private.legacy_acc_hmac(text);
drop function if exists app_private.legacy_key_state();
drop function if exists app_private.legacy_key_fp();
drop function if exists app_private.hmac_sha256(bytea, bytea);
drop function if exists app_private.legacy_lock_key(text);
drop table if exists app_private.legacy_key_check;
drop table if exists public.legacy_claim_log;
drop table if exists public.legacy_claims;

commit;
