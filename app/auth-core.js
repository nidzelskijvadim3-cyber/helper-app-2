// Вхід через Google (основний) і за кодом з листа (запасний) — етап 3, ADR-0001, ADR-0009, D-5, D-7:
// чиста логіка без React і без браузерних API (браузерні об'єкти передаються параметрами).
// Покрито scripts/auth.test.mjs (Node, без мережі; supabase-js — з підміненим fetch).

// Ключ сесії supabase-js у localStorage. Свій, а не типовий sb-<ref>-auth-token: так вихід і очищення пристрою
// знають точне імʼя, а ворота читають сесію без запуску клієнта.
export const AUTH_KEY = 'helper-auth';
export const CODE_LEN = 6; // довжина коду: Supabase → Authentication → Email → «Email OTP Length» = 6
export const RESEND_S = 60; // повторна відправка не частіше 1 разу на 60 с (обмеження Supabase на користувача)
export const OTP_TTL_S = 900; // строк коду: Supabase → «Email OTP Expiration» = 900 с (security A-1); лише для тексту помилки

// Налаштування з env: обидві змінні задані й URL коректний. Інакше вхід вимкнено — застосунок працює як до етапу 3.
export function authConfig(url, key) {
  const u = String(url || '').trim(), k = String(key || '').trim();
  if (!u || !k) return null;
  try {
    const p = new URL(u);
    const local = p.hostname === 'localhost' || p.hostname === '127.0.0.1';
    if (p.protocol !== 'https:' && !(local && p.protocol === 'http:')) return null;
  } catch (e) { return null; }
  return { url: u.replace(/\/+$/, ''), key: k };
}

