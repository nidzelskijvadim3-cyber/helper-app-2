'use client';
// Розділ «Сьогодні» (outputs/helper-app-2/ux/redesign/main-screens-structure.md §2, ui/redesign/paper/mockups.*).
// Зараз/Далі → строка «Бракує часу» → Задачі (швидке додавання в один крок) → Шкала дня → «Не забути».
// Тексти — ux/redesign/copy.md. Дані й план (makePlan) приходять з page.js; тут лише подання і дії з тостом «Скасувати».
import { useState, useEffect, useRef, useMemo } from 'react';
import { t as tr, tf, tfp, loc, getLang, plural } from './i18n';
import { occurs, isEv, isRep, isExam, ymd, toMin, hhmm, examHasWord, examName } from './plan';
import { localParse } from './qparse';
import { announce } from './shortcuts';

const AREA = { study: 'Навчання', work: 'Робота', personal: 'Особисте', health: 'Здоров’я', home: 'Побут' };
const AREAS = ['study', 'home', 'health', 'work', 'personal'];
const REPS = { daily: 'щодня', weekdays: 'у будні', weekly: 'щотижня' };
const isTime = s => /^\d{2}:\d{2}$/.test(s || '');
const addD = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
const daysTo = (d, today) => Math.round((new Date(d + 'T00:00:00') - new Date(today + 'T00:00:00')) / 864e5);
const cap1 = s => s.charAt(0).toUpperCase() + s.slice(1);
const normA = a => (AREA[a] ? a : 'personal');

// «2 год 45 хв», «45 хв», «3 год» / «2 Std. 45 Min.»
export function fmtDur(min) {
  const m = Math.max(0, Math.round(min)), h = Math.floor(m / 60), r = m % 60, de = getLang() === 'de';
  const H = de ? ' Std.' : ' год', M = de ? ' Min.' : ' хв';
  return h && r ? h + H + ' ' + r + M : h ? h + H : r + M;
}
// {date}: «пт, 04.12» / «Fr., 04.12.»
const fmtDate = d => { const o = new Date(d + 'T00:00:00'); const wd = o.toLocaleDateString(loc(), { weekday: 'short' }); return wd + ', ' + d.slice(8) + '.' + d.slice(5, 7) + (getLang() === 'de' ? '.' : ''); };
// коротко для мети рядка: «сьогодні», «завтра», «чт» (до 6 днів), інакше «04.12»
const fmtDue = (d, today) => { const n = daysTo(d, today); if (n === 0) return tr("сьогодні"); if (n === 1) return tr("завтра"); if (n > 1 && n < 7) return new Date(d + 'T00:00:00').toLocaleDateString(loc(), { weekday: 'short' }); return d.slice(8) + '.' + d.slice(5, 7); };
const isoWeek = d0 => { const d = new Date(Date.UTC(d0.getFullYear(), d0.getMonth(), d0.getDate())); const n = d.getUTCDay() || 7; d.setUTCDate(d.getUTCDate() + 4 - n); const y = new Date(Date.UTC(d.getUTCFullYear(), 0, 1)); return Math.ceil(((d - y) / 864e5 + 1) / 7); };

const P = {
  alert: <><path d="M10.3 4.3 2.6 17.6A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-2.9L13.7 4.3a2 2 0 0 0-3.4 0z" /><path d="M12 9.5v4.5" /><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none" /></>,
  more: <><circle cx="5.5" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="18.5" cy="12" r="1.3" fill="currentColor" stroke="none" /></>,
  r: <path d="M9 5.5l6.5 6.5L9 18.5" />,
  dn: <path d="M6 9.5l6 6 6-6" />,
  x: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  rep: <><path d="M17 2.5l3 3-3 3" /><path d="M4 11.5v-1a5 5 0 0 1 5-5h11M7 21.5l-3-3 3-3" /><path d="M20 12.5v1a5 5 0 0 1-5 5H4" /></>,
  cal: <><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" /><path d="M8 3v4M16 3v4M3.5 10h17" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  study: <><rect x="2.5" y="7" width="14" height="14" rx="2.5" /><path d="M7 3h11.5A2.5 2.5 0 0 1 21 5.5V17" /></>,
  mat: <path d="M3.5 7.5a2 2 0 0 1 2-2h3.8l2.2 2.5h7a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4" /></>,
  cloud: <><path d="M3 3l18 18" /><path d="M8.5 6.3A5.5 5.5 0 0 1 17.4 10H18a3.5 3.5 0 0 1 2.4 6M17 19H7a4.5 4.5 0 0 1-1.8-8.6" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16z" />,
  trash: <path d="M4.5 7h15M9 7V4.5h6V7M6.5 7l1 13h9l1-13" />,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  hide: <><path d="M3 12s3.5-6.5 9-6.5S21 12 21 12s-3.5 6.5-9 6.5S3 12 3 12z" /><circle cx="12" cy="12" r="2.5" /></>,
};
const I = ({ n, s = 20 }) => <svg className="ti" viewBox="0 0 24 24" width={s} height={s} aria-hidden="true">{P[n]}</svg>;
// позначка джерела «з розкладу за посиланням» (iCal); текст — у aria-label блоку
export const SrcMark = () => <svg className="ti srcm" viewBox="0 0 24 24" width={13} height={13} aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" /><path d="M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16" /><path d="M20 20v-4h-4" /></svg>;
// колонки для блоків, що перекриваються (спільне для «Сьогодні» і Тижня)
export function lanes(list) {
  const out = []; let grp = [], cols = [], maxE = -1;
  const flush = () => { grp.forEach(x => { x.n = cols.length; }); grp = []; cols = []; };
  for (const b of [...list].sort((a, c) => a.s - c.s || c.e - a.e)) {
    const ve = Math.max(b.e, b.s + 30);
    if (b.s >= maxE) { flush(); maxE = -1; }
    let c = cols.findIndex(end => end <= b.s); if (c < 0) { c = cols.length; cols.push(ve); } else cols[c] = ve;
    const o = { ...b, col: c }; grp.push(o); out.push(o); maxE = Math.max(maxE, ve);
  }
  flush(); return out;
}
// «Скло»: кільце «хв ще» для героя «Зараз» (ui/glass/screens.md, кадр i-today). Лише подання: відсоток і залишок рахує Today.
const Ring = ({ pct, parts }) => <div className="ring" aria-hidden="true">
  <svg viewBox="0 0 120 120"><circle className="ring-tr" cx="60" cy="60" r="52" /><circle className="ring-pg" cx="60" cy="60" r="52" pathLength="100" strokeDasharray={Math.max(0, Math.min(100, pct)) + ' 100'} /></svg>
  <div className={'ring-v' + (parts.length > 1 ? ' two' : '')}><b className="num">{parts.map(([v, u], k) => <span key={k}>{v}{parts.length > 1 && <i>{u}</i>}</span>)}</b>
    <span>{parts.length > 1 ? tr("ще") : getLang() === 'de' ? tr("ще") + ' ' + parts[0][1] : parts[0][1] + ' ' + tr("ще")}</span></div>
</div>;
const Dot = ({ a }) => <span className={'tdot c-' + normA(a)} aria-hidden="true" />;
const Ck = ({ checked, onChange, label }) => <label className="ck"><input type="checkbox" checked={!!checked} onChange={onChange} aria-label={label} /></label>;

