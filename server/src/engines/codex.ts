// engines/codex.ts — a second engine: the owner's ChatGPT subscription through the Codex agent (`codex exec --json`).
// It presents the small part of the Claude Agent SDK's `Query` that the session manager uses, and speaks the same message
// shapes (init, assistant text, result), so chats, turns, stop and background runs work unchanged.
// A live chat talks to one long-lived `codex app-server` (JSON-RPC on stdio): replies stream as they are written.
// A background run is one `codex exec` (it needs an answer schema and a step limit, and nobody watches it type).
// Ceilings, each with its upgrade path:
//  - Maeve's tools reach Codex through engines/bridge.ts (gated, with approval cards). Codex's own shell and file tools run in
//    its sandbox (the workspace minus Maeve's protected files, nothing else on the Mac, no network) and are not shown as approval cards.
//  - the app-server protocol is marked experimental by Codex: if a release changes it, the live chat reports the error
//    and background runs keep working; `liveQuery` is the only place that speaks it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

const BIN_DIRS = [join(homedir(), '.bun', 'bin'), join(homedir(), '.local', 'bin'), join(homedir(), '.npm-global', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
export const codexBin = (): string | null => Bun.which('codex', { PATH: [...BIN_DIRS, process.env.PATH ?? ''].join(':') });

export function codexLogin(bin = codexBin()): { installed: boolean; logged_in: boolean } {
  if (!bin) return { installed: false, logged_in: false };
  return { installed: true, logged_in: Bun.spawnSync([bin, 'login', 'status'], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0 };
}

/** The models the subscription offers: Codex keeps this file fresh itself. */
export function codexModels(file = join(homedir(), '.codex', 'models_cache.json')): { id: string; label: string; description: string; default: boolean }[] {
  try {
    const models = (JSON.parse(readFileSync(file, 'utf8')) as { models?: { slug: string; display_name?: string; description?: string; visibility?: string }[] }).models ?? [];
    return models.filter((m) => m.visibility === 'list').map((m) => ({ id: m.slug, label: m.display_name ?? m.slug, description: m.description ?? '', default: false }));
  } catch { return []; }
}

export interface CodexOptions {
  cwd: string; model?: string; resume?: string | null; env?: Record<string, string>;
  /** Said once, before the first message of a new session (who the agent is). */
  preface?: string;
  /** Maeve's tool servers (engines/bridge.ts): name → loopback MCP URL, and the bearer token they expect. */
  mcp?: Record<string, string>;
  mcpToken?: string;
  /** Workspace-relative paths (globs allowed) Codex's own shell may not read or write. */
  deny?: string[];
  /** Workspace-relative paths it may read but not write (changed through Maeve's own gated tools instead). */
  readOnly?: string[];
  /** Said before every message (the owner's current settings). */
  context?: () => string;
  /** Do not keep the session on disk (one-off background runs). */
  ephemeral?: boolean;
  /** Stop a turn that runs longer than this. */
  timeoutMs?: number;
  /** Stop a turn after this many steps (commands, tool calls, messages): a background run's turn limit. */
  maxSteps?: number;
  /** Called once when the session ends. */
  onClose?: () => void;
  /** JSON Schema of the final answer (background runs). */
  schema?: unknown;
  /** Use `codex exec` even for a chat (tests with a stand-in binary). */
  exec?: boolean;
  bin?: string;
}

const textOf = (m: SDKUserMessage): string => {
  const c = m.message.content;
  return typeof c === 'string' ? c : c.map((b) => (b.type === 'text' ? b.text : '')).join('\n').trim();
};

/** Images the owner attached, as files Codex can open (`--image`). */
export function imagesOf(m: SDKUserMessage, dir: string): string[] {
  const c = m.message.content;
  if (typeof c === 'string') return [];
  return c.flatMap((b, i) => {
    if (b.type !== 'image' || b.source.type !== 'base64') return [];
    const file = join(dir, `image-${i}.${b.source.media_type.split('/')[1] ?? 'png'}`);
    writeFileSync(file, Buffer.from(b.source.data, 'base64'));
    return [file];
  });
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
/** OpenAI's structured output wants every object closed and every property required; an optional one becomes "or null". */
export function strictSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(strictSchema);
  if (!isObj(schema)) return schema;
  const out: Json = {};
  for (const [k, v] of Object.entries(schema)) out[k] = k === 'properties' && isObj(v) ? v : strictSchema(v);
  if (isObj(schema.properties)) {
    const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
    out.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, required.has(k) ? strictSchema(v) : { anyOf: [strictSchema(v), { type: 'null' }] }]));
    out.required = Object.keys(schema.properties);
    out.additionalProperties = false;
  }
  return out;
}
/** The other way: a null where the real schema had an optional property means "left out". */
export function dropNulls(value: unknown, schema: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => dropNulls(v, isObj(schema) ? schema.items : undefined));
  if (!isObj(value) || !isObj(schema)) return value;
  const props = isObj(schema.properties) ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  return Object.fromEntries(Object.entries(value).filter(([k, v]) => !(v === null && !required.has(k))).map(([k, v]) => [k, dropNulls(v, props[k])]));
}

