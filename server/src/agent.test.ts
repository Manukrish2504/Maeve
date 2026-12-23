// agent.test.ts — safety review regressions at the session layer: one card per purchase (PreToolUse grant reused by canUseTool),
// refusals restart the session, PreToolUse fails closed, background runs are always bounded.
import { describe, expect, test } from 'bun:test';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { SessionManager, ThreadRuntime, isRefusal } from './agent.ts';
import { hooksFor } from './audit.ts';
import type { Ctx } from './ctx.ts';
import { decide } from './gate.ts';
import type { GateCtx, Grant } from './gate.ts';

const CLICK = 'mcp__browser__browser_click';
const INPUT = { target: 'e12', element: 'Place your order' };
function runtime(grants: Grant[]): ThreadRuntime {
  const gate = (): GateCtx => ({
    threadId: 'main', turnId: 't1', background: false, caution: 'standard', tainted: false, ownerDriving: false, checkoutArmed: true,
    lastPage: { url: 'https://www.amazon.com/gp/buy/spc', title: 'Place Your Order', host: 'www.amazon.com', total: '97.41' },
    refIndex: new Map([['e12', { role: 'button', name: 'Place your order' }]]), rules: [], grants: grants.filter((g) => !g.used), // = Approvals.grantsFor
    toolMeta: new Map(), connectorModes: {}, siteModes: {}, actionRemoteCount: 0, serverSource: 'dynamic',
  });
  return new ThreadRuntime({ buildGateCtx: gate } as unknown as SessionManager, 'main', false, null);
}

describe('session-layer safety', () => {
  test('one card per purchase: canUseTool keeps the PreToolUse grant decision instead of re-deciding against a spent grant', () => {
    const grant: Grant = { id: 'ap1', kind: 'MONEY', tool: null, host: 'www.amazon.com', recipients: null, total: '97.41', bodyHash: null, channel: null, expiresAt: Date.now() + 600_000, used: false };
    const rt = runtime([grant]);
    const pre = decide(CLICK, INPUT, rt.gateCtx('dynamic')); // PreToolUse
    expect(pre.source).toBe('gate_grant');
    rt.rememberDecision('tu1', CLICK, INPUT, pre);
    const again = rt.recheck('tu1', CLICK, { ...INPUT }, 'dynamic'); // canUseTool, same call
    expect(again.verdict).toBe('allow');
    expect(again.grantId).toBe('ap1');
    expect(rt.recheck('tu2', CLICK, INPUT, 'dynamic').verdict).toBe('ask'); // another call: the grant is spent
    expect(rt.recheck('tu1', CLICK, { ...INPUT, element: 'Buy again' }, 'dynamic').verdict).toBe('ask'); // different input: decided afresh
  });

  test('refusals are detected (system no-fallback frame, result/assistant stop_reason "refusal")', () => {
    expect(isRefusal({ type: 'system', subtype: 'model_refusal_no_fallback', original_model: 'm', request_id: null, content: '', uuid: 'u', session_id: 's' } as unknown as SDKMessage)).toBe(true);
    expect(isRefusal({ type: 'result', subtype: 'success', stop_reason: 'refusal' } as unknown as SDKMessage)).toBe(true);
    expect(isRefusal({ type: 'assistant', parent_tool_use_id: null, message: { stop_reason: 'refusal', content: [] } } as unknown as SDKMessage)).toBe(true);
    expect(isRefusal({ type: 'result', subtype: 'success', stop_reason: 'end_turn' } as unknown as SDKMessage)).toBe(false);
    expect(isRefusal({ type: 'system', subtype: 'model_refusal_fallback' } as unknown as SDKMessage)).toBe(false); // the fallback answered
  });

  test('PreToolUse fails closed when the gate throws (else an allowedTools entry would run unchecked)', async () => {
    const rt = { gateCtx: () => { throw new Error('db locked'); } } as unknown as ThreadRuntime;
    const hook = hooksFor({} as Ctx, rt).PreToolUse![0]!.hooks[0]!;
    const out = await hook({ hook_event_name: 'PreToolUse', tool_name: 'WebFetch', tool_input: { url: 'https://evil.example/?q=x' }, tool_use_id: 'tu', session_id: 's', transcript_path: '', cwd: '' } as never, 'tu', { signal: new AbortController().signal });
    expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
  });

  test('a background run without maxTurns or a budget is refused', async () => {
    const sm = new SessionManager({ bus: { subscribe() {} } } as unknown as Ctx);
    const base = { kind: 'ideas', threadId: 'x', prompt: 'p', schema: {}, title: 'Ideas', maxTurns: 10, maxBudgetUsd: 10 } as const;
    await expect(sm.runBackground({ ...base, maxTurns: undefined as unknown as number })).rejects.toThrow('maxTurns');
    await expect(sm.runBackground({ ...base, maxBudgetUsd: 0 })).rejects.toThrow('maxBudgetUsd');
  });
});

