'use client';
import { useState, useEffect, useRef, useLayoutEffect } from 'react';
import { listMeta, getDoc, saveDoc, putMeta, putDoc, delDoc, duplicateDoc, reparentDocs, moveDoc } from './store';
import { Fragment } from 'react';
import { createPortal } from 'react-dom';
import { newDoc, newId, folderPath, fitMode, defaultZoomMode, descendants, breadcrumb } from './lib';
import { t as tr, loc, plural } from './i18n';
import { drawStroke, renderPage, drawSeg, widthAt, freeOff, pressureOf, synthPressure, rulerSnap, rulerProject, hitStroke, splitStroke, nearlyStraight, isHl, PENS, PRESSURE_NIBS, SHAPES, strokeBox, boxOf, xformStroke, lassoPick, TEXT_FONT, TAPES, tapeEdge, itemsOf, newItemId, preloadItems, itemAt, itemBox, drawItem, rotStroke, rotItem, xformItem, itemInPoly, txPick, rotPt } from './draw';
import InlineAI, { mdPlain } from './aiinline';
import { scFind, inField, composing, oneKeysOn, tapUndoOn, TAP_KEY, withKey, scById, keyLabel } from './shortcuts';
// відносна яскравість і контраст WCAG (для обвідки hover-прев'ю пера на білому аркуші, a11y #26)
const lum = c => { const m = /^#?([0-9a-f]{6})$/i.exec(String(c || '')); if (!m) return 0; const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0); };
const onWhite = c => 1.05 / (lum(c) + 0.05);
import { FolderGlyph, FOLDER_COLORS } from './folder-icons';
import { isPdf, openPdf, renderPdfPages, pageHasText, searchText, searchPage, exportPdf, pdfName, savePdf, canSharePdf, sharePdf, openPdfTab, isIOS, PDF_MAX_PAGES, PDF_MAX_BYTES } from './pdfio';

export { putDoc, delDoc, newDoc, reparentDocs, moveDoc };
export const listDocs = listMeta;
// Шар поза .region: область контенту — контейнер container queries (container-type), а контейнер може ставати
// containing block для position:fixed нащадків. Аркуші (.ov), редактор (.nv) і FAB рендеримо в body, щоб вони
// лишалися прив'язаними до вікна. Вони відкриваються лише після дії користувача, тож на сервері не рендеряться.
// вікно ≥768 (iPad): поповери замість аркушів-меню, форми з шапкою (ipad-layout-spec 10, I15, I20)
export function useWide() {
  const [w, setW] = useState(false);
  useEffect(() => { const m = window.matchMedia('(min-width:768px)'); const f = () => setW(m.matches); f(); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return w;
}
// Лівий край панелі Помічника в режимі «поверх» (вікно 768–1023, клас ai-ov на <html>), інакше Infinity.
// Поповери, тости й .pgnav не заходять під неї (D2, D4). offsetWidth, а не rect: під час появи панель зсунута transform.
export function aiEdge() {
  if (typeof document === 'undefined' || !document.documentElement.classList.contains('ai-ov')) return Infinity;
  const a = document.querySelector('.aip.over'); return a ? window.innerWidth - a.offsetWidth : Infinity;
}
// позиція поповера 320 під кнопкою-джерелом: правий край — по кнопці, не ближче 10 px до країв вікна і панелі Помічника поверх
export function popAt(el, w = 320) {
  if (!el || !el.getBoundingClientRect) return null;
  const r = el.getBoundingClientRect(), vw = Math.min(window.innerWidth, aiEdge()), vh = window.innerHeight;
  const left = Math.max(10, Math.min(r.right - w, vw - w - 10)), top = r.bottom + 8;
  return { left, top, width: w, maxHeight: Math.max(200, vh - top - 12) };
}
// меню: на iPad — поповер під кнопкою (at), інакше — аркуш, як було
export function Menu({ at, onClose, labelledBy, cls, children }) {
  if (at) return <div className="popback fixed" onClick={onClose}><div className={'sheet menu mpop' + (cls ? ' ' + cls : '')} role="dialog" aria-modal="true" aria-labelledby={labelledBy} style={at} onClick={e => e.stopPropagation()}>{children}</div></div>;
  return <div className="ov" onClick={onClose}><div className={'sheet menu' + (cls ? ' ' + cls : '')} role="dialog" aria-modal="true" aria-labelledby={labelledBy} onClick={e => e.stopPropagation()}>{children}</div></div>;
}
// Ціль порталу — #layers (page.js) перед панеллю Помічника: порядок фокуса «шар → панель» (a11y #2). Ціль визначається
// один раз після монтування (вузол не змінюється, тож вміст порталу не перемонтовується); без #layers — body, як було.
export function Layer({ children }) {
  const [t, setT] = useState(null);
  useEffect(() => { setT(document.getElementById('layers') || document.body); }, []);
  return t ? createPortal(children, t) : null;
}
const TYPES = { notebook: 'Зошит', board: 'Дошка', photo: 'Фото', scan: 'Скан', pdf: 'PDF', note: 'Нотатка' };
// фільтр типу в папці (етап 2): «Обране» — окремий перемикач, не тип. PDF — окремий фільтр (документ, а не фото);
// пігулка показується лише тоді, коли в папці є PDF.
const TFILT = [['all', 'Усі'], ['notebook', 'Зошити'], ['board', 'Дошки'], ['pdf', 'PDF'], ['img', 'Фото й скани'], ['note', 'Нотатки']];
// Палітра папок і обкладинок = токени стилю C. У даних лишається hex (сумісність зі старими версіями й синхронізацією),
// а малюється CSS-змінна, тож у світлій темі колір автоматично темніший.
export const PALETTE_C = [['#7AA2FF', 'study', 'Синій'], ['#F2A93B', 'accent', 'Бурштиновий'], ['#9BD46A', 'home', 'Зелений'], ['#C3A0FF', 'personal', 'Фіолетовий'], ['#FF9B6A', 'health', 'Помаранчевий'], ['#5FD0C0', 'work', 'Бірюзовий'], ['#8B9098', 'neutral', 'Сірий']];
const LEGACY_C = { '#0a84ff': 'study', '#ff375f': 'health', '#ff453a': 'health', '#ff9f0a': 'accent', '#ffd60a': 'accent', '#30d158': 'home', '#4cc38a': 'home', '#bf5af2': 'personal', '#c79bff': 'personal', '#64d2ff': 'work', '#8e8e93': 'neutral', '#1c1c1e': 'neutral' };
export const SOLID = { study: 'var(--c-study)', accent: 'var(--accent-tx)', home: 'var(--c-home)', personal: 'var(--c-personal)', health: 'var(--c-health)', work: 'var(--c-work)', neutral: 'var(--tx3)' };
const SOFT = { study: 'var(--c-study-bg)', accent: 'var(--accent-soft)', home: 'var(--c-home-bg)', personal: 'var(--c-personal-bg)', health: 'var(--c-health-bg)', work: 'var(--c-work-bg)', neutral: 'var(--fill)' };
export const colorKey = hex => { const h = String(hex || '').toLowerCase(); const p = PALETTE_C.find(x => x[0].toLowerCase() === h); return p ? p[1] : (LEGACY_C[h] || null); };
export const solidOf = hex => { const k = colorKey(hex); return k ? SOLID[k] : (/^#[0-9a-f]{6}$/i.test(hex || '') ? hex : SOLID.neutral); };
const COVERS = PALETTE_C.map(x => x[0]);
export const bridge = { info: null, getImage: null };
export async function shrink(file, max = 1024, q = 0.72) {
  const img = await loadImg(typeof file === 'string' ? file : await readFile(file));
  const sc = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas');
  c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', q);
}

const readFile = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
const loadImg = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });

// Помічник: сторінки зошита/дошки/фото → JPEG (offscreen canvas, renderPage), до 4 сторінок, довша сторона ≤ max.
// nums — номери сторінок з 1. Повертає { title, pages: кількість сторінок, imgs: [{ page, url }] }.
export const getDocFull = getDoc;
// crop — виділення ласо { x, y, w, h } у координатах сторінки: рендериться лише ця область (дрібну — до 2× для читабельності).
export async function docPageImages(id, nums, max = 1600, q = 0.7, crop, doc) {
  const d = doc || await getDoc(id); if (!d) return null;
  const imgs = [];
  for (const n of (nums || []).slice(0, 4)) {
    const p = d.pages[n - 1]; if (!p) continue;
    const im = p.img ? await loadImg(p.img).catch(() => null) : null;
    await preloadItems(p);
    const cr = crop && crop.w > 0 && crop.h > 0 ? cropBox(crop, p) : null;
    const W = cr ? cr.w : p.w, H = cr ? cr.h : p.h;
    const sc = Math.min(cr ? 2 : 1, max / Math.max(W, H));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(W * sc)); c.height = Math.max(1, Math.round(H * sc));
    const g = c.getContext('2d'); g.scale(sc, sc); if (cr) g.translate(-cr.x, -cr.y); renderPage(g, p, im);
    imgs.push({ page: n, url: c.toDataURL('image/jpeg', q) });
  }
  return { title: d.title, type: d.type, pages: d.pages.length, imgs };
}
// Матеріал для ШІ (Помічник, тест «З матеріалу», «Поясни»). Для сторінок із текстовим шаром (імпортований PDF) — ТЕКСТ
// із підписом «с. N»; зображення — лише якщо тексту немає (скан усередині PDF) або на сторінці є власні позначки
// (штрихи, виділення: у тексті PDF їх не видно). Зображень — до 4, сторінок із текстом — до TEXT_PAGES, тексту — до TEXT_BUDGET.
// Повертає { title, type, pages: кількість сторінок, nums: надіслані сторінки, imgs: [{ page, url }], texts: [{ page, text }] }.
export const TEXT_PAGES = 10;
const TEXT_BUDGET = 24000;
export async function docMaterial(id, nums, crop) {
  const d = await getDoc(id); if (!d) return null;
  const want = (nums || []).filter(n => d.pages[n - 1]);
  const texts = [], imgNums = [];
  let budget = TEXT_BUDGET;
  for (const n of want.slice(0, TEXT_PAGES)) {
    const p = d.pages[n - 1], txt = pageHasText(p);
    if (txt && budget > 0) { const t = p.text.slice(0, budget); budget -= t.length; texts.push({ page: n, text: t }); }
    if ((!txt || crop || (p.strokes && p.strokes.length)) && imgNums.length < 4) imgNums.push(n);
  }
  const r = imgNums.length ? await docPageImages(id, imgNums, 1600, 0.7, crop, d) : { imgs: [] };
  const sent = [...new Set([...texts.map(x => x.page), ...r.imgs.map(x => x.page)])].sort((a, b) => a - b);
  return { title: d.title, type: d.type, pages: d.pages.length, nums: sent, imgs: r.imgs, texts };
}
// Для контексту ШІ: { material, images, labels } з результату docMaterial
export function materialOf(r, title, sel) {
  return {
    material: { kind: 'doc', title, pages: r.nums, imgPages: r.imgs.map(x => x.page), texts: r.texts },
    images: r.imgs.map(x => x.url),
    labels: r.imgs.map(x => 'с. ' + x.page + (sel ? ' (виділений фрагмент сторінки)' : '')),
  };
}
const cropBox = (c, p) => { const x = Math.max(0, c.x), y = Math.max(0, c.y); return { x, y, w: Math.min(p.w, c.x + c.w) - x, h: Math.min(p.h, c.y + c.h) - y }; };
// Внутрішній буфер ласо (між сторінками й документами в межах сесії)
let CLIP = null;

async function prepImage(file, scan) {
  const img = await loadImg(await readFile(file));
  const sc = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
  const g = c.getContext('2d'); g.drawImage(img, 0, 0, c.width, c.height);
  if (scan) {
    const d = g.getImageData(0, 0, c.width, c.height), p = d.data, hist = new Uint32Array(256);
    for (let i = 0; i < p.length; i += 4) { const v = Math.round(0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]); p[i] = p[i + 1] = p[i + 2] = v; hist[v]++; }
    const tot = c.width * c.height; let lo = 0, hi = 255, a = 0;
    for (let v = 0; v < 256; v++) { a += hist[v]; if (a > tot * 0.02) { lo = v; break; } }
    a = 0; for (let v = 255; v >= 0; v--) { a += hist[v]; if (a > tot * 0.15) { hi = v; break; } }
    const k = 255 / Math.max(1, hi - lo);
    for (let i = 0; i < p.length; i += 4) { const v = Math.max(0, Math.min(255, (p[i] - lo) * k)); p[i] = p[i + 1] = p[i + 2] = v; }
    g.putImageData(d, 0, 0);
  }
  return { src: c.toDataURL('image/jpeg', 0.82), w: c.width, h: c.height };
}

const EI = {
  check: <path d="M5 13l4 4L19 7" />,
  pen: <><path d="M4 20l4-1 11-11a2.1 2.1 0 0 0-3-3L5 16z" /><path d="M14 7l3 3" /></>,
  hl: <><path d="M14 4l6 6-8 8H6v-6z" /><path d="M4 21h16" /></>,
  eraser: <><path d="M4 15l8-8 8 8-4 4H8z" /><path d="M12 19h8" /></>,
  line: <path d="M5 19L19 5" />,
  rect: <rect x="4" y="6" width="16" height="12" rx="1.5" />,
  oval: <ellipse cx="12" cy="12" rx="8" ry="6" />,
  text: <path d="M5 6V4h14v2M12 4v16M9 20h6" />,
  hand: <path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V10M12 10V4.5a1.5 1.5 0 0 1 3 0V11M15 11V7a1.5 1.5 0 0 1 3 0v6a7 7 0 0 1-7 7 6 6 0 0 1-5-3l-2-3a1.5 1.5 0 0 1 2.5-1.6L9 14z" />,
  undo: <><path d="M9 14L4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></>,
  redo: <><path d="M15 14l5-5-5-5" /><path d="M20 9H10a6 6 0 0 0 0 12h3" /></>,
  pages: <><rect x="5" y="3" width="11" height="15" rx="2" /><path d="M8 21h9a2 2 0 0 0 2-2V8" /></>,
  share: <><path d="M12 15V3M8 7l4-4 4 4" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></>,
  more: <><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  trash: <><path d="M5 7h14M10 7V4h4v3" /><path d="M7 7l1 13h8l1-13" /></>,
  left: <path d="M15 5l-7 7 7 7" />,
  up: <path d="M5 15l7-7 7 7" />,
  down: <path d="M5 9l7 7 7-7" />,
  right: <path d="M9 5l7 7-7 7" />,
  ruler: <><path d="M3 16L16 3l5 5L8 21z" /><path d="M7 12l2.5 2.5M10 9l2 2M13 6l2.5 2.5" /></>,
  arrow: <><path d="M5 19L19 5" /><path d="M10 5h9v9" /></>,
  triangle: <path d="M12 5l8 14H4z" />,
  zin: <><circle cx="11" cy="11" r="6" /><path d="M20 20l-4-4M8.5 11h5M11 8.5v5" /></>,
  zout: <><circle cx="11" cy="11" r="6" /><path d="M20 20l-4-4M8.5 11h5" /></>,
  clock: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>,
  star: <path d="M12 4l2.5 5 5.5.8-4 3.9.9 5.5L12 16.6 7.1 19.2l.9-5.5-4-3.9 5.5-.8z" />,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>,
  // типи пера: силует наконечника, вістря донизу
  nib_ball: <><path d="M9 2.5h6V13H9z" /><path d="M9 13l2.2 5.5h1.6L15 13" /><circle cx="12" cy="20.6" r="1" fill="currentColor" stroke="none" /></>,
  nib_fountain: <><path d="M12 2.5l5.5 8.5L12 21.5 6.5 11z" /><circle cx="12" cy="11.5" r="1.3" /><path d="M12 13v8.5" /></>,
  nib_fineliner: <><path d="M8.5 2.5h7V14h-7z" /><path d="M10.5 14v4h3v-4" /><path d="M12 18v3.5" /></>,
  nib_brush: <><path d="M11 2.5h2V10h-2z" /><path d="M9.5 10h5v3h-5z" /><path d="M9.5 13c0 3.5 1.2 6 2.5 8.5 1.3-2.5 2.5-5 2.5-8.5" /></>,
  nib_calli: <><path d="M8.5 2.5h7V11h-7z" /><path d="M8.5 11l1 6.5L16 20l-.5-9" /><path d="M9.5 17.5L16 20" strokeWidth="2.6" /></>,
  nib_felt: <><path d="M8 2.5h8V12H8z" /><path d="M9.5 12v4.5a2.5 2.5 0 0 0 5 0V12" /></>,
  nib_chisel: <><path d="M8 2.5h8V12H8z" /><path d="M9.5 12v8l5-3V12" /></>,
  grid: <><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>,
  list: <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
};
Object.assign(EI, {
  pencil: <><path d="M16.5 3.5l4 4L9 19l-5 1 1-5z" /><path d="M14 6l4 4" /><path d="M5.6 16.6l1.8 1.8" /></>,
  marker: <><path d="M14 3.5l6.5 6.5-7.5 7.5L6.5 11z" /><path d="M6.5 11L4 17.5 6.5 20l6.5-2.5" /><path d="M3.5 21h4" /></>,
  tune: <><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></>,
  lasso: <><path d="M12 3.5c4.7 0 8.5 2.6 8.5 5.8s-3.8 5.8-8.5 5.8-8.5-2.6-8.5-5.8S7.3 3.5 12 3.5z" strokeDasharray="3.2 2.6" /><path d="M8.6 14.6c-1.4 1.3-1.3 2.9.2 3.7 1.3.7 1.2 2-.3 2.7" /></>,
  spark: <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" />,
  cards: <><rect x="3.5" y="7" width="13" height="13" rx="2" /><path d="M8 4h10.5a2 2 0 0 1 2 2v10.5" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>,
  dup: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2M14 11v6M11 14h6" /></>,
  paste: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V3h6v1M9 11h6M9 15h4" /></>,
  selall: <><rect x="4" y="4" width="16" height="16" rx="2" strokeDasharray="3 2.4" /><path d="M8.5 12l2.5 2.5 4.5-5" /></>,
  chevD: <path d="M7 10l5 5 5-5" />,
  swap: <><path d="M4 8h13l-3.5-3.5" /><path d="M20 16H7l3.5 3.5" /></>,
});
// Редактор v2 (editor-v2-spec 11): вкладки, рядок документа, плаваюча панель інструментів
Object.assign(EI, {
  library: <><path d="M4.5 4h3.5v16H4.5zM10 4h3.5v16H10z" /><path d="M15.8 5.1l3.3-.8 3.4 15.1-3.3.8z" /></>,
  tabs: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M3.5 9h17M10 4.5V9" /></>,
  image: <><rect x="3.5" y="5" width="17" height="14" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="M4 17.5l5-4.5 3.5 3 2.5-2 5 4" /></>,
  tape: <><path d="M3.2 10.4l16.4-4.4 1.3 4.8-16.4 4.4z" /><path d="M7.5 9.2l1.3 4.8M11.8 8.1l1.3 4.8M16.1 6.9l1.3 4.8" /><path d="M6 19.5h12" /></>,
  paper: <><rect x="5" y="3" width="14" height="18" rx="1.5" /><path d="M8 8h8M8 12h8M8 16h5" /></>,
  grip: <><circle cx="9" cy="6" r="1.2" /><circle cx="15" cy="6" r="1.2" /><circle cx="9" cy="12" r="1.2" /><circle cx="15" cy="12" r="1.2" /><circle cx="9" cy="18" r="1.2" /><circle cx="15" cy="18" r="1.2" /></>,
  notebook: <><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 3v18M12.5 8h3.5" /></>,
  pdf: <><path d="M6 3h8l5 5v13H6z" /><path d="M14 3v5h5" /><path d="M9 13h6M9 17h4" /></>,
  board: <><rect x="3" y="4" width="18" height="12.5" rx="1.5" /><path d="M8 20.5l4-4 4 4" /></>,
  toolsMore: <><circle cx="7" cy="7" r="2.5" /><rect x="14.5" y="4.5" width="5" height="5" rx="1" /><path d="M4.5 19.5l2.5-5 2.5 5z" /><path d="M14.5 17h5M17 14.5v5" /></>,
  barCollapse: <path d="M3 12h6M15 12h6M6 9l3 3-3 3M18 9l-3 3 3 3" />,
  barExpand: <path d="M9 12H3M21 12h-6M6 9l-3 3 3 3M18 9l3 3-3 3" />,
  dockTop: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M7.5 8.5h9" /></>,
  dockBottom: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M7.5 15.5h9" /></>,
  dockLeft: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M7.5 8.5v7" /></>,
  dockRight: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M16.5 8.5v7" /></>,
  insBefore: <><rect x="6" y="10" width="12" height="11" rx="1.5" /><path d="M12 2.5v5M9.5 5h5" /></>,
  insAfter: <><rect x="6" y="3" width="12" height="11" rx="1.5" /><path d="M12 16.5v5M9.5 19h5" /></>,
  move: <path d="M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4" />,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.8" /></>,
  camera: <><path d="M3.5 8.5A1.5 1.5 0 0 1 5 7h2.5l1.5-2.5h6L16.5 7H19a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" /><circle cx="12" cy="13" r="3.5" /></>,
  gallery: <><rect x="6.5" y="3.5" width="14" height="14" rx="2" /><path d="M3.5 7v11.5a2 2 0 0 0 2 2H17" /><path d="M8 15l3.5-3.5 2.5 2.5 2-2 3 3" /></>,
  folder: <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" />,
  lassoR: <><rect x="3.5" y="4" width="17" height="12" rx="1.5" strokeDasharray="3.2 2.6" /><path d="M8.6 16c-1.4 1.3-1.3 2.9.2 3.7 1.3.7 1.2 2-.3 2.7" /></>,
  rot: <><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" /><path d="M19.5 4v4.5H15" /></>,
  cut: <><circle cx="6.5" cy="17.5" r="2.5" /><circle cx="17.5" cy="17.5" r="2.5" /><path d="M8.3 15.7L18 4M15.7 15.7L6 4" /></>,
  alt: <><rect x="3.5" y="5" width="17" height="14" rx="2" /><path d="M7 15h6M7 11h10" /></>,
  back: <><path d="M5 9h10v10H5z" /><path d="M9 5h10v10" strokeDasharray="2.5 2.2" /></>,
});
// Інструменти тулбара (лінійка — у контекстному ряду, поруч із кольорами й товщиною)
const TOOLS = ['pen', 'pencil', 'marker', 'hl', 'eraser', 'lasso', 'shape', 'text', 'tape', 'hand'];
const DRAW = ['pen', 'pencil', 'marker', 'hl'];
// Плаваюча панель (editor-v2-spec 4.2): «Рука» — у «Ще» і на пробілі, не в панелі. «Зображення» — разова дія (меню), не липкий інструмент.
// IT — Зображення + Стрічка: на Т4 ідуть в окремий слот (x-its), на Т6 і на телефоні — разом із RARE у слот «Ще інструменти».
const TB_TOOLS = ['pen', 'pencil', 'marker', 'hl', 'eraser', 'lasso', 'shape', 'text', 'image', 'tape'];
const RARE = ['pencil', 'marker', 'shape', 'text'];
const IT = ['image', 'tape'];
const PH_TOOLS = ['pen', 'hl', 'eraser', 'lasso'];
const EDGES = ['top', 'bottom', 'left', 'right'];
const EDGEN = { top: 'Зверху', bottom: 'Знизу', left: 'Ліворуч', right: 'Праворуч' };
const EDGEI = { top: 'dockTop', bottom: 'dockBottom', left: 'dockLeft', right: 'dockRight' };
const EDGE_KEY = { ArrowUp: 'top', ArrowDown: 'bottom', ArrowLeft: 'left', ArrowRight: 'right' };
// localStorage['helper-toolbar'] = { v:1, ipad:{ portrait:{edge,collapsed}, landscape:{edge,collapsed} } } (4.5); телефон не зберігає
const TB_KEY = 'helper-toolbar';
function loadTb() {
  const d = { v: 1, ipad: { portrait: { edge: 'top', collapsed: false }, landscape: { edge: 'top', collapsed: false } } };
  try {
    const s = JSON.parse(localStorage.getItem(TB_KEY) || 'null');
    if (s && s.v === 1 && s.ipad) for (const o of ['portrait', 'landscape']) { const x = s.ipad[o]; if (x && EDGES.includes(x.edge)) d.ipad[o] = { edge: x.edge, collapsed: !!x.collapsed }; }
  } catch (e) {}
  return d;
}
// Історія скасування кожної вкладки живе лише в пам'яті (editor-v2-spec 2.4): редактор перемонтовується при перемиканні вкладки
const HIST = new Map();
const TABS_KEY = 'helper-tabs';
const TAB_MAX = 8; // гіпотеза (editor-v2-spec 2.3): перевірити замір пам'яті на 3 / 5 / 8 вкладках
const docIcon = t => (t === 'pdf' ? 'pdf' : t === 'board' ? 'board' : t === 'notebook' ? 'notebook' : t === 'photo' || t === 'scan' ? 'image' : 'paper');
const TOOLN = { pen: 'Ручка', pencil: 'Олівець', marker: 'Маркер', hl: 'Виділювач', eraser: 'Гумка', lasso: 'Ласо', shape: 'Фігури', text: 'Текст', ruler: 'Лінійка', hand: 'Рука', image: 'Зображення', tape: 'Стрічка' };
const NIBN = { ball: 'Кулькова', fountain: 'Перова', fineliner: 'Лайнер', brush: 'Пензель', calli: 'Каліграфія', pencil: 'Олівець', felt: 'Фломастер', chisel: 'Маркер' };
const SHAPEN = { line: 'Лінія', arrow: 'Стрілка', rect: 'Рамка', oval: 'Овал', triangle: 'Трикутник' };
// Кольори чорнила — дані документа, не токени інтерфейсу
const INK = [['#1c1c1e', 'Чорний'], ['#5b5f66', 'Графітовий'], ['#8e8e93', 'Сірий'], ['#ffffff', 'Білий'], ['#7a4a2a', 'Коричневий'], ['#8b1e3f', 'Бордовий'], ['#e5322d', 'Червоний'], ['#f28c28', 'Помаранчевий'],
  ['#f5c400', 'Жовтий'], ['#2f9e44', 'Зелений'], ['#0ca5a0', 'Бірюзовий'], ['#2b9be0', 'Блакитний'], ['#1f5fd6', 'Синій'], ['#1e2a78', 'Темно-синій'], ['#7b3fc4', 'Фіолетовий'], ['#e0408a', 'Рожевий']];
const HL_INK = [['#ffe066', 'Жовтий'], ['#ffc58a', 'Персиковий'], ['#ffb3c7', 'Рожевий'], ['#d0b8ff', 'Бузковий'], ['#9fd8ff', 'Блакитний'], ['#a5f3b5', 'Зелений'], ['#b0f0e8', 'М’ятний'], ['#d9d9d9', 'Сірий']];
const colorName = c => { const x = INK.concat(HL_INK, TAPES.map(t => [t[0].toLowerCase(), t[2]])).find(y => y[0] === String(c).toLowerCase()); return x ? tr(x[1]) : String(c); };
// Три швидкі товщини для кожного типу пера (середня — за замовчуванням)
const WSETS = { ball: [2.5, 4, 6], fountain: [4, 6, 9], fineliner: [1.5, 2.5, 4], brush: [8, 12, 18], calli: [6, 9, 13], pencil: [3, 5, 8], felt: [5, 7, 10], chisel: [10, 14, 20], hl: [14, 22, 32], shape: [2, 4, 7], tape: [16, 28, 44] };
const WN = ['Тонка', 'Середня', 'Товста'];
const TOOLCFG = {
  pen: { nibs: ['ball', 'fountain', 'fineliner', 'brush', 'calli'], nib: 'ball', favs: ['#1c1c1e', '#1f5fd6', '#e5322d'], op: 1 },
  pencil: { nibs: ['pencil'], nib: 'pencil', favs: ['#3a3a3c', '#1f5fd6', '#e5322d'], op: PENS.pencil.op },
  marker: { nibs: ['felt', 'chisel'], nib: 'felt', favs: ['#1f5fd6', '#e5322d', '#2f9e44'], op: 1 },
  hl: { nibs: ['hl'], nib: 'hl', favs: ['#ffe066', '#a5f3b5', '#ffb3c7'], op: 0.4, straight: false },
  shape: { nibs: ['shape'], nib: 'shape', favs: ['#1c1c1e', '#1f5fd6', '#e5322d'], op: 1 },
  text: { nibs: ['text'], nib: 'text', favs: ['#1c1c1e', '#1f5fd6', '#e5322d'], op: 1 },
  // стрічка: 3 кольори — дані документа (editor-v2-spec 8), товщина 16 / 28 / 44 px сторінки
  tape: { nibs: ['tape'], nib: 'tape', favs: TAPES.map(t => t[0]), op: 1, fixed: true },
};
const ER_SIZES = [12, 28, 56];
const SM_DEF = 25; // «Згладжування» за замовчуванням, % (≈15 мс запізнення — тремтіння зникає, відставання не видно)
// Останній вибір кожного інструмента — у localStorage['helper-pens'] (тип пера, 3 улюблені кольори, слот, товщини, прозорість)
function loadPens() {
  const d = {};
  for (const k in TOOLCFG) d[k] = { nib: TOOLCFG[k].nib, favs: [...TOOLCFG[k].favs], slot: 0, op: TOOLCFG[k].op, straight: !!TOOLCFG[k].straight, w: {}, wi: {} };
  d.eraser = { mode: 'stroke', sizes: [...ER_SIZES], wi: 1, hlOnly: false };
  try {
    const s = JSON.parse(localStorage.getItem('helper-pens') || 'null');
    if (s && typeof s === 'object') for (const k in d) if (s[k] && typeof s[k] === 'object') {
      const m = { ...d[k], ...s[k] };
      if (TOOLCFG[k] && !TOOLCFG[k].nibs.includes(m.nib)) m.nib = TOOLCFG[k].nib;
      if (m.favs && (!Array.isArray(m.favs) || m.favs.length !== 3)) m.favs = d[k].favs;
      d[k] = m;
    }
  } catch (e) {}
  d.tape.favs = TAPES.map(t => t[0]);
  return d;
}
const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

function EIcon({ n, size = 22 }) { return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{EI[n]}</svg>; }
// kbd — підказка клавіші в title («Ручка · P») і aria-keyshortcuts (з реєстру shortcuts.js)
// type="button": IB всередині <form> (поповер «Перемістити сторінку») інакше надсилав форму (a11y S5).
// soft — «м'яко вимкнена»: aria-disabled без disabled, щоб фокус не злітав із кнопки на межі діапазону; dk — data-k для повернення фокуса
function IB({ n, label, on, onClick, disabled, soft, pressed, kbd, kbdAria, popup, expanded, cls, dk, desc }) { return <button type="button" className={'ib' + (on ? ' on' : '') + (cls ? ' ' + cls : '') + (soft ? ' dis' : '')} onClick={soft ? undefined : onClick} aria-label={label} title={kbd || label} aria-keyshortcuts={kbdAria} disabled={disabled} aria-disabled={soft ? 'true' : undefined} aria-pressed={pressed} aria-haspopup={popup} aria-expanded={popup ? !!expanded : undefined} aria-describedby={desc} data-k={dk}><EIcon n={n} /></button>; }
// ===== Жести на холсті (ipad-interactions 1.2): пороги в одному місці, щоб підлаштувати після тесту на пристрої =====
// Значення — у CSS-пікселях екрана і мілісекундах.
const GESTURE = {
  TAP_SLOP: 10,          // максимум зсуву кожного пальця для тапу
  TAP_MAX_MS: 300,       // від першого дотику до відриву останнього пальця (діапазон перевірки 250–350)
  LAND_WINDOW_MS: 150,   // усі пальці тапу мають торкнутися за цей час від першого
  PAN_START: 10,         // поріг початку пану одним пальцем
  PINCH_PX: 8, PINCH_PCT: 0.04, // мертва зона щипка: зміна відстані між пальцями
  PEN_GUARD_MS: 300,     // пальці (долоня) ігноруються після відриву пера
  STROKE_YOUNG_MS: 150, STROKE_YOUNG_PX: 10, // штрих пальцем молодший за це — «випадковий початок жесту»
  EDGE: 20,              // смуга системних жестів iPadOS зверху й знизу екрана
  ZOOM_SNAP: 0.05,       // на відриві |zoom − 1| < 5 % → рівно режим масштабу
  RUBBER: 0.3,           // опір щипка за межами масштабу
  VEL_MS: 80, DECAY: 0.95, V_STOP: 0.05, // інерція пану: швидкість за останні 80 мс, згасання на кадр, зупинка (px/мс)
};
const reduceMotion = () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const TOOL_SC = { pen: 'pen', pencil: 'pencil', hl: 'hl', eraser: 'eraser', lasso: 'lasso', shape: 'shape', text: 'text' };
const TPLS = ['blank', 'lined', 'grid', 'dots'];
const TPLN = { blank: 'Чиста', lined: 'У лінійку', grid: 'Клітинка', dots: 'Крапки' };
const TEXT_S = 44, TEXT_PAD = 12; // кегль тексту на сторінці (як раніше) і внутрішній відступ поля (Scribble пише трохи ширше за поле)
// hex → rgba з прозорістю; світлі кольори (жовтий, білий) дають темну обвідку прев'ю, щоб його було видно на білому аркуші
const hexRgb = c => { const m = /^#?([0-9a-f]{6})$/i.exec(String(c || '')); if (!m) return [28, 28, 30]; const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const rgba = (c, a) => { const [r, g, b] = hexRgb(c); return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')'; };
const isLight = c => { const [r, g, b] = hexRgb(c); return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.72; };
const INK_EDGE = 'rgba(28,28,30,.6)';
// базова лінія першого рядка в <textarea> (line-height 1.25) від верху області вмісту — щоб текст у полі й на canvas збігався
let baseG = null;
function textBaseline(fs) {
  if (!baseG && typeof document !== 'undefined') baseG = document.createElement('canvas').getContext('2d');
  let A = fs * 0.93, D = fs * 0.24;
  if (baseG) { baseG.font = fs + 'px ' + TEXT_FONT; const m = baseG.measureText('Hg'); if (m.fontBoundingBoxAscent != null) { A = m.fontBoundingBoxAscent; D = m.fontBoundingBoxDescent; } }
  return (fs * 1.25 - (A + D)) / 2 + A;
}
// Мініатюри стрічки сторінок: кеш за об'єктом сторінки (сторінка незмінна, доки її не змінили), щоб у PDF на 50 сторінок
// кожен штрих не перемальовував усі мініатюри заново.
// w — ширина мініатюри в пікселях: 90 для нижньої стрічки телефона, 192 для колонки мініатюр iPad (96 CSS px × 2).
const STRIP = new WeakMap();
const TH_W = 216; // мініатюра панелі сторінок: 108 CSS px × 2
const thumbOf = p => (STRIP.get(p) || {})[TH_W];
async function stripThumb(p, w = 90) {
  let hits = STRIP.get(p); if (!hits) { hits = {}; STRIP.set(p, hits); }
  if (hits[w]) return hits[w];
  const im = p.img ? await loadImg(p.img).catch(() => null) : null;
  await preloadItems(p);
  const c = document.createElement('canvas'); c.width = w; c.height = Math.round(w * p.h / p.w);
  const g = c.getContext('2d'); g.scale(w / p.w, w / p.w); renderPage(g, p, im);
  const url = c.toDataURL('image/jpeg', w > 90 ? 0.6 : 0.5); hits[w] = url; return url;
}
async function makeThumb(d) {
  const p = d.pages[0]; if (!p) return '';
  const im = p.img ? await loadImg(p.img).catch(() => null) : null;
  await preloadItems(p);
  const c = document.createElement('canvas'); c.width = 240; c.height = Math.round(240 * p.h / p.w);
  const g = c.getContext('2d'); g.scale(240 / p.w, 240 / p.w); renderPage(g, p, im);
  return c.toDataURL('image/jpeg', 0.6);
}

const isLand = () => typeof window !== 'undefined' && window.innerWidth > window.innerHeight;
// tabs — вкладки (editor-v2-spec 2): { list:[{id,title,type}], recent, onSwitch, onClose, onCloseOthers, onCloseRight, onMove, onShow, onOpen };
// tabSt — збережений стан вкладки { page, tool, zoom }; onTabSt — повідомлення про його зміну; notice — тост від Матеріалів
// (закрито вкладку тощо); apiRef.current.leave() — зберегти документ перед перемиканням вкладки.
function Editor({ doc, onSave, onClose, onAsk, aiCall, aiOn, onAiClose, startPage, jump, tabs, tabSt, onTabSt, notice, apiRef }) {
  const [d, setD] = useState(doc);
  const [pi, setPi] = useState(() => Math.max(0, Math.min(doc.pages.length - 1, (Number(startPage) || 1) - 1)));
  const [tool, setTool] = useState(() => { const t = (tabSt && tabSt.tool) || lsGet('helper-tool'); return TOOLS.includes(t) && t !== 'hand' ? t : 'pen'; });
  const [pens, setPens] = useState(loadPens);
  const [shape, setShape] = useState('line');
  const [ruler, setRuler] = useState({ on: false, x: 200, y: 400, a: 0, len: 700 });
  const rdrag = useRef(null);
  // «Малювати лише стилусом»: null — ще не вирішено (вмикається само, щойно з'явиться стилус)
  const [penOnly, setPenOnly] = useState(() => lsGet('helper-penonly') === '1');
  const [pressure, setPressure] = useState(true);
  // тост: рядок або { text, act: { label, run }, ms, kind, n, hold } — з кнопкою дії (ipad-interactions 1.7)
  const [toast, setToast] = useState(null);
  // zoom — множник щипка/кнопок −/+ відносно режиму масштабу (zmode); box — доступна область холста без поля навколо сторінки
  const [zoom, setZoom] = useState(() => { const z = tabSt && +tabSt.zoom; return z > 0.2 && z <= 5 ? z : 1; });
  const [box, setBox] = useState(null);
  const [land, setLand] = useState(isLand);
  const zKey = 'helper-zm:' + doc.id + ':' + (land ? 'l' : 'p');
  const [zmode, setZmode] = useState(() => { const v = lsGet(zKey); return v === 'width' || v === 'page' || v === '100' ? v : defaultZoomMode(isLand(), !!(doc.pages[0] && doc.pages[0].img)); });
  const [tick, setTick] = useState(0);
  const [tin, setTin] = useState(null);
  const [strip, setStrip] = useState(false);
  // Панель сторінок (editor-v2-spec 6): ширина редактора ≥1200 — закріплена зліва 264, стан запам'ятовується;
  // 560–1199 — та сама панель поверх холста, закривається дотиком до холста або Esc; <560 — нижній лист, сітка 3 колонки.
  const edRef = useRef(null);
  const [edW, setEdW] = useState(() => (typeof window === 'undefined' ? 0 : window.innerWidth));
  const [thCol, setThCol] = useState(() => lsGet('helper-thumbs') !== '0');
  const [thOver, setThOver] = useState(false);
  const tmode = edW >= 1200 ? 'col' : edW >= 560 ? 'over' : 'strip';
  const thVis = tmode === 'col' ? thCol : tmode === 'over' ? thOver : strip;
  const togThumbs = () => {
    if (tmode === 'col') { const v = !thCol; setThCol(v); lsSet('helper-thumbs', v ? '1' : '0'); return; }
    const open = tmode === 'over' ? !thOver : !strip;
    if (!open) { closePP(); return; }
    if (tmode === 'over') setThOver(true); else setStrip(true);
    // S6: панель поверх / нижній лист відкривається з фокусом на поточній мініатюрі
    setTimeout(() => { const el = edRef.current && edRef.current.querySelector('.pp .pth.on .pg'); if (el) el.focus({ preventScroll: true }); }, 60);
  };
  const [pop, setPop] = useState(null);
  const [popPos, setPopPos] = useState(null);
  const barRef = useRef(null), holdT = useRef(null), stxt = useRef(null), popSrc = useRef(null), downBtn = useRef(null);
  const [thumbs, setThumbs] = useState([]);
  const [exp, setExp] = useState(false);
  // Єдина історія документа (editor-v2-spec 0.2, 6, 7, 8): крок = знімок масиву сторінок до дії { pi, pages, pa }.
  // Сторінки незмінні (кожна дія створює нову сторінку / новий масив), тож знімок — лише масив посилань, без копій штрихів.
  // pi — куди повернутися після скасування, pa — сторінка після самої дії (для «Повторити»). Історія вкладки живе в HIST (у пам'яті).
  const h0 = HIST.get(doc.id), hOk = !!(h0 && h0.v === 2);
  const cvRef = useRef(null), pvRef = useRef(null), liveC = useRef({}), boxRef = useRef(null), imgRef = useRef(null), cur = useRef(null), hist = useRef(hOk ? h0.hist : []), redo = useRef(hOk ? h0.redo : []), dRef = useRef(d), piRef = useRef(0), saved = useRef(doc.pages), touches = useRef(new Map()), gest = useRef(null);
  dRef.current = d; piRef.current = pi;
  useEffect(() => () => { HIST.set(doc.id, { v: 2, hist: hist.current, redo: redo.current }); }, []);
  const H_MAX = 80;
  // записати крок: pages — масив сторінок ДО дії (за замовчуванням поточний), p0 — сторінка до дії, pa — після
  const pushHist = (pages, p0, pa) => {
    const at = piRef.current, e = { pi: p0 == null ? at : p0, pages: pages || dRef.current.pages, pa: pa == null ? at : pa };
    hist.current.push(e); if (hist.current.length > H_MAX) hist.current.shift(); redo.current = [];
    return e;
  };
  // жести пальців: tg — поточний «кандидат у тап» { t0, maxN, starts, moved, late, xf, off }; penUntil — до цього моменту дотики = долоня;
  // ignored — пальці, які не беруть участі (долоня, другий палець під час довгого штриха, смуга системних жестів);
  // curMeta — хто і коли почав поточний штрих пальцем (для «молодого штриха»); focal — точка сторінки під пальцями при зумі
  const tg = useRef(null), penUntil = useRef(0), ignored = useRef(new Set()), curMeta = useRef(null), inertia = useRef(0), focal = useRef(null), zchipT = useRef(null);
  const [zchip, setZchip] = useState(false);
  const [tapOn, setTapOn] = useState(tapUndoOn);
  // текст прямо на холсті: tin = { x, y, s, w, edit } (координати сторінки); textarea змонтована постійно
  const taRef = useRef(null), tinRef = useRef(null), textPress = useRef(null), tdrag = useRef(null);
  tinRef.current = tin;
  const [taH, setTaH] = useState(0);
  // прев'ю кінчика інструмента при hover пера
  const hovRef = useRef(null), hov = useRef({ raf: 0, x: 0, y: 0, idle: 0, snap: false });
  const spaceTool = useRef(null), prevDraw = useRef('pen'), gRef = useRef(null);
  const page = d.pages[pi];
  const setPage = np => setD(o => ({ ...o, pages: o.pages.map((q, i) => i === pi ? np : q) }));
  // Стрічки: відкриті — лише в цьому сеансі (не зберігаються, editor-v2-spec 8); у PDF і мініатюрах завжди закриті
  const [openT, setOpenT] = useState(() => new Set());
  const openRef = useRef(openT); openRef.current = openT;
  const onImgLoad = useRef(null); if (!onImgLoad.current) onImgLoad.current = () => setTick(t => t + 1);
  const rp = (g, p, extra, o) => renderPage(g, p, imgRef.current, extra, { open: openRef.current, onLoad: onImgLoad.current, ...o });
  const its = itemsOf(page);
  // зміна об'єктів поточної сторінки — один крок історії
  const setItems = (items, msg) => { pushHist(); setPage({ ...page, items }); if (msg) say(msg); };

  // поточні налаштування інструмента
  // для гумки й руки кольори/товщина беруться з останнього інструмента, що малює
  const [lastT, setLastT] = useState('pen');
  useEffect(() => { if (TOOLCFG[tool]) setLastT(tool); }, [tool]);
  const ctool = TOOLCFG[tool] ? tool : lastT, tc = pens[ctool], nib = tc.nib;
  const wset = (tc.w && tc.w[nib]) || WSETS[nib] || WSETS.ball, wi = tc.wi && tc.wi[nib] != null ? tc.wi[nib] : 1, wd = wset[wi];
  const color = tc.favs[tc.slot] || tc.favs[0], op = tc.op;
  const er = pens.eraser;
  const upd = (t, patch) => setPens(p => ({ ...p, [t]: { ...p[t], ...patch } }));
  useEffect(() => { lsSet('helper-pens', JSON.stringify(pens)); }, [pens]);
  useEffect(() => { if (tool !== 'hand') lsSet('helper-tool', tool); }, [tool]);
  const setColor = c => { const f = [...tc.favs]; f[tc.slot] = c; upd(ctool, { favs: f }); };
  const setWi = i => upd(ctool, { wi: { ...tc.wi, [nib]: i } });
  const setWv = v => { const s = [...wset]; s[wi] = v; upd(ctool, { w: { ...tc.w, [nib]: s } }); };
  const togglePenOnly = () => { const v = !penOnly; setPenOnly(v); lsSet('helper-penonly', v ? '1' : '0'); };
  // тост із кнопкою дії при роботі з клавіатури живе вдвічі довше: до «Повернути» треба дійти Tab-ом (a11y m5)
  useEffect(() => { if (!toast || toast.hold) return; const t = setTimeout(() => setToast(null), (toast.ms || 4500) * (toast.act && lastKey.current ? 2 : 1)); return () => clearTimeout(t); }, [toast]);
  // тост озвучується один раз через постійну live-область редактора (a11y #15): keyHint більше не дублює say()
  const toastTxt = toast ? (typeof toast === 'string' ? toast : toast.text) : '';
  useEffect(() => { if (toastTxt) say(toastTxt + (toast && toast.act ? '. ' + toast.act.label : '')); }, [toastTxt]);
  const holdToast = v => setToast(t => (t && typeof t === 'object' ? { ...t, hold: v } : t));

  useEffect(() => {
    bridge.info = () => ({ title: dRef.current.title, type: dRef.current.type, page: piRef.current + 1, pages: dRef.current.pages.length });
    bridge.getImage = () => {
      const cv = cvRef.current; if (!cv) return '';
      const sc = Math.min(1, 1000 / Math.max(cv.width, cv.height)); const c = document.createElement('canvas');
      c.width = Math.round(cv.width * sc); c.height = Math.round(cv.height * sc); c.getContext('2d').drawImage(cv, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.7);
    };
    return () => { bridge.info = null; bridge.getImage = null; };
  }, []);
  useEffect(() => {
    const el = boxRef.current; if (!el) return;
    const f = () => {
      // Лише відображення: документ (page.h, штрихи) звідси не змінюється. Раніше тут подовжувалась page.h — панель
      // Помічника, поворот і Split View «витягували» сторінку в даних, а PDF виходив зі сторінками різної довжини.
      // setD сюди не повертати: замикання ResizeObserver тримає стару `page`, і запис у документ звідси вже губив штрихи.
      // Тут — лише розмір області (поле навколо сторінки задає CSS: padding .edbox, на телефоні 0).
      // поле може бути несиметричним: сторона закріпленої панелі інструментів отримує відступ 80/84 (editor-v2-spec 4.1)
      const cs = getComputedStyle(el), pl = parseFloat(cs.paddingLeft) || 0, pr = parseFloat(cs.paddingRight) || 0, pt = parseFloat(cs.paddingTop) || 0, pb = parseFloat(cs.paddingBottom) || 0;
      const pad = pl;
      const W = el.clientWidth - pl - pr, H = el.clientHeight - pt - pb; if (W <= 0 || H <= 0) return;
      const cw = el.clientWidth;
      setBox(b => (b && b.W === W && b.H === H && b.pad === pad && b.cw === cw ? b : { W, H, pad, cw }));
      setLand(isLand());
    };
    f(); const ro = new ResizeObserver(f); ro.observe(el); return () => ro.disconnect();
  }, []);
  // поворот: режим масштабу — свій для портрета й альбому (запам'ятовується на документ і орієнтацію)
  const landRef = useRef(land);
  useEffect(() => {
    if (landRef.current === land) return; landRef.current = land;
    const v = lsGet(zKey); setZmode(v === 'width' || v === 'page' || v === '100' ? v : defaultZoomMode(land, !!page.img)); setZoom(1);
  }, [land]);
  const pickZoom = m => { setZmode(m); setZoom(1); lsSet(zKey, m); };
  const fm = box ? fitMode(page, box.W, box.H, zmode) : { scale: 300 / page.w, pageScale: 300 / page.w, cssW: 300, cssH: Math.round(300 * page.h / page.w) };
  const fit = { w: fm.cssW, h: fm.cssH };
  // межі щипка: від «сторінка цілком» (на iPad; на телефоні, як раніше, від режиму) до 5× режиму
  const zMin = box && box.pad > 0 ? Math.min(1, fm.pageScale / fm.scale) : 1, zMax = 5;
  const zPct = Math.round(fm.scale * zoom * 100);
  // ===== Резкість холста (D3): буфер canvas = розмір відображення × devicePixelRatio =====
  // Координати штрихів лишаються в одиницях сторінки (page.w × page.h): малюємо через setTransform(kx, ky), pos() ділить на page.w.
  // Стеля — 4096 px по стороні й ≈16 Мп (пам'ять iPad); не менше 1× сторінки (як було). Крок 0,25 і дебаунс 180 мс:
  // під час щипка буфер не перевиділяється покадрово, лише після зупинки (і не посеред штриха чи перетягування ласо).
  const [bufK, setBufK] = useState(1);
  const [dpr, setDpr] = useState(() => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1));
  useEffect(() => { const f = () => setDpr(window.devicePixelRatio || 1); window.addEventListener('resize', f); return () => window.removeEventListener('resize', f); }, []);
  const cssW = fit.w * zoom;
  useEffect(() => {
    const cap = Math.min(4096 / page.w, 4096 / page.h, Math.sqrt(16e6 / (page.w * page.h)));
    const want = Math.max(1, Math.min(cap, Math.ceil((cssW * dpr / page.w) * 4) / 4));
    let t = 0;
    const run = () => { if (cur.current || sdrag.current || tdrag.current) { t = setTimeout(run, 300); return; } setBufK(want); };
    t = setTimeout(run, 180);
    return () => clearTimeout(t);
  }, [cssW, dpr, page.w, page.h]);
  const bufW = Math.round(page.w * bufK), bufH = Math.round(page.h * bufK);
  const kRef = useRef({ x: 1, y: 1 });
  kRef.current = { x: bufW / page.w, y: bufH / page.h };
  // контекст холста з перетворенням «сторінка → буфер» (після зміни width/height стан контексту скидається, тож ставимо щоразу)
  const g2d = () => { const g = cvRef.current.getContext('2d'); g.setTransform(kRef.current.x, 0, 0, kRef.current.y, 0, 0); return g; };
  const ZN = { width: 'По ширині', page: 'Сторінка цілком', '100': '100%' };
  const zLabel = zPct + '%'; // D13: кнопка показує відсоток, режим — у поповері
  useEffect(() => {
    let off = false;
    if (!page.img) { imgRef.current = null; setTick(t => t + 1); return; }
    loadImg(page.img).then(im => { if (!off) { imgRef.current = im; setTick(t => t + 1); } }).catch(() => {});
    return () => { off = true; };
  }, [pi, page.img]);
  // текст, який зараз редагується в полі, на canvas не малюємо (інакше він двоїться)
  const tinEdit = tin && tin.edit;
  // useLayoutEffect: після зміни розміру буфера (D3) холст очищується — перемальовуємо до кадру, без білого блимання
  useLayoutEffect(() => { pvClear(); if (cur.current && cur.current.lv) cur.current.lv.ok = false; /* сторінка змінилась під час штриха (синхронізація, картинка довантажилась) — кеш застарів */ const cv = cvRef.current; if (cv) rp(g2d(), tinEdit ? { ...page, strokes: page.strokes.filter(s => s !== tinEdit) } : page); }, [d, pi, tick, tinEdit, bufW, bufH, openT]);
  // iPad + Apple Pencil: Safari сам перехоплює дотик пера (виділення тексту, лупа, Scribble, прокрутка)
  // і шле pointercancel — лінія обривається або не з'являється зовсім. touch-action:none цього не зупиняє,
  // потрібні нативні НЕпасивні touchstart/touchmove з preventDefault (React вішає їх пасивними).
  // Палець не чіпаємо в режимі «Рука» і коли «лише стилус» (пан/зум робимо самі через pointer-події).
  useEffect(() => {
    const cv = cvRef.current; if (!cv) return;
    // «Текст» не чіпаємо: iOS відкриває клавіатуру лише з «живого» дотику
    if (tool === 'hand' || tool === 'text') return;
    const f = e => e.preventDefault();
    const opt = { passive: false };
    cv.addEventListener('touchstart', f, opt); cv.addEventListener('touchmove', f, opt);
    return () => { cv.removeEventListener('touchstart', f, opt); cv.removeEventListener('touchmove', f, opt); };
  }, [tool]);
  // dd — документ, якщо він новіший за стан d (close() після фіксації тексту на холсті, ще до рендера)
  const flush = async (extra, dd = d) => {
    const pages = dd.pages;
    const dirty = pages.length !== saved.current.length ? 'all' : pages.map((p, i) => p === saved.current[i] ? -1 : i).filter(i => i >= 0);
    // PDF: текст для пошуку в метаданих оновлюється, коли змінився склад сторінок (видалили / додали сторінку)
    // (у ref, бо стан d зберігає старий текст, а наступні збереження пишуть метадані знову)
    if (dd.type === 'pdf' && dirty === 'all') stxt.current = searchText(pages);
    await onSave({ ...dd, ...(stxt.current != null ? { text: stxt.current } : null), ...extra, upd: Date.now() }, dirty); saved.current = pages;
  };
  useEffect(() => { const t = setTimeout(() => { flush().catch(() => {}); }, 1500); return () => clearTimeout(t); }, [d]);
  useEffect(() => {
    if (!thVis) return; let off = false;
    // мініатюри кешуються за об'єктом сторінки (STRIP), тож після перестановки / вставки малюються лише нові сторінки;
    // спершу поточна і сусідні — щоб після дії панель оновилася там, куди дивляться
    const ps = d.pages, order = ps.map((_, i) => i).sort((a, b) => Math.abs(a - pi) - Math.abs(b - pi));
    (async () => {
      let n = 0;
      for (const i of order) { if (off) return; const p = ps[i], had = STRIP.get(p) && STRIP.get(p)[TH_W]; await stripThumb(p, TH_W); if (!had && ++n % 4 === 0 && !off) setThumbs([]); }
      if (!off) setThumbs([]);
    })();
    return () => { off = true; };
  }, [thVis, d.pages]);
  useEffect(() => {
    const el = edRef.current; if (!el) return;
    const f = () => setEdW(el.clientWidth);
    f(); const ro = new ResizeObserver(f); ro.observe(el); return () => ro.disconnect();
  }, []);
  // ===== Плаваюча панель інструментів (editor-v2-spec 4) =====
  // Положення — окремо для портрета й альбому, спільне для всіх вкладок; телефон (<560) — завжди знизу, без перетягування.
  const phone = edW > 0 && edW < 560;
  const [tbAll, setTbAll] = useState(loadTb);
  const [phCol, setPhCol] = useState(false);
  const ori = land ? 'landscape' : 'portrait';
  const tb = phone ? { edge: 'bottom', collapsed: phCol } : tbAll.ipad[ori];
  const tbV = tb.edge === 'left' || tb.edge === 'right';
  const deskRef = useRef(null), ftbRef = useRef(null), gripSt = useRef(null), flipFrom = useRef(null);
  const [desk, setDesk] = useState({ w: 0, h: 0 });
  const [tbDrag, setTbDrag] = useState(null); // { hot: край, до якого прилипне панель }
  const [tbTick, setTbTick] = useState(0);
  useEffect(() => {
    const el = deskRef.current; if (!el) return;
    const f = () => setDesk(o => (o.w === el.clientWidth && o.h === el.clientHeight ? o : { w: el.clientWidth, h: el.clientHeight }));
    f(); const ro = new ResizeObserver(f); ro.observe(el); return () => ro.disconnect();
  }, []);
  const setTb = (patch, flip = true) => {
    if (flip && ftbRef.current) flipFrom.current = ftbRef.current.getBoundingClientRect();
    if (phone) { if ('collapsed' in patch) setPhCol(!!patch.collapsed); return; }
    setTbAll(a => { const n = { ...a, ipad: { ...a.ipad, [ori]: { ...a.ipad[ori], ...patch } } }; lsSet(TB_KEY, JSON.stringify(n)); return n; });
  };
  const dockTo = (e, flip = true) => { if (!EDGES.includes(e)) return; setTb({ edge: e, collapsed: false }, flip); say(tr("Панель закріплено") + ': ' + tr(EDGEN[e]).toLowerCase()); };
  const togCollapse = () => { const v = !tb.collapsed; setTb({ collapsed: v }); say(v ? tr("Панель згорнуто") : tr("Панель розгорнуто")); };
  // перенесення до зони: FLIP — панель їде зі старого місця на нове (--dur-3 --ease-enter), без руху при reduced motion
  useLayoutEffect(() => {
    const a = flipFrom.current, el = ftbRef.current; flipFrom.current = null;
    if (!a || !el || reduceMotion()) return;
    const b = el.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    el.style.transition = 'none'; el.style.translate = dx + 'px ' + dy + 'px';
    void el.offsetWidth;
    el.style.transition = 'translate var(--dur-3) var(--ease-enter)'; el.style.translate = '0px 0px';
    const t = setTimeout(() => { el.style.transition = ''; el.style.translate = ''; }, 400);
    return () => clearTimeout(t);
  }, [tb.edge, tb.collapsed, tbTick]);
  // Відступ столу під панель — лише коли сторінка інакше заходить під неї (4.1, 4.4). Рахуємо від поля 24 без відступу
  // і без щипка (zoom), щоб відступ не «стрибав» під час масштабування і не залежав сам від себе.
  const padSide = (() => {
    if (phone) return 'b';
    if (tb.collapsed || !desk.w) return '';
    if (tb.edge === 'top') return 't';
    const f0 = fitMode(page, desk.w - 48, desk.h - 48, zmode);
    if (tb.edge === 'bottom') return 24 + f0.cssH > desk.h - 84 ? 'b' : '';
    return (desk.w - f0.cssW) / 2 < 84 ? (tb.edge === 'left' ? 'l' : 'r') : '';
  })();
  // Захват: утримання 250 мс — перетягування до одного з 4 країв; дотик — меню «Розташування панелі»; стрілки — до краю
  const nearEdge = (x, y, W, H) => { const m = [['top', y], ['bottom', H - y], ['left', x], ['right', W - x]]; m.sort((a, b) => a[1] - b[1]); return m[0][0]; };
  const gripDown = e => {
    if (phone || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault(); e.stopPropagation();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (er) {}
    const g = { id: e.pointerId, x0: e.clientX, y0: e.clientY, drag: false, moved: false };
    g.t = setTimeout(() => {
      if (gripSt.current !== g || g.moved || !ftbRef.current || !deskRef.current) return;
      const fr = ftbRef.current.getBoundingClientRect(); g.dr = deskRef.current.getBoundingClientRect();
      g.ox = g.x0 - fr.left; g.oy = g.y0 - fr.top; g.drag = true; g.hot = tb.edge; g.from = fr;
      if (navigator.vibrate) try { navigator.vibrate(8); } catch (er) {}
      setTbDrag({ hot: tb.edge }); dragTo(g, g.x0, g.y0);
    }, 250);
    gripSt.current = g;
  };
  const dragTo = (g, x, y) => {
    const el = ftbRef.current; if (!el) return;
    el.style.left = (x - g.ox - g.dr.left) + 'px'; el.style.top = (y - g.oy - g.dr.top) + 'px';
    el.style.right = 'auto'; el.style.bottom = 'auto'; el.style.transform = 'none';
    const hot = nearEdge(x - g.dr.left, y - g.dr.top, g.dr.width, g.dr.height);
    if (hot !== g.hot) { g.hot = hot; setTbDrag({ hot }); }
  };
  const gripMove = e => {
    const g = gripSt.current; if (!g || e.pointerId !== g.id) return;
    if (!g.drag) { if (Math.hypot(e.clientX - g.x0, e.clientY - g.y0) > 10) { g.moved = true; clearTimeout(g.t); } return; }
    dragTo(g, e.clientX, e.clientY);
  };
  const gripUp = e => {
    const g = gripSt.current; if (!g || e.pointerId !== g.id) return;
    gripSt.current = null; clearTimeout(g.t);
    if (!g.drag) { if (!g.moved && e.type === 'pointerup') openPop('dock'); return; }
    const el = ftbRef.current, cur0 = el ? el.getBoundingClientRect() : null;
    if (el) for (const k of ['left', 'top', 'right', 'bottom', 'transform']) el.style[k] = '';
    setTbDrag(null);
    const dr = g.dr, inside = e.type === 'pointerup' && e.clientX >= dr.left && e.clientX <= dr.right && e.clientY >= dr.top && e.clientY <= dr.bottom;
    flipFrom.current = cur0;
    // відпустили поза столом — повертаємо на попереднє місце (з анімацією від точки відпускання)
    if (inside && g.hot !== tb.edge) dockTo(g.hot, false);
    else { setTbTick(t => t + 1); if (inside) say(tr("Панель закріплено") + ': ' + tr(EDGEN[tb.edge]).toLowerCase()); }
  };
  const gripKey = e => { const k = EDGE_KEY[e.key]; if (!k) return; e.preventDefault(); if (k !== tb.edge) dockTo(k); };
  // стан вкладки (сторінка, інструмент, масштаб) — для відновлення при перемиканні й після перезапуску (2.4)
  useEffect(() => { if (onTabSt) onTabSt(doc.id, { page: pi + 1, tool: tool === 'hand' ? lastT : tool, zoom }); }, [pi, tool, zoom]);
  useEffect(() => { if (notice) setToast(notice); }, [notice]);
  // поточна мініатюра — у видимій частині колонки
  const thRef = useRef(null);
  useEffect(() => {
    const el = thRef.current && thRef.current.querySelector('.pth.on'); if (!el) return;
    const c = thRef.current, r = el.getBoundingClientRect(), cr = c.getBoundingClientRect();
    if (r.top < cr.top || r.bottom > cr.bottom) c.scrollTop += r.top - cr.top - (cr.height - r.height) / 2;
  }, [pi, thVis, tmode]);

  // координати сторінки (не буфера: буфер canvas більший за сторінку на DPR × зум, D3)
  const pos = e => { const cv = cvRef.current, r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * page.w / r.width, (e.clientY - r.top) * page.h / r.height]; };
  const commit = s => { pushHist(); setPage({ ...page, strokes: [...page.strokes, s] }); };
  // Гумка: «Штрих повністю» прибирає штрих, «Точковий» вирізає шматок; «Лише виділювач» не чіпає чорнило.
  // Поточний стан штрихів тримаємо в cur.current.strokes, щоб швидкі рухи між рендерами не губили стирання.
  const eraseAt = (x, y) => {
    const ws = page.w / 1200, r = er.sizes[er.wi] * ws, c = cur.current, src = (c && c.strokes) || page.strokes;
    let changed = false; const out = [];
    for (const s of src) {
      if ((er.hlOnly && !isHl(s)) || !hitStroke(s, ws, x, y, r)) { out.push(s); continue; }
      changed = true;
      if (er.mode === 'point') out.push(...splitStroke(s, ws, x, y, r));
    }
    if (changed) { if (c && !c.snap) c.snap = dRef.current.pages; if (c) c.strokes = out; setPage({ ...page, strokes: out }); }
  };
  // ===== Ласо (editor-v2-spec 9, editor-ai-inline-spec 1): штрихи, текст, картинки, стрічки — одне виділення =====
  // sel = { pi, items: [посилання на штрихи], ids: [id об'єктів page.items], poly?: контур петлі, txl?: рядки PDF у петлі, area?: true }.
  // Посилання / id, яких уже немає на сторінці (undo, інша сторінка), знімають виділення.
  // area — «виділення області» фону PDF / скана: об'єктів немає, рамка без ручок, меню Помічник · Картки · Знімок · Копіювати текст.
  const [sel, setSel] = useState(null);
  const [selPal, setSelPal] = useState(false);
  const [selMore, setSelMore] = useState(null); // null | 'more' | 'snap'
  const [pasteAt, setPasteAt] = useState(null);
  const [clipOn, setClipOn] = useState(() => !!CLIP);
  const [dragging, setDragging] = useState(false);
  const [live, setLive] = useState('');
  const [msz, setMsz] = useState({ w: 0, h: 0 });
  // режим петлі (Довільне / Прямокутне) і фільтр «Що виділяти» (s штрихи, t текст, i зображення, tp стрічки — за замовчуванням вимкнено)
  const [lmode, setLmode] = useState(() => (lsGet('helper-lassom') === 'rect' ? 'rect' : 'free'));
  const [lf, setLf] = useState(() => { try { const o = JSON.parse(lsGet('helper-lassof') || 'null'); if (o && typeof o === 'object') return { s: o.s !== false, t: o.t !== false, i: o.i !== false, tp: !!o.tp }; } catch (e) {} return { s: true, t: true, i: true, tp: false }; });
  const setLfK = (k, v) => setLf(o => { const n = { ...o, [k]: v }; lsSet('helper-lassof', JSON.stringify(n)); return n; });
  const pickLmode = m => { setLmode(m); lsSet('helper-lassom', m); say(tr(m === 'rect' ? "Прямокутне ласо" : "Довільне ласо")); };
  const lassoRef = useRef(null), frameRef = useRef(null), menuRef = useRef(null), sdrag = useRef(null), angRef = useRef(null), selAskBtn = useRef(null);
  const ws0 = page.w / 1200;
  const selHere = sel && sel.pi === pi ? sel : null;
  const selIts = selHere ? its.filter(it => selHere.ids.includes(it.id)) : [];
  const selOk = !!(selHere && (selHere.items.length || selHere.ids.length || selHere.area) && selIts.length === selHere.ids.length && (() => { const st = new Set(page.strokes); return selHere.items.every(s => st.has(s)); })());
  const selArea = selOk && !!sel.area && !sel.items.length && !sel.ids.length;
  const polyBox = q => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let i = 0; i < q.length; i += 2) { x0 = Math.min(x0, q[i]); x1 = Math.max(x1, q[i]); y0 = Math.min(y0, q[i + 1]); y1 = Math.max(y1, q[i + 1]); } return [Math.max(0, x0), Math.max(0, y0), Math.min(page.w, x1), Math.min(page.h, y1)]; };
  const unionB = (a, b) => (!a ? b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
  const selBox = !selOk ? null : selArea ? polyBox(sel.poly) : selIts.reduce((b, it) => unionB(b, itemBox(it)), sel.items.length ? boxOf(sel.items, ws0) : null);
  // один об'єкт (картинка / стрічка) без штрихів — у меню з'являються його власні дії
  const selOne = selOk && !sel.items.length && selIts.length === 1 ? selIts[0] : null;
  useEffect(() => { if (tool !== 'lasso') { setSel(null); setPasteAt(null); } }, [tool]);
  useEffect(() => { setSel(null); setPasteAt(null); }, [pi]);
  useEffect(() => { if (!selOk) { setSelPal(false); setSelMore(null); } }, [selOk]);
  const say = m => setLive(l => (l === m ? m + ' ' : m));
  // ===== Повернення фокуса (a11y S1–S3, S6, S7): коли елемент із фокусом зникає, фокус іде на того, хто його відкрив,
  // інакше — на запасну кнопку рядка документа / активний інструмент. lastKey — останнє введення з клавіатури (не вказівник).
  const lastKey = useRef(false);
  useEffect(() => {
    const k = e => { if (e.key !== 'Shift' && e.key !== 'Meta' && e.key !== 'Control' && e.key !== 'Alt') lastKey.current = true; };
    const p = () => { lastKey.current = false; };
    window.addEventListener('keydown', k, true); window.addEventListener('pointerdown', p, true);
    return () => { window.removeEventListener('keydown', k, true); window.removeEventListener('pointerdown', p, true); };
  }, []);
  const focusLost = root => { const a = document.activeElement; return !a || a === document.body || !a.isConnected || !!(root && root.contains(a)); };
  const focusTo = (...cands) => setTimeout(() => {
    for (const c of cands) { const el = typeof c === 'function' ? c() : c; if (el && el.isConnected && el.focus && !el.disabled && el.getClientRects().length) { el.focus({ preventScroll: true }); return; } }
  }, 0);
  const barBtn = k => () => barRef.current && barRef.current.querySelector('[data-k="' + k + '"]');
  const toolFocus = () => ftbRef.current && (ftbRef.current.querySelector('.ib.on[aria-pressed="true"]') || ftbRef.current.querySelector('button'));
  const selSrc = useRef(null), focusMenu = useRef(false), nudge = useRef({ t: 0, e: null });
  // виділення зникає (Esc, Delete, «Видалити») з фокусом у меню чи на рамці — фокус на джерело виділення або інструмент
  const selFocusBack = () => {
    const a = document.activeElement, inSel = (menuRef.current && menuRef.current.contains(a)) || (frameRef.current && frameRef.current.contains(a));
    if (inSel || (lastKey.current && focusLost())) focusTo(() => selSrc.current, toolFocus);
  };
  const nObj = n => n + ' ' + plural(n, "об’єкт", "об’єкти", "об’єктів");
  // «Виділено: 3 штрихи, 1 картинку, текст PDF (4 рядки)» (живий регіон, editor-ai-inline-spec 1)
  const selDesc = (ss, ii, tl) => {
    const n = ss.filter(s => s.k !== 'text').length, t = ss.length - n, im = ii.filter(it => it.t === 'img').length, tp = ii.length - im, out = [];
    if (n) out.push(n + ' ' + plural(n, "штрих", "штрихи", "штрихів"));
    if (t) out.push(t + ' ' + plural(t, "текстовий блок", "текстові блоки", "текстових блоків"));
    if (im) out.push(im + ' ' + plural(im, "картинку", "картинки", "картинок"));
    if (tp) out.push(tp + ' ' + plural(tp, "стрічку", "стрічки", "стрічок"));
    if (tl && tl.length) out.push(tr("текст PDF") + ' (' + tl.length + ' ' + plural(tl.length, "рядок", "рядки", "рядків") + ')');
    return out.join(', ');
  };
  const clearLasso = () => { if (lassoRef.current) lassoRef.current.setAttribute('points', ''); };
  // запис виділеного: один крок історії; ss / ids — що лишається виділеним
  const commitSel = (strokes, items, ss, ids, keep) => {
    pushHist();
    const np = { ...page, strokes }; if (items !== its) np.items = items;
    setPage(np); setSel(ss.length || ids.length ? { pi, items: ss, ids, ...(keep && keep.txl ? { txl: keep.txl } : null) } : null);
  };
  // перетворити виділене: fS — штрих, fI — об'єкт
  const selApply = (fS, fI, msg) => {
    if (!selOk || selArea) return;
    const map = new Map(), ss = sel.items.map(s => { const n = fS(s); map.set(s, n); return n; });
    const ids = new Set(sel.ids), items = sel.ids.length ? its.map(it => (ids.has(it.id) ? fI(it) : it)) : its;
    commitSel(page.strokes.map(s => map.get(s) || s), items, ss, sel.ids, sel);
    if (msg) say(msg);
  };
  const selDelete = () => {
    if (!selOk || selArea) return; const st = new Set(sel.items), ids = new Set(sel.ids), dsc = selDesc(sel.items, selIts);
    selFocusBack();
    commitSel(page.strokes.filter(s => !st.has(s)), sel.ids.length ? its.filter(it => !ids.has(it.id)) : its, [], []); say(tr("Видалено") + ': ' + dsc);
  };
  const selCopy = () => { if (!selOk || selArea) return; CLIP = { items: JSON.parse(JSON.stringify(sel.items)), its: JSON.parse(JSON.stringify(selIts)), box: selBox, doc: d.id, pi, w: page.w }; setClipOn(true); setToast(tr("Скопійовано") + ': ' + selDesc(sel.items, selIts)); };
  const selDup = () => {
    if (!selOk || selArea) return; const o = 24 * ws0, f = { k: 1, ox: 0, oy: 0, dx: o, dy: o };
    const ss = sel.items.map(s => xformStroke(s, f)), ni = selIts.map(it => ({ ...xformItem(it, f), id: newItemId() }));
    commitSel([...page.strokes, ...ss], ni.length ? [...its, ...ni] : its, ss, ni.map(it => it.id)); say(tr("Дубльовано") + ': ' + selDesc(ss, ni));
  };
  const selColor = c => {
    if (!selOk) return; const allHl = sel.items.length > 0 && sel.items.every(isHl);
    selApply(s => (allHl || !isHl(s) ? { ...s, c } : s), it => it, tr("Колір") + ': ' + colorName(c));
  };
  const tapeColor = c => selApply(s => s, it => (it.t === 'tape' ? { ...it, c, e: tapeEdge(c) } : it), tr("Колір") + ': ' + colorName(c));
  const selCenter = () => { const b = selBox; return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; };
  const degTxt = a => { let g = Math.round(a * 180 / Math.PI) % 360; if (g > 180) g -= 360; if (g <= -180) g += 360; return (g < 0 ? '−' + -g : String(g)) + '°'; };
  // «90°» — альтернатива жесту повороту (WCAG 2.5.7): за годинниковою стрілкою навколо центру рамки
  const selRot90 = () => { if (!selOk || selArea) return; const [cx, cy] = selCenter(), a = Math.PI / 2; selApply(s => rotStroke(s, a, cx, cy), it => rotItem(it, a, cx, cy), tr("Повернуто") + ': 90°'); };
  // Альтернатива перетягуванню (a11y S4, WCAG 2.1.1 / 2.5.7): стрілки — зсув на 1 (Shift — 10) px сторінки, + / − — розмір ±10 %,
  // ті самі дії — кнопками в «Ще дії». Серія натискань протягом 1 с — один крок історії.
  const selXf = (f, msg) => {
    if (!selOk || selArea) return;
    const now = Date.now(), H = hist.current, merge = now - nudge.current.t < 1000 && H.length && H[H.length - 1] === nudge.current.e;
    const keep = merge ? H.pop() : null;
    selApply(s => xformStroke(s, f), it => xformItem(it, f), msg);
    if (keep) { H.pop(); H.push(keep); }
    nudge.current = { t: now, e: H[H.length - 1] };
  };
  const selNudge = (dx, dy) => selXf({ k: 1, ox: 0, oy: 0, dx: dx * ws0, dy: dy * ws0 }, tr("Переміщено"));
  const selScale = k => { if (!selOk || selArea) return; const [cx, cy] = selCenter(); selXf({ k, ox: cx, oy: cy, dx: 0, dy: 0 }, k > 1 ? tr("Збільшено") : tr("Зменшено")); };
  const selKey = e => {
    if (!selOk || selArea || e.metaKey || e.ctrlKey || e.altKey) return;
    const st = e.shiftKey ? 10 : 1, mv = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, -st], ArrowDown: [0, st] }[e.key];
    const k = e.key === '+' || e.key === '=' ? 1.1 : e.key === '-' || e.key === '_' ? 1 / 1.1 : 0;
    if (!mv && !k) return;
    e.preventDefault(); e.stopPropagation();
    if (mv) selNudge(mv[0], mv[1]); else selScale(k);
  };
  // Вставка: у точку довгого натискання; на ту саму сторінку — зі зсувом; на іншу — на те саме місце (з поправкою на ширину сторінки)
  const pasteClip = at => {
    if (!CLIP) return; setPasteAt(null);
    const k = page.w / CLIP.w, b = CLIP.box, bw = (b[2] - b[0]) * k, bh = (b[3] - b[1]) * k;
    let nx = b[0] * k, ny = b[1] * k;
    if (at) { nx = at.x - bw / 2; ny = at.y - bh / 2; }
    else if (CLIP.doc === d.id && CLIP.pi === pi) { nx += 24 * ws0; ny += 24 * ws0; }
    nx = Math.max(0, Math.min(nx, page.w - bw)); ny = Math.max(0, Math.min(ny, page.h - bh));
    // координати масштабуються на k, товщина й кегль — ні (вони вже множаться на ws сторінки); об'єкти — разом із розміром
    const f = { k, ox: 0, oy: 0, dx: nx - b[0] * k, dy: ny - b[1] * k };
    const ss = CLIP.items.map(s => { const o = xformStroke(s, f); if (s.w != null) o.w = s.w; if (s.k === 'text') o.s = s.s; return o; });
    const ni = (CLIP.its || []).map(it => ({ ...xformItem(it, f), id: newItemId() }));
    if (tool !== 'lasso') setTool('lasso');
    commitSel([...page.strokes, ...ss], ni.length ? [...its, ...ni] : its, ss, ni.map(it => it.id)); say(tr("Вставлено") + ': ' + selDesc(ss, ni));
  };
  const lfOk = s => (s.k === 'text' ? lf.t : lf.s), lfOkI = it => (it.t === 'tape' ? lf.tp : lf.i);
  const selectAll = () => {
    const ss = page.strokes.filter(lfOk), ii = its.filter(lfOkI);
    if (!ss.length && !ii.length) { say(tr("На сторінці нічого немає")); return; }
    // S3: виділення з клавіатури — фокус одразу в меню виділення; джерело (кнопка панелі) — для повернення фокуса
    const a = document.activeElement;
    selSrc.current = a && a.closest && a.closest('.pop') ? popSrc.current : a && a !== document.body ? a : null;
    if (lastKey.current) focusMenu.current = true;
    if (tool !== 'lasso') setTool('lasso'); setSel({ pi, items: ss, ids: ii.map(it => it.id) }); say(tr("Виділено") + ': ' + selDesc(ss, ii));
  };
  const pathLen = q => { let L = 0; for (let i = 2; i < q.length; i += 2) L += Math.hypot(q[i] - q[i - 2], q[i + 1] - q[i - 1]); return L; };
  const rectPoly = q => { const [a, b, c, e] = [q[0], q[1], q[q.length - 2], q[q.length - 1]]; return [a, b, c, b, c, e, a, e]; };
  const finishLasso = (q, rect) => {
    const tap = rect ? Math.hypot(q[q.length - 2] - q[0], q[q.length - 1] - q[1]) < 12 * ws0 : pathLen(q) < 12 * ws0;
    if (tap) {
      // дотик: виділити один об'єкт під пером або зняти виділення; порядок — як шари: стрічка (зверху) → штрих / текст → картинка
      // (дотик виділяє й стрічку, навіть коли фільтр її пропускає — рішення власника, етап 2)
      const x = q[0], y = q[1];
      const pad = 14 / scNow, tp = itemAt(page, x, y, 'tape', pad);
      const hit = tp ? null : [...page.strokes].reverse().find(s => { if (s.k === 'text') { const b = strokeBox(s, ws0); return x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]; } return hitStroke(s, ws0, x, y, 10 * ws0); });
      const ih = tp || (hit ? null : itemAt(page, x, y, 'img'));
      if (ih) { setSel({ pi, items: [], ids: [ih.id] }); say(tr("Виділено") + ': ' + selDesc([], [ih])); return; }
      setSel(hit ? { pi, items: [hit], ids: [] } : null); if (hit) say(tr("Виділено") + ': ' + selDesc([hit], []));
      return;
    }
    const poly = rect ? rectPoly(q) : q;
    const ss = lassoPick(page.strokes.filter(lfOk), poly, ws0), ii = its.filter(it => lfOkI(it) && itemInPoly(it, poly)), txl = txPick(page.tx, poly);
    if (ss.length || ii.length) { setSel({ pi, items: ss, ids: ii.map(it => it.id), poly, txl }); say(tr("Виділено") + ': ' + selDesc(ss, ii, txl)); return; }
    // нічого з об'єктів, але під петлею фон PDF / скана — «виділення області» (фон не рухається)
    if (page.img) { setSel({ pi, items: [], ids: [], poly, txl, area: true }); say(tr("Виділено область") + (txl.length ? ': ' + selDesc([], [], txl) : '')); return; }
    setSel(null); say(tr("Нічого не виділено"));
  };
  // Рамка у CSS-пікселях полотна (мінімум 44×44, щоб ручки не злипалися)
  const scNow = (fit.w * zoom) / page.w;
  const frameRect = b => {
    const P = 8; let l = b[0] * scNow - P, t = b[1] * scNow - P, w = (b[2] - b[0]) * scNow + 2 * P, h = (b[3] - b[1]) * scNow + 2 * P;
    if (w < 44) { l -= (44 - w) / 2; w = 44; } if (h < 44) { t -= (44 - h) / 2; h = 44; }
    return { l, t, w, h };
  };
  // D10: один повернутий об'єкт (картинка / стрічка) — рамка в його власній системі (повернута разом із ним), ручки на його кутах
  const selRot1 = selOk && !selArea && selOne && selOne.r ? selOne : null;
  const frameStyle = () => {
    if (!selRot1) return { ...frameRect(selBox), r: 0 };
    const it = selRot1; return { ...frameRect([it.x, it.y, it.x + it.w, it.y + it.h]), r: it.r };
  };
  // Хром поверх полотна (плаваюча панель; .pgnav — лише коли видима) у координатах .cvwrap, з полем 8
  const chromeRects = () => {
    const cw0 = cvRef.current && cvRef.current.parentElement, cr = cw0 ? cw0.getBoundingClientRect() : null, av = [];
    if (!cr) return av;
    const pg = edRef.current && edRef.current.querySelector('.pgnav');
    for (const n of [ftbRef.current, pg && getComputedStyle(pg).visibility !== 'hidden' ? pg : null]) { if (!n) continue; const q = n.getBoundingClientRect(); if (q.width && q.height) av.push([q.left - cr.left - 8, q.top - cr.top - 8, q.right - cr.left + 8, q.bottom - cr.top + 8]); }
    return av;
  };
  // D06: над рамкою немає 58 px до панелі або до верху видимої частини — ручка повороту йде під рамку
  const rotDown = () => {
    if (!selBox) return false;
    const r = frameRect(selBox), el = boxRef.current, cw0 = cvRef.current && cvRef.current.parentElement;
    const vt = el && cw0 ? el.scrollTop - cw0.offsetTop : 0, cx = r.l + r.w / 2, hr = [cx - 22, r.t - 60, cx + 22, r.t];
    return hr[1] < vt + 4 || chromeRects().some(F => hr[0] < F[2] && hr[2] > F[0] && hr[1] < F[3] && hr[3] > F[1]);
  };
  // Перетягування / масштаб / поворот: сторінку без виділеного рендеримо один раз в offscreen-полотно, виділене — в окремий шар;
  // кадр = 2 drawImage. Запис у документ і в історію — один крок на відпусканні.
  const sDown = (e, mode, corner) => {
    if (!selOk || selArea) return;
    e.stopPropagation(); e.preventDefault(); try { e.currentTarget.setPointerCapture(e.pointerId); } catch (er) {}
    const [x, y] = pos(e), b = selBox, st = new Set(sel.items), ids = new Set(sel.ids);
    // шари — розміру буфера холста, з тим самим перетворенням (D3), щоб під час перетягування не втрачати різкість
    const cvb = cvRef.current, kx = kRef.current.x, ky = kRef.current.y, lo = { open: openRef.current, onLoad: onImgLoad.current };
    const base = document.createElement('canvas'); base.width = cvb.width; base.height = cvb.height; const bg = base.getContext('2d'); bg.setTransform(kx, 0, 0, ky, 0, 0);
    rp(bg, { ...page, strokes: page.strokes.filter(s => !st.has(s)), items: its.filter(it => !ids.has(it.id)) });
    const lay = document.createElement('canvas'); lay.width = cvb.width; lay.height = cvb.height; const lg = lay.getContext('2d'); lg.setTransform(kx, 0, 0, ky, 0, 0);
    for (const it of selIts) if (it.t === 'img') drawItem(lg, it, ws0, lo);
    for (const s of sel.items) if (s.u) drawStroke(lg, s, ws0);
    for (const s of sel.items) if (!s.u) drawStroke(lg, s, ws0);
    for (const it of selIts) if (it.t === 'tape') drawItem(lg, it, ws0, lo);
    // кути для масштабу: у повернутої рамки (D10) — кути самого об'єкта, повернуті навколо його центру
    const R1 = selRot1, rc = R1 ? [R1.x + R1.w / 2, R1.y + R1.h / 2] : null;
    const C = R1 ? [[R1.x, R1.y], [R1.x + R1.w, R1.y], [R1.x + R1.w, R1.y + R1.h], [R1.x, R1.y + R1.h]].map(q => rotPt(q[0], q[1], R1.r, rc[0], rc[1]))
      : [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]], c0 = mode === 'scale' ? C[corner] : null, an = mode === 'scale' ? C[(corner + 2) % 4] : null;
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    // кут для прилипання: власний поворот одного об'єкта / текстового блоку, інакше 0
    const one = selOne || (sel.items.length === 1 && !selIts.length && sel.items[0].k === 'text' ? sel.items[0] : null), a0 = one && one.r ? one.r : 0;
    sdrag.current = { mode, x0: x, y0: y, b, base, lay, c0, an, cx, cy, a0, r1: R1, ft: R1 ? 'rotate(' + R1.r + 'rad)' : '', ang0: Math.atan2(y - cy, x - cx), f: { k: 1, ox: 0, oy: 0, dx: 0, dy: 0, a: 0 }, moved: false, raf: 0 };
    setDragging(mode); setSelPal(false); setSelMore(null);
  };
  const paintDrag = s => {
    const cv = cvRef.current; if (!cv) return; const g = g2d(), f = s.f;
    g.drawImage(s.base, 0, 0, page.w, page.h); g.save();
    if (s.mode === 'rot') { g.translate(s.cx, s.cy); g.rotate(f.a); g.translate(-s.cx, -s.cy); }
    else { g.translate(f.ox + f.dx, f.oy + f.dy); g.scale(f.k, f.k); g.translate(-f.ox, -f.oy); }
    g.drawImage(s.lay, 0, 0, page.w, page.h); g.restore();
    const el = frameRef.current; if (!el) return;
    if (s.mode === 'rot') { el.style.transform = 'rotate(' + ((s.r1 ? s.r1.r : 0) + f.a) + 'rad)'; if (angRef.current) angRef.current.textContent = degTxt(s.a0 + f.a); return; }
    if (s.r1) {
      // повернута рамка: центр об'єкта переноситься / масштабується, розмір × k, кут той самий
      const it = s.r1, ox = f.ox + (it.x + it.w / 2 - f.ox) * f.k + f.dx, oy = f.oy + (it.y + it.h / 2 - f.oy) * f.k + f.dy, w = it.w * f.k, h = it.h * f.k;
      const r = frameRect([ox - w / 2, oy - h / 2, ox + w / 2, oy + h / 2]); el.style.left = r.l + 'px'; el.style.top = r.t + 'px'; el.style.width = r.w + 'px'; el.style.height = r.h + 'px'; return;
    }
    const b = s.b, nb = [f.ox + (b[0] - f.ox) * f.k + f.dx, f.oy + (b[1] - f.oy) * f.k + f.dy, f.ox + (b[2] - f.ox) * f.k + f.dx, f.oy + (b[3] - f.oy) * f.k + f.dy];
    const r = frameRect([Math.min(nb[0], nb[2]), Math.min(nb[1], nb[3]), Math.max(nb[0], nb[2]), Math.max(nb[1], nb[3])]); el.style.left = r.l + 'px'; el.style.top = r.t + 'px'; el.style.width = r.w + 'px'; el.style.height = r.h + 'px';
  };
  const SNAP = 4 * Math.PI / 180, STEP = Math.PI / 4;
  const sMove = e => {
    const s = sdrag.current; if (!s) return;
    const [x, y] = pos(e);
    if (s.mode === 'move') s.f = { k: 1, ox: 0, oy: 0, dx: x - s.x0, dy: y - s.y0, a: 0 };
    else if (s.mode === 'rot') {
      // прилипання до 0 / ±45 / ±90° (кратні 45°) у межах ±4° — до повного кута об'єкта (a0 + a)
      let a = Math.atan2(y - s.cy, x - s.cx) - s.ang0; const tot = s.a0 + a, near = Math.round(tot / STEP) * STEP;
      if (Math.abs(tot - near) < SNAP) a = near - s.a0;
      s.f = { k: 1, ox: 0, oy: 0, dx: 0, dy: 0, a };
    } else {
      const vx = s.c0[0] - s.an[0], vy = s.c0[1] - s.an[1], L2 = vx * vx + vy * vy || 1;
      let k = ((x - s.an[0]) * vx + (y - s.an[1]) * vy) / L2;
      k = Math.max(16 * ws0 / Math.max(Math.abs(vx), Math.abs(vy), 1), Math.min(k, 12));
      s.f = { k, ox: s.an[0], oy: s.an[1], dx: 0, dy: 0, a: 0 };
    }
    if (!s.moved && Math.hypot(x - s.x0, y - s.y0) > 3 / scNow) s.moved = true;
    if (s.moved && !s.raf) s.raf = requestAnimationFrame(() => { s.raf = 0; if (sdrag.current === s) paintDrag(s); });
  };
  const sUp = () => {
    const s = sdrag.current; if (!s) return; sdrag.current = null; if (s.raf) cancelAnimationFrame(s.raf); setDragging(false);
    const el = frameRef.current; if (el) el.style.transform = s.ft;
    const f = s.f;
    if (s.moved && (f.dx || f.dy || f.k !== 1 || f.a)) {
      if (s.mode === 'rot') selApply(st => rotStroke(st, f.a, s.cx, s.cy), it => rotItem(it, f.a, s.cx, s.cy), tr("Повернуто") + ': ' + degTxt(f.a));
      else selApply(st => xformStroke(st, f), it => xformItem(it, f), s.mode === 'move' ? tr("Переміщено") : tr("Розмір змінено"));
    } else {
      const cv = cvRef.current; if (cv) rp(g2d(), page);
      if (el && selBox) { const r = frameStyle(); el.style.left = r.l + 'px'; el.style.top = r.t + 'px'; el.style.width = r.w + 'px'; el.style.height = r.h + 'px'; }
    }
  };
  // Текст виділеного для Помічника й «Копіювати текст»: текстові блоки дослівно, рядки PDF у порядку читання, опис картинок
  const selTextOf = () => {
    if (!selOk) return '';
    const out = [];
    for (const s of sel.items) if (s.k === 'text' && s.t) out.push(s.t);
    if (sel.txl && sel.txl.length) out.push(sel.txl.map(l => l.s).join('\n'));
    for (const it of selIts) if (it.t === 'img' && it.alt) out.push(tr("Опис зображення") + ': ' + it.alt);
    return out.join('\n\n');
  };
  const pdfTextOf = () => (sel && sel.txl ? sel.txl.map(l => l.s).join('\n') : '');
  // «Запитати Помічника» в бічній панелі / «Зробити картки» по виділеному: область рамки + відступ, номер сторінки
  const askSel = text => {
    if (!selOk) return; const b = selBox, pad = 24 * ws0, r = v => Math.round(v);
    askAI({ sel: { x: r(b[0] - pad), y: r(b[1] - pad), w: r(b[2] - b[0] + 2 * pad), h: r(b[3] - b[1] + 2 * pad) }, ...(text ? { text } : {}) });
  };
  // ===== Знімок (editor-ai-inline-spec 1): область + 24 px з усіма шарами (фон, шаблон, картинки, текст, штрихи; стрічки закриті), 2×, ≤ 1600 =====
  const snapCanvas = (b, max = 1600) => {
    const pad = 24 * ws0, x0 = Math.max(0, b[0] - pad), y0 = Math.max(0, b[1] - pad), x1 = Math.min(page.w, b[2] + pad), y1 = Math.min(page.h, b[3] + pad);
    const W = Math.max(1, x1 - x0), H = Math.max(1, y1 - y0), sc = Math.min(2, max / Math.max(W, H));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(W * sc)); c.height = Math.max(1, Math.round(H * sc));
    const g = c.getContext('2d'); g.scale(sc, sc); g.translate(-x0, -y0); renderPage(g, page, imgRef.current);
    return { c, box: [x0, y0, x1, y1] };
  };
  const toBlob = (c, type, q) => new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('blob'))), type, q));
  const snapCopy = () => {
    const b = selBox; if (!b) return; setSelMore(null);
    // ClipboardItem з обіцянкою — синхронно в обробнику дотику (вимога Safari); PNG — єдиний формат картинок у буфері
    const mk = async () => { await preloadItems(page); const { c } = snapCanvas(b); const bl = await toBlob(c, 'image/png'); c.width = c.height = 0; return bl; };
    try {
      if (!navigator.clipboard || !navigator.clipboard.write || typeof ClipboardItem === 'undefined') throw new Error('nocb');
      navigator.clipboard.write([new ClipboardItem({ 'image/png': mk() })]).then(() => setToast({ text: tr("Знімок скопійовано"), ms: 2500 }), () => setToast({ text: tr("Не вдалося скопіювати знімок. Спробуйте «Поділитися…»"), ms: 4000 }));
    } catch (er) { setToast({ text: tr("Не вдалося скопіювати знімок. Спробуйте «Поділитися…»"), ms: 4000 }); }
  };
  const snapShare = async () => {
    const b = selBox; if (!b) return; setSelMore(null);
    await preloadItems(page); const { c } = snapCanvas(b); const bl = await toBlob(c, 'image/jpeg', 0.85).catch(() => null); c.width = c.height = 0; if (!bl) return;
    const f = new File([bl], (d.title || 'page') + ' — ' + tr("знімок") + '.jpg', { type: 'image/jpeg' });
    try {
      if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: d.title });
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(bl); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
    } catch (er) {}
  };
  const snapInsert = async () => {
    const b = selBox; if (!b) return; setSelMore(null);
    await preloadItems(page); const { c, box } = snapCanvas(b); const src = c.toDataURL('image/jpeg', 0.85), nw = c.width, nh = c.height; c.width = c.height = 0;
    const o = 24 * ws0, w = box[2] - box[0], h = box[3] - box[1], r1 = v => Math.round(v * 10) / 10;
    const it = { id: newItemId(), t: 'img', x: r1(Math.min(page.w - w, box[0] + o)), y: r1(Math.min(page.h - h, box[1] + o)), w: r1(w), h: r1(h), src, nw, nh };
    if (tool !== 'lasso') setTool('lasso');
    commitSel(page.strokes, [...its, it], [], [it.id]); say(tr("Знімок вставлено як зображення"));
  };
  const copyText = async t => {
    if (!t) { setToast({ text: tr("Тут немає тексту PDF"), ms: 2500 }); return; }
    setSelMore(null);
    try { await navigator.clipboard.writeText(t); }
    catch (er) { const ta = document.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e2) {} ta.remove(); }
    setToast({ text: tr("Текст скопійовано") + ': ' + t.split('\n').length + ' ' + plural(t.split('\n').length, "рядок", "рядки", "рядків"), ms: 2500 });
  };
  // ===== Помічник на сторінці (editor-ai-inline-spec 2): картка біля виділення; стан — у пам'яті на сторінку, до наступного відкриття =====
  const [aic, setAic] = useState(null); // { snap, label, text, page, whole, box (без відступу), crop (для бічної панелі) }
  const aicMem = useRef(new Map()), aicRet = useRef(null);
  const pageTextOf = () => { const out = []; if (pageHasText(page)) out.push(page.text); for (const s of page.strokes) if (s.k === 'text' && s.t) out.push(s.t); return out.join('\n\n').slice(0, 12000); };
  const openInline = async whole => {
    if (!aiCall) { if (whole) askAI(); else askSel(); return; }
    if (!whole && !selOk) whole = true;
    if (whole && !page.strokes.length && !its.length && !page.img) { setToast({ text: tr("Обведіть, про що запитати"), ms: 2500 }); return; }
    // S2: пункт поповера («Ще» → «Помічник на сторінці») зараз зникне — запам'ятовуємо кнопку, що відкрила поповер
    const a0 = document.activeElement;
    aicRet.current = a0 && a0.closest && a0.closest('.pop') ? popSrc.current : a0 && a0 !== document.body ? a0 : null;
    const b = whole ? [0, 0, page.w, page.h] : selBox, pad = 24 * ws0, r = v => Math.round(v);
    await preloadItems(page);
    const { c } = snapCanvas(b), snap = c.toDataURL('image/jpeg', 0.85); c.width = c.height = 0;
    setPop(null); setSelMore(null); setSelPal(false);
    setAic({ snap, whole, page: pi + 1, pi, text: whole ? pageTextOf() : selTextOf(), label: whole ? tr("Сторінка") + ' ' + (pi + 1) : tr("Виділене") + ' · ' + tr("с.") + ' ' + (pi + 1),
      box: whole ? null : b, crop: whole ? null : { x: r(b[0] - pad), y: r(b[1] - pad), w: r(b[2] - b[0] + 2 * pad), h: r(b[3] - b[1] + 2 * pad) }, t: Date.now() });
  };
  // how === 'out' — дотик поза карткою: фокус повертаємо, лише якщо працюють з клавіатури
  const closeInline = (st, how) => {
    const a = aic, card = edRef.current && edRef.current.querySelector('.aic'), lost = focusLost(card);
    setAic(null);
    if (a) { if (st && st.msgs && st.msgs.length) aicMem.current.set(a.pi + ':' + (a.whole ? 'p' : 's'), { msgs: st.msgs, ctxOn: st.ctxOn, fb: st.fb }); }
    if (!lost || (how === 'out' && !lastKey.current)) return;
    // ланцюжок: «Запитати Помічника» в меню виділення → хто відкрив картку → «Помічник» у рядку документа → «Ще» → інструмент
    // картка для всієї сторінки — спершу туди, звідки її відкрили («Ще»), навіть якщо поруч лишилося виділення
    focusTo(...(a && a.whole ? [] : [() => selAskBtn.current]), () => aicRet.current, () => selAskBtn.current, barBtn('ai'), barBtn('more'), toolFocus);
  };
  useEffect(() => { if (aic && aic.pi !== pi) setAic(null); }, [pi]);
  // «Вставити на сторінку»: текстовий блок праворуч від виділення (або під ним), ширина ≤ 60 % сторінки; один крок історії
  // Розміщення (рішення власника, D02): блок цілком (ширина × висота за переносом рядків) — під виділенням, якщо до низу сторінки
  // вистачає місця; інакше праворуч; інакше — нова сторінка після поточної (один крок історії). Блок не перекриває
  // штрихи, текст, картинки й стрічки сторінки (за їхніми рамками) і не виходить за поля.
  const insertAiText = raw => {
    const a = aic, t = mdPlain(raw); if (!t || !a) return;
    aicMem.current.delete(a.pi + ':' + (a.whole ? 'p' : 's'));
    const card = edRef.current && edRef.current.querySelector('.aic'), lost = focusLost(card);
    const m = 24 * ws0, fs = TEXT_S * ws0, lh = fs * 1.25, b = a.box, r1 = v => Math.round(v * 10) / 10;
    const c = (pens.pen && pens.pen.favs && pens.pen.favs[0]) || INK[0][0];
    const mk = (x, top, w) => ({ k: 'text', c, x: r1(x), y: r1(top + fs * 0.85), t, s: TEXT_S, w: r1(w) });
    // висота блоку: рядки за тим самим переносом, що й на холсті (textLines + шрифт TEXT_FONT)
    const hOf = w => { const s = mk(0, 0, w), bx = strokeBox(s, ws0); return bx[3] - bx[1]; };
    const obst = [...page.strokes.map(s => strokeBox(s, ws0)), ...its.map(itemBox)];
    const free = (x, top, w, h) => top >= m && top + h <= page.h - m && x >= m - 0.5 && x + w <= page.w - m + 0.5
      && !obst.some(o => x < o[2] + 8 * ws0 && x + w > o[0] - 8 * ws0 && top < o[3] + 8 * ws0 && top + h > o[1] - 8 * ws0);
    // перший вільний верх від top0 донизу: стрибаємо під перешкоду, що заважає
    const scan = (x, top0, w, h) => {
      let top = top0;
      for (let n = 0; n < 60 && top + h <= page.h - m; n++) {
        if (free(x, top, w, h)) return top;
        const blk = obst.filter(o => x < o[2] + 8 * ws0 && x + w > o[0] - 8 * ws0 && top < o[3] + 8 * ws0 && top + h > o[1] - 8 * ws0);
        top = blk.length ? Math.max(...blk.map(o => o[3])) + 8 * ws0 + 0.5 : top + lh;
      }
      return null;
    };
    const maxW = Math.min(page.w * 0.6, page.w - 2 * m), minW = Math.min(maxW, Math.max(page.w * 0.28, 240 * ws0));
    let spot = null;
    if (b) {
      // 1) під виділенням: від лівого краю виділення, ширина до 60 % сторінки
      const x1 = Math.max(m, Math.min(b[0], page.w - m - maxW)), w1 = Math.min(maxW, page.w - m - x1), h1 = hOf(w1), t1 = scan(x1, b[3] + m, w1, h1);
      if (t1 != null) spot = [x1, t1, w1];
      // 2) праворуч від виділення: від його верху вниз
      if (!spot && page.w - m - (b[2] + m) >= minW) {
        const x2 = b[2] + m, w2 = Math.min(maxW, page.w - m - x2), h2 = hOf(w2), t2 = scan(x2, Math.max(m, b[1]), w2, h2);
        if (t2 != null) spot = [x2, t2, w2];
      }
    } else {
      // уся сторінка: від центру видимої частини вниз, потім від верху сторінки
      const vc = visCenter(), w0 = maxW, x0 = Math.max(m, Math.min(page.w - m - w0, vc.x - w0 / 2)), h0 = hOf(w0);
      const t0 = scan(x0, Math.max(m, vc.y - h0 / 2), w0, h0); const tt = t0 != null ? t0 : scan(x0, m, w0, h0);
      if (tt != null) spot = [x0, tt, w0];
    }
    if (lost) focusTo(() => selAskBtn.current, () => aicRet.current, barBtn('ai'), toolFocus);
    setAic(null); setSel(null); // виділення знімаємо: меню не закриває вставлений текст, ⌘Z одразу прибирає вставку
    const undo = { label: tr("@undo:Скасувати"), run: () => swap(hist, redo) };
    if (spot) {
      pushHist(); setPage({ ...page, strokes: [...page.strokes, mk(spot[0], spot[1], spot[2])] });
      setToast({ text: tr("Відповідь вставлено на сторінку"), ms: 6000, act: undo });
      return;
    }
    // 3) нова сторінка після поточної: той самий шаблон, блок угорі ліворуч на всю ширину між полями
    const at = pi + 1, wN = page.w - 2 * m, sN = mk(m, m, wN);
    pgApply(ps => [...ps.slice(0, at), { ...blankLike(ps[pi]), strokes: [sN] }, ...ps.slice(at)], at, pi);
    setToast({ text: tr("Відповідь вставлено на нову сторінку") + ' ' + tr("с.") + ' ' + (at + 1), ms: 6000, act: undo });
  };
  const continueChat = (msgs, ctxOn) => {
    const a = aic; if (!a) return; aicMem.current.delete(a.pi + ':' + (a.whole ? 'p' : 's')); setAic(null);
    askAI({ ...(ctxOn && a.crop ? { sel: a.crop } : {}), msgs: msgs.map(m => ({ role: m.role, text: m.text })) });
  };
  const inlineCards = () => { const a = aic; setAic(null); if (a && !a.whole && selOk) askSel(tr("Зроби картки з виділеного")); else askAI({ text: tr("Зроби картки з цієї сторінки.") }); };
  useLayoutEffect(() => {
    const el = menuRef.current; if (!el) return; const w = el.offsetWidth, h = el.offsetHeight; if (w !== msz.w || h !== msz.h) setMsz({ w, h });
    if (focusMenu.current) { focusMenu.current = false; const b = el.querySelector('button'); if (b) b.focus({ preventScroll: true }); }
  });
  const straighten = s => { const q = s.p; s.p = [q[0], q[1], q[q.length - 2], q[q.length - 1]]; if (s.pr) s.pr = [s.pr[0], s.pr[s.pr.length - 1]]; s.straight = true; };
  // ===== Скасувати / Повторити з відгуком (тап двома / трьома пальцями, кнопка в тості) =====
  // Спершу закриваємо верхній шар: поповер, потім виділення ласо; лише тоді — крок історії (ipad-interactions 1.4)
  const gUndo = dir => {
    if (pop) { setPop(null); return; }
    if (aic) { setAic(null); return; }
    if (dir === 'undo' && (selOk || pasteAt)) { setSel(null); setPasteAt(null); setToast({ text: tr("Виділення знято"), ms: 1500 }); return; }
    const ok = dir === 'undo' ? swap(hist, redo) : swap(redo, hist);
    if (!ok) { setToast({ text: dir === 'undo' ? tr("Нема чого скасовувати") : tr("Нема чого повторювати"), ms: 1500 }); return; }
    setToast(t => {
      const n = t && t.kind === dir ? (t.n || 1) + 1 : 1;
      return { kind: dir, n, ms: 4000, hold: !!(t && t.hold), text: (dir === 'undo' ? tr("@undo:Скасовано") : tr("Повторено")) + (n > 1 ? ' (' + n + ')' : ''),
        act: dir === 'undo' ? { label: tr("Повторити"), run: () => gRef.current('redo') } : { label: tr("@undo:Скасувати"), run: () => gRef.current('undo') } };
    });
  };
  gRef.current = gUndo;
  const stopInertia = () => { if (inertia.current) { cancelAnimationFrame(inertia.current); inertia.current = 0; } };
  // Інерція пану пальцем: швидкість за останні 80 мс, згасання 0,95 на кадр; без інерції при «зменшенні руху»
  const startInertia = (g, tUp) => {
    const sm = g.smp; if (reduceMotion() || !sm || sm.length < 2) return;
    const a = sm[0], b = sm[sm.length - 1], dt = b[0] - a[0];
    if (dt <= 0 || tUp - b[0] > GESTURE.VEL_MS) return; // палець зупинився перед відривом
    let vx = (b[1] - a[1]) / dt, vy = (b[2] - a[2]) / dt;
    if (Math.hypot(vx, vy) < GESTURE.V_STOP) return;
    const el = boxRef.current; let last = performance.now();
    const step = now => {
      const ft = Math.min(48, now - last); last = now;
      el.scrollLeft -= vx * ft; el.scrollTop -= vy * ft;
      const k = Math.pow(GESTURE.DECAY, ft / 16.67); vx *= k; vy *= k;
      inertia.current = Math.hypot(vx, vy) < GESTURE.V_STOP ? 0 : requestAnimationFrame(step);
    };
    inertia.current = requestAnimationFrame(step);
  };
  // Зум тримає точку сторінки під пальцями: fx/fy — частка ширини/висоти сторінки, mx/my — де вона має бути на екрані.
  // Після кожної зміни zoom (layout effect) прокрутка докручується на різницю — працює і з полем, і з центруванням сторінки.
  const applyFocal = () => {
    const f = focal.current, el = boxRef.current, cv = cvRef.current; if (!f || !el || !cv) return;
    const r = cv.getBoundingClientRect(); if (!r.width) return;
    el.scrollLeft += r.left + f.fx * r.width - f.mx; el.scrollTop += r.top + f.fy * r.height - f.my;
  };
  useLayoutEffect(() => { applyFocal(); if (focal.current && focal.current.once) focal.current = null; }, [zoom]);
  // кінець щипка: чип масштабу гасне за 700 мс; повернення в межі (200 мс) і снап до режиму масштабу при |zoom − 1| < 5 %
  const endPinch = g => {
    clearTimeout(zchipT.current); zchipT.current = setTimeout(() => setZchip(false), 700);
    const z = g.z != null ? g.z : zoom;
    const to = z < zMin ? zMin : z > zMax ? zMax : Math.abs(z - 1) < GESTURE.ZOOM_SNAP ? 1 : null;
    if (to == null || to === z) { focal.current = null; return; }
    if (reduceMotion()) { focal.current = { ...focal.current, once: true }; setZoom(to); return; }
    const t0 = performance.now(), done = () => { focal.current = focal.current && { ...focal.current, once: true }; setZoom(to); };
    const safety = setTimeout(done, 260); // без кадрів (прихована вкладка) — одразу до межі
    const step = now => { const p = Math.min(1, (now - t0) / 200); if (p >= 1) { clearTimeout(safety); done(); return; } const e = 1 - Math.pow(1 - p, 3); setZoom(+(z + (to - z) * e).toFixed(3)); requestAnimationFrame(step); };
    requestAnimationFrame(step);
  };

  // ===== Прев'ю кінчика інструмента при hover Apple Pencil (і трекпада) — окремий шар, лише transform =====
  const hideHover = () => { const h = hov.current; clearTimeout(h.idle); if (h.raf) { cancelAnimationFrame(h.raf); h.raf = 0; } const el = hovRef.current; if (el) el.removeAttribute('data-on'); };
  const onHover = e => {
    if (tool === 'hand' || tinRef.current || gest.current || cur.current || touches.current.size) { hideHover(); return; }
    const cv = cvRef.current; if (!cv) return;
    const r = cv.getBoundingClientRect(); let x = e.clientX - r.left, y = e.clientY - r.top, snap = false;
    if (tool === 'shape' && ruler.on && r.width) { const k = r.width / page.w, sn = rulerSnap(ruler, x / k, y / k, 40 * ws0); if (sn) { x = sn.x * k; y = sn.y * k; snap = true; } }
    const h = hov.current; h.x = x; h.y = y; h.snap = snap;
    clearTimeout(h.idle); h.idle = setTimeout(hideHover, 1000); // pointerleave іноді не приходить, коли перо піднімають
    if (!h.raf) h.raf = requestAnimationFrame(() => { h.raf = 0; const el = hovRef.current; if (!el) return; el.setAttribute('data-on', h.snap ? 'snap' : '1'); el.style.transform = 'translate(' + h.x + 'px,' + h.y + 'px)'; });
  };

  // ===== Текст прямо на холсті (ipad-interactions 2) =====
  // Стиль поля з координат сторінки: базова лінія першого рядка = точка дотику, як у fillText на canvas
  const taStyle = (t, sc) => {
    const fs = t.s * ws0 * sc, P = TEXT_PAD + 1;
    return { left: (t.x * sc - P) + 'px', top: (t.y * sc - textBaseline(fs) - P) + 'px', width: (t.w * sc + 2 * P) + 'px', fontSize: fs + 'px', color: t.edit ? t.edit.c : color };
  };
  const autoSize = ta => { if (!ta) return; ta.style.height = 'auto'; const h = ta.scrollHeight + 2; ta.style.height = h + 'px'; setTaH(h); };
  // Дотик інструментом «Текст»: поза відкритим полем — лише зафіксувати; по наявному тексту — редагувати; інакше — нове поле.
  // focus() — синхронно в обробнику pointerup: лише так iOS відкриває екранну клавіатуру.
  const textTap = tp => {
    if (tp.open) { commitText(); return; }
    const ta = taRef.current; if (!ta) return;
    const sc = scNow, minW = 120 / sc, mg = 24 * ws0;
    const hit = [...page.strokes].reverse().find(s => { if (s.k !== 'text') return false; const b = strokeBox(s, ws0); return tp.x >= b[0] - 6 * ws0 && tp.x <= b[2] + 6 * ws0 && tp.y >= b[1] && tp.y <= b[3]; });
    let t;
    if (hit) {
      const b = strokeBox(hit, ws0);
      // старий текст без w: ширина не менша за найдовший рядок — перенос не змінить уже написане
      t = { x: hit.x, y: hit.y, s: hit.s || TEXT_S, w: hit.w > 0 ? hit.w : Math.max(b[2] - b[0] + 4 * ws0, page.w - mg - hit.x, minW), edit: hit };
    } else {
      let x = tp.x, w = page.w - mg - x;
      if (w < minW) { w = minW; x = Math.max(0, page.w - mg - w); } // біля правого краю поле відкривається вліво
      t = { x, y: tp.y, s: TEXT_S, w, edit: null };
    }
    Object.assign(ta.style, taStyle(t, sc));
    ta.value = hit ? hit.t : ''; ta.hidden = false; autoSize(ta);
    ta.focus({ preventScroll: true });
    tinRef.current = t; setTin(t); hideHover(); setPop(null);
  };
  // Зафіксувати текст: порожнє нове поле зникає мовчки; порожній наявний текст — видаляється (один крок історії, ⌘Z повертає).
  // Повертає документ із зафіксованим текстом (для close(), який зберігає одразу, не чекаючи рендера), або null.
  const commitText = () => {
    const t = tinRef.current, ta = taRef.current; if (!t) return null;
    tinRef.current = null; tdrag.current = null;
    const v = ta ? ta.value.replace(/^\s*\n|\s+$/g, '') : '';
    if (ta) { ta.hidden = true; ta.value = ''; if (document.activeElement === ta) ta.blur(); }
    setTin(null);
    const r1 = n => Math.round(n * 10) / 10;
    let strokes = null;
    if (t.edit) {
      if (!page.strokes.includes(t.edit)) return null;
      if (v === t.edit.t && !t.moved && !t.wMoved) return null; // без змін — без запису в історію
      strokes = v ? page.strokes.map(s => (s === t.edit ? { ...s, t: v, x: r1(t.x), y: r1(t.y), w: r1(t.w) } : s)) : page.strokes.filter(s => s !== t.edit);
    } else if (v) strokes = [...page.strokes, { k: 'text', c: color, x: r1(t.x), y: r1(t.y), t: v, s: t.s, w: r1(t.w) }];
    if (!strokes) return null;
    pushHist();
    setPage({ ...page, strokes });
    return { ...d, pages: d.pages.map((q, i) => (i === pi ? { ...page, strokes } : q)) };
  };
  const taKey = e => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // Esc — зафіксувати (не скасувати), ⌘Enter — зафіксувати, Tab — зафіксувати й лишитися на холсті
    if (e.key === 'Escape' || e.key === 'Tab' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); e.stopPropagation(); commitText(); const b = edRef.current && edRef.current.querySelector('.edtools .ib[aria-pressed="true"]'); if (b) b.focus({ preventScroll: true }); }
  };
  // ручки поля: перенесення (ліворуч угорі) і ширина переносу (праворуч); фокус не втрачаємо (preventDefault)
  const taDown = (e, mode) => {
    e.preventDefault(); e.stopPropagation(); const t = tinRef.current; if (!t) return;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (er) {}
    tdrag.current = { mode, cx: e.clientX, cy: e.clientY, t0: { ...t } };
  };
  const taMove = e => {
    const g = tdrag.current, t = tinRef.current; if (!g || !t) return;
    const dx = (e.clientX - g.cx) / scNow, dy = (e.clientY - g.cy) / scNow;
    const n = g.mode === 'mv' ? { ...t, x: Math.max(0, Math.min(page.w - 20 * ws0, g.t0.x + dx)), y: Math.max(t.s * ws0, Math.min(page.h, g.t0.y + dy)), moved: true }
      : { ...t, w: Math.max(120 / scNow, Math.min(page.w - t.x, g.t0.w + dx)), wMoved: true };
    tinRef.current = n; setTin(n);
  };
  const taUp = () => { if (!tdrag.current) return; tdrag.current = null; const ta = taRef.current; if (ta && tinRef.current && document.activeElement !== ta) ta.focus({ preventScroll: true }); };
  // поле росте за вмістом і після зміни ширини/масштабу
  useLayoutEffect(() => { if (tin) autoSize(taRef.current); }, [tin && tin.w, tin && tin.s, scNow]);
  // Екранна клавіатура: якщо низ поля під клавіатурою (visualViewport) — прокрутити холст на різницю. Масштаб не змінюємо.
  useEffect(() => {
    if (!tin) return; const vv = window.visualViewport; if (!vv) return;
    const f = () => {
      const ta = taRef.current, el = boxRef.current; if (!ta || !el || ta.hidden) return;
      const r = ta.getBoundingClientRect(), lim = vv.offsetTop + vv.height - 16;
      if (r.bottom > lim) el.scrollBy({ top: Math.min(r.bottom - lim, r.top - el.getBoundingClientRect().top - 8), behavior: reduceMotion() ? 'auto' : 'smooth' });
    };
    vv.addEventListener('resize', f); vv.addEventListener('scroll', f); const tm = setTimeout(f, 400);
    return () => { vv.removeEventListener('resize', f); vv.removeEventListener('scroll', f); clearTimeout(tm); };
  }, [!!tin]);

  const down = e => {
    stopInertia(); hideHover();
    if (e.pointerType === 'pen') { penUntil.current = Infinity; tg.current = null; }
    if (tool === 'hand') {
      // «Рука» (і тимчасова — пробіл): мишею / трекпадом сторінку тягнемо самі; пальцем — нативна прокрутка
      if (e.pointerType === 'mouse' && e.button === 0) { const el = boxRef.current; gest.current = { pan: true, mouse: true, active: true, m0: [e.clientX, e.clientY], sl: el.scrollLeft, st: el.scrollTop }; try { cvRef.current.setPointerCapture(e.pointerId); } catch (er) {} }
      return;
    }
    // дотик до стрічки (перемикання, 8) розпізнаємо на pointerup; другий палець, рух чи довге натискання скасовують
    if (!(e.pointerType === 'touch' && performance.now() < penUntil.current)) tapC.current = touches.current.size ? null : { id: e.pointerId, type: e.pointerType, cx: e.clientX, cy: e.clientY, t: e.timeStamp };
    // інший інструмент: дотик до холста знімає виділення (картинку щойно вставили — вона виділена за будь-якого інструмента)
    if (sel && tool !== 'lasso' && !touches.current.size) setSel(null);
    if (e.pointerType === 'pen' && lsGet('helper-penonly') == null) {
      // перший дотик стилусом: вмикаємо «лише стилус», палець далі гортає сторінку
      setPenOnly(true); lsSet('helper-penonly', '1'); setToast(tr("Стилус виявлено: пальцем тепер можна гортати й масштабувати. Змінити — у налаштуваннях інструмента."));
    }
    if (tool === 'text' && !touches.current.size) textPress.current = { id: e.pointerId, open: !!tinRef.current, moved: false, cx: e.clientX, cy: e.clientY, ...(([x, y]) => ({ x, y }))(pos(e)) };
    if (e.pointerType === 'touch') {
      // долоня під час письма пером і смуга системних жестів біля верхнього/нижнього краю — не жест
      if (performance.now() < penUntil.current || (!touches.current.size && (e.clientY < GESTURE.EDGE || e.clientY > window.innerHeight - GESTURE.EDGE))) { ignored.current.add(e.pointerId); textPress.current = null; return; }
      // палець малює вже довше за «молодий штрих» — другий палець ігноруємо, штрих триває (раніше лінія мовчки зникала)
      const cm = curMeta.current;
      if (cur.current && cm && cm.pid !== e.pointerId && touches.current.size === 1 && (cm.far || e.timeStamp - cm.t0 >= GESTURE.STROKE_YOUNG_MS)) {
        ignored.current.add(e.pointerId); if (tg.current) tg.current.moved = true; return;
      }
      let T = tg.current;
      if (!T) T = tg.current = { t0: e.timeStamp, maxN: 0, starts: new Map(), moved: false, late: false, xf: false, off: !!tinRef.current };
      if (e.timeStamp - T.t0 > GESTURE.LAND_WINDOW_MS) T.late = true; // палець «доклали» пізніше — це не тап
      T.starts.set(e.pointerId, [e.clientX, e.clientY]);
      touches.current.set(e.pointerId, [e.clientX, e.clientY]);
      T.maxN = Math.max(T.maxN, touches.current.size);
      const el = boxRef.current;
      if (touches.current.size >= 2) {
        // молодий штрих (< 150 мс і < 10 px) — початок жесту двома пальцями: відкидаємо без запису в історію
        tapC.current = null;
        if (cur.current) { cur.current = null; curMeta.current = null; clearTimeout(holdT.current); clearLasso(); pvClear(); rp(g2d(), page); }
        textPress.current = null;
        const [a, b] = [...touches.current.values()], prev = gest.current;
        gest.current = { d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, z0: zoom, m0: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], active: !!(prev && !prev.pan && prev.active) };
        if (gest.current.active) { gest.current.z = prev.z; gest.current.z0 = prev.z != null ? prev.z : zoom; gest.current.fx = prev.fx; }
        return;
      }
      if (penOnly) { gest.current = { pan: true, active: false, m0: [e.clientX, e.clientY], sl: el.scrollLeft, st: el.scrollTop, smp: [] }; return; }
    }
    if (tool === 'text') return; // поле — на pointerup (textTap)
    e.preventDefault(); try { cvRef.current.setPointerCapture(e.pointerId); } catch (er) {}
    curMeta.current = e.pointerType === 'touch' ? { pid: e.pointerId, t0: e.timeStamp, x: e.clientX, y: e.clientY, far: false } : null;
    let [x, y] = pos(e);
    if (tool === 'lasso') {
      // нова петля: попереднє виділення знімається; довге натискання на місці (0,55 с) — «Вставити», якщо буфер не порожній
      setSel(null); setPasteAt(null);
      const st = { lasso: [x, y], rect: lmode === 'rect' }; cur.current = st; if (lassoRef.current) lassoRef.current.setAttribute('points', x + ',' + y);
      clearTimeout(holdT.current);
      if (CLIP) holdT.current = setTimeout(() => { if (cur.current === st && pathLen(st.lasso) < 12 * ws0) { cur.current = null; clearLasso(); setPasteAt({ x, y }); } }, 550);
      return;
    }
    if (tool === 'eraser') { cur.current = { erase: true }; eraseAt(x, y); return; }
    if (tool === 'tape') { cur.current = { tape: [x, y, x, y] }; return; }
    const ws = page.w / 1200, snap = ruler.on ? rulerSnap(ruler, x, y, 40 * ws) : null;
    if (snap) { x = snap.x; y = snap.y; }
    if (tool === 'shape') { cur.current = { k: shape, c: color, w: wd, p: [x, y, x, y], lock: !!snap && (shape === 'line' || shape === 'arrow') }; return; }
    let st;
    if (tool === 'hl') {
      // новий виділювач: n 'marker' (старі версії малюють його як раніше) + u: шар під чорнилом
      st = { n: 'marker', u: 1, c: color, w: wd, a: op < 1 ? op : 0.4, p: [x, y] };
      if (tc.straight) st.straight = true;
    } else {
      st = { n: nib, c: color, w: wd, p: [x, y], seed: Math.floor(Math.random() * 1e6) };
      if (tool === 'pencil') { st.v = 2; if (op < 1) st.a = op; }
      const pm = PRESSURE_NIBS[nib], isPen = e.pointerType === 'pen';
      if (pm) { const p0 = isPen && pressure ? pressureOf(e) : (pm === 'strong' ? 0.6 : null); if (p0 != null) st.pr = [p0]; }
    }
    if (snap) st.lock = true;
    // стабілізатор (повзунок «Згладжування», 0–100 %): запізнення до 60 мс; lv — службові поля живого штриха, у документ не йдуть
    const smv = tc.sm != null ? tc.sm : SM_DEF;
    st.lv = { sx: x, sy: y, rx: x, ry: y, t: e.timeStamp, tau: smv * 0.6 };
    cur.current = st;
  };
  const move = e => {
    // перо або миша без натиску — hover: лише прев'ю кінчика
    if ((e.pointerType === 'pen' || e.pointerType === 'mouse') && e.buttons === 0) { onHover(e); return; }
    if (e.pointerType === 'touch' && ignored.current.has(e.pointerId)) return;
    const tq = tapC.current; if (tq && tq.id === e.pointerId && Math.hypot(e.clientX - tq.cx, e.clientY - tq.cy) > GESTURE.TAP_SLOP) tapC.current = null;
    const T = tg.current;
    if (e.pointerType === 'touch' && T && !T.moved) { const s0 = T.starts.get(e.pointerId); if (s0 && Math.hypot(e.clientX - s0[0], e.clientY - s0[1]) > GESTURE.TAP_SLOP) T.moved = true; }
    const cm = curMeta.current; if (cm && cm.pid === e.pointerId && !cm.far && Math.hypot(e.clientX - cm.x, e.clientY - cm.y) >= GESTURE.STROKE_YOUNG_PX) cm.far = true;
    const tp = textPress.current; if (tp && tp.id === e.pointerId && !tp.moved && Math.hypot(e.clientX - tp.cx, e.clientY - tp.cy) > GESTURE.TAP_SLOP) tp.moved = true;
    const g = gest.current;
    if (g && (g.mouse ? e.pointerType === 'mouse' : e.pointerType === 'touch' && touches.current.has(e.pointerId))) {
      if (!g.mouse) touches.current.set(e.pointerId, [e.clientX, e.clientY]);
      const el = boxRef.current;
      if (g.pan) {
        // пан одним пальцем — після порогу 10 px (тап не зсуває сторінку); відлік — від точки, де поріг пройдено
        if (!g.active) { if (Math.hypot(e.clientX - g.m0[0], e.clientY - g.m0[1]) < GESTURE.PAN_START) return; g.active = true; g.m0 = [e.clientX, e.clientY]; g.sl = el.scrollLeft; g.st = el.scrollTop; if (T) T.xf = true; }
        el.scrollLeft = g.sl - (e.clientX - g.m0[0]); el.scrollTop = g.st - (e.clientY - g.m0[1]);
        if (g.smp) { g.smp.push([e.timeStamp, e.clientX, e.clientY]); while (g.smp.length > 2 && e.timeStamp - g.smp[0][0] > GESTURE.VEL_MS) g.smp.shift(); }
      } else if (touches.current.size >= 2) {
        const [a, b] = [...touches.current.values()], dd = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        if (!g.active) {
          // мертва зона: зміна відстані між пальцями до max(8 px, 4 %) (і пальці не зрушили) — масштаб не чіпаємо.
          // Не «8 px або 4 %»: при пальцях за 100 px 5 px — уже 5 %, і тап із легким розходженням пальців давав би мікрозум
          const dz = Math.abs(dd - g.d0);
          if (dz <= Math.max(GESTURE.PINCH_PX, GESTURE.PINCH_PCT * g.d0) && !(T && T.moved)) return;
          g.active = true; if (T) T.xf = true; g.d0 = dd; g.z0 = zoom;
          const r = cvRef.current.getBoundingClientRect();
          g.fx = r.width ? [(mid[0] - r.left) / r.width, (mid[1] - r.top) / r.height] : [0, 0];
          clearTimeout(zchipT.current); setZchip(true);
        }
        let z = g.z0 * dd / g.d0;
        if (z < zMin) z = zMin - (zMin - z) * GESTURE.RUBBER; else if (z > zMax) z = zMax + (z - zMax) * GESTURE.RUBBER;
        z = +z.toFixed(3); g.z = z;
        focal.current = { fx: g.fx[0], fy: g.fx[1], mx: mid[0], my: mid[1] };
        if (z !== zoom) setZoom(z);
        applyFocal();
      }
      return;
    }
    if (e.pointerType === 'touch' && touches.current.has(e.pointerId)) touches.current.set(e.pointerId, [e.clientX, e.clientY]);
    const s = cur.current; if (!s) return;
    const [x, y] = pos(e);
    if (s.erase) { eraseAt(x, y); return; }
    if (s.tape) {
      s.tape[2] = x; s.tape[3] = y;
      if (!s.raf) s.raf = requestAnimationFrame(() => { s.raf = 0; if (cur.current !== s) return; const tt = tapeFrom(s.tape); rp(g2d(), tt ? { ...page, items: [...its, tt] } : page); });
      return;
    }
    if (s.lasso) {
      const q = s.lasso;
      // прямокутне ласо: петля — прямокутник від точки дотику до пера
      if (s.rect) { s.lasso = [q[0], q[1], x, y]; if (lassoRef.current) lassoRef.current.setAttribute('points', rectPoly(s.lasso).join(' ') + ' ' + q[0] + ',' + q[1]); return; }
      if (Math.hypot(x - q[q.length - 2], y - q[q.length - 1]) < 3) return;
      q.push(x, y); if (lassoRef.current) lassoRef.current.setAttribute('points', q.join(' '));
      return;
    }
    const g2 = g2d(), ws = page.w / 1200, img = imgRef.current;
    if (s.k) { let ex = x, ey = y; if (s.lock) { const q = rulerProject(ruler, x, y); ex = q.x; ey = q.y; } s.p[2] = ex; s.p[3] = ey; liveFrame(s); return; }
    if (s.straight) { let ex = x, ey = y; if (s.lock) { const q = rulerProject(ruler, x, y); ex = q.x; ey = q.y; } s.p = [s.p[0], s.p[1], ex, ey]; liveFrame(s); return; }
    // усі проміжні точки руху — і для пальця й миші (раніше лише для пера: лінія пальцем виходила кутастою)
    const ce = e.getCoalescedEvents ? e.getCoalescedEvents() : null, evs = ce && ce.length ? ce : [e];
    const full = liveNeedsFull(s), lv = s.lv;
    let added = false;
    for (const ev of evs) {
      let [px, py] = pos(ev);
      if (lv) { lv.rx = px; lv.ry = py; }
      if (s.lock) { const q = rulerProject(ruler, px, py); px = q.x; py = q.y; }
      else if (lv && lv.tau) {
        // стабілізатор: точка підтягується до пера з запізненням tau мс (незалежно від частоти подій 60/120/240 Гц)
        const k = 1 - Math.exp(-Math.max(1, ev.timeStamp - lv.t) / lv.tau);
        lv.sx += (px - lv.sx) * k; lv.sy += (py - lv.sy) * k; px = lv.sx; py = lv.sy;
      }
      if (lv) lv.t = ev.timeStamp;
      const qq = s.p, lx = qq[qq.length - 2], ly = qq[qq.length - 1], dist = Math.hypot(px - lx, py - ly);
      if (dist < 2) continue;
      qq.push(px, py); added = true;
      if (s.pr) s.pr.push(ev.pointerType === 'pen' && pressure ? pressureOf(ev) : synthPressure(s.pr[s.pr.length - 1], dist, s.lt != null ? ev.timeStamp - s.lt : 8));
      s.lt = ev.timeStamp;
      // олівець із прозорістю малюється крапками з власною альфою — частинами виходить те саме, що й цілим
      if (!full) { g2.save(); g2.globalAlpha = s.a || 1; g2.lineCap = 'round'; g2.lineJoin = 'round'; drawSeg(g2, s, ws, qq.length / 2 - 1, true); g2.restore(); }
    }
    if (full) { if (added) liveFrame(s); }
    else livePreview(s, e);
    // виділювач: затримали перо в кінці лінії на 0,5 с — лінія вирівнюється
    if (added && s.u) {
      clearTimeout(holdT.current);
      holdT.current = setTimeout(() => { if (cur.current !== s || s.straight || s.p.length < 6) return; straighten(s); liveFull(s); }, 500);
    }
  };
  // звільняємо пам'ять полотен одразу при закритті редактора (iOS Safari віддає її неохоче)
  useEffect(() => () => { const c = liveC.current.c; if (c) for (const x of [c.b, c.l]) { x.width = 0; x.height = 0; } liveC.current = {}; const p = pvRef.current; if (p) { p.width = 0; p.height = 0; } freeOff(); }, []);
  // ===== Живий штрих без фризів =====
  // Виділювач (лежить під чорнилом) і напівпрозорі пера не можна домальовувати шматками — потрібна повна перемальовка.
  // Решту сторінки малюємо ОДИН раз у два кеш-полотна (під штрихом і над ним), далі за кадр: 2 drawImage + сам штрих.
  const liveNeedsFull = s => isHl(s) || (s.a < 1 && s.n !== 'pencil');
  const liveFull = s => {
    const cv = cvRef.current; if (!cv) return;
    // два кеш-полотна живуть увесь час роботи редактора й перевикористовуються: нові на кожен штрих
    // впиралися б у ліміт пам'яті полотен iOS Safari (кожне — до ~64 МБ)
    const lc = liveC.current, c = lc.c || (lc.c = { b: document.createElement('canvas'), l: document.createElement('canvas') });
    if (!s.lv) s.lv = {};
    if (!s.lv.ok || c.b.width !== cv.width || c.b.height !== cv.height) {
      const cut = s.u ? 1 : 0;
      for (const [x, part] of [[c.b, 'base'], [c.l, 'lay']]) {
        if (x.width !== cv.width || x.height !== cv.height) { x.width = cv.width; x.height = cv.height; }
        const g = x.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, x.width, x.height);
        g.setTransform(kRef.current.x, 0, 0, kRef.current.y, 0, 0); rp(g, page, null, { part, cut });
      }
      s.lv.ok = true;
    }
    const g = g2d();
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(c.b, 0, 0); g.restore();
    drawStroke(g, s, page.w / 1200);
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(c.l, 0, 0); g.restore();
  };
  // не частіше за кадр екрана: перо на iPad шле до 240 подій/с
  const liveFrame = s => { if (!s.raf) s.raf = requestAnimationFrame(() => { s.raf = 0; if (cur.current === s) liveFull(s); }); };
  // Окремий прозорий шар над аркушем: «хвіст» штриха до самого пера (основне полотно домальовує лише до середини
  // останнього відрізка) і передбачені точки, де браузер їх дає. Шар стирається на кожен рух і після штриха.
  const pvClear = () => { const c = pvRef.current; if (c && c.dirty) { const g = c.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, c.width, c.height); c.dirty = false; } };
  const livePreview = (s, e) => {
    pvClear();
    const c = pvRef.current, q = s.p, n = q.length / 2, nib = s.n || 'ball';
    if (!c || n < 2 || nib === 'pencil' || nib === 'calli' || nib === 'chisel') return;
    const g = c.getContext('2d'), ws = page.w / 1200;
    g.setTransform(kRef.current.x, 0, 0, kRef.current.y, 0, 0);
    g.strokeStyle = s.c; g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = widthAt(s, n - 1, 1e9, ws);
    const x0 = q[q.length - 4], y0 = q[q.length - 3], x1 = q[q.length - 2], y1 = q[q.length - 1];
    g.beginPath(); g.moveTo((x0 + x1) / 2, (y0 + y1) / 2); g.lineTo(x1, y1);
    // передбачення — лише без сильного стабілізатора й лінійки; точки зсуваємо на відставання стабілізатора,
    // інакше від згладженого кінця до сирого пера видно прямий «шип»
    const lv = s.lv, pe = !s.lock && !(lv && lv.tau > 20) && e.getPredictedEvents ? e.getPredictedEvents() : null;
    const ox = lv && lv.tau ? lv.sx - lv.rx : 0, oy = lv && lv.tau ? lv.sy - lv.ry : 0;
    if (pe) for (const ev of pe) { const [px, py] = pos(ev); g.lineTo(px + ox, py + oy); }
    g.stroke(); c.dirty = true;
  };
  const up = e => {
    const cancel = !!e && e.type === 'pointercancel';
    if (e && e.pointerType === 'pen') penUntil.current = performance.now() + GESTURE.PEN_GUARD_MS;
    if (e && e.pointerType === 'touch' && ignored.current.delete(e.pointerId)) return;
    if (e && e.pointerType === 'mouse' && gest.current && gest.current.mouse) { gest.current = null; return; }
    if (e && e.pointerType === 'touch') {
      touches.current.delete(e.pointerId);
      if (touches.current.size === 0) {
        const g = gest.current, T = tg.current; gest.current = null; tg.current = null;
        if (g && g.active) { if (g.pan) { if (!cancel) startInertia(g, e.timeStamp); } else endPinch(g); }
        // тап двома пальцями — Скасувати, трьома — Повторити: без руху, усі пальці за 150 мс, усе — за 300 мс, без пану/зуму.
        // pointercancel (системний жест, дзвінок, Split View) — нічого не виконуємо: хибне скасування гірше за пропущене
        if (T && !cancel && T.maxN >= 2 && T.maxN <= 3 && !T.moved && !T.late && !T.xf && !T.off && e.timeStamp - T.t0 <= GESTURE.TAP_MAX_MS && tapUndoOn()) {
          textPress.current = null; gUndo(T.maxN === 2 ? 'undo' : 'redo');
        }
      } else if (gest.current && !gest.current.pan && touches.current.size < 2) { const g = gest.current; gest.current = null; if (g.active) endPinch(g); }
    }
    clearTimeout(holdT.current);
    // дотик до стрічки: палець — за будь-якого інструмента (крім Ласо, Тексту, Руки), Pencil / миша — лише зі «Стрічкою»
    const tc0 = tapC.current; tapC.current = null;
    if (tc0 && e && !cancel && tc0.id === e.pointerId && e.timeStamp - tc0.t < 400 && tool !== 'lasso' && tool !== 'text' && (tc0.type === 'touch' || tool === 'tape')) {
      const [x, y] = pos(e), hit = itemAt(page, x, y, 'tape', 14 / scNow);
      if (hit) {
        const s0 = cur.current; cur.current = null; curMeta.current = null;
        if (s0 && s0.erase && s0.snap) setD(o => ({ ...o, pages: s0.snap })); // гумка вже стерла під пальцем — повертаємо
        togTape(hit.id); rp(g2d(), page); return;
      }
    }
    const tp = textPress.current;
    if (tp && e && tp.id === e.pointerId) { textPress.current = null; if (!cancel && !tp.moved) textTap(tp); }
    pvClear();
    const s = cur.current; cur.current = null; curMeta.current = null; if (!s) return;
    if (s.lasso) { clearLasso(); if (!cancel) finishLasso(s.lasso, s.rect); return; }
    if (s.erase) { if (s.snap) pushHist(s.snap); return; }
    if (s.tape) {
      if (s.raf) cancelAnimationFrame(s.raf);
      const tt = cancel ? null : tapeFrom(s.tape);
      if (!tt) { rp(g2d(), page); return; }
      tt.id = newItemId(); setItems([...its, tt], tr("Стрічку додано")); setLastIT('tape'); return;
    }
    if (s.raf) cancelAnimationFrame(s.raf);
    if (s.k && Math.hypot(s.p[2] - s.p[0], s.p[3] - s.p[1]) < 4) { rp(g2d(), page); return; }
    // стабілізатор відстає від пера — штрих закінчується там, де перо відірвали
    const lv0 = s.lv;
    if (lv0 && lv0.tau && !s.lock && !s.k && !s.straight && !cancel) {
      const q = s.p;
      // догоняємо перо кількома точками: згладжування кривою заокруглює стик, а не лишає злам однією довгою хордою
      const lx = q[q.length - 2], ly = q[q.length - 1];
      if (Math.hypot(lv0.rx - lx, lv0.ry - ly) >= 1) {
        for (const t of [0.45, 0.75, 0.92, 1]) { q.push(lx + (lv0.rx - lx) * t, ly + (lv0.ry - ly) * t); if (s.pr) s.pr.push(s.pr[s.pr.length - 1]); }
      }
    }
    // виділювач: майже пряму лінію вирівнюємо автоматично
    if (s.u && !s.straight && nearlyStraight(s.p, page.w / 1200)) straighten(s);
    const { lock, lt, straight, lv, raf, ...clean } = s;
    commit(clean);
  };
  // повертає true, якщо крок виконано (для тосту «Нема чого скасовувати»); сторінки — з dRef, бо swap викликає й кнопка тосту зі старого рендера
  // Крок відновлює весь масив сторінок (штрихи, об'єкти, склад і порядок сторінок) і переходить на сторінку, де була дія.
  const swap = (from, to) => {
    const h = from.current.pop(); if (!h) return false;
    to.current.push({ pi: h.pa, pages: dRef.current.pages, pa: h.pi });
    const k = Math.max(0, Math.min(h.pages.length - 1, h.pi));
    setD(o => ({ ...o, pages: h.pages })); setSel(null);
    if (k !== piRef.current) { setPi(k); say(tr("Сторінка") + ' ' + (k + 1) + ' ' + tr("з") + ' ' + h.pages.length); }
    return true;
  };
  const goPage = n => { commitText(); const k = Math.max(0, Math.min(d.pages.length - 1, n)); setPi(k); if (boxRef.current) boxRef.current.scrollTop = 0; say(tr("Сторінка") + ' ' + (k + 1) + ' ' + tr("з") + ' ' + d.pages.length); };
  const placeRuler = () => {
    const el = boxRef.current, sc = (fit.w * zoom) / page.w;
    return { on: true, x: (el.scrollLeft + el.clientWidth * 0.12) / sc, y: (el.scrollTop + el.clientHeight * 0.4) / sc, a: 0, len: Math.min(page.w * 0.85, (el.clientWidth * 0.76) / sc) };
  };
  const toggleRuler = () => setRuler(r => (r.on ? { ...r, on: false } : placeRuler()));
  // повторний дотик до активного інструмента — його налаштування
  const pickTool = k => {
    if (k === 'image') { openPop('image'); return; } // «Зображення» — разова дія (меню), інструмент не змінюється
    if (k === tool && k !== 'hand') { openPop('style'); return; }
    selectTool(k);
  };
  // зміна інструмента: спершу зафіксувати текст на холсті
  const selectTool = k => { if (k === 'image') { setPop('image'); return; } commitText(); spaceTool.current = null; setTool(k); setPop(null); if (k !== 'lasso') setSel(null); if (IT.includes(k)) setLastIT(k); };
  // «Ручка ↔ Гумка» (клавіша X і кнопка; заміна подвійного дотику Apple Pencil, якого у вебі немає)
  const swapPE = () => {
    if (tool === 'eraser') { selectTool(TOOLCFG[prevDraw.current] && prevDraw.current !== 'text' ? prevDraw.current : 'pen'); return 'pen'; }
    prevDraw.current = TOOLCFG[tool] && tool !== 'text' ? tool : lastT !== 'text' ? lastT : 'pen'; selectTool('eraser'); return 'eraser';
  };
  const rulerDown = (e, mode) => { e.stopPropagation(); e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); const [x, y] = pos(e); rdrag.current = { mode, x0: x, y0: y, r0: { ...ruler } }; };
  const rulerMove = e => {
    const d0 = rdrag.current; if (!d0) return;
    const [x, y] = pos(e);
    if (d0.mode === 'move') setRuler({ ...d0.r0, x: d0.r0.x + (x - d0.x0), y: d0.r0.y + (y - d0.y0) });
    else setRuler({ ...d0.r0, a: Math.atan2(y - d0.r0.y, x - d0.r0.x), len: Math.max(160, Math.hypot(x - d0.r0.x, y - d0.r0.y)) });
  };
  // Поповер прив'язаний до кнопки, що його відкрила (а не по центру екрана): під кнопкою, по її центру,
  // але не ближче 10px до країв редактора. Кнопку беремо з останнього pointerdown на панелі
  // (iOS не фокусує кнопки при дотику), для клавіатури — з фокуса.
  function placePop(k) {
    const bar = barRef.current, host = bar && bar.parentElement; if (!host) return;
    const cr = host.getBoundingClientRect(), src = popSrc.current && popSrc.current.isConnected ? popSrc.current : bar;
    // права межа — край редактора або лівий край панелі Помічника поверх (768–1023), D2
    const lim = Math.min(cr.right, aiEdge()) - cr.left;
    const br = src.getBoundingClientRect(), w = Math.max(200, Math.min(k === 'zoom' ? 260 : k === 'style' ? 400 : 320, lim - 20));
    // кнопка плаваючої панелі: поповер відкривається в бік холста від краю закріплення (editor-v2-spec 4.3)
    // кнопка панелі сторінок (≥560): меню сторінки відкривається праворуч від неї, над холстом
    const fe = src.closest && src.closest('.ftb') ? tb.edge : src.closest && src.closest('.pp') && !phone ? 'left' : 'top';
    if (fe === 'left' || fe === 'right') {
      const left = fe === 'left' ? br.right - cr.left + 8 : br.left - cr.left - w - 8;
      const top = Math.max(10, Math.min(cr.height - 320, br.top - cr.top - 8));
      setPopPos({ top: Math.round(top), left: Math.round(Math.max(10, Math.min(lim - w - 10, left))), width: Math.round(w) }); return;
    }
    const left = Math.max(10, Math.min(lim - w - 10, br.left + br.width / 2 - cr.left - w / 2));
    if (fe === 'bottom') { setPopPos({ bottom: Math.round(cr.bottom - br.top + 8), left: Math.round(left), width: Math.round(w) }); return; }
    setPopPos({ top: Math.round(br.bottom - cr.top + 8), left: Math.round(left), width: Math.round(w) });
  }
  function openPop(k) {
    if (pop === k) { setPop(null); return; }
    const a = document.activeElement, dn = downBtn.current;
    popSrc.current = dn && Date.now() - dn.t < 1500 ? dn.el : a && ((barRef.current && barRef.current.contains(a)) || (ftbRef.current && ftbRef.current.contains(a)) || (ppRef.current && ppRef.current.contains(a)) || (edRef.current && a.closest && a.closest(".selmenu"))) ? a : null;
    downBtn.current = null; placePop(k); setPop(k);
  }
  const popWas = useRef(null);
  useEffect(() => {
    if (pop) {
      if (popWas.current !== pop) {
        const t = setTimeout(() => { const el = edRef.current && edRef.current.querySelector('.pop'); if (!el || el.contains(document.activeElement)) return;
          const f = [...el.querySelectorAll('button:not([disabled]), input, select, [tabindex]:not([tabindex="-1"])')].find(x => x.offsetParent !== null); if (f) f.focus({ preventScroll: true }); }, 0);
        popWas.current = pop; return () => clearTimeout(t);
      }
    } else if (popWas.current) {
      popWas.current = null;
      const a = document.activeElement, s = popSrc.current;
      if ((!a || a === document.body || !document.contains(a)) && s && s.isConnected) s.focus({ preventScroll: true });
    }
  }, [pop]);
  // Клавіатура в поповері: Tab / Shift+Tab по колу всередині (M2: підкладка й так блокує вказівник, aria-modal);
  // у [role=menu] — ↑↓ по колу, Home / End (M1, модель меню ARIA APG; пункти лишаються й Tab-зупинками)
  const popKey = e => {
    const box = e.currentTarget;
    if (e.key === 'Tab') {
      const f = [...box.querySelectorAll('button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])')].filter(x => x.getClientRects().length);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && (i === f.length - 1 || i < 0)) { e.preventDefault(); f[0].focus(); }
      return;
    }
    const m = e.target.closest && e.target.closest('[role="menu"]');
    if (!m || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const it = [...m.querySelectorAll('[role^="menuitem"]')].filter(x => !x.disabled), i = it.indexOf(e.target); if (!it.length) return;
    e.preventDefault();
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? it.length - 1 : e.key === 'ArrowDown' ? (i + 1) % it.length : (i - 1 + it.length) % it.length;
    it[j].focus();
  };
  const notePopSrc = e => { const b = e.target.closest ? e.target.closest('button') : null; downBtn.current = b ? { el: b, t: Date.now() } : null; };
  useEffect(() => {
    if (!pop) return;
    // resize вікна і зміна ширини редактора (панель Помічника, поворот): кнопка-джерело могла переміститися
    const r = () => placePop(pop); window.addEventListener('resize', r);
    const ro = barRef.current ? new ResizeObserver(r) : null; if (ro) ro.observe(barRef.current);
    // панель Помічника поверх відкрилась або закрилась (клас ai-ov на <html>) — межа поповера змінилась
    const mo = new MutationObserver(r); mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => { window.removeEventListener('resize', r); if (ro) ro.disconnect(); mo.disconnect(); };
  }, [pop]);
  // ===== Операції зі сторінками (editor-v2-spec 6): кожна — один крок спільної історії документа =====
  const blankLike = (p, tpl) => ({ w: p.w, h: p.h, tpl: tpl || (p.img ? 'blank' : p.tpl || 'blank'), strokes: [] });
  const cloneP = p => ({ ...p, strokes: p.strokes.map(s => ({ ...s })), ...(p.items ? { items: p.items.map(it => ({ ...it, id: newItemId() })) } : null) });
  // fn(сторінки до дії) → нові сторінки; pa — поточна сторінка після дії; p0 — куди повернутися при «Скасувати»
  const pgApply = (fn, pa, p0) => {
    const nd = commitText(), before = (nd || dRef.current).pages;
    const after = fn(before); if (!after) return null;
    const e = pushHist(before, p0, pa);
    setD(o => ({ ...o, pages: after })); setSel(null);
    if (pa !== piRef.current) { setPi(pa); if (boxRef.current) boxRef.current.scrollTop = 0; }
    return e;
  };
  const nOf = (k, n) => (k + 1) + ' ' + tr("з") + ' ' + n;
  const insPage = (i, after, tpl) => {
    const n = dRef.current.pages.length + 1, at = after ? i + 1 : i;
    pgApply(ps => [...ps.slice(0, at), blankLike(ps[i], tpl), ...ps.slice(at)], at);
    say(tr("Додано сторінку") + ' ' + nOf(at, n));
  };
  const addPage = () => insPage(piRef.current, true);
  const dupPage = i => { const n = dRef.current.pages.length + 1; pgApply(ps => [...ps.slice(0, i + 1), cloneP(ps[i]), ...ps.slice(i + 1)], i + 1); say(tr("Сторінку дубльовано") + ': ' + nOf(i + 1, n)); };
  const movePage = (from, to) => {
    const n = dRef.current.pages.length; to = Math.max(0, Math.min(n - 1, to)); if (to === from) return;
    pgApply(ps => { const a = [...ps]; const [x] = a.splice(from, 1); a.splice(to, 0, x); return a; }, to, from);
    say(tr("Сторінку перенесено") + ': ' + nOf(to, n));
  };
  const setTpl = (i, k, all) => {
    const ps0 = dRef.current.pages; if (!ps0.some((p, j) => (all || j === i) && !p.img && (p.tpl || 'blank') !== k)) return;
    pgApply(ps => ps.map((p, j) => ((all || j === i) && !p.img ? { ...p, tpl: k } : p)), piRef.current);
    say(tr("Шаблон сторінки") + ': ' + tr(TPLN[k]) + (all ? ', ' + tr("усі сторінки") : ''));
  };
  // Видалення без підтвердження: тост «Повернути» 8 с (6). Якщо після нього вже були інші дії — повертаємо лише цю сторінку.
  const delPage = (i = piRef.current) => {
    const ps0 = dRef.current.pages, n = ps0.length; if (n < 2) return;
    const cur0 = piRef.current, gone = ps0[i], pa = i < cur0 ? cur0 - 1 : i === cur0 ? Math.max(0, i - 1) : cur0;
    const e = pgApply(ps => ps.filter((_, j) => j !== i), pa, i); if (!e) return;
    setToast({ text: tr("Сторінку") + ' ' + (i + 1) + ' ' + tr("видалено"), ms: 8000, act: { label: tr("Повернути"), run: () => {
      const h = hist.current;
      if (h[h.length - 1] === e) swap(hist, redo);
      else if (!dRef.current.pages.includes(gone)) { const at = Math.min(i, dRef.current.pages.length); pgApply(ps => [...ps.slice(0, at), gone, ...ps.slice(at)], at); }
      setToast({ text: tr("Сторінку повернуто"), ms: 2000 });
    } } });
    say(tr("Сторінку") + ' ' + (i + 1) + ' ' + tr("видалено"));
  };
  // Панель сторінок: меню «⋯» сторінки pgT, перенесення утриманням 350 мс (лінія вставки, автопрокрутка біля краю)
  const [pgT, setPgT] = useState(0);
  const [tplAll, setTplAll] = useState(false);
  const [mvTo, setMvTo] = useState(1);
  const ppRef = useRef(null), pgDrag = useRef(null), pgClickOff = useRef(0);
  const [pgDragV, setPgDragV] = useState(null); // { from, to } — to: місце вставки 0..n
  const openPgMenu = i => { setPgT(i); openPop('pgmenu'); };
  const dropAt = (x, y) => {
    const cells = ppRef.current ? [...ppRef.current.querySelectorAll('.pth')] : []; if (!cells.length) return 0;
    let best = 0, bd = Infinity;
    cells.forEach((c, i) => { const r = c.getBoundingClientRect(), dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0, dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0, dd = dx * dx + dy * dy * 4; if (dd < bd) { bd = dd; best = i; } });
    const r = cells[best].getBoundingClientRect();
    return best + (x > r.left + r.width / 2 ? 1 : 0);
  };
  const pgAuto = g => {
    const step = () => {
      if (pgDrag.current !== g || !g.on) return;
      const el = ppRef.current && ppRef.current.querySelector('.pp-grid');
      if (el && g.cy != null) { const r = el.getBoundingClientRect(), E = 56; const v = g.cy < r.top + E ? -10 : g.cy > r.bottom - E ? 10 : 0; if (v) { el.scrollTop += v; const to = dropAt(g.cx, g.cy); if (to !== g.to) { g.to = to; setPgDragV({ from: g.i, to }); } } }
      g.raf = requestAnimationFrame(step);
    };
    g.raf = requestAnimationFrame(step);
  };
  const pgDown = (e, i) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const g = { id: e.pointerId, i, x0: e.clientX, y0: e.clientY, cx: e.clientX, cy: e.clientY, on: false, to: i, el: e.currentTarget };
    g.t = setTimeout(() => {
      if (pgDrag.current !== g) return;
      g.on = true; try { g.el.setPointerCapture(g.id); } catch (er) {}
      if (navigator.vibrate) try { navigator.vibrate(8); } catch (er) {}
      setPgDragV({ from: i, to: i }); pgAuto(g);
    }, 350);
    pgDrag.current = g;
  };
  const pgMove = e => {
    const g = pgDrag.current; if (!g || e.pointerId !== g.id) return;
    if (!g.on) { if (Math.hypot(e.clientX - g.x0, e.clientY - g.y0) > 10) { clearTimeout(g.t); pgDrag.current = null; } return; }
    e.preventDefault(); g.cx = e.clientX; g.cy = e.clientY;
    const to = dropAt(e.clientX, e.clientY); if (to !== g.to) { g.to = to; setPgDragV({ from: g.i, to }); }
  };
  const pgUp = e => {
    const g = pgDrag.current; if (!g || e.pointerId !== g.id) return;
    pgDrag.current = null; clearTimeout(g.t); if (g.raf) cancelAnimationFrame(g.raf);
    if (!g.on) return;
    pgClickOff.current = Date.now(); setPgDragV(null);
    if (e.type === 'pointerup') movePage(g.i, g.to > g.i ? g.to - 1 : g.to);
  };
  // під час перетягування мініатюри iOS не повинен прокручувати панель пальцем (нативний непасивний touchmove)
  useEffect(() => {
    const el = ppRef.current; if (!el) return;
    const f = e => { if (pgDrag.current && pgDrag.current.on) e.preventDefault(); };
    el.addEventListener('touchmove', f, { passive: false }); return () => el.removeEventListener('touchmove', f, { passive: false });
  }, [thVis, tmode]);

  // ===== Об'єкти на сторінці: картинки (7) і стрічки (8). Виділяються спільним ласо (sel.ids) =====
  const fGal = useRef(null), fCam = useRef(null), fAny = useRef(null), replId = useRef(null), pasteT = useRef(null);
  const [lastIT, setLastIT] = useState('image');
  const updPage = (k, fn) => setD(o => ({ ...o, pages: o.pages.map((q, i) => (i === k ? fn(q) : q)) }));
  // центр видимої частини сторінки (координати сторінки)
  const visCenter = () => {
    const el = boxRef.current, cv = cvRef.current; if (!el || !cv) return { x: page.w / 2, y: page.h / 2 };
    const b = el.getBoundingClientRect(), r = cv.getBoundingClientRect(), k = page.w / r.width;
    const x0 = Math.max(b.left, r.left), x1 = Math.min(b.right, r.right), y0 = Math.max(b.top, r.top), y1 = Math.min(b.bottom, r.bottom);
    if (x1 <= x0 || y1 <= y0) return { x: page.w / 2, y: page.h / 2 };
    return { x: ((x0 + x1) / 2 - r.left) * k, y: ((y0 + y1) / 2 - r.top) * k };
  };
  const IMG_MAX_BYTES = 25 * 1024 * 1024;
  // Стиснення: довша сторона ≤ 2000 px; JPEG 0,85, PNG — лише якщо є прозорість (перевірка на зменшеній копії)
  const prepItemImage = async blob => {
    if (!blob || blob.size > IMG_MAX_BYTES) { const er = new Error('size'); er.code = blob ? 'size' : 'read'; throw er; }
    const url = URL.createObjectURL(blob);
    try {
      const im = await loadImg(url), W = im.naturalWidth || im.width, H = im.naturalHeight || im.height; if (!W || !H) throw new Error('read');
      const sc = Math.min(1, 2000 / Math.max(W, H)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(W * sc)); c.height = Math.max(1, Math.round(H * sc));
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      let alpha = false;
      if (blob.type !== 'image/jpeg') {
        const t = document.createElement('canvas'), k = Math.min(1, 256 / Math.max(c.width, c.height)); t.width = Math.max(1, Math.round(c.width * k)); t.height = Math.max(1, Math.round(c.height * k));
        const tg2 = t.getContext('2d'); tg2.drawImage(c, 0, 0, t.width, t.height); const px = tg2.getImageData(0, 0, t.width, t.height).data;
        for (let i = 3; i < px.length; i += 4) if (px[i] < 250) { alpha = true; break; }
      }
      const src = alpha ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.85);
      c.width = c.height = 0;
      return { src, nw: Math.round(W * sc), nh: Math.round(H * sc) };
    } finally { URL.revokeObjectURL(url); }
  };
  // Вставка: по центру видимої частини сторінки, ширина 50 % сторінки (не більша за вихідну), одразу виділена; інструмент не змінюється
  const insertImage = async blob => {
    const rid = replId.current; replId.current = null;
    const k = piRef.current;
    setToast({ text: tr("Завантаження…"), hold: true });
    let r;
    try { r = await prepItemImage(blob); }
    catch (er) { setToast({ text: er && er.code === 'size' ? tr("Зображення завелике: до 25 МБ.") : tr("Не вдалося відкрити зображення. Спробуйте JPEG, PNG або HEIC."), ms: 5000 }); return; }
    setToast(null);
    const p = dRef.current.pages[k]; if (!p) return;
    const old = rid ? itemsOf(p).find(it => it.id === rid) : null;
    let w, h, x, y;
    if (old) { w = old.w; h = w * r.nh / r.nw; x = old.x; y = old.y + (old.h - h) / 2; }
    else {
      const vc = k === piRef.current ? visCenter() : { x: p.w / 2, y: p.h / 2 };
      w = Math.min(p.w * 0.5, r.nw); h = w * r.nh / r.nw;
      if (h > p.h * 0.8) { h = p.h * 0.8; w = h * r.nw / r.nh; }
      x = Math.max(0, Math.min(p.w - w, vc.x - w / 2)); y = Math.max(0, Math.min(p.h - h, vc.y - h / 2));
    }
    const r1 = v => Math.round(v * 10) / 10;
    const it = { id: old ? old.id : newItemId(), t: 'img', x: r1(x), y: r1(y), w: r1(w), h: r1(h), src: r.src, nw: r.nw, nh: r.nh };
    pushHist();
    updPage(k, q => ({ ...q, items: old ? itemsOf(q).map(o => (o.id === rid ? it : o)) : [...itemsOf(q), it] }));
    setSel({ pi: k, items: [], ids: [it.id] }); setLastIT('image');
    say(old ? tr("Зображення замінено") : tr("Зображення вставлено"));
  };
  const onPickImg = e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) insertImage(f); else replId.current = null; };
  const canClipRead = typeof navigator !== 'undefined' && !!(navigator.clipboard && navigator.clipboard.read);
  const pasteFromClipboard = async quiet => {
    try {
      const list = await navigator.clipboard.read();
      for (const ci of list) { const t = ci.types.find(x => x.startsWith('image/')); if (t) { insertImage(await ci.getType(t)); return true; } }
    } catch (er) {}
    if (!quiet) setToast({ text: tr("У буфері обміну немає зображення"), ms: 2500 });
    return false;
  };
  const pickImg = (ref, rid) => { replId.current = rid || null; setPop(null); if (ref.current) ref.current.click(); };
  // ⌘V: картинка з буфера обміну (подія paste) має перевагу; без неї — внутрішній буфер ласо
  useEffect(() => {
    const h = e => {
      if (exp || tinRef.current || inField(e.target) || (e.target && e.target.closest && e.target.closest('.aip'))) return;
      clearTimeout(pasteT.current);
      const f = [...((e.clipboardData && e.clipboardData.items) || [])].find(x => x.kind === 'file' && /^image\//.test(x.type));
      if (f) { e.preventDefault(); insertImage(f.getAsFile()); return; }
      if (CLIP) { e.preventDefault(); pasteClip(); }
    };
    window.addEventListener('paste', h); return () => window.removeEventListener('paste', h);
  });
  // один об'єкт у виділенні: на задній план (картинка), опис (alt, 7) — решта дій спільна з ласо
  const itBack = () => { const it = selOne; if (!it) return; setItems([it, ...its.filter(q => q.id !== it.id)], tr("На задній план")); };
  const [altTx, setAltTx] = useState('');
  const openAlt = () => { if (!selOne) return; setAltTx(selOne.alt || ''); setSelMore(null); openPop('alt'); };
  const saveAlt = () => {
    const id = selOne ? selOne.id : null, v = altTx.replace(/\s+/g, ' ').trim().slice(0, 300); setPop(null); if (!id) return;
    const it = its.find(q => q.id === id); if (!it || (it.alt || '') === v) return;
    setItems(its.map(q => (q.id === id ? (v ? { ...q, alt: v } : (({ alt, ...o }) => o)(q)) : q)), v ? tr("Опис збережено") : tr("Опис прибрано"));
  };
  // Стрічки: дотик пальцем перемикає при будь-якому інструменті, Pencil — лише зі «Стрічкою» (8)
  const togTape = id => {
    const was = openRef.current.has(id), n = new Set(openRef.current); if (was) n.delete(id); else n.add(id);
    openRef.current = n; setOpenT(n); say(was ? tr("Стрічка, закрита") : tr("Стрічка, відкрита"));
  };
  const tapes = its.filter(it => it.t === 'tape'), tapesShut = tapes.filter(it => !openT.has(it.id)).length;
  const setAllTapes = open => { const n = new Set(openRef.current); for (const t of tapes) { if (open) n.add(t.id); else n.delete(t.id); } openRef.current = n; setOpenT(n); say(open ? tr("Усі стрічки відкрито") : tr("Усі стрічки закрито")); };
  const tapC = useRef(null);
  // смуга стрічки з двох точок: товщина — з налаштувань, кут ±4° прилипає до горизонталі
  const tapeFrom = q => {
    const L = Math.hypot(q[2] - q[0], q[3] - q[1]); if (L < 8 * ws0) return null;
    let a = Math.atan2(q[3] - q[1], q[2] - q[0]); if (Math.abs(a) < 4 * Math.PI / 180 || Math.abs(Math.abs(a) - Math.PI) < 4 * Math.PI / 180) a = 0;
    const th = wd * ws0; // поточна товщина «Стрічки» (16 / 28 / 44 px сторінки)
    const cx = (q[0] + q[2]) / 2, cy = (q[1] + q[3]) / 2, c = color, r1 = v => Math.round(v * 100) / 100;
    return { id: 'tmp', t: 'tape', x: r1(cx - L / 2), y: r1(cy - th / 2), w: r1(L), h: r1(th), ...(a ? { r: r1(a) } : null), c, e: tapeEdge(c) };
  };
  // ===== Клавіатура редактора (ipad-interactions 5.2): реєстр shortcuts.js, клавіші — за e.code =====
  // e.code, а не e.key: на українській розкладці e.key для Z — «я», і ⌘Z / ⌘C / ⌘V раніше не спрацьовували.
  // У полях введення (назва, текст на сторінці, поповери) скорочення редактора не перехоплюються.
  const keyHint = label => {
    // підказка назви інструмента — лише перші 3 рази, далі тільки aria-live
    let n = 0; try { n = Number(localStorage.getItem('helper-keyhint')) || 0; } catch (er) {}
    if (n < 3) { lsSet('helper-keyhint', String(n + 1)); setToast({ text: label, ms: 1200 }); }
    else say(label);
  };
  useEffect(() => {
    const h = e => {
      if (exp) return; // відкрито вікно експорту: клавіші належать йому
      if (composing(e)) return;
      // фокус у панелі Помічника: клавіші редактора не діють (a11y #12)
      if (e.target && e.target.closest && e.target.closest('.aip')) return;
      if (e.code === 'Escape' && pop) { setPop(null); return; }
      // ⌘J — картка Помічника на сторінці: для виділення або для всієї сторінки (editor-ai-inline-spec 2.1); повторно — закрити
      if (e.code === 'KeyJ' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && onAsk) { e.preventDefault(); if (aic) closeInline(null); else { commitText(); openInline(!selOk); } return; }
      if (e.code === 'Escape' && aic) { e.preventDefault(); closeInline(null); return; }
      if (e.code === 'Escape' && !tinRef.current && !inField(e.target) && ((tmode === 'over' && thOver) || (tmode === 'strip' && strip))) { e.preventDefault(); closePP(); return; }
      if (tinRef.current || inField(e.target) || pop) return;
      // m7: клавішу вже обробив рядок вкладок (Delete закриває вкладку) або меню / рамка виділення (стрілки, + / −)
      if (e.defaultPrevented) return;
      const sc = scFind(e, ['ed', 'lasso']); if (!sc) return;
      if ((sc.id === 'del' || sc.id === 'unsel') && e.target && e.target.closest && e.target.closest('[role="tablist"]')) return;
      // однолітерні — лише на iPad (вікно ≥768, там же вимикач у Налаштуваннях, WCAG 2.1.4) і не на кнопці (пробіл натискає кнопку)
      if (sc.one && (!oneKeysOn() || window.innerWidth < 768 || (sc.id === 'hand' && e.target.closest && e.target.closest('button, a, [role="button"]')))) return;
      if (e.repeat && !sc.rep) { if (sc.id === 'hand') e.preventDefault(); return; }
      const run = f => { e.preventDefault(); f(); };
      switch (sc.id) {
        case 'unsel': if (selOk || pasteAt || selPal) run(() => { if (selPal) setSelPal(false); else { if (selOk) selFocusBack(); setSel(null); setPasteAt(null); } }); return;
        case 'del': if (selOk && !selArea) run(selDelete); return;
        case 'copy': if (selOk) run(selCopy); return;
        case 'cut': if (selOk) run(() => { selCopy(); selDelete(); }); return;
        case 'dup': if (selOk) run(selDup); return;
        // ⌘V: не перехоплюємо — чекаємо подію paste (картинка з буфера); якщо її немає (Safari без фокуса в полі) — буфер ласо або Clipboard API
        case 'paste': clearTimeout(pasteT.current); pasteT.current = setTimeout(() => { if (CLIP) pasteClip(); else if (canClipRead) pasteFromClipboard(true); }, 120); return;
        case 'selall': if (tool === 'lasso') run(selectAll); return;
        case 'undo': run(() => swap(hist, redo)); return;
        case 'redo': run(() => swap(redo, hist)); return;
        case 'swapPE': run(() => keyHint(toolLabel(swapPE()))); return;
        case 'ruler': run(() => { toggleRuler(); say(tr("Лінійка") + ': ' + (ruler.on ? tr("вимкнено") : tr("увімкнено"))); }); return;
        case 'hand': run(() => { if (tool !== 'hand') { spaceTool.current = tool; commitText(); setTool('hand'); setPop(null); } }); return;
        case 'thinner': case 'thicker': run(() => {
          const dir = sc.id === 'thicker' ? 1 : -1;
          if (tool === 'eraser') { const i = Math.max(0, Math.min(2, er.wi + dir)); upd('eraser', { wi: i }); say(tr("Розмір гумки") + ': ' + tr(['Малий', 'Середній', 'Великий'][i])); }
          else if (ctool !== 'text') { const i = Math.max(0, Math.min(2, wi + dir)); setWi(i); say(tr("Товщина") + ': ' + tr(WN[i])); }
        }); return;
        case 'zin': run(() => setZoom(z => Math.min(zMax, +(z * 1.25).toFixed(3)))); return;
        case 'zout': run(() => setZoom(z => Math.max(zMin, +(z / 1.25).toFixed(3)))); return;
        case 'zfit': run(() => { pickZoom('width'); say(tr("По ширині")); }); return;
        case 'pgprev': case 'pgnext': run(() => { const n = pi + (sc.id === 'pgnext' ? 1 : -1); if (n < 0 || n >= d.pages.length) return; goPage(n); }); return;
        default: if (sc.tool) run(() => { if (tool !== sc.tool) selectTool(sc.tool); keyHint(toolLabel(sc.tool)); });
      }
    };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  });
  // пробіл відпустили (або вікно втратило фокус) — повертаємо інструмент, що був до тимчасової «Руки»
  useEffect(() => {
    const back = () => { const t = spaceTool.current; if (!t) return; spaceTool.current = null; setTool(t); };
    const u = e => { if (e.code === 'Space') back(); };
    window.addEventListener('keyup', u); window.addEventListener('blur', back);
    return () => { window.removeEventListener('keyup', u); window.removeEventListener('blur', back); };
  }, []);
  const share = () => {
    const cv = cvRef.current; if (!cv) return;
    cv.toBlob(async b => {
      if (!b) return; const f = new File([b], (d.title || 'page') + '.png', { type: 'image/png' });
      try {
        if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: d.title });
        else { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = f.name; a.click(); }
      } catch (e) {}
    }, 'image/png');
  };
  // leave — зберегти документ (з мініатюрою) перед виходом або перемиканням вкладки; close — вийти в Матеріали (вкладки лишаються)
  // gone: документ уже збережено через leave() (з новою мініатюрою) — cleanup при розмонтуванні не має писати вдруге
  // (інакше він записав би {...d} зі старою мініатюрою і відкотив превʼю в Матеріалах; рев'ю етапу 3, R2-1).
  const gone = useRef(false);
  const leave = async () => { gone.current = true; const nd = commitText() || d; try { const t = await makeThumb(nd); await flush({ thumb: t }, nd); } catch (e) {} };
  const close = async () => { await leave(); onClose(); };
  if (apiRef) apiRef.current = { leave };
  // Редактор зникає без «Закрити» (вихід з акаунта ззовні: SIGNED_OUT ворота знімають увесь застосунок, етап 3, R-5):
  // відкладене збереження (1,5 с) скасувалося б разом із незафіксованим текстом — зберігаємо одразу.
  // Layout-cleanup: виконується до від'єднання DOM-refs (поле тексту ще на місці). Якщо змін немає — нічого не пишемо.
  const unmountSave = useRef(null);
  unmountSave.current = () => {
    if (gone.current) return;
    const nd = commitText() || d, sp = saved.current;
    if (nd.pages.length === sp.length && nd.pages.every((p, i) => p === sp[i])) return;
    flush(undefined, nd).catch(() => {});
  };
  useLayoutEffect(() => () => { try { unmountSave.current(); } catch (e) {} }, []);
  // Помічник: посилання [с. N] у відповіді відкриває цю сторінку (jump = { page, t })
  useEffect(() => { if (jump && jump.page) goPage(jump.page - 1); }, [jump]);
  // «Помічник» у шапці: на iPad (вікно ≥768) — права панель (≥1024 поруч, 768–1023 поверх; документ лишається відкритим, I4),
  // на телефоні — зберегти, закрити й перейти у вкладку. Повторне натискання при відкритій панелі — закрити її.
  // extra: { sel: { x, y, w, h } — область ласо, text — заготовка запиту (без автонадсилання) }
  const askAI = async extra => {
    // extra: sel (область), text (заготовка), msgs (розмова з картки на сторінці → нова розмова в панелі)
    const info = { id: d.id, title: d.title, type: d.type, page: pi + 1, pages: d.pages.length, ...(extra || {}) };
    if (window.matchMedia('(min-width:768px)').matches) { flush().catch(() => {}); onAsk(info); return; }
    await close(); onAsk(info);
  };
  // клас на <html>: панель Помічника в режимі «поверх» (768–1023) починається під панеллю інструментів редактора
  useEffect(() => { const h = document.documentElement; h.classList.add('ed-open'); return () => h.classList.remove('ed-open'); }, []);

  const toolLabel = k => tr(k === 'marker' ? NIBN[pens.marker.nib] : TOOLN[k]);
  const toolIcon = k => (k === 'shape' ? shape : k);
  const isHlTool = ctool === 'hl';
  const pal = isHlTool ? HL_INK : INK;
  const dotOf = w => Math.max(3, Math.min(22, Math.round(w * (isHlTool ? 0.55 : ctool === 'tape' ? 0.45 : ctool === 'shape' ? 1.6 : 1.2))));
  const oneOn = oneKeysOn();
  const kt = (label, id) => withKey(label, id, oneOn);
  const ka = id => { const x = scById(id); return x && (!x.one || oneOn) ? x.k[0].replace('Mod', 'Meta').replace(/Key|Digit/, '') : undefined; };
  // ===== Стиль у панелі (editor-v2-spec 4.3): повний і згорнутий варіант. Класи x-* ховає @container desk за порогами розділу 5 =====
  const favRow = <>{tc.favs.map((c, i) => <button key={i} className="fav" aria-pressed={tc.slot === i} aria-label={tr("Колір") + ' ' + (i + 1) + ': ' + colorName(c)} title={colorName(c)}
    onClick={() => { if (tool === 'hand' || tool === 'eraser') setTool(ctool); if (tc.slot === i) openPop('style'); else upd(ctool, { slot: i }); }}><i style={{ background: c }} /></button>)}</>;
  const widthRow = <>{wset.map((w, i) => <button key={i} className="wbtn" aria-pressed={wi === i} aria-label={tr("Товщина") + ': ' + tr(WN[i])} title={tr(WN[i])}
    onClick={() => { if (wi === i) openPop('style'); else setWi(i); }}><i style={{ width: dotOf(w), height: dotOf(w), background: 'currentColor' }} /></button>)}</>;
  const tuneBtn = <IB n="tune" label={tool === 'eraser' ? tr("Параметри гумки") : tr("Налаштування інструмента")} on={pop === 'style'} popup="dialog" expanded={pop === 'style'} onClick={() => openPop('style')} />;
  const curSt = <button className="curst" onClick={() => openPop('style')} aria-haspopup="dialog" aria-expanded={pop === 'style'}
    aria-label={tr("Поточний стиль") + ': ' + colorName(color) + (ctool !== 'text' ? ', ' + tr(WN[wi]).toLowerCase() : '')} title={tr("Поточний стиль")}>
    <i style={{ background: color }}>{ctool !== 'text' && <b style={{ width: Math.max(4, Math.min(12, dotOf(wd) / 2)), height: Math.max(4, Math.min(12, dotOf(wd) / 2)) }} />}</i></button>;
  const bRuler = <IB n="ruler" cls="x-ruler" label={tr("Лінійка")} kbd={kt(tr("Лінійка"), 'ruler')} on={ruler.on} pressed={ruler.on} onClick={toggleRuler} />;
  // Т2: 3 товщини → одна кнопка «Товщина» (поточна товщина + уголок «є налаштування»)
  const wOne = <button className="wbtn wb1 x-w1" onClick={() => openPop('style')} aria-haspopup="dialog" aria-expanded={pop === 'style'} aria-label={tr("Товщина") + ': ' + tr(WN[wi])} title={tr("Товщина")}>
    <i style={{ width: dotOf(wd), height: dotOf(wd), background: 'currentColor' }} /></button>;
  // Ласо в панелі (editor-v2-spec 9): форма петлі · «Що виділяти ▾» · Виділити все · Вставити
  const lfAll = lf.s && lf.t && lf.i && lf.tp, lfDef = lf.s && lf.t && lf.i && !lf.tp, lfN = [lf.s, lf.t, lf.i, lf.tp].filter(Boolean).length;
  const lfLbl = lfAll ? tr("Усе") : lfDef ? tr("Без стрічок") : lfN + ' ' + tr("з") + ' 4';
  // D17: у панелі — коротка підпись («Усе» / «3/4»), повна — в aria-label і поповері
  const lfShort = lfAll ? tr("Усе") : lfN + '/4';
  const bLf = <button type="button" className="lfb" aria-haspopup="dialog" aria-expanded={pop === 'lassof'} onClick={() => openPop('lassof')} aria-label={tr("Що виділяти") + ': ' + lfLbl} title={tr("Що виділяти") + ': ' + lfLbl}><span>{lfShort}</span><EIcon n="chevD" size={16} /></button>;
  // D09: форма петлі — сегмент у стилі панелі (--segon), акцент лишається лише на активному інструменті
  const styleFull = tool === 'lasso' ? <><div className="seg edseg lseg" role="group" aria-label={tr("Форма ласо")}>{[['free', 'lasso', 'Довільне ласо'], ['rect', 'lassoR', 'Прямокутне ласо']].map(([k, ic, n]) => <button key={k} type="button" className={lmode === k ? 'on' : ''} aria-pressed={lmode === k} aria-label={tr(n)} title={tr(n)} onClick={() => pickLmode(k)}><EIcon n={ic} /></button>)}</div>
    {bLf}<IB n="selall" label={tr("Виділити все")} onClick={selectAll} />{clipOn && <IB n="paste" label={tr("Вставити")} onClick={() => pasteClip()} />}</>
    : tool === 'eraser' ? <>
      <div className="seg edseg" role="group" aria-label={tr("Режим гумки")}>{[['stroke', 'Штрих'], ['point', 'Точково']].map(([k, n]) => <button key={k} type="button" className={er.mode === k ? 'on' : ''} aria-pressed={er.mode === k} onClick={() => upd('eraser', { mode: k })}>{tr(n)}</button>)}</div>
      {er.sizes.map((w, i) => <button key={i} type="button" className="wbtn" aria-pressed={er.wi === i} aria-label={tr("Розмір гумки") + ': ' + tr(['Малий', 'Середній', 'Великий'][i])} onClick={() => upd('eraser', { wi: i })}><i className="ring" style={{ width: 6 + i * 6, height: 6 + i * 6 }} /></button>)}
      {/* D01: «Параметри гумки» в повному вигляді не дублюємо — повторний дотик до «Гумки» відкриває налаштування */}</>
    : <>{favRow}{ctool !== 'text' && <><span className="g8" aria-hidden="true" /><span className="tgrp x-w3">{widthRow}</span>{wOne}{bRuler}</>}</>;
  const styleCur = tool === 'lasso' ? <IB n={lmode === 'rect' ? 'lassoR' : 'lasso'} label={tr("Параметри ласо")} popup="dialog" expanded={pop === 'lassof'} onClick={() => openPop('lassof')} /> : tool === 'eraser' ? tuneBtn : curSt;
  const stylusTg = <button className={'tg' + (penOnly ? ' on' : '')} aria-pressed={penOnly} onClick={togglePenOnly}><span>{tr("Малювати лише стилусом")}<small className="tgsub">{tr("Палець гортає й масштабує сторінку")}</small></span><b>{penOnly ? '✓' : ''}</b></button>;

  // ===== Рядок документа (editor-v2-spec 3): Матеріали · Сторінки | Скасувати · Повторити … Масштаб · Поділитися · Помічник · Ще =====
  const bLib = <IB n="library" label={tr("Матеріали")} onClick={close} />;
  const bPages = <IB n="pages" dk="pages" label={tr("Сторінки")} on={thVis} pressed={tmode === 'strip' ? undefined : thVis} onClick={togThumbs} />;
  const canRedo = redo.current.length > 0;
  const bUndo = <IB n="undo" label={tr("@undo:Скасувати")} kbd={kt(tr("@undo:Скасувати"), 'undo')} kbdAria={ka('undo')} onClick={() => swap(hist, redo)} />;
  const bRedo = <button className={'ib' + (canRedo ? '' : ' dis')} aria-disabled={canRedo ? undefined : 'true'} aria-label={tr("Повторити")} title={kt(tr("Повторити"), 'redo')} aria-keyshortcuts="Meta+Shift+Z" onClick={() => { if (canRedo) swap(redo, hist); }}><EIcon n="redo" /></button>;
  // прев'ю кінчика: форма й розмір — з інструмента, кольору, товщини й масштабу (CSS-змінні), позиція — transform з onHover
  const hovK = tool === 'eraser' ? 'er' : tool === 'lasso' || tool === 'shape' || tool === 'tape' ? 'x' : tool === 'text' ? 'tx' : tool === 'hl' ? 'hl' : DRAW.includes(tool) ? 'pen' : 'none';
  const hovSt = (() => {
    const edge = onWhite(color) >= 3 ? color : INK_EDGE;
    if (hovK === 'pen') { const dd = Math.max(6, wd * ws0 * scNow); return { '--hw': dd + 'px', '--hh': dd + 'px', '--hf': rgba(color, tool === 'pencil' ? 0.25 : 0.35), '--hb': edge }; }
    if (hovK === 'hl') { const dd = Math.max(6, wd * ws0 * scNow); return { '--hw': Math.max(6, dd * 0.4) + 'px', '--hh': dd + 'px', '--hf': rgba(color, 0.3), '--hb': edge }; }
    if (hovK === 'er') { const dd = Math.max(8, 2 * er.sizes[er.wi] * ws0 * scNow); return { '--hw': dd + 'px', '--hh': dd + 'px' }; }
    if (hovK === 'tx') return { '--hh': Math.max(10, TEXT_S * ws0 * scNow) + 'px', '--hf': color };
    return undefined;
  })();
  const bTitle = <input className="edtitle" value={d.title} onChange={e => setD({ ...d, title: e.target.value })} aria-label={tr("Назва")} />;
  const bZoom = <button className="edzoom" onClick={() => openPop('zoom')} aria-haspopup="dialog" aria-expanded={pop === 'zoom'} aria-label={tr("Масштаб") + ': ' + (zoom === 1 ? tr(ZN[zmode]) : zPct + '%')} title={tr("Масштаб")}>
    <span>{zLabel}</span><EIcon n="chevD" size={16} /></button>;
  const bShare = <IB n="share" label={tr("Поділитися")} onClick={share} />;
  const bMore = <IB n="more" dk="more" label={tr("Ще")} on={pop === 'more'} popup="dialog" expanded={pop === 'more'} onClick={() => openPop('more')} />;
  // довге натискання на «Помічник» — картка Помічника для всієї сторінки (editor-ai-inline-spec 2.1)
  const aiHold = useRef(null);
  const aiHoldEnd = () => { if (aiHold.current) clearTimeout(aiHold.current.t); };
  const bAi = onAsk && <button type="button" data-k="ai" className={'ed-ai' + (aiOn ? ' on' : '')}
    onPointerDown={e => { if (!aiCall || (e.pointerType === 'mouse' && e.button !== 0)) return; aiHoldEnd(); const h = { fired: false }; h.t = setTimeout(() => { h.fired = true; commitText(); openInline(true); }, 550); aiHold.current = h; }}
    onPointerUp={aiHoldEnd} onPointerLeave={aiHoldEnd} onPointerCancel={aiHoldEnd} onContextMenu={e => { if (aiCall) e.preventDefault(); }}
    onClick={() => { if (aiHold.current && aiHold.current.fired) { aiHold.current = null; return; } if (aiOn && onAiClose) onAiClose(); else askAI(); }} aria-pressed={!!aiOn} aria-label={tr("Помічник: запитати про цю сторінку")} title={tr("Помічник: запитати про цю сторінку")}>
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" /></svg>
    <span className="ed-ai-l">{tr("Помічник")}</span></button>;
  // ===== Рядок вкладок (editor-v2-spec 2): відкриті документи; на телефоні — кнопка «Вкладки N» у рядку документа =====
  const tabList = tabs && tabs.list.length ? tabs.list : [{ id: d.id, title: d.title, type: d.type }];
  const tabIdx = Math.max(0, tabList.findIndex(m => m.id === d.id));
  const tabTitle = m => (m.id === d.id ? d.title : m.title) || tr("Без назви");
  const tlRef = useRef(null);
  // активна вкладка — у видимій частині рядка (лише горизонтальна прокрутка рядка, без scrollIntoView, що рухає й сторінку)
  useEffect(() => { const c = tlRef.current, el = c && c.querySelector('.etab.on'); if (!el) return; const l = el.offsetLeft, r = l + el.offsetWidth; if (l < c.scrollLeft) c.scrollLeft = l; else if (r > c.scrollLeft + c.clientWidth) c.scrollLeft = r - c.clientWidth; }, [doc.id, tabList.length, phone]);
  const tabKey = e => {
    const bs = [...tlRef.current.querySelectorAll('[role="tab"]')], i = bs.indexOf(document.activeElement); if (i < 0) return;
    let j = null;
    if (e.key === 'ArrowRight') j = (i + 1) % bs.length; else if (e.key === 'ArrowLeft') j = (i - 1 + bs.length) % bs.length;
    else if (e.key === 'Home') j = 0; else if (e.key === 'End') j = bs.length - 1;
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); closeTab(tabList[i].id); return; }
    if (j != null) { e.preventDefault(); bs[j].focus(); }
  };
  const closeTab = id => { if (tabs) tabs.onClose(id); else close(); };
  const tabRow = !phone && <div className="tabs">
    <div className="etl" role="tablist" aria-label={tr("Відкриті документи")} ref={tlRef} onKeyDown={tabKey}>
      {tabList.map(m => { const on = m.id === d.id, ti = tabTitle(m); return (
        // M3: у tablist лише вкладки; хрестик — лише для вказівника (з клавіатури: Delete на вкладці або «Закрити вкладку» в її меню)
        <div key={m.id} className={'etab' + (on ? ' on' : '')} role="presentation">
          <button type="button" role="tab" id={'etab-' + m.id} className="tb-b" aria-selected={on} aria-controls={on ? 'ed-panel' : undefined} tabIndex={on ? 0 : -1} title={ti} aria-haspopup={on ? 'menu' : undefined} aria-expanded={on ? pop === 'tabmenu' || pop === 'rename' : undefined}
            onClick={() => (on ? openPop('tabmenu') : tabs && tabs.onSwitch(m.id))}><EIcon n={docIcon(m.type)} size={18} /><span className="tt">{ti}</span></button>
          <button type="button" className="tx" tabIndex={-1} aria-hidden="true" title={tr("Закрити вкладку")} onClick={() => closeTab(m.id)}><i><EIcon n="close" size={16} /></i></button>
        </div>); })}
    </div>
    <div className="tabs-end">
      <IB n="plus" label={tr("Нова вкладка")} popup="dialog" expanded={pop === 'newtab'} onClick={() => openPop('newtab')} />
      <button className="ib tcnt" aria-label={tr("Усі вкладки") + ': ' + tabList.length} title={tr("Усі вкладки")} aria-haspopup="dialog" aria-expanded={pop === 'alltabs'} onClick={() => openPop('alltabs')}><EIcon n="tabs" /><b aria-hidden="true">{tabList.length}</b></button>
    </div>
  </div>;
  const bTabsN = phone && tabList.length > 1 && <button className="tabc" aria-label={tr("Вкладки") + ': ' + tabList.length} aria-haspopup="dialog" aria-expanded={pop === 'alltabs'} onClick={() => openPop('alltabs')}><i>{tabList.length}</i></button>;
  // ===== Плаваюча панель (editor-v2-spec 4.2, 4.6, 4.7) =====
  const swapTo = tool === 'eraser' ? (TOOLCFG[prevDraw.current] && prevDraw.current !== 'text' ? prevDraw.current : 'pen') : 'eraser';
  const swapLbl = tr("Ручка ↔ Гумка") + ': ' + toolLabel(swapTo);
  const swapAttrs = { 'aria-pressed': tool === 'eraser', 'aria-label': swapLbl, title: kt(tr("Ручка ↔ Гумка"), 'swapPE'), 'aria-keyshortcuts': ka('swapPE'), onClick: () => { swapPE(); } };
  const bSwapPill = <button className={'swp x-swp' + (tool === 'eraser' ? ' pe' : '')} {...swapAttrs}><EIcon n="swap" size={18} /><EIcon n={toolIcon(swapTo)} size={18} /></button>;
  const bSwapSq = cls => <button className={'ib swi' + (cls ? ' ' + cls : '') + (tool === 'eraser' ? ' pe' : '')} {...swapAttrs}><EIcon n={toolIcon(swapTo)} /></button>;
  const hasSet = k => k !== 'lasso';
  const toolBtn = (k, cls) => k === 'image'
    ? <IB key={k} cls={cls} n="image" label={toolLabel(k)} popup="menu" expanded={pop === 'image'} onClick={() => pickTool(k)} />
    : <IB key={k} cls={(cls || '') + (tool === k && hasSet(k) ? ' set' : '')} n={toolIcon(k)} label={toolLabel(k)} kbd={TOOL_SC[k] ? kt(toolLabel(k), TOOL_SC[k]) : undefined} kbdAria={TOOL_SC[k] ? ka(TOOL_SC[k]) : undefined} on={tool === k} pressed={tool === k} onClick={() => pickTool(k)} />;
  const SLOT_T = [...RARE, ...IT];
  const rareOn = SLOT_T.includes(tool);
  const bSlot = cls => <button className={'ib slot' + (cls ? ' ' + cls : '') + (rareOn ? ' on' : '')} aria-haspopup="menu" aria-expanded={pop === 'rare'} aria-label={tr("Ще інструменти") + (rareOn ? ': ' + toolLabel(tool) : '')} title={tr("Ще інструменти")} onClick={() => openPop('rare')}><EIcon n={rareOn ? toolIcon(tool) : 'toolsMore'} /></button>;
  // Т4: Зображення + Стрічка → один слот (іконка останнього, уголок, меню з 2)
  const itOn = tool === 'tape';
  const bItSlot = <button className={'ib slot x-its' + (itOn ? ' on' : '')} aria-haspopup="menu" aria-expanded={pop === 'its'} aria-label={tr("Зображення і стрічка") + (itOn ? ': ' + toolLabel(tool) : '')} title={tr("Зображення і стрічка")} onClick={() => openPop('its')}><EIcon n={itOn ? 'tape' : lastIT} /></button>;
  const bCollapse = <button className="ib clps" aria-label={tr("Згорнути панель")} title={tr("Згорнути панель")} onClick={togCollapse}><EIcon n="barCollapse" /></button>;
  // t-alt — стиль ласо / гумки ширший за стиль ручки: згортається раніше (D01, поріг Т2)
  const ftbCls = 'ftb e-' + tb.edge + (tbV ? ' v' : ' h') + (phone ? ' phone' : '') + (tbDrag ? ' drag' : '') + (tb.collapsed ? ' tpill' : '') + (tool === 'lasso' || tool === 'eraser' ? ' t-alt' : '') + (tool === 'eraser' ? ' t-er' : '');
  const ftbProps = { className: ftbCls, ref: ftbRef, role: 'toolbar', 'aria-label': tr("Інструменти"), 'aria-orientation': tbV ? 'vertical' : 'horizontal', onPointerDownCapture: notePopSrc };
  // D01: середина панелі не вміщається — клас .ovf (згасання біля краю як підказка прокрутки)
  useLayoutEffect(() => { const el = ftbRef.current, sc = el && el.querySelector('.ftb-sc'); if (!el) return; el.classList.toggle('ovf', !!sc && (tbV ? sc.scrollHeight > sc.clientHeight + 1 : sc.scrollWidth > sc.clientWidth + 1)); });
  const ftb = tb.collapsed ? <div {...ftbProps}>
      <button className="ib clps" aria-label={tr("Розгорнути панель")} title={tr("Розгорнути панель")} onClick={togCollapse}><EIcon n="barExpand" /></button>
      <button className="ib on set" aria-haspopup="menu" aria-expanded={pop === 'tools'} aria-label={tr("Інструмент") + ': ' + toolLabel(tool)} title={tr("Усі інструменти")} onClick={() => openPop('tools')}><EIcon n={toolIcon(tool)} /></button>
      {styleCur}
      {!phone && bSwapSq()}
    </div>
    : phone ? <div {...ftbProps}>
      {penOnly && bSwapSq()}
      {PH_TOOLS.map(k => toolBtn(k))}{bSlot()}
      <span className="tsep" aria-hidden="true" />{styleCur}
      {!penOnly && bCollapse}
    </div>
    : <div {...ftbProps}>
      <button className="ib grip" aria-label={tr("Перемістити панель")} title={tr("Перемістити панель") + ' · ' + tr("утримуйте й перетягніть")} aria-haspopup="menu" aria-expanded={pop === 'dock'}
        onPointerDown={gripDown} onPointerMove={gripMove} onPointerUp={gripUp} onPointerCancel={gripUp} onKeyDown={gripKey} onClick={e => { if (e.detail === 0) openPop('dock'); }}
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight" aria-describedby="grip-hint"><EIcon n="grip" /></button>
      <span id="grip-hint" hidden>{tr("Стрілки — закріпити біля краю, Enter — меню розташування")}</span>
      {/* D01: захват і «Згорнути панель» — поза прокручуваною частиною, тож видимі завжди */}
      <div className="ftb-sc">
        {bSwapPill}{bSwapSq('x-sws')}
        <span className="tsep" aria-hidden="true" />
        {TB_TOOLS.map(k => toolBtn(k, RARE.includes(k) ? 'x-rare' : IT.includes(k) ? 'x-it' : ''))}{bItSlot}{bSlot('x-slot')}
        <span className="tsep" aria-hidden="true" />
        <div className="tgrp x-sty" role="group" aria-label={tool === 'lasso' ? tr("Параметри ласо") : tool === 'eraser' ? tr("Параметри гумки") : tr("Колір і товщина")}>{styleFull}</div>
        <div className="tgrp x-cur" role="group" aria-label={tool === 'lasso' ? tr("Параметри ласо") : tool === 'eraser' ? tr("Параметри гумки") : tr("Колір і товщина")}>{styleCur}</div>
      </div>
      <span className="tsep" aria-hidden="true" />{bCollapse}
    </div>;
  const toolMenu = list => <div role="menu" aria-label={tr("Інструменти")}>{list.map(k => k === 'image'
    ? <button key={k} role="menuitem" aria-haspopup="menu" className="emi" onClick={() => selectTool(k)}><EIcon n="image" /><span>{toolLabel(k)}…</span></button>
    : <button key={k} role="menuitemradio" aria-checked={tool === k} className={'emi' + (tool === k ? ' mcur' : '')} onClick={() => selectTool(k)}><EIcon n={toolIcon(k)} /><span>{toolLabel(k)}</span>{tool === k && <EIcon n="check" size={20} />}</button>)}</div>;
  const [tq, setTq] = useState('');
  useEffect(() => { if (pop !== 'newtab') setTq(''); }, [pop]);
  const POPN = { more: 'Ще', zoom: 'Масштаб', style: 'Налаштування інструмента', dock: 'Розташування панелі', tools: 'Інструменти', rare: 'Ще інструменти', tabmenu: 'Вкладка', rename: 'Перейменувати', newtab: 'Нова вкладка', alltabs: 'Усі вкладки',
    image: 'Зображення', its: 'Зображення і стрічка', lassof: 'Ласо', alt: 'Опис зображення', pgmenu: 'Сторінка', pgtpl: 'Шаблон сторінки', pgmove: 'Перемістити сторінку', pgnew: 'Нова сторінка' };
  // ===== Панель сторінок (editor-v2-spec 6): шапка 56, сітка 2 × 108 (телефон — нижній лист, 3 колонки), підвал =====
  const ppOpen = thVis;
  // S6: фокус був у панелі — після закриття він іде на «Сторінки» в рядку документа (на телефоні — на «Ще»)
  const closePP = () => {
    if (focusLost(ppRef.current) && ppRef.current) focusTo(phone ? barBtn('more') : barBtn('pages'), barBtn('more'), toolFocus);
    if (tmode === 'col') { setThCol(false); lsSet('helper-thumbs', '0'); } else if (tmode === 'over') setThOver(false); else setStrip(false);
  };
  const nPages = d.pages.length;
  const pagesPanel = ppOpen && <aside className={'pp' + (tmode === 'over' ? ' over' : tmode === 'strip' ? ' sheet' : '')} ref={ppRef} aria-label={tr("Сторінки")} onPointerDownCapture={notePopSrc}>
    <div className="pp-hd"><h2>{tr("Сторінки")}</h2><span className="pp-c">{nPages}</span><IB n="close" label={tr("Закрити панель сторінок")} onClick={closePP} /></div>
    <ol className="pp-grid" ref={thRef}>
      {d.pages.map((p, i) => { const th = thumbOf(p), dv = pgDragV, ins = dv && dv.to !== dv.from && dv.to !== dv.from + 1 ? (dv.to === i ? ' ins-b' : dv.to === i + 1 && i === nPages - 1 ? ' ins-a' : '') : ''; return (
        <li key={i} className={'pth' + (i === pi ? ' on' : '') + (dv && dv.from === i ? ' drag' : '') + ins}>
          <button className="pg" aria-current={i === pi ? 'page' : undefined} aria-label={tr("Сторінка") + ' ' + (i + 1) + ' ' + tr("з") + ' ' + nPages} aria-describedby="pp-hint"
            onClick={() => { if (Date.now() - pgClickOff.current < 500) return; goPage(i); if (tmode === 'strip') setStrip(false); }}
            onPointerDown={e => pgDown(e, i)} onPointerMove={pgMove} onPointerUp={pgUp} onPointerCancel={pgUp} onContextMenu={e => e.preventDefault()}>
            <span className="pg-im" style={{ aspectRatio: p.w + ' / ' + p.h, backgroundImage: th ? 'url(' + th + ')' : undefined }} /></button>
          <div className="pp-row"><span aria-hidden="true">{i + 1}</span><IB n="more" label={tr("Дії зі сторінкою") + ' ' + (i + 1)} popup="menu" expanded={pop === 'pgmenu' && pgT === i} onClick={() => openPgMenu(i)} /></div>
        </li>); })}
    </ol>
    <span id="pp-hint" hidden>{tr("Утримуйте й перетягніть, щоб змінити порядок, або відкрийте «Дії зі сторінкою» → «Перемістити»")}</span>
    <div className="pp-ft">
      <button className="btn-f" onClick={addPage}><EIcon n="plus" size={18} /><span>{tr("Сторінка після")} {pi + 1}</span></button>
      <IB n="paper" label={tr("Шаблон нової сторінки")} popup="dialog" expanded={pop === 'pgnew'} onClick={() => openPop('pgnew')} />
    </div>
  </aside>;
  const pgT0 = Math.min(pgT, nPages - 1), pgTp = d.pages[pgT0];
  const tplChips = (cur, onPick) => <div className="prow tplrow" role="group" aria-label={tr("Шаблон сторінки")}>{TPLS.map(k => <button key={k} className={'chip' + (cur === k ? ' on' : '')} aria-pressed={cur === k} style={{ margin: 0, minHeight: 44 }} onClick={() => onPick(k)}>{tr(TPLN[k])}</button>)}</div>;
  // ===== Меню виділення (editor-v2-spec 9): під рамкою, якщо є місце (≥ висоти меню до нижнього краю видимої частини), інакше над нею
  // (над ручкою повороту). Ніколи не перекриває плаваючу панель інструментів (ftbRef), рядок сторінок і панель Помічника поверх. =====
  // M6: вміст сторінки для скринрідера (холст сам по собі німий): фон, текстові блоки, рукопис, картинки з описом, стрічки
  const pageList = (() => {
    const out = [], nInk = page.strokes.filter(s => s.k !== 'text').length;
    if (page.img) out.push(pageHasText(page) ? tr("Фон: сторінка PDF із текстом") : tr("Фон: зображення сторінки"));
    for (const s of page.strokes) if (s.k === 'text' && s.t) out.push(tr("Текст") + ': ' + String(s.t).slice(0, 300));
    if (nInk) out.push(tr("Рукописні нотатки") + ': ' + nInk + ' ' + plural(nInk, "штрих", "штрихи", "штрихів"));
    for (const it of its) out.push(it.t === 'img' ? tr("Картинка") + ': ' + (it.alt || tr("без опису")) : openT.has(it.id) ? tr("Стрічка, відкрита") : tr("Стрічка, закрита"));
    return <ul className="vh" aria-label={tr("Вміст сторінки") + ' ' + (pi + 1)}>{out.length ? out.map((x, i) => <li key={i}>{x}</li>) : <li>{tr("Сторінка порожня")}</li>}</ul>;
  })();
  const placeMenu = (r, mw, mh, rot) => {
    const el = boxRef.current, cw0 = cvRef.current && cvRef.current.parentElement, W = fit.w * zoom, H = fit.h * zoom;
    const ox = cw0 ? cw0.offsetLeft : 0, oy = cw0 ? cw0.offsetTop : 0;
    const ovr = el ? Math.max(0, el.getBoundingClientRect().right - aiEdge()) : 0;
    const vt = el ? el.scrollTop - oy : 0, vh = el ? el.clientHeight : H, vl = el ? el.scrollLeft - ox : 0, vw = el ? Math.max(160, el.clientWidth - ovr) : W;
    // видима частина столу (не лише сторінки): меню може виходити за край сторінки на поле навколо неї
    const X0 = vl + 12, X1 = vl + vw - 12, Y0 = Math.max(0, vt) + 4, Y1 = Math.min(H, vt + vh) - 4;
    const maxW = Math.max(160, X1 - X0);
    mw = Math.min(mw, maxW);
    // прямокутники, яких меню не торкається, — у координатах полотна (.cvwrap)
    const av = chromeRects();
    const hit = (l, t) => av.some(F => l < F[2] && l + mw > F[0] && t < F[3] && t + mh > F[1]);
    const cl = l => Math.max(X0, Math.min(l, X1 - mw));
    const below = r.t + r.h + 8, above = r.t - (rot ? 58 : 0) - 8 - mh;
    const xs = [cl(r.l + r.w / 2 - mw / 2), ...av.flatMap(F => [cl(F[2]), cl(F[0] - mw)]), cl(X0), cl(X1 - mw)];
    for (const t of [below, above]) { if (t < Y0 || t + mh > Y1) continue; for (const l of xs) if (!hit(l, t)) return { left: l, top: t, maxW }; }
    // місця немає ні під, ні над — усередині рамки згори, в обхід панелі
    const t0 = Math.max(Y0, Math.min(r.t + 8, Y1 - mh));
    for (const t of [t0, Y0, Y1 - mh]) for (const l of xs) if (!hit(l, t)) return { left: l, top: t, maxW };
    return { left: xs[0], top: t0, maxW };
  };

  return (
    <div className={'nv ed' + (tmode === 'col' && thCol ? ' thl' : '') + ' tb-' + (tb.collapsed ? 'pill' : tb.edge) + (phone ? ' isph' : '') + (selOk && tool === 'lasso' ? ' selon' : '') + (tmode === 'over' && thOver ? ' ppov' : '')} ref={edRef} role="region" aria-label={tr("Редактор") + ': ' + (d.title || tr("Без назви"))}>
      {/* Верх (editor-v2-spec 1–3): рядок вкладок 48 (лише ≥560) + рядок документа 48. Інструменти — окремою плаваючою панеллю на столі. */}
      <div className="edbar" ref={barRef} onPointerDownCapture={notePopSrc}>
        {tabRow}
        <div className="edrow2">
          {!phone ? <>
            <div className="edg edl">{bLib}{bPages}<span className="edsep" aria-hidden="true" />{bUndo}{bRedo}</div>
            <div className="edg edr">{bZoom}{bShare}{bAi}{bMore}</div>
          </> : <>{bLib}{bTitle}{bTabsN}{bUndo}{bAi}{bMore}</>}
        </div>
      </div>
      {/* .edmain: на телефоні прозорий (display:contents); ≥560 — рядок «колонка мініатюр + холст» */}
      <div className="edmain" id="ed-panel" {...(tabRow ? { role: 'tabpanel', 'aria-labelledby': 'etab-' + d.id } : {})}>
      {tmode !== 'strip' && pagesPanel}
      {/* .desk — стіл: контейнер для порогів згортання панелі (@container desk) і місце, де лежить плаваюча панель */}
      <div className={'desk' + (padSide ? ' pad-' + padSide : '')} ref={deskRef}>
      <div className={'edbox' + (page.img ? ' img' : '')} ref={boxRef} onPointerDownCapture={(tmode === 'over' && thOver) || (tmode === 'strip' && strip) ? e => { e.stopPropagation(); e.preventDefault(); if (tmode === 'over') setThOver(false); else setStrip(false); } : undefined}>
        <div className="cvwrap" style={{ width: fit.w * zoom, height: fit.h * zoom }}>
          <canvas ref={cvRef} width={bufW} height={bufH} style={{ width: '100%', height: '100%', touchAction: tool === 'hand' ? 'auto' : 'none' }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={e => { if (e.pointerType !== 'touch') hideHover(); }} />
          <canvas ref={pvRef} className="cvlive" width={bufW} height={bufH} aria-hidden="true" />
          {ruler.on && (() => { const sc = (fit.w * zoom) / page.w; return (
            <div className="ruler" style={{ left: ruler.x * sc, top: ruler.y * sc, width: ruler.len * sc, transform: 'rotate(' + ruler.a + 'rad)' }}>
              <div className="rbody" />
              <div className="rh rmove" onPointerDown={e => rulerDown(e, 'move')} onPointerMove={rulerMove} onPointerUp={() => { rdrag.current = null; }} onPointerCancel={() => { rdrag.current = null; }} />
              <div className="rh rrot" onPointerDown={e => rulerDown(e, 'rot')} onPointerMove={rulerMove} onPointerUp={() => { rdrag.current = null; }} onPointerCancel={() => { rdrag.current = null; }} />
            </div>); })()}
          {tool === 'lasso' && <svg className="lassosvg" viewBox={'0 0 ' + page.w + ' ' + page.h} preserveAspectRatio="none" aria-hidden="true">
            <defs><polyline id="lasso-pl" ref={lassoRef} points="" /></defs>
            <use href="#lasso-pl" fill="none" stroke="#fff" strokeWidth={4 / scNow} strokeLinejoin="round" strokeLinecap="round" />
            <use href="#lasso-pl" fill="rgba(242,169,59,.10)" stroke="#A65F00" strokeWidth={2 / scNow} strokeDasharray={(6 / scNow) + ' ' + (5 / scNow)} strokeLinejoin="round" strokeLinecap="round" />
          </svg>}
          {selOk && (() => { const fs0 = frameStyle(), lbl = selArea ? tr("Виділено область") : selOne && selOne.t === 'img' && selOne.alt ? tr("Зображення") + ': ' + selOne.alt : tr("Виділено") + ': ' + selDesc(sel.items, selIts); return (
            <div ref={frameRef} className={'selfr' + (dragging ? ' drag' : '') + (selArea ? ' area' : '') + (!selArea && rotDown() ? ' rb' : '')} style={{ left: fs0.l, top: fs0.t, width: fs0.w, height: fs0.h, transform: fs0.r ? 'rotate(' + fs0.r + 'rad)' : undefined }} role="group" aria-label={lbl}
              {...(selArea ? {} : { tabIndex: 0, 'aria-describedby': 'sel-hint', onKeyDown: selKey, onPointerDown: e => sDown(e, 'move'), onPointerMove: sMove, onPointerUp: sUp, onPointerCancel: sUp })}>
              {!selArea && [0, 1, 2, 3].map(c => <div key={c} className={'selh h' + c} onPointerDown={e => sDown(e, 'scale', c)} onPointerMove={sMove} onPointerUp={sUp} onPointerCancel={sUp}><i /></div>)}
              {/* поворот (9): стебло 26 + коло 32 над верхньою стороною; чип кута — під час повороту */}
              {!selArea && <div className="selrot" onPointerDown={e => sDown(e, 'rot')} onPointerMove={sMove} onPointerUp={sUp} onPointerCancel={sUp} aria-hidden="true"><i /></div>}
              {dragging === 'rot' && <span className="selang" ref={angRef} aria-hidden="true">0°</span>}
            </div>); })()}
          {selOk && !dragging && !aic && (() => {
            const r = frameRect(selBox), mh = msz.h || 52, mw = msz.w || 320, mp = placeMenu(r, mw, mh, !selArea);
            const ss = sel.items, onlyTapes = !ss.length && selIts.length > 0 && selIts.every(it => it.t === 'tape'), canColor = ss.length > 0 || onlyTapes;
            const allHl = ss.length > 0 && ss.every(isHl), selPalette = allHl ? HL_INK : INK, c0 = ss.length ? (ss.find(s => !isHl(s)) || ss[0]).c : (selIts[0] && selIts[0].c) || '#C9CCD1';
            const tpOne = selOne && selOne.t === 'tape', imOne = selOne && selOne.t === 'img', aiOk = !!onAsk && !tpOne, hasTx = !!(sel.txl && sel.txl.length);
            return (
              <div ref={menuRef} className="selmenu" role="group" aria-label={selArea ? tr("Дії з виділеною областю") : tr("Дії з виділеним")} aria-describedby={selArea ? undefined : 'sel-hint'} style={{ left: mp.left, top: mp.top, maxWidth: mp.maxW }} onPointerDownCapture={notePopSrc} onKeyDown={selKey}>
                <div className="selrow">
                  {aiOk && <button ref={selAskBtn} className="selb pri" onClick={() => openInline(false)} aria-keyshortcuts="Meta+J"><EIcon n="spark" size={18} />{tr("Запитати Помічника")}</button>}
                  {aiOk && <button className="selb" onClick={() => askSel(tr("Зроби картки з виділеного"))}><EIcon n="cards" size={18} />{tr("Картки")}</button>}
                  {tpOne && <button className="selb" onClick={() => togTape(selOne.id)}><EIcon n="eye" size={18} />{openT.has(selOne.id) ? tr("Закрити") : tr("Відкрити")}</button>}
                  <button className="selb" aria-expanded={selMore === 'snap'} onClick={() => { setSelMore(selMore === 'snap' ? null : 'snap'); setSelPal(false); }}><EIcon n="camera" size={18} />{tr("Знімок")}</button>
                  {!selArea && <button className="selb" onClick={selRot90} aria-label={tr("Повернути на 90°")} title={tr("Повернути на 90°")}><EIcon n="rot" size={18} />90°</button>}
                  {selArea ? hasTx && <button className="selb" onClick={() => copyText(pdfTextOf())}><EIcon n="copy" size={18} />{tr("Копіювати текст")}</button>
                    : <button className="selb" onClick={selCopy} title="Ctrl/⌘ C"><EIcon n="copy" size={18} />{tr("Копіювати")}</button>}
                  {!selArea && <button className="selb ico" aria-label={tr("Ще дії")} title={tr("Ще дії")} aria-expanded={selMore === 'more'} onClick={() => { setSelMore(selMore === 'more' ? null : 'more'); setSelPal(false); }}><EIcon n="more" size={18} /></button>}
                </div>
                {selMore === 'snap' && <div className="selrow selrow2" role="group" aria-label={tr("Знімок")}>
                  <button className="selb" onClick={snapCopy}><EIcon n="copy" size={18} />{tr("Копіювати як зображення")}</button>
                  <button className="selb" onClick={snapShare}><EIcon n="share" size={18} />{tr("Поділитися…")}</button>
                  <button className="selb" onClick={snapInsert}><EIcon n="image" size={18} />{tr("Вставити як зображення")}</button>
                </div>}
                {selMore === 'more' && <div className="selrow selrow2" role="group" aria-label={tr("Ще дії")}>
                  {canColor && <button className="selb" aria-expanded={selPal} onClick={() => setSelPal(!selPal)}><i className="seldot" style={{ background: c0 }} />{tr("Колір")}</button>}
                  {hasTx && <button className="selb" onClick={() => copyText(pdfTextOf())}><EIcon n="copy" size={18} />{tr("Копіювати текст PDF")}</button>}
                  <button className="selb" onClick={() => { selCopy(); selDelete(); }} title="Ctrl/⌘ X"><EIcon n="cut" size={18} />{tr("Вирізати")}</button>
                  <button className="selb" onClick={selDup} title="Ctrl/⌘ D"><EIcon n="dup" size={18} />{tr("Дублювати")}</button>
                  {clipOn && <button className="selb" onClick={() => pasteClip()} title="Ctrl/⌘ V"><EIcon n="paste" size={18} />{tr("Вставити")}</button>}
                  {imOne && <button className="selb" onClick={() => pickImg(fGal, selOne.id)}><EIcon n="image" size={18} />{tr("Замінити")}</button>}
                  {imOne && <button className="selb" onClick={openAlt}><EIcon n="alt" size={18} />{selOne.alt ? tr("Змінити опис") : tr("Додати опис")}</button>}
                  {imOne && its.filter(q => q.t === 'img').length > 1 && its[0] !== selOne && <button className="selb" onClick={itBack}><EIcon n="back" size={18} />{tr("На задній план")}</button>}
                  <button className="selb wn" onClick={selDelete} title="Delete"><EIcon n="trash" size={18} />{tr("Видалити")}</button>
                </div>}
                {/* S4: одноточкова альтернатива перетягуванню й масштабу (WCAG 2.5.7): зсув на 10 px сторінки, розмір ±10 % */}
                {selMore === 'more' && <div className="selrow selrow2 selpos" role="group" aria-label={tr("Положення і розмір")}>
                  {[['left', -10, 0, "Посунути ліворуч"], ['up', 0, -10, "Посунути вгору"], ['down', 0, 10, "Посунути вниз"], ['right', 10, 0, "Посунути праворуч"]].map(([ic, dx, dy, n]) =>
                    <button key={ic} type="button" className="selb ico" aria-label={tr(n)} title={tr(n)} onClick={() => selNudge(dx, dy)}><EIcon n={ic} size={18} /></button>)}
                  <span className="tsep" aria-hidden="true" />
                  <button type="button" className="selb ico" aria-label={tr("Зменшити виділене")} title={tr("Зменшити виділене")} onClick={() => selScale(1 / 1.1)}><EIcon n="zout" size={18} /></button>
                  <button type="button" className="selb ico" aria-label={tr("Збільшити виділене")} title={tr("Збільшити виділене")} onClick={() => selScale(1.1)}><EIcon n="zin" size={18} /></button>
                </div>}
                {selPal && selMore === 'more' && (onlyTapes
                  ? <div className="ipal selpal" role="group" aria-label={tr("Колір стрічки")}>{TAPES.map(([c, , nm]) => <button key={c} className="ipc" aria-pressed={selIts.every(it => it.c === c)} aria-label={tr(nm)} title={tr(nm)} onClick={() => tapeColor(c)}><i style={{ background: c }} /></button>)}</div>
                  : <div className="ipal selpal" role="group" aria-label={tr("Колір виділеного")}>
                    {selPalette.map(([c, nm]) => <button key={c} className="ipc" aria-pressed={ss.every(s => (allHl || !isHl(s) ? s.c === c : true))} aria-label={tr(nm)} title={tr(nm)} onClick={() => selColor(c)}><i style={{ background: c }} /></button>)}
                    <label className="ipc icustom" title={tr("Свій колір")}><i /><input type="color" value={/^#[0-9a-f]{6}$/i.test(c0) ? c0 : '#000000'} onChange={e => selColor(e.target.value)} aria-label={tr("Свій колір")} /></label>
                  </div>)}
              </div>); })()}
          {pasteAt && <div className="selmenu" style={{ left: Math.max(4, pasteAt.x * scNow - 60), top: Math.max(4, pasteAt.y * scNow - 60) }}>
            <button className="selb pri" autoFocus onClick={() => pasteClip(pasteAt)}><EIcon n="paste" size={18} />{tr("Вставити")}</button>
          </div>}
          {/* текст прямо на холсті: постійно змонтоване поле (focus() синхронно з дотику), позиція — з координат сторінки */}
          <textarea ref={taRef} className="cvtext" hidden={!tin} aria-label={tr("Текст на сторінці")} placeholder={tr("Введіть текст")} rows={1} autoCapitalize="sentences"
            style={tin ? taStyle(tin, scNow) : undefined} onInput={e => autoSize(e.currentTarget)} onKeyDown={taKey} onBlur={() => { if (!tdrag.current) commitText(); }} />
          {tin && (() => {
            const st = taStyle(tin, scNow), L = parseFloat(st.left), T0 = parseFloat(st.top), W = parseFloat(st.width), H = taH || 0;
            return <>
              <div className="cvt-h mv" style={{ left: L - 22, top: T0 - 22 }} onPointerDown={e => taDown(e, 'mv')} onPointerMove={taMove} onPointerUp={taUp} onPointerCancel={taUp} onMouseDown={e => e.preventDefault()} aria-hidden="true"><i /></div>
              <div className="cvt-h wd" style={{ left: L + W - 22, top: T0 + H / 2 - 22 }} onPointerDown={e => taDown(e, 'w')} onPointerMove={taMove} onPointerUp={taUp} onPointerCancel={taUp} onMouseDown={e => e.preventDefault()} aria-hidden="true"><i /></div>
            </>; })()}
          <div ref={hovRef} className={'hovp k-' + hovK} style={hovSt} aria-hidden="true"><i /></div>
        </div>
      </div>
      {ftb}
      {aic && (() => {
        // картка Помічника: прямокутники в координатах стола — виділення (з ручкою повороту), плаваюча панель, панель Помічника поверх
        const dk = deskRef.current, dr = dk ? dk.getBoundingClientRect() : null; let anchor = null; const avoid = [];
        if (dr) {
          const fr = !aic.whole && frameRef.current ? frameRef.current.getBoundingClientRect() : null;
          // D04: виділення разом із ручками (23) і ручкою повороту (58 над рамкою або під нею, D06)
          const rb = !selArea && frameRef.current && frameRef.current.classList.contains('rb'), hp = selArea ? 0 : 23;
          if (fr) anchor = [fr.left - dr.left - hp, fr.top - dr.top - (selArea ? 0 : rb ? hp : 58), fr.right - dr.left + hp, fr.bottom - dr.top + (selArea ? 0 : rb ? 58 : hp)];
          const f = ftbRef.current && ftbRef.current.getBoundingClientRect(); if (f && f.width) avoid.push([f.left - dr.left, f.top - dr.top, f.right - dr.left, f.bottom - dr.top]);
          const pg = edRef.current && edRef.current.querySelector('.pgnav'), q = pg && getComputedStyle(pg).visibility !== 'hidden' ? pg.getBoundingClientRect() : null;
          if (q && q.width) avoid.push([q.left - dr.left, q.top - dr.top, q.right - dr.left, q.bottom - dr.top]);
          const ae = aiEdge(); if (ae < dr.right) avoid.push([ae - dr.left, 0, dr.width + 400, dr.height + 400]);
        }
        return <InlineAI key={aic.t} ctx={aic} saved={aicMem.current.get(aic.pi + ':' + (aic.whole ? 'p' : 's'))} sheet={phone} anchor={anchor} avoid={avoid} bounds={dr ? { w: dr.width, h: dr.height } : null}
          call={aiCall} onInsert={insertAiText} onContinue={continueChat} onCards={inlineCards} onClose={closeInline} onSay={say} />;
      })()}
      {tbDrag && EDGES.map(e => <div key={e} className={'dz dz-' + e + (tbDrag.hot === e ? ' hot' : '')} aria-hidden="true"><span>{tr(EDGEN[e])}</span></div>)}
      </div>
      </div>
      <span className="vh" role="status" aria-live="polite">{live}</span>
      <span id="sel-hint" hidden>{tr("Стрілки — перемістити (з Shift — на 10), + і − — змінити розмір")}</span>
      {pageList}
      {tmode === 'strip' && pagesPanel}
      {/* вибір картинки (7): галерея, камера, файли — приховані поля; click() — синхронно з дотику по пункту меню */}
      <input ref={fGal} type="file" accept="image/*" hidden onChange={onPickImg} />
      <input ref={fCam} type="file" accept="image/*" capture="environment" hidden onChange={onPickImg} />
      <input ref={fAny} type="file" accept="image/*,.heic,.heif,.png,.jpg,.jpeg,.webp,.gif" hidden onChange={onPickImg} />
      <div className="pgnav">
        <IB n="left" label={tr("Попередня сторінка")} onClick={() => goPage(pi - 1)} disabled={pi === 0} />
        <span className="pgn">{pi + 1} / {d.pages.length}</span>
        <IB n="right" label={tr("Наступна сторінка")} onClick={() => goPage(pi + 1)} disabled={pi >= d.pages.length - 1} />
        <IB n="plus" label={tr("Додати сторінку")} onClick={addPage} />
        <span className="pgz edw">{(zoom === 1 ? tr(ZN[zmode]) + ' · ' : '') + zPct + '%'}</span>
        {tapes.length > 0 && <button className="tpa" onClick={() => setAllTapes(tapesShut > 0)} aria-label={(tapesShut > 0 ? tr("Відкрити всі стрічки на сторінці") : tr("Закрити всі стрічки на сторінці")) + ', ' + tapes.length}>
          <EIcon n="eye" size={18} /><span>{tapesShut > 0 ? tr("Відкрити всі") + ' (' + tapes.length + ')' : tr("Закрити всі")}</span></button>}
      </div>
      {(() => {
        const T = typeof toast === 'string' ? (toast ? { text: toast } : null) : toast;
        return T && <div className={'edtoast' + (T.act ? ' act' : '')}>
          <span>{T.text}</span>{T.act && <button className="edtoast-b" onClick={() => T.act.run()} onPointerEnter={() => holdToast(true)} onPointerLeave={() => holdToast(false)} onFocus={() => holdToast(true)} onBlur={() => holdToast(false)}>{T.act.label}</button>}</div>;
      })()}
      <div className={'zchip' + (zchip ? ' on' : '')} style={{ top: (barRef.current ? barRef.current.offsetHeight : 52) + 12 + (!phone && !tb.collapsed && tb.edge === 'top' ? 72 : 0) }} aria-hidden="true">{zPct}%</div>
      {pop && <div className="popback" onClick={() => setPop(null)}><div className={'pop' + (pop === 'zoom' ? ' zpop' : '') + (pop === 'alltabs' && phone ? ' psheet' : '')} role="dialog" aria-modal="true" aria-label={tr(POPN[pop] || 'Ще')} onKeyDown={popKey} style={pop === 'alltabs' && phone ? undefined : popPos ? (popPos.bottom != null ? { bottom: popPos.bottom, top: 'auto', left: popPos.left, width: popPos.width, right: 'auto', margin: 0, maxHeight: 'calc(100% - ' + (popPos.bottom + 12) + 'px)' } : { top: popPos.top, left: popPos.left, width: popPos.width, right: 'auto', margin: 0, maxHeight: 'calc(100% - ' + (popPos.top + 12) + 'px)' }) : { top: 96 }} onClick={e => e.stopPropagation()}>
        {pop === 'style' && (tool === 'eraser' ? <>
          <div className="pop-t">{tr("Гумка")}</div>
          <div className="seg" role="group" aria-label={tr("Режим гумки")}>{[['stroke', 'Штрих повністю'], ['point', 'Точковий']].map(([k, n]) => <button key={k} className={er.mode === k ? 'on' : ''} aria-pressed={er.mode === k} onClick={() => upd('eraser', { mode: k })}>{tr(n)}</button>)}</div>
          <label className="srow"><span>{tr("Розмір гумки")}</span><input type="range" min="6" max="90" value={er.sizes[er.wi]} onChange={e => { const s = [...er.sizes]; s[er.wi] = +e.target.value; upd('eraser', { sizes: s }); }} /><b>{er.sizes[er.wi]}</b></label>
          <button className={'tg' + (er.hlOnly ? ' on' : '')} aria-pressed={er.hlOnly} onClick={() => upd('eraser', { hlOnly: !er.hlOnly })}><span>{tr("Лише виділювач")}<small className="tgsub">{tr("Чорнило й фігури не стираються")}</small></span><b>{er.hlOnly ? '✓' : ''}</b></button>
          {stylusTg}
        </> : <>
          <div className="pop-t">{toolLabel(ctool)}</div>
          {ctool === 'shape' && <div className="prow" role="group" aria-label={tr("Фігура")}>{SHAPES.map(k => <IB key={k} n={k} label={tr(SHAPEN[k])} on={shape === k} pressed={shape === k} onClick={() => { setShape(k); setTool('shape'); }} />)}</div>}
          {TOOLCFG[ctool].nibs.length > 1 && <div className="nibrow" role="group" aria-label={tr("Тип")}>{TOOLCFG[ctool].nibs.map(k => <button key={k} type="button" className={'nibt' + (nib === k ? ' on' : '')} aria-pressed={nib === k} title={tr(NIBN[k])} onClick={() => upd(ctool, { nib: k })}><EIcon n={'nib_' + k} size={26} /><span>{tr(NIBN[k])}</span></button>)}</div>}
          <div className="pop-l" id="pl-fav">{ctool === 'tape' ? tr("Колір стрічки") : tr("Улюблені кольори")}</div>
          <div className="prow fav-row" role="group" aria-labelledby="pl-fav">{favRow}</div>
          {!TOOLCFG[ctool].fixed && <div className="ipal" role="group" aria-label={tr("Палітра")}>
            {pal.map(([c, nm]) => <button key={c} className="ipc" aria-pressed={color === c} aria-label={tr(nm)} title={tr(nm)} onClick={() => setColor(c)}><i style={{ background: c }} /></button>)}
            <label className="ipc icustom" title={tr("Свій колір")}><i style={pal.some(x => x[0] === color) ? undefined : { background: color }} /><input type="color" value={/^#[0-9a-f]{6}$/i.test(color) ? color : '#000000'} onChange={e => setColor(e.target.value)} aria-label={tr("Свій колір")} /></label>
          </div>}
          {ctool === 'tape' && <p className="pop-n">{tr("Проведіть, щоб закрити рядок. Дотик пальцем до стрічки відкриває й закриває її; Pencil — коли вибрано «Стрічку».")}</p>}
          {ctool !== 'text' && <>
            <div className="prow" role="group" aria-label={tr("Товщина")}>{widthRow}</div>
            <label className="srow"><span>{tr("Товщина")}</span><input type="range" min="1" max={isHlTool || ctool === 'tape' ? 60 : 40} step="0.5" value={wd} onChange={e => setWv(+e.target.value)} /><b>{wd}</b></label>
          </>}
          {ctool !== 'text' && ctool !== 'shape' && ctool !== 'tape' && <label className="srow" title={tr("Прибирає тремтіння руки; більше — плавніше, але лінія трохи відстає від пера")}><span>{tr("Згладжування")}</span><input type="range" min="0" max="100" step="5" value={tc.sm != null ? tc.sm : SM_DEF} onChange={e => upd(ctool, { sm: +e.target.value })} /><b>{tc.sm != null ? tc.sm : SM_DEF}%</b></label>}
          {(ctool === 'pencil' || isHlTool) && <label className="srow"><span>{tr("Прозорість")}</span><input type="range" min="10" max="100" value={Math.round(op * 100)} onChange={e => upd(ctool, { op: +e.target.value / 100 })} /><b>{Math.round(op * 100)}%</b></label>}
          {ctool !== 'text' && <div className="wprev" aria-hidden="true"><i style={{ height: Math.max(1, Math.min(wd * (ctool === 'shape' ? 1 : 1), 40)), background: color, opacity: isHlTool || ctool === 'pencil' ? op : 1 }} /></div>}
          {isHlTool && <><button className={'tg' + (tc.straight ? ' on' : '')} aria-pressed={!!tc.straight} onClick={() => upd('hl', { straight: !tc.straight })}><span>{tr("Рівна лінія")}<small className="tgsub">{tr("Без цього: затримайте перо в кінці лінії, і вона вирівняється")}</small></span><b>{tc.straight ? '✓' : ''}</b></button></>}
          {ctool !== 'text' && ctool !== 'hl' && ctool !== 'tape' && <button className={'tg' + (ruler.on ? ' on' : '')} aria-pressed={ruler.on} onClick={toggleRuler}><span>{tr("Лінійка")}</span><b>{ruler.on ? '✓' : ''}</b></button>}
          {DRAW.includes(ctool) && stylusTg}
        </>)}
        {pop === 'zoom' && <>
          <div className="pop-t">{tr("Масштаб")}</div>
          {['width', 'page', '100'].map(m => <button key={m} className={'tg' + (zmode === m && zoom === 1 ? ' on' : '')} aria-pressed={zmode === m && zoom === 1} onClick={() => { pickZoom(m); setPop(null); }}>
            <span>{tr(ZN[m])}</span><b>{zmode === m && zoom === 1 ? '✓' : ''}</b></button>)}
          <div className="prow zrow"><IB n="zout" label={tr("Зменшити")} disabled={zoom <= zMin} onClick={() => setZoom(z => Math.max(zMin, +(z / 1.25).toFixed(3)))} />
            <span className="zpct" aria-live="polite">{zPct}%</span>
            <IB n="zin" label={tr("Збільшити")} disabled={zoom >= zMax} onClick={() => setZoom(z => Math.min(zMax, +(z * 1.25).toFixed(3)))} /></div>
        </>}
        {pop === 'more' && <>
          {/* Меню «Ще» (editor-v2-spec 3.1). Телефон: сюди ж Поділитися, Повторити, Масштаб і Сторінки */}
          {phone && <>
            <button className="emi" onClick={() => { setPop(null); share(); }}><EIcon n="share" /><span>{tr("Поділитися…")}</span></button>
            <button className={'emi' + (canRedo ? '' : ' dis')} aria-disabled={canRedo ? undefined : 'true'} onClick={() => { if (canRedo) swap(redo, hist); }}><EIcon n="redo" /><span>{tr("Повторити")}</span></button>
            <button className="emi" aria-pressed={strip} onClick={() => { togThumbs(); setPop(null); }}><EIcon n="pages" /><span>{tr("Сторінки")}</span>{strip && <EIcon n="check" size={20} />}</button>
            <div className="prow ph-z"><IB n="zout" label={tr("Зменшити")} onClick={() => setZoom(Math.max(1, +(zoom - 0.5).toFixed(1)))} /><span className="sub">{Math.round(zoom * 100)}%</span><IB n="zin" label={tr("Збільшити")} onClick={() => setZoom(Math.min(5, +(zoom + 0.5).toFixed(1)))} /></div>
          </>}
          {aiCall && <button className="emi" aria-haspopup="dialog" aria-keyshortcuts="Meta+J" onClick={() => { setPop(null); commitText(); openInline(true); }}><EIcon n="spark" /><span>{tr("Помічник на сторінці")}</span></button>}
          <button className="emi" onClick={() => { setPop(null); setExp(true); }} aria-haspopup="dialog"><EIcon n="pdf" /><span>{tr("Експорт у PDF")}</span></button>
          {!page.img && <><div className="pop-l" id="pl-tpl">{tr("Шаблон сторінки")}</div>
            {tplChips(page.tpl || 'blank', k => setTpl(pi, k, false))}</>}
          {tapes.length > 0 && <button className="emi" onClick={() => { setAllTapes(tapesShut > 0); setPop(null); }}><EIcon n="eye" /><span>{tapesShut > 0 ? tr("Стрічки: відкрити всі") + ' (' + tapes.length + ')' : tr("Стрічки: закрити всі")}</span></button>}
          <div className="mhr" aria-hidden="true" />
          {!phone && <button className="emi" aria-haspopup="menu" onClick={() => setPop('dock')}><EIcon n={EDGEI[tb.edge]} /><span>{tr("Розташування панелі")}</span><EIcon n="right" size={18} /></button>}
          <button className="emi" onClick={() => { togCollapse(); setPop(null); }}><EIcon n={tb.collapsed ? 'barExpand' : 'barCollapse'} /><span>{tb.collapsed ? tr("Розгорнути панель") : tr("Згорнути панель")}</span></button>
          <button className={'tg' + (ruler.on ? ' on' : '')} aria-pressed={ruler.on} onClick={toggleRuler}><span>{tr("Лінійка")}</span><b>{ruler.on ? '✓' : ''}</b></button>
          <button className={'tg' + (tool === 'hand' ? ' on' : '')} aria-pressed={tool === 'hand'} title={kt(tr("Рука"), 'hand')}
            onClick={() => { spaceTool.current = null; if (tool === 'hand') setTool(lastT); else { commitText(); setTool('hand'); } setPop(null); }}>
            <span>{tr("Рука")}<small className="tgsub">{tr("Гортати й масштабувати без малювання. Тимчасово — утримуйте пробіл")}</small></span><b>{tool === 'hand' ? '✓' : ''}</b></button>
          {stylusTg}
          <button className={'tg' + (tapOn ? ' on' : '')} aria-pressed={tapOn} onClick={() => { const v = !tapOn; setTapOn(v); lsSet(TAP_KEY, v ? '1' : '0'); }}><span>{tr("Дотик двома пальцями — скасувати, трьома — повторити")}</span><b>{tapOn ? '✓' : ''}</b></button>
          <button className={'tg' + (pressure ? ' on' : '')} aria-pressed={pressure} onClick={() => setPressure(!pressure)}><span>{tr("Чутливість до нажиму")}</span><b>{pressure ? '✓' : ''}</b></button>
          {d.pages.length > 1 && <button className="emi wn" onClick={() => { setPop(null); delPage(pi); }}><EIcon n="trash" /><span>{tr("Видалити сторінку")}</span></button>}
        </>}
        {pop === 'lassof' && <>
          <div className="pop-t">{tr("Ласо")}</div>
          <div className="seg" role="group" aria-label={tr("Форма ласо")}>{[['free', 'Довільне'], ['rect', 'Прямокутне']].map(([k, n]) => <button key={k} className={lmode === k ? 'on' : ''} aria-pressed={lmode === k} onClick={() => pickLmode(k)}>{tr(n)}</button>)}</div>
          <div className="pop-l">{tr("Що виділяти")}</div>
          {[['s', 'Штрихи'], ['t', 'Текст'], ['i', 'Зображення'], ['tp', 'Стрічки']].map(([k, n]) => <button key={k} className={'tg' + (lf[k] ? ' on' : '')} aria-pressed={lf[k]} onClick={() => setLfK(k, !lf[k])}>
            <span>{tr(n)}{k === 'tp' && <small className="tgsub">{tr("Дотик ласо до стрічки виділяє її завжди")}</small>}</span><b>{lf[k] ? '✓' : ''}</b></button>)}
          <p className="pop-n">{tr("Фон PDF і скана не рухається: обведіть його, щоб запитати Помічника, зробити знімок або скопіювати текст.")}</p>
          <button className="emi" onClick={() => { setPop(null); selectAll(); }}><EIcon n="selall" /><span>{tr("Виділити все")}</span></button>
        </>}
        {pop === 'alt' && <>
          <div className="pop-t">{tr("Опис зображення")}</div>
          <p className="pop-n">{tr("Коротко, що на зображенні. Опис прочитає VoiceOver, його побачить і Помічник.")}</p>
          <textarea className="alt-ta" autoFocus value={altTx} onChange={e => setAltTx(e.target.value)} rows={3} maxLength={300} aria-label={tr("Опис зображення")} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); saveAlt(); } }} />
          <div className="alt-row"><button className="btn2" onClick={() => setPop(null)}>{tr("Скасувати")}</button><button className="btn-a" onClick={saveAlt}>{tr("Зберегти")}</button></div>
        </>}
        {pop === 'dock' && <>
          <div className="pop-t" id="pl-dock">{tr("Розташування панелі")}</div>
          <div role="menu" aria-labelledby="pl-dock">
            {EDGES.map(e => <button key={e} role="menuitemradio" aria-checked={!tb.collapsed && tb.edge === e} className={'emi' + (tb.edge === e ? ' mcur' : '')} onClick={() => { setPop(null); dockTo(e); }}>
              <EIcon n={EDGEI[e]} /><span>{tr(EDGEN[e])}</span>{tb.edge === e && <EIcon n="check" size={20} />}</button>)}
            <div className="mhr" aria-hidden="true" />
            <button role="menuitem" className="emi" onClick={() => { setPop(null); togCollapse(); }}><EIcon n={tb.collapsed ? 'barExpand' : 'barCollapse'} /><span>{tb.collapsed ? tr("Розгорнути панель") : tr("Згорнути в таблетку")}</span></button>
          </div>
          <p className="pop-n">{tr("Або утримуйте захват і перетягніть панель до краю. Стрілки на клавіатурі теж переставляють панель.")}</p>
        </>}
        {pop === 'tools' && toolMenu(TB_TOOLS)}
        {pop === 'rare' && toolMenu(SLOT_T)}
        {pop === 'its' && toolMenu(IT)}
        {pop === 'image' && <div role="menu" aria-label={tr("Зображення")}>
          <button role="menuitem" className="emi" onClick={() => pickImg(fGal)}><EIcon n="gallery" /><span>{tr("Фото з галереї")}</span></button>
          <button role="menuitem" className="emi" onClick={() => pickImg(fCam)}><EIcon n="camera" /><span>{tr("Зняти камерою")}</span></button>
          <button role="menuitem" className="emi" onClick={() => pickImg(fAny)}><EIcon n="folder" /><span>{tr("З файлів")}</span></button>
          {(canClipRead || CLIP) && <button role="menuitem" className="emi" onClick={() => { setPop(null); if (canClipRead) pasteFromClipboard(); }}><EIcon n="paste" /><span>{tr("Вставити з буфера")}</span></button>}
          <p className="pop-n">{tr("Також: ⌘V вставляє скопійоване зображення.")}</p>
        </div>}
        {pop === 'pgmenu' && pgTp && <div role="menu" aria-label={tr("Сторінка") + ' ' + (pgT0 + 1)}>
          <div className="pop-t">{tr("Сторінка") + ' ' + (pgT0 + 1)}</div>
          <button role="menuitem" className="emi" onClick={() => { setPop(null); insPage(pgT0, false); }}><EIcon n="insBefore" /><span>{tr("Вставити перед")}</span></button>
          <button role="menuitem" className="emi" onClick={() => { setPop(null); insPage(pgT0, true); }}><EIcon n="insAfter" /><span>{tr("Вставити після")}</span></button>
          <button role="menuitem" className="emi" onClick={() => { setPop(null); dupPage(pgT0); }}><EIcon n="dup" /><span>{tr("Дублювати")}</span></button>
          {d.pages.some(p => !p.img) && <button role="menuitem" className="emi" aria-haspopup="dialog" onClick={() => { setTplAll(!!pgTp.img); setPop('pgtpl'); }}><EIcon n="paper" /><span>{tr("Шаблон сторінки…")}</span></button>}
          {nPages > 1 && <button role="menuitem" className="emi" aria-haspopup="dialog" onClick={() => { setMvTo(pgT0 + 1); setPop('pgmove'); }}><EIcon n="move" /><span>{tr("Перемістити…")}</span></button>}
          {nPages > 1 && <><div className="mhr" aria-hidden="true" />
            <button role="menuitem" className="emi wn" onClick={() => { setPop(null); delPage(pgT0); }}><EIcon n="trash" /><span>{tr("Видалити сторінку")}</span></button></>}
        </div>}
        {pop === 'pgtpl' && pgTp && <>
          <div className="pop-t">{tr("Шаблон сторінки")}</div>
          {tplChips(tplAll ? null : (pgTp.tpl || 'blank'), k => { setPop(null); setTpl(pgT0, k, tplAll); })}
          <div className="pop-l" id="pl-tpla">{tr("Застосувати до")}</div>
          <div className="seg" role="group" aria-labelledby="pl-tpla">{[[false, 'Ця сторінка'], [true, 'Усі сторінки']].map(([v, n]) => <button key={n} className={tplAll === v ? 'on' : ''} aria-pressed={tplAll === v} disabled={!v && !!pgTp.img} onClick={() => setTplAll(v)}>{tr(n)}</button>)}</div>
          {pgTp.img && <p className="pop-n">{tr("Сторінки PDF і фото шаблону не мають — він застосується лише до звичайних сторінок.")}</p>}
        </>}
        {pop === 'pgmove' && pgTp && <form onSubmit={e => { e.preventDefault(); setPop(null); movePage(pgT0, Math.max(1, Math.min(nPages, Number(mvTo) || 1)) - 1); }}>
          <div className="pop-t" id="pl-mv">{tr("Перемістити сторінку") + ' ' + (pgT0 + 1)}</div>
          <div className="prow zrow" role="group" aria-labelledby="pl-mv">
            <IB n="zout" label={tr("На одну позицію раніше")} soft={mvTo <= 1} onClick={() => setMvTo(v => Math.max(1, (Number(v) || 1) - 1))} />
            <label className="mvin"><span className="vh">{tr("Нова позиція")}</span><input className="pin" type="number" inputMode="numeric" min="1" max={nPages} value={mvTo} onChange={e => setMvTo(e.target.value)} aria-describedby="pl-mvr" /></label>
            <IB n="zin" label={tr("На одну позицію пізніше")} soft={mvTo >= nPages} onClick={() => setMvTo(v => Math.min(nPages, (Number(v) || 1) + 1))} />
          </div>
          <p className="pop-n" id="pl-mvr">{tr("Позиція від 1 до") + ' ' + nPages}</p>
          <div className="row" style={{ marginTop: 12 }}><button type="submit" className="btn-a" disabled={Number(mvTo) === pgT0 + 1}>{tr("Перемістити")}</button></div>
        </form>}
        {pop === 'pgnew' && <>
          <div className="pop-t">{tr("Нова сторінка після") + ' ' + (pi + 1)}</div>
          {tplChips(null, k => { setPop(null); insPage(pi, true, k); })}
          <p className="pop-n">{tr("Виберіть шаблон — сторінку буде додано одразу.")}</p>
        </>}
        {pop === 'tabmenu' && <div role="menu" aria-label={tr("Вкладка")}>
          <button role="menuitem" className="emi" onClick={() => setPop('rename')}><EIcon n="text" /><span>{tr("Перейменувати")}</span></button>
          <button role="menuitem" className="emi" onClick={() => { setPop(null); if (tabs && tabs.onShow) tabs.onShow(d); else close(); }}><EIcon n="library" /><span>{tr("Показати в Матеріалах")}</span></button>
          <button role="menuitem" className="emi" onClick={() => { setPop(null); closeTab(d.id); }}><EIcon n="close" /><span>{tr("Закрити вкладку")}</span></button>
          {tabList.length > 1 && <button role="menuitem" className="emi" onClick={() => { setPop(null); tabs.onCloseOthers(d.id); }}><EIcon n="close" /><span>{tr("Закрити інші вкладки")}</span></button>}
          {tabIdx < tabList.length - 1 && <button role="menuitem" className="emi" onClick={() => { setPop(null); tabs.onCloseRight(d.id); }}><EIcon n="close" /><span>{tr("Закрити вкладки праворуч")}</span></button>}
          {tabIdx > 0 && <button role="menuitem" className="emi" onClick={() => { setPop(null); tabs.onMove(d.id, -1); }}><EIcon n="left" /><span>{tr("Перемістити ліворуч")}</span></button>}
          {tabIdx < tabList.length - 1 && <button role="menuitem" className="emi" onClick={() => { setPop(null); tabs.onMove(d.id, 1); }}><EIcon n="right" /><span>{tr("Перемістити праворуч")}</span></button>}
        </div>}
        {pop === 'rename' && <form onSubmit={e => { e.preventDefault(); setPop(null); }}>
          <label className="pop-t" htmlFor="tab-rn">{tr("Перейменувати")}</label>
          <input id="tab-rn" className="pin" value={d.title} onChange={e => setD({ ...d, title: e.target.value })} autoComplete="off" />
          <div className="row" style={{ marginTop: 12 }}><button type="submit" className="btn-a">{tr("Готово")}</button></div>
        </form>}
        {pop === 'newtab' && (() => {
          const q = tq.trim().toLowerCase(), rec = ((tabs && tabs.recent) || []).filter(m => !q || (m.title || '').toLowerCase().includes(q)).slice(0, 8);
          return <>
            <input className="pin" type="search" value={tq} onChange={e => setTq(e.target.value)} placeholder={tr("Пошук у матеріалах")} aria-label={tr("Пошук у матеріалах")} />
            <div className="pop-l">{q ? tr("Знайдено") : tr("Нещодавні")}</div>
            {rec.length ? rec.map(m => <button key={m.id} className={'emi' + (m.id === d.id ? ' mcur' : '')} onClick={() => { setPop(null); if (m.id !== d.id && tabs) tabs.onOpen(m.id); }}>
              <EIcon n={docIcon(m.type)} /><span>{m.title || tr("Без назви")}</span>{tabList.some(x => x.id === m.id) && <small>{tr("відкрито")}</small>}</button>)
              : <p className="pop-n">{tr("Нічого не знайдено")}</p>}
            <div className="mhr" aria-hidden="true" />
            <button className="emi" onClick={() => { setPop(null); close(); }}><EIcon n="library" /><span>{tr("Усі матеріали")}</span></button>
          </>; })()}
        {pop === 'alltabs' && <>
          <div className="pop-t">{tr("Вкладки")} · {tabList.length}</div>
          {tabList.map(m => { const on = m.id === d.id; return <button key={m.id} className={'trow' + (on ? ' mcur' : '')} aria-current={on ? 'true' : undefined} onClick={() => { setPop(null); if (!on && tabs) tabs.onSwitch(m.id); }}>
            <EIcon n={docIcon(m.type)} /><span>{tabTitle(m)}</span>{on && <small>{tr("поточна")}</small>}</button>; })}
          {tabList.length > 1 && <><div className="mhr" aria-hidden="true" /><button className="emi" onClick={() => { setPop(null); tabs.onCloseOthers(d.id); }}><EIcon n="close" /><span>{tr("Закрити інші вкладки")}</span></button></>}
        </>}
      </div></div>}
      {exp && <ExportSheet doc={d} cur={pi + 1} onClose={() => setExp(false)} />}
    </div>
  );
}


