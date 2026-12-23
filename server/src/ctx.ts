// ctx.ts — the ONE `Ctx` every server module receives. Interfaces here are the contract between the concurrently written modules;
// `buildCtx()` wires the real foundation (config, db, bus, settings, approvals, notifications) to the stubs the other agents fill in.
import type { Database } from 'bun:sqlite';
import type { McpHttpServerConfig, McpServerConfig, McpStdioServerConfig } from '@anthropic-ai/claude-agent-sdk';
import { SessionManager } from './agent.ts';
import { createAudit } from './audit.ts';
import { activeFocus } from './awareness/index.ts';
import { createBrowser } from './browser.ts';
import { EventBus } from './bus.ts';
import { createWhatsapp } from './channels/whatsapp.ts';
import type { Config } from './config.ts';
import { getChannel, getSettings, nowIso, patchSettings } from './db.ts';
import { Approvals } from './approvals.ts';
import type { GateCtx, PageState, RefEntry } from './gate.ts';
import { Notifications } from './notifications.ts';
import { createPairing } from './pairing.ts';
import { createSearch } from './search.ts';
import { createTools } from './tools/index.ts';
import { createVault } from './vault.ts';
import type { Vault } from './vault.ts';
import type { PlaywrightSupervisor } from './tools/browser.ts';
import type { ConnectorsApi } from './tools/connectors.ts';
import type {
  AwarenessNow, AttachmentUpload, AuditRow, BrowserStatus, Channel, Connector, CreateGoalBody, Device, Goal, GoalRun, Intent, MascotState, MessageVia, PairBody, PairingCodeResponse,
  PairResponse, PatchChannelBody, PatchGoalBody, RateLimit, SearchResponse, SearchScope, Settings, SettingsPatch, Thread, ThreadState, WhatsappChat, WhatsappInboundEvent,
} from './protocol.ts';

