'use client';
// Етап 3: вхід через Google (основний) і кодом з листа (запасний), ворота, розділ «Акаунт». Логіка — auth-core.js (покрита тестами), тут — React і браузер.
import { useState, useEffect, useReducer, useRef, useCallback, createContext, useContext } from 'react';
import { t as tr, tf, setLang } from './i18n';
import { authEnabled, getSupa, readStored } from './supa';
import { gateState, gateAfterEvent, otpReducer, otpInit, classifyAuthError, sendCode, verifyCode, resendLeft, cleanCode, validEmail, CODE_LEN, signOutKeys, dbsToWipe, WIPE_ON_SIGNOUT, AUTH_KEY, OWNER_KEY, ownerOnSignIn, storageEvent,
  authReturn, cleanAuthUrl, finishOAuthReturn, afterExchange, startGoogle, OAUTH_KEY, isStandalone, showSafariHint } from './auth-core';
import { closeDb } from './store';

const LANG_KEY = 'helper-auth-lang';
const AuthCtx = createContext({ enabled: false, email: '', signOut: async () => {} });
export const useAuth = () => useContext(AuthCtx);

// Тексти помилок (ключ → UA; DE — у i18n.js). Кожна каже, що сталося і що робити (WCAG 3.3.1, 3.3.3).
const AUTH_ERR = {
  email: "Перевірте адресу: схоже, в ній помилка. Приклад: name@gmail.com",
  code: "Введіть усі 6 цифр коду з листа.",
  invalid: "Код не підходить. Перевірте цифри або надішліть новий код.",
  expired: "Строк дії коду минув. Надішліть новий код.",
  tooMany: "Забагато спроб. Зачекайте кілька хвилин і спробуйте ще раз.",
  tooManySend: "Забагато запитів коду. Зачекайте хвилину й спробуйте ще раз.",
  offline: "Немає інтернету. Підключіться до мережі й спробуйте ще раз.",
  unreachable: "Не вдалося зв’язатися із сервером. Перевірте інтернет і спробуйте ще раз.",
  server: "Сервер тимчасово недоступний. Спробуйте за кілька хвилин.",
  captcha: "Не вдалося пройти перевірку. Спробуйте ще раз.",
  unavailable: "Вхід зараз недоступний. Спробуйте пізніше.",
  unknown: "Не вдалося увійти. Спробуйте ще раз.",
  // Вхід через Google
  cancelled: "Вхід через Google скасовано. Спробуйте ще раз, коли будете готові.",
  oauth: "Google не підтвердив вхід. Спробуйте ще раз.",
  exchange: "Не вдалося завершити вхід. Почніть ще раз у цьому самому вікні.",
};
// Обмін ?code= на сесію довше за це — показуємо екран входу з помилкою мережі (якщо обмін таки завершиться, SIGNED_IN пустить у застосунок).
const EXCHANGE_TIMEOUT_MS = 20000;

// Прибрати ?code= / ?error= з адресного рядка (supabase-js прибирає code лише після успішного обміну).
function clearReturnUrl() {
  try {
    const cur = location.pathname + location.search + location.hash, c = cleanAuthUrl(location.href);
    if (c !== cur) history.replaceState(history.state, '', c);
  } catch (e) {}
}
const clearPending = () => { try { localStorage.removeItem(OAUTH_KEY); } catch (e) {} };

const online = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false);

// Мова й тема екрана входу: з налаштувань застосунку на цьому пристрої (якщо вони є), інакше — з мови браузера.
function readPrefs() {
  let lang = '', theme = 'auto';
  try { lang = localStorage.getItem(LANG_KEY) || ''; } catch (e) {}
  try {
    const acc = localStorage.getItem('helper-acc') || '';
    const s = JSON.parse(localStorage.getItem(acc ? 'helper-next:' + acc.slice(0, 16) : 'helper-next') || '{}');
    if (s && s.ui) { if (!lang && s.ui.lang) lang = s.ui.lang; if (s.ui.theme) theme = s.ui.theme; }
  } catch (e) {}
  if (!lang) lang = /^de\b/i.test((typeof navigator !== 'undefined' && navigator.language) || '') ? 'de' : 'uk';
  return { lang: lang === 'de' ? 'de' : 'uk', theme };
}
function applyPrefs(p) {
  setLang(p.lang);
  const r = document.documentElement; r.lang = p.lang === 'de' ? 'de' : 'uk'; r.dataset.theme = p.theme;
}

