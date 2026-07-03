// ============================================================================
// AI Manager console — extended screens (services catalog, AI-manager settings,
// templates, payments settings + receipts, memory management). Loaded by app.js
// and dispatched from the router. Uses the same design tokens / .card / .btn /
// .input classes as the rest of the console. (spec §3, §5, §6, §7, §11, §14)
// ============================================================================
import { api } from './api.js';
import { escapeHtml } from './format.js';

let toast = (m) => console.log(m);
let navigate = () => {};
const $ = (id) => document.getElementById(id);
const esc = (v) => escapeHtml(v == null ? '' : String(v));

export function initExt(ctx) {
  toast = ctx.toast || toast;
  navigate = ctx.navigate || navigate;
}

const fmtRub = (v) => String(Math.round(Number(v) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
// Only allow relative paths / http(s) as link targets — blocks javascript:/data:
// URLs (escapeHtml alone does not neutralise those in an href).
const safeUrl = (u) => (typeof u === 'string' && /^(https?:\/\/|\/)[^\s]*$/i.test(u) ? u : '#');

function servicePrice(s) {
  if (s.isAuditFree || s.priceType === 'free') return 'бесплатно';
  if (s.priceType === 'fixed' && s.fixedPrice != null) return `${fmtRub(s.fixedPrice)} ₽`;
  if (s.priceType === 'range' && s.priceFrom != null) return `${fmtRub(s.priceFrom)}–${fmtRub(s.priceTo ?? s.priceFrom)} ₽`;
  if (s.priceType === 'from' && s.priceFrom != null) return `от ${fmtRub(s.priceFrom)} ₽`;
  if (s.priceType === 'custom') return 'по запросу';
  if (s.fixedPrice != null) return `${fmtRub(s.fixedPrice)} ₽`;
  if (s.priceFrom != null) return `от ${fmtRub(s.priceFrom)} ₽`;
  return 'по запросу';
}

// ---------------------------------------------------------------------------
// Modal helper
// ---------------------------------------------------------------------------
function openModal(title, bodyHtml, { onSave, saveLabel = 'Сохранить', wide = false } = {}) {
  const back = document.createElement('div');
  back.style.cssText =
    'position:fixed;inset:0;background:rgba(15,18,24,.55);z-index:200;display:flex;align-items:flex-start;justify-content:center;padding:32px 16px;overflow:auto';
  back.innerHTML = `
    <div class="card" style="width:100%;max-width:${wide ? '760px' : '520px'};margin:auto 0">
      <div style="display:flex;align-items:center;justify-content:space-between;padding:16px 18px;border-bottom:1px solid var(--border)">
        <b style="font-size:15px">${esc(title)}</b>
        <button class="icon-btn" data-x>✕</button>
      </div>
      <div style="padding:18px;max-height:70vh;overflow:auto">${bodyHtml}</div>
      <div style="display:flex;gap:10px;justify-content:flex-end;padding:14px 18px;border-top:1px solid var(--border)">
        <button class="btn" data-x>Отмена</button>
        ${onSave ? `<button class="btn btn-primary" data-save>${esc(saveLabel)}</button>` : ''}
      </div>
    </div>`;
  const close = () => back.remove();
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  back.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', close));
  if (onSave) {
    back.querySelector('[data-save]').addEventListener('click', async () => {
      const btn = back.querySelector('[data-save]');
      btn.disabled = true;
      try {
        await onSave(back);
        close();
      } catch (e) {
        toast(e.message || 'Ошибка', 'err');
        btn.disabled = false;
      }
    });
  }
  document.body.appendChild(back);
  return back;
}

const field = (label, inner, hint) =>
  `<label style="display:block;margin-bottom:12px"><span style="display:block;font-size:12px;color:var(--text-muted);margin-bottom:4px">${esc(label)}</span>${inner}${hint ? `<span style="display:block;font-size:11px;color:var(--text-muted);margin-top:3px">${esc(hint)}</span>` : ''}</label>`;
const inputEl = (name, value, attrs = '') => `<input class="input" data-f="${name}" value="${esc(value ?? '')}" ${attrs} />`;
const textareaEl = (name, value, rows = 3) => `<textarea class="input" data-f="${name}" rows="${rows}" style="resize:vertical;font-family:inherit">${esc(value ?? '')}</textarea>`;
const toggleEl = (name, checked, label) =>
  `<label style="display:flex;align-items:center;gap:8px;margin-bottom:10px;cursor:pointer"><input type="checkbox" data-f="${name}" ${checked ? 'checked' : ''} style="width:16px;height:16px" /><span style="font-size:13px">${esc(label)}</span></label>`;
const selectEl = (name, value, opts) =>
  `<select class="input" data-f="${name}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

function readForm(root) {
  const out = {};
  root.querySelectorAll('[data-f]').forEach((el) => {
    const name = el.dataset.f;
    if (el.type === 'checkbox') out[name] = el.checked;
    else if (el.type === 'number') out[name] = el.value === '' ? null : Number(el.value);
    else out[name] = el.value;
  });
  return out;
}

// ===========================================================================
// SERVICES / товарки (spec §3, §14)
// ===========================================================================
const servicesState = { q: '', categoryId: '', status: 'active', page: 0, take: 12, categories: [] };

export async function renderServices() {
  const view = $('view');
  view.innerHTML = `
    <div class="view">
      <div class="view-head">
        <div><h1>Услуги / товарки</h1><p class="vh-sub">Каталог услуг — бот предлагает и считает смету только по активным позициям.</p></div>
        <div style="display:flex;gap:8px">
          <button class="btn" id="svc-seed">Заполнить примерами</button>
          <button class="btn btn-primary" id="svc-new">+ Услуга</button>
        </div>
      </div>
      <section class="card card-pad" style="margin-bottom:14px">
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
          <input class="input" id="svc-q" placeholder="Поиск по названию, тегу, нише…" style="flex:1;min-width:180px" value="${esc(servicesState.q)}" />
          <select class="input" id="svc-cat" style="max-width:200px"></select>
          <select class="input" id="svc-status" style="max-width:170px">
            <option value="active">Активные</option>
            <option value="hidden">Скрытые</option>
            <option value="archived">Архив</option>
            <option value="all">Все</option>
          </select>
        </div>
      </section>
      <div id="svc-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px"></div>
      <div id="svc-pager" style="display:flex;justify-content:center;gap:10px;margin-top:18px"></div>
    </div>`;

  $('svc-status').value = servicesState.status;
  if (!servicesState.categories.length) servicesState.categories = await api.serviceCategories().catch(() => []);
  const catSel = $('svc-cat');
  catSel.innerHTML = `<option value="">Все категории</option>` + servicesState.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.title)}</option>`).join('');
  catSel.value = servicesState.categoryId;

  let searchTimer;
  $('svc-q').addEventListener('input', (e) => { clearTimeout(searchTimer); servicesState.q = e.target.value; searchTimer = setTimeout(() => { servicesState.page = 0; loadServices(); }, 300); });
  catSel.addEventListener('change', (e) => { servicesState.categoryId = e.target.value; servicesState.page = 0; loadServices(); });
  $('svc-status').addEventListener('change', (e) => { servicesState.status = e.target.value; servicesState.page = 0; loadServices(); });
  $('svc-new').addEventListener('click', () => serviceEditor(null));
  $('svc-seed').addEventListener('click', async () => {
    try { const r = await api.seedCatalog(); toast(`Добавлено: ${r.categories} категорий, ${r.services} услуг`, 'ok'); servicesState.categories = await api.serviceCategories().catch(() => []); loadServices(); }
    catch (e) { toast(e.message, 'err'); }
  });

  loadServices();
}