// ───────────────────────────── sessions (agent.ts) ─────────────────────────────
export interface SendParams {
  text: string;
  /** PROTOCOL §3.3 `via`: `app` (default), `whatsapp`, `whatsapp-contact`, `whatsapp-forward`, `idea`, `card`, `followup`, `undo`; `desktop` (the Mac's summon bar) is stored as `app` (messages.via has a CHECK) and only told to the model */
  via?: MessageVia | 'desktop';
  /** Maeve Control (desktop) only: the owner's selection in the app in front, and a recording id to hand over (SPEC §4.23b) */
  selection?: { app: string; text: string };
  recording?: string;
  /** §6.1 intent echoed on the owner message (server-only types set only by the server) */
  intent?: Intent | null;
  /** §6.1 attachments (≤ 4; saved under attachments/<message_id>/, SPEC §4.3) */
  attachments?: AttachmentUpload[];
  reply_to_message_id?: string | null;
  client_id?: string | null;
  /** WhatsApp message id for dedupe / `#n` mapping (DATA messages.channel_msg_id) */
  channel_msg_id?: string | null;
}
export interface BackgroundRunParams {
  kind: 'goal' | 'ideas' | 'reflection' | 'import' | 'meeting' | 'awareness';
  /** hidden thread row the audit rows hang off (SPEC §4.1) */
  threadId: string;
  prompt: string;
  /** SPEC §8 JSON Schema from `contracts.jsonSchema()` */
  schema: Record<string, unknown>;
  resume?: string | null;
  maxTurns: number;
  maxBudgetUsd: number;
  title: string;
  /** SPEC §8 least-privilege tool set and MCP servers */
  tools?: string[];
  mcpServers?: Record<string, McpServerConfig>;
  /** ideas/reflection: `persistSession: false` (SPEC §5) */
  persistSession?: boolean;
  goalId?: string | null;
  goalRunId?: string | null;
  signal?: AbortSignal;
}
export interface BackgroundRunResult {
  status: 'completed' | 'failed' | 'deferred';
  /** validated by the caller against the canonical zod object (SPEC §8) */
  output: unknown | null;
  sessionId: string | null;
  numTurns: number | null;
  costUsd: number | null;
  error: string | null;
  /** `terminal_reason: tool_deferred` → the approval the gate raised (SPEC §4.6, PROTOCOL §10.3) */
  deferred?: { tool_use_id: string; name: string; input: unknown; approval_id: string | null };
}
export interface SessionInfo {
  claude_code_version: string | null; model: string | null; api_key_source: string | null;
  account: { email: string | null; subscription_type: string | null };
  threads: { running: number; waiting: number }; mascot: MascotState; rate_limit: RateLimit | null; sandbox_available: boolean;
}
/** SPEC §4.1–§4.4, §5, PROTOCOL §7.14: one streaming-input `query()` per visible thread, background one-shots, hooks + canUseTool. */
export interface SessionManagerApi {
  /** Boot: start the resident `main` session (SPEC §4.1) and the boot probes (SPEC §4.6 hook probe, D1). */
  start(): Promise<void>;
  /** Graceful stop: `server.status { kind: shutdown }`, close every Query (PROTOCOL §7.1). */
  shutdown(): Promise<void>;
  /** §6.1 / §3.2: owner message row → `message.created` → thread inbox (queued while a turn runs, never dropped). */
  send(threadId: string, params: SendParams): Promise<{ message_id: string }>;
  /** §6.2: `interrupt()` (+ `cancelQueued` when the CLI supports it), cancel pending approvals/inputs (`cancel_reason: stop`). */
  stop(threadId: string, cancelQueued?: boolean): Promise<{ cancelled_pending: number; dropped_queued: number; still_queued: number }>;
  /** Runtime state of a thread (`idle | running | waiting`, PROTOCOL §3.2) and whether a tool is in flight (mascot, SPEC §10). */
  status(threadId: string): { state: ThreadState; turn_id: string | null; tool_in_flight: boolean };
  /** §3.2 `POST /api/threads`: side chat; with `goal_id` the goal context message is posted (SPEC §3.2). */
  createSideChat(params: { title?: string; goal_id?: string | null }): Promise<Thread>;
  /** §3.2 `DELETE /api/threads/:id`: interrupt, close, `deleteSession`. */
  deleteThread(threadId: string): Promise<void>;
  /** SPEC §8 background runs with `outputFormat`; the gate runs with `ctx.background = true` (ask → defer). */
  runBackground(params: BackgroundRunParams): Promise<BackgroundRunResult>;
  /** SPEC §4.16: `toggleMcpServer(name, enabled)` on every live Query + the gate's deny set now. */
  toggleMcpServer(name: string, enabled: boolean): Promise<void>;
  /** Gate context: last page of the thread (SPEC §4.7 `lastPage`). */
  currentPage(threadId: string): PageState | null;
  /** Gate context: ref index of the last snapshot (SPEC §4.7 fail closed). */
  refIndex(threadId: string): Map<string, RefEntry>;
  /** The full per-thread gate context (SPEC §6 opening paragraph) — what PreToolUse/canUseTool pass to `decide()`. */
  gateCtx(threadId: string): GateCtx;
  /** §3.11 live application of a settings change (effort, caution/proactivity, connectors_disabled, agent_name/vibe, modes). */
  onSettingsChanged(prev: Settings, next: Settings): Promise<void>;
  restartLive(): void;
  supportedModels(): Promise<{ value: string; displayName: string; description: string }[] | null>;
  /** PROTOCOL §3.1 fields the sessions own. */
  info(): SessionInfo;
  /** PROTOCOL §3.12 / SPEC §4.16: the live connector list (`main`'s `mcpServerStatus()` ∪ `connectors` table ∪ settings) = the `connectors.updated` payload. */
  connectors(): Promise<Connector[]>;
  /** `POST /api/connectors/:name/reconnect`: `reconnectMcpServer` on `main`, re-poll; returns the cached elicitation `auth_url`. */
  reconnectConnector(name: string): Promise<string | null>;
  /** `POST /api/connectors/:name/test`: starts `tools.buildMcpServers(…, { only: [name] })` once in a throwaway client (SPEC §4.16b). */
  testConnector(name: string): Promise<{ ok: true; tools: string[] } | { ok: false; error: string }>;
  /** What a `maeve` tool handler needs about its calling thread (SPEC §4.6 `owner_asked`, `maeve_says`, taint, turn, goal run). */
  threadContext(threadId: string): ThreadContext;
  /** SPEC §4.6: the `tool_use_id` PreToolUse recorded for `(threadId, sha256(tool_input))` of a `request_approval`/`request_input` call; null when not correlated. */
  correlateToolUse(threadId: string, input: unknown): string | null;
  /** `POST /api/data/reset { all }`: close the thread's session, delete its transcript + `sessions` row (+ messages and attachments); `main` restarts fresh. */
  resetThread(threadId: string): Promise<void>;
}
export interface ThreadContext {
  turn_id: string | null; owner_asked: string | null; maeve_says: string | null; tainted: boolean; background: boolean; goal_id: string | null; goal_run_id: string | null;
}

