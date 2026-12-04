// Тесты миграций БД этапа 2 (database/schema.md). Запуск: node scripts/db.test.mjs
// Стенд: PGlite (Postgres в WASM) + заглушки Supabase (scripts/db/supabase-stubs.sql)
// + копия текущей production-схемы sync_records (scripts/db/legacy-schema.sql).
// Данные — пример / заглушка, реальных персональных данных нет.
// Ограничения стенда: одно соединение (настоящей параллельности транзакций нет), нет PostgREST,
// Storage API, pg_cron, pg_net, Vault. Что из-за этого не проверено — в database/schema.md §9.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash, createHmac, randomUUID, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const ROOT = new URL('../', import.meta.url);
// DB_SQL_ROOT — каталог с другой версией supabase/ (проверка «тест падает без фикса», schema.md §9)
const SQL_ROOT = process.env.DB_SQL_ROOT ? pathToFileURL(process.env.DB_SQL_ROOT.replace(/[\\/]?$/, '/')) : ROOT;
const read = p => readFileSync(new URL(p, p.startsWith('supabase/') ? SQL_ROOT : ROOT), 'utf8');
const MIG_DIR = 'supabase/migrations/', RB_DIR = 'supabase/rollback/';
const UPS = readdirSync(new URL(MIG_DIR, SQL_ROOT)).filter(f => /^\d{14}_[a-z0-9_]+\.sql$/.test(f)).sort();
const DOWNS = UPS.map(f => f.replace(/\.sql$/, '_down.sql')).reverse();
const STUBS = read('scripts/db/supabase-stubs.sql');
const LEGACY = read('scripts/db/legacy-schema.sql');

