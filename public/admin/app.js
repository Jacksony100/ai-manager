// ============================================================================
// AI Manager — operator console (vanilla ES modules, no build step).
//
// Structure of this file:
//   1.  constants / state
//   2.  boot + auth (login flow unchanged: POST /admin/login → bearer token
//       in sessionStorage; token is never rendered anywhere)
//   3.  hash router + shell (sidebar / tabbar / topbar / session menu)
//   4.  shared data loaders (overview + connections, small in-memory cache)
//   5.  screens: Command Center, Inbox, Attention, Payments, Memory,
//       System Health, Settings
//   6.  generic helpers (skeleton / empty / error / toast / copy)
//
// Safety rules implemented here (spec §5.2 / §13):
//   - manual send is disabled with a visible reason when the lead has no
//     businessConnectionId or its connection has can_reply=false;
//   - manual send to a lead NOT in human_takeover requires an explicit
//     confirm step ("Отправить и взять диалог");
//   - every piece of user-controlled text goes through escapeHtml().
// ============================================================================

import { api, getToken, setToken, clearToken, ApiError } from './api.js';
import {
  escapeHtml, formatMoney, formatRelative, formatDateTime, formatShortDateTime, truncate,
  personName, initials, avatarColor, leadStatusMeta, leadStatusBadge,
  approvalStatusBadge, paymentStatusBadge, approvalTypeLabel, eventMeta, plural,
} from './format.js';
import { initExt, renderServices, renderAiManager, renderMemoryManage } from './admin-ext.js';

const REFRESH_MS = 15_000;
const ROUTES = ['command', 'inbox', 'attention', 'services', 'aimanager', 'payments', 'memory', 'health', 'settings'];
const $ = (id) => document.getElementById(id);

const state = {
  route: 'command',
  inbox: {
    leadId: null,
    filter: '',
    q: '',
    confirmSend: false,
    cockpitOpen: false,
    lead: null, // last loaded lead detail (for cockpit re-render)
  },
  attention: { onlyPending: true, editingId: null },
  cache: { overview: null, overviewAt: 0, connections: null, connectionsAt: 0 },
};

const wideMql = window.matchMedia('(min-width: 1280px)');

// =========================================================================
// 1. Boot / auth
// =========================================================================

function boot() {
  initExt({ toast, navigate });
  wireLogin();
  wireShell();
  window.addEventListener('admin:unauthorized', showLogin);
  window.addEventListener('hashchange', onHashChange);
  if (getToken()) showApp();
  else showLogin();
}

function showLogin() {
  stopPolling();
  $('app').hidden = true;
  $('login-screen').hidden = false;
  $('login-error').hidden = true;
  setTimeout(() => $('login-user')?.focus(), 50);
}

function showApp() {
  $('login-screen').hidden = true;
  $('app').hidden = false;
  applyHash();
  render();
  refreshShell();
  startPolling();
  // Whether to beep on new urgent alerts (loaded once; failures leave it off).
  api.urgentSettings().then((s) => { state.cache.urgentSound = !!s.urgentSoundEnabled; }).catch(() => {});
}

function wireLogin() {
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = $('login-user').value.trim();
    const password = $('login-pass').value;
    if (!username || !password) return;
    const btn = $('login-submit');
    const err = $('login-error');
    err.hidden = true;
    btn.disabled = true;
    btn.textContent = 'Вхожу…';
    try {
      const { token } = await api.login(username, password);
      setToken(token);
      $('login-pass').value = '';
      showApp();
    } catch (e2) {
      clearToken();
      err.textContent = e2 instanceof ApiError ? e2.message : 'Не удалось подключиться';
      err.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Войти';
    }
  });
}

// =========================================================================
// 2. Router + shell
// =========================================================================

function parseHash() {
  const h = (location.hash || '').replace(/^#\/?/, '');
  const [route, arg] = h.split('/');
  if (!ROUTES.includes(route)) return { route: 'command', arg: null };
  return { route, arg: arg || null };
}

function applyHash() {
  const { route, arg } = parseHash();
  state.route = route;
  if (route === 'inbox') {
    if (arg !== state.inbox.leadId) state.inbox.confirmSend = false;
    state.inbox.leadId = arg;
  }
  syncNav();
}

function navigate(route, arg) {
  const next = `#/${route}${arg ? `/${arg}` : ''}`;
  if (location.hash === next) {
    applyHash();
    render();
  } else {
    location.hash = next; // hashchange handler renders
  }
}

function onHashChange() {
  if ($('app').hidden) return;
  const prevRoute = state.route;
  const prevLead = state.inbox.leadId;
  applyHash();
  // Lightweight path: switching leads inside the inbox keeps the list DOM
  // (and its scroll position) intact — only the thread column reloads.
  if (prevRoute === 'inbox' && state.route === 'inbox' && $('inbox')) {
    const inbox = $('inbox');
    inbox.classList.toggle('mode-thread', Boolean(state.inbox.leadId));
    inbox.classList.toggle('mode-list', !state.inbox.leadId);
    document.querySelectorAll('.lead-row').forEach((b) => {
      b.classList.toggle('on', b.dataset.id === state.inbox.leadId);
    });
    if (state.inbox.leadId) {
      if (state.inbox.leadId !== prevLead) loadThread(state.inbox.leadId);
    } else {
      state.inbox.lead = null;
      const col = $('thread-col');
      if (col) col.innerHTML = threadPlaceholderHtml();
      updateCockpitVisibility();
    }
    return;
  }
  render();
}

function syncNav() {
  document.querySelectorAll('.nav-item[data-route]').forEach((b) => {
    b.classList.toggle('on', b.dataset.route === state.route);
  });
  document.querySelectorAll('.tab[data-route]').forEach((b) => {
    b.classList.toggle('on', b.dataset.route === state.route);
  });
}

function wireShell() {
  document.querySelectorAll('.nav-item[data-route], .tab[data-route]').forEach((b) => {
    b.addEventListener('click', () => navigate(b.dataset.route));
  });

  // Mobile "Ещё" sheet
  $('tab-more').addEventListener('click', () => { $('more-sheet').hidden = false; });
  $('more-backdrop').addEventListener('click', () => { $('more-sheet').hidden = true; });
  document.querySelectorAll('#more-sheet .sheet-item').forEach((b) => {
    b.addEventListener('click', () => {
      $('more-sheet').hidden = true;
      navigate(b.dataset.route);
    });
  });

  // Refresh
  $('refresh-btn').addEventListener('click', () => {
    $('refresh-btn').classList.add('spin');
    invalidateCaches();
    Promise.resolve(render()).finally(() => {
      refreshShell();
      setTimeout(() => $('refresh-btn').classList.remove('spin'), 500);
    });
  });

  // Session menu
  const sBtn = $('session-btn');
  const sMenu = $('session-menu');
  sBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = sMenu.hidden;
    sMenu.hidden = !open;
    sBtn.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => {
    if (!sMenu.hidden && !sMenu.contains(e.target) && e.target !== sBtn) {
      sMenu.hidden = true;
      sBtn.setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      sMenu.hidden = true;
      $('more-sheet').hidden = true;
    }
  });
  $('logout-btn').addEventListener('click', () => {
    clearToken();
    showLogin();
  });

  // Autopilot pill → settings
  $('autopilot-pill').addEventListener('click', () => navigate('settings'));

  // Global search → inbox query
  const gs = $('global-search');
  let gt;
  gs.addEventListener('input', () => {
    clearTimeout(gt);
    gt = setTimeout(() => {
      state.inbox.q = gs.value.trim();
      if (state.route !== 'inbox') navigate('inbox');
      else {
        const local = $('lead-q');
        if (local && local.value !== state.inbox.q) local.value = state.inbox.q;
        loadLeadList();
      }
    }, 300);
  });

  // Cockpit inline ↔ drawer on resize
  const onMql = () => { if (state.route === 'inbox') updateCockpitVisibility(); };
  if (wideMql.addEventListener) wideMql.addEventListener('change', onMql);
  else wideMql.addListener(onMql);
}

// Topbar pill + nav counters + sidebar health line.
async function refreshShell() {
  try {
    const s = await loadOverview();
    const pill = $('autopilot-pill');
    pill.hidden = false;
    const on = Boolean(s.autopilot?.globalEnabled) && s.autopilot?.defaultMode === 'autopilot';
    pill.classList.toggle('off', !on);
    $('autopilot-text').textContent = on ? 'Автопилот включён' : 'Автопилот выключен';

    // Attention badge counts pending approvals + open urgent/critical alerts.
    const urgentOpen = s.urgentOpen || 0;
    const attention = (s.pendingApprovals || 0) + urgentOpen;
    setCount('nav-count-inbox', s.needsAttention);
    setCount('nav-count-attention', attention);
    setCount('tab-badge-inbox', s.needsAttention);
    setCount('tab-badge-attention', attention);

    // Beep once when a NEW urgent/critical alert appears (best-effort, spec §13.5).
    if (state.cache.urgentLast != null && urgentOpen > state.cache.urgentLast && state.cache.urgentSound) {
      urgentBeep();
    }
    state.cache.urgentLast = urgentOpen;

    const dot = $('sf-health-dot');
    const text = $('sf-health-text');
    if (s.failedJobsLast24h > 0) {
      dot.className = 'halo-dot halo-warning';
      text.textContent = `Сбои в очереди: ${s.failedJobsLast24h} за 24ч`;
    } else {
      dot.className = 'halo-dot halo-success';
      text.textContent = 'Очередь здорова';
    }
  } catch {
    /* non-fatal: shell keeps last known state */
  }
}

function setCount(id, n) {
  const el = $(id);
  if (!el) return;
  if (n > 0) {
    el.hidden = false;
    el.textContent = n > 99 ? '99+' : String(n);
  } else {
    el.hidden = true;
  }
}

// =========================================================================
// 3. Shared loaders (tiny cache so shell + views don't double-fetch)
// =========================================================================

function invalidateCaches() {
  state.cache.overviewAt = 0;
  state.cache.connectionsAt = 0;
}

async function loadOverview() {
  const now = Date.now();
  if (state.cache.overview && now - state.cache.overviewAt < 10_000) return state.cache.overview;
  const stats = await api.overview();
  state.cache.overview = stats;
  state.cache.overviewAt = now;
  return stats;
}

async function loadConnections() {
  const now = Date.now();
  if (state.cache.connections && now - state.cache.connectionsAt < 60_000) return state.cache.connections;
  const connections = await api.connections();
  state.cache.connections = connections;
  state.cache.connectionsAt = now;
  return connections;
}

// =========================================================================
// 4. Render dispatcher
// =========================================================================

async function render() {
  const view = $('view');
  view.classList.toggle('is-inbox', state.route === 'inbox');
  try {
    if (state.route === 'command') await renderCommand();
    else if (state.route === 'inbox') await renderInbox();
    else if (state.route === 'attention') await renderAttention();
    else if (state.route === 'services') await renderServices();
    else if (state.route === 'aimanager') await renderAiManager();
    else if (state.route === 'payments') await renderPayments();
    else if (state.route === 'memory') renderMemory();
    else if (state.route === 'health') await renderHealth();
    else if (state.route === 'settings') await renderSettings();
  } catch (e) {
    view.innerHTML = `<div class="view">${errorStateHtml('Не удалось загрузить экран', errMsg(e))}</div>`;
    wireRetry(view);
  }
}

