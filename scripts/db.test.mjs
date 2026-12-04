// Тесты миграций БД этапа 2 (database/schema.md). Запуск: node scripts/db.test.mjs
// Стенд: PGlite (Postgres в WASM) + заглушки Supabase (scripts/db/supabase-stubs.sql)
// + копия текущей production-схемы sync_records (scripts/db/legacy-schema.sql).
// Данные — пример / заглушка, реальных персональных данных нет.
// Ограничения стенда: одно соединение (настоящей параллельности транзакций нет), нет PostgREST,
// Storage API, pg_cron, pg_net, Vault. Что из-за этого не проверено — в database/schema.md §9.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const ROOT = new URL('../', import.meta.url);
const read = p => readFileSync(new URL(p, ROOT), 'utf8');
const MIG_DIR = 'supabase/migrations/', RB_DIR = 'supabase/rollback/';
const UPS = readdirSync(new URL(MIG_DIR, ROOT)).filter(f => /^\d{14}_[a-z0-9_]+\.sql$/.test(f)).sort();
const DOWNS = UPS.map(f => f.replace(/\.sql$/, '_down.sql')).reverse();
const STUBS = read('scripts/db/supabase-stubs.sql');
const LEGACY = read('scripts/db/legacy-schema.sql');

const sha = s => createHash('sha256').update(s).digest('hex');
const ACC_A = sha('example-partition-A');   // заглушка «аккаунта» acc (64 hex)
const ACC_EMPTY_ROWS = sha('never-synced');
const HASH = sha('image-bytes');

// ---------- стенд ----------
async function seedLegacy(db) {
  const rows = [
    [ACC_A, 'i:1', 'i', 1000, 1_700_000_000_000_001, false, { id: 1, t: 'Задача-приклад' }],
    [ACC_A, 'n:2', 'n', 1000, 1_700_000_000_000_002, false, { id: 2, t: 'Нотатка-приклад' }],
    [ACC_A, 's:settings', 's', 1000, 1_700_000_000_000_003, false, { cap: [4], start: 7 }],
    [ACC_A, 'm:10', 'm', 1000, 1_700_000_000_000_004, false, { id: 10, name: 'Зошит' }],
    [ACC_A, 'p:10:00000', 'p', 1000, 1_700_000_000_000_005, false, { w: 800, strokes: [] }],
    [ACC_A, 'c:3', 'c', 900, 1_700_000_000_000_006, true, null],
    ['', 'i:5', 'i', 1000, 1_700_000_000_000_007, false, { id: 5, t: 'Спільний розділ' }],
    ['', 's:settings', 's', 1000, 1_700_000_000_000_008, false, { cap: [3] }],
  ];
  for (const r of rows) {
    await db.query('insert into public.sync_records (acc, k, t, u, srv, d, data) values ($1,$2,$3,$4,$5,$6,$7)',
      [r[0], r[1], r[2], r[3], r[4], r[5], r[6] === null ? null : JSON.stringify(r[6])]);
  }
}

let BASE = null; // снимок каталога данных после заглушек + legacy (ускоряет создание стендов)
async function legacyDb() {
  if (!BASE) {
    const db = await PGlite.create();
    await db.exec(STUBS); await db.exec(LEGACY); await seedLegacy(db);
    BASE = await db.dumpDataDir('none'); await db.close();
  }
  return PGlite.create({ loadDataDir: BASE });
}
async function applyUps(db) { for (const f of UPS) await db.exec(read(MIG_DIR + f)); }
async function applyDowns(db) {
  for (const f of DOWNS) {
    assert.ok(existsSync(new URL(RB_DIR + f, ROOT)), 'нет файла отката ' + f);
    await db.exec(read(RB_DIR + f));
  }
}
async function migratedDb() { const db = await legacyDb(); await applyUps(db); return db; }

async function newUser(db, extra = {}) {
  const id = randomUUID();
  await db.query('insert into auth.users (id, email, is_anonymous) values ($1, $2, $3)', [id, id.slice(0, 8) + '@example.test', !!extra.anonymous]);
  return id;
}

// Выполнить fn под ролью (anon | authenticated | service_role) с JWT sub = uid, как PostgREST.
async function as(db, role, uid, fn) {
  return db.transaction(async tx => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', $2, true)`, [uid || '', role]);
    await tx.exec(`set local role ${role}`);
    return fn({ q: async (sql, params) => (await tx.query(sql, params)).rows });
  });
}
const rpc = (db, role, uid, sql, params) => as(db, role, uid, t => t.q(sql, params)).then(r => r[0]);
async function rejects(promise, re, msg) {
  try { await promise; } catch (e) { if (re) assert.match(e.message, re, msg); return e; }
  assert.fail('ожидалась ошибка: ' + (msg || re));
}

