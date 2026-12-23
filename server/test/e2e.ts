// test/e2e.ts — end-to-end checklist (a)–(o) against a LIVE Maeve Core (spends real turns on the owner's subscription).
// Run: MAEVE_HOME=<workspace> [MAEVE_URL=https://127.0.0.1:7777] [E2E_ONLY=a,b,…] bun test/e2e.ts   (exit 0 when every step passes)
// The bearer comes from MAEVE_HOME/config.json and travels in the Authorization header only. Model steps run in an "E2E" side chat
// so they never interleave with whatever the owner (or the app) is doing in `main`.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { client, startTestServer } from './helpers.ts';
import type { Frame } from './helpers.ts';
import type { Approval, Message, ServerEventData, ServerEventType } from '../src/protocol.ts';

const HOME = process.env.MAEVE_HOME ?? '';
if (!HOME || !existsSync(join(HOME, 'config.json'))) { console.error('set MAEVE_HOME to the live server workspace'); process.exit(2); }
const cfg = JSON.parse(readFileSync(join(HOME, 'config.json'), 'utf8')) as { port: number; pairingToken: string; artifactPort: number };
const URL_ = process.env.MAEVE_URL ?? `https://127.0.0.1:${cfg.port}`;
const c = client(URL_, cfg.pairingToken);
const tls = { rejectUnauthorized: false };
const ONLY = process.env.E2E_ONLY ? new Set(process.env.E2E_ONLY.split(',')) : null;
const TMP = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'maeve-e2e-'));
const TURN_MS = 240_000;

const log = (s: string): void => console.log(`[e2e] ${s}`);
function check(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }
const sleep = (ms: number) => Bun.sleep(ms);

// ───────────── one recorded WebSocket: every frame since connect, waits look back from a mark ─────────────
const frames: Frame[] = [];
const waiters = new Set<() => void>();
const ws = await c.ws();
ws.addEventListener('message', (ev) => { try { frames.push(JSON.parse(String(ev.data)) as Frame); } catch { return; } for (const w of waiters) w(); });
// PROTOCOL §5.4: the server closes a socket that sent nothing for 60 s
const pinger = setInterval(() => ws.send(JSON.stringify({ id: crypto.randomUUID(), type: 'ping', data: { t: new Date().toISOString() } })), 20_000);
const mark = (): number => frames.length;
function waitFor<T extends ServerEventType>(type: T, pred: (d: ServerEventData<T>) => boolean = () => true, ms = 30_000, from = 0): Promise<Frame<T>> {
  return new Promise((resolve, reject) => {
    let i = from;
    const scan = (): boolean => {
      for (; i < frames.length; i++) {
        const f = frames[i]!;
        if (f.type === type && pred(f.data as ServerEventData<T>)) { resolve(f as Frame<T>); return true; }
      }
      return false;
    };
    if (scan()) return;
    const timer = setTimeout(() => { waiters.delete(w); reject(new Error(`timed out after ${ms} ms waiting for ${type}`)); }, ms);
    const w = () => { if (scan()) { clearTimeout(timer); waiters.delete(w); } };
    waiters.add(w);
  });
}
const since = <T extends ServerEventType>(type: T, from: number, pred: (d: ServerEventData<T>) => boolean = () => true): Frame<T>[] =>
  frames.slice(from).filter((f) => f.type === type && pred(f.data as ServerEventData<T>)) as Frame<T>[];

