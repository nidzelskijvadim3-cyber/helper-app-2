// Тести входу за кодом (етап 3): ворота, стан форми, класифікація помилок, очищення пристрою — і поведінка справжнього
// supabase-js з підміненим fetch (без мережі): мережева помилка оновлення токена не виходить з акаунта (ADR-0009 п. 2).
// Запуск: node scripts/auth.test.mjs
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import {
  AUTH_KEY, CODE_LEN, authConfig, clientOptions, parseStored, gateState, gateAfterEvent,
  otpInit, otpReducer, validEmail, normEmail, cleanCode, resendLeft, classifyAuthError,
  sendCode, verifyCode, keysToWipe, dbsToWipe, signOutKeys, WIPE_ON_SIGNOUT,
  makeAuthFetch, ownerOnSignIn, OWNER_KEY, storageEvent, OTP_TTL_S,
  authReturn, oauthErrorKey, cleanAuthUrl, classifyExchangeError, finishOAuthReturn, afterExchange, startGoogle,
  OAUTH_KEY, OAUTH_PENDING_MS, SAFARI_HINT_MS, isStandalone, showSafariHint,
} from '../app/auth-core.js';

let n = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ---------- налаштування ----------
test('authConfig: без env або з поганим URL — вхід вимкнено', () => {
  assert.equal(authConfig('', ''), null);
  assert.equal(authConfig('https://x.supabase.co', ''), null);
  assert.equal(authConfig('', 'sb_publishable_x'), null);
  assert.equal(authConfig('not a url', 'k'), null);
  assert.equal(authConfig('http://x.supabase.co', 'k'), null, 'http лише для localhost');
  assert.deepEqual(authConfig(' https://x.supabase.co/ ', ' k '), { url: 'https://x.supabase.co', key: 'k' });
  assert.deepEqual(authConfig('http://127.0.0.1:54321', 'k'), { url: 'http://127.0.0.1:54321', key: 'k' });
});
test('clientOptions: сесія в localStorage, автооновлення, PKCE з розбором ?code= в URL', () => {
  const st = {}; const o = clientOptions(st);
  assert.equal(o.auth.storage, st); assert.equal(o.auth.storageKey, AUTH_KEY);
  assert.equal(o.auth.persistSession, true); assert.equal(o.auth.autoRefreshToken, true);
  assert.equal(o.auth.detectSessionInUrl, true); assert.equal(o.auth.flowType, 'pkce');
  assert.equal(o.global, undefined);
});

// ---------- сесія і ворота ----------
const SESSION = { access_token: 'a', refresh_token: 'r', expires_at: 1, user: { id: 'u1', email: 'stud@example.com' } };
test('parseStored: валідна сесія → email і id; сміття → null', () => {
  assert.deepEqual(parseStored(JSON.stringify(SESSION)), { email: 'stud@example.com', userId: 'u1' });
  assert.deepEqual(parseStored(JSON.stringify({ currentSession: SESSION })), { email: 'stud@example.com', userId: 'u1' });
  for (const bad of [null, '', '{', '"x"', JSON.stringify({ user: { id: 'u' } }), JSON.stringify({ refresh_token: 'r' }), JSON.stringify({ refresh_token: '', user: { id: 'u' } })]) assert.equal(parseStored(bad), null, String(bad));
});
test('ворота: без env — застосунок як раніше (і офлайн)', () => {
  assert.equal(gateState({ enabled: false, stored: null, online: true }), 'app');
  assert.equal(gateState({ enabled: false, stored: null, online: false }), 'app');
});
test('ворота: є сесія — застосунок, і онлайн, і офлайн', () => {
  const st = { email: 'a@b.c', userId: 'u' };
  assert.equal(gateState({ enabled: true, stored: st, online: true }), 'app');
  assert.equal(gateState({ enabled: true, stored: st, online: false }), 'app');
});
test('ворота: немає сесії — екран входу; без мережі — «Потрібен інтернет» (D-5, без винятку для старих даних)', () => {
  assert.equal(gateState({ enabled: true, stored: null, online: true }), 'login');
  assert.equal(gateState({ enabled: true, stored: null, online: false }), 'offline');
});
test('подія: SIGNED_OUT, а сесія ще в сховищі (мережева помилка) — лишаємось у застосунку', () => {
  assert.deepEqual(gateAfterEvent({ event: 'SIGNED_OUT', stored: { userId: 'u' }, online: false, current: 'app' }), { gate: 'app', notice: '' });
});
test('подія: SIGNED_OUT і сховище порожнє (Auth відхилив токен) — екран входу з поясненням', () => {
  assert.deepEqual(gateAfterEvent({ event: 'SIGNED_OUT', stored: null, online: true, current: 'app' }), { gate: 'login', notice: 'ended' });
  assert.deepEqual(gateAfterEvent({ event: 'SIGNED_OUT', stored: null, online: false, current: 'app' }), { gate: 'offline', notice: 'ended' });
});
test('подія: SIGNED_IN з екрана входу — застосунок; інші події на екрані входу нічого не змінюють', () => {
  assert.equal(gateAfterEvent({ event: 'SIGNED_IN', stored: { userId: 'u' }, online: true, current: 'login' }).gate, 'app');
  assert.equal(gateAfterEvent({ event: 'INITIAL_SESSION', stored: null, online: true, current: 'login' }).gate, 'login');
  assert.equal(gateAfterEvent({ event: 'INITIAL_SESSION', stored: null, online: false, current: 'offline' }).gate, 'offline');
});

