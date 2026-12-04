-- Откат 20261204100200_sync_rpc.sql. Данные не затрагиваются.
begin;

drop function if exists public.sync_push(jsonb);
drop function if exists public.sync_pull(bigint, int);

commit;