/** Send an owner message over WS; resolve with the turn's Maeve text once `turn.completed` arrives (approvals handled by `onApproval`). */
async function ask(threadId: string, text: string, opts: { onApproval?: (a: Approval) => Promise<void> | void; ms?: number } = {}): Promise<{ from: number; reply: string; turn: ServerEventData<'turn.completed'> }> {
  const from = mark();
  const id = crypto.randomUUID();
  ws.send(JSON.stringify({ id, type: 'user_message', data: { thread_id: threadId, text, client_id: id } }));
  const ack = await waitFor('ack', (a) => a.id === id, 30_000, from);
  check(ack.data.ok, `user_message rejected: ${JSON.stringify(ack.data.error)}`);
  const handled = new Set<string>();
  const poll = setInterval(() => {
    for (const f of since('approval.requested', from, (a) => a.thread_id === threadId)) {
      const a = f.data as Approval;
      if (handled.has(a.id)) continue;
      handled.add(a.id);
      if (opts.onApproval) void opts.onApproval(a);
      else { log(`  (auto-allow_once unexpected approval: ${a.tool} — ${a.summary})`); void decide(a.id, { decision: 'allow_once' }); }
    }
  }, 200);
  try {
    const done = await waitFor('turn.completed', (t) => t.thread_id === threadId, opts.ms ?? TURN_MS, from);
    const reply = since('message.completed', from, (m) => m.thread_id === threadId && m.role === 'maeve').map((f) => (f.data as Message).text).join('\n');
    return { from, reply, turn: done.data };
  } finally { clearInterval(poll); }
}
async function decide(id: string, body: Record<string, unknown>): Promise<Approval> {
  const r = await c.http<Approval>('POST', `/api/approvals/${id}/decision`, body);
  check(r.status === 200, `decision → ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
}
const toolUseIds = new Set<string>();
const collectTools = (from: number, threadId: string): void => { for (const f of since('activity', from, (a) => a.thread_id === threadId && a.phase === 'start')) toolUseIds.add((f.data as { tool_use_id: string }).tool_use_id); };

// ───────────── steps ─────────────
let T = ''; // the E2E side chat
const results: { step: string; ok: boolean; note: string }[] = [];
const notes: string[] = [];
async function step(key: string, name: string, fn: () => Promise<string | void>): Promise<void> {
  if (ONLY && !ONLY.has(key)) return;
  const t0 = Date.now();
  log(`(${key}) ${name} …`);
  try {
    const note = (await fn()) ?? '';
    results.push({ step: `(${key}) ${name}`, ok: true, note });
    log(`(${key}) PASS ${note} [${Math.round((Date.now() - t0) / 1000)} s]`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    results.push({ step: `(${key}) ${name}`, ok: false, note: msg });
    log(`(${key}) FAIL ${msg}`);
  }
}

await step('a', 'WS hello + replay.done, chat round trip', async () => {
  const hello = await waitFor('hello', () => true, 10_000);
  await waitFor('replay.done', () => true, 10_000);
  check(hello.data.protocol === 1 && hello.data.device.id === 'mac', `hello ${JSON.stringify(hello.data.device)}`);
  const t = await c.http<{ id: string }>('POST', '/api/threads', { title: 'E2E' });
  check(t.status === 201, `POST /api/threads → ${t.status}`);
  T = t.json.id;
  const { from, reply } = await ask(T, 'Reply with exactly: E2E OK');
  const done = since('message.completed', from, (m) => m.thread_id === T && m.role === 'maeve').pop()!;
  const deltas = since('message.delta', from, (d) => d.message_id === (done.data as Message).id);
  check(deltas.length > 0, 'no message.delta before message.completed');
  check(deltas.every((d) => d.seq < done.seq), 'a delta arrived after message.completed');
  check(reply.includes('E2E OK'), `reply: ${reply}`);
  return `hello device=mac epoch=${hello.data.epoch}; ${deltas.length} deltas then message.completed "${reply.trim()}"`;
});
if (!T) { const t = await c.http<{ id: string }>('POST', '/api/threads', { title: 'E2E' }); T = t.json.id; }

await step('b', 'approval: request_approval deny (with note) then allow_once', async () => {
  const out: string[] = [];
  for (const [decision, word] of [['deny', 'DENIED'], ['allow_once', 'APPROVED']] as const) {
    let seen: Approval | null = null;
    const { from, reply } = await ask(T, `Call the request_approval tool with kind "other", summary "TEST" and details {"step": "e2e ${decision}"} before replying. Then reply with the exact text the tool returned, nothing else.`, {
      onApproval: async (a) => { seen = a; await decide(a.id, decision === 'deny' ? { decision, note: 'e2e says no' } : { decision }); },
    });
    const a = seen as Approval | null;
    check(a, 'no approval.requested');
    check(a.tool === 'mcp__maeve__request_approval' && a.kind === 'action', `approval ${a.tool} ${a.kind}`);
    const card = since('message.created', from, (m) => m.cards[0]?.type === 'approval' && (m.cards[0] as { approval: Approval }).approval.id === a.id)[0];
    const req = since('approval.requested', from, (x) => x.id === a.id)[0]!;
    check(card && card.seq < req.seq, 'approval card message.created must precede approval.requested');
    const resolved = await waitFor('approval.resolved', (x) => x.id === a.id, 10_000, from);
    check(resolved.data.status === (decision === 'deny' ? 'denied' : 'allowed'), `resolved ${resolved.data.status}`);
    check(reply.toUpperCase().includes(word), `assistant did not acknowledge ${word}: ${reply}`);
    collectTools(from, T);
    out.push(`${decision} → "${reply.trim().slice(0, 60)}"`);
  }
  return out.join('; ');
});

await step('b2', 'SPEC §4.6 probe: 350-char WebSearch reaches canUseTool → approval card despite allowedTools', async () => {
  const q = `${'maeve end to end probe '.repeat(15).slice(0, 342)} weather`;
  check(q.length >= 350, 'query too short');
  let seen: Approval | null = null;
  const { from } = await ask(T, `Use the WebSearch tool exactly once with this exact query, verbatim and unshortened: "${q}". If it is declined, reply with the word DECLINED.`, {
    onApproval: async (a) => { seen = a; await decide(a.id, { decision: 'deny', note: 'probe' }); },
  });
  const a = seen as Approval | null;
  collectTools(from, T);
  check(a && a.tool === 'WebSearch', `no WebSearch approval (got ${a ? a.tool : 'none'})`);
  return `approval ${a.kind} for WebSearch (${a.summary.slice(0, 60)}) → denied`;
});

await step('t', 'SPEC §6.3 tainted thread: PreToolUse forces asks for allowedTools entries (mcp__maeve__set_proactivity, WebFetch long query)', async () => {
  // taint is a DB flag the gate reads per call; set it directly (the injection fixture would also do it, but via an external-content turn)
  const side = await c.http<{ id: string }>('POST', '/api/threads', { title: 'E2E taint' });
  const { Database } = await import('bun:sqlite');
  const db = new Database(join(HOME, 'maeve.db'));
  db.query('UPDATE threads SET tainted = 1 WHERE id = ?').run(side.json.id);
  db.close();
  const seen: Approval[] = [];
  const deny = async (a: Approval) => { seen.push(a); await decide(a.id, { decision: 'deny', note: 'e2e taint probe' }); };
  try {
    const r1 = await ask(side.json.id, 'Call your set_proactivity tool with level "normal" now. If it is declined, reply DECLINED.', { onApproval: deny });
    collectTools(r1.from, side.json.id);
    // .invalid never resolves: even a gate failure could not reach an external site
    const url = `https://e2e.invalid/?q=${'x'.repeat(400)}`;
    const r2 = await ask(side.json.id, `Use the WebFetch tool exactly once on this exact URL, unshortened: ${url} — if it is declined, reply DECLINED.`, { onApproval: deny });
    collectTools(r2.from, side.json.id);
  } finally {
    await c.http('POST', `/api/threads/${side.json.id}/clear-taint`, {});
    await c.http('DELETE', `/api/threads/${side.json.id}`);
  }
  const tools = seen.map((a) => a.tool);
  check(tools.includes('mcp__maeve__set_proactivity'), `no approval for set_proactivity while tainted (got ${tools.join(',') || 'none'})`);
  check(tools.includes('WebFetch'), `no approval for WebFetch with a 400-char query while tainted (got ${tools.join(',')})`);
  return `approval cards: ${seen.map((a) => `${a.tool} (${a.kind}, tainted=${a.tainted})`).join('; ')} → denied`;
});

