// Тести public/sw.js (маршрутизація і поведінка стратегій), kill-шаблону та класифікації мережевих помилок.
// Запуск: node scripts/sw.test.mjs
// sw.js — класичний скрипт воркера; виконуємо його у vm із заглушками self, caches, fetch і таймерів (без браузера й мережі).
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { netFetch, isNetErr, syncStateOf } from '../app/neterr.js';

let n = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const ORIGIN = 'https://helper-app-2.vercel.app';
const SW_SRC = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const KILL_SRC = readFileSync(new URL('./sw-kill.template.js', import.meta.url), 'utf8');

// Відповідь «як від свого сервера»: у Node Response.type = 'default', у браузері для same-origin — 'basic'.
function mk(body = '', status = 200, { type = 'basic', redirected = false } = {}) {
  const r = new Response(status === 204 || status === 304 ? null : body, { status });
  Object.defineProperty(r, 'type', { value: type });
  Object.defineProperty(r, 'redirected', { value: redirected });
  return r;
}
const keyOf = (x, ignoreSearch) => { const u = new URL(typeof x === 'string' ? x : x.url, ORIGIN); return u.pathname + (ignoreSearch ? '' : u.search); };

// Cache Storage у пам'яті: ім'я → Map(шлях → Response)
function makeCaches(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, new Map(v)]));
  const cacheApi = name => {
    if (!store.has(name)) store.set(name, new Map());
    const m = store.get(name);
    return {
      match: async (req, o = {}) => {
        if (o.ignoreSearch) { const k = keyOf(req, true); for (const [kk, v] of m) if (kk.split('?')[0] === k) return v.clone(); return undefined; }
        const v = m.get(keyOf(req)); return v ? v.clone() : undefined;
      },
      put: async (req, res) => { m.set(keyOf(req), res); },
      keys: async () => [...m.keys()].map(k => ({ url: ORIGIN + k })),
    };
  };
  return {
    store,
    api: {
      open: async name => cacheApi(name),
      keys: async () => [...store.keys()],
      delete: async name => store.delete(name),
      has: async name => store.has(name),
    },
  };
}

function loadSw({ src = SW_SRC, query = '?v=abc123', active = null, fetchImpl, cachesInit = {} } = {}) {
  const handlers = {};
  const timers = [];
  const calls = { skipWaiting: 0, claim: 0, unregister: 0, navigated: [], fetched: [] };
  const cs = makeCaches(cachesInit);
  const self = {
    location: { href: ORIGIN + '/sw.js' + query, origin: ORIGIN },
    registration: { active, unregister: async () => { calls.unregister++; return true; } },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    clients: {
      claim: async () => { calls.claim++; },
      matchAll: async () => [{ url: ORIGIN + '/', navigate: async u => { calls.navigated.push(u); } }],
    },
    skipWaiting: async () => { calls.skipWaiting++; },
  };
  const fetchStub = async (req, opts) => { calls.fetched.push(keyOf(req)); return fetchImpl ? fetchImpl(keyOf(req), req, opts) : mk('ok'); };
  const ctx = vm.createContext({
    self, URL, Headers, Response, Set, Map, Promise, console,
    caches: cs.api, fetch: fetchStub,
    setTimeout: (fn) => { timers.push(fn); return timers.length; }, // керований таймер: спрацьовує лише за fireTimers()
  });
  vm.runInContext(src, ctx);
  const fireTimers = () => { while (timers.length) timers.shift()(); };
  return { handlers, ctx, calls, store: cs.store, fireTimers };
}

// Подія з waitUntil/respondWith, яку можна дочекатися
function makeEvent(extra = {}) {
  const waits = [];
  let responded = null;
  return {
    ...extra,
    waitUntil: p => { waits.push(Promise.resolve(p).catch(() => {})); },
    respondWith: p => { responded = Promise.resolve(p); responded.catch(() => {}); },
    get responded() { return responded; },
    settle: () => Promise.all(waits),
    waits,
  };
}
async function runLifecycle(sw, type, extra = {}) {
  const ev = makeEvent(extra);
  sw.handlers[type](ev);
  await Promise.all(ev.waits.map(p => p)); // waitUntil тут — головний промис обробника
  return ev;
}
// install/activate мають падати, якщо падає їх промис: перевіряємо напряму
function lifecyclePromise(sw, type) {
  let p = null;
  sw.handlers[type]({ waitUntil: x => { p = x; } });
  return p;
}