// Эмуляция текущего app/api/sync/route.js (PostgREST + секретный ключ = service_role).
const legacy = {
  pull: (db, acc, since) => as(db, 'service_role', '', t => t.q(
    'select k,t,u,srv,d,data from public.sync_records where acc = $1 and srv > $2 order by srv asc limit 100', [acc, since])),
  push: (db, acc, recs, srvBase) => as(db, 'service_role', '', async t => {
    const ex = {};
    for (const x of await t.q('select k,u from public.sync_records where acc = $1 and k = any($2)', [acc, recs.map(r => r.k)])) ex[x.k] = Number(x.u);
    const fresh = recs.filter(r => !(r.k in ex) || r.u > ex[r.k]);
    let srv = srvBase;
    for (const r of fresh) {
      await t.q(`insert into public.sync_records (acc,k,t,u,srv,d,data) values ($1,$2,$3,$4,$5,$6,$7)
                 on conflict (acc,k) do update set k=excluded.k, t=excluded.t, u=excluded.u, srv=excluded.srv, d=excluded.d, data=excluded.data`,
        [acc, r.k, r.t.slice(0, 2), r.u, ++srv, !!r.d, r.d ? null : JSON.stringify(r.data)]);
    }
    return { accepted: fresh.length, skipped: recs.length - fresh.length };
  }),
};

async function snapshot(db) {
  const q = async s => (await db.query(s)).rows;
  const ns = `('public','storage','auth','app_private')`;
  return {
    schemas: await q(`select nspname from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema' order by 1`),
    columns: await q(`select table_schema, table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema in ${ns} order by 1,2,3`),
    constraints: await q(`select n.nspname, c.conrelid::regclass::text rel, c.conname, pg_get_constraintdef(c.oid) def from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname in ${ns} order by 1,2,3`),
    indexes: await q(`select schemaname, tablename, indexname, indexdef from pg_indexes where schemaname in ${ns} order by 1,2,3`),
    policies: await q(`select schemaname, tablename, policyname, cmd, roles::text, qual, with_check from pg_policies order by 1,2,3`),
    functions: await q(`select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) args, p.prosecdef, p.proconfig::text cfg, p.proacl::text acl from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ${ns} order by 1,2,3`),
    triggers: await q(`select tgrelid::regclass::text rel, tgname from pg_trigger where not tgisinternal order by 1,2`),
    relations: await q(`select n.nspname, c.relname, c.relkind, c.relrowsecurity, c.relacl::text acl from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ${ns} and c.relkind in ('r','v','S') order by 1,2`),
    buckets: await q(`select id, public, file_size_limit, allowed_mime_types from storage.buckets order by 1`),
    legacyData: await q(`select acc, k, t, u::text, srv::text, d, data from public.sync_records order by acc, k`),
  };
}

// ---------- тесты ----------
let n = 0, failed = 0;
const results = [];
async function test(name, fn) {
  const t0 = Date.now();
  try { await fn(); n++; console.log(`ok ${n} - ${name} (${Date.now() - t0} ms)`); }
  catch (e) { failed++; console.log(`not ok - ${name}\n  ${(e && e.stack || e).toString().split('\n').slice(0, 6).join('\n  ')}`); }
  results.push(name);
}

await test('миграции применяются к копии текущей схемы и идемпотентны (повторное применение без ошибок и без изменений)', async () => {
  const db = await legacyDb();
  const before = await snapshot(db);
  await applyUps(db);
  const once = await snapshot(db);
  await applyUps(db);
  const twice = await snapshot(db);
  assert.deepEqual(twice, once);
  assert.deepEqual(once.legacyData, before.legacyData, 'данные sync_records не изменились');
  // legacy-таблица: колонки, PK, индексы, RLS — те же; добавлен только триггер-защита
  for (const key of ['columns', 'constraints', 'indexes']) {
    const pick = rows => rows.filter(r => JSON.stringify(r).includes('sync_records'));
    assert.deepEqual(pick(once[key]), pick(before[key]), key + ' sync_records');
  }
  assert.deepEqual(once.triggers.filter(t => t.rel === 'sync_records').map(t => t.tgname), ['sync_records_guard_claimed']);
  await db.close();
});