// ---------- форма ----------
test('email: нормалізація і перевірка форми', () => {
  assert.equal(normEmail('  Stud@Example.COM '), 'stud@example.com');
  for (const ok of ['a@b.de', 'name.surname+tag@uni-hamburg.de', 'Stud@Example.com ']) assert.ok(validEmail(ok), ok);
  for (const bad of ['', 'a', 'a@b', 'a@b.', '@b.de', 'a b@c.de', 'a@@b.de']) assert.ok(!validEmail(bad), bad);
});
test('код: лише цифри, не довше 6; вставка «123 456» і «Code: 123456» працює', () => {
  assert.equal(CODE_LEN, 6);
  assert.equal(cleanCode('123 456'), '123456'); assert.equal(cleanCode('Code: 123456'), '123456');
  assert.equal(cleanCode('12345678'), '123456'); assert.equal(cleanCode('ab'), '');
});
test('таймер повторної відправки: 60 с', () => {
  assert.equal(resendLeft(0, 5000), 0);
  assert.equal(resendLeft(1000, 1000), 60); assert.equal(resendLeft(1000, 30999), 31); assert.equal(resendLeft(1000, 61000), 0); assert.equal(resendLeft(1000, 999999), 0);
});
test('форма: погана адреса — помилка біля поля, запиту немає', () => {
  let s = otpReducer(otpInit, { type: 'email', value: 'stud@' });
  s = otpReducer(s, { type: 'send' });
  assert.equal(s.err, 'email'); assert.equal(s.busy, false); assert.equal(s.step, 'email');
  s = otpReducer(s, { type: 'email', value: 'stud@uni.de' }); assert.equal(s.err, '', 'помилка зникає під час виправлення');
});
test('форма: відправка → код → вхід; кнопка заблокована під час запиту', () => {
  let s = otpReducer(otpInit, { type: 'email', value: ' Stud@Uni.de ' });
  s = otpReducer(s, { type: 'send' }); assert.equal(s.busy, true);
  s = otpReducer(s, { type: 'sent', at: 1000 }); assert.equal(s.step, 'code'); assert.equal(s.email, 'stud@uni.de'); assert.equal(s.sentAt, 1000); assert.equal(s.busy, false);
  s = otpReducer(s, { type: 'code', value: '12a3' }); assert.equal(s.code, '123');
  s = otpReducer(s, { type: 'verify' }); assert.equal(s.err, 'code'); assert.equal(s.busy, false, 'неповний код не відправляється');
  s = otpReducer(s, { type: 'code', value: '123456' }); assert.equal(s.err, '');
  s = otpReducer(s, { type: 'verify' }); assert.equal(s.busy, true);
  s = otpReducer(s, { type: 'done' }); assert.equal(s.step, 'done');
});
test('форма: помилка зберігає введене; повторна відправка очищає код і показує «надіслано»', () => {
  let s = { ...otpInit, step: 'code', email: 'a@b.de', code: '111111', sentAt: 1000, busy: true };
  s = otpReducer(s, { type: 'fail', err: 'invalid' }); assert.equal(s.code, '111111'); assert.equal(s.err, 'invalid'); assert.equal(s.busy, false);
  s = otpReducer(s, { type: 'code', value: '11111' }); assert.equal(s.err, '', 'правка коду знімає помилку');
  s = otpReducer(s, { type: 'send' }); s = otpReducer(s, { type: 'sent', at: 70000, resend: true });
  assert.equal(s.code, ''); assert.equal(s.info, 'resent'); assert.equal(s.sentAt, 70000);
  s = otpReducer(s, { type: 'fail', err: 'offline' }); s = otpReducer(s, { type: 'code', value: '1' }); assert.equal(s.err, 'offline', 'помилку мережі правка коду не ховає');
});
test('форма: «Змінити адресу» повертає на перший крок, адреса лишається', () => {
  const s = otpReducer({ ...otpInit, step: 'code', email: 'a@b.de', code: '12', sentAt: 5, err: 'invalid' }, { type: 'back' });
  assert.deepEqual(s, { ...otpInit, email: 'a@b.de' });
});