// Прибирання після виходу. wipe = false (до етапу 4, WIPE_ON_SIGNOUT): лише ключ сесії helper-auth, дані лишаються.
// wipe = true — повна очистка за ADR-0001 п. 5: ключі localStorage застосунку і бази IndexedDB з документами.
// TODO(етап 4): вмикати повну очистку після синхронізації.
async function clearAfterSignOut(wipe = WIPE_ON_SIGNOUT) {
  try { signOutKeys(Object.keys(localStorage), wipe).forEach(k => localStorage.removeItem(k)); } catch (e) {}
  if (!wipe) return;
  try { await closeDb(); } catch (e) {}
  let names = [];
  try { if (indexedDB.databases) names = (await indexedDB.databases()).map(d => d.name); } catch (e) {}
  if (!names.length) names = ['helper-docs'];
  await Promise.all(dbsToWipe(names).map(n => new Promise(res => {
    try {
      const r = indexedDB.deleteDatabase(n); const tm = setTimeout(res, 3000);
      r.onsuccess = r.onerror = () => { clearTimeout(tm); res(); };
    } catch (e) { res(); }
  })));
}

// ---------- Ворота ----------
export function AuthGate({ children }) {
  if (!authEnabled) return <AuthCtx.Provider value={{ enabled: false, email: '', signOut: async () => {} }}>{children}</AuthCtx.Provider>;
  return <Gate>{children}</Gate>;
}

