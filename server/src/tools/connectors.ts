// tools/connectors.ts — SPEC §4.16b owner-added and Maeve-built MCP connectors (PROTOCOL §3.12), Keychain-backed secrets (PROTOCOL §3.15,
// DATA §10), connector modes (§6.11 live in `settings.connector_modes`): presets, CRUD + validation, enable/disable, "test connection"
// over a throwaway MCP client, and session-start secret resolution into headers/env INSIDE the server process — values never reach
// the model, the wire (`secret_names`/`env_keys`/`header_keys` only) or a log line; every resolved value joins the redaction list.
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { MAEVE_HOME, VERSION } from '../config.ts';
import type { Ctx } from '../ctx.ts';
import { nowIso } from '../db.ts';
import { apiError } from '../errors.ts';
import { ACTION_REMOTE, DELETE_VERB, MONEY_VERB, READ_VERB, SEND_VERB, containsProtected, expandPath, isProtected, minimalEnv, underMaeve } from '../gate.ts';
import { CONNECTOR_NAME, SECRET_NAME } from '../protocol.ts';
import type { Connector, ConnectorRegisterInput, ConnectorTool, CreateConnectorBody, Secret, ToolClass } from '../protocol.ts';
import { CreateConnectorBody as CreateConnectorSchema, PatchConnectorBody as PatchConnectorSchema } from '../contracts.ts';
import type { z } from 'zod';
import { addSecret } from '../redact.ts';

export const RESERVED_CONNECTOR_NAMES = ['maeve', 'browser', 'apple', 'whatsapp'] as const;
type SecretRef = string | { secret: string };