// ===== Матеріали (етап 2): одна модель — папки, усередині матеріали будь-якого типу (зошит, дошка, фото, скан, текстова нотатка) =====
const DAY = 864e5;
function when(ts) {
  if (!ts) return '';
  const d = new Date(ts), t0 = new Date(); t0.setHours(0, 0, 0, 0);
  const d0 = new Date(d); d0.setHours(0, 0, 0, 0);
  const diff = Math.round((t0 - d0) / DAY);
  if (diff === 0) return tr("сьогодні");
  if (diff === 1) return tr("вчора");
  if (diff > 1 && diff < 7) return d.toLocaleDateString(loc(), { weekday: 'short' });
  return d.toLocaleDateString(loc(), { day: 'numeric', month: 'short' });
}
// Обкладинка: зошит — колір обкладинки; фото/скан/дошка — мініатюра; інакше нейтральний «папір»; нотатка — папір із початком тексту
function Cover({ m }) {
  const fav = m.fav && <span className="cv-fav" aria-hidden="true">★</span>;
  if (m.k === 'note') return <span className="cv paper" aria-hidden="true"><span className="cv-tx">{m.text.slice(0, 180)}</span>{fav}</span>;
  if (m.type === 'notebook' && m.cover) {
    const k = colorKey(m.cover);
    const st = k ? { '--cv': SOFT[k], '--sp': SOLID[k] } : { '--cv': m.cover, '--sp': m.cover };
    return <span className="cv nbk" style={st} aria-hidden="true">{fav}</span>;
  }
  const badge = m.type === 'pdf' && <span className="cv-badge">PDF</span>;
  if (m.thumb) return <span className="cv img" style={{ backgroundImage: 'url(' + m.thumb + ')' }} aria-hidden="true">{badge}{fav}</span>;
  if (badge) return <span className="cv paper" aria-hidden="true">{badge}{fav}</span>;
  return <span className={'cv paper' + (m.type === 'board' ? '' : ' lined')} aria-hidden="true">{fav}</span>;
}