function Gate({ children }) {
  // 'boot' — до першого ефекту (SSR і гідратація однакові), далі 'app' | 'login' | 'offline'
  const [gate, setGate] = useState('boot');
  const [notice, setNotice] = useState('');
  const [oauthErr, setOauthErr] = useState(''); // ключ AUTH_ERR після невдалого повернення від Google
  const [email, setEmail] = useState('');
  const [prefs, setPrefs] = useState(null);
  const gateRef = useRef('boot'); gateRef.current = gate;
  const leaving = useRef(false);

  const recheck = useCallback(() => {
    const st = readStored(); setEmail(st ? st.email : '');
    setGate(gateState({ enabled: true, stored: st, online: online() }));
  }, []);

  useEffect(() => {
    const p = readPrefs(); setPrefs(p);
    const st = readStored(); setEmail(st ? st.email : '');
    // Повернення від Google: ?code= — обмін іде в supabase-js під час ініціалізації, поки що «завантаження»;
    // ?error= — одразу екран входу з поясненням.
    const ret = authReturn(window.location.href);
    if (ret.kind === 'error') { setOauthErr(ret.err); clearReturnUrl(); clearPending(); }
    const pending = ret.kind === 'code';
    const g = gateState({ enabled: true, stored: st, online: online(), pending });
    if (g !== 'app') applyPrefs(p);
    setGate(g);
    // Клієнт запускається одразу: з ним працює автооновлення токена. Мережева помилка оновлення сесію не видаляє.
    let sub = null, live = true, tm = 0;
    const settle = (r, viaTimeout) => {
      if (!live || gateRef.current !== 'wait') return;
      // За тайм-аутом ?code= лишаємо в адресі: supabase-js ще може його обміняти, і тоді SIGNED_IN пустить у застосунок
      // (рев'ю minor 1 важливіше за security L-3: код одноразовий і без verifier цього браузера марний).
      if (r.gate !== 'app') { setOauthErr(r.err); applyPrefs(readPrefs()); if (!viaTimeout) clearPending(); }
      setGate(r.gate);
    };
    if (g === 'wait') tm = setTimeout(() => settle({ gate: online() ? 'login' : 'offline', err: online() ? 'unreachable' : 'offline' }, true), EXCHANGE_TIMEOUT_MS);
    getSupa().then(sb => {
      if (!sb || !live) return;
      if (pending) {
        finishOAuthReturn(sb).then(({ error }) => {
          if (!live) return;
          clearReturnUrl();
          const now = readStored(); setEmail(now ? now.email : '');
          const r = afterExchange({ stored: now, error, online: online() });
          if (r.gate === 'app' && !st) rememberOwner(); // новий вхід (ідемпотентно: власника не перезаписує)
          settle(r);
        });
      }
      const r = sb.auth.onAuthStateChange(event => {
        // Без викликів supabase у самому колбеку (рекомендація supabase-js) — лише читаємо сховище.
        setTimeout(() => {
          const now = readStored(); setEmail(now ? now.email : '');
          if (leaving.current) return; // власний «Вийти» — сторінка зараз перезавантажиться
          const next = gateAfterEvent({ event, stored: now, online: online(), current: gateRef.current });
          if (next.gate !== gateRef.current) { if (next.gate !== 'app') applyPrefs(readPrefs()); setGate(next.gate); }
          if (next.notice) setNotice(next.notice);
        }, 0);
      });
      sub = r && r.data && r.data.subscription;
    }).catch(() => { // чанк не завантажився офлайн — сесія у сховищі все одно пускає в застосунок
      if (pending) settle({ gate: online() ? 'login' : 'offline', err: online() ? 'unreachable' : 'offline' });
    });
    const onOnline = () => { if (gateRef.current === 'offline') recheck(); };
    // R-4: вихід або вхід в іншій вкладці. Подія storage приходить лише в інші вкладки; оновлення токена теж пише ключ —
    // тоді сесія є, і ворота лишаються в застосунку. Не покладаємось на BroadcastChannel supabase-js: якщо signOut
    // упреться в таймаут, він подію не розішле.
    const onStorage = e => {
      if (e.key !== AUTH_KEY || leaving.current) return;
      const now = readStored(); setEmail(now ? now.email : '');
      const next = gateAfterEvent({ event: storageEvent(e.newValue), stored: now, online: online(), current: gateRef.current });
      if (next.gate !== gateRef.current) { if (next.gate !== 'app') applyPrefs(readPrefs()); setGate(next.gate); }
      if (next.notice) setNotice(next.notice);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('storage', onStorage);
    return () => { live = false; clearTimeout(tm); window.removeEventListener('online', onOnline); window.removeEventListener('storage', onStorage); if (sub) sub.unsubscribe(); };
  }, [recheck]);

  const signOut = useCallback(async () => {
    leaving.current = true;
    const sb = await getSupa().catch(() => null);
    // scope 'local': лише цей пристрій. supabase-js видаляє локальну сесію ще до запиту, тож без мережі вихід теж працює.
    // Але signOut чекає на замок сесії: якщо саме йде невдале оновлення токена (немає мережі, повтори з паузою),
    // він може чекати довго — тому не більше 3 с, далі сесію прибирає clearAfterSignOut (ключ helper-auth).
    if (sb) { try { await Promise.race([sb.auth.signOut({ scope: 'local' }), new Promise(r => setTimeout(r, 3000))]); } catch (e) {} }
    await clearAfterSignOut();
    window.location.reload();
  }, []);

  // Увійшли (будь-яким шляхом, зокрема через іншу вкладку) — мітка «пішли на Google» більше не потрібна.
  useEffect(() => { if (gate === 'app') clearPending(); }, [gate]);

  if (gate === 'boot') return <div className="auth-boot" aria-busy="true" />;
  if (gate === 'wait') return <main className="auth" aria-busy="true"><p className="auth-p auth-wait" role="status">{tr("Завершуємо вхід…")}</p></main>;
  if (gate === 'app') return <AuthCtx.Provider value={{ enabled: true, email, signOut }}>{children}</AuthCtx.Provider>;
  return <AuthScreen gate={gate} notice={notice} oauthErr={oauthErr} prefs={prefs || readPrefs()} onPrefs={p => { setPrefs(p); applyPrefs(p); try { localStorage.setItem(LANG_KEY, p.lang); } catch (e) {} }}
    onRetry={() => { recheck(); }} onDone={() => { setNotice(''); setOauthErr(''); rememberOwner(); recheck(); }} />;
}

// R-2: хто власник даних на цьому пристрої (підготовка до етапу 4, див. ownerOnSignIn). Поведінку етапу 3 не змінює.
function rememberOwner() {
  try {
    const st = readStored(); if (!st) return;
    const prev = localStorage.getItem(OWNER_KEY) || '';
    const hasData = Object.keys(localStorage).some(k => k === 'helper-next' || k.startsWith('helper-next:'));
    const r = ownerOnSignIn(prev, st.userId, hasData);
    if (r.write) localStorage.setItem(OWNER_KEY, st.userId);
    // TODO(етап 4): тут не лише попередження — запитати, що робити з даними попереднього власника, до будь-якого перенесення.
    if (r.warn) console.warn('[auth] На пристрої є дані іншого користувача (helper-auth-owner не збігається). Перенесення в акаунт — лише після підтвердження (етап 4).');
  } catch (e) {}
}

// ---------- Екран входу ----------
// Мову модуля i18n виставляє applyPrefs (під час переходу на цей екран і при перемиканні UA/DE), не рендер (N-1).
function AuthScreen({ gate, notice, oauthErr, prefs, onPrefs, onRetry, onDone }) {
  const langSw = <div className="seg auth-lang" role="group" aria-label="Мова / Sprache">{[['uk', 'UA'], ['de', 'DE']].map(([k, n]) =>
    <button key={k} lang={k} className={prefs.lang === k ? 'on' : ''} aria-pressed={prefs.lang === k} aria-label={k === 'uk' ? 'Українська' : 'Deutsch'} onClick={() => onPrefs({ ...prefs, lang: k })}>{n}</button>)}</div>;
  return <main className="auth" lang={prefs.lang === 'de' ? 'de' : 'uk'}>
    <div className="auth-top">{langSw}</div>
    <div className="auth-card">
      <div className="auth-logo" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="3" width="16" height="18" rx="3" /><path d="M8 8h8M8 12h8M8 16h5" /></svg>
      </div>
      {gate === 'offline' ? <OfflineFirst onRetry={onRetry} /> : <SignIn notice={notice} oauthErr={oauthErr} onDone={onDone} />}
    </div>
  </main>;
}

function OfflineFirst({ onRetry }) {
  const [still, setStill] = useState(0);
  const h = useRef(null);
  useEffect(() => { if (h.current) h.current.focus({ preventScroll: true }); }, []);
  return <section aria-labelledby="auth-off-h">
    <h1 className="auth-h" id="auth-off-h" tabIndex={-1} ref={h}>{tr("Потрібен інтернет для першого входу")}</h1>
    <p className="auth-p">{tr("Підключіться до Wi‑Fi або мобільного інтернету й увійдіть. Після входу застосунок працюватиме й без мережі.")}</p>
    <button className="btn-a big auth-go" onClick={() => { setStill(n => n + 1); onRetry(); }}>{tr("Спробувати ще раз")}</button>
    <p className="hint auth-st" role="status">{still > 0 ? tr("Досі немає з’єднання.") : ''}</p>
  </section>;
}

// Офіційний знак Google «G» (кольоровий, з брендбуку Sign in with Google).
const GoogleG = () => <svg className="gsi-g" viewBox="0 0 48 48" width="20" height="20" aria-hidden="true" focusable="false">
  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
</svg>;

// iOS PWA (не перевірено на пристрої): якщо після повернення з Google сесії немає 20 с — підказка відкрити сайт у Safari.
// «Повернення» — показ екрана, повернення у вкладку (visibilitychange / pageshow) або натискання кнопки.
function useSafariHint() {
  const [show, setShow] = useState(false);
  const back = useRef(0);
  const tick = useCallback(() => {
    let pendingAt = 0; try { pendingAt = Number(localStorage.getItem(OAUTH_KEY)) || 0; } catch (e) {}
    const standalone = isStandalone(navigator, window.matchMedia ? q => window.matchMedia(q) : null);
    setShow(showSafariHint({ standalone, pendingAt, returnedAt: back.current, now: Date.now(), signedIn: !!readStored() }));
  }, []);
  useEffect(() => {
    if (!isStandalone(navigator, window.matchMedia ? q => window.matchMedia(q) : null)) return undefined;
    back.current = Date.now();
    const onBack = () => { if (document.visibilityState === 'visible') { back.current = Date.now(); tick(); } };
    const iv = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', onBack); window.addEventListener('pageshow', onBack);
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onBack); window.removeEventListener('pageshow', onBack); };
  }, [tick]);
  return { show, mark: () => { back.current = Date.now(); setShow(false); } };
}

