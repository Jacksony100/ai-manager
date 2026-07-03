/**
 * Demo-readiness doctor (08 hardening spec §1). Checks the things that must be
 * green before sending the bot to a controlled test: DB, Telegram, admin
 * recipient, payments, portfolio, brief template, urgent alerts and the style
 * guard. Prints PASS / WARN / FAIL with a next action per item.
 *
 * Demo mode (AiManager.demoMode = true, or PAYMENTS_MODE=mock) is tolerant: a
 * missing YooKassa credential WARNs instead of FAILs. Settings that live in the
 * DB are checked best-effort — if the DB is unreachable the check WARNs (the
 * code defaults still apply) rather than failing hard.
 *
 * Usage: npm run demo:doctor
 */
import { existsSync } from 'node:fs';
import { env, isYooKassaConfigured } from '../src/config/env';
import { prisma } from '../src/db/prisma';
import {
  getAiSettings,
  getAiStyleSettings,
  getBriefSettings,
  getPortfolioSettings,
  getUrgentSettings,
} from '../src/settings/settingsService';
import { defaultBriefTemplatePath, getActiveBriefTemplate } from '../src/agent/brief/briefTemplateService';

type Status = 'PASS' | 'WARN' | 'FAIL';
interface Check {
  label: string;
  status: Status;
  detail: string;
  next: string;
}

const checks: Check[] = [];
const add = (label: string, status: Status, detail: string, next = ''): void => {
  checks.push({ label, status, detail, next });
};

