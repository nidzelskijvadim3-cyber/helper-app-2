'use client';
// Помічник прямо в редакторі (editor-ai-inline-spec 2): картка 360 біля виділення (на телефоні — нижній лист).
// Контекст — знімок виділеного (усі шари, стрічки закриті) + текст з виділення (текстові блоки дослівно, рядки PDF).
// Відповідь — /api/chat mode 'inline' (без стрімінгу: сервер віддає відповідь цілком, тож показуємо скелетон, потім текст).
// Розмова в картці — до 6 повідомлень; далі «Продовжити в чаті» (бічна панель, той самий контекст).
import { useState, useEffect, useRef, useLayoutEffect } from 'react';
import { t as tr, getLang } from './i18n';
import { AText } from './assistant';
import { partialReply, liveOf } from './aistream';

export const AIC_MAX = 6;
const W = 360, M = 12;
const I = {
  spark: <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  send: <path d="M12 19V5M5 12l7-7 7 7" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2" />,
  again: <><path d="M20 12a8 8 0 1 1-2.3-5.6" /><path d="M20 4v5h-5" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" /></>,
  ins: <><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M8 9h8M8 13h8M8 17h5" /></>,
  chat: <path d="M5 5h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H10l-4 3v-3H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" />,
  chevD: <path d="M7 10l5 5 5-5" />,
};
const Ic = ({ n, s = 18 }) => <svg viewBox="0 0 24 24" width={s} height={s} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{I[n]}</svg>;