function SignIn({ notice, oauthErr, onDone }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(oauthErr || '');
  const [otpOpen, setOtpOpen] = useState(false); // форму коду монтуємо при першому розгортанні (тоді й фокус у поле адреси)
  const hint = useSafariHint();
  const headRef = useRef(null);
  useEffect(() => { if (headRef.current) headRef.current.focus({ preventScroll: true }); }, []);
  // Сторінку повернули кнопкою «Назад» (bfcache) або перехід не відбувся — кнопка знову доступна.
  useEffect(() => {
    if (!busy) return undefined;
    const reset = () => setBusy(false);
    const tm = setTimeout(reset, 8000);
    window.addEventListener('pageshow', reset);
    return () => { clearTimeout(tm); window.removeEventListener('pageshow', reset); };
  }, [busy]);

  const google = async () => {
    if (busy) return;
    setErr(''); setBusy(true); hint.mark();
    try { localStorage.setItem(OAUTH_KEY, String(Date.now())); } catch (e) {}
    const sb = await getSupa().catch(e => e);
    // supabase-js сам переходить на сторінку Google у цьому ж вікні (window.location.assign).
    const r = sb instanceof Error ? { ok: false, error: sb } : await startGoogle(sb, window.location.origin);
    if (!r.ok) { clearPending(); setBusy(false); setErr(classifyAuthError(r.error, { online: online(), phase: 'send' })); }
  };

  return <section aria-labelledby="auth-h">
    <h1 className="auth-h" id="auth-h" tabIndex={-1} ref={headRef}>{tr("Вхід")}</h1>
    {notice === 'ended' && <p className="auth-note" role="status">{tr("Сесія завершилась. Увійдіть знову — дані на цьому пристрої збережено.")}</p>}
    <p className="auth-p">{tr("Увійдіть через свій акаунт Google — окремий пароль не потрібен. Якщо акаунта в застосунку ще немає, його буде створено.")}</p>
    <button type="button" className="gsi" onClick={google} disabled={busy} aria-describedby={err ? 'auth-gerr' : undefined}>
      <GoogleG /><span>{busy ? tr("Переходимо до Google…") : tr("Увійти через Google")}</span>
    </button>
    {err ? <p className="hint err auth-err" id="auth-gerr" role="alert">{tr(AUTH_ERR[err] || AUTH_ERR.unknown)}</p> : null}
    {hint.show && <p className="auth-note auth-hint" role="status">{tr("Відкрийте сайт у Safari, увійдіть там, потім відкрийте застосунок з екрана «Додому».")}</p>}
    <details className="auth-more" onToggle={e => { if (e.currentTarget.open) setOtpOpen(true); }}>
      <summary>{tr("Увійти кодом з пошти")}</summary>
      {otpOpen && <OtpForm onDone={onDone} />}
    </details>
  </section>;
}

