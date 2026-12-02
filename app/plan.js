// Планувальник і лічильники (чисті функції без браузерних API, їх можна тестувати в Node: scripts/plan.test.mjs).
// Модель ємності дня — outputs/helper-app-2/ux/redesign/capacity-model.md:
// вільний час = активні години дня мінус зайняті інтервали (події з перервою навколо, задачі з часом);
// учбові задачі без часу розкладаються у вільні вікна, але не більше за «Максимум навчання» дня;
// побутові (та інші не-учбові) задачі без часу ємність не займають і тривоги не викликають. Усе в хвилинах від 00:00.

const pad = n => String(n).padStart(2, '0');
export const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
export const isEv = i => !!i && i.kind === 'event';
export const isRep = i => !!i && !!i.repeat && i.repeat !== 'none';
export const isExam = i => !!i && i.exam === true;
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const isHM = s => /^\d{2}:\d{2}$/.test(s || '');
export const toMin = t => +String(t).slice(0, 2) * 60 + +String(t).slice(3, 5);
export const hhmm = m => pad(Math.floor(m / 60) % 24) + ':' + pad(Math.round(m % 60));

// Чи припадає запис на дату d. until (необов'язково) — останній день повтору включно; старі записи без until повторюються без кінця.
export function occurs(i, d) {
  if (!i || !i.due) return false;
  if (!isRep(i)) return i.due === d;
  if (d < i.due) return false;
  if (isDate(i.until) && d > i.until) return false;
  const wd = new Date(d + 'T00:00:00').getDay();
  if (i.repeat === 'daily') return true;
  if (i.repeat === 'weekdays') return wd >= 1 && wd <= 5;
  if (i.repeat === 'weekly') return wd === new Date(i.due + 'T00:00:00').getDay();
  return false;
}

// Тривалість події в годинах: з даних; без тривалості — 1 год (іспит — 2 год, як при створенні іспиту і на шкалі дня).
// назва іспиту без повтору префікса: «Іспит: Іспит з фізики» → «Іспит з фізики»
const EXP = /^\s*(іспит|залік|екзамен|екзамін|prüfung|klausur|exam)/i;
export const examHasWord = t => EXP.test(String(t || ''));
export const examName = t => String(t || '').replace(/^\s*(іспит|prüfung)\s*[:–—-]\s*/i, '');
export const evHours = e => (Number(e.h) > 0 ? Number(e.h) : isExam(e) ? 2 : 1);

// ===== Налаштування «Мій день» =====
// Значення за замовчуванням — гіпотеза (capacity-model §3.2), даних про реальний день студентів немає.
export const DAY0 = {
  dayWin: [0, 1, 2, 3, 4, 5, 6].map(i => (i === 0 || i === 6 ? { s: '10:00', e: '22:00' } : { s: '08:00', e: '22:00' })),
  studyMax: [4, 4, 4, 4, 4, 4, 4], // год; 0 = вихідний від навчання
  buffer: 15, minBlock: 30, wholeUpTo: 60, // хв
  pairLen: 90, semEnd: '', // тривалість пари за замовчуванням (хв, гіпотеза) і кінець семестру для «Розкладу пар»
  dayOver: {}, // { 'YYYY-MM-DD': { off?, extra? (хв), winEnd? 'HH:MM' } } — разові зміни дня
  dismissed: {} // { id: 'YYYY-MM-DD' } — тривогу сховано до завтра
};
const OLD_CAP0 = [3, 2, 2, 2, 2, 2, 3]; // старі значення cap за замовчуванням (page.js до редизайну)
const num = (v, d) => (v !== '' && v != null && Number.isFinite(Number(v)) ? Number(v) : d);

