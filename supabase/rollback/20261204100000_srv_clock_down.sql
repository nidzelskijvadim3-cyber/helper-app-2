-- Откат 20261204100000_srv_clock.sql. Последний в цепочке откатов.
-- drop schema без cascade: если в app_private остались чужие объекты, откат остановится.
begin;

drop function if exists app_private.next_srv();
drop table if exists app_private.srv_clock;
drop schema if exists app_private;

commit;