const sha = s => createHash('sha256').update(s).digest('hex');
const ACC_A = sha('example-partition-A');   // заглушка «аккаунта» acc (64 hex)
const ACC_EMPTY_ROWS = sha('never-synced');
const HASH = sha('image-bytes');
const HMAC_KEY = 'test-only-hmac-key-not-a-secret-0123456789abcdef'; // заглушка секрета Vault
const hmac = acc => createHmac('sha256', HMAC_KEY).update('legacy-acc:' + acc).digest('hex');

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
    await db.query(`insert into vault.secrets (name, secret) values ('legacy_claim_hmac_key', $1)`, [HMAC_KEY]);
    BASE = await db.dumpDataDir('none'); await db.close();
  }
  return PGlite.create({ loadDataDir: BASE });
}
async function applyUps(db) { for (const f of UPS) await db.exec(read(MIG_DIR + f)); }
async function applyDowns(db) {
  for (const f of DOWNS) {
    assert.ok(existsSync(new URL(RB_DIR + f, SQL_ROOT)), 'нет файла отката ' + f);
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
const KEY87 = 'B'.repeat(87), AUTH22 = 'a'.repeat(22);
const subscribe = (db, uid, ep, label = '') => rpc(db, 'authenticated', uid, 'select public.push_subscribe($1, $2, $3, $4) id', [ep, KEY87, AUTH22, label]).then(x => x.id);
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
    functions: await q(`select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) args, p.prosecdef, p.proconfig::text cfg, (select string_agg(a::text, ',' order by a::text) from unnest(p.proacl) a) acl from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ${ns} order by 1,2,3`),
    triggers: await q(`select tgrelid::regclass::text rel, tgname from pg_trigger where not tgisinternal order by 1,2`),
    relations: await q(`select n.nspname, c.relname, c.relkind, c.relrowsecurity, (select string_agg(a::text, ',' order by a::text) from unnest(c.relacl) a) acl from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ${ns} and c.relkind in ('r','v','S') order by 1,2`),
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
  // клиентам с publishable-ключом legacy-таблица закрыта уже правами, а не только RLS (S-12)
  for (const role of ['anon', 'authenticated']) {
    await rejects(as(b, role, role === 'anon' ? '' : randomUUID(), t => t.q('select * from public.sync_records')), /permission denied/, role);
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
  assert.deepEqual((await rpc(db, 'authenticated', A, 'select public.storage_usage() r')).r, { bytes: 1000, quota: 104857600, files: 1, max_files: 2000 });
  assert.deepEqual((await rpc(db, 'authenticated', B, 'select public.storage_usage() r')).r, { bytes: 50, quota: 104857600, files: 1, max_files: 2000 });
  assert.equal((await as(db, 'authenticated', A, t => t.q(`delete from storage.objects where name like $1 returning id`, [A + '%']))).length, 1);
  await db.close();
});

await test('push_subscriptions: только свои строки; запись только через push_subscribe; служебные поля недоступны', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db);
  const id = await subscribe(db, A, 'https://web.push.apple.com/a', 'iPad');
  const [row] = await as(db, 'service_role', '', t => t.q('select user_id, device_label from public.push_subscriptions where id = $1', [id]));
  assert.deepEqual(row, { user_id: A, device_label: 'iPad' }, 'user_id = auth.uid()');
  await rejects(subscribe(db, A, 'http://evil.example/x'), /check constraint/);
  await rejects(as(db, 'authenticated', B, t => t.q(`insert into public.push_subscriptions (user_id,endpoint,p256dh,auth) values ($1,'https://web.push.apple.com/b',$2,$3)`, [A, KEY87, AUTH22])), /permission denied/);
  await rejects(as(db, 'authenticated', A, t => t.q(`insert into public.push_subscriptions (endpoint,p256dh,auth) values ('https://web.push.apple.com/c',$1,$2)`, [KEY87, AUTH22])), /permission denied/, 'прямой INSERT закрыт (R-4)');
  assert.equal((await as(db, 'authenticated', B, t => t.q('select * from public.push_subscriptions'))).length, 0);
  assert.equal((await as(db, 'authenticated', B, t => t.q('delete from public.push_subscriptions returning id'))).length, 0);
  assert.equal((await as(db, 'authenticated', B, t => t.q(`update public.push_subscriptions set device_label = 'x' returning id`))).length, 0);
  await rejects(as(db, 'authenticated', A, t => t.q('update public.push_subscriptions set fail_count = 0')), /permission denied/);
  assert.equal((await as(db, 'authenticated', A, t => t.q(`update public.push_subscriptions set device_label = 'Телефон' returning id`))).length, 1);
  assert.equal(await subscribe(db, A, 'https://web.push.apple.com/a', 'iPad 2'), id, 'повторная подписка того же устройства — та же строка');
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
  await subscribe(db, A, 'https://fcm.googleapis.com/x');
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
  for (const tbl of ['user_records', 'push_subscriptions', 'reminders', 'legacy_claims', 'legacy_claim_log', 'rate_counters']) {
    await rejects(as(db, 'anon', '', t => t.q(`select * from public.${tbl}`)), /permission denied/, tbl);
  }
  await rejects(as(db, 'anon', '', t => t.q('select * from public.sync_records')), /permission denied/);
  assert.equal((await as(db, 'anon', '', t => t.q('select * from storage.objects'))).length, 0);
  for (const call of [`public.sync_push('[]'::jsonb)`, 'public.sync_pull(0, 10)', `public.claim_legacy_partition(gen_random_uuid(), '${ACC_A}')`, `public.legacy_partition_status('${ACC_A}')`,
    `public.reminders_replace(now(), now() + interval '1 day', '[]'::jsonb)`, 'public.storage_usage()',
    `public.rate_limit_hit('ai')`, 'public.claim_due_reminders(1)', `public.push_subscribe('https://fcm.googleapis.com/x', 'a', 'b')`]) {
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

// ---------- claim_legacy_partition (S-1, S-5, S-8, ADR-0010 D1/D4, CEO D-6) ----------
const claim = (db, uid, acc) => rpc(db, 'service_role', '', 'select public.claim_legacy_partition($1, $2) r', [uid, acc]).then(x => x.r);
const legacyCount = async (db, acc) => Number((await db.query('select count(*) c from public.sync_records where acc = $1', [acc])).rows[0].c);

await test('S-1: claim доступен только service_role; authenticated и anon — permission denied', async () => {
  const db = await migratedDb(); const A = await newUser(db);
  await rejects(rpc(db, 'authenticated', A, 'select public.claim_legacy_partition($1, $2)', [A, ACC_A]), /permission denied/);
  await rejects(rpc(db, 'anon', '', 'select public.claim_legacy_partition($1, $2)', [A, ACC_A]), /permission denied/);
  await rejects(rpc(db, 'authenticated', A, 'select public.legacy_partition_status($1)', [ACC_A]), /permission denied/);
  const fn = (await db.query(`select count(*)::int c from pg_proc where proname = 'claim_legacy_partition'`)).rows[0].c;
  assert.equal(fn, 1, 'старой сигнатуры claim_legacy_partition(text) нет');
  await db.close();
});

await test('D1: claim копирует, а не удаляет; раздел заморожен; повтор тем же — перекопия, другим — already_claimed', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db), Anon = await newUser(db, { anonymous: true });
  // у A уже есть i:1 новее legacy (u=5000 > 1000) и n:2 старее (u=1 < 1000)
  await rpc(db, 'authenticated', A, 'select public.sync_push($1::jsonb)', [JSON.stringify([{ k: 'i:1', t: 'i', u: 5000, data: { mine: true } }, { k: 'n:2', t: 'n', u: 1, data: { old: true } }])]);
  assert.deepEqual(await claim(db, Anon, ACC_A), { claimed: 0, error: 'forbidden' });
  assert.deepEqual(await claim(db, null, ACC_A), { claimed: 0, error: 'not_authenticated' });
  const before = await legacyCount(db, ACC_A);
  const r1 = await claim(db, A, ACC_A);
  assert.deepEqual(r1, { claimed: 6, skipped_oversize: 0, skipped_oversize_keys: [], skipped_invalid: 0 });
  assert.equal(await legacyCount(db, ACC_A), before, 'строки sync_records не удалены');
  const recs = (await rpc(db, 'authenticated', A, 'select public.sync_pull(0, 200) r')).r.records;
  const byK = Object.fromEntries(recs.map(x => [x.k, x]));
  assert.deepEqual(Object.keys(byK).sort(), ['c:3', 'i:1', 'm:10', 'n:2', 'p:10:00000', 's:settings']);
  assert.deepEqual(byK['i:1'].data, { mine: true }, 'больший u остаётся');
  assert.deepEqual(byK['n:2'].data, { id: 2, t: 'Нотатка-приклад' }, 'legacy новее — перезаписывает');
  assert.equal(byK['c:3'].d, true);
  // повтор тем же пользователем: идемпотентная перекопия, данные не меняются
  assert.deepEqual(await claim(db, A, ACC_A), r1);
  const recs2 = (await rpc(db, 'authenticated', A, 'select public.sync_pull(0, 200) r')).r.records;
  assert.deepEqual(recs2.map(x => [x.k, x.u, x.data]).sort(), recs.map(x => [x.k, x.u, x.data]).sort());
  // другой пользователь — отказ, его данных нет
  assert.deepEqual(await claim(db, B, ACC_A), { claimed: 0, error: 'already_claimed' });
  assert.equal((await rpc(db, 'authenticated', B, 'select public.sync_pull(0, 200) r')).r.records.length, 0);
  // заморозка: старый клиент не пишет; статус для /api/sync — claimed
  await rejects(legacy.push(db, ACC_A, [{ k: 'i:77', t: 'i', u: 9999, data: {} }], 1), /migrated/);
  assert.equal((await rpc(db, 'service_role', '', 'select public.legacy_partition_status($1) r', [ACC_A])).r, 'claimed');
  assert.equal((await rpc(db, 'service_role', '', 'select public.legacy_partition_status($1) r', [sha('other')])).r, 'open');
  // удаление пользователя: его строки уходят каскадом, заявка остаётся, повтор другим невозможен
  await db.query('delete from auth.users where id = $1', [A]);
  assert.equal(Number((await db.query('select count(*) c from public.user_records where user_id = $1', [A])).rows[0].c), 0);
  assert.deepEqual((await db.query('select user_id from public.legacy_claims')).rows, [{ user_id: null }]);
  assert.deepEqual(await claim(db, B, ACC_A), { claimed: 0, error: 'already_claimed' });
  await db.close();
});