function wireRetry(root) {
  root.querySelectorAll('[data-retry]').forEach((b) => b.addEventListener('click', () => render()));
}

// =========================================================================
// 5.1 Command Center
// =========================================================================

async function renderCommand() {
  const view = $('view');
  view.innerHTML = `
    <div class="view">
      <div class="view-head">
        <div>
          <h1>Командный центр</h1>
          <p class="vh-sub">Состояние автопилота, лидов и денег — понятно за 10 секунд.</p>
        </div>
        <div class="vh-meta" id="cc-updated"></div>
      </div>
      <div id="cc-body">
        <div class="skel-list">
          <div class="skeleton" style="height:110px"></div>
          <div class="skeleton" style="height:180px"></div>
          <div class="skeleton" style="height:140px"></div>
        </div>
      </div>
    </div>`;

  const [stats, queue, connections, events] = await Promise.all([
    loadOverview(),
    api.queueHealth().catch(() => null),
    loadConnections().catch(() => null),
    api.events({ take: 8 }).catch(() => []),
  ]);

  const upd = $('cc-updated');
  if (upd) {
    upd.innerHTML = `<span class="halo-dot halo-success"></span><span>Обновлено ${escapeHtml(formatRelative(stats.generatedAt))}</span>`;
  }

  const lbs = stats.leadsByStatus || {};
  const canReplyFalse = Array.isArray(connections)
    ? connections.filter((c) => !c.canReply).length
    : null;

  const attCards = [
    { n: stats.urgentOpen ?? 0, hint: 'urgent/critical', label: 'Срочно вмешаться', tone: 'danger', route: 'attention' },
    { n: stats.pendingApprovals, hint: 'approvals', label: 'Ждут одобрения', tone: 'accent', route: 'attention' },
    { n: lbs.human_needed ?? 0, hint: 'human_needed', label: 'Нужен менеджер', tone: 'danger', route: 'inbox', filter: 'human_needed' },
    { n: lbs.human_takeover ?? 0, hint: 'takeover', label: 'Ручной режим', tone: 'warning', route: 'inbox', filter: 'human_takeover' },
    { n: stats.failedJobsLast24h, hint: 'failed jobs · 24ч', label: 'Сбои в очереди', tone: 'warning', route: 'health' },
    { n: canReplyFalse, hint: 'telegram', label: 'can_reply = false', tone: 'warning', route: 'settings' },
  ];

  const apOn = Boolean(stats.autopilot?.globalEnabled) && stats.autopilot?.defaultMode === 'autopilot';
  const activeConnections = Array.isArray(connections) ? connections.filter((c) => c.isEnabled).length : null;
  const canReplyTrue = Array.isArray(connections) ? connections.filter((c) => c.canReply).length : null;

  const revenue = stats.revenue || {};
  const total = Object.values(lbs).reduce((a, b) => a + b, 0) || 1;
  const funnel = Object.keys(lbs).map((st) => {
    const c = lbs[st];
    const pct = Math.round((c / total) * 100);
    return `<div class="funnel-row"><span>${escapeHtml(leadStatusMeta(st).label)}</span><span class="funnel-track"><span class="funnel-fill" style="width:${pct}%"></span></span><span class="funnel-count">${c}</span></div>`;
  }).join('');

  const counts = queue?.counts || null;
  const failed = counts?.failed ?? 0;
  const lastFail = queue?.recentFailed?.[0] || null;

  const feed = (events || []).map((e) => {
    const meta = eventMeta(e.type);
    return `
      <div class="feed-row">
        <span class="fr-dot bg-${meta.tone}"></span>
        <span class="fr-text">${escapeHtml(meta.label)}</span>
        <span class="fr-time">${escapeHtml(formatRelative(e.createdAt))}</span>
      </div>`;
  }).join('');

  $('cc-body').innerHTML = `
    <section style="margin-bottom:18px">
      <div class="sec-label">Требует внимания</div>
      <div class="grid-cards g-auto-180">
        ${attCards.map((c) => `
          <button class="att-card" data-go="${c.route}" ${c.filter ? `data-filter="${c.filter}"` : ''}>
            <span class="ac-bar bg-${c.tone}"></span>
            <span class="ac-hint"><span>${escapeHtml(c.hint)}</span><span class="halo-dot ${c.n ? `halo-${c.tone === 'accent' ? 'success' : c.tone}` : 'halo-muted'}"></span></span>
            <span class="ac-num t-${c.tone}">${c.n === null ? '—' : c.n}</span>
            <span class="ac-label">${escapeHtml(c.label)}</span>
          </button>`).join('')}
      </div>
    </section>

    <div class="cc-columns">
      <div class="cc-main">
        <section class="card card-pad">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px">
            <div>
              <div class="sec-label" style="margin-bottom:0">Автопилот</div>
              <div style="display:flex;align-items:center;gap:9px;margin-top:9px">
                <span class="halo-dot ${apOn ? 'halo-success' : 'halo-warning'}"></span>
                <span style="font-size:16px;font-weight:600;letter-spacing:-.2px">${apOn ? 'Включён — бот отвечает автоматически' : 'Выключен — бот молчит'}</span>
              </div>
            </div>
            <span class="pill ${apOn ? 'pill-success' : 'pill-warning'}">${apOn ? 'autopilot' : escapeHtml(stats.autopilot?.defaultMode || 'off')}</span>
          </div>
          <div class="stat-grid" style="margin-top:18px">
            <div class="stat-cell"><span class="sc-val">${activeConnections === null ? '—' : activeConnections}</span><span class="sc-label">Активные подключения</span></div>
            <div class="stat-cell"><span class="sc-val t-success">${canReplyTrue === null ? '—' : canReplyTrue}</span><span class="sc-label">Бот может отвечать</span></div>
            <div class="stat-cell"><span class="sc-val t-warning">${lbs.human_takeover ?? 0}</span><span class="sc-label">Ручной режим</span></div>
            <div class="stat-cell"><span class="sc-val t-danger">${lbs.blocked ?? 0}</span><span class="sc-label">Заблокированы</span></div>
          </div>
        </section>

        <section>
          <div class="sec-label">Деньги</div>
          <div class="grid-cards g-auto-150">
            <div class="kpi-card"><span class="kc-label">Выручка сегодня</span><span class="kc-val">${escapeHtml(formatMoney(revenue.today))}</span><span class="kc-sub t-success">${stats.paymentsSucceededToday} ${plural(stats.paymentsSucceededToday, 'оплата', 'оплаты', 'оплат')}</span></div>
            <div class="kpi-card"><span class="kc-label">За 7 дней</span><span class="kc-val">${escapeHtml(formatMoney(revenue.week))}</span><span class="kc-sub">${stats.leadsThisWeek} новых лидов</span></div>
            <div class="kpi-card"><span class="kc-label">За месяц</span><span class="kc-val">${escapeHtml(formatMoney(revenue.month))}</span><span class="kc-sub">месяц-к-дате</span></div>
            <div class="kpi-card"><span class="kc-label">За всё время</span><span class="kc-val">${escapeHtml(formatMoney(revenue.allTime))}</span><span class="kc-sub">${stats.leadsToday} ${plural(stats.leadsToday, 'лид', 'лида', 'лидов')} сегодня</span></div>
          </div>
        </section>

        <section class="card card-pad">
          <div class="sec-label">Воронка лидов</div>
          ${funnel || '<p class="muted" style="margin:0">Лидов пока нет.</p>'}
        </section>
      </div>

      <div class="cc-side">
        <section class="card" style="padding:18px 18px 8px">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
            <span style="font-size:14px;font-weight:600">Очередь</span>
            ${counts
              ? `<span class="pill ${failed > 0 ? 'pill-warning' : 'pill-success'}">${failed > 0 ? 'Есть сбои' : 'Очередь здорова'}</span>`
              : '<span class="pill pill-muted">Недоступна</span>'}
          </div>
          ${counts ? `
            <div class="kv-row"><span class="k">В ожидании</span><span class="v">${counts.waiting ?? 0}</span></div>
            <div class="kv-row"><span class="k">Отложенные</span><span class="v">${counts.delayed ?? 0}</span></div>
            <div class="kv-row"><span class="k">Активные</span><span class="v v-info">${counts.active ?? 0}</span></div>
            <div class="kv-row"><span class="k">Сбои</span><span class="v ${failed > 0 ? 'v-danger' : ''}">${failed}</span></div>
            ${lastFail ? `<div class="kv-row"><span class="k">Последний сбой</span><span class="v v-warning" title="${escapeHtml(lastFail.failedReason || '')}">${escapeHtml(truncate(lastFail.failedReason || '—', 28))}</span></div>` : ''}
            <div style="height:10px"></div>`
            : '<p class="muted" style="font-size:12.5px;padding-bottom:12px;margin:0">Redis недоступен. Ответы могут не планироваться.</p>'}
        </section>

        <section class="card" style="padding:18px 18px 10px">
          <div style="font-size:14px;font-weight:600;margin-bottom:8px">Последние события</div>
          ${feed || '<p class="muted" style="font-size:12.5px;padding-bottom:10px;margin:0">Событий пока нет.</p>'}
        </section>
      </div>
    </div>`;

  $('cc-body').querySelectorAll('[data-go]').forEach((b) => {
    b.addEventListener('click', () => {
      if (b.dataset.filter) state.inbox.filter = b.dataset.filter;
      navigate(b.dataset.go);
    });
  });
}

// =========================================================================
// 5.2 Inbox (3 columns: lead list / thread / cockpit)
// =========================================================================

const LEAD_FILTERS = [
  ['', 'Все'], ['new', 'Новые'], ['human_needed', 'Нужен менеджер'], ['brief_ready', 'Бриф готов'],
  ['payment_sent', 'Счёт'], ['paid', 'Оплачено'], ['human_takeover', 'Ручной'], ['blocked', 'Блок'],
];

function threadPlaceholderHtml() {
  return `
    <div class="thread-placeholder">
      <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
      <b style="font-size:14px;color:var(--text-muted)">Выберите диалог</b>
      <span style="font-size:12.5px">История, бриф и оплаты появятся здесь.</span>
    </div>`;
}

async function renderInbox() {
  const view = $('view');
  const mode = state.inbox.leadId ? 'mode-thread' : 'mode-list';
  view.innerHTML = `
    <div class="inbox ${mode}" id="inbox">
      <aside class="lead-col">
        <div class="lead-col-head">
          <div class="lch-top">
            <h2>Входящие</h2>
            <span class="lch-count" id="lead-count"></span>
          </div>
          <div class="lead-search">
            <input id="lead-q" class="input" type="search" placeholder="Имя, @username, chat id…" value="${escapeHtml(state.inbox.q)}" aria-label="Поиск по лидам" />
          </div>
          <div class="chip-row" id="lead-chips">
            ${LEAD_FILTERS.map(([val, lbl]) => `<button class="chip ${state.inbox.filter === val ? 'on' : ''}" data-v="${val}">${lbl}</button>`).join('')}
          </div>
        </div>
        <div class="lead-scroll" id="lead-list">${skel(5, 64)}</div>
      </aside>
      <section class="thread-col" id="thread-col">${threadPlaceholderHtml()}</section>
      <button class="cockpit-backdrop" id="cockpit-backdrop" hidden aria-label="Закрыть карточку лида"></button>
      <aside class="cockpit" id="cockpit" hidden aria-label="Карточка лида"></aside>
    </div>`;

  const q = $('lead-q');
  let t;
  q.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      state.inbox.q = q.value.trim();
      loadLeadList();
    }, 300);
  });
  $('lead-chips').querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', () => {
      state.inbox.filter = b.dataset.v;
      $('lead-chips').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      loadLeadList();
    });
  });
  $('cockpit-backdrop').addEventListener('click', () => {
    state.inbox.cockpitOpen = false;
    updateCockpitVisibility();
  });

  await Promise.all([loadLeadList(), state.inbox.leadId ? loadThread(state.inbox.leadId) : Promise.resolve()]);
}