// ───────────────────────────── Keychain (DATA §10) ─────────────────────────────
const SERVICE = (name: string): string => `ai.maeve.connector.${name}`;
/** `security` CLI; the value travels on stdin (the CLI prompts for it twice: value + retype), never on argv. Tests swap these methods. */
export const keychain = {
  async set(name: string, value: string): Promise<void> {
    // `security -i` reads the command from stdin (never argv/ps). The `-w` prompt path silently cut values at 128 characters,
    // so values are stored as `b64:<base64>` (no quoting issues, any length up to the Keychain limit).
    const encoded = 'b64:' + Buffer.from(value, 'utf8').toString('base64');
    if (encoded.length > 8000) throw new Error(`secret ${name} is too long for the Keychain`);
    const p = Bun.spawn(['security', '-i'], { stdin: 'pipe', stdout: 'ignore', stderr: 'pipe' });
    p.stdin.write(`add-generic-password -U -s ${SERVICE(name)} -a maeve -l "Maeve key ${name}" -w ${encoded}\n`);
    await p.stdin.end();
    const [code, err] = await Promise.all([p.exited, new Response(p.stderr).text()]);
    if (code !== 0 || err.trim()) throw new Error(`Keychain write failed for ${name} (exit ${code})`);
  },
  get(name: string): string | null {
    const r = Bun.spawnSync(['security', 'find-generic-password', '-s', SERVICE(name), '-a', 'maeve', '-w'], { stdout: 'pipe', stderr: 'ignore' });
    if (r.exitCode !== 0) return null;
    const raw = r.stdout.toString().replace(/\n$/, '');
    return raw.startsWith('b64:') ? Buffer.from(raw.slice(4), 'base64').toString('utf8') : raw;   // older items were stored raw
  },
  delete(name: string): boolean {
    return Bun.spawnSync(['security', 'delete-generic-password', '-s', SERVICE(name), '-a', 'maeve'], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0;
  },
};

// ───────────────────────────── presets (SPEC §4.16b; the app bundles the same table as connector-presets.json) ─────────────────────────────
export interface Preset {
  id: string; name: string; type: 'http' | 'sse' | 'stdio'; url?: string; command?: string; args: string[];
  env: Record<string, SecretRef>; headers: Record<string, SecretRef>; secret_names: string[]; docs_url: string;
  /** plain (non-secret) env the owner fills in */
  env_template: Record<string, string>; starter: string; description: string;
}
const npx = (pkg: string, ...rest: string[]) => ({ command: 'npx', args: ['-y', pkg, ...rest] });
// GitHub and Stripe run on the vendors' own hosted servers: the npm packages they used are archived, with no security fixes
export const PRESETS: Preset[] = [
  { id: 'notion', name: 'Notion', type: 'stdio', ...npx('@notionhq/notion-mcp-server'), env: { NOTION_TOKEN: { secret: 'NOTION_TOKEN' } }, headers: {}, secret_names: ['NOTION_TOKEN'], docs_url: 'https://github.com/makenotion/notion-mcp-server', env_template: {}, starter: 'What is on my Notion to-do list?', description: 'Notion pages and databases' },
  { id: 'github', name: 'GitHub', type: 'http', url: 'https://api.githubcopilot.com/mcp/', args: [], env: {}, headers: { Authorization: { secret: 'GITHUB_PERSONAL_ACCESS_TOKEN' } }, secret_names: ['GITHUB_PERSONAL_ACCESS_TOKEN'], docs_url: 'https://github.com/github/github-mcp-server', env_template: {}, starter: 'What pull requests are waiting on me?', description: 'GitHub repositories, issues and pull requests' },
  { id: 'linear', name: 'Linear', type: 'http', url: 'https://mcp.linear.app/mcp', args: [], env: {}, headers: {}, secret_names: [], docs_url: 'https://linear.app/docs/mcp', env_template: {}, starter: "What's assigned to me in Linear?", description: 'Linear issues and projects (signs in with OAuth)' },
  { id: 'stripe', name: 'Stripe', type: 'http', url: 'https://mcp.stripe.com', args: [], env: {}, headers: { Authorization: { secret: 'STRIPE_SECRET_KEY' } }, secret_names: ['STRIPE_SECRET_KEY'], docs_url: 'https://docs.stripe.com/mcp', env_template: {}, starter: 'Show this week’s Stripe payments', description: 'Stripe customers, payments and invoices (use a Stripe agent API key with only what Maeve needs)' },
  { id: 'shopify', name: 'Shopify', type: 'stdio', ...npx('@shopify/dev-mcp@latest'), env: {}, headers: {}, secret_names: [], docs_url: 'https://shopify.dev/docs/apps/build/devmcp', env_template: {}, starter: 'How do I add a discount to my Shopify store?', description: 'Shopify developer docs and Admin API schema' },
  { id: 'filesystem', name: 'Filesystem', type: 'stdio', ...npx('@modelcontextprotocol/server-filesystem', `${MAEVE_HOME}/artifacts`, `${MAEVE_HOME}/tools`), env: {}, headers: {}, secret_names: [], docs_url: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem', env_template: {}, starter: 'List the files in my artifacts folder', description: 'Files inside ~/Maeve (artifacts and tools only)' },
];

/** PROTOCOL §3.12 connector tool `class` (mirrors the gate's connector classification order, SPEC §4.16 / §6.2). */
export function toolClass(bare: string, meta?: { readOnly?: boolean | undefined; destructive?: boolean | undefined }): ToolClass {
  if (meta?.readOnly) return 'read';
  if (MONEY_VERB.test(bare)) return 'money';
  if (DELETE_VERB.test(bare)) return 'delete';
  if (SEND_VERB.test(bare) || (meta?.destructive && !ACTION_REMOTE.test(bare))) return 'send';
  if (ACTION_REMOTE.test(bare)) return 'action_remote';
  if (READ_VERB.test(bare)) return 'read';
  return 'ask';
}

/** One MCP round-trip against any server config (`test connection`, probes); the transport is closed afterwards. */
export async function withMcpClient<T>(cfg: McpServerConfig, fn: (client: Client) => Promise<T>, timeoutMs = 20_000): Promise<T> {
  const type = cfg.type ?? 'stdio';
  const transport =
    type === 'stdio' && 'command' in cfg ? new StdioClientTransport({ command: cfg.command, args: cfg.args ?? [], env: cfg.env ?? minimalEnv(), stderr: 'ignore' })
    : type === 'sse' && 'url' in cfg ? new SSEClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers ?? {} } })
    : type === 'http' && 'url' in cfg ? new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers ?? {} } })
    : null;
  if (!transport) throw new Error(`cannot open a client for a ${type} server`);
  const client = new Client({ name: 'maeve-core', version: VERSION });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => { await client.connect(transport); return fn(client); })(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
    await client.close().catch(() => {});
  }
}