async function dbReachable(): Promise<boolean> {
  try {
    await prisma.$queryRawUnsafe('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const aiSettings = await getAiSettings().catch(() => null);
  const demoMode = aiSettings?.demoMode === true || env.PAYMENTS_MODE === 'mock';

  // 1. DATABASE_URL (check the real env var, not the Zod default).
  if (process.env.DATABASE_URL?.trim()) {
    add('DATABASE_URL', 'PASS', 'present');
  } else {
    add('DATABASE_URL', 'FAIL', 'missing', 'Задай DATABASE_URL в .env.local (postgres://...).');
  }

  const dbUp = await dbReachable();
  add('DB connection', dbUp ? 'PASS' : 'WARN', dbUp ? 'reachable' : 'not reachable', dbUp ? '' : 'Подними Postgres (docker compose up -d) и применит миграции (npx prisma migrate deploy). Проверки настроек ниже используют дефолты.');

  // 2. Telegram config
  if (env.TELEGRAM_BOT_TOKEN) {
    add('Telegram bot token', 'PASS', `mode=${env.TELEGRAM_MODE}`);
  } else if (demoMode) {
    add('Telegram bot token', 'WARN', 'missing (demo mode)', 'Для живого теста добавь TELEGRAM_BOT_TOKEN и подключи бизнес-аккаунт.');
  } else {
    add('Telegram bot token', 'FAIL', 'missing', 'Добавь TELEGRAM_BOT_TOKEN и настрой webhook/polling.');
  }

  // 3. Admin notification recipient
  if (env.ADMIN_CHAT_ID) {
    add('Admin recipient (ADMIN_CHAT_ID)', 'PASS', 'present');
  } else {
    add('Admin recipient (ADMIN_CHAT_ID)', 'WARN', 'missing', 'Добавь ADMIN_CHAT_ID, иначе срочные уведомления в Telegram не уйдут (в панели всё равно видно).');
  }

  // 4. Payments
  if (env.PAYMENTS_MODE === 'mock') {
    add('Payments', 'PASS', 'mock mode (fake confirmation URL)');
  } else if (isYooKassaConfigured()) {
    add('Payments (YooKassa)', 'PASS', 'configured');
  } else if (demoMode) {
    add('Payments (YooKassa)', 'WARN', 'not configured (demo mode)', 'Для реальных оплат добавь YOOKASSA_SHOP_ID/SECRET или используй PAYMENTS_MODE=mock. СБП-перевод можно включить в настройках оплат.');
  } else {
    add('Payments (YooKassa)', 'FAIL', 'PAYMENTS_MODE=yookassa без ключей', 'Добавь YOOKASSA_SHOP_ID/SECRET, включи demoMode, или PAYMENTS_MODE=mock.');
  }

  // 5. Portfolio settings
  const portfolio = await getPortfolioSettings().catch(() => null);
  add(
    'Portfolio',
    portfolio?.portfolioEnabled === false ? 'WARN' : 'PASS',
    `enabled=${portfolio?.portfolioEnabled ?? '(default true)'} · url=${portfolio?.portfolioSourceUrl ?? 'https://example.com/'}`,
    portfolio?.portfolioEnabled === false ? 'Портфолио выключено — включи в настройках, если нужно показывать кейсы.' : '',
  );

  // 6. Brief template available
  let briefTemplateOk = false;
  if (dbUp) {
    const active = await getActiveBriefTemplate().catch(() => null);
    briefTemplateOk = Boolean(active);
  }
  const assetExists = existsSync(defaultBriefTemplatePath());
  if (briefTemplateOk) {
    add('Brief template', 'PASS', 'active template in DB');
  } else if (assetExists) {
    add('Brief template', dbUp ? 'WARN' : 'PASS', dbUp ? 'no active template yet — seeds at boot' : 'shipped default present (seeds at boot)', dbUp ? 'Запусти сервер (сидит дефолтный шаблон) или загрузи свой DOCX в разделе Бриф.' : '');
  } else {
    add('Brief template', 'FAIL', 'no template and no shipped asset', 'Загрузи DOCX-шаблон брифа в админке или верни assets/brief/brief-template.docx.');
  }

  // 7. Urgent alerts
  const urgent = await getUrgentSettings().catch(() => null);
  add(
    'Urgent alerts',
    urgent?.urgentNotificationsEnabled === false ? 'WARN' : 'PASS',
    `enabled=${urgent?.urgentNotificationsEnabled ?? '(default true)'} · minSeverity=${urgent?.urgentMinSeverityToNotify ?? 'warning'}`,
    urgent?.urgentNotificationsEnabled === false ? 'Срочные уведомления выключены — включи для теста.' : '',
  );

  // 8. Style guard
  const style = await getAiStyleSettings().catch(() => null);
  const styleOn = style ? style.noLongDash && style.noMarkdownBold && style.noDecorativeStars : true;
  add(
    'Client style guard',
    styleOn && env.REPLY_STRIP_FORMATTING ? 'PASS' : 'WARN',
    `noLongDash=${style?.noLongDash ?? true} noBold=${style?.noMarkdownBold ?? true} stripFormatting=${env.REPLY_STRIP_FORMATTING}`,
    styleOn && env.REPLY_STRIP_FORMATTING ? '' : 'Включи стайл-гард (aiStyle.*) и REPLY_STRIP_FORMATTING=true для чистых сообщений клиенту.',
  );

  // --- Report ---
  const icon = (s: Status) => (s === 'PASS' ? '✅' : s === 'WARN' ? '⚠️ ' : '❌');
  console.log(`\nDemo readiness doctor${demoMode ? ' (demo mode)' : ''}\n=====================`);
  for (const c of checks) {
    console.log(`${icon(c.status)} ${c.label} — ${c.detail}`);
    if (c.next) console.log(`   → ${c.next}`);
  }

  const fails = checks.filter((c) => c.status === 'FAIL');
  const warns = checks.filter((c) => c.status === 'WARN');
  console.log('\nSummary\n=======');
  console.log(`PASS: ${checks.filter((c) => c.status === 'PASS').length}  WARN: ${warns.length}  FAIL: ${fails.length}`);
  if (fails.length === 0) {
    console.log('Status: ready for controlled demo if live smoke passes. Not production-certified yet.');
  } else {
    console.log('Status: NOT demo-ready — устрани FAIL выше.');
    process.exitCode = 1;
  }

  await prisma.$disconnect().catch(() => undefined);
}

main().catch((error) => {
  console.error('demo doctor error:', error instanceof Error ? error.message : error);
  process.exit(1);
});
