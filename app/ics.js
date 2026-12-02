// Розбір календаря iCalendar (.ics, RFC 5545) без пакетів: WebUntis, Google Calendar, будь-який .ics.
// Чисті функції (без браузерних API), тести — scripts/ics.test.mjs.
// Підтримано: розгортання рядків, VEVENT (DTSTART/DTEND/DURATION, TZID, UTC «Z», all-day VALUE=DATE), SUMMARY, LOCATION, UID,
// STATUS:CANCELLED, RECURRENCE-ID (заміна одного повтору), RRULE FREQ=DAILY|WEEKLY (INTERVAL, BYDAY, UNTIL, COUNT), EXDATE.
// Інше (MONTHLY/YEARLY, BYSETPOS…) — лише перший випадок (DTSTART).

const pad = n => String(n).padStart(2, '0');
export const ymdLocal = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

// --- розбір рядків ---
function unfold(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}
const unesc = v => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
function parseLine(line) {
  // NAME;PARAM=VAL;PARAM="V:AL":VALUE — двокрапка в лапках параметра не кінець імені
  let i = 0, q = false;
  for (; i < line.length; i++) { const c = line[i]; if (c === '"') q = !q; else if (c === ':' && !q) break; }
  if (i >= line.length) return null;
  const head = line.slice(0, i), value = line.slice(i + 1);
  const parts = head.split(';');
  const params = {};
  for (const p of parts.slice(1)) { const k = p.indexOf('='); if (k > 0) params[p.slice(0, k).toUpperCase()] = p.slice(k + 1).replace(/^"|"$/g, ''); }
  return { name: parts[0].toUpperCase(), params, value };
}

// Windows-назви часових поясів (Outlook/Exchange) → IANA; найуживаніші для UA/DE
const WINTZ = { 'W. Europe Standard Time': 'Europe/Berlin', 'Central Europe Standard Time': 'Europe/Budapest', 'Romance Standard Time': 'Europe/Paris', 'FLE Standard Time': 'Europe/Kiev', 'GTB Standard Time': 'Europe/Athens', 'GMT Standard Time': 'Europe/London', 'UTC': 'UTC' };
const tzOk = tz => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; } };
// зсув пояса tz (мс) у момент utcMs
function tzOffset(utcMs, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = {}; for (const x of f.formatToParts(new Date(utcMs))) p[x.type] = x.value;
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - utcMs;
}
// «настінний» час у поясі tz → момент (Date)
function wallToDate(y, mo, d, h, mi, s, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let off = tzOffset(guess, tz);
  let t = guess - off;
  const off2 = tzOffset(t, tz); if (off2 !== off) t = guess - off2; // перехід літнього часу
  return new Date(t);
}
// значення дати-часу → { date: Date (момент), allDay, ymd? }
export function parseDT(value, params = {}) {
  const v = String(value || '').trim();
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (params.VALUE === 'DATE' || h === undefined) return { allDay: true, ymd: y + '-' + mo + '-' + d, date: new Date(+y, +mo - 1, +d) };
  if (z) return { allDay: false, date: new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +(s || 0))) };
  let tz = params.TZID ? params.TZID.replace(/^\//, '') : '';
  if (tz && !tzOk(tz)) tz = WINTZ[tz] || '';
  if (tz) return { allDay: false, date: wallToDate(+y, +mo, +d, +h, +mi, +(s || 0), tz) };
  return { allDay: false, date: new Date(+y, +mo - 1, +d, +h, +mi, +(s || 0)) }; // «плаваючий» час — як місцевий
}
function parseDur(v) {
  const m = String(v || '').match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return 0;
  const ms = ((+(m[2] || 0) * 7 + +(m[3] || 0)) * 86400 + +(m[4] || 0) * 3600 + +(m[5] || 0) * 60 + +(m[6] || 0)) * 1000;
  return m[1] === '-' ? -ms : ms;
}