await test('старый путь (service_role → sync_records) после миграций работает как прежде', async () => {
  const scenario = async db => {
    const out = [];
    out.push(await legacy.pull(db, ACC_A, 0));
    out.push(await legacy.push(db, ACC_A, [{ k: 'i:1', t: 'i', u: 2000, data: { id: 1, t: 'нове' } }, { k: 'i:1', t: 'i', u: 1, data: {} }, { k: 'f:9', t: 'f', u: 2000, data: { id: 9 } }], 1_800_000_000_000_000));
    out.push(await legacy.push(db, '', [{ k: 'n:7', t: 'n', u: 3000, data: { id: 7 } }, { k: 'i:5', t: 'i', u: 10, data: {} }], 1_800_000_000_000_100));
    out.push(await legacy.push(db, sha('new-partition'), [{ k: 'i:1', t: 'i', u: 5, data: { id: 1 } }], 1_800_000_000_000_200));
    out.push(await legacy.pull(db, ACC_A, 1_700_000_000_000_003));
    out.push(await legacy.pull(db, '', 0));
    out.push((await db.query('select acc,k,t,u::text,srv::text,d,data from public.sync_records order by acc,k')).rows);
    return out;
  };
  const a = await legacyDb(); const before = await scenario(a); await a.close();
  const b = await migratedDb(); const after = await scenario(b);
  assert.deepEqual(after, before);
  // а для клиента с publishable-ключом legacy-таблица по-прежнему пуста
  for (const role of ['anon', 'authenticated']) {
    const rows = await as(b, role, role === 'anon' ? '' : randomUUID(), t => t.q('select * from public.sync_records'));
    assert.equal(rows.length, 0, role);
  }
  await b.close();
});

await test('sync_push / sync_pull: LWW, srv назначает БД, валидация записей', async () => {
  const db = await migratedDb(); const A = await newUser(db);
  const now = Date.now();
  let r = await rpc(db, 'authenticated', A, 'select public.sync_push($1::jsonb) r', [JSON.stringify([
    { k: 'i:1', t: 'i', u: now, d: false, data: { id: 1 } },
    { k: 'p:10:00001', t: 'p', u: now, data: { w: 1 } },
    { k: 's:ui', t: 's', u: now, data: { theme: 'x' } },
    { k: 'c:5', t: 'c', u: now, d: true, data: { ignored: true } },
    { k: 'x:1', t: 'x', u: now, data: {} },
    { k: 'i:2', t: 'n', u: now, data: {} },
    { k: 'i:3', t: 'i', u: now + 10 * 60 * 1000, data: {} },
    { k: 'i:4', t: 'i', u: -1, data: {} },
    { k: 'i:5', t: 'i', u: 1.5, data: {} },
    { k: 'i:6', t: 'i', u: 'abc', data: {} },
    { k: 'i:7', t: 'i', data: {} },
    { k: 'i:8', t: 'i', u: now, data: { big: 'x'.repeat(1024 * 1024) } },
    { k: 'i:9', t: 'i', u: now, srv: 1, user_id: randomUUID(), data: { id: 9 } },
  ])]);
  r = r.r;
  assert.equal(r.accepted, 5); assert.equal(r.skipped, 0);
  assert.deepEqual(r.rejected, [
    { k: 'x:1', code: 'bad_key' }, { k: 'i:2', code: 'bad_key' }, { k: 'i:3', code: 'clock_skew' },
    { k: 'i:4', code: 'bad_value' }, { k: 'i:5', code: 'bad_value' }, { k: 'i:6', code: 'bad_value' },
    { k: 'i:7', code: 'bad_value' }, { k: 'i:8', code: 'too_large' },
  ]);
  // LWW: меньший и равный u пропускаются, больший принимается
  r = (await rpc(db, 'authenticated', A, 'select public.sync_push($1::jsonb) r', [JSON.stringify([
    { k: 'i:1', t: 'i', u: now - 1, data: { id: 1, old: true } }, { k: 'n:1', t: 'n', u: now, data: { id: 1 } }])])).r;
  assert.deepEqual([r.accepted, r.skipped], [1, 1]);
  r = (await rpc(db, 'authenticated', A, 'select public.sync_push($1::jsonb) r', [JSON.stringify([
    { k: 'i:1', t: 'i', u: now, data: { id: 1, same: true } }])])).r;
  assert.deepEqual([r.accepted, r.skipped], [0, 1]);
  r = (await rpc(db, 'authenticated', A, 'select public.sync_push($1::jsonb) r', [JSON.stringify([
    { k: 'i:1', t: 'i', u: now + 1, data: { id: 1, v: 2 } }])])).r;
  assert.equal(r.accepted, 1);
  const pull = (await rpc(db, 'authenticated', A, 'select public.sync_pull(0, 200) r')).r;
  assert.equal(pull.more, false);
  const byK = Object.fromEntries(pull.records.map(x => [x.k, x]));
  assert.deepEqual(byK['i:1'].data, { id: 1, v: 2 });
  assert.equal(byK['c:5'].d, true); assert.equal(byK['c:5'].data, null);
  assert.deepEqual(byK['i:9'].data, { id: 9 });
  assert.ok(byK['i:9'].srv > 1, 'srv из запроса игнорируется');
  assert.equal(pull.last, Math.max(...pull.records.map(x => x.srv)));
  // ограничения пачки
  await rejects(rpc(db, 'authenticated', A, 'select public.sync_push($1::jsonb)', [JSON.stringify(Array.from({ length: 201 }, (_, i) => ({ k: 'i:' + i, t: 'i', u: 1, data: {} })))]), /too_many/);
  await rejects(rpc(db, 'authenticated', A, `select public.sync_push('{}'::jsonb)`), /bad_request/);
  // постраничный pull по lim
  const p1 = (await rpc(db, 'authenticated', A, 'select public.sync_pull(0, 2) r')).r;
  assert.equal(p1.records.length, 2); assert.equal(p1.more, true);
  const p2 = (await rpc(db, 'authenticated', A, 'select public.sync_pull($1, 200) r', [p1.last])).r;
  assert.equal(p1.records.length + p2.records.length, pull.records.length);
  await db.close();
});

