// Потокова відповідь ШІ (без залежностей від браузера — покрито scripts/aistream.test.mjs).
// Модель пише JSON {"reply":"…","actions":[…]}; поки він не дописаний, показуємо вже готову частину поля reply.

// Частковий текст поля reply з недописаного JSON. Незавершена escape-послідовність у кінці відкидається.
export function partialReply(raw) {
  const s = String(raw || '');
  const m = /"reply"\s*:\s*"/.exec(s);
  if (!m) return '';
  let i = m.index + m[0].length, out = '';
  while (i < s.length) {
    const c = s[i];
    if (c === '"') break;
    if (c === '\\') {
      const n = s[i + 1];
      if (n === undefined) break;
      if (n === 'u') { const h = s.slice(i + 2, i + 6); if (h.length < 4 || !/^[0-9a-fA-F]{4}$/.test(h)) break; out += String.fromCharCode(parseInt(h, 16)); i += 6; continue; }
      out += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '' : n === 'b' || n === 'f' ? '' : n;
      i += 2; continue;
    }
    out += c; i++;
  }
  return out;
}

// Що показати, поки ШІ друкує: готова частина поля reply; якщо модель пише не JSON, а просто текст — показуємо його як є
export const liveOf = raw => { const p = partialReply(raw); return p || (/^\s*(```|\{)/.test(String(raw || '')) ? '' : String(raw || '')); };

// Прочитати потік відповіді (fetch Response з text/plain) до кінця, викликаючи onRaw з накопиченим текстом.
export async function readTextStream(res, onRaw) {
  const reader = res.body.getReader(), dec = new TextDecoder();
  let raw = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    raw += dec.decode(value, { stream: true });
    if (onRaw) onRaw(raw);
  }
  raw += dec.decode();
  return raw;
}
