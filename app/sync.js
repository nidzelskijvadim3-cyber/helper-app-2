'use client';
import { collectRecords, diffLocal, mergeRemote, applyRecordsToState, hashStr, batchBySize } from './sync-core';
import * as store from './store';
import { nsKey, getActiveId } from './accounts';
import { netFetch } from './neterr';

const metaIO = {
  get: () => { try { return JSON.parse(localStorage.getItem(nsKey('helper-sync')) || '{}'); } catch (e) { return {}; } },
  set: o => { try { localStorage.setItem(nsKey('helper-sync'), JSON.stringify(o)); } catch (e) {} },
};
export const getSyncMeta = () => metaIO.get();
export const setSyncOn = on => metaIO.set({ ...metaIO.get(), on });

async function httpApi(body, pass) {
  // збій мережі → помилка з code 'net' (app/neterr.js); інші помилки лишаються помилками
  const r = await netFetch('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pass': pass || '' }, body: JSON.stringify({ ...body, acc: getActiveId() }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(d.error || 'HTTP ' + r.status); e.code = r.status; throw e; }
  return d;
}
export const syncStatus = pass => httpApi({ action: 'status' }, pass);

const pageRecKey = (id, idx) => 'p:' + id + ':' + String(idx).padStart(5, '0');

async function collectDocRecords(d, since, got) {
  const out = [];
  for (const m of await d.listMeta()) {
    const u = m._su || m.upd || 0;
    if (u <= since || got.has('m:' + m.id + '@' + u)) continue;
    out.push({ k: 'm:' + m.id, t: 'm', u, d: false, data: m });
    for (const { idx, page } of await d.getPagesSince(m.id, since, u)) {
      const pu = page._u ?? u;
      if (!got.has(pageRecKey(m.id, idx) + '@' + pu)) out.push({ k: pageRecKey(m.id, idx), t: 'p', u: pu, d: false, data: page });
    }
  }
  return out;
}

async function applyDocRecords(d, list, got) {
  let n = 0;
  for (const r of list) {
    try {
      if (r.t === 'm') {
        const id = Number(r.k.slice(2)), local = await d.getDocMeta(id), lu = local ? (local._su || local.upd || 0) : -1;
        if (r.d) { if (local && lu < r.u) { await d.delDocRaw(id); n++; } }
        else if (!local || lu < r.u) { await d.applyRemoteMeta(r.data); got.add(r.k + '@' + r.u); n++; }
      } else if (r.t === 'p') {
        const parts = r.k.split(':'), id = Number(parts[1]), idx = Number(parts[2]), st = await d.getPageStamp(id, idx);
        if (st == null || st < r.u) { await d.applyRemotePage(id, idx, r.data); got.add(r.k + '@' + r.u); n++; }
      }
    } catch (e) { /* пропускаємо пошкоджений запис */ }
  }
  return n;
}

// Одна синхронізація: спочатку отримуємо зміни з сервера, потім відправляємо свої.
export async function runSync({ getState, setState, api, meta, docs, now = Date.now }) {
  const m0 = meta.get(), started = now();
  let snap = m0.snap || {}, since = m0.since || 0, pulled = 0;
  const got = new Set();
  for (let guard = 0; guard < 500; guard++) {
    const res = await api({ action: 'pull', since });
    const rem = res.records || [];
    const docRem = rem.filter(r => r.t === 'm' || r.t === 'p'), colRem = rem.filter(r => r.t !== 'm' && r.t !== 'p');
    if (colRem.length) {
      const cur = collectRecords(getState());
      // якщо запис змінено локально після останнього знімка, віддалену версію не застосовуємо (локальна піде на сервер)
      const ok = colRem.filter(r => { const c = cur.get(r.k), sn = snap[r.k]; return !(c && sn && !sn.d && hashStr(JSON.stringify(c.data)) !== sn.h); });
      const mr = mergeRemote(snap, ok); snap = mr.next;
      if (mr.applied.length) { setState(applyRecordsToState(getState(), mr.applied)); pulled += mr.applied.length; }
    }
    if (docRem.length) pulled += await applyDocRecords(docs, docRem, got);
    since = res.last || since;
    if (!res.more) break;
  }
  const recs = collectRecords(getState());
  // Запобіжник: локально немає жодного запису, а знімок пам'ятає багато — це втрачений або пошкоджений локальний стан
  // (а не справжнє видалення). Інакше diffLocal розіслав би надгробки й стер дані акаунта на сервері та всіх пристроях.
  // Скидаємо знімок і курсор: наступний прогін заново завантажить усе з сервера.
  const localN = [...recs.keys()].filter(k => k[0] !== 's').length;
  const snapN = Object.entries(snap).filter(([k, x]) => k[0] !== 's' && !x.d).length;
  if (localN === 0 && snapN >= 5) {
    meta.set({ ...meta.get(), snap: {}, since: 0, lastDoc: 0 });
    const e = new Error('local state empty, re-pull'); e.code = 'repull'; throw e;
  }
  const { changes, next } = diffLocal(recs, snap, started);
  const docRecs = await collectDocRecords(docs, m0.lastDoc || 0, got);
  const tombs = docs.readTombs();
  const out = [...changes, ...docRecs, ...tombs.map(t => ({ k: 'm:' + t.id, t: 'm', u: t.u, d: true, data: null }))];
  // Відхилені сервером записи (завеликі, квота, час) не вважаються синхронізованими: наступний прогін надішле їх знову.
  const rej = new Set();
  for (const b of batchBySize(out, 3000000)) { const r = await api({ action: 'push', records: b }); for (const x of (r && Array.isArray(r.rejected) ? r.rejected : [])) if (x && x.k) rej.add(x.k); }
  for (const k of rej) { if (snap[k]) next[k] = snap[k]; else delete next[k]; }
  const docRej = [...rej].some(k => k[0] === 'm' || k[0] === 'p');
  docs.clearTombs(tombs.map(t => t.id).filter(id => !rej.has('m:' + id)));
  meta.set({ ...meta.get(), snap: next, since, lastDoc: docRej ? (m0.lastDoc || 0) : started, last: now(), rejected: rej.size });
  return { pulled, pushed: out.length - rej.size, rejected: [...rej] };
}