// Меню ⋯ (пункти 44, --shadow-2). Закривається Esc, тапом поза меню, після дії; фокус повертається на кнопку.
function Menu({ label, items, cls = '' }) {
  const [open, setOpen] = useState(false);
  const btn = useRef(null), box = useRef(null);
  useEffect(() => {
    if (!open) return;
    const k = e => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btn.current && btn.current.focus(); return; }
      if (!box.current || !box.current.contains(document.activeElement)) return;
      const bs = [...box.current.querySelectorAll('button')], i = bs.indexOf(document.activeElement);
      const go = j => { e.preventDefault(); const b = bs[(j + bs.length) % bs.length]; if (b) b.focus(); };
      if (e.key === 'ArrowDown') go(i + 1); else if (e.key === 'ArrowUp') go(i - 1); else if (e.key === 'Home') go(0); else if (e.key === 'End') go(bs.length - 1);
    };
    const d = e => { if (box.current && !box.current.contains(e.target) && !btn.current.contains(e.target)) setOpen(false); };
    document.addEventListener('keydown', k, true); document.addEventListener('pointerdown', d, true);
    const f = box.current && box.current.querySelector('button'); if (f) f.focus();
    return () => { document.removeEventListener('keydown', k, true); document.removeEventListener('pointerdown', d, true); };
  }, [open]);
  return <span className={'tmenu ' + cls}>
    <button ref={btn} className="tib" aria-label={label} title={label} aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(!open)}><I n="more" /></button>
    {open && <div className="tmenu-l" role="menu" ref={box}>{items.filter(Boolean).map((x, i) => x === '-' ? <div key={i} className="tmenu-s" role="separator" /> :
      <button key={i} role="menuitem" className={x.wn ? 'wn' : ''} onClick={() => { setOpen(false); btn.current && btn.current.focus(); x.fn(); }}>{x.ic && <I n={x.ic} />}<span>{x.label}</span></button>)}</div>}
  </span>;
}