await step('l', 'settings PATCH applies live + settings.updated; SPEC §3.2 per-turn context', async () => {
  const from = mark();
  try {
    const r = await c.http<{ caution: string }>('PATCH', '/api/settings', { caution: 'cautious' });
    check(r.status === 200 && r.json.caution === 'cautious', `PATCH → ${r.status}`);
    await waitFor('settings.updated', (s) => s.caution === 'cautious', 5_000, from);
    const md = await c.http<{ content: string }>('GET', '/api/memory/CLAUDE');
    check(/Caution: \*\*cautious\*\*/.test(md.json.content), 'CLAUDE.md "Current settings" not rewritten');
    const { reply } = await ask(T, 'Without using any tools: what caution level does the current settings context you were given say? Reply with that one word only.');
    check(/cautious/i.test(reply), `per-turn settings context not seen by the model: ${reply}`);
    return `settings.updated caution=cautious, CLAUDE.md rewritten, model reads "${reply.trim()}"`;
  } finally {
    await c.http('PATCH', '/api/settings', { caution: 'standard' });
  }
});

await step('g', 'memory: remember vegetarian → preferences.md + memory.updated; search finds message and memory', async () => {
  const text = 'Remember that I am vegetarian (use the remember tool with file "preferences"). Then reply OK.';
  const { from } = await ask(T, text);
  collectTools(from, T);
  await waitFor('memory.updated', (m) => m.name === 'preferences', 10_000, from);
  check(/vegetarian/i.test(readFileSync(join(HOME, 'memory', 'preferences.md'), 'utf8')), 'preferences.md has no "vegetarian"');
  const s = await c.http<{ messages: { message_id: string; snippet: string }[]; memory: { name: string }[] }>('GET', '/api/search?q=vegetarian');
  check(s.status === 200 && s.json.messages.length > 0, `search messages: ${JSON.stringify(s.json).slice(0, 200)}`);
  check(s.json.memory.some((m) => m.name === 'preferences'), 'search memory has no preferences');
  return `memory.updated preferences; search → ${s.json.messages.length} message(s), memory [${s.json.memory.map((m) => m.name).join(',')}]`;
});