// ---------- Хмарна синхронізація (етап 4): Supabase RPC sync_pull / sync_push від імені користувача ----------
// Права перевіряє RLS (user_id = auth.uid()), тож ключів, крім сесії входу, не потрібно.
// Свій знімок і курсор: srv у Supabase не сумісні з курсором старого /api/sync.
const cloudMeta = uid => {
  const key = 'helper-csync:' + String(uid).slice(0, 16);
  return {
    get: () => { try { return JSON.parse(localStorage.getItem(key) || '{}'); } catch (e) { return {}; } },
    set: o => { try { localStorage.setItem(key, JSON.stringify(o)); } catch (e) {} },
  };
};
export const getCloudMeta = uid => cloudMeta(uid).get();
// supabase-js не кидає, а повертає { error }; збій fetch виглядає як повідомлення TypeError → позначаємо 'net'.
export const rpcErr = error => {
  const msg = String((error && (error.message || error.details)) || 'Sync error');
  const e = new Error(msg);
  if (/failed to fetch|load failed|networkerror|network error|fetch failed/i.test(msg)) e.code = 'net';
  else if ((error && (error.code === '57014' || error.code === 'PGRST002')) || /statement timeout|upstream|service unavailable|bad gateway|gateway time/i.test(msg)) e.code = 'down';
  else if (error && (error.code === 'PGRST301' || error.code === '42501' || /jwt|not_authenticated/i.test(msg))) e.code = 401;
  return e;
};
export function cloudApi(sb, rejected = []) {
  return async body => {
    if (body.action === 'pull') {
      const { data, error } = await sb.rpc('sync_pull', { since: body.since || 0, lim: 200 });
      if (error) throw rpcErr(error);
      return data || {};
    }
    if (body.action === 'push') {
      const { data, error } = await sb.rpc('sync_push', { records: body.records });
      if (error) throw rpcErr(error);
      if (data && Array.isArray(data.rejected)) rejected.push(...data.rejected);
      return data || {};
    }
    throw new Error('unknown action');
  };
}
export async function syncCloud({ getState, setState, sb, userId }) {
  const once = () => runSync({ getState, setState, api: cloudApi(sb), meta: cloudMeta(userId), docs: store });
  const go = async () => {
    let r;
    try { r = await once(); } catch (e) { if (e.code !== 'repull') throw e; r = await once(); } // після скидання знімка — повне завантаження
    if (r.pulled) { try { window.dispatchEvent(new Event('docs-changed')); } catch (e) {} }
    return r;
  };
  // Кілька вкладок: синхронізація по черзі (Web Locks), щоб не писати один знімок одночасно.
  if (typeof navigator !== 'undefined' && navigator.locks && navigator.locks.request) return navigator.locks.request('helper-csync', go);
  return go();
}

export async function syncNow({ getState, setState, pass }) {
  const r = await runSync({ getState, setState, api: b => httpApi(b, pass), meta: metaIO, docs: store });
  if (r.pulled) { try { window.dispatchEvent(new Event('docs-changed')); } catch (e) {} }
  return r;
}
