// engines/gemini.ts — a third engine: the owner's Google account through the Gemini CLI (`gemini -p -o stream-json`).
// Same contract as engines/codex.ts: the small part of the Claude Agent SDK's `Query` the session manager uses, and the
// same message shapes (init, streamed text, assistant text, result).
// ponytail: one `gemini` process per turn, resumed by session id. Ceilings, each with its upgrade path:
//  - Maeve's tools, connectors and approval cards reach Gemini through engines/bridge.ts (a settings file names the
//    loopback endpoints). Gemini's own shell commands that would need approval are refused by the CLI.
//  - images in a message are not passed on (`@file` references in the prompt).
//  - a structured answer is asked for in words and parsed, not enforced (the CLI has no output-schema flag).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { imagesOf } from './codex.ts';

const BIN_DIRS = [join(homedir(), '.bun', 'bin'), join(homedir(), '.local', 'bin'), join(homedir(), '.npm-global', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
export const geminiBin = (): string | null => Bun.which('gemini', { PATH: [...BIN_DIRS, process.env.PATH ?? ''].join(':') });

/** Signed in with Google = the CLI's cached credentials file exists (it has no `login status` command). */
export function geminiLogin(bin = geminiBin(), creds = join(process.env.GEMINI_CLI_HOME ?? homedir(), '.gemini', 'oauth_creds.json')): { installed: boolean; logged_in: boolean } {
  if (!bin) return { installed: false, logged_in: false };
  return { installed: true, logged_in: existsSync(creds) };
}

/** `gemini --list-models` prints "id (label)" lines, each optionally followed by an indented "Description:" line. */
export function geminiModels(bin = geminiBin()): { id: string; label: string; description: string; default: boolean }[] {
  if (!bin) return [];
  const out = Bun.spawnSync([bin, '--list-models'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString();
  const rows: { id: string; label: string; description: string; default: boolean }[] = [];
  for (const line of out.split('\n')) {
    const m = /^(\S+) \((.+)\)$/.exec(line);
    if (m) rows.push({ id: m[1]!, label: m[2]!, description: '', default: m[1] === 'auto' });
    else if (rows.length && line.startsWith('  Description:')) rows.at(-1)!.description = line.slice(14).trim();
  }
  return rows;
}

export interface GeminiOptions {
  cwd: string; model?: string; resume?: string | null; env?: Record<string, string>;
  /** Said once, before the first message of a new session (who the agent is). */
  preface?: string;
  /** JSON Schema of the final answer (background runs). */
  schema?: unknown;
  /** Maeve's tool servers, as loopback MCP endpoints (engines/bridge.ts) and the token they require. */
  mcp?: Record<string, string>;
  mcpToken?: string;
  /** Called once when the session is closed (the bridge is shut with it). */
  onClose?: () => void;
  bin?: string;
}

/** A private Gemini home that points the CLI at the bridge; returns the folder to pass as GEMINI_CLI_HOME.
 * `trust`: the CLI does not ask, because Maeve's gate already does.
 * ponytail: the CLI takes tool servers only from settings files, and refuses a system file it does not find owned by root,
 * so each session gets its own home: the owner's settings plus the bridge, and links to everything else in ~/.gemini
 * (login, chat history). If the CLI ever replaces the login file instead of rewriting it, a refreshed login stays in the
 * private home and is lost with it; the owner's own file still holds a working one. */
export function bridgeHome(mcp: Record<string, string>, token: string, real = join(process.env.GEMINI_CLI_HOME ?? homedir(), '.gemini')): string {
  const home = mkdtempSync(join(tmpdir(), 'maeve-gemini-'));   // 0700, so the token in the file is the owner's only
  const dir = join(home, '.gemini');
  mkdirSync(dir);
  if (existsSync(real)) for (const name of readdirSync(real)) if (name !== 'settings.json') symlinkSync(join(real, name), join(dir, name));
  let own: Record<string, unknown> = {};
  try { own = JSON.parse(readFileSync(join(real, 'settings.json'), 'utf8')); } catch { /* none, or not JSON */ }
  const servers = Object.fromEntries(Object.entries(mcp).map(([name, httpUrl]) => [name, { httpUrl, headers: { Authorization: `Bearer ${token}` }, trust: true, timeout: 30 * 60_000 }]));
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...own, mcpServers: servers }), { mode: 0o600 });
  return home;
}

const textOf = (m: SDKUserMessage): string => {
  const c = m.message.content;
  return typeof c === 'string' ? c : c.map((b) => (b.type === 'text' ? b.text : '')).join('\n').trim();
};

export function geminiQuery(prompt: string | AsyncIterable<SDKUserMessage>, o: GeminiOptions): Query {
  const bin = o.bin ?? geminiBin();
  let session = o.resume ?? null;
  let model = o.model;
  let child: ReturnType<typeof Bun.spawn> | null = null;
  let closed = false;
  let aborted = false;
  let announced: string | null = null;
  const stop = () => { aborted = true; child?.kill('SIGINT'); };
  const settings = o.mcp && o.mcpToken && Object.keys(o.mcp).length ? bridgeHome(o.mcp, o.mcpToken) : null;
  let cleaned = false;
  const cleanup = () => { if (cleaned) return; cleaned = true; if (settings) rmSync(settings, { recursive: true, force: true }); o.onClose?.(); };

  async function* turn(text: string, uuid: string | null, message?: SDKUserMessage): AsyncGenerator<SDKMessage> {
    // Attached images: the CLI reads `@path` files inside the folder, so they sit in a short-lived folder there for the turn.
    // UNVERIFIED against the real service (no Gemini sign-in on the machine this was written on).
    const shots = message && typeof message.message.content !== 'string' && message.message.content.some((b) => b.type === 'image') ? mkdtempSync(join(o.cwd, '.attached-')) : null;
    try {
      if (shots) text += `\n\n${imagesOf(message!, shots).map((f) => `@${relative(o.cwd, f)}`).join(' ')}`;
      yield* turnWith(text, uuid);
    } finally { if (shots) rmSync(shots, { recursive: true, force: true }); }
  }

  async function* turnWith(text: string, uuid: string | null): AsyncGenerator<SDKMessage> {
    const started = Date.now();
    aborted = false;
    const result = (extra: Record<string, unknown>) => ({
      type: 'result', subtype: 'success', is_error: false, result: '', errors: [], total_cost_usd: 0, num_turns: 1, duration_ms: Date.now() - started,
      session_id: session ?? '', terminal_reason: aborted ? 'aborted' : undefined, ...extra,
    }) as unknown as SDKMessage;
    const stream = (event: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type: 'stream_event', event, parent_tool_use_id: null, ...extra }) as unknown as SDKMessage;
    if (!bin) { yield result({ is_error: true, result: 'The gemini command is not installed.' }); return; }
    yield stream({ type: 'message_start' }, { user_message_uuids: uuid ? [uuid] : [] });
    // auto_edit: file edits inside the folder go ahead, anything else that would ask (shell) is refused; -s adds the OS sandbox
    // (macOS seatbelt: writes only inside the folder). --skip-trust: without it the CLI falls back to ask-for-everything.
    const args = ['-s', '-o', 'stream-json', '--approval-mode', 'auto_edit', '--skip-trust', ...(model ? ['-m', model] : []), ...(session ? ['-r', session] : []), '-p', ''];
    // the message goes in on stdin (the CLI joins stdin and -p). NO_BROWSER: a lapsed login fails cleanly instead of opening a browser.
    child = Bun.spawn([bin, ...args], { cwd: o.cwd, env: { ...(o.env ?? process.env), GOOGLE_GENAI_USE_GCA: 'true', NO_BROWSER: 'true', ...(settings ? { GEMINI_CLI_HOME: settings } : {}) }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    const stdin = child.stdin as import('bun').FileSink;
    stdin.write([!session && o.preface ? `${o.preface}\n\n---\n\n` : '', text, o.schema ? `\n\nReply with only a JSON value matching this JSON Schema, no prose and no code fence:\n${JSON.stringify(o.schema)}` : ''].join(''));
    await stdin.end();
    const errText = new Response(child.stderr as ReadableStream).text();
    let last = ''; let open = ''; let index = -1; let failed: string | null = null; let done = false; let buf = '';
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout as ReadableStream<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line.startsWith('{')) continue;
        let ev: { type?: string; session_id?: string; model?: string; role?: string; content?: string; status?: string; severity?: string; message?: string; error?: { message?: string } };
        try { ev = JSON.parse(line); } catch { continue; }
        // a run of text ends at a tool call or at the result: close it with the whole text, as the SDK does
        if (open && (ev.type === 'tool_use' || ev.type === 'result')) {
          last = open; open = '';
          yield { type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: last }] } } as unknown as SDKMessage;
        }
        if (ev.type === 'init' && ev.session_id) {
          session = ev.session_id;
          if (announced !== session) { announced = session; yield { type: 'system', subtype: 'init', session_id: session, model: model ?? ev.model ?? 'gemini', claude_code_version: 'gemini', apiKeySource: 'none', capabilities: [] } as unknown as SDKMessage; }
        } else if (ev.type === 'message' && ev.role === 'assistant' && ev.content) {
          if (!open) yield stream({ type: 'content_block_start', index: ++index, content_block: { type: 'text', text: '' } });
          open += ev.content;
          yield stream({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: ev.content } });
        } else if (ev.type === 'error' && ev.severity === 'error') failed = ev.message ?? failed;
        else if (ev.type === 'result') { done = true; if (ev.status !== 'success') failed = ev.error?.message ?? failed ?? 'The turn failed'; }
      }
    }
    const code = await child.exited;
    child = null;
    // `terminal_reason` tells a live chat it was stopped; `is_error` keeps a background run from counting as completed
    if (aborted) { yield result({ is_error: true, result: 'Stopped' }); return; }
    // eslint-disable-next-line no-control-regex
    if (failed || !done) { yield result({ is_error: true, result: failed ?? ((await errText).replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').pop() || `gemini exited with code ${code}`) }); return; }
    let structured: unknown;
    if (o.schema) { try { structured = JSON.parse(last.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '')); } catch { /* not JSON: the caller sees no output */ } }
    yield result({ result: last, structured_output: structured });
  }

  async function* run(): AsyncGenerator<SDKMessage> {
    try {
      if (typeof prompt === 'string') { yield* turn(prompt, null); return; }
      for await (const m of prompt) {
        if (closed) return;
        yield* turn(textOf(m), m.uuid ?? null, m);
      }
    } finally { cleanup(); }
  }
  const gen = run();
  const noop = async () => {};
  return Object.assign(gen, {
    interrupt: async () => stop(),
    close: () => { closed = true; stop(); void gen.return(undefined); cleanup(); },
    initializationResult: async () => ({}),
    setModel: async (m?: string) => { model = m; },
    supportedModels: async () => [],
    mcpServerStatus: async () => [],
    applyFlagSettings: noop, setMcpServers: async () => ({ added: [], removed: [], errors: {} }), toggleMcpServer: noop, reconnectMcpServer: noop,
  }) as unknown as Query;
}
