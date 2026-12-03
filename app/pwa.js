'use client';
// Офлайн-запуск: реєстрація service worker (public/sw.js), стан мережі й плашка оновлення.
//
// Реєстрація — лише в production-збірці (next build + next start / Vercel). У `next dev` SW вимкнено,
// щоб не заважати HMR (dev-чанки не хешовані, cache-first їх «заморозив» би).
// Ручна перевірка в dev: localStorage['helper-sw'] = '1' і перезавантажити (після — '0' або видалити ключ).
// Аварійне вимкнення (runbook: code-notes/offline/runbook.md):
//   - для всіх: деплой зі змінною оточення NEXT_PUBLIC_SW_OFF=1 → при першому онлайн-запуску SW знімається з реєстрації;
//   - якщо сторінка не доходить до цього коду — kill-версія public/sw.js (шаблон scripts/sw-kill.template.js);
//   - на одному пристрої з консоллю: localStorage['helper-sw'] = '0'.
import { useEffect, useRef, useState } from 'react';
import { t as tr } from './i18n';
import { preloadPdfLibs } from './pdfio';

const FLAG = 'helper-sw';
const WARM_KEY = 'helper-sw-warm'; // версія, для якої pdf.js і jsPDF уже прогріті в кеші
const VERSION = process.env.NEXT_PUBLIC_SW_VERSION || 'dev';
const UPDATE_EVERY = 60 * 60 * 1000; // планшет із PWA може бути відкритий днями — перевіряємо оновлення щогодини й при поверненні

function swWanted() {
  if (process.env.NEXT_PUBLIC_SW_OFF === '1') return false; // серверний вимикач (Vercel env), без консолі на пристрої
  let flag = null;
  try { flag = localStorage.getItem(FLAG); } catch (e) {}
  return process.env.NODE_ENV === 'production' ? flag !== '0' : flag === '1';
}

const idle = fn => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 5000 }) : setTimeout(fn, 1500));

// Ресурси, які сторінка вже завантажила до того, як SW почав нею керувати (перший візит): просимо SW їх закешувати.
function warmCache(sw) {
  try {
    const urls = performance.getEntriesByType('resource').map(e => e.name).filter(u => u.startsWith(location.origin + '/_next/static/'));
    sw.postMessage({ type: 'CACHE_URLS', urls: [...new Set(urls)] });
  } catch (e) {}
  // pdf.js і jsPDF вантажаться динамічно лише при першому PDF — підтягуємо заздалегідь, щоб працювали офлайн.
  // Один раз на версію: імпорт виконує ~700 КБ JS, на кожному запуску iPad це зайве.
  // Чанки лягають у кеш того SW, який зараз керує сторінкою. Тому позначка «прогріто» — для пари
  // «версія SW | версія сторінки»: після «Оновити» пара змінюється і прогрів повторюється в кеші нового SW.
  // Без цього після деплою (HTML N+1 під SW N) офлайн-імпорт PDF падав би з ChunkLoadError (рев'ю, N-1).
  let swV = '';
  try { swV = new URL(sw.scriptURL).searchParams.get('v') || ''; } catch (e) {}
  const pair = swV + '|' + VERSION;
  let done = null;
  try { done = localStorage.getItem(WARM_KEY); } catch (e) {}
  if (done === pair) return;
  preloadPdfLibs().then(rs => { if (rs.every(r => r.status === 'fulfilled')) { try { localStorage.setItem(WARM_KEY, pair); } catch (e) {} } }).catch(() => {});
}

export function useOnline() {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const up = () => setOnline(navigator.onLine !== false);
    up();
    window.addEventListener('online', up); window.addEventListener('offline', up);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', up); };
  }, []);
  return online;
}

