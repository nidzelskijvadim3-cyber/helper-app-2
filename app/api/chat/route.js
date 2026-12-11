import Anthropic from '@anthropic-ai/sdk';

export const maxDuration = 60;

// Модель задаётся змінною ANTHROPIC_MODEL; за замовчуванням Claude Haiku 5.5.
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';

// Глибина міркувань: швидкі режими (чат, швидке додавання) — low; тести й перевірка — medium.
const EFFORT = { chat: 'low', parse: 'low', tutor: 'low', explain: 'low', inline: 'low', quiz: 'medium', grade: 'medium' };

// Підпис перед кожним зображенням (наприклад «с. 4»): m.imageLabels[i] відповідає m.images[i].
const labelOf = (m, i) => (Array.isArray(m.imageLabels) && m.imageLabels[i] ? String(m.imageLabels[i]).slice(0, 80) : '');

// data:image/png;base64,... → блок зображення Claude.
function imageBlock(url) {
  const s = String(url);
  const mediaType = (s.match(/^data:([^;]+)/) || [])[1] || 'image/jpeg';
  return { type: 'image', source: { type: 'base64', media_type: mediaType, data: s.split(',')[1] || '' } };
}

// Повідомлення застосунку {role, text, images} → формат Messages API.
function toClaudeMessages(messages) {
  const out = messages
    .map(m => {
      const role = m.role === 'user' ? 'user' : 'assistant';
      const text = String(m.text || '').trim();
      const images = role === 'user' ? (m.images || []) : [];
      if (!text && !images.length) return null;
      if (!images.length) return { role, content: text };
      const blocks = [];
      images.forEach((u, i) => { const l = labelOf(m, i); if (l) blocks.push({ type: 'text', text: l + ':' }); blocks.push(imageBlock(u)); });
      return { role, content: [...blocks, { type: 'text', text: text || 'Опиши зображення.' }] };
    })
    .filter(Boolean);
  // Розмова має починатися з повідомлення користувача.
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

// Системний промпт → блоки: незмінні інструкції (кешуються, prompt caching) + мінливий стан застосунку окремо.
const STATE_MARK = '\nСтан застосунку (JSON): ';
function systemBlocks(system) {
  const i = system.indexOf(STATE_MARK);
  if (i < 0) return [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }];
  return [{ type: 'text', text: system.slice(0, i), cache_control: { type: 'ephemeral' } }, { type: 'text', text: system.slice(i + 1) }];
}
// Кеш промпту — лише там, де незмінна частина повторюється (чат, швидке додавання, репетитор); квіз і пояснення щоразу інші.
const CACHED = new Set(['chat', 'parse', 'tutor']);
const claudeParams = (system, messages, mode) => ({
  model: MODEL,
  max_tokens: 16000,
  system: CACHED.has(mode) ? systemBlocks(system) : system,
  output_config: { effort: EFFORT[mode] || 'low' },
  messages,
});

// Потоковий Claude: повертає ReadableStream тексту, щойно прийшов перший шматок відповіді.
// Помилка чи порожня відповідь ДО першого тексту → кидаємо, і маршрут переходить до запасного ШІ звичайним запитом.
// Таймаут SDK рахує лише до заголовків відповіді, тож для потоку свої межі: перший текст за 20 с (інакше — запасний ШІ),
// увесь потік — 50 с (maxDuration 60). Відміна клієнтом (reqSignal, cancel) зупиняє запит до Anthropic.
const FIRST_MS = Number(process.env.AI_FIRST_MS) || 20000, TOTAL_MS = 50000; // AI_FIRST_MS — лише для тестів
// budget — скільки мс лишилось у межах maxDuration (якщо цей ШІ запасний, частину часу вже витратив попередній)
async function claudeStream(system, messages, mode, reqSignal, budget = TOTAL_MS) {
  const client = new Anthropic({ maxRetries: 1, timeout: 25000 });
  const ac = new AbortController();
  const abort = () => ac.abort();
  if (reqSignal) { if (reqSignal.aborted) abort(); else reqSignal.addEventListener('abort', abort, { once: true }); }
  const firstT = setTimeout(abort, Math.min(FIRST_MS, budget)), totalT = setTimeout(abort, Math.min(TOTAL_MS, budget));
  const done_ = () => { clearTimeout(firstT); clearTimeout(totalT); if (reqSignal) reqSignal.removeEventListener('abort', abort); };
  const stream = client.messages.stream(claudeParams(system, messages, mode), { signal: ac.signal });
  const it = stream[Symbol.asyncIterator]();
  let first = '';
  try {
    for (;;) {
      const { value, done } = await it.next();
      if (done) break;
      if (value.type === 'content_block_delta' && value.delta.type === 'text_delta' && value.delta.text) { first = value.delta.text; break; }
    }
  } catch (e) { done_(); if (e instanceof Anthropic.APIUserAbortError) throw new Error('немає відповіді за ' + FIRST_MS / 1000 + ' с'); throw e; }
  clearTimeout(firstT);
  if (!first) { done_(); const fm = await stream.finalMessage().catch(() => null); throw new Error(fm && fm.stop_reason === 'refusal' ? 'запит відхилено політикою безпеки' : 'порожня відповідь'); }
  const enc = new TextEncoder();
  return new ReadableStream({
    async start(ctrl) {
      ctrl.enqueue(enc.encode(first));
      try {
        for (;;) {
          const { value, done } = await it.next();
          if (done) break;
          if (value.type === 'content_block_delta' && value.delta.type === 'text_delta') ctrl.enqueue(enc.encode(value.delta.text));
        }
        ctrl.close();
      } catch (e) {
        if (e instanceof Anthropic.APIUserAbortError) { try { ctrl.close(); } catch (er) {} return; } // зупинено користувачем або за часом
        console.error('Claude stream error:', e); try { ctrl.error(e); } catch (er) {}
      } finally { done_(); }
    },
    cancel() { abort(); },
  });
}

