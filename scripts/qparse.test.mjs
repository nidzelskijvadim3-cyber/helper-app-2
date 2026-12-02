// Тести розбору швидкого додавання (main-screens-structure §2.6). Запуск: node scripts/qparse.test.mjs
import assert from 'node:assert/strict';
import { localParse } from '../app/qparse.js';

const now = new Date('2026-12-02T11:10:00'); // середа
const folders = [{ id: 1, name: 'Матаналіз' }, { id: 2, name: 'Фізика' }, { id: 3, name: 'Філософія' }];
const P = s => localParse(s, now, { folders });
let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok', n, '-', name); };

test('задача з терміном, тривалістю й хештегом', () => {
  const a = P('лаба до пт 3 год #навч');
  assert.equal(a.type, 'add_task'); assert.equal(a.t, 'Лаба'); assert.equal(a.due, '2026-12-04'); assert.equal(a.h, 3);
  assert.equal(a.area, 'study'); assert.equal(a.areaSet, true);
});
test('#побут і #дім — синоніми', () => {
  assert.equal(P('купити хліб #побут').area, 'home');
  assert.equal(P('купити хліб #дім').area, 'home');
  assert.equal(P('Wäsche #haushalt').area, 'home');
});
test('хештег важливіший за ключові слова', () => assert.equal(P('купити підручник #навчання').area, 'study'));
test('@папка: один збіг, кілька збігів, немає', () => {
  const a = P('конспект @мат'); assert.equal(a.folder, 1); assert.equal(a.t, 'Конспект'); assert.equal(a.area, 'study');
  assert.deepEqual(P('лаба @ф').folderAmb, [2, 3]);
  assert.equal(P('лаба @хімія').folderMiss, 'хімія');
});
test('! — важливо', () => { assert.equal(P('реферат ! до пт').pri, 2); assert.equal(P('реферат до пт').pri, 1); });
test('є час → подія', () => { const a = P('стоматолог у пʼятницю о 13:00'); assert.equal(a.type, 'add_event'); assert.equal(a.time, '13:00'); assert.equal(a.date, '2026-12-04'); });
test('«здати … о 13» → задача з часом, не подія', () => {
  const a = P('здати лабу завтра о 13');
  assert.equal(a.type, 'add_task'); assert.equal(a.time, '13:00'); assert.equal(a.due, '2026-12-03'); assert.equal(a.t, 'Здати лабу');
});
test('«до 13:00» → задача-дедлайн', () => {
  const a = P('реферат до 13:00');
  assert.equal(a.type, 'add_task'); assert.equal(a.time, '13:00'); assert.equal(a.t, 'Реферат'); assert.equal(a.due, '2026-12-02');
});
test('без тривалості → hSet false (чип «≈1 год»)', () => { const a = P('прочитати розділ'); assert.equal(a.h, 1); assert.equal(a.hSet, false); assert.equal(a.due, ''); });
test('лише теги без назви → null', () => assert.equal(P('#навч до пт'), null));

console.log(`\n${n} тестів пройдено`);