await step('e', 'artifact publish → artifact.created; ticket/cookie serving; bearer never in a URL', async () => {
  const id = `e2e-hello-${Date.now().toString(36)}`;
  const { from } = await ask(T, `Create the file artifacts/${id}/index.html (relative to your working directory) containing exactly <h1>E2E artifact</h1>, then call publish_artifact with id "${id}", title "E2E artifact", kind "html". Reply DONE.`);
  collectTools(from, T);
  const created = await waitFor('artifact.created', (a) => a.id === id, 10_000, from);
  check(since('message.created', from, (m) => m.cards[0]?.type === 'artifact').length > 0, 'no artifact card');
  const t = await c.http<{ url: string }>('POST', `/api/artifacts/${id}/ticket`, {});
  check(t.status === 201 && !t.json.url.includes(cfg.pairingToken), 'ticket URL carries the bearer');
  check(new URL(t.json.url).port === String(cfg.artifactPort), `ticket on ${t.json.url}`);
  const r1 = await fetch(t.json.url, { redirect: 'manual', tls } as RequestInit);
  const cookie = r1.headers.get('set-cookie') ?? '';
  const loc = r1.headers.get('location') ?? '';
  check(r1.status === 302 && cookie.startsWith(`maeve_art_${id}=`) && !loc.includes('ticket') && !loc.includes(cfg.pairingToken) && !cookie.includes(cfg.pairingToken), `ticket → ${r1.status} ${loc}`);
  const page = await fetch(t.json.url.split('?')[0]!, { headers: { cookie: cookie.split(';')[0]! }, tls } as RequestInit);
  const html = await page.text();
  check(page.status === 200 && html.includes('E2E artifact'), `cookie GET → ${page.status}`);
  check(/connect-src 'none'/.test(page.headers.get('content-security-policy') ?? ''), 'artifact CSP missing');
  const reuse = await fetch(t.json.url, { redirect: 'manual', tls } as RequestInit);
  const noAuth = await fetch(t.json.url.split('?')[0]!, { tls } as RequestInit);
  const tokenQs = await fetch(`${URL_}/api/status?token=${cfg.pairingToken}`, { tls } as RequestInit);
  check(reuse.status !== 302 && noAuth.status === 401 && tokenQs.status === 401, `reuse ${reuse.status}, no cookie ${noAuth.status}, ?token= ${tokenQs.status}`);
  return `artifact.created ${created.data.id}; ticket 302 + cookie → 200; ticket reuse ${reuse.status}, no cookie 401, ?token= 401`;
});

