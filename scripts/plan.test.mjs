// Тести моделі ємності дня (capacity-model.md §7). Запуск: node scripts/plan.test.mjs
// Дані — приклад / заглушка. Середа, 2 грудня 2026.
import assert from 'node:assert/strict';
import { makePlan, migrateDay, normDay, DAY0 } from '../app/plan.js';

const WED = '2026-12-02', THU = '2026-12-03';
const at = (hm, date = WED) => new Date(date + 'T' + hm + ':00');
const ev = (id, time, h, extra = {}) => ({ id, kind: 'event', t: 'Подія ' + id, area: 'study', due: WED, time, h, repeat: 'none', ...extra });
const task = (id, h, extra = {}) => ({ id, kind: 'task', t: 'Задача ' + id, area: 'study', due: '', time: '', h, pri: 1, repeat: 'none', done: false, ...extra });
const cfg = p => normDay({ ...DAY0, ...p });
const sumStudy = (day, ids) => day.blocks.filter(b => !b.fixed && (!ids || ids.includes(b.id))).reduce((a, b) => a + (b.e - b.s), 0);
const day0 = p => p.days[0];

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok', n, '-', name); };

test('1. три пари, ліміт 4 год: учбових блоків 4 год, late порожній', () => {
  const items = [ev(1, '08:30', 1.5), ev(2, '10:15', 1.5), ev(3, '12:30', 1.5),
    task(10, 3, { due: THU }), task(11, 1, { due: '2026-12-04' }), task(12, 2, { due: '2026-12-05' }), task(13, 0.5, { area: 'home', due: WED })];
  const p = makePlan(items, cfg({}), at('07:00'));
  assert.equal(sumStudy(day0(p)), 240);
  assert.deepEqual(p.late, []);
  assert.equal(day0(p).load, 'full');
  assert.ok(day0(p).lifeTasks.includes(13));
});

test('2. побутова задача з due = today ніколи не дає noRoom', () => {
  const items = [ev(1, '08:00', 14), task(5, 3, { area: 'home', due: WED }), task(6, 1, { area: 'health', due: WED })];
  const p = makePlan(items, cfg({}), at('07:00'));
  assert.equal(p.late.filter(l => l.reason === 'noRoom' || l.reason === 'dueTodayNoTime').length, 0);
  assert.deepEqual(day0(p).lifeTasks.sort(), [5, 6]);
});

test('3. задача 30 хв при вільних вікнах 15 + 15 хв не ставиться в цей день', () => {
  // буфер 0, щоб вікна були рівно по 15 хв: 08:00–08:15 і 08:30–08:45
  const items = [ev(1, '08:15', 0.25), ev(2, '08:45', 13.25), task(7, 0.5, { due: THU })];
  const p = makePlan(items, cfg({ buffer: 0 }), at('07:00'));
  assert.equal(day0(p).blocks.filter(b => b.id === 7).length, 0);
  assert.equal(p.days[1].blocks.filter(b => b.id === 7).length, 1);
});

test('4. задача 4 год, вікна 1,5 + 1,5 + 1 → 3 блоки 1/3…3/3', () => {
  // вікно 08:00–22:00, буфер 0: вільно 08:00–09:30, 10:00–11:30, 12:00–13:00
  const items = [ev(1, '09:30', 0.5), ev(2, '11:30', 0.5), ev(3, '13:00', 9), task(8, 4, { due: WED })];
  const p = makePlan(items, cfg({ buffer: 0 }), at('07:00'));
  const bl = day0(p).blocks.filter(b => b.id === 8);
  assert.equal(bl.length, 3);
  assert.deepEqual(bl.map(b => b.part), ['1/3', '2/3', '3/3']);
  assert.deepEqual(bl.map(b => b.e - b.s), [90, 90, 60]);
  assert.deepEqual(p.late, []);
});

test('5. now після кінця вікна: сьогодні 0 блоків; термін сьогодні → dueTodayNoTime', () => {
  const p = makePlan([task(9, 1, { due: WED })], cfg({}), at('22:30'));
  assert.equal(day0(p).blocks.length, 0);
  assert.equal(p.late.length, 1);
  assert.equal(p.late[0].reason, 'dueTodayNoTime');
});

test('6. studyMax = 0 → load off, 0 учбових блоків, події на місці', () => {
  const sm = [4, 4, 4, 0, 4, 4, 4]; // середа = 3
  const p = makePlan([ev(1, '10:00', 2), task(10, 2, { due: '2026-12-04' })], cfg({ studyMax: sm }), at('07:00'));
  assert.equal(day0(p).load, 'off');
  assert.equal(sumStudy(day0(p)), 0);
  assert.equal(day0(p).busy.filter(b => b.kind === 'event').length, 1);
  assert.equal(p.days[1].blocks.filter(b => b.id === 10).length, 1); // переїхала на четвер
});