async function loadServices() {
  const grid = $('svc-grid');
  if (!grid) return;
  grid.innerHTML = `<div class="faint" style="font-size:12.5px">Загрузка…</div>`;
  try {
    const { items, total } = await api.services({
      q: servicesState.q, categoryId: servicesState.categoryId, status: servicesState.status,
      take: servicesState.take, skip: servicesState.page * servicesState.take,
    });
    if (!items.length) {
      grid.innerHTML = `<div class="card card-pad faint" style="grid-column:1/-1;text-align:center">Ничего не найдено. Нажмите «Заполнить примерами», чтобы добавить базовый каталог.</div>`;
      $('svc-pager').innerHTML = '';
      return;
    }
    grid.innerHTML = items.map(serviceCard).join('');
    grid.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => serviceEditor(items.find((s) => s.id === b.dataset.edit))));
    grid.querySelectorAll('[data-dup]').forEach((b) => b.addEventListener('click', async () => { try { await api.duplicateService(b.dataset.dup); toast('Скопировано', 'ok'); loadServices(); } catch (e) { toast(e.message, 'err'); } }));
    grid.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', async () => { const s = items.find((x) => x.id === b.dataset.toggle); try { await api.updateService(s.id, { isActive: !s.isActive }); loadServices(); } catch (e) { toast(e.message, 'err'); } }));
    grid.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Отправить услугу в архив?')) return; try { await api.deleteService(b.dataset.del); toast('В архиве', 'ok'); loadServices(); } catch (e) { toast(e.message, 'err'); } }));

    const pages = Math.ceil(total / servicesState.take);
    $('svc-pager').innerHTML = pages > 1
      ? `<button class="btn" ${servicesState.page === 0 ? 'disabled' : ''} id="svc-prev">← Назад</button><span class="faint" style="align-self:center;font-size:12.5px">${servicesState.page + 1} / ${pages} · всего ${total}</span><button class="btn" ${servicesState.page + 1 >= pages ? 'disabled' : ''} id="svc-next">Вперёд →</button>`
      : `<span class="faint" style="font-size:12.5px">Всего: ${total}</span>`;
    if ($('svc-prev')) $('svc-prev').addEventListener('click', () => { servicesState.page--; loadServices(); });
    if ($('svc-next')) $('svc-next').addEventListener('click', () => { servicesState.page++; loadServices(); });
  } catch (e) {
    grid.innerHTML = `<div class="card card-pad" style="grid-column:1/-1;color:var(--danger)">Ошибка: ${esc(e.message)}</div>`;
  }
}

function serviceCard(s) {
  const cat = s.category?.title || '—';
  const tags = (s.tags || []).slice(0, 4).map((t) => `<span style="font-size:10.5px;background:var(--surface-2);border:1px solid var(--border);border-radius:6px;padding:1px 6px">${esc(t)}</span>`).join(' ');
  const statusBadge = s.archivedAt
    ? `<span style="font-size:10.5px;color:var(--text-muted)">архив</span>`
    : s.isActive
      ? `<span style="font-size:10.5px;color:var(--success)">● активна</span>`
      : `<span style="font-size:10.5px;color:var(--text-muted)">○ скрыта</span>`;
  return `
    <div class="card" style="padding:14px;display:flex;flex-direction:column;gap:8px">
      <div style="display:flex;justify-content:space-between;align-items:start;gap:8px">
        <div style="font-weight:650;font-size:14px;line-height:1.3">${esc(s.title)}${s.isFeatured ? ' <span title="Рекомендуемая" style="color:var(--warn)">★</span>' : ''}</div>
        ${statusBadge}
      </div>
      <div style="font-size:11.5px;color:var(--text-muted)">${esc(cat)}</div>
      <div style="font-size:15px;font-weight:700;color:var(--accent)">${esc(servicePrice(s))}</div>
      <div style="font-size:12px;color:var(--text-muted);line-height:1.45;min-height:34px">${esc(s.shortDescription || '')}</div>
      <div style="display:flex;gap:5px;flex-wrap:wrap">${tags}</div>
      <div style="display:flex;gap:6px;margin-top:4px;flex-wrap:wrap">
        <button class="btn" style="padding:5px 10px;font-size:12px" data-edit="${esc(s.id)}">Изменить</button>
        <button class="btn" style="padding:5px 10px;font-size:12px" data-dup="${esc(s.id)}">Копия</button>
        <button class="btn" style="padding:5px 10px;font-size:12px" data-toggle="${esc(s.id)}">${s.isActive ? 'Скрыть' : 'Показать'}</button>
        <button class="btn" style="padding:5px 10px;font-size:12px;color:var(--danger)" data-del="${esc(s.id)}">Архив</button>
      </div>
    </div>`;
}