async function claude(system, messages, mode) {
  // Читає ANTHROPIC_API_KEY із середовища. Одна повторна спроба й таймаут 25 с,
  // щоб за потреби встигнути перейти до запасного ШІ в межах maxDuration.
  const client = new Anthropic({ maxRetries: 1, timeout: 25000 });
  const response = await client.messages.create(claudeParams(system, messages, mode));
  if (response.stop_reason === 'refusal') return { ok: false, err: 'запит відхилено політикою безпеки' };
  const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('');
  if (!text) return { ok: false, err: response.stop_reason === 'max_tokens' ? 'відповідь задовга' : 'порожня відповідь' };
  return { ok: true, text };
}

// Запасні ШІ (працюють, поки немає ключа Claude або якщо Claude недоступний).
function withTimeout(ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, done: () => clearTimeout(t) };
}

async function deepseek(system, appMessages, json = true, ms = 25000) {
  const key = process.env.DEEPSEEK_API_KEY;
  const hasImages = appMessages.some(m => m.images && m.images.length);
  const model = hasImages ? (process.env.DEEPSEEK_VISION_MODEL || process.env.DEEPSEEK_MODEL || 'deepseek-flash') : (process.env.DEEPSEEK_MODEL || 'deepseek-flash');
  const to = withTimeout(ms);
  try {
    const r = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      signal: to.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model,
        stream: false,
        max_tokens: 8192, // тест на 30 питань із поясненнями не вміщується в ліміт за замовчуванням
        ...(json ? { response_format: { type: 'json_object' } } : {}),
        messages: [{ role: 'system', content: system }].concat(appMessages.map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.images && m.images.length ? [{ type: 'text', text: m.text }].concat(...m.images.map((u, i) => (labelOf(m, i) ? [{ type: 'text', text: labelOf(m, i) + ':' }] : []).concat([{ type: 'image_url', image_url: { url: u } }]))) : m.text })))
      })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, err: (d.error && d.error.message) || ('HTTP ' + r.status) };
    const t = d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content;
    if (t && t.trim()) return { ok: true, text: t };
    // JSON-режим DeepSeek інколи повертає порожній content — повторюємо один раз без нього (промпт і так просить JSON).
    if (json) { to.done(); return deepseek(system, appMessages, false, 12000); } // коротший таймаут: усе разом має вкластися в maxDuration 60 с
    return { ok: false, err: 'порожня відповідь' };
  } catch (e) {
    return { ok: false, err: e.name === 'AbortError' ? 'немає відповіді за ' + ms / 1000 + ' с' : 'немає зв’язку' };
  } finally { to.done(); }
}

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/';
const geminiModel = () => process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const geminiBody = (system, appMessages) => JSON.stringify({
  systemInstruction: { parts: [{ text: system }] },
  contents: appMessages.map(m => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.text }].concat(...(m.images || []).map((u, i) => (labelOf(m, i) ? [{ text: labelOf(m, i) + ':' }] : []).concat([{ inlineData: { mimeType: (String(u).match(/^data:([^;]+)/) || [])[1] || 'image/jpeg', data: String(u).split(',')[1] } }]))) })),
  generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 8192 }
});
const geminiText = d => ((d && d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || []).map(p => p.text || '').join('');

// Потоковий Gemini (streamGenerateContent, SSE): ті самі межі часу, що й у claudeStream.
// Помилка (зокрема ліміт безкоштовного рівня, 429) до першого тексту → кидаємо, маршрут переходить до запасного ШІ.
async function geminiStream(system, appMessages, reqSignal, budget = TOTAL_MS) {
  const ac = new AbortController();
  const abort = () => ac.abort();
  if (reqSignal) { if (reqSignal.aborted) abort(); else reqSignal.addEventListener('abort', abort, { once: true }); }
  const firstT = setTimeout(abort, Math.min(FIRST_MS, budget)), totalT = setTimeout(abort, Math.min(TOTAL_MS, budget));
  const done_ = () => { clearTimeout(firstT); clearTimeout(totalT); if (reqSignal) reqSignal.removeEventListener('abort', abort); };
  let reader, buf = '';
  const dec = new TextDecoder();
  // наступний шматок тексту з SSE ('' — подія без тексту, null — кінець потоку)
  const next = async () => {
    for (;;) {
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        let d; try { d = JSON.parse(line.slice(5)); } catch (e) { continue; }
        if (d.error) throw new Error(d.error.message || 'помилка Gemini');
        return geminiText(d);
      }
      const { value, done } = await reader.read();
      if (done) { buf += dec.decode(); if (!buf.trim()) return null; buf += '\n'; continue; }
      buf += dec.decode(value, { stream: true });
    }
  };
  let first = '';
  try {
    const r = await fetch(GEMINI_URL + geminiModel() + ':streamGenerateContent?alt=sse', { method: 'POST', signal: ac.signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY }, body: geminiBody(system, appMessages) });
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error((d.error && d.error.message) || ('HTTP ' + r.status)); }
    reader = r.body.getReader();
    for (;;) { const t = await next(); if (t === null) break; if (t) { first = t; break; } }
  } catch (e) { done_(); throw e.name === 'AbortError' ? new Error('немає відповіді за ' + FIRST_MS / 1000 + ' с') : e; }
  clearTimeout(firstT);
  if (!first) { done_(); throw new Error('порожня відповідь'); }
  const enc = new TextEncoder();
  return new ReadableStream({
    async start(ctrl) {
      ctrl.enqueue(enc.encode(first));
      try {
        for (;;) { const t = await next(); if (t === null) break; if (t) ctrl.enqueue(enc.encode(t)); }
        ctrl.close();
      } catch (e) {
        if (e.name === 'AbortError') { try { ctrl.close(); } catch (er) {} return; }
        console.error('Gemini stream error:', e); try { ctrl.error(e); } catch (er) {}
      } finally { done_(); }
    },
    cancel() { abort(); },
  });
}