function navEvent(path = '/') {
  return makeEvent({ request: { url: ORIGIN + path, method: 'GET', mode: 'navigate', headers: new Headers() }, preloadResponse: undefined });
}
const tick = () => new Promise(r => setImmediate(r));

// Викликає fetch-обробник і повертає true, якщо SW узяв запит на себе (respondWith).
function intercepts(handlers, { url, method = 'GET', mode = 'cors', headers = {} }) {
  const ev = makeEvent({ request: { url: new URL(url, ORIGIN).href, method, mode, headers: new Headers(headers) } });
  handlers.fetch(ev);
  return !!ev.responded;
}

/* ─────────── Маршрутизація ─────────── */
{
  const { handlers } = loadSw();

  test('API: GET /api/* ніколи не перехоплюється', () => {
    assert.equal(intercepts(handlers, { url: '/api/ics' }), false);
    assert.equal(intercepts(handlers, { url: '/api/chat?x=1' }), false);
    assert.equal(intercepts(handlers, { url: '/api' }), false);
    // шлях API, схожий на статику, теж повз SW (без перевірки isApi його підхопило б правило для .json)
    assert.equal(intercepts(handlers, { url: '/api/export.json' }), false);
  });

  test('API: POST до API (чат, синхронізація, iCal) — повз SW', () => {
    assert.equal(intercepts(handlers, { url: '/api/sync', method: 'POST', headers: { 'x-pass': 'test' } }), false);
    assert.equal(intercepts(handlers, { url: '/api/chat', method: 'POST' }), false);
  });

  test('x-pass: будь-який запит із паролем не перехоплюється, навіть на статику', () => {
    assert.equal(intercepts(handlers, { url: '/_next/static/chunks/a.js', headers: { 'x-pass': 'test' } }), false);
  });

  test('чужий домен (джерело iCal) — повз SW', () => {
    assert.equal(intercepts(handlers, { url: 'https://example.com/cal.ics' }), false);
  });

  test('RSC-запити роутера не кешуються', () => {
    assert.equal(intercepts(handlers, { url: '/?_rsc=1x2y' }), false);
    assert.equal(intercepts(handlers, { url: '/', headers: { RSC: '1' } }), false);
    // Next 15 шле заголовки роутера в нижньому регістрі; Headers.has() від регістру не залежить — фіксуємо тестом.
    assert.equal(intercepts(handlers, { url: '/', headers: { rsc: '1', 'next-router-state-tree': '%5B%22%22%5D' } }), false);
    assert.equal(intercepts(handlers, { url: '/_next/static/chunks/app/page-x.js?_rsc=abc' }), false);
  });

  test('sw.js сам себе не кешує', () => {
    assert.equal(intercepts(handlers, { url: '/sw.js?v=abc123' }), false);
  });

  test('навігація, /_next/static/*, іконки, manifest і pdf.worker — через SW', () => {
    assert.equal(intercepts(handlers, { url: '/', mode: 'navigate' }), true);
    assert.equal(intercepts(handlers, { url: '/_next/static/chunks/app/page-1.js' }), true);
    assert.equal(intercepts(handlers, { url: '/_next/static/media/abc-s.p.woff2' }), true);
    assert.equal(intercepts(handlers, { url: '/icon-192.png' }), true);
    assert.equal(intercepts(handlers, { url: '/manifest.json' }), true);
    assert.equal(intercepts(handlers, { url: '/pdf.worker.min.mjs' }), true);
  });
}

test('версія кешу береться з ?v= і змінює імена кешів', () => {
  const a = loadSw().ctx, b = loadSw({ query: '?v=zzz' }).ctx;
  assert.match(vm.runInContext('SHELL', a), /^mp-shell-r\d+-abc123$/);
  assert.notEqual(vm.runInContext('SHELL', b), vm.runInContext('SHELL', a));
});

test('assetsFromHtml: знаходить скрипти, CSS, шрифти й чанки з RSC-даних', () => {
  const { ctx } = loadSw();
  const html = '<link rel="stylesheet" href="/_next/static/css/a1.css"/><script src="/_next/static/chunks/main-1.js" async></script>'
    + '<script>self.__next_f.push([1,"2:I[\\"static/chunks/app/page-9.js\\"]"])</script>';
  const css = '@font-face{src:url(/_next/static/media/f1-s.p.woff2) format("woff2")}';
  const got = [...vm.runInContext('assetsFromHtml', ctx)(html + css)].sort();
  assert.deepEqual(got, ['/_next/static/chunks/app/page-9.js', '/_next/static/chunks/main-1.js', '/_next/static/css/a1.css', '/_next/static/media/f1-s.p.woff2']);
});