// Запасний вхід кодом з листа (згорнутий під кнопкою Google). Код лишається робочим — може знадобитися, коли запрацює пошта.
function OtpForm({ onDone }) {
  const [s, dispatch] = useReducer(otpReducer, otpInit);
  const [now, setNow] = useState(() => Date.now());
  const emailRef = useRef(null), codeRef = useRef(null);
  const left = resendLeft(s.sentAt, now);

  useEffect(() => { if (s.step === 'email' && emailRef.current) emailRef.current.focus({ preventScroll: true }); }, [s.step]);
  useEffect(() => { if (s.step === 'code' && codeRef.current) codeRef.current.focus({ preventScroll: true }); }, [s.step, s.sentAt]);
  // таймер «Надіслати ще раз»: тікає лише поки чекаємо
  useEffect(() => { if (!left) return; const iv = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(iv); }, [left > 0]);

  const send = async resend => {
    if (s.busy) return;
    dispatch({ type: 'send' });
    if (!validEmail(s.email)) return; // reducer показав помилку адреси
    const sb = await getSupa().catch(e => e);
    // TODO(Turnstile, D-7): токен CAPTCHA сюди, коли владелець підключить Cloudflare Turnstile у Supabase.
    const r = sb instanceof Error ? { ok: false, error: sb } : await sendCode(sb, s.email, { captchaToken: undefined });
    if (r.ok) { const at = Date.now(); setNow(at); dispatch({ type: 'sent', at, resend }); }
    else dispatch({ type: 'fail', err: classifyAuthError(r.error, { online: online(), phase: 'send' }) });
  };
  const verify = async code => {
    if (s.busy) return;
    const c = cleanCode(code != null ? code : s.code);
    if (c.length !== CODE_LEN) { dispatch({ type: 'verify' }); return; }
    dispatch({ type: 'verify' });
    const sb = await getSupa().catch(e => e);
    const r = sb instanceof Error ? { ok: false, error: sb } : await verifyCode(sb, s.email, c);
    if (r.ok) { dispatch({ type: 'done' }); onDone(); }
    else dispatch({ type: 'fail', err: classifyAuthError(r.error, { online: online(), phase: 'verify', sentAt: s.sentAt, now: Date.now() }) });
  };

  const errId = 'auth-err';
  const errP = s.err ? <p className="hint err auth-err" id={errId} role="alert">{tr(AUTH_ERR[s.err] || AUTH_ERR.unknown)}</p> : null;

  if (s.step === 'email') return <div className="auth-otp">
    <p className="auth-p">{tr("Надішлемо код на пошту — пароль не потрібен. Якщо акаунта ще немає, його буде створено.")}</p>
    <form noValidate onSubmit={e => { e.preventDefault(); send(false); }}>
      <label className="flab" htmlFor="auth-email">{tr("Електронна пошта")}</label>
      <input id="auth-email" ref={emailRef} type="email" inputMode="email" autoComplete="email" autoCapitalize="none" autoCorrect="off" spellCheck={false}
        value={s.email} onChange={e => dispatch({ type: 'email', value: e.target.value })} aria-invalid={s.err === 'email' ? true : undefined} aria-describedby={s.err ? errId : undefined} />
      {errP}
      <button type="submit" className="btn-a big auth-go" disabled={s.busy || !s.email.trim()}>{s.busy ? tr("Надсилаю…") : tr("Надіслати код")}</button>
    </form>
  </div>;

  return <section className="auth-otp" aria-labelledby="auth-code-t">
    <h2 className="auth-h2" id="auth-code-t">{tr("Введіть код")}</h2>
    <p className="auth-p">{(() => { const [a, b] = tr("Ми надіслали 6-значний код на {email}.").split('{email}'); return <>{a}<b className="auth-mail">{s.email}</b>{b}</>; })()}</p>
    <form noValidate onSubmit={e => { e.preventDefault(); verify(); }}>
      <label className="flab" htmlFor="auth-code">{tr("Код з листа")}</label>
      <input id="auth-code" ref={codeRef} className="auth-code num" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" enterKeyHint="go"
        value={s.code} onChange={e => { const v = cleanCode(e.target.value); dispatch({ type: 'code', value: v }); if (v.length === CODE_LEN && v !== s.code) verify(v); }}
        aria-invalid={s.err === 'code' || s.err === 'invalid' || s.err === 'expired' ? true : undefined} aria-describedby={'auth-code-h' + (s.err ? ' ' + errId : '')} />
      <p className="hint" id="auth-code-h">{tr("6 цифр. Лист не прийшов? Перевірте папку «Спам».")}</p>
      {errP}
      {s.info === 'resent' && !s.err && <p className="hint auth-ok" role="status">{tr("Новий код надіслано. Попередній більше не діє.")}</p>}
      <button type="submit" className="btn-a big auth-go" disabled={s.busy || s.code.length !== CODE_LEN}>{s.busy ? tr("Перевіряю…") : tr("Увійти")}</button>
    </form>
    <div className="auth-alt">
      <button className="btn2" disabled={left > 0 || s.busy} onClick={() => send(true)}>{left > 0 ? tf("Надіслати ще раз через {n} с", { n: left }) : tr("Надіслати ще раз")}</button>
      <button className="lnk" onClick={() => dispatch({ type: 'back' })} disabled={s.busy}>{tr("Змінити адресу")}</button>
    </div>
  </section>;
}

