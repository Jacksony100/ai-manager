// Formatting helpers. escapeHtml() is used on every piece of user-controlled
// text (client messages, names, usernames) before it goes into innerHTML —
// client messages come straight from Telegram and must never be trusted.

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatMoney(rub) {
  const value = Number(rub ?? 0);
  return `${value.toLocaleString('ru-RU')} ₽`;
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatRelative(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const diffMs = Date.now() - date.getTime();
  const diffSec = Math.round(diffMs / 1000);
  if (diffSec < 5) return 'только что';
  if (diffSec < 60) return `${diffSec} сек назад`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin} мин назад`;
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return `${diffHour} ч назад`;
  const diffDay = Math.round(diffHour / 24);
  if (diffDay < 30) return `${diffDay} дн назад`;
  return formatDateTime(iso);
}

export function truncate(str, max = 90) {
  if (!str) return '';
  const s = String(str);
  return s.length > max ? `${s.slice(0, max).trimEnd()}…` : s;
}

export function personName(entity) {
  if (!entity) return 'Без имени';
  const name = [entity.firstName, entity.lastName].filter(Boolean).join(' ').trim();
  if (name) return name;
  if (entity.username) return `@${entity.username}`;
  return 'Без имени';
}

const LEAD_STATUS_META = {
  new: { label: 'Новый', cls: 'b-blue' },
  qualifying: { label: 'Квалификация', cls: 'b-blue' },
  brief_in_progress: { label: 'Бриф собирается', cls: 'b-amber' },
  brief_ready: { label: 'Бриф готов', cls: 'b-amber' },
  offer_ready: { label: 'Есть оффер', cls: 'b-violet' },
  payment_sent: { label: 'Ссылка отправлена', cls: 'b-violet' },
  paid: { label: 'Оплачено', cls: 'b-green' },
  human_needed: { label: 'Нужен менеджер', cls: 'b-red' },
  human_takeover: { label: 'Ручной режим', cls: 'b-red' },
  rejected: { label: 'Отклонено', cls: 'b-gray' },
  blocked: { label: 'Заблокирован', cls: 'b-gray' },
};

export const LEAD_STATUSES = Object.keys(LEAD_STATUS_META);

export function leadStatusMeta(status) {
  return LEAD_STATUS_META[status] ?? { label: status ?? '—', cls: 'b-gray' };
}

export function leadStatusBadge(status) {
  const meta = leadStatusMeta(status);
  return `<span class="badge ${meta.cls}">${escapeHtml(meta.label)}</span>`;
}

const PAYMENT_STATUS_META = {
  pending: { label: 'Ожидает', cls: 'b-blue' },
  waiting_for_capture: { label: 'Waiting for capture', cls: 'b-amber' },
  succeeded: { label: 'Оплачено', cls: 'b-green' },
  canceled: { label: 'Отменено', cls: 'b-gray' },
  failed: { label: 'Ошибка', cls: 'b-red' },
};

export function paymentStatusBadge(status) {
  const meta = PAYMENT_STATUS_META[status] ?? { label: status ?? '—', cls: 'b-gray' };
  return `<span class="badge ${meta.cls}">${escapeHtml(meta.label)}</span>`;
}

const APPROVAL_STATUS_META = {
  pending: { label: 'Ожидает', cls: 'b-amber' },
  approved: { label: 'Approved', cls: 'b-green' },
  rejected: { label: 'Rejected', cls: 'b-red' },
};

export function approvalStatusBadge(status) {
  const meta = APPROVAL_STATUS_META[status] ?? { label: status ?? '—', cls: 'b-gray' };
  return `<span class="badge ${meta.cls}">${escapeHtml(meta.label)}</span>`;
}

export function initials(entity) {
  const name = personName(entity);
  if (name.startsWith('@')) return name.slice(1, 3).toUpperCase();
  const parts = name.split(' ').filter(Boolean);
  return parts.slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('') || '?';
}

// Stable avatar color derived from an id — same lead always gets same color.
const AVATAR_COLORS = ['#6366f1', '#0ea5e9', '#f59e0b', '#10b981', '#ec4899', '#8b5cf6', '#0891b2', '#64748b'];

export function avatarColor(id) {
  const s = String(id ?? '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

// dd.MM HH:mm — compact form for tables.
export function formatShortDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

const APPROVAL_TYPE_LABELS = {
  risky_reply: 'Рискованный ответ — низкая уверенность',
  identity_sensitive: 'Чувствительный вопрос об идентичности',
};

export function approvalTypeLabel(type) {
  return APPROVAL_TYPE_LABELS[type] ?? type ?? '—';
}

// BotEvent.type → readable feed line { label, tone }.
const EVENT_META = {
  payment_succeeded: { label: 'Оплата прошла', tone: 'success' },
  yookassa_verification_mismatch: { label: 'Расхождение при проверке оплаты', tone: 'danger' },
  yookassa_verification_error: { label: 'Ошибка верификации оплаты', tone: 'danger' },
  yookassa_unknown_payment: { label: 'Неизвестный платёж в вебхуке', tone: 'warning' },
  autoreply_blocked: { label: 'Бот промолчал: политика', tone: 'muted' },
  no_reply: { label: 'Бот решил не отвечать', tone: 'muted' },
  business_connection_enabled: { label: 'Business-подключение активно', tone: 'success' },
  business_connection_disabled: { label: 'Business-подключение отключено', tone: 'warning' },
  edited_business_message: { label: 'Клиент отредактировал сообщение', tone: 'info' },
  deleted_business_messages: { label: 'Клиент удалил сообщения', tone: 'muted' },
};

export function eventMeta(type) {
  return EVENT_META[type] ?? { label: type ?? 'событие', tone: 'info' };
}

export function plural(n, one, few, many) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}
