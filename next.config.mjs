// Версія збірки для service worker (app/pwa.js реєструє /sw.js?v=<версія>).
// Кожна нова збірка = нова версія = новий SW і плашка «Доступна нова версія».
// Записуємо в process.env до старту компіляцій, щоб усі воркери збірки бачили одне значення.
if (!process.env.NEXT_PUBLIC_SW_VERSION) {
  const sha = (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7);
  process.env.NEXT_PUBLIC_SW_VERSION = (sha ? sha + '-' : '') + Date.now().toString(36);
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  env: { NEXT_PUBLIC_SW_VERSION: process.env.NEXT_PUBLIC_SW_VERSION },
  // sw.js завжди перевіряється на сервері: інакше HTTP-кеш може затримати оновлення.
  async headers() {
    return [{ source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }] }];
  },
};

export default nextConfig;
