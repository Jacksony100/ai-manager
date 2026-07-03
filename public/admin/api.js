// Thin fetch wrapper around the /admin/* REST API. Token lives only in
// sessionStorage (cleared when the tab closes) — this panel reuses the same
// single-shared-secret ADMIN_API_TOKEN the backend already used for the raw
// REST API and Telegram admin commands, it does not introduce a new trust
// model.

const TOKEN_KEY = 'ai_manager_admin_token';

export function getToken() {
  return sessionStorage.getItem(TOKEN_KEY) || '';
}

export function setToken(token) {
  sessionStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  sessionStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(path, options = {}) {
  const token = getToken();
  const res = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });

  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status === 401) {
    clearToken();
    window.dispatchEvent(new CustomEvent('admin:unauthorized'));
    throw new ApiError('Токен недействителен', 401);
  }
  if (res.status === 503) {
    throw new ApiError('ADMIN_API_TOKEN не задан на сервере', 503);
  }
  if (!res.ok || body?.ok === false) {
    const message = body?.error?.formErrors?.join(', ') || body?.error || `${res.status} ${res.statusText}`;
    throw new ApiError(typeof message === 'string' ? message : JSON.stringify(message), res.status);
  }
  return body;
}

function qs(params = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const str = search.toString();
  return str ? `?${str}` : '';
}

export async function verifyToken() {
  await request('/admin/stats/overview');
}

// Login by username+password → returns { ok, token }. Uses a raw fetch (not
// request()) so a wrong password shows a clear message instead of the generic
// 401 "token invalid" handler.
export async function login(username, password) {
  const res = await fetch('/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok || body?.ok === false || !body?.token) {
    throw new ApiError(body?.error || `Не удалось войти (${res.status})`, res.status);
  }
  return body;
}