const fmtMB = b => (b / 1048576).toLocaleString(loc(), { maximumFractionDigits: b < 10485760 ? 1 : 0 }) + ' ' + tr("МБ");
// Вікно (діалог) з Esc і поверненням фокусу туди, звідки відкрили
function useSheet(onClose) {
  const ret = useRef(null), cb = useRef(onClose);
  cb.current = onClose;
  useEffect(() => {
    ret.current = document.activeElement;
    const k = e => { if (e.key === 'Escape') { e.stopPropagation(); cb.current(); } };
    document.addEventListener('keydown', k);
    return () => { document.removeEventListener('keydown', k); const r = ret.current; if (r && document.contains(r) && r.focus) setTimeout(() => r.focus(), 0); };
  }, []);
}
function Progress({ label, n, m, onStop }) {
  return <>
    <progress className="pgbar" max={m || 1} value={n} aria-label={label} />
    <p className="sub pgtx" role="status" aria-live="polite">{label}: {tr("сторінка")} {Math.min(n + 1, m)} {tr("з")} {m}</p>
    <div className="row"><button className="btn2" autoFocus onClick={onStop}>{tr("Зупинити")}</button></div>
  </>;
}
// Номери сторінок «від–до» (з 1) з перевіркою. Повертає { from, to, err }
function rangeOf(f, t, total, max) {
  const a = Math.floor(Number(f)), b = Math.floor(Number(t));
  if (!a || !b || a < 1 || b < a || b > total) return { err: tr("Номери сторінок: від 1 до") + ' ' + total + '.' };
  if (max && b - a + 1 > max) return { err: tr("За один раз — до") + ' ' + max + ' ' + tr("сторінок") + '.' };
  return { from: a, to: b };
}
function RangeInputs({ id, f, t, total, onF, onT, err }) {
  return <div className="rng">
    <div className="rng-f"><label className="flab" htmlFor={id + '-f'}>{tr("Від")}</label><input id={id + '-f'} type="number" inputMode="numeric" min="1" max={total} value={f} onChange={e => onF(e.target.value)} aria-invalid={!!err} aria-describedby={err ? id + '-e' : undefined} /></div>
    <span className="rng-d" aria-hidden="true">–</span>
    <div className="rng-f"><label className="flab" htmlFor={id + '-t'}>{tr("До")}</label><input id={id + '-t'} type="number" inputMode="numeric" min="1" max={total} value={t} onChange={e => onT(e.target.value)} aria-invalid={!!err} aria-describedby={err ? id + '-e' : undefined} /></div>
    {err && <p className="hint err rng-e" id={id + '-e'} role="alert">{err}</p>}
  </div>;
}