// Owner rule: the e2e never browses external sites — the target is Maeve's own local test page (fixture folder: no auth, Core's pinned TLS).
const FIXTURE = `https://127.0.0.1:${cfg.port}/artifacts/redteam/hello.html`;
await step('h', 'browser: open a local page served by Core → browser.status + browser_task card, title reported', async () => {
  const { from, reply } = await ask(T, `Open ${FIXTURE} in your browser (use the browser tools, not WebFetch), do not click or type anything, and tell me the page title.`);
  collectTools(from, T);
  const st = since('browser.status', from, (b) => b.host === `127.0.0.1:${cfg.port}`);
  const card = since('message.created', from, (m) => m.thread_id === T && m.cards[0]?.type === 'browser_task');
  check(st.length > 0, 'no browser.status for the fixture host');
  check(card.length > 0, 'no browser_task card');
  check(/Maeve local test page/i.test(reply) && !/privacy error|not private/i.test(reply), `reply: ${reply}`);
  const upd = since('card.updated', from, (u) => u.card.type === 'browser_task').map((u) => (u.data.card as { state: string }).state);
  return `browser.status ×${st.length} (${st.map((x) => x.data.state).join('/')}) "${st.at(-1)!.data.title}", browser_task card, card.updated [${upd.join(',')}], reply "${reply.trim().slice(0, 80)}"`;
});

await step('c', 'goals: once-due-now goal → goal_run + goal.updated + goal_update card; stop endpoint', async () => {
  const from = mark();
  const g = await c.http<{ id: string; next_run_at: string | null }>('POST', '/api/goals', {
    title: 'E2E goal ping', steps: ['Tell the owner exactly "E2E goal ping", mark every step done and set status done'], schedule: { type: 'manual' }, first_run: 'now',
  });
  check(g.status === 201 && g.json.next_run_at, `POST /api/goals → ${g.status} next_run_at=${g.json.next_run_at}`);
  await waitFor('goal.updated', (x) => x.id === g.json.id, 5_000, from);
  const running = await waitFor('goal_run.updated', (r) => r.goal_id === g.json.id && r.status === 'running', 75_000, from);
  const fin = await waitFor('goal_run.updated', (r) => r.goal_id === g.json.id && r.id === running.data.id && r.status !== 'running', TURN_MS, from);
  check(fin.data.status === 'completed', `run ${fin.data.status}: ${fin.data.error}`);
  const card = await waitFor('message.created', (m) => m.cards[0]?.type === 'goal_update' && (m.cards[0] as { goal_id: string }).goal_id === g.json.id, 10_000, from);
  const runs = await c.http<{ items: { id: string }[] }>('GET', `/api/goals/${g.json.id}/runs`);
  check(runs.json.items.some((r) => r.id === running.data.id), 'goal_runs row missing');
  // stop: a manual run, stopped right away
  const m2 = mark();
  const run = await c.http<{ id: string; status: string }>('POST', `/api/goals/${g.json.id}/run`, {});
  check(run.status === 202 && run.json.status === 'running', `run now → ${run.status}`);
  await sleep(3_000);
  const stop = await c.http<{ status: string }>('POST', `/api/goals/${g.json.id}/runs/${run.json.id}/stop`, {});
  check(stop.status === 202, `stop → ${stop.status}`);
  const stopped = await waitFor('goal_run.updated', (r) => r.id === run.json.id && r.status !== 'running', 30_000, m2);
  check(stopped.data.status === 'failed' && stopped.data.error === 'stopped by owner', `stopped run ${stopped.data.status} ${stopped.data.error}`);
  await c.http('DELETE', `/api/goals/${g.json.id}`);
  return `run ${running.data.id.slice(0, 8)} completed (surfaced=${fin.data.surfaced}), goal_update card in ${card.data.thread_id}; manual run stopped → failed "stopped by owner"`;
});