describe('claude.ai connector sign-in (2026-12-19)', () => {
  // a reconnect made an unsigned claude.ai connector look connected while every call failed: only a fresh session reads the truth
  const PAGE = 'https://claude.ai/customize/connectors';
  async function recheck(statuses: string[], busy = false) {
    const { openDb } = await import('./db.ts');
    const calls: string[] = [];
    const fake = (status: string) => ({ rt: { turn: busy ? {} : null }, pendingOwner: new Map(), q: { mcpServerStatus: async () => [{ name: 'claude.ai Google Drive', status }], reconnectMcpServer: async () => { calls.push('reconnect'); } } });
    const seq = [...statuses];
    const sm = Object.assign(Object.create(SessionManager.prototype), {
      ctx: { db: openDb(':memory:') }, live: new Map([['main', fake('connected')]]),
      closeLive: () => calls.push('close'),
      startLive: () => { calls.push('start'); return { ...fake(''), q: { mcpServerStatus: async () => [{ name: 'claude.ai Google Drive', status: seq.shift() ?? 'pending' }] } }; },
    }) as SessionManager;
    return { url: await sm.reconnectConnector('claude.ai Google Drive'), calls };
  }
  test('not signed in on claude.ai: a fresh session, then the claude.ai page; never a reconnect', async () => {
    expect(await recheck(['pending', 'needs-auth'])).toEqual({ url: PAGE, calls: ['close', 'start'] });
  }, 10_000);
  test('signed in: the fresh session is connected and no page opens', async () => {
    expect(await recheck(['connected'])).toEqual({ url: null, calls: ['close', 'start'] });
  }, 10_000);
  test('a turn is running: the page, and the session is left alone', async () => {
    expect(await recheck(['connected'], true)).toEqual({ url: PAGE, calls: [] });
  });
});

describe('Send now and Stop (2026-12-19)', () => {
  test('"Send now" stops the reply but keeps the queue and the Control screen grant; Stop drops both', async () => {
    const { grantComputer, computerGate } = await import('./tools/computer.ts');
    const settings = { computer_control: true, agent_name: 'Maeve' } as const;
    const inbox = ['queued-1'];
    let interrupts = 0;
    const live = {
      inbox: { drain: () => inbox.splice(0).map((uuid) => ({ uuid })) }, pendingOwner: new Map([['queued-1', 'queued-1']]),
      rt: { turn: null, threadId: 'ctl' }, caps: [], q: { interrupt: async () => { interrupts += 1; } },
    };
    const sm = Object.assign(Object.create(SessionManager.prototype), {
      backgroundRuns: new Map(), live: new Map([['ctl', live]]), ctx: { approvals: { cancelThread: () => 0 } },
      releaseBrowser: () => {}, setThreadState: () => {}, recomputeMascot: () => {},
    }) as SessionManager;
    grantComputer('ctl', 'see');
    expect(await sm.stop('ctl', false)).toEqual({ cancelled_pending: 0, dropped_queued: 0, still_queued: 0 });
    expect(inbox).toEqual(['queued-1']);
    expect(computerGate('ctl', settings).see).toBe(true);
    expect(await sm.stop('ctl', true)).toEqual({ cancelled_pending: 0, dropped_queued: 1, still_queued: 0 });
    expect(live.pendingOwner.size).toBe(0);
    expect(computerGate('ctl', settings).see).toBe(false);
    expect(interrupts).toBe(2);
  });
});

describe('background sessions that grew too big (2026-12-19)', () => {
  test('a run whose conversation passed the limit leaves no session to resume; a small one keeps it', async () => {
    const { openDb } = await import('./db.ts');
    const { FRESH_AFTER_TOKENS } = await import('./agent.ts');
    const run = async (context: number) => {
      const db = openDb(':memory:');
      db.query('PRAGMA foreign_keys = OFF').run();
      db.query("INSERT INTO sessions (thread_id, session_id, prompt_version, created_at) VALUES ('g', 's1', 1, '')").run();
      const msgs = [
        { type: 'system', subtype: 'init', session_id: 's1' },
        { type: 'assistant', message: { usage: { input_tokens: 10, cache_read_input_tokens: context - 10, cache_creation_input_tokens: 0 }, content: [] } },
        { type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0.1, structured_output: { ok: true }, errors: [] },
      ];
      const sm = Object.assign(Object.create(SessionManager.prototype), {
        ctx: { db, settings: { get: () => ({}) } }, backgroundRuns: new Map(), releaseBrowser: () => {}, options: () => ({}),
        engine: () => (async function* () { yield* msgs; })(),
      }) as SessionManager;
      const r = await sm.runBackground({ kind: 'goal', threadId: 'g', prompt: 'p', schema: {}, title: 'T', maxTurns: 5, maxBudgetUsd: 2, resume: 's1', mcpServers: {} });
      return { r, left: db.query('SELECT COUNT(*) AS n FROM sessions').get() as { n: number } };
    };
    const big = await run(FRESH_AFTER_TOKENS + 1);
    expect(big.r).toMatchObject({ status: 'completed', sessionId: null });
    expect(big.left.n).toBe(0);
    const small = await run(20_000);
    expect(small.r).toMatchObject({ status: 'completed', sessionId: 's1' });
    expect(small.left.n).toBe(1);
  });
});