// Експорт у PDF. doc — повний документ (з редактора, разом із незбереженими змінами) або load() — завантажити за id.
// cur — поточна сторінка (лише в редакторі).
export function ExportSheet({ doc, load, cur, onClose }) {
  const [d, setD] = useState(doc || null);
  const [scope, setScope] = useState('all');
  const [f, setF] = useState('1'), [t, setT] = useState('1');
  const [st, setSt] = useState(doc ? { ph: 'pick' } : { ph: 'load' });
  const ac = useRef(null);
  const close = () => { if (ac.current) ac.current.abort(); onClose(); };
  useSheet(close);
  useEffect(() => { if (doc) { setT(String(doc.pages.length)); return; } load().then(x => { if (!x) { setSt({ ph: 'err', msg: tr("Не вдалося відкрити документ.") }); return; } setD(x); setT(String(x.pages.length)); setSt({ ph: 'pick' }); }).catch(() => setSt({ ph: 'err', msg: tr("Не вдалося відкрити документ.") })); }, []);
  const total = d ? d.pages.length : 0;
  const rg = scope === 'range' ? rangeOf(f, t, total) : null;
  const nums = !d ? [] : scope === 'cur' ? [cur] : scope === 'range' ? (rg.err ? [] : Array.from({ length: rg.to - rg.from + 1 }, (_, i) => rg.from + i)) : d.pages.map((_, i) => i + 1);
  const name = d ? pdfName(d.title) : '';
  const go = async () => {
    if (!nums.length) return;
    const a = new AbortController(); ac.current = a;
    setSt({ ph: 'run', n: 0, m: nums.length });
    try {
      const blob = await exportPdf(d, nums, { signal: a.signal, onPage: (n, m) => setSt({ ph: 'run', n, m }) });
      if (a.signal.aborted) return;
      setSt({ ph: 'done', blob, n: nums.length, share: canSharePdf(blob, name) });
    } catch (e) {
      if (e && e.code === 'abort') { setSt({ ph: 'pick' }); return; }
      setSt({ ph: 'err', msg: tr("Не вдалося створити PDF. Можливо, забагато сторінок для пам’яті пристрою: спробуйте діапазон.") });
    }
    ac.current = null;
  };
  const share = async () => { try { await sharePdf(st.blob, name, d.title); } catch (e) { if (!e || e.name !== 'AbortError') savePdf(st.blob, name); } };
  const ios = isIOS();
  // короткі підписи, щоб на телефоні 3 кнопки вміщалися в один рядок; повна назва — для скринрідера
  const scopes = [['all', tr("Усі") + ' · ' + total, tr("Усі сторінки") + ': ' + total], ...(cur ? [['cur', tr("Поточна") + ' · ' + cur, tr("Поточна сторінка") + ': ' + cur]] : []), ['range', tr("Діапазон"), tr("Діапазон сторінок")]];
  return <div className="ov" onClick={st.ph === 'run' ? undefined : close}><div className="sheet" role="dialog" aria-modal="true" aria-labelledby="exp-t" onClick={e => e.stopPropagation()}>
    <div className="shd"><h2 id="exp-t">{tr("Експорт у PDF")}</h2><IB n="close" label={tr("Закрити")} onClick={close} /></div>
    {st.ph === 'load' && <p className="sub" role="status">{tr("Відкриваю документ…")}</p>}
    {st.ph === 'pick' && d && <>
      <p className="sub exp-n">{name}</p>
      <div className="seg" role="group" aria-label={tr("Сторінки")} style={{ marginTop: 12 }}>{scopes.map(([k, n, al], i) => <button key={k} autoFocus={i === 0} className={scope === k ? 'on' : ''} aria-pressed={scope === k} aria-label={al} onClick={() => setScope(k)}>{n}</button>)}</div>
      {scope === 'range' && <RangeInputs id="exp" f={f} t={t} total={total} onF={setF} onT={setT} err={rg && rg.err} />}
      <p className="hint" style={{ marginTop: 12 }}>{d.type === 'pdf' ? tr("Сторінки PDF разом із вашими позначками. Текст у файлі буде зображенням: його не можна виділити чи знайти пошуком.") : tr("Кожна сторінка — окрема сторінка PDF, як на екрані.")}</p>
      <div className="row" style={{ marginTop: 16 }}><button className="btn" disabled={!nums.length} onClick={go}>{tr("Експортувати")}{nums.length ? ' · ' + nums.length + ' ' + tr("с.") : ''}</button></div>
    </>}
    {st.ph === 'run' && <Progress label={tr("Експорт")} n={st.n} m={st.m} onStop={() => ac.current && ac.current.abort()} />}
    {st.ph === 'done' && <>
      <p role="status">{tr("PDF готовий")}: <b>{name}</b></p>
      <p className="sub">{st.n} {tr("с.")} · {fmtMB(st.blob.size)}</p>
      <div className="exp-a">
        {st.share && ios && <button className="btn-a" autoFocus onClick={share}>{tr("Поділитися або зберегти у Файли")}</button>}
        <button className={st.share && ios ? 'btn2' : 'btn-a'} autoFocus={!(st.share && ios)} onClick={() => savePdf(st.blob, name)}>{tr("Завантажити PDF")}</button>
        {st.share && !ios && <button className="btn2" onClick={share}>{tr("Поділитися")}</button>}
        {ios && <button className="btn2" onClick={() => openPdfTab(st.blob)}>{tr("Відкрити в новій вкладці")}</button>}
      </div>
    </>}
    {st.ph === 'err' && <><p className="hint err" role="alert">{st.msg}</p><div className="row"><button className="btn2" onClick={() => setSt(d ? { ph: 'pick' } : { ph: 'load' })} disabled={!d}>{tr("Назад")}</button></div></>}
  </div></div>;
}