/** The settings every Codex process gets, as `-c` overrides: no prompts of its own, Maeve's tool servers, the confined sandbox. */
function configArgs(o: CodexOptions): string[] {
  // the yield time: Codex hands a tool call that runs past 30 s back to the model, which then gives up on an approval card
  // the owner has not answered yet; 30 min matches the bridge's own limit
  // hooks, plugins and ChatGPT's own app connectors would run commands and tools outside Maeve's gate
  const args = ['--disable', 'hooks', '--disable', 'plugins', '--disable', 'apps', '-c', 'approval_policy="never"', '-c', 'features.code_mode.default_exec_yield_time_ms=1800000'];
  for (const [name, url] of Object.entries(o.mcp ?? {})) {
    // Codex's own tool prompt is off for these servers: the bridge behind the URL is the gate (and shows the owner's cards)
    args.push('-c', `mcp_servers.${name}.url="${url}"`, '-c', `mcp_servers.${name}.bearer_token_env_var="MAEVE_BRIDGE_TOKEN"`, '-c', `mcp_servers.${name}.tool_timeout_sec=1800`, '-c', `mcp_servers.${name}.default_tools_approval_mode="approve"`);
  }
  // Codex's own shell and file tools: the workspace, minus what Maeve protects, and nothing else on the Mac; no network.
  // Sent to every process, so a resumed thread cannot fall back to a wider stored policy.
  const q = (s: string) => JSON.stringify(s);
  const roots = [`"."="write"`, ...(o.readOnly ?? []).map((p) => `${q(p)}="read"`), ...(o.deny ?? []).map((p) => `${q(p)}="deny"`)].join(', ');
  args.push('-c', 'default_permissions="maeve"', '-c', `permissions.maeve.filesystem={":minimal"="read", ":tmpdir"="write", ":workspace_roots"={${roots}}}`);
  return args;
}

/** The app server has no `--ignore-user-config`, and a private Codex home cannot be used (it does not find saved
 * conversations through linked folders). So the owner's own tool servers are switched off one by one: they are the part
 * of their Codex setup that Maeve's gate would never see. Their model and style settings are overridden per thread. */
export function userServersOff(keep: string[], file = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'config.toml')): string[] {
  let names: string[] = [];
  try { names = Object.keys((Bun.TOML.parse(readFileSync(file, 'utf8')) as { mcp_servers?: Record<string, unknown> }).mcp_servers ?? {}); } catch { /* no config, or not TOML */ }
  return names.filter((n) => !keep.includes(n) && /^[A-Za-z0-9_-]+$/.test(n)).flatMap((n) => ['-c', `mcp_servers.${n}.enabled=false`]);
}

type Rpc = { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message?: string } };

