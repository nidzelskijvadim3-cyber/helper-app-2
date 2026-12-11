// /api/chat: потік від Claude і перехід на запасний ШІ. Замість Anthropic — локальна заглушка (SSE), ключі — фіктивні.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

let mode = 'ok', lastBody = null;
const sse = (ev, data) => 'event: ' + ev + '\ndata: ' + JSON.stringify(data) + '\n\n';
const server = createServer((req, res) => {
  let b = ''; req.on('data', c => { b += c; }); req.on('end', () => {
    lastBody = JSON.parse(b || '{}');
    if (mode === 'fail') { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'boom' } })); return; }
    if (!lastBody.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: lastBody.model, content: [{ type: 'text', text: '{"reply":"Привіт!","actions":[]}' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const msg = { id: 'msg_1', type: 'message', role: 'assistant', model: lastBody.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } };
    res.write(sse('message_start', { type: 'message_start', message: msg }));
    res.write(sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
    for (const t of ['{"reply":"При', 'віт!","actions":[]}']) res.write(sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } }));
    res.write(sse('content_block_stop', { type: 'content_block_stop', index: 0 }));
    res.write(sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }));
    res.write(sse('message_stop', { type: 'message_stop' }));
    res.end();
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:' + server.address().port;
process.env.ANTHROPIC_API_KEY = 'test-only-not-a-key';
process.env.AI_ORDER = 'claude';
delete process.env.APP_PASSWORD; delete process.env.DEEPSEEK_API_KEY; delete process.env.GEMINI_API_KEY;
const { POST } = await import('../app/api/chat/route.js');
const call = body => POST(new Request('http://x/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
const ctx = { today: '2026-12-06' };
let n = 0; const ok = async (name, fn) => { await fn(); n++; console.log('ok ' + n + ' - ' + name); };

await ok('stream: true → text/plain потоком, цілий JSON у кінці', async () => {
  const r = await call({ mode: 'chat', stream: true, ctx, messages: [{ role: 'user', text: 'Привіт' }] });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/plain/);
  const reader = r.body.getReader(), dec = new TextDecoder(); let raw = '', chunks = 0;
  for (;;) { const { value, done } = await reader.read(); if (done) break; raw += dec.decode(value, { stream: true }); chunks++; }
  assert.equal(raw.trimStart(), '{"reply":"Привіт!","actions":[]}');
  assert.ok(chunks >= 3, 'частинами, а не одним шматком (перший — пробіли для Safari)');
  assert.equal(lastBody.stream, true);
  assert.equal(lastBody.model, 'claude-haiku-5-5');
  assert.ok(Array.isArray(lastBody.system) && lastBody.system[0].cache_control, 'незмінна частина промпту кешується');
  assert.ok(lastBody.system.length === 2 && lastBody.system[1].text.startsWith('Стан застосунку'), 'стан застосунку — окремим блоком після кешованого');
});

await ok('Safari: потік починається з 1 КБ пробілів і має nosniff (інакше iPhone показує відповідь цілою)', async () => {
  mode = 'ok';
  const r = await call({ mode: 'chat', stream: true, ctx, messages: [{ role: 'user', text: 'Привіт' }] });
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const t = await r.text();
  assert.ok(/^ {1024}\{/.test(t), 'спершу 1024 пробіли, далі JSON');
  assert.equal(JSON.parse(t).reply, 'Привіт!');
});
await ok('sse: 1 → Content-Type text/event-stream (Safari на iPhone), тіло те саме', async () => {
  const r = await call({ mode: 'chat', stream: true, sse: 1, ctx, messages: [{ role: 'user', text: 'Привіт' }] });
  assert.match(r.headers.get('content-type'), /^text\/event-stream/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const t = await r.text();
  assert.ok(/^ {1024}\{/.test(t), 'і тут спершу 1 КБ пробілів');
  assert.equal(JSON.parse(t).reply, 'Привіт!');
});
await ok('без stream → як раніше, JSON { text, ai }', async () => {
  const r = await call({ mode: 'chat', ctx, messages: [{ role: 'user', text: 'Привіт' }] });
  const d = await r.json();
  assert.equal(d.text, '{"reply":"Привіт!","actions":[]}');
  assert.equal(d.ai, 'claude');
});

await ok('режим quiz не стрімиться навіть зі stream: true', async () => {
  const r = await call({ mode: 'quiz', stream: true, ctx: { n: 3 }, messages: [{ role: 'user', text: 'Тема' }] });
  assert.match(r.headers.get('content-type'), /json/);
});

await ok('Claude недоступний → 502 з людським текстом, а не обірваний потік', async () => {
  mode = 'fail';
  const r = await call({ mode: 'chat', stream: true, ctx, messages: [{ role: 'user', text: 'Привіт' }] });
  assert.equal(r.status, 502);
  const d = await r.json();
  assert.ok(d.error && d.detail.includes('claude'));
});

// ---------- Gemini (потік) і перехід на DeepSeek. Мережу Google/DeepSeek підміняємо, ключі фіктивні. ----------
const realFetch = globalThis.fetch;
let gem = 'ok', gemUrl = '', dsEmpty = false; const dsCalls = [];
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.includes('generativelanguage.googleapis.com')) {
    gemUrl = u;
    if (gem === 'quota') return new Response(JSON.stringify({ error: { code: 429, message: 'Resource has been exhausted (e.g. check quota).' } }), { status: 429, headers: { 'content-type': 'application/json' } });
    const enc = new TextEncoder();
    const ev = t => 'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: t }], role: 'model' } }] }) + '\r\n\r\n';
    return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode(ev('{"reply":"Gem') + ev('ini!"}').slice(0, 20))); c.enqueue(enc.encode(ev('ini!"}').slice(20))); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  if (u.includes('api.deepseek.com') && dsEmpty) { const b = JSON.parse(opts.body); dsCalls.push(!!b.response_format); return new Response(JSON.stringify({ choices: [{ message: { content: b.response_format ? '' : '{"reply":"DS2"}' } }] }), { status: 200, headers: { 'content-type': 'application/json' } }); }
  if (u.includes('api.deepseek.com')) return new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"DS"}' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  return realFetch(url, opts);
};
process.env.AI_ORDER = 'gemini,deepseek';
process.env.GEMINI_API_KEY = 'test-only-not-a-key';
process.env.DEEPSEEK_API_KEY = 'test-only-not-a-key';

await ok('Gemini: потік через streamGenerateContent?alt=sse, події склеюються навіть розрізані посередині', async () => {
  const r = await call({ mode: 'chat', stream: true, ctx, messages: [{ role: 'user', text: 'Привіт' }] });
  assert.match(r.headers.get('content-type'), /^text\/plain/);
  assert.equal(r.headers.get('x-ai'), 'gemini');
  assert.equal((await r.text()).trimStart(), '{"reply":"Gemini!"}');
  assert.match(gemUrl, /:streamGenerateContent\?alt=sse$/);
});

await ok('порядок як на production (claude,gemini): Claude впав → запасний Gemini теж відповідає ПОТОКОМ', async () => {
  mode = 'fail'; const prev = process.env.AI_ORDER; process.env.AI_ORDER = 'claude,gemini';
  const r = await call({ mode: 'chat', stream: true, ctx, messages: [{ role: 'user', text: 'Привіт' }] });
  assert.match(r.headers.get('content-type'), /^text\/plain/);
  assert.equal(r.headers.get('x-ai'), 'gemini');
  assert.equal((await r.text()).trimStart(), '{"reply":"Gemini!"}');
  process.env.AI_ORDER = prev;
});
await ok('пояснення (explain) теж іде потоком', async () => {
  const r = await call({ mode: 'explain', stream: true, ctx: { q: 'Q', correct: 'A', user: 'B' }, messages: [{ role: 'user', text: 'Поясни' }] });
  assert.match(r.headers.get('content-type'), /^text\/plain/);
  assert.ok((await r.text()).length > 0);
});
await ok('«Стоп» до відповіді → 499, запасні ШІ (DeepSeek) не викликаються', async () => {
  const ac = new AbortController(); ac.abort(); const before = dsCalls.length; dsEmpty = true;
  const r = await POST(new Request('http://x/api/chat', { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'chat', stream: true, ctx, messages: [{ role: 'user', text: 'Привіт' }] }) }));
  assert.equal(r.status, 499);
  assert.equal(dsCalls.length, before);
  dsEmpty = false;
});
await ok('Gemini: ліміт безкоштовного рівня (429) → відповідає DeepSeek', async () => {
  gem = 'quota';
  const r = await call({ mode: 'chat', stream: true, ctx, messages: [{ role: 'user', text: 'Привіт' }] });
  const d = await r.json();
  assert.equal(d.ai, 'deepseek');
  assert.equal(d.text, '{"reply":"DS"}');
});
await ok('DeepSeek: порожній JSON-режим → один повтор без response_format', async () => {
  dsEmpty = true;
  const r = await call({ mode: 'chat', stream: true, ctx, messages: [{ role: 'user', text: 'Привіт' }] });
  const d = await r.json();
  assert.equal(d.text, '{"reply":"DS2"}');
  assert.deepEqual(dsCalls, [true, false]);
});
globalThis.fetch = realFetch;

server.close();
console.log('\n' + n + ' тестів пройдено');
