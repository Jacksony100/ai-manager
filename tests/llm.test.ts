import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  backoffMs,
  buildModelChain,
  isRetriableStatus,
  llmChat,
  parseExtraHeaders,
  resolveAuthorization,
  type FetchLike,
} from '../src/agent/llm';

describe('llm auth/config helpers', () => {
  it('resolveAuthorization picks the credential by mode', () => {
    expect(resolveAuthorization('api_key', 'k', 't')).toBe('Bearer k');
    expect(resolveAuthorization('access_token', 'k', 't')).toBe('Bearer t');
    expect(resolveAuthorization('access_token', 'k', '')).toBeUndefined();
    expect(resolveAuthorization('api_key', '', 't')).toBeUndefined();
  });

  it('parseExtraHeaders parses a JSON string→string object and ignores junk', () => {
    expect(parseExtraHeaders('{"chatgpt-account-id":"abc","x":2}')).toEqual({ 'chatgpt-account-id': 'abc' });
    expect(parseExtraHeaders('')).toEqual({});
    expect(parseExtraHeaders('not json')).toEqual({});
    expect(parseExtraHeaders('[1,2]')).toEqual({});
  });

  it('isRetriableStatus flags 429 and 5xx only', () => {
    expect(isRetriableStatus(429)).toBe(true);
    expect(isRetriableStatus(503)).toBe(true);
    expect(isRetriableStatus(400)).toBe(false);
    expect(isRetriableStatus(401)).toBe(false);
    expect(isRetriableStatus(200)).toBe(false);
  });

  it('backoffMs grows exponentially and caps at 8s', () => {
    expect(backoffMs(0, 100)).toBe(100);
    expect(backoffMs(1, 100)).toBe(200);
    expect(backoffMs(10, 100)).toBe(8000);
  });
});

const okResponse = { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'hi' } }] }) };
const errResponse = (status: number) => ({ ok: false, status, json: async () => ({}) });

describe('llmChat retry/backoff', () => {
  it('retries a transient 500 then succeeds', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return calls === 1 ? errResponse(500) : okResponse;
    };
    const out = await llmChat({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, { fetchImpl, retries: 2, baseDelayMs: 1 });
    expect(out).toBe('hi');
    expect(calls).toBe(2);
  });

  it('throws after exhausting retries', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return errResponse(503);
    };
    await expect(llmChat({ model: 'm', messages: [] }, { fetchImpl, retries: 1, baseDelayMs: 1 })).rejects.toThrow();
    expect(calls).toBe(2); // initial + 1 retry
  });

  it('does NOT retry a non-transient 400', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return errResponse(400);
    };
    await expect(llmChat({ model: 'm', messages: [] }, { fetchImpl, retries: 3, baseDelayMs: 1 })).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

describe('buildModelChain (pure)', () => {
  it('is primary + deduped fallbacks without an allowlist', () => {
    expect(buildModelChain('a', ['b', 'a', 'c'], [])).toEqual(['a', 'b', 'c']);
  });

  it('filters everything through the allowlist', () => {
    expect(buildModelChain('a', ['b', 'c'], ['a', 'c'])).toEqual(['a', 'c']);
  });

  it('drops even the primary model when it is not allowlisted', () => {
    expect(buildModelChain('rogue', ['b'], ['a', 'b'])).toEqual(['b']);
    expect(buildModelChain('rogue', [], ['a'])).toEqual([]);
  });
});

function modelTrackingFetch(failModels: Record<string, number>, models: string[]): FetchLike {
  return async (_url, init) => {
    const body = JSON.parse(init.body);
    models.push(body.model);
    const failStatus = failModels[body.model];
    return failStatus ? errResponse(failStatus) : okResponse;
  };
}