/** A live chat: one `codex app-server`, one thread, a turn per owner message, text streamed as it is written. */
function liveQuery(prompt: AsyncIterable<SDKUserMessage>, o: CodexOptions): Query {
  const bin = o.bin ?? codexBin();
  let session = o.resume ?? null;
  let model = o.model;
  let child: ReturnType<typeof Bun.spawn> | null = null;
  let loaded = false;      // the thread is open in the running app server
  let fresh = false;       // …and was started just now (the preface has not been said)
  let turnId: string | null = null;
  let closed = false; let aborted = false; let announced: string | null = null;
  let nextId = 0;
  const waiters = new Map<number, (m: Rpc) => void>();
  const inbox: Rpc[] = [];
  let wake: (() => void) | null = null;
  const push = (m: Rpc) => { inbox.push(m); wake?.(); };
  const next = async (): Promise<Rpc> => { while (!inbox.length) await new Promise<void>((r) => { wake = r; }); return inbox.shift()!; };
  const write = (m: Rpc) => { try { (child?.stdin as import('bun').FileSink | undefined)?.write(`${JSON.stringify(m)}\n`); } catch { /* the process is gone: the reader reports it */ } };
  const call = (method: string, params: Record<string, unknown>): Promise<Rpc> => new Promise((resolve) => { const id = ++nextId; waiters.set(id, resolve); write({ id, method, params }); });

  function start(): void {
    const c = Bun.spawn([bin!, 'app-server', ...configArgs(o), ...userServersOff(Object.keys(o.mcp ?? {}))], {
      cwd: o.cwd, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore',
      env: { ...(o.env ?? process.env), ...(o.mcpToken ? { MAEVE_BRIDGE_TOKEN: o.mcpToken } : {}) },
    });
    child = c; loaded = false;
    void (async () => {
      const decoder = new TextDecoder(); let buf = '';
      try {
        for await (const chunk of c.stdout as ReadableStream<Uint8Array>) {
          buf += decoder.decode(chunk, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
            if (!line.startsWith('{')) continue;
            let m: Rpc;
            try { m = JSON.parse(line); } catch { continue; }
            if (m.id !== undefined && !m.method) { waiters.get(m.id)?.(m); waiters.delete(m.id); }
            // a question from Codex (run this command? apply this patch?): never here, the sandbox and Maeve's gate decide
            else if (m.id !== undefined) write({ id: m.id, error: { code: -32601, message: 'not available' } } as Rpc);
            else push(m);
          }
        }
      } catch { /* closed */ }
      if (child === c) { child = null; loaded = false; }
      for (const w of waiters.values()) w({ error: { message: 'Codex stopped unexpectedly' } });
      waiters.clear();
      push({ method: 'exit' });
    })();
  }

  /** Opens the thread in a running app server: resumes the saved one, or starts a new one when there is none (or Codex lost it). */
  async function open(): Promise<string | null> {
    if (!child) {
      start();
      const init = await call('initialize', { clientInfo: { name: 'maeve', title: 'Maeve', version: '1' } });
      if (init.error) return init.error.message ?? 'Codex did not start';
      write({ method: 'initialized' });
    }
    if (loaded) return null;
    if (session) {
      const r = await call('thread/resume', { threadId: session, cwd: o.cwd, ...(model ? { model } : {}) });
      if (!r.error) { loaded = true; fresh = false; return null; }
      if (!/no rollout found/i.test(r.error.message ?? '')) return r.error.message ?? 'Could not reopen the conversation';
      session = null;   // Codex no longer has it (its history was cleared): a new conversation, same message
    }
    const r = await call('thread/start', { cwd: o.cwd, ...(model ? { model } : {}) });
    const id = (r.result?.thread as { id?: string } | undefined)?.id;
    if (r.error || !id) return r.error?.message ?? 'Could not start a conversation';
    session = id; loaded = true; fresh = true;
    return null;
  }

  const stop = () => {
    aborted = true;
    if (child && session && turnId) write({ id: ++nextId, method: 'turn/interrupt', params: { threadId: session, turnId } });
    const c = child;
    // an interrupt that is not honoured in 3 s: end the process; the next message starts a new one and resumes the thread
    if (c) setTimeout(() => { if (child === c && turnId) c.kill('SIGKILL'); }, 3000).unref();
  };

  async function* turn(m: SDKUserMessage): AsyncGenerator<SDKMessage> {
    const started = Date.now();
    aborted = false;
    const result = (extra: Record<string, unknown>) => ({
      type: 'result', subtype: 'success', is_error: false, result: '', errors: [], total_cost_usd: 0, num_turns: 1, duration_ms: Date.now() - started,
      session_id: session ?? '', terminal_reason: aborted ? 'aborted' : undefined, ...extra,
    }) as unknown as SDKMessage;
    const stream = (event: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type: 'stream_event', event, parent_tool_use_id: null, ...extra }) as unknown as SDKMessage;
    if (!bin) { yield result({ is_error: true, result: 'The codex command is not installed.' }); return; }
    yield stream({ type: 'message_start' }, { user_message_uuids: m.uuid ? [m.uuid] : [] });
    const failedToOpen = await open();
    if (failedToOpen) { yield result({ is_error: true, result: failedToOpen }); return; }
    if (announced !== session) { announced = session; yield { type: 'system', subtype: 'init', session_id: session, model: model ?? 'codex', claude_code_version: 'codex', apiKeySource: 'none', capabilities: [] } as unknown as SDKMessage; }
    let dir: string | null = null;
    try {
      const images = typeof m.message.content !== 'string' && m.message.content.some((b) => b.type === 'image') ? imagesOf(m, (dir = mkdtempSync(join(tmpdir(), 'maeve-codex-')))) : [];
      const context = o.context?.();
      const text = [fresh && o.preface ? `${o.preface}\n\n---` : '', context ? `[Current settings]\n${context}\n\n---` : '', textOf(m)].filter(Boolean).join('\n\n');
      fresh = false;
      inbox.length = 0;   // whatever arrived between turns (status, rate limits) is not this turn's
      turnId = null;
      const begun = await call('turn/start', { threadId: session, input: [{ type: 'text', text }, ...images.map((path) => ({ type: 'localImage', path }))], ...(model ? { model } : {}) });
      turnId = (begun.result?.turn as { id?: string } | undefined)?.id ?? null;
      if (begun.error || !turnId) { yield result({ is_error: true, result: begun.error?.message ?? 'Codex did not start the turn' }); return; }
      if (aborted) stop();   // Stop arrived while the turn was being started
      let last = ''; let note: string | null = null; let open_ = ''; let index = -1;
      for (;;) {
        const ev = await next();
        const p = (ev.params ?? {}) as { turnId?: string; delta?: string; itemId?: string; item?: { type?: string; text?: string; id?: string }; turn?: { id?: string; status?: string; error?: { message?: string } | null }; error?: { message?: string }; message?: string };
        if (ev.method === 'exit') { turnId = null; yield result(aborted ? { is_error: true, result: 'Stopped' } : { is_error: true, result: note ?? 'Codex stopped unexpectedly' }); return; }
        if (p.turnId && p.turnId !== turnId) continue;
        if (ev.method === 'item/agentMessage/delta' && p.delta) {
          if (open_ !== p.itemId) { open_ = p.itemId ?? ''; yield stream({ type: 'content_block_start', index: ++index, content_block: { type: 'text', text: '' } }); }
          yield stream({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: p.delta } });
        } else if (ev.method === 'item/completed' && p.item?.type === 'agentMessage' && p.item.text) {
          last = p.item.text; open_ = '';
          yield { type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: last }] } } as unknown as SDKMessage;
        } else if (ev.method === 'error') note = p.error?.message ?? p.message ?? note;
        else if (ev.method === 'turn/completed' && (!p.turn?.id || p.turn.id === turnId)) {
          turnId = null;
          // `terminal_reason` tells the chat it was stopped
          if (aborted || p.turn?.status === 'interrupted') { aborted = true; yield result({ is_error: true, result: 'Stopped' }); return; }
          if (p.turn?.status === 'failed' || (!last && note)) { yield result({ is_error: true, result: p.turn?.error?.message ?? note ?? 'The turn failed' }); return; }
          yield result({ result: last });
          return;
        }
      }
    } finally {
      turnId = null;
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  }

  const end = () => {
    if (closed) return;
    closed = true;
    const c = child; child = null;
    c?.kill('SIGTERM');
    o.onClose?.();
  };
  async function* run(): AsyncGenerator<SDKMessage> {
    try {
      for await (const m of prompt) {
        if (closed) return;
        yield* turn(m);
      }
    } finally { end(); }   // however the session ends, its app server and tool bridge go with it
  }
  const gen = run();
  const noop = async () => {};
  return Object.assign(gen, {
    interrupt: async () => stop(),
    close: () => { stop(); end(); void gen.return(undefined); },
    initializationResult: async () => ({}),
    setModel: async (m?: string) => { model = m; },
    supportedModels: async () => [],
    mcpServerStatus: async () => [],
    applyFlagSettings: noop, setMcpServers: async () => ({ added: [], removed: [], errors: {} }), toggleMcpServer: noop, reconnectMcpServer: noop,
  }) as unknown as Query;
}