async function loadLeadList() {
  const root = $('lead-list');
  if (!root) return;
  let leads;
  try {
    leads = await api.leads({
      status: state.inbox.filter || undefined,
      q: state.inbox.q || undefined,
      take: 100,
    });
  } catch (e) {
    root.innerHTML = `<div class="empty-state plain"><b>Ошибка загрузки</b><span class="es-sub">${escapeHtml(errMsg(e))}</span></div>`;
    return;
  }
  const cnt = $('lead-count');
  if (cnt) cnt.textContent = `${leads.length} ${plural(leads.length, 'диалог', 'диалога', 'диалогов')}`;
  if (!leads.length) {
    root.innerHTML = `<div class="empty-state plain"><b>Нет лидов в этом фильтре.</b><span class="es-sub">Заявки появятся, когда кто-то напишет.</span></div>`;
    return;
  }
  root.innerHTML = leads.map((l) => {
    const meta = leadStatusMeta(l.status);
    const snippet = truncate(l.brief?.task || l.brief?.generatedSummary || '', 64)
      || `${l._count?.messages ?? 0} ${plural(l._count?.messages ?? 0, 'сообщение', 'сообщения', 'сообщений')}`;
    const hasPay = (l._count?.payments ?? 0) > 0;
    return `
      <button class="lead-row ${l.id === state.inbox.leadId ? 'on' : ''}" data-id="${escapeHtml(l.id)}">
        <span class="avatar" style="background:${avatarColor(l.id)}">${escapeHtml(initials(l))}</span>
        <span class="lr-main">
          <span class="lr-top">
            <span class="lr-name">${escapeHtml(personName(l))}</span>
            ${l.status === 'human_needed' ? '<span class="lr-dot" title="Нужен менеджер"></span>' : ''}
            <span class="lr-time">${escapeHtml(formatRelative(l.lastUserMessageAt || l.updatedAt))}</span>
          </span>
          <span class="lr-snippet">${escapeHtml(snippet)}</span>
          <span class="lr-meta">
            <span class="badge ${meta.cls}">${escapeHtml(meta.label)}</span>
            ${hasPay ? '<span class="badge b-violet" title="Есть платежи">₽</span>' : ''}
            ${l.lastIntent ? `<span class="lr-intent">${escapeHtml(l.lastIntent)}</span>` : ''}
          </span>
        </span>
      </button>`;
  }).join('');
  root.querySelectorAll('.lead-row').forEach((b) => {
    b.addEventListener('click', () => navigate('inbox', b.dataset.id));
  });
}

async function loadThread(id) {
  const col = $('thread-col');
  if (!col) return;
  col.innerHTML = `<div style="padding:16px">${skel(4, 60)}</div>`;
  let lead;
  try {
    // Connections are needed for the can_reply send-block check before the
    // composer renders; a failure only downgrades the check to "нет данных".
    await loadConnections().catch(() => null);
    lead = await api.lead(id);
  } catch (e) {
    col.innerHTML = `<div style="padding:16px">${errorStateHtml('Не удалось открыть диалог', errMsg(e))}</div>`;
    wireRetry(col);
    return;
  }
  state.inbox.lead = lead;
  // Admin opened the dialog → mark inbound read (best-effort "two checks", §14).
  api.markConversationRead(id, 'admin').catch(() => {});
  renderThread(lead);
  renderCockpit(lead);
  updateCockpitVisibility();
}

// Open/acknowledged urgent alerts on this lead → in-chat banner (spec §13.4).
function buildUrgentBanner(lead) {
  const alerts = (lead.urgentAlerts || []).filter((a) => a.status === 'open' || a.status === 'acknowledged');
  if (!alerts.length) return '';
  const a = alerts[0];
  const paused = lead.status === 'human_needed' || lead.status === 'human_takeover';
  const sevColor = { critical: 'var(--danger)', urgent: 'var(--warn)', warning: 'var(--accent)' }[a.severity] || 'var(--text-muted)';
  return `
    <div class="inline-alert ia-danger" style="margin:10px 12px 0;flex-direction:column;align-items:stretch;gap:8px">
      <div style="display:flex;align-items:center;gap:8px">
        <span style="font-size:15px">🚨</span>
        <div style="flex:1;min-width:0;font-size:12.5px">
          <b style="color:${sevColor}">Срочный алерт · ${escapeHtml(a.severity)}</b> — ${escapeHtml(a.reason)}
          <div class="faint" style="font-size:11.5px">Автопилот ${paused ? 'на паузе' : 'активен'} · ${escapeHtml(formatRelative(a.createdAt))}</div>
        </div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <button class="btn btn-sm" data-urg-takeover="${escapeHtml(lead.id)}">Взять на себя</button>
        <button class="btn btn-sm" data-urg-ack="${escapeHtml(a.id)}">Просмотрено</button>
        <button class="btn btn-sm btn-success" data-urg-resolve="${escapeHtml(a.id)}">Закрыть</button>
      </div>
    </div>`;
}

function autopilotInfoFor(lead) {
  if (lead.status === 'human_takeover') return { label: 'Ручной режим', tone: 'warning' };
  if (lead.status === 'human_needed') return { label: 'Ждёт человека', tone: 'danger' };
  if (lead.status === 'blocked') return { label: 'Заблокирован', tone: 'muted' };
  return { label: 'Автопилот', tone: 'success' };
}

function connectionFor(lead) {
  const list = state.cache.connections;
  if (!lead.businessConnectionId || !Array.isArray(list)) return null;
  return list.find((c) => c.businessConnectionId === lead.businessConnectionId) || null;
}

function sendBlockReason(lead) {
  if (!lead.businessConnectionId) {
    return 'Нет business connection — отправка недоступна. Связь появится, когда клиент напишет бизнес-аккаунту.';
  }
  const conn = connectionFor(lead);
  if (conn && conn.canReply === false) {
    return 'Нельзя ответить: Telegram can_reply=false — клиент закрыл диалог. Ждём нового сообщения.';
  }
  return null;
}

// Delivery status of an outbound message → "two checks" indicator (spec §14).
// sending → clock; sent/delivered → one check; read → two (accent) checks;
// failed → error. Null status (older rows) is treated as delivered.
function messageStatusTick(m) {
  const st = m.status || (m.readAt ? 'read' : 'delivered');
  if (st === 'sending') return ' <span class="msg-tick" title="Отправляется" style="color:var(--text-faint)">🕓</span>';
  if (st === 'failed') return ' <span class="msg-tick" title="Не доставлено" style="color:var(--danger)">⚠ не доставлено</span>';
  if (st === 'read') return ' <span class="msg-tick" title="Прочитано" style="color:var(--accent);font-weight:700">✓✓</span>';
  if (st === 'sent') return ' <span class="msg-tick" title="Отправлено" style="color:var(--text-muted)">✓</span>';
  // delivered (default)
  return ' <span class="msg-tick" title="Доставлено" style="color:var(--text-muted)">✓</span>';
}