// ---------- помилки ----------
const retry = (status, message = 'Failed to fetch') => ({ name: 'AuthRetryableFetchError', status, message });
test('помилки мережі: немає інтернету / сервер не відповідає / 5xx', () => {
  assert.equal(classifyAuthError(retry(0), { online: false }), 'offline');
  assert.equal(classifyAuthError(retry(0), { online: true }), 'unreachable');
  assert.equal(classifyAuthError(retry(503, 'Service Unavailable'), { online: true }), 'server');
  assert.equal(classifyAuthError({ name: 'TypeError', message: 'Load failed' }, { online: true }), 'unreachable', 'виняток fetch у Safari');
});
test('помилки коду: неправильний / прострочений (за часом від відправки)', () => {
  const e = { name: 'AuthApiError', status: 403, code: 'otp_expired', message: 'Token has expired or is invalid' };
  assert.equal(classifyAuthError(e, { phase: 'verify', sentAt: 1000, now: 1000 + 60e3 }), 'invalid');
  assert.equal(OTP_TTL_S, 900, 'як у дашборді (security A-1)');
  assert.equal(classifyAuthError(e, { phase: 'verify', sentAt: 1000, now: 1000 + 899e3 }), 'invalid');
  assert.equal(classifyAuthError(e, { phase: 'verify', sentAt: 1000, now: 1000 + 901e3 }), 'expired');
  assert.equal(classifyAuthError({ status: 403 }, { phase: 'verify', sentAt: 1, now: 2 }), 'invalid');
});
test('помилки ліміту: забагато спроб входу / запитів коду', () => {
  assert.equal(classifyAuthError({ status: 429, code: 'over_request_rate_limit' }, { phase: 'verify' }), 'tooMany');
  assert.equal(classifyAuthError({ status: 429, code: 'over_email_send_rate_limit' }, { phase: 'send' }), 'tooManySend');
});
test('інші помилки: адреса, CAPTCHA, вимкнений вхід, невідома', () => {
  assert.equal(classifyAuthError({ status: 400, code: 'email_address_invalid' }), 'email');
  assert.equal(classifyAuthError({ status: 400, code: 'captcha_failed' }), 'captcha');
  assert.equal(classifyAuthError({ status: 422, code: 'signup_disabled' }), 'unavailable');
  assert.equal(classifyAuthError({ status: 500, code: 'unexpected_failure' }), 'server');
  assert.equal(classifyAuthError({ status: 400, code: 'something_new' }), 'unknown');
  assert.equal(classifyAuthError(null), '');
});

// ---------- обгортки над клієнтом (мок supabase-js) ----------
const mockClient = (impl = {}) => {
  const calls = [];
  return { calls, auth: {
    signInWithOtp: async a => { calls.push(['otp', a]); return impl.otp ? impl.otp(a) : { data: {}, error: null }; },
    verifyOtp: async a => { calls.push(['verify', a]); return impl.verify ? impl.verify(a) : { data: { session: SESSION, user: SESSION.user }, error: null }; },
  } };
};
test('sendCode: відкрита реєстрація, нормалізована адреса, місце для токена CAPTCHA', async () => {
  const c = mockClient();
  assert.deepEqual(await sendCode(c, ' Stud@Uni.DE '), { ok: true });
  assert.deepEqual(c.calls[0], ['otp', { email: 'stud@uni.de', options: { shouldCreateUser: true } }]);
  await sendCode(c, 'a@b.de', { captchaToken: 'tok' });
  assert.equal(c.calls[1][1].options.captchaToken, 'tok');
});
test('sendCode: помилка і виняток не ламають форму', async () => {
  const err = { status: 429, code: 'over_email_send_rate_limit' };
  assert.deepEqual(await sendCode(mockClient({ otp: () => ({ data: {}, error: err }) }), 'a@b.de'), { ok: false, error: err });
  const r = await sendCode(mockClient({ otp: () => { throw new TypeError('Failed to fetch'); } }), 'a@b.de');
  assert.equal(r.ok, false); assert.equal(classifyAuthError(r.error, { online: true }), 'unreachable');
});
test('verifyCode: type email, код без пробілів; відповідь без сесії — помилка', async () => {
  const c = mockClient();
  const r = await verifyCode(c, 'A@b.de', '123 456');
  assert.equal(r.ok, true); assert.deepEqual(c.calls[0], ['verify', { email: 'a@b.de', token: '123456', type: 'email' }]);
  const r2 = await verifyCode(mockClient({ verify: () => ({ data: { session: null }, error: null }) }), 'a@b.de', '123456');
  assert.equal(r2.ok, false); assert.equal(classifyAuthError(r2.error, { phase: 'verify', sentAt: 1, now: 2 }), 'invalid');
});

// ---------- очищення пристрою ----------
test('повна очистка (вимкнена до етапу 4): дані застосунку, технічні прапорці лишаються, чужі ключі не чіпаємо', () => {
  const keys = ['helper-next', 'helper-next:abcdef0123456789', 'helper-docs', 'helper-doc-tombs:ab', 'helper-ics', 'helper-sync', 'helper-accounts', 'helper-acc', 'helper-pass', 'helper-tabs', 'helper-zm:123', 'helper-backup', AUTH_KEY,
    'helper-sw', 'helper-sw-warm', 'helper-auth-lang', 'other-app', 'sb-xyz-auth-token'];
  const w = keysToWipe(keys);
  assert.ok(w.includes(AUTH_KEY)); assert.ok(w.includes('helper-next:abcdef0123456789')); assert.ok(w.includes('helper-pass'));
  for (const k of ['helper-sw', 'helper-sw-warm', 'helper-auth-lang', 'other-app', 'sb-xyz-auth-token']) assert.ok(!w.includes(k), k);
  assert.deepEqual(dbsToWipe(['helper-docs', 'helper-docs:abc', 'other']), ['helper-docs', 'helper-docs:abc']);
});

test('вихід до етапу 4 (рішення CTO): прибирається лише сесія, дані лишаються', () => {
  assert.equal(WIPE_ON_SIGNOUT, true);
  const keys = ['helper-next', 'helper-next:ab', 'helper-docs', 'helper-ics', 'helper-pass', AUTH_KEY, 'helper-auth-lang', 'other-app'];
  assert.deepEqual(signOutKeys(keys, false), [AUTH_KEY]);
  assert.deepEqual(signOutKeys(keys), keysToWipe(keys));
  assert.deepEqual(signOutKeys(['helper-next'], false), [], 'без сесії нічого не видаляємо');
  assert.deepEqual(signOutKeys(keys, true), keysToWipe(keys), 'повна очистка (етап 4) — за прапорцем');
});

