/* Service worker «Мій помічник»: офлайн-запуск PWA.
 *
 * Реєструється з app/pwa.js як /sw.js?v=<версія збірки> (лише в production-збірці).
 * Версія з query-рядка = суфікс імен кешів. Нова збірка → новий URL скрипта → браузер ставить новий SW,
 * він чекає (waiting), а сторінка показує плашку «Доступна нова версія — Оновити». Активація — лише
 * після натискання (повідомлення SKIP_WAITING), тож посеред роботи в редакторі нічого не перезавантажується.
 *
 * Стратегії:
 *   навігація (HTML)          — network-first (тайм-аут 4 с) → фолбек на закешовану оболонку «/»;
 *   /_next/static/* (хешовані) — cache-first;
 *   іконки, manifest, pdf.worker — stale-while-revalidate;
 *   /api/*, запити з x-pass, не-GET, чужі домени, RSC — НІКОЛИ не кешуються (SW їх не чіпає).
 *
 * Структура файлу: 1) конфіг, 2) встановлення/активація, 3) fetch, 4) повідомлення від сторінки,
 * 5) PUSH-НАГАДУВАННЯ (якір нижче — порожній блок для наступного етапу).
 */
'use strict';

/* ───────────── 1. Конфіг ───────────── */
// SW_REV — ревізія логіки цього файлу: підвищуйте, якщо змінили стратегії кешування без нової збірки застосунку.
const SW_REV = 1;
// FORCE — термінове виправлення: нова версія активується одразу (skipWaiting), не чекаючи «Оновити».
// Ставте true лише для критичних правок у цьому файлі (разом із SW_REV+1) і повертайте false наступним релізом.
// Наслідок: сторінка, відкрита на старому коді, працює далі з новими кешами; перезавантаження — лише за плашкою.
const FORCE = false;
const BUILD = new URL(self.location.href).searchParams.get('v') || 'dev';
const VERSION = 'r' + SW_REV + '-' + BUILD;
const PREFIX = 'mp-';
const SHELL = PREFIX + 'shell-' + VERSION;   // оболонка «/» і публічна статика
const STATIC = PREFIX + 'static-' + VERSION; // /_next/static/* (JS, CSS, шрифти next/font)
const KEEP = [SHELL, STATIC];
const NAV_TIMEOUT = 4000;

// Публічні файли, без яких застосунок не відкриється або виглядатиме зламаним офлайн.
const SHELL_URLS = [
  '/',
  '/manifest.json',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-192.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/pdf.worker.min.mjs',
];
// Публічна статика поза /_next/static, яку кешуємо stale-while-revalidate.
const PUBLIC_STATIC = /\.(?:png|svg|ico|webp|jpg|jpeg|json|webmanifest|mjs|woff2?)$/i;

const sameOrigin = url => url.origin === self.location.origin;
const isApi = url => url.pathname === '/api' || url.pathname.startsWith('/api/');
const isNextStatic = url => url.pathname.startsWith('/_next/static/');
const isShellUrl = url => url.pathname === '/' && !url.search;
const isRsc = (req, url) => req.headers.has('RSC') || req.headers.has('Next-Router-State-Tree') || url.searchParams.has('_rsc');
// Відповідь, яку безпечно класти в кеш: успішна, своя (basic), без редиректу.
const cacheable = res => !!res && res.ok && res.type === 'basic' && !res.redirected;

// Усі посилання на /_next/static/* в HTML оболонки (скрипти, CSS, preload шрифтів, чанки з RSC-даних).
function assetsFromHtml(html) {
  const out = new Set();
  const re = /(?:\/_next\/)?static\/(?:chunks|css|media)\/[^"'\\\s)<>]+/g;
  let m;
  while ((m = re.exec(html))) {
    const p = m[0].startsWith('/_next/') ? m[0] : '/_next/' + m[0];
    out.add(p);
  }
  return [...out];
}

async function addAll(cacheName, urls) {
  const cache = await caches.open(cacheName);
  // По одному і без падіння всього встановлення: один недоступний файл не має блокувати SW.
  await Promise.all(urls.map(async u => {
    try {
      if (await cache.match(u)) return;
      const res = await fetch(u, { cache: 'no-cache', credentials: 'same-origin' });
      if (cacheable(res)) await cache.put(u, res);
    } catch (e) { /* офлайн або 404 — докешується під час роботи */ }
  }));
}

/* ───────────── 2. Встановлення й активація ───────────── */
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    // Оболонка обов'язкова: без «/» SW не встановлюємо (інакше офлайн-запуск не спрацює).
    const shell = await caches.open(SHELL);
    const res = await fetch('/', { cache: 'no-cache', credentials: 'same-origin' });
    if (!cacheable(res)) throw new Error('sw: shell fetch failed ' + res.status);
    const html = await res.clone().text();
    await shell.put('/', res);
    await addAll(SHELL, SHELL_URLS.filter(u => u !== '/'));
    const assets = assetsFromHtml(html);
    await addAll(STATIC, assets);
    // Шрифти next/font (/_next/static/media/*.woff2) згадані лише в CSS — дістаємо їх звідти.
    const stat = await caches.open(STATIC);
    const fonts = new Set();
    for (const css of assets.filter(u => u.endsWith('.css'))) {
      const r = await stat.match(css);
      if (r) assetsFromHtml(await r.text()).forEach(u => fonts.add(u));
    }
    await addAll(STATIC, [...fonts]);
    // Перше встановлення (сторінкою ще ніхто не керує) — активуємось одразу.
    // Оновлення — чекаємо на SKIP_WAITING від сторінки (плашка «Оновити»).
    // FORCE — аварійний виняток (див. конфіг).
    if (!self.registration.active || FORCE) await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(n => n.startsWith(PREFIX) && !KEEP.includes(n)).map(n => caches.delete(n)));
    if (self.registration.navigationPreload) { try { await self.registration.navigationPreload.enable(); } catch (e) {} }
    await self.clients.claim();
  })());
});

