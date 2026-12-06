// Потокова відповідь ШІ: частковий reply з недописаного JSON (app/aistream.js).
import assert from 'node:assert/strict';
import { partialReply, readTextStream } from '../app/aistream.js';

let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok ' + n + ' - ' + name); };
const J = o => JSON.stringify(o);
ok('немає поля reply → порожньо', () => { assert.equal(partialReply(''), ''); assert.equal(partialReply('{"rep'), ''); });
ok('недописаний рядок показується частково', () => { assert.equal(partialReply('{"reply":"Приві'), 'Приві'); });
ok('кінець рядка зупиняє, дії не потрапляють у текст', () => { assert.equal(partialReply('{"reply":"Так.","actions":[{"type":"x"}]}'), 'Так.'); });
ok('escape-послідовності: перенос, лапки, зворотна похила, \\u', () => {
  const text = 'a\nb "c" d\\e ф';
  assert.equal(partialReply(J({ reply: text })), text);
  assert.equal(partialReply('{"reply":"\\u0444\\u0430"}'), 'фа');
});
ok('обірвана escape-послідовність у кінці відкидається', () => {
  assert.equal(partialReply('{"reply":"ab\\'), 'ab');
  assert.equal(partialReply('{"reply":"ab\\u04'), 'ab');
});
ok('пробіли навколо двокрапки й markdown-обгортка', () => { assert.equal(partialReply('```json\n{ "reply" : "x'), 'x'); });

const enc = new TextEncoder(), parts = ['{"reply":"Пр', 'ивіт"}'];
const res = { body: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(enc.encode(p)); c.close(); } }) };
const seen = []; const full = await readTextStream(res, r => seen.push(partialReply(r)));
assert.equal(full, '{"reply":"Привіт"}'); assert.deepEqual(seen, ['Пр', 'Привіт']);
n++; console.log('ok ' + n + ' - readTextStream збирає частини й кличе onRaw на кожну');
console.log('\n' + n + ' тестів пройдено');