export default function Today(p) {
  const { items, setItems, plan, cfg, setDay, now, folders, wide, revN, exams, exWhen, onEdit, onExam, onReview, onSettings, onFull, setToast, newIds } = p;
  // mode 'plan' — «План · День» для дати p.date: без «Зараз» і «Не забути», шкала й задачі цього дня (main-screens-structure §3.2)
  const today = ymd(now), planMode = p.mode === 'plan', D = p.date || today, isT = D === today;
  const nowMin = isT ? now.getHours() * 60 + now.getMinutes() : D < today ? 1440 : -1;
  const day0 = plan.days.find(x => x.date === D) || null;
  const wd = new Date(D + 'T00:00:00').getDay();
  const winS0 = toMin(cfg.dayWin[wd].s), winE0 = day0 ? day0.win[1] : toMin(cfg.dayWin[wd].e);
  const byId = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);
  const [doneOpen, setDoneOpen] = useState(false);
  const [moreAll, setMoreAll] = useState(false);
  const [alarmOpen, setAlarmOpen] = useState(false);
  const [extendAsk, setExtendAsk] = useState(null); // { id, leftMin }
  const tlBox = useRef(null);

  // ===== хелпери змін із тостом «Скасувати» =====
  const withUndo = (text, nextItems, nextDay) => {
    const pi = items, pd = cfg;
    if (nextItems) setItems(nextItems);
    if (nextDay) setDay(nextDay);
    setToast({ text, undo: () => { if (nextItems) setItems(pi); if (nextDay) setDay(pd); } });
  };
  const patch = (id, pt) => items.map(i => (i.id === id ? { ...i, ...pt } : i));
  const moveTo = (it, date, text) => withUndo(text || tf("Перенесено на {date}", { date: fmtDate(date) }), patch(it.id, { due: date }));
  const tog = (id, date) => setItems(items.map(i => {
    if (i.id !== id) return i;
    if (isRep(i)) { const ds = i.doneDates || []; return { ...i, doneDates: ds.includes(date) ? ds.filter(x => x !== date) : [...ds, date] }; }
    return { ...i, done: !i.done, doneAt: !i.done ? (D > today ? today : D) : null };
  }));
  const delItem = it => withUndo(tr("Видалено") + ': ' + it.t, items.filter(i => i.id !== it.id));
  // після «Перенести» / «Видалити» рядок зникає: фокус — на рядок, що став на його місце (або останній), інакше на заголовок «Задачі»
  const keepFocus = fn => () => {
    const rowsB = () => [...document.querySelectorAll('.td-tasks .tkr-b')];
    const a = document.activeElement, row = a && a.closest && a.closest('.tkr');
    const idx = row ? rowsB().indexOf(row.querySelector('.tkr-b')) : -1;
    fn();
    setTimeout(() => {
      const n = rowsB(), t = idx >= 0 && n.length ? n[Math.min(idx, n.length - 1)] : null;
      if (t) t.focus(); else { const h = document.getElementById('tk-h'); if (h) { h.setAttribute('tabindex', '-1'); h.focus(); } }
    }, 60);
  };

  // ===== події дня (з часом) і блоки плану =====
  const evToday = items.filter(i => isEv(i) && occurs(i, D));
  const timedEv = evToday.filter(e => isTime(e.time)).map(e => { const s = toMin(e.time); return { kind: isExam(e) ? 'exam' : 'event', id: e.id, t: e.t, area: e.area, note: e.note || '', src: e.src, cxl: !!e.cancelled, s, e: Math.min(1440, s + Math.round((Number(e.h) > 0 ? Number(e.h) : isExam(e) ? 2 : 1) * 60)) }; }).sort((a, b) => a.s - b.s);
  const blocks = day0 ? day0.blocks.map(b => ({ ...b, kind: b.fixed ? 'task' : 'sug' })) : [];
  const evNote = e => (e.note || '').split('\n')[0].slice(0, 40);

  // ===== Зараз / Далі =====
  // скасовані уроки з розкладу не стають «Зараз» / «Далі» (на шкалі — перекреслені)
  const liveEv = timedEv.filter(e => !e.cxl);
  const curEv = liveEv.find(e => e.s <= nowMin && nowMin < e.e);
  const curBl = !curEv && blocks.find(b => b.s <= nowMin && nowMin < b.e && !b.done);
  const nextEv = liveEv.find(e => e.s > nowMin);
  const after = nowMin >= winE0;
  const tomorrowFirst = (() => { const d = addD(today, 1); return items.filter(i => isEv(i) && occurs(i, d) && isTime(i.time)).sort((a, b) => a.time.localeCompare(b.time))[0]; })();
  const examSoon = exams.find(e => { const n = daysTo(e.due, today); return n === 0 || n === 1; });
  const planned = blocks.filter(b => b.kind === 'sug' && b.s >= nowMin).reduce((a, b) => a + b.e - b.s, 0);
  const firstRun = items.length === 0;
  const durB = m => left(Math.round(m)).map(([v, u], k) => <span key={k}>{v}<small>{u}</small></span>);
  const left = m => (m < 60 ? [[m, tr("хв")]] : m % 60 ? [[Math.floor(m / 60), tr("год")], [m % 60, tr("хв")]] : [[m / 60, tr("год")]]);
  const inDur = m => (m < 60 ? tf("через {min} хв", { min: m }) : tf("через {dur}", { dur: fmtDur(m) }));
  const nextRow = nextEv && <div className="nw-next"><span className="tlbl">{tr("@next:Далі")}</span><span className="nw-nt"><b className="num">{hhmm(nextEv.s)}</b> · {nextEv.t}</span><span className="nw-in num">{inDur(nextEv.s - nowMin)}</span></div>;
  const examRow = examSoon && <div className="nw-next"><span className="dia" aria-label={tr("іспит")} role="img" /><span className="nw-nt">{daysTo(examSoon.due, today) === 0
    ? (examSoon.time ? tf("Сьогодні о {time}: іспит {name}", { time: examSoon.time, name: examName(examSoon.t) }) : tf("Сьогодні: іспит {name}", { name: examName(examSoon.t) }))
    : (examSoon.time ? tf("Завтра о {time}: іспит {name}", { time: examSoon.time, name: examName(examSoon.t) }) : tf("Завтра: іспит {name}", { name: examName(examSoon.t) }))}</span></div>;
  let now1;
  if (firstRun) {
    now1 = <section className="card nw first" aria-labelledby="nw-first">
      <h2 className="disp t3" id="nw-first">{tr("Налаштуйте свій день")}</h2>
      <p className="cap">{tr("Три кроки, щоб План знав, коли у вас вільно.")}</p>
      <button className="fstep" onClick={onSettings}><span className="fstep-n">1</span><span className="fstep-b"><b>{tf("Активні години {start}–{end}, навчання до {dur} на день", { start: cfg.dayWin[wd].s, end: cfg.dayWin[wd].e, dur: fmtDur(cfg.studyMax[wd] * 60) })}</b><span>{tr("Змінити")}</span></span><I n="r" /></button>
      <button className="fstep" onClick={onSettings}><span className="fstep-n">2</span><span className="fstep-b"><b>{tr("Додайте розклад пар")}</b><span>{tr("Один раз на семестр")}</span></span><I n="r" /></button>
      <button className="fstep" onClick={() => { const el = document.getElementById('qa-today'); if (el) el.focus(); }}><span className="fstep-n">3</span><span className="fstep-b"><b>{tr("Додайте першу задачу")}</b><span>{tr("Напишіть її в полі «Додати задачу»")}</span></span><I n="r" /></button>
    </section>;
  } else if (curEv) {
    const lm = curEv.e - nowMin, pct = Math.round(((nowMin - curEv.s) / (curEv.e - curEv.s)) * 100);
    const aria = tf("Зараз іде {name}, до кінця {dur}.", { name: curEv.t, dur: fmtDur(lm) }) + (nextEv ? ' ' + tf("Далі о {time}: {name}.", { time: hhmm(nextEv.s), name: nextEv.t }) : '');
    now1 = <section className="card nw is-cur" aria-label={aria}>
      {/* a11y G5: кнопку назви не ховати від скринрідера (фокусований елемент усередині aria-hidden); приховано лише дублікати з aria-label героя */}
      <div className="nw-hero"><Ring pct={pct} parts={left(lm)} />
        <div className="nw-main">
          <div className="nw-top" aria-hidden="true"><span className="live"><i />{tr("Зараз")}</span><span className="cap num">· {hhmm(curEv.s)}–{hhmm(curEv.e)}</span></div>
          <button className="nw-t" onClick={() => onEdit(byId.get(curEv.id))}><span className="disp t2 nw-name">{curEv.kind === 'exam' && !examHasWord(curEv.t) ? tr("Іспит") + ': ' : ''}{curEv.t}</span>
            <span className="nw-meta cap"><Dot a={curEv.area} />{tr(AREA[normA(curEv.area)])}{evNote(curEv) ? <><span className="sep">·</span>{evNote(curEv)}</> : null}</span></button>
        </div>
      </div>
      {nextRow && <div aria-hidden="true">{nextRow}</div>}{examRow}
    </section>;
  } else if (curBl) {
    const it = byId.get(curBl.id);
    now1 = <section className="card nw is-cur" aria-label={tr("За планом зараз") + ': ' + curBl.t + ', ' + tf("до {time}", { time: hhmm(curBl.e) })}>
      <div className="nw-top"><span className="tlbl acc">{tr("За планом зараз")}</span><span className="sp" /><span className="cap num">{hhmm(curBl.s)}–{hhmm(curBl.e)}</span></div>
      <div className="nw-mid">
        <button className="nw-t" onClick={() => onEdit(it)}><span className="disp t2 nw-name">{curBl.t}</span>
          <span className="nw-meta cap"><Dot a={curBl.area} />{tr(AREA[normA(curBl.area)])}<span className="sep">·</span>{tf("до {time}", { time: hhmm(curBl.e) })}{curBl.part ? <><span className="sep">·</span>{tf("частина {part}", { part: curBl.part })}</> : null}</span></button>
        <label className="nw-done"><input type="checkbox" checked={false} onChange={() => it && tog(it.id, D)} /><span>{tr("Готово")}</span></label>
      </div>
      {nextRow}{examRow}
    </section>;
  } else {
    let head, sub = null, ic = null;
    if (after) { head = tr("День завершено"); sub = tomorrowFirst ? tf("Завтра першою: {name} о {time}", { name: tomorrowFirst.t, time: tomorrowFirst.time }) : tr("Завтра подій немає"); }
    else if (day0 && day0.off && !nextEv) { head = tr("Вихідний"); sub = tr("Навчання сьогодні не заплановано"); ic = 'sun'; }
    else if (nextEv) { head = null; }
    else if (!timedEv.length) { head = tr("Сьогодні без подій"); sub = tf("Вільно до {time}", { time: hhmm(winE0) }); }
    else { head = tr("Подій на сьогодні більше немає"); sub = planned ? tf("Вільно до {time} · навчання за планом {dur}", { time: hhmm(winE0), dur: fmtDur(planned) }) : tf("Вільно до {time}", { time: hhmm(winE0) }); }
    if (head == null) {
      // перерва перед подією: «Далі» з відліком (--surface, акцент вільний)
      const lm = nextEv.s - nowMin;
      now1 = <section className="card nw" aria-label={tr("@next:Далі") + ': ' + nextEv.t + ', ' + tf("о {time}", { time: hhmm(nextEv.s) }) + ', ' + inDur(lm)}>
        <div className="nw-top" aria-hidden="true"><span className="tlbl">{tr("@next:Далі")}</span><span className="sp" /><span className="cap num">{hhmm(nextEv.s)}–{hhmm(nextEv.e)}</span></div>
        <div className="nw-mid">
          <button className="nw-t" onClick={() => onEdit(byId.get(nextEv.id))}><span className="disp t2 nw-name">{nextEv.t}</span><span className="nw-meta cap"><Dot a={nextEv.area} />{tr(AREA[normA(nextEv.area)])}{evNote(nextEv) ? <><span className="sep">·</span>{evNote(nextEv)}</> : null}</span></button>
          <div className="nw-cd" aria-hidden="true"><small>{tr("через")}</small><b className="num">{left(lm).map(([v, u], k) => <span key={k}>{v}<i>{u}</i></span>)}</b></div>
        </div>
        {examRow}
      </section>;
    } else now1 = <section className="card nw" aria-label={head + (sub ? '. ' + sub : '')}>
      <div className="nw-mid"><div className="nw-t st">{ic && <I n={ic} s={24} />}<span className="disp t2 nw-name">{head}</span></div></div>
      {sub && <div className="nw-sub cap">{sub}</div>}{examRow}
    </section>;
  }

  // ===== Бракує часу =====
  const alarms = plan.late.filter(l => l.reason !== 'overdue' && (planMode ? l.due === D : (l.reason === 'dueTodayNoTime' || daysTo(l.due, today) <= 7) && cfg.dismissed[l.id] !== today) && byId.has(l.id));
  const dismissedN = plan.late.filter(l => l.reason !== 'overdue' && cfg.dismissed[l.id] === today).length;
  const seen = useRef(null);
  useEffect(() => {
    const ids = alarms.map(a => a.id);
    if (seen.current == null) { seen.current = new Set(ids); return; }
    const fresh = alarms.filter(a => !seen.current.has(a.id));
    ids.forEach(i => seen.current.add(i));
    if (fresh.length) announce(tr("Бракує часу") + ': ' + fresh.map(a => a.t).join(', '));
  }, [alarms.map(a => a.id).join(',')]);
  const freeLeft = day0 ? day0.free.filter(w => w.s >= nowMin).reduce((a, w) => a + w.e - w.s, 0) : 0;
  const studyMore = l => {
    if (freeLeft >= 30) {
      const add = Math.min(l.leftMin, freeLeft), o = cfg.dayOver[today] || {};
      withUndo(tf("Сьогодні на навчання +{dur}", { dur: fmtDur(add) }), null, { ...cfg, dayOver: { ...cfg.dayOver, [today]: { ...o, extra: (Number(o.extra) || 0) + add } } });
    } else setExtendAsk({ id: l.id, leftMin: l.leftMin });
  };
  const extendTo = Math.min(1440, winE0 + 60);
  const doExtend = l => {
    const o = cfg.dayOver[today] || {};
    withUndo(tf("Сьогодні до {time}", { time: extendTo >= 1440 ? '24:00' : hhmm(extendTo) }), null, { ...cfg, dayOver: { ...cfg.dayOver, [today]: { ...o, winEnd: extendTo >= 1440 ? '23:59' : hhmm(extendTo), extra: (Number(o.extra) || 0) + Math.min(l.leftMin, 60) } } });
    setExtendAsk(null);
  };
  const hideAlarm = l => withUndo(tr("Сховано до завтра"), null, { ...cfg, dismissed: { ...cfg.dismissed, [l.id]: today } });
  const alarmMain = l => (l.reason === 'dueTodayNoTime'
    ? { label: tr("На завтра"), full: tr("Перенести на завтра"), fn: keepFocus(() => moveTo(byId.get(l.id), addD(today, 1), tr("Перенесено на завтра"))) }
    : { label: tr("На тиждень"), full: tr("Перенести на тиждень"), fn: keepFocus(() => { const d = addD(l.due < today ? today : l.due, 7); moveTo(byId.get(l.id), d); }) });
  const alarmMenu = l => [
    { ic: 'clock', label: tr("Вчитися довше сьогодні"), fn: () => studyMore(l) },
    l.reason === 'dueTodayNoTime' ? { ic: 'arrow', label: tr("Перенести на тиждень"), fn: () => moveTo(byId.get(l.id), addD(today, 7)) } : { ic: 'arrow', label: tr("Перенести на завтра"), fn: () => moveTo(byId.get(l.id), addD(today, 1), tr("Перенесено на завтра")) },
    { ic: 'edit', label: tr("Змінити тривалість"), fn: () => onEdit(byId.get(l.id)) },
    '-',
    { ic: 'hide', label: tr("Сховати до завтра"), fn: () => hideAlarm(l) }
  ];
  const alarmText = l => (l.reason === 'dueTodayNoTime' ? tf("{name}: термін сьогодні, бракує ≈{dur}", { name: l.t, dur: fmtDur(l.leftMin) }) : tf("{name}: бракує ≈{dur} до терміну", { name: l.t, dur: fmtDur(l.leftMin) }));
  // «Скло», раунд 2 (С-2): коротка фраза для картки «Бракує часу» — «Курсова: бракує ≈1 год до чт»
  const alarmShort = l => (l.reason === 'dueTodayNoTime' ? alarmText(l) : tf("{name}: бракує ≈{dur} до {date}", { name: l.t, dur: fmtDur(l.leftMin), date: fmtDue(l.due, today) }));
  const alarmSub = l => (l.reason === 'dueTodayNoTime' ? tr("Сьогодні вільного часу вже немає") : tf("Термін: {date}", { date: fmtDate(l.due) }));
  const alarmOne = (l, inList) => {
    const mn = alarmMain(l), ask = extendAsk && extendAsk.id === l.id;
    return <div className={'alarm' + (inList ? ' in' : '')} key={'al' + l.id}>
      {!inList && <span className="alarm-i"><I n="alert" /></span>}
      <div className="alarm-t"><div className="alarm-w">{inList ? alarmText(l) : tr("Бракує часу")}</div><div className="alarm-d num">{inList ? alarmSub(l) : alarmShort(l)}</div>
        {ask && <div className="alarm-ask" role="group" aria-label={tr("Вчитися довше сьогодні")}><p>{tf("Активні години вже закінчились. Продовжити до {time}?", { time: extendTo >= 1440 ? '24:00' : hhmm(extendTo) })}</p>
          <div className="alarm-a"><button className="tbtn pri" onClick={() => doExtend(l)}>{tf("Продовжити до {time}", { time: extendTo >= 1440 ? '24:00' : hhmm(extendTo) })}</button><button className="tbtn" onClick={() => setExtendAsk(null)}>{tr("Не сьогодні")}</button></div></div>}
      </div>
      <div className="alarm-a"><button className="tbtn" onClick={mn.fn} aria-label={mn.full + ': ' + l.t}>{mn.label}</button><Menu label={tr("Ще дії") + ': ' + l.t} items={alarmMenu(l)} /></div>
    </div>;
  };
  let alarm = null;
  // iPad: одна строка з дією + ⋯; телефон (або кілька задач): строка-посилання ›, дії — після розгортання
  if (alarms.length === 1 && wide) alarm = alarmOne(alarms[0]);
  else if (alarms.length) alarm = <div className="alarm-g">
    <button className="alarm alarm-h" aria-expanded={alarmOpen} onClick={() => setAlarmOpen(!alarmOpen)}><span className="alarm-i"><I n="alert" /></span>
      <span className="alarm-t"><span className="alarm-w">{alarms.length === 1 ? tr("Бракує часу") : tfp(alarms.length, ["Бракує часу на {n} задачу", "Бракує часу на {n} задачі", "Бракує часу на {n} задач"], { n: alarms.length })}</span>
        <span className="alarm-d num">{alarms.length === 1 ? alarmShort(alarms[0]) : alarms.map(a => a.t).join(' · ')}</span></span><I n={alarmOpen ? 'dn' : 'r'} /></button>
    {alarmOpen && alarms.map(l => alarmOne(l, true))}</div>;

  // ===== Задачі =====
  const blockOf = new Map(); for (const b of blocks) if (!blockOf.has(b.id)) blockOf.set(b.id, b);
  const isDoneToday = i => (isRep(i) ? (i.doneDates || []).includes(D) : !!i.done && i.doneAt === D);
  const overdue = !isT ? [] : items.filter(i => !isEv(i) && !isRep(i) && !i.done && i.due && i.due < today).sort((a, b) => a.due.localeCompare(b.due));
  const todays = items.filter(i => !isEv(i) && (isRep(i) ? occurs(i, D) : (!i.done && (i.due === D || blockOf.has(i.id)))) && !isDoneToday(i));
  const timeOf = i => (isTime(i.time) ? toMin(i.time) : blockOf.has(i.id) ? blockOf.get(i.id).s : null);
  const withTime = todays.filter(i => timeOf(i) != null).sort((a, b) => timeOf(a) - timeOf(b));
  const noTime = todays.filter(i => timeOf(i) == null).sort((a, b) => (b.pri || 1) - (a.pri || 1) || String(a.t).localeCompare(String(b.t), loc()));
  const doneT = items.filter(i => !isEv(i) && isDoneToday(i) && (isRep(i) ? occurs(i, D) : true));
  const total = overdue.length + todays.length + doneT.length;
  const LIM = wide ? 99 : 5;
  const rowsAll = [...overdue.map(i => ['od', i]), ...withTime.map(i => ['tm', i]), ...noTime.map(i => ['nt', i])];
  const rows = moreAll ? rowsAll : rowsAll.slice(0, LIM);
  const hidden = rowsAll.length - rows.length;
  const taskRow = (i, g) => {
    const b = blockOf.get(i.id), tm = isTime(i.time) ? i.time : b ? hhmm(b.s) : '', done = isDoneToday(i);
    // «Скло», раунд 2 (visual-qa С-1): максимум 2 мети за пріоритетом — прострочено → час → термін (лише без часу) → тривалість.
    // Сфера: на «Сьогодні» лише точка, назва — прихованим текстом для скринрідера; у «План · День» — як і раніше, мета.
    const cand = [];
    if (g === 'od') cand.push(<span key="od" className="od"><I n="alert" s={14} />{tf("прострочено {date}", { date: fmtDue(i.due, today) })}</span>);
    if (tm) cand.push(<b key="tm" className="num">{tm}</b>);
    if (!tm && !isRep(i) && i.due && g !== 'od' && !(isT && i.due === today)) cand.push(<span key="d">{i.due === today ? tr("сьогодні") : tf("до {date}", { date: fmtDue(i.due, today) })}</span>);
    if (Number(i.h) > 0 && normA(i.area) === 'study') cand.push(<span key="h" className="num">{fmtDur(Number(i.h) * 60)}</span>);
    if (isRep(i)) cand.push(<span key="r" className="trep" title={tr(REPS[i.repeat] || '')}><I n="rep" s={14} /><span className="vh">{tr(REPS[i.repeat] || '')}</span></span>);
    if (planMode) cand.push(<span key="a" className="tcat"><Dot a={i.area} />{tr(AREA[normA(i.area)])}</span>);
    const meta = cand.slice(0, 2);
    if (Number(i.pri) === 2) meta.push(<span key="p" className="imp">{tr("Важливо")}</span>);
    const areaDot = !planMode && <span className="tkr-a"><Dot a={i.area} /><span className="vh">{tr(AREA[normA(i.area)])}</span></span>;
    return <div className={'tkr' + (done ? ' done' : '') + (newIds && newIds.has(i.id) ? ' hl' : '')} key={g + i.id}>
      <Ck label={i.t} checked={done} onChange={() => tog(i.id, D)} />
      <button className="tkr-b" onClick={() => onEdit(i)}><span className="tkr-n">{i.t}</span><span className="tkr-m">{areaDot}{meta.flatMap((x, k) => (k ? [<span key={'s' + k} className="sep" aria-hidden="true">·</span>, x] : [x]))}</span></button>
      <Menu label={tr("Ще дії") + ': ' + i.t} items={[
        !isRep(i) && { ic: 'arrow', label: tr("Перенести на завтра"), fn: keepFocus(() => moveTo(i, addD(today, 1), tr("Перенесено на завтра"))) },
        !isRep(i) && { ic: 'cal', label: tr("Перенести на тиждень"), fn: keepFocus(() => moveTo(i, addD(i.due && i.due > today ? i.due : today, 7))) },
        { ic: 'edit', label: tr("Змінити"), fn: () => onEdit(i) },
        '-',
        { ic: 'trash', label: tr("Видалити"), wn: true, fn: keepFocus(() => delItem(i)) }
      ]} />
    </div>;
  };
  const grp = (k, label, list, wn) => list.length > 0 && <div key={k} role="group" aria-label={label}><div className={'tgl tlbl' + (wn ? ' wn' : '')} aria-hidden="true">{label}</div>{list.map(([g, i]) => taskRow(i, g))}</div>;

  // ===== Шкала дня =====
  const allTl = [...timedEv, ...blocks];
  const h0 = Math.max(0, Math.min(Math.floor(winS0 / 60), ...allTl.map(b => Math.floor(b.s / 60))));
  const h1 = Math.min(24, Math.max(Math.ceil(winE0 / 60), h0 + 1, ...allTl.map(b => Math.ceil(b.e / 60))));
  const HH = wide ? 56 : 48;
  const y = m => ((m - h0 * 60) / 60) * HH;
  const showNow = nowMin >= h0 * 60 && nowMin <= h1 * 60;
  const freeW = day0 ? day0.free.filter(w => w.e > nowMin && w.e - w.s >= 30) : [];
  useEffect(() => { const el = tlBox.current; if (el && wide && el.scrollHeight > el.clientHeight) el.scrollTop = isT ? Math.max(0, y(nowMin - 60)) : 0; }, [wide, D]);
  const studyPlan = day0 ? day0.studyMin : 0, studyLim = day0 ? day0.limitMin : 0;
  const tlEmpty = !allTl.length;
  const tlBlock = b => {
    const top = y(b.s) + 1, ht = Math.max(22, y(b.e) - y(b.s) - 2), past = b.e <= nowMin, cur = b.s <= nowMin && nowMin < b.e;
    const it = byId.get(b.id), a = normA(b.area);
    const sug = b.kind === 'sug', ex = b.kind === 'exam';
    const when = hhmm(b.s) + '–' + (b.e >= 1440 ? '24:00' : hhmm(b.e));
    const sub = [when, b.cxl && tr("скасовано"), b.kind === 'event' && evNote(b), b.part && '(' + b.part + ')', cur && !b.cxl && (b.kind === 'event' || ex) && tr("зараз")].filter(Boolean);
    const cls = 'tblk c-' + a + (sug ? ' sug' : '') + (ex ? ' exam' : '') + (past && !sug ? ' past' : '') + (past && sug ? ' past sug-p' : '') + (cur && !sug && !b.cxl ? ' is-cur' : '') + (ht < 40 ? ' row1' : '') + (b.done ? ' done' : '') + (b.cxl ? ' cxl' : '');
    const aria = (ex && !examHasWord(b.t) ? tr("Іспит") + ': ' : '') + b.t + ', ' + when + (sug ? ', ' + tr("запропоновано") : '') + (b.done ? ', ' + tr("Виконано") : '') + (b.cxl ? ', ' + tr("скасовано") : '') + (b.src === 'ical' ? ', ' + tr("з розкладу") : '');
    const lw = b.n > 1 ? { left: 'calc(' + (b.col / b.n * 100) + '% + ' + (b.col ? 2 : 0) + 'px)', width: 'calc(' + (100 / b.n) + '% - 4px)', right: 'auto' } : null;
    return <button key={b.kind + b.id + '-' + b.s} className={cls} style={{ top, height: ht, ...lw }} onClick={() => it && onEdit(it)} aria-label={aria}>
      <span className="tblk-n">{ex && <span className="dia" aria-hidden="true" />}{b.t}{b.src === 'ical' && <SrcMark />}</span>
      <span className="tblk-s num">{sub.join(' · ')}{sug && ht >= 70 && <> · <em>{tr("запропоновано")}</em></>}</span>
    </button>;
  };
  const timeline = <section className="card tl2" aria-labelledby="tl2-h">
    <div className="tsh"><h2 className="disp t3" id="tl2-h">{tr("Шкала")}</h2>
      <span className="tcnt num">{day0 && day0.freeMin ? tf("вільно {dur}", { dur: fmtDur(day0.freeMin) }) : ''}{studyLim > 0 ? (day0 && day0.freeMin ? ' · ' : '') + tf("навчання {x} з {y}", { x: fmtDur(studyPlan), y: fmtDur(studyLim) }) : ''}</span></div>
    {day0 && day0.off && <div className="tl2-off"><span className="cap">{tr("Навчання сьогодні не заплановано")}</span>
      <button className="tbtn" onClick={() => { const o = cfg.dayOver[D] || {}; withUndo(tr("Запланувати навчання"), null, { ...cfg, dayOver: { ...cfg.dayOver, [D]: { ...o, off: false, extra: cfg.studyMax[wd] > 0 ? (Number(o.extra) || 0) : 120 } } }); }}>{tr("Запланувати навчання")}</button></div>}
    {tlEmpty && <p className="cap tl2-e">{tf(isT ? "Подій сьогодні немає · вільно {start}–{end}" : "Подій немає · вільно {start}–{end}", { start: cfg.dayWin[wd].s, end: hhmm(winE0) })}</p>}
    <div className="tl2-sc" ref={tlBox}>
      {/* тап по порожньому місцю шкали → «Нова подія» на цей час (округлення до 30 хв); клавіатурний шлях — «+ Задача» / ⌘N */}
      <div className="tl2-g" style={{ height: (h1 - h0) * HH + 12 }} onClick={e => {
        if (!p.onSlot || (e.target.closest && e.target.closest('button'))) return;
        const r = e.currentTarget.getBoundingClientRect(), m = h0 * 60 + Math.floor(((e.clientY - r.top) / HH) * 2) * 30;
        p.onSlot(D, Math.max(h0 * 60, Math.min(h1 * 60 - 30, m)));
      }}>
        {Array.from({ length: h1 - h0 + 1 }, (_, k) => { const m = (h0 + k) * 60; const hideLbl = showNow && Math.abs(nowMin - m) < 20; return <div key={k} className="tl2-r" style={{ top: k * HH }}>{!hideLbl && <span className="tl2-h num" aria-hidden="true">{pad2(h0 + k)}:00</span>}</div>; })}
        {freeW.map(w => <div key={'f' + w.s} className="tl2-free num" style={{ top: y(Math.max(w.s, nowMin)) + 4 }} aria-hidden="true">{tf("вільно {start}–{end}", { start: hhmm(Math.max(w.s, Math.ceil(nowMin / 15) * 15)), end: hhmm(w.e) })}</div>)}
        <div className="tl2-items">{allTl.filter(b => b.cxl).map(b => tlBlock({ ...b, col: 0, n: 1 }))}{lanes(allTl.filter(b => !b.cxl)).map(tlBlock)}</div>
        {showNow && <><div className="tl2-now" style={{ top: y(nowMin) - 1 }} aria-hidden="true" /><div className="tl2-nowb num" style={{ top: y(nowMin) }} aria-hidden="true">{hhmm(nowMin)}</div></>}
      </div>
    </div>
  </section>;

  // ===== Не забути =====
  const nextExam = exams.find(e => daysTo(e.due, today) <= 30 && daysTo(e.due, today) >= 0);
  const exN = nextExam ? daysTo(nextExam.due, today) : 0;
  // a11y G7 (2.5.3 Label in Name): ім'я плитки = видимий текст у тому ж порядку, щоб голосове керування («Натисни 5 днів…», «Повторити») спрацьовувало
  const exLbl = nextExam ? (exN >= 2 ? exN + ' ' + tr(plural(exN, "день", "дні", "днів")) : exN === 0 ? tr("сьогодні") : tr("завтра")) + ' ' + tr("до іспиту") + ': ' + examName(nextExam.t) : '';
  // «Скло», раунд 2 (В-2): «Далі сьогодні» — час · назва · підпис; запропоновані блоки — пунктир. Без нових даних: ті самі події й блоки плану.
  const upNext = [...timedEv.filter(e => !e.cxl && e.s > nowMin && !(curEv && e.id === curEv.id)), ...blocks.filter(b => !b.done && b.e > nowMin && !(curBl && b.id === curBl.id && b.s === curBl.s))]
    .sort((a, b) => a.s - b.s).slice(0, 5);
  const nextList = <section className="card nx2" aria-labelledby="nx2-h">
    <div className="tsh"><h2 className="disp t3" id="nx2-h">{tr("Далі сьогодні")}</h2></div>
    {upNext.length === 0 ? <p className="cap nx2-e">{after ? tr("День завершено") : tr("Подій на сьогодні більше немає")}</p>
      : <ol className="nx2-l">{upNext.map(b => {
        const sug = b.kind === 'sug', ex = b.kind === 'exam', it = byId.get(b.id);
        const sub = sug ? [tr("запропоновано"), fmtDur(b.e - b.s), b.part && '(' + b.part + ')'].filter(Boolean).join(' · ') : [evNote(b), b.kind === 'task' && fmtDur(b.e - b.s)].filter(Boolean).join(' · ');
        return <li key={b.kind + b.id + '-' + b.s} className={'nx2-i' + (sug ? ' sug' : '')}>
          <button className="nx2-b" onClick={() => it && onEdit(it)}>
            <span className="nx2-dot" aria-hidden="true" />
            <span className="nx2-t"><span className="nx2-n"><b className="num">{hhmm(b.s)}</b> · {ex && !examHasWord(b.t) ? tr("Іспит") + ': ' : ''}{b.t}</span>{sub && <span className={'nx2-s' + (sug ? ' acc' : '')}>{sub}</span>}</span>
          </button></li>; })}</ol>}
  </section>;

  const also = (nextExam || revN > 0 || dismissedN > 0) && <section className="also2" aria-labelledby="also-h">
    <h2 className="tlbl" id="also-h">{tr("Не забути")}</h2>
    <div className="also2-l">
      {nextExam && <button className="ach atile ex" onClick={() => onExam(nextExam.id)} aria-label={exLbl}><span className="wi" aria-hidden="true"><span className="dia" /></span>
        <span className="at-b" aria-hidden="true">{exN >= 2 ? <b className="at-n num">{exN}<small>{tr(plural(exN, "день", "дні", "днів"))}</small></b> : <b className="at-n at-w">{exN === 0 ? tr("сьогодні") : tr("завтра")}</b>}
          <span className="at-t">{tr("до іспиту")}: {examName(nextExam.t)}</span></span></button>}
      {revN > 0 && <button className="ach atile cr" onClick={onReview} aria-label={revN + ' ' + tr(plural(revN, "картка", "картки", "карток")) + ' ' + tr("до повторення") + ', ' + tr("Повторити")}><span className="wi" aria-hidden="true"><I n="study" /></span>
        <span className="at-b" aria-hidden="true"><b className="at-n num">{revN}</b><span className="at-t">{tr(plural(revN, "картка", "картки", "карток"))} {tr("до повторення")}</span></span>
        <span className="at-go" aria-hidden="true"><I n="r" s={16} />{tr("Повторити")}</span></button>}
      {dismissedN > 0 && <button className="ach" onClick={() => setDay({ ...cfg, dismissed: Object.fromEntries(Object.entries(cfg.dismissed).filter(([, d]) => d !== today)) })}><I n="alert" /><span className="ach-t">{tf("Бракує часу: {n}", { n: dismissedN })}</span></button>}
    </div>
  </section>;

  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const dateLbl = cap1(now.toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long' }));
  return <div className={'today' + (planMode ? ' plan-day' : '')}>
    {!planMode && <header className="td-hd"><div><p className="td-eb num">{dateLbl}</p><h1 className="disp">{tr("Сьогодні")}</h1></div>
      {offline && <span className="offp"><I n="cloud" s={16} />{tr("Офлайн")}</span>}</header>}
    <div className="td-grid">
      {planMode ? <section className="card td-sum td-stats">
        {/* a11y G6: підсумок дня — текстом для скринрідера (aria-label на section без видимого для AT вмісту читається не всюди) */}
        <p className="vh">{[tfp(liveEv.length, ["{n} подія", "{n} події", "{n} подій"]), day0 && tf("вільно {dur}", { dur: fmtDur(day0.freeMin) }), day0 && (day0.limitMin > 0 ? tf("навчання {x} з {y}", { x: fmtDur(day0.studyMin), y: fmtDur(day0.limitMin) }) : tr("Вихідний")), D < today && tr("Минулий день")].filter(Boolean).join(' · ')}</p>
        <div aria-hidden="true"><b className="num">{liveEv.length}</b><span>{tr(plural(liveEv.length, "подія", "події", "подій"))}</span></div>
        {day0 && <div aria-hidden="true"><b className="num">{durB(day0.freeMin)}</b><span>{tr("вільно")}</span></div>}
        {day0 && <div aria-hidden="true">{day0.limitMin > 0 ? <><b className="num">{durB(day0.studyMin)}</b><span>{tf("навчання з {y}", { y: fmtDur(day0.limitMin) })}</span></> : <b>{tr("Вихідний")}</b>}</div>}
        {D < today && <p className="cap td-past" aria-hidden="true">{tr("Минулий день")}</p>}
      </section>
        : <div className="td-now">{now1}</div>}
      {also && !planMode && <div className="td-also">{also}</div>}
      {alarm && <div className="td-alarm">{alarm}</div>}
      <section className="td-tasks" aria-labelledby="tk-h">
        <div className="tsh"><h2 className="disp t3" id="tk-h">{tr("Задачі")}</h2>{total > 0 && <><span className="tcnt num" aria-label={tf("Виконано: {n}", { n: doneT.length }) + ' ' + tr("з") + ' ' + total}>{tf("{done} з {total}", { done: doneT.length, total })}</span><span className="pbar" aria-hidden="true"><i style={{ width: Math.round(doneT.length / total * 100) + '%' }} /></span></>}</div>
        <QuickAdd {...p} today={today} defDate={D} />
        {total === 0 && <p className="cap td-e">{isT ? tr("На сьогодні задач немає") : tr("На цей день задач немає")}</p>}
        {total > 0 && !rowsAll.length && <p className="cap td-e">{tr("Усі задачі на сьогодні виконано")}</p>}
        <div className="tlist">
          {grp('od', tr("Прострочено"), rows.filter(r => r[0] === 'od'), true)}
          {grp('tm', isT ? tr("Сьогодні") : tr("З часом"), rows.filter(r => r[0] === 'tm'))}
          {grp('nt', tr("Без часу"), rows.filter(r => r[0] === 'nt'))}
        </div>
        {(hidden > 0 || doneT.length > 0) && <div className="donerow">
          {hidden > 0 && <button className="tlink" onClick={() => setMoreAll(true)}>{tf("Ще {n}", { n: hidden })}</button>}
          {doneT.length > 0 && <button className="tlink" aria-expanded={doneOpen} onClick={() => setDoneOpen(!doneOpen)}><I n={doneOpen ? 'dn' : 'r'} s={16} />{tf("Виконано: {n}", { n: doneT.length })}</button>}
        </div>}
        {doneOpen && <div className="tlist">{doneT.map(i => taskRow(i, 'dn'))}</div>}
      </section>
      <div className="td-tl">{planMode ? timeline : nextList}</div>
    </div>
  </div>;
}
const pad2 = n => String(n % 24 === 0 && n > 0 ? 24 : n).padStart(2, '0');

