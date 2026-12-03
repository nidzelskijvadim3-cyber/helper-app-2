// Тести маршрутизації public/sw.js: що SW перехоплює, а що пропускає повз себе. Запуск: node scripts/sw.test.mjs
// sw.js — класичний скрипт воркера; виконуємо його у vm з мінімальною заглушкою `self` (без браузера й мережі).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let n = 0; const test = (name, fn) => { fn(); n++; console.log('ok', n, '-', name); };

const ORIGIN = 'https://helper-app-2.vercel.app';
function loadSw(query = '?v=abc123') {
  const handlers = {};
  const self = {
    location: { href: ORIGIN + '/sw.js' + query, origin: ORIGIN },
    registration: { active: null },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    clients: { claim: async () => {} },
    skipWaiting: async () => {},
  };
  const ctx = vm.createContext({ self, URL, Headers, Set, Promise, console, setTimeout });
  vm.runInContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), ctx);
  return { handlers, ctx };
}

// Викликає fetch-обробник і повертає true, якщо SW узяв запит на себе (respondWith).
function intercepts(handlers, { url, method = 'GET', mode = 'cors', headers = {} }) {
  let took = false;
  const event = {
    request: { url: new URL(url, ORIGIN).href, method, mode, headers: new Headers(headers) },
    respondWith: p => { took = true; if (p && p.catch) p.catch(() => {}); },
    waitUntil: () => {},
  };
  handlers.fetch(event);
  return took;
}

const { handlers, ctx } = loadSw();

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

test('версія кешу береться з ?v= і змінює імена кешів', () => {
  assert.match(vm.runInContext('SHELL', ctx), /^mp-shell-r\d+-abc123$/);
  const other = loadSw('?v=zzz').ctx;
  assert.notEqual(vm.runInContext('SHELL', other), vm.runInContext('SHELL', ctx));
});

test('assetsFromHtml: знаходить скрипти, CSS, шрифти й чанки з RSC-даних', () => {
  const html = '<link rel="stylesheet" href="/_next/static/css/a1.css"/><script src="/_next/static/chunks/main-1.js" async></script>'
    + '<script>self.__next_f.push([1,"2:I[\\"static/chunks/app/page-9.js\\"]"])</script>';
  const css = '@font-face{src:url(/_next/static/media/f1-s.p.woff2) format("woff2")}';
  const got = [...vm.runInContext('assetsFromHtml', ctx)(html + css)].sort();
  assert.deepEqual(got, ['/_next/static/chunks/app/page-9.js', '/_next/static/chunks/main-1.js', '/_next/static/css/a1.css', '/_next/static/media/f1-s.p.woff2']);
});

console.log(`\n${n} tests passed`);