// ---------- справжній supabase-js, fetch підмінено ----------
const URL0 = 'https://test-project.supabase.co';
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (exp, sub = 'u1') => b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ sub, exp, aud: 'authenticated', role: 'authenticated', email: 'stud@example.com' }) + '.sig';
const memStorage = (init = {}) => { const m = new Map(Object.entries(init)); return { m, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) }; };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const nowS = () => Math.floor(Date.now() / 1000);
const storedSession = expAt => JSON.stringify({ access_token: jwt(expAt), token_type: 'bearer', expires_in: 3600, expires_at: expAt, refresh_token: 'rt-1', user: { id: 'u1', aud: 'authenticated', email: 'stud@example.com' } });
// Як у браузері (app/supa.js): fetch загорнутий у makeAuthFetch. raw = true — без обгортки (перевірка, що тест ловить баг).
function mkClient(storage, fetchImpl, { raw = false } = {}) {
  return createClient(URL0, 'sb_publishable_test', clientOptions(storage, raw ? fetchImpl : makeAuthFetch(fetchImpl)));
}
const html = (status, body = '<html><body>Login to Wi-Fi</body></html>') => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
// Запуск клієнта з простроченим токеном і відповіддю refresh = resp. getSession може довго ретраїти — чекаємо не більше 300 мс.
async function refreshWith(resp, opts) {
  const st = memStorage({ [AUTH_KEY]: storedSession(nowS() - 60) });
  const c = mkClient(st, async () => (typeof resp === 'function' ? resp() : resp.clone()), opts);
  const events = []; c.auth.onAuthStateChange(e => events.push(e));
  await Promise.race([c.auth.getSession().catch(() => {}), new Promise(r => setTimeout(r, 300))]);
  await new Promise(r => setTimeout(r, 20));
  await done(c);
  return { kept: st.m.has(AUTH_KEY), signedOut: events.includes('SIGNED_OUT') };
}
const done = async c => { try { await c.auth.stopAutoRefresh(); } catch (e) {} };

