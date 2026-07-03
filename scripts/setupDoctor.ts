/**
 * Local setup diagnostics. This script intentionally avoids printing secret
 * values and keeps expensive/network checks behind --deep.
 *
 * Usage:
 *   npm run setup:doctor
 *   npm run setup:doctor -- --deep
 */
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { config as loadDotenv } from 'dotenv';

loadDotenv({ path: '.env.local', override: false });
loadDotenv({ path: '.env', override: false });

const deep = process.argv.includes('--deep');

interface CheckResult {
  label: string;
  status: 'ok' | 'warn' | 'fail';
  detail?: string;
}

function mask(value: string | undefined): string {
  if (!value) return '';
  if (value.length <= 4) return '***';
  return `***${value.slice(-4)}`;
}

function hasEnv(name: string): boolean {
  return Boolean(process.env[name]?.trim());
}

function envValue(name: string): string | undefined {
  return process.env[name]?.trim();
}

function pushEnv(results: CheckResult[], name: string, required = true): void {
  const value = envValue(name);
  if (value) {
    results.push({ label: name, status: 'ok', detail: `present ${mask(value)}` });
    return;
  }
  results.push({ label: name, status: required ? 'fail' : 'warn', detail: 'missing' });
}

function run(command: string, args: string[]): CheckResult {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status === 0) {
    return { label: `${command} ${args.join(' ')}`.trim(), status: 'ok' };
  }
  const output = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim().split('\n').slice(-2).join(' ');
  return {
    label: `${command} ${args.join(' ')}`.trim(),
    status: 'warn',
    detail: output || `exit ${result.status ?? 'unknown'}`,
  };
}

function printResult(result: CheckResult): void {
  const icon = result.status === 'ok' ? '✅' : result.status === 'warn' ? '⚠️' : '❌';
  console.log(`${icon} ${result.label}${result.detail ? ` — ${result.detail}` : ''}`);
}

