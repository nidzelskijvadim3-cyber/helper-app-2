// Тести розбору .ics і захисту /api/ics. Запуск: node scripts/ics.test.mjs
// Усі календарі нижче — ТЕСТОВІ ФІКСТУРИ (вигадані дані), а не реальні розклади.
import assert from 'node:assert/strict';
import { parseICS, expandICS, mergeICS, icsId } from '../app/ics.js';
import { normUrl, isBlockedIp } from '../app/api/ics/guard.js';
import { makePlan, normDay } from '../app/plan.js';

const W = (s, e) => [new Date(s + 'T00:00:00'), new Date(e + 'T00:00:00')];
const cal = body => 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//fixture//UA\r\n' + body + 'END:VCALENDAR\r\n';
const ev = (lines) => 'BEGIN:VEVENT\r\n' + lines.join('\r\n') + '\r\nEND:VEVENT\r\n';
let n = 0; const test = (name, fn) => { fn(); n++; console.log('ok', n, '-', name); };

// фікстура «у стилі WebUntis»: окремі уроки з TZID, аудиторія в LOCATION, скасований урок
const UNTIS = cal(
  'BEGIN:VTIMEZONE\r\nTZID:Europe/Berlin\r\nEND:VTIMEZONE\r\n' +
  ev(['UID:test-1@untis.test', 'DTSTART;TZID=Europe/Berlin:20261202T081500', 'DTEND;TZID=Europe/Berlin:20261202T094500', 'SUMMARY:Mathe (тест)', 'LOCATION:R 101']) +
  ev(['UID:test-2@untis.test', 'DTSTART;TZID=Europe/Berlin:20261202T100000', 'DTEND;TZID=Europe/Berlin:20261202T113000', 'SUMMARY:Physik (тест)', 'STATUS:CANCELLED']) +
  ev(['UID:test-3@untis.test', 'DTSTART:20261203T070000Z', 'DTEND:20261203T083000Z', 'SUMMARY:Englisch (тест)\\, Gruppe A', 'LOCATION:R 2\\,04',
    'DESCRIPTION:довгий опис, який розгорнуто', ' на кілька рядків']) +
  ev(['UID:test-4@untis.test', 'DTSTART;VALUE=DATE:20261224', 'DTEND;VALUE=DATE:20261225', 'SUMMARY:Ferien (тест)'])
);

test('розгортання рядків, TZID, UTC Z, екранування', () => {
  const e = parseICS(UNTIS);
  assert.equal(e.length, 4);
  // 08:15 Berlin = 07:15 UTC (грудень, UTC+1)
  assert.equal(e[0].start.toISOString(), '2026-12-02T07:15:00.000Z');
  assert.equal(e[2].summary, 'Englisch (тест), Gruppe A');
  assert.equal(e[2].location, 'R 2,04');
  assert.equal(e[1].cancelled, true);
  assert.equal(e[3].allDay, true);
});

test('expandICS: дата/час у місцевому поясі, тривалість, all-day', () => {
  const x = expandICS(parseICS(UNTIS), ...W('2026-11-25', '2027-04-01'));
  const m = x.find(i => i.uid === 'test-1@untis.test');
  const loc = new Date('2026-12-02T07:15:00Z');
  assert.equal(m.date, '2026-12-02');
  assert.equal(m.time, String(loc.getHours()).padStart(2, '0') + ':15');
  assert.equal(m.h, 1.5);
  assert.equal(m.location, 'R 101');
  const f = x.find(i => i.uid === 'test-4@untis.test');
  assert.equal(f.allDay, true); assert.equal(f.time, ''); assert.equal(f.date, '2026-12-24');
});

test('RRULE WEEKLY з BYDAY, COUNT і EXDATE', () => {
  const c = cal(ev(['UID:rr-1@test', 'DTSTART:20261130T083000', 'DTEND:20261130T100000', 'SUMMARY:Пара (тест)', 'RRULE:FREQ=WEEKLY;BYDAY=MO,TH;COUNT=6', 'EXDATE:20261207T083000']));
  const x = expandICS(parseICS(c), ...W('2026-11-25', '2027-04-01'));
  assert.deepEqual(x.map(i => i.date), ['2026-11-30', '2026-12-03', '2026-12-10', '2026-12-14', '2026-12-17']); // 6 випадків, 07.12 виключено
  assert.ok(x.every(i => i.time === '08:30'));
});

test('RRULE WEEKLY INTERVAL=2 з UNTIL; DAILY з UNTIL-датою', () => {
  const c = cal(ev(['UID:rr-2@test', 'DTSTART:20261201T120000', 'DTEND:20261201T130000', 'SUMMARY:Раз на два тижні (тест)', 'RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=20261231T235959Z'])
    + ev(['UID:rr-3@test', 'DTSTART;VALUE=DATE:20261205', 'SUMMARY:Щодня (тест)', 'RRULE:FREQ=DAILY;UNTIL=20261207']));
  const x = expandICS(parseICS(c), ...W('2026-11-25', '2027-04-01'));
  assert.deepEqual(x.filter(i => i.uid === 'rr-2@test').map(i => i.date), ['2026-12-01', '2026-12-15', '2026-12-29']);
  assert.deepEqual(x.filter(i => i.uid === 'rr-3@test').map(i => i.date), ['2026-12-05', '2026-12-06', '2026-12-07']);
});

