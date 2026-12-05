-- Откат 20261204100600_push_reminders.sql. Применять в обратном порядке миграций.
-- Деструктивно: удаляет таблицы push_subscriptions и reminders. Если в них есть строки, откат
-- останавливается (данные пересоздаются клиентами, но удалять их молча нельзя). Чтобы откатить
-- осознанно, сначала очистите таблицы отдельным запросом после согласия CEO.
begin;

do $$
begin
  if to_regclass('public.reminders') is not null and exists (select 1 from public.reminders) then
    raise exception 'rollback stopped: public.reminders is not empty';
  end if;
  if to_regclass('public.push_subscriptions') is not null and exists (select 1 from public.push_subscriptions) then
    raise exception 'rollback stopped: public.push_subscriptions is not empty';
  end if;
end $$;

drop function if exists public.claim_due_reminders(int);
drop function if exists public.push_subscribe(text, text, text, text);
drop function if exists public.reminders_replace(timestamptz, timestamptz, jsonb);
drop table if exists public.reminders;
drop table if exists public.push_subscriptions;
drop function if exists app_private.push_subscriptions_cap();

commit;