function serviceEditor(svc) {
  const s = svc || {};
  const cats = servicesState.categories;
  const body = `
    ${field('Название', inputEl('title', s.title))}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      ${field('Категория', selectEl('categoryId', s.categoryId || '', [['', '—'], ...cats.map((c) => [c.id, c.title])]))}
      ${field('Тип цены', selectEl('priceType', s.priceType || 'from', [['free', 'бесплатно'], ['fixed', 'фикс'], ['from', 'от'], ['range', 'вилка'], ['custom', 'по запросу']]))}
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
      ${field('Цена от', inputEl('priceFrom', s.priceFrom, 'type="number" min="0"'))}
      ${field('Цена до', inputEl('priceTo', s.priceTo, 'type="number" min="0"'))}
      ${field('Фикс. цена', inputEl('fixedPrice', s.fixedPrice, 'type="number" min="0"'))}
    </div>
    ${field('Краткое описание', textareaEl('shortDescription', s.shortDescription, 2))}
    ${field('Что входит (по строке на пункт)', textareaEl('included', (s.included || []).join('\n'), 4))}
    ${field('Теги (через запятую)', inputEl('tags', (s.tags || []).join(', ')))}
    ${field('Ниши (через запятую)', inputEl('targetNiches', (s.targetNiches || []).join(', ')))}
    ${field('Сроки (текст)', inputEl('timelineText', s.timelineText))}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px">
      ${toggleEl('isActive', s.isActive !== false, 'Активна')}
      ${toggleEl('isFeatured', !!s.isFeatured, 'Рекомендуемая')}
      ${toggleEl('isAuditFree', !!s.isAuditFree, 'Бесплатный аудит')}
      ${toggleEl('paymentEnabled', s.paymentEnabled !== false, 'Оплата онлайн')}
      ${toggleEl('allowYooKassa', s.allowYooKassa !== false, 'ЮKassa')}
      ${toggleEl('allowSbpTransfer', s.allowSbpTransfer !== false, 'СБП')}
    </div>`;
  openModal(svc ? 'Изменить услугу' : 'Новая услуга', body, {
    wide: true,
    onSave: async (root) => {
      const f = readForm(root);
      const payload = {
        title: f.title, categoryId: f.categoryId || null, priceType: f.priceType,
        priceFrom: f.priceFrom, priceTo: f.priceTo, fixedPrice: f.fixedPrice,
        shortDescription: f.shortDescription, timelineText: f.timelineText || null,
        included: String(f.included || '').split('\n').map((x) => x.trim()).filter(Boolean),
        tags: String(f.tags || '').split(',').map((x) => x.trim()).filter(Boolean),
        targetNiches: String(f.targetNiches || '').split(',').map((x) => x.trim()).filter(Boolean),
        isActive: f.isActive, isFeatured: f.isFeatured, isAuditFree: f.isAuditFree,
        paymentEnabled: f.paymentEnabled, allowYooKassa: f.allowYooKassa, allowSbpTransfer: f.allowSbpTransfer,
      };
      if (!payload.title) throw new Error('Введите название');
      if (svc) await api.updateService(svc.id, payload);
      else await api.createService(payload);
      toast('Сохранено', 'ok');
      loadServices();
    },
  });
}

// ===========================================================================
// AI-MANAGER settings (tabs) (spec §7, §11, §14)
// ===========================================================================
const aiTabs = [
  ['main', 'Основное'],
  ['style', 'Стиль'],
  ['speed', 'Скорость и расписание'],
  ['portfolio', 'Портфолио / кейсы'],
  ['urgent', 'Срочные уведомления'],
  ['pay', 'Оплаты'],
  ['tpl', 'Шаблоны'],
];
let aiTab = 'main';

export async function renderAiManager() {
  const view = $('view');
  view.innerHTML = `
    <div class="view" style="max-width:820px;margin:0 auto">
      <div class="view-head"><div><h1>AI-менеджер</h1><p class="vh-sub">Поведение, стиль, скорость ответов, оплаты и шаблоны.</p></div></div>
      <div id="ai-tabs" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px">
        ${aiTabs.map(([k, l]) => `<button class="btn ${k === aiTab ? 'btn-primary' : ''}" data-tab="${k}">${esc(l)}</button>`).join('')}
      </div>
      <div id="ai-tab-body"><div class="faint" style="font-size:12.5px">Загрузка…</div></div>
    </div>`;
  view.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { aiTab = b.dataset.tab; renderAiManager(); }));
  const body = $('ai-tab-body');
  try {
    if (aiTab === 'tpl') return renderTemplatesTab(body);
    if (aiTab === 'pay') return renderPayTab(body);
    if (aiTab === 'portfolio') return renderPortfolioTab(body);
    if (aiTab === 'urgent') return renderUrgentTab(body);
    const s = await api.aiSettings();
    if (aiTab === 'main') renderMainTab(body, s);
    else if (aiTab === 'style') renderStyleTab(body, s);
    else if (aiTab === 'speed') renderSpeedTab(body, s);
  } catch (e) {
    body.innerHTML = `<div class="card card-pad" style="color:var(--danger)">Ошибка: ${esc(e.message)}</div>`;
  }
}

function settingsForm(body, innerHtml, saveFn) {
  body.innerHTML = `<section class="card card-pad">${innerHtml}<div style="margin-top:14px;display:flex;justify-content:flex-end"><button class="btn btn-primary" id="ai-save">Сохранить</button></div></section>`;
  $('ai-save').addEventListener('click', async () => {
    const btn = $('ai-save'); btn.disabled = true;
    try { await saveFn(readForm(body)); toast('Сохранено', 'ok'); } catch (e) { toast(e.message, 'err'); } finally { btn.disabled = false; }
  });
}

function renderMainTab(body, s) {
  settingsForm(body, `
    ${toggleEl('enabled', s.enabled, 'AI-менеджер включён')}
    ${field('Режим', selectEl('mode', s.mode, [['auto', 'auto — отвечает сам'], ['draft', 'draft — черновики оператору'], ['off', 'off — выключен']]))}
    ${toggleEl('askNicheQuestions', s.askNicheQuestions, 'Задавать вопросы про нишу/задачу')}
    ${field('Сколько вопросов за одно сообщение', inputEl('maxQuestionsPerMessage', s.maxQuestionsPerMessage, 'type="number" min="1" max="6"'))}
    ${field('Оффтоп', selectEl('offTopicMode', s.offTopicMode, [['answer_and_bridge', 'ответить и вернуть к делу'], ['short_answer_and_bridge', 'коротко ответить и вернуть'], ['bridge_only', 'только вернуть к делу']]))}
    ${toggleEl('freeAuditEnabled', s.freeAuditEnabled, 'Предлагать бесплатный аудит')}
    ${toggleEl('paymentOfferEnabled', s.paymentOfferEnabled, 'Предлагать оплату')}
    ${toggleEl('askPaymentAfterEstimate', s.askPaymentAfterEstimate, 'Спрашивать про оплату после сметы')}
    ${toggleEl('handoffOnLowConfidence', s.handoffOnLowConfidence, 'Передавать менеджеру при низкой уверенности')}
  `, (f) => api.saveAiSettings(f));
}

