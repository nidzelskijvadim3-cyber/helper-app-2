'use client';
// Помічник прямо в редакторі (editor-ai-inline-spec 2): картка 360 біля виділення (на телефоні — нижній лист).
// Контекст — знімок виділеного (усі шари, стрічки закриті) + текст з виділення (текстові блоки дослівно, рядки PDF).
// Відповідь — /api/chat mode 'inline' (без стрімінгу: сервер віддає відповідь цілком, тож показуємо скелетон, потім текст).
// Розмова в картці — до 6 повідомлень; далі «Продовжити в чаті» (бічна панель, той самий контекст).
import { useState, useEffect, useRef, useLayoutEffect } from 'react';
import { t as tr, getLang } from './i18n';
import { AText } from './assistant';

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
const replyOf = raw => { try { const o = JSON.parse(clean(raw)); if (o && typeof o.reply === 'string') return o.reply; } catch (e) {} return String(raw || ''); };
// текст для сторінки / буфера: без розмітки Markdown (формули $…$ лишаються як є)
export const mdPlain = s => String(s || '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/^\s*[-*•]\s+/gm, '• ').replace(/\n{3,}/g, '\n\n').trim();

// ctx: { snap (dataURL), label, text, page }; saved — збережений стан картки на цій сторінці; anchor/avoid — прямокутники в
// координатах стола ([l, t, r, b]), bounds — розмір стола { w, h }; call — callAIx з page.js; onSay — живий регіон редактора.
export default function InlineAI({ ctx, saved, sheet, anchor, avoid, bounds, call, onInsert, onContinue, onCards, onClose, onSay }) {
  const [msgs, setMsgs] = useState(() => (saved && saved.msgs) || []);
  const [ctxOn, setCtxOn] = useState(() => (saved ? saved.ctxOn !== false : true));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [fb, setFb] = useState(!!(saved && saved.fb));
  const [inp, setInp] = useState('');
  const [trOpen, setTrOpen] = useState(false);
  const [online, setOnline] = useState(true);
  const [copied, setCopied] = useState(false);
  const [pos, setPos] = useState(null);
  const ref = useRef(null), ac = useRef(null), bodyRef = useRef(null), inRef = useRef(null), st = useRef({});
  st.current = { msgs, ctxOn, fb };
  const last = msgs.length && msgs[msgs.length - 1].role === 'model' ? msgs[msgs.length - 1] : null;
  const full = msgs.length >= AIC_MAX;

  useEffect(() => {
    const up = () => setOnline(typeof navigator === 'undefined' || navigator.onLine !== false); up();
    window.addEventListener('online', up); window.addEventListener('offline', up);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', up); if (ac.current) ac.current.abort(); };
  }, []);
  // фокус на першій дії (2.6); тап поза карткою закриває (2.5)
  useEffect(() => {
    const t = setTimeout(() => { const el = ref.current; if (!el) return; const b = el.querySelector('.aic-acts button, .aic-res button.pri, .aic-in input'); if (b) b.focus({ preventScroll: true }); }, 0);
    const out = e => { if (ref.current && !ref.current.contains(e.target) && !(e.target.closest && e.target.closest('.aic-keep'))) onClose(st.current); };
    document.addEventListener('pointerdown', out, true);
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', out, true); };
  }, []);
  // положення: як меню виділення — під / над виділенням, далі праворуч / ліворуч; не перекриває панель інструментів
  useLayoutEffect(() => {
    if (sheet) { setPos(null); return; }
    const el = ref.current; if (!el || !bounds) return;
    const w = Math.min(W, bounds.w - 2 * M), h = el.offsetHeight, B = bounds, F = avoid || [];
    const ok = (l, t) => l >= M && t >= M && l + w <= B.w - M && t + h <= B.h - M && !F.some(f => l < f[2] + 8 && l + w > f[0] - 8 && t < f[3] + 8 && t + h > f[1] - 8);
    const cl = (v, a, b) => Math.max(a, Math.min(b, v));
    let p = null;
    if (anchor) {
      const [l0, t0, r0, b0] = anchor, cx = cl((l0 + r0) / 2 - w / 2, M, B.w - w - M);
      const cand = [[cx, b0 + M], [cx, t0 - M - h], [r0 + M, cl(t0, M, B.h - h - M)], [l0 - M - w, cl(t0, M, B.h - h - M)], [cl(l0, M, B.w - w - M), b0 + M], [cl(r0 - w, M, B.w - w - M), t0 - M - h]];
      p = cand.find(c => ok(c[0], c[1]));
    }
    if (!p) {
      // без місця біля виділення — правий верхній кут стола, а якщо там панель — лівий
      const cand = [[B.w - w - M - 4, M + 4], [M + 4, M + 4], [B.w - w - M - 4, B.h - h - M], [M + 4, B.h - h - M]];
      p = cand.find(c => ok(c[0], c[1])) || [cl(B.w - w - M, M, B.w), M];
    }
    const np = { left: Math.round(p[0]), top: Math.round(p[1]), width: Math.round(w) };
    if (!pos || pos.left !== np.left || pos.top !== np.top || pos.width !== np.width) setPos(np);
  });
  useEffect(() => { const b = bodyRef.current; if (b) b.scrollTop = b.scrollHeight; }, [msgs.length, busy, err]);

  const ask = async list => {
    if (!online || busy) return;
    setErr(null); setBusy(true); onSay(tr("Думаю…"));
    const a = new AbortController(); ac.current = a;
    try {
      const sel = ctxOn && ctx.text ? '\n\n' + tr("Текст з виділення") + ':\n"""\n' + String(ctx.text).slice(0, 12000) + '\n"""' : '';
      const messages = list.map((m, i) => (i === 0 && m.role === 'user' ? { role: 'user', text: m.text + sel, ...(ctxOn && ctx.snap ? { images: [ctx.snap], imageLabels: [(ctx.whole ? 'Сторінка, с. ' : 'Виділене, с. ') + ctx.page] } : {}) } : { role: m.role, text: m.text }));
      const d = await call({ mode: 'inline', messages, ctx: {} }, a.signal);
      const text = replyOf(d.text).trim() || tr("Порожня відповідь");
      setMsgs([...list, { role: 'model', text }]); setFb(!!d.fb);
      onSay(tr("Відповідь готова"));
    } catch (e) {
      if (e && e.name === 'AbortError') { setMsgs(list.length > 1 ? list : []); onSay(tr("Зупинено.")); }
      else { setMsgs(list); setErr(e && e.code === 401 ? e.message : tr("Не вдалося отримати відповідь. Перевірте інтернет і спробуйте ще раз")); onSay(tr("Помилка")); }
    }
    ac.current = null; setBusy(false);
  };
  const send = q => { const t = String(q || '').trim(); if (!t || full) return; setTrOpen(false); setInp(''); ask([...msgs, { role: 'user', text: t }]); };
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
  const key = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (trOpen) setTrOpen(false); else onClose(st.current); } };
  const lang = getLang();
  const off = !online;
  const style = sheet ? undefined : pos ? pos : { left: -9999, top: 0, width: W };

  return (
    <div ref={ref} className={'aic' + (sheet ? ' sheet' : '')} role="dialog" aria-label={tr("Помічник")} style={style} onKeyDown={key}>
      <div className="aic-hd">
        <span className="aic-t"><Ic n="spark" />{tr("Помічник")}</span>
        <button className="aic-x" aria-label={tr("Закрити")} title={tr("Закрити")} onClick={() => onClose(st.current)}><Ic n="close" s={20} /></button>
      </div>
      {ctxOn && <div className="aic-chip">
        {ctx.snap && <img src={ctx.snap} alt="" width="40" height="40" />}
        <span>{ctx.label}</span>
        <button aria-label={tr("Прибрати контекст")} title={tr("Прибрати контекст")} onClick={() => { setCtxOn(false); onSay(tr("Контекст прибрано")); }} disabled={busy}><Ic n="close" s={16} /></button>
      </div>}
      <div className="aic-body" ref={bodyRef}>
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
        {busy && <div className="aic-sk" aria-hidden="true"><i /><i /><i /></div>}
        {busy && <p className="aic-wait">{tr("Думаю…")}</p>}
        {err && <div className="aic-err" role="alert"><p>{err}</p><button className="aic-b" onClick={retry} disabled={off}>{tr("Повторити")}</button></div>}
        {last && !busy && fb && <p className="aic-fb">{tr("Відповідає запасний ШІ")}</p>}
      </div>
      {last && !busy && <div className="aic-res">
        <button className="aic-b pri" onClick={() => onInsert(last.text, st.current)}><Ic n="ins" />{tr("Вставити на сторінку")}</button>
        <button className="aic-b" onClick={copy}><Ic n="copy" />{copied ? tr("Скопійовано") : tr("Копіювати")}</button>
        <button className="aic-b" onClick={() => onContinue(msgs, ctxOn)}><Ic n="chat" />{tr("Продовжити в чаті")}</button>
        <button className="aic-b ico" aria-label={tr("Інша відповідь")} title={tr("Інша відповідь")} onClick={retry} disabled={off}><Ic n="again" /></button>
      </div>}
      {off && <p className="aic-off" role="status">{tr("Помічник працює лише з інтернетом")}</p>}
      {full && !busy && <p className="aic-off">{tr("Розмова в картці завершена. Продовжте в чаті, щоб питати далі.")}</p>}
      <form className="aic-in" onSubmit={e => { e.preventDefault(); send(inp); }}>
        <input ref={inRef} value={inp} onChange={e => setInp(e.target.value)} placeholder={msgs.length ? tr("Уточнити…") : tr("Своє питання…")} aria-label={msgs.length ? tr("Уточнити") : tr("Своє питання")} disabled={off || full || busy} enterKeyHint="send" />
        {busy ? <button type="button" className="aic-send stop" aria-label={tr("Зупинити")} title={tr("Зупинити")} onClick={stop}><Ic n="stop" /></button>
          : <button type="submit" className="aic-send" aria-label={tr("Надіслати")} title={tr("Надіслати")} disabled={off || full || !inp.trim()}><Ic n="send" /></button>}
      </form>
    </div>
  );
}