await test('пользователь A не читает и не пишет данные B: таблица, RPC', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db);
  const now = Date.now();
  await rpc(db, 'authenticated', A, 'select public.sync_push($1::jsonb)', [JSON.stringify([{ k: 'i:1', t: 'i', u: now, data: { secret: 'A' } }])]);
  // B через RPC видит только своё (пусто)
  assert.equal((await rpc(db, 'authenticated', B, 'select public.sync_pull(0, 200) r')).r.records.length, 0);
  // B напрямую через таблицу
  assert.equal((await as(db, 'authenticated', B, t => t.q('select * from public.user_records'))).length, 0);
  await rejects(as(db, 'authenticated', B, t => t.q(`insert into public.user_records (user_id,k,t,u,data) values ($1,'i:2','i',1,'{}')`, [A])), /row-level security/);
  const upd = await as(db, 'authenticated', B, t => t.q(`update public.user_records set data = '{"hacked":1}' where user_id = $1 returning k`, [A]));
  assert.equal(upd.length, 0);
  await rejects(as(db, 'authenticated', B, t => t.q('delete from public.user_records')), /permission denied/);
  // B пишет тот же ключ — получает свою строку, строка A не тронута
  await rpc(db, 'authenticated', B, 'select public.sync_push($1::jsonb)', [JSON.stringify([{ k: 'i:1', t: 'i', u: now + 1, data: { secret: 'B' } }])]);
  const rowsA = (await rpc(db, 'authenticated', A, 'select public.sync_pull(0, 200) r')).r.records;
  assert.deepEqual(rowsA.map(x => x.data), [{ secret: 'A' }]);
  // смена владельца своей строки на чужого запрещена
  await rejects(as(db, 'authenticated', B, t => t.q(`update public.user_records set user_id = $1`, [A])), /row-level security/);
  // rate_counters, legacy_claims — закрыты для клиента
  await rejects(as(db, 'authenticated', A, t => t.q('select * from public.rate_counters')), /permission denied/);
  await rejects(as(db, 'authenticated', A, t => t.q('select * from public.legacy_claims')), /permission denied/);
  await db.close();
});

await test('Storage pages: свой префикс — да, чужой — нет; storage_usage считает только своё', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db);
  const b = (await db.query(`select * from storage.buckets where id = 'pages'`)).rows[0];
  assert.equal(b.public, false); assert.equal(Number(b.file_size_limit), 10485760);
  assert.deepEqual(b.allowed_mime_types, ['image/jpeg', 'image/png', 'image/webp']);
  const ins = (uid, name, size = 100) => as(db, 'authenticated', uid, t => t.q(
    `insert into storage.objects (bucket_id, name, owner, metadata) values ('pages', $1, $2, $3) returning id`, [name, uid, JSON.stringify({ size })]));
  await ins(A, `${A}/${HASH}.jpg`, 1000);
  await ins(B, `${B}/${HASH}.png`, 50);
  await rejects(ins(B, `${A}/${sha('x')}.jpg`), /row-level security/, 'B пишет в папку A');
  await rejects(ins(A, `${A}/not-a-hash.jpg`), /row-level security/, 'имя не sha256');
  await rejects(ins(A, `${A}/${sha('y')}.gif`), /row-level security/, 'расширение не из списка');
  await rejects(ins(A, `${A}/sub/${sha('z')}.jpg`), /row-level security/, 'вложенная папка');
  await rejects(as(db, 'authenticated', A, t => t.q(`insert into storage.objects (bucket_id, name) values ('other', $1)`, [`${A}/${HASH}.jpg`])), /row-level security|foreign key/);
  assert.equal((await as(db, 'authenticated', B, t => t.q(`select name from storage.objects`))).length, 1);
  assert.equal((await as(db, 'authenticated', B, t => t.q(`update storage.objects set metadata = '{}' where name like $1 returning id`, [A + '%']))).length, 0);
  assert.equal((await as(db, 'authenticated', B, t => t.q(`delete from storage.objects where name like $1 returning id`, [A + '%']))).length, 0);
  await rejects(as(db, 'authenticated', A, t => t.q(`update storage.objects set name = $1 where name like $2`, [`${B}/${HASH}.jpg`, A + '%'])), /row-level security/, 'перенос файла в папку B');
  assert.deepEqual((await rpc(db, 'authenticated', A, 'select public.storage_usage() r')).r, { bytes: 1000, quota: 209715200 });
  assert.deepEqual((await rpc(db, 'authenticated', B, 'select public.storage_usage() r')).r, { bytes: 50, quota: 209715200 });
  assert.equal((await as(db, 'authenticated', A, t => t.q(`delete from storage.objects where name like $1 returning id`, [A + '%']))).length, 1);
  await db.close();
});

