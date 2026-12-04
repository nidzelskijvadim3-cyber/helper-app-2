-- Откат 20261204100700_stage7_cron.sql (этап 7). НЕ ПРОВЕРЕНО: в PGlite нет pg_cron/pg_net.
-- Расширения до этапа 7 не были включены, поэтому откат их выключает. Секреты Vault не трогает.
begin;

select cron.unschedule(jobname) from cron.job where jobname in ('push-dispatch', 'daily-cleanup');

drop function if exists app_private.push_dispatch_if_due();
drop function if exists app_private.daily_cleanup();

drop extension if exists pg_net;
drop extension if exists pg_cron;

commit;