/** SPEC §4.10–§4.12, §7, §8: scheduler, goal runs, ideas, memory import. `background/index.ts` assigns `ctx.background` inside `startBackground(ctx)`. */
export interface Background {
  /** `POST /api/goals` / `goal_create`: goal row + hidden thread (`kind: goal`), `next_run_at` from the schedule, `first_run: "now"` runs at once; emits `goal.updated`. */
  createGoal(body: CreateGoalBody, opts?: { created_by?: 'owner' | 'maeve'; created_tainted?: boolean }): Promise<Goal>;
  /** `PATCH /api/goals/:id` (§3.7: Resume/Reactivate recompute `next_run_at`; `done` posts one completion `goal_update` card; `seen` resets the badge). */
  patchGoal(id: string, body: PatchGoalBody): Goal;
  /** `DELETE /api/goals/:id`: archive (follow-ups: cancel); emits `goal.deleted`. */
  archiveGoal(id: string): void;
  /** `POST /api/goals/:id/run`: ignores schedule, caps and `off`; `409 busy` while a run is in flight. */
  runGoal(id: string, trigger: 'manual' | 'schedule' | 'resume' | 'message'): Promise<GoalRun>;
  /** `POST /api/goals/:id/runs/:run_id/stop`: interrupt → `failed`, `error: "stopped by owner"`, deferred approval cancelled. */
  stopRun(goalId: string, runId: string): Promise<GoalRun>;
  /** `POST /api/ideas/generate` → `batch_id`; `409 busy` while a batch runs. */
  generateIdeas(trigger: 'manual' | 'onboarding'): Promise<string>;
  /** `POST /api/memory/import`: `memory/.import/<ts>.md` + merge run (SPEC §4.12) → `batch_id` (`ideas.batch` with `trigger: import`). */
  importMemory(text: string, filename: string | null): Promise<string>;
  /** SPEC §4.10 event triggers: an inbound WhatsApp message (any chat) → debounced runs of the goals whose trigger watches that chat. */
  whatsappInbound?(rec: WaInbound): void;
  /** PROTOCOL §3.1 `scheduler` and `ideas` fields. */
  status(): { scheduler: { goals_active: number; next_goal_run_at: string | null; runs_in_flight: number }; ideas: { running: boolean; last_batch_at: string | null; last_batch_id: string | null } };
}

