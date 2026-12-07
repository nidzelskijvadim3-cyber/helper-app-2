// Рушій малювання: кеш шарів живого штриха (renderPage part 'base' / 'lay') має давати рівно ту саму картинку,
// що й повна перемальовка сторінки з цим штрихом. Полотно — фіктивний контекст, що записує всі виклики.
import assert from 'node:assert/strict';
import { renderPage, drawStroke } from '../app/draw.js';

const rec = () => { const log = []; const g = new Proxy({}, {
  get: (t, k) => (k in t ? t[k] : (...a) => { log.push(String(k) + '(' + a.map(v => typeof v === 'number' ? +v.toFixed(3) : typeof v).join(',') + ')'); }),
  set: (t, k, v) => { log.push(String(k) + '=' + v); return true; },
}); return { g, log }; };

const page = {
  w: 1200, h: 1600, tpl: 'lined',
  strokes: [
    { n: 'marker', u: 1, c: '#ffe066', w: 22, a: 0.4, p: [10, 10, 200, 12, 400, 15] },
    { n: 'ball', c: '#1c1c1e', w: 4, p: [50, 50, 80, 90, 120, 110] },
    { n: 'fountain', c: '#1f5fd6', w: 6, p: [300, 300, 340, 320], pr: [0.5, 0.7] },
  ],
  items: [{ t: 'tape', id: 'tp1', x: 100, y: 700, w: 600, h: 28, c: '#f5c400', open: false }],
};
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok ' + n + ' - ' + name); };

const same = live => {
  const a = rec(); renderPage(a.g, page, null, live, {});
  const b = rec(); const cut = live.u ? 1 : 0;
  renderPage(b.g, page, null, null, { part: 'base', cut }); drawStroke(b.g, live, page.w / 1200); renderPage(b.g, page, null, null, { part: 'lay', cut });
  assert.deepEqual(b.log, a.log);
};

ok('виділювач під чорнилом: base + штрих + lay = повна перемальовка', () => same({ n: 'marker', u: 1, c: '#a5f3b5', w: 22, a: 0.4, p: [0, 400, 500, 405, 900, 410] }));
ok('звичайний штрих над чорнилом: base + штрих + lay = повна перемальовка', () => same({ n: 'ball', c: '#e5322d', w: 4, a: 0.5, p: [0, 500, 60, 520, 90, 560] }));
ok('шар lay не заливає тло (прозорий)', () => {
  const r = rec(); renderPage(r.g, page, null, null, { part: 'lay', cut: 1 });
  assert.ok(!r.log.some(l => l.startsWith('fillRect(0,0,1200,1600)')));
});
console.log('\n' + n + ' тестів пройдено');