await test('D-6: раздел acc = \'\' никогда не переносится и не замораживается', async () => {
  const db = await migratedDb(); const A = await newUser(db);
  assert.deepEqual(await claim(db, A, ''), { claimed: 0, error: 'bad_format' });
  assert.deepEqual(await claim(db, A, 'xyz'), { claimed: 0, error: 'bad_format' });
  assert.deepEqual(await claim(db, A, ACC_A.toUpperCase()), { claimed: 0, error: 'bad_format' });
  await claim(db, A, ACC_A);
  assert.deepEqual((await db.query(`select k from public.sync_records where acc = '' order by k`)).rows.map(r => r.k), ['i:5', 's:settings']);
  assert.equal((await legacy.push(db, '', [{ k: 'i:78', t: 'i', u: 1, data: {} }], 1_900_000_000_000_000)).accepted, 1, 'общий раздел пишется как раньше');
  const keys = (await rpc(db, 'authenticated', A, 'select public.sync_pull(0, 200) r')).r.records.map(x => x.k);
  assert.ok(!keys.includes('i:5'), 'строки общего раздела не попали к пользователю');
  await db.close();
});

await test('S-5 / D4: невалидные и > 1 MiB legacy-строки пропускаются со счётчиками, без содержимого в ответе', async () => {
  const db = await migratedDb(); const A = await newUser(db);
  const ACC_BAD = sha('legacy-with-bad-rows');
  const big = randomBytes(1_200_000).toString('base64'); // плохо сжимается, как base64-картинка
  await db.query(`insert into public.sync_records (acc,k,t,u,srv,d,data) values
    ($1,'i:1','i',1000,1,false,'{"ok":1}'),
    ($1,'x:2','xx',1000,2,false,'{"secret":"victim-data-2"}'),
    ($1,'i:../x y','i',1000,3,false,'{"secret":"bad-key"}'),
    ($1,'p:9:00001','p',1000,4,false,jsonb_build_object('img',$2::text)),
    ($1,'n:5','n',$3,5,false,'{"future":true}')`, [ACC_BAD, big, Date.now() + 86400e3]);
  const r = await claim(db, A, ACC_BAD);
  assert.deepEqual(r, { claimed: 2, skipped_oversize: 1, skipped_oversize_keys: ['p:9:00001'], skipped_invalid: 2 });
  assert.ok(!JSON.stringify(r).includes('victim'), 'нет содержимого строк');
  const rows = (await db.query('select k, u::text from public.user_records where user_id = $1 order by k', [A])).rows;
  assert.deepEqual(rows.map(x => x.k), ['i:1', 'n:5']);
  assert.ok(BigInt(rows[1].u) <= BigInt(Date.now()), 'u из будущего прижат к now()');
  const log = (await db.query('select result, copied, skipped_oversize, skipped_invalid from public.legacy_claim_log where user_id = $1', [A])).rows;
  assert.deepEqual(log, [{ result: 'claimed', copied: 2, skipped_oversize: 1, skipped_invalid: 2 }]);
  await db.close();
});