// ───────────────────────────── rows ─────────────────────────────
interface ConnectorRow {
  name: string; type: 'http' | 'sse' | 'stdio'; url: string | null; headers: string; command: string | null; args: string; env: string; secret_names: string;
  enabled: number; owner_added: number; built_by_maeve: number; preset_id: string | null; description: string | null; last_error: string | null;
  applied_version: number; version: number; created_at: string; updated_at: string;
}
interface SecretRow { name: string; source: Secret['source']; agent_may_use: number; created_at: string; updated_at: string; last_used_at: string | null; last_used_by: string | null }

export interface SecretsApi {
  list(): Secret[];
  get(name: string): Secret | null;
  /** Keychain write (stdin) + metadata row; `secrets.updated` unless `emit: false`. */
  put(name: string, value: string, opts?: { agent_may_use?: boolean; source?: Secret['source']; emit?: boolean }): Promise<Secret>;
  patch(name: string, body: { agent_may_use: boolean }): Secret;
  /** `409 conflict` while a connector references it. */
  remove(name: string): void;
  /** Keychain read; null when missing. Server-side use only. */
  read(name: string): string | null;
}
export interface ConnectorsApi {
  presets: Preset[];
  /** owner-added + Maeve-built rows as PROTOCOL §3.12 objects (status from the row; `sessions.connectors()` merges live status). */
  list(): Connector[];
  get(name: string): Connector | null;
  create(body: CreateConnectorBody): Promise<Connector>;
  /** `enabled` applies live (`toggleMcpServer`); other fields bump `version` → `applies_at_next_session`. Rows only (built-ins are settings). */
  patch(name: string, body: z.infer<typeof PatchConnectorSchema>): Promise<Connector>;
  /** deletes the row and the Keychain items no other connector references. */
  remove(name: string): void;
  /** starts the server once in a throwaway client, lists tools, stores the tool list / `last_error`. */
  test(name: string): Promise<{ ok: true; tools: string[] } | { ok: false; error: string }>;
  /** `connector_register`: Maeve-built stdio connector row (`owner_added: 0`, `built_by_maeve: 1`). */
  register(input: ConnectorRegisterInput): Connector;
  /** session start: enabled rows → `McpServerConfig` with secrets substituted; failures become `last_error` and are skipped. */
  mcpServers(names?: string[]): Record<string, McpServerConfig>;
  /** hosts of enabled http|sse rows (gate `connectorHosts`, sandbox allowlist). */
  hosts(): string[];
  /** the sessions module feeds init tool lists so `tools[].class`/`tool_count` are live. */
  setLiveTools(name: string, tools: { name: string; readOnly?: boolean; destructive?: boolean }[]): void;
  secrets: SecretsApi;
}

const issues = (e: { issues: { path: PropertyKey[]; message: string }[] }): string => e.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
const J = <T>(s: string, fallback: T): T => { try { return JSON.parse(s) as T; } catch { return fallback; } };
const refNames = (...maps: Record<string, SecretRef>[]): string[] => [...new Set(maps.flatMap((m) => Object.values(m).flatMap((v) => (typeof v === 'object' && v ? [v.secret] : []))))];
const hostOf = (url: string | null): string | null => { try { return url ? new URL(url).host : null; } catch { return null; } };