/* ─────────── Навігація: network-first із фолбеком ─────────── */
const SHELL_NAME = 'mp-shell-r1-abc123';
const withShell = () => ({ [SHELL_NAME]: [['/', mk('<html>cached</html>')]] });

test('навігація: мережа відповіла 200 → свіжий HTML і оновлена оболонка в кеші', async () => {
  const sw = loadSw({ cachesInit: withShell(), fetchImpl: () => mk('<html>fresh</html>') });
  const ev = navEvent('/');
  sw.handlers.fetch(ev);
  const res = await ev.responded;
  assert.equal(await res.text(), '<html>fresh</html>');
  assert.equal(await sw.store.get(SHELL_NAME).get('/').clone().text(), '<html>fresh</html>');
});

test('навігація: мережа висить довше за тайм-аут → оболонка з кешу', async () => {
  const sw = loadSw({ cachesInit: withShell(), fetchImpl: () => new Promise(() => {}) });
  const ev = navEvent('/');
  sw.handlers.fetch(ev);
  await tick();
  sw.fireTimers(); // минуло NAV_TIMEOUT
  const res = await ev.responded;
  assert.equal(await res.text(), '<html>cached</html>');
});

test('навігація: сервер віддав 503 → оболонка з кешу, 503 у кеш не потрапляє', async () => {
  const sw = loadSw({ cachesInit: withShell(), fetchImpl: () => mk('down', 503) });
  const ev = navEvent('/');
  sw.handlers.fetch(ev);
  const res = await ev.responded;
  assert.equal(await res.text(), '<html>cached</html>');
  assert.equal(await sw.store.get(SHELL_NAME).get('/').clone().text(), '<html>cached</html>');
});

test('навігація: мережа недоступна → оболонка з кешу', async () => {
  const sw = loadSw({ cachesInit: withShell(), fetchImpl: () => { throw new TypeError('Failed to fetch'); } });
  const ev = navEvent('/');
  sw.handlers.fetch(ev);
  assert.equal(await (await ev.responded).text(), '<html>cached</html>');
});

test('навігація: 404, редирект і інший шлях не перезаписують оболонку', async () => {
  for (const [path, res] of [['/', mk('nf', 404)], ['/', mk('<html>r</html>', 200, { redirected: true })], ['/other', mk('<html>other</html>')]]) {
    const sw = loadSw({ cachesInit: withShell(), fetchImpl: () => res });
    const ev = navEvent(path);
    sw.handlers.fetch(ev);
    await ev.responded;
    assert.equal(await sw.store.get(SHELL_NAME).get('/').clone().text(), '<html>cached</html>', path);
  }
});

test('навігація: «/?code=…» (повернення з Google) і «/?error=…» — network-first, оболонку не перезаписують і під своїм ключем не кешуються', async () => {
  for (const path of ['/?code=abc-123', '/?code=abc&sb_flow_id=f1', '/?error=access_denied&error_description=x', '/?x=1']) {
    const sw = loadSw({ cachesInit: withShell(), fetchImpl: () => mk('<html>with-code</html>') });
    const ev = navEvent(path);
    sw.handlers.fetch(ev);
    const res = await ev.responded;
    assert.equal(await res.text(), '<html>with-code</html>', 'відповідь мережі: ' + path);
    assert.equal(sw.calls.fetched[0], path, 'запит пішов у мережу з query');
    const shell = sw.store.get(SHELL_NAME);
    assert.equal(await shell.get('/').clone().text(), '<html>cached</html>', 'оболонка не змінилась: ' + path);
    assert.deepEqual([...shell.keys()], ['/'], 'адреса з кодом не потрапила в кеш: ' + path);
  }
});
test('навігація: «/?code=…» без мережі → оболонка з кешу (код у URL лишається, обмін зробить сторінка)', async () => {
  const sw = loadSw({ cachesInit: withShell(), fetchImpl: () => { throw new TypeError('Failed to fetch'); } });
  const ev = navEvent('/?code=abc');
  sw.handlers.fetch(ev);
  assert.equal(await (await ev.responded).text(), '<html>cached</html>');
});