// ===== Швидке додавання: текст + Enter, живі чипи, тост «Додано на … · Скасувати» =====
export function QuickAdd(p) {
  const { items, setItems, folders, today, setToast, onFull, markNew } = p;
  // «Сьогодні» → сьогодні; «План · День» → обраний день; «Усі» (defDate '') → без дати (подія — сьогодні)
  const defDate = p.defDate === undefined ? today : p.defDate;
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState(null);
  const [ov, setOv] = useState({}); // зміни з чипів: kind, noDate, area, folder, noPri
  const [err, setErr] = useState(false);
  const [focus, setFocus] = useState(false);
  const inp = useRef(null);
  useEffect(() => {
    const tm = setTimeout(() => setParsed(text.trim() ? localParse(text, new Date(), { folders }) : null), 150);
    return () => clearTimeout(tm);
  }, [text, folders]);
  const hintN = (() => { try { return Number(localStorage.getItem('helper-qhint') || 0); } catch (e) { return 9; } })();
  const showHint = focus && !text && hintN < 3;
  useEffect(() => { if (showHint) { try { localStorage.setItem('helper-qhint', String(hintN + 1)); } catch (e) {} } }, [showHint]);

  // підсумковий запис з урахуванням змін на чипах
  const buildRec = a => {
    if (!a) return null;
    const ev = (ov.kind || (a.type === 'add_event' ? 'event' : 'task')) === 'event';
    const time = a.time || '';
    let date = a.type === 'add_event' ? a.date : a.due;
    if (!date && !ov.noDate) date = defDate; // за замовчуванням — дата екрана (чип можна прибрати)
    if (ov.noDate && !ev) date = '';
    if (ev && !date) date = defDate || today;
    return { ev, t: a.t, area: ov.area || a.area, h: a.h || 1, hSet: a.hSet, date, time: ev ? (time || '09:00') : time, repeat: a.repeat || 'none', pri: ov.noPri ? 1 : a.pri || 1, folder: ov.folder !== undefined ? ov.folder : a.folder, folderAmb: ov.folder !== undefined ? null : a.folderAmb, folderMiss: ov.folder !== undefined ? '' : a.folderMiss, areaSet: a.areaSet };
  };
  const rec = buildRec(parsed);
  // A12: «Розпізнано: …» — один live-рядок через 600 мс після паузи введення, лише якщо розбір змінився
  const said = useRef('');
  const recTxt = rec ? [rec.ev ? tr("Подія") : tr("Задача"), rec.date ? (rec.ev ? fmtDate(rec.date) : tf("до {date}", { date: fmtDate(rec.date) })) : '', rec.time || '', rec.hSet ? fmtDur(rec.h * 60) : tr("≈1 год"), tr(AREA[normA(rec.area)]), rec.pri === 2 ? tr("Важливо") : ''].filter(Boolean).join(', ') : '';
  useEffect(() => {
    if (!recTxt || recTxt === said.current) return;
    const tm = setTimeout(() => { said.current = recTxt; announce(tf("Розпізнано: {what}", { what: recTxt })); }, 600);
    return () => clearTimeout(tm);
  }, [recTxt]);
  const reset = () => { setText(''); setParsed(null); setOv({}); setErr(false); };
  const submit = () => {
    // розбір ще раз (без затримки debounce), щоб Enter одразу після друку брав увесь текст
    const x = buildRec(text.trim() ? localParse(text, new Date(), { folders }) : null);
    if (!x) { setErr(true); if (inp.current) inp.current.focus(); return; }
    const id = Date.now();
    const folder = x.folder === '' || x.folder == null ? '' : Number(x.folder);
    const area = folder !== '' && !ov.area && !x.areaSet ? 'study' : x.area; // задача з папкою предмета — учбова
    const it = x.ev
      ? { id, kind: 'event', t: x.t, area, h: x.h, due: x.date || defDate || today, time: x.time || '09:00', pri: 1, note: '', repeat: x.repeat, until: '', folder, done: false }
      : { id, kind: 'task', t: x.t, area, h: x.h, due: x.date || '', time: x.time || '', pri: x.pri === 2 ? 2 : 1, note: '', repeat: x.repeat, until: '', folder, done: false };
    if (it.repeat !== 'none' && !it.due) it.due = today;
    setItems([...items, it]);
    if (markNew) markNew(id);
    const msg = !it.due ? tr("Додано без дати") : x.ev || it.time ? tf("Додано на {date} о {time}", { date: it.due === today ? tr("сьогодні") : fmtDate(it.due), time: it.time }) : tf("Додано на {date}", { date: it.due === today ? tr("сьогодні") : fmtDate(it.due) });
    setToast({ text: msg, undo: () => setItems(its => its.filter(i => i.id !== id)) });
    reset();
    if (p.onAdded) { p.onAdded(it); return; } // лист «Нова задача» (iPad) закривається після додавання
    if (inp.current) inp.current.focus();
  };
  const chip = (k, body, opt = {}) => <span key={k} className={'qchip' + (opt.wn ? ' wn' : '')}>{body}{opt.x && <button className="qchip-x" aria-label={tf("Прибрати: {name}", { name: opt.name })} onClick={opt.x}><I n="x" s={14} /></button>}</span>;
  const chips = rec && [
    <button key="k" className="qchip" onClick={() => setOv({ ...ov, kind: rec.ev ? 'task' : 'event' })} aria-label={tf("{label}: {value}. Змінити", { label: tr("Тип"), value: rec.ev ? tr("Подія") : tr("Задача") })}><span className="qk">{tr("Тип")}</span>{rec.ev ? tr("Подія") : tr("Задача")}<I n="dn" s={14} /></button>,
    rec.date ? chip('d', <><I n="cal" s={14} />{rec.ev ? fmtDate(rec.date) : tf("до {date}", { date: rec.date === today ? tr("сьогодні") : fmtDate(rec.date) })}</>, rec.ev ? {} : { x: () => setOv({ ...ov, noDate: true }), name: tr("Дата") }) : null,
    rec.time ? chip('t', <><I n="clock" s={14} />{rec.ev ? tf("о {time}", { time: rec.time }) : tf("@deadline:до {time}", { time: rec.time })}</>) : null,
    chip('h', <><I n="clock" s={14} />{rec.hSet ? fmtDur(rec.h * 60) : tr("≈1 год")}</>),
    <label key="a" className="qchip sel"><Dot a={rec.area} /><span className="vh">{tr("Сфера")}</span>
      <select value={rec.area} onChange={e => setOv({ ...ov, area: e.target.value })} aria-label={tr("Сфера")}>{AREAS.map(a => <option key={a} value={a}>{tr(AREA[a])}</option>)}</select><I n="dn" s={14} /></label>,
    (rec.folder !== '' && rec.folder != null) ? chip('f', <><I n="mat" s={14} />{String((folders.find(f => f.id === rec.folder) || {}).name || '').slice(0, 14)}</>, { x: () => setOv({ ...ov, folder: '' }), name: tr("Папка") })
      : rec.folderAmb || rec.folderMiss ? <label key="f" className={'qchip sel' + (rec.folderMiss ? ' wn' : '')}><I n="mat" s={14} />
        <select value="" onChange={e => setOv({ ...ov, folder: e.target.value === '' ? '' : Number(e.target.value) })} aria-label={tr("Папка")}>
          <option value="">{rec.folderMiss ? tr("Папку не знайдено") : tr("Оберіть папку")}</option>
          {(rec.folderAmb ? folders.filter(f => rec.folderAmb.includes(f.id)) : folders).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select><I n="dn" s={14} /></label> : null,
    rec.repeat !== 'none' ? chip('r', <><I n="rep" s={14} />{tr(REPS[rec.repeat])}</>) : null,
    rec.pri === 2 ? chip('p', <>! {tr("Важливо")}</>, { x: () => setOv({ ...ov, noPri: true }), name: tr("Важливо") }) : null
  ].filter(Boolean);
  const has = !!text.trim();
  return <div className="qa2">
    <div className={'qa2-f' + (focus ? ' focus' : '') + (err ? ' err' : '')}>
      <label className="vh" htmlFor={p.inputId || 'qa-today'}>{tr("Додати задачу або подію")}</label>
      <input id={p.inputId || 'qa-today'} ref={inp} autoFocus={!!p.autoFocus} value={text} placeholder={tr("Додати задачу або подію")} autoComplete="off" enterKeyHint="done"
        aria-invalid={err || undefined} aria-describedby={err ? 'qa-err' : showHint ? 'qa-hint' : undefined}
        onChange={e => { setText(e.target.value); setErr(false); if (!e.target.value.trim()) setOv({}); }}
        onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } else if (e.key === 'Escape' && text) { e.preventDefault(); e.stopPropagation(); reset(); } }} />
      <button className={'tbtn' + (has ? ' pri' : '')} disabled={!has} onClick={submit}>{tr("Додати")}</button>
    </div>
    {err && <p className="qa2-err" id="qa-err" role="alert">{tr("Напишіть, що саме зробити")}</p>}
    {showHint && <p className="qa2-hint" id="qa-hint">{tr("Пишіть як є: «реферат до пт 2 год». #сфера · @папка · ! — важливо")}</p>}
    {has && chips && chips.length > 0 && <div className="qa2-chips" aria-label={tr("Розібрано")} role="group">{chips}
      <button className="tlink qa2-more" onClick={() => { const r = rec; reset(); onFull(r); }}>{tr("Більше полів")}</button></div>}
  </div>;
}