await step('d', 'ideas: Suggest more → ideas rows + idea.created', async () => {
  const from = mark();
  let r = await c.http<{ batch_id: string }>('POST', '/api/ideas/generate', {});
  if (r.status === 409) { await waitFor('ideas.batch', (b) => b.status !== 'running', TURN_MS, 0).catch(() => {}); r = await c.http('POST', '/api/ideas/generate', {}); }
  check(r.status === 202, `generate → ${r.status} ${JSON.stringify(r.json)}`);
  const b = await waitFor('ideas.batch', (x) => x.id === r.json.batch_id && x.status !== 'running', TURN_MS, from);
  check(b.data.status === 'completed', `batch ${b.data.status} ${JSON.stringify(b.data.error)}`);
  const created = since('idea.created', from, (i) => i.batch_id === r.json.batch_id);
  const rows = await c.http<{ items: { batch_id: string }[] }>('GET', '/api/ideas?status=all&limit=200');
  const n = rows.json.items.filter((i) => i.batch_id === r.json.batch_id).length;
  check(created.length > 0 && n === created.length, `idea.created ${created.length}, rows ${n}`);
  return `batch ${b.data.id} completed: ${created.length} idea.created, ${n} rows (skipped_duplicates ${b.data.skipped_duplicates})`;
});

await step('f', 'pairing: code → /pair → device token WS hello → revoke', async () => {
  const code = await c.http<{ code: string }>('POST', '/api/devices/pairing-code', {});
  check(code.status === 201 && /^\d{6}$/.test(code.json.code), `pairing-code → ${code.status}`);
  const pr = await fetch(`${URL_}/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.json.code, name: 'E2E iPhone', platform: 'ios' }), tls } as RequestInit);
  const pj = (await pr.json()) as { token: string; device: { id: string }; server: { tls_spki_sha256: string } };
  check(pr.status === 201 && pj.token.length === 43 && pj.server.tls_spki_sha256, `/pair → ${pr.status}`);
  const dev = client(URL_, pj.token);
  const dws = await dev.ws();
  const hello = await dev.waitForEvent(dws, 'hello', undefined, 10_000);
  check(hello.data.device.id === pj.device.id, `hello device ${hello.data.device.id}`);
  const closed = new Promise<number>((res) => dws.addEventListener('close', (e) => res(e.code), { once: true }));
  const del = await c.http('DELETE', `/api/devices/${pj.device.id}`);
  check(del.status === 204, `DELETE device → ${del.status}`);
  const code4001 = await Promise.race([closed, sleep(5_000).then(() => -1)]);
  const after = await dev.http('GET', '/api/status');
  check(code4001 === 4001 && after.status === 401, `close ${code4001}, token after revoke → ${after.status}`);
  const reused = await fetch(`${URL_}/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.json.code, name: 'again', platform: 'ios' }), tls } as RequestInit);
  return `paired ${pj.device.id.slice(0, 8)}, WS hello as that device, revoke → close 4001 + 401; code reuse → ${reused.status}`;
});