// Перевірка й доповнення збережених налаштувань (дані із синхронізації або старих копій можуть бути неповні).
export function normDay(v) {
  const o = v && typeof v === 'object' ? v : {};
  const win = Array.isArray(o.dayWin) ? o.dayWin : [];
  const sm = Array.isArray(o.studyMax) ? o.studyMax : [];
  return {
    dayWin: DAY0.dayWin.map((w, i) => { const x = win[i] || {}; return { s: isHM(x.s) ? x.s : w.s, e: isHM(x.e) ? x.e : w.e }; }),
    studyMax: DAY0.studyMax.map((m, i) => Math.max(0, num(sm[i], m))),
    buffer: Math.max(0, num(o.buffer, DAY0.buffer)),
    minBlock: Math.max(5, num(o.minBlock, DAY0.minBlock)),
    wholeUpTo: Math.max(0, num(o.wholeUpTo, DAY0.wholeUpTo)),
    pairLen: Math.min(300, Math.max(15, num(o.pairLen, DAY0.pairLen))),
    semEnd: isDate(o.semEnd) ? o.semEnd : '',
    dayOver: o.dayOver && typeof o.dayOver === 'object' ? o.dayOver : {},
    dismissed: o.dismissed && typeof o.dismissed === 'object' ? o.dismissed : {}
  };
}
// Міграція старих налаштувань без втрати даних (старі cap/start у сховищі лишаються для старих версій застосунку):
// cap[i] → studyMax[i], лише якщо користувач його змінював (2 або старий дефолт дня → новий дефолт 4);
// start (година початку навчання) → dayWin[i].s для всіх днів, лише якщо змінено зі старого дефолту 17
// (інакше вікно 17–22 заборонило б планувати вдень — старе «start» означало початок навчання, а не дня).
export function migrateDay(cap, start) {
  const d = normDay(null);
  if (Array.isArray(cap)) d.studyMax = d.studyMax.map((v, i) => { const c = Number(cap[i]); return cap[i] !== '' && cap[i] != null && Number.isFinite(c) && c >= 0 && c !== 2 && c !== OLD_CAP0[i] ? c : v; });
  const h = Number(start);
  if (start !== '' && start != null && Number.isInteger(h) && h >= 0 && h <= 23 && h !== 17) d.dayWin = d.dayWin.map(w => ({ ...w, s: pad(h) + ':00' }));
  return d;
}

const taskMin = i => Math.round((Number(i.h) > 0 ? Number(i.h) : 1) * 60);
const doneOn = (i, date) => (isRep(i) ? (i.doneDates || []).includes(date) : !!i.done);
// об'єднання інтервалів [{s,e}]
function union(iv) {
  const a = iv.filter(x => x.e > x.s).map(x => ({ s: x.s, e: x.e })).sort((x, y) => x.s - y.s);
  const out = [];
  for (const x of a) { const l = out[out.length - 1]; if (l && x.s <= l.e) l.e = Math.max(l.e, x.e); else out.push(x); }
  return out;
}
// [s,e) мінус відсортовані зайняті інтервали
function subtract(s, e, busy) {
  const out = []; let cur = s;
  for (const b of busy) { if (b.e <= cur) continue; if (b.s >= e) break; if (b.s > cur) out.push({ s: cur, e: Math.min(b.s, e) }); cur = Math.max(cur, b.e); if (cur >= e) break; }
  if (cur < e) out.push({ s: cur, e });
  return out;
}