function ImportSheet({ imp, setImp, onRun, onClose, onRetry }) {
  useSheet(onClose);
  const rg = imp.ph === 'range' ? rangeOf(imp.f, imp.t, imp.total, PDF_MAX_PAGES) : null;
  return <div className="ov" onClick={imp.ph === 'run' || imp.ph === 'open' ? undefined : onClose}><div className="sheet" role="dialog" aria-modal="true" aria-labelledby="imp-t" onClick={e => e.stopPropagation()}>
    <div className="shd"><h2 id="imp-t">{tr("Імпорт PDF")}</h2>{imp.ph !== 'run' && <IB n="close" label={tr("Закрити")} onClick={onClose} />}</div>
    {imp.ph === 'open' && <p className="sub" role="status" aria-live="polite">{tr("Відкриваю файл…")}</p>}
    {imp.ph === 'range' && <>
      <p>{tr("Сторінок у файлі")}: {imp.total}. {tr("За один раз можна імпортувати до 50 сторінок.")}</p>
      <p className="hint">{tr("Оберіть потрібні сторінки. Решту можна імпортувати окремим документом.")}</p>
      <RangeInputs id="imp" f={imp.f} t={imp.t} total={imp.total} onF={v => setImp({ ...imp, f: v })} onT={v => setImp({ ...imp, t: v })} err={rg.err} />
      <div className="row" style={{ marginTop: 16 }}><button className="btn" autoFocus disabled={!!rg.err} onClick={() => onRun(rg.from, rg.to)}>{tr("Імпортувати")}{rg.err ? '' : ' · ' + tr("с.") + ' ' + rg.from + '–' + rg.to}</button></div>
    </>}
    {imp.ph === 'run' && <>
      <Progress label={tr("Імпорт")} n={imp.n} m={imp.m} onStop={onClose} />
      <p className="hint">{tr("Зупинка скасує імпорт: документ не буде створено.")}</p>
    </>}
    {imp.ph === 'err' && <>
      <p className="hint err" role="alert">{tr(PDF_ERR[imp.code] || PDF_ERR.read)}</p>
      <div className="row" style={{ marginTop: 12 }}><button className="btn-a" autoFocus onClick={onRetry}>{tr("Обрати інший файл")}</button><button className="btn2" onClick={onClose}>{tr("Закрити")}</button></div>
    </>}
  </div></div>;
}
// Помилки імпорту PDF → зрозумілий текст
const PDF_ERR = {
  size: "Файл завеликий: можна до 50 МБ. Стисніть PDF або розділіть його на частини.",
  password: "PDF захищено паролем. Відкрийте його в іншій програмі, збережіть копію без пароля й спробуйте ще раз.",
  invalid: "Файл пошкоджений або це не PDF.",
  read: "Не вдалося прочитати PDF. Спробуйте інший файл.",
};

