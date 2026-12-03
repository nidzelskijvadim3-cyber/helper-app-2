/* KILL-SWITCH для service worker «Мій помічник». НЕ підключений до застосунку — це шаблон.
 *
 * Коли: у production потрапив SW, який ламає запуск, а сторінка не доходить до коду реєстрації
 * (або вимикача NEXT_PUBLIC_SW_OFF замало). Порядок дій — code-notes/offline/runbook.md:
 *   1) скопіювати цей файл поверх public/sw.js (URL /sw.js і scope / НЕ змінювати — ADR-0006 B1);
 *   2) у Vercel виставити NEXT_PUBLIC_SW_OFF=1, щоб сторінка не зареєструвала SW знову;
 *   3) деплой.
 * Браузер під час перевірки оновлення завантажить /sw.js?v=<стара версія>: статика ігнорує query,
 * заголовок no-cache уже задано → нові байти → install → одразу активація → прибирання → перезавантаження вкладок.
 *
 * Покрито тестом scripts/sw.test.mjs.
 */
'use strict';

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // 1. Прибрати всі кеші застосунку (лише наш префікс mp-).
    const names = await caches.keys();
    await Promise.all(names.filter(n => n.startsWith('mp-')).map(n => caches.delete(n)));
    if (self.registration.navigationPreload) { try { await self.registration.navigationPreload.disable(); } catch (e) {} }
    // 2. TODO(push, ADR-0006 B2): після появи push — перед unregister() відписатися:
    //    const sub = await self.registration.pushManager.getSubscription(); if (sub) await sub.unsubscribe();
    //    (рядок у push_subscriptions сервер прибере за 404/410 від push-сервісу або сторінка — при наступному вході).
    // 3. Зняти реєстрацію і перезавантажити відкриті вкладки: вони відкриються вже без SW, із мережі.
    await self.registration.unregister();
    const list = await self.clients.matchAll({ type: 'window' });
    await Promise.all(list.map(c => c.navigate(c.url).catch(() => {})));
  })());
});

// Жодного fetch-обробника: усі запити йдуть у мережу.