function buildTimeline(lead) {
  const items = [];
  const offers = lead.offers || [];

  for (const m of lead.messages || []) {
    const at = new Date(m.createdAt).getTime() || 0;
    if (m.role === 'system') {
      items.push({ at, html: `<div class="sys-divider"><span>${escapeHtml(m.text)}</span></div>` });
      continue;
    }
    const sentByAdmin = m.role === 'admin' || Boolean(m.rawJson?.sentByAdminApi);
    const cls = m.role === 'user' ? 'bubble-user' : (sentByAdmin ? 'bubble-admin' : 'bubble-assistant');
    const side = m.role === 'user' ? 'from-user' : 'from-us';
    const who = m.role === 'user' ? escapeHtml(personName(lead)) : (sentByAdmin ? 'менеджер' : 'Бот');
    items.push({
      at,
      html: `
        <div class="msg-row ${side}">
          <div class="msg-col">
            <div class="bubble ${cls}">${escapeHtml(m.text)}</div>
            <span class="msg-meta">${who} · ${escapeHtml(formatRelative(m.createdAt))}${m.role === 'user' ? '' : messageStatusTick(m)}</span>
          </div>
        </div>`,
    });
  }

  for (const p of lead.payments || []) {
    const at = new Date(p.createdAt).getTime() || 0;
    const offer = offers.find((o) => o.id === p.offerId);
    const title = offer?.title || offer?.productCode || 'Счёт на оплату';
    items.push({
      at,
      html: `
        <div class="pay-card">
          <div class="pc-body">
            <div class="pc-top">
              <span class="pc-ic"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"></rect><path d="M2 10h20"></path></svg></span>
              <span style="flex:1;min-width:0"><span class="pc-title" style="display:block">${escapeHtml(title)}</span><span class="pc-sub">Счёт · YooKassa</span></span>
              ${paymentStatusBadge(p.status)}
            </div>
            <div class="pc-amount">${escapeHtml(formatMoney(p.amountRub))}</div>
          </div>
          ${p.confirmationUrl ? `<button class="pc-link" data-copy="${escapeHtml(p.confirmationUrl)}"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"></rect><path d="M5 15V5a2 2 0 0 1 2-2h10"></path></svg>Скопировать ссылку</button>` : ''}
        </div>`,
    });
  }

  for (const a of lead.approvals || []) {
    const at = new Date(a.createdAt).getTime() || 0;
    if (a.status === 'pending') {
      items.push({
        at,
        html: `
          <div class="appr-inline" data-appr="${escapeHtml(a.id)}">
            <div class="ai-head">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a7 7 0 0 0-7 7c0 5 3 6 3 9h8c0-3 3-4 3-9a7 7 0 0 0-7-7z"></path></svg>
              Черновик на одобрение
            </div>
            <div class="ai-body">
              ${a.question ? `<div><div class="block-label">Вопрос клиента</div><div class="appr-q">${escapeHtml(a.question)}</div></div>` : ''}
              ${a.proposedResponse ? `<div class="quote-block"><div class="block-label">Предложенный ответ бота</div>${escapeHtml(a.proposedResponse)}</div>` : ''}
              <div class="appr-actions">
                <button class="btn btn-success" data-appr-approve="${escapeHtml(a.id)}">Одобрить и отправить</button>
                <button class="btn btn-danger-ghost" data-appr-reject="${escapeHtml(a.id)}">Отклонить</button>
                <button class="btn" data-go-attention>Открыть во «Внимании»</button>
              </div>
            </div>
          </div>`,
      });
    } else if (a.resolvedAt) {
      const verdict = a.status === 'approved' ? 'Черновик одобрен и отправлен' : 'Черновик отклонён';
      items.push({
        at: new Date(a.resolvedAt).getTime() || at,
        html: `<div class="sys-divider"><span>${verdict} · ${escapeHtml(formatRelative(a.resolvedAt))}</span></div>`,
      });
    }
  }

  items.sort((x, y) => x.at - y.at);
  return items.map((i) => i.html).join('');
}

function renderThread(lead) {
  const col = $('thread-col');
  if (!col) return;
  const ai = autopilotInfoFor(lead);
  const meta = leadStatusMeta(lead.status);
  const blockReason = sendBlockReason(lead);
  const isTakeover = lead.status === 'human_takeover';
  const isBlocked = lead.status === 'blocked';
  const timeline = buildTimeline(lead);

  col.innerHTML = `
    <div class="thread-head">
      <button class="th-back" id="th-back" aria-label="Назад к списку">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"></path></svg>
      </button>
      <span class="avatar" style="background:${avatarColor(lead.id)}">${escapeHtml(initials(lead))}</span>
      <div class="th-info">
        <div class="th-name">${escapeHtml(personName(lead))}</div>
        <div class="th-sub">${lead.username ? `@${escapeHtml(lead.username)} · ` : ''}${escapeHtml(ai.label)}</div>
      </div>
      <span class="badge ${meta.cls} th-pill">${escapeHtml(meta.label)}</span>
      <button class="icon-btn th-cockpit-btn" id="th-cockpit" title="Карточка лида" aria-label="Карточка лида" style="color:var(--accent)">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"></rect><path d="M14 3v18"></path></svg>
      </button>
    </div>

    ${buildUrgentBanner(lead)}

    <div class="thread-scroll" id="thread-scroll">
      ${timeline || '<div class="empty-state plain"><b>Сообщений ещё нет.</b><span class="es-sub">Диалог появится после первого сообщения клиента.</span></div>'}
    </div>

    <div class="composer-wrap">
      ${blockReason ? `
        <div class="inline-alert ia-danger">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M12 8v4"></path><path d="M12 16h.01"></path></svg>
          <span>${escapeHtml(blockReason)}</span>
        </div>` : ''}
      <div class="qa-row">
        ${isTakeover
          ? '<button class="btn btn-sm" data-act="release">Вернуть автопилот</button>'
          : '<button class="btn btn-sm" data-act="takeover">Взять диалог</button>'}
        ${isBlocked ? '' : '<button class="btn btn-sm btn-danger-ghost" data-act="block">Заблокировать</button>'}
      </div>
      <div class="composer-line">
        <textarea id="composer-text" class="input" rows="1" maxlength="3500" placeholder="Написать клиенту…" ${blockReason ? 'disabled' : ''} aria-label="Сообщение клиенту"></textarea>
        <button class="btn btn-primary" id="composer-send" ${blockReason ? 'disabled title="' + escapeHtml(blockReason) + '"' : ''}>${state.inbox.confirmSend ? 'Отправить и взять' : 'Отправить'}</button>
      </div>
      <div class="confirm-strip" id="confirm-strip" ${state.inbox.confirmSend ? '' : 'hidden'}>
        <span>Лид не в ручном режиме. Отправить вручную и взять диалог на себя?</span>
        <button class="btn btn-sm" id="confirm-cancel">Отмена</button>
      </div>
      <div class="composer-note">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M12 16v-4"></path><path d="M12 8h.01"></path></svg>
        <span>Отправит клиенту от бизнес-аккаунта.</span>
      </div>
    </div>`;

  $('th-back').addEventListener('click', () => navigate('inbox'));
  $('th-cockpit').addEventListener('click', () => {
    state.inbox.cockpitOpen = !state.inbox.cockpitOpen;
    updateCockpitVisibility();
  });

  const scroll = $('thread-scroll');
  scroll.scrollTop = scroll.scrollHeight;

  col.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => leadAction(lead.id, b.dataset.act)));
  col.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));
  col.querySelectorAll('[data-appr-approve]').forEach((b) => b.addEventListener('click', () => approvalAction('approve', b.dataset.apprApprove, () => loadThread(lead.id))));
  col.querySelectorAll('[data-appr-reject]').forEach((b) => b.addEventListener('click', () => approvalAction('reject', b.dataset.apprReject, () => loadThread(lead.id))));
  col.querySelectorAll('[data-go-attention]').forEach((b) => b.addEventListener('click', () => navigate('attention')));
  col.querySelectorAll('[data-urg-takeover]').forEach((b) => b.addEventListener('click', () => leadAction(lead.id, 'takeover')));
  col.querySelectorAll('[data-urg-ack]').forEach((b) => b.addEventListener('click', async () => {
    try { await api.ackUrgentAlert(b.dataset.urgAck); toast('Отмечено как просмотренное', 'success'); await loadThread(lead.id); refreshShell(); } catch (e) { toast(errMsg(e), 'error'); }
  }));
  col.querySelectorAll('[data-urg-resolve]').forEach((b) => b.addEventListener('click', async () => {
    try { await api.resolveUrgentAlert(b.dataset.urgResolve); toast('Срочный алерт закрыт', 'success'); await loadThread(lead.id); refreshShell(); } catch (e) { toast(errMsg(e), 'error'); }
  }));

  const ta = $('composer-text');
  ta.addEventListener('input', () => {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 120)}px`;
    if (state.inbox.confirmSend) {
      // Any edit after the confirm prompt resets the confirm state.
      state.inbox.confirmSend = false;
      $('confirm-strip').hidden = true;
      $('composer-send').textContent = 'Отправить';
    }
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) trySend(lead);
  });
  $('composer-send').addEventListener('click', () => trySend(lead));
  $('confirm-cancel').addEventListener('click', () => {
    state.inbox.confirmSend = false;
    $('confirm-strip').hidden = true;
    $('composer-send').textContent = 'Отправить';
  });
}

async function trySend(lead) {
  const ta = $('composer-text');
  const text = ta.value.trim();
  if (!text) return;
  if (sendBlockReason(lead)) return;

  const needsTakeover = lead.status !== 'human_takeover';
  if (needsTakeover && !state.inbox.confirmSend) {
    state.inbox.confirmSend = true;
    $('confirm-strip').hidden = false;
    $('composer-send').textContent = 'Отправить и взять';
    return;
  }

  const btn = $('composer-send');
  btn.disabled = true;
  try {
    if (needsTakeover) await api.takeoverLead(lead.id);
    await api.sendLeadMessage(lead.id, text);
    state.inbox.confirmSend = false;
    toast('Отправлено клиенту', 'success');
    await loadThread(lead.id);
    loadLeadList();
    refreshShell();
  } catch (e) {
    toast(errMsg(e), 'error');
    btn.disabled = false;
  }
}

async function leadAction(id, act) {
  if (act === 'block' && !window.confirm('Заблокировать? Бот перестанет отвечать этому клиенту.')) return;
  try {
    if (act === 'takeover') { await api.takeoverLead(id); toast('Диалог у менеджера — автопилот на паузе', 'warning'); }
    else if (act === 'release') { await api.releaseLead(id); toast('Автопилот возвращён', 'success'); }
    else if (act === 'block') { await api.blockLead(id); toast('Клиент заблокирован', 'success'); }
    state.inbox.confirmSend = false;
    await loadThread(id);
    loadLeadList();
    refreshShell();
  } catch (e) {
    toast(errMsg(e), 'error');
  }
}

const NEXT_ACTION = {
  new: { text: 'Уточнить задачу и бюджет', tone: 'info' },
  qualifying: { text: 'Бот квалифицирует лида', tone: 'info' },
  brief_in_progress: { text: 'Бот собирает бриф', tone: 'info' },
  brief_ready: { text: 'Бриф готов — сформировать оффер', tone: 'accent' },
  offer_ready: { text: 'Оффер готов — отправить счёт', tone: 'accent' },
  payment_sent: { text: 'Ожидается оплата счёта', tone: 'warning' },
  paid: { text: 'Оплачено — передать менеджеру старт проекта', tone: 'success' },
  human_needed: { text: 'Нужен менеджер: вмешаться в диалог', tone: 'danger' },
  human_takeover: { text: 'Диалог ведёт менеджер вручную', tone: 'warning' },
  rejected: { text: 'Отклонён — действий не требуется', tone: 'muted' },
  blocked: { text: 'Заблокирован — действий не требуется', tone: 'muted' },
};

function renderCockpit(lead) {
  const cp = $('cockpit');
  if (!cp) return;
  const ai = autopilotInfoFor(lead);
  const meta = leadStatusMeta(lead.status);
  const conn = connectionFor(lead);
  const canReply = lead.businessConnectionId ? (conn ? conn.canReply : null) : false;
  const brief = lead.brief || {};
  const briefCells = [
    ['Ниша', brief.niche], ['Задача', brief.task], ['Проблема', brief.problem],
    ['Результат', brief.desiredResult], ['Срок', brief.timeline], ['Бюджет', brief.budget],
  ];
  const missingRaw = brief.missingFields;
  const missing = Array.isArray(missingRaw) ? missingRaw : (missingRaw && typeof missingRaw === 'object' ? Object.keys(missingRaw) : []);
  const MISS_LABEL = { niche: 'ниша', task: 'задача', problem: 'проблема', desiredResult: 'результат', timeline: 'срок', budget: 'бюджет', websiteOrSocials: 'сайт/соцсети', decisionMaker: 'ЛПР', references: 'референсы' };
  const na = NEXT_ACTION[lead.status] || { text: '—', tone: 'muted' };
  const payment = (lead.payments || [])[0] || null;
  const offer = payment ? (lead.offers || []).find((o) => o.id === payment.offerId) : (lead.offers || [])[0];

  cp.innerHTML = `
    <div class="cockpit-head"><span>Карточка лида</span>
      <button class="icon-btn" id="cockpit-close" style="width:30px;height:30px;border:none;background:var(--surface-2)" aria-label="Закрыть">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"></path><path d="M6 6l12 12"></path></svg>
      </button>
    </div>
    <div class="cockpit-inner">
      <section>
        <div class="cp-label">Статус</div>
        <div class="cp-row"><span class="k">Статус лида</span><span class="badge ${meta.cls}">${escapeHtml(meta.label)}</span></div>
        <div class="cp-row"><span class="k">Автопилот</span><span class="pill pill-${ai.tone}">${escapeHtml(ai.label)}</span></div>
        <div class="cp-row"><span class="k">Ответ клиенту</span><span class="v ${canReply === true ? 'v-success' : canReply === false ? 'v-danger' : 'muted'}">${canReply === true ? 'can_reply = true' : canReply === false ? 'can_reply = false' : 'нет данных'}</span></div>
        <div class="cp-row"><span class="k">Последний intent</span><span class="v mono" style="font-weight:500">${escapeHtml(lead.lastIntent || '—')}</span></div>
        <div class="cp-row"><span class="k">Последний ответ бота</span><span class="v">${escapeHtml(formatRelative(lead.lastAssistantAt))}</span></div>
      </section>

      <section>
        <div class="cp-label">Бриф</div>
        <div class="brief-grid">
          ${briefCells.map(([label, val]) => `
            <div class="brief-cell">
              <span class="bk">${label}</span>
              <span class="bv ${val ? '' : 'none'}">${val ? escapeHtml(truncate(val, 80)) : '—'}</span>
            </div>`).join('')}
        </div>
        ${missing.length ? `
          <div class="missing-chips">
            <span class="mc-label">Не хватает:</span>
            ${missing.map((k) => `<span class="mc">${escapeHtml(MISS_LABEL[k] || k)}</span>`).join('')}
          </div>` : ''}
      </section>

      <section>
        <div class="cp-label">Следующий шаг</div>
        <div class="next-action na-${na.tone}">${escapeHtml(na.text)}</div>
      </section>

      <section>
        <div class="cp-label">Оплаты</div>
        ${payment ? `
          <div class="cp-row"><span class="k">Оффер</span><span class="v">${escapeHtml(offer?.title || offer?.productCode || '—')}</span></div>
          <div class="cp-row"><span class="k">Статус</span>${paymentStatusBadge(payment.status)}</div>
          <div class="cp-row"><span class="k">Сумма</span><span class="v">${escapeHtml(formatMoney(payment.amountRub))}</span></div>
          ${payment.paidAt ? `<div class="cp-row"><span class="k">Оплачено</span><span class="v v-success">${escapeHtml(formatShortDateTime(payment.paidAt))}</span></div>` : ''}
          ${payment.confirmationUrl ? `<button class="btn btn-accent-ghost btn-block" style="margin-top:8px" data-copy="${escapeHtml(payment.confirmationUrl)}">Скопировать ссылку</button>` : ''}
        ` : '<div class="muted" style="font-size:12.5px">Оффер ещё не отправлен.</div>'}
      </section>

      <section>
        <div class="cp-label">Память</div>
        ${lead.memorySummary
          ? `<p class="mem-summary">${escapeHtml(lead.memorySummary)}</p>
             <div class="cp-row"><span class="k">Обновлена</span><span class="v">${escapeHtml(formatRelative(lead.memoryUpdatedAt))}</span></div>`
          : '<p class="mem-summary" style="margin-bottom:0">Сводка памяти ещё не сформирована.</p>'}
        <p class="faint" style="font-size:11px;margin:10px 0 0;line-height:1.4">Топ KB-чанков и примеры стиля появятся, когда backend откроет memory-endpoints.</p>
      </section>
    </div>`;

  cp.querySelector('#cockpit-close')?.addEventListener('click', () => {
    state.inbox.cockpitOpen = false;
    updateCockpitVisibility();
  });
  cp.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));
}

