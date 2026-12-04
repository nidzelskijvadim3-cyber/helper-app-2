-- Откат 20261204100300_rate_limit.sql. Счётчики лимитов — временные данные, их потеря безопасна.
-- Порядок: сначала откат 20261204100500 (claim_legacy_partition вызывает rate_limit_hit).
begin;

drop function if exists public.rate_limit_hit(text, int, int);
drop table if exists public.rate_counters;

commit;