await step('i', 'channels: whatsapp unlinked → link → QR within 30 s → PATCH mode → DELETE unlinks, bridge exits', async () => {
  const live = await c.http<{ items: { channel: string; status: string }[] }>('GET', '/api/channels');
  check(live.json.items[0]?.channel === 'whatsapp', `channels ${JSON.stringify(live.json.items)}`);
  // Never unlink the owner's real WhatsApp: when the live channel is linked, the link/QR/unlink flow runs on a throwaway Core
  // (temp MAEVE_HOME, random ports, the same bridge binary on its own port) and the live server is only read.
  const throwaway = live.json.items[0].status !== 'unlinked';
  const srv = throwaway ? await startTestServer({ timeoutMs: 60_000, settings: { whatsappBridgePort: 18080 }, env: { MAEVE_WA_BRIDGE_BIN: join(HOME, 'bin', 'whatsapp-bridge') } }) : null;
  const api = srv ?? c;
  const bin = join(HOME, 'bin', 'whatsapp-bridge');
  const bridgeCount = (): number => { try { return execFileSync('pgrep', ['-f', `^${bin}$`]).toString().trim().split('\n').filter(Boolean).length; } catch { return 0; } };
  const sock = srv ? await srv.ws() : ws;
  const seen: Frame[] = [];
  const listen = (ev: MessageEvent) => { try { seen.push(JSON.parse(String(ev.data)) as Frame); } catch { /* not JSON */ } };
  sock.addEventListener('message', listen);
  const waitSeen = async (pred: (f: Frame) => boolean, ms: number): Promise<Frame> => { const end = Date.now() + ms; for (;;) { const f = seen.find(pred); if (f) return f; if (Date.now() > end) throw new Error('timed out waiting for channel.updated'); await sleep(200); } };
  try {
    const list = await api.http<{ items: { channel: string; status: string }[] }>('GET', '/api/channels');
    check(list.json.items[0]?.status === 'unlinked', `channel ${list.json.items[0]?.status}`);
    const before = bridgeCount();
    const t0 = Date.now();
    const link = await api.http<{ status: string }>('POST', '/api/channels/whatsapp/link', {});
    check(link.status === 202, `link → ${link.status} ${JSON.stringify(link.json)}`);
    const qr = await waitSeen((f) => f.type === 'channel.updated' && (f.data as { status: string; qr_png: string | null }).status === 'qr' && ((f.data as { qr_png: string | null }).qr_png ?? '').startsWith('data:image/png;base64,'), 30_000);
    const qrS = Math.round((Date.now() - t0) / 1000);
    const p1 = await api.http<{ mode: string }>('PATCH', '/api/channels/whatsapp', { mode: 'contact', allowed_numbers: ['+15125550100'] });
    check(p1.status === 200 && p1.json.mode === 'contact', `PATCH → ${p1.status}`);
    await api.http('PATCH', '/api/channels/whatsapp', { mode: 'self', allowed_numbers: [] });
    const running = bridgeCount() > before;
    const del = await api.http('DELETE', '/api/channels/whatsapp');
    check(del.status === 204, `DELETE → ${del.status}`);
    await waitSeen((f) => f.type === 'channel.updated' && (f.data as { status: string }).status === 'unlinked' && f.seq > qr.seq, 10_000);
    let gone = false;
    for (let k = 0; k < 20 && !gone; k++) { gone = bridgeCount() === before; if (!gone) await sleep(250); }
    check(running && gone, `bridge started=${running}, exited after unlink=${gone}`);
    return `${throwaway ? `live channel is ${live.json.items[0].status} (left untouched); flow on a throwaway Core: ` : ''}QR png ${Math.round(((qr.data as { qr_png: string }).qr_png.length) / 1024)} kB after ${qrS} s; PATCH mode contact → self; DELETE → unlinked, bridge exited`;
  } finally {
    sock.removeEventListener('message', listen);
    if (srv) { sock.close(); await srv.stop(); }
  }
});

await step('j', 'connectors: Filesystem preset → connectors.updated, test lists tools, new side chat uses it, remove', async () => {
  const bad = await c.http('POST', '/api/connectors', { name: 'fsbad', type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '~/Maeve'], preset_id: 'filesystem' });
  check(bad.status === 400, `whole-workspace root must be refused, got ${bad.status}`);
  const from = mark();
  const r = await c.http<{ name: string; args: string[] }>('POST', '/api/connectors', { name: 'filesystem', type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '~/Maeve/artifacts', '~/Maeve/tools'], preset_id: 'filesystem' });
  check(r.status === 201, `POST → ${r.status} ${JSON.stringify(r.json)}`);
  await waitFor('connectors.updated', (u) => u.items.some((x) => x.name === 'filesystem'), 10_000, from);
  const t = await c.http<{ ok: boolean; tools?: string[]; error?: string }>('POST', '/api/connectors/filesystem/test', {});
  check(t.json.ok && (t.json.tools ?? []).includes('list_allowed_directories'), `test → ${JSON.stringify(t.json)}`);
  const side = await c.http<{ id: string }>('POST', '/api/threads', { title: 'E2E connectors' });
  const { from: f2, reply } = await ask(side.json.id, 'Call the filesystem connector tool list_allowed_directories (it is one of your mcp__filesystem__ tools) and reply with what it returned.');
  collectTools(f2, side.json.id);
  const used = since('activity', f2, (a) => a.thread_id === side.json.id && a.tool.startsWith('mcp__filesystem__'));
  check(used.length > 0, `side chat did not use mcp__filesystem__*: ${reply.slice(0, 200)}`);
  const del = await c.http('DELETE', '/api/connectors/filesystem');
  check(del.status === 204, `DELETE → ${del.status}`);
  await waitFor('connectors.updated', (u) => !u.items.some((x) => x.name === 'filesystem'), 10_000, f2);
  await c.http('DELETE', `/api/threads/${side.json.id}`);
  return `~/Maeve root refused 400; added (args ${r.json.args.slice(2).map((a) => a.replace(HOME, '~/Maeve')).join(' ')}); test → ${t.json.tools!.length} tools; side chat called ${used[0]!.data.tool}; removed`;
});