function main(): void {
  const results: CheckResult[] = [];

  results.push({ label: 'Node.js', status: 'ok', detail: process.version });
  results.push({
    label: '.env.local or .env',
    status: existsSync('.env.local') || existsSync('.env') ? 'ok' : 'fail',
    detail: existsSync('.env.local') ? '.env.local found' : existsSync('.env') ? '.env found' : 'missing',
  });

  const requiredEnv = [
    'DATABASE_URL',
    'REDIS_URL',
    'TELEGRAM_BOT_TOKEN',
    'TELEGRAM_WEBHOOK_SECRET',
    'ADMIN_CHAT_ID',
    'PUBLIC_BASE_URL',
  ];
  for (const name of requiredEnv) pushEnv(results, name);

  // LLM gateway: new LLM_* names win; legacy OPENAI_* still accepted.
  const llmBaseUrl = envValue('LLM_BASE_URL') || envValue('OPENAI_BASE_URL');
  const llmModel = envValue('LLM_MODEL') || envValue('OPENAI_MODEL');
  const llmProvider =
    envValue('LLM_PROVIDER') || (llmBaseUrl?.includes('openrouter.ai') ? 'openrouter (auto)' : 'openai (auto)');
  results.push({
    label: 'LLM base URL (LLM_BASE_URL|OPENAI_BASE_URL)',
    status: llmBaseUrl ? 'ok' : 'fail',
    detail: llmBaseUrl ?? 'missing',
  });
  results.push({
    label: 'LLM model (LLM_MODEL|OPENAI_MODEL)',
    status: llmModel ? 'ok' : 'fail',
    detail: llmModel ?? 'missing',
  });
  results.push({ label: 'LLM provider', status: 'ok', detail: llmProvider });

  const allowlist = (envValue('LLM_MODEL_ALLOWLIST') ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (allowlist.length > 0) {
    const allowed = Boolean(llmModel && allowlist.includes(llmModel));
    results.push({
      label: 'LLM_MODEL in LLM_MODEL_ALLOWLIST',
      status: allowed ? 'ok' : 'fail',
      detail: allowed ? undefined : `${llmModel ?? '(unset)'} not in [${allowlist.join(', ')}]`,
    });
    const fallbacks = (envValue('LLM_FALLBACK_MODELS') ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    const strayFallbacks = fallbacks.filter((model) => !allowlist.includes(model));
    if (strayFallbacks.length > 0) {
      results.push({
        label: 'LLM_FALLBACK_MODELS in allowlist',
        status: 'warn',
        detail: `${strayFallbacks.join(', ')} will be skipped (not in allowlist)`,
      });
    }
  }

  if (llmProvider.startsWith('openrouter')) {
    pushEnv(results, 'OPENROUTER_SITE_URL', false);
    pushEnv(results, 'OPENROUTER_APP_TITLE', false);
  }

  // LLM credential: gateway key wins; otherwise depends on the auth mode.
  if (envValue('LLM_API_KEY')) {
    results.push({ label: 'LLM_API_KEY', status: 'ok', detail: `present ${mask(envValue('LLM_API_KEY'))}` });
  } else {
    const authMode = (envValue('OPENAI_AUTH_MODE') || 'api_key').toLowerCase();
    results.push({ label: 'OPENAI_AUTH_MODE', status: 'ok', detail: authMode });
    if (authMode === 'access_token') {
      pushEnv(results, 'OPENAI_ACCESS_TOKEN');
    } else if (authMode === 'oauth') {
      results.push({
        label: 'OPENAI_AUTH_MODE=oauth',
        status: 'warn',
        detail: 'dev-only; production must use LLM_API_KEY (OpenRouter/OpenAI platform key)',
      });
    } else {
      pushEnv(results, 'OPENAI_API_KEY');
    }
  }

  const paymentsMode = envValue('PAYMENTS_MODE') || 'yookassa';
  if (paymentsMode === 'mock' || paymentsMode === 'yookassa') {
    results.push({ label: 'PAYMENTS_MODE', status: 'ok', detail: paymentsMode });
  } else {
    results.push({ label: 'PAYMENTS_MODE', status: 'fail', detail: `${paymentsMode} is invalid` });
  }

  if (paymentsMode === 'yookassa') {
    pushEnv(results, 'YOOKASSA_SHOP_ID');
    pushEnv(results, 'YOOKASSA_SECRET_KEY');
    pushEnv(results, 'YOOKASSA_RETURN_URL');
  } else {
    results.push({ label: 'YooKassa credentials', status: 'warn', detail: 'skipped in mock mode' });
  }

  const styleMemory = (envValue('STYLE_MEMORY_ENABLED') || 'false').toLowerCase();
  results.push({ label: 'STYLE_MEMORY_ENABLED', status: 'ok', detail: styleMemory });
  if (styleMemory === 'true') {
    pushEnv(results, 'EMBEDDING_MODEL');
    pushEnv(results, 'EMBEDDING_DIM');
  }

  const packageJsonOk = existsSync('package.json');
  results.push({ label: 'package.json', status: packageJsonOk ? 'ok' : 'fail' });
  const schemaOk = existsSync('prisma/schema.prisma');
  results.push({ label: 'prisma/schema.prisma', status: schemaOk ? 'ok' : 'fail' });
  if (schemaOk) {
    const schema = readFileSync('prisma/schema.prisma', 'utf8');
    results.push({
      label: 'style-memory Prisma models',
      status:
        schema.includes('model ImportedChat') && schema.includes('model ConversationExample')
          ? 'ok'
          : 'warn',
      detail: 'ImportedChat / ConversationExample',
    });
  }

  const expectedScripts = [
    'setup:data-request',
    'setup:doctor',
    'e2e:simulate',
    'payments:mock-succeed',
    'telegram:set-webhook',
    'telegram:webhook-info',
  ];
  if (packageJsonOk) {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts?: Record<string, string> };
    for (const script of expectedScripts) {
      results.push({
        label: `npm script ${script}`,
        status: pkg.scripts?.[script] ? 'ok' : 'warn',
      });
    }
  }

  if (deep) {
    results.push(run('npm', ['run', 'build']));
    results.push(run('npx', ['prisma', 'validate']));
    results.push(run('docker', ['compose', 'config']));
  } else {
    results.push({
      label: 'deep external checks',
      status: 'warn',
      detail: 'skipped; run npm run setup:doctor -- --deep',
    });
  }

  console.log('\nSetup doctor\n============');
  results.forEach(printResult);

  const failed = results.filter((result) => result.status === 'fail');
  console.log('\nNext steps\n==========');
  if (failed.length) {
    console.log('1. Заполни missing значения в локальном .env.local.');
    console.log('2. Не отправляй TELEGRAM_BOT_TOKEN / OPENAI_API_KEY / YOOKASSA_SECRET_KEY в чат.');
    console.log('3. Повтори npm run setup:doctor.');
  } else {
    console.log('1. Запусти docker compose up -d && npx prisma migrate deploy.');
    console.log('2. Запусти npm run e2e:simulate.');
    console.log('3. Подними tunnel, затем npm run telegram:set-webhook && npm run telegram:webhook-info.');
  }

  if (failed.length) process.exitCode = 1;
}

main();
