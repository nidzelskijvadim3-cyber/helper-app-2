-- 20261204100700_stage7_cron.sql — ЭТАП 7, ПОКА НЕ ПРИМЕНЯТЬ.
-- Лежит в supabase/pending/, а не в supabase/migrations/, чтобы его не применил ни владелец по
-- инструкции этапа 2, ни Supabase CLI. На этапе 7: перенести в migrations/ (имя можно обновить
-- на актуальную дату), сначала применить на тестовом проекте.
-- Откат: supabase/rollback/20261204100700_stage7_cron_down.sql
--
-- НЕ ПРОВЕРЕНО: в тестовом стенде PGlite нет расширений pg_cron и pg_net, Vault тоже нет.
-- Доступность pg_cron/pg_net на Free подтверждает spike S4 (tech spec §10).
--
-- Предусловия (владелец, этап 7):
--   1. Vault: секреты push_dispatch_url (https://<prod>/api/push/dispatch) и push_dispatch_secret
--      (32 случайных байта, то же значение, что PUSH_DISPATCH_SECRET в Vercel). Создаются в
--      Dashboard → Project Settings → Vault или select vault.create_secret('<значение>', '<имя>');
--      значения в репозиторий и в эту миграцию НЕ попадают.
--   2. Маршрут /api/push/dispatch выложен (backend-developer, этап 7).
--
-- Источники: https://supabase.com/docs/guides/cron , https://supabase.com/docs/guides/database/extensions/pg_net ,
-- https://supabase.com/docs/guides/database/vault

begin;

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net  with schema extensions;

-- Раз в минуту: вызвать диспетчер, только если есть что отправлять (пустые минуты не тратят Vercel).
create or replace function app_private.push_dispatch_if_due()
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  url    text;
  secret text;
begin
  if not exists (
    select 1 from public.reminders
     where status = 'pending' and fire_at <= now() and attempts < 3
  ) and not exists (
    select 1 from public.reminders
     where status = 'sending' and updated_at < now() - interval '5 minutes'
  ) then
    return;
  end if;

  select decrypted_secret into url    from vault.decrypted_secrets where name = 'push_dispatch_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'push_dispatch_secret';
  if url is null or secret is null then
    raise warning 'push_dispatch_if_due: vault secrets push_dispatch_url / push_dispatch_secret are missing';
    return;
  end if;

  perform net.http_post(
    url                  := url,
    headers              := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || secret),
    body                 := '{}'::jsonb,
    timeout_milliseconds := 10000
  );
end;
$$;
revoke all on function app_private.push_dispatch_if_due() from public;

-- Раз в сутки: хранение по tech spec §5.
create or replace function app_private.daily_cleanup()
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  -- отправленные, просроченные, неудачные напоминания — через 24 ч
  delete from public.reminders
   where status in ('sent', 'expired', 'failed') and updated_at < now() - interval '24 hours';
  -- надгробия синхронизации старше 90 дней (srv — микросекунды сервера)
  delete from public.user_records
   where d and srv < ((extract(epoch from now() - interval '90 days')) * 1000000)::bigint;
  -- устаревшие счётчики лимитов
  delete from public.rate_counters
   where window_start < now() - interval '2 days';
  -- Сборка мусора Storage (файлы без ссылок, ADR-0004) здесь НЕ делается: удалять файлы нужно
  -- через Storage API, а не SQL. Отдельная задача этапа 5.
end;
$$;
revoke all on function app_private.daily_cleanup() from public;

-- cron.schedule с именем задачи обновляет существующую задачу (идемпотентно)
select cron.schedule('push-dispatch', '* * * * *', 'select app_private.push_dispatch_if_due()');
select cron.schedule('daily-cleanup', '17 3 * * *', 'select app_private.daily_cleanup()');

commit;