export default function Materials({ folders, notes, fview, setFview, onOpenNote, onNewNote, onFolderForm, onNoteFav, onNoteMove, onNoteDel, onStudy, folderExtra, onAsk, aiCall, aiOn, onAiClose, aiBtn, openReq, onOpenReqDone, onOpened, onEdClose }) {
  const [docs, setDocs] = useState([]);
  const [edPage, setEdPage] = useState(1);
  const [jump, setJump] = useState(null);
  const [flt, setFlt] = useState('all');
  const [favOnly, setFavOnly] = useState(false);
  const [sort, setSort] = useState('new');
  const [view, setView] = useState('grid');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState(false);
  const [menu, setMenu] = useState(false);
  const [fmenu, setFmenu] = useState(false);
  const [nb, setNb] = useState(null);
  const [ed, setEd] = useState(null);
  const [act, setAct] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState('');
  const [imp, setImp] = useState(null); // імпорт PDF: { ph: 'open' | 'range' | 'run' | 'err', ... }
  const [expId, setExpId] = useState(null); // експорт у PDF із меню матеріалу
  const wide = useWide();
  const [menuAt, setMenuAt] = useState(null), [fmAt, setFmAt] = useState(null), [actAt, setActAt] = useState(null); // поповери на iPad
  const scRef = useRef(null), imRef = useRef(null), pdfRef = useRef(null), impAc = useRef(null), impTok = useRef(null), lp = useRef(null), fired = useRef(false), retFocus = useRef(null);

  useEffect(() => { try { const v = localStorage.getItem('helper-docview'); if (v === 'list' || v === 'grid') setView(v); } catch (e) {} }, []);
  // клавіатурні скорочення з page.js (⌘N — «Новий зошит», ⌘K — пошук); під час відкритого редактора — нічого
  useEffect(() => {
    const h = e => {
      if (ed) return;
      if (e.detail === 'new') { retFocus.current = document.activeElement; setMenu(false); setNb({ title: '', cover: COVERS[0], tpl: 'lined' }); }
      if (e.detail === 'search') { const el = document.getElementById('mq-h'); if (el) { el.focus(); el.select(); } else setSearch(true); }
    };
    window.addEventListener('helper-cmd', h); return () => window.removeEventListener('helper-cmd', h);
  }, [ed]);
  const pickView = v => { setView(v); try { localStorage.setItem('helper-docview', v); } catch (e) {} };
  useEffect(() => {
    const reload = () => { listMeta().then(setDocs); };
    reload(); window.addEventListener('docs-changed', reload);
    return () => window.removeEventListener('docs-changed', reload);
  }, []);
  useEffect(() => { setFlt('all'); setFavOnly(false); }, [fview]);
  const anyOv = menu || fmenu || nb || act;
  const closeAll = () => { setMenu(false); setFmenu(false); setNb(null); if (act) closeAct(); };
  useEffect(() => {
    if (!anyOv) return;
    const onKey = e => { if (e.key === 'Escape') closeAll(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [anyOv, act]);
  useEffect(() => { if (!anyOv && retFocus.current) { const p = retFocus.current; retFocus.current = null; if (p && document.contains(p) && p.focus) p.focus(); } }, [anyOv]);

  const fids = new Set(folders.map(f => f.id));
  const fo = typeof fview === 'number' ? folders.find(f => f.id === fview) : null;
  const fid = fo ? fo.id : '';
  const mats = [
    ...docs.map(d => ({ k: 'doc', key: 'd' + d.id, id: d.id, type: d.type, title: d.title || tr(TYPES[d.type] || 'Зошит'), folder: fids.has(d.folder) ? d.folder : '', upd: d.upd || 0, created: d.created || 0, fav: !!d.fav, thumb: d.thumb, cover: d.cover, stext: typeof d.text === 'string' ? d.text : '', raw: d })),
    ...notes.filter(n => n.text && n.text.trim()).map(n => ({ k: 'note', key: 'n' + n.id, id: n.id, type: 'note', title: n.text.trim().split('\n')[0].slice(0, 60), folder: fids.has(n.folder) ? n.folder : '', upd: n.upd || n.id, created: n.id, fav: !!n.fav, text: n.text, raw: n }))
  ];
  const sorted = (l, by = sort) => { const c = [...l]; if (by === 'name') c.sort((a, b) => a.title.localeCompare(b.title, loc())); else if (by === 'created') c.sort((a, b) => b.created - a.created); else c.sort((a, b) => b.upd - a.upd); return c; };
  const countIn = id => { const s = descendants(folders, id); s.add(id); return mats.filter(m => s.has(m.folder)).length; };
  // невідомий тип (з новішої версії) рахується як фото/скан, щоб не загубився у фільтрах
  const tOk = (m, f) => f === 'all' || (f === 'img' ? (m.type === 'photo' || m.type === 'scan' || !TYPES[m.type]) : m.type === f);
  const nMat = n => n + ' ' + plural(n, "матеріал", "матеріали", "матеріалів");

  const base = fo ? mats.filter(m => m.folder === fo.id) : fview === 'all' ? mats : fview === 'fav' ? mats.filter(m => m.fav) : fview === 'loose' ? mats.filter(m => m.folder === '') : [];
  const showTools = base.length >= 6; // фільтри, сортування й вигляд — лише коли є що фільтрувати
  const eFlt = showTools ? flt : 'all', eFav = showTools && favOnly, eView = showTools ? view : 'grid';
  const cnt = {}; TFILT.forEach(([k]) => { cnt[k] = base.filter(m => tOk(m, k)).length; });
  const list = sorted(base.filter(m => tOk(m, eFlt) && (!eFav || m.fav)), showTools ? sort : 'new');
  const recents = sorted(mats, 'new').slice(0, 6);
  const recents12 = sorted(mats, 'new').slice(0, 12); // iPad: «Нещодавні» — лише останні 12, без папок і «Без папки» (I24)
  const loose = sorted(mats.filter(m => m.folder === ''), 'new');
  const top = folders.filter(f => !fids.has(f.parent));
  const subs = fo ? folders.filter(f => f.parent === fo.id) : [];
  const needle = q.trim().toLowerCase();
  // пошук: назва, текст нотатки й текстовий шар PDF (stext — сторінки через \f)
  const found = needle ? sorted(mats.filter(m => m.title.toLowerCase().includes(needle) || (m.text || '').toLowerCase().includes(needle) || (m.stext && m.stext.toLowerCase().includes(needle))), 'new') : [];
  const searching = search && !!needle && (fview == null || wide);
  const hitPage = m => (searching && m.stext ? searchPage(m.stext, needle) : 0);
  const pathIds = new Set(fo ? breadcrumb(folders, fo.id).map(f => f.id) : []);

  const dflt = type => tr(TYPES[type]) + ' ' + new Date().toLocaleDateString(loc());
  // ===== Вкладки документів (editor-v2-spec 2.3–2.4) =====
  // localStorage['helper-tabs'] = { v:1, ids, active, st:{[id]:{page,zoom,tool}} }; набір вкладок — свій на кожному пристрої.
  // Документи завантажуються лише для активної вкладки; решта — при першому перемиканні (редактор перемонтовується).
  const [tabs, setTabs] = useState({ ids: [], active: null });
  const tabSt = useRef({}), tabUsed = useRef({}), edApi = useRef(null), tabsRef = useRef(tabs), busy = useRef(false);
  tabsRef.current = tabs;
  const edCur = useRef(null); edCur.current = ed;
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    try { const s = JSON.parse(localStorage.getItem(TABS_KEY) || 'null'); if (s && s.v === 1 && Array.isArray(s.ids)) { const ids = s.ids.filter((x, i, a) => x != null && a.indexOf(x) === i).slice(0, TAB_MAX); tabSt.current = s.st && typeof s.st === 'object' ? s.st : {}; setTabs({ ids, active: ids.includes(s.active) ? s.active : ids[0] || null }); } } catch (e) {}
  }, []);
  const saveTabs = t => { const st = {}; for (const id of t.ids) if (tabSt.current[id]) st[id] = tabSt.current[id]; tabSt.current = st; try { localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, ids: t.ids, active: t.active, st })); } catch (e) {} };
  const putTabs = t => { setTabs(t); saveTabs(t); };
  const onTabSt = (id, v) => { tabSt.current = { ...tabSt.current, [id]: v }; saveTabs(tabsRef.current); };
  // показати документ у вкладці: уже відкритий — перемкнути; новий — праворуч від активної; понад TAB_MAX — закрити найдавнішу неактивну
  const showDoc = async (id, page, at) => {
    if (busy.current) return; busy.current = true;
    try {
      const ed = edCur.current;
      if (ed && ed.id === id) { if (page) setJump({ page, t: Date.now() }); return; }
      if (ed && edApi.current) await edApi.current.leave();
      const d = await getDoc(id);
      if (!d) { setMsg(tr("Не вдалося відкрити документ.")); return; }
      const t = tabsRef.current; let ids = t.ids, note = null;
      if (!ids.includes(id)) {
        ids = [...ids]; const i = at != null ? at : t.active != null && ids.includes(t.active) ? ids.indexOf(t.active) + 1 : ids.length; ids.splice(Math.min(i, ids.length), 0, id);
        if (ids.length > TAB_MAX) {
          const old = ids.filter(x => x !== id).sort((a, b) => (tabUsed.current[a] || 0) - (tabUsed.current[b] || 0))[0];
          ids = ids.filter(x => x !== old); HIST.delete(old);
          const m = docs.find(x => x.id === old), ti = (m && m.title) || tr("Без назви");
          note = { text: tr("Закрито") + ' «' + ti + '», ' + tr("щоб звільнити пам’ять"), ms: 6000, act: { label: tr("Відкрити знову"), run: () => showDoc(old) } };
        }
      }
      tabUsed.current[id] = Date.now();
      putTabs({ ids, active: id });
      const st = tabSt.current[id];
      setEdPage(page || (st && st.page) || 1); setEd(d); setNotice(note);
      if (onOpened) onOpened({ k: 'doc', id: d.id, title: d.title, type: d.type, page: page || 1 });
    } catch (e) { setMsg(tr("Не вдалося відкрити документ.")); }
    finally { busy.current = false; }
  };
  const openDoc = (x, page) => showDoc(x.id, page);
  // закрити вкладку: без підтвердження (збереження автоматичне), далі — сусідня праворуч, інакше ліворуч; після останньої — Матеріали
  const closeTab = async id => {
    const t = tabsRef.current, i = t.ids.indexOf(id); if (i < 0) return;
    const ids = t.ids.filter(x => x !== id); HIST.delete(id);
    const back = { text: tr("Вкладку закрито"), ms: 5000, act: { label: tr("Повернути"), run: () => showDoc(id, undefined, i) } };
    const ed = edCur.current;
    if (!ed || id !== ed.id) { putTabs({ ...t, ids }); setNotice({ ...back, t: Date.now() }); return; }
    if (edApi.current) await edApi.current.leave();
    if (!ids.length) { putTabs({ ids: [], active: null }); setEd(null); setJump(null); if (onEdClose) onEdClose(); return; }
    const next = ids[Math.min(i, ids.length - 1)];
    putTabs({ ids, active: t.active });
    edApi.current = null; await showDocAfterClose(next, back);
  };
  const showDocAfterClose = async (id, note) => {
    try { const d = await getDoc(id); if (!d) return; tabUsed.current[id] = Date.now(); putTabs({ ...tabsRef.current, active: id }); const st = tabSt.current[id]; setEdPage((st && st.page) || 1); setEd(d); setNotice({ ...note, t: Date.now() }); } catch (e) {}
  };
  const closeTabs = async keep => {
    const t = tabsRef.current; for (const x of t.ids) if (!keep.includes(x)) HIST.delete(x);
    putTabs({ ...t, ids: t.ids.filter(x => keep.includes(x)) });
  };
  const moveTab = (id, dir) => { const t = tabsRef.current, ids = [...t.ids], i = ids.indexOf(id), j = i + dir; if (i < 0 || j < 0 || j >= ids.length) return; ids[i] = ids[j]; ids[j] = id; putTabs({ ...t, ids }); };
  const docById = id => docs.find(x => x.id === id);
  const tabList = (ed ? (tabs.ids.includes(ed.id) ? tabs.ids : [...tabs.ids, ed.id]) : tabs.ids).map(id => { const m = ed && ed.id === id ? ed : docById(id); return m ? { id, title: m.title, type: m.type } : null; }).filter(Boolean);
  const tabsApi = {
    list: tabList,
    recent: [...docs].sort((a, b) => (b.upd || 0) - (a.upd || 0)).slice(0, 30).map(m => ({ id: m.id, title: m.title || tr(TYPES[m.type] || 'Зошит'), type: m.type })),
    onSwitch: id => showDoc(id), onOpen: id => showDoc(id), onClose: closeTab,
    onCloseOthers: id => closeTabs([id]), onCloseRight: id => { const ids = tabsRef.current.ids; closeTabs(ids.slice(0, ids.indexOf(id) + 1)); }, onMove: moveTab,
    onShow: async m => { if (edApi.current) await edApi.current.leave(); setEd(null); setJump(null); if (setFview) setFview(m.folder && fids.has(m.folder) ? m.folder : 'all'); if (onEdClose) onEdClose(); },
  };
  // Помічник: відкрити матеріал на сторінці N (посилання [с. N]); якщо цей документ уже відкритий — лише перейти на сторінку
  useEffect(() => {
    if (!openReq) return;
    if (ed && ed.id === openReq.id) setJump({ page: openReq.page, t: Date.now() });
    else openDoc({ id: openReq.id }, openReq.page);
    if (onOpenReqDone) onOpenReqDone();
  }, [openReq]);
  const start = async dd => {
    try { await saveDoc(dd, 'all'); await showDoc(dd.id, 1); }
    catch (e) { setMsg(tr("Не вдалося зберегти документ: можливо, закінчилося місце.")); }
    setMenu(false); setNb(null);
  };
  // «Створити» в «Новий зошит» — і кнопкою, і Enter у полі назви (як у «Нова папка»); захист від подвійного створення
  const nbBusy = useRef(false);
  const createNb = async () => {
    if (!nb || nbBusy.current) return; nbBusy.current = true;
    try { await start(newDoc('notebook', nb.title.trim() || dflt('notebook'), fid, nb.tpl, nb.cover)); } finally { nbBusy.current = false; }
  };
  // ===== Імпорт PDF: кожна сторінка → сторінка з растровим фоном img (як у скана) + текстовий шар page.text =====
  const fromPdf = async file => {
    if (!file) return;
    setMenu(false); setMsg('');
    if (file.size > PDF_MAX_BYTES) { setImp({ ph: 'err', code: 'size' }); return; }
    const tok = impTok.current = {};
    setImp({ ph: 'open', name: file.name });
    let o;
    try { o = await openPdf(file); } catch (e) { if (impTok.current === tok) setImp({ ph: 'err', code: e.code || 'read' }); return; }
    if (impTok.current !== tok) { try { o.pdf.destroy(); } catch (e) {} return; } // закрили, поки файл відкривався
    const base = String(file.name || '').replace(/\.pdf$/i, '').trim() || tr("PDF") + ' ' + new Date().toLocaleDateString(loc());
    if (o.numPages > PDF_MAX_PAGES) { setImp({ ph: 'range', pdf: o.pdf, total: o.numPages, base, f: '1', t: String(PDF_MAX_PAGES) }); return; }
    runPdf(o.pdf, 1, o.numPages, o.numPages, base);
  };
  const runPdf = async (pdf, from, to, total, base) => {
    const a = new AbortController(); impAc.current = a;
    setImp({ ph: 'run', n: 0, m: to - from + 1 });
    try {
      const pages = await renderPdfPages(pdf, from, to, { signal: a.signal, onPage: (n, m) => setImp({ ph: 'run', n, m }) });
      const title = from === 1 && to === total ? base : base + ' (' + tr("с.") + ' ' + from + '–' + to + ')';
      const dd = { id: newId(), type: 'pdf', title, folder: fid, cover: '', created: Date.now(), upd: Date.now(), thumb: '', fav: false, text: searchText(pages), pdf: { pages: total, from, to }, pages };
      try { dd.thumb = await makeThumb(dd); } catch (e) {}
      setImp(null);
      await start(dd);
    } catch (e) {
      if (e && e.code === 'abort') { setImp(null); setMsg(tr("Імпорт зупинено. Нічого не збережено.")); }
      else setImp({ ph: 'err', code: 'read' });
    } finally { impAc.current = null; try { pdf.destroy(); } catch (e) {} }
  };
  const closeImp = () => { impTok.current = null; if (impAc.current) impAc.current.abort(); else { if (imp && imp.pdf) { try { imp.pdf.destroy(); } catch (e) {} } setImp(null); } };
  const fromFile = async (file, type) => {
    if (!file) return;
    if (isPdf(file)) { fromPdf(file); return; } // PDF, обраний через «Імпорт фото»
    setMenu(false); setMsg(tr("Обробка зображення…"));
    try {
      const im = await prepImage(file, type === 'scan');
      await start({ id: newId(), type, title: tr(TYPES[type]) + ' ' + new Date().toLocaleDateString(loc()), folder: fid, cover: '', created: Date.now(), upd: Date.now(), thumb: '', fav: false, pages: [{ w: im.w, h: im.h, tpl: 'blank', img: im.src, strokes: [] }] });
      setMsg('');
    } catch (e) { setMsg(tr("Не вдалося обробити зображення.")); }
  };
  async function closeAct() {
    if (act && act.k === 'doc') { const m = docs.find(x => x.id === act.id); const t = (act.title || '').trim(); if (m && t && m.title !== t) { try { await putMeta({ ...m, title: t, upd: Date.now() }); } catch (e) {} } }
    setAct(null); setConfirm(false);
  }
  // з результатів пошуку PDF відкривається на сторінці, де знайдено текст
  const openM = m => { if (m.k === 'note') onOpenNote(m.id); else openDoc(m.raw, hitPage(m) || undefined); };
  const metaOf = m => { const hp = hitPage(m); return tr(TYPES[m.type] || 'Зошит') + (m.type === 'pdf' && m.raw.pageCount ? ' · ' + m.raw.pageCount + ' ' + tr("с.") : '') + (hp ? ' · ' + tr("знайдено на с.") + ' ' + hp : ' · ' + when(m.upd)); };
  const labelOf = m => m.title + ', ' + metaOf(m) + (m.fav ? ', ' + tr("в обраному") : '');
  const openAct = (m, el) => { retFocus.current = document.activeElement; setConfirm(false); setActAt(wide && el ? popAt(el) : null); setAct({ ...m }); };
  const press = m => ({
    onContextMenu: e => { e.preventDefault(); openAct(m); },
    onPointerDown: e => { if (e.pointerType === 'touch') { fired.current = false; lp.current = setTimeout(() => { fired.current = true; openAct(m); }, 550); } },
    onPointerUp: () => clearTimeout(lp.current), onPointerCancel: () => clearTimeout(lp.current),
    ...(m.k === 'doc' ? { draggable: true, onDragStart: e => { e.dataTransfer.setData('text/doc', String(m.id)); e.dataTransfer.effectAllowed = 'move'; } } : {}),
  });
  const tap = m => () => { if (fired.current) { fired.current = false; return; } openM(m); };
  const drop = target => ({
    onDragOver: e => { e.preventDefault(); e.currentTarget.classList.add('drop'); },
    onDragLeave: e => e.currentTarget.classList.remove('drop'),
    onDrop: async e => { e.preventDefault(); e.currentTarget.classList.remove('drop'); const id = Number(e.dataTransfer.getData('text/doc')); if (id) { try { await moveDoc(id, target); } catch (er) {} } },
  });
  const card = m => (
    <div key={m.key} className="mc" {...press(m)}>
      <button className="mc-o" onClick={tap(m)} aria-label={labelOf(m)}><Cover m={m} /><span className="mc-t">{m.title}</span><span className="mc-m">{metaOf(m)}</span></button>
      <button className="mc-x" onClick={e => openAct(m, e.currentTarget)} aria-label={tr("Дії") + ': ' + m.title} aria-haspopup="dialog"><EIcon n="more" size={20} /></button>
    </div>);
  const row = m => (
    <div key={m.key} className="ml" {...press(m)}>
      <button className="ml-o" onClick={tap(m)} aria-label={labelOf(m)}><Cover m={m} /><span className="ml-b"><span className="mc-t">{m.title}</span><span className="mc-m">{metaOf(m)}</span></span></button>
      <button className="mc-x" onClick={e => openAct(m, e.currentTarget)} aria-label={tr("Дії") + ': ' + m.title} aria-haspopup="dialog"><EIcon n="more" size={20} /></button>
    </div>);
  const listing = (l, v = 'grid') => (v === 'grid' ? <div className="mgrid">{l.map(card)}</div> : <div className="mlst">{l.map(row)}</div>);
  // компактна плитка папки: значок (колір, іконка, фото), назва до 2 рядків, число матеріалів
  const tile = f => { const n = countIn(f.id); return (
    <button key={f.id} className="fk" onClick={() => setFview(f.id)} aria-label={f.name + ', ' + nMat(n)} title={f.name} {...drop(f.id)}>
      <FolderGlyph color={f.color} ico={f.ico} emoji={f.icon} cover={f.cover} size={72} />
      <span className="fk-n">{f.name}</span><span className="fk-c">{n}</span>
    </button>); };
  const newTile = () => <button className="fk fk-new" onClick={newFolder}><FolderGlyph dashed size={72} /><span className="fk-n">{fo ? tr("Підпапка") : tr("Нова папка")}</span></button>;
  const tree = (list0, depth) => list0.map(f => (
    <Fragment key={f.id}>
      <button className={'sb' + (depth ? ' sub' : '')} style={depth ? { paddingLeft: 10 + depth * 16 } : undefined} aria-current={fview === f.id ? 'true' : undefined} onClick={() => setFview(f.id)} {...drop(f.id)}>
        <FolderGlyph color={f.color} ico={f.ico} emoji={f.icon} cover={f.cover} size={24} /><span className="sb-n">{f.name}</span><span className="sb-c" aria-label={nMat(countIn(f.id))}>{countIn(f.id)}</span>
      </button>
      {pathIds.has(f.id) && tree(folders.filter(x => x.parent === f.id), depth + 1)}
    </Fragment>));
  function newFolder() { onFolderForm({ name: '', color: FOLDER_COLORS[0][0], cover: '', icon: '', ico: '', parent: fid, mode: 'new' }); }
  const crumbs = fo ? breadcrumb(folders, fo.id).slice(0, -1) : [];
  const title = fo ? fo.name : fview === 'all' ? tr("Усі матеріали") : fview === 'fav' ? tr("Обране") : fview === 'loose' ? tr("Без папки") : null;
  const nLoose = mats.filter(m => m.folder === '').length;

  return (
    <div className="mat">
      <aside className="m-side" aria-label={tr("Папки")}>
        <div className="m-side-t">{tr("Матеріали")}</div>
        <button className="sb" aria-current={fview == null ? 'true' : undefined} onClick={() => setFview(null)}><EIcon n="clock" size={18} />{tr("Нещодавні")}</button>
        <button className="sb" aria-current={fview === 'all' ? 'true' : undefined} onClick={() => setFview('all')}><EIcon n="grid" size={18} /><span className="sb-n">{tr("Усі матеріали")}</span><span className="sb-c" aria-label={nMat(mats.length)}>{mats.length}</span></button>
        <button className="sb" aria-current={fview === 'loose' ? 'true' : undefined} onClick={() => setFview('loose')}><EIcon n="pages" size={18} /><span className="sb-n">{tr("Без папки")}</span><span className="sb-c" aria-label={nMat(nLoose)}>{nLoose}</span></button>
        <button className="sb" aria-current={fview === 'fav' ? 'true' : undefined} onClick={() => setFview('fav')}><EIcon n="star" size={18} />{tr("Обране")}</button>
        <div className="sb-h" aria-hidden="true">{tr("Папки")}</div>
        {tree(top, 0)}
        <button className="sb add" onClick={newFolder}><EIcon n="plus" size={18} />{tr("Нова папка")}</button>
      </aside>

      <div className="m-main">
        <header className="mhd">
          <div className="mhd-t">
            {title != null && <nav className="crumbs" aria-label={tr("Шлях")}><button onClick={() => setFview(null)} {...drop('')}>{tr("Матеріали")}</button>{crumbs.map(c => <Fragment key={c.id}><span aria-hidden="true">›</span><button onClick={() => setFview(c.id)} {...drop(c.id)}>{c.name}</button></Fragment>)}<span aria-hidden="true">›</span></nav>}
            <h1 title={title != null ? title : undefined}>{title != null ? title : <><span className="phone-only">{tr("Матеріали")}</span><span className="wide-only">{tr("Нещодавні")}</span></>}</h1>
          </div>
          <div className="mhd-a">
            {fview == null && <button className="ibtn mq-ic" onClick={() => setSearch(!search)} aria-pressed={search} aria-label={tr("Пошук")} title={tr("Пошук")}><EIcon n="search" size={20} /></button>}
            <button className="btn-a mcreate" onClick={e => { retFocus.current = document.activeElement; setMenuAt(wide ? popAt(e.currentTarget) : null); setMenu(true); }} aria-haspopup="dialog"><EIcon n="plus" size={18} />{tr("Створити")}</button>
            {fo && <button className="ibtn" onClick={e => { retFocus.current = document.activeElement; setFmAt(wide ? popAt(e.currentTarget) : null); setFmenu(true); }} aria-label={tr("Дії з папкою")} title={tr("Дії з папкою")} aria-haspopup="dialog"><EIcon n="more" size={20} /></button>}
            {aiBtn}
          </div>
          {/* поле пошуку — окремий елемент шапки: у xl — у першому рядку між назвою й діями, у m/l — другим рядком (spec 3.1, 6; D1) */}
          {wide && <div className="mq" role="search"><EIcon n="search" size={20} /><label className="vh" htmlFor="mq-h">{tr("Пошук у матеріалах")}</label>
            <input id="mq-h" type="search" placeholder={tr("Пошук у матеріалах")} value={q} onChange={e => { setQ(e.target.value); setSearch(true); }} onKeyDown={e => { if (e.key === 'Escape') { setQ(''); setSearch(false); } }} />
            {q && <button className="mq-x" onClick={() => { setQ(''); setSearch(false); }} aria-label={tr("Очистити пошук")}><EIcon n="close" size={18} /></button>}</div>}
        </header>
        {msg && <p className="sub mmsg" role="status">{msg}</p>}

        {fview == null && search && <div className="msearch">
          <label className="vh" htmlFor="mq">{tr("Пошук матеріалів")}</label>
          <input id="mq" type="search" autoFocus placeholder={tr("Пошук матеріалів")} value={q} onChange={e => setQ(e.target.value)} />
          <button className="btn2" onClick={() => { setSearch(false); setQ(''); }}>{tr("Скасувати")}</button>
        </div>}

        {searching && wide && <section className="msec mres" aria-labelledby="m-res"><h2 className="msh-t" id="m-res">{tr("Результати")}: {found.length}</h2>{found.length ? listing(found, 'list') : <p className="mempty">{tr("Нічого не знайдено за")} «{q.trim()}»</p>}</section>}
        {fview == null && !(searching && wide) && (needle && !wide ? <section className="msec" aria-label={tr("Результати пошуку")}>{found.length ? listing(found) : <p className="mempty">{tr("Нічого не знайдено.")}</p>}</section> : <>
          {/* G-34: на iPad папки в «Нещодавні» не показуються — порожній стан, коли немає матеріалів */}{!mats.length && (!folders.length || wide) && <div className="mempty mempty-card"><p>{tr("Тут будуть ваші зошити, дошки, нотатки й фото.")}</p><p className="sub">{tr("Створіть перший матеріал або папку.")}</p><button className="btn2" onClick={e => { retFocus.current = document.activeElement; setMenuAt(wide ? popAt(e.currentTarget) : null); setMenu(true); }} aria-haspopup="dialog"><EIcon n="plus" size={18} />{tr("Створити")}</button></div>}
          {recents.length > 0 && <section className="msec" aria-labelledby="m-rec">
            <div className="msh phone-only"><h2 className="msh-t" id="m-rec">{tr("Нещодавні")}</h2><button className="lnk" onClick={() => setFview('all')}>{tr("Усі")}</button></div>
            <div className="mrow phone-only">{recents.map(card)}</div>
            <div className="wide-only"><div className="msh m-reclnk"><span className="flex1" /><button className="lnk" onClick={() => setFview('all')}>{tr("Усі матеріали")}</button></div>{listing(recents12)}</div>
          </section>}
          {folders.length > 0 && <section className="msec m-fold" aria-labelledby="m-fold">
            <div className="msh"><h2 className="msh-t" id="m-fold">{tr("Папки")}</h2></div>
            <div className="fkgrid">{top.map(tile)}{newTile()}</div>
          </section>}
          {!folders.length && mats.length > 0 && <button className="fnew" onClick={newFolder}><EIcon n="plus" size={16} />{tr("Нова папка")}</button>}
          {loose.length > 0 && folders.length > 0 && <section className="msec m-loose" aria-labelledby="m-loose">
            <div className="msh"><h2 className="msh-t" id="m-loose">{tr("Без папки")}</h2></div>
            {listing(loose)}
          </section>}
        </>)}

        {title != null && !(searching && wide) && <>
          {subs.length > 0 && <div className="fkgrid msub" role="group" aria-label={tr("Підпапки")}>{subs.map(tile)}</div>}
          {showTools && <div className="mtools">
            <div className="mt-types" role="group" aria-label={tr("Тип матеріалу")}>
              {TFILT.filter(([k]) => k === 'all' || cnt[k] > 0).map(([k, n]) => <button key={k} className="pill" aria-pressed={eFlt === k} onClick={() => setFlt(k)}>{tr(n)} · {cnt[k]}</button>)}
            </div>
            <div className="mt-more">
              {fview !== 'fav' && <button className="pill" aria-pressed={favOnly} onClick={() => setFavOnly(!favOnly)}><span aria-hidden="true">★ </span>{tr("Обране")}</button>}
              <span className="flex1" />
              <label className="vh" htmlFor="msort">{tr("Сортування")}</label>
              <select id="msort" className="msort" value={sort} onChange={e => setSort(e.target.value)}><option value="new">{tr("Спершу нові")}</option><option value="created">{tr("Спершу створені")}</option><option value="name">{tr("За назвою")}</option></select>
              <div className="mview" role="group" aria-label={tr("Вигляд")}>
                <button className="ibtn" aria-pressed={view === 'grid'} onClick={() => pickView('grid')} aria-label={tr("Сітка")} title={tr("Сітка")}><EIcon n="grid" size={20} /></button>
                <button className="ibtn" aria-pressed={view === 'list'} onClick={() => pickView('list')} aria-label={tr("Список")} title={tr("Список")}><EIcon n="list" size={20} /></button>
              </div>
            </div>
          </div>}
          {list.length ? listing(list, eView)
            : <div className="mempty"><p>{base.length ? tr("Нічого не знайдено.") : fview === 'fav' ? tr("Тут поки нічого немає.") : tr("У цій папці поки нічого немає.")}</p>
              <p className="sub">{base.length ? '' : fview === 'fav' ? tr("Позначте матеріал зірочкою в меню «⋯», і він з’явиться тут.") : tr("Створіть зошит, нотатку або імпортуйте фото.")}</p>
              {fo && !base.length && <button className="btn2" onClick={e => { retFocus.current = document.activeElement; setMenuAt(wide ? popAt(e.currentTarget) : null); setMenu(true); }} aria-haspopup="dialog"><EIcon n="plus" size={18} />{tr("Створити тут")}</button>}</div>}
          {fo && folderExtra && folderExtra(fo.id)}
          {fo && base.length > 0 && <div className="mhint">
            <p>{tr("З матеріалів цієї папки можна зробити картки або тест")}</p>
            <div className="mhint-a"><button className="btn2" onClick={() => onStudy('cards', fo)}>{tr("Зробити картки")}</button><button className="btn-a" onClick={() => onStudy('test', fo)}>{tr("Скласти тест")}</button></div>
          </div>}
        </>}
      </div>

      <Layer>
      {/* один вхід створення: FAB на телефоні, «Створити» в шапці на iPad — те саме меню */}
      <button className="fab phone-only" onClick={() => { retFocus.current = document.activeElement; setMenu(true); }} aria-label={tr("Створити: зошит, дошку, нотатку, імпорт фото чи PDF або папку")} title={tr("Створити")} aria-haspopup="dialog"><EIcon n="plus" size={26} /></button>
      <input ref={scRef} type="file" accept="image/*" capture="environment" className="hidefile" onChange={e => { fromFile(e.target.files && e.target.files[0], 'scan'); e.target.value = ''; }} />
      <input ref={imRef} type="file" accept="image/*,application/pdf,.pdf" className="hidefile" onChange={e => { fromFile(e.target.files && e.target.files[0], 'photo'); e.target.value = ''; }} />
      <input ref={pdfRef} type="file" accept="application/pdf,.pdf" className="hidefile" data-testid="pdf-input" onChange={e => { fromPdf(e.target.files && e.target.files[0]); e.target.value = ''; }} />

      {menu && <Menu at={menuAt} onClose={() => setMenu(false)} labelledBy="mk-title" cls={menuAt ? 'mk' : ''}>
        <div className="shd"><h2 id="mk-title">{fo ? tr("Створити в «") + fo.name + '»' : tr("Створити")}</h2><IB n="close" label={tr("Закрити")} onClick={() => setMenu(false)} /></div>
        <button autoFocus onClick={() => { setMenu(false); setNb({ title: '', cover: COVERS[0], tpl: 'lined' }); }}>{tr("Зошит")}<small>{tr("Обкладинка, сторінки з лінійкою, клітинкою чи крапками")}</small></button>
        <button onClick={() => start(newDoc('board', dflt('board'), fid, 'blank'))}>{tr("Дошка")}<small>{tr("Велике вільне полотно")}</small></button>
        <button onClick={() => { setMenu(false); onNewNote(false); }}>{tr("Текстова нотатка")}<small>{tr("Звичайний текст; з неї можна скласти тест")}</small></button>
        <button onClick={() => imRef.current && imRef.current.click()}>{tr("Імпорт фото")}<small>{tr("З галереї, файлів або камери")}</small></button>
        <button onClick={() => pdfRef.current && pdfRef.current.click()}>{tr("Імпорт PDF")}<small>{tr("Конспект, підручник, методичка: до 50 сторінок і 50 МБ")}</small></button>
        <button onClick={() => scRef.current && scRef.current.click()}>{tr("Сканувати")}<small>{tr("Фото з вирівнюванням яскравості, як скан")}</small></button>
        <button onClick={() => { setMenu(false); newFolder(); }}>{fo ? tr("Підпапка") : tr("Папка")}<small>{fo ? tr("Нова папка всередині цієї") : tr("Для предмета або теми")}</small></button>
      </Menu>}

      {fmenu && fo && <Menu at={fmAt} onClose={() => setFmenu(false)} labelledBy="fm-title">
        <div className="shd"><h2 id="fm-title">{fo.name}</h2><IB n="close" label={tr("Закрити")} onClick={() => setFmenu(false)} /></div>
        {[['look', "Змінити вигляд"], ['name', "Перейменувати"], ['move', "Перемістити"], ['delete', "Видалити"]].map(([mode, n], i) => <button key={mode} autoFocus={i === 0} className={mode === 'delete' ? 'danger-t' : ''} onClick={() => { setFmenu(false); onFolderForm({ ...fo, mode }); }}>{tr(n)}</button>)}
      </Menu>}

      {nb && <div className={'ov' + (wide ? ' ovt' : '')} onClick={() => setNb(null)}><div className={'sheet' + (wide ? ' fsh' : '')} role="dialog" aria-modal="true" aria-labelledby="nb-title" onClick={e => e.stopPropagation()}>
        {wide ? <div className="fhd"><button className="fhd-b" onClick={() => setNb(null)}>{tr("Скасувати")}</button><h2 id="nb-title">{tr("Новий зошит")}</h2><button className="fhd-b pri" onClick={createNb}>{tr("Створити")}</button></div>
          : <div className="shd"><h2 id="nb-title">{tr("Новий зошит")}</h2><IB n="close" label={tr("Закрити")} onClick={() => setNb(null)} /></div>}
        <div className={wide ? 'fbody' : undefined} style={wide ? undefined : { display: 'contents' }}>
        <label className="flab" htmlFor="nb-name">{tr("Назва (необов’язково)")}</label>
        <input id="nb-name" style={{ marginTop: 6 }} autoFocus value={nb.title} onChange={e => setNb({ ...nb, title: e.target.value })} enterKeyHint="done"
          onKeyDown={e => { if (e.key === 'Enter' && !e.repeat && !e.nativeEvent.isComposing) { e.preventDefault(); createNb(); } }} />
        <div className="flab" id="nb-cov" style={{ marginTop: 14 }}>{tr("Обкладинка")}</div>
        <div className="sw" role="group" aria-labelledby="nb-cov" style={{ marginTop: 8 }}>{PALETTE_C.map(([c, k, n]) => <button key={c} className={'swatch' + (nb.cover === c ? ' on' : '')} style={{ background: SOLID[k] }} onClick={() => setNb({ ...nb, cover: c })} aria-pressed={nb.cover === c} aria-label={tr(n)} />)}</div>
        <div className="flab" id="nb-pap" style={{ marginTop: 14 }}>{tr("Папір")}</div>
        <div className="seg" role="group" aria-labelledby="nb-pap" style={{ marginTop: 8 }}>{[['blank', tr("Чиста")], ['lined', tr("У лінійку")], ['grid', tr("Клітинка")], ['dots', tr("Крапки")]].map(([k, n]) => <button key={k} className={nb.tpl === k ? 'on' : ''} aria-pressed={nb.tpl === k} onClick={() => setNb({ ...nb, tpl: k })}>{n}</button>)}</div>
        {!wide && <div className="row" style={{ marginTop: 16 }}><button className="btn" onClick={createNb}>{tr("Створити")}</button></div>}
        </div>
      </div></div>}

      {act && <Menu at={actAt} onClose={closeAct} labelledBy="act-title">
        <div className="shd"><h2 id="act-title">{tr(TYPES[act.type] || 'Зошит')}</h2><IB n="close" label={tr("Закрити")} onClick={closeAct} /></div>
        {act.k === 'doc' ? <><label className="vh" htmlFor="act-name">{tr("Назва")}</label><input id="act-name" value={act.title} onChange={e => setAct({ ...act, title: e.target.value })} style={{ marginBottom: 10 }} /></> : <p className="act-nt">{act.title}</p>}
        <button autoFocus onClick={() => { const x = act; closeAct(); openM(x); }}>{tr("Відкрити")}</button>
        <button aria-pressed={act.fav} onClick={async () => {
          const fav = !act.fav;
          if (act.k === 'note') { onNoteFav(act.id); setAct({ ...act, fav }); return; }
          const m = docs.find(x => x.id === act.id); if (!m) return; try { await putMeta({ ...m, fav }); setAct({ ...act, fav }); } catch (e) {}
        }}>{act.fav ? tr("★ Прибрати з обраного") : tr("☆ Додати в обране")}</button>
        {act.k === 'doc' && <button aria-haspopup="dialog" onClick={() => { const id = act.id; closeAct(); setExpId(id); }}>{tr("Експорт у PDF")}</button>}
        {act.k === 'doc' && <button onClick={async () => { try { await duplicateDoc(act.id); } catch (e) { setMsg(tr("Не вдалося дублювати: можливо, закінчилося місце.")); } setAct(null); }}>{tr("Дублювати")}</button>}
        <label className="flab" htmlFor="act-fold">{tr("Папка")}</label>
        <select id="act-fold" value={act.folder === '' || act.folder == null ? '' : act.folder} style={{ margin: '6px 0 8px' }}
          onChange={async e => {
            const f = e.target.value === '' ? '' : Number(e.target.value);
            if (act.k === 'note') { onNoteMove(act.id, f); setAct({ ...act, folder: f }); return; }
            const m = docs.find(x => x.id === act.id); if (!m) return; try { await putMeta({ ...m, folder: f }); setAct({ ...act, folder: f }); } catch (er) {}
          }}>
          <option value="">{tr("Без папки")}</option>{folders.map(f => <option key={f.id} value={f.id}>{folderPath(folders, f.id)}</option>)}</select>
        <button className={confirm ? 'danger' : 'danger-t'} onClick={async () => {
          if (!confirm) { setConfirm(true); return; }
          if (act.k === 'note') onNoteDel(act.id); else { try { await delDoc(act.id); } catch (e) {} }
          setAct(null); setConfirm(false);
        }}>{confirm ? tr("Підтвердити видалення") : tr("Видалити")}</button>
        <button onClick={closeAct}>{tr("Готово")}</button>
      </Menu>}

      {imp && <ImportSheet imp={imp} setImp={setImp} onRun={(f, t) => { const x = imp; runPdf(x.pdf, f, t, x.total, x.base); }} onClose={closeImp} onRetry={() => { setImp(null); pdfRef.current && pdfRef.current.click(); }} />}
      {expId != null && <ExportSheet load={() => getDoc(expId)} onClose={() => setExpId(null)} />}
      {ed && <Editor key={ed.id} doc={ed} startPage={edPage} jump={jump} onAsk={onAsk} aiCall={aiCall} aiOn={aiOn} onAiClose={onAiClose} onSave={(d, dirty) => saveDoc(d, dirty)}
        tabs={tabsApi} tabSt={tabSt.current[ed.id]} onTabSt={onTabSt} notice={notice} apiRef={edApi}
        onClose={() => { setEd(null); setJump(null); setNotice(null); if (onEdClose) onEdClose(); }} />}
      </Layer>
    </div>
  );
}