function renderStyleTab(body, s) {
  settingsForm(body, `
    ${field('Стиль общения', selectEl('communicationStyle', s.communicationStyle, [['formal', 'формальный'], ['business_friendly', 'деловой, но живой'], ['friendly', 'дружелюбный'], ['custom', 'свой']]))}
    ${field('Своя заметка о стиле', textareaEl('customStyleNote', s.customStyleNote, 2))}
    ${toggleEl('useVy', s.useVy, 'Обращение на «вы»')}
    ${toggleEl('allowEmoji', s.allowEmoji, 'Разрешить эмодзи')}
    ${field('Максимум эмодзи на сообщение', inputEl('maxEmojiPerMessage', s.maxEmojiPerMessage, 'type="number" min="0" max="10"'))}
    ${toggleEl('ownerSpeechPickupEnabled', s.ownerSpeechPickupEnabled, 'Подхватывать речь владельца')}
    ${toggleEl('ownerSpeechBusinessAdapter', s.ownerSpeechBusinessAdapter, 'Деловая адаптация речи владельца')}
  `, (f) => api.saveAiSettings(f));
}

function renderSpeedTab(body, s) {
  settingsForm(body, `
    ${field('Скорость ответа', selectEl('answerSpeedMode', s.answerSpeedMode, [['instant', 'сразу'], ['fast', 'быстро (1–3 сек)'], ['human_like', 'как человек (3–12 сек)'], ['custom', 'свой диапазон']]))}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      ${field('Мин. задержка, сек', inputEl('minAnswerDelaySec', s.minAnswerDelaySec, 'type="number" min="0"'))}
      ${field('Макс. задержка, сек', inputEl('maxAnswerDelaySec', s.maxAnswerDelaySec, 'type="number" min="0"'))}
    </div>
    ${toggleEl('typingIndicatorEnabled', s.typingIndicatorEnabled, 'Показывать «печатает…»')}
    ${toggleEl('messageChunkingEnabled', s.messageChunkingEnabled, 'Разбивать длинные сообщения')}
    ${field('Макс. длина части', inputEl('maxChunkLength', s.maxChunkLength, 'type="number" min="120"'))}
    <div style="height:1px;background:var(--border);margin:14px 0"></div>
    ${toggleEl('workingHoursEnabled', s.workingHoursEnabled, 'Учитывать рабочие часы')}
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
      ${field('Часовой пояс', inputEl('workingHoursTimezone', s.workingHoursTimezone))}
      ${field('Начало', inputEl('workingHoursStart', s.workingHoursStart, 'placeholder="10:00"'))}
      ${field('Конец', inputEl('workingHoursEnd', s.workingHoursEnd, 'placeholder="21:00"'))}
    </div>
    ${field('Поведение вне рабочих часов', selectEl('afterHoursMode', s.afterHoursMode, [['auto_reply', 'отвечать как обычно'], ['collect_lead', 'только собирать заявку'], ['draft_only', 'только черновики'], ['silent', 'молчать']]))}
    <div style="height:1px;background:var(--border);margin:14px 0"></div>
    ${toggleEl('pauseWhenHumanJoined', s.pauseWhenHumanJoined, 'Пауза, если ответил менеджер')}
    ${field('Пауза после ручного ответа, мин', inputEl('humanTakeoverMinutes', s.humanTakeoverMinutes, 'type="number" min="0"'))}
  `, (f) => api.saveAiSettings(f));
}

async function renderPayTab(body) {
  const s = await api.paymentSettings();
  body.innerHTML = `
    <section class="card card-pad" style="margin-bottom:14px">
      <div class="sec-label">Способы оплаты</div>
      ${toggleEl('yookassaEnabled', s.yookassaEnabled, 'ЮKassa')}
      <div class="faint" style="font-size:11.5px;margin:-6px 0 10px">Секрет ЮKassa задаётся в .env. Сейчас: ${s.yookassaSecretConfigured ? '<span style="color:var(--success)">настроен</span>' : '<span style="color:var(--danger)">не настроен</span>'}.</div>
      ${field('ЮKassa Shop ID', inputEl('yookassaShopId', s.yookassaShopId))}
      ${toggleEl('bankTransferEnabled', s.bankTransferEnabled, 'Перевод по реквизитам')}
      ${toggleEl('sbpTransferEnabled', s.sbpTransferEnabled, 'СБП')}
      ${toggleEl('manualInvoiceEnabled', s.manualInvoiceEnabled, 'Ручной счёт (передать менеджеру)')}
      <div class="sec-label" style="margin-top:14px">Реквизиты для перевода</div>
      ${field('Получатель', inputEl('bankRecipientName', s.bankRecipientName))}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        ${field('Банк', inputEl('bankName', s.bankName))}
        ${field('Счёт', inputEl('bankAccount', s.bankAccount))}
        ${field('БИК', inputEl('bankBik', s.bankBik))}
        ${field('Корр. счёт', inputEl('bankCorrespondentAccount', s.bankCorrespondentAccount))}
        ${field('ИНН', inputEl('inn', s.inn))}
        ${field('ОГРН/ОГРНИП', inputEl('ogrnOrOgrnip', s.ogrnOrOgrnip))}
      </div>
      <div class="sec-label" style="margin-top:14px">СБП</div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
        ${field('Телефон', inputEl('sbpPhone', s.sbpPhone))}
        ${field('Банк', inputEl('sbpBankName', s.sbpBankName))}
        ${field('Получатель', inputEl('sbpRecipientName', s.sbpRecipientName))}
      </div>
      <div class="sec-label" style="margin-top:14px">Чеки</div>
      ${toggleEl('requireReceiptForTransfer', s.requireReceiptForTransfer, 'Требовать чек при переводе')}
      ${toggleEl('autoAnalyzeReceipts', s.autoAnalyzeReceipts, 'Анализировать чек нейросетью')}
      ${field('Автоподтверждение при уверенности ≥ (0–1, пусто = только вручную)', inputEl('autoApproveReceiptMinConfidence', s.autoApproveReceiptMinConfidence, 'type="number" min="0" max="1" step="0.05"'))}
      <div style="margin-top:14px;display:flex;justify-content:flex-end"><button class="btn btn-primary" id="pay-save">Сохранить</button></div>
    </section>
    <section class="card card-pad">
      <div class="sec-label">Чеки на проверку</div>
      <div id="pay-receipts"><div class="faint" style="font-size:12.5px">Загрузка…</div></div>
    </section>`;
  $('pay-save').addEventListener('click', async () => {
    const btn = $('pay-save'); btn.disabled = true;
    try { await api.savePaymentSettings(readForm(body.querySelector('.card'))); toast('Сохранено', 'ok'); } catch (e) { toast(e.message, 'err'); } finally { btn.disabled = false; }
  });
  loadReceipts();
}