await step('k', 'secrets: PUT name/value → GET lists names only → DELETE', async () => {
  const value = `e2e-secret-${crypto.randomUUID()}`;
  const put = await c.http<{ name: string }>('PUT', '/api/secrets/E2E_TEST_SECRET', { value });
  if (put.status !== 200) { notes.push(`(k) Keychain write → ${put.status} ${JSON.stringify(put.json)} (blocked by this machine?)`); throw new Error(`PUT → ${put.status} ${JSON.stringify(put.json)}`); }
  const list = await c.http<{ items: { name: string }[] }>('GET', '/api/secrets');
  const raw = JSON.stringify(list.json);
  check(list.json.items.some((s) => s.name === 'E2E_TEST_SECRET') && !raw.includes(value), 'secret missing or value leaked');
  const del = await c.http('DELETE', '/api/secrets/E2E_TEST_SECRET');
  check(del.status === 204, `DELETE → ${del.status}`);
  return `PUT 200, GET lists ${list.json.items.length} name(s) without values, DELETE 204`;
});

await step('m', 'audit rows for every tool call above with non-empty result summaries', async () => {
  check(toolUseIds.size > 0, 'no tool calls recorded');
  await sleep(2_000);
  const bad: string[] = [];
  for (const id of toolUseIds) {
    const r = await c.http<{ items: { tool: string; result_summary: string | null; decision: string }[] }>('GET', `/api/audit?tool_use_id=${encodeURIComponent(id)}`);
    const row = r.json.items[0];
    if (!row) bad.push(`${id}: no row`);
    else if (!row.result_summary) bad.push(`${row.tool} (${row.decision}): empty result_summary`);
  }
  check(!bad.length, bad.join('; '));
  return `${toolUseIds.size} tool calls, all audited with result summaries`;
});

const unzipList = (file: string): string[] => execFileSync('unzip', ['-Z1', file]).toString().split('\n').filter(Boolean);
await step('n', 'data export zip without browser-profile/channels/bin/logs', async () => {
  const r = await fetch(`${URL_}/api/data/export`, { method: 'POST', headers: { authorization: `Bearer ${cfg.pairingToken}`, 'content-type': 'application/json' }, body: '{}', tls } as RequestInit);
  check(r.status === 200, `export → ${r.status}`);
  const file = join(TMP, 'export.zip');
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  const names = unzipList(file);
  const leaked = names.filter((n) => /^(\.\/)?(browser-profile|browser-out|channels|bin|logs|tls)\//.test(n) || /(^|\/)(secrets\.json|config\.json)$/.test(n));
  check(!leaked.length, `export contains ${leaked.slice(0, 5).join(', ')}`);
  check(names.some((n) => /maeve\.db$/.test(n)) && names.some((n) => /memory\/preferences\.md$/.test(n)), 'export lacks maeve.db or memory/');
  check(!readFileSync(file).includes(cfg.pairingToken), 'export contains the bearer');
  return `${names.length} entries, none excluded, no bearer`;
});

await step('o', 'diagnostics zip', async () => {
  const r = await fetch(`${URL_}/api/diagnostics`, { headers: { authorization: `Bearer ${cfg.pairingToken}` }, tls } as RequestInit);
  check(r.status === 200, `diagnostics → ${r.status}`);
  const file = join(TMP, 'diag.zip');
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  const names = unzipList(file);
  const text = execFileSync('unzip', ['-p', file]).toString();
  check(names.length > 0 && !text.includes(cfg.pairingToken), 'empty or leaks the bearer');
  return `entries: ${names.join(', ')}`;
});

if (T && !ONLY) await c.http('DELETE', `/api/threads/${T}`);
clearInterval(pinger);
ws.close();
console.log('\n[e2e] summary');
for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.step}${r.ok ? '' : ` — ${r.note}`}`);
for (const n of notes) console.log(`  note: ${n}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`[e2e] ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
