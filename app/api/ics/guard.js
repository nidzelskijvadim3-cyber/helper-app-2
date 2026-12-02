// Перевірки для /api/ics (захист від SSRF). Чисті функції, тести — scripts/ics.test.mjs.
import net from 'node:net';

// webcal:// → https://, лише https, без логіна/пароля в адресі, лише стандартний порт 443
export function normUrl(raw) {
  let s = String(raw || '').trim();
  if (/^webcals?:\/\//i.test(s)) s = 'https://' + s.replace(/^webcals?:\/\//i, '');
  let u;
  try { u = new URL(s); } catch (e) { return { err: 'url' }; }
  if (u.protocol !== 'https:') return { err: 'https' };
  if (u.username || u.password) return { err: 'url' };
  if (u.port && u.port !== '443') return { err: 'port' };
  if (!u.hostname || u.hostname === 'localhost' || u.hostname.endsWith('.localhost') || u.hostname.endsWith('.local') || u.hostname.endsWith('.internal')) return { err: 'private' };
  // IP-літерал: Node не викликає lookup для IP, тому перевіряємо тут
  const bare = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(bare) && isBlockedIp(bare)) return { err: 'private' };
  // числові «обхідні» форми IPv4 (2130706433, 0x7f.1, 0177.0.0.1) URL уже нормалізує до a.b.c.d — їх ловить перевірка вище
  return { url: u.toString(), host: u.hostname };
}

const v4 = ip => ip.split('.').map(Number);
// адреса, на яку сервер не має ходити: петля, приватні мережі, link-local, CGNAT, multicast, зарезервовані, метадані хмар
export function isBlockedIp(ip) {
  let a = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/); if (mapped) a = mapped[1];
  const fam = net.isIP(a);
  if (fam === 4) {
    const [x, y] = v4(a);
    return x === 0 || x === 10 || x === 127 || (x === 100 && y >= 64 && y <= 127) || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31)
      || (x === 192 && y === 168) || (x === 192 && y === 0) || (x === 198 && (y === 18 || y === 19)) || x >= 224;
  }
  if (fam === 6) {
    if (a === '::' || a === '::1') return true;
    const h = parseInt(a.split(':')[0] || '0', 16);
    return (h & 0xfe00) === 0xfc00 /* fc00::/7 */ || (h & 0xffc0) === 0xfe80 /* fe80::/10 */ || (h & 0xff00) === 0xff00 /* multicast */ || a.startsWith('64:ff9b:') || a.startsWith('2001:db8');
  }
  return true; // не IP — блокуємо
}