// ───────────────────────────── other module contracts ─────────────────────────────
/** SPEC §4.7 one shared Playwright MCP child behind the Core proxy (D2). */
export interface BrowserSupervisor {
  /** spawn (or re-spawn with backoff) and wait for the MCP initialize round-trip (≤ 30 s). */
  ensureRunning(): Promise<void>;
  /** the `{ type: 'http', url, headers: { 'X-Maeve-Browser': <per-boot secret> }, alwaysLoad: true }` every session gets. */
  mcpConfig(): McpHttpServerConfig;
  /** PROTOCOL §3.13 `BrowserStatus`. */
  status(): BrowserStatus;
  /** `POST /api/browser/takeover` → `ownerDriving` (SPEC §4.7). */
  setOwnerDriving(driving: boolean, threadId?: string | null): BrowserStatus;
}
/** SPEC §4.20 WhatsApp channel + bridge supervisor (ARCH §WhatsApp). */
/** SPEC §4.20 lightweight inbound record (`wa_inbound`): who wrote in which chat, resolved through the LID map. */
export interface WaInbound {
  id: string; chat_jid: string; /** phone JID when the LID is mapped — the key triggers and watches match on */ chat_key: string; chat_name: string;
  sender: string; name: string | null; phone: string | null; text: string; media_type: string | null; is_from_me: boolean; is_group: boolean; ts: string;
}
export interface WhatsappChannel {
  /** `GET /api/channels/whatsapp/chats?q=` / `whatsapp_find_chat`: chats and address-book people by name or number (LID or phone chats). */
  chats?(q: string, limit?: number): WhatsappChat[];
  /** The phone JID of a LID chat when mapped, else the JID (triggers and watched chats match on it). */
  chatKey?(jid: string): string;
  /** `whatsapp_watch`: add/remove a watched chat. */
  watch?(jid: string, on: boolean, name?: string): Channel;
  /** `POST /api/channels/whatsapp/link` → starts the bridge, `channel.updated { qr | connecting }`. */
  link(): Promise<Channel>;
  /** `DELETE /api/channels/whatsapp`: stop the bridge, delete the store, `unlinked`. */
  unlink(): Promise<void>;
  /** Server shutdown: stop the bridge child (it must never outlive Core). */
  shutdown(): Promise<void>;
  /** `PATCH /api/channels/whatsapp`. */
  patch(body: PatchChannelBody): Channel;
  /** PROTOCOL §3.14 `Channel` (with the in-memory `qr_png` while `qr`). */
  status(): Channel;
  /** CHANNEL_REPLY: text to the owner's own chat (`jid` null) or an allowed number; audit `channel.whatsapp.send` (SPEC §4.20). */
  sendText(jid: string | null, text: string): Promise<void>;
  /** `POST /api/channels/whatsapp/inbound` (loopback, `X-Maeve-Secret`): allowed senders → owner messages in `main`, `#n yes|no` decisions. */
  onInbound(event: WhatsappInboundEvent): Promise<void>;
  /** env of the `whatsapp` stdio MCP connector (bridge API secret, `MESSAGES_DB_PATH`, `WHATSAPP_API_BASE_URL`; SPEC §4.20); when absent `tools/index.ts` passes the paths without a secret. */
  connectorEnv?(): Record<string, string>;
  /** The whole `POST /api/channels/whatsapp/inbound` request (http.ts routes it here): secret check, loopback check, zod parse, `onInbound`, `204`. */
  handleInbound(req: Request, ip?: string | null): Promise<Response>;
  /** SPEC §4.20 / §5: the `whatsapp` stdio connector (`uv --directory … run main.py` + `connectorEnv()`) while `linked` and enabled, else null. */
  mcpConfig(): McpStdioServerConfig | null;
}
/** SPEC §4.17 / PROTOCOL §2: pairing codes, per-device tokens, bearer authentication. */
export interface Pairing {
  /** `POST /api/devices/pairing-code`: fresh 6-digit code, 600 s, single use, 5 wrong attempts. */
  createCode(): PairingCodeResponse;
  /** `POST /pair`: token (32 random bytes base64url) stored hashed; emits `device.paired`. */
  /** `hosts`: the Mac's Tailscale addresses for `server.hosts` (remote.ts). */
  redeem(body: PairBody, ip: string | null, hosts?: string[]): PairResponse;
  /** `GET /api/devices` (incl. the synthetic `mac` row). */
  listDevices(currentDeviceId: string | null): Device[];
  /** `DELETE /api/devices/:id`: revoke, close sockets `4001`, `device.removed`; `mac` → 409. */
  revoke(id: string): void;
  /** bearer → device (`mac` for the config token), or null (401). */
  authenticate(token: string): Device | null;
  /** `GET /health.pairing_open`. */
  pairingOpen(): boolean;
}
/** SPEC §4.14 / PROTOCOL §3.6: audit rows upserted by `tool_use_id`, each write broadcast as `audit`. */
export interface Audit {
  /** PreToolUse insert (and server-initiated rows such as `channel.whatsapp.send`). */
  record(row: Partial<AuditRow> & { tool: string; thread_id: string }): AuditRow;
  /** canUseTool / PostToolUse / PostToolUseFailure / PermissionDenied updates by `tool_use_id`. */
  update(toolUseId: string, patch: Partial<AuditRow>): AuditRow | null;
}
/** SPEC §5 `maeve` + `apple` in-process servers, `browser` http config, `whatsapp` stdio, owner connectors (SPEC §4.16b). */
export interface Tools {
  /**
   * `only` = server names to include (`testConnector`, ideas `{ maeve }`); `maeveTools` = the `maeve` tool names to expose (SPEC §8 ideas:
   * `goal_list|list_memory`); `background` drops `whatsapp` and the SELF_EDIT tools (`remember`, `connector_register`) unless `maeveTools` names them.
   */
  buildMcpServers(threadId: string, opts?: { background?: boolean; only?: string[]; maeveTools?: string[]; /** SPEC §8: a goal with a WhatsApp trigger keeps the whatsapp tools in its background runs */ whatsapp?: boolean }): Record<string, McpServerConfig>;
  /** SPEC §4.16b / PROTOCOL §3.12, §3.15: owner-added + Maeve-built connector rows (CRUD, presets, test, session-start secret resolution) and Keychain secrets. */
  connectors: ConnectorsApi;
  /** SPEC §4.7: the one shared Playwright MCP child + Core auth proxy (`browser.ts` builds `BrowserSupervisor` on top of it). */
  playwright: PlaywrightSupervisor;
}
/** PROTOCOL §3.18. */
export interface Search {
  search(q: string, scope: SearchScope, limit: number): SearchResponse;
}
export interface SettingsApi {
  get(): Settings;
  /** `PATCH /api/settings`: validated partial (unknown keys → 400 upstream), `updated_at` ignored, emits `settings.updated`, applies live via sessions. */
  patch(p: SettingsPatch): Settings;
}