await test('S-8 + журнал: отпечаток — HMAC с ключом из Vault; без ключа not_configured; журнал пишет кто/когда/результат', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db);
  assert.equal((await db.query('select app_private.legacy_acc_hmac($1) h', [ACC_A])).rows[0].h, hmac(ACC_A), 'совпадает с node:crypto HMAC-SHA256');
  // длинный ключ (> 64 байт) — ветка sha256(key)
  const longKey = 'k'.repeat(100);
  const ref = createHmac('sha256', longKey).update('m').digest('hex');
  assert.equal((await db.query(`select encode(app_private.hmac_sha256(convert_to($1,'UTF8'), convert_to('m','UTF8')),'hex') h`, [longKey])).rows[0].h, ref);
  assert.deepEqual(await claim(db, B, ACC_EMPTY_ROWS), { claimed: 0, error: 'not_found' });
  await claim(db, A, ACC_A);
  assert.deepEqual(await claim(db, B, ACC_A), { claimed: 0, error: 'already_claimed' });
  const lc = (await db.query('select acc_hmac, user_id, copied from public.legacy_claims')).rows;
  assert.deepEqual(lc, [{ acc_hmac: hmac(ACC_A), user_id: A, copied: 6 }]);
  assert.notEqual(lc[0].acc_hmac, sha(ACC_A), 'не голый sha256');
  const log = (await db.query('select user_id, acc_hmac, result from public.legacy_claim_log order by id')).rows;
  assert.deepEqual(log, [
    { user_id: B, acc_hmac: hmac(ACC_EMPTY_ROWS), result: 'not_found' },
    { user_id: A, acc_hmac: hmac(ACC_A), result: 'claimed' },
    { user_id: B, acc_hmac: hmac(ACC_A), result: 'already_claimed' },
  ]);
  // нет секрета в Vault — claim отказывает, legacy-путь при отсутствии заявок работает
  const db2 = await migratedDb(); const C = await newUser(db2);
  await db2.query(`delete from vault.secrets where name = 'legacy_claim_hmac_key'`);
  assert.deepEqual(await claim(db2, C, ACC_A), { claimed: 0, error: 'not_configured' });
  assert.equal((await legacy.push(db2, ACC_A, [{ k: 'i:79', t: 'i', u: 1, data: {} }], 1_900_000_000_000_000)).accepted, 1);
  await db.close(); await db2.close();
});

await test('claim: лимиты по журналу — 10 в час на пользователя; глобальный счёт с долей 5 на пользователя (R-5)', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db);
  // R-5: один пользователь (сценарий sec-checks-v2 R3) — 60 попыток подряд
  const res = {};
  for (let i = 0; i < 60; i++) { const e = (await claim(db, A, sha('g' + i))).error; res[e] = (res[e] || 0) + 1; }
  assert.deepEqual(res, { not_found: 10, rate_limited: 50 });
  const logged = Number((await db.query(`select count(*) c from public.legacy_claim_log where user_id = $1 and result = 'rate_limited'`, [A])).rows[0].c);
  assert.equal(logged, 1, 'rate_limited пишется не чаще раза в минуту');
  assert.deepEqual(await claim(db, B, ACC_A), { claimed: 6, skipped_oversize: 0, skipped_oversize_keys: [], skipped_invalid: 0 }, 'перенос у B не заблокирован');
  // глобальный предохранитель срабатывает только от многих пользователей: 10 × 5 отказов
  const db2 = await migratedDb(); const C = await newUser(db2);
  const others = []; for (let i = 0; i < 10; i++) others.push(await newUser(db2));
  await db2.query(`insert into public.legacy_claim_log (user_id, result) select u, 'not_found' from unnest($1::uuid[]) u, generate_series(1, 5)`, [others]);
  assert.deepEqual(await claim(db2, C, ACC_A), { claimed: 0, error: 'rate_limited' });
  await db.close(); await db2.close();
});