export const api = {
  login,

  overview: () => request('/admin/stats/overview').then((r) => r.stats),

  leads: (params) => request(`/admin/leads${qs(params)}`).then((r) => r.leads),
  lead: (id) => request(`/admin/leads/${id}`).then((r) => r.lead),
  takeoverLead: (id) => request(`/admin/leads/${id}/takeover`, { method: 'POST' }),
  releaseLead: (id) => request(`/admin/leads/${id}/release`, { method: 'POST' }),
  blockLead: (id) => request(`/admin/leads/${id}/block`, { method: 'POST' }),
  sendLeadMessage: (id, text) =>
    request(`/admin/leads/${id}/send`, { method: 'POST', body: JSON.stringify({ text }) }),

  approvals: (params) => request(`/admin/approvals${qs(params)}`).then((r) => r.approvals),
  approveApproval: (id) => request(`/admin/approvals/${id}/approve`, { method: 'POST' }),
  rejectApproval: (id) => request(`/admin/approvals/${id}/reject`, { method: 'POST' }),

  payments: (params) => request(`/admin/payments${qs(params)}`).then((r) => r.payments),

  events: (params) => request(`/admin/events${qs(params)}`).then((r) => r.events),

  connections: () => request('/admin/connections').then((r) => r.connections),
  setConnectionAutopilot: (id, enabled) =>
    request(`/admin/connections/${id}/autopilot`, { method: 'POST', body: JSON.stringify({ enabled }) }),

  queueHealth: () => request('/admin/queue/health').then((r) => r.queue),

  // Endpoint being added by the backend right now. Callers MUST catch errors
  // and degrade gracefully (404 until it ships). Returns whatever the backend
  // sends: either { ok, health: {...} } or { ok, ...sections }.
  systemHealth: () => request('/admin/system/health'),

  memoryOverview: () => request('/admin/memory/overview').then((r) => r.overview),

  // --- Services / товарки catalog (spec §3) ---
  services: (params) => request(`/admin/services${qs(params)}`).then((r) => ({ items: r.items, total: r.total })),
  service: (id) => request(`/admin/services/${id}`).then((r) => r.service),
  serviceCategories: () => request('/admin/services/categories').then((r) => r.categories),
  createService: (data) => request('/admin/services', { method: 'POST', body: JSON.stringify(data) }).then((r) => r.service),
  updateService: (id, data) => request(`/admin/services/${id}`, { method: 'PATCH', body: JSON.stringify(data) }).then((r) => r.service),
  deleteService: (id) => request(`/admin/services/${id}`, { method: 'DELETE' }),
  duplicateService: (id) => request(`/admin/services/${id}/duplicate`, { method: 'POST' }).then((r) => r.service),
  seedCatalog: () => request('/admin/services/seed', { method: 'POST' }),

  // --- AI-manager settings + templates (spec §7, §11) ---
  aiSettings: () => request('/admin/ai-manager/settings').then((r) => r.settings),
  saveAiSettings: (patch) => request('/admin/ai-manager/settings', { method: 'PATCH', body: JSON.stringify(patch) }).then((r) => r.settings),
  templates: () => request('/admin/ai-manager/templates').then((r) => r.templates),
  saveTemplate: (key, patch) => request(`/admin/ai-manager/templates/${key}`, { method: 'PATCH', body: JSON.stringify(patch) }).then((r) => r.template),

  // --- Payment settings (spec §5) ---
  paymentSettings: () => request('/admin/payments/settings').then((r) => r.settings),
  savePaymentSettings: (patch) => request('/admin/payments/settings', { method: 'PATCH', body: JSON.stringify(patch) }).then((r) => r.settings),

  // --- Portfolio / cases (spec §3, §9) ---
  portfolioSettings: () => request('/admin/portfolio/settings').then((r) => r.settings),
  savePortfolioSettings: (patch) => request('/admin/portfolio/settings', { method: 'PATCH', body: JSON.stringify(patch) }).then((r) => r.settings),
  portfolioCases: (params) => request(`/admin/portfolio/cases${qs(params)}`).then((r) => ({ items: r.items, total: r.total })),
  portfolioCase: (id) => request(`/admin/portfolio/cases/${id}`).then((r) => r.case),
  createPortfolioCase: (data) => request('/admin/portfolio/cases', { method: 'POST', body: JSON.stringify(data) }).then((r) => r.case),
  updatePortfolioCase: (id, data) => request(`/admin/portfolio/cases/${id}`, { method: 'PATCH', body: JSON.stringify(data) }).then((r) => r.case),
  deletePortfolioCase: (id) => request(`/admin/portfolio/cases/${id}`, { method: 'DELETE' }),
  duplicatePortfolioCase: (id) => request(`/admin/portfolio/cases/${id}/duplicate`, { method: 'POST' }).then((r) => r.case),
  seedPortfolio: () => request('/admin/portfolio/seed', { method: 'POST' }),
  syncPortfolio: () => request('/admin/portfolio/sync', { method: 'POST' }),
  previewPortfolio: (text) => request('/admin/portfolio/preview', { method: 'POST', body: JSON.stringify({ text }) }),

  // --- Urgent notifications (spec §10, §13) ---
  urgentSettings: () => request('/admin/urgent/settings').then((r) => r.settings),
  saveUrgentSettings: (patch) => request('/admin/urgent/settings', { method: 'PATCH', body: JSON.stringify(patch) }).then((r) => r.settings),
  urgentAlerts: (params) => request(`/admin/urgent-alerts${qs(params)}`).then((r) => r.alerts),
  ackUrgentAlert: (id) => request(`/admin/urgent-alerts/${id}/ack`, { method: 'POST' }).then((r) => r.alert),
  resolveUrgentAlert: (id) => request(`/admin/urgent-alerts/${id}/resolve`, { method: 'POST' }).then((r) => r.alert),

  // --- Chat read markers / "two checks" (spec §14) ---
  markConversationRead: (id, by = 'admin') => request(`/chat/conversations/${id}/read`, { method: 'POST', body: JSON.stringify({ by }) }),

  // --- Estimates (spec §4) ---
  estimates: (params) => request(`/admin/estimates${qs(params)}`).then((r) => r.estimates),
  sendEstimate: (id) => request(`/admin/estimates/${id}/send`, { method: 'POST' }),

  // --- Receipts (spec §6) ---
  receipts: (params) => request(`/admin/receipts${qs(params)}`).then((r) => r.receipts),
  analyzeReceipt: (receiptId, ocrText) => request('/payments/transfer/receipt-analyze', { method: 'POST', body: JSON.stringify({ receiptId, ocrText }) }).then((r) => r.receipt),
  approveReceipt: (id, adminComment) => request(`/admin/receipts/${id}/approve`, { method: 'POST', body: JSON.stringify({ adminComment }) }),
  rejectReceipt: (id, adminComment) => request(`/admin/receipts/${id}/reject`, { method: 'POST', body: JSON.stringify({ adminComment }) }),
  createYookassaLink: (leadId, productCode) => request('/payments/yookassa/create-link', { method: 'POST', body: JSON.stringify({ leadId, productCode }) }).then((r) => r.payment),

  // --- Memory management (spec §2) ---
  memoryDocuments: (params) => request(`/admin/memory/documents${qs(params)}`).then((r) => r.documents),
  toggleMemoryDoc: (id, disabled) => request(`/admin/memory/documents/${id}`, { method: 'PATCH', body: JSON.stringify({ disabled }) }),
  deleteMemoryDoc: (id) => request(`/admin/memory/documents/${id}`, { method: 'DELETE' }),
  purgeMemory: (scope) => request('/admin/memory/purge', { method: 'POST', body: JSON.stringify({ scope }) }),

  // Multipart upload of a Telegram export (json/html/zip). Uses a raw fetch (not
  // request()) so the browser sets the multipart boundary itself; the bearer
  // token is still sent, and 401 clears the session like everywhere else.
  importTelegram: async (file) => {
    const form = new FormData();
    form.append('file', file, file.name);
    const token = getToken();
    const res = await fetch('/admin/memory/import/telegram', {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (res.status === 401) {
      clearToken();
      window.dispatchEvent(new CustomEvent('admin:unauthorized'));
      throw new ApiError('Токен недействителен', 401);
    }
    if (!res.ok || body?.ok === false) {
      const message = body?.error || `${res.status} ${res.statusText}`;
      throw new ApiError(typeof message === 'string' ? message : JSON.stringify(message), res.status);
    }
    return body;
  },
};