await test('push_subscriptions: только свои строки; служебные поля клиенту недоступны', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db);
  const sub = (ep) => ({ endpoint: 'https://web.push.apple.com/' + ep, p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) });
  const ins = (uid, s, owner) => as(db, 'authenticated', uid, t => t.q(
    `insert into public.push_subscriptions (${owner ? 'user_id, ' : ''}endpoint, p256dh, auth, device_label) values (${owner ? '$5, ' : ''}$1,$2,$3,$4) returning user_id`,
    [s.endpoint, s.p256dh, s.auth, 'iPad', ...(owner ? [owner] : [])]));
  const [row] = await ins(A, sub('a'));
  assert.equal(row.user_id, A, 'user_id по умолчанию = auth.uid()');
  await rejects(ins(B, sub('b'), A), /row-level security/);
  await rejects(ins(A, { ...sub('c'), endpoint: 'http://evil.example/x' }), /check constraint/);
  assert.equal((await as(db, 'authenticated', B, t => t.q('select * from public.push_subscriptions'))).length, 0);
  assert.equal((await as(db, 'authenticated', B, t => t.q('delete from public.push_subscriptions returning id'))).length, 0);
  assert.equal((await as(db, 'authenticated', B, t => t.q(`update public.push_subscriptions set device_label = 'x' returning id`))).length, 0);
  await rejects(as(db, 'authenticated', A, t => t.q('update public.push_subscriptions set fail_count = 0')), /permission denied/);
  await rejects(as(db, 'authenticated', A, t => t.q(`insert into public.push_subscriptions (endpoint,p256dh,auth,fail_count) values ('https://x.example/1',$1,$2,0)`, ['B'.repeat(87), 'a'.repeat(22)])), /permission denied/);
  assert.equal((await as(db, 'authenticated', A, t => t.q(`update public.push_subscriptions set device_label = 'Телефон' returning id`))).length, 1);
  assert.equal((await as(db, 'authenticated', A, t => t.q('delete from public.push_subscriptions returning id'))).length, 1);
  await db.close();
});

await test('reminders: запись только через reminders_replace, чужие строки недоступны, окно и лимиты', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db);
  const t0 = new Date(Date.now() + 3600e3), iso = ms => new Date(t0.getTime() + ms).toISOString();
  const job = (i, extra = {}) => ({ key: sha('job' + i), fire_at: iso(i * 60e3), event_at: iso(i * 60e3 + 600e3), title: 'Пара', body: '10:15', url: '/?item=' + i, ...extra });
  const replace = (uid, jobs, from = iso(-1), to = iso(14 * 86400e3)) =>
    rpc(db, 'authenticated', uid, 'select public.reminders_replace($1, $2, $3::jsonb) r', [from, to, JSON.stringify(jobs)]).then(x => x.r);
  assert.deepEqual(await replace(A, [job(1), job(2), job(3)]), { upserted: 3, deleted: 0 });
  assert.deepEqual(await replace(A, [job(1), job(3, { title: 'Нова назва' })]), { upserted: 2, deleted: 1 });
  await replace(B, [job(1)]);
  const mine = await as(db, 'authenticated', A, t => t.q('select key, title, status from public.reminders order by fire_at'));
  assert.deepEqual(mine.map(x => x.title), ['Пара', 'Нова назва']);
  assert.equal((await as(db, 'authenticated', B, t => t.q('select * from public.reminders'))).length, 1);
  assert.equal((await as(db, 'authenticated', B, t => t.q('delete from public.reminders where user_id = $1 returning id', [A]))).length, 0);
  // прямой записи нет: статус не подделать
  await rejects(as(db, 'authenticated', A, t => t.q(`update public.reminders set status = 'sent'`)), /permission denied/);
  await rejects(as(db, 'authenticated', A, t => t.q(`insert into public.reminders (user_id,key,fire_at,event_at,url) values ($1,$2,now(),now(),'/')`, [A, sha('q')])), /permission denied/);
  // валидация
  await rejects(replace(A, [job(4, { url: 'https://evil.example/' })]), /bad_url/);
  await rejects(replace(A, [job(4, { url: '//evil.example/' })]), /bad_url/);
  await rejects(replace(A, [job(4, { url: '/\\evil.example' })]), /bad_url/);
  await rejects(replace(A, [job(4, { key: 'nothex' })]), /bad_request/);
  await rejects(replace(A, [job(4, { fire_at: 'не дата' })]), /bad_request/);
  await rejects(replace(A, [job(4, { title: 'x'.repeat(81) })]), /bad_request/);
  await rejects(replace(A, Array.from({ length: 501 }, (_, i) => job(i))), /too_many/);
  await rejects(replace(A, [], iso(0), iso(20 * 86400e3)), /bad_request/, 'окно > 15 дней');
  // уже отправленное не воскрешается и не удаляется заменой
  await as(db, 'service_role', '', t => t.q(`update public.reminders set status = 'sent' where user_id = $1 and key = $2`, [A, sha('job1')]));
  assert.deepEqual(await replace(A, [job(1, { title: 'інше' })]), { upserted: 0, deleted: 1 });
  const left = await as(db, 'authenticated', A, t => t.q('select title, status from public.reminders'));
  assert.deepEqual(left, [{ title: 'Пара', status: 'sent' }]);
  await db.close();
});