function updateCockpitVisibility() {
  const cp = $('cockpit');
  const bd = $('cockpit-backdrop');
  if (!cp || !bd) return;
  const hasLead = Boolean(state.inbox.lead && state.inbox.leadId);
  if (!hasLead) {
    cp.hidden = true;
    bd.hidden = true;
    return;
  }
  if (wideMql.matches) {
    cp.hidden = false;
    bd.hidden = true;
  } else {
    cp.hidden = !state.inbox.cockpitOpen;
    bd.hidden = !state.inbox.cockpitOpen;
  }
}

// =========================================================================
// 5.3 Attention / approvals
// =========================================================================

async function renderAttention() {
  const view = $('view');
  view.innerHTML = `
    <div class="view" style="max-width:860px;margin:0 auto">
      <div class="view-head">
        <div>
          <h1>Внимание</h1>
          <p class="vh-sub">Всё, где нужен человек: черновики ответов, спорные вопросы.</p>
        </div>
        <span id="att-pending-pill"></span>
      </div>
      <div id="att-urgent" style="margin-bottom:18px"></div>
      <div class="chip-row" id="att-seg">
        <button class="chip ${state.attention.onlyPending ? 'on' : ''}" data-p="1">Ожидают</button>
        <button class="chip ${!state.attention.onlyPending ? 'on' : ''}" data-p="0">Все</button>
      </div>
      <div id="att-list" style="display:flex;flex-direction:column;gap:16px">${skel(3, 150)}</div>
    </div>`;

  $('att-seg').querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', () => {
      state.attention.onlyPending = b.dataset.p === '1';
      state.attention.editingId = null;
      $('att-seg').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      loadApprovals();
    });
  });
  await Promise.all([loadUrgentAlerts(), loadApprovals()]);
}

const URGENT_SEV_META = {
  critical: { label: 'critical', color: 'var(--danger)' },
  urgent: { label: 'urgent', color: 'var(--warn)' },
  warning: { label: 'warning', color: 'var(--accent)' },
  info: { label: 'info', color: 'var(--text-muted)' },
};

function urgentTriggerLabel(t) {
  return {
    complaint: 'Жалоба / конфликт', payment_issue: 'Проблема с оплатой', human_request: 'Просит человека',
    hot_lead: 'Горячий лид', deadline: 'Горящий срок', vip: 'VIP / партнёрство',
    low_confidence: 'Низкая уверенность', repeated_messages: 'Повторные сообщения',
    system_error: 'Ошибка системы', receipt_mismatch: 'Чек не сходится', keyword: 'Ключевое слово',
  }[t] || t;
}

// Red "Срочные вмешательства" block on the Attention tab (spec §13). Hidden when
// there is nothing open, and silently absent if the backend table isn't ready.
async function loadUrgentAlerts() {
  const root = $('att-urgent');
  if (!root) return;
  let alerts;
  try {
    alerts = await api.urgentAlerts({ status: 'open', take: 50 });
  } catch {
    root.innerHTML = '';
    return;
  }
  if (!alerts || !alerts.length) { root.innerHTML = ''; return; }

  root.innerHTML = `
    <div class="sec-label" style="color:var(--danger);display:flex;align-items:center;gap:8px">
      <span>🚨 Срочные вмешательства</span>
      <span class="pill pill-danger" style="font-size:11.5px;padding:3px 9px">${alerts.length}</span>
    </div>
    <div style="display:flex;flex-direction:column;gap:10px;margin-top:8px">
      ${alerts.map((a) => {
        const sev = URGENT_SEV_META[a.severity] || URGENT_SEV_META.info;
        return `
          <div class="card" style="padding:13px;border-left:3px solid ${sev.color}">
            <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;align-items:center">
              <div style="display:flex;align-items:center;gap:8px;min-width:0">
                <span class="avatar avatar-sm" style="background:${avatarColor(a.leadId || a.id)}">${escapeHtml(initials(a.lead))}</span>
                <div style="min-width:0">
                  <div style="font-size:13px;font-weight:600">${escapeHtml(personName(a.lead) || a.clientName || 'Клиент')}</div>
                  <div class="faint" style="font-size:11.5px">${escapeHtml(urgentTriggerLabel(a.trigger))} · ${escapeHtml(formatRelative(a.createdAt))}</div>
                </div>
              </div>
              <span class="badge" style="background:transparent;color:${sev.color};border:1px solid ${sev.color}">${escapeHtml(sev.label)}</span>
            </div>
            <div style="font-size:12.5px;margin-top:8px">${escapeHtml(a.reason)}</div>
            ${a.messagePreview ? `<div class="quote-block" style="margin-top:8px;font-size:12px">${escapeHtml(a.messagePreview)}</div>` : ''}
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">
              ${a.leadId ? `<button class="btn btn-sm btn-primary" data-ua-open="${escapeHtml(a.leadId)}">Открыть диалог</button>` : ''}
              ${a.leadId ? `<button class="btn btn-sm" data-ua-takeover="${escapeHtml(a.leadId)}">Взять на себя</button>` : ''}
              <button class="btn btn-sm" data-ua-ack="${escapeHtml(a.id)}">Пометить просмотренным</button>
              <button class="btn btn-sm btn-success" data-ua-resolve="${escapeHtml(a.id)}">Закрыть</button>
            </div>
          </div>`;
      }).join('')}
    </div>`;

  root.querySelectorAll('[data-ua-open]').forEach((b) => b.addEventListener('click', () => navigate('inbox', b.dataset.uaOpen)));
  root.querySelectorAll('[data-ua-takeover]').forEach((b) => b.addEventListener('click', async () => {
    try { await api.takeoverLead(b.dataset.uaTakeover); toast('Диалог у менеджера — автопилот на паузе', 'warning'); navigate('inbox', b.dataset.uaTakeover); } catch (e) { toast(errMsg(e), 'error'); }
  }));
  root.querySelectorAll('[data-ua-ack]').forEach((b) => b.addEventListener('click', async () => {
    try { await api.ackUrgentAlert(b.dataset.uaAck); toast('Отмечено', 'success'); loadUrgentAlerts(); refreshShell(); } catch (e) { toast(errMsg(e), 'error'); }
  }));
  root.querySelectorAll('[data-ua-resolve]').forEach((b) => b.addEventListener('click', async () => {
    try { await api.resolveUrgentAlert(b.dataset.uaResolve); toast('Алерт закрыт', 'success'); loadUrgentAlerts(); refreshShell(); } catch (e) { toast(errMsg(e), 'error'); }
  }));
}

async function loadApprovals() {
  const root = $('att-list');
  if (!root) return;
  let items;
  try {
    items = await api.approvals({ status: state.attention.onlyPending ? 'pending' : undefined, take: 100 });
  } catch (e) {
    root.innerHTML = errorStateHtml('Не удалось загрузить approvals', errMsg(e));
    wireRetry(root);
    return;
  }

  const pending = items.filter((a) => a.status === 'pending').length;
  const pill = $('att-pending-pill');
  if (pill) {
    pill.innerHTML = pending > 0
      ? `<span class="pill pill-warning" style="font-size:12.5px;padding:5px 11px">${pending} ${plural(pending, 'ждёт решения', 'ждут решения', 'ждут решения')}</span>`
      : '';
  }

  if (!items.length) {
    root.innerHTML = `
      <div class="empty-state">
        <span class="es-icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"></path></svg></span>
        <b>Нет pending approvals</b>
        <span class="es-sub">Автопилот справляется сам. Новые черновики появятся здесь.</span>
      </div>`;
    return;
  }

  root.innerHTML = items.map((a) => {
    const isPending = a.status === 'pending';
    const isEditing = state.attention.editingId === a.id;
    return `
      <div class="appr-card ${isPending ? 'is-pending' : ''}" data-id="${escapeHtml(a.id)}">
        <div class="appr-head">
          <span class="avatar" style="width:38px;height:38px;background:${avatarColor(a.leadId)}">${escapeHtml(initials(a.lead))}</span>
          <div class="ah-info">
            <div class="ah-name">${escapeHtml(personName(a.lead))}</div>
            <div class="ah-sub">${a.lead?.username ? `@${escapeHtml(a.lead.username)} · ` : ''}${escapeHtml(formatRelative(a.createdAt))}</div>
          </div>
          ${approvalStatusBadge(a.status)}
        </div>
        <div class="appr-body">
          <div class="appr-reason">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a7 7 0 0 0-7 7c0 5 3 6 3 9h8c0-3 3-4 3-9a7 7 0 0 0-7-7z"></path></svg>
            <span><b>Причина:</b> ${escapeHtml(approvalTypeLabel(a.type))}</span>
          </div>
          ${a.question ? `<div><div class="block-label">Вопрос клиента</div><div class="appr-q">${escapeHtml(a.question)}</div></div>` : ''}

          ${isEditing ? `
            <div class="appr-edit">
              <div class="block-label" style="color:var(--accent)">Редактирование ответа</div>
              <textarea data-edit="${escapeHtml(a.id)}" aria-label="Отредактированный ответ">${escapeHtml(a.proposedResponse || '')}</textarea>
            </div>
            <div class="appr-actions">
              <button class="btn btn-primary" data-save-edit="${escapeHtml(a.id)}" data-lead="${escapeHtml(a.leadId)}">Сохранить и отправить</button>
              <button class="btn" data-cancel-edit>Отмена</button>
            </div>
            <p class="faint" style="margin:0;font-size:11.5px">Отправит отредактированный текст клиенту и закроет черновик как отклонённый.</p>
          ` : `
            ${a.proposedResponse ? `<div class="quote-block"><div class="block-label">Предложенный ответ бота</div>${escapeHtml(a.proposedResponse)}</div>` : ''}
            ${isPending ? `
              <div class="appr-actions">
                <button class="btn btn-success" data-do="approve" data-id="${escapeHtml(a.id)}">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"></path></svg>
                  Одобрить и отправить
                </button>
                <button class="btn" data-start-edit="${escapeHtml(a.id)}">Отредактировать</button>
                <button class="btn btn-danger-ghost" data-do="reject" data-id="${escapeHtml(a.id)}">Отклонить</button>
                <button class="btn" data-takeover="${escapeHtml(a.leadId)}">Взять диалог</button>
              </div>` : `
              <div class="appr-actions">
                ${a.resolvedAt ? `<span class="faint" style="font-size:12px;align-self:center">Решено ${escapeHtml(formatRelative(a.resolvedAt))}</span>` : ''}
                <button class="btn btn-sm" data-open-lead="${escapeHtml(a.leadId)}">Открыть чат →</button>
              </div>`}
          `}
        </div>
      </div>`;
  }).join('');

  root.querySelectorAll('[data-do]').forEach((b) => b.addEventListener('click', () => approvalAction(b.dataset.do, b.dataset.id, loadApprovals)));
  root.querySelectorAll('[data-open-lead]').forEach((b) => b.addEventListener('click', () => navigate('inbox', b.dataset.openLead)));
  root.querySelectorAll('[data-start-edit]').forEach((b) => b.addEventListener('click', () => {
    state.attention.editingId = b.dataset.startEdit;
    loadApprovals();
  }));
  root.querySelectorAll('[data-cancel-edit]').forEach((b) => b.addEventListener('click', () => {
    state.attention.editingId = null;
    loadApprovals();
  }));
  root.querySelectorAll('[data-save-edit]').forEach((b) => b.addEventListener('click', () => saveEditedApproval(b.dataset.saveEdit, b.dataset.lead)));
  root.querySelectorAll('[data-takeover]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await api.takeoverLead(b.dataset.takeover);
      toast('Диалог у менеджера — автопилот на паузе', 'warning');
      navigate('inbox', b.dataset.takeover);
    } catch (e) { toast(errMsg(e), 'error'); }
  }));
}