// Параметри клієнта supabase-js: сесія в localStorage, автооновлення токена.
// Вхід через Google (рішення CEO, 2026-12-06) — PKCE: після Google Supabase повертає на «/?code=…», і supabase-js
// під час ініціалізації сам обмінює код на сесію (detectSessionInUrl) — якщо в сховищі є code verifier цього пристрою.
// Вхід кодом з листа (verifyOtp) від flowType не залежить і працює як раніше.
export const clientOptions = (storage, fetchImpl) => ({
  auth: { storageKey: AUTH_KEY, storage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
  ...(fetchImpl ? { global: { fetch: fetchImpl } } : {}),
});

// fetch для Auth (R-1, ADR-0009 п. 2). supabase-js видаляє сесію на будь-яку «не мережеву» відповідь на оновлення токена,
// зокрема на 511 від captive portal (гостьовий Wi-Fi) або HTML-сторінку проксі. Справжня відповідь GoTrue — завжди JSON
// (крім 204 на /logout), тож відповідь /auth/v1/* зі статусом 511 або без JSON перетворюємо на мережеву помилку (TypeError):
// supabase-js тоді лишає сесію і повторить пізніше. JSON без Content-Type теж вважається мережевою помилкою:
// для GoTrue такого не буває, а помилитися в бік «не виходити» безпечніше (N2-1). Інші запити (PostgREST, Storage на етапі 4) не чіпаємо.
export function makeAuthFetch(f) {
  return async (url, opts) => {
    const r = await f(url, opts);
    if (!/\/auth\/v1\//.test(String(url && url.url ? url.url : url))) return r;
    if (r.status === 204) return r;
    const ct = (r.headers && r.headers.get && r.headers.get('content-type')) || '';
    if (r.status === 511 || !/json/i.test(ct)) throw new TypeError('Network error: not an Auth response (' + r.status + ')');
    return r;
  };
}

// Збережена сесія (рядок із localStorage) → { email, userId } або null.
// Ворота дивляться саме на сховище: supabase-js видаляє сесію лише тоді, коли Auth її відхилив (400/401),
// а мережеву помилку під час оновлення токена лишає (AuthRetryableFetchError). Тому «сесія є в сховищі» = «вхід виконано»,
// навіть якщо access-токен прострочений і мережі немає (ADR-0009 п. 2: мережева помилка — не вихід).
export function parseStored(raw) {
  if (!raw) return null;
  let s; try { s = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return null; }
  if (!s || typeof s !== 'object') return null;
  if (s.currentSession && typeof s.currentSession === 'object') s = s.currentSession; // старий формат supabase-js
  if (typeof s.refresh_token !== 'string' || !s.refresh_token || !s.user || typeof s.user.id !== 'string') return null;
  return { email: typeof s.user.email === 'string' ? s.user.email : '', userId: s.user.id };
}

// Ворота (D-3, D-5): без налаштувань — застосунок як раніше; із сесією — застосунок (і офлайн теж);
// без сесії — лише екран входа, а без мережі — «Потрібен інтернет для першого входу».
// pending — у URL повернення від Google з кодом (?code=…), обмін ще йде: 'wait' (завантаження), а не екран входу.
export function gateState({ enabled, stored, online, pending = false }) {
  if (!enabled) return 'app';
  if (stored) return 'app';
  if (pending && online) return 'wait';
  return online ? 'login' : 'offline';
}

// Подія supabase-js → новий стан воріт. SIGNED_OUT приходить і після нашого «Вийти», і коли Auth відхилив
// refresh-токен (сесію відкликано, акаунт видалено). Вирішує сховище: поки сесія там є, лишаємось у застосунку.
export function gateAfterEvent({ event, stored, online, current }) {
  if (stored) return { gate: 'app', notice: '' };
  if (event === 'SIGNED_OUT' && current === 'app') return { gate: online ? 'login' : 'offline', notice: 'ended' };
  return { gate: current === 'app' ? (online ? 'login' : 'offline') : current, notice: '' };
}

// Подія storage для ключа сесії з іншої вкладки → подія для gateAfterEvent (R-4).
export const storageEvent = newValue => (newValue ? 'SIGNED_IN' : 'SIGNED_OUT');

// ---------- Власник даних на пристрої (R-2, підготовка до етапу 4) ----------
// Під час входу запамʼятовуємо, чий це пристрій (userId першого входу). Етап 3 нічого з цим не робить, крім попередження:
// якщо увійшов інший користувач, а дані попереднього лишились (вихід до етапу 4 їх не видаляє), власника НЕ перезаписуємо —
// етап 4 має побачити розбіжність і спитати, перш ніж переносити ці дані в акаунт.
// TODO(етап 4): перед перенесенням локальних даних в акаунт звіряти helper-auth-owner з session.user.id.
export const OWNER_KEY = 'helper-auth-owner';
export function ownerOnSignIn(prev, userId, hasData) {
  if (!userId) return { write: false, warn: false };
  if (!prev) return { write: true, warn: false };
  if (prev === userId) return { write: false, warn: false };
  // R2-2: власника не перезаписуємо ніколи — `hasData` не бачить документів IndexedDB, тож зміну власника
  // лише позначаємо попередженням і вирішуємо на етапі 4, до будь-якого перенесення даних.
  void hasData;
  return { write: false, warn: true };
}

// ---------- Форма входу ----------
export const normEmail = s => String(s || '').trim().toLowerCase();
// Перевірка лише форми адреси; чи існує поштова скринька, знає тільки сервер.
export const validEmail = s => { const e = normEmail(s); return e.length <= 254 && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(e); };
// Код: лише цифри; вставка «123 456» або «Код: 123456» теж працює.
export const cleanCode = s => String(s || '').replace(/\D/g, '').slice(0, CODE_LEN);
export const resendLeft = (sentAt, now) => (sentAt ? Math.max(0, RESEND_S - Math.floor((now - sentAt) / 1000)) : 0);

export const otpInit = { step: 'email', email: '', code: '', busy: false, err: '', sentAt: 0, info: '' };
// Стан форми: step 'email' → 'code'; busy — запит у дорозі (кнопка заблокована, ввід не губиться);
// err — ключ помилки (див. AUTH_ERR в auth.js); info — ненавʼязливе повідомлення (код надіслано ще раз).
export function otpReducer(s, a) {
  switch (a.type) {
    case 'email': return { ...s, email: a.value, err: s.err === 'email' ? '' : s.err };
    case 'code': return { ...s, code: cleanCode(a.value), err: s.err === 'code' || s.err === 'invalid' || s.err === 'expired' ? '' : s.err };
    case 'send': return validEmail(s.email) ? { ...s, busy: true, err: '', info: '' } : { ...s, err: 'email' };
    case 'sent': return { ...s, busy: false, step: 'code', email: normEmail(s.email), sentAt: a.at, code: a.resend ? '' : s.code, err: '', info: a.resend ? 'resent' : '' };
    case 'verify': return s.code.length === CODE_LEN ? { ...s, busy: true, err: '', info: '' } : { ...s, err: 'code' };
    case 'fail': return { ...s, busy: false, err: a.err || 'unknown' };
    case 'back': return { ...otpInit, email: s.email };
    case 'done': return { ...s, busy: false, step: 'done', err: '' };
    default: return s;
  }
}

// Помилки supabase-js → ключ для тексту. online — navigator.onLine у момент помилки.
// verifyOtp повертає otp_expired і для неправильного, і для простроченого коду («Token has expired or is invalid»);
// розрізняємо за часом від відправки: старше за строк коду → 'expired', інакше → 'invalid'.
export function classifyAuthError(err, { online = true, sentAt = 0, now = Date.now(), phase = 'send' } = {}) {
  if (!err) return '';
  const code = err.code || '', status = Number(err.status) || 0;
  if (err.name === 'AuthRetryableFetchError' || err.code === 'net' || (status === 0 && /fetch|network|load failed/i.test(String(err.message || '')))) {
    if (!online) return 'offline';
    return status >= 500 ? 'server' : 'unreachable';
  }
  if (status === 429 || code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit') return phase === 'verify' ? 'tooMany' : 'tooManySend';
  if (code === 'otp_expired' || code === 'invalid_credentials' || (phase === 'verify' && (status === 401 || status === 403))) {
    return sentAt && now - sentAt > OTP_TTL_S * 1000 ? 'expired' : 'invalid';
  }
  if (code === 'email_address_invalid' || code === 'validation_failed') return phase === 'verify' ? 'invalid' : 'email';
  if (code === 'captcha_failed') return 'captcha';
  if (code === 'signup_disabled' || code === 'otp_disabled' || code === 'email_provider_disabled' || code === 'email_address_not_authorized') return 'unavailable';
  if (status >= 500) return 'server';
  return 'unknown';
}

// Тонкі обгортки над supabase-js (client — створений клієнт або мок з тим самим інтерфейсом).
// Відкрита реєстрація (D-7): shouldCreateUser: true, і відповідь однакова для нової та наявної адреси —
// з тексту не видно, чи існує акаунт (PRD US-C01). captchaToken — місце для Cloudflare Turnstile (підключиться пізніше).
export async function sendCode(client, email, { captchaToken } = {}) {
  const options = { shouldCreateUser: true };
  if (captchaToken) options.captchaToken = captchaToken;
  try {
    const { error } = await client.auth.signInWithOtp({ email: normEmail(email), options });
    return error ? { ok: false, error } : { ok: true };
  } catch (e) { return { ok: false, error: e }; }
}
export async function verifyCode(client, email, code) {
  try {
    const { data, error } = await client.auth.verifyOtp({ email: normEmail(email), token: cleanCode(code), type: 'email' });
    if (error) return { ok: false, error };
    if (!data || !data.session) return { ok: false, error: { code: 'otp_expired', status: 403 } };
    return { ok: true, session: data.session };
  } catch (e) { return { ok: false, error: e }; }
}

// ---------- Вхід через Google (OAuth, PKCE) ----------
// Параметри, які Supabase дописує до redirectTo: успіх — ?code=…(&sb_flow_id=…), помилка — ?error=…&error_code=…&error_description=…
// (буває й у #hash). Після обробки прибираємо їх з адресного рядка, щоб «Оновити» або закладка не повторювали обмін.
const RETURN_PARAMS = ['code', 'sb_flow_id', 'error', 'error_code', 'error_description', 'state'];
const HASH_AUTH = ['access_token', 'refresh_token', 'error', 'error_code', 'error_description'];
function urlParts(href) {
  let u; try { u = new URL(href); } catch (e) { return null; }
  return { u, q: u.searchParams, h: new URLSearchParams(u.hash.replace(/^#/, '')) };
}
// Що в URL після повернення: { kind: 'none' } | { kind: 'code' } | { kind: 'error', err }.
// err — ключ тексту (AUTH_ERR в auth.js): 'cancelled' — користувач скасував вхід у Google; 'unavailable' — вхід вимкнено;
// 'oauth' — інша помилка провайдера.
export function authReturn(href) {
  const p = urlParts(href); if (!p) return { kind: 'none' };
  const get = k => p.q.get(k) || p.h.get(k) || '';
  const error = get('error'), code = get('error_code'), desc = get('error_description');
  if (error || code || desc) return { kind: 'error', err: oauthErrorKey(error, code, desc) };
  if (p.q.get('code')) return { kind: 'code' };
  return { kind: 'none' };
}
export function oauthErrorKey(error, code = '', desc = '') {
  if (code === 'signup_disabled' || code === 'provider_disabled' || /provider is not enabled|signups not allowed/i.test(desc)) return 'unavailable';
  if (error === 'access_denied') return 'cancelled';
  return 'oauth';
}
// Адреса без параметрів повернення (для history.replaceState): шлях + решта query + hash, якщо в ньому не було параметрів входу.
export function cleanAuthUrl(href) {
  const p = urlParts(href); if (!p) return href;
  for (const k of RETURN_PARAMS) p.q.delete(k);
  const qs = p.q.toString();
  return p.u.pathname + (qs ? '?' + qs : '') + (HASH_AUTH.some(k => p.h.has(k)) ? '' : p.u.hash);
}
// Помилка обміну коду на сесію → ключ тексту. Мережеві — як у формі коду (offline / unreachable / server).
// Решта (немає code verifier — повернулись в іншому браузері чи вікні; код прострочений або вже використаний) — 'exchange'.
export function classifyExchangeError(err, { online = true } = {}) {
  if (!err) return 'exchange';
  const k = classifyAuthError(err, { online, phase: 'send' });
  return k === 'offline' || k === 'unreachable' || k === 'server' ? k : 'exchange';
}
// Дочекатися ініціалізації supabase-js (саме в ній іде обмін ?code= на сесію). initialize() не кидає, але про всяк випадок.
export async function finishOAuthReturn(client) {
  try { const r = await client.auth.initialize(); return { error: (r && r.error) || null }; } catch (e) { return { error: e }; }
}
// Після обміну ворота вирішують за сховищем: сесія є — застосунок; немає — екран входу з поясненням.
// Без помилки й без сесії буває, коли code verifier на цьому пристрої відсутній: supabase-js тоді код просто ігнорує.
export function afterExchange({ stored, error, online }) {
  if (stored) return { gate: 'app', err: '' };
  return { gate: online ? 'login' : 'offline', err: classifyExchangeError(error, { online }) };
}

// Почати вхід через Google. supabase-js кладе code verifier у сховище (helper-auth-code-verifier…) і сам переходить
// на <Supabase>/auth/v1/authorize?provider=google… у тому ж вікні (window.location.assign, без popup).
// redirectTo — корінь застосунку: start_url PWA і єдина адреса, яку SW кешує як оболонку (з query — не кешує).
export async function startGoogle(client, origin) {
  try {
    const { data, error } = await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: origin + '/' } });
    return error ? { ok: false, error } : { ok: true, url: (data && data.url) || '' };
  } catch (e) { return { ok: false, error: e }; }
}

// Мітка «пішли на Google о …» (мс): лише за нею PWA знає, що повернення мало принести сесію.
export const OAUTH_KEY = 'helper-auth-oauth';
export const OAUTH_PENDING_MS = 10 * 60 * 1000; // через 10 хв мітка вже нічого не означає
export const SAFARI_HINT_MS = 20 * 1000;
// Запущено як встановлений застосунок (екран «Додому»). iOS: navigator.standalone; інші — display-mode.
export function isStandalone(nav, matchMedia) {
  if (nav && nav.standalone === true) return true;
  try { return !!(matchMedia && matchMedia('(display-mode: standalone)').matches); } catch (e) { return false; }
}
// iOS PWA (не перевірено на пристрої): перехід на accounts.google.com може відкритися у вбудованому Safari, і сесія
// не повернеться в PWA. Підказку показуємо, якщо застосунок запущено standalone, вхід через Google почато (мітка свіжа),
// а через 20 с після «повернення» (завантаження екрана, повернення у вкладку, натискання кнопки) сесії так і немає.
export function showSafariHint({ standalone, pendingAt, returnedAt, now, signedIn = false }) {
  if (!standalone || signedIn || !pendingAt || !returnedAt) return false;
  if (now - pendingAt > OAUTH_PENDING_MS) return false;
  return now - returnedAt >= SAFARI_HINT_MS;
}

// ---------- Вихід: очищення пристрою (ADR-0001 п. 5, ADR-0009 п. 5) ----------
// Видаляються всі ключі застосунку «helper-*» (дані, черги синхронізації, посилання iCal, пароль ШІ, вкладки, налаштування
// редактора), крім технічних прапорців пристрою, у яких немає даних користувача. IndexedDB — усі бази «helper-docs*».
// Рішення CTO (2026-12-05): до етапу 4 вихід прибирає лише сесію, дані на пристрої лишаються —
// інакше видалялися б дані, яких ще немає на сервері (синхронізації нового акаунта поки немає).
// TODO(етап 4): вмикати повну очистку після синхронізації.
// Етап 4 (2026-12-06): синхронізація з акаунтом є, але повна очистка поки вимкнена (code review: локальні профілі
// старих акаунтів і записи, яких немає на сервері, зникли б назавжди). Вихід прибирає лише сесію.
// TODO: вмикати разом із перенесенням усіх локальних профілів і перевіркою «на сервері все є».
export const WIPE_ON_SIGNOUT = false;
// Які ключі localStorage прибрати під час виходу: з повною очисткою — усі дані застосунку, без неї — лише сесію.
export const signOutKeys = (keys, wipe = WIPE_ON_SIGNOUT) => (wipe ? keysToWipe(keys) : keys.filter(k => k === AUTH_KEY));
const KEEP = new Set(['helper-sw', 'helper-sw-warm', 'helper-auth-lang']);
export const keysToWipe = keys => keys.filter(k => typeof k === 'string' && k.startsWith('helper') && !KEEP.has(k));
export const dbsToWipe = names => names.filter(n => typeof n === 'string' && n.startsWith('helper-docs'));
