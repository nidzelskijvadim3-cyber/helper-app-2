// Підписка на календар за посиланням (iCal / .ics): браузер не може прочитати чужий календар через CORS, тому читає сервер.
// Безпека (SSRF): лише https; DNS резолвиться тут, і з'єднання йде саме на перевірену адресу (lookup у https.request, без повторного
// резолву — захист від DNS rebinding); приватні / петля / link-local заборонені; ≤ 3 редиректи, кожен перевіряється заново;
// таймаут 10 с; ≤ 2 МБ; відповідь — лише текст календаря або код помилки. Адреса (особисте посилання з токеном) не логується.
import https from 'node:https';
import dns from 'node:dns';
import { normUrl, isBlockedIp } from './guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 20;
const MAX = 2 * 1024 * 1024, TIMEOUT = 10000, HOPS = 3;

class E extends Error { constructor(code, status = 400) { super(code); this.code = code; this.status = status; } }

// перевірений lookup: усі адреси хоста мають бути публічними
const safeLookup = (host, opts, cb) => {
  dns.lookup(host, { all: true }, (err, addrs) => {
    if (err) return cb(new E('dns', 502));
    if (!addrs.length || addrs.some(a => isBlockedIp(a.address))) return cb(new E('private', 400));
    const a = addrs[0];
    if (opts && opts.all) return cb(null, [a]);
    cb(null, a.address, a.family);
  });
};

function getOnce(url, signal) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'GET', lookup: safeLookup, signal, headers: { 'User-Agent': 'helper-app-calendar/1.0', Accept: 'text/calendar, text/plain;q=0.9, */*;q=0.1' } }, res => {
      const st = res.statusCode || 0;
      if (st >= 300 && st < 400 && res.headers.location) { res.resume(); resolve({ redirect: new URL(res.headers.location, url).toString() }); return; }
      if (st === 401 || st === 403) { res.resume(); reject(new E('denied', 502)); return; }
      if (st === 404 || st === 410) { res.resume(); reject(new E('notfound', 502)); return; }
      if (st < 200 || st >= 300) { res.resume(); reject(new E('http', 502)); return; }
      const len = Number(res.headers['content-length'] || 0);
      if (len > MAX) { res.destroy(); reject(new E('size', 413)); return; }
      const chunks = []; let size = 0;
      res.on('data', c => { size += c.length; if (size > MAX) { res.destroy(); reject(new E('size', 413)); return; } chunks.push(c); });
      res.on('end', () => resolve({ text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', () => reject(new E('net', 502)));
    });
    req.on('error', e => {
      if (e instanceof E) return reject(e);
      const c = e && e.code;
      if (c === 'private' || c === 'dns') return reject(new E(c, c === 'private' ? 400 : 502));
      if (e && e.name === 'AbortError') return reject(new E('timeout', 504));
      reject(new E(c === 'ENOTFOUND' || c === 'EAI_AGAIN' ? 'dns' : 'net', 502));
    });
    req.end();
  });
}

export async function POST(req) {
  const pass = process.env.APP_PASSWORD;
  if (pass && req.headers.get('x-pass') !== pass) return Response.json({ error: 'pass' }, { status: 401 });
  let body = {};
  try { body = await req.json(); } catch (e) {}
  const n = normUrl(body && body.url);
  if (n.err) return Response.json({ error: n.err }, { status: 400 });
  const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), TIMEOUT);
  try {
    let url = n.url;
    for (let hop = 0; hop <= HOPS; hop++) {
      const r = await getOnce(url, ac.signal);
      if (r.redirect) {
        if (hop === HOPS) throw new E('redirects', 502);
        const nn = normUrl(r.redirect); if (nn.err) throw new E(nn.err === 'https' ? 'https' : 'private', 400);
        url = nn.url; continue;
      }
      if (!/BEGIN:VCALENDAR/i.test(r.text.slice(0, 4096))) throw new E('notics', 422);
      return new Response(r.text, { status: 200, headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store' } });
    }
    throw new E('redirects', 502);
  } catch (e) {
    const code = e instanceof E ? e.code : ac.signal.aborted ? 'timeout' : 'net';
    const status = e instanceof E ? e.status : ac.signal.aborted ? 504 : 502;
    console.warn('[ics] fetch failed:', code); // лише код, без адреси
    return Response.json({ error: code }, { status });
  } finally { clearTimeout(tm); }
}