export function createConnectors(ctx: Ctx): ConnectorsApi {
  const { db, bus } = ctx;
  const liveTools = new Map<string, ConnectorTool[]>();

  const rows = (): ConnectorRow[] => db.query<ConnectorRow, []>('SELECT * FROM connectors ORDER BY created_at').all();
  const row = (name: string): ConnectorRow | null => db.query<ConnectorRow, [string]>('SELECT * FROM connectors WHERE name = ?').get(name) ?? null;
  const secretRow = (name: string): SecretRow | null => db.query<SecretRow, [string]>('SELECT * FROM secrets WHERE name = ?').get(name) ?? null;
  const usedBy = (secret: string): string[] => rows().filter((r) => J<string[]>(r.secret_names, []).includes(secret)).map((r) => r.name);

  const secretToWire = (s: SecretRow): Secret => ({ name: s.name, used_by: usedBy(s.name), agent_may_use: s.agent_may_use === 1, created_at: s.created_at, updated_at: s.updated_at, last_used_at: s.last_used_at, source: s.source });
  const toWire = (r: ConnectorRow, modes: Record<string, string>): Connector => {
    const env = J<Record<string, SecretRef>>(r.env, {});
    const headers = J<Record<string, SecretRef>>(r.headers, {});
    const tools = liveTools.get(r.name) ?? [];
    const applied = r.applied_version >= r.version;
    const preset = PRESETS.find((p) => p.id === r.preset_id);
    return {
      name: r.name, source: r.type, type: r.type, status: !r.enabled ? 'disabled' : r.last_error ? 'failed' : applied ? 'connected' : 'pending', enabled: r.enabled === 1,
      mode: (modes[r.name] as Connector['mode']) ?? 'default', owner_added: r.owner_added === 1, built_by_maeve: r.built_by_maeve === 1, preset_id: r.preset_id,
      description: r.description, url: r.url, command: r.command, args: J<string[]>(r.args, []), env_keys: Object.keys(env), header_keys: Object.keys(headers),
      secret_names: J<string[]>(r.secret_names, []), tools, tool_count: tools.length, auth_url: null, last_error: r.last_error, applies_at_next_session: !applied,
      starter_prompt: preset?.starter ?? null, active_in_sessions: r.enabled === 1 && applied && !r.last_error, created_at: r.created_at, updated_at: r.updated_at,
    };
  };
  const list = (): Connector[] => { const modes = ctx.settings.get().connector_modes; return rows().map((r) => toWire(r, modes)); };
  const wire = (name: string): Connector => toWire(row(name)!, ctx.settings.get().connector_modes);
  const emitConnectors = (): void => {
    void (async () => {
      let items: Connector[];
      try { items = await ctx.sessions.connectors(); } catch { items = list(); }
      bus.emit('connectors.updated', { items });
    })();
  };
  const emitSecrets = (): void => void bus.emit('secrets.updated', { items: secrets.list() });

  const secrets: SecretsApi = {
    list: () => db.query<SecretRow, []>('SELECT * FROM secrets ORDER BY name').all().map(secretToWire),
    get: (name) => { const s = secretRow(name); return s ? secretToWire(s) : null; },
    async put(name, value, opts = {}) {
      if (!SECRET_NAME.test(name)) throw apiError('invalid_request', 'secret names match ^[A-Z][A-Z0-9_]{1,40}$', { field: 'name' });
      if (!value) throw apiError('invalid_request', 'value is required', { field: 'value' });
      await keychain.set(name, value);
      addSecret(value);
      const now = nowIso();
      db.query(
        `INSERT INTO secrets (name, source, agent_may_use, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET source = excluded.source, agent_may_use = COALESCE(?, secrets.agent_may_use), updated_at = excluded.updated_at`,
      ).run(name, opts.source ?? 'owner', opts.agent_may_use === false ? 0 : 1, now, now, opts.agent_may_use === undefined ? null : opts.agent_may_use ? 1 : 0);
      if (opts.emit !== false) emitSecrets();
      return secretToWire(secretRow(name)!);
    },
    patch(name, body) {
      if (!secretRow(name)) throw apiError('not_found', `No secret ${name}`);
      db.query('UPDATE secrets SET agent_may_use = ?, updated_at = ? WHERE name = ?').run(body.agent_may_use ? 1 : 0, nowIso(), name);
      emitSecrets();
      return secretToWire(secretRow(name)!);
    },
    remove(name) {
      if (!secretRow(name)) throw apiError('not_found', `No secret ${name}`);
      const refs = usedBy(name);
      if (refs.length) throw apiError('conflict', `${name} is used by ${refs.join(', ')}; remove or edit those connectors first`, { used_by: refs });
      keychain.delete(name);
      db.query('DELETE FROM secrets WHERE name = ?').run(name);
      emitSecrets();
    },
    read: (name) => keychain.get(name),
  };

  // ───────────── validation ─────────────
  const assertNameFree = (name: string): void => {
    if (!CONNECTOR_NAME.test(name)) throw apiError('invalid_request', 'connector names match ^[a-z0-9-]{2,32}$', { field: 'name' });
    if ((RESERVED_CONNECTOR_NAMES as readonly string[]).includes(name) || name.startsWith('claude')) throw apiError('conflict', `"${name}" is a built-in connector name`, { field: 'name' });
    if (row(name)) throw apiError('conflict', `connector "${name}" already exists`, { field: 'name' });
  };
  const resolveCommand = (command: string): string | null => {
    if (isAbsolute(command) || command.includes('/')) return existsSync(expandPath(command)) ? expandPath(command) : null;
    return Bun.which(command) ?? (command === 'npx' ? Bun.which('bunx') : null);
  };
  const validateShape = (c: { type: string; url: string | null; command: string | null; args: string[] }): void => {
    if (c.type === 'stdio') {
      if (!c.command) throw apiError('invalid_request', 'stdio connectors need a command', { field: 'command' });
      if (!resolveCommand(c.command)) throw apiError('invalid_request', `command not found: ${c.command}`, { field: 'command' });
      const fs = c.args.findIndex((a) => a.includes('server-filesystem'));
      if (fs >= 0) {
        for (const root of c.args.slice(fs + 1).filter((a) => !a.startsWith('-'))) {
          const abs = expandPath(root);
          if (!underMaeve(abs) || isProtected(abs)) throw apiError('invalid_request', `Filesystem roots must be inside ${MAEVE_HOME} (got ${root})`, { field: 'args' });
          if (containsProtected(abs)) throw apiError('invalid_request', `Filesystem root ${root} contains protected files (config.json, maeve.db, tls/ …); use ~/Maeve/artifacts and ~/Maeve/tools`, { field: 'args' });
        }
      }
    } else {
      let u: URL;
      try { u = new URL(c.url ?? ''); } catch { throw apiError('invalid_request', 'url must be an http(s) URL', { field: 'url' }); }
      if (!/^https?:$/.test(u.protocol)) throw apiError('invalid_request', 'url must be an http(s) URL', { field: 'url' });
    }
  };
  const assertSecretsAvailable = (names: string[], provided: Record<string, string> = {}): void => {
    for (const n of names) if (!provided[n] && !secretRow(n)) throw apiError('invalid_request', `secret ${n} has no stored value`, { field: 'secrets', secret: n });
  };

  // ───────────── resolution (session start) ─────────────
  const resolveRef = (v: SecretRef, connector: string): string => {
    if (typeof v === 'string') return v;
    const s = secretRow(v.secret);
    if (!s) throw new Error(`secret unavailable: ${v.secret}`);
    if (!s.agent_may_use) throw new Error('secret disabled');
    const value = keychain.get(v.secret);
    if (value == null) throw new Error(`secret unavailable: ${v.secret}`);
    addSecret(value);
    db.query('UPDATE secrets SET last_used_at = ?, last_used_by = ? WHERE name = ?').run(nowIso(), connector, v.secret);
    return value;
  };
  const resolveConfig = (r: ConnectorRow): McpServerConfig => {
    const sub = (m: Record<string, SecretRef>): Record<string, string> => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, resolveRef(v, r.name)]));
    // a bare token stored for an Authorization header gets its scheme: owners paste the key, servers want `Bearer <key>`
    const auth = (h: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(h).map(([k, v]) => [k, /^authorization$/i.test(k) && !/\s/.test(v.trim()) ? `Bearer ${v.trim()}` : v]));
    if (r.type === 'stdio') {
      const command = resolveCommand(r.command ?? '');
      if (!command) throw new Error(`command not found: ${r.command}`);
      let args = J<string[]>(r.args, []);
      // the filesystem server would expand `~/Maeve` against $HOME, not MAEVE_HOME: hand it the resolved roots
      const fsAt = args.findIndex((a) => a.includes('server-filesystem'));
      if (fsAt >= 0) args = args.map((a, i) => (i > fsAt && !a.startsWith('-') ? expandPath(a) : a));
      // stdio connectors get MINIMAL_ENV + only their declared env (SPEC §5)
      return { type: 'stdio', command, args: r.command === 'npx' && command.endsWith('bunx') ? args.filter((a) => a !== '-y') : args, env: { ...minimalEnv(), ...sub(J(r.env, {})) } };
    }
    return { type: r.type, url: r.url ?? '', headers: auth(sub(J(r.headers, {}))) };
  };
  const setError = (name: string, error: string | null): void => void db.query('UPDATE connectors SET last_error = ?, updated_at = ? WHERE name = ?').run(error, nowIso(), name);

  const api: ConnectorsApi = {
    presets: PRESETS,
    secrets,
    list,
    get: (name) => (row(name) ? wire(name) : null),
    async create(body) {
      const parsed = CreateConnectorSchema.safeParse(body);
      if (!parsed.success) throw apiError('invalid_request', issues(parsed.error), { field: String(parsed.error.issues[0]?.path[0] ?? 'body') });
      const c = parsed.data;
      assertNameFree(c.name);
      const preset = c.preset_id ? PRESETS.find((p) => p.id === c.preset_id) : undefined;
      const url = c.url ?? preset?.url ?? null;
      const command = c.command ?? preset?.command ?? null;
      const args = c.args ?? preset?.args ?? [];
      const env = c.env ?? preset?.env ?? {};
      const headers = c.headers ?? preset?.headers ?? {};
      validateShape({ type: c.type, url, command, args });
      const secretNames = refNames(env, headers);
      assertSecretsAvailable(secretNames, c.secrets);
      for (const [n, v] of Object.entries(c.secrets ?? {})) await secrets.put(n, v, { source: 'owner', emit: false });
      const now = nowIso();
      db.query(
        `INSERT INTO connectors (name, type, url, headers, command, args, env, secret_names, enabled, owner_added, built_by_maeve, preset_id, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 0, ?, ?, ?, ?)`,
      ).run(c.name, c.type, url, JSON.stringify(headers), command, JSON.stringify(args), JSON.stringify(env), JSON.stringify(secretNames), c.preset_id ?? null, `${preset?.name ?? c.name} (added by you)`, now, now);
      if (Object.keys(c.secrets ?? {}).length) emitSecrets();
      // Claude Code remembers a switched-off server per folder, also after the connector is removed: one added again under the same
      // name would stay dead in every session. Switching it on clears that, and running chats get it at once.
      // ponytail: not for connector_register, which runs inside a turn; a Maeve-built one re-registered after removal needs an off/on in Settings
      ctx.sessions.toggleMcpServer(c.name, true).catch(() => { /* applies at the next session start */ });
      emitConnectors();
      return wire(c.name);
    },
    async patch(name, body) {
      const parsed = PatchConnectorSchema.safeParse(body);
      if (!parsed.success) throw apiError('invalid_request', issues(parsed.error), { field: String(parsed.error.issues[0]?.path[0] ?? 'body') });
      const r = row(name);
      if (!r) {
        if ((RESERVED_CONNECTOR_NAMES as readonly string[]).includes(name) || name.startsWith('claude.ai ')) throw apiError('forbidden', 'Built-in and claude.ai connectors are toggled through settings.connectors_disabled');
        throw apiError('not_found', `No connector "${name}"`);
      }
      const p = parsed.data;
      const url = p.url ?? r.url;
      const command = p.command ?? r.command;
      const args = p.args ?? J<string[]>(r.args, []);
      const env = p.env ?? J<Record<string, SecretRef>>(r.env, {});
      const headers = p.headers ?? J<Record<string, SecretRef>>(r.headers, {});
      const structural = p.url !== undefined || p.command !== undefined || p.args !== undefined || p.env !== undefined || p.headers !== undefined;
      if (structural) validateShape({ type: r.type, url, command, args });
      const secretNames = refNames(env, headers);
      assertSecretsAvailable(secretNames, p.secrets);
      for (const [n, v] of Object.entries(p.secrets ?? {})) await secrets.put(n, v, { source: 'owner', emit: false });
      db.query(
        'UPDATE connectors SET url = ?, command = ?, args = ?, env = ?, headers = ?, secret_names = ?, enabled = ?, version = version + ?, last_error = CASE WHEN ? THEN NULL ELSE last_error END, updated_at = ? WHERE name = ?',
      ).run(url, command, JSON.stringify(args), JSON.stringify(env), JSON.stringify(headers), JSON.stringify(secretNames), p.enabled === undefined ? r.enabled : p.enabled ? 1 : 0, structural ? 1 : 0, structural ? 1 : 0, nowIso(), name);
      if (p.enabled !== undefined && (p.enabled ? 1 : 0) !== r.enabled) ctx.sessions.toggleMcpServer(name, p.enabled).catch(() => { /* applies at the next session start */ });
      if (Object.keys(p.secrets ?? {}).length) emitSecrets();
      emitConnectors();
      return wire(name);
    },
    remove(name) {
      const r = row(name);
      if (!r) {
        if ((RESERVED_CONNECTOR_NAMES as readonly string[]).includes(name) || name.startsWith('claude.ai ')) throw apiError('forbidden', 'Only owner-added and Maeve-built connectors can be removed');
        throw apiError('not_found', `No connector "${name}"`);
      }
      db.query('DELETE FROM connectors WHERE name = ?').run(name);
      liveTools.delete(name);
      let secretsChanged = false;
      for (const s of J<string[]>(r.secret_names, [])) {
        if (usedBy(s).length) continue;
        keychain.delete(s);
        db.query('DELETE FROM secrets WHERE name = ?').run(s);
        secretsChanged = true;
      }
      ctx.sessions.toggleMcpServer(name, false).catch(() => {});
      if (secretsChanged) emitSecrets();
      emitConnectors();
    },
    async test(name) {
      const r = row(name);
      if (!r) throw apiError('not_found', `No connector "${name}"`);
      try {
        const cfg = resolveConfig(r);
        const listed = await withMcpClient(cfg, async (c) => (await c.listTools()).tools);
        api.setLiveTools(name, listed.map((t) => ({ name: t.name, readOnly: t.annotations?.readOnlyHint, destructive: t.annotations?.destructiveHint })));
        setError(name, null);
        emitConnectors();
        return { ok: true, tools: listed.map((t) => t.name) };
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        setError(name, error);
        emitConnectors();
        return { ok: false, error };
      }
    },
    register(input) {
      assertNameFree(input.name);
      validateShape({ type: 'stdio', url: null, command: input.command, args: input.args });
      assertSecretsAvailable(input.env_secret_names);
      const env = Object.fromEntries(input.env_secret_names.map((n) => [n, { secret: n }]));
      const now = nowIso();
      db.query(
        `INSERT INTO connectors (name, type, url, headers, command, args, env, secret_names, enabled, owner_added, built_by_maeve, preset_id, description, created_at, updated_at)
         VALUES (?, 'stdio', NULL, '{}', ?, ?, ?, ?, 1, 0, 1, NULL, ?, ?, ?)`,
      ).run(input.name, input.command, JSON.stringify(input.args), JSON.stringify(env), JSON.stringify(input.env_secret_names), `${input.name} (built by ${ctx.settings.get().agent_name})`, now, now);
      emitConnectors();
      return wire(input.name);
    },
    mcpServers(names) {
      const out: Record<string, McpServerConfig> = {};
      let changed = false;
      for (const r of rows()) {
        if (!r.enabled || (names && !names.includes(r.name))) continue;
        try {
          out[r.name] = resolveConfig(r);
          if (r.last_error !== null || r.applied_version !== r.version) {
            db.query('UPDATE connectors SET last_error = NULL, applied_version = version WHERE name = ?').run(r.name);
            changed = true;
          }
        } catch (e) {
          const error = e instanceof Error ? e.message : String(e);
          if (r.last_error !== error) { setError(r.name, error); changed = true; }
          console.warn(`[connectors] ${r.name} skipped: ${error}`);
        }
      }
      if (changed) emitConnectors();
      return out;
    },
    hosts: () => rows().filter((r) => r.enabled && r.type !== 'stdio').map((r) => hostOf(r.url)).filter((h): h is string => !!h),
    setLiveTools(name, tools) {
      liveTools.set(name, tools.map((t) => ({ name: t.name, wire: `mcp__${name}__${t.name}`, class: toolClass(t.name, t) })));
    },
  };
  return api;
}
