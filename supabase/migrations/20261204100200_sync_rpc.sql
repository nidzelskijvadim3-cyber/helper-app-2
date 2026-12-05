-- 20261204100200_sync_rpc.sql
-- Этап 2. Только добавления. Откат: supabase/rollback/20261204100200_sync_rpc_down.sql
--
-- RPC синхронизации из tech spec §6.2: sync_push(records jsonb), sync_pull(since bigint, lim int).
--
-- SECURITY INVOKER (как в ADR-0002): функция выполняется с правами вызывающего (authenticated),
-- поэтому RLS user_records остаётся единственным местом проверки прав. Ошибка в теле функции
-- не может открыть чужие строки: Postgres сам отфильтрует их политиками. user_id всегда берётся
-- из auth.uid(), из аргументов — никогда.
-- search_path = '' — все имена в теле квалифицированы схемой (защита от подмены объектов).
--
-- Единицы: u — миллисекунды клиента (HLC, Date.now()), srv — микросекунды сервера.

begin;

create or replace function public.sync_push(records jsonb)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
set statement_timeout = '10s'
set lock_timeout = '5s'
as $$
declare
  uid        uuid   := auth.uid();
  -- ограничение «метки из будущего»: u <= now + 5 мин (ADR-0003 п. 2)
  max_u      bigint := ((extract(epoch from now()) + 300) * 1000)::bigint;
  rec        jsonb;
  r_k        text;
  r_t        text;
  r_u        bigint;
  r_d        boolean;
  r_data     jsonb;
  n          int;
  accepted   int    := 0;
  skipped    int    := 0;
  rejected   jsonb  := '[]'::jsonb;
  db_full    boolean;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if records is null or jsonb_typeof(records) <> 'array' then
    raise exception 'bad_request' using errcode = '22023', detail = 'records must be a JSON array';
  end if;
  if jsonb_array_length(records) > 200 then
    raise exception 'too_many' using errcode = '22023', detail = 'max 200 records per call';
  end if;
  -- клиент режет пачки по 3 000 000 символов JSON (batchBySize); запас на пробелы jsonb::text и UTF-8
  if octet_length(records::text) > 4 * 1024 * 1024 then
    raise exception 'too_large_batch' using errcode = '22023', detail = 'max 4 MiB per call';
  end if;
  -- 400 MiB = 80% базы Free (500 MB, https://supabase.com/pricing): дальше только надгробия
  db_full := pg_database_size(current_database()) > 400 * 1024 * 1024;

  for rec in select value from jsonb_array_elements(records)
  loop
    r_k := case when jsonb_typeof(rec -> 'k') = 'string' then rec ->> 'k' end;
    r_t := case when jsonb_typeof(rec -> 't') = 'string' then rec ->> 't' end;

    -- формат ключа: i:|n:|f:|c:|t:|m:<id>, s:<имя>, p:<docId>:<idx>; тип = первая буква ключа
    if r_k is null or r_t is null
       or r_k !~ '^(?:[inftcm]:[A-Za-z0-9._-]{1,64}|s:[a-z_]{1,32}|p:[A-Za-z0-9._-]{1,64}:[0-9]{1,6})$'
       or r_t <> left(r_k, 1) then
      rejected := rejected || jsonb_build_object('k', coalesce(r_k, ''), 'code', 'bad_key');
      continue;
    end if;

    -- u: целое число миллисекунд, 0 <= u < 2^53 (NaN, дроби, строки, отрицательные — bad_value)
    -- проверки вложены, а не через OR: порядок вычисления OR в SQL не гарантирован, а приведение
    -- строки к numeric упало бы с ошибкой
    if coalesce(jsonb_typeof(rec -> 'u'), '') <> 'number' then
      rejected := rejected || jsonb_build_object('k', r_k, 'code', 'bad_value');
      continue;
    end if;
    if (rec ->> 'u')::numeric <> trunc((rec ->> 'u')::numeric)
       or (rec ->> 'u')::numeric < 0
       or (rec ->> 'u')::numeric > 9007199254740991 then
      rejected := rejected || jsonb_build_object('k', r_k, 'code', 'bad_value');
      continue;
    end if;
    r_u := (rec ->> 'u')::bigint;
    if r_u > max_u then
      rejected := rejected || jsonb_build_object('k', r_k, 'code', 'clock_skew');
      continue;
    end if;

    if rec ? 'd' and jsonb_typeof(rec -> 'd') not in ('boolean', 'null') then
      rejected := rejected || jsonb_build_object('k', r_k, 'code', 'bad_value');
      continue;
    end if;
    r_d := coalesce((rec ->> 'd')::boolean, false);
    r_data := case when r_d or jsonb_typeof(rec -> 'data') = 'null' then null else rec -> 'data' end;

    if r_data is not null and octet_length(r_data::text) > 1024 * 1024 then
      rejected := rejected || jsonb_build_object('k', r_k, 'code', 'too_large');
      continue;
    end if;

    -- глобальный предохранитель по фактическому размеру базы: надгробия проходят всегда
    if db_full and not r_d then
      rejected := rejected || jsonb_build_object('k', r_k, 'code', 'quota_global');
      continue;
    end if;

    -- атомарный LWW: побеждает строго больший u; равный u — пропуск (как в /api/sync)
    -- квота пользователя (AFTER-триггер) отклоняет только эту запись, остальные пачки идут дальше
    begin
      insert into public.user_records as r (user_id, k, t, u, d, data)
      values (uid, r_k, r_t, r_u, r_d, r_data)
      on conflict (user_id, k) do update
        set t = excluded.t, u = excluded.u, d = excluded.d, data = excluded.data
        where excluded.u > r.u;
      get diagnostics n = row_count;
      if n > 0 then accepted := accepted + 1; else skipped := skipped + 1; end if;
    exception when raise_exception then
      if sqlerrm in ('quota_exceeded', 'quota_global') then
        rejected := rejected || jsonb_build_object('k', r_k, 'code', sqlerrm);
      else
        raise;
      end if;
    end;
  end loop;

  return jsonb_build_object('accepted', accepted, 'skipped', skipped, 'rejected', rejected);
end;
$$;

comment on function public.sync_push(jsonb) is
  'Запись пачки (<= 200, <= 4 MiB) в user_records текущего пользователя, атомарный LWW по u. Ответ {accepted, skipped, rejected:[{k, code}]}; code: bad_key | bad_value | clock_skew | too_large | quota_exceeded | quota_global. statement_timeout 10 s (ADR-0010 D2).';

create or replace function public.sync_pull(since bigint default 0, lim int default 200)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  uid      uuid   := auth.uid();
  cap      int    := least(greatest(coalesce(lim, 200), 1), 200);
  max_size bigint := 3 * 1024 * 1024;
  row_     record;
  item     jsonb;
  sz       bigint;
  total    bigint := 0;
  cnt      int    := 0;
  out_     jsonb  := '[]'::jsonb;
  last_    bigint := coalesce(since, 0);
  more     boolean := false;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  for row_ in
    select r.k, r.t, r.u, r.srv, r.d, r.data
      from public.user_records r
     where r.user_id = uid and r.srv > coalesce(since, 0)
     order by r.srv
     limit cap + 1
  loop
    if cnt >= cap then more := true; exit; end if;
    item := jsonb_build_object('k', row_.k, 't', row_.t, 'u', row_.u, 'srv', row_.srv, 'd', row_.d, 'data', row_.data);
    sz := octet_length(item::text);
    if cnt > 0 and total + sz > max_size then more := true; exit; end if;
    out_ := out_ || jsonb_build_array(item);
    total := total + sz;
    cnt := cnt + 1;
    last_ := row_.srv;
  end loop;

  return jsonb_build_object('records', out_, 'last', last_, 'more', more);
end;
$$;

comment on function public.sync_pull(bigint, int) is
  'Чтение своих записей с srv > since по возрастанию srv: <= lim (max 200) и ~<= 3 MiB. Ответ {records, last, more}. Клиент запрашивает since = last − 120 000 000 (перекрытие 120 с, ADR-0003).';

revoke all on function public.sync_push(jsonb)        from public, anon;
revoke all on function public.sync_pull(bigint, int)  from public, anon;
grant execute on function public.sync_push(jsonb)       to authenticated, service_role;
grant execute on function public.sync_pull(bigint, int) to authenticated, service_role;

commit;