await test('claim_due_reminders: только service_role; due → sending, просроченные → expired, подписки в ответе', async () => {
  const db = await migratedDb(); const A = await newUser(db);
  await as(db, 'authenticated', A, t => t.q(`insert into public.push_subscriptions (endpoint,p256dh,auth) values ('https://fcm.googleapis.com/x',$1,$2)`, ['B'.repeat(87), 'a'.repeat(22)]));
  await as(db, 'service_role', '', t => t.q(`insert into public.reminders (user_id,key,fire_at,event_at,url) values
     ($1,$2, now() - interval '1 min', now() + interval '9 min', '/?item=1'),
     ($1,$3, now() + interval '1 hour', now() + interval '2 hour', '/?item=2'),
     ($1,$4, now() - interval '20 min', now() - interval '10 min', '/?item=3')`, [A, sha('d1'), sha('d2'), sha('d3')]));
  await rejects(rpc(db, 'authenticated', A, 'select public.claim_due_reminders(10)'), /permission denied/);
  const got = (await rpc(db, 'service_role', '', 'select public.claim_due_reminders(10) r')).r;
  assert.equal(got.length, 1); assert.equal(got[0].key, sha('d1')); assert.equal(got[0].attempts, 1);
  assert.equal(got[0].subscriptions.length, 1);
  const st = await as(db, 'service_role', '', t => t.q('select key, status from public.reminders order by fire_at'));
  assert.deepEqual(st.map(x => x.status), ['expired', 'sending', 'pending']);
  assert.equal((await rpc(db, 'service_role', '', 'select public.claim_due_reminders(10) r')).r.length, 0, 'повторный вызов не берёт sending');
  await db.close();
});

await test('anon ничего не видит и не вызывает', async () => {
  const db = await migratedDb(); const A = await newUser(db);
  await rpc(db, 'authenticated', A, 'select public.sync_push($1::jsonb)', [JSON.stringify([{ k: 'i:1', t: 'i', u: 1, data: {} }])]);
  await as(db, 'authenticated', A, t => t.q(`insert into storage.objects (bucket_id, name) values ('pages', $1)`, [`${A}/${HASH}.jpg`]));
  for (const tbl of ['user_records', 'push_subscriptions', 'reminders', 'legacy_claims', 'rate_counters']) {
    await rejects(as(db, 'anon', '', t => t.q(`select * from public.${tbl}`)), /permission denied/, tbl);
  }
  assert.equal((await as(db, 'anon', '', t => t.q('select * from public.sync_records'))).length, 0);
  assert.equal((await as(db, 'anon', '', t => t.q('select * from storage.objects'))).length, 0);
  for (const call of [`public.sync_push('[]'::jsonb)`, 'public.sync_pull(0, 10)', `public.claim_legacy_partition('${ACC_A}')`,
    `public.reminders_replace(now(), now() + interval '1 day', '[]'::jsonb)`, 'public.storage_usage()',
    `public.rate_limit_hit('ai', 1, 60)`, 'public.claim_due_reminders(1)']) {
    await rejects(as(db, 'anon', '', t => t.q('select ' + call)), /permission denied/, call);
  }
  await rejects(as(db, 'anon', '', t => t.q('select app_private.next_srv()')), /permission denied/);
  await db.close();
});

