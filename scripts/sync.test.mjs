// Хмарна синхронізація (етап 4): два «пристрої» одного користувача через справжні RPC sync_push / sync_pull.
// Стенд: PGlite + заглушки Supabase + міграції (як у db.test.mjs). Клієнтський код — app/sync.js (runSync, cloudApi)
// з підставними сховищами замість localStorage / IndexedDB. Дані — приклад / заглушка.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { PGlite } from '@electric-sql/pglite';

// app/*.js імпортують сусідів без розширення (як у Next.js) — додаємо «.js» для відносних шляхів.
registerHooks({
  resolve(spec, ctx, next) {
    if (/^\.\.?\//.test(spec) && !/\.[cm]?js$/.test(spec)) { try { return next(spec + '.js', ctx); } catch (e) {} }
    return next(spec, ctx);
  },
});
const { runSync, cloudApi, rpcErr } = await import('../app/sync.js');
const { batchBySize } = await import('../app/sync-core.js');

const ROOT = new URL('../', import.meta.url);
const read = p => readFileSync(new URL(p, ROOT), 'utf8');
const db = await PGlite.create();
await db.exec(read('scripts/db/supabase-stubs.sql'));
await db.exec(read('scripts/db/legacy-schema.sql'));
for (const f of readdirSync(new URL('supabase/migrations/', ROOT)).filter(f => /^\d{14}_[a-z0-9_]+\.sql$/.test(f)).sort()) await db.exec(read('supabase/migrations/' + f));

async function newUser() {
  const id = randomUUID();
  await db.query('insert into auth.users (id, email, is_anonymous) values ($1, $2, false)', [id, id.slice(0, 8) + '@example.test']);
  return id;
}
// Підставний supabase-js: rpc() під роллю authenticated з JWT sub = uid (як PostgREST). Помилки — у { error }, як у supabase-js.
const fakeSb = uid => ({
  rpc: async (name, args) => {
    try {
      const r = await db.transaction(async tx => {
        await tx.query(`select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true)`, [uid]);
        await tx.exec('set local role authenticated');
        if (name === 'sync_pull') return (await tx.query('select public.sync_pull($1, $2) r', [args.since, args.lim])).rows[0].r;
        if (name === 'sync_push') return (await tx.query('select public.sync_push($1::jsonb) r', [JSON.stringify(args.records)])).rows[0].r;
        throw new Error('unknown rpc');
      });
      return { data: r, error: null };
    } catch (e) { return { data: null, error: { message: e.message } }; }
  },
});

// «Пристрій»: стан застосунку, мета синхронізації, документи (метадані + сторінки) і надгробки.
function device(uid, st = {}) {
  let state = { items: [], notes: [], folders: [], cards: [], tests: [], cap: [4], start: 8, ui: {}, ...st };
  let meta = {};
  const docs = new Map(), pages = new Map(); let tombs = [];
  const pk = (id, i) => id + ':' + i;
  const store = {
    listMeta: async () => [...docs.values()],
    getDocMeta: async id => docs.get(id),
    getPagesSince: async (id, since, fb) => [...pages].filter(([k]) => k.startsWith(id + ':')).map(([k, page]) => ({ idx: Number(k.split(':')[1]), page })).filter(x => (x.page._u ?? fb ?? 0) > since),
    getPageStamp: async (id, i) => { const p = pages.get(pk(id, i)); return p ? (p._u ?? 0) : null; },
    applyRemoteMeta: async m => { docs.set(m.id, m); for (const k of [...pages.keys()]) { const [d, i] = k.split(':').map(Number); if (d === m.id && i >= m.pageCount) pages.delete(k); } },
    applyRemotePage: async (id, i, p) => { pages.set(pk(id, i), p); },
    delDocRaw: async id => { docs.delete(id); for (const k of [...pages.keys()]) if (k.startsWith(id + ':')) pages.delete(k); },
    readTombs: () => tombs,
    clearTombs: ids => { tombs = tombs.filter(t => !ids.includes(t.id)); },
  };
  const sb = fakeSb(uid);
  return {
    get state() { return state; }, docs, pages,
    set: f => { state = f(state); },
    saveDoc(m, pgs) { const now = Date.now(); docs.set(m.id, { ...m, pageCount: pgs.length, _su: now }); pgs.forEach((p, i) => pages.set(pk(m.id, i), { ...p, _u: now })); },
    delDoc(id) { store.delDocRaw(id); tombs.push({ id, u: Date.now() }); },
    sync: () => runSync({ getState: () => state, setState: ns => { state = ns; }, api: cloudApi(sb), meta: { get: () => meta, set: o => { meta = o; } }, docs: store }),
  };
}
const tick = () => new Promise(r => setTimeout(r, 5)); // різні мітки часу u між кроками
let n = 0;
async function test(name, fn) { await fn(); n++; console.log('ok ' + n + ' - ' + name); }

const A = await newUser(), B = await newUser();
const ipad = device(A, { items: [{ id: 1, t: 'Задача 1' }, { id: 2, t: 'Задача 2' }], notes: [{ id: 'n-1', text: 'Нотатка' }] });
const mac = device(A);

await test('перший пристрій вивантажує все: задачі, нотатки, налаштування, документ зі сторінками', async () => {
  ipad.saveDoc({ id: 10, title: 'Зошит' }, [{ strokes: [1] }, { strokes: [2] }]);
  const r = await ipad.sync();
  assert.equal(r.rejected.length, 0);
  assert.equal(r.pushed, 2 + 1 + 1 + 1 + 2); // 2 задачі, нотатка, s:settings, m:10, 2 сторінки
});

await test('другий пристрій того ж акаунта отримує ці дані', async () => {
  await tick(); const r = await mac.sync();
  assert.ok(r.pulled >= 7);
  assert.deepEqual(mac.state.items.map(x => x.id).sort(), [1, 2]);
  assert.equal(mac.state.notes[0].text, 'Нотатка');
  assert.equal(mac.docs.get(10).title, 'Зошит');
  assert.deepEqual(mac.pages.get('10:1').strokes, [2]);
});

await test('зміна й видалення на другому пристрої доходять до першого', async () => {
  await tick();
  mac.set(s => ({ ...s, items: [{ id: 1, t: 'Задача 1 (змінено)' }], cap: [6] }));
  await mac.sync(); await tick();
  await ipad.sync();
  assert.deepEqual(ipad.state.items, [{ id: 1, t: 'Задача 1 (змінено)' }]);
  assert.deepEqual(ipad.state.cap, [6]);
});

await test('видалений документ зникає на іншому пристрої', async () => {
  await tick(); ipad.delDoc(10); await ipad.sync(); await tick();
  await mac.sync();
  assert.equal(mac.docs.has(10), false);
  assert.equal(mac.pages.size, 0);
});

await test('повторна синхронізація без змін нічого не надсилає', async () => {
  await tick(); const r = await mac.sync();
  assert.equal(r.pushed, 0);
});

await test('інший користувач не бачить чужих даних (RLS)', async () => {
  const other = device(B); const r = await other.sync();
  assert.equal(other.state.items.length, 0);
  assert.equal(other.docs.size, 0);
  assert.equal(r.pulled, 0);
});

await test('відхилений сервером запис (завеликий) не вважається синхронізованим і надсилається знову', async () => {
  await tick();
  ipad.set(s => ({ ...s, notes: [...s.notes, { id: 'big', text: 'я'.repeat(600000) }] })); // > 1 MiB у UTF-8
  const r1 = await ipad.sync();
  assert.deepEqual(r1.rejected, ['n:big']);
  await tick(); const r2 = await ipad.sync();
  assert.deepEqual(r2.rejected, ['n:big'], 'повтор, а не тиша');
  ipad.set(s => ({ ...s, notes: s.notes.filter(x => x.id !== 'big') }));
  await tick(); const r3 = await ipad.sync();
  assert.equal(r3.rejected.length, 0);
});

await test('порожній локальний стан при повному знімку не стирає акаунт: скидання знімка й повне завантаження', async () => {
  const many = Array.from({ length: 6 }, (_, i) => ({ id: 100 + i, t: 'Задача ' + i }));
  ipad.set(s => ({ ...s, items: [...s.items, ...many] }));
  await tick(); await ipad.sync();
  const keep = ipad.state.items.length;
  ipad.set(s => ({ ...s, items: [], notes: [] })); // втрачений / пошкоджений локальний стан, мета лишилась
  await tick();
  await assert.rejects(ipad.sync(), e => e.code === 'repull');
  await ipad.sync();
  assert.equal(ipad.state.items.length, keep, 'дані повернулись із сервера');
  await tick(); await mac.sync();
  assert.equal(mac.state.items.length, keep, 'на іншому пристрої нічого не видалено');
});

await test('пачки міряються в байтах UTF-8 з пробілами jsonb: кирилиця не перевищує ліміт сервера', async () => {
  const notes = Array.from({ length: 150 }, (_, i) => ({ k: 'n:c' + i, t: 'n', u: 1, d: false, data: { id: 'c' + i, text: 'ї'.repeat(19000) } }));
  const parts = batchBySize(notes, 3000000);
  assert.ok(parts.length >= 2);
  for (const p of parts) assert.ok(Buffer.byteLength(JSON.stringify(p)) < 4 * 1024 * 1024 * 0.8);
  const r = await mac.sync(); assert.equal(r.rejected.length, 0);
});

await test('помилки RPC: мережа → code net, без входу → 401', async () => {
  assert.equal(rpcErr({ message: 'TypeError: Failed to fetch' }).code, 'net');
  assert.equal(rpcErr({ message: 'Load failed' }).code, 'net');
  assert.equal(rpcErr({ code: '42501', message: 'not_authenticated' }).code, 401);
  assert.equal(rpcErr({ message: 'quota_exceeded' }).code, undefined);
  assert.equal(rpcErr({ code: '57014', message: 'canceling statement due to statement timeout' }).code, 'down');
});

await db.close();
console.log('\n' + n + ' тестів пройдено');
