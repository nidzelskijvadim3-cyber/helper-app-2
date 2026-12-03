'use client';
// План · Тиждень і План · Місяць («Папір», main-screens-structure §3.3–3.4, ui/redesign/paper/mockups-week-*, mockups-month-*).
// Дані — items + makePlan (блоки з часом, load). Минулі дні не мають плану: лише події й задачі, без пропозицій.
import { useRef, useState } from 'react';
import { t as tr, tf, tfp, loc, getLang } from './i18n';
import { occurs, isEv, isRep, isExam, ymd, toMin, hhmm, examHasWord } from './plan';
import { fmtDur, SrcMark, lanes } from './today';

const AREA = { study: 'Навчання', work: 'Робота', personal: 'Особисте', health: 'Здоров’я', home: 'Побут' };
const normA = a => (AREA[a] ? a : 'personal');
const isTime = s => /^\d{2}:\d{2}$/.test(s || '');
export const addD = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
export const weekStart = s => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return ymd(d); };
const cap1 = x => x.charAt(0).toUpperCase() + x.slice(1);
const wdShort = d => new Date(d + 'T00:00:00').toLocaleDateString(loc(), { weekday: 'short' }).replace('.', '');
const P = {
  alert: <><path d="M10.3 4.3 2.6 17.6A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-2.9L13.7 4.3a2 2 0 0 0-3.4 0z" /><path d="M12 9.5v4.5" /><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none" /></>,
  flag: <path d="M5.5 21V4M5.5 4.5h11l-2.2 4 2.2 4h-11" />,
  r: <path d="M9 5.5l6.5 6.5L9 18.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
};
const I = ({ n, s = 16 }) => <svg className="ti" viewBox="0 0 24 24" width={s} height={s} aria-hidden="true">{P[n]}</svg>;
const Dot = ({ a }) => <span className={'tdot c-' + normA(a)} aria-hidden="true" />;
const LOADN = { off: 0, empty: 0, light: 1, ok: 2, full: 3, over: 4 };
export const LOADL = { off: '@load:Вихідний', empty: 'Нічого не заплановано', light: 'Легкий день', ok: 'Звичайний день', full: 'Заповнений день', over: 'Бракує часу' };
// індикатор завантаження: 4 сегменти + текст для скрінрідера (значення не лише кольором)
export const LoadBar = ({ load }) => load ? <span className={'ldb' + (load === 'over' ? ' over' : '')} role="img" aria-label={tr(LOADL[load])}>{[0, 1, 2, 3].map(k => <i key={k} className={k < LOADN[load] ? 'f' : ''} />)}</span> : null;

// записи дня: події з часом, блоки плану (лише сьогодні й далі), «без часу»
export function dayData(d, items, plan, today) {
  const pd = plan.days.find(x => x.date === d) || null;
  const evs = items.filter(i => isEv(i) && occurs(i, d));
  const timed = evs.filter(e => isTime(e.time)).map(e => { const s = toMin(e.time); return { kind: isExam(e) ? 'exam' : 'event', id: e.id, t: e.t, area: e.area, src: e.src, cxl: !!e.cancelled, note: (e.note || '').split('\n')[0].slice(0, 30), s, e: Math.min(1440, s + Math.round((Number(e.h) > 0 ? Number(e.h) : isExam(e) ? 2 : 1) * 60)) }; });
  const blocks = pd ? pd.blocks.map(b => ({ ...b, kind: b.fixed ? 'task' : 'sug' })) : [];
  // задачі з часом у минулі дні (плану немає)
  const pastTimed = pd ? [] : items.filter(i => !isEv(i) && isTime(i.time) && (isRep(i) ? occurs(i, d) : i.due === d)).map(i => { const s = toMin(i.time); return { kind: 'task', id: i.id, t: i.t, area: i.area, s, e: s + Math.round((Number(i.h) || 1) * 60) }; });
  const all = [...timed, ...blocks, ...pastTimed].sort((a, b) => a.s - b.s || b.e - a.e);
  const blockIds = new Set(blocks.map(b => b.id));
  const untimed = [
    ...evs.filter(e => !isTime(e.time)).map(e => ({ k: isExam(e) ? 'exam' : 'ev', id: e.id, t: e.t, area: e.area })),
    ...items.filter(i => !isEv(i) && !isTime(i.time) && !blockIds.has(i.id) && (isRep(i) ? occurs(i, d) && !(i.doneDates || []).includes(d) : i.due === d && !i.done)).map(i => ({ k: i.area === 'study' ? 'dl' : 'life', id: i.id, t: i.t, area: i.area }))
  ];
  const nTasks = new Set([...blocks.map(b => b.id), ...untimed.filter(u => u.k === 'dl' || u.k === 'life').map(u => u.id)]).size;
  const late = plan.late.filter(l => l.reason !== 'overdue' && l.due === d);
  return { d, pd, all, timed, untimed, nTasks, late, load: pd ? pd.load : null, past: d < today };
}
const summary = (dd, compact) => [dd.timed.filter(e => !e.cxl).length ? tfp(dd.timed.filter(e => !e.cxl).length, ["{n} подія", "{n} події", "{n} подій"]) : '', dd.nTasks ? tfp(dd.nTasks, ["{n} задача", "{n} задачі", "{n} задач"]) : '', !compact && dd.pd && dd.pd.freeMin ? tf("вільно {dur}", { dur: fmtDur(dd.pd.freeMin) }) : ''].filter(Boolean).join(' · ');