await test('srv строго возрастает при «параллельных» вставках и не идёт назад при отставании часов', async () => {
  const db = await migratedDb(); const users = [await newUser(db), await newUser(db), await newUser(db)];
  const now = Date.now();
  // 5 «клиентов» × 20 пачек по 10 записей, запущены одновременно (PGlite выполняет их по очереди)
  await Promise.all(Array.from({ length: 5 }, (_, c) => (async () => {
    for (let b = 0; b < 20; b++) {
      const recs = Array.from({ length: 10 }, (_, i) => ({ k: `i:${c}_${b}_${i % 7}`, t: 'i', u: now + b, data: { c, b, i } }));
      await rpc(db, 'authenticated', users[c % 3], 'select public.sync_push($1::jsonb)', [JSON.stringify(recs)]);
    }
  })()));
  const all = (await db.query('select srv::text s from public.user_records order by srv')).rows.map(r => BigInt(r.s));
  assert.equal(new Set(all.map(String)).size, all.length, 'srv уникальны');
  const nowUs = BigInt(Date.now()) * 1000n;
  assert.ok(all[0] > nowUs - 60_000_000n && all.at(-1) <= nowUs + 1_000_000n, 'srv в шкале микросекунд текущего времени');
  // полный pull = объединение инкрементальных pull
  for (const u of users) {
    const full = (await db.query('select k from public.user_records where user_id = $1', [u])).rows.map(x => x.k).sort();
    let since = 0, inc = [];
    for (;;) { const p = (await rpc(db, 'authenticated', u, 'select public.sync_pull($1, 7) r', [since])).r; inc.push(...p.records.map(x => x.k)); since = p.last; if (!p.more) break; }
    assert.deepEqual(inc.sort(), full);
  }
  // часы «ушли назад»: счётчик впереди текущего времени → srv = last + 1
  const future = nowUs + 3_600_000_000n;
  await db.query('update app_private.srv_clock set last = $1', [future.toString()]);
  await rpc(db, 'authenticated', users[0], 'select public.sync_push($1::jsonb)', [JSON.stringify([{ k: 'n:1', t: 'n', u: now + 100, data: {} }, { k: 'n:2', t: 'n', u: now + 100, data: {} }])]);
  const tail = (await db.query(`select srv::text s from public.user_records where k in ('n:1','n:2') order by srv`)).rows.map(r => BigInt(r.s));
  assert.deepEqual(tail, [future + 1n, future + 2n]);
  // UPDATE тоже получает новый srv
  await rpc(db, 'authenticated', users[0], 'select public.sync_push($1::jsonb)', [JSON.stringify([{ k: 'n:1', t: 'n', u: now + 200, data: { v: 2 } }])]);
  const s2 = BigInt((await db.query(`select srv::text s from public.user_records where k = 'n:1'`)).rows[0].s);
  // + 2n: BEFORE INSERT срабатывает до обнаружения конфликта и тоже берёт номер — пропуски допустимы
  assert.ok(s2 > future + 2n);
  await db.close();
});

await test('claim_legacy_partition: переносит раздел один раз, без доказательства отказывает, acc = \'\' не трогает', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db), Anon = await newUser(db, { anonymous: true });
  const claim = (uid, acc) => rpc(db, 'authenticated', uid, 'select public.claim_legacy_partition($1) r', [acc]).then(x => x.r);
  // у A уже есть i:1 новее legacy (u=5000 > 1000) и n:2 старее (u=1 < 1000)
  await rpc(db, 'authenticated', A, 'select public.sync_push($1::jsonb)', [JSON.stringify([{ k: 'i:1', t: 'i', u: 5000, data: { mine: true } }, { k: 'n:2', t: 'n', u: 1, data: { old: true } }])]);
  assert.deepEqual(await claim(B, ''), { claimed: 0, error: 'bad_format' });
  assert.deepEqual(await claim(B, 'xyz'), { claimed: 0, error: 'bad_format' });
  assert.deepEqual(await claim(B, ACC_A.toUpperCase()), { claimed: 0, error: 'bad_format' });
  assert.deepEqual(await claim(B, ACC_EMPTY_ROWS), { claimed: 0, error: 'not_found' }, 'нет раздела — нет доказательства');
  assert.deepEqual(await claim(Anon, ACC_A), { claimed: 0, error: 'forbidden' });
  await rejects(rpc(db, 'anon', '', 'select public.claim_legacy_partition($1)', [ACC_A]), /permission denied/);
  assert.deepEqual(await claim(A, ACC_A), { claimed: 6 });
  assert.deepEqual(await claim(A, ACC_A), { claimed: 0, error: 'already_claimed' });
  assert.deepEqual(await claim(B, ACC_A), { claimed: 0, error: 'already_claimed' });
  // в legacy-таблице раздела больше нет, общий раздел '' не тронут
  const left = (await db.query('select acc, k from public.sync_records order by acc, k')).rows;
  assert.deepEqual(left, [{ acc: '', k: 'i:5' }, { acc: '', k: 's:settings' }]);
  const recs = (await rpc(db, 'authenticated', A, 'select public.sync_pull(0, 200) r')).r.records;
  const byK = Object.fromEntries(recs.map(x => [x.k, x]));
  assert.deepEqual(Object.keys(byK).sort(), ['c:3', 'i:1', 'm:10', 'n:2', 'p:10:00000', 's:settings']);
  assert.deepEqual(byK['i:1'].data, { mine: true }, 'больший u остаётся');
  assert.deepEqual(byK['n:2'].data, { id: 2, t: 'Нотатка-приклад' }, 'legacy новее — перезаписывает');
  assert.equal(byK['c:3'].d, true);
  assert.equal((await rpc(db, 'authenticated', B, 'select public.sync_pull(0, 200) r')).r.records.length, 0);
  const lc = (await db.query('select acc_hash, user_id, moved from public.legacy_claims')).rows;
  assert.deepEqual(lc, [{ acc_hash: sha(ACC_A), user_id: A, moved: 6 }]);
  // старый клиент с перенесённым acc больше не может писать; с неперенесённым — может
  await rejects(legacy.push(db, ACC_A, [{ k: 'i:77', t: 'i', u: 1, data: {} }], 1), /migrated/);
  assert.equal((await legacy.pull(db, ACC_A, 0)).length, 0);
  assert.equal((await legacy.push(db, '', [{ k: 'i:77', t: 'i', u: 1, data: {} }], 1_900_000_000_000_000)).accepted, 1);
  // удаление пользователя: его строки уходят каскадом, заявка остаётся (повтор невозможен)
  await db.query('delete from auth.users where id = $1', [A]);
  assert.equal(Number((await db.query('select count(*) c from public.user_records where user_id = $1', [A])).rows[0].c), 0);
  assert.deepEqual((await db.query('select user_id from public.legacy_claims')).rows, [{ user_id: null }]);
  assert.deepEqual(await claim(B, ACC_A), { claimed: 0, error: 'already_claimed' });
  await db.close();
});

