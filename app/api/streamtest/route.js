// Діагностика потоку (тимчасово): 8 шматків по 400 мс без ШІ і без даних користувача.
// /streamtest.html на телефоні показує, чи доходять шматки по одному, чи Safari віддає все разом.
// type: plain | plainpad (nosniff + 1 КБ пробілів) | sse (text/event-stream) | ssepad (як бойовий /api/chat). Видалити після діагностики.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 10;

export async function GET(req) {
  const q = new URL(req.url).searchParams.get('type'), type = ['plain', 'plainpad', 'sse', 'ssepad'].includes(q) ? q : 'plain';
  const enc = new TextEncoder();
  let i = 0;
  const body = new ReadableStream({
    async pull(c) {
      if (i === 0 && (type === 'plainpad' || type === 'ssepad')) c.enqueue(enc.encode(' '.repeat(1024)));
      if (i >= 8) { c.close(); return; }
      if (i > 0) await new Promise(r => setTimeout(r, 400));
      c.enqueue(enc.encode('chunk' + i + ';'));
      i++;
    },
  });
  const ct = type === 'sse' || type === 'ssepad' ? 'text/event-stream; charset=utf-8' : 'text/plain; charset=utf-8';
  const h = { 'Content-Type': ct, 'Cache-Control': 'no-cache, no-transform' };
  if (type !== 'plain') h['X-Content-Type-Options'] = 'nosniff';
  return new Response(body, { headers: h });
}