export function codexQuery(prompt: string | AsyncIterable<SDKUserMessage>, o: CodexOptions): Query {
  if (typeof prompt !== 'string' && !o.exec) return liveQuery(prompt, o);
  const bin = o.bin ?? codexBin();
  let session = o.resume ?? null;
  let model = o.model;
  let child: ReturnType<typeof Bun.spawn> | null = null;
  let closed = false;
  let aborted = false;
  let announced: string | null = null;
  const stop = () => {
    aborted = true;
    const c = child;
    c?.kill('SIGINT');
    if (c) setTimeout(() => { if (child === c) c.kill('SIGKILL'); }, 3000).unref();
  };
  const config = configArgs(o);

  async function* turn(text: string, uuid: string | null, message?: SDKUserMessage, retried = false): AsyncGenerator<SDKMessage> {
    const started = Date.now();
    aborted = false;
    const result = (extra: Record<string, unknown>) => ({
      type: 'result', subtype: 'success', is_error: false, result: '', errors: [], total_cost_usd: 0, num_turns: 1, duration_ms: Date.now() - started,
      session_id: session ?? '', terminal_reason: aborted ? 'aborted' : undefined, ...extra,
    }) as unknown as SDKMessage;
    if (!bin) { yield result({ is_error: true, result: 'The codex command is not installed.' }); return; }
    if (!retried) yield { type: 'stream_event', event: { type: 'message_start' }, user_message_uuids: uuid ? [uuid] : [], parent_tool_use_id: null } as unknown as SDKMessage;
    let dir: string | null = null;
    // `--ignore-user-config`: the owner's own Codex setup may add tool servers Maeve's gate would never see
    const args = ['exec', ...(session ? ['resume'] : []), '--json', '--skip-git-repo-check', '--ignore-user-config', ...(model ? ['-m', model] : []), ...config];
    if (!session) args.push('-C', o.cwd);
    if (o.ephemeral) args.push('--ephemeral');
    const scratch = () => (dir ??= mkdtempSync(join(tmpdir(), 'maeve-codex-')));
    if (message && typeof message.message.content !== 'string' && message.message.content.some((b) => b.type === 'image')) for (const f of imagesOf(message, scratch())) args.push(`--image=${f}`);
    if (o.schema) { scratch(); writeFileSync(join(dir!, 'schema.json'), JSON.stringify(strictSchema(o.schema))); args.push('--output-schema', join(dir!, 'schema.json')); }
    if (session) args.push(session);
    args.push('-');   // the message goes in on stdin: never in argv, never cut by a leading dash
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
    // only the allowlisted environment: the server's own keys and tokens stay out of the other agent's process
    child = Bun.spawn([bin, ...args], { cwd: o.cwd, env: { ...(o.env ?? process.env), ...(o.mcpToken ? { MAEVE_BRIDGE_TOKEN: o.mcpToken } : {}) }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    if (o.timeoutMs) timer = setTimeout(() => { timedOut = true; stop(); }, o.timeoutMs);
    const stdin = child.stdin as import('bun').FileSink;
    const context = o.context?.();
    stdin.write([!session && o.preface ? `${o.preface}\n\n---` : '', context ? `[Current settings]\n${context}\n\n---` : '', text].filter(Boolean).join('\n\n'));
    await stdin.end();
    const errText = new Response(child.stderr as ReadableStream).text();
    let steps = 0; let overrun = false;
    let last = ''; let failed: string | null = null; let note: string | null = null; let done = false; let buf = '';
    const decoder = new TextDecoder();
    const lines = async function* (): AsyncGenerator<string> {
      for await (const chunk of child!.stdout as ReadableStream<Uint8Array>) {
        buf += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); yield line; }
      }
      if (buf.trim()) yield buf.trim();   // a last line without its newline
    };
    for await (const line of lines()) {
      {
        if (!line.startsWith('{')) continue;
        let ev: { type?: string; thread_id?: string; item?: { type?: string; text?: string; message?: string }; error?: { message?: string }; message?: string };
        try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === 'item.completed' && ev.item?.type !== 'reasoning' && o.maxSteps && ++steps > o.maxSteps && !overrun) { overrun = true; stop(); }
        if (ev.type === 'thread.started' && ev.thread_id) {
          session = ev.thread_id;
          if (announced !== session) { announced = session; yield { type: 'system', subtype: 'init', session_id: session, model: model ?? 'codex', claude_code_version: 'codex', apiKeySource: 'none', capabilities: [] } as unknown as SDKMessage; }
        } else if (ev.type === 'item.completed' && ev.item?.type === 'agent_message' && ev.item.text) {
          last = ev.item.text;
          yield { type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: last }] } } as unknown as SDKMessage;
        } else if (ev.type === 'turn.failed') failed = ev.error?.message ?? 'The turn failed';
        // `error` events and items are also warnings (a changed model on resume): they only explain a turn that did not complete
        else if (ev.type === 'error' || (ev.type === 'item.completed' && ev.item?.type === 'error')) note = ev.message ?? ev.item?.message ?? note;
        else if (ev.type === 'turn.completed') done = true;
      }
    }
    const code = await child.exited;
    child = null;
    if (overrun) { yield result({ is_error: true, result: `Stopped after ${o.maxSteps} steps without finishing.`, terminal_reason: undefined }); return; }
    if (timedOut) { yield result({ is_error: true, result: 'Took too long and was stopped.', terminal_reason: undefined }); return; }
    // `terminal_reason` tells a live chat it was stopped; `is_error` keeps a background run from counting as completed
    if (aborted) { yield result({ is_error: true, result: 'Stopped' }); return; }
    if (done && !last && note) failed = note;   // nothing was said and Codex complained: not a success
    if (failed || !done) {
      const why = failed ?? note ?? ((await errText).trim().split('\n').pop() || `codex exited with code ${code}`);
      // Codex no longer has the conversation (its history was cleared): start a new one with the same message, once
      if (session && !retried && /no rollout found/i.test(why)) { session = null; yield* turn(text, uuid, message, true); return; }
      yield result({ is_error: true, result: why });
      return;
    }
    let structured: unknown;
    if (o.schema) { try { structured = dropNulls(JSON.parse(last), o.schema); } catch { /* not JSON: the caller sees no output */ } }
    yield result({ result: last, structured_output: structured });
    } finally {
      if (timer) clearTimeout(timer);
      if (child) { child.kill('SIGKILL'); child = null; }
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  }

  async function* run(): AsyncGenerator<SDKMessage> {
    try {
      if (typeof prompt === 'string') { yield* turn(prompt, null); return; }
      for await (const m of prompt) {
        if (closed) return;
        yield* turn(textOf(m), m.uuid ?? null, m);
      }
    } finally { if (!closed) { closed = true; o.onClose?.(); } }   // however the session ends, its tool bridge goes with it
  }
  const gen = run();
  const noop = async () => {};
  return Object.assign(gen, {
    interrupt: async () => stop(),
    close: () => { if (closed) return; closed = true; stop(); void gen.return(undefined); o.onClose?.(); },
    initializationResult: async () => ({}),
    setModel: async (m?: string) => { model = m; },
    supportedModels: async () => [],
    mcpServerStatus: async () => [],
    applyFlagSettings: noop, setMcpServers: async () => ({ added: [], removed: [], errors: {} }), toggleMcpServer: noop, reconnectMcpServer: noop,
  }) as unknown as Query;
}