// календар → список VEVENT { uid, summary, location, start, end, allDay, cancelled, rrule, exdates:Set(ms), recurId }
export function parseICS(text) {
  const lines = unfold(text);
  if (!lines.some(l => /^BEGIN:VCALENDAR/i.test(l))) throw new Error('not-ics');
  const out = []; let cur = null, depth = 0;
  for (const raw of lines) {
    const ln = parseLine(raw); if (!ln) continue;
    if (ln.name === 'BEGIN') { if (ln.value.toUpperCase() === 'VEVENT' && !cur) { cur = { exdates: new Set(), durMs: null }; depth = 0; } else if (cur) depth++; continue; }
    if (ln.name === 'END') { if (cur && depth > 0) { depth--; continue; } if (cur && ln.value.toUpperCase() === 'VEVENT') { if (cur.start) out.push(cur); cur = null; } continue; }
    if (!cur || depth > 0) continue; // VALARM усередині події пропускаємо
    switch (ln.name) {
      case 'UID': cur.uid = ln.value.trim(); break;
      case 'SUMMARY': cur.summary = unesc(ln.value).trim(); break;
      case 'LOCATION': cur.location = unesc(ln.value).trim(); break;
      case 'STATUS': cur.cancelled = ln.value.trim().toUpperCase() === 'CANCELLED'; break;
      case 'DTSTART': { const d = parseDT(ln.value, ln.params); if (d) { cur.start = d.date; cur.allDay = d.allDay; } break; }
      case 'DTEND': { const d = parseDT(ln.value, ln.params); if (d) cur.end = d.date; break; }
      case 'DURATION': cur.durMs = parseDur(ln.value); break;
      case 'RRULE': cur.rrule = Object.fromEntries(ln.value.split(';').map(p => p.split('=')).filter(p => p.length === 2).map(([k, v]) => [k.toUpperCase(), v])); break;
      case 'EXDATE': for (const v of ln.value.split(',')) { const d = parseDT(v, ln.params); if (d) cur.exdates.add(d.date.getTime()); } break;
      case 'RECURRENCE-ID': { const d = parseDT(ln.value, ln.params); if (d) cur.recurId = d.date.getTime(); break; }
      default:
    }
  }
  for (const e of out) {
    if (!e.end) e.end = new Date(e.start.getTime() + (e.durMs != null ? e.durMs : e.allDay ? 864e5 : 3600e3));
    if (!e.uid) e.uid = 'nouid-' + e.start.getTime() + '-' + (e.summary || '');
  }
  return out;
}

const WDN = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
// випадки події (моменти початку) у вікні [from, to)
function occurrences(e, from, to) {
  const s0 = e.start.getTime();
  const r = e.rrule;
  if (!r || (r.FREQ !== 'DAILY' && r.FREQ !== 'WEEKLY')) return s0 >= from.getTime() - 864e5 && s0 < to.getTime() ? [s0] : [];
  const interval = Math.max(1, parseInt(r.INTERVAL || '1', 10) || 1);
  const until = r.UNTIL ? (parseDT(r.UNTIL, /T/.test(r.UNTIL) ? {} : { VALUE: 'DATE' }) || {}).date : null;
  const untilMs = until ? (/T/.test(r.UNTIL) ? until.getTime() : until.getTime() + 864e5 - 1) : Infinity;
  const count = r.COUNT ? parseInt(r.COUNT, 10) : Infinity;
  const byday = r.BYDAY ? r.BYDAY.split(',').map(x => WDN[x.slice(-2).toUpperCase()]).filter(x => x != null) : null;
  const out = []; let n = 0;
  // ідемо по днях від DTSTART (місцевий календар; час доби — як у DTSTART, крок у днях стійкий до літнього часу)
  const base = new Date(e.start); const hh = base.getHours(), mm = base.getMinutes(), ss = base.getSeconds();
  const day0 = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  const wk0 = new Date(day0); wk0.setDate(wk0.getDate() - ((wk0.getDay() + 6) % 7)); // понеділок тижня DTSTART
  for (let k = 0; k < 3660 && n < count; k++) {
    const d = new Date(day0); d.setDate(d.getDate() + k);
    let ok;
    if (r.FREQ === 'DAILY') ok = k % interval === 0 && (!byday || byday.includes(d.getDay()));
    else {
      const wk = Math.floor(Math.round((d - wk0) / 864e5) / 7);
      ok = wk % interval === 0 && (byday ? byday.includes(d.getDay()) : d.getDay() === base.getDay());
    }
    if (!ok) continue;
    const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, ss).getTime();
    if (t > untilMs) break;
    n++; // COUNT рахує і EXDATE-випадки (RFC 5545)
    if (e.exdates.has(t)) continue;
    if (t >= to.getTime()) break;
    if (t >= from.getTime() - 864e5) out.push(t);
  }
  return out;
}