// ===== Тиждень =====
export function WeekView({ items, plan, cfg, now, sel, grid, narrow, onDay, onEdit, onAddPairs }) {
  const today = ymd(now), nowMin = now.getHours() * 60 + now.getMinutes();
  const ws = weekStart(sel);
  const days = Array.from({ length: 7 }, (_, k) => dayData(addD(ws, k), items, plan, today));
  const empty = days.every(x => !x.all.length && !x.untimed.length);
  const scRef = useRef(null), secRef = useRef({});
  // телефон: список з сьогодні (поточний тиждень) — минулі дні відкриваються тапом у смузі днів
  const [from, setFrom] = useState(null);
  const from0 = from && from >= ws && from <= addD(ws, 6) ? from : today >= ws && today <= addD(ws, 6) ? today : ws;
  const h0 = Math.max(0, Math.min(...days.map(x => toMin(cfg.dayWin[new Date(x.d + 'T00:00:00').getDay()].s) / 60), ...days.flatMap(x => x.all.map(b => b.s / 60))) | 0);
  const h1 = Math.min(24, Math.ceil(Math.max(...days.map(x => toMin(cfg.dayWin[new Date(x.d + 'T00:00:00').getDay()].e) / 60), ...days.flatMap(x => x.all.map(b => b.e / 60)))));
  const HH = 46;
  const y = m => ((m - h0 * 60) / 60) * HH;
  const label = x => cap1(new Date(x.d + 'T00:00:00').toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long' }));
  // V-01: у вузькій колонці паралельні події не ділять ширину нижче ~64 px — видно першу, решта «+N» (повні назви в aria-label)
  // колонка дня ~120–165 px: паралельні події не ділять її — видно першу, решта «+N» (V-01, рішення Design Mentor)
  const maxLanes = 1; void narrow;
  const blk = (x, b, hidden = []) => {
    const past = x.d < today || (x.d === today && b.e <= nowMin), cur = x.d === today && b.s <= nowMin && nowMin < b.e;
    const it = items.find(i => i.id === b.id), sug = b.kind === 'sug', ht = Math.max(20, y(b.e) - y(b.s) - 2);
    const cls = 'wblk tblk c-' + normA(b.area) + (sug ? ' sug' : '') + (b.kind === 'exam' ? ' exam' : '') + (past && !sug ? ' past' : '') + (past && sug ? ' sug-p' : '') + (cur && !sug && !b.cxl ? ' is-cur' : '') + (ht < 34 ? ' row1' : ht < 60 ? ' mid' : '') + (b.cxl ? ' cxl' : '') + (hidden.length ? ' has-more' : '');
    const nm = b => (b.kind === 'exam' && !examHasWord(b.t) ? tr("Іспит") + ': ' : '') + b.t + ', ' + hhmm(b.s) + '–' + hhmm(b.e);
    const aria = nm(b) + (b.part ? ' (' + b.part + ')' : '') + (sug ? ', ' + tr("запропоновано") : '') + (b.cxl ? ', ' + tr("скасовано") : '') + (b.src === 'ical' ? ', ' + tr("з розкладу") : '') + (hidden.length ? '. ' + tf("Ще в цей час: {list}", { list: hidden.map(nm).join('; ') }) : '');
    // V-04: < 34 px — один рядок «назва · час»; 34–70 — назва + час; ≥ 70 — ще й «запропоновано»
    return <button key={b.kind + b.id + b.s} className={cls} style={{ top: y(b.s) + 1, height: ht, left: 'calc(' + (b.col / b.n * 100) + '% + 3px)', width: 'calc(' + (100 / b.n) + '% - 6px)' }}
      onClick={() => it && onEdit(it)} aria-label={aria}>
      <span className="tblk-n">{b.kind === 'exam' && <span className="dia" aria-hidden="true" />}{b.t}{ht >= 34 && b.part ? ' (' + b.part + ')' : ''}{b.src === 'ical' && <SrcMark />}</span>
      <span className="tblk-s num">{ht >= 34 && sug ? hhmm(b.s) + '–' + hhmm(b.e) : hhmm(b.s)}{sug && ht >= 70 && <> · <em>{tr("запропоновано")}</em></>}</span>
      {hidden.length > 0 && <span className="wblk-more num" aria-hidden="true">+{hidden.length}</span>}
    </button>;
  };
  // розкладка колонки: скасовані — під активними на всю ширину (V-02), активні — колонками, зайве — у «+N»
  const colBlocks = x => {
    const act = lanes(x.all.filter(b => !b.cxl));
    const vis = act.filter(b => b.col < maxLanes).map(b => ({ ...b, n: Math.min(b.n, maxLanes) }));
    const hid = act.filter(b => b.col >= maxLanes);
    return [...x.all.filter(b => b.cxl).map(b => blk(x, { ...b, col: 0, n: 1 })), ...vis.map(b => blk(x, b, b.col === maxLanes - 1 ? hid.filter(o => o.s < b.e && o.e > b.s) : []))];
  };
  if (grid) return <div className="wk2" role="group" aria-label={tr("Тиждень")}>
    {empty && <div className="wk2-empty"><p>{tr("Додайте пари — один раз на семестр")}</p><button className="tbtn" onClick={onAddPairs}>{tr("Додати пари")}</button></div>}
    <div className="wk2-hd">
      <span />
      {days.map(x => { const td = x.d === today, wdN = new Date(x.d + 'T00:00:00').getDay(); return <button key={x.d} className={'wk2-ch' + (td ? ' td' : '') + (x.past ? ' past' : '')} onClick={() => onDay(x.d)}
        aria-label={label(x) + (td ? ', ' + tr("сьогодні") : '') + (summary(x, true) ? ': ' + summary(x, true) : '') + (x.load ? ', ' + tr(LOADL[x.load]) : '')}>
        <span className="tlbl">{wdShort(x.d)}{td ? ' · ' + tr("сьогодні") : ''}</span>
        <span className="wk2-n num"><span className="wk2-dn">{+x.d.slice(8)}</span></span>
        {x.load === 'over' && <span className="wk2-flag" aria-hidden="true"><I n="alert" s={14} />{tr("Бракує часу")}</span>}
        <LoadBar load={x.load} />
        <span className={'wk2-s' + (x.load === 'off' && cfg.studyMax[wdN] === 0 ? ' off' : '')}>{x.load === 'off' && cfg.studyMax[wdN] === 0 ? tr("@load:Вихідний") : summary(x, true) || tr("Вільний день")}</span>
      </button>; })}
    </div>
    <div className="wk2-nt">
      <span className="tlbl">{tr("Без часу")}</span>
      {days.map(x => <div key={x.d} className="wk2-ntc">{x.untimed.slice(0, x.untimed.length > 2 ? 1 : 2).map(u => { const it = items.find(i => i.id === u.id); return <button key={u.k + u.id} className="term" onClick={() => it && onEdit(it)}>
        {u.k === 'exam' ? <span className="dia" role="img" aria-label={tr("іспит")} /> : u.k === 'dl' ? <I n="flag" s={14} /> : <Dot a={u.area} />}<span>{u.t}</span></button>; })}
        {x.untimed.length > 2 && <button className="term more" onClick={() => onDay(x.d)} aria-label={tf("ще {n}", { n: x.untimed.length - 1 }) + ': ' + x.untimed.slice(1).map(u => u.t).join(', ')}>{tf("+{n}", { n: x.untimed.length - 1 })}</button>}</div>)}
    </div>
    <div className="wk2-sc" ref={scRef}>
      <div className="wk2-g" style={{ height: (h1 - h0) * HH + 8 }}>
        <div className="wk2-ax">{Array.from({ length: h1 - h0 + 1 }, (_, k) => <span key={k} className="tl2-h num" style={{ top: k * HH }} aria-hidden="true">{String(h0 + k).padStart(2, '0')}:00</span>)}</div>
        {Array.from({ length: h1 - h0 + 1 }, (_, k) => <div key={k} className="wk2-r" style={{ top: k * HH }} />)}
        {days.map(x => <div key={x.d} className={'wk2-col' + (x.load === 'off' ? ' off' : '')}>
          {colBlocks(x)}
          {x.d === today && nowMin >= h0 * 60 && nowMin <= h1 * 60 && <div className="wk2-now" style={{ top: y(nowMin) - 1 }} aria-hidden="true" />}
        </div>)}
      </div>
    </div>
  </div>;
  // телефон / вузька область: смуга днів + список по днях
  return <div className="wkl">
    <div className="wkl-strip" role="group" aria-label={tr("Дні тижня")}>{days.map(x => <button key={x.d} className={'wkl-d' + (x.d === sel ? ' on' : '') + (x.d === today ? ' td' : '')} aria-pressed={x.d === sel}
      onClick={() => { if (x.d < from0) setFrom(x.d); setTimeout(() => { const el = secRef.current[x.d]; if (el) el.scrollIntoView({ block: 'start' }); }, 30); onDay(x.d, true); }} aria-label={label(x) + (x.load ? ', ' + tr(LOADL[x.load]) : '')}>
      <span className="wkl-w">{wdShort(x.d)}</span><b className="num">{+x.d.slice(8)}</b>{x.load === 'over' ? <I n="alert" s={12} /> : <i className={'wkl-dot' + (x.all.length || x.untimed.length ? '' : ' no')} />}</button>)}</div>
    {empty && <div className="wk2-empty"><p>{tr("Додайте пари — один раз на семестр")}</p><button className="tbtn" onClick={onAddPairs}>{tr("Додати пари")}</button></div>}
    {days.filter(x => x.d >= from0).map(x => <section key={x.d} className="wkl-sec" ref={el => { secRef.current[x.d] = el; }} aria-labelledby={'wkl-' + x.d}>
      <h2 className="wkl-h" id={'wkl-' + x.d}><button className="wkl-hb" onClick={() => onDay(x.d)}>{label(x)}{x.d === today ? ' · ' + tr("сьогодні") : ''}</button></h2>
      {!x.all.length && !x.untimed.length ? <p className="cap">{tr("Вільний день")}</p> : <>
        <p className="cap num">{summary(x)}{x.late.length > 0 && <span className="wkl-late"> · <I n="alert" s={14} />{tf("бракує {dur}", { dur: fmtDur(x.late.reduce((a, l) => a + l.leftMin, 0)) })}</span>}</p>
        {x.all.map(b => { const it = items.find(i => i.id === b.id), cur = x.d === today && b.s <= nowMin && nowMin < b.e, past = x.d < today || (x.d === today && b.e <= nowMin);
          return <button key={b.kind + b.id + b.s} className={'wkl-r' + (cur && !b.cxl ? ' is-cur' : '') + (past ? ' past' : '') + (b.cxl ? ' cxl' : '')} onClick={() => it && onEdit(it)}>
            <b className="num">{hhmm(b.s)}</b><i className={'wkl-bar c-' + normA(b.area) + (b.kind === 'sug' ? ' sug' : '')} aria-hidden="true" />
            <span className="wkl-b"><span className="wkl-n">{b.kind === 'exam' && !examHasWord(b.t) ? tr("Іспит") + ': ' : ''}{b.t}{b.part ? ' (' + b.part + ')' : ''}{b.src === 'ical' && <SrcMark />}</span>
              <span className="wkl-m">{b.cxl ? tr("скасовано") + ' · ' : ''}{b.kind === 'sug' ? <><em>{tr("запропоновано")}</em> · {fmtDur(b.e - b.s)}</> : b.note || ''}{cur ? <> · <em className="is-now">{tr("зараз")}</em></> : null}</span></span></button>; })}
        {x.untimed.length > 0 && <p className="wkl-nt"><span className="tlbl">{tr("Без часу")}</span> {x.untimed.map(u => u.t).join(' · ')}</p>}
      </>}
    </section>)}
  </div>;
}

// ===== Місяць =====
export function MonthView({ items, plan, now, cm, sel, setSel, onDay, onEdit, onAdd, side, setItems, setToast }) {
  const today = ymd(now);
  const cy = Math.floor(cm / 12), cmo = cm % 12;
  const first = ymd(new Date(cy, cmo, 1)), start = weekStart(first);
  const last = new Date(cy, cmo + 1, 0).getDate();
  const nWeeks = Math.ceil((((new Date(cy, cmo, 1).getDay() + 6) % 7) + last) / 7);
  const cells = Array.from({ length: nWeeks * 7 }, (_, k) => addD(start, k));
  const inM = d => +d.slice(5, 7) === cmo + 1;
  const cell = d => {
    const dd = dayData(d, items, plan, today);
    const dl = items.filter(i => !isEv(i) && !isRep(i) && i.due === d && !i.done);
    const ex = items.filter(i => isExam(i) && i.due === d);
    const dots = dl.slice(0, 3), more = dl.length - dots.length;
    const pd = dd.pd, pct = pd && pd.limitMin ? Math.min(100, Math.round(pd.studyMin / pd.limitMin * 100)) : 0;
    const aria = [cap1(new Date(d + 'T00:00:00').toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long' })),
      dl.length ? tfp(dl.length, ["{n} термін", "{n} терміни", "{n} термінів"]) : '', ex.length ? tr("іспит") + ': ' + ex.map(e => e.t).join(', ') : '', dd.load && dd.load !== 'over' && dd.load !== 'empty' ? tr(LOADL[dd.load]) : '', dd.load === 'over' ? tr("бракує часу") : '', d === today ? tr("сьогодні") : ''].filter(Boolean).join(', ');
    return <button key={d} className={'mc2' + (inM(d) ? '' : ' out') + (d === today ? ' td' : '') + (d === sel ? ' sel' : '')} aria-pressed={d === sel} aria-label={aria}
      onClick={() => setSel(d)} onDoubleClick={() => onDay(d)}>
      <span className="mc2-d num">{+d.slice(8)}</span>
      {dots.length > 0 && <span className="mc2-dots" aria-hidden="true">{dots.map(t => <Dot key={t.id} a={t.area} />)}{more > 0 && <span className="num">+{more}</span>}</span>}
      {ex.length > 0 && <span className="mc2-ex" aria-hidden="true"><span className="dia" /><span className="mc2-ext">{ex[0].t.split(/[\s:(]/)[0].slice(0, 10)}</span></span>}
      {dd.load === 'over' && <span className="mc2-ov" aria-hidden="true"><I n="alert" s={14} /></span>}
      {pd && pd.off && inM(d) && <span className="mc2-off" aria-hidden="true">{tr("@load:Вихідний").toLowerCase()}</span>}
      {pd && !pd.off && pd.limitMin > 0 && inM(d) && <span className={'mc2-lb' + (dd.load === 'over' ? ' over' : '')} aria-hidden="true"><i style={{ width: pct + '%' }} /></span>}
    </button>;
  };
  const dd = dayData(sel, items, plan, today);
  const dl = items.filter(i => !isEv(i) && !isRep(i) && i.due === sel);
  const evs = dd.timed.sort((a, b) => a.s - b.s);
  const exU = dd.untimed.filter(u => u.k === 'exam');
  const moveWeek = l => { const it = items.find(i => i.id === l.id); if (!it) return; const prev = items, nd = addD(l.due < today ? today : l.due, 7); setItems(items.map(i => (i.id === l.id ? { ...i, due: nd } : i))); setToast({ text: tf("Перенесено на {date}", { date: nd.slice(8) + '.' + nd.slice(5, 7) }), undo: () => setItems(prev) }); };
  const panel = <section className="mpan card" aria-labelledby="mpan-t">
    <p className="tlbl">{tr("Обраний день")}</p>
    <h2 className="disp t3" id="mpan-t">{cap1(new Date(sel + 'T00:00:00').toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long' }))}</h2>
    <p className="cap num">{summary(dd) || tr("Вільний день")}</p>
    {dd.late.map(l => <div className="alarm" key={'l' + l.id}><span className="alarm-i"><I n="alert" s={20} /></span><div className="alarm-t"><div className="alarm-w">{tr("Бракує часу")}</div><div className="alarm-d num">{tf("{name}: бракує ≈{dur} до терміну", { name: l.t, dur: fmtDur(l.leftMin) })}</div></div>
      <div className="alarm-a"><button className="tbtn" onClick={() => moveWeek(l)} aria-label={tr("Перенести на тиждень") + ': ' + l.t}>{tr("На тиждень")}</button></div></div>)}
    {(dl.length > 0 || exU.length > 0) && <><h3 className="tlbl mpan-h">{tr("Терміни")}</h3>
      {exU.map(u => { const it = items.find(i => i.id === u.id); return <button key={'x' + u.id} className="mpan-r" onClick={() => it && onEdit(it)}><span className="dia" role="img" aria-label={tr("іспит")} /><span className="mpan-b"><span>{u.t}</span></span></button>; })}
      {dl.map(i => <button key={i.id} className={'mpan-r' + (i.done ? ' done' : '')} onClick={() => onEdit(i)}><I n="flag" s={16} /><span className="mpan-b"><span>{i.t}{i.done && <span className="vh">, {tr("виконано")}</span>}</span><span className="cap"><Dot a={i.area} /> {tr(AREA[normA(i.area)])}{Number(i.h) > 0 ? ' · ' + fmtDur(Number(i.h) * 60) : ''}</span></span></button>)}</>}
    {evs.length > 0 && <><h3 className="tlbl mpan-h">{tr("Події")}</h3>
      {evs.map(e => { const it = items.find(i => i.id === e.id); return <button key={'e' + e.id} className={'mpan-e' + (e.cxl ? ' cxl' : '')} onClick={() => it && onEdit(it)}><b className="num">{hhmm(e.s)}</b><i className={'wkl-bar c-' + normA(e.area)} aria-hidden="true" />{e.cxl && <em className="cxl-w">{tr("скасовано")}</em>}<span>{e.kind === 'exam' && !examHasWord(e.t) ? tr("Іспит") + ': ' : ''}{e.t}{e.e - e.s >= 180 ? ' · ' + tf("до {time}", { time: hhmm(e.e) }) : ''}</span></button>; })}</>}
    {!dl.length && !evs.length && !exU.length && <p className="cap">{tr("На цей день нічого немає")}</p>}
    <div className="mpan-a"><button className="tbtn pri" onClick={() => onAdd(sel)}><I n="plus" s={18} />{tr("Задача на цей день")}</button><button className="tbtn" onClick={() => onDay(sel)}>{tr("Відкрити день")}<I n="r" s={16} /></button></div>
  </section>;
  const wds = Array.from({ length: 7 }, (_, k) => wdShort(addD(start, k)));
  return <div className={'mo2' + (side ? ' side' : '')}>
    <div className="mo2-l">
      <div className="mo2-wd" aria-hidden="true">{wds.map(w => <span key={w} className="tlbl">{w}</span>)}</div>
      <div className="mo2-g" role="group" aria-label={cap1(new Date(cy, cmo, 1).toLocaleDateString(loc(), { month: 'long', year: 'numeric' }))}>{cells.map(cell)}</div>
      <p className="mo2-lg cap" aria-hidden="true"><span><Dot a="study" /> {tr("термін · навчання")}</span><span><Dot a="home" /> {tr("термін · інше")}</span><span><span className="dia" /> {tr("іспит")}</span><span><I n="alert" s={14} /> {tr("бракує часу")}</span><span><i className="lg-bar" /> {tr("завантаження")}</span></p>
    </div>
    {panel}
  </div>;
}
void getLang;
