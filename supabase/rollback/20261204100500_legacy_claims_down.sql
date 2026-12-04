-- Откат 20261204100500_legacy_claims.sql.
-- Если хотя бы один раздел уже заявлен (legacy_claims не пуста), откат останавливается: заявка —
-- единственная защита от записи старых клиентов в замороженный раздел. Строки sync_records claim
-- не удаляет (копирует), поэтому legacy-данные при откате не страдают.
-- Права anon/authenticated на sync_records возвращаются к значениям Supabase по умолчанию (как было до миграции).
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
drop function if exists app_private.hmac_sha256(bytea, bytea);
drop function if exists app_private.legacy_lock_key(text);
drop table if exists public.legacy_claim_log;
drop table if exists public.legacy_claims;

grant all on table public.sync_records to anon, authenticated;

commit;
