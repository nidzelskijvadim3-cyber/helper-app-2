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
  // sw.js завжди перевіряється на сервері: інакше HTTP-кеш може затримати оновлення.
  async headers() {
    return [{ source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }] }];
  },
};

export default nextConfig;