/* ─────────── Статика ─────────── */
test('cache-first: помилкові й чужі (opaque) відповіді не кешуються, успішна — кешується', async () => {
  const STATIC = 'mp-static-r1-abc123';
  const plan = { '/_next/static/chunks/a.js': mk('x', 500), '/_next/static/chunks/b.js': mk('x', 200, { type: 'opaque' }), '/_next/static/chunks/c.js': mk('c') };
  const sw = loadSw({ fetchImpl: p => plan[p] });
  for (const p of Object.keys(plan)) {
    const ev = makeEvent({ request: { url: ORIGIN + p, method: 'GET', mode: 'cors', headers: new Headers() } });
    sw.handlers.fetch(ev);
    await ev.responded;
  }
  const keys = [...(sw.store.get(STATIC) || new Map()).keys()];
  assert.deepEqual(keys, ['/_next/static/chunks/c.js']);
});

/* ─────────── Життєвий цикл ─────────── */
const HTML = '<link rel="stylesheet" href="/_next/static/css/a.css"/><script src="/_next/static/chunks/main.js"></script>';
const okFetch = p => (p === '/' ? mk(HTML) : p.endsWith('.css') ? mk('@font-face{src:url(/_next/static/media/f.woff2)}') : mk('ok'));

test('install: перше встановлення → skipWaiting; оболонка, статика й шрифт із CSS у кеші', async () => {
  const sw = loadSw({ active: null, fetchImpl: okFetch });
  await lifecyclePromise(sw, 'install');
  assert.equal(sw.calls.skipWaiting, 1);
  assert.ok(sw.store.get(SHELL_NAME).has('/'));
  assert.deepEqual([...sw.store.get('mp-static-r1-abc123').keys()].sort(), ['/_next/static/chunks/main.js', '/_next/static/css/a.css', '/_next/static/media/f.woff2']);
});

test('install: оновлення (є активний SW) → без skipWaiting, чекаємо на «Оновити»', async () => {
  const sw = loadSw({ active: { state: 'activated' }, fetchImpl: okFetch });
  await lifecyclePromise(sw, 'install');
  assert.equal(sw.calls.skipWaiting, 0);
});

test('message SKIP_WAITING → skipWaiting', () => {
  const sw = loadSw({ active: { state: 'activated' } });
  sw.handlers.message({ data: { type: 'SKIP_WAITING' } });
  assert.equal(sw.calls.skipWaiting, 1);
});

test('install: без оболонки (сервер 500) встановлення падає', async () => {
  const sw = loadSw({ fetchImpl: p => (p === '/' ? mk('err', 500) : mk('ok')) });
  await assert.rejects(lifecyclePromise(sw, 'install'));
});

test('activate: видаляє лише старі mp-* кеші, чужі й поточні лишає; claim()', async () => {
  const sw = loadSw({ cachesInit: { 'mp-shell-r1-old': [], 'mp-static-r1-old': [], [SHELL_NAME]: [], 'mp-static-r1-abc123': [], 'other-lib': [] } });
  await lifecyclePromise(sw, 'activate');
  assert.deepEqual([...sw.store.keys()].sort(), ['mp-shell-r1-abc123', 'mp-static-r1-abc123', 'other-lib']);
  assert.equal(sw.calls.claim, 1);
});

test('CACHE_URLS: кешує лише свою статику; /api, чужі домени й інше — ні', async () => {
  const sw = loadSw();
  const ev = makeEvent({ data: { type: 'CACHE_URLS', urls: [
    ORIGIN + '/_next/static/chunks/x.js', ORIGIN + '/icon-192.png', ORIGIN + '/api/x.json', ORIGIN + '/api/sync',
    'https://evil.example/_next/static/chunks/y.js', ORIGIN + '/some/page', 'not a url ::',
  ] } });
  sw.handlers.message(ev);
  await ev.settle();
  assert.deepEqual([...sw.store.get('mp-static-r1-abc123').keys()], ['/_next/static/chunks/x.js']);
  assert.deepEqual([...sw.store.get(SHELL_NAME).keys()], ['/icon-192.png']);
  assert.ok(!sw.calls.fetched.some(p => p.startsWith('/api')));
});

/* ─────────── Kill-switch ─────────── */
test('kill-шаблон: install → skipWaiting; activate → кеші mp-* видалено, реєстрацію знято, вкладки перезавантажено', async () => {
  const sw = loadSw({ src: KILL_SRC, active: { state: 'activated' }, cachesInit: { 'mp-shell-r1-x': [], 'mp-static-r1-x': [], 'other-lib': [] } });
  await lifecyclePromise(sw, 'install');
  assert.equal(sw.calls.skipWaiting, 1);
  await lifecyclePromise(sw, 'activate');
  assert.deepEqual([...sw.store.keys()], ['other-lib']);
  assert.equal(sw.calls.unregister, 1);
  assert.deepEqual(sw.calls.navigated, [ORIGIN + '/']);
  assert.equal(sw.handlers.fetch, undefined);
});