async function loadReceipts() {
  const box = $('pay-receipts');
  if (!box) return;
  try {
    const receipts = await api.receipts({ take: 30 });
    if (!receipts.length) { box.innerHTML = `<div class="faint" style="font-size:12.5px">Чеков пока нет.</div>`; return; }
    box.innerHTML = receipts.map(receiptRow).join('');
    box.querySelectorAll('[data-rf]').forEach((b) => b.addEventListener('click', async () => { const t = prompt('Текст с чека (OCR), если есть — можно оставить пустым:') || ''; try { await api.analyzeReceipt(b.dataset.rf, t); toast('Проанализировано', 'ok'); loadReceipts(); } catch (e) { toast(e.message, 'err'); } }));
    box.querySelectorAll('[data-ra]').forEach((b) => b.addEventListener('click', async () => { try { await api.approveReceipt(b.dataset.ra); toast('Подтверждено', 'ok'); loadReceipts(); } catch (e) { toast(e.message, 'err'); } }));
    box.querySelectorAll('[data-rr]').forEach((b) => b.addEventListener('click', async () => { try { await api.rejectReceipt(b.dataset.rr); toast('Отклонено', 'ok'); loadReceipts(); } catch (e) { toast(e.message, 'err'); } }));
  } catch (e) {
    box.innerHTML = `<div style="color:var(--danger);font-size:12.5px">Ошибка: ${esc(e.message)}</div>`;
  }
}

function receiptRow(r) {
  const statusColor = { approved: 'var(--success)', rejected: 'var(--danger)', needs_review: 'var(--warn)' }[r.status] || 'var(--text-muted)';
  const conf = r.confidence != null ? `${Math.round(r.confidence * 100)}%` : '—';
  return `
    <div class="card" style="padding:12px;margin-bottom:10px">
      <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap">
        <div style="font-size:13px">
          <b>${r.amountDetected != null ? fmtRub(r.amountDetected) + ' ₽' : 'сумма ?'}</b>
          · ${esc(r.recipientDetected || 'получатель ?')} · ${esc(r.bankDetected || '')}
          <span style="color:${statusColor};font-weight:600">· ${esc(r.status)}</span>
          <span class="faint">· уверенность ${conf}${r.matchesAmount === false ? ' · сумма не сходится' : ''}${r.matchesRecipient === false ? ' · получатель не сходится' : ''}</span>
        </div>
      </div>
      <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
        <a class="btn" style="padding:4px 10px;font-size:12px" href="${esc(safeUrl(r.fileUrl))}" target="_blank" rel="noopener">Файл</a>
        <button class="btn" style="padding:4px 10px;font-size:12px" data-rf="${esc(r.id)}">Анализ</button>
        <button class="btn btn-success" style="padding:4px 10px;font-size:12px" data-ra="${esc(r.id)}">Принять</button>
        <button class="btn" style="padding:4px 10px;font-size:12px;color:var(--danger)" data-rr="${esc(r.id)}">Отклонить</button>
      </div>
    </div>`;
}

// ===========================================================================
// PORTFOLIO / кейсы (spec §3, §8, §9)
// ===========================================================================
const portfolioState = { q: '', status: 'active' };

const PF_STATUS_LABEL = {
  public: 'публичный', demo: 'demo', soon: 'скоро', private: 'private', nda: 'NDA', open_source: 'open source',
};
function pfStatusColor(st) {
  return { public: 'var(--success)', demo: 'var(--accent)', soon: 'var(--text-muted)', private: 'var(--warn)', nda: 'var(--warn)', open_source: 'var(--text-muted)' }[st] || 'var(--text-muted)';
}