/* ───────────── 3. Fetch ───────────── */
async function networkFirstNav(event) {
  const cache = await caches.open(SHELL);
  const net = (async () => {
    const pre = event.preloadResponse ? await event.preloadResponse.catch(() => null) : null;
    const res = pre || await fetch(event.request);
    // Оболонку оновлюємо лише відповіддю на «/» (start_url) без query; інші шляхи не засмічують кеш.
    // «/?code=…» (повернення з входу через Google) та інші адреси з query оболонку не перезаписують.
    if (cacheable(res) && isShellUrl(new URL(event.request.url))) await cache.put('/', res.clone());
    if (res.status >= 500) throw new Error('sw: server ' + res.status); // сервер лежить — краще оболонка з кешу
    return res;
  })();
  try {
    return await Promise.race([
      net,
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), NAV_TIMEOUT)),
    ]);
  } catch (e) {
    const cached = await cache.match('/');
    if (cached) { event.waitUntil(net.catch(() => {})); return cached; }
    return net; // кешу ще немає — чекаємо мережу як є (або браузерна помилка офлайн)
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (cacheable(res)) await cache.put(req, res.clone());
  return res;
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(event.request, { ignoreSearch: true });
  const net = fetch(event.request).then(res => {
    if (cacheable(res)) return cache.put(new URL(event.request.url).pathname, res.clone()).then(() => res);
    return res;
  });
  if (hit) { event.waitUntil(net.catch(() => {})); return hit; }
  return net;
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;                       // POST /api/chat, /api/sync, /api/ics — повз SW
  const url = new URL(req.url);
  if (!sameOrigin(url)) return;                           // чужі домени (iCal-джерела тощо) — повз SW
  if (isApi(url) || req.headers.has('x-pass')) return;    // ніколи не кешуємо API і запити з паролем
  if (url.pathname === '/sw.js') return;
  if (req.mode === 'navigate') { event.respondWith(networkFirstNav(event)); return; }
  if (isRsc(req, url)) return;                            // RSC-дані залежать від стану роутера — не кешуємо
  if (isNextStatic(url)) { event.respondWith(cacheFirst(req)); return; }
  if (PUBLIC_STATIC.test(url.pathname)) { event.respondWith(staleWhileRevalidate(event)); return; }
  // усе інше — мережа без участі SW
});

/* ───────────── 4. Повідомлення від сторінки ───────────── */
self.addEventListener('message', event => {
  const d = event.data || {};
  if (d.type === 'SKIP_WAITING') { self.skipWaiting(); return; }
  if (d.type === 'VERSION') { event.source && event.source.postMessage({ type: 'VERSION', version: VERSION }); return; }
  // Сторінка надсилає вже завантажені ресурси (зокрема ті, що прийшли до того, як SW почав керувати сторінкою).
  if (d.type === 'CACHE_URLS' && Array.isArray(d.urls)) {
    const urls = d.urls.map(u => { try { return new URL(u, self.location.origin); } catch (e) { return null; } })
      .filter(u => u && sameOrigin(u) && !isApi(u));
    const stat = urls.filter(isNextStatic).map(u => u.pathname);
    const pub = urls.filter(u => !isNextStatic(u) && PUBLIC_STATIC.test(u.pathname)).map(u => u.pathname);
    event.waitUntil(Promise.all([addAll(STATIC, stat), addAll(SHELL, pub)]));
  }
});

/* ───────────── 5. PUSH-НАГАДУВАННЯ ─────────────
 * @anchor push-reminders
 * Місце для обробників push і notificationclick (етап «Нагадування», проєктує архітектор).
 * Додавайте їх окремим блоком тут, не змішуючи з логікою кешування вище. Орієнтир:
 *
 *   self.addEventListener('push', event => {
 *     const data = event.data ? event.data.json() : {};
 *     event.waitUntil(self.registration.showNotification(data.title || 'Мій помічник', { body: data.body, tag: data.tag, data }));
 *   });
 *   self.addEventListener('notificationclick', event => {
 *     event.notification.close();
 *     event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true })
 *       .then(list => (list[0] ? list[0].focus() : self.clients.openWindow('/'))));
 *   });
 *
 * Зауваги: зміна цього файлу сама по собі оновить SW (байтове порівняння), але кешів не скине —
 * для цього підвищіть SW_REV. На iOS Web Push працює лише для PWA, встановленої на екран «Домой» (iOS 16.4+).
 */