/* ─────────── Класифікація мережевих помилок (синхронізація, R-1) ─────────── */
test('netFetch: збій мережі (TypeError) → code "net" і стан «offline»', async () => {
  const e = await netFetch('/api/sync', {}, async () => { throw new TypeError('Load failed'); }).catch(x => x);
  assert.equal(isNetErr(e), true);
  assert.equal(syncStateOf(e), 'offline');
});

test('netFetch: AbortError прокидається без позначки', async () => {
  const ab = Object.assign(new Error('aborted'), { name: 'AbortError' });
  const e = await netFetch('/x', {}, async () => { throw ab; }).catch(x => x);
  assert.equal(e, ab);
  assert.equal(isNetErr(e), false);
});

test('syncStateOf: TypeError із власного коду (не мережа) — це «error», а не «offline»', () => {
  let bug; try { null.records; } catch (e) { bug = e; }
  assert.ok(bug instanceof TypeError);
  assert.equal(syncStateOf(bug), 'error');
  assert.equal(syncStateOf(new TypeError('Failed to fetch')), 'error'); // без позначки в джерелі — теж помилка
  assert.equal(syncStateOf(Object.assign(new Error('HTTP 500'), { code: 500 })), 'error');
});

/* ─────────── Реальна збірка (.next) ─────────── */
// assetsFromHtml перевіряється на HTML справжньої збірки Next (формат розмітки й RSC-даних змінюється між мажорними версіями).
// Без .next (не було `next build`) тест пропускається з позначкою — у CI запускайте після збірки.
{
  const root = new URL('../.next/', import.meta.url);
  const htmlUrl = new URL('server/app/index.html', root);
  test('assetsFromHtml: у HTML реальної збірки знаходить усі скрипти, CSS і шрифти, і всі вони є на диску', () => {
    if (!existsSync(htmlUrl)) {
      // REQUIRE_BUILD=1 (npm run test:build, CI після збірки): відсутність збірки — помилка, а не тихий пропуск.
      if (process.env.REQUIRE_BUILD === '1' || process.argv.includes('--require-build')) throw new Error('немає .next/server/app/index.html: REQUIRE_BUILD=1, спершу npm run build');
      console.log('# skip: немає .next/server/app/index.html — спершу npm run build'); return 'skip';
    }
    const { ctx } = loadSw();
    const html = readFileSync(htmlUrl, 'utf8');
    const found = new Set(ctx.assetsFromHtml(html));
    // Еталон — атрибути src/href, що вказують на /_next/static/* (те, що браузер завантажить для оболонки).
    const attrs = [...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+)"/g)].map(m => m[1]);
    assert.ok(attrs.length >= 5, 'у HTML мало посилань на статику: ' + attrs.length);
    for (const a of attrs) assert.ok(found.has(a), 'assetsFromHtml пропустив ' + a);
    for (const name of ['/_next/static/chunks/webpack-', '/_next/static/chunks/main-app-', '/_next/static/chunks/app/page-']) {
      assert.ok([...found].some(u => u.startsWith(name)), 'немає чанка ' + name);
    }
    const css = [...found].filter(u => u.endsWith('.css'));
    assert.ok(css.length >= 1, 'немає CSS');
    const fonts = new Set();
    for (const c of css) ctx.assetsFromHtml(readFileSync(new URL(c.replace('/_next/', ''), root), 'utf8')).forEach(u => fonts.add(u));
    assert.ok([...fonts].some(u => /\/media\/.+\.woff2$/.test(u)), 'у CSS немає шрифтів next/font');
    for (const u of [...found, ...fonts]) assert.ok(existsSync(new URL(u.replace('/_next/', ''), root)), 'знайдений шлях не існує у збірці: ' + u);
  });
}

let skipped = 0;
for (const [name, fn] of tests) {
  const r = await fn();
  if (r === 'skip') { skipped++; console.log('ok', n + skipped, '-', name, '# SKIP'); continue; }
  n++; console.log('ok', n + skipped, '-', name);
}
console.log(`\n${n} tests passed${skipped ? `, ${skipped} skipped (немає збірки .next)` : ''}`);