test('supabase-js: прострочений токен + немає мережі → сесія лишається, ворота пускають у застосунок (ADR-0009)', async () => {
  const st = memStorage({ [AUTH_KEY]: storedSession(nowS() - 60) });
  const urls = [];
  const c = mkClient(st, async u => { urls.push(String(u)); throw new TypeError('Failed to fetch'); });
  const events = []; c.auth.onAuthStateChange(e => events.push(e));
  await c.auth.getSession();
  await new Promise(r => setTimeout(r, 20));
  assert.ok(urls.some(u => u.includes('/token?grant_type=refresh_token')), 'спроба оновлення була');
  assert.ok(st.m.has(AUTH_KEY), 'сесію не видалено');
  assert.ok(!events.includes('SIGNED_OUT'), 'події виходу немає');
  assert.equal(gateState({ enabled: true, stored: parseStored(st.getItem(AUTH_KEY)), online: false }), 'app');
  await done(c);
});
test('supabase-js: 5xx під час оновлення — теж не вихід', async () => {
  const st = memStorage({ [AUTH_KEY]: storedSession(nowS() - 60) });
  const c = mkClient(st, async () => json(503, { message: 'Service Unavailable' }));
  await c.auth.getSession(); await new Promise(r => setTimeout(r, 20));
  assert.ok(st.m.has(AUTH_KEY));
  await done(c);
});
test('supabase-js: Auth відхилив refresh-токен (400) → сесію видалено, SIGNED_OUT → екран входу', async () => {
  const st = memStorage({ [AUTH_KEY]: storedSession(nowS() - 60) });
  const c = mkClient(st, async () => json(400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token: Refresh Token Not Found' }));
  const events = []; c.auth.onAuthStateChange(e => events.push(e));
  await c.auth.getSession(); await new Promise(r => setTimeout(r, 20));
  assert.ok(!st.m.has(AUTH_KEY), 'сесію видалено');
  assert.ok(events.includes('SIGNED_OUT'));
  assert.deepEqual(gateAfterEvent({ event: 'SIGNED_OUT', stored: parseStored(st.getItem(AUTH_KEY)), online: true, current: 'app' }), { gate: 'login', notice: 'ended' });
  await done(c);
});
test('supabase-js: код → сесія у сховищі під нашим ключем; запит містить create_user', async () => {
  const st = memStorage(); const reqs = [];
  const c = mkClient(st, async (u, o) => {
    const url = String(u); reqs.push([url, o && o.body ? JSON.parse(o.body) : null]);
    if (url.includes('/otp')) return json(200, {});
    if (url.includes('/verify')) return json(200, { access_token: jwt(nowS() + 3600), token_type: 'bearer', expires_in: 3600, expires_at: nowS() + 3600, refresh_token: 'rt-2', user: { id: 'u2', aud: 'authenticated', email: 'new@uni.de' } });
    return json(404, {});
  });
  assert.deepEqual(await sendCode(c, 'New@Uni.de'), { ok: true });
  const otp = reqs.find(r => r[0].includes('/otp'));
  assert.equal(otp[1].email, 'new@uni.de'); assert.equal(otp[1].create_user, true);
  const r = await verifyCode(c, 'new@uni.de', '654321');
  assert.equal(r.ok, true);
  const v = reqs.find(x => x[0].includes('/verify'));
  assert.equal(v[1].token, '654321'); assert.equal(v[1].type, 'email');
  assert.deepEqual(parseStored(st.getItem(AUTH_KEY)), { email: 'new@uni.de', userId: 'u2' });
  await done(c);
});
test('supabase-js: неправильний код (403 otp_expired) → «Код не підходить»; 429 → «Забагато спроб»; немає мережі → «Немає інтернету»', async () => {
  const st = memStorage();
  let mode = '403';
  const c = mkClient(st, async () => {
    if (mode === '403') return json(403, { code: 403, error_code: 'otp_expired', msg: 'Token has expired or is invalid' });
    if (mode === '429') return json(429, { code: 429, error_code: 'over_request_rate_limit', msg: 'Request rate limit reached' });
    throw new TypeError('Failed to fetch');
  });
  let r = await verifyCode(c, 'a@b.de', '000000');
  assert.equal(classifyAuthError(r.error, { phase: 'verify', sentAt: Date.now() - 1000 }), 'invalid');
  mode = '429'; r = await verifyCode(c, 'a@b.de', '000000');
  assert.equal(classifyAuthError(r.error, { phase: 'verify' }), 'tooMany');
  mode = 'net'; r = await sendCode(c, 'a@b.de');
  assert.equal(classifyAuthError(r.error, { online: false }), 'offline');
  assert.equal(classifyAuthError(r.error, { online: true }), 'unreachable');
  assert.equal(st.m.has(AUTH_KEY), false);
  await done(c);
});
// ---------- R-1: captive portal / проксі не «виходять» з акаунта ----------
test('R-1: 511 HTML (captive portal) на оновлення токена — сесія лишається, SIGNED_OUT немає', async () => {
  assert.deepEqual(await refreshWith(html(511)), { kept: true, signedOut: false });
});
test('R-1: 200 HTML (портал підміняє сторінку) — сесія лишається', async () => {
  assert.deepEqual(await refreshWith(html(200)), { kept: true, signedOut: false });
});
test('R-1: 403 HTML від проксі — сесія лишається', async () => {
  assert.deepEqual(await refreshWith(html(403)), { kept: true, signedOut: false });
});
test('R-1: справжня відмова Auth (400 JSON refresh_token_not_found) — як і раніше, вихід', async () => {
  const r = await refreshWith(() => json(400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }));
  assert.deepEqual(r, { kept: false, signedOut: true });
});
test('R-1: без обгортки supabase-js на 511 HTML видаляє сесію (тест ловить баг)', async () => {
  assert.deepEqual(await refreshWith(html(511), { raw: true }), { kept: false, signedOut: true });
});
test('makeAuthFetch: не-Auth запити і 204 /logout не чіпає; HTML на /auth/v1 → TypeError', async () => {
  const f = makeAuthFetch(async (u) => (String(u).includes('logout') ? new Response(null, { status: 204 }) : html(200)));
  assert.equal((await f(URL0 + '/rest/v1/x')).status, 200, 'PostgREST/Storage — без змін');
  assert.equal((await f(URL0 + '/auth/v1/logout?scope=local')).status, 204);
  await assert.rejects(f(URL0 + '/auth/v1/token?grant_type=refresh_token'), TypeError);
  const g = makeAuthFetch(async () => json(200, {}));
  assert.equal((await g(URL0 + '/auth/v1/otp')).status, 200);
});
test('makeAuthFetch: помилка 511 у формі входу — «сервер недоступний», а не «невідома помилка»', async () => {
  const c = mkClient(memStorage(), async () => html(511));
  const r = await sendCode(c, 'a@b.de');
  assert.equal(classifyAuthError(r.error, { online: true }), 'unreachable');
  await done(c);
});

// ---------- R-2, R-4 ----------
test('R-2: власник даних — записується при першому вході, не перезаписується, якщо дані іншого користувача лишились', () => {
  assert.deepEqual(ownerOnSignIn('', 'u1', true), { write: true, warn: false });
  assert.deepEqual(ownerOnSignIn('u1', 'u1', true), { write: false, warn: false });
  assert.deepEqual(ownerOnSignIn('u1', 'u2', true), { write: false, warn: true });
  assert.deepEqual(ownerOnSignIn('u1', 'u2', false), { write: false, warn: true }); // R2-2
  assert.deepEqual(ownerOnSignIn('u1', '', true), { write: false, warn: false });
  assert.equal(OWNER_KEY, 'helper-auth-owner');
});
test('R-4: вихід в іншій вкладці (ключ сесії видалено) → екран входу; оновлення токена там → лишаємось', () => {
  assert.deepEqual(gateAfterEvent({ event: storageEvent(null), stored: null, online: true, current: 'app' }), { gate: 'login', notice: 'ended' });
  assert.equal(gateAfterEvent({ event: storageEvent('{"x":1}'), stored: { userId: 'u' }, online: true, current: 'app' }).gate, 'app');
  assert.equal(gateAfterEvent({ event: storageEvent('{"x":1}'), stored: { userId: 'u' }, online: true, current: 'login' }).gate, 'app', 'вхід в іншій вкладці');
});

test('supabase-js: «Вийти» (scope local) без мережі все одно прибирає сесію з пристрою', async () => {
  const st = memStorage({ [AUTH_KEY]: storedSession(nowS() + 3600) });
  const c = mkClient(st, async () => { throw new TypeError('Failed to fetch'); });
  await c.auth.signOut({ scope: 'local' });
  assert.equal(st.m.has(AUTH_KEY), false);
  await done(c);
});

// ---------- Вхід через Google: повернення ?code= / ?error=, ворота, підказка iOS PWA ----------
const APP = 'https://helper-app-2.vercel.app';
test('authReturn: ?code= → обмін; ?error= (query або #hash) → ключ тексту; звичайна адреса → нічого', () => {
  assert.deepEqual(authReturn(APP + '/?code=4f1c-uuid'), { kind: 'code' });
  assert.deepEqual(authReturn(APP + '/?code=abc&sb_flow_id=f1'), { kind: 'code' });
  assert.deepEqual(authReturn(APP + '/?error=access_denied&error_code=access_denied&error_description=The+user+denied'), { kind: 'error', err: 'cancelled' });
  assert.deepEqual(authReturn(APP + '/#error=server_error&error_description=Unable+to+exchange+external+code'), { kind: 'error', err: 'oauth' });
  assert.deepEqual(authReturn(APP + '/?error=invalid_request&error_code=bad_oauth_state&error_description=OAuth+state+not+found'), { kind: 'error', err: 'oauth' });
  assert.deepEqual(authReturn(APP + '/?error=access_denied&error_code=signup_disabled&error_description=Signups+not+allowed'), { kind: 'error', err: 'unavailable' });
  assert.deepEqual(authReturn(APP + '/?error=x&code=abc'), { kind: 'error', err: 'oauth' }, 'помилка важливіша за код');
  for (const u of [APP + '/', APP + '/?tab=today', APP + '/#today', 'not a url', '']) assert.deepEqual(authReturn(u), { kind: 'none' }, u);
});
test('oauthErrorKey: провайдер вимкнено → «недоступний»; скасування → «скасовано»; інше → загальна помилка Google', () => {
  assert.equal(oauthErrorKey('access_denied'), 'cancelled');
  assert.equal(oauthErrorKey('invalid_request', 'provider_disabled'), 'unavailable');
  assert.equal(oauthErrorKey('validation_failed', '', 'Unsupported provider: provider is not enabled'), 'unavailable');
  assert.equal(oauthErrorKey('server_error'), 'oauth');
  assert.equal(oauthErrorKey(''), 'oauth');
});
test('cleanAuthUrl: прибирає code, sb_flow_id і error*, решту query й звичайний #hash лишає', () => {
  assert.equal(cleanAuthUrl(APP + '/?code=abc'), '/');
  assert.equal(cleanAuthUrl(APP + '/?code=abc&sb_flow_id=f1'), '/');
  assert.equal(cleanAuthUrl(APP + '/?tab=plan&code=abc#x'), '/?tab=plan#x');
  assert.equal(cleanAuthUrl(APP + '/?error=access_denied&error_code=access_denied&error_description=No'), '/');
  assert.equal(cleanAuthUrl(APP + '/#error=server_error&error_description=x'), '/');
  assert.equal(cleanAuthUrl(APP + '/?a=1'), '/?a=1');
});
test('ворота: ?code= без сесії → «завантаження» (не екран входу); із сесією — застосунок; офлайн — «Потрібен інтернет»', () => {
  assert.equal(gateState({ enabled: true, stored: null, online: true, pending: true }), 'wait');
  assert.equal(gateState({ enabled: true, stored: { userId: 'u' }, online: true, pending: true }), 'app');
  assert.equal(gateState({ enabled: true, stored: null, online: false, pending: true }), 'offline');
  assert.equal(gateState({ enabled: false, stored: null, online: true, pending: true }), 'app', 'без env вхід вимкнено');
  assert.equal(gateState({ enabled: true, stored: null, online: true }), 'login', 'без коду — як раніше');
});
test('подія під час обміну: SIGNED_IN → застосунок; INITIAL_SESSION без сесії — лишаємось у «завантаженні»', () => {
  assert.equal(gateAfterEvent({ event: 'SIGNED_IN', stored: { userId: 'u' }, online: true, current: 'wait' }).gate, 'app');
  assert.equal(gateAfterEvent({ event: 'INITIAL_SESSION', stored: null, online: true, current: 'wait' }).gate, 'wait');
});
test('afterExchange: сесія є → застосунок; немає → вхід із поясненням (мережа / не вдалося завершити)', () => {
  assert.deepEqual(afterExchange({ stored: { userId: 'u' }, error: null, online: true }), { gate: 'app', err: '' });
  assert.deepEqual(afterExchange({ stored: null, error: null, online: true }), { gate: 'login', err: 'exchange' }, 'немає verifier: supabase-js код ігнорує');
  assert.deepEqual(afterExchange({ stored: null, error: { name: 'AuthPKCECodeVerifierMissingError', code: 'pkce_code_verifier_not_found', status: 400 }, online: true }), { gate: 'login', err: 'exchange' });
  assert.deepEqual(afterExchange({ stored: null, error: { code: 'flow_state_not_found', status: 404 }, online: true }), { gate: 'login', err: 'exchange' });
  assert.deepEqual(afterExchange({ stored: null, error: { name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' }, online: true }), { gate: 'login', err: 'unreachable' });
  assert.deepEqual(afterExchange({ stored: null, error: { name: 'AuthRetryableFetchError', status: 503 }, online: true }), { gate: 'login', err: 'server' });
  assert.deepEqual(afterExchange({ stored: null, error: { name: 'AuthRetryableFetchError', status: 0 }, online: false }), { gate: 'offline', err: 'offline' });
  assert.equal(classifyExchangeError({ code: 'bad_code_verifier', status: 400 }), 'exchange');
});
test('finishOAuthReturn: повертає помилку ініціалізації, виняток не кидає', async () => {
  assert.deepEqual(await finishOAuthReturn({ auth: { initialize: async () => ({ error: null }) } }), { error: null });
  const e = { code: 'x' };
  assert.deepEqual(await finishOAuthReturn({ auth: { initialize: async () => ({ error: e }) } }), { error: e });
  const r = await finishOAuthReturn({ auth: { initialize: async () => { throw new TypeError('boom'); } } });
  assert.ok(r.error instanceof TypeError);
});
test('isStandalone: iOS navigator.standalone або display-mode: standalone', () => {
  assert.equal(isStandalone({ standalone: true }, null), true);
  assert.equal(isStandalone({}, q => ({ matches: q === '(display-mode: standalone)' })), true);
  assert.equal(isStandalone({ standalone: false }, () => ({ matches: false })), false);
  assert.equal(isStandalone(undefined, () => { throw new Error('x'); }), false);
});
test('підказка «Відкрийте сайт у Safari»: лише standalone, після 20 с без сесії, з свіжою міткою входу', () => {
  const t0 = 1_000_000_000;
  const base = { standalone: true, pendingAt: t0, returnedAt: t0 + 5000 };
  assert.equal(SAFARI_HINT_MS, 20000);
  assert.equal(showSafariHint({ ...base, now: t0 + 5000 + 19999 }), false, 'ще не минуло 20 с');
  assert.equal(showSafariHint({ ...base, now: t0 + 5000 + 20000 }), true);
  assert.equal(showSafariHint({ ...base, now: t0 + 25000, signedIn: true }), false, 'сесія є');
  assert.equal(showSafariHint({ ...base, standalone: false, now: t0 + 60000 }), false, 'звичайна вкладка браузера');
  assert.equal(showSafariHint({ ...base, pendingAt: 0, now: t0 + 60000 }), false, 'вхід через Google не починали');
  assert.equal(showSafariHint({ ...base, returnedAt: 0, now: t0 + 60000 }), false);
  assert.equal(showSafariHint({ ...base, now: t0 + OAUTH_PENDING_MS + 1 }), false, 'мітка застаріла');
  assert.equal(OAUTH_KEY, 'helper-auth-oauth');
  assert.ok(keysToWipe([OAUTH_KEY]).includes(OAUTH_KEY), 'повна очистка прибирає й мітку');
});

// ---------- справжній supabase-js: PKCE ----------
test('startGoogle: authorize?provider=google, redirect_to = корінь застосунку, PKCE S256, verifier у сховищі під нашим ключем', async () => {
  const st = memStorage(); const reqs = [];
  const c = mkClient(st, async u => { reqs.push(String(u)); return json(404, {}); });
  const r = await startGoogle(c, APP);
  assert.equal(r.ok, true);
  const u = new URL(r.url);
  assert.equal(u.origin + u.pathname, URL0 + '/auth/v1/authorize');
  assert.equal(u.searchParams.get('provider'), 'google');
  assert.equal(u.searchParams.get('redirect_to'), APP + '/');
  assert.equal(u.searchParams.get('code_challenge_method'), 's256');
  assert.ok(u.searchParams.get('code_challenge'));
  assert.equal(u.searchParams.get('skip_http_redirect'), null, 'звичайний HTTP-редирект на Google');
  assert.ok(st.m.get(AUTH_KEY + '-code-verifier'), 'code verifier збережено');
  assert.equal(reqs.length, 0, 'запитів до Auth немає — лише перехід');
  const bad = await startGoogle({ auth: { signInWithOAuth: async () => { throw new TypeError('x'); } } }, APP);
  assert.equal(bad.ok, false);
  await done(c);
});

// Мінімальний «браузер» для supabase-js: window.location / history / document. BroadcastChannel вимикаємо, щоб тести не чули одне одного.
async function inBrowser(href, fn) {
  const saved = { window: globalThis.window, document: globalThis.document, BC: globalThis.BroadcastChannel };
  const loc = { href };
  globalThis.window = {
    location: loc,
    history: { state: null, replaceState(state, _t, u) { loc.href = new URL(u, loc.href).href; } },
    addEventListener() {}, removeEventListener() {},
  };
  globalThis.document = { visibilityState: 'visible' };
  globalThis.BroadcastChannel = undefined;
  // supabase-js у «браузері» попереджає про кілька клієнтів з одним ключем — у тестах це навмисно (клієнт на кожен крок).
  const warn = console.warn; console.warn = (...a) => { if (!/Multiple GoTrueClient/.test(String(a[0]))) warn(...a); };
  try { return await fn(loc); }
  finally { console.warn = warn; globalThis.window = saved.window; globalThis.document = saved.document; globalThis.BroadcastChannel = saved.BC; if (saved.window === undefined) delete globalThis.window; if (saved.document === undefined) delete globalThis.document; }
}
const pkceSession = () => ({ access_token: jwt(nowS() + 3600, 'g1'), token_type: 'bearer', expires_in: 3600, expires_at: nowS() + 3600, refresh_token: 'rt-g', user: { id: 'g1', aud: 'authenticated', email: 'stud@gmail.com' } });

test('supabase-js PKCE: повернення ?code= → обмін (auth_code + code_verifier) → сесія у сховищі, code прибрано з URL, ворота → застосунок', async () => {
  const st = memStorage(); const reqs = [];
  const f = async (u, o) => {
    const url = String(u); reqs.push([url, o && o.body ? JSON.parse(o.body) : null]);
    if (url.includes('/token?grant_type=pkce')) return json(200, pkceSession());
    return json(404, {});
  };
  // 1) натискання «Увійти через Google» (verifier → сховище), 2) Google → Supabase → «/?code=…»
  const c1 = mkClient(st, f); await startGoogle(c1, APP); await done(c1);
  const verifier = st.m.get(AUTH_KEY + '-code-verifier');
  await inBrowser(APP + '/?code=auth-code-1', async loc => {
    const ret = authReturn(loc.href);
    assert.equal(ret.kind, 'code');
    assert.equal(gateState({ enabled: true, stored: parseStored(st.getItem(AUTH_KEY)), online: true, pending: true }), 'wait');
    const c = mkClient(st, f);
    const { error } = await finishOAuthReturn(c);
    assert.equal(error, null);
    const ex = reqs.find(r => r[0].includes('/token?grant_type=pkce'));
    assert.ok(ex, 'обмін коду був');
    assert.equal(ex[1].auth_code, 'auth-code-1'); assert.equal(ex[1].code_verifier, JSON.parse(verifier), "verifier з цього пристрою");
    assert.equal(new URL(loc.href).searchParams.has('code'), false, 'supabase-js прибрав code з URL');
    const stored = parseStored(st.getItem(AUTH_KEY));
    assert.deepEqual(stored, { email: 'stud@gmail.com', userId: 'g1' });
    assert.deepEqual(afterExchange({ stored, error, online: true }), { gate: 'app', err: '' });
    assert.equal(st.m.has(AUTH_KEY + '-code-verifier'), false, 'verifier використано й прибрано');
    await done(c);
  });
});
test('supabase-js PKCE: ?code= без verifier на цьому пристрої (інше вікно / Safari) → без запиту, без сесії → «Не вдалося завершити вхід»', async () => {
  const st = memStorage(); const reqs = [];
  await inBrowser(APP + '/?code=foreign', async loc => {
    const c = mkClient(st, async u => { reqs.push(String(u)); return json(404, {}); });
    const { error } = await finishOAuthReturn(c);
    assert.equal(reqs.some(u => u.includes('grant_type=pkce')), false);
    const stored = parseStored(st.getItem(AUTH_KEY));
    assert.equal(stored, null);
    assert.deepEqual(afterExchange({ stored, error, online: true }), { gate: 'login', err: 'exchange' });
    assert.equal(cleanAuthUrl(loc.href), '/', 'сторінка сама прибирає code');
    await done(c);
  });
});
test('supabase-js PKCE: код прострочений / вже використаний (400 JSON) → «Не вдалося завершити вхід»; немає мережі → «Не вдалося зв’язатися»', async () => {
  for (const [resp, want] of [
    [() => json(400, { code: 400, error_code: 'flow_state_not_found', msg: 'invalid flow state, no valid flow state found' }), 'exchange'],
    [() => { throw new TypeError('Failed to fetch'); }, 'unreachable'],
  ]) {
    const st = memStorage();
    const c1 = mkClient(st, async () => json(404, {})); await startGoogle(c1, APP); await done(c1);
    await inBrowser(APP + '/?code=old', async () => {
      const c = mkClient(st, async () => resp());
      const { error } = await finishOAuthReturn(c);
      assert.ok(error, 'помилка ініціалізації');
      assert.deepEqual(afterExchange({ stored: parseStored(st.getItem(AUTH_KEY)), error, online: true }), { gate: 'login', err: want });
      await done(c);
    });
  }
});
test('supabase-js PKCE: ?error=access_denied → помилка без запитів і без сесії; наявну сесію не видаляє', async () => {
  const st = memStorage({ [AUTH_KEY]: storedSession(nowS() + 3600) }); const reqs = [];
  await inBrowser(APP + '/?error=access_denied&error_code=access_denied&error_description=denied', async loc => {
    assert.deepEqual(authReturn(loc.href), { kind: 'error', err: 'cancelled' });
    const c = mkClient(st, async u => { reqs.push(String(u)); return json(404, {}); });
    const { error } = await finishOAuthReturn(c);
    assert.ok(error);
    assert.ok(st.m.has(AUTH_KEY), 'невдала спроба входу не виходить з акаунта');
    assert.equal(reqs.length, 0);
    await done(c);
  });
});
test('вхід кодом з листа працює й з flowType pkce (verifyOtp повертає сесію)', async () => {
  const st = memStorage();
  const c = mkClient(st, async u => (String(u).includes('/verify') ? json(200, pkceSession()) : json(200, {})));
  assert.deepEqual(await sendCode(c, 'a@b.de'), { ok: true });
  const r = await verifyCode(c, 'a@b.de', '123456');
  assert.equal(r.ok, true);
  assert.equal(parseStored(st.getItem(AUTH_KEY)).userId, 'g1');
  await done(c);
});

for (const [name, fn] of tests) {
  try { await fn(); n++; console.log('ok', n, '-', name); }
  catch (e) { console.error('FAIL -', name); console.error(e); process.exit(1); }
}
console.log(`\n${n} тестів пройдено`);
process.exit(0);