// ---------- квоты (S-3, CEO D-7) ----------
await test('S-3 / D-7: квота user_records на пользователя (10 000 строк / 10 MiB) и глобальная (quota_global), учёт счётчиков', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db);
  const now = Date.now();
  const push = (uid, recs) => rpc(db, 'authenticated', uid, 'select public.sync_push($1::jsonb) r', [JSON.stringify(recs)]).then(x => x.r);
  await push(A, [{ k: 'i:1', t: 'i', u: now, data: { a: 'x'.repeat(100) } }, { k: 'i:2', t: 'i', u: now, data: { a: 1 } }]);
  await push(A, [{ k: 'i:1', t: 'i', u: now - 5, data: {} }]);                     // пропуск LWW не считается
  await push(A, [{ k: 'i:2', t: 'i', u: now + 1, d: true }]);                      // надгробие уменьшает байты
  const usage = async uid => (await db.query('select rows_n, bytes_n::int from app_private.user_usage where user_id = $1', [uid])).rows[0];
  const real = async uid => (await db.query('select count(*)::int rows_n, coalesce(sum(pg_column_size(data)),0)::int bytes_n from public.user_records where user_id = $1', [uid])).rows[0];
  assert.deepEqual(await usage(A), await real(A), 'счётчик = факт');
  // прямой REST тоже считается
  await as(db, 'authenticated', A, t => t.q(`insert into public.user_records (user_id,k,t,u,data) values ($1,'n:9','n',1,'{"z":1}')`, [A]));
  assert.deepEqual(await usage(A), await real(A));
  // предел строк
  await db.query('update app_private.user_usage set rows_n = 10000 where user_id = $1', [A]);
  let r = await push(A, [{ k: 'i:3', t: 'i', u: now, data: {} }, { k: 'i:1', t: 'i', u: now + 2, data: { a: 'y' } }]);
  assert.deepEqual(r.rejected, [{ k: 'i:3', code: 'quota_exceeded' }]); assert.equal(r.accepted, 1, 'изменение без роста проходит');
  await rejects(as(db, 'authenticated', A, t => t.q(`insert into public.user_records (user_id,k,t,u,data) values ($1,'n:10','n',1,'{}')`, [A])), /quota_exceeded/);
  // предел байт
  await db.query('update app_private.user_usage set rows_n = 1, bytes_n = 10485700 where user_id = $1', [A]);
  r = await push(A, [{ k: 'i:4', t: 'i', u: now, data: { a: 'x'.repeat(500) } }]);
  assert.deepEqual(r.rejected, [{ k: 'i:4', code: 'quota_exceeded' }]);
  // глобальный предохранитель: новый пользователь тоже получает отказ
  await db.query('update app_private.global_usage set bytes_n = 262144000');
  r = await push(B, [{ k: 'i:1', t: 'i', u: now, data: { a: 1 } }]);
  assert.deepEqual(r.rejected, [{ k: 'i:1', code: 'quota_global' }]);
  // каскадное удаление пользователя чистит счётчик
  await db.query('delete from auth.users where id = $1', [A]);
  assert.equal(await usage(A), undefined);
  await db.close();
});

await test('R-1 / S-3: rate_limit_hit — лимиты в БД, доля пользователя до глобального, уборка окон', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db), C = await newUser(db);
  const hit = (uid, b = 'ai') => rpc(db, 'authenticated', uid, 'select public.rate_limit_hit($1) r', [b]).then(x => x.r);
  await rejects(rpc(db, 'authenticated', A, `select public.rate_limit_hit('ai', 100000, 60)`), /does not exist/, 'аргумента max больше нет');
  // сценарий sec-checks-v2 R1: A делает 301 вызов — проходит только своя доля 60
  let ok = 0; for (let i = 0; i < 301; i++) if (await hit(A)) ok++;
  assert.equal(ok, 60, 'личный лимит ai — 60 в час');
  assert.equal(await hit(B), true, 'B не заблокирован одним пользователем');
  const g = (await db.query(`select hits from app_private.rate_global where bucket = 'ai'`)).rows[0].hits;
  assert.equal(g, 61, 'глобальный счётчик растёт только в пределах долей');
  for (let i = 0; i < 30; i++) await hit(C, 'ics');
  assert.equal(await hit(C, 'ics'), false, 'личный лимит ics — 30 в час');
  await rejects(rpc(db, 'authenticated', A, `select public.rate_limit_hit('junk_bucket')`), /bad_request/);
  // уборка: окно прошлого часа удаляется при следующем вызове
  await db.query(`update public.rate_counters set window_start = now() - interval '2 hours' where user_id = $1`, [A]);
  assert.equal(await hit(A), true, 'новое окно');
  assert.equal(Number((await db.query('select count(*) c from public.rate_counters where user_id = $1', [A])).rows[0].c), 1);
  // глобальный лимит: исчерпан многими пользователями — новый email не помогает
  await db.query(`update app_private.rate_global set hits = 300 where bucket = 'ai'`);
  const D = await newUser(db);
  assert.equal(await hit(D), false, 'новый пользователь упирается в глобальный лимит');
  assert.equal(await hit(D, 'ics'), true, 'другой bucket не затронут');
  await db.close();
});

await test('S-3 / D-7: квота Storage в политике INSERT — на пользователя 100 MiB и глобально 700 MiB', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db);
  const ins = (uid, size) => as(db, 'authenticated', uid, t => t.q(
    `insert into storage.objects (bucket_id, name, owner, metadata) values ('pages', $1, $2, $3) returning id`, [`${uid}/${sha(randomUUID())}.jpg`, uid, JSON.stringify({ size })]));
  await ins(A, 104857600 - 1);
  await ins(A, 5_000_000); // занято < квоты — ещё один файл принимается (размер нового политика не видит)
  await rejects(ins(A, 1), /row-level security/, 'квота пользователя исчерпана');
  await ins(B, 10);
  await db.query(`insert into storage.objects (bucket_id, name, metadata) values ('pages', $1, '{"size": 700000000}')`, [`${randomUUID()}/${HASH}.jpg`]);
  await rejects(ins(B, 10), /row-level security/, 'глобальный предохранитель');
  await db.close();
});