async function approvalAction(act, id, after) {
  try {
    if (act === 'approve') {
      const r = await api.approveApproval(id);
      toast(r?.alreadyProcessed ? 'Уже обработано ранее' : 'Одобрено и отправлено клиенту', 'success');
    } else {
      await api.rejectApproval(id);
      toast('Черновик отклонён', 'success');
    }
    state.attention.editingId = null;
    if (after) await after();
    refreshShell();
  } catch (e) {
    toast(errMsg(e), 'error');
  }
}

// Edit flow composed from existing endpoints: send the edited text via
// /leads/:id/send, then close the original draft via /approvals/:id/reject.
async function saveEditedApproval(id, leadId) {
  const ta = document.querySelector(`[data-edit="${CSS.escape(id)}"]`);
  const text = ta?.value.trim();
  if (!text) { toast('Текст ответа пустой', 'warning'); return; }
  try {
    await api.sendLeadMessage(leadId, text);
    await api.rejectApproval(id);
    state.attention.editingId = null;
    toast('Отредактированный ответ отправлен клиенту', 'success');
    await loadApprovals();
    refreshShell();
  } catch (e) {
    toast(errMsg(e), 'error');
  }
}

// =========================================================================
// 5.4 Payments
// =========================================================================

async function renderPayments() {
  const view = $('view');
  view.innerHTML = `
    <div class="view">
      <div class="view-head">
        <div>
          <h1>Оплаты</h1>
          <p class="vh-sub">YooKassa · статусы счетов и платежей.</p>
        </div>
      </div>
      <div id="pay-body"><div class="skel-list"><div class="skeleton" style="height:90px"></div><div class="skeleton" style="height:260px"></div></div></div>
    </div>`;

  let payments;
  try {
    payments = await api.payments({ take: 100 });
  } catch (e) {
    $('pay-body').innerHTML = errorStateHtml('Не удалось загрузить оплаты', errMsg(e));
    wireRetry($('pay-body'));
    return;
  }

  const succeeded = payments.filter((p) => p.status === 'succeeded');
  const pending = payments.filter((p) => p.status === 'pending' || p.status === 'waiting_for_capture');
  const failed = payments.filter((p) => p.status === 'failed' || p.status === 'canceled');
  const sumSucceeded = succeeded.reduce((a, p) => a + (p.amountRub || 0), 0);

  const rowData = (p) => ({
    name: personName(p.lead),
    username: p.lead?.username ? `@${p.lead.username}` : '',
    product: p.offer?.title || p.offer?.productCode || '—',
    amount: formatMoney(p.amountRub),
    created: formatShortDateTime(p.createdAt),
    paidAt: p.paidAt ? formatShortDateTime(p.paidAt) : '—',
    yk: p.yookassaPaymentId ? `${p.yookassaPaymentId.slice(0, 8)}…` : '—',
    ykFull: p.yookassaPaymentId || '',
    url: p.confirmationUrl || '',
    leadId: p.lead?.id || p.leadId || '',
  });

  const actionsHtml = (d) => `
    ${d.url ? `<button class="mini-btn" title="Скопировать ссылку на оплату" data-copy="${escapeHtml(d.url)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"></rect><path d="M5 15V5a2 2 0 0 1 2-2h10"></path></svg></button>` : ''}
    ${d.leadId ? `<button class="mini-btn accent" title="Открыть лид" data-open-lead="${escapeHtml(d.leadId)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"></path><path d="M7 7h10v10"></path></svg></button>` : ''}`;

  $('pay-body').innerHTML = `
    <div class="grid-cards g-auto-150" style="margin-bottom:18px">
      <div class="kpi-card"><span class="kc-label">Успешные</span><span class="kc-val t-success">${succeeded.length}</span><span class="kc-sub">${escapeHtml(formatMoney(sumSucceeded))}</span></div>
      <div class="kpi-card"><span class="kc-label">Ожидают</span><span class="kc-val t-warning">${pending.length}</span><span class="kc-sub">счёт отправлен</span></div>
      <div class="kpi-card"><span class="kc-label">Ошибки / отмены</span><span class="kc-val ${failed.length ? 't-danger' : ''}">${failed.length}</span><span class="kc-sub">failed + canceled</span></div>
      <div class="kpi-card"><span class="kc-label">Всего записей</span><span class="kc-val">${payments.length}</span><span class="kc-sub">последние 100</span></div>
    </div>

    ${payments.length === 0 ? `
      <div class="empty-state">
        <span class="es-icon muted"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2.4"></rect><path d="M2 10h20"></path></svg></span>
        <b>Оплат пока нет</b>
        <span class="es-sub">Счета появятся здесь после отправки оффера клиенту.</span>
      </div>` : `
      <div class="card pay-table-wrap">
        <div class="pay-table">
          <div class="pay-grid head">
            <span>Клиент</span><span>Продукт</span><span>Сумма</span><span>Статус</span><span>Создан</span><span>Оплачен</span><span>YooKassa</span><span style="text-align:right">Действия</span>
          </div>
          ${payments.map((p) => {
            const d = rowData(p);
            return `
              <div class="pay-grid row">
                <div class="pay-client">
                  <span class="avatar avatar-sm" style="background:${avatarColor(d.leadId || p.id)}">${escapeHtml(initials(p.lead))}</span>
                  <span style="min-width:0"><span class="p-name" style="display:block">${escapeHtml(d.name)}</span><span class="p-user" style="display:block">${escapeHtml(d.username)}</span></span>
                </div>
                <span class="pay-product">${escapeHtml(d.product)}</span>
                <span class="pay-amount">${escapeHtml(d.amount)}</span>
                <span>${paymentStatusBadge(p.status)}</span>
                <span class="pay-date">${escapeHtml(d.created)}</span>
                <span class="pay-date">${escapeHtml(d.paidAt)}</span>
                <span class="pay-yk" title="${escapeHtml(d.ykFull)}">${escapeHtml(d.yk)}</span>
                <div class="pay-actions">${actionsHtml(d)}</div>
              </div>`;
          }).join('')}
        </div>
      </div>

      <div class="pay-cards">
        ${payments.map((p) => {
          const d = rowData(p);
          return `
            <div class="pay-mcard">
              <div class="pm-top">
                <span class="avatar avatar-sm" style="background:${avatarColor(d.leadId || p.id)}">${escapeHtml(initials(p.lead))}</span>
                <span style="flex:1;min-width:0"><span class="p-name" style="display:block;font-size:13.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(d.name)}</span><span class="p-user" style="display:block;font-size:11.5px;color:var(--text-faint)">${escapeHtml(d.product)}</span></span>
                ${paymentStatusBadge(p.status)}
              </div>
              <div class="pm-mid"><span class="pm-amount">${escapeHtml(d.amount)}</span><span class="pay-date">${escapeHtml(d.created)}</span></div>
              <div class="pm-foot">
                <span class="pm-yk" title="${escapeHtml(d.ykFull)}">${escapeHtml(d.yk)}</span>
                ${d.url ? `<button class="btn btn-sm" data-copy="${escapeHtml(d.url)}">Ссылка</button>` : ''}
                ${d.leadId ? `<button class="btn btn-sm btn-accent-ghost" data-open-lead="${escapeHtml(d.leadId)}">Лид</button>` : ''}
              </div>
            </div>`;
        }).join('')}
      </div>`}
  `;

  $('pay-body').querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));
  $('pay-body').querySelectorAll('[data-open-lead]').forEach((b) => b.addEventListener('click', () => navigate('inbox', b.dataset.openLead)));
}

// =========================================================================
// 5.5 Memory (backend endpoints not ready → curated empty state)
// =========================================================================