// Швидкі дії (гіпотеза спеки: набір перевіряємо на студентах). q — текст запиту для ШІ, l — підпис чипа
const ACTS = [
  { k: 'ex', l: 'Пояснити', q: 'Поясни виділене простими словами.' },
  { k: 'sum', l: 'Коротко', q: 'Зроби короткий конспект виділеного: 3–5 пунктів.' },
  { k: 'solve', l: "Розв'язати", q: "Розв'яжи задачу з виділеного з кроками." },
  { k: 'chk', l: 'Перевірити', q: 'Перевір моє рішення у виділеному: знайди помилки й поясни, як їх виправити.' },
  { k: 'tr', l: 'Перекласти' },
  { k: 'cards', l: 'Картки' },
];
const LANGS = [['de', 'Німецькою (DE)', 'німецькою'], ['uk', 'Українською (UA)', 'українською'], ['en', 'Англійською (EN)', 'англійською']];
const clean = raw => String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
const replyOf = raw => { try { const o = JSON.parse(clean(raw)); if (o && typeof o.reply === 'string') return o.reply; } catch (e) {} return partialReply(raw) || String(raw || ''); };
// текст для сторінки / буфера: без розмітки Markdown (формули $…$ лишаються як є)
export const mdPlain = s => String(s || '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/^\s*[-*•]\s+/gm, '• ').replace(/\n{3,}/g, '\n\n').trim();

// ctx: { snap (dataURL), label, text, page }; saved — збережений стан картки на цій сторінці; anchor/avoid — прямокутники в
// координатах стола ([l, t, r, b]), bounds — розмір стола { w, h }; call — callAIx з page.js; onSay — живий регіон редактора.
export default function InlineAI({ ctx, saved, sheet, anchor, avoid, bounds, call, onInsert, onContinue, onCards, onClose, onSay }) {
  const [msgs, setMsgs] = useState(() => (saved && saved.msgs) || []);
  const [ctxOn, setCtxOn] = useState(() => (saved ? saved.ctxOn !== false : true));
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(''); // відповідь, що ще друкується (потік)
  const liveRef = useRef(''); // те саме для «Стоп»: уже надрукований текст не зникає
  const [err, setErr] = useState(null);
  const [fb, setFb] = useState(!!(saved && saved.fb));
  const [inp, setInp] = useState('');
  const [trOpen, setTrOpen] = useState(false);
  const [online, setOnline] = useState(true);
  const [copied, setCopied] = useState(false);
  const [pos, setPos] = useState(null);
  const ref = useRef(null), ac = useRef(null), bodyRef = useRef(null), inRef = useRef(null), st = useRef({}), stopRef = useRef(null), side = useRef(null), busyWas = useRef(false);
  st.current = { msgs, ctxOn, fb };
  const last = msgs.length && msgs[msgs.length - 1].role === 'model' ? msgs[msgs.length - 1] : null;
  const full = msgs.length >= AIC_MAX;

  useEffect(() => {
    const up = () => setOnline(typeof navigator === 'undefined' || navigator.onLine !== false); up();
    // офлайн оголошуємо через постійний живий регіон редактора (a11y m6): <p role="status">, що з'являється, Safari часто мовчить
    const offS = () => { up(); onSay(tr("Помічник працює лише з інтернетом")); };
    window.addEventListener('online', up); window.addEventListener('offline', offS);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', offS); if (ac.current) ac.current.abort(); };
  }, []);
  // Фокус під час запиту не губиться (a11y S1): швидкі дії й «Надіслати» зникають — фокус на «Зупинити»;
  // відповідь готова — на «Вставити на сторінку», помилка — на «Повторити», інакше — на поле вводу.
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const a = document.activeElement, lost = !a || a === document.body || !a.isConnected || el.contains(a);
    if (busy && !busyWas.current) { if (lost && stopRef.current) stopRef.current.focus({ preventScroll: true }); }
    else if (!busy && busyWas.current && lost) {
      const t = el.querySelector('.aic-res button.pri') || el.querySelector('.aic-err button') || inRef.current;
      if (t) t.focus({ preventScroll: true });
    }
    busyWas.current = busy;
  }, [busy]);
  // фокус на першій дії (2.6); тап поза карткою закриває (2.5)
  useEffect(() => {
    const t = setTimeout(() => { const el = ref.current; if (!el) return; const b = el.querySelector('.aic-acts button, .aic-res button.pri, .aic-in input'); if (b) b.focus({ preventScroll: true }); }, 0);
    const out = e => { if (ref.current && !ref.current.contains(e.target) && !(e.target.closest && e.target.closest('.aic-keep'))) onClose(st.current, 'out'); };
    document.addEventListener('pointerdown', out, true);
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', out, true); };
  }, []);
  // Положення (D04, D05): як меню виділення — під / над виділенням, далі праворуч / ліворуч; не перекриває виділення з ручками,
  // панель інструментів і .pgnav. Місце й напрям росту вибираються ОДИН раз при відкритті: «вниз» — закріплений верх,
  // «вгору» — закріплений низ (CSS bottom), тож поява відповіді не перекидає картку на інший бік; зайве прокручується в .aic-body.
  useLayoutEffect(() => {
    if (sheet) { if (pos) setPos(null); return; }
    const el = ref.current; if (!el || !bounds) return;
    const B = bounds, w = Math.min(W, B.w - 2 * M), F = avoid || [], key = Math.round(B.w) + 'x' + Math.round(B.h);
    if (!side.current || side.current.key !== key) {
      // висота для вибору — з запасом під відповідь (до 420), щоб картці було куди рости
      const h = Math.max(el.offsetHeight, Math.min(420, B.h - 2 * M)), h1 = el.offsetHeight;
      const hits = (l, t, hh) => F.some(f => l < f[2] + 8 && l + w > f[0] - 8 && t < f[3] + 8 && t + hh > f[1] - 8)
        || (anchor && l < anchor[2] + 8 && l + w > anchor[0] - 8 && t < anchor[3] + 8 && t + hh > anchor[1] - 8);
      const ok = (l, t, hh) => l >= M && t >= M && l + w <= B.w - M && t + hh <= B.h - M && !hits(l, t, hh);
      const cl = (v, a, b) => Math.max(a, Math.min(b, v));
      // кандидат: [left, top, напрям]; для «up» top — верх картки висотою hh, низ = top + hh
      const cands = hh => {
        const c = [];
        if (anchor) {
          const [l0, t0, r0, b0] = anchor, cx = cl((l0 + r0) / 2 - w / 2, M, B.w - w - M);
          c.push([cx, b0 + M, 'down'], [cx, t0 - M - hh, 'up'], [r0 + M, cl(t0, M, B.h - hh - M), 'down'], [l0 - M - w, cl(t0, M, B.h - hh - M), 'down'],
            [cl(l0, M, B.w - w - M), b0 + M, 'down'], [cl(r0 - w, M, B.w - w - M), t0 - M - hh, 'up']);
        }
        // без місця біля виділення — кути стола (правий верхній, лівий верхній, нижні)
        c.push([B.w - w - M - 4, M + 4, 'down'], [M + 4, M + 4, 'down'], [B.w - w - M - 4, B.h - hh - M, 'up'], [M + 4, B.h - hh - M, 'up']);
        return c;
      };
      let hh = h, p = cands(h).find(c => ok(c[0], c[1], h));
      if (!p) { hh = h1; p = cands(h1).find(c => ok(c[0], c[1], h1)); }
      if (!p) p = [cl(B.w - w - M, M, B.w), M, 'down']; // останній варіант — правий верхній кут поверх виділення
      side.current = p[2] === 'up' ? { key, left: p[0], bottom: B.h - (p[1] + hh), dir: 'up' } : { key, left: p[0], top: p[1], dir: 'down' };
    }
    const s = side.current;
    const np = s.dir === 'up' ? { left: Math.round(s.left), bottom: Math.round(s.bottom), top: 'auto', width: Math.round(w), maxHeight: Math.round(Math.min(560, B.h - s.bottom - M)) }
      : { left: Math.round(s.left), top: Math.round(s.top), width: Math.round(w), maxHeight: Math.round(Math.min(560, B.h - s.top - M)) };
    if (!pos || pos.left !== np.left || pos.top !== np.top || pos.bottom !== np.bottom || pos.width !== np.width || pos.maxHeight !== np.maxHeight) setPos(np);
  });
  useEffect(() => { const b = bodyRef.current; if (b) b.scrollTop = b.scrollHeight; }, [msgs.length, busy, err, live]);

  const ask = async list => {
    if (!online || busy) return;
    setErr(null); setBusy(true); setLive(''); liveRef.current = ''; onSay(tr("Думаю…"));
    const a = new AbortController(); ac.current = a;
    try {
      const sel = ctxOn && ctx.text ? '\n\n' + tr("Текст з виділення") + ':\n"""\n' + String(ctx.text).slice(0, 12000) + '\n"""' : '';
      const messages = list.map((m, i) => (i === 0 && m.role === 'user' ? { role: 'user', text: m.text + sel, ...(ctxOn && ctx.snap ? { images: [ctx.snap], imageLabels: [(ctx.whole ? 'Сторінка, с. ' : 'Виділене, с. ') + ctx.page] } : {}) } : { role: m.role, text: m.text }));
      const d = await call({ mode: 'inline', messages, ctx: {} }, a.signal, r => { liveRef.current = liveOf(r); setLive(liveRef.current); });
      const text = replyOf(d.text).trim() || tr("Порожня відповідь");
      setMsgs([...list, { role: 'model', text }]); setFb(!!d.fb);
      onSay(tr("Відповідь готова"));
    } catch (e) {
      if (e && e.name === 'AbortError') { const got = liveRef.current.trim(); setMsgs(got ? [...list, { role: 'model', text: got + ' …' }] : (list.length > 1 ? list : [])); onSay(tr("Зупинено.")); }
      else {
        // D11: про інтернет — лише коли його справді немає (мережева помилка, офлайн); 5xx — сервіс недоступний
        const net = !e || e.code === 0 || (typeof navigator !== 'undefined' && navigator.onLine === false);
        setMsgs(list); setErr(e && e.code === 401 ? e.message : net ? tr("Не вдалося отримати відповідь. Перевірте інтернет і спробуйте ще раз.") : tr("Помічник зараз недоступний. Спробуйте пізніше.")); onSay(tr("Помилка"));
      }
    }
    ac.current = null; setBusy(false); setLive(''); liveRef.current = '';
  };
  const send = q => { const t = String(q || '').trim(); if (!t || full || busy) return; setTrOpen(false); setInp(''); ask([...msgs, { role: 'user', text: t }]); };
  const retry = () => { const list = msgs[msgs.length - 1] && msgs[msgs.length - 1].role === 'model' ? msgs.slice(0, -1) : msgs; if (list.length) ask(list); };
  const stop = () => { if (ac.current) ac.current.abort(); };
  const act = a => {
    if (a.k === 'cards') { onCards(); return; }
    if (a.k === 'tr') { setTrOpen(!trOpen); return; }
    send(tr(a.q));
  };
  const copy = async () => {
    if (!last) return;
    try { await navigator.clipboard.writeText(mdPlain(last.text)); setCopied(true); onSay(tr("Скопійовано")); setTimeout(() => setCopied(false), 2000); } catch (e) { onSay(tr("Не вдалося скопіювати")); }
  };
  const key = e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (trOpen) setTrOpen(false); else onClose(st.current); return; }
    // нижній лист на телефоні — модальний (a11y M5): Tab не виходить під лист на .pgnav
    if (e.key === 'Tab' && sheet && ref.current) {
      const f = [...ref.current.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter(x => x.offsetParent !== null);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    }
  };
  const lang = getLang();
  const off = !online;
  const style = sheet ? undefined : pos ? pos : { left: -9999, top: 0, width: W };

  return (
    <div ref={ref} className={'aic' + (sheet ? ' sheet' : '')} role="dialog" aria-modal={sheet ? 'true' : undefined} aria-label={tr("Помічник")} style={style} onKeyDown={key}>
      <div className="aic-hd">
        <span className="aic-t"><Ic n="spark" />{tr("Помічник")}</span>
        <button className="aic-x" aria-label={tr("Закрити")} title={tr("Закрити")} onClick={() => onClose(st.current)}><Ic n="close" s={20} /></button>
      </div>
      {ctxOn && <div className="aic-chip">
        {ctx.snap && <img src={ctx.snap} alt="" width="40" height="40" />}
        <span>{ctx.label}</span>
        <button aria-label={tr("Прибрати контекст")} title={tr("Прибрати контекст")} onClick={() => { setCtxOn(false); onSay(tr("Контекст прибрано")); }} disabled={busy}><Ic n="close" s={16} /></button>
      </div>}
      <div className="aic-body" ref={bodyRef} aria-busy={busy ? 'true' : undefined}>
        {!msgs.length && !busy && <>
          <div className="aic-acts" role="group" aria-label={tr("Швидкі дії")}>
            {ACTS.map(a => <button key={a.k} className="aic-a" disabled={off} aria-expanded={a.k === 'tr' ? trOpen : undefined} onClick={() => act(a)}>{tr(a.l)}{a.k === 'tr' && <Ic n="chevD" s={16} />}</button>)}
          </div>
          {trOpen && <div className="aic-acts aic-sub" role="group" aria-label={tr("Мова перекладу")}>
            {LANGS.filter(l => l[0] !== lang || lang === 'uk' && l[0] !== 'uk').map(l => <button key={l[0]} className="aic-a" disabled={off} onClick={() => send(tr("Переклади виділене") + ' ' + tr(l[2]) + '.')}>{tr(l[1])}</button>)}
          </div>}
        </>}
        {msgs.map((m, i) => (m.role === 'user'
          ? (i > 0 || msgs.length > 2 ? <p key={i} className="aic-q">{m.text}</p> : <p key={i} className="aic-q first">{m.text}</p>)
          : <div key={i} className="aic-r a-at"><AText text={m.text} /></div>))}
        {busy && live && <div className="aic-r a-at a-live"><AText text={live} caret /></div>}
        {busy && !live && <div className="aic-sk" aria-hidden="true"><i /><i /><i /></div>}
        {busy && !live && <p className="aic-wait">{tr("Думаю…")}</p>}
        {err && <div className="aic-err" role="alert"><p>{err}</p><button className="aic-b" onClick={retry} disabled={off}>{tr("Повторити")}</button></div>}
        {last && !busy && fb && <p className="aic-fb">{tr("Відповідає запасний ШІ")}</p>}
      </div>
      {last && !busy && <div className="aic-res">
        <button className="aic-b pri" onClick={() => onInsert(last.text, st.current)}><Ic n="ins" />{tr("Вставити на сторінку")}</button>
        <button className="aic-b" onClick={copy}><Ic n="copy" />{copied ? tr("Скопійовано") : tr("Копіювати")}</button>
        <button className="aic-b cont" onClick={() => onContinue(msgs, ctxOn)}><Ic n="chat" />{tr("Продовжити в чаті")}</button>
        <button className="aic-b" aria-label={tr("Інша відповідь")} title={tr("Інша відповідь")} onClick={retry} disabled={off}><Ic n="again" />{tr("Інша")}</button>
      </div>}
      {off && <p className="aic-off">{tr("Помічник працює лише з інтернетом")}</p>}
      {full && !busy && <p className="aic-off">{tr("Розмова в картці завершена. Продовжте в чаті, щоб питати далі.")}</p>}
      <form className="aic-in" onSubmit={e => { e.preventDefault(); send(inp); }}>
        <input ref={inRef} value={inp} onChange={e => setInp(e.target.value)} placeholder={msgs.length ? tr("Уточнити…") : tr("Своє питання…")} aria-label={msgs.length ? tr("Уточнити") : tr("Своє питання")} disabled={off || full} readOnly={busy} aria-disabled={busy ? 'true' : undefined} enterKeyHint="send" />
        {busy ? <button ref={stopRef} type="button" className="aic-send stop" aria-label={tr("Зупинити")} title={tr("Зупинити")} onClick={stop}><Ic n="stop" /></button>
          : <button type="submit" className="aic-send" aria-label={tr("Надіслати")} title={tr("Надіслати")} disabled={off || full || !inp.trim()}><Ic n="send" /></button>}
      </form>
    </div>
  );
}
