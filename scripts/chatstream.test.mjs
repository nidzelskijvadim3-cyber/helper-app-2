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
  assert.equal(raw, '{"reply":"Привіт!","actions":[]}');
  assert.ok(chunks >= 2, 'частинами, а не одним шматком');
  assert.equal(lastBody.stream, true);
  assert.equal(lastBody.model, 'claude-haiku-5-5');
  assert.ok(Array.isArray(lastBody.system) && lastBody.system[0].cache_control, 'незмінна частина промпту кешується');
  assert.ok(lastBody.system.length === 2 && lastBody.system[1].text.startsWith('Стан застосунку'), 'стан застосунку — окремим блоком після кешованого');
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

server.close();
console.log('\n' + n + ' тестів пройдено');