export interface Ctx {
  config: Config;
  db: Database;
  bus: EventBus;
  /** `GET /api/status.started_at` */
  startedAt: string;
  settings: SettingsApi;
  approvals: Approvals;
  sessions: SessionManagerApi;
  channels: { whatsapp: WhatsappChannel };
  browser: BrowserSupervisor;
  notifications: Notifications;
  audit: Audit;
  tools: Tools;
  pairing: Pairing;
  search: Search;
  /** assigned by `startBackground(ctx)` (background/index.ts); HTTP answers `503 unavailable` until then */
  background: Background;
  /** SPEC §4.15b saved logins and cards (Keychain-backed; the model never sees a value) */
  vault: Vault;
}

/** Wires the foundation; every other module is constructed from the stubs (filled in by their owners) with a reference to `ctx`. */
export function buildCtx(config: Config, db: Database, bus: EventBus): Ctx {
  const ctx = { config, db, bus, startedAt: nowIso() } as Ctx;
  ctx.settings = {
    get: () => getSettings(db),
    patch: (p) => {
      const prev = getSettings(db);
      const next = patchSettings(db, p);
      bus.emit('settings.updated', next);
      ctx.sessions.onSettingsChanged(prev, next).catch((e) => console.warn('[settings] live apply skipped:', e instanceof Error ? e.message : e));
      return next;
    },
  };
  ctx.notifications = new Notifications(db, bus, {
    settings: () => ctx.settings.get(),
    whatsapp: () => {
      const c = getChannel(db);
      return c ? { linked: c.status === 'linked' && c.enabled === 1, notify: c.notify === 1, sendText: (t) => ctx.channels.whatsapp.sendText(null, t) } : null;
    },
    focusActive: () => activeFocus(ctx) !== null,
  });
  bus.subscribe((f) => { if (f.type === 'awareness.updated' && !(f.data as AwarenessNow).focus) ctx.notifications.flushHeld(); }); // focus ended: deliver what it held
  ctx.approvals = new Approvals(db, bus, {
    agentName: () => ctx.settings.get().agent_name,
    notify: (n) => void ctx.notifications.notify(n),
  });
  ctx.audit = createAudit(ctx);
  ctx.browser = createBrowser(ctx);
  ctx.tools = createTools(ctx);
  ctx.channels = { whatsapp: createWhatsapp(ctx) };
  ctx.pairing = createPairing(ctx);
  ctx.search = createSearch(ctx);
  ctx.sessions = new SessionManager(ctx);
  ctx.vault = createVault(ctx);
  return ctx;
}