function renderMemory() {
  const view = $('view');
  view.innerHTML = `
    <div class="view" style="max-width:900px;margin:0 auto">
      <div class="view-head">
        <div>
          <h1>Память</h1>
          <p class="vh-sub">База знаний менеджера из выгрузки Telegram — бот отвечает из неё, а не выдумывает.</p>
        </div>
      </div>

      <section class="card card-pad">
        <div class="sec-label">Загрузить выгрузку Telegram</div>
        <p class="faint" style="font-size:12.5px;margin:0 0 12px;line-height:1.5">
          Telegram → Настройки → Экспорт данных. Подойдёт <code>result.json</code>, HTML-выгрузка или весь <code>.zip</code> (до ~512 МБ, грузится потоком).
          Нейросеть разберёт переписку и соберёт базу знаний: услуги, цены, процесс, частые вопросы, тон.
          Если файл очень большой — быстрее выгрузить JSON без медиа или только нужные чаты.
        </p>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <input id="mem-file" type="file" accept=".zip,.json,.html,.htm,.txt" style="font-size:13px" />
          <button id="mem-upload" class="btn btn-success">Загрузить и разобрать</button>
        </div>
        <div id="mem-status" style="margin-top:12px"></div>
      </section>

      <section class="card card-pad">
        <div class="sec-label">Текущее состояние</div>
        <div id="mem-overview"><div class="faint" style="font-size:12.5px">Загрузка…</div></div>
      </section>

      <section class="card card-pad">
        <div class="sec-label">Записи памяти и очистка</div>
        <div id="mem-manage"><div class="faint" style="font-size:12.5px">Загрузка…</div></div>
      </section>
    </div>`;

  const fileInput = $('mem-file');
  const btn = $('mem-upload');
  const status = $('mem-status');

  btn.addEventListener('click', async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) {
      toast('Выберите файл', 'warn');
      return;
    }
    btn.disabled = true;
    const prev = btn.textContent;
    btn.textContent = 'Разбираю…';
    status.innerHTML = `<div class="faint" style="font-size:12.5px">Загружаю и разбираю «${escapeHtml(file.name)}». Это может занять до минуты…</div>`;
    try {
      const res = await api.importTelegram(file);
      const s = res.stats || {};
      const preview = res.kbPreview
        ? `<pre style="white-space:pre-wrap;background:var(--surface-2);border:1px solid var(--border);border-radius:10px;padding:12px;margin-top:10px;font-size:12px;line-height:1.5;max-height:280px;overflow:auto">${escapeHtml(res.kbPreview)}${(s.kbChars || 0) > res.kbPreview.length ? '\n…' : ''}</pre>`
        : '';
      status.innerHTML = `
        <div style="font-size:13px;line-height:1.6;color:var(--success);font-weight:600">Готово, память обновлена.</div>
        <div style="font-size:12.5px;color:var(--text-muted);margin-top:2px">
          Формат: ${escapeHtml(res.detected || '—')} · чатов: ${s.chats || 0} · сообщений: ${s.messages || 0} · примеров: ${s.examples || 0} · сообщений менеджера: ${s.ownerMessages || 0} · база знаний: ${s.kbChars || 0} символов
        </div>${preview}`;
      toast('Память обновлена', 'ok');
      loadMemoryOverview();
    } catch (e) {
      status.innerHTML = `<div style="font-size:13px;color:var(--danger)">Ошибка: ${escapeHtml(e.message || 'не удалось разобрать')}</div>`;
      toast('Не удалось загрузить', 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  });

  loadMemoryOverview();
  renderMemoryManage('mem-manage');
}

async function loadMemoryOverview() {
  const box = $('mem-overview');
  if (!box) return;
  try {
    const o = await api.memoryOverview();
    const kb = o.kb || {};
    const m = kb.metadata || {};
    // Streaming JSON imports don't persist raw messages, so prefer the counts
    // recorded on the KB itself; fall back to DB counts for the file-based path.
    const chats = m.chats != null ? m.chats : o.chats || 0;
    const messages = m.messages != null ? m.messages : o.messages || 0;
    const ownerMsgs = m.ownerMessages != null ? m.ownerMessages : null;
    box.innerHTML = `
      <div class="kv-row"><span class="k">База знаний</span><span class="v" style="font-weight:600">${kb.present ? `${kb.chars} символов` : 'пусто'}</span></div>
      <div class="kv-row"><span class="k">Обновлена</span><span class="v">${kb.updatedAt ? escapeHtml(formatRelative(kb.updatedAt)) : '—'}</span></div>
      <div class="kv-row"><span class="k">Разобрано чатов</span><span class="v">${chats}</span></div>
      <div class="kv-row"><span class="k">Сообщений</span><span class="v">${messages}</span></div>
      ${ownerMsgs != null ? `<div class="kv-row"><span class="k">Сообщений менеджера</span><span class="v">${ownerMsgs}</span></div>` : ''}`;
  } catch (e) {
    box.innerHTML = `<div style="font-size:12.5px;color:var(--danger)">Не удалось загрузить обзор: ${escapeHtml(e.message || '')}</div>`;
  }
}

// =========================================================================
// 5.6 System health
// =========================================================================

const HEALTH_SECTION_TITLES = {
  runtime: 'Runtime', app: 'Runtime', db: 'База данных', database: 'База данных',
  redis: 'Redis', queue: 'Очередь (BullMQ)', queues: 'Очередь (BullMQ)',
  llm: 'LLM', openai: 'LLM', telegram: 'Telegram', payments: 'Оплаты (YooKassa)',
  yookassa: 'Оплаты (YooKassa)', memory: 'Память', validator: 'Валидатор ответов',
};

const HEALTH_KEY_LABELS = {
  ok: 'Статус', status: 'Статус', version: 'Версия', uptime: 'Uptime', uptimeSec: 'Uptime, сек',
  uptimeSeconds: 'Uptime, сек', nodeEnv: 'Окружение',
  env: 'Окружение', mode: 'Режим', baseUrl: 'Base URL', publicBaseUrl: 'Base URL',
  provider: 'Провайдер', model: 'Модель', embeddingModel: 'Эмбеддинги', latencyMs: 'Задержка, мс',
  configured: 'Настроен', embeddingConfigured: 'Эмбеддинги настроены',
  webhookSecretSet: 'Webhook secret', replyValidatorEnabled: 'Валидатор включён',
  waiting: 'В ожидании', active: 'Активные', delayed: 'Отложенные', failed: 'Сбои',
  completed: 'Завершены', paused: 'На паузе', connections: 'Подключения', canReply: 'can_reply',
  webhook: 'Webhook', error: 'Ошибка', lastError: 'Последняя ошибка', lastEvent: 'Последнее событие',
};

function healthValueHtml(key, val) {
  if (val === null || val === undefined) return '<span class="v muted">—</span>';
  if (typeof val === 'boolean') {
    const good = val === true;
    const isErrKey = /error|fail/i.test(key);
    const cls = (good && !isErrKey) || (!good && isErrKey) ? 'v-success' : 'v-warning';
    const text = good ? (isErrKey ? 'да' : 'OK') : (isErrKey ? 'нет' : 'Нет');
    return `<span class="v ${cls}">${text}</span>`;
  }
  if (typeof val === 'number') {
    const danger = /fail|error/i.test(key) && val > 0;
    return `<span class="v ${danger ? 'v-danger' : ''}">${val}</span>`;
  }
  if (typeof val === 'string') {
    const looksOk = /^(ok|up|healthy|connected)$/i.test(val);
    const looksBad = /(error|fail|down|degraded)/i.test(val);
    const mono = /[/:._-]/.test(val) && !/\s/.test(val);
    return `<span class="v ${looksOk ? 'v-success' : looksBad ? 'v-danger' : ''} ${mono ? 'mono' : ''}" style="${mono ? 'font-weight:500' : ''}" title="${escapeHtml(val)}">${escapeHtml(truncate(val, 40))}</span>`;
  }
  return `<span class="v mono muted" style="font-weight:500" title="${escapeHtml(JSON.stringify(val))}">${escapeHtml(truncate(JSON.stringify(val), 36))}</span>`;
}

function healthCardHtml(title, rowsObj, statusHint) {
  const flat = [];
  for (const [k, v] of Object.entries(rowsObj || {})) {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k2, v2] of Object.entries(v)) {
        if (v2 === null || typeof v2 !== 'object') flat.push([`${k}.${k2}`, v2]);
      }
    } else if (!Array.isArray(v)) {
      flat.push([k, v]);
    }
  }
  const ok = statusHint ?? (rowsObj && typeof rowsObj.ok === 'boolean' ? rowsObj.ok : null);
  return `
    <div class="health-card">
      <div class="hc-head">
        <span class="halo-dot ${ok === true ? 'halo-success' : ok === false ? 'halo-danger' : 'halo-muted'}"></span>
        <span class="hc-title">${escapeHtml(title)}</span>
        ${ok === true ? '<span class="pill pill-success">Работает</span>' : ok === false ? '<span class="pill pill-danger">Ошибка</span>' : ''}
      </div>
      ${flat.filter(([k]) => k !== 'ok').map(([k, v]) => `
        <div class="kv-row"><span class="k">${escapeHtml(HEALTH_KEY_LABELS[k] || HEALTH_KEY_LABELS[k.split('.').pop()] || k)}</span>${healthValueHtml(k, v)}</div>`).join('')
        || '<p class="muted" style="font-size:12.5px;margin:4px 0 0">Нет данных.</p>'}
    </div>`;
}

