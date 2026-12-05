'use client';
// Клієнт Supabase для браузера (етап 3: лише вхід; дані — етап 4).
// Ключ — publishable (публічний за задумом, доступ до даних обмежує RLS). Секретний ключ сюди не потрапляє ніколи.
import { authConfig, clientOptions, makeAuthFetch, AUTH_KEY, parseStored } from './auth-core';

// NEXT_PUBLIC_* підставляються під час збірки лише при прямому зверненні process.env.ІМʼЯ.
const CFG = authConfig(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);

// Немає env → вхід вимкнено, застосунок працює як до етапу 3 (merge до налаштування Vercel нічого не ламає).
export const authEnabled = !!CFG;

// supabase-js вантажиться окремими лінивими чанками (≈ 170 + 70 КБ мініфікованого JS без gzip) після першого кадру:
// ворота вирішують за сховищем (readStored), тож перший екран не чекає на бібліотеку. Офлайн чанки беруться з кешу SW
// (cache-first для /_next/static); якщо їх там ще немає, застосунок із сесією все одно відкривається,
// а автооновлення токена почнеться з мережею.
let clientP = null;
export function getSupa() {
  if (!CFG || typeof window === 'undefined') return Promise.resolve(null);
  if (!clientP) {
    clientP = import('@supabase/supabase-js')
      .then(({ createClient }) => createClient(CFG.url, CFG.key, clientOptions(window.localStorage, makeAuthFetch((u, o) => window.fetch(u, o)))))
      .catch(e => { clientP = null; const n = new Error('supabase-js chunk failed to load'); n.code = 'net'; n.cause = e; throw n; });
  }
  return clientP;
}

// Сесія зі сховища без мережі: ворота вирішують за нею (див. parseStored).
export function readStored() {
  try { return parseStored(window.localStorage.getItem(AUTH_KEY)); } catch (e) { return null; }
}