await test('R-2: перезапись файла (UPDATE) подчиняется квоте; лимит 2000 файлов на пользователя', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db);
  const nm = (uid, i) => `${uid}/${sha('img' + i)}.jpg`;
  const ins = (uid, i, size) => as(db, 'authenticated', uid, t => t.q(`insert into storage.objects (bucket_id, name, metadata) values ('pages', $1, $2) returning id`, [nm(uid, i), JSON.stringify({ size })]));
  const upd = (uid, i, size) => as(db, 'authenticated', uid, t => t.q(`update storage.objects set metadata = $2 where name = $1 returning id`, [nm(uid, i), JSON.stringify({ size })]));
  // сценарий sec-checks-v2 R6
  await ins(A, 1, 1);
  assert.equal((await upd(A, 1, 209715200)).length, 1, 'пока занято < квоты, перезапись проходит (как и INSERT)');
  await rejects(ins(A, 2, 1), /row-level security/, 'INSERT при превышении');
  await rejects(upd(A, 1, 10485760), /row-level security/, 'UPDATE при превышении — тоже отказ');
  // глобальный предохранитель в UPDATE
  await ins(B, 1, 1);
  await db.query(`insert into storage.objects (bucket_id, name, metadata) values ('pages', $1, '{"size": 700000000}')`, [`${randomUUID()}/${HASH}.jpg`]);
  await rejects(upd(B, 1, 2), /row-level security/, 'UPDATE при глобальном пределе');
  // лимит числа файлов
  const C = await newUser(db);
  await db.query(`delete from storage.objects where metadata->>'size' = '700000000'`);
  await db.query(`insert into storage.objects (bucket_id, name, metadata) select 'pages', $1 || '/' || encode(sha256(g::text::bytea), 'hex') || '.png', '{"size":1}' from generate_series(1, 1999) g`, [C]);
  await ins(C, 'x1', 1);
  await rejects(ins(C, 'x2', 1), /row-level security/, '2001-й файл');
  await db.close();
});

// ---------- user_records напрямую (S-4) ----------
await test('S-4: прямой REST не обходит проверки sync_push (u, формат ключа, метка из будущего, надгробие)', async () => {
  const db = await migratedDb(); const A = await newUser(db);
  const ins = (k, t, u, data = '{}', d = false) => as(db, 'authenticated', A, ({ q }) => q(
    'insert into public.user_records (user_id,k,t,u,d,data) values ($1,$2,$3,$4,$5,$6) returning k, d, data', [A, k, t, u, d, data]));
  await rejects(ins('i:1', 'i', '9000000000000000000'), /clock_skew/);
  await rejects(ins('i:1', 'i', '-1'), /user_records_u_chk/);
  await rejects(ins('i:../../x y', 'i', 1), /user_records_k_chk/);
  await rejects(ins('i:1', 'n', 1), /user_records_k_chk/);
  await rejects(ins('i:1', 'i', String(Date.now() + 10 * 60e3)), /clock_skew/);
  const [row] = await ins('i:2', 'i', 1, '{"leak":1}', true);
  assert.equal(row.data, null, 'у надгробия data = NULL');
  await rejects(as(db, 'authenticated', A, ({ q }) => q(`update public.user_records set u = 9000000000000000000 where user_id = $1`, [A])), /clock_skew/);
  await db.close();
});

// ---------- push_subscriptions (S-2, S-6) ----------
await test('S-2: endpoint только у известных push-сервисов; не больше 5 подписок на пользователя', async () => {
  const db = await migratedDb(); const A = await newUser(db);
  const ins = ep => subscribe(db, A, ep);
  for (const bad of ['https://169.254.169.254/latest/meta-data', 'https://localhost:5432/x', 'https://attacker.example/1',
    'https://fcm.googleapis.com@evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'http://fcm.googleapis.com/fcm/send/x',
    'https://evilpush.apple.com/x', 'https://notify.windows.com/x', 'https://fcm.googleapis.com:8443/x', 'https://fcm.googleapis.com/',
    'https://notify.windows.com.evil.com/x', 'https://evilnotify.windows.com/x', 'https://FCM.googleapis.com/x', 'https://fcm.googleapis.com/\nx']) {
    await rejects(ins(bad), /check constraint/, bad);
  }
  for (const ok of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/QGx', 'https://cloud.notify.windows.com/?token=AQE', 'https://fcm.googleapis.com/fcm/send/def']) {
    await ins(ok);
  }
  await rejects(ins('https://fcm.googleapis.com/fcm/send/sixth'), /too_many_subscriptions/);
  // F-1: при 5 подписках переподписка своего устройства (тот же endpoint, новые ключи) проходит
  const before = (await db.query(`select id from public.push_subscriptions where endpoint = 'https://web.push.apple.com/QGx'`)).rows[0].id;
  const id = await rpc(db, 'authenticated', A, 'select public.push_subscribe($1, $2, $3, $4) id',
    ['https://web.push.apple.com/QGx', 'C'.repeat(87), 'b'.repeat(22), 'iPad']).then(x => x.id);
  assert.equal(id, before, 'та же строка');
  const row = (await db.query('select p256dh, auth from public.push_subscriptions where id = $1', [id])).rows[0];
  assert.deepEqual(row, { p256dh: 'C'.repeat(87), auth: 'b'.repeat(22) }, 'ключи обновлены');
  assert.equal(Number((await db.query('select count(*) c from public.push_subscriptions where user_id = $1', [A])).rows[0].c), 5);
  await db.close();
});

