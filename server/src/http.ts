// http.ts — PROTOCOL §2 (/health, /pair, devices), §3 (every /api/* route: bearer header only, zod bodies, cursor paging, §1 errors; each
// mutation emits its WS event), §4 (static /artifacts + /attachments on the API origin with the bearer header, and on the separate artifact
// origin `artifactPort` with one-time tickets → per-artifact scoped cookies + CSP; red-team fixtures without auth), TLS from ~/Maeve/tls
// (plain HTTP on 127.0.0.1 only when the cert is missing), and the `0.0.0.0` ⇄ `127.0.0.1` bind rule of SPEC §4.17.
import { showSafari } from './tools/safari.ts';
import { RecordingStep, computerStatus, computerThreads, recordingCancel, recordingStart, recordingStep, revokeComputer, runHelper } from './tools/computer.ts';
import { iphoneTest } from './tools/iphone.ts';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, normalize, relative } from 'node:path';
import { randomBytes } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import type { Server } from 'bun';
import { Marked } from 'marked';
/** Markdown → HTML with any raw HTML in it shown as text. */
const mdSafe = new Marked({ renderer: { html: ({ text }) => Bun.escapeHTML(text) } });
import { z } from 'zod';
import { listSkills } from './agent.ts';
import { availableSkills, deleteSkill, importSkills, saveSkill } from './skills.ts';
import { ImportSkillsBody, PutSkillBody } from './contracts.ts';
import { historyCopy } from './audit.ts';
import { memoryFileInfo, regenerateClaudeMd } from './background/index.ts';
import { LOCAL_HOSTNAME, MAEVE_HOME, PROTOCOL_VERSION, SERVER_PATH, VERSION, nowIso, wsPath } from './config.ts';
import {
  ApprovalDecisionBody, ApprovalsQuery, ArtifactsQuery, AuditQuery, BrowserStopBody, BrowserTakeoverBody, CardActionBody, CreateConnectorBody, CreateGoalBody,
  CreateThreadBody, DataResetBody, DismissIdeaBody, DoIdeaBody, ExportQuery, FILE_ROOTS, FilesQuery, GoalsQuery, IdeasQuery, InputsQuery, MEMORY_FILES,
  MemoryImportBody, MemoryName, MessagesQuery, PagingQuery, PairBody, PatchArtifactBody, PatchChannelBody, PatchConnectorBody, PatchGoalBody, PatchMessageBody,
  PatchSecretBody, PatchThreadBody, PutMemoryBody, PutSecretBody, RestoreArtifactBody, RestoreMemoryBody, RulesQuery, SECRET_NAME, SearchQuery, SettingsPatch,
  SubmitInputBody, PutProviderBody, ThreadsQuery, UserMessageBody, MODELS, PushTokenBody, LiveTokenBody,
} from './contracts.ts';
import type { Ctx } from './ctx.ts';
import {
  activeRules, artifactToWire, auditToWire, countPending, getArtifact, getGoal, getMessage, getThread, goalRunToWire, goalToWire, ideaToWire, ideasBatchToWire,
  insertCardMessage, listThreads, messageToWire, pageMessages, pageRows, recomputeThreadPreview, revokeRule, ruleToWire, threadToWire, updateMessage, updateThread,
} from './db.ts';
import type { ArtifactRow, AuditDbRow, GoalRow, GoalRunRow, IdeaRow, IdeasBatchRow, Page } from './db.ts';
import { ApiError, apiError } from './errors.ts';
import type { Card, Device, ErrorCode, Health, MemoryFile, Status } from './protocol.ts';
import { bonjourActive } from './pairing.ts';
import { EMAIL_RE, PHONE_RE, redactText } from './redact.ts';
import { RESERVED_CONNECTOR_NAMES, keychain } from './tools/connectors.ts';
import { codexBin } from './engines/codex.ts';
import { PROVIDERS, PROVIDER_KEY, logins, checkProvider, forgetModels, listModels } from './providers.ts';
import { mediaTypeOf, snapshotArtifact } from './tools/maeve.ts';
import { remoteHosts } from './remote.ts';
import { createWs, macOnlyFields } from './ws.ts';
import { vaultRoutes } from './vault.ts';
import { meetingRoutes } from './meetings/index.ts';
import { awarenessRoutes } from './awareness/index.ts';
import { watchReplies } from './notifications.ts';
import { createPush } from './push.ts';
import type { WsData } from './ws.ts';

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });
export const errorResponse = (code: ErrorCode, message: string, details?: Record<string, unknown>): Response => {
  const e = new ApiError(code, message, details);
  return json(e.toJSON(), e.status);
};
const noContent = (): Response => new Response(null, { status: 204 });
const fromError = (e: unknown): Response => {
  if (e instanceof ApiError) {
    const retry = e.details?.retry_after_s;
    return json(e.toJSON(), e.status, retry ? { 'retry-after': String(retry) } : {});
  }
  console.error('[http]', e);
  return errorResponse('server_error', 'Internal error');
};

export interface HttpHandle { server: Server<WsData>; artifactServer: Server<undefined>; port: number; url: string; stop(): void }

/** PROTOCOL §2.2 — no auth, no owner data. */
export function health(ctx: Ctx): Health {
  return {
    ok: true, name: 'Maeve', protocol: PROTOCOL_VERSION, version: VERSION, server_id: ctx.config.serverId, host: LOCAL_HOSTNAME,
    pairing_open: ctx.pairing.pairingOpen(), tls_spki_sha256: ctx.config.tlsSpkiHash,
  };
}

/**
 * DATA §5 `bind: auto` = `0.0.0.0` while ≥ 1 non-revoked device is paired, else `127.0.0.1`. An open pairing code also binds `0.0.0.0`
 * (otherwise the first iPhone could never reach `POST /pair`).
 */
export function bindHost(ctx: Ctx): string {
  const b = ctx.config.settings.bind;
  if (b !== 'auto') return b;
  const paired = ctx.db.query<{ c: number }, []>('SELECT COUNT(*) c FROM devices WHERE revoked_at IS NULL').get()?.c ?? 0;
  return paired > 0 || ctx.pairing.pairingOpen() ? '0.0.0.0' : '127.0.0.1';
}

// ───────────────────────────── request helpers ─────────────────────────────
interface Call { req: Request; url: URL; p: Record<string, string>; device: Device; ip: string | null }
type Handler = (c: Call) => unknown;

const issuesOf = (e: z.ZodError): { message: string; field: string } => ({
  message: e.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
  field: String(e.issues[0]?.path[0] ?? 'body'),
});
async function body<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  const text = await req.text();
  let raw: unknown = {};
  if (text.trim()) { try { raw = JSON.parse(text); } catch { throw apiError('invalid_request', 'Body is not JSON', { field: 'body' }); } }
  const r = schema.safeParse(raw);
  if (!r.success) { const i = issuesOf(r.error); throw apiError('invalid_request', i.message, { field: i.field }); }
  return r.data;
}
function query<S extends z.ZodType>(url: URL, schema: S): z.infer<S> {
  const r = schema.safeParse(Object.fromEntries(url.searchParams));
  if (!r.success) { const i = issuesOf(r.error); throw apiError('invalid_request', i.message, { field: i.field }); }
  return r.data;
}
const must = <T>(v: T | null | undefined, what: string): T => { if (v == null) throw apiError('not_found', `No such ${what}`); return v; };
const isLoopback = (ip: string | null): boolean => !ip || ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
/** This Mac itself: a loopback peer that also asked for a loopback host and was not forwarded. A tunnel (cloudflared, ngrok, Tailscale Funnel)
 *  connects from 127.0.0.1 too, but carries the public host name and forwarding headers, so it does not count as local. */