test('RECURRENCE-ID замінює один випадок; вікно −7…+120 днів відрізає далеке', () => {
  const c = cal(ev(['UID:rr-4@test', 'DTSTART:20261130T100000', 'DTEND:20261130T110000', 'SUMMARY:Семінар (тест)', 'RRULE:FREQ=WEEKLY']) +
    ev(['UID:rr-4@test', 'RECURRENCE-ID:20261207T100000', 'DTSTART:20261207T140000', 'DTEND:20261207T150000', 'SUMMARY:Семінар (тест, перенесено)']));
  const x = expandICS(parseICS(c), ...W('2026-11-25', '2027-01-01'));
  const d7 = x.filter(i => i.date === '2026-12-07');
  assert.equal(d7.length, 1); assert.equal(d7[0].time, '14:00');
  assert.ok(x.every(i => i.date < '2027-01-01'));
});

test('не календар → помилка not-ics', () => assert.throws(() => parseICS('<html>login</html>'), /not-ics/));

test('mergeICS: замінює лише src:ical у вікні, ручні записи й особисту примітку зберігає, без дублікатів', () => {
  const inst = expandICS(parseICS(UNTIS), ...W('2026-11-25', '2027-04-01'));
  const manual = { id: 1, kind: 'event', t: 'Ручна пара (тест)', due: '2026-12-02', time: '12:00', repeat: 'weekly' };
  const task = { id: 2, kind: 'task', t: 'Задача (тест)', due: '2026-12-02' };
  const old = { id: icsId(inst[0].key), kind: 'event', src: 'ical', t: 'Стара назва', due: inst[0].date, pnote: 'взяти зошит (тест)' };
  const stale = { id: 99, kind: 'event', src: 'ical', t: 'Зник із розкладу', due: '2026-12-10' };
  const past = { id: 98, kind: 'event', src: 'ical', t: 'Давній урок', due: '2026-10-01' };
  let r = mergeICS([manual, task, old, stale, past], inst, '2026-11-25', '2027-04-01');
  assert.ok(r.items.some(i => i.id === 1) && r.items.some(i => i.id === 2));
  assert.ok(!r.items.some(i => i.id === 99)); // зникла з календаря — прибрано
  assert.ok(r.items.some(i => i.id === 98)); // поза вікном — не чіпаємо
  const m = r.items.find(i => i.id === old.id);
  assert.equal(m.t, 'Mathe (тест)'); assert.equal(m.pnote, 'взяти зошит (тест)'); assert.equal(m.src, 'ical');
  const again = mergeICS(r.items, inst, '2026-11-25', '2027-04-01');
  assert.equal(again.items.length, r.items.length); // повторне оновлення не дублює
});

test('планувальник: скасований урок і подія на весь день не займають час', () => {
  const inst = expandICS(parseICS(UNTIS), ...W('2026-11-25', '2027-04-01'));
  const { items } = mergeICS([], inst, '2026-11-25', '2027-04-01');
  const p = makePlan(items, normDay(null), new Date('2026-12-02T07:00:00'));
  const d = p.days[0];
  assert.equal(d.busy.filter(b => b.kind === 'event').length, 1); // лише Mathe, Physik скасовано
  const xmas = p.days.find(x => x.date === '2026-12-24');
  assert.equal(xmas.limitMin, 240); // all-day не з'їдає ліміт навчання
});

test('normUrl: webcal → https; http, логін, порт, localhost — відмова', () => {
  assert.equal(normUrl('webcal://example.test/cal.ics?token=abc').url, 'https://example.test/cal.ics?token=abc');
  assert.equal(normUrl('http://example.test/x.ics').err, 'https');
  assert.equal(normUrl('https://u:p@example.test/x.ics').err, 'url');
  assert.equal(normUrl('https://example.test:8443/x.ics').err, 'port');
  assert.equal(normUrl('https://localhost/x.ics').err, 'private');
  assert.equal(normUrl('не адреса').err, 'url');
});

test('isBlockedIp: приватні, петля, link-local, CGNAT, IPv6 ULA/link-local, mapped — заборонено; публічні — ні', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1'])
    assert.equal(isBlockedIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '193.0.0.1', '2a00:1450:4001::1']) assert.equal(isBlockedIp(ip), false, ip);
});

console.log(`\n${n} тестів пройдено`);
// додатково: IP-літерали в адресі (lookup для них не викликається)
assert.equal(normUrl('https://127.0.0.1/x.ics').err, 'private');
assert.equal(normUrl('https://[::1]/x.ics').err, 'private');
assert.equal(normUrl('https://169.254.169.254/latest').err, 'private');
assert.equal(normUrl('https://8.8.8.8/x.ics').err, undefined);
console.log('ok — IP-літерали');
