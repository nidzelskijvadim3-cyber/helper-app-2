-- Проверка RLS и RPC на ТЕСТОВОМ проекте Supabase после применения миграций этапа 2.
-- НЕ запускать на production. Всё выполняется в одной транзакции и в конце откатывается (rollback):
-- после запуска в базе ничего не остаётся.
--
-- Подготовка: Dashboard тестового проекта → Authentication → Users → Add user — создать двух
-- пользователей (любые тестовые адреса). Скопировать их UUID и вставить ниже вместо
-- 00000000-0000-0000-0000-00000000000a и ...0b (по два раза каждый, Ctrl+H).
-- Ожидаемый результат: в конце строка 'ALL CHECKS PASSED'. Любая ошибка — остановка с текстом
-- 'CHECK FAILED: ...' и номером проверки.

begin;

-- 1. A пишет запись через RPC
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', true);
set local role authenticated;
do $$
declare r jsonb;
begin
  r := public.sync_push(jsonb_build_array(jsonb_build_object('k', 'i:smoke', 't', 'i', 'u', (extract(epoch from now()) * 1000)::bigint, 'data', jsonb_build_object('who', 'A'))));
  if (r ->> 'accepted')::int <> 1 then raise exception 'CHECK FAILED 1: sync_push A %', r; end if;
  r := public.sync_pull(0, 200);
  if jsonb_array_length(r -> 'records') < 1 then raise exception 'CHECK FAILED 1: sync_pull A %', r; end if;
end $$;
reset role;

-- 2. B не видит и не меняет запись A
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', true);
set local role authenticated;
do $$
declare r jsonb; n int;
begin
  r := public.sync_pull(0, 200);
  if exists (select 1 from jsonb_array_elements(r -> 'records') e where e -> 'data' ->> 'who' = 'A') then
    raise exception 'CHECK FAILED 2: B sees A via sync_pull';
  end if;
  select count(*) into n from public.user_records where k = 'i:smoke' and data ->> 'who' = 'A';
  if n <> 0 then raise exception 'CHECK FAILED 2: B sees A via table'; end if;
  update public.user_records set data = '{"who":"B"}' where data ->> 'who' = 'A';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'CHECK FAILED 2: B updated A rows'; end if;
  begin
    insert into public.user_records (user_id, k, t, u, data) values ('00000000-0000-0000-0000-00000000000a', 'i:x', 'i', 1, '{}');
    raise exception 'CHECK FAILED 2: B inserted row for A';
  exception when insufficient_privilege then null;  -- 42501: RLS отказал, как и должно быть
  end;
  if exists (select 1 from storage.objects where bucket_id = 'pages' and name like '00000000-0000-0000-0000-00000000000a/%') then
    raise exception 'CHECK FAILED 2: B sees A files';
  end if;
end $$;
reset role;

-- 3. anon: нет доступа к таблицам и RPC
select set_config('request.jwt.claim.sub', '', true);
set local role anon;
do $$
begin
  begin
    perform 1 from public.user_records;
    raise exception 'CHECK FAILED 3: anon can select user_records';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sync_pull(0, 1);
    raise exception 'CHECK FAILED 3: anon can call sync_pull';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.sync_records;
    raise exception 'CHECK FAILED 3: anon can select sync_records';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- 3b. authenticated не вызывает claim (S-1) и не регистрирует произвольный endpoint (S-2)
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', true);
set local role authenticated;
do $$
begin
  begin
    perform public.claim_legacy_partition('00000000-0000-0000-0000-00000000000a', repeat('a', 64));
    raise exception 'CHECK FAILED 3b: authenticated can call claim_legacy_partition';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.push_subscriptions (endpoint, p256dh, auth) values ('https://attacker.example/x', repeat('B', 87), repeat('a', 22));
    raise exception 'CHECK FAILED 3b: arbitrary push endpoint accepted';
  exception when check_violation then null;
  end;
end $$;
reset role;

-- 4. srv назначен базой и в шкале микросекунд
do $$
declare s bigint;
begin
  select srv into s from public.user_records where k = 'i:smoke' and user_id = '00000000-0000-0000-0000-00000000000a';
  if s is null or abs(s - (extract(epoch from now()) * 1000000)::bigint) > 600000000 then
    raise exception 'CHECK FAILED 4: srv = %', s;
  end if;
end $$;

select 'ALL CHECKS PASSED' as result;
rollback;