describe('llm fallback chain (env-driven)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function freshLlm() {
    vi.resetModules();
    return import('../src/agent/llm');
  }

  it('falls back to the next model on a transient failure', async () => {
    vi.stubEnv('LLM_FALLBACK_MODELS', 'backup-model');
    const { llmChat: chat } = await freshLlm();
    const models: string[] = [];
    const out = await chat(
      { model: 'primary', messages: [] },
      { fetchImpl: modelTrackingFetch({ primary: 503 }, models), retries: 0, baseDelayMs: 1 },
    );
    expect(out).toBe('hi');
    expect(models).toEqual(['primary', 'backup-model']);
  });

  it('fails fast on 401 without touching fallbacks', async () => {
    vi.stubEnv('LLM_FALLBACK_MODELS', 'backup-model');
    const { llmChat: chat } = await freshLlm();
    const models: string[] = [];
    await expect(
      chat(
        { model: 'primary', messages: [] },
        { fetchImpl: modelTrackingFetch({ primary: 401 }, models), retries: 0, baseDelayMs: 1 },
      ),
    ).rejects.toThrow('401');
    expect(models).toEqual(['primary']);
  });

  it('never calls a model outside the allowlist', async () => {
    vi.stubEnv('LLM_FALLBACK_MODELS', 'unlisted-model');
    vi.stubEnv('LLM_MODEL_ALLOWLIST', 'primary');
    const { llmChat: chat } = await freshLlm();
    const models: string[] = [];
    await expect(
      chat(
        { model: 'primary', messages: [] },
        { fetchImpl: modelTrackingFetch({ primary: 503 }, models), retries: 0, baseDelayMs: 1 },
      ),
    ).rejects.toThrow();
    expect(models).toEqual(['primary']); // unlisted fallback was never attempted
  });

  it('refuses an unlisted primary model outright', async () => {
    vi.stubEnv('LLM_MODEL_ALLOWLIST', 'allowed-model');
    const { llmChat: chat } = await freshLlm();
    const models: string[] = [];
    await expect(
      chat(
        { model: 'rogue', messages: [] },
        { fetchImpl: modelTrackingFetch({}, models), retries: 0, baseDelayMs: 1 },
      ),
    ).rejects.toThrow(/allowlist/i);
    expect(models).toEqual([]);
  });
});

describe('provider config / OpenRouter headers', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('adds attribution headers and the gateway key for openrouter', async () => {
    vi.resetModules();
    vi.stubEnv('LLM_PROVIDER', 'openrouter');
    vi.stubEnv('LLM_API_KEY', 'sk-or-test');
    vi.stubEnv('OPENROUTER_SITE_URL', 'https://demo.example');
    vi.stubEnv('OPENROUTER_APP_TITLE', 'AI Manager');
    const { buildHeaders } = await import('../src/agent/llm');
    const headers = await buildHeaders('chat');
    expect(headers.Authorization).toBe('Bearer sk-or-test');
    expect(headers['HTTP-Referer']).toBe('https://demo.example');
    expect(headers['X-Title']).toBe('AI Manager');
    expect(headers['X-OpenRouter-Title']).toBe('AI Manager');
  });

  it('auto-detects openrouter from the legacy OPENAI_BASE_URL', async () => {
    vi.resetModules();
    vi.stubEnv('OPENAI_BASE_URL', 'https://openrouter.ai/api/v1');
    const envModule = await import('../src/config/env');
    expect(envModule.llmProvider()).toBe('openrouter');
    expect(envModule.llmBaseUrl()).toBe('https://openrouter.ai/api/v1');
  });

  it('LLM_* values win over legacy OPENAI_*', async () => {
    vi.resetModules();
    vi.stubEnv('OPENAI_MODEL', 'legacy-model');
    vi.stubEnv('LLM_MODEL', 'new-model');
    vi.stubEnv('OPENAI_BASE_URL', 'https://api.openai.com/v1');
    vi.stubEnv('LLM_BASE_URL', 'https://openrouter.ai/api/v1');
    const envModule = await import('../src/config/env');
    expect(envModule.llmModel()).toBe('new-model');
    expect(envModule.llmBaseUrl()).toBe('https://openrouter.ai/api/v1');
    expect(envModule.llmProvider()).toBe('openrouter');
  });

  it('keeps plain openai config header-clean', async () => {
    vi.resetModules();
    vi.stubEnv('OPENAI_API_KEY', 'sk-plain');
    const { buildHeaders } = await import('../src/agent/llm');
    const headers = await buildHeaders('chat');
    expect(headers.Authorization).toBe('Bearer sk-plain');
    expect(headers['HTTP-Referer']).toBeUndefined();
    expect(headers['X-Title']).toBeUndefined();
  });
});
