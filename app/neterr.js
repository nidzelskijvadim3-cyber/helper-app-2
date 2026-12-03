// Класифікація помилок мережевих запитів (без залежностей від браузера — покрито scripts/sw.test.mjs).
// Мережеву помилку позначаємо там, де вона виникає (навколо самого fetch): code = 'net'.
// Будь-яка інша помилка, зокрема TypeError із власного коду синхронізації, — справжня помилка, а не «немає мережі».

export const NET = 'net';

// Обгортка fetch: збій мережі (TypeError «Failed to fetch» / «Load failed») → Error з code 'net'. AbortError не чіпаємо.
export async function netFetch(url, opts, f = fetch) {
  try { return await f(url, opts); }
  catch (e) {
    if (e && e.name === 'AbortError') throw e;
    const n = new Error((e && e.message) || 'Network error'); n.code = NET; n.cause = e; throw n;
  }
}

export const isNetErr = e => !!e && e.code === NET;

// Стан синхронізації після помилки: 'offline' — лише для позначеної мережевої помилки, інакше 'error' (червона крапка).
export const syncStateOf = e => (isNetErr(e) ? 'offline' : 'error');