await test('S-6 / R-4: устройство принадлежит последнему подписавшемуся; чужие подписки не раскрываются', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db);
  const ep = 'https://fcm.googleapis.com/fcm/send/shared';
  await subscribe(db, A, ep, 'iPad');
  await subscribe(db, A, 'https://fcm.googleapis.com/fcm/send/phoneA', 'Телефон');
  // общий iPad: A не отписался, вошёл B — сценарий sec-checks-v2 R4
  const idB = await subscribe(db, B, ep);
  assert.ok(idB, 'ответ одинаковый — id своей строки, без признаков чужой подписки');
  const all = (await db.query('select user_id, endpoint from public.push_subscriptions order by endpoint')).rows;
  assert.deepEqual(all, [{ user_id: A, endpoint: 'https://fcm.googleapis.com/fcm/send/phoneA' }, { user_id: B, endpoint: ep }], 'на устройстве одна подписка — B; телефон A не тронут');
  await as(db, 'service_role', '', t => t.q(`insert into public.reminders (user_id,key,fire_at,event_at,url,title) values ($1,$2, now() - interval '1 min', now() + interval '9 min', '/', 'Пара A')`, [A, sha('r1')]));
  const got = (await rpc(db, 'service_role', '', 'select public.claim_due_reminders(10) r')).r;
  assert.deepEqual(got[0].subscriptions.map(x => x.endpoint), ['https://fcm.googleapis.com/fcm/send/phoneA'], 'напоминания A не уходят на iPad B');
  await db.close();
});

// ---------- reminders (S-7, S-10) ----------
await test('S-7: окно reminders_replace привязано к now(); отправленное нельзя удалить и пересоздать', async () => {
  const db = await migratedDb(); const A = await newUser(db);
  const now = Date.now(), iso = ms => new Date(now + ms).toISOString();
  const job = (fire, extra = {}) => ({ key: sha('s7'), fire_at: iso(fire), event_at: iso(fire + 600e3), title: 't', body: 'b', url: '/', ...extra });
  const replace = (from, to, jobs) => rpc(db, 'authenticated', A, 'select public.reminders_replace($1, $2, $3::jsonb) r', [iso(from), iso(to), JSON.stringify(jobs)]).then(x => x.r);
  await rejects(replace(-3600e3, 3600e3, [job(-60e3)]), /bad_request/, 'окно в прошлом');
  await rejects(replace(0, 16 * 86400e3, []), /bad_request/, 'окно дальше 15 дней');
  await rejects(replace(-60e3, 3600e3, [job(-10 * 60e3)]), /bad_request/, 'fire_at раньше окна');
  assert.deepEqual(await replace(-60e3, 3600e3, [job(-30e3)]), { upserted: 1, deleted: 0 }, 'допуск 5 мин');
  await as(db, 'service_role', '', t => t.q(`update public.reminders set status = 'sent', sent_at = now() where user_id = $1`, [A]));
  assert.equal((await as(db, 'authenticated', A, t => t.q('delete from public.reminders returning id'))).length, 0, 'sent не удаляется клиентом');
  assert.deepEqual(await replace(-60e3, 3600e3, [job(-30e3)]), { upserted: 0, deleted: 0 });
  const st = await as(db, 'authenticated', A, t => t.q('select status from public.reminders'));
  assert.deepEqual(st, [{ status: 'sent' }], 'повторной рассылки нет');
  await db.close();
});

await test('S-10: url напоминания — только путь без сегментов . и ..', async () => {
  const db = await migratedDb(); const A = await newUser(db);
  const now = Date.now(), iso = ms => new Date(now + ms).toISOString();
  const replace = url => rpc(db, 'authenticated', A, 'select public.reminders_replace($1, $2, $3::jsonb) r',
    [iso(0), iso(86400e3), JSON.stringify([{ key: sha(url), fire_at: iso(3600e3), event_at: iso(4000e3), url }])]);
  for (const bad of ['/.//evil.com', '/a/../..//evil.com', '/./x', '/..', '/.', '/a/..?x=1', '//evil.com', '/\\evil.com', '/\t/evil', 'javascript:alert(1)', 'https://evil.com/', '/a\\b', '/\u0001/evil', '/x\u007f', '/%2e%2e//evil.com', '/%2E/%2F/evil.com', '/a/%2e%2e/%2e%2e//evil.com', '/%5cevil']) {
    await rejects(replace(bad), /bad_url/, JSON.stringify(bad));
  }
  for (const ok of ['/', '/plan', '/?item=12', '/a.b/c', '/notes/..x', '/...', '/?q=%D0%B0']) await replace(ok);
  // CHECK таблицы держит то же правило и для service_role
  await rejects(as(db, 'service_role', '', t => t.q(`insert into public.reminders (user_id,key,fire_at,event_at,url) values ($1,$2,now(),now(),'/a/../..//evil.com')`, [A, sha('u')])), /check constraint/);
  await db.close();
});