async function renderPortfolioTab(body) {
  const s = await api.portfolioSettings();
  const lastSync = s.portfolioLastSyncedAt ? new Date(s.portfolioLastSyncedAt).toLocaleString('ru-RU') : '—';
  body.innerHTML = `
    <section class="card card-pad" id="pf-settings" style="margin-bottom:14px">
      <div class="sec-label">Настройки портфолио</div>
      <p class="faint" style="font-size:11.5px;margin:0 0 10px">Как AI отвечает на «покажите портфолио / есть кейсы / примеры работ». Источник: сайт, кэшируется — бот не парсит его на каждое сообщение.</p>
      ${toggleEl('portfolioEnabled', s.portfolioEnabled, 'Рассказывать портфолио и кейсы')}
      ${field('Ссылка-источник', inputEl('portfolioSourceUrl', s.portfolioSourceUrl))}
      <div style="display:grid;grid-template-columns:2fr 1fr;gap:10px">
        ${field('Режим ответа', selectEl('portfolioReplyMode', s.portfolioReplyMode, [['link_only', 'только ссылка'], ['summary_and_link', 'ссылка + позиционирование'], ['relevant_cases_and_link', 'ссылка + релевантные кейсы']]))}
        ${field('Кейсов в ответе', inputEl('portfolioMaxCasesInReply', s.portfolioMaxCasesInReply, 'type="number" min="1" max="5"'))}
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px">
        ${toggleEl('portfolioAutoMentionEnabled', s.portfolioAutoMentionEnabled, 'Сам упоминать кейсы в продаже')}
        ${toggleEl('portfolioAskNicheBeforeCases', s.portfolioAskNicheBeforeCases, 'Сначала спросить нишу')}
        ${toggleEl('portfolioIncludeTechStack', s.portfolioIncludeTechStack, 'Показывать стек')}
        ${toggleEl('portfolioIncludePrivateCases', s.portfolioIncludePrivateCases, 'Упоминать NDA/private без деталей')}
        ${toggleEl('portfolioCtaAfterCases', s.portfolioCtaAfterCases, 'Завершать вопросом/CTA')}
        ${toggleEl('portfolioAutoSyncEnabled', s.portfolioAutoSyncEnabled, 'Автосинхронизация')}
      </div>
      <div class="faint" style="font-size:11.5px;margin-top:8px">Последняя синхронизация: ${esc(lastSync)}</div>
      <div style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end">
        <button class="btn" id="pf-sync">Синхронизировать с сайтом</button>
        <button class="btn btn-primary" id="pf-save">Сохранить</button>
      </div>
    </section>

    <section class="card card-pad" style="margin-bottom:14px">
      <div class="sec-label">Превью ответа</div>
      <p class="faint" style="font-size:11.5px;margin:0 0 10px">Введите сообщение клиента — покажу, какие кейсы выберет AI и что ответит.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <input class="input" id="pf-preview-text" placeholder="покажите портфолио / есть кейсы по CRM?" style="flex:1;min-width:200px" value="покажите портфолио" />
        <button class="btn" id="pf-preview-btn">Показать</button>
      </div>
      <div id="pf-preview-out" style="margin-top:12px"></div>
    </section>

    <section class="card card-pad">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <div class="sec-label" style="margin:0">Кейсы</div>
        <div style="display:flex;gap:8px">
          <button class="btn" id="pf-fill">Заполнить с сайта</button>
          <button class="btn btn-primary" id="pf-new">+ Кейс</button>
        </div>
      </div>
      <div style="display:flex;gap:8px;margin:12px 0">
        <input class="input" id="pf-q" placeholder="Поиск по названию, нише, тегу…" style="flex:1" value="${esc(portfolioState.q)}" />
        <select class="input" id="pf-status" style="max-width:170px">
          <option value="active">Активные</option>
          <option value="hidden">Скрытые</option>
          <option value="public">Публичные</option>
          <option value="nda">NDA/private</option>
          <option value="all">Все</option>
        </select>
      </div>
      <div id="pf-list"><div class="faint" style="font-size:12.5px">Загрузка…</div></div>
    </section>`;

  $('pf-status').value = portfolioState.status;
  $('pf-save').addEventListener('click', async () => {
    const btn = $('pf-save'); btn.disabled = true;
    try { await api.savePortfolioSettings(readForm($('pf-settings'))); toast('Сохранено', 'ok'); } catch (e) { toast(e.message, 'err'); } finally { btn.disabled = false; }
  });
  const doSync = async (btn) => {
    btn.disabled = true;
    try { const r = await api.syncPortfolio(); toast(`Синхронизировано: ${r.cases} кейсов`, 'ok'); renderPortfolioTab(body); } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  };
  $('pf-sync').addEventListener('click', (e) => doSync(e.currentTarget));
  $('pf-fill').addEventListener('click', (e) => doSync(e.currentTarget));
  $('pf-new').addEventListener('click', () => portfolioCaseEditor(null));
  $('pf-preview-btn').addEventListener('click', runPortfolioPreview);
  $('pf-preview-text').addEventListener('keydown', (e) => { if (e.key === 'Enter') runPortfolioPreview(); });
  let pfTimer;
  $('pf-q').addEventListener('input', (e) => { clearTimeout(pfTimer); portfolioState.q = e.target.value; pfTimer = setTimeout(loadPortfolioCases, 300); });
  $('pf-status').addEventListener('change', (e) => { portfolioState.status = e.target.value; loadPortfolioCases(); });

  loadPortfolioCases();
  runPortfolioPreview();
}

async function runPortfolioPreview() {
  const input = $('pf-preview-text');
  const out = $('pf-preview-out');
  if (!input || !out) return;
  const text = input.value.trim();
  if (!text) { out.innerHTML = ''; return; }
  out.innerHTML = `<div class="faint" style="font-size:12.5px">…</div>`;
  try {
    const r = await api.previewPortfolio(text);
    const tags = (r.tags || []).map((t) => `<span style="font-size:10.5px;background:var(--surface-2);border:1px solid var(--border);border-radius:6px;padding:1px 6px">${esc(t)}</span>`).join(' ') || '<span class="faint">—</span>';
    const cases = (r.cases || []).map((c) => `<li>${esc(c.title)} <span class="faint">· ${esc(PF_STATUS_LABEL[c.status] || c.status)}</span></li>`).join('') || '<li class="faint">кейсы не выбраны</li>';
    out.innerHTML = `
      <div style="font-size:12px;margin-bottom:6px">Теги задачи: ${tags}</div>
      <div style="font-size:12px;margin-bottom:4px">Выбранные кейсы:</div>
      <ul style="margin:0 0 10px 18px;font-size:12.5px;line-height:1.6">${cases}</ul>
      <div style="font-size:12px;color:var(--text-muted);margin-bottom:4px">Ответ клиенту:</div>
      <pre style="white-space:pre-wrap;background:var(--surface-2);border:1px solid var(--border);border-radius:10px;padding:12px;font-size:12.5px;line-height:1.5;margin:0">${esc(r.reply)}</pre>`;
  } catch (e) {
    out.innerHTML = `<div style="color:var(--danger);font-size:12.5px">Ошибка: ${esc(e.message)}</div>`;
  }
}

async function loadPortfolioCases() {
  const list = $('pf-list');
  if (!list) return;
  list.innerHTML = `<div class="faint" style="font-size:12.5px">Загрузка…</div>`;
  try {
    const { items } = await api.portfolioCases({ q: portfolioState.q, status: portfolioState.status, take: 100 });
    if (!items.length) {
      list.innerHTML = `<div class="faint" style="font-size:12.5px">Кейсов нет. Нажмите «Заполнить с сайта».</div>`;
      return;
    }
    list.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px">${items.map(portfolioCaseCard).join('')}</div>`;
    list.querySelectorAll('[data-pf-edit]').forEach((b) => b.addEventListener('click', () => portfolioCaseEditor(items.find((c) => c.id === b.dataset.pfEdit))));
    list.querySelectorAll('[data-pf-dup]').forEach((b) => b.addEventListener('click', async () => { try { await api.duplicatePortfolioCase(b.dataset.pfDup); toast('Скопировано', 'ok'); loadPortfolioCases(); } catch (e) { toast(e.message, 'err'); } }));
    list.querySelectorAll('[data-pf-toggle]').forEach((b) => b.addEventListener('click', async () => { const c = items.find((x) => x.id === b.dataset.pfToggle); try { await api.updatePortfolioCase(c.id, { isActive: !c.isActive }); loadPortfolioCases(); } catch (e) { toast(e.message, 'err'); } }));
    list.querySelectorAll('[data-pf-del]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Скрыть кейс?')) return; try { await api.deletePortfolioCase(b.dataset.pfDel); toast('Скрыт', 'ok'); loadPortfolioCases(); } catch (e) { toast(e.message, 'err'); } }));
  } catch (e) {
    list.innerHTML = `<div style="color:var(--danger);font-size:12.5px">Ошибка: ${esc(e.message)}</div>`;
  }
}

