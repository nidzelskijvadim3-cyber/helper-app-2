-- Откат 20261204100700_stage7_cron.sql (этап 7). НЕ ПРОВЕРЕНО: в PGlite нет pg_cron/pg_net/Vault.
-- S-9: снимаются только свои задачи. Расширения pg_cron и pg_net НЕ удаляются: на них могут
-- опираться другие задачи (например, сборка мусора Storage этапа 5); выключить их можно вручную,
-- если select * from cron.job пуст. Секреты dispatch удаляются из Vault.
-- После отката владелец ротирует PUSH_DISPATCH_SECRET в Vercel (старое значение считать скомпрометированным).
begin;

select cron.unschedule(jobname) from cron.job where jobname in ('push-dispatch', 'daily-cleanup');

drop function if exists app_private.push_dispatch_if_due();
drop function if exists app_private.daily_cleanup();

delete from vault.secrets where name in ('push_dispatch_secret', 'push_dispatch_url');

commit;