await test('security: search_path у всех функций; definer только где задумано; statement_timeout ≤ 10 с у функций записи (D2)', async () => {
  const db = await migratedDb();
  const rows = (await db.query(`select n.nspname, p.proname, p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public','app_private') order by 1,2`)).rows;
  for (const r of rows) assert.ok((r.proconfig || []).includes('search_path=""'), `${r.nspname}.${r.proname}: search_path`);
  const definers = rows.filter(r => r.prosecdef && r.nspname === 'public').map(r => r.proname).sort();
  assert.deepEqual(definers, ['claim_legacy_partition', 'legacy_partition_status', 'push_subscribe', 'rate_limit_hit', 'reminders_replace', 'storage_global_ok']);
  for (const name of ['sync_push', 'claim_legacy_partition', 'reminders_replace']) {
    const cfg = rows.find(r => r.proname === name).proconfig;
    assert.ok(cfg.includes('statement_timeout=10s'), name + ': statement_timeout');
  }
  // никаких execute для anon в public/app_private
  const anonX = (await db.query(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public','app_private') and has_function_privilege('anon', p.oid, 'execute')`)).rows;
  assert.deepEqual(anonX, []);
  await db.close();
});

await test('R-7: заменённый ключ HMAC не «размораживает» разделы — отказ вместо молчаливой работы', async () => {
  const db = await migratedDb(); const A = await newUser(db), B = await newUser(db);
  assert.equal((await rpc(db, 'service_role', '', 'select public.legacy_partition_status($1) r', [ACC_A])).r, 'open');
  await claim(db, A, ACC_A);
  const fp = (await db.query('select fp from app_private.legacy_key_check')).rows[0].fp;
  assert.equal(fp, createHmac('sha256', HMAC_KEY).update('legacy-key-check').digest('hex'), 'отпечаток ключа записан при первом claim');
  // ключ в Vault заменили
  await db.query(`update vault.secrets set secret = $1 where name = 'legacy_claim_hmac_key'`, ['another-key-' + 'z'.repeat(40)]);
  await rejects(legacy.push(db, ACC_A, [{ k: 'i:80', t: 'i', u: 1, data: {} }], 1), /legacy_guard_misconfigured/, 'запись в заявленный раздел не открылась');
  assert.equal((await rpc(db, 'service_role', '', 'select public.legacy_partition_status($1) r', [ACC_A])).r, 'unavailable');
  assert.deepEqual(await claim(db, B, ACC_A), { claimed: 0, error: 'key_mismatch' }, 'чужой claim невозможен');
  // ключ вернули — всё снова работает
  await db.query(`update vault.secrets set secret = $1 where name = 'legacy_claim_hmac_key'`, [HMAC_KEY]);
  assert.equal((await rpc(db, 'service_role', '', 'select public.legacy_partition_status($1) r', [ACC_A])).r, 'claimed');
  await db.close();
});

await test('откат (down) возвращает исходную схему и данные; up → down → up повторяем', async () => {
  const db = await legacyDb();
  const before = await snapshot(db);
  // R-8: откат не возвращает anon/authenticated права на sync_records — ожидаемое отличие ровно в этом
  const expected = structuredClone(before);
  const sr = expected.relations.find(r => r.nspname === 'public' && r.relname === 'sync_records');
  sr.acl = sr.acl.split(',').filter(a => !/^(anon|authenticated)=/.test(a)).join(',');
  await applyUps(db);
  await applyDowns(db);
  assert.deepEqual(await snapshot(db), expected);
  await applyUps(db); await applyDowns(db);
  assert.deepEqual(await snapshot(db), expected);
  assert.equal((await db.query(`select has_table_privilege('anon', 'public.sync_records', 'select') a`)).rows[0].a, false);
  await db.close();
});

await test('откат останавливается, если удалил бы данные пользователей или заявленные разделы', async () => {
  const db = await migratedDb(); const A = await newUser(db);
  await rpc(db, 'service_role', '', 'select public.claim_legacy_partition($1, $2)', [A, ACC_A]);
  await rejects(db.exec(read(RB_DIR + '20261204100500_legacy_claims_down.sql')), /legacy_claims is not empty/);
  await db.exec('rollback');
  await rejects(db.exec(read(RB_DIR + '20261204100100_user_records_down.sql')), /user_records is not empty/);
  await db.exec('rollback').catch(() => {});
  assert.equal(Number((await db.query('select count(*) c from public.user_records')).rows[0].c), 6, 'данные на месте');
  await db.close();
});

console.log(`\n${n} passed, ${failed} failed`);
if (failed) process.exit(1);
