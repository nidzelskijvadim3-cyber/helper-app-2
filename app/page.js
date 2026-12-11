'use client';
import { useState, useEffect, useMemo, useRef, Fragment } from 'react';
import { createPortal } from 'react-dom';
import Materials, { bridge, listDocs, putDoc, delDoc, newDoc, shrink, reparentDocs, docMaterial, materialOf, TEXT_PAGES, PALETTE_C, SOLID, colorKey } from './docs';
import { FolderGlyph, FOLDER_COLORS, FICONS, LineIcon, isHex } from './folder-icons';
import { canMoveFolder, folderPath } from './lib';
import { syncNow, syncStatus, getSyncMeta, setSyncOn, syncCloud, getCloudMeta } from './sync';
import { getSupa, readStored } from './supa';
import { OWNER_KEY } from './auth-core';
import { nsKey, listAccounts, getActiveId, setActiveId, addAccount, activeAccount, deriveAccountId, validateCredentials } from './accounts';
import { t as tr, tf, tfp, loc, setLang, getLang, plural } from './i18n';
import Assistant, { migrateChats, AiPanel } from './assistant';
import { occurs, makePlan, isEv, isRep, isExam, openTasks, dayCount, normDay, migrateDay, examHasWord, examName } from './plan';
import Today, { fmtDur, QuickAdd } from './today';
import { WeekView, MonthView, weekStart, addD as addDay } from './planviews';
import { parseICS, expandICS, mergeICS } from './ics';
import { localParse } from './qparse';
import { PwaBar } from './pwa';
import { AuthGate, AccountCard, useAuth } from './auth';
import { isNetErr, syncStateOf } from './neterr';
import { readTextStream, partialReply, liveOf } from './aistream';
import { buildBackup, downloadBlob, backupName, inspectBackup, applyBackup, getBkMeta, setBkMeta } from './backup';
import { SC, SC_GROUPS, scFind, inField, composing, oneKeysOn, setOneKeys, keyLabel, announce } from './shortcuts';
import { normCard, needsNorm, preview as srsPreview, queue as srsQueue, nextUp, isLearned, resetCard, newCardFields, ivParts, NEW_PER_DAY } from './srs';

const DN = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const DNF = ['неділя', 'понеділок', 'вівторок', 'середа', 'четвер', 'п’ятниця', 'субота'];
const AREA = { study: 'Навчання', work: 'Робота', personal: 'Особисте', health: 'Здоров’я', home: 'Побут' };
const REP = { none: 'Не повторювати', daily: 'Щодня', weekdays: 'У будні', weekly: 'Щотижня' };
const REPS = { daily: 'щодня', weekdays: 'у будні', weekly: 'щотижня' };
// «Писати в потоці»: за скільки мс літера повністю тане (= тривалість анімації .ftx span) і скільки останніх символів малюємо
const FLOW_MS = 4500, FLOW_N = 160;
let flSeg; try { flSeg = new Intl.Segmenter(undefined, { granularity: 'grapheme' }); } catch (e) { flSeg = null; }
const flowGraphemes = str => flSeg ? [...flSeg.segment(str)].map(g => ({ i: g.index, s: g.segment })) : (() => { const r = []; let i = 0; for (const s of str) { r.push({ i, s }); i += s.length; } return r; })();
// одна літера потоку: затримку анімації рахуємо ОДИН раз при монтуванні — інакше під час друку вік літери враховувався б двічі
function FlCh({ t, c }) {
  const [d] = useState(() => t - Date.now());
  return d <= -FLOW_MS ? <span className="gone">{c}</span> : <span style={{ animationDelay: d + 'ms' }}>{c}</span>;
}
// кольори папок = токени стилю C (у даних hex, малюються CSS-змінні, див. docs.js PALETTE_C)
const ACCENTS = PALETTE_C.map(x => x[0]);
// accent і font зафіксовані (акцент і шрифт задаються в globals.css); поля лишаються в даних для сумісності із синхронізацією, але ігноруються.
// theme: 'auto' — як у системі (для нових користувачів; збережений вибір не змінюється)
const UI0 = { theme: 'auto', accent: '#0a84ff', font: 'sf', lang: 'uk', newPerDay: NEW_PER_DAY };
// 5 розділів («Папір», main-screens-structure §1): [ключ вкладки, підпис, іконка]. «Сьогодні» — окремо від «План · День».
// iPad: рейка з першими чотирма, «Помічник» унизу рейки відкриває панель; телефон: таб-бар з усіма п'ятьма. Налаштування — за аватаром.
const TABS = [['today', 'Сьогодні', 'today'], ['plan', 'План', 'plan'], ['folders', 'Матеріали', 'mat'], ['cards', 'Навчання', 'study'], ['ai', 'Помічник', 'ai']];
const VIEWS = [['day', 'День'], ['week', 'Тиждень'], ['month', 'Місяць'], ['all', 'Усі']];
const PV_KEY = 'helper-planview';
const ICONS = {
  plan: <><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" /><path d="M8 3v4M16 3v4M3.5 10h17M7.5 14h1.5M11.2 14h1.5M15 14h1.5M7.5 17.3h1.5M11.2 17.3h1.5" /></>,
  mat: <path d="M3.5 7.5a2 2 0 0 1 2-2h3.8l2.2 2.5h7a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />,
  study: <><rect x="2.5" y="7" width="14" height="14" rx="2.5" /><path d="M7 3h11.5A2.5 2.5 0 0 1 21 5.5V17" /></>,
  ai1: <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  chevL: <path d="M15 6l-6 6 6 6" />,
  chevR: <path d="M9 6l6 6-6 6" />,
  chevD: <path d="M6 9l6 6 6-6" />,
  today: <><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" /><path d="M8 3v4M16 3v4M3.5 10h17" /><circle cx="12" cy="15.2" r="1.7" fill="currentColor" stroke="none" /></>,
  cal: <><rect x="3" y="4" width="18" height="17" rx="3" /><path d="M3 9h18M8 2v4M16 2v4M8 13h.01M12 13h.01M16 13h.01M8 17h.01M12 17h.01" /></>,
  tasks: <><path d="M9 6h12M9 12h12M9 18h12" /><path d="M3.5 6l1 1 2-2M3.5 12l1 1 2-2M3.5 18l1 1 2-2" /></>,
  notes: <><path d="M6 3h9l4 4v14H6z" /><path d="M14 3v5h5M9 13h7M9 17h5" /></>,
  cards: <><rect x="3" y="7" width="14" height="12" rx="2" /><path d="M7 4h12a2 2 0 0 1 2 2v10" /></>,
  ai: <><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" /><path d="M19 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" /></>,
  folders: <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></>,
  send: <path d="M12 19V5M5 12l7-7 7 7" />,
  image: <><rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="9" cy="10" r="1.6" /><path d="M21 16l-5-5-8 8" /></>,
  eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  trash: <><path d="M5 7h14M10 7V4h4v3" /><path d="M7 7l1 13h8l1-13" /></>,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  flag: <><path d="M5 21V4" /><path d="M5 4h11l-2 4 2 4H5" /></>,
  set: <><circle cx="12" cy="12" r="3" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" /></>,
  sync: <><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" /><path d="M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16" /><path d="M20 20v-4h-4" /></>,
  data: <><ellipse cx="12" cy="6" rx="8" ry="3" /><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></>,
  kbd: <><rect x="2.5" y="6" width="19" height="12" rx="2" /><path d="M6 10h.01M9 10h.01M12 10h.01M15 10h.01M18 10h.01M8 14h8" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M17 6l3 3M15 8l2 2" /></>
};
// чекбокс задачі: видимий квадрат 22px, зона натискання — label 44×44 (WCAG 2.5.8, HIG 44 pt)
const Ck = ({ checked, onChange, label }) => <label className="ck"><input type="checkbox" checked={!!checked} onChange={onChange} aria-label={label} /></label>;
const Icon = ({ n, s = 24 }) => <svg viewBox="0 0 24 24" width={s} height={s} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[n]}</svg>;

const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const r1 = x => Math.round(x * 10) / 10;
const hm = m => pad(Math.floor(m / 60) % 24) + ':' + pad(Math.round(m % 60));
const dm = s => s.slice(8) + '.' + s.slice(5, 7);
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const isTime = s => /^\d{2}:\d{2}$/.test(s || '');
const toMin = t => +t.slice(0, 2) * 60 + +t.slice(3, 5);
// Іспит зберігається як подія з прапорцем exam:true (kind лишається 'event'): старі версії застосунку показують його
// як звичайну подію в цей день, а не планують як задачу (невідомий kind вони вважали б задачею і виділяли б на нього години).
const daysTo = (d, today) => Math.round((new Date(d + 'T00:00:00') - new Date(today + 'T00:00:00')) / 864e5);
const normArea = v => (tr(AREA[v]) ? v : 'personal');
const normRep = v => (REP[v] ? v : 'none');
// until — останній день повтору (необов'язково, YYYY-MM-DD); у старих записах поля немає = повтор без кінця
const EMPTY = { kind: 'task', t: '', area: 'study', h: '', due: '', time: '', pri: 1, note: '', repeat: 'none', until: '', folder: '' };
const normUntil = (v, rep, due) => (rep && rep !== 'none' && isDate(v) && (!due || v >= due) ? v : '');

// occurs / makePlan / лічильники — у plan.js (події віднімаються від ємності дня, повтор «до дати»)

function layoutDay(blocks, evs, startMin) {
  const E = evs.map(e => { const s = toMin(e.time || '09:00'); return { kind: 'event', id: e.id, t: e.t, area: e.area, rep: isRep(e), s, e: s + Math.round((e.h || 1) * 60) }; });
  const out = [...E];
  let cur = startMin;
  for (const b of blocks) {
    const d = Math.max(15, Math.round(b.h * 60));
    let s = cur, moved = true;
    while (moved) { moved = false; for (const e of E) if (s < e.e && s + d > e.s) { s = e.e; moved = true; } }
    out.push({ ...b, kind: 'task', s, e: s + d });
    cur = s + d;
  }
  return out.sort((a, b) => a.s - b.s);
}

function applyActions(acts, st) {
  let items = [...st.items], cap = [...st.cap], start = st.start, day = normDay(st.day), cards = [...st.cards], notes = [...(st.notes || [])], folders = [...(st.folders || [])], docOps = [], n = 0, k = 0;
  const nid = () => Date.now() + (k++);
  const today = ymd(new Date());
  const resolveF = v => {
    if (v === '' || v == null) return '';
    if (Number.isFinite(Number(v)) && folders.some(f => f.id === Number(v))) return Number(v);
    const f = folders.find(x => x.name.toLowerCase() === String(v).toLowerCase()); return f ? f.id : '';
  };
  for (const a of acts) {
    if (!a || typeof a !== 'object') continue;
    const aid = Number(a.id);
    if (a.type === 'add_task' && a.t) {
      const rep = normRep(a.repeat), due = isDate(a.due) ? a.due : (rep !== 'none' ? today : '');
      items.push({ id: nid(), kind: 'task', t: String(a.t), area: normArea(a.area), h: Number(a.h) > 0 ? Number(a.h) : 1, due, time: isTime(a.time) && due ? a.time : '', pri: Number(a.pri) === 2 ? 2 : 1, note: '', repeat: rep, until: normUntil(a.until, rep, due), folder: resolveF(a.folder), done: false }); n++;
    } else if (a.type === 'add_event' && a.t && isDate(a.date)) {
      const rep = normRep(a.repeat);
      items.push({ id: nid(), kind: 'event', t: String(a.t), area: normArea(a.area), h: Number(a.h) > 0 ? Number(a.h) : 1, due: a.date, time: isTime(a.time) ? a.time : '09:00', pri: 1, note: '', repeat: rep, until: normUntil(a.until, rep, a.date), folder: resolveF(a.folder), done: false }); n++;
    } else if (a.type === 'update_task') {
      items = items.map(i => {
        if (i.id !== aid) return i; n++;
        const p = {};
        if (a.t) p.t = String(a.t);
        if (a.area) p.area = normArea(a.area);
        if (Number(a.h) > 0) p.h = Number(a.h);
        const nd = a.date !== undefined ? a.date : a.due;
        if (nd !== undefined) p.due = isDate(nd) ? nd : '';
        if (isTime(a.time)) p.time = a.time;
        if (a.pri) p.pri = Number(a.pri) === 2 ? 2 : 1;
        if (a.repeat) p.repeat = normRep(a.repeat);
        if (a.until !== undefined || p.repeat === 'none') { const r = p.repeat || i.repeat, d = p.due !== undefined ? p.due : i.due; p.until = normUntil(a.until !== undefined ? a.until : i.until, r, d); }
        if (a.folder !== undefined) p.folder = resolveF(a.folder);
        return { ...i, ...p };
      });
    } else if (a.type === 'complete_task') {
      items = items.map(i => {
        if (i.id !== aid || isEv(i)) return i;
        if (isRep(i)) { if ((i.doneDates || []).includes(today)) return i; n++; return { ...i, doneDates: [...(i.doneDates || []), today] }; }
        if (i.done) return i; n++; return { ...i, done: true, doneAt: today };
      });
    } else if (a.type === 'delete_task') {
      const l = items.length; items = items.filter(i => i.id !== aid); if (items.length < l) n++;
    } else if (a.type === 'set_capacity') {
      const d = Number(a.day), h = Number(a.h);
      // «Максимум навчання» дня (модель ємності); старий cap теж оновлюємо — для старих версій на інших пристроях
      if (d >= 0 && d <= 6 && h >= 0) { cap[d] = h; day = { ...day, studyMax: day.studyMax.map((v, i) => (i === d ? h : v)) }; n++; }
    } else if (a.type === 'set_start') {
      // початок активних годин для всіх днів
      const h = Number(a.hour); if (h >= 0 && h <= 23) { start = h; day = { ...day, dayWin: day.dayWin.map(w => ({ ...w, s: pad(h) + ':00' })) }; n++; }
    } else if (a.type === 'add_note' && a.text) {
      notes.unshift({ id: nid(), text: String(a.text), upd: Date.now(), folder: resolveF(a.folder) }); n++;
    } else if (a.type === 'create_folder' && a.name) {
      folders.push({ id: nid(), name: String(a.name).slice(0, 40), color: /^#[0-9a-f]{6}$/i.test(a.color || '') ? a.color : ACCENTS[folders.length % ACCENTS.length], cover: '', icon: typeof a.icon === 'string' ? a.icon.slice(0, 4) : '', parent: resolveF(a.parent) }); n++;
    } else if (a.type === 'rename_folder' && a.name) {
      folders = folders.map(f => { if (f.id !== aid) return f; n++; return { ...f, name: String(a.name).slice(0, 40) }; });
    } else if (a.type === 'move_note') {
      notes = notes.map(x => { if (x.id !== aid) return x; n++; return { ...x, folder: resolveF(a.folder) }; });
    } else if (a.type === 'create_doc') {
      const kind = a.kind === 'board' ? 'board' : 'notebook';
      docOps.push({ op: 'create', kind, title: a.title ? String(a.title).slice(0, 60) : '', folder: resolveF(a.folder), tpl: ['blank', 'lined', 'grid', 'dots'].includes(a.template) ? a.template : (kind === 'board' ? 'blank' : 'lined') }); n++;
    } else if (a.type === 'rename_doc' && a.title) {
      docOps.push({ op: 'rename', id: aid, title: String(a.title).slice(0, 60) }); n++;
    } else if (a.type === 'move_doc') {
      docOps.push({ op: 'move', id: aid, folder: resolveF(a.folder) }); n++;
    } else if (a.type === 'add_cards' && Array.isArray(a.cards)) {
      for (const c of a.cards) if (c && c.q && c.a) { const id = nid(); cards.push({ id, deck: String(a.deck || ''), q: String(c.q), a: String(c.a), seq: id, ...newCardFields(Date.now()) }); n++; }
    } else if (a.type === 'add_exam' && a.t && isDate(a.date)) {
      items.push({ id: nid(), kind: 'event', exam: true, t: String(a.t).slice(0, 80), area: 'study', h: Number(a.h) > 0 ? Number(a.h) : 2, due: a.date, time: isTime(a.time) ? a.time : '', pri: 2, note: a.note ? String(a.note) : '', repeat: 'none', folder: resolveF(a.folder), done: false }); n++;
    }
  }
  return { st: { items, cap, start, day, cards, notes, folders }, n, docOps };
}

const clean = raw => String(raw).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
function parseAI(raw) {
  try { const o = JSON.parse(clean(raw)); return { reply: String(o.reply || ''), actions: Array.isArray(o.actions) ? o.actions : [] }; }
  catch (e) { return { reply: partialReply(raw) || String(raw), actions: [] }; } // обірваний за часом JSON — текст reply, а не сирий JSON
}
function parseQuiz(raw) {
  try {
    const o = JSON.parse(clean(raw)); const q = o.quiz || o;
    const qs = (Array.isArray(q.questions) ? q.questions : []).map(x => {
      if (!x || !x.q) return null;
      const a = Number(x.answer);
      if (x.type === 'choice' && Array.isArray(x.options) && x.options.length >= 2 && Number.isInteger(a) && a >= 0 && a < x.options.length)
        return { type: 'choice', q: String(x.q), options: x.options.map(String), answer: a, explain: String(x.explain || '') };
      return { type: 'open', q: String(x.q), answer: String(x.answer == null ? '' : x.answer), explain: String(x.explain || '') };
    }).filter(Boolean);
    return qs.length ? { title: String(q.title || ''), questions: qs } : null;
  } catch (e) { return null; }
}
const okOf = (t, q, i) => (q.type === 'choice' ? t.ans[i] === q.answer : (t.grades && t.grades[i] ? t.grades[i].score >= 0.7 : null));
const tScore = t => t.qs.reduce((s, q, i) => s + (q.type === 'choice' ? (t.ans[i] === q.answer ? 1 : 0) : (t.grades && t.grades[i] ? t.grades[i].score : 0)), 0);

// Відповідь сервера цілком { text, ai, fb } — для Помічника в редакторі (примітка «Відповідає запасний ШІ»)
// onRaw — потік: сервер віддає текст частинами (text/plain), onRaw отримує накопичений текст. Запасні ШІ відповідають цілком (JSON).
async function callAIx(body, signal, onRaw) {
  let r;
  try {
    r = await fetch('/api/chat', { method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'x-pass': localStorage.getItem('helper-pass') || '' }, body: JSON.stringify({ ...body, lang: getLang(), ...(onRaw ? { stream: true } : {}) }) });
  } catch (e) { if (e && e.name === 'AbortError') throw e; const err = new Error(tr("Немає зв’язку із сервером.")); err.code = 0; err.detail = String(e && e.message || e); throw err; }
  if (r.ok && /^text\/plain/.test(r.headers.get('content-type') || '')) {
    let text = '';
    // сервер шле попереду 1 КБ пробілів (щоб Safari не накопичував відповідь) — відкидаємо їх тут
    try { text = (await readTextStream(r, onRaw && (x => onRaw(x.trimStart())))).trimStart(); }
    catch (e) { if (e && e.name === 'AbortError') throw e; const err = new Error(tr("Зв’язок перервався. Спробуйте ще раз.")); err.code = 0; err.detail = String(e && e.message || e); throw err; }
    if (!text.trim()) { const err = new Error(tr("Порожня відповідь")); err.code = 0; throw err; }
    const ai = r.headers.get('x-ai') || 'claude';
    return { text, ai, fb: ai !== 'claude' };
  }
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) { const err = new Error(tr("Потрібен пароль доступу до ШІ. Його вводять у Налаштуваннях.")); err.code = 401; throw err; }
  if (!d.text) {
    // сервер віддає людський текст у error, технічні подробиці — у detail (лише для консолі)
    if (d.detail) console.warn('[ШІ]', d.detail);
    const err = new Error(d.error || tr("Порожня відповідь")); err.code = r.status; err.detail = d.detail; throw err;
  }
  return d;
}
const callAI = (body, signal, onRaw) => callAIx(body, signal, onRaw).then(d => d.text);

function Rich({ text }) {
  const inline = (str, k) => String(str).split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((p, i) => (p.length > 4 && p.startsWith('**') && p.endsWith('**') ? <b key={k + '-' + i}>{p.slice(2, -2)}</b> : p.length > 2 && p.startsWith('`') && p.endsWith('`') ? <code key={k + '-' + i}>{p.slice(1, -1)}</code> : p));
  return <>{String(text || '').split('\n').map((l, i) => {
    const m = l.match(/^\s*([-•*]|\d+[.)])\s+(.*)$/);
    if (m) return <div className="li" key={i}><span>{/\d/.test(m[1]) ? m[1] : '•'}</span><span>{inline(m[2], i)}</span></div>;
    return l.trim() === '' ? <div className="gap" key={i} /> : <div key={i}>{inline(l, i)}</div>;
  })}</>;
}
// Навчання: колір смуги набору (стабільний за назвою) — з токенів категорій
const DECKC = ['var(--c-study)', 'var(--accent-tx)', 'var(--c-home)', 'var(--c-personal)', 'var(--c-health)', 'var(--c-work)'];
// колір набору: якщо є папка з такою самою назвою — колір папки (аудит №6), інакше стабільний за назвою
const deckCol = name => { let h = 0; for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) | 0; return DECKC[Math.abs(h) % DECKC.length]; };
const QN = [5, 10, 15, 20, 25, 30];
const relDate = ts => {
  const d = new Date(ts), t0 = new Date(); t0.setHours(0, 0, 0, 0); const d0 = new Date(d); d0.setHours(0, 0, 0, 0);
  const diff = Math.round((t0 - d0) / 864e5);
  return diff === 0 ? tr("сьогодні") : diff === 1 ? tr("вчора") : d.toLocaleDateString(loc(), { day: 'numeric', month: 'short' });
};

// Застосунок за воротами входу (етап 3): без env Supabase AuthGate просто показує його, як раніше.
export default function Home() { return <AuthGate><App /></AuthGate>; }