// ---------- Налаштування → Акаунт ----------
export function AccountCard({ onBackup, backupBusy, onBeforeSignOut }) {
  const { email, signOut } = useAuth();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState(false); // остання синхронізація перед виходом не вдалася
  const btnRef = useRef(null);
  return <section className="card accc" aria-labelledby="accc-h">
    <p className="sec" id="accc-h">{tr("Акаунт")}</p>
    <p className="accc-me"><span className="hint">{tr("Ви увійшли як")}</span><b className="accc-mail">{email || '—'}</b></p>
    {!ask ? <button ref={btnRef} className="btn2" onClick={() => setAsk(true)}>{tr("Вийти")}</button>
      : <div className="ics-off" role="group" aria-labelledby="accc-q">
        {WIPE_ON_SIGNOUT
          ? (fail
            ? <p id="accc-q" role="alert"><b>{tr("Не вдалося синхронізувати.")}</b> {tr("Зміни, яких ще немає на сервері, буде втрачено разом із даними на цьому пристрої. Збережіть копію або вийдіть пізніше, коли буде мережа.")}</p>
            : <p id="accc-q"><b>{tr("Вийти з акаунта?")}</b> {tr("Спершу дані буде синхронізовано, потім видалено з цього пристрою. Після входу вони повернуться з сервера.")}</p>)
          : <p id="accc-q"><b>{tr("Вийти з акаунта?")}</b> {tr("Дані на цьому пристрої залишаться.")}</p>}
        <div className="row accc-r">
          {WIPE_ON_SIGNOUT && <button className="btn2" onClick={onBackup} disabled={busy || backupBusy}>{backupBusy ? tr("Зберігаю…") : tr("Зберегти копію")}</button>}
          <button className="btn2 wn" disabled={busy} onClick={async () => {
            setBusy(true);
            if (WIPE_ON_SIGNOUT && !fail && onBeforeSignOut && !(await onBeforeSignOut())) { setFail(true); setBusy(false); return; }
            await signOut();
          }}>{busy ? tr("Виходжу…") : fail ? tr("Все одно вийти") : tr("Вийти")}</button>
          <button className="btn2" autoFocus disabled={busy} onClick={() => { setAsk(false); setFail(false); setTimeout(() => btnRef.current && btnRef.current.focus(), 0); }}>{tr("Скасувати")}</button>
        </div></div>}
    {/* TODO(етап 4): «Видалити акаунт» → повторний вхід кодом → DELETE /api/account (ADR-0001 п. 6, Tech Spec §7.4). */}
    <div className="accc-del">
      <button className="btn2 wn" disabled aria-describedby="accc-del-h">{tr("Видалити акаунт")}</button>
      <p className="hint" id="accc-del-h">{tr("Скоро: видалення акаунта й усіх даних на сервері.")}</p>
    </div>
  </section>;
}
