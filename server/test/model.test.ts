// model.test.ts — SPEC §11 `model` / `background_model`: the list, validation, live switch via Query.setModel (and its restart fallback), status.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SessionManager } from '../src/agent.ts';
import { SETTINGS_DEFAULTS } from '../src/config.ts';
import type { Settings } from '../src/contracts.ts';
import type { Ctx } from '../src/ctx.ts';
import { startTestServer } from './helpers.ts';
import type { TestServer } from './helpers.ts';

describe('live model switch (unit)', () => {
  const base = { ...SETTINGS_DEFAULTS(), updated_at: '2026-01-01T00:00:00.000Z' } as Settings;
  const manager = () => new SessionManager({ bus: { subscribe() {} }, settings: { get: () => base } } as unknown as Ctx);
  type Fake = { rt: { threadId: string; turn: null }; q: { setModel(m?: string): Promise<void>; close(): void }; closed: boolean; restartFresh: boolean };
  const lives = (sm: SessionManager) => (sm as unknown as { live: Map<string, Fake> }).live;
  const active = (sm: SessionManager) => (sm as unknown as { initInfo: { model: string | null } }).initInfo.model;

  test('setModel on every live session; null → SDK default (undefined), status shows Fable 5.1', async () => {
    const sm = manager();
    const calls: (string | undefined)[] = [];
    for (const id of ['main', 's1']) lives(sm).set(id, { rt: { threadId: id, turn: null }, q: { setModel: async (m) => { calls.push(m); }, close() {} }, closed: false, restartFresh: false });
    await sm.onSettingsChanged(base, { ...base, model: 'claude-haiku-5-5' });
    expect(calls).toEqual(['claude-haiku-5-5', 'claude-haiku-5-5']);
    expect(active(sm)).toBe('claude-haiku-5-5');
    await sm.onSettingsChanged({ ...base, model: 'claude-haiku-5-5' }, base);
    expect(calls.slice(2)).toEqual([undefined, undefined]);
    expect(active(sm)).toBe('claude-fable-5-1');
  });
  test('setModel failure → the idle session closes and reopens with the new model on the next turn', async () => {
    const sm = manager();
    let closed = false;
    lives(sm).set('main', { rt: { threadId: 'main', turn: null }, q: { setModel: async () => { throw new Error('unsupported'); }, close() { closed = true; } }, closed: false, restartFresh: false });
    await sm.onSettingsChanged(base, { ...base, model: 'claude-sonnet-5-5' });
    expect(closed).toBe(true);
    expect(lives(sm).has('main')).toBe(false);
  });
});

describe('model settings over HTTP', () => {
  let s: TestServer;
  beforeAll(async () => { s = await startTestServer(); }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test('GET /api/models lists the four models with labels, descriptions, and Fable 5.1 as default', async () => {
    const r = await s.http<{ items: { id: string; label: string; description: string; default: boolean }[] }>('GET', '/api/models');
    expect(r.status).toBe(200);
    expect(r.json.items.slice(0, 4).map((m) => m.id)).toEqual([   // then whatever else the signed-in account offers
      'claude-fable-5-1', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
    expect(r.json.items.filter((m) => m.default).map((m) => m.id)).toEqual(['claude-fable-5-1']);
    for (const m of r.json.items.slice(0, 4)) { expect(m.label.length).toBeGreaterThan(0); expect(m.description.length).toBeGreaterThan(0); }
  });
  test('settings default to null; PATCH validates; status reports the active model', async () => {
    const g = await s.http<Settings>('GET', '/api/settings');
    expect(g.json.model).toBeNull();
    expect(g.json.background_model).toBeNull();
    expect((await s.http('PATCH', '/api/settings', { model: '' })).status).toBe(400);   // any provider's model id is allowed; an empty one is not
    const p = await s.http<Settings>('PATCH', '/api/settings', { model: 'claude-haiku-5-5', background_model: 'claude-sonnet-5-5' });
    expect(p.status).toBe(200);
    expect(p.json.model).toBe('claude-haiku-5-5');
    expect(p.json.background_model).toBe('claude-sonnet-5-5');
    await Bun.sleep(200); // onSettingsChanged runs after the PATCH response
    expect((await s.http<{ model: string }>('GET', '/api/status')).json.model).toBe('claude-haiku-5-5');
    await s.http('PATCH', '/api/settings', { model: null, background_model: null });
    await Bun.sleep(200);
    expect((await s.http<{ model: string }>('GET', '/api/status')).json.model).toBe('claude-fable-5-1');
  });
});