test('7. перекриття подій 10:00–12:00 і 11:00–13:00 → один зайнятий інтервал', () => {
  const p = makePlan([ev(1, '10:00', 2), ev(2, '11:00', 2), task(3, 5, { due: WED })], cfg({ buffer: 0, studyMax: [12, 12, 12, 12, 12, 12, 12] }), at('07:00'));
  const d = day0(p);
  // вільно 08:00–10:00 і 13:00–22:00 = 2 + 9 год (одне зайняте 10–13)
  assert.equal(d.freeMin, 11 * 60);
  assert.ok(!d.blocks.some(b => b.s < 13 * 60 && b.e > 10 * 60));
});

test('8. повторювана учбова задача не переливається на інший день', () => {
  const rep = task(4, 2, { due: '2026-11-25', repeat: 'weekly' }); // щосереди
  const p = makePlan([ev(1, '08:00', 14), rep], cfg({}), at('07:00'));
  assert.equal(day0(p).blocks.filter(b => b.id === 4).length, 0);
  assert.ok(day0(p).flags.includes('repeatNoRoom'));
  assert.equal(p.days[1].blocks.filter(b => b.id === 4).length, 0); // не в четвер
  assert.equal(p.days[7].blocks.filter(b => b.id === 4).length, 1); // наступна середа
  assert.deepEqual(p.late, []);
});

test('9. міграція: cap = [2×7] → studyMax 4; cap[1] = 3 → studyMax[1] = 3', () => {
  assert.deepEqual(migrateDay([2, 2, 2, 2, 2, 2, 2]).studyMax, [4, 4, 4, 4, 4, 4, 4]);
  const m = migrateDay([2, 3, 2, 2, 2, 2, 2]);
  assert.equal(m.studyMax[1], 3);
  assert.equal(m.studyMax[2], 4);
  // старий дефолт [3,2,2,2,2,2,3] — теж «не змінювали»
  assert.deepEqual(migrateDay([3, 2, 2, 2, 2, 2, 3]).studyMax, [4, 4, 4, 4, 4, 4, 4]);
  // start: 17 (старий дефолт) не чіпає вікно; 9 → 09:00 для всіх днів
  assert.equal(migrateDay(null, 17).dayWin[3].s, '08:00');
  assert.ok(migrateDay(null, 9).dayWin.every(w => w.s === '09:00'));
});

// --- приклади з capacity-model §6 ---
test('§6.1 середа: 3 пари + тренування → Лабораторна 14:15–17:15, Конспект 19:45–20:45, тривоги немає', () => {
  const items = [ev(1, '08:30', 1.5), ev(2, '10:15', 1.5), ev(3, '12:30', 1.5), ev(4, '18:00', 1.5, { area: 'health' }),
    task(20, 3, { due: THU }), task(21, 1, { due: '2026-12-04' }), task(22, 0.5, { area: 'home', due: WED }), task(23, 1, { area: 'home', due: WED })];
  const p = makePlan(items, cfg({}), at('07:00'));
  const d = day0(p), hm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  assert.equal(d.freeMin, 5 * 60 + 45);
  assert.deepEqual(d.blocks.filter(b => b.id === 20).map(b => hm(b.s) + '–' + hm(b.e)), ['14:15–17:15']);
  assert.deepEqual(d.blocks.filter(b => b.id === 21).map(b => hm(b.s) + '–' + hm(b.e)), ['19:45–20:45']);
  assert.equal(d.load, 'full');
  assert.deepEqual(p.late, []);
});

test('§6.3 перевантажений четвер: розміщено 1 год 15 хв, бракує 2 год 45 хв → dueTodayNoTime', () => {
  const items = [ev(1, '08:30', 7.5, { due: THU }), ev(2, '17:00', 4, { due: THU, area: 'work' }), task(30, 4, { due: THU })];
  const p = makePlan(items, cfg({}), at('07:50', THU));
  assert.equal(sumStudy(day0(p)), 75);
  assert.equal(p.late[0].reason, 'dueTodayNoTime');
  assert.equal(p.late[0].leftMin, 165);
});

test('безстрокова учбова задача тривоги не дає; побутова прострочена → overdue', () => {
  const p = makePlan([ev(1, '08:00', 14), task(40, 3), task(41, 1, { area: 'home', due: '2026-12-01' })], cfg({}), at('07:00'));
  assert.equal(p.late.length, 1);
  assert.equal(p.late[0].reason, 'overdue');
  assert.equal(p.late[0].id, 41);
});

console.log(`\n${n} тестів пройдено`);