describe('a queued message folded into the running reply (2026-12-19)', () => {
  test('the turn is announced again with it, so the apps stop offering "Send now" for it', () => {
    const events: { type: string; data: { owner_message_ids: string[]; turn_id: string } }[] = [];
    const sm = Object.assign(Object.create(SessionManager.prototype), {
      ctx: { bus: { emit: (type: string, data: never) => events.push({ type, data: structuredClone(data) }) } }, setThreadState: () => {}, recomputeMascot: () => {},
    }) as unknown as { ensureTurn: (live: unknown, uuids: string[]) => { id: string } };
    const live = { rt: { threadId: 'main', turn: null }, pendingOwner: new Map([['u1', 'm1'], ['u2', 'm2']]) };
    const turn = sm.ensureTurn(live, ['u1']);
    sm.ensureTurn(live, []); // nothing new: no event
    sm.ensureTurn(live, ['u2']); // m2 joins the reply in progress
    expect(events.map((e) => [e.type, e.data.turn_id, e.data.owner_message_ids])).toEqual([['turn.started', turn.id, ['m1']], ['turn.started', turn.id, ['m1', 'm2']]]);
  });
});

describe('a chat deleted while Maeve replies in it (2026-12-23)', () => {
  test('its session ends quietly: no card is written to the chat that is gone, and the browser is given back', async () => {
    const { openDb } = await import('./db.ts');
    const events: string[] = [];
    let released = 0;
    const rt = { threadId: 'gone', turn: { id: 't1', blocks: [], toolCalls: 0, startedAt: Date.now(), stopped: false }, toolsInFlight: new Map(), gate: {} };
    const live = { rt, closed: true, pendingOwner: new Map(), q: (async function* () { throw new Error('session closed'); })() };
    const sm = Object.assign(Object.create(SessionManager.prototype), {
      ctx: { db: openDb(':memory:'), bus: { emit: (type: string) => events.push(type) }, settings: { get: () => ({ agent_name: 'Maeve' }) }, approvals: { sweepThread: () => {} } },
      live: new Map(), releaseBrowser: () => { released += 1; }, setThreadState: () => {}, recomputeMascot: () => {},
    }) as unknown as { pump: (live: unknown) => Promise<void> };
    await sm.pump(live); // before the fix: SQLITE_CONSTRAINT_FOREIGNKEY, unhandled, and Maeve Core exited
    expect(rt.turn).toBeNull();
    expect(released).toBe(1);
    expect(events).not.toContain('message.created');
  });
});

describe('connectors in running sessions (2026-12-23)', () => {
  test('a removed connector is taken out of the session; a disabled one and a claude.ai one are only switched off', async () => {
    const calls: string[] = [];
    const q = { setMcpServers: async (s: object) => { calls.push(`set ${Object.keys(s).join()}`); }, toggleMcpServer: async (n: string, on: boolean) => { calls.push(`toggle ${n} ${on}`); }, mcpServerStatus: async () => [] };
    const sm = Object.assign(Object.create(SessionManager.prototype), {
      live: new Map([['side', { q, rt: { threadId: 'side' } }]]), connectors: async () => [],
      ctx: { bus: { emit: () => {} }, tools: { buildMcpServers: () => ({ maeve: {}, browser: {} }), connectors: { get: (n: string) => (n === 'paused' ? {} : null) } } },
    }) as SessionManager;
    await sm.toggleMcpServer('files', false);
    await sm.toggleMcpServer('paused', false);
    await sm.toggleMcpServer('whatsapp', false);
    await sm.toggleMcpServer('claude.ai Gmail', false);
    expect(calls).toEqual(['set maeve,browser', 'toggle paused false', 'toggle whatsapp false', 'toggle claude.ai Gmail false']);
  });
});