function portfolioCaseCard(c) {
  const svc = (c.services || []).slice(0, 5).map((t) => `<span style="font-size:10.5px;background:var(--surface-2);border:1px solid var(--border);border-radius:6px;padding:1px 6px">${esc(t)}</span>`).join(' ');
  return `
    <div class="card" style="padding:12px;display:flex;flex-direction:column;gap:7px">
      <div style="display:flex;justify-content:space-between;align-items:start;gap:6px">
        <div style="font-weight:650;font-size:13.5px;line-height:1.3">${esc(c.title)}${c.isFeatured ? ' <span title="Рекомендуемый" style="color:var(--warn)">★</span>' : ''}</div>
        <span style="font-size:10.5px;color:${pfStatusColor(c.status)};white-space:nowrap">${esc(PF_STATUS_LABEL[c.status] || c.status)}</span>
      </div>
      <div style="font-size:11.5px;color:var(--text-muted);line-height:1.4;min-height:32px">${esc(c.subtitle || c.description || '')}</div>
      <div style="display:flex;gap:4px;flex-wrap:wrap">${svc}</div>
      <div style="font-size:10.5px;color:var(--text-muted)">${c.safeToMention === false ? '⚠ не для клиентов · ' : ''}${c.isActive ? '<span style="color:var(--success)">● активен</span>' : '<span>○ скрыт</span>'}</div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:2px">
        <button class="btn" style="padding:4px 9px;font-size:12px" data-pf-edit="${esc(c.id)}">Изменить</button>
        <button class="btn" style="padding:4px 9px;font-size:12px" data-pf-dup="${esc(c.id)}">Копия</button>
        <button class="btn" style="padding:4px 9px;font-size:12px" data-pf-toggle="${esc(c.id)}">${c.isActive ? 'Скрыть' : 'Показать'}</button>
        <button class="btn" style="padding:4px 9px;font-size:12px;color:var(--danger)" data-pf-del="${esc(c.id)}">Убрать</button>
      </div>
    </div>`;
}

function portfolioCaseEditor(cs) {
  const c = cs || {};
  const body = `
    ${field('Название', inputEl('title', c.title))}
    ${field('Подзаголовок (короткое описание для ответа)', inputEl('subtitle', c.subtitle))}
    ${field('Описание', textareaEl('description', c.description, 3))}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      ${field('Статус', selectEl('status', c.status || 'public', [['public', 'публичный'], ['demo', 'demo'], ['soon', 'скоро'], ['private', 'private'], ['nda', 'NDA'], ['open_source', 'open source']]))}
      ${field('Порядок', inputEl('sortOrder', c.sortOrder, 'type="number"'))}
    </div>
    ${field('Услуги (теги через запятую: landing, crm, ai, ecommerce, miniapp, automation …)', inputEl('services', (c.services || []).join(', ')))}
    ${field('Категории (через запятую)', inputEl('categories', (c.categories || []).join(', ')))}
    ${field('Ниши (через запятую)', inputEl('targetNiches', (c.targetNiches || []).join(', ')))}
    ${field('Стек (через запятую)', inputEl('techStack', (c.techStack || []).join(', ')))}
    ${field('Теги (через запятую)', inputEl('tags', (c.tags || []).join(', ')))}
    ${field('Что сделано (по строке на пункт)', textareaEl('whatDone', (c.whatDone || []).join('\n'), 3))}
    ${field('Бизнес-ценность', inputEl('businessValue', c.businessValue))}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      ${field('Ссылка-источник', inputEl('sourceUrl', c.sourceUrl))}
      ${field('Ссылка на проект', inputEl('projectUrl', c.projectUrl))}
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin-top:6px">
      ${toggleEl('isActive', c.isActive !== false, 'Активен')}
      ${toggleEl('isFeatured', !!c.isFeatured, 'Рекомендуемый')}
      ${toggleEl('safeToMention', c.safeToMention !== false, 'Можно клиентам')}
    </div>`;
  openModal(cs ? 'Изменить кейс' : 'Новый кейс', body, {
    wide: true,
    onSave: async (root) => {
      const f = readForm(root);
      const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
      const payload = {
        title: f.title, subtitle: f.subtitle || null, description: f.description,
        status: f.status, sortOrder: f.sortOrder,
        services: list(f.services), categories: list(f.categories), targetNiches: list(f.targetNiches),
        techStack: list(f.techStack), tags: list(f.tags),
        whatDone: String(f.whatDone || '').split('\n').map((x) => x.trim()).filter(Boolean),
        businessValue: f.businessValue || null, sourceUrl: f.sourceUrl || null, projectUrl: f.projectUrl || null,
        isActive: f.isActive, isFeatured: f.isFeatured, safeToMention: f.safeToMention,
      };
      if (!payload.title) throw new Error('Введите название');
      if (!payload.description) throw new Error('Введите описание');
      if (cs) await api.updatePortfolioCase(cs.id, payload);
      else await api.createPortfolioCase(payload);
      toast('Сохранено', 'ok');
      loadPortfolioCases();
    },
  });
}

