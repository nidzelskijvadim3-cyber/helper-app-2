-- 20261204100000_srv_clock.sql
-- Этап 2 (foundation). Только добавления: legacy-таблица public.sync_records не меняется.
-- Откат: supabase/rollback/20261204100000_srv_clock_down.sql
--
-- Серверный порядковый номер srv для новой таблицы user_records (ADR-0002, ADR-0003).
-- srv назначает БД, а не память serverless-функции:
--   srv = greatest(микросекунды clock_timestamp(), предыдущий srv + 1)
-- Значение берётся из одной строки-счётчика через UPDATE ... RETURNING. Блокировка строки держится
-- до конца транзакции, поэтому транзакции, пишущие в user_records, получают srv строго в порядке
-- коммита: запись с меньшим srv не может стать видимой позже записи с большим srv.
-- Шкала остаётся «время в мкс», поэтому перекрытие курсора клиента (since − 120 с, ADR-0003)
-- и очистка надгробий по возрасту (srv < now − 90 дней) продолжают работать.
-- Цена: запись в user_records сериализуется (одна транзакция за раз). При ≤ 500 MAU и пачках
-- ≤ 200 записей это миллисекунды; если станет узким местом — заменить на sequence + перекрытие.

begin;

create schema if not exists app_private;
revoke all on schema app_private from public;
-- anon/authenticated не получают usage: объекты схемы не видны через PostgREST и напрямую.

create table if not exists app_private.srv_clock (
  id   boolean primary key default true check (id),
  last bigint  not null default 0 check (last >= 0)
);
comment on table app_private.srv_clock is
  'Одна строка: последний выданный srv для public.user_records. Меняется только функцией app_private.next_srv().';

insert into app_private.srv_clock (id, last) values (true, 0)
on conflict (id) do nothing;

create or replace function app_private.next_srv()
returns bigint
language sql
volatile
security definer
set search_path = ''
as $$
  update app_private.srv_clock
     set last = greatest(last + 1, (extract(epoch from clock_timestamp()) * 1000000)::bigint)
   where id
  returning last;
$$;
comment on function app_private.next_srv() is
  'Выдаёт следующий srv (мкс, строго возрастает, порядок = порядок коммита). security definer: вызывается из триггера под ролью authenticated, у которой нет прав на app_private.';

revoke all on function app_private.next_srv() from public;

commit;
