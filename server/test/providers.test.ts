import { expect, test } from 'bun:test';
import { checkProvider, forgetModels, listModels, providerEnv } from '../src/providers.ts';

test('provider environment, validation and the daily model list', async () => {
  expect(providerEnv({ provider: 'claude', provider_base_url: null, model: null }, 'k')).toEqual({});
  expect(providerEnv({ provider: 'anthropic', provider_base_url: null, model: null }, 'k')).toEqual({ ANTHROPIC_API_KEY: 'k' });
  const or = providerEnv({ provider: 'openrouter', provider_base_url: null, model: 'google/gemini' }, 'sk-or');
  expect(or).toMatchObject({ ANTHROPIC_BASE_URL: 'https://openrouter.ai/api', ANTHROPIC_AUTH_TOKEN: 'sk-or', ANTHROPIC_API_KEY: '', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'google/gemini' });
  expect(() => checkProvider('openrouter', null, false)).toThrow();
  expect(() => checkProvider('custom', 'localhost', true)).toThrow();
  checkProvider('custom', 'http://localhost:4000', false);

  forgetModels();
  let calls = 0;
  const fake = (async (url: string, init: RequestInit) => {
    calls++;
    expect(url).toBe('https://openrouter.ai/api/v1/models');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-or');
    return Response.json({ data: [{ id: 'a/tools', name: 'A', description: 'one\ntwo', supported_parameters: ['tools'] }, { id: 'b/chat-only', supported_parameters: ['temperature'] }] });
  }) as unknown as typeof fetch;
  const s = { provider: 'openrouter' as const, provider_base_url: null, model: null };
  expect(await listModels(s, 'sk-or', fake, 0)).toEqual([{ id: 'a/tools', label: 'A', description: 'one', default: false }]);
  await listModels(s, 'sk-or', fake, 23 * 3600_000);
  expect(calls).toBe(1);                       // cached within the day
  await listModels(s, 'sk-or', fake, 25 * 3600_000);
  expect(calls).toBe(2);                       // refreshed the next day
});
