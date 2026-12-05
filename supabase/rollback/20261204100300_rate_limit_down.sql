-- Откат 20261204100300_rate_limit.sql. Счётчики лимитов — временные данные, их потеря безопасна.
begin;

drop function if exists public.rate_limit_hit(text);
drop function if exists public.rate_limit_hit(text, int, int);
drop table if exists public.rate_counters;
drop table if exists app_private.rate_global;
drop table if exists app_private.rate_limits;

commit;