function App() {
  const auth = useAuth();
  const [tab, setTab] = useState('today');
  const [items, setItems] = useState([]);
  const [cap, setCap] = useState([3, 2, 2, 2, 2, 2, 3]);
  const [start, setStart] = useState(17);
  // «Мій день» (plan.js normDay): активні години, максимум навчання, перерва навколо подій, разові зміни дня
  const [day, setDayS] = useState(() => normDay(null));
  const setDay = v => setDayS(d => normDay(typeof v === 'function' ? v(d) : v));
  const [newIds, setNewIds] = useState(() => new Set()); // щойно додані задачі: підсвітка рядка 2 с
  const [cards, setCards] = useState([]);
  const [notes, setNotes] = useState([]);
  const [tests, setTests] = useState([]);
  // Помічник: розмови (замість одного msgs), поточна розмова, останній відкритий матеріал.
  // aiOpen — права панель Помічника, одна на весь застосунок (вікно ≥768; ipad-layout-spec 4.1), запам'ятовується.
  const [chats, setChats] = useState([]);
  const [chatCur, setChatCur] = useState(null);
  const [lastMat, setLastMat] = useState(null);
  const [aiOpen, setAiOpenS] = useState(false);
  const setAiOpen = v => { setAiOpenS(v); try { localStorage.setItem('helper-ai-open', v ? '1' : '0'); } catch (e) {} };
  // клас вікна (навігація і режим панелі): c < 768 (вкладка) · m 768–1023 (панель поверх) · e 1024–1279 (поруч, 380) · l ≥ 1280 (поруч, 360–480)
  const [win, setWin] = useState('c');
  // клас області контенту (.region, без рейки й панелі): s < 600 · m < 860 · l < 1120 · xl — для поведінки (CSS — через @container region)
  const [rc, setRc] = useState('s');
  const regRef = useRef(null);
  const [edDoc, setEdDoc] = useState(null); // відкритий у редакторі документ — контекст панелі за замовчуванням
  const [aiPend, setAiPend] = useState(null);
  const [openReq, setOpenReq] = useState(null);
  const [undo, setUndo] = useState(null);
  const [ready, setReady] = useState(false);
  const [sheet, setSheet] = useState(null);
  const [f, setF] = useState(EMPTY);
  const [allSel, setAllSel] = useState(null); // «Усі» на iPad: вибраний запис і його форма
  const [af, setAfS] = useState(null);
  const [setSec, setSetSec] = useState('day');
  const [pf, setPf] = useState(null);
  const [phOpen, setPhOpen] = useState(false); // Налаштування на телефоні: false — список розділів, true — екран розділу setSec
  // підписка на розклад за посиланням (iCal): { url, last, n, err, errAt } — ЛИШЕ на цьому пристрої (особисте посилання з токеном):
  // не в синхронізації (sync-core) і не в резервній копії (backup.js) — ключ окремий від helper-next
  const [ics, setIcsS] = useState({});
  const [icsBusy, setIcsBusy] = useState(false);
  const [icsDraft, setIcsDraft] = useState('');
  const [icsOff, setIcsOff] = useState(false); // підтвердження «Відключити»
  const [icsV, setIcsV] = useState(null); // імпортована подія, відкрита в деталі (id) // форма «Нова пара» (Налаштування → Розклад пар) // Налаштування на iPad: поточний розділ
  // клавіатура (ipad-interactions 5): шпаргалка ⌘/, вимикач однолітерних скорочень; keyRef — обробник з актуальним станом
  const [kbOpen, setKbOpen] = useState(false);
  const [oneKeys, setOneKeysS] = useState(true);
  const keyRef = useRef(null), kbPrev = useRef(null);
  // шкала дня: призрак слоту { min, dur, st: 'hover' | 'pressed' | 'opening' }; press — поточне натискання; slotNew — подію створюють зі слоту
  const [ghost, setGhost] = useState(null);
  const press = useRef(null), lastScroll = useRef(0), slotNew = useRef(false), tlRef = useRef(null);
  const [show, setShow] = useState(false);
  const [cq, setCq] = useState('');
  const [ca, setCa] = useState('');
  const [nview, setNview] = useState(null);
  const [ntext, setNtext] = useState('');
  const [flow, setFlow] = useState(false);
  const [nq, setNq] = useState('');
  const [sel, setSel] = useState('');
  const [calM, setCalM] = useState(null);
  const [qa, setQa] = useState('');
  const [qaBusy, setQaBusy] = useState(false);
  const [qaMsg, setQaMsg] = useState('');
  const [preview, setPreview] = useState(null);
  const [tcfg, setTcfg] = useState({ topic: '', n: 10, kind: 'mix', src: 'topic', mat: '', pages: [], deck: null, level: 'mixed' });
  const [deckV, setDeckV] = useState(null);
  const [rev, setRev] = useState(null);
  const [ced, setCed] = useState(null);
  const [dkDel, setDkDel] = useState(false);
  const [tbusy, setTbusy] = useState(false);
  const [testOpen, setTestOpen] = useState(false); // лист «Новий тест» (Навчання)
  const [tmsg, setTmsg] = useState('');
  const [tview, setTview] = useState(null);
  const [xbusy, setXbusy] = useState({}); // «Поясни»: { 'testId:i': 'busy' | 'err' }
  const [xlive, setXlive] = useState({}); // «Поясни»: текст, що ще друкується (потік), { 'testId:i': '…' }
  const [xopen, setXopen] = useState({}); // розкриті пояснення
  const [ctp, setCtp] = useState(null); // превʼю «Картки з помилок»: { tid, rows:[{q,a,on}], deck, draft }
  const [toast, setToast] = useState(null); // { text, undo? }
  const [exV, setExV] = useState(null); // id іспиту, відкритого в деталях
  const [qi, setQi] = useState(0);
  const [folders, setFolders] = useState([]);
  const [ui, setUi] = useState(UI0);
  setLang(ui.lang);
  const [fview, setFview] = useState(null);
  const [fform, setFform] = useState(null);
  const [nfold, setNfold] = useState('');
  const [acf, setAcf] = useState({ name: '', pass: '', busy: false, err: '' });
  const [sy, setSy] = useState({ on: false, state: 'idle', last: 0, msg: '', configured: null });
  const [docUndo, setDocUndo] = useState([]);
  const [pv, setPv] = useState('day');
  const [more, setMore] = useState(true);
  // резервна копія: bkm — { last, snooze } з localStorage; bk — стан діалогу відновлення / збереження
  const [bkm, setBkm] = useState({});
  const [bk, setBk] = useState(null); // { step: 'pick'|'preview'|'busy'|'done'|'error', info?, mode?, msg? }
  const [bkBusy, setBkBusy] = useState(false);
  const [docMeta, setDocMeta] = useState([]); // легкі метадані документів (для банера, тесту із зошита)
  const [moreAll, setMoreAll] = useState(false); // «Ще на сьогодні» на вузьких екранах: перші 3 або всі
  const [mvId, setMvId] = useState(null); // «Перенести» відкрито для задачі id
  const [tick, setTick] = useState(0);
  const [migr, setMigr] = useState(false); // одноразовий рядок після міграції налаштувань
  const taRef = useRef(null);
  // «Писати в потоці»: час появи кожного символу — щоб літери тануть самі, за часом, а не за кількістю слів
  const flRef = useRef({ t: '', ts: [] });
  const flComp = useRef(false);
  const stRef = useRef(null);
  const sheetPrev = useRef(null);
  const revKey = useRef(null);

  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem(nsKey('helper-next')) || '{}');
      if (s.items) setItems(s.items); if (s.cap) setCap(s.cap); setChats(migrateChats(s)); if (s.chatCur) setChatCur(s.chatCur); if (s.aiLast) setLastMat(s.aiLast);
      if (s.start) setStart(s.start);
      // міграція cap → studyMax, start → dayWin (один раз; старі поля лишаються для старих версій застосунку)
      if (s.day) setDayS(normDay(s.day)); else { setDayS(migrateDay(s.cap, s.start)); if ((s.items || []).length) setMigr(true); }
      if (s.cards) setCards(s.cards); if (s.notes) setNotes(s.notes); if (s.tests) setTests(s.tests); { const cu = auth.enabled && readStored(); const sm = cu ? getCloudMeta(cu.userId) : getSyncMeta(); setSy(x => ({ ...x, on: cu ? true : !!sm.on, last: sm.last || 0 })); } if (s.folders) setFolders(s.folders.map(f => ({ parent: '', ...f }))); if (s.ui) setUi({ ...UI0, ...s.ui });
    } catch (e) {}
    // вид Плану запам'ятовується; перший запуск: iPad альбом → Тиждень, телефон і портрет → День (структура §3.1, гіпотеза H2)
    try { const v = localStorage.getItem(PV_KEY); if (VIEWS.some(([k]) => k === v)) setPv(v); else setPv(window.innerWidth >= 1024 && window.innerWidth > window.innerHeight ? 'week' : 'day'); } catch (e) {}
    setBkm(getBkMeta());
    try { setIcsS(JSON.parse(localStorage.getItem(nsKey('helper-ics')) || '{}') || {}); } catch (e) {}
    setReady(true);
  }, []);
  // метадані документів: для банера «дані лише на цьому пристрої» і вибору зошита в «Новий тест»
  useEffect(() => {
    let live = true;
    const load = () => listDocs().then(l => { if (live) setDocMeta(l || []); }).catch(() => {});
    load(); window.addEventListener('docs-changed', load);
    return () => { live = false; window.removeEventListener('docs-changed', load); };
  }, []);
  // SRS: картки без полів інтервального повторення (старі дані або змінені старою версією) → нормалізувати й зберегти
  useEffect(() => { if (ready && needsNorm(cards)) setCards(cs => cs.map(c => normCard(c))); }, [cards, ready]);
  // сесія повторення: клавіші (пробіл — показати, 1/2/3 — оцінка, ←/→ у перегляді, Esc — завершити)
  useEffect(() => {
    if (!rev) return;
    const h = e => revKey.current && revKey.current(e);
    document.addEventListener('keydown', h); return () => document.removeEventListener('keydown', h);
  }, [rev != null]);
  useEffect(() => {
    setOneKeysS(oneKeysOn());
    const h = e => keyRef.current && keyRef.current(e);
    const sc = () => { lastScroll.current = performance.now(); };
    document.addEventListener('keydown', h); window.addEventListener('scroll', sc, { passive: true, capture: true });
    return () => { document.removeEventListener('keydown', h); window.removeEventListener('scroll', sc, { capture: true }); };
  }, []);
  // вікно «Нова подія» зі слоту закрили (створено або скасовано) — призрак зникає
  useEffect(() => { if (!sheet) { setGhost(g => (g && g.st === 'opening' ? null : g)); slotNew.current = false; } }, [sheet]);
  useEffect(() => { if (!toast || toast.hold) return; const tm = setTimeout(() => setToast(null), toast.long ? 10000 : 8000); return () => clearTimeout(tm); }, [toast]);
  // одноразово після міграції cap → studyMax: пояснення нової моделі з переходом у «Мій день»
  useEffect(() => { if (ready && migr) { setMigr(false); setToast({ text: tr("План тепер рахує вільний час з ваших активних годин і подій. Перевірте «Мій день»."), long: true, act: { label: tr("Відкрити"), fn: () => { setSetSec('day'); setPhOpen(true); setTab('set'); } } }); } }, [ready, migr]);
  // тост озвучується через постійну live-область (a11y #15); hold змінює об'єкт, але не текст — повторно не озвучуємо
  useEffect(() => { if (toast && toast.text) announce(toast.text + (toast.undo ? '. ' + tr("Можна скасувати") : '')); }, [toast && toast.text]);
  // ===== Шари .nv (редактор, сесія, тест, нотатка) — a11y #1–#4 =====
  // Поки відкрито шар: .region, рейка й кнопка «Налаштування» — inert (Tab і VoiceOver не йдуть у фон), фокус — у шар.
  // Після закриття — назад на елемент, з якого шар відкрили (останній фокус / дотик поза шарами), інакше — на «Почати повторення»
  // або заголовок розділу. Панель Помічника не чіпаємо: вона працює поруч із шаром.
  const lastOut = useRef(null);
  useEffect(() => {
    const inLayer = el => !!(el && el.closest && el.closest('.nv, .aip, .ov, .popback'));
    const onFocus = e => { if (!inLayer(e.target)) lastOut.current = e.target; };
    const onDown = e => { const b = e.target && e.target.closest && e.target.closest('button, a, [role="button"]'); if (b && !inLayer(b)) lastOut.current = b; };
    const FOC = 'button:not([disabled]), [href], input:not([type="hidden"]), textarea:not([hidden]), select, [tabindex]:not([tabindex="-1"])';
    let layer = null;
    const sync = () => {
      // A1: шар — редактор/сесія (.nv) або, якщо його немає, найвищий лист .ov (aria-modal має бути справжнім: фон inert)
      const ovs = document.querySelectorAll('.ov');
      const l = document.querySelector('.nv') || (ovs.length ? ovs[ovs.length - 1] : null);
      for (const el of [document.querySelector('.region'), document.querySelector('nav.nav'), document.querySelector('.wrap > .me'), document.querySelector('.wrap > .fab')]) {
        if (!el) continue; if (l && !el.hasAttribute('inert')) el.setAttribute('inert', ''); else if (!l && el.hasAttribute('inert')) el.removeAttribute('inert');
      }
      if (l && l !== layer) {
        layer = l; const a = document.activeElement;
        if (!l.contains(a) && !(a && a.closest && a.closest('.aip'))) { const f = [...l.querySelectorAll(FOC)].find(x => x.offsetParent !== null); if (f) f.focus({ preventScroll: true }); }
      } else if (!l && layer) {
        layer = null;
        // після кадру: клас ed-open (ховає фон під редактором) знімається в cleanup ефекту редактора, уже після зміни DOM
        setTimeout(() => {
          const a = document.activeElement;
          if (document.querySelector('.nv, .ov') || (a && a !== document.body && document.contains(a))) return;
          const r = lastOut.current;
          const t = r && document.contains(r) && r.offsetParent !== null ? r : document.querySelector('.region .rv-go') || document.querySelector('.region h1');
          if (t) { if (!t.matches(FOC)) t.setAttribute('tabindex', '-1'); t.focus({ preventScroll: true }); }
        }, 0);
      }
    };
    const mo = new MutationObserver(sync); mo.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('focusin', onFocus); document.addEventListener('pointerdown', onDown, true); document.addEventListener('click', onDown, true);
    sync();
    return () => { mo.disconnect(); document.removeEventListener('focusin', onFocus); document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('click', onDown, true); };
  }, []);
  // Екранна клавіатура на телефоні: поки фокус у полі вводу, нижній таб-бар ховається (iOS піднімає fixed-панель над клавіатурою
  // і після закриття іноді лишає її вгорі). Після виходу з поля — повертаємо прокрутку вікна, щоб iOS перерахував розкладку.
  useEffect(() => {
    const root = document.documentElement, vv = window.visualViewport;
    const ED = 'input:not([type]),input[type=text],input[type=search],input[type=email],input[type=url],input[type=tel],input[type=password],input[type=number],textarea,[contenteditable]:not([contenteditable=false])';
    const isEd = el => !!(el && el.matches && el.matches(ED));
    let t = 0, wasKb = false;
    const on = e => { if (isEd(e.target)) { clearTimeout(t); root.classList.add('kb-open'); } };
    const close = () => { root.classList.remove('kb-open'); window.scrollTo(window.scrollX, window.scrollY); };
    const off = () => { clearTimeout(t); t = setTimeout(() => { if (!isEd(document.activeElement)) close(); }, 300); };
    // Клавіатуру сховали жестом без blur (поле лишилось у фокусі) — повертаємо таб-бар за висотою visualViewport.
    const onVv = () => { const kb = vv.height < window.innerHeight - 120; if (wasKb && !kb && root.classList.contains('kb-open')) close(); wasKb = kb; };
    document.addEventListener('focusin', on); document.addEventListener('focusout', off); if (vv) vv.addEventListener('resize', onVv);
    return () => { clearTimeout(t); document.removeEventListener('focusin', on); document.removeEventListener('focusout', off); if (vv) vv.removeEventListener('resize', onVv); root.classList.remove('kb-open'); };
  }, []);
  // iOS 26, застосунок з екрана «Додому»: вікно іноді коротше за фізичний екран — знизу порожня смуга під док-панеллю.
  // Міряємо розрив (екран мінус висота вікна) і віддаємо в CSS як --ios-gap. Поки відкрита клавіатура — не міряємо.
  useEffect(() => {
    // лише iPhone: на iPad вікно законно буває меншим за екран (Split View, Stage Manager) — там обхід сховав би нижні кнопки.
    // Вимикач на випадок, якщо обхід на якомусь пристрої зашкодить: localStorage 'helper-no-iosgap' = '1'.
    if (!window.navigator.standalone || !/iPhone/.test(navigator.userAgent)) return;
    try { if (localStorage.getItem('helper-no-iosgap') === '1') return; } catch (e) {}
    const root = document.documentElement;
    const fit = () => {
      const port = window.innerWidth < window.innerHeight, sh = port ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
      const vv = window.visualViewport, kb = vv && vv.height < window.innerHeight - 120;
      if (kb) return;
      const sw = port ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
      if (Math.abs(window.innerWidth - sw) > 1) { root.style.setProperty('--ios-gap', '0px'); return; } // вікно не на весь екран — не чіпаємо
      const gap = sh - window.innerHeight;
      root.style.setProperty('--ios-gap', (gap > 0 && gap <= 120 ? gap : 0) + 'px');
    };
    fit(); const t = setTimeout(fit, 500);
    window.addEventListener('resize', fit); window.addEventListener('orientationchange', fit); document.addEventListener('visibilitychange', fit);
    return () => { clearTimeout(t); window.removeEventListener('resize', fit); window.removeEventListener('orientationchange', fit); document.removeEventListener('visibilitychange', fit); };
  }, []);
  // лінія «зараз» на шкалі дня: перемальовувати раз на хвилину
  useEffect(() => { const iv = setInterval(() => setTick(x => x + 1), 60000); return () => clearInterval(iv); }, []);
  useEffect(() => { if (ready) { try { localStorage.setItem(nsKey('helper-next'), JSON.stringify({ items, cap, chats: chats.slice(0, 50), chatCur, aiLast: lastMat, start, day, cards, notes, tests, folders, ui })); } catch (e) {} } }, [items, cap, chats, chatCur, lastMat, start, day, cards, notes, tests, folders, ui, ready]);
  useEffect(() => {
    if (!ready) return;
    const r = document.documentElement;
    r.lang = ui.lang === 'de' ? 'de' : 'uk'; r.dataset.theme = ui.theme;
  }, [ui, ready]);
  useEffect(() => {
    if (!sheet) return;
    const onKey = e => { if (e.key === 'Escape') setSheet(null); };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      const p = sheetPrev.current; sheetPrev.current = null;
      if (p && typeof p.focus === 'function' && document.contains(p)) p.focus();
    };
  }, [sheet]);
  // план перераховується при кожній зміні та щохвилини (tick): незапочатковані блоки «їдуть» уперед із часом
  const plan = useMemo(() => makePlan(items, day, new Date()), [items, day, tick]);
  const icsRef = useRef(null);
  useEffect(() => { if (ready && ics.url && (!ics.last || Date.now() - ics.last > 6 * 3600e3) && icsRef.current) icsRef.current(ics.url, true); }, [ready]);
  stRef.current = { items, cap, start, day, cards, notes, folders, tests, ui };
  const syncing = useRef(false);
  const switchAcc = id => { setActiveId(id); window.location.reload(); };
  const enterAcc = async () => {
    const bad = validateCredentials(acf.name, acf.pass);
    if (bad) { setAcf(a => ({ ...a, errF: bad === 'name' ? 'name' : 'pass', err: bad === 'name' ? tr("Введіть ім’я акаунта.") : tr("Пароль має бути не коротшим за 6 символів.") })); return; }
    setAcf(a => ({ ...a, busy: true, err: '' }));
    try { const id = await deriveAccountId(acf.name, acf.pass); addAccount(acf.name, id); setActiveId(id); window.location.reload(); }
    catch (e) { setAcf(a => ({ ...a, busy: false, err: tr("Не вдалося створити акаунт у цьому браузері.") })); }
  };
  const applySync = ns => {
    stRef.current = { ...stRef.current, ...ns };
    setItems(ns.items); setNotes(ns.notes); setFolders(ns.folders); setCards(ns.cards); setTests(ns.tests); setCap(ns.cap); setStart(ns.start); if (ns.day) setDayS(normDay(ns.day)); setUi(ns.ui);
  };
  // Офлайн: мережеву помилку позначає sync.js (code 'net', app/neterr.js) — показуємо людський текст і не фарбуємо статус у «помилку».
  // Будь-яка інша помилка (зокрема TypeError із коду синхронізації) лишається помилкою з червоною крапкою.
  const SYNC_OFF = "Немає мережі. Синхронізація продовжиться, щойно з’явиться зв’язок.";
  const syncErr = e => (e.code === 'down' ? tr("Сервер тимчасово недоступний. Спробуємо пізніше.") : e.code === 401 ? (auth.enabled ? tr("Увійдіть знову, щоб синхронізувати.") : tr("Невірний пароль")) : e.code === 503 ? tr("Сервер синхронізації не налаштований. Див. інструкцію.") : isNetErr(e) ? tr(SYNC_OFF) : (e.message || 'Error'));
  const runSync = async ({ manual = false } = {}) => {
    if (syncing.current) return false;
    // автозапуск без мережі пропускаємо (подія 'online' сама запустить синхронізацію);
    // ручний запуск пробує завжди: navigator.onLine на iOS ненадійний
    if (!manual && typeof navigator !== 'undefined' && navigator.onLine === false) { setSy(s => ({ ...s, state: 'offline', msg: tr(SYNC_OFF) })); return false; }
    syncing.current = true; setSy(s => ({ ...s, state: 'syncing', msg: '' }));
    let ok = false;
    try {
      let warn = '';
      if (auth.enabled) {
        // Хмара (етап 4): дані акаунта Google. Лише якщо локальні дані належать цьому ж користувачу (helper-auth-owner),
        // інакше чужі задачі й документи потрапили б в акаунт.
        const cu = readStored(); if (!cu) throw Object.assign(new Error('no session'), { code: 401 });
        let owner = ''; try { owner = localStorage.getItem(OWNER_KEY) || ''; } catch (e) {}
        if (owner && owner !== cu.userId) throw Object.assign(new Error(tr("На цьому пристрої дані іншого акаунта. Синхронізацію зупинено, щоб не змішати їх.")), { code: 'owner' });
        if (!owner) { try { localStorage.setItem(OWNER_KEY, cu.userId); } catch (e) {} }
        const sb = await getSupa(); if (!sb) throw new Error(tr("Сервер синхронізації не налаштований. Див. інструкцію."));
        const r = await syncCloud({ getState: () => stRef.current, setState: applySync, sb, userId: cu.userId });
        if (r.rejected.length) warn = tfp(r.rejected.length, ["{n} запис не збережено на сервері (завеликий або ліміт).", "{n} записи не збережено на сервері (завеликі або ліміт).", "{n} записів не збережено на сервері (завеликі або ліміт)."]);
      } else await syncNow({ getState: () => stRef.current, setState: applySync, pass: localStorage.getItem('helper-pass') || '' });
      setSy(s => ({ ...s, state: 'idle', last: Date.now(), msg: warn })); ok = true;
    }
    catch (e) { setSy(s => ({ ...s, state: syncStateOf(e), msg: syncErr(e) })); }
    syncing.current = false;
    return ok;
  };
  useEffect(() => {
    if (!ready) return;
    const key = nsKey('helper-next');
    const onStore = e => {
      if (e.key !== key || !e.newValue) return;
      let s; try { s = JSON.parse(e.newValue); } catch (er) { return; }
      const cur = stRef.current, pick = o => JSON.stringify([o.items, o.notes, o.folders, o.cards, o.tests, o.cap, o.start, o.day, o.ui]);
      const ns = { items: s.items || [], notes: s.notes || [], folders: (s.folders || []).map(f => ({ parent: '', ...f })), cards: s.cards || [], tests: s.tests || [], cap: s.cap || cur.cap, start: s.start ?? cur.start, day: s.day || cur.day, ui: s.ui ? { ...UI0, ...s.ui } : cur.ui };
      if (pick(ns) !== pick(cur)) applySync(ns); // однакові дані не перезаписуємо — інакше вкладки перекидалися б подіями без кінця
    };
    window.addEventListener('storage', onStore);
    return () => window.removeEventListener('storage', onStore);
  }, [ready]);
  const toggleSync = async () => {
    if (sy.on) { setSyncOn(false); setSy(s => ({ ...s, on: false })); return; }
    try {
      const st = await syncStatus(localStorage.getItem('helper-pass') || '');
      if (!st.configured) { setSy(s => ({ ...s, configured: false, msg: tr("Сервер синхронізації не налаштований. Див. інструкцію.") })); return; }
    } catch (e) { setSy(s => ({ ...s, msg: syncErr(e) })); return; }
    setSyncOn(true); setSy(s => ({ ...s, on: true, configured: true, msg: '' }));
  };
  useEffect(() => {
    if (!ready || !sy.on) return;
    let tm; const kick = () => { if (document.visibilityState === 'visible') runSync(); };
    const later = () => { clearTimeout(tm); tm = setTimeout(kick, 4000); };
    kick();
    document.addEventListener('visibilitychange', kick); window.addEventListener('online', kick); window.addEventListener('docs-changed', later);
    const iv = setInterval(kick, 60000);
    return () => { clearTimeout(tm); clearInterval(iv); document.removeEventListener('visibilitychange', kick); window.removeEventListener('online', kick); window.removeEventListener('docs-changed', later); };
  }, [ready, sy.on]);
  useEffect(() => { if (!ready || !sy.on) return; const tm = setTimeout(() => runSync(), 4000); return () => clearTimeout(tm); }, [items, notes, folders, cards, tests, cap, start, day, ui, ready, sy.on]);
  useEffect(() => {
    if (nview == null || !ntext.trim()) return;
    setNotes(p => p.some(n => n.id === nview)
      ? p.map(n => n.id === nview && n.text !== ntext ? { ...n, text: ntext, upd: Date.now() } : n)
      : [{ id: nview, text: ntext, upd: Date.now(), folder: nfold }, ...p]);
  }, [ntext]);
  useEffect(() => {
    try { if (localStorage.getItem('helper-ai-open') === '1') setAiOpenS(true); } catch (e) {}
    const f = () => { const w = window.innerWidth; setWin(w < 768 ? 'c' : w < 1024 ? 'm' : w < 1280 ? 'e' : 'l'); };
    f(); window.addEventListener('resize', f); return () => window.removeEventListener('resize', f);
  }, []);
  useEffect(() => {
    const el = regRef.current; if (!el) return;
    const f = () => { const w = el.clientWidth; setRc(w < 600 ? 's' : w < 860 ? 'm' : w < 1120 ? 'l' : 'xl'); };
    f(); const ro = new ResizeObserver(f); ro.observe(el); return () => ro.disconnect();
  }, [ready]);
  // «Писати в потоці»: autoFocus ставить курсор на початок наявного тексту (подія select при цьому не приходить) — переносимо в кінець
  useEffect(() => { const t = taRef.current; if (flow && t) { const L = t.value.length; t.setSelectionRange(L, L); } }, [flow, nview]);
  if (!ready) return null;

  const now = new Date();
  const today = ymd(now);
  const selDate = sel || today;
  const applySt = st => { setItems(st.items); setCap(st.cap); setStart(st.start); if (st.day) setDayS(normDay(st.day)); setCards(st.cards); setNotes(st.notes); if (st.folders) setFolders(st.folders); };
  const closeSheet = () => setSheet(null);
  // ===== Підписка на розклад (iCal) =====
  const saveIcs = v => { setIcsS(v); try { if (v && v.url) localStorage.setItem(nsKey('helper-ics'), JSON.stringify(v)); else localStorage.removeItem(nsKey('helper-ics')); } catch (e) {} };
  const icsNorm = raw => { let u = String(raw || '').trim(); if (/^webcals?:\/\//i.test(u)) u = 'https://' + u.replace(/^webcals?:\/\//i, ''); try { const x = new URL(u); return x.protocol === 'https:' ? x.toString() : null; } catch (e) { return null; } };
  const icsRefresh = async (url, silent) => {
    if (!url || icsBusy) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { if (!silent) saveIcs({ ...ics, url, err: 'offline', errAt: Date.now() }); return false; }
    setIcsBusy(true);
    try {
      const r = await fetch('/api/ics', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pass': localStorage.getItem('helper-pass') || '' }, body: JSON.stringify({ url }) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); const e = new Error(j.error || 'net'); e.code = j.error || (r.status === 401 ? 'pass' : 'net'); throw e; }
      const from = new Date(); from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - 7);
      const to = new Date(from); to.setDate(to.getDate() + 128); // −7 … +120 днів
      const inst = expandICS(parseICS(await r.text()), from, to);
      const last = new Date(to); last.setDate(last.getDate() - 1);
      setItems(its => mergeICS(its, inst, ymd(from), ymd(last)).items);
      saveIcs({ url, last: Date.now(), n: inst.length, err: '' });
      setIcsBusy(false); return true;
    } catch (e) {
      const code = e && e.code ? e.code : e && e.message === 'not-ics' ? 'notics' : 'net';
      if (ics.url === url || ics.url) saveIcs({ ...ics, url: ics.url || '', err: code, errAt: Date.now() }); else setIcsS(x => ({ ...x, err: code, errAt: Date.now() }));
      setIcsBusy(false); return false;
    }
  };
  icsRef.current = icsRefresh;
  const icsConnect = async () => {
    const u = icsNorm(icsDraft);
    if (!u) { setIcsS(x => ({ ...x, err: /^http:\/\//i.test(icsDraft.trim()) ? 'https' : 'url', errAt: Date.now() })); return; }
    const prev = ics;
    setIcsS({ url: '', err: '' });
    // невдале підключення посилання не зберігає (лише показує помилку)
    const ok = await icsRefresh(u, false);
    if (ok) { setIcsDraft(''); setToast({ text: tr("Розклад підключено") }); } else if (prev.url) saveIcs({ ...prev });
  };
  const icsDisconnect = () => {
    const prevItems = items, prevIcs = ics;
    setItems(items.filter(i => i.src !== 'ical')); saveIcs({}); setIcsOff(false);
    setToast({ text: tr("Підписку відключено, події з розкладу видалено"), undo: () => { setItems(prevItems); saveIcs(prevIcs); } });
  };
  const icsMask = u => { try { const x = new URL(u); return x.host + '/…' + (x.pathname + x.search).slice(-4).replace(/./g, '•'); } catch (e) { return '••••'; } };
  const ICS_ERR = { https: "Потрібне посилання, що починається з https:// або webcal://.", url: "Це не схоже на посилання. Скопіюйте його повністю.", private: "Таке посилання не підтримується: календар має бути доступний з інтернету.", port: "Таке посилання не підтримується: календар має бути доступний з інтернету.",
    dns: "Сервер календаря не знайдено. Перевірте посилання.", denied: "Доступ до календаря заборонено. Можливо, посилання застаріло — створіть нове.", notfound: "Календар за посиланням не знайдено. Можливо, посилання застаріло.", notics: "За посиланням не календар. Скопіюйте саме посилання iCal (.ics).",
    size: "Календар завеликий (понад 2 МБ).", timeout: "Сервер календаря не відповів вчасно. Спробуйте пізніше.", offline: "Немає інтернету. Розклад оновиться, коли з’явиться зв’язок.", pass: "Потрібен пароль доступу. Його вводять у Налаштуваннях → Доступ до ШІ.", net: "Не вдалося завантажити календар. Спробуйте пізніше.", http: "Не вдалося завантажити календар. Спробуйте пізніше.", redirects: "Не вдалося завантажити календар. Спробуйте пізніше." };
  const agoTxt = ts => { const m = Math.round((Date.now() - ts) / 60000); try { const rf = new Intl.RelativeTimeFormat(loc(), { numeric: 'auto' }); return m < 60 ? rf.format(-m, 'minute') : m < 1440 ? rf.format(-Math.round(m / 60), 'hour') : rf.format(-Math.round(m / 1440), 'day'); } catch (e) { return ''; } };
  const openNote = id => {
    if (id === 'new') { setNview(Date.now()); setNtext(''); setNfold(typeof fview === 'number' ? fview : ''); setFlow(true); }
    else { const n = notes.find(x => x.id === id); setNview(id); setNtext(n ? n.text : ''); setFlow(false); if (n && n.text.trim()) setLastMat({ k: 'note', id, title: n.text.trim().split('\n')[0].slice(0, 60) }); }
  };
  const closeNote = () => { setNotes(notes.filter(n => n.text.trim())); setNview(null); setNtext(''); setFlow(false); };
  const newNote = flowMode => { openNote('new'); setFlow(flowMode); };
  // нові символи (після спільного початку зі старим текстом) отримують поточний час; решта зберігає свій
  const flowIn = v => {
    const fl = flRef.current, o = fl.t, m = Math.min(o.length, v.length); let p = 0;
    while (p < m && o[p] === v[p]) p++;
    fl.ts = fl.ts.slice(0, p).concat(Array(v.length - p).fill(Date.now())); fl.t = v; setNtext(v);
  };
  // курсор у потоці завжди в кінці: дописуємо, а не вставляємо в середину
  // вхід у потік: наявний текст одразу «розтанув» (навіть якщо щойно писали в цій нотатці)
  const enterFlow = () => { flRef.current = { t: ntext, ts: Array(ntext.length).fill(0) }; setFlow(true); };
  // під час IME-композиції (японська, китайська…) курсор не чіпаємо — інакше композиція рветься
  const flowEnd = e => { if (flComp.current) return; const t = e.target, L = t.value.length; if (t.selectionStart !== L || t.selectionEnd !== L) t.setSelectionRange(L, L); };
  const delNote = () => { setNotes(notes.filter(n => n.id !== nview)); setNview(null); setNtext(''); setFlow(false); };
  // expanded=false: sheet відкривається з полем швидкого вводу зверху і згорнутою повною формою (FAB на телефоні)
  const openNew = (expanded = true, kind) => { sheetPrev.current = document.activeElement; setF({ ...EMPTY, ...(kind ? { kind } : null), due: selDate !== today ? selDate : '', folder: tab === 'folders' && typeof fview === 'number' ? fview : '' }); setMore(expanded !== false); setSheet('new'); };
  const setPlanView = v => { setPv(v); try { localStorage.setItem(PV_KEY, v); } catch (e) {} };
  const goTab = k => {
    if (k === tab) { if (k === 'plan') setSel(''); if (k === 'folders') setFview(null); if (k === 'cards') setDeckV(null); return; }
    setTab(k);
  };
  const formOf = i => ({ kind: isExam(i) ? 'exam' : i.kind || 'task', t: i.t, area: i.area, h: String(i.h), due: i.due || '', time: i.time || '', pri: i.pri || 1, note: i.note || '', repeat: i.repeat || 'none', until: i.until || '', folder: i.folder || '' });
  const openEdit = i => { if (!i) return; sheetPrev.current = document.activeElement; if (i.src === 'ical') { setIcsV(i.id); return; } setF(formOf(i)); setSheet(i.id); };
  // поля форми → запис (null, якщо форма невалідна); спільне для аркуша й деталі «Усі» на iPad
  const buildItem = fv => {
    if (!fv.t.trim()) return null;
    const h = parseFloat(fv.h);
    if (fv.kind === 'exam') {
      if (!isDate(fv.due)) return null;
      return { kind: 'event', exam: true, t: fv.t.trim(), area: 'study', h: h > 0 ? h : 2, due: fv.due, time: isTime(fv.time) ? fv.time : '', pri: 2, note: fv.note.trim(), repeat: 'none', folder: fv.folder === '' || fv.folder == null ? '' : Number(fv.folder) };
    }
    const ev = fv.kind === 'event';
    const rep = fv.repeat || 'none';
    const due = fv.due || (ev || rep !== 'none' || isTime(fv.time) ? selDate : '');
    if (rep !== 'none' && isDate(fv.until) && fv.until < due) return null; // кінець повтору раніше за початок — кнопка вимкнена, підказка під полем
    return { kind: fv.kind, t: fv.t.trim(), area: fv.area, h: h > 0 ? h : 1, due, time: ev ? (fv.time || '09:00') : (isTime(fv.time) ? fv.time : ''), pri: Number(fv.pri) || 1, note: fv.note.trim(), repeat: rep, until: normUntil(fv.until, rep, due), folder: fv.folder === '' || fv.folder == null ? '' : Number(fv.folder), exam: undefined };
  };
  const saveTask = () => {
    const base = buildItem(f); if (!base) return;
    if (sheet === 'new') {
      const id = Date.now();
      setItems([...items, { id, ...base, done: false }]);
      // подія зі слоту шкали: тост із «Скасувати» (блок з'являється на місці призрака)
      if (slotNew.current) setToast({ text: base.kind === 'event' ? tr("Подію додано") : tr("Додано"), undo: () => setItems(its => its.filter(i => i.id !== id)) });
    }
    else setItems(items.map(i => i.id === sheet ? { ...i, ...base } : i));
    closeSheet();
  };
  // «Усі» на iPad (l/xl): список + деталь; правка зберігається одразу (ipad-layout-spec 5.3)
  const pickAll = i => { setAllSel(i.id); setAfS(formOf(i)); };
  const setAf = v => { setAfS(v); const b = buildItem(v); if (b && allSel != null) setItems(its => its.map(i => i.id === allSel ? { ...i, ...b } : i)); };
  const tog = (id, date) => setItems(items.map(i => {
    if (i.id !== id) return i;
    if (isRep(i)) { const ds = i.doneDates || []; return { ...i, doneDates: ds.includes(date) ? ds.filter(x => x !== date) : [...ds, date] }; }
    return { ...i, done: !i.done, doneAt: !i.done ? today : null };
  }));
  const del = id => { setItems(items.filter(i => i.id !== id)); closeSheet(); };
  const saveFolder = () => {
    if (!fform || !fform.name.trim()) return;
    // ico — нова лінійна іконка (ключ), icon — емодзі зі старих версій (зберігається), cover — фото-тло (dataURL ≤ 256 px)
    const fo = { id: fform.id || Date.now(), name: fform.name.trim(), color: fform.color, cover: fform.cover || '', icon: fform.icon || '', parent: fform.parent == null ? '' : fform.parent };
    if (fform.ico) fo.ico = fform.ico;
    setFolders(fform.id ? folders.map(x => x.id === fo.id ? fo : x) : [...folders, fo]); setFform(null);
  };
  const delFolder = () => {
    const id = fform.id, up = fform.parent == null ? '' : fform.parent;
    setItems(items.map(i => i.folder === id ? { ...i, folder: up } : i)); setNotes(notes.map(n => n.folder === id ? { ...n, folder: up } : n));
    setFolders(folders.filter(x => x.id !== id).map(x => x.parent === id ? { ...x, parent: up } : x));
    reparentDocs(id, up).catch(() => {});
    setFform(null); setFview(up === '' ? null : up);
  };
  // Матеріали → Навчання: «Зробити картки» відкриває Помічника з підставленою темою (наявний сценарій ШІ-карток),
  // «Скласти тест» — форму тесту: джерело = текстова нотатка з папки, якщо є, інакше тема = назва папки
  const goNewTest = () => { setTestOpen(true); setTimeout(() => { const el = document.getElementById('new-test'); if (el) { el.scrollIntoView({ block: 'start' }); el.focus({ preventScroll: true }); } }, 60); };
  const onStudy = (kind, fo) => {
    if (kind === 'cards') { toAI({ text: tr("Зроби картки за темою: ") + fo.name }); return; }
    const nt = notes.filter(n => n.folder === fo.id && n.text && n.text.trim()).sort((a, b) => (b.upd || 0) - (a.upd || 0))[0];
    // немає текстової нотатки → останній зошит / дошка папки (сторінка 1), інакше тема = назва папки
    const dc = nt ? null : docMeta.filter(d => d.folder === fo.id).sort((a, b) => (b.upd || 0) - (a.upd || 0))[0];
    setTcfg(c => (nt ? { ...c, src: 'mat', mat: String(nt.id), pages: [] } : dc ? { ...c, src: 'mat', mat: 'd:' + dc.id, pages: [1] } : { ...c, src: 'topic', topic: fo.name }));
    setDeckV(null); setTab('cards'); goNewTest();
  };
  const folderTasks = fid => { const il = items.filter(i => i.folder === fid); return il.length > 0 && <div className="card mtasks"><div className="sec">{tr("Задачі й події")}</div>{il.map(row)}</div>; };

  const makeCtx = () => {
    const s0 = stRef.current;
    const next21days = Array.from({ length: 21 }, (_, k) => { const d = new Date(); d.setDate(d.getDate() + k); return ymd(d) + ' ' + DNF[d.getDay()]; });
    return {
      today, weekday: DNF[now.getDay()], next21days, activeHoursByWeekday: normDay(s0.day).dayWin.map(w => w.s + '–' + w.e), studyMaxByWeekday: normDay(s0.day).studyMax,
      tasks: s0.items.filter(i => !isExam(i) && (isEv(i) || isRep(i) || !i.done) && !(isRep(i) && isDate(i.until) && i.until < today)).slice(-80).map(({ id, kind, t, area, h, due, time, repeat, pri, until }) => ({ id, kind: kind || 'task', t, area, h, due, time, repeat: repeat || 'none', ...(isRep({ repeat }) && isDate(until) ? { until } : {}), pri: pri || 1 })),
      // варіант B: години на навчання й справи по днях після віднімання подій (зайнятий час)
      // модель ємності: вільно у вікні дня (год), ліміт навчання й уже заплановане навчання (год)
      freeByDate: makePlan(s0.items, s0.day, new Date()).days.slice(0, 21).map(d => ({ date: d.date, freeHours: r1(d.freeMin / 60), studyLimitHours: r1(d.limitMin / 60), studyPlannedHours: r1(d.studyMin / 60), load: d.load })),
      exams: s0.items.filter(i => isExam(i) && i.due >= today).sort((a, b) => a.due.localeCompare(b.due)).slice(0, 10).map(i => {
        const fo = (s0.folders || []).find(x => x.id === i.folder);
        return { id: i.id, subject: i.t, date: i.due, time: i.time || '', daysLeft: daysTo(i.due, today), folder: fo ? fo.name : '', note: i.note || '' };
      })
    };
  };

  async function runDocOps(ops) {
    const undoOps = [], all = await listDocs();
    for (const o of ops) {
      if (o.op === 'create') { const dd = newDoc(o.kind, o.title || (tr(o.kind === 'board' ? 'Дошка' : 'Зошит') + ' ' + new Date().toLocaleDateString(loc())), o.folder, o.tpl); await putDoc(dd); undoOps.push({ del: dd.id }); }
      else {
        const dd = all.find(x => x.id === o.id); if (!dd) continue;
        undoOps.push({ put: { ...dd } });
        await putDoc(o.op === 'rename' ? { ...dd, title: o.title, upd: Date.now() } : { ...dd, folder: o.folder, upd: Date.now() });
      }
    }
    return undoOps;
  }
  const doUndo = async () => {
    if (!undo) return;
    applySt({ ...undo, notes: undo.notes || [] });
    for (const o of docUndo) { try { if (o.del) await delDoc(o.del); else await putDoc(o.put); } catch (e) {} }
    setDocUndo([]); setUndo(null);
  };
  // Помічник: стан застосунку для ШІ (як раніше в ask) і застосування дій після підтвердження картки-превʼю
  const buildState = async () => {
    const ctx = makeCtx();
    ctx.folders = folders.map(({ id, name, parent }) => ({ id, name, parent: parent || '' }));
    ctx.notes = notes.slice(0, 40).map(n => ({ id: n.id, t: n.text.split('\n')[0].slice(0, 50), folder: n.folder || '' }));
    ctx.docs = (await listDocs()).slice(0, 60).map(({ id, title, type, folder }) => ({ id, title, type, folder: folder || '' }));
    ctx.screen = { tab };
    return ctx;
  };
  const applyAI = async acts => {
    const cur = stRef.current; const res = applyActions(acts, cur);
    if (res.n) { setUndo(cur); applySt(res.st); setDocUndo(res.docOps.length ? await runDocOps(res.docOps) : []); }
    return res.n;
  };
  const openRef = (ref, page) => {
    if (!ref) return;
    if (ref.k === 'note') { if (notes.some(n => n.id === ref.id)) openNote(ref.id); return; }
    setOpenReq({ id: ref.id, page: page || 1, t: Date.now() });
    setTab('folders');
  };
  const askFromEditor = info => {
    setLastMat({ k: 'doc', id: info.id, title: info.title, type: info.type, page: info.page });
    // ласо: info.sel — область виділення (рендериться лише вона), info.text — заготовка запиту без автонадсилання
    // info.msgs — розмова з картки Помічника на сторінці («Продовжити в чаті»): стає новою розмовою в панелі
    setAiPend({ ctx: { k: 'doc', id: info.id, title: info.title, type: info.type, pages: [info.page], ...(info.sel ? { sel: info.sel } : {}) }, ...(info.text ? { text: info.text } : {}), ...(info.msgs ? { msgs: info.msgs } : {}) });
    if (window.matchMedia('(min-width:768px)').matches) setAiOpen(true); else setTab('ai');
  };
  // запит до Помічника з будь-якого розділу: на iPad — права панель (розділ лишається на місці), на телефоні — вкладка
  const toAI = pend => {
    if (pend) setAiPend(pend);
    if (tab !== 'ai' && window.matchMedia('(min-width:768px)').matches) setAiOpen(true); else setTab('ai');
  };
  // контекст розділу для панелі: відкрита папка, вибраний набір (План і Налаштування — без контексту)
  const secCtx = (() => {
    if (tab === 'folders' && edDoc) return { k: 'doc', id: edDoc.id, title: edDoc.title, type: edDoc.type, pages: [edDoc.page || 1] };
    if (tab === 'folders' && typeof fview === 'number') { const fo = folders.find(x => x.id === fview); return fo ? { k: 'folder', id: fo.id, title: fo.name } : null; }
    if (tab === 'cards' && deckV && !deckV.isNew) return { k: 'deck', id: deckV.name || '', title: deckV.name || tr("Без набору") };
    return null;
  })();
  const assistant = side => <Assistant side={side} wide={!side && (rc === 'l' || rc === 'xl')} secCtx={side ? secCtx : null} onClose={() => setAiOpen(false)} chats={chats} setChats={setChats} curId={chatCur} setCurId={setChatCur}
    call={callAI} buildState={buildState} apply={applyAI} undo={doUndo} items={items} notes={notes} cards={cards} folders={folders} lastMat={lastMat}
    pending={aiPend} clearPending={() => setAiPend(null)} onReview={() => { setTab('cards'); setDeckV(null); startRev(null); }} onOpenRef={openRef}
    rev={{ n: revQ.list.length, decks: [...new Set(revQ.list.map(c => c.deck || ''))] }} exam={nextExam ? { t: nextExam.t, days: daysTo(nextExam.due, today) } : null} onExamPlan={() => nextExam && planExam(nextExam)}
    on401={() => { setAiOpen(false); setTab('set'); }} />;
  // кнопка «Помічник» у шапці розділу (лише вікно ≥768; на телефоні Помічник — вкладка)
  const aiBtn = <button className={'hd-ai' + (aiOpen ? ' on' : '')} onClick={() => setAiOpen(!aiOpen)} aria-pressed={aiOpen} aria-label={tr("Помічник")} title={tr("Помічник")}>
    <Icon n="ai1" s={20} /><span className="hd-ai-l">{tr("Помічник")}</span></button>;

  // Швидкий ввід: спершу ШІ (mode: parse); якщо ШІ недоступний (немає ключа, 401, 502, офлайн, мережа) —
  // локальний розбір qparse.js і те саме превʼю з позначкою «Розібрано без ШІ — перевірте». Технічні деталі — лише в консоль.
  async function quickAdd() {
    const text = qa.trim();
    if (!text || qaBusy) return;
    setQaBusy(true); setQaMsg(''); setPreview(null);
    const local = why => {
      const a = localParse(text, new Date());
      if (a) setPreview({ actions: [a], reply: '', local: true, why });
      else setQaMsg(tr("Не вдалося розібрати запис. Відкрийте повну форму й заповніть поля."));
    };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { local('offline'); setQaBusy(false); return; }
    try {
      const raw = await callAI({ mode: 'parse', messages: [{ role: 'user', text }], ctx: makeCtx() });
      const { reply, actions } = parseAI(raw);
      if (actions.length) setPreview({ actions, reply });
      else setQaMsg(reply || tr("Не вдалося розібрати. Уточніть дату і час."));
    } catch (e) {
      if (e && e.name === 'AbortError') { setQaBusy(false); return; }
      console.warn('[quick add] ШІ недоступний, локальний розбір:', e && (e.detail || e.message));
      local(e && e.code === 401 ? 'pass' : 'ai');
    }
    setQaBusy(false);
  }
  // превʼю локального розбору → повна форма з підставленими полями (щоб виправити)
  const editPreview = a => {
    if (!a) return;
    const ev2 = a.type === 'add_event';
    sheetPrev.current = sheetPrev.current || document.activeElement;
    setF({ ...EMPTY, kind: ev2 ? 'event' : 'task', t: a.t || '', area: a.area || 'study', h: String(a.h || ''), due: (ev2 ? a.date : a.due) || '', time: ev2 ? a.time || '' : '', repeat: a.repeat || 'none' });
    setPreview(null); setQa(''); setQaMsg(''); setMore(true); setSheet('new');
  };
  // «Більше полів» зі швидкого додавання на «Сьогодні»: повна форма з розібраними полями
  const openFromQuick = r => {
    sheetPrev.current = document.activeElement;
    if (!r) { openNew(true); return; }
    setF({ ...EMPTY, kind: r.ev ? 'event' : 'task', t: r.t || '', area: r.area || 'study', h: String(r.h || ''), due: r.date || '', time: r.time || '', repeat: r.repeat || 'none', pri: r.pri || 1, folder: r.folder === '' || r.folder == null ? '' : r.folder });
    setMore(true); setSheet('new');
  };
  const markNew = id => { setNewIds(x => new Set([...x, id])); setTimeout(() => setNewIds(x => { const n = new Set(x); n.delete(id); return n; }), 2000); };
  const confirmPreview = () => {
    const cur = stRef.current; const res = applyActions(preview.actions, cur);
    if (res.n) { setUndo(cur); applySt(res.st); }
    setPreview(null); setQa('');
  };
  const nm = id => { const i = items.find(x => x.id === Number(id)); return i ? '«' + i.t + '»' : tr("задачу"); };
  const act2text = a => {
    if (a.type === 'add_event') return tr("Подія: ") + a.t + ', ' + (isDate(a.date) ? dm(a.date) : '?') + tr(" о ") + (a.time || '09:00') + (a.repeat && a.repeat !== 'none' ? ', ' + tr(REPS[a.repeat]) : '');
    if (a.type === 'add_task') return tr("Задача: ") + a.t + ', ' + (Number(a.h) > 0 ? a.h : 1) + tr(" год") + (isDate(a.due) ? tr(", до ") + dm(a.due) : '') + (a.repeat && a.repeat !== 'none' ? ', ' + tr(REPS[a.repeat]) : '');
    if (a.type === 'update_task') return tr("Змінити ") + nm(a.id);
    if (a.type === 'complete_task') return tr("Виконано: ") + nm(a.id);
    if (a.type === 'delete_task') return tr("Видалити ") + nm(a.id);
    if (a.type === 'add_exam') return (examHasWord(a.t) ? '' : tr("Іспит") + ': ') + a.t + ', ' + (isDate(a.date) ? dm(a.date) : '?') + (isTime(a.time) ? tr(" о ") + a.time : '');
    if (a.type === 'add_note') return tr("Нотатка");
    if (a.type === 'add_cards') return tr("Картки: ") + ((a.cards || []).length);
    return tr("Зміна налаштувань");
  };

  // джерело тесту: тема (як раніше) / текстова нотатка / набір карток (ctx.cards); складність — ctx.level
  async function createTest() {
    if (tbusy) return;
    const n = Number(tcfg.n) || 10, ctx = { n, kind: tcfg.kind, level: tcfg.level };
    let text = '', title = '', images = null, labels = null, docSrc = null;
    if (tcfg.src === 'mat' && selDoc) {
      // зошит / дошка / фото: обрані сторінки (до 4) ідуть зображеннями, як у Помічнику; PDF (до 10) — текстом сторінок
      const pages = (tcfg.pages || []).filter(n => n >= 1 && n <= docPages(selDoc)).slice(0, pageMax(selDoc));
      if (!pages.length) return;
      setTbusy(true); setTmsg('');
      const r = await docMaterial(selDoc.id, pages).catch(() => null);
      if (!r || !r.nums.length) { setTbusy(false); setTmsg(tr("Не вдалося підготувати сторінки. Відкрийте зошит і спробуйте ще раз.")); return; }
      title = String(selDoc.title || tr("Зошит")).slice(0, 40);
      const mo = materialOf(r, title);
      if (mo.images.length) { images = mo.images; labels = mo.labels; }
      ctx.material = mo.material;
      text = tr("Склади тест за цими сторінками") + ': ' + title + ', ' + tr("с.") + ' ' + r.nums.join(', ');
      docSrc = { k: 'doc', id: selDoc.id, title, pages: r.nums };
    }
    else if (tcfg.src === 'mat') { const nt = notes.find(x => String(x.id) === String(tcfg.mat)); if (!nt || !nt.text.trim()) return; text = nt.text.slice(0, 15000); title = nt.text.trim().split('\n')[0].slice(0, 40); }
    else if (tcfg.src === 'deck') { if (tcfg.deck == null) return; const dc = cards.filter(c => (c.deck || '') === tcfg.deck); if (!dc.length) return; ctx.cards = dc.slice(0, 200).map(({ q, a }) => ({ q, a })); title = tcfg.deck || tr("Без набору"); text = tr("Тест за набором карток: ") + title; }
    else { if (!tcfg.topic.trim()) return; text = tcfg.topic; title = tcfg.topic.trim().slice(0, 40); }
    setTbusy(true); setTmsg('');
    try {
      const raw = await callAI({ mode: 'quiz', messages: [{ role: 'user', text, ...(images ? { images, imageLabels: labels } : {}) }], ctx });
      const q = parseQuiz(raw);
      if (!q) throw new Error(tr("ШІ повернув тест у неправильному форматі. Спробуйте ще раз."));
      // src — звідки тест (для «Поясни»: той самий матеріал іде в контекст пояснення; для зошита — ті самі сторінки)
      const src = docSrc || (tcfg.src === 'mat' ? { k: 'note', id: Number(tcfg.mat) } : tcfg.src === 'deck' ? { k: 'deck', id: tcfg.deck } : { k: 'topic', topic: tcfg.topic.trim().slice(0, 200) });
      const t = { id: Date.now(), title: q.title || title, qs: q.questions, ans: {}, grades: {}, done: false, created: Date.now(), src };
      setTests([t, ...tests]); setTview(t.id); setQi(0); setTestOpen(false);
    } catch (e) { setTmsg(e.message); }
    setTbusy(false);
  }
  const patchTest = (id, p) => setTests(tests.map(t => t.id === id ? { ...t, ...p } : t));
  const setAns = (t, i, v) => patchTest(t.id, { ans: { ...t.ans, [i]: v } });
  async function gradeOpen(t) {
    if (tbusy) return;
    const list = t.qs.map((q, i) => ({ i, q: q.q, ref: q.answer, user: t.ans[i] || '' })).filter((x, j) => t.qs[j].type === 'open' && x.user.trim() && !(t.grades && t.grades[x.i]));
    if (!list.length) return;
    setTbusy(true); setTmsg('');
    try {
      const raw = await callAI({ mode: 'grade', messages: [{ role: 'user', text: JSON.stringify(list) }], ctx: {} });
      const o = JSON.parse(clean(raw)); const g = { ...(t.grades || {}) };
      (o.grades || []).forEach(x => { const i = Number(x.i); if (t.qs[i]) g[i] = { score: Math.min(1, Math.max(0, Number(x.score) || 0)), comment: String(x.comment || '') }; });
      patchTest(t.id, { grades: g });
    } catch (e) { setTmsg(tr("Не вдалося оцінити відповіді. Спробуйте ще раз.")); }
    setTbusy(false);
  }
  // «Картки з помилок»: спершу превʼю (чекбокси + вибір набору), потім створення з тостом «Скасувати»
  const cardsFromTest = t => {
    const bad = t.qs.map((q, i) => ({ q, i })).filter(({ q, i }) => okOf(t, q, i) !== true);
    if (!bad.length) { setTmsg(tr("Помилок немає, картки не потрібні.")); return; }
    const rows = bad.map(({ q }) => ({ q: q.q, a: (q.type === 'choice' ? q.options[q.answer] : q.answer) + (q.explain ? '\n' + q.explain : ''), on: true }));
    const has = decks.some(d => d.name === t.title);
    setCtp({ tid: t.id, rows, deck: has ? 'd:' + t.title : 'new', draft: has ? '' : t.title });
  };
  const confirmCtp = () => {
    if (!ctp) return;
    const deck = ctp.deck === 'new' ? ctp.draft.trim() : ctp.deck.slice(2);
    const sel = ctp.rows.filter(r => r.on); if (!sel.length || (ctp.deck === 'new' && !deck)) return;
    const t0 = Date.now(), add = sel.map((r, k) => ({ id: t0 + k, deck, q: r.q, a: r.a, seq: t0 + k, ...newCardFields(t0) }));
    const ids = new Set(add.map(x => x.id));
    setCards(cs => [...cs, ...add]); setCtp(null); setTmsg('');
    setToast({ text: tr("Додано") + ' ' + add.length + ' ' + plural(add.length, "картку", "картки", "карток") + ' · ' + deckName(deck), undo: () => setCards(cs => cs.filter(c => !ids.has(c.id))) });
  };
  // «Поясни»: коротке пояснення помилки від ШІ (режим explain), зберігається в тесті (t.expl[i])
  async function explainQ(t, i) {
    const key = t.id + ':' + i; if (xbusy[key] === 'busy') return;
    setXopen(o => ({ ...o, [key]: true })); setXbusy(b => ({ ...b, [key]: 'busy' }));
    const q = t.qs[i];
    const ctx = { q: q.q, correct: q.type === 'choice' ? q.options[q.answer] : q.answer, user: q.type === 'choice' ? (t.ans[i] != null ? q.options[t.ans[i]] : '') : (t.ans[i] || ''), options: q.type === 'choice' ? q.options : undefined, note: q.explain || '', topic: t.src && t.src.k === 'topic' ? t.src.topic : t.title };
    if (t.src && t.src.k === 'note') { const nt = notes.find(x => String(x.id) === String(t.src.id)); if (nt && nt.text.trim()) ctx.material = { kind: 'note', title: noteTitle(nt), text: nt.text.slice(0, 15000) }; }
    if (t.src && t.src.k === 'deck') { const dc = cards.filter(c => (c.deck || '') === t.src.id).slice(0, 200).map(({ q, a }) => ({ q, a })); if (dc.length) ctx.material = { kind: 'deck', title: deckName(t.src.id), cards: dc }; }
    let msg = { role: 'user', text: tr("Поясни мою помилку.") };
    if (t.src && t.src.k === 'doc') {
      // тест із зошита: ті самі сторінки знову йдуть до ШІ (якщо зошит ще існує): зображеннями, а PDF — текстом
      const r = await docMaterial(t.src.id, t.src.pages || [1]).catch(() => null);
      if (r && r.nums.length) { const mo = materialOf(r, t.src.title || r.title); ctx.material = mo.material; if (mo.images.length) msg = { ...msg, images: mo.images, imageLabels: mo.labels }; }
    }
    try {
      let raf = 0; const onRaw = r => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setXlive(o => ({ ...o, [key]: liveOf(r) }))); };
      const raw = await callAI({ mode: 'explain', messages: [msg], ctx }, undefined, onRaw).finally(() => cancelAnimationFrame(raf));
      const text = parseAI(raw).reply.trim();
      if (!text) throw new Error('empty');
      setTests(ts => ts.map(x => (x.id === t.id ? { ...x, expl: { ...(x.expl || {}), [i]: text } } : x)));
      setXbusy(b => { const n = { ...b }; delete n[key]; return n; });
    } catch (e) { setXbusy(b => ({ ...b, [key]: e && e.code === 401 ? 'e401' : 'err' })); }
    setXlive(o => { const n = { ...o }; delete n[key]; return n; });
  }

  const exRow = i => (
    <button className="exr" key={'x' + i.id} onClick={() => setExV(i.id)}>
      <span className="dia" role="img" aria-label={tr("іспит")} />
      <span className="exr-b"><span className="exr-t">{examHasWord(i.t) ? i.t : tr("Іспит") + ': ' + i.t}</span><span className="exr-m">{cap1(new Date(i.due + 'T00:00:00').toLocaleDateString(loc(), { weekday: 'short', day: 'numeric', month: 'short' }))}{i.time ? ', ' + i.time : ''} · {exWhen(i)}</span></span>
      <Icon n="chevR" s={18} />
    </button>);
  // «Усі» на iPad l/xl — список + деталь: рядок вибирає запис замість аркуша правки
  const mdAll = pv === 'all' && win !== 'c' && (rc === 'l' || rc === 'xl');
  const editRow = i => (mdAll && i.src !== 'ical' ? pickAll(i) : openEdit(i));
  const row = i => isExam(i) ? exRow(i) : (
    <div className={'it' + (i.done ? ' done' : '') + (mdAll && allSel === i.id ? ' it-on' : '')} key={i.id}>
      {isEv(i) ? <span className="evt num" aria-hidden="true">{i.time || '—'}</span> : <Ck label={i.t} checked={isRep(i) ? (i.doneDates || []).includes(today) : !!i.done} onChange={() => tog(i.id, today)} />}
      <div className="b" role="button" tabIndex={0} aria-current={mdAll && allSel === i.id ? 'true' : undefined} onClick={() => editRow(i)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); editRow(i); } }}><div className="t">{i.t}</div>
        <div className="meta"><span className="tcat"><span className={'tdot c-' + (AREA[i.area] ? i.area : 'personal')} aria-hidden="true" />{tr(AREA[i.area])}</span>
          {isEv(i) ? <span className="num">{i.due && !isRep(i) ? dm(i.due) + ' ' : ''}{i.time}{Number(i.h) > 0 ? ' · ' + fmtDur(Number(i.h) * 60) : ''}{i.cancelled ? ' · ' + tr("скасовано") : ''}</span> : <span className="num">{fmtDur((Number(i.h) || 1) * 60)}</span>}
          {!isEv(i) && !isRep(i) && i.due && <span className={!i.done && i.due < today ? 'late' : ''}>{tr("до ")}{dm(i.due)}</span>}
          {isRep(i) && <span>{tr(REPS[i.repeat])}{isDate(i.until) ? (i.until < today ? ' · ' + tr("завершено") + ' ' + dm(i.until) : ' ' + tr("до ") + dm(i.until)) : ''}</span>}{i.pri === 2 && <span className="late">{tr("Важливо")}</span>}</div>
        {i.note && <div className="note">{i.note}</div>}</div>
    </div>);
  const section = (title, list) => list.length > 0 && <div className="card"><div className="sec">{title}</div>{list.map(row)}</div>;

  const oneOff = items.filter(i => !isEv(i) && !isRep(i));
  const open = openTasks(items); // відкриті разові задачі — те саме визначення, що й у Помічнику (plan.js)
  const byDue = (a, b) => a.due.localeCompare(b.due);
  const overdue = open.filter(i => i.due && i.due < today).sort(byDue);
  const soon = open.filter(i => i.due && i.due >= today).sort(byDue);
  const nodue = open.filter(i => !i.due);
  const doneList = oneOff.filter(i => i.done);
  const upEv = items.filter(i => isEv(i) && !isRep(i) && i.due >= today).sort((a, b) => (a.due + (a.time || '')).localeCompare(b.due + (b.time || '')));
  const repList = items.filter(isRep);
  const exOn = d => items.filter(i => isExam(i) && i.due === d);
  const evOn = d => items.filter(i => isEv(i) && !isExam(i) && occurs(i, d)).sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  const doneToday = items.filter(i => !isEv(i) && ((i.done && i.doneAt === today) || (i.doneDates || []).includes(today))).length;
  const openH = open.reduce((s, i) => s + i.h, 0);
  const dayPlan = plan.days.find(d => d.date === selDate);
  const doneOnDay = oneOff.filter(i => i.done && i.doneAt === selDate);
  const shiftDay = n => { const d = new Date(selDate + 'T00:00:00'); d.setDate(d.getDate() + n); setSel(ymd(d) === today ? '' : ymd(d)); };
  const dateStr = now.toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long' });
  const selLabel = new Date(selDate + 'T00:00:00').toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long' });
  // Навчання: черга інтервального повторення (srs.js). «До повторення» = due ≤ зараз + нові в межах ліміту на день.
  const newLim = Number.isFinite(Number(ui.newPerDay)) && Number(ui.newPerDay) >= 0 ? Number(ui.newPerDay) : NEW_PER_DAY;
  const nowTs = now.getTime();
  const revQ = srsQueue(cards, { now: nowTs, limit: newLim });
  const addCard = deck => { if (!cq.trim() || !ca.trim()) return false; const id = Date.now(); setCards([...cards, { id, deck, q: cq.trim(), a: ca.trim(), seq: id, ...newCardFields(id) }]); setCq(''); setCa(''); return true; };
  const deckName = d => d || tr("Без набору");
  const deckColF = name => { const fo = folders.find(f => String(f.name).trim().toLowerCase() === String(name || '').trim().toLowerCase()); const k = fo ? colorKey(fo.color) : null; return k && SOLID[k] ? SOLID[k] : deckCol(name); };
  const decks = (() => {
    const m = new Map();
    for (const c of cards) { const k = c.deck || ''; if (!m.has(k)) m.set(k, { name: k, all: 0, learned: 0, left: 0 }); const o = m.get(k); o.all++; if (isLearned(c)) o.learned++; }
    for (const o of m.values()) o.left = srsQueue(cards, { deck: o.name, now: nowTs, limit: newLim }).list.length;
    return [...m.values()].sort((a, b) => b.left - a.left || deckName(a.name).localeCompare(deckName(b.name), loc()));
  })();
  // «Наступні — завтра (N)»
  const nextStr = nx => {
    if (!nx) return '';
    const d = new Date(nx.ts), t1 = new Date(nowTs); t1.setHours(0, 0, 0, 0); t1.setDate(t1.getDate() + 1);
    const when = nx.sameDay ? tr("сьогодні о") + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) : ymd(d) === ymd(t1) ? tr("завтра") : d.toLocaleDateString(loc(), { day: 'numeric', month: 'long' });
    return tr("Наступні —") + ' ' + when + ' (' + nx.n + ')';
  };
  const ivLabel = ms => { const [n, u] = ivParts(ms); const ns = String(n).replace('.', ','); return u === 'min' ? ns + ' ' + tr("хв") : u === 'h' ? ns + ' ' + tr("год") : u === 'd' ? ns + ' ' + plural(n, "день", "дні", "днів") : u === 'mo' ? ns + ' ' + tr("міс.") : ns + ' ' + tr("р."); };
  // Іспити: найближчі (сьогодні й далі)
  const exams = items.filter(i => isExam(i) && i.due >= today).sort((a, b) => (a.due + (a.time || '')).localeCompare(b.due + (b.time || '')));
  const nextExam = exams.find(e => daysTo(e.due, today) <= 30) || null;
  const exWhen = e => { const n = daysTo(e.due, today); return n === 0 ? tr("сьогодні") : n === 1 ? tr("завтра") : n < 0 ? tr("минув") : getLang() === 'de' ? 'in ' + n + (n === 1 ? ' Tag' : ' Tagen') : 'через ' + n + ' ' + plural(n, "день", "дні", "днів"); };
  const planExam = e => {
    const n = daysTo(e.due, today), fo = folders.find(x => x.id === e.folder);
    const text = tr("Склади план підготовки до іспиту") + ' «' + e.t + '» (' + dm(e.due) + (e.time ? ' ' + e.time : '') + ', ' + exWhen(e) + '). ' + tr("Розподіли підготовку по днях до іспиту з урахуванням моїх годин на день і вже запланованих задач; останній день перед іспитом — повторення.");
    setExV(null); toAI({ text, send: true, ctx: fo ? { k: 'folder', id: fo.id, title: fo.name } : null });
  };
  const nCards = n => n + ' ' + plural(n, "картка", "картки", "карток");
  const nQs = n => n + ' ' + plural(n, "питання", "питання", "питань");
  const textNotes = notes.filter(n => n.text && n.text.trim()).sort((a, b) => (b.upd || 0) - (a.upd || 0));
  const noteTitle = n => n.text.trim().split('\n')[0].slice(0, 50);
  const selNote = textNotes.find(n => String(n.id) === String(tcfg.mat));
  // «З матеріалу»: текстова нотатка (mat = id) або зошит / дошка / фото (mat = 'd:' + id, pages — до 4 сторінок)
  const pageDocs = [...docMeta].sort((a, b) => (b.upd || 0) - (a.upd || 0));
  const docPages = d => Math.max(1, Number(d && d.pageCount) || 1);
  const pageMax = d => (d && d.type === 'pdf' ? TEXT_PAGES : 4); // PDF іде текстом — сторінок можна більше
  const selDoc = String(tcfg.mat || '').startsWith('d:') ? pageDocs.find(d => 'd:' + d.id === tcfg.mat) || null : null;
  const selPages = selDoc ? (tcfg.pages || []).filter(n => n >= 1 && n <= docPages(selDoc)) : [];
  const hasMats = textNotes.length > 0 || pageDocs.length > 0;
  const srcReady = tcfg.src === 'mat' ? (selDoc ? selPages.length > 0 : !!selNote) :tcfg.src === 'deck' ? tcfg.deck != null && decks.some(d => d.name === tcfg.deck) : !!tcfg.topic.trim();
  const startRev = (deck, mode = 'srs') => { setRev({ deck, mode, i: 0, n: 0 }); setShow(false); };
  const newDeck = () => { setDeckV({ name: '', isNew: true, draft: '' }); setCq(''); setCa(''); setCed(null); setDkDel(false); };
  const openDeck = name => { setDeckV({ name }); setCq(''); setCa(''); setCed(null); setDkDel(false); };

  const cm = calM == null ? now.getFullYear() * 12 + now.getMonth() : calM;
  const cy = Math.floor(cm / 12), cmo = cm % 12;
  const offset = (new Date(cy, cmo, 1).getDay() + 6) % 7;
  const cells = [...Array(offset).fill(null), ...Array.from({ length: new Date(cy, cmo + 1, 0).getDate() }, (_, k) => cy + '-' + pad(cmo + 1) + '-' + pad(k + 1))];
  const planDays = {}; plan.days.forEach(d => { if (d.blocks.length) planDays[d.date] = true; });
  const hasDot = d => planDays[d] || evOn(d).length > 0 || open.some(i => i.due === d);
  const hasEx = d => exOn(d).length > 0;
  // Місяць на iPad: скільки назв уміщається в клітинку за класом області (s — крапки, як на телефоні)
  const wideCal = win !== 'c';
  const mCnt = rc === 'xl' ? 3 : rc === 'l' ? 2 : rc === 'm' ? 1 : 0;
  // задачі дня: разові з терміном цього дня + повторювані, що припадають на нього
  const dayTasksOn = d => items.filter(i => !isEv(i) && (isRep(i) ? occurs(i, d) : i.due === d)).sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
  const dayEntries = d => [
    ...exOn(d).map(e => ({ k: 'exam', id: 'x' + e.id, t: e.t, time: e.time || '' })),
    ...evOn(d).map(e => ({ k: 'ev', id: 'e' + e.id, t: e.t, time: e.time || '', area: e.area })),
    ...dayTasksOn(d).filter(i => !(isRep(i) ? (i.doneDates || []).includes(d) : i.done)).map(i => ({ k: 'task', id: 't' + i.id, t: i.t, area: i.area }))
  ];
  const monthRaw = new Date(cy, cmo, 1).toLocaleDateString(loc(), { month: 'long', year: 'numeric' });
  const monthName = (monthRaw.charAt(0).toUpperCase() + monthRaw.slice(1)).replace(/\s*р\.$/, ''); // «Листопад 2026»: велика лише перша літера, без «р.» (макет)
  const tt = tests.find(t => t.id === tview);
  const ev = f.kind === 'event';
  const exm = f.kind === 'exam';

  // ===== План · День: шкала часу та «Ще на сьогодні» (лише подання, дані й планувальник не змінюються) =====
  const addD = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
  const cap1 = s => s.charAt(0).toUpperCase() + s.slice(1);
  const isToday = selDate === today;
  const selObj = new Date(selDate + 'T00:00:00');
  const relDay = isToday ? tr("Сьогодні") : selDate === addD(today, 1) ? tr("Завтра") : selDate === addD(today, -1) ? tr("Вчора") : '';
  const dayTitle = relDay || selObj.toLocaleDateString(loc(), { day: 'numeric', month: 'long' });
  const dayShort = cap1(selObj.toLocaleDateString(loc(), { weekday: 'long' })) + ' · ' + dm(selDate);
  const timedTasks = items.filter(i => !isEv(i) && isTime(i.time) && (isRep(i) ? occurs(i, selDate) : i.due === selDate));
  const timedIds = new Set(timedTasks.map(i => i.id));
  const tlRaw = [
    ...exOn(selDate).filter(e => isTime(e.time)).map(e => { const s = toMin(e.time); return { kind: 'exam', id: e.id, t: e.t, area: 'study', s, e: Math.min(24 * 60, s + Math.max(15, Math.round((Number(e.h) || 2) * 60))) }; }),
    ...evOn(selDate).map(e => { const s = toMin(isTime(e.time) ? e.time : '09:00'); return { kind: 'event', id: e.id, t: e.t, area: e.area, rep: isRep(e), s, e: Math.min(24 * 60, s + Math.max(15, Math.round((Number(e.h) || 1) * 60))) }; }),
    ...timedTasks.map(i => { const s = toMin(i.time); return { kind: 'task', id: i.id, t: i.t, area: i.area, rep: isRep(i), done: isRep(i) ? (i.doneDates || []).includes(selDate) : !!i.done, s, e: Math.min(24 * 60, s + Math.max(15, Math.round((Number(i.h) || 1) * 60))) }; })
  ].sort((a, b) => a.s - b.s || b.e - a.e);
  // перекриття: блоки, що накладаються в часі, ділять ширину на колонки (візуальний мінімум блоку ≈ 40 хв через висоту 44px)
  const tlItems = (() => {
    const out = []; let grp = [], cols = [], maxE = -1;
    const flush = () => { grp.forEach(x => { x.n = cols.length; }); grp = []; cols = []; };
    for (const b of tlRaw) {
      const ve = Math.max(b.e, b.s + 40);
      if (b.s >= maxE) { flush(); maxE = -1; }
      let c = cols.findIndex(end => end <= b.s);
      if (c < 0) { c = cols.length; cols.push(ve); } else cols[c] = ve;
      const o = { ...b, col: c }; grp.push(o); out.push(o); maxE = Math.max(maxE, ve);
    }
    flush(); return out;
  })();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  // для сьогодні шкала містить поточну годину (з 6:00 до 24:00), щоб лінія «зараз» була видна; уночі шкала не розтягується
  // порожня шкала: робочі години 8:00–22:00 (події поза ними розширюють шкалу як і раніше)
  const dayWinS = Math.floor(Number(String(day.dayWin[selObj.getDay()].s).slice(0, 2)));
  const tlH0 = Math.max(0, Math.min(dayWinS, ...(isToday && now.getHours() >= 6 ? [now.getHours()] : []), ...tlItems.map(b => Math.floor(b.s / 60))));
  const tlH1 = Math.min(24, Math.max(22, tlH0 + 1, ...(isToday ? [now.getHours() + 1] : []), ...tlItems.map(b => Math.ceil(b.e / 60))));
  const showNow = isToday && nowMin >= tlH0 * 60 && nowMin <= tlH1 * 60;
  const hhPos = m => 'calc(var(--hh) * ' + ((m - tlH0 * 60) / 60).toFixed(4) + ')';
  const moreList = [
    ...Object.values((dayPlan ? dayPlan.blocks : []).filter(b => !timedIds.has(b.id) && !b.fixed).reduce((m, b) => { m[b.id] = m[b.id] ? { ...m[b.id], h: m[b.id].h + b.h } : { ...b }; return m; }, {})).map(b => { const it = items.find(x => x.id === b.id) || {}; return { id: b.id, t: b.t, h: b.h, area: b.area, rep: !!b.rep, repeat: it.repeat, done: !!b.done, pri: it.pri || 1, due: it.due || '' }; }),
    ...oneOff.filter(i => i.done && i.doneAt === selDate && !timedIds.has(i.id)).map(i => ({ id: i.id, t: i.t, h: i.h, area: i.area, rep: false, done: true, pri: i.pri || 1, due: i.due || '' }))
  ];
  const moreH = moreList.filter(x => !x.done).reduce((s, x) => s + (Number(x.h) || 0), 0);
  // «Не вміщується в план» (без прострочених: вони окремо в «Прострочено», щоб задача не стояла двічі)
  const lateList = isToday ? plan.late.filter(l => !l.overdue).map(l => ({ ...l, it: items.find(x => x.id === l.id) })).filter(l => l.it) : [];
  // «Виконано X з Y»: усі задачі (не події), показані на екрані дня, — одна функція dayCount (plan.js)
  const dayTasks = [...tlItems.filter(b => b.kind === 'task'), ...moreList, ...(isToday ? [...overdue, ...lateList.map(l => l.it)] : [])];
  const { done: dayDone, total: dayTotal } = dayCount(dayTasks);
  const dayExNT = exOn(selDate).filter(e => !isTime(e.time)); // іспити без часу — картка над шкалою
  const dayEmpty = !tlItems.length && !moreList.length && !dayExNT.length && !(isToday && (overdue.length || lateList.length));
  // варіант B: ємність дня мінус зайнятий подіями час
  
  const MORE_N = 3; // на телефоні й iPad-портреті «Ще на сьогодні» згорнуто до 3 рядків
  const moreClip = !moreAll && moreList.length > MORE_N + 1;
  const moreMeta = x => [r1(Number(x.h) || 0) + tr(" год"), x.pri === 2 ? tr("важлива") : '', x.rep && x.repeat ? tr(REPS[x.repeat]) : '', !x.rep && x.due && x.due !== selDate ? tr("до ") + dm(x.due) : ''].filter(Boolean).join(' · ');

  // ===== План · Усі: групи за датою =====
  const tomorrow = addD(today, 1);
  const weekEnd = addD(today, 6 - (now.getDay() + 6) % 7);
  const byWhen = (a, b) => ((a.due || '') + (a.time || '')).localeCompare((b.due || '') + (b.time || ''));
  // «Усі» — задачі й разові ручні події; уроки з розкладу (src:'ical') живуть у Плані, щоб не засипати список
  const recs = [...open, ...items.filter(i => isEv(i) && !isExam(i) && !isRep(i) && i.src !== 'ical' && i.due >= today)].sort(byWhen);
  const allGroups = [
    [tr("Іспити"), exams],
    [tr("Прострочені"), recs.filter(i => i.due && i.due < today), true],
    [tr("Сьогодні"), recs.filter(i => i.due === today)],
    [tr("Завтра"), recs.filter(i => i.due === tomorrow)],
    [tr("Цей тиждень"), recs.filter(i => i.due > tomorrow && i.due <= weekEnd)],
    [tr("Пізніше"), recs.filter(i => i.due > weekEnd && i.due > tomorrow)],
    [tr("Без дати"), recs.filter(i => !i.due)],
    [tr("Повторювані"), repList]
  ];
  const doneSorted = [...doneList].sort((a, b) => (b.doneAt || '').localeCompare(a.doneAt || ''));

  // ===== Форма запису на iPad (вікно ≥768): видимі підписи «підпис зліва 160 — поле справа» (ipad-layout-spec 10, I19) =====
  // fv/setFv — стан форми (аркуш: f; деталь «Усі»: af). Телефон використовує колишню форму без змін.
  const formRows = (fv, setFv, idp, focus) => {
    const fe = fv.kind === 'event', fx = fv.kind === 'exam', set = p => setFv({ ...fv, ...p });
    const d0 = fv.due || selDate, badU = fv.repeat !== 'none' && isDate(fv.until) && fv.until < d0;
    const R = (id, label, field, hint) => <div className="frow" key={id}><label className="frow-l" htmlFor={idp + id}>{label}</label><div className="frow-f">{field}{hint}</div></div>;
    return <div className="fform">
      <div className="frow"><span className="frow-l" id={idp + 'kind'}>{tr("Тип")}</span><div className="frow-f"><div className="seg" role="group" aria-labelledby={idp + 'kind'}>
        {[['task', tr("Задача")], ['event', tr("Подія")], ['exam', tr("Іспит")]].map(([k, n]) => <button key={k} className={fv.kind === k ? 'on' : ''} aria-pressed={fv.kind === k} onClick={() => set({ kind: k })}>{n}</button>)}</div></div></div>
      {R('t', fx ? tr("Предмет") : tr("Назва"), <input id={idp + 't'} autoFocus={focus} aria-invalid={idp === 'af-' && !fv.t.trim() ? true : undefined} aria-describedby={idp === 'af-' && !fv.t.trim() ? idp + 't-e' : undefined} placeholder={fx ? tr("Наприклад: Анатомія") : fe ? tr("Наприклад: стоматолог") : tr("Що потрібно зробити або вивчити")} value={fv.t} onChange={e => set({ t: e.target.value })} />, idp === 'af-' && !fv.t.trim() ? <p className="hint err" id={idp + 't-e'} role="alert">{fx ? tr("Предмет не може бути порожнім — зміни не збережено.") : tr("Назва не може бути порожньою — зміни не збережено.")}</p> : null)}
      {!fx && R('area', tr("Категорія"), <select id={idp + 'area'} value={fv.area} onChange={e => set({ area: e.target.value })}>{Object.entries(AREA).map(([k, v]) => <option key={k} value={k}>{tr(v)}</option>)}</select>)}
      {R('due', tr("Дата"), <input id={idp + 'due'} type="date" value={fv.due} aria-invalid={fx && !isDate(fv.due) ? true : undefined} aria-describedby={fx && !isDate(fv.due) ? idp + 'due-h' : undefined} onChange={e => set({ due: e.target.value })} />, fx && !isDate(fv.due) ? <p className={'hint' + (idp === 'af-' ? ' err' : '')} id={idp + 'due-h'}>{tr("Вкажіть дату іспиту.")}{idp === 'af-' ? ' ' + tr("Без дати зміни не зберігаються.") : ''}</p> : null)}
      {R('time', fe ? tr("Час") : tr("Час (необов’язково)"), <input id={idp + 'time'} type="time" value={fv.time} onChange={e => set({ time: e.target.value })} />)}
      {!fx && R('h', fe ? tr("Тривалість") : tr("Потрібно часу"), <span className="fsuf"><input id={idp + 'h'} type="number" min="0.5" step="0.5" value={fv.h} onChange={e => set({ h: e.target.value })} /><span>{tr(" год").trim()}</span></span>)}
      {!fe && !fx && R('pri', tr("Важливість"), <select id={idp + 'pri'} value={fv.pri} onChange={e => set({ pri: e.target.value })}><option value={1}>{tr("Звичайна")}</option><option value={2}>{tr("Важлива")}</option></select>)}
      {!fx && R('rep', tr("Повтор"), <select id={idp + 'rep'} value={fv.repeat} onChange={e => set({ repeat: e.target.value })}>{Object.entries(REP).map(([k, v]) => <option key={k} value={k}>{tr(v)}</option>)}</select>)}
      {!fx && fv.repeat !== 'none' && R('until', tr("До дати"), <input id={idp + 'until'} type="date" min={d0} value={fv.until || ''} onChange={e => set({ until: e.target.value })} aria-describedby={idp + 'until-h'} aria-invalid={badU || undefined} />,
        <p className={'hint' + (badU ? ' err' : '')} id={idp + 'until-h'}>{badU ? tr("Дата закінчення раніше за початок повтору.") : tr("Після цієї дати запис не показується й не планується.")}</p>)}
      {folders.length > 0 && R('fold', tr("Папка"), <select id={idp + 'fold'} value={fv.folder} onChange={e => set({ folder: e.target.value })}><option value="">{tr("Без папки")}</option>{folders.map(fo => <option key={fo.id} value={fo.id}>{folderPath(folders, fo.id)}</option>)}</select>)}
      {R('note', tr("Нотатка"), <textarea id={idp + 'note'} rows={2} placeholder={fx ? tr("Наприклад: аудиторія, що взяти з собою") : tr("Необов’язково")} value={fv.note} onChange={e => set({ note: e.target.value })} />)}
    </div>;
  };
  // шапка форми на iPad: «Скасувати — заголовок — Готово» (I15): основна дія завжди над клавіатурою
  const formHead = (id, title, onCancel, doneLabel, onDone, canDone) => <div className="fhd">
    <button className="fhd-b" onClick={onCancel}>{tr("Скасувати")}</button>
    <h2 id={id}>{title}</h2>
    {doneLabel ? <button className="fhd-b pri" onClick={onDone} disabled={!canDone}>{doneLabel}</button> : <span aria-hidden="true" />}</div>;

  // ===== Нова подія з часом (тап по слоту шкали, ⌘N у Плані): початок — min (хв від 00:00), тривалість 1 год, не далі 24:00 =====
  const openEventAt = (date, min, fromSlot) => {
    sheetPrev.current = document.activeElement;
    const dur = Math.min(60, 24 * 60 - min);
    setF({ ...EMPTY, kind: 'event', due: date, time: hm(min), h: String(dur / 60) });
    setMore(true); setSheet('new'); slotNew.current = !!fromSlot;
  };
  // ⌘N у Плані: найближче наступне півгодини для сьогодні, 9:00 для інших днів
  const newEventNow = () => openEventAt(selDate, isToday ? Math.min(23 * 60 + 30, Math.ceil((nowMin + 1) / 30) * 30) : 9 * 60, false);

  // ===== Шкала дня: тап по порожньому місцю → «Нова подія» (ipad-interactions 4) =====
  // Округлення вниз до 30 хв (36 px на iPad — надійне влучання пальцем). Не під час інерційної прокрутки (scroll за 100 мс),
  // тап — зсув < 10 px і < 500 мс; pointercancel (браузер забрав жест під прокрутку) — без дії. touch-action не чіпаємо.
  const slotMin = e => {
    const el = tlRef.current; if (!el) return null;
    const r = el.getBoundingClientRect(), hh = parseFloat(getComputedStyle(el).getPropertyValue('--hh')) || 64;
    const m = tlH0 * 60 + Math.floor(((e.clientY - r.top) / hh) * 2) * 30;
    return Math.max(tlH0 * 60, Math.min(tlH1 * 60 - 30, m));
  };
  const onSlotBlock = e => !!(e.target.closest && e.target.closest('.tlb, button, a, input, label'));
  const tlDown = e => {
    if (onSlotBlock(e) || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (performance.now() - lastScroll.current < 100) return; // дотик лише зупиняє інерційну прокрутку
    const min = slotMin(e); if (min == null) return;
    const p = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, min };
    p.show = setTimeout(() => { if (press.current === p) setGhost({ min, st: 'pressed' }); }, 100); // без мерехтіння під час прокрутки
    press.current = p;
  };
  const cancelPress = () => { const p = press.current; if (!p) return; clearTimeout(p.show); press.current = null; setGhost(g => (g && g.st === 'pressed' ? null : g)); };
  const tlMove = e => {
    const p = press.current;
    if (p && p.id === e.pointerId) { if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) cancelPress(); return; }
    // hover трекпадом або пером: призрак 30 хв із підписом «+ 14:30»
    if ((e.pointerType === 'mouse' || e.pointerType === 'pen') && e.buttons === 0) {
      if (onSlotBlock(e)) { setGhost(g => (g && g.st === 'hover' ? null : g)); return; }
      const min = slotMin(e); setGhost(g => (g && g.st !== 'hover' ? g : g && g.min === min ? g : { min, st: 'hover' }));
    }
  };
  const tlUp = e => {
    const p = press.current; if (!p || p.id !== e.pointerId) return;
    clearTimeout(p.show); press.current = null;
    if (e.timeStamp - p.t > 500 || slotMin(e) !== p.min) { setGhost(null); return; }
    setGhost({ min: p.min, st: 'opening' });
    openEventAt(selDate, p.min, true);
  };
  const tlLeave = e => { if (e.pointerType !== 'touch') setGhost(g => (g && g.st === 'hover' ? null : g)); };

  // ===== Глобальні скорочення й План (реєстр shortcuts.js; клавіші — за e.code) =====
  // Поверх шару (аркуш .ov, поповер, редактор / нотатка / сесія .nv) загальні скорочення не працюють, крім ⌘J і ⌘/ над .nv:
  // інакше ⌘1 закрив би редактор разом із незбереженими штрихами.
  const wideKb = win !== 'c';
  const openKb = () => { kbPrev.current = document.activeElement; setKbOpen(true); };
  // список скорочень за групами; у шпаргалці група поточного розділу (План) — першою
  const kbList = sheetMode => {
    const edOpen = sheetMode && typeof document !== 'undefined' && !!document.querySelector('.nv.ed');
    const first = !sheetMode ? [] : edOpen ? ['ed', 'lasso'] : rev ? ['learn'] : tab === 'plan' ? ['plan'] : tab === 'cards' ? ['learn'] : [];
    const gs = [...first.map(k => SC_GROUPS.find(g => g[0] === k)).filter(Boolean), ...SC_GROUPS.filter(g => !first.includes(g[0]))];
    return <div className={'kbl' + (sheetMode ? ' two' : '')}>{gs.map(([g, n]) => <section key={g} className="kbg" aria-labelledby={'kbg-' + g + (sheetMode ? 's' : '')}>
      <h3 className="kbg-t" id={'kbg-' + g + (sheetMode ? 's' : '')}>{tr(n)}</h3>
      <dl>{SC.filter(x => x.g === g).map(x => <div key={x.id} className={'kbr' + (x.one && !oneKeys ? ' off' : '')}><dt>{x.k.map((k, i) => <Fragment key={k}>{i > 0 && <span className="kbor"> {tr("або")} </span>}<kbd>{keyLabel(k, tr("Пробіл"))}</kbd></Fragment>)}</dt><dd>{tr(x.n)}{x.one && !oneKeys ? ' · ' + tr("вимкнено") : ''}</dd></div>)}</dl>
    </section>)}</div>;
  };
  const closeKb = () => { setKbOpen(false); const p = kbPrev.current; kbPrev.current = null; if (p && document.contains(p) && p.focus) setTimeout(() => p.focus(), 0); };
  keyRef.current = e => {
    if (e.defaultPrevented || composing(e)) return;
    // A3: скасування останньої дії з тосту з клавіатури (поза редактором і полями вводу; у редакторі ⌘Z — його власний undo)
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.code === 'KeyZ' && toast && toast.undo && !inField(e.target) && !document.querySelector('.nv.ed')) {
      e.preventDefault(); const u = toast.undo; u(); setToast({ text: tr("@undo:Скасовано") }); return;
    }
    if (kbOpen) { if (e.code === 'Escape' || ((e.metaKey || e.ctrlKey) && e.code === 'Slash')) { e.preventDefault(); closeKb(); } return; }
    const fld = inField(e.target), modal = document.querySelector('.ov, .popback, .mpop'), layer = document.querySelector('.nv');
    // «?» без модифікатора — теж шпаргалка (за e.key: на різних розкладках це різні клавіші)
    if (e.key === '?' && !e.metaKey && !e.ctrlKey && !fld && !modal && wideKb && oneKeys) { e.preventDefault(); openKb(); return; }
    const sc = scFind(e, ['gen', 'plan']); if (!sc) return;
    // фокус у панелі Помічника: діють лише ⌘J і ⌘/ (←/→ не гортають день, a11y #12)
    if (e.target && e.target.closest && e.target.closest('.aip') && sc.id !== 'ai' && sc.id !== 'keys') return;
    if (fld && !sc.field) return;
    if (e.repeat && !sc.rep) return;
    if (sc.one && (!oneKeys || !wideKb)) return;
    const run = f => { e.preventDefault(); f(); };
    // відкритий редактор: ⌘J — картка Помічника на сторінці (editor-ai-inline-spec 2.1), її обробляє редактор
    if (sc.id === 'ai' && document.documentElement.classList.contains('ed-open') && !(e.target && e.target.closest && e.target.closest('.aip'))) return;
    if (sc.id === 'ai') { if (modal || (layer && win === 'c')) return; run(() => { if (win !== 'c') setAiOpen(!aiOpen); else goTab('ai'); }); return; }
    if (sc.id === 'keys') { if (modal) return; run(openKb); return; }
    if (modal || layer) return;
    if (fld) return;
    switch (sc.id) {
      case 'tab1': case 'tab2': case 'tab3': case 'tab4': run(() => goTab(TABS[Number(sc.id.slice(3)) - 1][0])); return;
      case 'settings': run(() => setTab('set')); return;
      case 'search': run(() => { if (tab !== 'folders') setTab('folders'); setTimeout(() => window.dispatchEvent(new CustomEvent('helper-cmd', { detail: 'search' })), tab !== 'folders' ? 120 : 0); }); return;
      case 'new':
        if (tab === 'plan') run(newEventNow);
        else if (tab === 'today') run(() => { const el = document.getElementById('qa-today'); if (el) el.focus(); });
        else if (tab === 'folders') run(() => window.dispatchEvent(new CustomEvent('helper-cmd', { detail: 'new' })));
        else if (tab === 'cards') run(() => { if (deckV && !deckV.isNew) { const el = document.getElementById('dk-q'); if (el) el.focus(); } else newDeck(); });
        return;
      case 'prev': case 'next': if (tab !== 'plan' || pv === 'all') return;
        run(() => { const n = sc.id === 'next' ? 1 : -1; if (pv === 'month') setCalM(cm + n); else shiftDay(pv === 'week' ? 7 * n : n); }); return;
      case 'today': if (tab !== 'plan' || pv === 'all') return; run(() => { setSel(''); setCalM(null); }); return;
      default:
    }
  };
  // перший ⌘ на iPad означає, що є клавіатура: одноразова підказка про шпаргалку
  const kbHintSeen = () => { try { return localStorage.getItem('helper-kbhint') === '1'; } catch (e) { return true; } };
  if (wideKb && !kbOpen && typeof window !== 'undefined' && !kbHintSeen()) {
    const prevKey = keyRef.current;
    keyRef.current = e => {
      prevKey(e);
      if ((e.metaKey || e.ctrlKey) && !['MetaLeft', 'MetaRight', 'ControlLeft', 'ControlRight'].includes(e.code)) {
        try { localStorage.setItem('helper-kbhint', '1'); } catch (er) {}
        setToast({ text: tr("Натисніть ⌘/, щоб побачити скорочення") });
      }
    };
  }

  // ===== шапка Плану: заголовок, перемикач видів, навігація датами =====
  const curMonth = now.getFullYear() * 12 + now.getMonth();
  // шапка Плану («Папір»): надзаголовок + заголовок, група дат ‹ Сьогодні ›, «+ Задача»; під ними segmented фіксованої ширини й позиції.
  // У «Усі» група дат неактивна (не ховається), щоб розкладка не стрибала (аудит №8).
  const wsD = weekStart(selDate), weD = addDay(wsD, 6);
  const isoW = d0 => { const d = new Date(Date.UTC(d0.getFullYear(), d0.getMonth(), d0.getDate())); const k = d.getUTCDay() || 7; d.setUTCDate(d.getUTCDate() + 4 - k); const y0 = new Date(Date.UTC(d.getUTCFullYear(), 0, 1)); return Math.ceil(((d - y0) / 864e5 + 1) / 7); };
  const fmtR = (d, long) => new Date(d + 'T00:00:00').toLocaleDateString(loc(), { day: 'numeric', month: long ? 'long' : 'short' }).replace('.', '');
  // V-14: на телефоні — числовий формат «30.11 – 06.12» (без нестандартних скорочень місяців)
  const weekTitle = win === 'c' ? dm(wsD) + ' – ' + dm(weD) : fmtR(wsD, true) + ' – ' + fmtR(weD, true);
  const atNow = pv === 'month' ? cm === curMonth : pv === 'week' ? wsD === weekStart(today) : isToday;
  const pvNav = n => { if (pv === 'month') setCalM(cm + n); else shiftDay(pv === 'week' ? 7 * n : n); };
  const navL = pv === 'month' ? [tr("Попередній місяць"), tr("Наступний місяць")] : pv === 'week' ? [tr("Попередній тиждень"), tr("Наступний тиждень")] : [tr("Попередній день"), tr("Наступний день")];
  const planHead = (
    <header className="ph2">
      <div className="ph2-t">
        <p className="date num">{pv === 'day' ? tr("План") + (isToday ? ' · ' + tr("сьогодні") : '') : pv === 'week' ? tr("План") + ' · ' + tf("тиждень {n}", { n: isoW(new Date(wsD + 'T00:00:00')) }) : pv === 'month' ? tr("План") : tf("Відкритих задач: {n}", { n: open.length })}</p>
        <h1>{pv === 'day' ? cap1(selObj.toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long' })) : pv === 'week' ? weekTitle : pv === 'month' ? monthName : tr("Усі задачі")}</h1>
      </div>
      <div className="ph2-a">
        <div className="dnav" role="group" aria-label={tr("Дати")}>
          <button className="ibtn" disabled={pv === 'all'} onClick={() => pvNav(-1)} aria-label={navL[0]} title={navL[0]}><Icon n="chevL" s={20} /></button>
          <button className={'btn2 dnav-t' + (atNow && pv !== 'all' ? ' on' : '')} disabled={pv === 'all'} aria-disabled={atNow && pv !== 'all' ? true : undefined} onClick={() => { if (atNow) return; setSel(''); setCalM(null); }}>{tr("Сьогодні")}</button>
          <button className="ibtn" disabled={pv === 'all'} onClick={() => pvNav(1)} aria-label={navL[1]} title={navL[1]}><Icon n="chevR" s={20} /></button>
        </div>
        {(pv === 'week' || pv === 'month') && <button className="btn2 ph2-add" onClick={() => { openNew(false, 'task'); setF(x => ({ ...x, due: selDate })); }}><Icon n="plus" s={18} /><span>{tr("Задача")}</span></button>}
        {aiBtn}
      </div>
      <div className="seg2" role="group" aria-label={tr("Вид плану")}>
        {VIEWS.map(([k, n]) => <button key={k} aria-pressed={pv === k} onClick={() => setPlanView(k)}>{tr(n)}</button>)}
      </div>
    </header>);

  // local: розібрано без ШІ (qparse.js) — та сама картка з позначкою й кнопкою «Змінити» (повна форма з підставленими полями)
  const previewCard = inSheet => preview && (
    <div className={'card qpv' + (preview.local ? ' local' : '')} role="region" aria-labelledby={'qpv-t' + (inSheet ? 's' : '')}>
      {preview.local && <p className="qpv-why" role="status">{preview.why === 'pass' ? tr("ШІ недоступний без пароля. Запис розібрано без нього.") : preview.why === 'offline' ? tr("Немає інтернету. Запис розібрано без ШІ.") : tr("ШІ зараз недоступний. Запис розібрано без нього.")}</p>}
      <div className="sec" id={'qpv-t' + (inSheet ? 's' : '')}>{preview.local ? tr("Розібрано без ШІ — перевірте") : tr("Додати це?")}</div>
      {preview.actions.map((a, i) => <div className="blk" key={i}><span>{act2text(a)}{preview.local ? ' · ' + tr(AREA[normArea(a.area)]) : ''}</span></div>)}{preview.reply && <div className="sub" style={{ marginTop: 8 }}>{preview.reply}</div>}
      <div className="row"><button className="btn" onClick={() => { confirmPreview(); if (inSheet) closeSheet(); }}>{tr("Додати")}</button>
        {preview.local && <button className="btn alt" onClick={() => editPreview(preview.actions[0])}>{tr("Змінити")}</button>}
        <button className="btn alt" onClick={() => setPreview(null)}>{tr("Скасувати")}</button></div></div>);
  const quickInput = (id, inSheet, noBtn) => (
    <div className={'qrow' + (inSheet ? '' : ' wide-only')}>
      <div className="qbar">
        <label className="vh" htmlFor={id}>{tr("Швидко додати")}</label>
        <input id={id} autoFocus={inSheet && !more} placeholder={tr("Швидко додати: стоматолог у пʼятницю о 13:00")} value={qa} onChange={e => setQa(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); quickAdd(); } }} />
        {!noBtn && <button className="qgo" disabled={qaBusy} onClick={() => { if (qa.trim()) quickAdd(); else if (inSheet) setMore(true); else openNew(true); }}>{qaBusy ? '…' : tr("Додати")}</button>}
      </div>
      {/* iPad: видимий шлях до повної форми (задача / подія / іспит) замість прихованого «Додати» при порожньому рядку */}
      {!inSheet && <button className="btn2 qfull" onClick={() => openNew(true)} title={tr("Нова задача, подія або іспит")} aria-label={tr("Новий запис: задача, подія або іспит")}><Icon n="plus" s={18} />{tr("Запис")}</button>}
    </div>);
  // «Перенести»: задача з «Прострочено» або «Не вміщується в план» отримує новий термін; тост із «Скасувати»
  const moveTask = (id, date) => {
    if (!isDate(date)) return;
    const prev = items.find(i => i.id === id); if (!prev) return;
    const old = prev.due || '';
    setItems(its => its.map(i => (i.id === id ? { ...i, due: date } : i))); setMvId(null);
    setToast({ text: tr("Перенесено на") + ' ' + dm(date), undo: () => setItems(its => its.map(i => (i.id === id ? { ...i, due: old } : i))) });
  };
  const lateRow = (i, left) => {
    const nextD = !i.due || i.due <= today ? addD(today, 1) : addD(i.due, 1);
    const op = mvId && mvId.id === i.id, pid = 'mv-' + i.id;
    return <div className="lr" key={'l' + i.id}>
      <div className={'it' + (i.done ? ' done' : '')}>
        <Ck label={i.t} checked={!!i.done} onChange={() => tog(i.id, today)} />
        <button className="b lr-b" onClick={() => openEdit(i)}><span className="t">{i.t}</span>
          <span className="meta">{left != null ? <span>{tr("бракує")} ≈ {fmtDur(left * 60)}</span> : <span>{i.h} {tr(" год")}</span>}{i.due && <span className={i.due < today ? 'late' : ''}>{tr("до ")}{dm(i.due)}</span>}</span></button>
        <button className="btn2 sm lr-mv" aria-expanded={!!op} aria-controls={pid} onClick={() => setMvId(op ? null : { id: i.id, d: '' })}>{tr("Перенести")}</button>
      </div>
      {op && <div className="mvp" id={pid} role="group" aria-label={tr("Перенести") + ' «' + i.t + '»'}>
        <button className="btn2 sm" autoFocus onClick={() => moveTask(i.id, nextD)}>{nextD === addD(today, 1) ? tr("На завтра") : tr("На") + ' ' + dm(nextD)}</button>
        <label className="vh" htmlFor={pid + '-d'}>{tr("Інша дата")}</label>
        <input id={pid + '-d'} type="date" min={addD(today, 1)} value={mvId.d} onChange={e => setMvId({ ...mvId, d: e.target.value })} />
        <button className="btn2 sm" disabled={!isDate(mvId.d)} onClick={() => moveTask(i.id, mvId.d)}>{tr("Перенести на дату")}</button>
      </div>}
    </div>;
  };

  // ===== резервна копія =====
  const bkState = () => ({ items, cap, start, day, cards, notes, tests, folders, chats: chats.slice(0, 50), chatCur, aiLast: lastMat, ui });
  const saveBackup = async () => {
    if (bkBusy) return;
    setBkBusy(true);
    try {
      const r = await buildBackup(bkState());
      downloadBlob(r.blob, backupName());
      const m = { last: Date.now(), size: r.size }; setBkMeta(m); setBkm(b => ({ ...b, ...m }));
      setToast({ text: tr("Копію збережено") + ' · ' + (r.size > 1048576 ? r1(r.size / 1048576) + ' MB' : Math.max(1, Math.round(r.size / 1024)) + ' KB') });
    } catch (e) { console.error('[backup]', e); setToast({ text: tr("Не вдалося зберегти копію. Спробуйте ще раз.") }); }
    setBkBusy(false);
  };
  const pickBackup = async file => {
    if (!file) return;
    if (!sheetPrev.current) sheetPrev.current = document.activeElement;
    setBk({ step: 'busy' });
    try {
      const text = await file.text();
      const r = inspectBackup(text);
      if (!r.ok) { setBk({ step: 'error', msg: r.err === 'version' ? tr("Копію створено новішою версією застосунку. Оновіть застосунок і спробуйте ще раз.") : tr("Це не файл резервної копії Помічника.") }); return; }
      setBk({ step: 'preview', info: r, mode: 'merge', name: file.name });
    } catch (e) { console.error('[restore]', e); setBk({ step: 'error', msg: tr("Не вдалося прочитати файл.") }); }
  };
  const doRestore = async () => {
    if (!bk || !bk.info) return;
    const mode = bk.mode; setBk({ ...bk, step: 'busy' });
    try {
      const cur = { ...bkState(), chats };
      const { state: ns, added } = await applyBackup(bk.info.data, mode, cur);
      setItems(ns.items); setCards(ns.cards); setNotes(ns.notes); setTests(ns.tests); setFolders((ns.folders || []).map(f => ({ parent: '', ...f }))); setChats(ns.chats);
      if (mode === 'replace') { if (Array.isArray(ns.cap)) setCap(ns.cap); if (ns.start != null) setStart(ns.start); setDayS(ns.day ? normDay(ns.day) : migrateDay(ns.cap, ns.start)); setChatCur(ns.chatCur || null); setLastMat(ns.aiLast || null); if (ns.ui) setUi({ ...UI0, ...ns.ui }); }
      setUndo(null); setDocUndo([]);
      setBk({ step: 'done', mode, added });
    } catch (e) { console.error('[restore]', e); setBk({ step: 'error', msg: tr("Не вдалося відновити дані. Частину даних могло бути змінено — перевірте їх.") }); }
  };
  const closeBk = () => { setBk(null); const p = sheetPrev.current; sheetPrev.current = null; if (p && document.contains(p)) setTimeout(() => p.focus(), 30); };
  const hasData = items.length + notes.length + cards.length + docMeta.length > 0;
  const BK_EVERY = 7 * 864e5; // банер — якщо копії не було 7 днів; «Пізніше» ховає його на 7 днів
  const showBk = !sy.on && hasData && (!bkm.last || nowTs - bkm.last > BK_EVERY) && (!bkm.snooze || nowTs > bkm.snooze);
  const bkLater = () => { const m = { snooze: Date.now() + BK_EVERY }; setBkMeta(m); setBkm(b => ({ ...b, ...m })); };
  const bkWhen = bkm.last ? new Date(bkm.last).toLocaleString(loc(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

  const syncCls = sy.state === 'error' ? ' err' : sy.on ? ' ok' : '';
  void syncCls;
  // копії не було > 14 днів (або ніколи) і синхронізація вимкнена — крапка на аватарі замість банера на «Сьогодні» (структура §2.1)
  const bkStale = !sy.on && hasData && (!bkm.last || nowTs - bkm.last > 14 * 864e5);
  const meDot = sy.state === 'error' ? 'err' : bkStale ? 'bk' : '';
  const syncTxt = sy.state === 'error' ? tr("Помилка синхронізації") : sy.on ? tr("Синхронізацію ввімкнено") : tr("Синхронізацію вимкнено");
  const acc = activeAccount();
  const meLetter = (auth.enabled && auth.email ? auth.email.charAt(0).toUpperCase() : acc && acc.name ? String(acc.name).trim().charAt(0).toUpperCase() : '') || tr("Я");

  return (
    <div className={'wrap' + (tab === 'ai' ? ' t-ai' : '')}>
      <button className={'me' + (meDot ? ' has-dot' : '') + (tab === 'set' ? ' cur' : '')} onClick={() => { if (meDot === 'bk') setSetSec('data'); setPhOpen(meDot === 'bk'); setTab('set'); }} aria-label={meDot === 'err' ? tr("Налаштування: помилка синхронізації") : meDot === 'bk' ? tr("Налаштування: давно не було копії") : tr("Налаштування") + '. ' + syncTxt} title={tr("Налаштування") + ' · ' + syncTxt} aria-current={tab === 'set' ? 'page' : undefined}>{meLetter}{meDot && <i aria-hidden="true" />}</button>

      {/* .region — область контенту між рейкою і панеллю Помічника: контейнер @container region (ipad-layout-spec 1.2, 3).
          Усе position:fixed (аркуші, шари .nv, FAB, тост, рейка) — поза нею. */}
      <PwaBar hold={tab === 'folders' && !!edDoc} />
      <main className="region" ref={regRef}><div className="reg-in">
      {tab === 'today' && <Today items={items} setItems={setItems} plan={plan} cfg={day} setDay={setDay} now={now} folders={folders} wide={win !== 'c'}
        revN={revQ.list.length} exams={exams} exWhen={exWhen} onEdit={openEdit} onExam={id => setExV(id)} onReview={() => startRev(null)}
        onSettings={() => { setSetSec('day'); setPhOpen(true); setTab('set'); }} onFull={openFromQuick} setToast={setToast} newIds={newIds} markNew={markNew} />}
      {tab === 'plan' && <>
        {planHead}
        {pv === 'day' && <Today mode="plan" date={selDate} items={items} setItems={setItems} plan={plan} cfg={day} setDay={setDay} now={now} folders={folders} wide={win !== 'c'}
          revN={0} exams={exams} exWhen={exWhen} onEdit={openEdit} onExam={id => setExV(id)} onReview={() => startRev(null)} onSettings={() => { setSetSec('day'); setPhOpen(true); setTab('set'); }}
          onFull={openFromQuick} setToast={setToast} newIds={newIds} markNew={markNew} onSlot={(d0, m) => openEventAt(d0, m, true)} />}
        {pv === 'week' && <WeekView items={items} plan={plan} cfg={day} now={now} sel={selDate} grid={rc === 'l' || rc === 'xl'} narrow={rc === 'l'} onEdit={openEdit}
          onDay={(d0, stay) => { setSel(d0 === today ? '' : d0); if (!stay) setPlanView('day'); }} onAddPairs={() => { setSetSec('pairs'); setPhOpen(true); setTab('set'); }} />}
        {pv === 'month' && <MonthView items={items} plan={plan} now={now} cm={cm} sel={selDate} setSel={d0 => setSel(d0 === today ? '' : d0)} side={rc === 'xl'}
          onDay={d0 => { setSel(d0 === today ? '' : d0); setPlanView('day'); }} onEdit={openEdit} setItems={setItems} setToast={setToast}
          onAdd={d0 => { openNew(false, 'task'); setF(x => ({ ...x, due: d0 })); }} />}
        {pv === 'all' && <div className="all-qa"><QuickAdd items={items} setItems={setItems} folders={folders} today={today} defDate="" setToast={setToast} onFull={openFromQuick} markNew={markNew} /></div>}
        {pv === 'all' && (() => {
          const lst = <>
            {!recs.length && !repList.length && !exams.length && <div className="card"><div className="empty">{tr("Відкритих задач немає.")}</div></div>}
            {allGroups.map(([title, list, warn]) => list.length > 0 && <div className={'card' + (warn ? ' warn' : '')} key={title}><div className="sec">{title}<span className="cnt">{list.length}</span></div>{list.map(row)}</div>)}
            {doneSorted.length > 0 && <details className="card grp"><summary><span>{tr("Виконані")}<span className="cnt">{doneSorted.length}</span></span><Icon n="chevD" s={20} /></summary>{doneSorted.map(row)}</details>}
          </>;
          if (!mdAll) return <div className="allv">{lst}</div>;
          const cur = allSel != null && af ? items.find(i => i.id === allSel) : null;
          return <div className="allv md">
            <div className="md-l">{lst}</div>
            <section className="md-d mdfade" key={'md-' + allSel} aria-label={tr("Деталі запису")}>
              {cur ? <>
                <h2 className="md-t">{af.kind === 'exam' ? tr("Іспит") : af.kind === 'event' ? tr("Подія") : tr("Задача")}</h2>
                <p className="md-s">{tr("Зміни зберігаються одразу.")}</p>
                {formRows(af, setAf, 'af-', false)}
                <div className="fdel"><button className="btn2 wn" onClick={() => {
                  const RS = '.md-l .b[role="button"], .md-l .exr', rows = [...document.querySelectorAll(RS)], cur0 = document.querySelector('.md-l .it-on .b'), idx = Math.max(0, rows.indexOf(cur0));
                  const gone = items.find(i => i.id === allSel);
                  setItems(items.filter(i => i.id !== allSel)); setAllSel(null); setAfS(null);
                  if (gone) setToast({ text: tr("Видалено") + ': ' + gone.t, undo: () => setItems(its => (its.some(x => x.id === gone.id) ? its : [...its, gone])) });
                  setTimeout(() => { const r2 = [...document.querySelectorAll(RS)], t = r2[Math.min(idx, r2.length - 1)]; if (t) t.focus(); else { const h = document.querySelector('.region h1'); if (h) { h.setAttribute('tabindex', '-1'); h.focus(); } } }, 0);
                }}>{tr("Видалити")}</button></div>
              </> : <div className="md-e"><Icon n="tasks" s={28} /><p className="md-e-t">{tr("Виберіть задачу зліва")}</p><p className="hint">{tr("Тут можна змінити назву, термін, тривалість і повтор. Нову задачу додайте полем угорі.")}</p></div>}
            </section>
          </div>;
        })()}
      </>}

      {tab === 'folders' && <Materials folders={folders} notes={notes} fview={fview} setFview={setFview}
        onOpenNote={openNote} onNewNote={newNote} onFolderForm={x => setFform(x)} onStudy={onStudy} folderExtra={folderTasks}
        onNoteFav={id => setNotes(notes.map(n => n.id === id ? { ...n, fav: !n.fav } : n))}
        onNoteMove={(id, folder) => setNotes(notes.map(n => n.id === id ? { ...n, folder } : n))}
        onNoteDel={id => setNotes(notes.filter(n => n.id !== id))}
        onAsk={askFromEditor} aiCall={callAIx} aiOn={aiOpen && win !== 'c'} onAiClose={() => setAiOpen(false)} aiBtn={aiBtn} openReq={openReq} onOpenReqDone={() => setOpenReq(null)} onOpened={m => { setLastMat(m); setEdDoc(m); }} onEdClose={() => setEdDoc(null)} />}

      {tab === 'cards' && !deckV && (() => {
        const testsList = idp => tests.length > 0 && <section className="lsec" aria-label={tr("Останні тести")}>
          {tests.map(t => { const pct = t.done && t.qs.length ? Math.round(tScore(t) / t.qs.length * 100) : null; return (
            <div className="tsr" key={t.id}>
              <button className="tsr-o" onClick={() => { setTview(t.id); setQi(0); setTmsg(''); }}>
                <span className="tsr-b"><span className="tsr-t">{t.title}</span><span className="tsr-m">{nQs(t.qs.length)} · {relDate(t.created)}</span></span>
                <span className={'tsr-p' + (pct == null ? '' : pct >= 80 ? ' hi' : pct >= 50 ? ' mid' : ' lo')}>{pct != null ? pct + '%' : tr("не завершено")}</span>
              </button>
              <button className="x" onClick={() => setTests(tests.filter(x => x.id !== t.id))} aria-label={tr("Видалити тест") + ': ' + t.title} title={tr("Видалити")}>×</button>
            </div>); })}
        </section>;
        const srcs = [
          ['topic', tr("За темою"), tcfg.topic.trim() ? tcfg.topic.trim().slice(0, 40) : tr("Напишіть тему"), true],
          ['mat', tr("З матеріалу"), !hasMats ? tr("Матеріалів ще немає") : selDoc ? String(selDoc.title || tr("Зошит")).slice(0, 40) : selNote ? noteTitle(selNote) : tr("Нотатка або зошит"), hasMats],
          ['deck', tr("З набору карток"), !decks.length ? tr("Карток ще немає") : tcfg.deck != null && decks.some(d => d.name === tcfg.deck) ? deckName(tcfg.deck) : tr("Оберіть набір"), decks.length > 0]
        ];
        const n = Number(tcfg.n) || 10;
        // «Навчання» (структура §4, макет study-ipad): повторення сьогодні → іспити ≤ 14 днів → набори; «Новий тест» — лист
        const exSoon = exams.filter(e => { const k = daysTo(e.due, today); return k >= 0 && k <= 14; });
        const tomorrowN = (() => { const t1 = new Date(nowTs); t1.setHours(0, 0, 0, 0); t1.setDate(t1.getDate() + 2); return Math.max(0, srsQueue(cards, { now: t1.getTime() - 1, limit: newLim }).list.length); })();
        const exDeck = e => { const fo = folders.find(x => x.id === e.folder); return fo ? decks.find(d => d.name && d.name.toLowerCase().includes(fo.name.toLowerCase().slice(0, 6))) || null : null; };
        return <><header className="lh lh-top lh2"><div><p className="date num">{tfp(decks.length, ["{n} набір", "{n} набори", "{n} наборів"])} · {nCards(cards.length)}</p><h1>{tr("Навчання")}</h1></div>
          <div className="lh-a"><button className="btn2" onClick={newDeck}><Icon n="plus" s={18} />{tr("Набір")}</button><button className="btn2" onClick={() => setTestOpen(true)}>{tr("Новий тест")}</button></div>{aiBtn}</header>
        <div className="lrn lrn2">
          <div className="lrn-l">
            {revQ.list.length ? <section className="rv2 card" aria-labelledby="rv-h">
              <h2 className="tlbl" id="rv-h">{tr("Сьогодні повторити")}</h2>
              <p className="rv2-n"><b className="num">{revQ.list.length}</b><span>{plural(revQ.list.length, "картка", "картки", "карток")}</span></p>
              <p className="rv-p">{[revQ.nNew ? tf(plural(revQ.nNew, "{a} нова", "{a} нові", "{a} нових"), { a: revQ.nNew }) : "", revQ.list.length - revQ.nNew ? tf("{b} на повтор", { b: revQ.list.length - revQ.nNew }) : ""].filter(Boolean).join(" · ")}</p>
              <button className="btn-a rv-go full" onClick={() => startRev(null)}>{tr("Почати повторення")}</button>
            </section>
              : cards.length > 0 && <section className="rv2 one" aria-labelledby="rv-h"><h2 className="vh" id="rv-h">{tr("Сьогодні повторити")}</h2>
                <p className="rv2-one">{cards.length ? tr("На сьогодні все повторено") + (tomorrowN ? ' · ' + tfp(tomorrowN, ["Завтра: {n} картка", "Завтра: {n} картки", "Завтра: {n} карток"]) : '') : tr("Наборів карток ще немає")}</p>
                {(() => { const ah = srsQueue(cards, { now: nowTs, limit: newLim, ahead: true }).list.length; return ah > 0 ? <button className="btn2" onClick={() => startRev(null)}>{tr("Продовжити вивчення")} · {ah}</button> : null; })()}
              </section>}
            {exSoon.length > 0 && <section className="lsec" aria-labelledby="exs-h">
              <h2 className="tlbl lsec-h" id="exs-h">{tr("Іспити найближчим часом")}</h2>
              {exSoon.map(e => { const k = daysTo(e.due, today), dk = exDeck(e); return <button key={e.id} className="exr2" onClick={() => setExV(e.id)}>
                <span className="exr2-b"><span className="exr2-t"><span className="dia" role="img" aria-label={tr("іспит")} /><span className="exr2-n">{examName(e.t)}</span><span className="exr2-w">{k === 0 ? tr("сьогодні") : k === 1 ? tr("завтра") : tfp(k, ["через {n} день", "через {n} дні", "через {n} днів"])}</span></span>
                  {dk && <span className="exr2-m">{tf("набір «{name}» · вивчено {pct} %", { name: deckName(dk.name), pct: dk.all ? Math.round(dk.learned / dk.all * 100) : 0 })}</span>}</span><Icon n="chevR" s={18} /></button>; })}
            </section>}
            <section className="lsec" aria-labelledby="dk-h">
              <h2 className="tlbl lsec-h" id="dk-h">{tr("Набори карток")}</h2>
              {decks.map(d => (
                <button className="dkr dkr2" key={'d:' + d.name} onClick={() => openDeck(d.name)}>
                  <span className="dkr-b"><span className="dkr-n"><i className="dkr-dot" style={{ background: deckColF(d.name) }} aria-hidden="true" />{deckName(d.name)}</span>
                    <span className="dkr-m num">{d.left > 0 ? tr("до повторення") + ' ' + d.left + ' · ' : ''}{tr("вивчено")} {d.all ? Math.round(d.learned / d.all * 100) : 0} %</span></span>
                  <Icon n="chevR" s={18} />
                </button>))}
              {!decks.length && <><p className="sub">{tr("Наборів карток ще немає")}</p><p className="hint">{tr("Зробіть картки з папки предмета або створіть набір вручну.")}</p></>}
            </section>
          </div>
          <div className="lrn-r"><section className="card tsc" aria-labelledby="tsc-h">
            <div className="tsc-hd"><h2 className="disp t3" id="tsc-h">{tr("Останні тести")}</h2>{tests.length > 0 && <button className="btn2" onClick={() => setTestOpen(true)}>{tr("Новий тест")}</button>}</div>
            {tests.length ? testsList('tl-w') : <div className="tsc-e"><p className="rv2-one">{tr("Тестів ще немає")}</p><p className="hint">{tr("Помічник складе питання з вашої нотатки, набору карток або теми.")}</p></div>}
          </section></div>
        </div>
        {testOpen && typeof document !== 'undefined' && document.getElementById('layers') && createPortal(<div className="ov ovt" onClick={() => setTestOpen(false)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setTestOpen(false); } }}><div className="sheet fsh wide tfs" role="dialog" aria-modal="true" aria-labelledby="tf-h" onClick={e => e.stopPropagation()}>
            <div className="shd"><h2 id="tf-h">{tr("Новий тест")}</h2><button className="ibtn" autoFocus onClick={() => setTestOpen(false)} aria-label={tr("Закрити")}><Icon n="close" s={20} /></button></div>
            <section className="tf" id="new-test" tabIndex={-1} aria-label={tr("Новий тест")}>
              <div className="tf-card">
                <p className="hint">{tr("Помічник складе питання з вашої нотатки, набору карток або теми")}</p>
                <div className="fld">
                  <span className="flab" id="tf-src">{tr("Звідки питання")}</span>
                  <div className="srcs" role="group" aria-labelledby="tf-src">
                    {srcs.map(([k, nm, s, en]) => <button key={k} className="src" aria-pressed={tcfg.src === k} disabled={!en} onClick={() => setTcfg(c => ({ ...c, src: k }))}><span className="src-n">{nm}</span><span className="src-s">{s}</span></button>)}
                  </div>
                  {tcfg.src === 'topic' && <><label className="vh" htmlFor="tf-topic">{tr("Тема")}</label><textarea id="tf-topic" rows={3} placeholder={tr("Наприклад: Present Perfect, німецькі артиклі, анатомія зуба")} value={tcfg.topic} onChange={e => setTcfg(c => ({ ...c, topic: e.target.value }))} /></>}
                  {tcfg.src === 'mat' && <><label className="vh" htmlFor="tf-mat">{tr("Матеріал")}</label>
                    <select id="tf-mat" value={selDoc ? 'd:' + selDoc.id : selNote ? String(selNote.id) : ''} onChange={e => { const v = e.target.value; setTcfg(c => ({ ...c, mat: v, pages: v.startsWith('d:') ? [1] : [] })); }} aria-describedby="tf-mat-h">
                      <option value="">{tr("Оберіть матеріал")}</option>
                      {textNotes.length > 0 && <optgroup label={tr("Нотатки")}>{textNotes.map(x => <option key={x.id} value={String(x.id)}>{noteTitle(x)}</option>)}</optgroup>}
                      {pageDocs.length > 0 && <optgroup label={tr("Зошити, дошки, фото й PDF")}>{pageDocs.map(d => <option key={'d' + d.id} value={'d:' + d.id}>{String(d.title || tr("Без назви")).slice(0, 50)} · {docPages(d)} {tr("с.")}</option>)}</optgroup>}
                    </select>
                    {selDoc && <><p className="flab" id="tf-pg" style={{ marginTop: 12 }}>{selDoc.type === 'pdf' ? tr("Сторінки (до 10)") : tr("Сторінки (до 4)")}</p>
                      <div className="a-pgs tf-pgs" role="group" aria-labelledby="tf-pg">{Array.from({ length: docPages(selDoc) }, (_, k) => k + 1).map(n => { const on = selPages.includes(n); return <button key={n} className="a-pgb" aria-pressed={on} disabled={!on && selPages.length >= pageMax(selDoc)} onClick={() => setTcfg(c => ({ ...c, pages: on ? selPages.filter(x => x !== n) : [...selPages, n].sort((a, b) => a - b) }))} aria-label={tr("Сторінка") + ' ' + n}>{n}</button>; })}</div></>}
                    <p className="hint" id="tf-mat-h">{selDoc ? (selDoc.type === 'pdf' ? tr("До ШІ піде текст сторінок PDF; сторінки без тексту (скан) або з вашими позначками — зображеннями.") : tr("Сторінки підуть до ШІ зображеннями. ШІ розпізнає рукопис, можливі помилки — перевіряйте питання.")) : tr("Текстова нотатка або сторінки зошита, дошки чи фото.")}</p></>}
                  {tcfg.src === 'deck' && <><label className="vh" htmlFor="tf-deck">{tr("Набір карток")}</label>
                    <select id="tf-deck" value={tcfg.deck == null ? '' : 'd:' + tcfg.deck} onChange={e => setTcfg(c => ({ ...c, deck: e.target.value === '' ? null : e.target.value.slice(2) }))}><option value="">{tr("Оберіть набір")}</option>{decks.map(d => <option key={d.name} value={'d:' + d.name}>{deckName(d.name)} · {nCards(d.all)}</option>)}</select></>}
                </div>
                <div className="fld">
                  <span className="flab" id="tf-n">{tr("Кількість питань")}</span>
                  <div className="qns" role="group" aria-labelledby="tf-n">{QN.map(k => <button key={k} className="qn" aria-pressed={n === k} onClick={() => setTcfg(c => ({ ...c, n: k }))}>{k}</button>)}</div>
                  <span className="hint">{tr("≈")} {Math.max(1, Math.round(n * 0.8))} {tr("хв")}</span>
                </div>
                <div className="fld2">
                  <div className="fld"><span className="flab" id="tf-k">{tr("Тип питань")}</span>
                    <div className="sg3" role="group" aria-labelledby="tf-k">{[['mix', "Змішані"], ['choice', "З варіантами"], ['open', "Відкриті"]].map(([k, nm]) => <button key={k} aria-pressed={tcfg.kind === k} onClick={() => setTcfg(c => ({ ...c, kind: k }))}>{tr(nm)}</button>)}</div></div>
                  <div className="fld"><span className="flab" id="tf-l">{tr("Складність")}</span>
                    <div className="sg3" role="group" aria-labelledby="tf-l">{[['easy', "Легко"], ['mixed', "Наростає"], ['hard', "Складно"]].map(([k, nm]) => <button key={k} aria-pressed={tcfg.level === k} onClick={() => setTcfg(c => ({ ...c, level: k }))}>{tr(nm)}</button>)}</div></div>
                </div>
                <div className="tf-go">
                  <button className="btn-a big" onClick={createTest} disabled={tbusy || !srcReady}>{tbusy ? tr("Складаю тест…") : tr("Скласти тест") + ' · ' + nQs(n)}</button>
                  <span className="hint">{tr("Помилки з тесту можна одним дотиком перетворити на картки")}</span>
                </div>
                {tmsg && <p className="sub" role="status" style={{ margin: 0 }}>{tmsg}</p>}
              </div>
            </section></div></div>, document.getElementById('layers'))}</>;
      })()}

      {tab === 'cards' && deckV && (() => {
        const dn = deckV.isNew ? deckV.draft.trim() : deckV.name;
        const dc = deckV.isNew ? [] : cards.filter(c => (c.deck || '') === dn);
        const dq = deckV.isNew ? null : srsQueue(cards, { deck: dn, now: nowTs, limit: newLim });
        const dl = dq ? dq.list.length : 0, dLearned = dc.filter(isLearned).length;
        const cst = c => { const x = normCard(c, nowTs); return x.state === 0 ? [tr("Нова"), ' due'] : x.state === 2 ? (x.due <= nowTs ? [tr("До повторення"), ' due'] : [tr("Вивчено") + ' · ' + new Date(x.due).toLocaleDateString(loc(), { day: 'numeric', month: 'short' }), '']) : [tr("Вивчається"), ' due']; };
        const add = () => { if (deckV.isNew && !dn) return; if (addCard(dn) && deckV.isNew) setDeckV({ name: dn }); };
        return <div className="dkv">
          <header className="lh">
            {aiBtn}
            <nav className="crumbs" aria-label={tr("Шлях")}><button onClick={() => setDeckV(null)}>{tr("Навчання")}</button><span aria-hidden="true">›</span></nav>
            {deckV.isNew ? <><h1 className="vh">{tr("Новий набір")}</h1><label className="vh" htmlFor="dk-name">{tr("Назва набору")}</label><input id="dk-name" className="dk-name" autoFocus placeholder={tr("Назва набору")} value={deckV.draft} onChange={e => setDeckV({ ...deckV, draft: e.target.value })} /></>
              : <h1>{deckName(dn)}</h1>}
          </header>
          {!deckV.isNew && <p className="sub dk-sum">{tr("вивчено")} {dLearned}{tr(" з ")}{dc.length}{dl ? ' · ' + tr("до повторення") + ' ' + dl : dc.length ? ' · ' + (nextStr(nextUp(cards, { deck: dn, now: nowTs, limit: newLim })) || '') : ''}</p>}
          {!deckV.isNew && dc.length > 0 && <div className="dk-prog" role="progressbar" aria-label={tr("Вивчено")} aria-valuemin={0} aria-valuemax={dc.length} aria-valuenow={dLearned}><i style={{ width: (dLearned / dc.length * 100) + '%' }} /></div>}
          {!deckV.isNew && <div className="dk-act">
            <button className="btn-a" disabled={!dl} onClick={() => startRev(dn)}>{tr("Повторити")}{dl ? ' · ' + dl : ''}</button>
            <button className="btn2" disabled={!dc.length} onClick={() => { setTcfg(c => ({ ...c, src: 'deck', deck: dn })); setDeckV(null); goNewTest(); }}>{tr("Тест")}</button>
            <button className="btn2" disabled={!dc.length} onClick={() => startRev(dn, 'browse')}>{tr("Переглянути всі")}</button>
            {dc.some(c => normCard(c, nowTs).state !== 0) && <button className="btn2" onClick={() => setCards(cards.map(c => (c.deck || '') === dn ? resetCard(c) : c))}>{tr("Почати спочатку")}</button>}
          </div>}
          <div className="card dk-new"><h2 className="sec" id="dk-add">{tr("Нова картка")}</h2>
            <label className="vh" htmlFor="dk-q">{tr("Питання")}</label><input id="dk-q" placeholder={tr("Питання")} value={cq} onChange={e => setCq(e.target.value)} />
            <label className="vh" htmlFor="dk-a">{tr("Відповідь")}</label><textarea id="dk-a" rows={2} style={{ marginTop: 8 }} placeholder={tr("Відповідь")} value={ca} onChange={e => setCa(e.target.value)} />
            <div className="row" style={{ marginTop: 10 }}><button className="btn" onClick={add} disabled={!cq.trim() || !ca.trim() || (deckV.isNew && !dn)}>{tr("Додати картку")}</button></div>
            {deckV.isNew && !dn && <p className="hint">{tr("Спершу напишіть назву набору.")}</p>}
          </div>
          {dc.length > 0 && <ul className="dk-list" aria-label={tr("Картки")}>{dc.map(c => <li key={c.id} className="dk-i">
            {ced && ced.id === c.id ? <>
              <label className="vh" htmlFor={'eq' + c.id}>{tr("Питання")}</label><input id={'eq' + c.id} autoFocus value={ced.q} onChange={e => setCed({ ...ced, q: e.target.value })} />
              <label className="vh" htmlFor={'ea' + c.id}>{tr("Відповідь")}</label><textarea id={'ea' + c.id} rows={2} style={{ marginTop: 8 }} value={ced.a} onChange={e => setCed({ ...ced, a: e.target.value })} />
              <div className="dk-row"><span className="flex1" /><button className="chip sm" onClick={() => setCed(null)}>{tr("Скасувати")}</button><button className="chip sm on" disabled={!ced.q.trim() || !ced.a.trim()} onClick={() => { setCards(cards.map(x => x.id === c.id ? { ...x, q: ced.q.trim(), a: ced.a.trim() } : x)); setCed(null); }}>{tr("Зберегти")}</button></div>
            </> : <>
              <div className="dk-q">{c.q}</div><div className="dk-ans">{c.a}</div>
              <div className="dk-row"><span className={'dk-st' + cst(c)[1]}>{cst(c)[0]}</span>
                <button className="chip sm" onClick={() => setCed({ id: c.id, q: c.q, a: c.a })} aria-label={tr("Змінити картку") + ': ' + c.q}>{tr("Змінити")}</button>
                <button className="chip sm" onClick={() => setCards(cards.filter(x => x.id !== c.id))} aria-label={tr("Видалити картку") + ': ' + c.q}>{tr("Видалити")}</button></div>
            </>}
          </li>)}</ul>}
          {!deckV.isNew && dc.length > 0 && <button className={'btn2 ' + (dkDel ? 'danger' : 'danger-t')} onClick={() => { if (!dkDel) { setDkDel(true); return; } setCards(cards.filter(c => (c.deck || '') !== dn)); setDeckV(null); setDkDel(false); }}>{dkDel ? tr("Підтвердити: видалити набір і всі картки") : tr("Видалити набір")}</button>}
        </div>;
      })()}

      {tab === 'ai' && assistant(false)}

      {tab === 'set' && (() => {
        const cLang = <div className="card"><div className="sec">Мова / Sprache</div><div className="seg" role="group" aria-label="Мова / Sprache">{[['uk', 'Українська'], ['de', 'Deutsch']].map(([k, n]) => <button key={k} lang={k} className={ui.lang === k ? 'on' : ''} aria-pressed={ui.lang === k} onClick={() => setUi({ ...ui, lang: k })}>{n}</button>)}</div></div>;
        const cAcc = <div className="card"><div className="sec">{auth.enabled ? tr("Старий акаунт синхронізації") : tr("Акаунт")}</div>
          {auth.enabled && <p className="hint" style={{ margin: '0 0 10px' }}>{tr("До перенесення даних в акаунт (наступне оновлення) синхронізація працює як раніше — через імʼя та пароль.")}</p>}
          <div className="sub" style={{ marginBottom: 10 }}>{activeAccount() ? tr("Вхід виконано як") + ': ' + activeAccount().name : tr("Локальний профіль (без акаунта)")}</div>
          {(listAccounts().length > 0) && <div className="prow">{listAccounts().map(a => <button key={a.id} className={'chip' + (a.id === getActiveId() ? ' on' : '')} style={{ margin: 0 }} onClick={() => switchAcc(a.id)}>{a.name}</button>)}{getActiveId() && <button className="chip" style={{ margin: 0 }} onClick={() => switchAcc('')}>{tr("Локальний профіль")}</button>}</div>}
          <div className="sec" style={{ marginTop: 14 }}>{tr("Створити акаунт або увійти")}</div>
          <label className="flab" htmlFor="acc-name">{tr("Ім’я акаунта")}</label>
          <input id="acc-name" style={{ marginTop: 6 }} autoComplete="username" value={acf.name} autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-invalid={acf.err && acf.errF === 'name' ? true : undefined} aria-describedby={acf.err ? 'acc-err' : undefined} onChange={e => setAcf({ ...acf, name: e.target.value })} />
          <label className="flab" htmlFor="acc-pass" style={{ display: 'block', marginTop: 12 }}>{tr("Пароль акаунта (від 6 символів)")}</label>
          <input id="acc-pass" type="password" style={{ marginTop: 6 }} autoComplete="current-password" value={acf.pass} aria-invalid={acf.err && acf.errF === 'pass' ? true : undefined} aria-describedby={acf.err ? 'acc-err' : undefined} onChange={e => setAcf({ ...acf, pass: e.target.value })} />
          {acf.err && <div className="sub" id="acc-err" role="alert" style={{ color: 'var(--wn)', marginTop: 8 }}>{acf.err}</div>}
          <button className="btn2" style={{ marginTop: 12 }} onClick={enterAcc} disabled={acf.busy}>{acf.busy ? tr("Зачекайте…") : tr("Увійти або створити")}</button>
          <div className="sub" style={{ marginTop: 10 }}>{tr("Той самий акаунт на іншому пристрої: введіть те саме ім’я та пароль.")}</div></div>;
        const cSync = <div className="card"><div className="sec">{tr("Синхронізація")}</div>
          <div className="sub" style={{ marginBottom: 10 }}>{sy.on ? tr("Увімкнено") : tr("Вимкнено")}{sy.last ? ', ' + tr("остання синхронізація") + ': ' + new Date(sy.last).toLocaleString(loc(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''}</div>
          {sy.msg && <div className="sub" role="alert" style={{ color: 'var(--wn)', marginBottom: 10 }}>{sy.msg}</div>}
          <button className="btn2" onClick={() => { if (sy.on) runSync({ manual: true }); else toggleSync(); }} disabled={sy.state === 'syncing'}>{sy.state === 'syncing' ? tr("Синхронізую…") : tr("Синхронізувати зараз")}</button>
          {auth.enabled ? <p className="hint" style={{ margin: '10px 0 0' }}>{tr("Дані синхронізуються автоматично між усіма пристроями, де ви увійшли в цей акаунт.")}</p>
            : <button className={'tg' + (sy.on ? ' on' : '')} aria-pressed={sy.on} onClick={toggleSync}><span>{tr("Автосинхронізація")}</span><b>{sy.on ? '✓' : ''}</b></button>}</div>;
        /* резервна копія: один JSON-файл (записи, картки, тести, папки, нотатки, розмови, налаштування, документи зі сторінками) */
        // «Дані»: резервна копія + нагадування (синхронізація вимкнена і копії > 14 днів — та сама умова, що й крапка на аватарі)
        const bkAgo = bkm.last ? (() => { const dd = Math.round((nowTs - bkm.last) / 864e5); try { return new Intl.RelativeTimeFormat(loc(), { numeric: 'auto' }).format(-dd, 'day'); } catch (e) { return bkWhen; } })() : '';
        const bkDays = bkm.last ? Math.floor((nowTs - bkm.last) / 864e5) : 0;
        const cData = <section className="card bkc" aria-labelledby="bk-h"><p className="sec" id="bk-h">{tr("Дані")}</p>
          <p className="sub" style={{ margin: '0 0 4px' }}>{bkm.last ? tf("Остання копія: {ago}", { ago: bkAgo }) : tr("Резервних копій ще не було.")}</p>
          {bkStale && <p className="bk-rem" role="note">{bkm.last ? tfp(bkDays, ["Копії не було вже {n} день. Збережіть файл, щоб нічого не втратити, якщо з пристроєм щось станеться.", "Копії не було вже {n} дні. Збережіть файл, щоб нічого не втратити, якщо з пристроєм щось станеться.", "Копії не було вже {n} днів. Збережіть файл, щоб нічого не втратити, якщо з пристроєм щось станеться."]) : tr("Збережіть резервну копію — з цього файлу можна все відновити.")}</p>}
          <p className="hint" style={{ margin: '0 0 12px' }}>{sy.on ? tr("Синхронізацію ввімкнено, але копія не завадить: файл можна зберегти в iCloud Drive, Google Drive або на комп’ютер.") : tr("Дані зберігаються лише на цьому пристрої. Копія — файл, з якого можна все відновити на цьому або іншому пристрої.")}</p>
          <div className="bkc-a"><button className="btn-a" onClick={saveBackup} disabled={bkBusy}>{bkBusy ? tr("Зберігаю…") : tr("Зберегти копію")}</button>
            <button className="btn2" onClick={() => { sheetPrev.current = document.activeElement; const el = document.getElementById('bk-file'); if (el) el.click(); }}>{tr("Відновити з копії")}</button>
            <input id="bk-file" type="file" accept="application/json,.json" className="hidefile" tabIndex={-1} aria-hidden="true" onChange={e => { pickBackup(e.target.files && e.target.files[0]); e.target.value = ''; }} /></div>
          {sy.state === 'error' && <p className="hint err" role="alert" style={{ marginTop: 12 }}>{tf("Не вдалося синхронізувати: {reason}", { reason: sy.msg || '' })}</p>}
          <p className="hint" style={{ marginTop: 12 }}>{tr("Посилання на підписку розкладу в копію не входить і не синхронізується: на іншому пристрої його треба вставити ще раз. Самі уроки з розкладу в копії є.")}</p>
        </section>;
        const cTheme = <div className="card"><div className="sec">{tr("Тема")}</div><div className="seg" role="group" aria-label={tr("Тема")}>{[['dark', tr("Темна")], ['light', tr("Світла")], ['auto', tr("Авто")]].map(([k, n]) => <button key={k} className={ui.theme === k ? 'on' : ''} aria-pressed={ui.theme === k} onClick={() => setUi({ ...ui, theme: k })}>{n}</button>)}</div></div>;
        // «Мій день» (capacity-model §3.2, copy.md §5.1): будні / вихідні однаково, за потреби — окремо по днях
        const okT = v => /^\d{2}:\d{2}$/.test(v);
        const setWin = (ids, k, v) => { if (okT(v)) setDay(d => ({ ...d, dayWin: d.dayWin.map((w, j) => (ids.includes(j) ? { ...w, [k]: v } : w)) })); };
        const setMax = (ids, v) => setDay(d => ({ ...d, studyMax: d.studyMax.map((m, j) => (ids.includes(j) ? Math.min(16, Math.max(0, Math.round((parseFloat(v) || 0) * 2) / 2)) : m)) }));
        const WK = [1, 2, 3, 4, 5], WE = [6, 0];
        const same = ids => ids.every(i => day.dayWin[i].s === day.dayWin[ids[0]].s && day.dayWin[i].e === day.dayWin[ids[0]].e && day.studyMax[i] === day.studyMax[ids[0]]);
        const grpRow = (id, label, ids) => <fieldset className="dayg" key={id}><legend className="dayg-l">{label}{!same(ids) && <span className="hint"> · {tr("різні значення по днях")}</span>}</legend>
          <div className="dayg-r">
            <label className="dayg-f"><span>{tr("Від")}</span><input type="time" value={day.dayWin[ids[0]].s} onChange={e => setWin(ids, 's', e.target.value)} /></label>
            <label className="dayg-f"><span>{tr("До")}</span><input type="time" value={day.dayWin[ids[0]].e} onChange={e => setWin(ids, 'e', e.target.value)} /></label>
            <label className="dayg-f"><span>{tr("Максимум навчання")}</span><span className="fsuf"><input type="number" min="0" max="16" step="0.5" value={day.studyMax[ids[0]]} onChange={e => setMax(ids, e.target.value)} /><span>{tr(" год").trim()}</span></span></label>
          </div></fieldset>;
        const wdName = i => cap1(new Date(2026, 10, 29 + i).toLocaleDateString(loc(), { weekday: 'long' })); // 29.11.2026 — неділя
        const pv0 = plan.days.find(x => x.d.getDay() >= 1 && x.d.getDay() <= 5 && x.busy.some(b => b.kind === 'event')) || plan.days[0];
        const cDay = <div className="card dayc"><p className="sec" id="set-day">{tr("Мій день")}</p>
          <p className="hint" style={{ margin: '0 0 10px' }}>{tr("Звідси План знає, коли у вас вільно і скільки навчання ставити на день.")}</p>
          <h3 className="dayc-t">{tr("Активні години")}</h3>
          <p className="hint" style={{ margin: '0 0 8px' }}>{tr("Лише в цей час План ставить задачі.")} {tr("Самостійне навчання поверх пар. Більше План не поставить. 0 — вихідний від навчання.")}</p>
          {grpRow('wk', tr("Будні"), WK)}{grpRow('we', tr("Вихідні"), WE)}
          <details className="dayd"><summary>{tr("Окремо по днях")}</summary>
            {[1, 2, 3, 4, 5, 6, 0].map(i => <div className="dayc-r" key={i}><span className="dayc-d">{tr(DN[i])}</span>
              <input type="time" aria-label={wdName(i) + ': ' + tr("Від")} value={day.dayWin[i].s} onChange={e => setWin([i], 's', e.target.value)} />
              <input type="time" aria-label={wdName(i) + ': ' + tr("До")} value={day.dayWin[i].e} onChange={e => setWin([i], 'e', e.target.value)} />
              <span className="fsuf"><input type="number" min="0" max="16" step="0.5" aria-label={wdName(i) + ': ' + tr("Максимум навчання")} value={day.studyMax[i]} onChange={e => setMax([i], e.target.value)} /><span>{tr(" год").trim()}</span></span>
              <button className={'tg sm' + (day.studyMax[i] === 0 ? ' on' : '')} aria-pressed={day.studyMax[i] === 0} onClick={() => setMax([i], day.studyMax[i] === 0 ? 4 : 0)}><span>{tr("Вихідний від навчання")}</span><b>{day.studyMax[i] === 0 ? '✓' : ''}</b></button></div>)}
          </details>
          {pv0 && <p className="dayc-pv num">{tf("{weekday} з вашими парами: вільно {dur}", { weekday: cap1(pv0.d.toLocaleDateString(loc(), { weekday: 'long' })), dur: fmtDur(pv0.freeMin) })}</p>}
          <label className="dayc-t" htmlFor="set-buf" style={{ display: 'block', marginTop: 16 }}>{tr("Перерва навколо подій")}</label>
          <select id="set-buf" value={day.buffer} aria-describedby="set-buf-h" onChange={e => setDay(d => ({ ...d, buffer: Number(e.target.value) }))}>{[0, 10, 15, 30].map(v => <option key={v} value={v}>{v ? v + ' ' + tr("хв") : tr("Без перерви")}</option>)}</select>
          <p className="hint" id="set-buf-h" style={{ marginTop: 8 }}>{tr("Час на дорогу й відпочинок до і після кожної події. Задачі сюди не ставляться.")}</p>
          <label className="dayc-t" htmlFor="set-plen" style={{ display: 'block', marginTop: 16 }}>{tr("Тривалість пари")}</label>
          <span className="fsuf"><input id="set-plen" type="number" min="15" max="240" step="5" value={day.pairLen} aria-describedby="set-plen-h" onChange={e => setDay(d => ({ ...d, pairLen: Math.min(240, Math.max(15, parseInt(e.target.value, 10) || 90)) }))} /><span>{tr("хв")}</span></span>
          <p className="hint" id="set-plen-h" style={{ marginTop: 8 }}>{tr("Підставляється, коли ви додаєте пару. Для кожної можна змінити.")}</p></div>;
        // «Розклад пар»: щотижневі події; одна форма створює подію на кожен обраний день тижня (main-screens-structure §2.7)
        const pairs = items.filter(i => isEv(i) && !isExam(i) && i.repeat === 'weekly' && !(isDate(i.until) && i.until < today));
        const pWd = i => new Date(i.due + 'T00:00:00').getDay();
        const pf0 = () => ({ t: '', days: [], s: '08:30', len: day.pairLen, room: '', folder: '', until: day.semEnd || '' });
        const pfOk = pf && pf.t.trim() && pf.days.length && /^\d{2}:\d{2}$/.test(pf.s);
        const addPairs = () => {
          if (!pfOk) return;
          const ws0 = weekStart(today), base = Date.now(), add = pf.days.map((w, k) => ({ id: base + k, kind: 'event', t: pf.t.trim(), area: 'study', h: Math.round((Number(pf.len) || day.pairLen) / 60 * 100) / 100, due: addDay(ws0, (w + 6) % 7), time: pf.s, pri: 1, note: pf.room.trim(), repeat: 'weekly', until: isDate(pf.until) ? pf.until : '', folder: pf.folder === '' ? '' : Number(pf.folder), done: false }));
          const ids = new Set(add.map(x => x.id));
          setItems(its => [...its, ...add]);
          if (isDate(pf.until) && pf.until !== day.semEnd) setDay(d => ({ ...d, semEnd: pf.until }));
          setToast({ text: tf("Додано в розклад: {name}", { name: pf.t.trim() }), undo: () => setItems(its => its.filter(x => !ids.has(x.id))) });
          setPf(null);
        };
        const delPair = it => { setItems(its => its.filter(x => x.id !== it.id)); setToast({ text: tr("Видалено") + ': ' + it.t, undo: () => setItems(its => [...its, it]) }); };
        const cPairs = <div className="card prc"><p className="sec" id="set-pairs">{tr("Розклад пар")}</p>
          {/* підписка на розклад за посиланням (iCal: WebUntis, Google Calendar, будь-який .ics) */}
          <section className="prc-sub" aria-labelledby="ics-h"><h3 className="dayc-t" id="ics-h">{tr("Підписка за посиланням")}</h3>
            {ics.url ? <>
              <p className="ics-st num"><Icon n="sync" s={18} /><span><b>{icsMask(ics.url)}</b><br />{icsBusy ? tr("Оновлюю…") : ics.last ? tf("Оновлено {ago} · подій: {n}", { ago: agoTxt(ics.last), n: ics.n || 0 }) : tr("Ще не оновлювалось")}</span></p>
              {ics.err && <p className="hint err" role="alert">{tr(ICS_ERR[ics.err] || ICS_ERR.net)}</p>}
              {!icsOff ? <div className="row"><button className="btn2" disabled={icsBusy} onClick={() => icsRefresh(ics.url, false)}>{icsBusy ? tr("Оновлюю…") : tr("Оновити зараз")}</button><button className="btn2 wn" id="ics-off-btn" onClick={() => setIcsOff(true)}>{tr("Відключити")}</button></div>
                : <div className="ics-off" role="group" aria-labelledby="ics-off-t"><p id="ics-off-t">{tfp(items.filter(i => i.src === 'ical').length, ["Відключити підписку? З плану буде видалено {n} подію з розкладу. Ручні пари й задачі лишаться.", "Відключити підписку? З плану буде видалено {n} події з розкладу. Ручні пари й задачі лишаться.", "Відключити підписку? З плану буде видалено {n} подій з розкладу. Ручні пари й задачі лишаться."])}</p>
                  <div className="row"><button className="btn2 wn" onClick={icsDisconnect}>{tr("Відключити й видалити")}</button><button className="btn2" autoFocus onClick={() => { setIcsOff(false); setTimeout(() => { const b = document.getElementById('ics-off-btn'); if (b) b.focus(); }, 0); }}>{tr("Скасувати")}</button></div></div>}
              <p className="hint">{tr("Розклад оновлюється, коли ви відкриваєте застосунок (не частіше ніж раз на 6 годин). Змінювати уроки треба в джерелі — тут лише ваші примітки.")}</p>
            </> : <>
              <p className="hint">{tr("Вставте посилання на календар (iCal, .ics) — уроки з’являться в Плані й оновлюватимуться самі.")}</p>
              <label className="flab ics-lbl" htmlFor="prc-url">{tr("Посилання на календар")}</label>
              <div className="prc-sub-r">
                <input id="prc-url" type="url" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="https://… або webcal://…" value={icsDraft} aria-invalid={ics.err ? true : undefined} aria-describedby={ics.err ? 'ics-err ics-help' : 'ics-help'}
                  onChange={e => { setIcsDraft(e.target.value); if (ics.err) setIcsS(x => ({ ...x, err: '' })); }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); icsConnect(); } }} />
                <button className="btn-a" disabled={!icsDraft.trim() || icsBusy} onClick={icsConnect}>{icsBusy ? tr("Підключаю…") : tr("Підключити")}</button></div>
              {ics.err && <p className="hint err" id="ics-err" role="alert">{tr(ICS_ERR[ics.err] || ICS_ERR.net)}</p>}
              <p className="hint" id="ics-help">{tr("Де взяти: у WebUntis посилання на розклад зазвичай є в профілі (розділ «Freigaben» або iCal), якщо школа чи університет увімкнули цю функцію. У Google Календарі — у налаштуваннях календаря, «Секретна адреса у форматі iCal».")}</p>
            </>}
            <p className="hint ics-priv">{tr("Посилання особисте (містить ключ доступу). Воно зберігається лише на цьому пристрої: не синхронізується й не потрапляє в резервну копію.")}</p>
          </section>
          <h3 className="dayc-t prc-man">{tr("Додані вручну")}</h3>
          {!pairs.length && !pf && <p className="hint">{ics.url ? tr("Пари з розкладу за посиланням додаються автоматично. Вручну — лише те, чого в ньому немає.") : tr("Пар ще немає. Додайте їх один раз — вони повторюватимуться щотижня.")}</p>}
          {[1, 2, 3, 4, 5, 6, 0].map(w => { const l = pairs.filter(x => pWd(x) === w).sort((x, y) => (x.time || '').localeCompare(y.time || '')); return l.length > 0 && <div key={w} className="prc-d" role="group" aria-label={wdName(w)}>
            <h3 className="tlbl">{wdName(w)}</h3>
            {l.map(x => <div key={x.id} className="prc-r"><button className="prc-b" onClick={() => openEdit(x)}><b className="num">{x.time}</b><span><span className="prc-n">{x.t}</span><span className="cap">{fmtDur((Number(x.h) || 1) * 60)}{x.note ? ' · ' + x.note.split('\n')[0] : ''}{isDate(x.until) ? ' · ' + tf("до {date}", { date: dm(x.until) }) : ''}</span></span></button>
              <button className="ibtn" onClick={() => delPair(x)} aria-label={tr("Видалити") + ': ' + x.t + ', ' + wdName(w)} title={tr("Видалити")}><Icon n="trash" s={18} /></button></div>)}
          </div>; })}
          {!pf && <button className="btn2 btn-ic" style={{ marginTop: 8 }} onClick={() => setPf(pf0())}><Icon n="plus" s={18} />{tr("Додати пару")}</button>}
          {pf && <section className="prf" aria-labelledby="prf-h"><h3 className="dayc-t" id="prf-h">{tr("Нова пара")}</h3>
            <label className="flab" htmlFor="prf-t">{tr("Назва")}</label><input id="prf-t" autoFocus value={pf.t} onChange={e => setPf({ ...pf, t: e.target.value })} placeholder={tr("Наприклад: Фізика")} />
            <span className="flab" id="prf-d">{tr("Дні тижня")}</span>
            <div className="prf-w" role="group" aria-labelledby="prf-d">{[1, 2, 3, 4, 5, 6].map(w => <button key={w} className="qn" aria-pressed={pf.days.includes(w)} aria-label={wdName(w)} onClick={() => setPf(p0 => ({ ...p0, days: p0.days.includes(w) ? p0.days.filter(x => x !== w) : [...p0.days, w] }))}>{tr(DN[w])}</button>)}</div>
            <div className="prf-2"><label><span className="flab">{tr("Початок")}</span><input type="time" value={pf.s} onChange={e => setPf({ ...pf, s: e.target.value })} /></label>
              <label><span className="flab">{tr("Тривалість")}</span><span className="fsuf"><input type="number" min="15" max="300" step="5" value={pf.len} onChange={e => setPf({ ...pf, len: e.target.value })} /><span>{tr("хв")}</span></span></label></div>
            <label className="flab" htmlFor="prf-r">{tr("Аудиторія")}</label><input id="prf-r" value={pf.room} onChange={e => setPf({ ...pf, room: e.target.value })} />
            {folders.length > 0 && <><label className="flab" htmlFor="prf-f">{tr("Предмет (папка)")}</label><select id="prf-f" value={pf.folder} onChange={e => setPf({ ...pf, folder: e.target.value })}><option value="">{tr("Без папки")}</option>{folders.map(fo => <option key={fo.id} value={fo.id}>{folderPath(folders, fo.id)}</option>)}</select></>}
            <label className="flab" htmlFor="prf-u">{tr("Кінець семестру")}</label><input id="prf-u" type="date" min={today} value={pf.until} aria-describedby="prf-u-h" onChange={e => setPf({ ...pf, until: e.target.value })} />
            <p className="hint" id="prf-u-h">{tr("Після цієї дати пари не показуються й не плануються.")}</p>
            <div className="row"><button className="btn-a" disabled={!pfOk} onClick={addPairs}>{tr("Додати пару")}</button><button className="btn2" onClick={() => setPf(null)}>{tr("Скасувати")}</button></div>
          </section>}
        </div>;
        const cNew = <div className="card"><label className="sec" htmlFor="set-new">{tr("Нових карток на день")}</label>
          <input id="set-new" type="number" min="0" max="200" step="1" value={newLim} aria-describedby="set-new-h" onChange={e => setUi({ ...ui, newPerDay: Math.min(200, Math.max(0, parseInt(e.target.value, 10) || 0)) })} />
          <p className="hint" id="set-new-h" style={{ marginTop: 8 }}>{tr("Скільки нових карток додавати до щоденного повторення. Картки, які вже вчите, показуються завжди, коли настає їхній час.")}</p></div>;
        const cPass = <div className="card"><div className="sec" id="pass-title">{tr("Пароль доступу до ШІ та синхронізації")}</div>
          <div className="sub" id="pass-hint" style={{ marginBottom: 10 }}>{tr("Потрібен, якщо власник застосунку встановив пароль. Без нього ШІ та синхронізація не працюватимуть.")}</div>
          <input type="password" placeholder={tr("Пароль")} aria-labelledby="pass-title" aria-describedby="pass-hint" defaultValue={localStorage.getItem('helper-pass') || ''} onChange={e => localStorage.setItem('helper-pass', e.target.value)} /></div>;
        // Клавіатурні скорочення (iPad): вимикач однолітерних (WCAG 2.1.4) і список із того ж реєстру, що й обробники
        const cKeys = <div className="card kbc">
          <button className={'tg' + (oneKeys ? ' on' : '')} aria-pressed={oneKeys} onClick={() => { const v = !oneKeys; setOneKeysS(v); setOneKeys(v); }}>
            <span>{tr("Однолітерні скорочення")}<small className="tgsub">{tr("Клавіші без ⌘ у редакторі й Плані: P — ручка, E — гумка, T — сьогодні. Вимкніть, якщо натискаєте їх випадково.")}</small></span><b>{oneKeys ? '✓' : ''}</b></button>
          <button className="btn2 kbc-all" onClick={openKb}>{tr("Показати всі скорочення")} · ⌘/</button>
          {kbList(false)}</div>;
        const back = <button className="btn alt" onClick={() => setTab('today')}>{tr("Назад")}</button>;
        const head = <div className="top"><h1>{tr("Налаштування")}</h1>{aiBtn}</div>;
        // iPad: розділи (ipad-layout-spec 9, I7). m — одна колонка 640 з розділами підряд; l/xl — список розділів + деталі ≤560
        const passSet = (() => { try { return !!localStorage.getItem('helper-pass'); } catch (e) { return false; } })();
        const SECS = [
          ['day', tr("Мій день"), 'today', day.dayWin[1].s + '–' + day.dayWin[1].e, tr("Звідси План знає, коли у вас вільно і скільки навчання ставити на день."), cDay],
          ['pairs', tr("Розклад пар"), 'cal', [ics.url ? 'iCal' : '', pairs.length ? tfp(pairs.length, ["{n} вручну", "{n} вручну", "{n} вручну"]) : ''].filter(Boolean).join(' · '), tr("Пари вводяться один раз на семестр і повторюються щотижня."), cPairs],
          ['gen', tr("Загальні"), 'set', (ui.lang === 'de' ? 'Deutsch' : 'Українська'), tr("Мова інтерфейсу й тема."), <>{cLang}{cTheme}</>],
          ['acc', tr("Акаунт"), 'user', auth.enabled ? auth.email : activeAccount() ? activeAccount().name : tr("Локальний"), tr("Один акаунт на кількох пристроях."), auth.enabled ? <AccountCard onBackup={saveBackup} backupBusy={bkBusy} onBeforeSignOut={() => runSync({ manual: true })} /> : cAcc],
          ['sync', tr("Синхронізація"), 'sync', sy.on ? tr("Увімкнено") : tr("Вимкнено"), tr("Обмін даними між пристроями цього акаунта."), cSync],
          ['data', tr("Дані"), 'data', bkm.last ? new Date(bkm.last).toLocaleDateString(loc(), { day: 'numeric', month: 'short' }) : '', tr("Резервна копія у файл і відновлення з неї."), cData],
          ['learn', tr("Навчання"), 'study', '', tr("Скільки нових карток додавати щодня."), cNew],
          ['ai', tr("Доступ до ШІ"), 'key', passSet ? tr("Пароль задано") : '', tr("Пароль для Помічника й синхронізації."), cPass],
          ['keys', tr("Клавіатурні скорочення"), 'kbd', '⌘/', tr("Для Magic Keyboard або іншої клавіатури. Замість ⌘ працює Ctrl."), cKeys]
        ];
        // телефон і вузька область: список розділів → екран розділу з «‹ Налаштування» (V-11; структура §1.2)
        if (win === 'c' || rc === 's') {
          const list = SECS.filter(x => win !== 'c' || x[0] !== 'keys');
          if (!phOpen) return <>{head}<nav className="setn setn-ph" aria-label={tr("Розділи налаштувань")}>
            {list.map(([k, n, ic, v]) => <button key={k} className="setn-i" onClick={() => { setSetSec(k); setPhOpen(true); window.scrollTo(0, 0); }}>
              <span className="setn-ic" aria-hidden="true"><Icon n={ic} s={20} /></span><span className="setn-n">{n}</span>{v && <span className="setn-v">{v}</span>}<Icon n="chevR" s={18} /></button>)}
          </nav></>;
          const cur0 = list.find(x => x[0] === setSec) || list[0];
          return <section className="setd setd-ph" aria-labelledby="sd-cur">
            <button className="lnk seth-b" onClick={() => { setPhOpen(false); setTimeout(() => { const b = [...document.querySelectorAll('.setn-ph .setn-i')].find(x => x.textContent.startsWith(cur0[1])); if (b) b.focus(); }, 0); }}><Icon n="chevL" s={18} />{tr("Налаштування")}</button>
            <h1 className="setd-t" id="sd-cur" tabIndex={-1} ref={el => { if (el && document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('setn-i')) el.focus({ preventScroll: true }); }}>{cur0[1]}</h1>
            <p className="setd-s">{cur0[4]}</p>{cur0[5]}</section>;
        }
        if (rc === 'm') return <div className="setw one">{head}{SECS.map(([k, n, , , d, body]) => <section key={k} className="setd" aria-labelledby={'sd-' + k}><h2 className="setd-t" id={'sd-' + k}>{n}</h2><p className="setd-s">{d}</p>{body}</section>)}</div>;
        const cur = SECS.find(s => s[0] === setSec) || SECS[0];
        return <>{head}<div className="setw two">
          <nav className="setn" aria-label={tr("Розділи налаштувань")}>
            {SECS.map(([k, n, ic, v]) => <button key={k} className="setn-i" aria-current={cur[0] === k ? 'true' : undefined} onClick={() => setSetSec(k)}>
              <span className="setn-ic" aria-hidden="true"><Icon n={ic} s={20} /></span><span className="setn-n">{n}</span>{v && <span className="setn-v">{v}</span>}</button>)}
          </nav>
          <section className="setd mdfade" key={'sd-' + cur[0]} aria-labelledby="sd-cur"><h2 className="setd-t" id="sd-cur">{cur[1]}</h2><p className="setd-s">{cur[4]}</p>{cur[5]}</section>
        </div></>;
      })()}
      </div></main>
      {/* шари з порталу (редактор, аркуші Матеріалів) — тут, перед панеллю Помічника: порядок фокуса «шар → панель» (a11y #2) */}
      <div id="layers" />
      <div id="app-live" className="vh" role="status" aria-live="polite" />

      {/* один «+» на екран: План — FAB лише на телефоні (на iPad — рядок швидкого вводу); Матеріали — нова папка */}
      {/* один «+» на екран: План — FAB лише на телефоні (на iPad — рядок швидкого вводу); Матеріали — FAB/«Створити» всередині Materials */}
      {tab === 'plan' && <button className="fab phone-only" onClick={() => openNew(false)} aria-label={tr("Додати задачу або подію")} title={tr("Додати задачу або подію")}><Icon n="plus" s={26} /></button>}

      {sheet && win !== 'c' && (() => {
        const ttl = sheet === 'new' ? (!more ? tr("Новий запис") : exm ? tr("Новий іспит") : ev ? tr("Нова подія") : tr("Нова задача")) : (exm ? tr("Змінити іспит") : ev ? tr("Змінити подію") : tr("Змінити задачу"));
        return <div className="ov ovt" onClick={closeSheet}><div className="sheet fsh wide" role="dialog" aria-modal="true" aria-labelledby="sheet-title" onClick={e => e.stopPropagation()}>
          {/* D10: одна основна кнопка в шапці. Швидкий ввід (повна форма згорнута) — «Розпізнати» (розбір рядка), повна форма — «Додати».
              Рядок швидкого вводу без власної кнопки й ховається, коли відкрито «Більше параметрів». */}
          {sheet === 'new' && !more ? formHead('sheet-title', tr("Нова задача"), closeSheet, null)
            : formHead('sheet-title', ttl, closeSheet, sheet === 'new' ? tr("Додати") : tr("Готово"), saveTask, !!buildItem(f))}
          <div className="fbody">
            {sheet === 'new' && <>
              {/* «Скло», раунд 2 (В-1): те саме швидке поле, що на «Сьогодні» — #сфера @папка ! і чипи розбору; збереження — його власне (QuickAdd.submit) */}
              {!more && <div className="nq"><QuickAdd items={items} setItems={setItems} folders={folders} today={today} defDate={f.due || today} setToast={setToast} onFull={openFromQuick} markNew={markNew} inputId="qa-sheet" autoFocus onAdded={closeSheet} /></div>}
              {qaMsg && <div className="sub qmsg" role="status">{qaMsg}</div>}
              {previewCard(true)}
              <button className="more" aria-expanded={more} aria-controls="full-form" onClick={() => setMore(!more)}><span>{tr("Більше параметрів")}</span><Icon n="chevD" s={20} /></button>
            </>}
            {(sheet !== 'new' || more) && <div id="full-form">{formRows(f, setF, 'sf-', sheet !== 'new' || more)}</div>}
            {sheet !== 'new' && <div className="fdel"><button className="btn2 wn" onClick={() => del(sheet)}>{exm ? tr("Видалити іспит") : tr("Видалити")}</button></div>}
          </div>
        </div></div>; })()}
      {sheet && win === 'c' && <div className="ov" onClick={closeSheet}><div className="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" onClick={e => e.stopPropagation()}>
        <div className="shd"><h2 id="sheet-title">{sheet === 'new' ? (!more ? tr("Новий запис") : exm ? tr("Новий іспит") : ev ? tr("Нова подія") : tr("Нова задача")) : (exm ? tr("Змінити іспит") : ev ? tr("Змінити подію") : tr("Змінити задачу"))}</h2>
          <button className="ib" onClick={closeSheet} aria-label={tr("Закрити")} title={tr("Закрити")}><Icon n="close" s={22} /></button></div>
        {sheet === 'new' && <>
          {quickInput('qa-sheet', true)}
          {qaMsg && <div className="sub qmsg" role="status">{qaMsg}</div>}
          {previewCard(true)}
          <button className="more" aria-expanded={more} aria-controls="full-form" onClick={() => setMore(!more)}><span>{tr("Більше параметрів")}</span><Icon n="chevD" s={20} /></button>
        </>}
        {(sheet !== 'new' || more) && <div id="full-form">
        <div className="seg" role="group" aria-label={tr("Тип запису")}><button className={f.kind === 'task' ? 'on' : ''} aria-pressed={f.kind === 'task'} onClick={() => setF({ ...f, kind: 'task' })}>{tr("Задача")}</button><button className={ev ? 'on' : ''} aria-pressed={ev} onClick={() => setF({ ...f, kind: 'event' })}>{tr("Подія")}</button><button className={exm ? 'on' : ''} aria-pressed={exm} onClick={() => setF({ ...f, kind: 'exam' })}>{tr("Іспит")}</button></div>
        {exm ? <div className="exf">
          <label className="flab" htmlFor="ex-t">{tr("Предмет")}</label>
          <input id="ex-t" autoFocus={sheet !== 'new' || more} placeholder={tr("Наприклад: Анатомія")} value={f.t} onChange={e => setF({ ...f, t: e.target.value })} />
          <div className="row"><div className="exf-c"><label className="flab" htmlFor="ex-d">{tr("Дата")}</label><input id="ex-d" type="date" value={f.due} onChange={e => setF({ ...f, due: e.target.value })} aria-describedby={!isDate(f.due) ? 'ex-dh' : undefined} /></div>
            <div className="exf-c"><label className="flab" htmlFor="ex-tm">{tr("Час (необов’язково)")}</label><input id="ex-tm" type="time" value={f.time} onChange={e => setF({ ...f, time: e.target.value })} /></div></div>
          {!isDate(f.due) && <p className="hint" id="ex-dh">{tr("Вкажіть дату іспиту.")}</p>}
          {folders.length > 0 && <><label className="flab" htmlFor="ex-f">{tr("Папка з матеріалами (необов’язково)")}</label>
            <select id="ex-f" value={f.folder} onChange={e => setF({ ...f, folder: e.target.value })}><option value="">{tr("Без папки")}</option>{folders.map(fo => <option key={fo.id} value={fo.id}>{folderPath(folders, fo.id)}</option>)}</select></>}
          <label className="flab" htmlFor="ex-n">{tr("Нотатка")}</label>
          <textarea id="ex-n" rows={2} placeholder={tr("Наприклад: аудиторія, що взяти з собою")} value={f.note} onChange={e => setF({ ...f, note: e.target.value })} />
          <div className="row"><button className="btn" onClick={saveTask} disabled={!f.t.trim() || !isDate(f.due)}>{sheet === 'new' ? tr("Додати іспит") : tr("Зберегти")}</button>
            {sheet !== 'new' && <button className="btn alt" onClick={() => del(sheet)}>{tr("Видалити")}</button>}</div>
        </div> : <>
        <input style={{ marginTop: 12 }} autoFocus={sheet !== 'new' || more} placeholder={ev ? tr("Наприклад: стоматолог") : tr("Що потрібно зробити або вивчити")} value={f.t} onChange={e => setF({ ...f, t: e.target.value })} />
        <div className="row"><select value={f.area} onChange={e => setF({ ...f, area: e.target.value })}>{Object.entries(AREA).map(([k, v]) => <option key={k} value={k}>{tr(v)}</option>)}</select>
          {ev ? <input type="time" aria-label={tr("Час")} title={tr("Час")} value={f.time} onChange={e => setF({ ...f, time: e.target.value })} /> : <input type="number" min="0.5" step="0.5" placeholder={tr("Годин")} value={f.h} onChange={e => setF({ ...f, h: e.target.value })} />}</div>
        <div className="row"><input type="date" aria-label={tr("Дата")} title={tr("Дата")} value={f.due} onChange={e => setF({ ...f, due: e.target.value })} />
          {ev ? <input type="number" min="0.5" step="0.5" placeholder={tr("Тривалість, год")} value={f.h} onChange={e => setF({ ...f, h: e.target.value })} /> : <select value={f.pri} onChange={e => setF({ ...f, pri: e.target.value })}><option value={1}>{tr("Звичайна")}</option><option value={2}>{tr("Важлива")}</option></select>}</div>
        <div className="row"><select value={f.repeat} onChange={e => setF({ ...f, repeat: e.target.value })}>{Object.entries(REP).map(([k, v]) => <option key={k} value={k}>{tr(v)}</option>)}</select>
          {!ev && <input type="time" aria-label={tr("Час (необов’язково)")} title={tr("Час (необов’язково)")} value={f.time} onChange={e => setF({ ...f, time: e.target.value })} />}</div>
        {f.repeat !== 'none' && (() => { const d0 = f.due || selDate, bad = isDate(f.until) && f.until < d0; return <div className="untl">
          <label className="flab" htmlFor="f-until">{tr("До дати (необов’язково)")}</label>
          <input id="f-until" type="date" min={d0} value={f.until || ''} onChange={e => setF({ ...f, until: e.target.value })} aria-describedby="f-until-h" aria-invalid={bad || undefined} />
          <p className={'hint' + (bad ? ' err' : '')} id="f-until-h">{bad ? tr("Дата закінчення раніше за початок повтору.") : tr("Після цієї дати запис не показується й не планується.")}</p>
        </div>; })()}
        {folders.length > 0 && <div className="row"><select value={f.folder} onChange={e => setF({ ...f, folder: e.target.value })}><option value="">{tr("Без папки")}</option>{folders.map(fo => <option key={fo.id} value={fo.id}>{fo.name}</option>)}</select></div>}
        <textarea rows={2} placeholder={tr("Нотатка (необов’язково)")} value={f.note} onChange={e => setF({ ...f, note: e.target.value })} />
        <div className="row"><button className="btn" onClick={saveTask} disabled={f.repeat !== 'none' && isDate(f.until) && f.until < (f.due || selDate)}>{sheet === 'new' ? tr("Додати") : tr("Зберегти")}</button>
          {sheet !== 'new' && <button className="btn alt" onClick={() => del(sheet)}>{tr("Видалити")}</button>}</div>
        </>}
        </div>}
      </div></div>}

      {/* папка: створення та дії з меню «⋯» (перейменувати / колір / перемістити / видалити). Обкладинка й іконка зі старих версій зберігаються в даних. */}
      {fform && (() => {
        const mode0 = fform.mode || (fform.id ? 'name' : 'new'), mode = mode0 === 'color' ? 'look' : mode0, full = mode === 'new' || mode === 'look';
        const up = fform.parent == null || fform.parent === '' ? null : folders.find(x => x.id === fform.parent);
        const ttl = { new: fform.parent !== '' && fform.parent != null ? tr("Нова підпапка") : tr("Нова папка"), look: tr("Папка"), name: tr("Перейменувати папку"), move: tr("Перемістити папку"), delete: tr("Видалити папку?") }[mode];
        const hex = isHex(fform.color) ? fform.color.toLowerCase() : '';
        const inPal = FOLDER_COLORS.some(([c]) => c.toLowerCase() === hex);
        // старі папки без нової іконки: показуємо емодзі як раніше, у виборі «Без іконки» не позначено
        const curIco = fform.ico || (fform.icon ? '' : 'none');
        const pickCover = async file => {
          if (!file) return;
          setFform(p => ({ ...p, busy: true, err: '' }));
          try { const c = await shrink(file, 256, 0.75); setFform(p => (p ? { ...p, cover: c, busy: false } : p)); }
          catch (e) { setFform(p => (p ? { ...p, busy: false, err: tr("Не вдалося обробити зображення.") } : p)); }
        };
        // iPad: форма — зверху з шапкою «Скасувати — назва — Створити/Зберегти»; видалення — підтвердження 420 по центру
        const wideF = win !== 'c', headF = wideF && mode !== 'delete';
        return <div className={'ov' + (headF ? ' ovt' : '')} onClick={() => setFform(null)} onKeyDown={e => { if (e.key === 'Escape') setFform(null); }}><div className={'sheet' + (full ? ' ffe' : '') + (headF ? ' fsh' : '') + (wideF && mode === 'delete' ? ' conf' : '')} role="dialog" aria-modal="true" aria-labelledby="ff-title" onClick={e => e.stopPropagation()}>
          {headF ? formHead('ff-title', ttl, () => setFform(null), mode === 'new' ? tr("Створити") : tr("Зберегти"), saveFolder, !!fform.name.trim())
            : <div className="shd"><h2 id="ff-title">{ttl}</h2><button className="ib" onClick={() => setFform(null)} aria-label={tr("Закрити")} title={tr("Закрити")}><Icon n="close" s={22} /></button></div>}
          <div className={headF ? 'fbody' : undefined} style={headF ? undefined : { display: 'contents' }}>
          {full && <div className="ffe-prev" aria-hidden="true"><FolderGlyph color={fform.color} ico={fform.ico} emoji={fform.icon} cover={fform.cover} size={96} /><span>{fform.name.trim() || tr("Нова папка")}</span></div>}
          {(full || mode === 'name') && <><label className="flab" htmlFor="ff-name">{tr("Назва папки")}</label>
            <input id="ff-name" style={{ marginTop: 6 }} autoFocus={mode !== 'look'} value={fform.name} maxLength={40} onChange={e => setFform({ ...fform, name: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') saveFolder(); }} /></>}
          {full && <>
            <div className="flab" id="ff-col" style={{ marginTop: 16 }}>{tr("Колір")}</div>
            <div className="fcols" role="group" aria-labelledby="ff-col">
              {FOLDER_COLORS.map(([c, nm], i) => { const on = c.toLowerCase() === hex; return <button key={c} autoFocus={mode === 'look' && (inPal ? on : i === 0)} className="fcol" aria-pressed={on} aria-label={tr(nm)} title={tr(nm)} onClick={() => setFform({ ...fform, color: c })}><i style={{ background: c }} /></button>; })}
              <label className={'fcol fcustom' + (hex && !inPal ? ' on' : '')} title={tr("Свій колір")}><i style={hex && !inPal ? { background: hex } : undefined} /><input type="color" value={hex || '#7aa2ff'} onChange={e => setFform({ ...fform, color: e.target.value })} aria-label={tr("Свій колір")} /></label>
            </div>
            <div className="flab" id="ff-ico" style={{ marginTop: 16 }}>{tr("Іконка")}</div>
            <div className="ficos" role="group" aria-labelledby="ff-ico">
              {FICONS.map(([k, nm]) => <button key={k} className="fico" aria-pressed={curIco === k} aria-label={tr(nm)} title={tr(nm)} onClick={() => setFform({ ...fform, ico: k })}><LineIcon k={k} size={22} /></button>)}
            </div>
            <div className="flab" style={{ marginTop: 16 }}>{tr("Фото на фон")}</div>
            <div className="row ffe-ph">
              <button className="chip sm" disabled={fform.busy} onClick={() => { const el = document.getElementById('ff-file'); if (el) el.click(); }}>{fform.busy ? tr("Обробка…") : fform.cover ? tr("Замінити фото") : tr("Завантажити")}</button>
              <input id="ff-file" type="file" accept="image/*" className="hidefile" tabIndex={-1} aria-hidden="true" onChange={e => { pickCover(e.target.files && e.target.files[0]); e.target.value = ''; }} />
              {fform.cover && <button className="chip sm" onClick={() => setFform({ ...fform, cover: '' })}>{tr("Прибрати")}</button>}
            </div>
            {fform.err && <p className="sub" role="alert" style={{ color: 'var(--wn)', margin: '4px 0 0' }}>{fform.err}</p>}
          </>}
          {mode === 'move' && <><label className="flab" htmlFor="ff-par">{tr("Розташування")}</label>
            <select id="ff-par" style={{ marginTop: 6 }} autoFocus value={fform.parent == null ? '' : fform.parent} onChange={e => setFform({ ...fform, parent: e.target.value === '' ? '' : Number(e.target.value) })}>
              <option value="">{tr("Головний рівень")}</option>{folders.filter(x => x.id !== fform.id && (!fform.id || canMoveFolder(folders, fform.id, x.id))).map(x => <option key={x.id} value={x.id}>{folderPath(folders, x.id)}</option>)}</select></>}
          {mode === 'delete' && <p className="ff-p">{tr("Папку «")}{fform.name}{tr("» буде видалено. Її матеріали, задачі й підпапки не зникнуть: вони перейдуть у ")}{up ? '«' + up.name + '»' : tr("«Матеріали» (без папки)")}.</p>}
          {!headF && <div className="row" style={{ marginTop: 16 }}>{mode === 'delete'
            ? <><button className="btn danger" autoFocus onClick={delFolder}>{tr("Видалити папку")}</button><button className="btn alt" onClick={() => setFform(null)}>{tr("Скасувати")}</button></>
            : <button className="btn" onClick={saveFolder} disabled={!fform.name.trim()}>{mode === 'new' ? tr("Створити") : tr("Зберегти")}</button>}</div>}
          </div>
        </div></div>;
      })()}

      {/* сесія повторення: фокус-режим без навігації */}
      {rev && (() => {
        const tNow = Date.now();
        const end = () => { setRev(null); setShow(false); };
        const browse = rev.mode === 'browse';
        const all = browse ? cards.filter(c => rev.deck == null || (c.deck || '') === rev.deck).sort((a, b) => (a.seq || a.id) - (b.seq || b.id)) : [];
        const qd = browse ? all : srsQueue(cards, { deck: rev.deck, now: tNow, limit: newLim, ahead: true }).list;
        const c = browse ? all[Math.min(rev.i, all.length - 1)] : qd[0];
        const pv = !browse && show && c && rev.pvId === c.id ? rev.pv : null;
        const reveal = () => { if (!c) return; if (browse) { setShow(!show); return; } if (show) { setShow(false); return; } setRev(r => ({ ...r, pv: srsPreview(c, Date.now()), pvId: c.id })); setShow(true); };
        const grade = k => {
          if (!pv) return; const nc = pv[k];
          setCards(cs => cs.map(x => (x.id === c.id ? nc : x)));
          setRev(r => ({ ...r, n: r.n + 1, pv: null, pvId: null, said: tr("Збережено. Наступне повторення через") + ' ' + ivLabel(nc.due - tNow) }));
          setShow(false);
        };
        const go = d => { setRev(r => ({ ...r, i: Math.max(0, Math.min(all.length - 1, r.i + d)) })); setShow(false); };
        revKey.current = e => {
          if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
          if (e.target && e.target.closest && e.target.closest('.aip')) return; // фокус у панелі Помічника — клавіші сесії не діють
          if (e.key === 'Escape') { end(); return; }
          if (!c) return;
          if (e.key === ' ' && !(e.target && e.target.tagName === 'BUTTON' && !(e.target.classList && e.target.classList.contains('flip')))) { e.preventDefault(); if (!e.repeat) reveal(); return; }
          if (browse) { if (e.key === 'ArrowRight') go(1); if (e.key === 'ArrowLeft') go(-1); return; }
          // 1/2/3 — однолітерні (WCAG 2.1.4): лише з увімкненим вимикачем і без модифікаторів (реєстр shortcuts.js, група «Навчання»)
          const gk = pv && scFind(e, ['learn']);
          if (gk && gk.one && oneKeysOn()) { e.preventDefault(); grade(gk.id === 'g1' ? 'again' : gk.id === 'g2' ? 'good' : 'easy'); }
        };
        const isNewC = c && normCard(c, tNow).state === 0;
        const title = (rev.deck == null ? tr("Повторення") : deckName(rev.deck)) + (browse ? ' · ' + tr("перегляд") : '');
        // iPad (вікно ≥768): шапка «Завершити — назва — Помічник», смуга прогресу, колонка 680 по центру (ipad-layout-spec 8.2).
        // Панель Помічника в сесії — звичайна (поруч / поверх), тому шар не модальний, поки вона відкрита.
        const wideS = win !== 'c', pgDone = browse ? rev.i + 1 : rev.n, pgAll = browse ? all.length : rev.n + qd.length;
        return <div className={'nv rvs' + (wideS ? ' nvw' : '')} role="dialog" aria-modal={wideS && aiOpen ? undefined : 'true'} aria-labelledby="rvs-t">
          <div className="nvbar"><button className="chip" onClick={end}>{tr("Завершити")}</button><span className="sub" id="rvs-t">{title}{c ? ' · ' + (browse ? (rev.i + 1) + tr(" з ") + all.length : tr("залишилось") + ' ' + qd.length) : ''}</span>{wideS ? aiBtn : <span style={{ width: 44 }} />}</div>
          {wideS && pgAll > 0 && <div className="nvpg" role="progressbar" aria-label={tr("Прогрес")} aria-valuemin={0} aria-valuemax={pgAll} aria-valuenow={pgDone}><i style={{ width: (100 * pgDone / pgAll) + '%' }} /></div>}
          <div className="vh" aria-live="polite" role="status">{rev.said || ''}</div>
          <div className="nvcol">
          {c ? <>
            <button className="flip" autoFocus key={c.id + (browse ? ':' + rev.i : '')} onClick={reveal} onKeyUp={e => { if (e.key === ' ') e.preventDefault(); }} aria-describedby="rvs-hint">
              <span className="sub fdeck">{c.deck ? c.deck : tr("Без набору")}{!browse && isNewC && !show ? ' · ' + tr("нова") : ''}</span>
              {/* аудит №7: на звороті питання вторинне, відповідь велика (серифом); мітки — над своїм текстом */}
              {show ? <span className="fsides"><span className="flbl">{tr("Питання")}</span><span className="fqq">{c.q}</span><span className="fdiv" aria-hidden="true" />
                <span className="flbl">{tr("Відповідь")}</span><span className="fa fbig" aria-live="polite">{c.a}</span></span>
                : <span className="fsides"><span className="flbl">{tr("Питання")}</span><span className="fq">{c.q}</span></span>}
              <span className="sub" id="rvs-hint">{show ? (browse ? tr("Торкніться, щоб знову побачити питання") : tr("Оцініть, чи пам’ятали відповідь")) : tr("Торкніться або натисніть пробіл, щоб побачити відповідь")}</span>
            </button>
            {!browse && !show && <div className="rvs-a"><button className="btn-a big" onClick={reveal}>{tr("Показати відповідь")}</button></div>}
            {!browse && pv && <div className="rvs-g" role="group" aria-label={tr("Оцінка")}>
              <button className="rg again" onClick={() => grade('again')} aria-keyshortcuts={oneKeys ? '1' : undefined}><span className="rg-t">{tr("Не пам’ятаю")}</span><span className="rg-s">{ivLabel(pv.again.due - tNow)}</span></button>
              <button className="rg good" onClick={() => grade('good')} aria-keyshortcuts={oneKeys ? '2' : undefined}><span className="rg-t">{tr("Пам’ятаю")}</span><span className="rg-s">{ivLabel(pv.good.due - tNow)}</span></button>
              <button className="rg easy" onClick={() => grade('easy')} aria-keyshortcuts={oneKeys ? '3' : undefined}><span className="rg-t">{tr("Легко")}</span><span className="rg-s">{ivLabel(pv.easy.due - tNow)}</span></button>
            </div>}
            {!browse && <p className="hint rvs-k wide-only">{show ? (oneKeys ? tr("Клавіші: 1 — не пам’ятаю, 2 — пам’ятаю, 3 — легко") : '') : tr("Пробіл — показати відповідь")}</p>}
            {browse && <div className="row rvs-a"><button className="btn alt" disabled={rev.i <= 0} onClick={() => go(-1)}>{tr("Назад")}</button><button className="btn" disabled={rev.i >= all.length - 1} onClick={() => go(1)}>{tr("Далі")}</button></div>}
          </> : <div className="rv-done"><h2>{tr("На сьогодні все.")}</h2>
            <p className="sub">{rev.n ? tr("Повторено") + ': ' + nCards(rev.n) + '. ' : ''}{nextStr(nextUp(cards, { deck: rev.deck, now: tNow, limit: newLim }))}</p>
            <button className="btn" autoFocus onClick={end}>{tr("Готово")}</button></div>}
          </div>
        </div>;
      })()}
      {nview != null && <div className="nv">
        <div className="nvbar"><button className="chip" onClick={closeNote}>{tr("Закрити")}</button><span className="sub">{ntext.split(/\s+/).filter(Boolean).length} {tr(" слів")}</span>
          {flow ? <button className="chip" onClick={() => setFlow(false)}>{tr("Готово")}</button> : <button className="chip" onClick={enterFlow}>{tr("Писати в потоці")}</button>}</div>
        {flow ? (() => {
          // відкрили наявний текст у потоці — старі літери вже «розтанули», видно тільки нові
          const fl = flRef.current; if (fl.t !== ntext) { fl.t = ntext; fl.ts = Array(ntext.length).fill(0); }
          // по графемах, а не по UTF-16: емодзі (пари, ZWJ, тон шкіри) не розпадаються на «�»
          let from = Math.max(0, ntext.length - FLOW_N); const cc = ntext.charCodeAt(from); if (cc >= 0xDC00 && cc <= 0xDFFF) from++;
          const vis = [];
          for (const { i, s } of flowGraphemes(ntext.slice(from))) {
            let t = 0; for (let k = from + i; k < from + i + s.length; k++) t = Math.max(t, fl.ts[k] || 0);
            vis.push(<FlCh key={(from + i) + ':' + t} t={t} c={s === '\n' || s === '\t' ? ' ' : s} />);
          }
          return (
          <div className="flow" onClick={() => taRef.current && taRef.current.focus()}>
            <textarea ref={taRef} className="hid" autoFocus value={ntext} onChange={e => flowIn(e.target.value)} onSelect={flowEnd} onFocus={flowEnd} onCompositionStart={() => { flComp.current = true; }} onCompositionEnd={e => { flComp.current = false; flowEnd(e); }} aria-describedby="flow-h" aria-label={tr("Писати в потоці")} />
            <div className="fline" aria-hidden="true"><span className="ftx">{vis}<i className="cur" /></span></div>
            <div className="sub fh" id="flow-h">{tr("Пишіть без зупинки. Текст з’явиться, коли натиснете «Готово»")}</div>
          </div>); })() : <>
          <textarea className="ned" value={ntext} onChange={e => setNtext(e.target.value)} placeholder={tr("Почніть писати…")} />
          {folders.length > 0 && <select value={(notes.find(n => n.id === nview) || {}).folder || ''} onChange={e => setNotes(notes.map(n => n.id === nview ? { ...n, folder: e.target.value === '' ? '' : Number(e.target.value) } : n))} style={{ marginBottom: 10 }}><option value="">{tr("Без папки")}</option>{folders.map(fo => <option key={fo.id} value={fo.id}>{fo.name}</option>)}</select>}
          <button className="chip" onClick={delNote}>{tr("Видалити нотатку")}</button></>}
      </div>}

      {tt && <div className={'nv' + (win !== 'c' ? ' nvw tst' : '')}>
        <div className="nvbar"><button className="chip" onClick={() => setTview(null)}>{tr("Закрити")}</button><span className="sub">{tt.done ? tr("Результат") : (qi + 1) + tr(" з ") + tt.qs.length}</span>{win !== 'c' ? aiBtn : <span />}</div>
        {win !== 'c' && !tt.done && <div className="nvpg" role="progressbar" aria-label={tr("Прогрес")} aria-valuemin={0} aria-valuemax={tt.qs.length} aria-valuenow={qi + 1}><i style={{ width: (100 * (qi + 1) / tt.qs.length) + '%' }} /></div>}
        {!tt.done ? (() => { const q = tt.qs[qi]; return (
          <div className="quiz">
            <div className="qq">{q.q}</div>
            {q.type === 'choice' ? q.options.map((o, j) => <button key={j} className={'opt' + (tt.ans[qi] === j ? ' on' : '')} aria-pressed={win !== 'c' ? tt.ans[qi] === j : undefined} onClick={() => setAns(tt, qi, j)}>{win !== 'c' ? <><span className="opt-k" aria-hidden="true">{String.fromCharCode(65 + j)}</span><span className="opt-t">{o}</span></> : o}</button>)
              : <textarea rows={6} value={tt.ans[qi] || ''} onChange={e => setAns(tt, qi, e.target.value)} placeholder={tr("Ваша відповідь")} />}
            <div className={'row' + (win !== 'c' ? ' qnav' : '')} style={{ marginTop: 16 }}>{qi > 0 && <button className="btn alt" onClick={() => setQi(qi - 1)}>{tr("Назад")}</button>}
              {qi < tt.qs.length - 1 ? <button className="btn" onClick={() => setQi(qi + 1)}>{tr("Далі")}</button> : <button className="btn" onClick={() => patchTest(tt.id, { done: true })}>{tr("Завершити")}</button>}</div>
          </div>); })() : (
          <div className="quiz">
            <div className="big">{r1(tScore(tt))} {tr(" з ")}{tt.qs.length}</div><div className="sub" style={{ marginBottom: 16 }}>{Math.round(tScore(tt) / tt.qs.length * 100)}%</div>
            {tt.qs.some((q, i) => q.type === 'open' && (tt.ans[i] || '').trim() && !(tt.grades && tt.grades[i])) && <button className="btn" style={{ marginBottom: 14 }} onClick={() => gradeOpen(tt)} disabled={tbusy}>{tbusy ? tr("Перевіряю…") : tr("Оцінити відкриті відповіді через ШІ")}</button>}
            {tt.qs.map((q, i) => { const ok = okOf(tt, q, i); return (
              <div className="card" key={i}><div className="sec">{tr("Питання ")}{i + 1}</div><div className="t">{q.q}</div>
                <div className={'verdict ' + (ok === true ? 'ok' : ok === false ? 'bad' : '')}>{ok === true ? tr("Вірно") : ok === false ? tr("Невірно") : tr("Чекає на оцінку")}</div>
                {q.type === 'choice' ? <><div className="sub">{tr("Ваша відповідь: ")}{tt.ans[i] != null ? q.options[tt.ans[i]] : '—'}</div>{ok === false && <div className="sub">{tr("Правильна: ")}{q.options[q.answer]}</div>}</>
                  : <><div className="sub">{tr("Ваша відповідь: ")}{tt.ans[i] || '—'}</div><div className="sub">{tr("Еталон: ")}{q.answer}</div>{tt.grades && tt.grades[i] && <div className="sub">{r1(tt.grades[i].score)}: {tt.grades[i].comment}</div>}</>}
                {q.explain && <div className="note">{q.explain}</div>}
                {ok === false && (() => {
                  const key = tt.id + ':' + i, st = xbusy[key], txt = tt.expl && tt.expl[i], op = !!xopen[key], bid = 'xp-' + tt.id + '-' + i;
                  return <div className="xpl">
                    <button className="chip sm xpl-b" aria-expanded={op && (!!txt || !!st)} aria-controls={bid} onClick={() => { if (txt) setXopen(o => ({ ...o, [key]: !op })); else explainQ(tt, i); }} disabled={st === 'busy'}>
                      <Icon n="ai" s={16} />{txt ? (op ? tr("Сховати пояснення") : tr("Пояснення")) : tr("Поясни")}</button>
                    <div id={bid} className="xpl-o" aria-live="polite" aria-busy={st === 'busy' ? 'true' : undefined}>
                      {op && st === 'busy' && xlive[key] && <div className="xpl-t"><Rich text={xlive[key]} /></div>}
                      {op && st === 'busy' && !xlive[key] && <p className="xpl-l"><span className="typing" aria-hidden="true"><i /><i /><i /></span>{tr("Пояснюю…")}</p>}
                      {op && (st === 'err' || st === 'e401') && <div className="xpl-e" role="alert"><span>{st === 'e401' ? tr("Введіть пароль у налаштуваннях (шестерня вгорі) і повторіть запит.") : tr("Не вдалося отримати пояснення.")}</span><button className="chip sm" onClick={() => explainQ(tt, i)}>{tr("Повторити")}</button></div>}
                      {op && txt && !st && <div className="xpl-t"><Rich text={txt} /></div>}
                    </div>
                  </div>; })()}</div>); })}
            <div className="row"><button className="btn alt" onClick={() => cardsFromTest(tt)}>{tr("Картки з помилок")}</button><button className="btn alt" onClick={() => { patchTest(tt.id, { ans: {}, grades: {}, done: false }); setQi(0); setTmsg(''); }}>{tr("Пройти знову")}</button></div>
            {tmsg && <div className="sub">{tmsg}</div>}
          </div>)}
      </div>}


      {ctp && (() => {
        const nSel = ctp.rows.filter(r => r.on).length, dname = ctp.deck === 'new' ? ctp.draft.trim() : ctp.deck.slice(2);
        return <div className="ov" onClick={() => setCtp(null)} onKeyDown={e => { if (e.key === 'Escape') setCtp(null); }}><div className="sheet ctp" role="dialog" aria-modal="true" aria-labelledby="ctp-t" onClick={e => e.stopPropagation()}>
          <div className="shd"><h2 id="ctp-t">{tr("Картки з помилок")}</h2><button className="ib" onClick={() => setCtp(null)} aria-label={tr("Закрити")} title={tr("Закрити")}><Icon n="close" s={22} /></button></div>
          <label className="flab" htmlFor="ctp-deck">{tr("Набір")}</label>
          <select id="ctp-deck" autoFocus value={ctp.deck} onChange={e => setCtp({ ...ctp, deck: e.target.value })}>
            <option value="new">{tr("Новий набір…")}</option>{decks.map(d => <option key={d.name} value={'d:' + d.name}>{deckName(d.name)} · {nCards(d.all)}</option>)}</select>
          {ctp.deck === 'new' && <><label className="vh" htmlFor="ctp-name">{tr("Назва набору")}</label><input id="ctp-name" style={{ marginTop: 8 }} placeholder={tr("Назва набору")} value={ctp.draft} onChange={e => setCtp({ ...ctp, draft: e.target.value })} /></>}
          <div className="ctp-h"><span className="flab" id="ctp-l">{tr("Картки")} · {nSel}{tr(" з ")}{ctp.rows.length}</span>
            <button className="lnk" onClick={() => setCtp({ ...ctp, rows: ctp.rows.map(r => ({ ...r, on: nSel < ctp.rows.length })) })}>{nSel < ctp.rows.length ? tr("Позначити всі") : tr("Зняти всі")}</button></div>
          <ul className="ctp-l" aria-labelledby="ctp-l">{ctp.rows.map((r, k) => <li key={k}><label className="a-pvr">
            <input type="checkbox" checked={r.on} onChange={() => setCtp({ ...ctp, rows: ctp.rows.map((x, j) => (j === k ? { ...x, on: !x.on } : x)) })} />
            <span className="a-pvt"><span className="a-pvn">{r.q}</span><span className="a-pvm">{r.a}</span></span></label></li>)}</ul>
          <div className="row" style={{ marginTop: 14 }}><button className="btn-a" disabled={!nSel || !dname} onClick={confirmCtp}>{tr("Додати")} {nSel ? nSel + ' ' + plural(nSel, "картку", "картки", "карток") : ''}</button><button className="btn2" onClick={() => setCtp(null)}>{tr("Скасувати")}</button></div>
          {ctp.deck === 'new' && !dname && <p className="hint">{tr("Спершу напишіть назву набору.")}</p>}
        </div></div>;
      })()}

      {/* відновлення з резервної копії: превʼю → вибір «Додати до наявних» / «Замінити все» → підтвердження. Скасування нічого не змінює. */}
      {bk && (() => {
        const c = bk.info && bk.info.counts, busy = bk.step === 'busy';
        const when = bk.info && bk.info.created ? new Date(bk.info.created).toLocaleString(loc(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
        const close = () => { if (!busy) closeBk(); };
        return <div className="ov" onClick={close} onKeyDown={e => { if (e.key === 'Escape') close(); }}><div className="sheet bkd" role="dialog" aria-modal="true" aria-labelledby="bkd-t" aria-busy={busy || undefined} onClick={e => e.stopPropagation()}>
          <div className="shd"><h2 id="bkd-t">{bk.step === 'done' ? tr("Дані відновлено") : bk.step === 'error' ? tr("Не вдалося відновити") : tr("Відновити з копії")}</h2>
            <button className="ib" onClick={close} disabled={busy} aria-label={tr("Закрити")} title={tr("Закрити")}><Icon n="close" s={22} /></button></div>
          {busy && <p className="sub" role="status">{tr("Зачекайте…")}</p>}
          {bk.step === 'error' && <><p className="sub" role="alert">{bk.msg}</p><div className="row" style={{ marginTop: 14 }}><button className="btn2" autoFocus onClick={closeBk}>{tr("Закрити")}</button></div></>}
          {bk.step === 'preview' && c && <>
            <p className="bkd-f">{bk.name}{when ? ' · ' + tr("створено") + ' ' + when : ''}{bk.info.account ? ' · ' + bk.info.account : ''}</p>
            <p className="bkd-n" role="status">{tr("Знайдено")} {c.records} {plural(c.records, "запис", "записи", "записів")}, {c.docs} {plural(c.docs, "документ", "документи", "документів")}</p>
            <ul className="bkd-l">
              <li>{tr("Задачі, події й іспити")}: {c.items}</li><li>{tr("Нотатки")}: {c.notes}</li><li>{tr("Картки")}: {c.cards}</li>
              <li>{tr("Тести")}: {c.tests}</li><li>{tr("Папки")}: {c.folders}</li><li>{tr("Розмови з Помічником")}: {c.chats}</li>
              <li>{tr("Зошити, дошки, фото й PDF")}: {c.docs} ({c.pages} {tr("с.")})</li>
            </ul>
            <div className="flab" id="bkd-m">{tr("Як відновити")}</div>
            <div className="bkd-ms" role="radiogroup" aria-labelledby="bkd-m">
              {[['merge', tr("Додати до наявних"), tr("Поточні дані лишаються. З копії додається те, чого тут ще немає.")], ['replace', tr("Замінити все"), tr("Поточні записи, матеріали й налаштування буде замінено даними з копії.")]].map(([k, n, s]) =>
                <label key={k} className={'bkd-o' + (bk.mode === k ? ' on' : '')}><input type="radio" name="bkd-mode" checked={bk.mode === k} onChange={() => setBk({ ...bk, mode: k })} /><span><b>{n}</b><small>{s}</small></span></label>)}
            </div>
            {bk.mode === 'replace' && <p className="hint err bkd-w">{tr("Те, чого немає в копії, буде видалено. Якщо поточні дані потрібні, спершу збережіть їх.")} <button className="lnk" onClick={saveBackup} disabled={bkBusy}>{tr("Зберегти поточні дані")}</button></p>}
            <div className="row" style={{ marginTop: 14 }}>
              <button className={'btn' + (bk.mode === 'replace' ? ' danger' : '')} onClick={doRestore}>{bk.mode === 'replace' ? tr("Замінити все") : tr("Додати дані")}</button>
              <button className="btn alt" onClick={closeBk}>{tr("Скасувати")}</button></div>
          </>}
          {bk.step === 'done' && <><p className="sub" role="status">{bk.mode === 'replace' ? tr("Відновлено з копії") : tr("Додано з копії")}: {bk.added.records} {plural(bk.added.records, "запис", "записи", "записів")}, {bk.added.docs} {plural(bk.added.docs, "документ", "документи", "документів")}.</p>
            <div className="row" style={{ marginTop: 14 }}><button className="btn" autoFocus onClick={() => { closeBk(); setTab('today'); }}>{tr("Готово")}</button></div></>}
        </div></div>;
      })()}

      {exV != null && (() => {
        const e = items.find(i => i.id === exV); if (!e) return null;
        const n = daysTo(e.due, today), fo = folders.find(x => x.id === e.folder);
        const fNotes = fo ? notes.filter(x => x.folder === fo.id && x.text && x.text.trim()) : [];
        const close = () => setExV(null);
        return <div className="ov" onClick={close} onKeyDown={k => { if (k.key === 'Escape') close(); }}><div className="sheet exd" role="dialog" aria-modal="true" aria-labelledby="exd-t" onClick={k => k.stopPropagation()}>
          <div className="shd"><h2 id="exd-t"><span className="ex-k"><Icon n="flag" s={18} />{tr("Іспит")}</span>{e.t}</h2><button className="ib" autoFocus onClick={close} aria-label={tr("Закрити")} title={tr("Закрити")}><Icon n="close" s={22} /></button></div>
          <div className={'exd-cd' + (n >= 0 && n <= 7 ? ' soon' : '')}><b>{n > 1 ? n : n === 1 ? tr("Завтра") : n === 0 ? tr("Сьогодні") : tr("Минув")}</b>{n > 1 && <span>{getLang() === 'de' ? (n === 1 ? 'Tag' : 'Tage') : plural(n, "день", "дні", "днів")} {tr("до іспиту")}</span>}</div>
          <dl className="exd-l">
            <div><dt>{tr("Дата")}</dt><dd>{cap1(new Date(e.due + 'T00:00:00').toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}{e.time ? ', ' + e.time : ''}</dd></div>
            <div><dt>{tr("Матеріали")}</dt><dd>{fo ? <button className="lnk" onClick={() => { close(); setFview(fo.id); setTab('folders'); }}>{fo.name}{fNotes.length ? ' · ' + fNotes.length + ' ' + plural(fNotes.length, "нотатка", "нотатки", "нотаток") : ''}</button> : <span className="sub">{tr("Папку не вибрано")}</span>}</dd></div>
            {e.note && <div><dt>{tr("Нотатка")}</dt><dd>{e.note}</dd></div>}
          </dl>
          <button className="btn-a big exd-go" onClick={() => planExam(e)} disabled={n < 0}><Icon n="ai" s={20} />{tr("Скласти план підготовки")}</button>
          <p className="hint">{tr("Помічник запропонує задачі по днях до іспиту з урахуванням ваших годин на день. Ви переглянете їх перед додаванням.")}</p>
          <div className="row" style={{ marginTop: 12 }}><button className="btn2" onClick={() => { close(); openEdit(e); }}>{tr("Змінити")}</button></div>
        </div></div>;
      })()}

      {icsV != null && (() => {
        const e = items.find(i => i.id === icsV); if (!e) return null;
        const close = () => { setIcsV(null); const p0 = sheetPrev.current; sheetPrev.current = null; if (p0 && document.contains(p0)) setTimeout(() => p0.focus(), 0); };
        return <div className="ov ovt" onClick={close} onKeyDown={k => { if (k.key === 'Escape') { k.stopPropagation(); close(); } }}><div className="sheet fsh icsd" role="dialog" aria-modal="true" aria-labelledby="icsd-t" onClick={k => k.stopPropagation()}>
          <div className="shd"><h2 id="icsd-t" className={e.cancelled ? 'cxl-t' : ''}>{e.t}</h2><button className="ibtn" autoFocus onClick={close} aria-label={tr("Закрити")}><Icon n="close" s={20} /></button></div>
          <p className="icsd-m num">{cap1(new Date(e.due + 'T00:00:00').toLocaleDateString(loc(), { weekday: 'long', day: 'numeric', month: 'long' }))}{e.time ? ' · ' + e.time + '–' + hm(toMin(e.time) + Math.round((Number(e.h) || 1) * 60)) : ' · ' + tr("весь день")}{e.note ? ' · ' + e.note : ''}</p>
          {e.cancelled && <p className="icsd-x">{tr("Скасовано в розкладі")}</p>}
          <p className="icsd-src"><Icon n="sync" s={16} />{tr("З розкладу за посиланням. Назву, час і аудиторію змінюють у джерелі (наприклад, у WebUntis) — після оновлення тут буде так само.")}</p>
          <label className="flab" htmlFor="icsd-n">{tr("Моя примітка")}</label>
          <textarea id="icsd-n" rows={3} placeholder={tr("Наприклад: взяти лабораторний журнал")} defaultValue={e.pnote || ''} onBlur={k => { const v = k.target.value.trim(); setItems(its => its.map(i => (i.id === e.id ? { ...i, pnote: v } : i))); }} />
          <p className="hint">{tr("Примітка лишається після оновлення розкладу.")}</p>
          <div className="row"><button className="btn-a" onClick={() => { const el = document.getElementById('icsd-n'); if (el) setItems(its => its.map(i => (i.id === e.id ? { ...i, pnote: el.value.trim() } : i))); close(); }}>{tr("Готово")}</button></div>
        </div></div>;
      })()}
      {kbOpen && <div className="ov kbov" onClick={closeKb}><div className="sheet kbs" role="dialog" aria-modal="true" aria-labelledby="kb-title" onClick={e => e.stopPropagation()}>
        <div className="shd"><h2 id="kb-title">{tr("Клавіатурні скорочення")}</h2><button className="ibtn" autoFocus onClick={closeKb} aria-label={tr("Закрити")} title={tr("Закрити") + ' · Esc'}><Icon n="close" s={20} /></button></div>
        <p className="hint">{tr("⌘ — Command; на інших клавіатурах — Ctrl.")}</p>
        {kbList(true)}</div></div>}
      {toast && <div className="toast" onMouseEnter={() => setToast(t => t && { ...t, hold: true })} onMouseLeave={() => setToast(t => t && { ...t, hold: false })} onFocus={() => setToast(t => t && { ...t, hold: true })} onBlur={() => setToast(t => t && { ...t, hold: false })}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7" /></svg>
        <span>{toast.text}</span>{toast.undo && <button className="a-tl" onClick={() => { toast.undo(); setToast({ text: tr("@undo:Скасовано") }); const t = lastOut.current; if (t && document.contains(t)) t.focus(); }}>{tr("@undo:Скасувати")}</button>}
        {toast.act && <button className="a-tl" onClick={() => { const f = toast.act.fn; setToast(null); f(); }}>{toast.act.label}</button>}</div>}

      {win !== 'c' && tab !== 'ai' && <AiPanel open={aiOpen} mode={win === 'm' ? 'over' : 'dock'} large={win === 'l'} onClose={() => setAiOpen(false)}>{assistant(true)}</AiPanel>}
      {/* iPad: рейка 80 — 4 розділи, внизу «Помічник» (перемикає панель) і аватар; телефон: таб-бар 5 пунктів (вибраний — інверсія чорнила) */}
      <nav className="nav" aria-label={tr("Розділи")}>{TABS.map(([k, n, ic]) => {
        const rail = win !== 'c' && k === 'ai';
        const cur = rail ? aiOpen : k === tab;
        const bdg = k === 'cards' && revQ.list.length > 0 ? revQ.list.length : 0;
        return <button key={k} className={rail ? 'nav-ai' : undefined} onClick={() => (rail ? setAiOpen(!aiOpen) : goTab(k))} aria-current={!rail && cur ? 'page' : undefined} aria-pressed={rail ? aiOpen : undefined}
          aria-label={bdg ? tr(n) + ', ' + bdg + ' ' + plural(bdg, "картка", "картки", "карток") + ' ' + tr("до повторення") : undefined}>
          <span className="nav-ic"><Icon n={ic} s={24} />{bdg > 0 && <span className="bdg num" aria-hidden="true">{bdg > 99 ? '99+' : bdg}</span>}</span><span className="lbl">{tr(n)}</span></button>; })}</nav>
    </div>
  );
}