// makePlan(items, settings, now) → { days, late, cfg }
//   settings — налаштування «Мій день» (normDay); старий масив cap теж приймається (мігрується на льоту).
//   days[i]: { date, d, off, win:[s,e], busy:[{s,e,id,kind}], free:[{s,e}] (після розкладання), freeMin (до розкладання),
//              limitMin, studyMin, blocks:[{id,t,area,s,e,h,rep,done,fixed,part?}], lifeTasks:[id], load, flags }
//   late[i]: { id, t, leftMin, due, reason: 'overdue'|'noRoom'|'dueTodayNoTime', left (год), overdue }
export function makePlan(items, settings, now = new Date(), horizon = 60) {
  const cfg = Array.isArray(settings) ? migrateDay(settings) : normDay(settings);
  const t0 = new Date(now); t0.setHours(0, 0, 0, 0);
  const today = ymd(t0);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const events = items.filter(isEv);
  const tasks = items.filter(x => x && !isEv(x));
  const days = [];
  for (let k = 0; k < horizon; k++) {
    const d = new Date(t0); d.setDate(d.getDate() + k);
    const date = ymd(d), wd = d.getDay(), over = cfg.dayOver[date] || {};
    let winS = toMin(cfg.dayWin[wd].s);
    const winE = toMin(isHM(over.winEnd) ? over.winEnd : cfg.dayWin[wd].e);
    if (date === today) winS = Math.max(winS, Math.ceil(nowMin / 15) * 15);
    const base = over.off ? 0 : Math.round(cfg.studyMax[wd] * 60) + (Number(over.extra) > 0 ? Number(over.extra) : 0);
    const busy = [], blocks = [], lifeTasks = [], flags = [];
    let looseMin = 0, used = 0;
    for (const ev of events) {
      if (!occurs(ev, date)) continue;
      // скасовані уроки з розкладу (STATUS:CANCELLED) і події на весь день (канікули, свята) час не займають
      if (ev.cancelled || ev.allDay) continue;
      if (isExam(ev) && !flags.includes('examDay')) flags.push('examDay');
      const len = Math.round(evHours(ev) * 60);
      // перерва (буфер) лише навколо подій: пара вимагає дороги, задача — ні
      if (isHM(ev.time)) { const s = toMin(ev.time); busy.push({ s: s - cfg.buffer, e: Math.min(24 * 60, s + len) + cfg.buffer, id: ev.id, kind: isExam(ev) ? 'exam' : 'event' }); }
      else looseMin += len; // подія без часу «з'їдає» навчання, а не вікна
    }
    for (const it of tasks) {
      if (!(isRep(it) ? occurs(it, date) : it.due === date)) continue;
      if (isHM(it.time)) {
        const s = toMin(it.time), e = Math.min(24 * 60, s + taskMin(it));
        busy.push({ s, e, id: it.id, kind: 'task' });
        if (it.area === 'study') used += e - s; // учбова задача з часом займає і вікно, і ліміт
        blocks.push({ id: it.id, t: it.t, area: it.area, s, e, h: (e - s) / 60, rep: isRep(it), done: doneOn(it, date), fixed: true });
      } else if (it.area !== 'study' && !doneOn(it, date)) lifeTasks.push(it.id);
    }
    const busyU = union(busy.map(b => ({ s: Math.max(winS, b.s), e: Math.min(winE, b.e) })));
    const free = winE > winS ? subtract(winS, winE, busyU).filter(w => w.e - w.s >= cfg.minBlock) : [];
    const limit = Math.max(0, base - looseMin);
    days.push({ d, date, off: base === 0, win: [winS, winE], busy: busy.map(({ s, e, id, kind }) => ({ s, e, id, kind })), free, freeMin: free.reduce((a, w) => a + w.e - w.s, 0), limitMin: limit, studyMin: used, room: Math.max(0, limit - used), blocks, lifeTasks, flags, load: 'empty' });
  }

  // розміщення в межах одного дня; повертає поставлені хвилини
  const place = (t, day, need) => {
    if (need <= 0 || day.room <= 0) return 0;
    if (Math.min(need, day.room) < cfg.minBlock && need >= cfg.minBlock) return 0;
    const put = (w, len) => {
      day.blocks.push({ id: t.id, t: t.t, area: t.area, s: w.s, e: w.s + len, h: len / 60, rep: isRep(t), done: false, fixed: false });
      w.s += len; day.room -= len; day.studyMin += len;
    };
    if (need <= cfg.wholeUpTo) { // коротка задача — лише цілим шматком
      const w = day.free.find(x => x.e - x.s >= need);
      if (!w || day.room < need) return 0;
      put(w, need); return need;
    }
    let placed = 0; // довга задача ділиться на шматки ≥ minBlock
    for (const w of day.free) {
      const can = Math.min(need - placed, day.room);
      if (can <= 0) break;
      const piece = Math.min(w.e - w.s, can);
      if (piece < cfg.minBlock) continue;
      put(w, piece); placed += piece;
    }
    return placed;
  };

  const late = [];
  // 1. повторювані учбові задачі без часу — першими й лише у свій день (не переливаються)
  for (const it of tasks) {
    if (!isRep(it) || it.area !== 'study' || isHM(it.time)) continue;
    for (const day of days) {
      if (!occurs(it, day.date) || doneOn(it, day.date)) continue;
      const need = taskMin(it);
      if (place(it, day, need) < need && !day.flags.includes('repeatNoRoom')) day.flags.push('repeatNoRoom');
    }
  }
  // 2. разові відкриті задачі: прострочені (будь-якої сфери) → overdue; учбові без часу — EDF: термін ↑, важливість ↓, id ↑
  const open = tasks.filter(x => !isRep(x) && !x.done);
  for (const it of open) if (it.due && it.due < today) late.push({ id: it.id, t: it.t, leftMin: isHM(it.time) ? 0 : taskMin(it), due: it.due, reason: 'overdue' });
  const toPlace = open.filter(x => x.area === 'study' && !isHM(x.time) && !(x.due && x.due < today));
  toPlace.sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || (Number(b.pri) || 1) - (Number(a.pri) || 1) || (a.id > b.id ? 1 : a.id < b.id ? -1 : 0));
  for (const it of toPlace) {
    let left = taskMin(it);
    for (const day of days) {
      if (it.due && day.date > it.due) break;
      left -= place(it, day, left);
      if (left <= 0) break;
    }
    // безстрокові задачі ніколи не дають тривоги
    if (left > 0 && it.due) late.push({ id: it.id, t: it.t, leftMin: left, due: it.due, reason: it.due === today ? 'dueTodayNoTime' : 'noRoom' });
  }
  // частини поділених задач: «1/3» … «3/3» (по всьому горизонту)
  const parts = new Map();
  for (const day of days) for (const b of day.blocks.slice().sort((x, y) => x.s - y.s)) if (!b.fixed) { const l = parts.get(b.id) || []; l.push(b); parts.set(b.id, l); }
  for (const l of parts.values()) if (l.length > 1) l.forEach((b, k) => { b.part = (k + 1) + '/' + l.length; });
  // завантаження дня (для точок у Тижні/Місяці)
  const lateDue = new Set(late.filter(l => l.reason !== 'overdue').map(l => l.due));
  for (const day of days) {
    day.blocks.sort((a, b) => a.s - b.s);
    day.free = day.free.filter(w => w.e - w.s >= cfg.minBlock);
    const hasEv = day.busy.some(b => b.kind !== 'task');
    day.load = lateDue.has(day.date) ? 'over'
      : day.off ? 'off'
      : !hasEv && !day.blocks.length ? 'empty'
      : day.room <= 0 || !day.free.length ? 'full'
      : day.limitMin && day.studyMin / day.limitMin >= 0.5 ? 'ok' : 'light';
    delete day.room;
  }
  // сумісність зі старим поданням Плану: left (год), overdue
  for (const l of late) { l.left = l.leftMin / 60; l.overdue = l.reason === 'overdue'; }
  return { days, late, cfg };
}

// ===== Лічильники: одне визначення для всіх місць =====
// «Задача» — запис не-подія (kind !== 'event'). Події та іспити задачами не є і в «Виконано X з Y» не рахуються.
export const isTask = i => !!i && !isEv(i);
// «Відкриті задачі» — разові задачі, ще не виконані (повторювані сюди не входять: вони не закриваються назавжди).
export const openTasks = items => items.filter(i => isTask(i) && !isRep(i) && !i.done);
// «Без дати» — відкриті разові задачі без терміну.
export const noDateTasks = items => openTasks(items).filter(i => !i.due);
// «Виконано X з Y» для дня: унікальні задачі, показані на екрані дня (за id). list: [{id, done}]
export function dayCount(list) {
  const m = new Map();
  for (const x of list) if (x && x.id != null) m.set(x.id, (m.get(x.id) || false) || !!x.done);
  let done = 0; for (const v of m.values()) if (v) done++;
  return { done, total: m.size };
}