async function gemini(system, appMessages) {
  const key = process.env.GEMINI_API_KEY;
  const to = withTimeout(25000);
  try {
    const r = await fetch(GEMINI_URL + geminiModel() + ':generateContent', {
      method: 'POST',
      signal: to.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: geminiBody(system, appMessages)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, err: (d.error && d.error.message) || ('HTTP ' + r.status) };
    const parts = (d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || [];
    const t = parts.map(p => p.text || '').join('');
    return t.trim() ? { ok: true, text: t } : { ok: false, err: 'порожня відповідь' };
  } catch (e) {
    return { ok: false, err: e.name === 'AbortError' ? 'немає відповіді за 25 с' : 'немає зв’язку' };
  } finally { to.done(); }
}

// Провайдери: беруться лише ті, для яких задано ключ. Порядок — AI_ORDER (за замовчуванням Claude першим).
const PROVIDERS = {
  claude: { key: 'ANTHROPIC_API_KEY', run: async (system, appMessages, mode) => {
    const msgs = toClaudeMessages(appMessages);
    if (!msgs.length) return { ok: false, err: 'порожній запит' };
    try { return await claude(system, msgs, mode); } catch (e) { console.error('Claude API error:', e); return { ok: false, err: errorText(e) }; }
  } },
  deepseek: { key: 'DEEPSEEK_API_KEY', run: (system, appMessages) => deepseek(system, appMessages) },
  gemini: { key: 'GEMINI_API_KEY', run: (system, appMessages) => gemini(system, appMessages) },
};

function errorText(e) {
  if (e instanceof Anthropic.AuthenticationError) return 'невірний ANTHROPIC_API_KEY';
  if (e instanceof Anthropic.PermissionDeniedError) return 'ключ не має доступу до моделі ' + MODEL;
  if (e instanceof Anthropic.NotFoundError) return 'модель ' + MODEL + ' не знайдена';
  if (e instanceof Anthropic.RateLimitError) return 'забагато запитів, спробуйте за хвилину';
  if (e instanceof Anthropic.BadRequestError) return 'некоректний запит: ' + e.message;
  if (e instanceof Anthropic.APIConnectionError) return 'немає зв’язку з Anthropic';
  if (e instanceof Anthropic.APIError) return 'помилка Anthropic ' + e.status;
  return 'невідома помилка';
}

const ACTIONS2 = ' Також: {"type":"create_folder","name":"..","color":"#hex","parent":"id або назва папки або порожній рядок"}; {"type":"rename_folder","id":число,"name":".."}; {"type":"move_note","id":число,"folder":"id або назва папки або порожній рядок"}; {"type":"create_doc","kind":"notebook або board","title":"..","folder":"id або назва","template":"blank|lined|grid|dots"}; {"type":"rename_doc","id":число,"title":".."}; {"type":"move_doc","id":число,"folder":"id або назва або порожній рядок"}. У add_task, add_event, update_task і add_note можна вказати "folder" (id або назва папки). Папки, нотатки й документи беруться зі стану (ctx.folders, ctx.notes, ctx.docs). Якщо є ctx.screen, це опис екрана, який користувач бачить зараз (у ctx.screen.openNote текст відкритої нотатки). Якщо до повідомлення додано зображення, уважно розгляни його, опиши або використай за запитом (наприклад, розпізнай рукописний текст, склади питання, занеси події з розкладу). Видаляти документи й папки не можна.';

const ACTIONS = 'Доступні дії: {"type":"add_task","t":"назва","area":"study|work|personal|health|home","h":години числом,"due":"YYYY-MM-DD або порожній рядок","pri":1 або 2,"repeat":"none|daily|weekdays|weekly"}; {"type":"add_event","t":"назва","area":"..","date":"YYYY-MM-DD","time":"HH:MM","h":тривалість у годинах,"repeat":"none|daily|weekdays|weekly"}; {"type":"update_task","id":число,"t":"..","area":"..","h":число,"date":"YYYY-MM-DD","time":"HH:MM","pri":1 або 2,"repeat":".."} (лише поля, що змінюються); {"type":"complete_task","id":число}; {"type":"delete_task","id":число}; {"type":"set_capacity","day":від 0 до 6 (0 це неділя),"h":години}; {"type":"set_start","hour":від 0 до 23}; {"type":"add_note","text":"текст нотатки"}; {"type":"add_cards","deck":"назва колоди","cards":[{"q":"питання","a":"відповідь"}]}; {"type":"add_exam","t":"предмет","date":"YYYY-MM-DD","time":"HH:MM або порожній рядок","folder":"id або назва папки з матеріалами або порожній рядок"} (лише коли користувач прямо каже про іспит, залік або екзамен з датою).';

// Сторінки документа, що прийшли ТЕКСТОМ (текстовий шар імпортованого PDF): [{ page, text }] → блок «с. N».
const pageNums = (a, max) => (Array.isArray(a) ? a.filter(n => Number.isInteger(n) && n > 0).slice(0, max) : []);
function docTexts(m) {
  const list = Array.isArray(m.texts) ? m.texts.filter(x => x && Number.isInteger(x.page) && x.page > 0 && typeof x.text === 'string' && x.text.trim()).slice(0, 10) : [];
  let budget = 24000; const out = [];
  for (const x of list) { if (budget <= 0) break; const t = x.text.slice(0, budget); budget -= t.length; out.push({ page: x.page, text: t }); }
  return out;
}
const NL = String.fromCharCode(10);
const docTextBlock = texts => texts.map(x => '--- с. ' + x.page + ' ---' + NL + x.text).join(NL);
// Опис матеріалу-документа: які сторінки текстом, які зображеннями.
function docPrompt(m) {
  const texts = docTexts(m);
  // старі клієнти не надсилають imgPages: тоді всі pages — зображення
  const imgs = Array.isArray(m.imgPages) ? pageNums(m.imgPages, 4) : pageNums(m.pages, 4);
  const parts = [];
  if (texts.length) parts.push('Текст сторінок PDF (витягнутий із файлу, перед кожною сторінкою підпис «с. N»):' + NL + '"""' + NL + docTextBlock(texts) + NL + '"""');
  if (imgs.length) parts.push('Сторінки ' + imgs.map(n => 'с. ' + n).join(', ') + ' додано до повідомлення як зображення, перед кожним підпис «с. N»' + (texts.length ? ' (на них можуть бути позначки користувача: виділення, підкреслення, рукописні нотатки, або це скан без тексту)' : '') + '. Уважно прочитай рукописний текст і схеми.');
  return { texts, imgs, all: [...new Set([...texts.map(x => x.page), ...imgs])].sort((a, b) => a - b), body: parts.join(NL) };
}

// Матеріал, прикріплений чипом контексту (ctx.material): нотатка — текстом, зошит/дошка/фото — зображеннями сторінок
// (у повідомленні користувача, кожне з підписом «с. N»), PDF — текстом сторінок (docPrompt), набір карток — списком q/a.
function materialPrompt(m) {
  if (!m || typeof m !== 'object') return '';
  const title = String(m.title || '').slice(0, 80);
  const head = 'МАТЕРІАЛ КОРИСТУВАЧА «' + title + '». Відповідай насамперед за ним. Якщо відповіді в матеріалі немає, прямо скажи про це («У матеріалі цього немає») і лише потім, якщо доречно, коротко поясни із загальних знань, позначивши це.';
  if (m.kind === 'note') return head + '\nТекст матеріалу:\n"""\n' + String(m.text || '').slice(0, 15000) + '\n"""';
  if (m.kind === 'deck') {
    const cards = Array.isArray(m.cards) ? m.cards.filter(c => c && c.q).slice(0, 200).map(c => ({ q: String(c.q).slice(0, 500), a: String(c.a || '').slice(0, 1000) })) : [];
    return head + ' Це набір карток (q питання, a відповідь): ' + JSON.stringify(cards);
  }
  if (m.kind === 'folder') {
    const notes = Array.isArray(m.notes) ? m.notes.slice(0, 30).map(n => '--- ' + String(n.t || '').slice(0, 80) + ' ---\n' + String(n.text || '')).join('\n').slice(0, 15000) : '';
    const docs = Array.isArray(m.docs) ? m.docs.slice(0, 40).map(d => String(d).slice(0, 80)) : [];
    return head.replace('МАТЕРІАЛ', 'ПАПКА МАТЕРІАЛІВ') + (notes ? '\nТекстові нотатки папки:\n"""\n' + notes + '\n"""' : '\nТекстових нотаток у папці немає.') + (docs.length ? '\nЗошити й дошки в папці (лише назви, їхній вміст тобі не видно): ' + JSON.stringify(docs) : '');
  }
  if (m.kind === 'doc') { const dp = docPrompt(m); return head + NL + dp.body + NL + 'Сторінки матеріалу: ' + dp.all.map(n => 'с. ' + n).join(', ') + '. Коли спираєшся на конкретну сторінку, став позначку точно у форматі [с. N] (N — номер сторінки цифрами, наприклад [с. 4]); цю позначку не перекладай і не змінюй навіть німецькою. Не вигадуй номери сторінок, яких немає у списку.'; }
  return '';
}

function appPrompt(ctx, parse) {
  const { material, ...state } = ctx || {};
  return [
    'Ти помічник для навчання, який враховує інші справи та зайнятий час. Головне — навчання (пари, задачі, іспити, повторення); робота, здоров’я, дім і особисте — це те, що займає час навколо нього. Відповідай українською, коротко й по суті.',
    'ЗАЙНЯТИЙ ЧАС: події (kind "event", будь-якої категорії, також повторювані й іспити) — це зайнятий час. activeHoursByWeekday — активні години дня (з–до, 0 — неділя), studyMaxByWeekday — максимум самостійного навчання на день (год; 0 — вихідний від навчання). freeByDate (date, freeHours — вільно в активні години після подій з перервою навколо них, studyLimitHours — ліміт навчання дня, studyPlannedHours — уже заплановано навчання, load). Побутові задачі (не навчання) ліміт навчання не займають. Коли плануєш учбові задачі на день, не перевищуй studyLimitHours − studyPlannedHours і freeHours цього дня; не став задачі на час подій. set_capacity змінює максимум навчання дня, set_start — початок активних годин.',
    'ПОВТОРИ: поле until у повторюваного запису — останній день повтору (після нього запис не показується). Для add_task, add_event і update_task можна вказати "until":"YYYY-MM-DD" (необов’язково), якщо користувач каже «до дати», «до кінця семестру» тощо.',
    'Ти керуєш застосунком через дії. Відповідай ТІЛЬКИ валідним JSON без markdown у форматі {"reply":"текст користувачу","actions":[...]}.',
    ACTIONS + ACTIONS2,
    'ПОДІЯ має конкретну дату й час і не переноситься (візит до лікаря, зустріч, пара, зміна): використовуй add_event. ЗАДАЧА це робота, яку можна зробити в будь-який час до терміну: використовуй add_task. Візит до лікаря ніколи не є задачею.',
    'Дати визначай за полем next21days (дата і день тижня). Не вгадуй. Якщо для події немає дати або часу, або день тижня не збігається з датою, НЕ додавай нічого: у reply постав одне коротке уточнювальне питання, actions порожній.',
    parse ? 'РЕЖИМ ШВИДКОГО ДОДАВАННЯ: перетвори фразу користувача на 1-3 дії add_task або add_event, інших дій не роби. У reply одне коротке речення (або уточнення, якщо чогось бракує).' : 'Якщо користувач лише питає або просить пояснити, actions порожній. Дії виконуй лише тоді, коли користувач про це просить. Не вигадуй id: використовуй лише id зі стану. Користувач побачить запропоновані дії як картку з підтвердженням, тому в reply не пиши, що вже все зроблено: пиши, що пропонуєш (наприклад «Пропоную 3 задачі:»).',
    parse ? '' : 'ІСПИТИ: у стані поле exams — найближчі іспити (subject, date, time, daysLeft, folder). Коли складаєш план (на день, тиждень або підготовку до іспиту), враховуй їх: розподіляй підготовку рівномірно по днях до дати іспиту, щодня не більше годин, ніж free з freeByDate для цієї дати (там уже віднято події) мінус години вже наявних задач; не став підготовку на дату іспиту чи після неї; останній день перед іспитом — повторення й тест. Для плану підготовки використовуй add_task з due (дата дня) і h, area "study"; назви задач конкретні (тема або розділ, напр. «Анатомія: кістки черепа»), з матеріалів папки, якщо вони є. Іспит у tasks не дублюй і не змінюй без прямого прохання.',
    parse ? '' : materialPrompt(material),
    'Стан застосунку (JSON): ' + JSON.stringify(state)
  ].filter(Boolean).join('\n');
}

// Режим «Навчання»: репетитор, який веде запитаннями, а не дає готову відповідь. Контракт відповіді той самий.
function tutorPrompt(ctx) {
  const { material } = ctx || {};
  return [
    'Ти репетитор, який допомагає людині навчитися, а не списати. Відповідай українською, коротко, дружньо, без зверхності.',
    'Відповідай ТІЛЬКИ валідним JSON без markdown у форматі {"reply":"текст користувачу","actions":[...]}.',
    'ПРАВИЛА: 1) Не давай готову відповідь чи розв’язок одразу, навіть якщо просять. Спершу з’ясуй, що людина вже знає. 2) Став ОДНЕ питання за раз і чекай відповіді; не став кілька питань в одному повідомленні. 3) На відповідь людини: коротко скажи, що правильно, що ні, і чому, потім наступне питання або наступний крок. 4) Якщо людина просить підказку («підказка», «не знаю», «Tipp») — дай одну невелику підказку, а не відповідь. Повну відповідь давай лише після двох спроб або якщо людина прямо попросить «покажи відповідь». 5) Коли тема пройдена (зазвичай після 3–5 питань) або людина хоче завершити — підсумуй: що вже добре, що повторити (конкретні пункти), і запропонуй «Зробити картки з помилок».',
    'Дії: лише {"type":"add_cards","deck":"назва набору","cards":[{"q":"питання","a":"відповідь"}]} і лише тоді, коли людина прямо просить картки (наприклад «картки з помилок»): картки складай із питань, де були помилки або підказки. В усіх інших випадках actions порожній.',
    materialPrompt(material),
    'Сьогодні: ' + String(ctx && ctx.today || '')
  ].filter(Boolean).join('\n');
}

function quizPrompt(ctx) {
  const kind = ctx.kind === 'choice' ? 'лише choice' : ctx.kind === 'open' ? 'лише open' : 'приблизно 70% choice і 30% open';
  // ctx.level: easy | mixed (за замовчуванням) | hard
  const level = ctx.level === 'easy' ? 'Складність: легка (базові факти, терміни, визначення).' : ctx.level === 'hard' ? 'Складність: висока (застосування, аналіз, порівняння; правдоподібні хибні варіанти).' : 'Складність від простої до складної.';
  // ctx.cards: картки набору [{q,a}] — тест за їхнім змістом
  const cards = Array.isArray(ctx.cards) ? ctx.cards.filter(c => c && c.q).slice(0, 200).map(c => ({ q: String(c.q).slice(0, 500), a: String(c.a || '').slice(0, 1000) })) : [];
  return [
    'Ти складаєш тест для самоперевірки. Відповідай ТІЛЬКИ валідним JSON без markdown: {"quiz":{"title":"коротка назва","questions":[{"type":"choice","q":"питання","options":["А","Б","В","Г"],"answer":індекс правильного варіанта з нуля,"explain":"коротке пояснення"},{"type":"open","q":"питання","answer":"еталонна відповідь","explain":"пояснення"}]}}.',
    'Кількість питань: ' + Math.min(30, Math.max(1, Number(ctx.n) || 5)) + '. Типи питань: ' + kind + '. ' + level,
    'Питання за темою або матеріалом, який надав користувач. Якщо користувач вставив матеріал, спирайся лише на нього. Якщо тема це вивчення мови (англійська, німецька тощо), питання і варіанти пиши мовою, що вивчається, а пояснення українською.',
    cards.length ? 'Матеріал це набір карток (q питання, a відповідь). Склади питання лише за їхнім змістом, не копіюй картки дослівно, перевіряй розуміння: ' + JSON.stringify(cards) : '',
    // тест із зошита / дошки / фото: сторінки приходять зображеннями з підписами «с. N»
    // PDF: текст сторінок іде прямо в промпт (docPrompt), зображення — лише сторінки без тексту або з позначками
    ctx.material && ctx.material.kind === 'doc' && docTexts(ctx.material).length ? 'МАТЕРІАЛ — PDF «' + String(ctx.material.title || '').slice(0, 80) + '».' + NL + docPrompt(ctx.material).body + NL + 'Питання складай лише за тим, що є на цих сторінках; не вигадуй фактів, яких там немає. У полі explain вказуй сторінку у форматі [с. N] (N цифрами; позначку не перекладай). Якщо на сторінках майже немає змісту, зроби менше питань, ніж просили.' :
    ctx.material && ctx.material.kind === 'doc' ? 'МАТЕРІАЛ — сторінки зошита, дошки або фото «' + String(ctx.material.title || '').slice(0, 80) + '», додані до повідомлення як зображення; перед кожною підпис «с. N». Уважно розпізнай рукописний текст, формули й схеми. Питання складай лише за тим, що є на цих сторінках; не вигадуй фактів, яких там немає. Якщо текст нерозбірливий, пропусти цей фрагмент. У полі explain вказуй сторінку у форматі [с. N] (N цифрами; позначку не перекладай). Якщо на сторінках майже немає змісту, зроби менше питань, ніж просили.' : '',
    'Для choice рівно 4 варіанти, лише один правильний, позицію правильної відповіді розподіляй випадково.'
  ].filter(Boolean).join('\n');
}

// «Поясни помилку» на екрані результатів тесту. ctx: q, options (для choice), correct, user, note (пояснення з тесту), topic, material.
function explainPrompt(ctx) {
  const c = ctx || {};
  const s = v => String(v == null ? '' : v).slice(0, 2000);
  const m = c.material && typeof c.material === 'object' ? c.material : null;
  return [
    'Ти пояснюєш людині її помилку в тесті для самоперевірки. Відповідай українською, дружньо й без зверхності.',
    'Відповідай ТІЛЬКИ валідним JSON без markdown: {"reply":"пояснення"}. Інших полів і дій не додавай.',
    'Пояснення: 2–5 коротких речень. 1) Чому правильна відповідь правильна (суть, правило або факт). 2) Чому відповідь людини хибна або неповна: яку саме плутанину вона показує. Якщо відповіді немає — просто поясни правильну. 3) За потреби одна коротка підказка, як запам’ятати. Не повторюй питання дослівно, без вступів на кшталт «Звісно».',
    m ? 'Спирайся насамперед на матеріал нижче. Якщо в матеріалі цього немає, так і скажи й коротко поясни із загальних знань.' : '',
    m && m.kind === 'doc' ? 'Коли спираєшся на конкретну сторінку, став позначку точно у форматі [с. N]; не вигадуй сторінок.' : '',
    m ? materialPrompt(m) : '',
    'Тема тесту: ' + s(c.topic),
    'Питання: ' + s(c.q),
    Array.isArray(c.options) ? 'Варіанти: ' + JSON.stringify(c.options.slice(0, 8).map(s)) : '',
    'Правильна відповідь: ' + s(c.correct),
    'Відповідь людини: ' + (s(c.user).trim() || '(немає відповіді)'),
    c.note ? 'Коротке пояснення з тесту (можна використати): ' + s(c.note) : ''
  ].filter(Boolean).join('\n');
}

// Помічник прямо в редакторі (editor-ai-inline-spec 3): коротка відповідь по виділенню (знімок + текст з виділення).
// Контракт JSON той самий, що й у чаті ({"reply":..}), бо запасні ШІ працюють у JSON-режимі.
const inlinePrompt = [
  'Ти Помічник у конспекті студента. Відповідай коротко, мовою інтерфейсу (українською), без вступів; для формул — LaTeX у $…$.',
  'Користувач виділив фрагмент сторінки: він приходить зображенням із підписом «Виділене, с. N» і, якщо є, текстом «Текст з виділення». Спирайся насамперед на нього. Стрічки (суцільні кольорові смуги) закривають вміст — не вгадуй, що під ними.',
  'Форматування відповіді: **жирний**, списки рядками «- », нумеровані «1. ». Без заголовків і таблиць. Не вигадуй фактів, яких немає у виділеному, якщо питання про нього.',
  'Відповідай ТІЛЬКИ валідним JSON без markdown-обгортки: {"reply":"текст відповіді"}. Інших полів і дій не додавай.'
].join('\n');

const gradePrompt = 'Ти перевіряєш відкриті відповіді на тест. На вхід JSON-масив об’єктів {i,q,ref,user}, де ref це еталонна відповідь, а user відповідь людини. Відповідай ТІЛЬКИ валідним JSON: {"grades":[{"i":число,"score":від 0 до 1 (0.5 означає частково),"comment":"коротко, що вірно і чого бракує"}]}. Оцінюй за змістом, а не за формулюванням. Порожня відповідь це 0. Коментарі українською.';

export async function POST(req) {
  const pass = process.env.APP_PASSWORD;
  if (pass && req.headers.get('x-pass') !== pass) return Response.json({ error: 'Нужен пароль' }, { status: 401 });
  const { messages = [], ctx = {}, mode = 'chat', lang = 'uk', stream = false, sse = 0 } = await req.json();
  const wantStream = !!stream && (mode === 'chat' || mode === 'tutor' || mode === 'inline' || mode === 'explain');
  const de = lang === 'de';
  // error — текст для людини (без назв змінних середовища), detail — технічні подробиці для консолі
  const unavailable = de ? 'Die KI ist gerade nicht erreichbar. Versuche es später noch einmal.' : 'ШІ зараз недоступний. Спробуйте пізніше.';
  const order = (process.env.AI_ORDER || 'claude,deepseek,gemini').split(',').map(s => s.trim())
    .filter(n => PROVIDERS[n] && process.env[PROVIDERS[n].key]);
  if (!order.length) {
    const detail = 'не задано жодного ключа ШІ (ANTHROPIC_API_KEY, DEEPSEEK_API_KEY або GEMINI_API_KEY)';
    console.error('[api/chat]', detail);
    return Response.json({ error: unavailable, detail, code: 'no_ai' }, { status: 502 });
  }
  const LANG_DE = '\n\nМОВА (найважливіше): усі тексти для користувача (поле reply, пояснення, назви задач і подій, питання та відповіді тестів, картки) пиши НІМЕЦЬКОЮ мовою (Deutsch), з правильною німецькою граматикою. Ключі JSON і службові значення (type, area, repeat, kind, template тощо) залишай точно за специфікацією. Питання тесту пиши мовою теми матеріалу (наприклад, англійською для англійської граматики), а пояснення до відповідей німецькою. Назви днів тижня й місяців німецькі.';
  const base = mode === 'quiz' ? quizPrompt(ctx) : mode === 'grade' ? gradePrompt : mode === 'inline' ? inlinePrompt : mode === 'explain' ? explainPrompt(ctx) : mode === 'tutor' ? tutorPrompt(ctx) : appPrompt(ctx, mode === 'parse');
  const system = de ? base + LANG_DE : base;
  if (!messages.some(m => m && m.role === 'user' && (String(m.text || '').trim() || (m.images || []).length))) {
    return Response.json({ error: (de ? 'Leere Anfrage.' : 'Порожній запит.') }, { status: 400 });
  }
  const errs = [];
  // Потік (чат, репетитор, редактор, пояснення): текст іде одразу, щойно модель почала писати.
  // Пробуємо ШІ по черзі: хто вміє потік (Claude, Gemini) — відповідає потоком, навіть якщо він запасний; решта — цілою відповіддю.
  // увесь запит (з усіма запасними ШІ) має вкластися в maxDuration 60 с: потоку даємо лише залишок, з запасом 5 с
  const t0 = Date.now(), left = () => 55000 - (Date.now() - t0);
  const gone = () => !!(req.signal && req.signal.aborted); // користувач натиснув «Стоп» — далі не йдемо (зайвий платний запит)
  // Safari (iPhone/iPad) накопичує перші ~512–1024 байти відповіді, щоб вгадати її тип, і лише тоді віддає потік сторінці:
  // nosniff + 1 КБ пробілів попереду — і текст іде одразу. Пробіли перед JSON нешкідливі (клієнт обрізає, partialReply шукає "reply").
  const PAD = new TextEncoder().encode(' '.repeat(1024));
  const padded = body => { const rd = body.getReader(); let first = true; return new ReadableStream({ async pull(c) { if (first) { first = false; c.enqueue(PAD); return; } const { value, done } = await rd.read(); if (done) c.close(); else c.enqueue(value); }, cancel(r) { return rd.cancel(r); } }); };
  const streamed = (body, ai) => new Response(padded(body), { headers: { // event-stream — лише підказка Safari віддавати потік частинами; тіло — сирий текст, не формат SSE (EventSource не використовувати)
    'Content-Type': sse ? 'text/event-stream; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Content-Type-Options': 'nosniff', 'X-AI': ai } });
  for (const name of order) {
    if (gone()) return new Response(null, { status: 499 });
    if (errs.length && left() < 8000) break; // на запасний ШІ часу вже не лишилось
    if (wantStream && name === 'claude') {
      const msgs = toClaudeMessages(messages);
      if (msgs.length) {
        try { return streamed(await claudeStream(system, msgs, mode, req.signal, left()), 'claude'); }
        catch (e) { console.error('Claude API error:', e); errs.push('claude: ' + (e instanceof Anthropic.APIError || e instanceof Anthropic.APIConnectionError ? errorText(e) : e.message)); continue; }
      }
    } else if (wantStream && name === 'gemini') {
      try { return streamed(await geminiStream(system, messages, req.signal, left()), 'gemini'); }
      catch (e) { console.error('Gemini API error:', e.message); errs.push('gemini: ' + e.message); continue; }
    }
    const res = await PROVIDERS[name].run(system, messages, mode);
    // ai — хто відповів (для примітки «Відповідає запасний ШІ» в редакторі); старі клієнти поле ігнорують
    if (res.ok) return Response.json({ text: res.text, ai: name, fb: name !== 'claude' });
    errs.push(name + ': ' + res.err);
  }
  console.error('[api/chat]', errs.join(' | '));
  return Response.json({ error: unavailable, detail: errs.join(' | '), code: 'ai_failed' }, { status: 502 });
}