// ===========================================================================
// URGENT notifications settings (spec §10)
// ===========================================================================
async function renderUrgentTab(body) {
  const s = await api.urgentSettings();
  body.innerHTML = `
    <section class="card card-pad" id="urg-form">
      <div class="sec-label">Срочные уведомления</div>
      <p class="faint" style="font-size:11.5px;margin:0 0 10px">Когда менеджеру нужно вмешаться быстро: жалоба, проблема с оплатой, просьба человека, горящий срок, крупный бюджет, повторные сообщения.</p>
      ${toggleEl('urgentNotificationsEnabled', s.urgentNotificationsEnabled, 'Включить срочные уведомления')}
      ${toggleEl('urgentTelegramEnabled', s.urgentTelegramEnabled, 'Громкий пуш менеджеру в Telegram')}
      ${toggleEl('urgentPanelBadgeEnabled', s.urgentPanelBadgeEnabled, 'Красный бейдж в панели')}
      ${toggleEl('urgentSoundEnabled', s.urgentSoundEnabled, 'Звук при новом срочном')}
      ${toggleEl('urgentPauseAutopilotOnCritical', s.urgentPauseAutopilotOnCritical, 'Останавливать автопилот при critical')}
      ${toggleEl('urgentSendClientHandoffMessage', s.urgentSendClientHandoffMessage, 'Писать клиенту «передал менеджеру»')}
      ${toggleEl('urgentQuietHoursOverride', s.urgentQuietHoursOverride, 'Игнорировать тихие часы для срочных')}
      ${field('Минимальная важность для уведомления', selectEl('urgentMinSeverityToNotify', s.urgentMinSeverityToNotify, [['warning', 'warning и выше'], ['urgent', 'urgent и выше'], ['critical', 'только critical']]))}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        ${field('Окно дедупликации, мин', inputEl('urgentDedupWindowMinutes', s.urgentDedupWindowMinutes, 'type="number" min="1"'))}
        ${field('Крупный бюджет от, ₽ (пусто = выкл)', inputEl('urgentHotLeadBudgetRub', s.urgentHotLeadBudgetRub, 'type="number" min="0"'))}
        ${field('Повторных сообщений', inputEl('urgentRepeatedMessagesCount', s.urgentRepeatedMessagesCount, 'type="number" min="2"'))}
        ${field('Окно повторов, мин', inputEl('urgentRepeatedMessagesWindowMinutes', s.urgentRepeatedMessagesWindowMinutes, 'type="number" min="1"'))}
      </div>
      ${field('Свои ключевые слова (через запятую)', inputEl('urgentKeywords', (s.urgentKeywords || []).join(', ')))}
      <div style="margin-top:14px;display:flex;justify-content:flex-end"><button class="btn btn-primary" id="urg-save">Сохранить</button></div>
    </section>`;
  $('urg-save').addEventListener('click', async () => {
    const btn = $('urg-save'); btn.disabled = true;
    const f = readForm($('urg-form'));
    const patch = {
      ...f,
      urgentKeywords: String(f.urgentKeywords || '').split(',').map((x) => x.trim()).filter(Boolean),
      urgentHotLeadBudgetRub: f.urgentHotLeadBudgetRub === '' || f.urgentHotLeadBudgetRub == null ? null : Number(f.urgentHotLeadBudgetRub),
    };
    try { await api.saveUrgentSettings(patch); toast('Сохранено', 'ok'); } catch (e) { toast(e.message, 'err'); } finally { btn.disabled = false; }
  });
}

async function renderTemplatesTab(body) {
  const templates = await api.templates();
  body.innerHTML = `<section class="card card-pad">
    <div class="sec-label">Заготовки сообщений</div>
    <p class="faint" style="font-size:11.5px;margin:0 0 12px">Переменные: {client_name} {niche} {service_title} {estimate_lines} {total_range} {payment_link} {payment_details} {manager_name}</p>
    <div id="tpl-list">${templates.map(templateRow).join('')}</div>
  </section>`;
  body.querySelectorAll('[data-tpl-save]').forEach((b) => b.addEventListener('click', async () => {
    const key = b.dataset.tplSave;
    const ta = body.querySelector(`textarea[data-tpl="${key}"]`);
    const active = body.querySelector(`input[data-tplactive="${key}"]`);
    b.disabled = true;
    try { await api.saveTemplate(key, { body: ta.value, isActive: active.checked }); toast('Сохранено', 'ok'); } catch (e) { toast(e.message, 'err'); } finally { b.disabled = false; }
  }));
}

function templateRow(t) {
  return `
    <div style="border:1px solid var(--border);border-radius:10px;padding:12px;margin-bottom:10px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
        <b style="font-size:13px">${esc(t.title)}</b>
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text-muted)"><input type="checkbox" data-tplactive="${esc(t.key)}" ${t.isActive ? 'checked' : ''} /> активен</label>
      </div>
      <textarea class="input" data-tpl="${esc(t.key)}" rows="3" style="resize:vertical;font-family:inherit;font-size:12.5px">${esc(t.body)}</textarea>
      <div style="display:flex;justify-content:flex-end;margin-top:6px"><button class="btn" style="padding:4px 12px;font-size:12px" data-tpl-save="${esc(t.key)}">Сохранить</button></div>
    </div>`;
}

// ===========================================================================
// Memory management panel (spec §2) — appended into the Memory screen by app.js
// ===========================================================================
export async function renderMemoryManage(mountId) {
  const box = document.getElementById(mountId);
  if (!box) return;
  try {
    const docs = await api.memoryDocuments();
    const docsHtml = docs.length
      ? docs.map((d) => `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;border:1px solid var(--border);border-radius:9px;padding:9px 11px;margin-bottom:8px">
          <div style="font-size:12.5px">
            <b>${esc(d.title)}</b> <span class="faint">· ${esc(d.namespace)} · ${esc(d.source)} · ${d.chars} симв. · ${new Date(d.updatedAt).toLocaleDateString('ru-RU')}</span>
            ${d.disabled ? '<span style="color:var(--danger)"> · отключена</span>' : ''}
          </div>
          <div style="display:flex;gap:6px">
            <button class="btn" style="padding:3px 9px;font-size:12px" data-mtoggle="${esc(d.id)}" data-dis="${d.disabled ? '0' : '1'}">${d.disabled ? 'Включить' : 'Отключить'}</button>
            <button class="btn" style="padding:3px 9px;font-size:12px;color:var(--danger)" data-mdel="${esc(d.id)}">Удалить</button>
          </div>
        </div>`).join('')
      : `<div class="faint" style="font-size:12.5px">Записей нет.</div>`;
    box.innerHTML = `
      ${docsHtml}
      <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">
        <button class="btn" style="color:var(--danger)" data-purge="kb">Очистить базу знаний</button>
        <button class="btn" style="color:var(--danger)" data-purge="imported">Очистить импорт переписок</button>
        <button class="btn" style="color:var(--danger)" data-purge="all">Очистить всю память</button>
      </div>
      <p class="faint" style="font-size:11px;margin-top:8px">Очистка убирает старый/нерелевантный контекст (например, прежние офферы), чтобы он не всплывал в ответах.</p>`;
    box.querySelectorAll('[data-mtoggle]').forEach((b) => b.addEventListener('click', async () => { try { await api.toggleMemoryDoc(b.dataset.mtoggle, b.dataset.dis === '1'); renderMemoryManage(mountId); } catch (e) { toast(e.message, 'err'); } }));
    box.querySelectorAll('[data-mdel]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Удалить запись памяти?')) return; try { await api.deleteMemoryDoc(b.dataset.mdel); toast('Удалено', 'ok'); renderMemoryManage(mountId); } catch (e) { toast(e.message, 'err'); } }));
    box.querySelectorAll('[data-purge]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Очистить память? Действие необратимо.')) return; try { const r = await api.purgeMemory(b.dataset.purge); toast('Очищено', 'ok'); renderMemoryManage(mountId); } catch (e) { toast(e.message, 'err'); } }));
  } catch (e) {
    box.innerHTML = `<div style="color:var(--danger);font-size:12.5px">Ошибка: ${esc(e.message)}</div>`;
  }
}