// розгортання у вікні: [{ uid, key, t, date, time, h, location, cancelled, allDay }]
export function expandICS(events, from, to) {
  const masters = events.filter(e => e.recurId == null);
  const overrides = new Map(); // uid → Map(recurId → event)
  for (const e of events) if (e.recurId != null) { if (!overrides.has(e.uid)) overrides.set(e.uid, new Map()); overrides.get(e.uid).set(e.recurId, e); }
  const res = [];
  const push = (e, t, dur) => {
    const d = new Date(t);
    if (d.getTime() < from.getTime() || d.getTime() >= to.getTime()) return;
    const min = Math.max(0, Math.round(dur / 60000));
    res.push({ uid: e.uid, key: e.uid + '|' + t, t: e.summary || '', date: ymdLocal(d), time: e.allDay ? '' : pad(d.getHours()) + ':' + pad(d.getMinutes()), h: e.allDay ? 0 : Math.round(min / 60 * 100) / 100, location: e.location || '', cancelled: !!e.cancelled, allDay: !!e.allDay });
  };
  for (const e of masters) {
    const dur = e.end.getTime() - e.start.getTime();
    const ov = overrides.get(e.uid);
    for (const t of occurrences(e, from, to)) {
      const o = ov && ov.get(t);
      if (o) { push(o, o.start.getTime(), o.end.getTime() - o.start.getTime()); ov.delete(t); } else push(e, t, dur);
    }
  }
  // заміни без майстра у вікні (або перенесені далеко) — як окремі події
  for (const ov of overrides.values()) for (const o of ov.values()) push(o, o.start.getTime(), o.end.getTime() - o.start.getTime());
  return res.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

// стабільний числовий id для імпортованої події: однаковий на всіх пристроях (синхронізація не дублює)
export function icsId(key) {
  let h = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < key.length; i++) { const c = key.charCodeAt(i); h = Math.imul(h ^ c, 0x01000193) >>> 0; h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0; }
  return 9e15 - ((h % 1e6) * 1e6 + (h2 % 1e6)); // діапазон, далекий від Date.now()-id ручних записів
}

// злиття: прибрати старі src:'ical' у вікні [fromYmd, toYmd], додати нові; ручні записи не чіпаємо; особисту примітку (pnote) зберігаємо
export function mergeICS(items, inst, fromYmd, toYmd) {
  const old = new Map(items.filter(i => i.src === 'ical').map(i => [i.id, i]));
  const keep = items.filter(i => !(i.src === 'ical' && i.due >= fromYmd && i.due <= toYmd));
  const seen = new Set(keep.map(i => i.id));
  const add = [];
  for (const x of inst) {
    const id = icsId(x.key); if (seen.has(id)) continue; seen.add(id);
    const prev = old.get(id);
    add.push({ id, kind: 'event', src: 'ical', uid: x.uid, t: x.t || 'Подія', area: 'study', h: x.allDay ? 0 : (x.h > 0 ? x.h : 1), due: x.date, time: x.time, pri: 1, note: x.location, repeat: 'none', until: '', folder: '', done: false, ...(x.cancelled ? { cancelled: true } : {}), ...(x.allDay ? { allDay: true } : {}), ...(prev && prev.pnote ? { pnote: prev.pnote } : {}), ...(prev && prev.area && prev.area !== 'study' ? { area: prev.area } : {}) });
  }
  return { items: [...keep, ...add], n: add.length };
}