await test('claim_legacy_partition: лимит попыток 10 в час (угроза T9), отказы засчитываются', async () => {
  const db = await migratedDb(); const B = await newUser(db);
  for (let i = 0; i < 10; i++) {
    const r = (await rpc(db, 'authenticated', B, 'select public.claim_legacy_partition($1) r', [sha('guess' + i)])).r;
    assert.equal(r.error, 'not_found');
  }
  const r = (await rpc(db, 'authenticated', B, 'select public.claim_legacy_partition($1) r', [ACC_A])).r;
  assert.deepEqual(r, { claimed: 0, error: 'rate_limited' });
  await db.close();
});

await test('rate_limit_hit: фиксированное окно, другое окно не сбрасывает счётчик', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db);
  const hit = (uid, w = 3600) => rpc(db, 'authenticated', uid, `select public.rate_limit_hit('ai', 3, $1) r`, [w]).then(x => x.r);
  assert.deepEqual([await hit(A), await hit(A), await hit(A), await hit(A)], [true, true, true, false]);
  assert.equal(await hit(A, 1), true, 'другой window_s — другой счётчик');
  assert.equal(await hit(A), false, 'основной счётчик не сброшен');
  assert.equal(await hit(B), true, 'счётчики раздельные по пользователям');
  await db.query(`update public.rate_counters set window_start = now() - interval '2 hours' where user_id = $1 and window_s = 3600`, [A]);
  assert.equal(await hit(A), true, 'новое окно');
  await rejects(rpc(db, 'authenticated', A, `select public.rate_limit_hit('AI!', 3, 60)`), /bad_request/);
  await db.close();
});

await test('security definer функции: search_path зафиксирован; все функции миграций — с search_path', async () => {
  const db = await migratedDb();
  const rows = (await db.query(`select n.nspname, p.proname, p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public','app_private') order by 1,2`)).rows;
  assert.equal(rows.length, 11);
  for (const r of rows) assert.ok((r.proconfig || []).includes('search_path=""'), `${r.nspname}.${r.proname}: search_path`);
  const definers = rows.filter(r => r.prosecdef && r.nspname === 'public').map(r => r.proname).sort();
  assert.deepEqual(definers, ['claim_legacy_partition', 'rate_limit_hit', 'reminders_replace']);
  await db.close();
});

await test('откат (down) возвращает исходную схему и данные; up → down → up повторяем', async () => {
  const db = await legacyDb();
  const before = await snapshot(db);
  await applyUps(db);
  await applyDowns(db);
  assert.deepEqual(await snapshot(db), before);
  await applyUps(db); await applyDowns(db);
  assert.deepEqual(await snapshot(db), before);
  await db.close();
});

await test('откат останавливается, если удалил бы данные пользователей или перенесённые разделы', async () => {
  const db = await migratedDb(); const A = await newUser(db);
  await rpc(db, 'authenticated', A, 'select public.claim_legacy_partition($1)', [ACC_A]);
  await rejects(db.exec(read(RB_DIR + '20261204100500_legacy_claims_down.sql')), /legacy_claims is not empty/);
  await db.exec('rollback');
  await rejects(db.exec(read(RB_DIR + '20261204100100_user_records_down.sql')), /user_records is not empty/);
  await db.exec('rollback').catch(() => {});
  assert.equal(Number((await db.query('select count(*) c from public.user_records')).rows[0].c), 6, 'данные на месте');
  await db.close();
});

console.log(`\n${n} passed, ${failed} failed`);
if (failed) process.exit(1);