// { update: є нова версія, що чекає; apply(): активувати й перезавантажити; dismiss(): сховати плашку до наступної версії }
export function useSwUpdate() {
  const [update, setUpdate] = useState(false);
  const regRef = useRef(null);
  const reloading = useRef(false);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const sw = navigator.serviceWorker;
    if (!swWanted()) {
      // TODO(push, ADR-0006 B2): перед unregister() відписатися від push — pushManager.getSubscription()?.unsubscribe()
      // і DELETE свого рядка в push_subscriptions (якщо користувач увійшов). unregister() знищує підписку мовчки.
      sw.getRegistrations().then(rs => rs.forEach(r => { if ((r.active || r.waiting || r.installing || {}).scriptURL?.includes('/sw.js')) r.unregister(); })).catch(() => {});
      // Кеші оболонки теж прибираємо, щоб вимкнений SW не залишав мегабайти статики (рев'ю, N-3).
      if (typeof caches !== 'undefined') caches.keys().then(ks => ks.filter(k => k.startsWith('mp-')).forEach(k => caches.delete(k))).catch(() => {});
      return;
    }
    let alive = true, iv = 0;
    const waiting = reg => { if (alive && reg.waiting && sw.controller) setUpdate(true); };
    const watch = reg => {
      waiting(reg);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        if (w) w.addEventListener('statechange', () => { if (w.state === 'installed') waiting(reg); });
      });
    };
    // Перезавантаження — лише якщо користувач сам натиснув «Оновити» (без раптових перезавантажень у редакторі).
    const onCtrl = () => { if (reloading.current) window.location.reload(); };
    sw.addEventListener('controllerchange', onCtrl);
    const check = () => { if (document.visibilityState === 'visible' && regRef.current && navigator.onLine !== false) regRef.current.update().catch(() => {}); };

    sw.register('/sw.js?v=' + encodeURIComponent(VERSION), { scope: '/' }).then(reg => {
      if (!alive) return; // ефект уже знято — не вішаємо слухачів і таймер, які ніхто не прибере
      regRef.current = reg; watch(reg);
      document.addEventListener('visibilitychange', check);
      iv = setInterval(check, UPDATE_EVERY);
    }).catch(e => console.warn('[sw] registration failed', e));

    // Кешуємо вже завантажене, коли SW почне керувати сторінкою (на першому візиті — після clients.claim()).
    const warm = () => idle(() => { if (sw.controller) warmCache(sw.controller); });
    if (sw.controller) warm(); else sw.addEventListener('controllerchange', warm, { once: true });

    return () => { alive = false; clearInterval(iv); sw.removeEventListener('controllerchange', onCtrl); sw.removeEventListener('controllerchange', warm); document.removeEventListener('visibilitychange', check); };
  }, []);

  const apply = () => {
    const reg = regRef.current;
    reloading.current = true;
    if (reg && reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
    else window.location.reload();
  };
  return { update, apply, dismiss: () => setUpdate(false) };
}

// Плашки над контентом: «Немає мережі» (лише інформує, не перехоплює дотики) і «Доступна нова версія — Оновити».
// hold: не показувати плашку оновлення (відкритий редактор) — вона з'явиться, щойно редактор закриють.
export function PwaBar({ hold }) {
  const online = useOnline();
  const { update, apply, dismiss } = useSwUpdate();
  const showUpd = update && !hold;
  return <div className="pwa-bar">
    {/* aria-live-регіон завжди в DOM, щоб скринрідер оголосив появу/зникнення статусу */}
    <div role="status" aria-live="polite" className="pwa-live">
      {!online && <span className="netp"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 8.8a15 15 0 0 1 4.2-2.6M10.7 5.1A15 15 0 0 1 22 8.8M5 12.5a10 10 0 0 1 5.2-2.7M16.5 10.6a10 10 0 0 1 2.5 1.9M8.5 16.1a5 5 0 0 1 7 0M12 20h.01M3 3l18 18" /></svg>{tr("Немає мережі")}</span>}
      {showUpd && <span className="updb"><span>{tr("Доступна нова версія")}</span>
        <button className="updb-go" onClick={apply}>{tr("Оновити")}</button>
        <button className="updb-x" onClick={dismiss} aria-label={tr("Пізніше")} title={tr("Пізніше")}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button></span>}
    </div>
  </div>;
}