async function renderHealth() {
  const view = $('view');
  view.innerHTML = `
    <div class="view" style="max-width:1100px;margin:0 auto">
      <div class="view-head">
        <div>
          <h1>Состояние системы</h1>
          <p class="vh-sub">Двигатель бота: база, очереди, LLM, Telegram, оплаты.</p>
        </div>
      </div>
      <div id="health-body"><div class="skel-list"><div class="skeleton" style="height:160px"></div><div class="skeleton" style="height:160px"></div></div></div>
    </div>`;

  const [healthRes, queueRes, connsRes, statsRes] = await Promise.allSettled([
    api.systemHealth(),
    api.queueHealth(),
    loadConnections(),
    loadOverview(),
  ]);

  const cards = [];
  let notice = '';

  if (healthRes.status === 'fulfilled') {
    const raw = healthRes.value?.health ?? healthRes.value ?? {};
    const sections = Object.entries(raw).filter(([k, v]) => k !== 'ok' && k !== 'generatedAt' && v !== null && typeof v === 'object' && !Array.isArray(v));
    if (sections.length) {
      for (const [key, val] of sections) {
        // Derive the card's status dot from common shapes: { ok: bool },
        // { status: 'ok' | 'error: …' }, { configured: bool }.
        const hint = typeof val.ok === 'boolean' ? val.ok
          : typeof val.status === 'string' ? (/^ok/i.test(val.status) ? true : /error|fail|down/i.test(val.status) ? false : null)
          : typeof val.configured === 'boolean' ? val.configured
          : null;
        cards.push(healthCardHtml(HEALTH_SECTION_TITLES[key] || key, val, hint));
      }
    } else {
      // Flat payload — render as one card.
      cards.push(healthCardHtml('Система', raw));
    }
  } else {
    notice = `
      <div class="inline-alert ia-warning" style="margin-bottom:2px">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"></path><path d="M12 9v4"></path><path d="M12 17h.01"></path></svg>
        <span>Эндпоинт <b>/admin/system/health</b> пока недоступен — показываю данные из доступных источников.</span>
      </div>`;
  }

  // Queue card from the always-available endpoint (unless systemHealth already
  // provided a queue section).
  const hasQueueSection = healthRes.status === 'fulfilled'
    && Object.keys(healthRes.value?.health ?? healthRes.value ?? {}).some((k) => /queue/i.test(k));
  if (!hasQueueSection) {
    const queue = queueRes.status === 'fulfilled' ? queueRes.value : null;
    if (queue?.counts) {
      const c = queue.counts;
      const lastFail = queue.recentFailed?.[0];
      cards.push(`
        <div class="health-card">
          <div class="hc-head">
            <span class="halo-dot ${(c.failed ?? 0) > 0 ? 'halo-warning' : 'halo-success'}"></span>
            <span class="hc-title">Очередь (BullMQ)</span>
            <span class="pill ${(c.failed ?? 0) > 0 ? 'pill-warning' : 'pill-success'}">${(c.failed ?? 0) > 0 ? 'Есть сбои' : 'Очередь здорова'}</span>
          </div>
          <div class="kv-row"><span class="k">В ожидании</span><span class="v">${c.waiting ?? 0}</span></div>
          <div class="kv-row"><span class="k">Активные</span><span class="v v-info">${c.active ?? 0}</span></div>
          <div class="kv-row"><span class="k">Отложенные</span><span class="v">${c.delayed ?? 0}</span></div>
          <div class="kv-row"><span class="k">Сбои</span><span class="v ${(c.failed ?? 0) > 0 ? 'v-danger' : ''}">${c.failed ?? 0}</span></div>
          ${lastFail ? `
            <div class="inline-alert ia-warning" style="margin-top:12px">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M12 8v4"></path><path d="M12 16h.01"></path></svg>
              <span>Последний сбой: ${escapeHtml(truncate(lastFail.failedReason || '—', 90))}${lastFail.timestamp ? ` · ${escapeHtml(formatRelative(new Date(lastFail.timestamp).toISOString()))}` : ''}</span>
            </div>` : ''}
        </div>`);
    } else {
      cards.push(`
        <div class="health-card">
          <div class="hc-head"><span class="halo-dot halo-danger"></span><span class="hc-title">Очередь (BullMQ)</span><span class="pill pill-danger">Недоступна</span></div>
          <p class="muted" style="font-size:12.5px;margin:4px 0 0">Redis недоступен. Ответы могут не планироваться.</p>
        </div>`);
    }
  }

  // Telegram connections summary (from /admin/connections).
  if (connsRes.status === 'fulfilled' && Array.isArray(connsRes.value)) {
    const cs = connsRes.value;
    const canReply = cs.filter((c) => c.canReply).length;
    cards.push(`
      <div class="health-card">
        <div class="hc-head">
          <span class="halo-dot ${cs.length && canReply === 0 ? 'halo-warning' : 'halo-success'}"></span>
          <span class="hc-title">Telegram · business connections</span>
        </div>
        <div class="kv-row"><span class="k">Всего подключений</span><span class="v">${cs.length}</span></div>
        <div class="kv-row"><span class="k">can_reply = true</span><span class="v v-success">${canReply}</span></div>
        <div class="kv-row"><span class="k">can_reply = false</span><span class="v ${cs.length - canReply > 0 ? 'v-warning' : ''}">${cs.length - canReply}</span></div>
        <div class="kv-row"><span class="k">Автопилот включён</span><span class="v">${cs.filter((c) => c.autopilotEnabled).length}</span></div>
      </div>`);
  }

  // Bot config from overview (always available).
  if (statsRes.status === 'fulfilled') {
    const a = statsRes.value.autopilot || {};
    cards.push(`
      <div class="health-card">
        <div class="hc-head">
          <span class="halo-dot ${a.globalEnabled ? 'halo-success' : 'halo-warning'}"></span>
          <span class="hc-title">Бот · конфигурация</span>
        </div>
        <div class="kv-row"><span class="k">Глобальный автопилот</span><span class="v ${a.globalEnabled ? 'v-success' : 'v-warning'}">${a.globalEnabled ? 'Включён' : 'Выключен'}</span></div>
        <div class="kv-row"><span class="k">Режим по умолчанию</span><span class="v mono" style="font-weight:500">${escapeHtml(a.defaultMode || '—')}</span></div>
        <div class="kv-row"><span class="k">Режим задержки</span><span class="v mono" style="font-weight:500">${escapeHtml(a.delayMode || '—')}</span></div>
        <div class="kv-row"><span class="k">Сбои задач за 24ч</span><span class="v ${statsRes.value.failedJobsLast24h > 0 ? 'v-danger' : ''}">${statsRes.value.failedJobsLast24h}</span></div>
      </div>`);
  }

  $('health-body').innerHTML = `${notice}<div class="health-grid" style="margin-top:${notice ? '14px' : '0'}">${cards.join('')}</div>`;
}

// =========================================================================
// 5.7 Settings
// =========================================================================

async function renderSettings() {
  const view = $('view');
  view.innerHTML = `
    <div class="view" style="max-width:820px;margin:0 auto">
      <div class="view-head">
        <div>
          <h1>Настройки</h1>
          <p class="vh-sub">Автопилот, подключения и текущая конфигурация.</p>
        </div>
      </div>
      <div id="settings-body"><div class="skel-list"><div class="skeleton" style="height:110px"></div><div class="skeleton" style="height:180px"></div></div></div>
    </div>`;

  const [stats, connections] = await Promise.all([
    loadOverview(),
    loadConnections().catch(() => null),
  ]);

  const a = stats.autopilot || {};
  const apOn = Boolean(a.globalEnabled) && a.defaultMode === 'autopilot';

  $('settings-body').innerHTML = `
    <section class="card card-pad" style="margin-bottom:18px">
      <div style="display:flex;align-items:center;gap:14px">
        <div style="flex:1;min-width:0">
          <div style="font-size:15px;font-weight:700">Глобальный автопилот</div>
          <div style="font-size:12.5px;color:var(--text-muted);margin-top:3px">${apOn ? 'Включён — бот отвечает автоматически' : 'Выключен — бот молчит'}</div>
        </div>
        <span class="pill ${apOn ? 'pill-success' : 'pill-warning'}" style="font-size:12.5px;padding:5px 11px">${apOn ? 'Включён' : 'Выключен'}</span>
      </div>
      <div class="inline-alert ia-muted" style="margin-top:13px">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M12 16v-4"></path><path d="M12 8h.01"></path></svg>
        <span>Глобальный режим задаётся переменными окружения на сервере. Здесь можно выключить автопилот по каждому business-подключению отдельно.</span>
      </div>
    </section>

    <section style="margin-bottom:18px">
      <div class="sec-label">Business-подключения</div>
      <div class="card" id="conn-list">
        ${Array.isArray(connections) && connections.length ? connections.map((c) => `
          <div class="conn-row">
            <span class="conn-ic"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m22 2-7 20-4-9-9-4z"></path><path d="M22 2 11 13"></path></svg></span>
            <div class="cr-info">
              <div class="cr-name">${escapeHtml(c.username ? `@${c.username}` : c.businessConnectionId)}</div>
              <div class="cr-sub">
                ${c.isEnabled ? 'активно' : 'отключено'} ·
                <span style="color:${c.canReply ? 'var(--success)' : 'var(--danger)'};font-weight:600">can_reply = ${c.canReply ? 'true' : 'false'}</span>
              </div>
            </div>
            <button class="switch" role="switch" aria-checked="${c.autopilotEnabled ? 'true' : 'false'}" aria-label="Автопилот подключения ${escapeHtml(c.username || c.businessConnectionId)}" data-conn="${escapeHtml(c.id)}" data-enabled="${c.autopilotEnabled ? '1' : '0'}">
              <span class="knob"></span>
            </button>
          </div>`).join('') : `
          <div class="empty-state plain">
            <b>Подключений пока нет</b>
            <span class="es-sub">Подключите Telegram Business к боту — соединения появятся здесь.</span>
          </div>`}
      </div>
    </section>

    <section style="margin-bottom:18px">
      <div class="sec-label">Конфигурация</div>
      <div class="card" style="padding:6px 16px">
        <div class="kv-row"><span class="k">Глобальный автопилот</span><span class="v ${a.globalEnabled ? 'v-success' : 'v-warning'}">${a.globalEnabled ? 'Включён' : 'Выключен'}</span></div>
        <div class="kv-row"><span class="k">Режим по умолчанию</span><span class="v mono" style="font-weight:500">${escapeHtml(a.defaultMode || '—')}</span></div>
        <div class="kv-row"><span class="k">Режим задержки</span><span class="v mono" style="font-weight:500">${escapeHtml(a.delayMode || '—')}</span></div>
        <div class="kv-row"><span class="k">Admin token</span><span class="v muted">•••••••• скрыт</span></div>
      </div>
      <p class="faint" style="margin:9px 2px 0;font-size:11.5px">Секреты и токены не отображаются в интерфейсе.</p>
    </section>

    <section class="card" style="padding:16px 20px;display:flex;align-items:center;gap:14px">
      <span class="session-avatar" style="width:40px;height:40px;font-size:13px">АР</span>
      <div style="flex:1;min-width:0">
        <div style="font-size:14px;font-weight:600">менеджер</div>
        <div style="font-size:12px;color:var(--text-faint)">Сессия активна · admin · только эта вкладка</div>
      </div>
      <button class="btn btn-danger-ghost" id="settings-logout">Выйти</button>
    </section>`;

  $('settings-body').querySelectorAll('[data-conn]').forEach((b) => {
    b.addEventListener('click', async () => {
      const next = b.dataset.enabled !== '1';
      b.disabled = true;
      try {
        await api.setConnectionAutopilot(b.dataset.conn, next);
        b.dataset.enabled = next ? '1' : '0';
        b.setAttribute('aria-checked', String(next));
        state.cache.connectionsAt = 0;
        toast(next ? 'Автопилот подключения включён' : 'Автопилот подключения выключен', next ? 'success' : 'warning');
      } catch (e) {
        toast(errMsg(e), 'error');
      } finally {
        b.disabled = false;
      }
    });
  });
  $('settings-logout').addEventListener('click', () => {
    clearToken();
    showLogin();
  });
}

// =========================================================================
// 6. Polling + generic helpers
// =========================================================================

let poll = null;

function startPolling() {
  stopPolling();
  poll = setInterval(() => {
    if (document.hidden || $('app').hidden) return;
    refreshShell();
    if (state.route === 'inbox') {
      // Never re-render the thread/composer on a timer — only the list.
      loadLeadList();
    } else if (state.route === 'attention') {
      loadUrgentAlerts();
      if (!state.attention.editingId) loadApprovals();
    } else if (state.route === 'command') {
      state.cache.overviewAt = 0;
      renderCommand().catch(() => {});
    }
    // payments / memory / health / settings refresh on navigation or manual ⟳.
  }, REFRESH_MS);
}

function stopPolling() {
  if (poll) clearInterval(poll);
  poll = null;
}

function skel(n, h = 66) {
  return `<div class="skel-list" style="padding:2px">${Array.from({ length: n }, () => `<div class="skeleton" style="height:${h}px"></div>`).join('')}</div>`;
}

function errorStateHtml(title, message) {
  return `
    <div class="error-state">
      <span class="es-icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M12 8v4"></path><path d="M12 16h.01"></path></svg></span>
      <b>${escapeHtml(title)}</b>
      <span class="es-sub">${escapeHtml(message)}</span>
      <button class="btn" data-retry>Повторить</button>
    </div>`;
}

function errMsg(e) {
  return e instanceof ApiError ? e.message : (e instanceof Error ? e.message : 'Ошибка');
}

async function copyText(text) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast('Ссылка скопирована');
  } catch {
    toast('Не удалось скопировать', 'error');
  }
}

// Short two-tone beep via the Web Audio API — no external asset (spec §13.5).
function urgentBeep() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = state.cache.audioCtx || (state.cache.audioCtx = new AC());
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    g.gain.value = 0.05;
    o.connect(g);
    g.connect(ctx.destination);
    const t = ctx.currentTime;
    o.frequency.setValueAtTime(880, t);
    o.frequency.setValueAtTime(660, t + 0.13);
    o.start(t);
    o.stop(t + 0.26);
  } catch {
    /* audio is best-effort */
  }
}

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `<span class="toast-dot"></span><span>${escapeHtml(msg)}</span>`;
  $('toasts').appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 250);
  }, 3200);
}

// Keep formatDateTime import referenced (used by future screens; avoids
// accidental removal breaking older callers importing from format.js).
void formatDateTime;
void leadStatusBadge;

boot();
