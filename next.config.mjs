import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Версія збірки для service worker (app/pwa.js реєструє /sw.js?v=<версія>).
// Нова версія = новий SW, скидання кешів і плашка «Доступна нова версія».
// На Vercel — лише SHA коміту: повторний деплой того самого коміту (redeploy, зміна env) не змушує
// користувачів завантажувати все заново. Наслідок: зміна лише env без зміни коду SW не оновить —
// для цього підвищіть SW_REV у public/sw.js (змінені байти sw.js оновлюють SW і без нової версії).
// Локально SHA немає — беремо час збірки, щоб кожна збірка давала нову версію (перевірка плашки).
// Записуємо в process.env до старту компіляцій, щоб усі воркери збірки бачили одне значення.
if (!process.env.NEXT_PUBLIC_SW_VERSION) {
  const sha = (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 12);
  process.env.NEXT_PUBLIC_SW_VERSION = sha || 'local-' + Date.now().toString(36);
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  env: { NEXT_PUBLIC_SW_VERSION: process.env.NEXT_PUBLIC_SW_VERSION },
  // Корінь трасування — тека проєкту. Інакше Next 15 бере найвищий package-lock.json вище по дереву
  // (напр. у домашній теці), попереджає про workspace root і трасує файли серверних функцій від нього.
  outputFileTracingRoot: path.dirname(fileURLToPath(import.meta.url)),
  // next/image не використовується: вимикаємо оптимізатор зображень (/_next/image), щоб прибрати
  // поверхню атак Image Optimization API (GHSA-2464-fhr4-w9xw, GHSA-2xp9-vwfh-vxw4, GHSA-h64f-5h5j-jqjh тощо),
  // у 14.2.x не були виправлені; у 15.5 лишаємо вимкненим — next/image досі не потрібен.
  images: { unoptimized: true },
  // sw.js завжди перевіряється на сервері: інакше HTTP-кеш може затримати оновлення.
  async headers() {
    return [{ source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }] }];
  },
};

export default nextConfig;