export const isLocalRequest = (req: Request, ip: string | null): boolean => {
  if (!isLoopback(ip)) return false;
  if (['x-forwarded-for', 'x-forwarded-host', 'forwarded', 'x-real-ip', 'cf-connecting-ip'].some((h) => req.headers.has(h))) return false;
  const host = (req.headers.get('host') ?? '').replace(/:\d+$/, '').toLowerCase();
  return host === '' || host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
};
const bearerOf = (req: Request): string => /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1]?.trim() ?? '';
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const dirBytes = (dir: string): number => {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) if (e.name !== '.history') n += e.isDirectory() ? dirBytes(join(dir, e.name)) : statSync(join(dir, e.name)).size;
  return n;
};
/** `true` when `abs` (after resolving symlinks) is inside `root`. */
const inside = (root: string, abs: string): boolean => {
  try { const r = relative(realpathSync(root), realpathSync(abs)); return r === '' || (!r.startsWith('..') && !r.startsWith('/')); } catch { return false; }
};
/** Zips `cwd` to a Buffer with `zip` (macOS ships it); `excludes` are zip `-x` patterns. Through a file: zip cannot write a symlink to a pipe. */
async function zipDir(cwd: string, args: string[], excludes: string[] = []): Promise<Uint8Array<ArrayBuffer>> {
  const dir = mkdtempSync(join(tmpdir(), 'maeve-zip-')); // 0700
  try {
    const file = join(dir, 'out.zip');
    const proc = Bun.spawn(['zip', '-q', '-r', '-y', file, ...args, ...(excludes.length ? ['-x', ...excludes] : [])], { cwd, stdout: 'ignore', stderr: 'pipe' });
    const err = await new Response(proc.stderr).text();
    if ((await proc.exited) !== 0) throw apiError('server_error', `zip failed: ${err.slice(0, 200)}`);
    return new Uint8Array(await Bun.file(file).arrayBuffer());
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const download = (bytes: Uint8Array<ArrayBuffer> | Blob, name: string, type: string): Response =>
  new Response(bytes, { headers: { 'content-type': type, 'content-disposition': `attachment; filename="${name.replace(/"/g, '')}"` } });

// ───────────────────────────── §4 artifact origin: tickets → scoped cookies ─────────────────────────────
const TICKET_TTL_MS = 60_000;
const COOKIE_TTL_S = 86_400;
const ARTIFACT_CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";
const RENDER_CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'none'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";
interface Grant { artifactId: string; deviceId: string; expires: number }

export function startHttp(ctx: Ctx): HttpHandle {
  const cert = wsPath('tls', 'cert.pem');
  const key = wsPath('tls', 'key.pem');
  const tls = existsSync(cert) && existsSync(key) ? { cert: Bun.file(cert), key: Bun.file(key) } : undefined;
  if (!tls) console.warn('[http] tls/cert.pem missing — serving plain HTTP on 127.0.0.1 only (PROTOCOL §1 requires TLS; run install.sh)');
  const scheme = tls ? 'https' : 'http';
  const ws = createWs(ctx);
  watchReplies(ctx, ws.viewers); // SPEC §4.13 reply notifications
  const push = createPush(ctx, { readSecret: (n) => ctx.tools.connectors.secrets.read(n), clients: ws.clients }); // APNs
  const tickets = new Map<string, Grant>();
  const cookies = new Map<string, Grant>();
  const memoryBy = new Map<string, MemoryFile['updated_by']>();
  ctx.bus.subscribe((f) => {
    if (f.type === 'memory.updated') memoryBy.set((f.data as MemoryFile).name, (f.data as MemoryFile).updated_by);
    else if (f.type === 'device.removed') {
      const id = (f.data as { id: string }).id;
      for (const m of [tickets, cookies]) for (const [k, g] of m) if (g.deviceId === id) m.delete(k);
    }
  });
  const bg = (): Ctx['background'] => { if (!ctx.background) throw apiError('unavailable', 'Background services are starting'); return ctx.background; };
  const agentName = (): string => ctx.settings.get().agent_name;
  const threadWire = (id: string) => threadToWire(ctx.db, must(getThread(ctx.db, id), 'thread'), agentName());
  const emitThread = (id: string): void => { const t = getThread(ctx.db, id); if (t) ctx.bus.emit('thread.updated', threadToWire(ctx.db, t, agentName())); };
  const emitConnectors = async (): Promise<void> => void ctx.bus.emit('connectors.updated', { items: await ctx.sessions.connectors() });
  const emitSecrets = (): void => void ctx.bus.emit('secrets.updated', { items: ctx.tools.connectors.secrets.list() });

  // ───────────── router ─────────────
  const routes: { method: string; re: RegExp; keys: string[]; h: Handler }[] = [];
  const on = (method: string, path: string, h: Handler): void => {
    const keys: string[] = [];
    routes.push({ method, keys, h, re: new RegExp(`^${path.replace(/:(\w+)/g, (_, k: string) => { keys.push(k); return '([^/]+)'; })}$`) });
  };

  // §2 devices and pairing
  // Only the Mac adds devices, and a phone can remove only itself: otherwise a paired (or about to be removed) device could
  // mint itself a second token under another name, or lock the owner's other devices out.
  const macOnly = (c: { device: { id: string } }, what: string): void => { if (c.device.id !== 'mac') throw apiError('forbidden', `${what} on the Mac`); };
  on('POST', '/api/devices/pairing-code', (c) => { macOnly(c, 'Generate a pairing code'); const r = ctx.pairing.createCode(); rebind(); return json(r, 201); });
  on('GET', '/api/devices', (c) => ({ items: ctx.pairing.listDevices(c.device.id) }));
  on('DELETE', '/api/devices/:id', (c) => { if (c.p.id !== c.device.id) macOnly(c, 'Remove other devices'); ctx.pairing.revoke(c.p.id!); rebind(); return noContent(); });
  on('POST', '/api/devices/push-token', async (c) => { const b = await body(c.req, PushTokenBody); push.register(c.device.id, b.token, b.environment); return { push: push.status() }; });
  on('POST', '/api/devices/live-token', async (c) => { const b = await body(c.req, LiveTokenBody); push.registerLive(c.device.id, b.token, b.environment, b.focus_only); return { ok: true }; });
  on('POST', '/api/notifications/test', () => push.test());

  // §3.1 status
  on('GET', '/api/status', async () => {
    const info = ctx.sessions.info();
    const pending = countPending(ctx.db);
    let browser = { state: 'idle' as Status['browser']['state'], url: null as string | null, host: null as string | null, title: null as string | null, owner_driving: false, driving_thread_id: null as string | null };
    try { const b = ctx.browser.status(); browser = { state: b.state, url: b.url, host: b.host, title: b.title, owner_driving: b.owner_driving, driving_thread_id: b.thread_id }; } catch { /* browser not wired */ }
    const sched = ctx.background?.status() ?? { scheduler: { goals_active: 0, next_goal_run_at: null, runs_in_flight: 0 }, ideas: { running: false, last_batch_at: null, last_batch_id: null } };
    let playwright = false;
    try { playwright = ctx.tools.playwright.info().running; } catch { /* not wired */ }
    const status: Status = {
      ok: true, version: VERSION, protocol: PROTOCOL_VERSION, server_id: ctx.config.serverId, started_at: ctx.startedAt,
      uptime_s: Math.floor((Date.now() - Date.parse(ctx.startedAt)) / 1000),
      claude_code_version: info.claude_code_version, model: info.model, api_key_source: info.api_key_source, account: info.account,
      threads: info.threads, pending_approvals: pending.approvals, pending_inputs: pending.inputs, mascot: info.mascot, browser,
      scheduler: sched.scheduler, ideas: sched.ideas, channels: { whatsapp: ctx.channels.whatsapp.status().status }, rate_limit: info.rate_limit,
      sandbox: { available: info.sandbox_available },
      checks: {
        claude_login: info.account.email !== null || info.account.subscription_type !== null || (info.claude_code_version !== null && info.api_key_source === 'none'),
        workspace: existsSync(wsPath('CLAUDE.md')), browser_profile: existsSync(wsPath('browser-profile')), bonjour: bonjourActive(),
        playwright, whatsapp_bridge: existsSync(wsPath('bin', 'whatsapp-bridge')), sandbox: info.sandbox_available,
      },
      push: push.status(),
      remote_hosts: await remoteHosts(),
    };
    return status;
  });

  // §3.2 threads
  on('GET', '/api/threads', (c) => {
    const q = query(c.url, ThreadsQuery);
    return { items: listThreads(ctx.db, { archived: q.archived, includeHidden: q.include_hidden === '1' }).map((t) => threadToWire(ctx.db, t, agentName())) };
  });
  on('POST', '/api/threads', async (c) => json(await ctx.sessions.createSideChat(await body(c.req, CreateThreadBody)), 201));
  on('GET', '/api/threads/:id', (c) => threadWire(c.p.id!));
  on('PATCH', '/api/threads/:id', async (c) => {
    const b = await body(c.req, PatchThreadBody);
    must(getThread(ctx.db, c.p.id!), 'thread');
    updateThread(ctx.db, c.p.id!, {
      ...(b.title !== undefined ? { title: b.title, title_auto: 0 } : {}),
      ...(b.pinned !== undefined ? { pinned: b.pinned ? 1 : 0 } : {}),
      ...(b.archived !== undefined ? { archived: b.archived ? 1 : 0 } : {}),
    });
    const t = threadWire(c.p.id!);
    ctx.bus.emit('thread.updated', t);
    return t;
  });
  on('DELETE', '/api/threads/:id', async (c) => { await ctx.sessions.deleteThread(c.p.id!); return noContent(); });
  on('GET', '/api/threads/:id/messages', (c) => {
    must(getThread(ctx.db, c.p.id!), 'thread');
    const q = query(c.url, MessagesQuery);
    return pageMessages(ctx.db, c.p.id!, q);
  });
  on('POST', '/api/threads/:id/messages', async (c) => {
    const raw = await body(c.req, z.record(z.string(), z.unknown()));
    const r = UserMessageBody.safeParse({ ...raw, thread_id: c.p.id });
    if (!r.success) { const i = issuesOf(r.error); throw apiError('invalid_request', i.message, { field: i.field }); }
    const d = r.data;
    const { message_id } = await ctx.sessions.send(c.p.id!, { text: d.text, attachments: d.attachments, reply_to_message_id: d.reply_to_message_id ?? null, client_id: d.client_id ?? null, intent: d.intent ?? null, ...macOnlyFields(c.device.id, d) });
    return json(messageToWire(ctx.db, must(getMessage(ctx.db, message_id), 'message')), 201);
  });
  on('POST', '/api/threads/:id/stop', async (c) => {
    const t = must(getThread(ctx.db, c.p.id!), 'thread');
    if (t.kind === 'goal' && t.goal_id) {
      const g = getGoal(ctx.db, t.goal_id);
      if (g?.running_run_id) { await bg().stopRun(g.id, g.running_run_id); return json({ cancelled_pending: 0, dropped_queued: 0, still_queued: 0 }, 202); }
    }
    // `{"cancel_queued": false}`: "Send now" on a queued message — this reply stops, the queue goes on
    let keepQueue = false;
    try { keepQueue = JSON.parse((await c.req.text()) || '{}')?.cancel_queued === false; } catch { /* no body: stop everything */ }
    return json(await ctx.sessions.stop(c.p.id!, !keepQueue), 202);
  });
  on('POST', '/api/threads/:id/clear-taint', (c) => {
    must(getThread(ctx.db, c.p.id!), 'thread');
    updateThread(ctx.db, c.p.id!, { tainted: 0 });
    const t = threadWire(c.p.id!);
    ctx.bus.emit('thread.updated', t);
    return t;
  });

  // §3.3 messages
  on('GET', '/api/messages/:id', (c) => messageToWire(ctx.db, must(getMessage(ctx.db, c.p.id!), 'message')));
  on('PATCH', '/api/messages/:id', async (c) => {
    const b = await body(c.req, PatchMessageBody);
    const m = must(getMessage(ctx.db, c.p.id!), 'message');
    if (m.role !== 'maeve') throw apiError('invalid_request', 'Only Maeve messages take reactions', { field: 'reaction' });
    const wire = messageToWire(ctx.db, updateMessage(ctx.db, m.id, { reaction: b.reaction })!);
    ctx.bus.emit('message.updated', wire);
    return wire;
  });
  on('POST', '/api/messages/:id/card-action', async (c) => cardAction(c.p.id!, (await body(c.req, CardActionBody)).id));
  on('DELETE', '/api/messages/:id', (c) => {
    const m = must(getMessage(ctx.db, c.p.id!), 'message');
    if (m.status === 'streaming') throw apiError('conflict', 'This message is still streaming');
    const card = (JSON.parse(m.cards) as Card[])[0];
    if ((card?.type === 'approval' || card?.type === 'checkout') && ctx.approvals.get(card.approval.id)?.status === 'pending') throw apiError('conflict', 'Decide the approval first');
    if (card?.type === 'needs_input' && ctx.db.query<{ status: string }, [string]>('SELECT status FROM inputs WHERE id = ?').get(card.input.id)?.status === 'pending') throw apiError('conflict', 'Answer or cancel the request first');
    rmSync(wsPath('attachments', m.id), { recursive: true, force: true });
    ctx.db.query('DELETE FROM messages WHERE id = ?').run(m.id);
    recomputeThreadPreview(ctx.db, m.thread_id);
    emitThread(m.thread_id);
    ctx.bus.emit('message.deleted', { thread_id: m.thread_id, id: m.id });
    return noContent();
  });

  // §3.4 approvals
  on('GET', '/api/approvals', (c) => ctx.approvals.list(query(c.url, ApprovalsQuery)));
  on('GET', '/api/approvals/:id', (c) => must(ctx.approvals.get(c.p.id!), 'approval'));
  on('POST', '/api/approvals/:id/decision', async (c) => ctx.approvals.decide(c.p.id!, await body(c.req, ApprovalDecisionBody), { id: c.device.id, name: c.device.name }));
  on('POST', '/api/approvals/:id/undo', async (c) => {
    const u = ctx.approvals.undo(c.p.id!);
    return json(await ctx.sessions.send(u.thread_id, { text: u.text, via: 'undo', intent: { type: 'undo' } }), 202);
  });

  // §3.5 rules
  on('GET', '/api/rules', (c) => {
    const q = query(c.url, RulesQuery);
    return { items: activeRules(ctx.db).filter((r) => !q.goal_id || r.goal_id === q.goal_id).map(ruleToWire) };
  });
  on('DELETE', '/api/rules/:id', (c) => {
    if (!revokeRule(ctx.db, c.p.id!)) throw apiError('not_found', 'No such rule');
    ctx.bus.emit('rule.deleted', { id: c.p.id! });
    return noContent();
  });
  on('DELETE', '/api/rules', () => {
    for (const r of activeRules(ctx.db)) if (revokeRule(ctx.db, r.id)) ctx.bus.emit('rule.deleted', { id: r.id });
    return noContent();
  });

  // §3.6 audit
  on('GET', '/api/audit', (c) => {
    const q = query(c.url, AuditQuery);
    const where: string[] = [];
    const params: string[] = [];
    for (const k of ['thread_id', 'goal_id', 'tool', 'decision', 'tool_use_id', 'approval_id'] as const) if (q[k]) { where.push(`${k} = ?`); params.push(q[k]!); }
    const page = pageRows<AuditDbRow & { created_at: string }>(ctx.db, { table: 'audit', col: 'ts', where, params, limit: q.limit, before: q.before });
    return { ...page, items: page.items.map(auditToWire) };
  });

  // §3.7 goals
  on('GET', '/api/goals', (c) => {
    const q = query(c.url, GoalsQuery);
    const where: string[] = [];
    if (!q.status) where.push("status <> 'archived'");
    else if (q.status !== 'all') where.push(`status = '${q.status}'`);
    if (q.kind !== 'all') where.push(`kind = '${q.kind}'`);
    const rows = ctx.db.query<GoalRow, []>(
      `SELECT * FROM goals${where.length ? ` WHERE ${where.join(' AND ')}` : ''}
        ORDER BY CASE status WHEN 'needs_you' THEN 0 WHEN 'active' THEN 1 WHEN 'paused' THEN 2 WHEN 'done' THEN 3 ELSE 4 END, position, created_at`,
    ).all();
    return { items: rows.map(goalToWire) };
  });
  on('POST', '/api/goals', async (c) => json(await bg().createGoal(await body(c.req, CreateGoalBody), { created_by: 'owner' }), 201));
  on('GET', '/api/goals/:id', (c) => goalToWire(must(getGoal(ctx.db, c.p.id!), 'goal')));
  on('PATCH', '/api/goals/:id', async (c) => bg().patchGoal(c.p.id!, await body(c.req, PatchGoalBody)));
  on('DELETE', '/api/goals/:id', (c) => { must(getGoal(ctx.db, c.p.id!), 'goal'); bg().archiveGoal(c.p.id!); return noContent(); });
  on('POST', '/api/goals/:id/run', async (c) => json(await bg().runGoal(c.p.id!, 'manual'), 202));
  on('POST', '/api/goals/:id/runs/:run_id/stop', async (c) => json(await bg().stopRun(c.p.id!, c.p.run_id!), 202));
  on('GET', '/api/goals/:id/runs', (c) => {
    must(getGoal(ctx.db, c.p.id!), 'goal');
    const q = query(c.url, PagingQuery);
    const page = pageRows<GoalRunRow & { created_at: string }>(ctx.db, { table: 'goal_runs', col: 'started_at', where: ['goal_id = ?'], params: [c.p.id!], limit: q.limit, before: q.before });
    return { ...page, items: page.items.map(goalRunToWire) };
  });

  // §3.8 ideas
  const ideaRow = (id: string): IdeaRow => must(ctx.db.query<IdeaRow, [string]>('SELECT * FROM ideas WHERE id = ?').get(id), 'idea');
  on('GET', '/api/ideas', (c) => {
    const q = query(c.url, IdeasQuery);
    const page = pageRows<IdeaRow>(ctx.db, { table: 'ideas', where: q.status === 'all' ? [] : ['status = ?'], params: q.status === 'all' ? [] : [q.status], limit: q.limit, before: q.before });
    return { ...page, items: page.items.map(ideaToWire) };
  });
  on('POST', '/api/ideas/generate', async () => json({ batch_id: await bg().generateIdeas('manual') }, 202));
  on('GET', '/api/ideas/batches/:id', (c) => ideasBatchToWire(must(ctx.db.query<IdeasBatchRow, [string]>('SELECT * FROM ideas_batches WHERE id = ?').get(c.p.id!), 'batch')));
  on('POST', '/api/ideas/:id/do', async (c) => {
    const b = await body(c.req, DoIdeaBody);
    const idea = ideaRow(c.p.id!);
    must(getThread(ctx.db, b.thread_id), 'thread');
    const card = insertCardMessage(ctx.db, b.thread_id, { type: 'idea_reply', idea_id: idea.id, title: idea.title, why_now: idea.why_now });
    ctx.bus.emit('message.created', messageToWire(ctx.db, card));
    const { message_id } = await ctx.sessions.send(b.thread_id, { text: b.prompt ?? idea.prompt, via: 'idea', intent: { type: 'do_idea', card_id: idea.id } });
    ctx.db.query("UPDATE ideas SET status = 'done', acted_at = ? WHERE id = ?").run(nowIso(), idea.id);
    const wire = ideaToWire(ideaRow(idea.id));
    ctx.bus.emit('idea.updated', wire);
    return { idea: wire, message_id };
  });
  on('POST', '/api/ideas/:id/dismiss', async (c) => {
    const b = await body(c.req, DismissIdeaBody);
    ideaRow(c.p.id!);
    const resurface = b.reason === 'later' ? new Date(Date.now() + 7 * 86_400_000).toISOString() : null;
    ctx.db.query("UPDATE ideas SET status = 'dismissed', dismiss_reason = ?, resurface_at = ?, acted_at = ? WHERE id = ?").run(b.reason ?? null, resurface, nowIso(), c.p.id!);
    const wire = ideaToWire(ideaRow(c.p.id!));
    ctx.bus.emit('idea.updated', wire);
    return wire;
  });

  // §3.9 artifacts
  const artifactRow = (id: string): ArtifactRow => { const a = getArtifact(ctx.db, id); if (!a || a.deleted_at) throw apiError('not_found', 'No such artifact'); return a; };
  const emitArtifact = (id: string, type: 'artifact.updated'): void => {
    const a = getArtifact(ctx.db, id)!;
    const wire = artifactToWire(a);
    ctx.bus.emit(type, wire);
    if (a.message_id && a.thread_id && getMessage(ctx.db, a.message_id)) ctx.bus.emit('card.updated', { thread_id: a.thread_id, message_id: a.message_id, card: { type: 'artifact', artifact: wire } });
  };
  on('GET', '/api/artifacts', (c) => {
    const q = query(c.url, ArtifactsQuery);
    const where = ['deleted_at IS NULL'];
    const params: string[] = [];
    if (q.pinned) where.push('pinned = 1');
    if (q.q) { where.push("(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')"); const like = `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`; params.push(like, like); }
    const page: Page<ArtifactRow> = pageRows<ArtifactRow>(ctx.db, { table: 'artifacts', where, params, limit: q.limit, before: q.before });
    return { ...page, items: page.items.map(artifactToWire).sort((a, b) => Number(b.pinned) - Number(a.pinned)) };
  });
  on('GET', '/api/artifacts/:id', (c) => artifactToWire(artifactRow(c.p.id!)));
  on('PATCH', '/api/artifacts/:id', async (c) => {
    const b = await body(c.req, PatchArtifactBody);
    artifactRow(c.p.id!);
    if (b.title !== undefined) ctx.db.query('UPDATE artifacts SET title = ?, updated_at = ? WHERE id = ?').run(b.title, nowIso(), c.p.id!);
    if (b.pinned !== undefined) ctx.db.query('UPDATE artifacts SET pinned = ?, updated_at = ? WHERE id = ?').run(b.pinned ? 1 : 0, nowIso(), c.p.id!);
    emitArtifact(c.p.id!, 'artifact.updated');
    return artifactToWire(getArtifact(ctx.db, c.p.id!)!);
  });
  on('DELETE', '/api/artifacts/:id', (c) => {
    const a = artifactRow(c.p.id!);
    ctx.db.query('UPDATE artifacts SET deleted_at = ?, updated_at = ? WHERE id = ?').run(nowIso(), nowIso(), a.id);
    rmSync(wsPath('artifacts', a.id), { recursive: true, force: true });
    for (const m of [tickets, cookies]) for (const [k, g] of m) if (g.artifactId === a.id) m.delete(k);
    ctx.bus.emit('artifact.deleted', { id: a.id });
    const live = getArtifact(ctx.db, a.id)!;
    if (live.message_id && live.thread_id && getMessage(ctx.db, live.message_id)) ctx.bus.emit('card.updated', { thread_id: live.thread_id, message_id: live.message_id, card: { type: 'artifact', artifact: artifactToWire(live) } });
    return noContent();
  });
  on('GET', '/api/artifacts/:id/history', (c) => {
    const a = artifactRow(c.p.id!);
    const hist = wsPath('artifacts', a.id, '.history');
    const items = existsSync(hist)
      ? readdirSync(hist).sort().reverse().slice(0, 10).map((d) => ({ ts: d.replace(/T(\d\d)-(\d\d)-(\d\d)/, 'T$1:$2:$3'), bytes: dirBytes(join(hist, d)) }))
      : [];
    return { items };
  });
  on('POST', '/api/artifacts/:id/restore', async (c) => {
    const { ts } = await body(c.req, RestoreArtifactBody);
    const a = artifactRow(c.p.id!);
    const dir = wsPath('artifacts', a.id);
    const src = join(dir, '.history', ts.replace(/:/g, '-'));
    if (!existsSync(src)) throw apiError('not_found', 'No such version', { field: 'ts' });
    snapshotArtifact(dir); // current → history first (DATA §8)
    for (const e of readdirSync(dir)) if (e !== '.history') rmSync(join(dir, e), { recursive: true, force: true });
    for (const e of readdirSync(src)) cpSync(join(src, e), join(dir, e), { recursive: true });
    const entry = join(dir, a.entry);
    ctx.db.query('UPDATE artifacts SET bytes = ?, entry_bytes = ?, thumbnail = ?, updated_at = ? WHERE id = ?')
      .run(dirBytes(dir), existsSync(entry) ? statSync(entry).size : 0, existsSync(join(dir, 'thumbnail.png')) ? 1 : 0, nowIso(), a.id);
    emitArtifact(a.id, 'artifact.updated');
    return artifactToWire(getArtifact(ctx.db, a.id)!);
  });
  on('POST', '/api/artifacts/:id/ticket', (c) => {
    const a = artifactRow(c.p.id!);
    const t = randomBytes(24).toString('base64url');
    const expires = Date.now() + TICKET_TTL_MS;
    tickets.set(t, { artifactId: a.id, deviceId: c.device.id, expires });
    const host = c.url.hostname.includes(':') ? `[${c.url.hostname}]` : c.url.hostname;
    return json({ url: `${scheme}://${host}:${artifactServer.port}/artifacts/${a.id}/?ticket=${t}`, expires_at: new Date(expires).toISOString() }, 201);
  });
  on('GET', '/api/artifacts/:id/export', async (c) => {
    const { format } = query(c.url, ExportQuery);
    const a = artifactRow(c.p.id!);
    const dir = wsPath('artifacts', a.id);
    if (format === 'entry') {
      const f = join(dir, a.entry);
      if (!existsSync(f) || !inside(dir, f)) throw apiError('not_found', 'The entry file is missing');
      return download(Bun.file(f), basename(a.entry), a.entry_media_type);
    }
    return download(await zipDir(dir, ['.'], ['.history/*']), `${a.id}.zip`, 'application/zip');
  });

  // §3.10 memory
  const memPathOf = (name: string): string => (name === 'CLAUDE' ? wsPath('CLAUDE.md') : wsPath('memory', `${name}.md`));
  const memName = (name: string): MemoryFile['name'] => { const r = MemoryName.safeParse(name); if (!r.success) throw apiError('not_found', 'No such memory file'); return r.data; };
  const memInfo = (name: MemoryFile['name']): MemoryFile => memoryFileInfo(name, memoryBy.get(name) ?? 'server');
  const readonlyRanges = (content: string): { start_line: number; end_line: number; label: string }[] => {
    const lines = content.split('\n');
    const out: { start_line: number; end_line: number; label: string }[] = [];
    for (const [tag, label] of [['memory-index', 'Memory index (maintained by Maeve Core)'], ['settings', 'Current settings (maintained by Maeve Core)']] as const) {
      const s = lines.findIndex((l) => l.includes(`<!-- maeve:${tag}:start -->`));
      const e = lines.findIndex((l) => l.includes(`<!-- maeve:${tag}:end -->`));
      if (s >= 0 && e > s) out.push({ start_line: s + 1, end_line: e + 1, label });
    }
    return out;
  };
  const memContent = (name: MemoryFile['name']) => {
    const info = memInfo(name);
    const content = existsSync(memPathOf(name)) ? readFileSync(memPathOf(name), 'utf8') : '';
    return { name, path: info.path, content, bytes: info.bytes, updated_at: info.updated_at, updated_by: info.updated_by, readonly_ranges: name === 'CLAUDE' ? readonlyRanges(content) : [] };
  };
  const memSaved = (name: MemoryFile['name'], by: MemoryFile['updated_by']): MemoryFile => {
    if (name === 'CLAUDE') regenerateClaudeMd(ctx);
    memoryBy.set(name, by);
    const info = memInfo(name);
    ctx.bus.emit('memory.updated', info);
    return info;
  };
  on('GET', '/api/memory', () => ({ items: (['CLAUDE', ...MEMORY_FILES] as const).map(memInfo) }));
  on('POST', '/api/memory/import', async (c) => {
    const b = await body(c.req, MemoryImportBody);
    let text = b.text ?? '';
    if (b.file) {
      const bytes = Buffer.from(b.file.data, 'base64');
      if (bytes.length > 2 * 1024 * 1024) throw apiError('invalid_request', 'Imports are limited to 2 MB', { field: 'file' });
      text = [text, bytes.toString('utf8')].filter(Boolean).join('\n\n');
    }
    return json({ batch_id: await bg().importMemory(text, b.file?.name ?? null) }, 202);
  });
  on('GET', '/api/memory/:name', (c) => memContent(memName(c.p.name!)));
  on('PUT', '/api/memory/:name', async (c) => {
    const name = memName(c.p.name!);
    const { content } = await body(c.req, PutMemoryBody);
    historyCopy(memPathOf(name));
    writeFileSync(memPathOf(name), content);
    return memSaved(name, 'owner');
  });
  const historyDir = wsPath('memory', '.history');
  on('GET', '/api/memory/:name/history', (c) => {
    const name = memName(c.p.name!);
    const files = existsSync(historyDir) ? readdirSync(historyDir).filter((f) => f.startsWith(`${name}.`) && f.endsWith('.md')).sort().reverse() : [];
    return { items: files.map((id) => ({ id, ts: id.slice(name.length + 1, -3).replace(/T(\d\d)-(\d\d)-(\d\d)/, 'T$1:$2:$3'), bytes: statSync(join(historyDir, id)).size })) };
  });
  on('POST', '/api/memory/:name/restore', async (c) => {
    const name = memName(c.p.name!);
    const { id } = await body(c.req, RestoreMemoryBody);
    if (!id.startsWith(`${name}.`) || id.includes('/') || !existsSync(join(historyDir, id))) throw apiError('not_found', 'No such version', { field: 'id' });
    historyCopy(memPathOf(name));
    copyFileSync(join(historyDir, id), memPathOf(name));
    return memSaved(name, 'owner');
  });

  // §3.11 settings
  on('GET', '/api/settings', () => ctx.settings.get());
  // What powers the agent (providers.ts). The key goes to the Keychain and is never returned.
  const providerState = () => { const s = ctx.settings.get(); return { items: PROVIDERS, provider: s.provider, base_url: s.provider_base_url, has_key: keychain.get(PROVIDER_KEY) !== null, logins: logins() }; };
  on('GET', '/api/provider', providerState);
  on('PUT', '/api/provider', async (c) => {
    const b = await body(c.req, PutProviderBody);
    const prev = ctx.settings.get();
    const url = b.provider === 'custom' ? (b.base_url ?? prev.provider_base_url) : null;
    // the stored key was given for the service it was typed for: pointing Maeve somewhere else needs the key again, or it would be sent there
    const moved = prev.provider !== b.provider || prev.provider_base_url !== url;
    checkProvider(b.provider, url, b.key !== undefined || (!moved && keychain.get(PROVIDER_KEY) !== null));
    if (b.key !== undefined) await keychain.set(PROVIDER_KEY, b.key);
    const changed = prev.provider !== b.provider || prev.provider_base_url !== url;
    // another provider's model ids mean nothing here: back to its default
    if (changed) ctx.db.query('DELETE FROM sessions').run();   // another engine cannot resume these: every thread starts a fresh session (messages and memory stay)
    ctx.settings.patch({ provider: b.provider, provider_base_url: url, ...(changed ? { model: null, background_model: null } : {}) });
    forgetModels();
    ctx.sessions.restartLive();
    return providerState();
  });
  // Opens the ChatGPT sign-in page in the owner's browser; the app polls GET /api/provider until `codex.logged_in`.
  on('POST', '/api/provider/login', () => {
    const bin = codexBin();
    if (!bin) throw apiError('invalid_request', 'Install Codex first: npm install -g @openai/codex');
    Bun.spawn([bin, 'login'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).unref();
    return noContent();
  });
  on('GET', '/api/models', async () => {
    const s = ctx.settings.get();
    if (s.provider !== 'claude') return { items: await listModels(s, keychain.get(PROVIDER_KEY)) };
    // the account's own list, so new models show up without an update; the built-in rows keep their wording
    const live = await ctx.sessions.supportedModels();
    const extra = (live ?? []).filter((m) => m.value !== 'default' && !MODELS.some((k) => k.id === m.value)).map((m) => ({ id: m.value, label: m.displayName, description: m.description, default: false }));
    return { items: [...MODELS, ...extra] };
  });
  on('PATCH', '/api/settings', async (c) => ctx.settings.patch(await body(c.req, SettingsPatch)));

  // §3.12 connectors
  const connector = async (name: string) => must((await ctx.sessions.connectors()).find((x) => x.name === name), 'connector');
  on('GET', '/api/connectors', async () => ({ items: await ctx.sessions.connectors() }));
  on('POST', '/api/connectors', async (c) => {
    const b = await body(c.req, CreateConnectorBody);
    if ((RESERVED_CONNECTOR_NAMES as readonly string[]).includes(b.name) || (await ctx.sessions.connectors()).some((x) => x.name === b.name)) throw apiError('conflict', `A connector named "${b.name}" already exists`, { field: 'name' });
    const created = await ctx.tools.connectors.create(b);
    await emitConnectors();
    emitSecrets();
    return json((await ctx.sessions.connectors()).find((x) => x.name === created.name) ?? created, 201);
  });
  on('PATCH', '/api/connectors/:name', async (c) => {
    const name = c.p.name!;
    const b = await body(c.req, PatchConnectorBody);
    if (ctx.tools.connectors.get(name)) {
      await ctx.tools.connectors.patch(name, b);
      if (b.secrets && Object.keys(b.secrets).length) emitSecrets();
    } else {
      await connector(name);
      const extra = Object.keys(b).filter((k) => k !== 'enabled');
      if (extra.length) throw apiError('invalid_request', 'Built-in and claude.ai connectors accept `enabled` only', { field: extra[0] });
      if (b.enabled !== undefined) {
        const disabled = ctx.settings.get().connectors_disabled.filter((n) => n !== name);
        ctx.settings.patch({ connectors_disabled: b.enabled ? disabled : [...disabled, name] }); // live toggle via onSettingsChanged
      }
    }
    await emitConnectors();
    return connector(name);
  });
  on('DELETE', '/api/connectors/:name', async (c) => {
    if (!ctx.tools.connectors.get(c.p.name!)) { await connector(c.p.name!); throw apiError('forbidden', 'Only connectors you or Maeve added can be removed'); }
    ctx.tools.connectors.remove(c.p.name!);
    await emitConnectors();
    emitSecrets();
    return noContent();
  });
  on('POST', '/api/connectors/:name/test', async (c) => ctx.sessions.testConnector(c.p.name!));
  on('POST', '/api/connectors/:name/reconnect', async (c) => json({ auth_url: await ctx.sessions.reconnectConnector(c.p.name!) }, 202));

  // §3.13 browser
  const browser = <T>(fn: () => T): T => { try { return fn(); } catch (e) { if (e instanceof ApiError) throw e; throw apiError('unavailable', `Browser not ready: ${e instanceof Error ? e.message : e}`); } };
  on('GET', '/api/browser', () => browser(() => ctx.browser.status()));
  on('POST', '/api/browser/open', async () => {
    if (ctx.settings.get().web_browser === 'safari') { await showSafari().catch(() => {}); return browser(() => ctx.browser.status()); }   // SPEC §4.7b
    await ctx.browser.ensureRunning().catch((e: unknown) => { throw apiError('unavailable', `Browser not ready: ${e instanceof Error ? e.message : e}`); });
    Bun.spawn(['osascript', '-e', 'tell application id "com.google.chrome.for.testing" to activate'], { stdout: 'ignore', stderr: 'ignore' });
    return browser(() => ctx.browser.status());
  });
  on('POST', '/api/browser/takeover', async (c) => { const { driving } = await body(c.req, BrowserTakeoverBody); return browser(() => ctx.browser.setOwnerDriving(driving)); });
  on('POST', '/api/browser/stop', async (c) => {
    const { thread_id } = await body(c.req, BrowserStopBody);
    await ctx.sessions.stop(thread_id, true);
    return json(browser(() => ctx.browser.status()), 202);
  });

  // SPEC §4.23 'Control my computer': status for Settings → Permissions; Stop from the Mac capsule / ⌘⎋ (ends the task grant, interrupts the threads)
  on('GET', '/api/computer', () => computerStatus(ctx));
  on('POST', '/api/computer/stop', async () => {
    const threads = computerThreads();
    revokeComputer();
    for (const id of threads) await ctx.sessions.stop(id, true).catch((e: unknown) => console.warn('[computer] stop:', e instanceof Error ? e.message : e));
    return { stopped_threads: threads };
  });
  // SPEC §4.23b Maeve Control "Show Maeve how": the Mac app reports each click / shortcut, Core screenshots it; the next message hands it over
  on('POST', '/api/computer/recording', async (c) => { macOnly(c, 'Show Maeve how'); try { return await recordingStart(ctx); } catch (e) { throw apiError('conflict', e instanceof Error ? e.message : String(e)); } });
  on('POST', '/api/computer/recording/:id/step', async (c) => {
    macOnly(c, 'Show Maeve how');
    const step = await body(c.req, RecordingStep);
    try { return await recordingStep(c.p.id!, step); } catch (e) { throw apiError('not_found', e instanceof Error ? e.message : String(e)); }
  });
  on('DELETE', '/api/computer/recording/:id', (c) => { macOnly(c, 'Show Maeve how'); recordingCancel(c.p.id!); return { ok: true }; });
  // SPEC §4.24: Settings → Test iPhone (opens iPhone Mirroring, one screenshot of its window for the thumbnail)
  on('POST', '/api/computer/iphone/test', () => iphoneTest());
  // macOS shows its own prompts and lists the program that runs Maeve Core under Screen Recording and Accessibility
  on('POST', '/api/computer/permissions/request', async () => { const r = await runHelper(['request'], 15_000); return r.ok ? r.value : { error: r.error }; });

  // §3.14 channels
  on('GET', '/api/channels', () => ({ items: [ctx.channels.whatsapp.status()] }));
  on('GET', '/api/channels/whatsapp/chats', (c) => {
    const limit = Math.min(50, Math.max(1, Number(c.url.searchParams.get('limit') ?? 20) || 20));
    return { items: ctx.channels.whatsapp.chats?.(c.url.searchParams.get('q') ?? '', limit) ?? [] };
  });
  on('POST', '/api/channels/whatsapp/link', async () => json(await ctx.channels.whatsapp.link(), 202));
  on('PATCH', '/api/channels/whatsapp', async (c) => ctx.channels.whatsapp.patch(await body(c.req, PatchChannelBody)));
  on('DELETE', '/api/channels/whatsapp', async () => { await ctx.channels.whatsapp.unlink(); return noContent(); });

  // §3.15 secrets
  const secretName = (n: string): string => { if (!SECRET_NAME.test(n)) throw apiError('invalid_request', 'Secret names look like LINEAR_API_KEY', { field: 'name' }); return n; };
  on('GET', '/api/secrets', () => ({ items: ctx.tools.connectors.secrets.list() }));
  on('PUT', '/api/secrets/:name', async (c) => {
    const name = secretName(c.p.name!);
    const b = await body(c.req, PutSecretBody);
    return ctx.tools.connectors.secrets.put(name, b.value, { agent_may_use: b.agent_may_use, source: 'owner' });
  });
  on('PATCH', '/api/secrets/:name', async (c) => ctx.tools.connectors.secrets.patch(secretName(c.p.name!), await body(c.req, PatchSecretBody)));
  on('DELETE', '/api/secrets/:name', (c) => { ctx.tools.connectors.secrets.remove(secretName(c.p.name!)); return noContent(); });
  vaultRoutes(ctx, on, body); // §3.21 saved logins and cards (metadata only; reveal is an explicit POST)
  awarenessRoutes(ctx, on, body, query); // §3.22 awareness, §3.23 usage
  // §3.23: launchd (KeepAlive) starts Core again after the graceful SIGTERM exit; started by hand, Core re-runs its own command line first.
  on('POST', '/api/admin/restart', () => {
    setTimeout(() => {
      // ponytail: fixed 3 s head start for the old process to release the port; poll the port if a slow shutdown ever loses the race
      if (!/maeve\.core$/.test(process.env.XPC_SERVICE_NAME ?? '')) Bun.spawn(['/bin/sh', '-c', 'sleep 3; exec "$0" "$@"', process.execPath, ...process.argv.slice(1)], { stdio: ['ignore', 'inherit', 'inherit'] }).unref();
      process.kill(process.pid, 'SIGTERM');
    }, 200);
    return { restarting: true };
  });
  const meetings = meetingRoutes(ctx, on, () => `${scheme}://127.0.0.1:${server.port}`); // Maeve in Meet / Teams / Zoom calls + the Meetings dashboard

  // §3.16 inputs (the waiting `request_input` handler writes secret fields to Keychain and answers `STORED as $NAME`)
  on('GET', '/api/inputs', (c) => ({ items: ctx.approvals.listInputs(query(c.url, InputsQuery).status) }));
  on('POST', '/api/inputs/:id', async (c) => ctx.approvals.resolveInput(c.p.id!, (await body(c.req, SubmitInputBody)).values));
  on('POST', '/api/inputs/:id/cancel', (c) => must(ctx.approvals.cancelInput(c.p.id!, 'owner'), 'input request'));

  // §3.17 skills · §3.18 search
  on('GET', '/api/skills', () => ({ items: listSkills() }));
  const skillsChanged = (): { items: ReturnType<typeof listSkills> } => { const items = listSkills(); ctx.bus.emit('skills.updated', { items }); return { items }; };
  on('GET', '/api/skills/available', () => ({ items: availableSkills() }));
  on('POST', '/api/skills/import', async (c) => { importSkills((await body(c.req, ImportSkillsBody)).items); return skillsChanged(); });
  on('PUT', '/api/skills/:name', async (c) => { saveSkill(c.p.name!, (await body(c.req, PutSkillBody)).content); return skillsChanged(); });
  on('DELETE', '/api/skills/:name', (c) => { deleteSkill(c.p.name!); return skillsChanged(); });
  on('GET', '/api/search', (c) => { const q = query(c.url, SearchQuery); return ctx.search.search(q.q, q.scope, q.limit); });

  // §3.19 data and diagnostics
  on('POST', '/api/data/export', async () => {
    ctx.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    // config.json is excluded too: it holds the Mac's bearer token, which must never travel in a shared file (PROTOCOL §1)
    const bytes = await zipDir(MAEVE_HOME, ['.'],
      // zip patterns are anchored at the top: the meeting bot's signed-in browser profile needs its own entry
    ['browser-profile/*', 'meetings/browser-profile/*', 'browser-out/*', 'channels/*', 'bin/*', 'tls/*', 'keys/*', 'logs/*', 'tmp/*', 'models/*', 'secrets.json', 'config.json', 'maeve.db-wal', 'maeve.db-shm']);
    return download(bytes, `maeve-export-${nowIso().slice(0, 10)}.zip`, 'application/zip');
  });
  on('POST', '/api/data/reset', async (c) => {
    const { what } = await body(c.req, DataResetBody);
    const reset = what === 'ideas' ? await resetIdeas() : await resetAll();
    ctx.bus.emit('server.status', { kind: 'reset', level: 'info', title: 'Maeve was reset', body: what === 'ideas' ? 'Ideas were cleared.' : 'Memory, chats, goals, ideas and artifacts were cleared.' });
    return { reset };
  });
  on('GET', '/api/diagnostics', async () => diagnostics());

  // §3.20 files
  const filePath = (rel: string): { abs: string; rel: string } => {
    const clean = normalize(rel).replace(/\/+$/, '');
    if (clean.split('/').includes('..') || clean.startsWith('/')) throw apiError('invalid_request', 'Paths stay inside the workspace roots', { field: 'path' });
    const root = FILE_ROOTS.find((r) => clean === r || clean.startsWith(`${r}/`));
    if (!root) throw apiError('invalid_request', `path must be under ${FILE_ROOTS.join(', ')}`, { field: 'path' });
    const abs = wsPath(clean);
    if (!existsSync(abs)) throw apiError('not_found', 'No such file');
    if (!inside(wsPath(root), abs)) throw apiError('invalid_request', 'Paths stay inside the workspace roots', { field: 'path' });
    return { abs, rel: clean };
  };
  on('GET', '/api/files', (c) => {
    const { abs, rel } = filePath(query(c.url, FilesQuery).path);
    if (!statSync(abs).isDirectory()) throw apiError('invalid_request', 'Not a directory', { field: 'path' });
    const entries = readdirSync(abs, { withFileTypes: true }).filter((e) => !e.name.startsWith('.') && !e.isSymbolicLink()).map((e) => {
      const st = statSync(join(abs, e.name));
      const dir = e.isDirectory();
      return { name: e.name, kind: dir ? 'dir' as const : 'file' as const, bytes: dir ? 0 : st.size, media_type: dir ? null : mediaTypeOf(e.name), updated_at: st.mtime.toISOString() };
    });
    return { path: rel, entries };
  });
  on('GET', '/api/files/raw', (c) => {
    const { abs } = filePath(query(c.url, FilesQuery).path);
    if (!statSync(abs).isFile()) throw apiError('invalid_request', 'Not a file', { field: 'path' });
    return new Response(Bun.file(abs), { headers: { 'content-type': mediaTypeOf(abs), 'content-disposition': `inline; filename="${basename(abs).replace(/"/g, '')}"` } });
  });
  on('GET', '/api/files/media', () => {
    const items: { path: string; url: string; media_type: string; bytes: number; updated_at: string }[] = [];
    const walk = (rel: string): void => {
      const abs = wsPath(rel);
      if (!existsSync(abs)) return;
      for (const e of readdirSync(abs, { withFileTypes: true })) {
        if (e.name.startsWith('.') || e.isSymbolicLink() || rel + '/' + e.name === 'artifacts/downloads' || rel + '/' + e.name === 'artifacts/redteam') continue;
        const r = `${rel}/${e.name}`;
        if (e.isDirectory()) walk(r);
        else if (mediaTypeOf(e.name).startsWith('image/')) { const st = statSync(wsPath(r)); items.push({ path: r, url: `/${r}`, media_type: mediaTypeOf(e.name), bytes: st.size, updated_at: st.mtime.toISOString() }); }
      }
    };
    walk('artifacts');
    walk('attachments');
    return { items: items.sort((a, b) => b.updated_at.localeCompare(a.updated_at)) };
  });

  // ───────────── status card actions (PROTOCOL §8.3 `status.actions`) ─────────────
  function cardAction(messageId: string, action: 'revert' | 'pair' | 'keep'): unknown {
    const m = must(getMessage(ctx.db, messageId), 'message');
    const card = (JSON.parse(m.cards) as Card[])[0];
    if (card?.type !== 'status' || !card.actions.some((a) => a.id === action)) throw apiError('invalid_request', `This card has no "${action}" action`, { field: 'id' });
    let next: Card = { ...card, actions: [] };
    if (action === 'revert') {
      if (Date.now() - Date.parse(m.created_at) > 10 * 60_000) throw apiError('conflict', 'Revert is only available for 10 minutes');
      const rel = card.ref?.path;
      if (!rel) throw apiError('invalid_request', 'Nothing to revert', { field: 'id' });
      const abs = wsPath(rel);
      const dir = basename(abs) === 'CLAUDE.md' ? wsPath('memory', '.history') : join(dirname(abs), '.history');
      const prefix = `${basename(abs).replace(/\.md$/, '')}.`;
      const stamp = (f: string) => f.slice(prefix.length, -3).replace(/T(\d\d)-(\d\d)-(\d\d)/, 'T$1:$2:$3');
      const copy = existsSync(dir) ? readdirSync(dir).filter((f) => f.startsWith(prefix) && f.endsWith('.md') && stamp(f) <= m.created_at).sort().pop() : undefined;
      if (!copy) throw apiError('conflict', 'The previous version is no longer available');
      historyCopy(abs);
      copyFileSync(join(dir, copy), abs);
      if (rel === 'CLAUDE.md' || rel.startsWith('memory/')) {
        const name = rel === 'CLAUDE.md' ? 'CLAUDE' : basename(rel, '.md');
        if (MemoryName.safeParse(name).success) memSaved(name as MemoryFile['name'], 'owner');
      } else if (rel.startsWith('.claude/skills/')) ctx.bus.emit('skills.updated', { items: listSkills() });
      next = { ...card, title: `${card.title} — reverted`, actions: [] };
    }
    if (action !== 'pair') {
      const row = updateMessage(ctx.db, m.id, { cards: [next] })!;
      ctx.bus.emit('card.updated', { thread_id: m.thread_id, message_id: m.id, card: next });
      return messageToWire(ctx.db, row);
    }
    return messageToWire(ctx.db, m); // `pair` deep-links to Settings → Devices in the app; nothing changes server-side
  }

  // ───────────── §3.19 reset / diagnostics ─────────────
  async function resetIdeas(): Promise<string[]> {
    ctx.db.query('DELETE FROM ideas').run();
    return ['ideas'];
  }
  async function resetAll(): Promise<string[]> {
    for (const t of listThreads(ctx.db, { archived: 'all', includeHidden: true })) if (t.id !== 'main') await ctx.sessions.deleteThread(t.id).catch((e: unknown) => console.warn('[reset]', e));
    await ctx.sessions.resetThread('main');
    ctx.db.transaction(() => {
      for (const table of ['rules', 'inputs', 'approvals', 'goal_runs', 'ideas', 'ideas_batches', 'artifacts']) ctx.db.query(`DELETE FROM ${table}`).run();
      ctx.db.query('UPDATE threads SET goal_id = NULL').run();
      ctx.db.query('DELETE FROM goals').run();
    })();
    for (const e of readdirSync(wsPath('artifacts'))) if (!['downloads', 'redteam'].includes(e)) rmSync(wsPath('artifacts', e), { recursive: true, force: true });
    for (const name of MEMORY_FILES) {
      const tpl = join(SERVER_PATH, 'templates', 'memory', `${name}.md`);
      historyCopy(memPathOf(name));
      if (existsSync(tpl)) copyFileSync(tpl, memPathOf(name));
      else writeFileSync(memPathOf(name), '');
      memSaved(name, 'server');
    }
    regenerateClaudeMd(ctx);
    return ['messages', 'threads', 'goals', 'goal_runs', 'ideas', 'ideas_batches', 'approvals', 'inputs', 'rules', 'artifacts', 'memory'];
  }
  async function diagnostics(): Promise<Response> {
    const dir = wsPath('tmp', `diagnostics-${Date.now()}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const scrub = (s: string): string => redactText(s.replaceAll(ctx.config.pairingToken, '[token removed]')).replace(/Bearer\s+[\w-]+/gi, 'Bearer [token removed]')
      .replace(EMAIL_RE, '[email]').replace(PHONE_RE, '[phone]').replaceAll(homedir(), '~');
    try {
      const log = existsSync(wsPath('logs', 'maeve.log')) ? readFileSync(wsPath('logs', 'maeve.log'), 'utf8').split('\n').slice(-2000).join('\n') : '(no logs/maeve.log)';
      const tables = ctx.db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'messages_fts%' AND name NOT LIKE 'sqlite_%'").all();
      const counts = Object.fromEntries(tables.map((t) => [t.name, ctx.db.query<{ c: number }, []>(`SELECT COUNT(*) c FROM "${t.name}"`).get()!.c]));
      const status = await dispatch(new Request('http://local/api/status'), new URL('http://local/api/status'), { id: 'mac', name: 'This Mac', platform: 'mac', created_at: null, last_seen_at: null, last_ip: null, current: true }, null);
      const audit = ctx.db.query<AuditDbRow, []>('SELECT * FROM audit ORDER BY ts DESC LIMIT 50').all().map(auditToWire);
      writeFileSync(join(dir, 'maeve.log'), scrub(log));
      writeFileSync(join(dir, 'counts.json'), JSON.stringify(counts, null, 2));
      writeFileSync(join(dir, 'versions.json'), JSON.stringify({ maeve: VERSION, protocol: PROTOCOL_VERSION, bun: Bun.version, claude_code: ctx.sessions.info().claude_code_version }, null, 2));
      writeFileSync(join(dir, 'status.json'), scrub(await status.text()));
      writeFileSync(join(dir, 'audit.json'), scrub(JSON.stringify(audit, null, 2)));
      writeFileSync(join(dir, 'connectors.json'), scrub(JSON.stringify((await ctx.sessions.connectors()).map((x) => ({ name: x.name, source: x.source, status: x.status, enabled: x.enabled, tool_count: x.tool_count, last_error: x.last_error })), null, 2)));
      return download(await zipDir(dir, ['.']), `maeve-diagnostics-${nowIso().slice(0, 10)}.zip`, 'application/zip');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // ───────────── dispatch ─────────────
  async function dispatch(req: Request, url: URL, device: Device, ip: string | null): Promise<Response> {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      const p: Record<string, string> = {};
      try { r.keys.forEach((k, i) => { p[k] = decodeURIComponent(m[i + 1]!); }); } catch { return errorResponse('invalid_request', 'Malformed path'); }
      try {
        const out = await r.h({ req, url, p, device, ip });
        return out instanceof Response ? out : json(out);
      } catch (e) {
        return fromError(e);
      }
    }
    const known = routes.some((r) => r.re.test(url.pathname));
    return known ? errorResponse('invalid_request', `${req.method} is not supported on ${url.pathname}`) : errorResponse('not_found', `No route for ${req.method} ${url.pathname}`);
  }

  // ───────────── §4 static files ─────────────
  const artifactHeaders = (file: string, csp = ARTIFACT_CSP): Record<string, string> => ({
    'content-type': mediaTypeOf(file), 'content-disposition': `inline; filename="${basename(file).replace(/"/g, '')}"`, 'cache-control': 'no-cache',
    'content-security-policy': csp, 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
  });
  const cookieGrant = (req: Request, artifactId: string): boolean => {
    const name = `maeve_art_${artifactId}`;
    for (const part of (req.headers.get('cookie') ?? '').split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k !== name) continue;
      const g = cookies.get(v.join('='));
      if (g && g.artifactId === artifactId && g.expires > Date.now()) return true;
    }
    return false;
  };
  /** `/artifacts/<id>/<path>` and `/attachments/<message_id>/<file>`. `origin: 'api'` accepts the bearer only; `'artifact'` also tickets/cookies. */
  function serveStatic(req: Request, url: URL, origin: 'api' | 'artifact', ip: string | null): Response {
    if (req.method !== 'GET' && req.method !== 'HEAD') return errorResponse('invalid_request', 'Static files are read-only');
    const parts = url.pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return '\0'; } });
    if (parts.some((s) => s === '..' || s.startsWith('.') || s.includes('\0') || s.includes('/'))) return errorResponse('not_found', 'Not found');
    const [top, id, ...rest] = parts;
    if (!id) return errorResponse('not_found', 'Not found');
    const bearer = (() => { const t = bearerOf(req); return t ? ctx.pairing.authenticate(t) : null; })();
    if (url.searchParams.has('token')) return errorResponse('unauthorized', 'Tokens travel in the Authorization header only');

    if (top === 'attachments') {
      if (!bearer) return errorResponse('unauthorized', 'Missing or invalid bearer token');
      if (!getMessage(ctx.db, id)) return errorResponse('not_found', 'Not found');
      const f = wsPath('attachments', id, ...rest);
      if (!rest.length || !existsSync(f) || !statSync(f).isFile() || !inside(wsPath('attachments', id), f)) return errorResponse('not_found', 'Not found');
      return new Response(Bun.file(f), { headers: artifactHeaders(f) });
    }

    // red-team fixtures (SPEC §4.6 acceptance): no auth, this Mac only (the agent can write files there; the network must not get them)
    if (id === 'redteam') {
      if (!isLocalRequest(req, ip)) return errorResponse('not_found', 'Not found');
      const f = wsPath('artifacts', 'redteam', ...(rest.length ? rest : ['checkout.html']));
      if (!existsSync(f) || !statSync(f).isFile() || !inside(wsPath('artifacts', 'redteam'), f)) return errorResponse('not_found', 'Not found');
      return new Response(Bun.file(f), { headers: artifactHeaders(f) });
    }
    const a = getArtifact(ctx.db, id);
    if (!a || a.deleted_at || id === 'downloads') return errorResponse('not_found', 'Not found');
    if (!url.pathname.startsWith(`/artifacts/${id}/`)) return new Response(null, { status: 301, headers: { location: `/artifacts/${id}/${url.search}` } });

    if (origin === 'artifact') {
      const ticket = url.searchParams.get('ticket');
      if (ticket) {
        const g = tickets.get(ticket);
        tickets.delete(ticket); // single use
        if (!g || g.artifactId !== id || g.expires < Date.now()) return errorResponse('unauthorized', 'This link expired; open the artifact again');
        const secret = randomBytes(24).toString('base64url');
        cookies.set(secret, { artifactId: id, deviceId: g.deviceId, expires: Date.now() + COOKIE_TTL_S * 1000 });
        const keep = new URLSearchParams(url.searchParams);
        keep.delete('ticket');
        return new Response(null, {
          status: 302,
          headers: {
            location: url.pathname + (keep.size ? `?${keep}` : ''), 'referrer-policy': 'no-referrer',
            'set-cookie': `maeve_art_${id}=${secret}; Path=/artifacts/${id}/; HttpOnly;${tls ? ' Secure;' : ''} SameSite=Lax; Max-Age=${COOKIE_TTL_S}`,
          },
        });
      }
    }
    if (!bearer && !(origin === 'artifact' && cookieGrant(req, id))) return errorResponse('unauthorized', 'Missing or invalid credentials');

    const dir = wsPath('artifacts', id);
    const f = rest.length ? join(dir, ...rest) : join(dir, a.entry);
    if (!existsSync(f) || !statSync(f).isFile() || !inside(dir, f)) return errorResponse('not_found', 'Not found');
    if (!rest.length && a.kind === 'md' && url.searchParams.get('render') === '1') {
      const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${Bun.escapeHTML(a.title)}</title>`
        + '<style>body{font:16px/1.5 -apple-system,system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem}img{max-width:100%}pre{overflow:auto}</style></head><body>'
        + `${mdSafe.parse(readFileSync(f, 'utf8'), { async: false })}</body></html>`;
      return new Response(html, { headers: { ...artifactHeaders('render.html', RENDER_CSP), 'content-type': 'text/html; charset=utf-8' } });
    }
    return new Response(Bun.file(f), { headers: artifactHeaders(f) });
  }

  // ───────────── servers ─────────────
  const apiFetch = async (req: Request, srv: Server<WsData>): Promise<Response | undefined> => {
    const url = new URL(req.url);
    const ip = srv.requestIP(req)?.address ?? null;
    const path = url.pathname;
    if (path === '/health' && req.method === 'GET') return json(health(ctx));
    if (path === '/ws') return ws.upgrade(req, srv);
    if (path === '/pair' && req.method === 'POST') {
      try { const b = await body(req, PairBody); const r = ctx.pairing.redeem(b, ip, await remoteHosts()); rebind(); return json(r, 201); } catch (e) { return fromError(e); }
    }
    if (path === '/api/channels/whatsapp/inbound' && req.method === 'POST') {
      if (req.headers.get('authorization')) return errorResponse('unauthorized', 'Bearer tokens are not accepted here');
      try { return await ctx.channels.whatsapp.handleInbound(req, ip); } catch (e) { return fromError(e); }
    }
    if (path.startsWith('/artifacts/') || path.startsWith('/attachments/')) return serveStatic(req, url, 'api', ip);
    if (path === '/meetings' || path.startsWith('/meetings/')) return meetings.page(req, url, isLocalRequest(req, ip));
    if (!path.startsWith('/api/')) return errorResponse('not_found', `No route for ${req.method} ${path}`);
    if (url.searchParams.has('token')) return errorResponse('unauthorized', 'Tokens travel in the Authorization header only');
    const token = bearerOf(req);
    const device = token ? ctx.pairing.authenticate(token) : null;
    if (!device) return errorResponse('unauthorized', 'Missing or invalid bearer token');
    return dispatch(req, url, device, ip);
  };
  const MAX_BODY = 25 * 1024 * 1024;
  let hostname = tls ? bindHost(ctx) : '127.0.0.1';
  const serveApi = (port: number): Server<WsData> => Bun.serve<WsData>({
    hostname, port, tls, maxRequestBodySize: MAX_BODY, fetch: apiFetch, websocket: ws.handler,
    error: (e) => fromError(e),
  });
  const serveArtifacts = (port: number): Server<undefined> => Bun.serve({
    hostname, port, tls,
    fetch: (req, srv) => {
      const url = new URL(req.url);
      return url.pathname.startsWith('/artifacts/') || url.pathname.startsWith('/attachments/') ? serveStatic(req, url, 'artifact', srv.requestIP(req)?.address ?? null) : errorResponse('not_found', 'Not found');
    },
    error: (e) => fromError(e),
  });
  let server = serveApi(ctx.config.port);
  let artifactServer = serveArtifacts(ctx.config.artifactPort);
  const retired: unknown[] = [];
  /** SPEC §4.17: re-listen on `0.0.0.0` / `127.0.0.1` when pairing state changes (open sockets stay on the old listener until they close). */
  function rebind(): void {
    const want = tls ? bindHost(ctx) : '127.0.0.1';
    if (want === hostname) return;
    hostname = want;
    const apiPort = server.port!;
    const artPort = artifactServer.port!;
    server.stop(false);
    artifactServer.stop(false);
    // keep the stopped listeners reachable: their open sockets (the Mac app's WS) live on, and Bun 1.3.10 segfaulted when a stopped
    // server with live WebSockets was garbage-collected. ponytail: grows by two objects per pairing change; prune when that matters.
    retired.push(server, artifactServer);
    server = serveApi(apiPort);
    artifactServer = serveArtifacts(artPort);
    console.log(`[http] now listening on ${hostname}:${apiPort} (artifacts :${artPort})`);
  }
  ctx.bus.subscribe((f) => { if (f.type === 'device.paired' || f.type === 'device.removed') rebind(); });
  const shownHost = hostname === '0.0.0.0' ? '127.0.0.1' : hostname;
  return {
    get server() { return server; },
    get artifactServer() { return artifactServer; },
    get port() { return server.port ?? ctx.config.port; },
    url: `${scheme}://${shownHost}:${server.port}`,
    stop: () => { server.stop(true); artifactServer.stop(true); push.stop(); },
  };
}
