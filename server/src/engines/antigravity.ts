// engines/antigravity.ts — the owner's Google AI plan through Google's Antigravity CLI (`agy -p --output-format stream-json`).
// Same contract as engines/gemini.ts: the part of the SDK's `Query` the session manager uses, and the same message shapes.
// UNVERIFIED against the real service: the CLI was not signed in when this was written, so the event reader accepts the
// shapes its flags imply (Claude-style `assistant` / `result` lines, Gemini-style `message` lines, a `text_delta` field).
// ponytail: one `agy` process per turn, resumed by conversation id. Ceilings, each with its upgrade path:
//  - Maeve's tools and approval cards are not attached (the CLI keeps tool servers in one shared file,
//    ~/.gemini/config/mcp_config.json; attach the bridge once a per-session way is confirmed). `--sandbox` and
//    `--mode accept-edits` keep its own tools to file edits; anything that would ask is refused in print mode.
//  - the message travels in argv (`-p=`), visible to the owner's other processes; use `--input-format stream-json` on stdin.
//  - images are not passed on.
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

const BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local', 'bin'), join(homedir(), '.bun', 'bin')];
export const antigravityBin = (): string | null => Bun.which('agy', { PATH: [...BIN_DIRS, process.env.PATH ?? ''].join(':') });

let login: { at: number; value: { installed: boolean; logged_in: boolean } } | null = null;
/** The CLI has no "am I signed in" command: `agy usage` fails fast when signed out. Asked at most once a minute. */
export function antigravityLogin(bin = antigravityBin(), now = Date.now()): { installed: boolean; logged_in: boolean } {
  if (!bin) return { installed: false, logged_in: false };
  if (login && now - login.at < 60_000) return login.value;
  const p = Bun.spawnSync([bin, 'usage'], { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', timeout: 8000, env: { ...process.env, NO_BROWSER: 'true' } });
  const out = `${p.stdout.toString()}${p.stderr.toString()}`;
  login = { at: now, value: { installed: true, logged_in: p.exitCode === 0 && !/sign in|authentication required|log in/i.test(out) } };
  return login.value;
}

/** `agy models`: one model per line, the id first; lines that are not a model id are skipped. */
export function antigravityModels(bin = antigravityBin()): { id: string; label: string; description: string; default: boolean }[] {
  if (!bin) return [];
  const p = Bun.spawnSync([bin, 'models'], { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore', timeout: 15_000, env: { ...process.env, NO_BROWSER: 'true' } });
  if (p.exitCode !== 0) return [];
  return p.stdout.toString().split('\n').flatMap((line) => {
    const m = /^\s*(?:[-*•]\s*)?([a-z0-9][a-z0-9._/-]*\d[a-z0-9._/-]*)\b\s*(.*)$/i.exec(line);
    return m ? [{ id: m[1]!, label: m[1]!, description: m[2]!.replace(/^[-–—:()\s]+|[)\s]+$/g, ''), default: /default/i.test(line) }] : [];
  });
}

export interface AntigravityOptions {
  cwd: string; model?: string; resume?: string | null; env?: Record<string, string>;
  preface?: string; schema?: unknown; bin?: string; timeoutMs?: number;
}

const textOf = (m: SDKUserMessage): string => {
  const c = m.message.content;
  return typeof c === 'string' ? c : c.map((b) => (b.type === 'text' ? b.text : '')).join('\n').trim();
};
type Ev = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
/** The text of an assistant line, whichever of the accepted shapes it has. */
function assistantText(ev: Ev): string {
  const msg = ev.message as { content?: unknown } | undefined;
  const content = msg?.content ?? ev.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b: { type?: string; text?: string }) => (b.type === 'text' || b.type === undefined ? b.text ?? '' : '')).join('');
  return '';
}

export function antigravityQuery(prompt: string | AsyncIterable<SDKUserMessage>, o: AntigravityOptions): Query {
  const bin = o.bin ?? antigravityBin();
  let session = o.resume ?? null;
  let model = o.model;
  let child: ReturnType<typeof Bun.spawn> | null = null;
  let closed = false; let aborted = false; let announced: string | null = null;
  const stop = () => {
    aborted = true;
    const c = child;
    c?.kill('SIGINT');
    if (c) setTimeout(() => { if (child === c) c.kill('SIGKILL'); }, 3000).unref();   // reports of the CLI hanging on exit
  };

  async function* turn(text: string, uuid: string | null): AsyncGenerator<SDKMessage> {
    const started = Date.now();
    aborted = false;
    const result = (extra: Ev) => ({
      type: 'result', subtype: 'success', is_error: false, result: '', errors: [], total_cost_usd: 0, num_turns: 1, duration_ms: Date.now() - started,
      session_id: session ?? '', terminal_reason: aborted ? 'aborted' : undefined, ...extra,
    }) as unknown as SDKMessage;
    const stream = (event: Ev, extra: Ev = {}) => ({ type: 'stream_event', event, parent_tool_use_id: null, ...extra }) as unknown as SDKMessage;
    if (!bin) { yield result({ is_error: true, result: 'The agy command is not installed.' }); return; }
    yield stream({ type: 'message_start' }, { user_message_uuids: uuid ? [uuid] : [] });
    const body = `${!session && o.preface ? `${o.preface}\n\n---\n\n` : ''}${text}`;
    const args = ['--output-format', 'stream-json', '--sandbox', '--mode', 'accept-edits', ...(model ? ['--model', model] : []), ...(session ? ['--conversation', session] : []),
      ...(o.schema ? ['--json-schema', JSON.stringify(o.schema)] : []), `-p=${body}`];
    let timedOut = false;
    const timer = o.timeoutMs ? setTimeout(() => { timedOut = true; stop(); }, o.timeoutMs) : null;
    try {
      child = Bun.spawn([bin, ...args], { cwd: o.cwd, env: { ...(o.env ?? process.env), NO_BROWSER: 'true', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
      const errText = new Response(child.stderr as ReadableStream).text();
      let last = ''; let open = ''; let index = -1; let failed: string | null = null; let final: Ev | null = null; let buf = '';
      const decoder = new TextDecoder();
      const lines = async function* (): AsyncGenerator<string> {
        for await (const chunk of child!.stdout as ReadableStream<Uint8Array>) {
          buf += decoder.decode(chunk, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); yield line; }
        }
        if (buf.trim()) yield buf.trim();
      };
      for await (const line of lines()) {
        if (!line.startsWith('{')) continue;
        let ev: Ev;
        try { ev = JSON.parse(line); } catch { continue; }
        const id = str(ev.conversation_id) || str(ev.session_id);
        if (id) {
          session = id;
          if (announced !== id) { announced = id; yield { type: 'system', subtype: 'init', session_id: id, model: model ?? (str(ev.model) || 'antigravity'), claude_code_version: 'antigravity', apiKeySource: 'none', capabilities: [] } as unknown as SDKMessage; }
        }
        const delta = str(ev.text_delta) || str((ev.delta as Ev | undefined)?.text) || str(((ev.event as Ev | undefined)?.delta as Ev | undefined)?.text);
        if (delta) {
          if (!open) yield stream({ type: 'content_block_start', index: ++index, content_block: { type: 'text', text: '' } });
          open += delta;
          yield stream({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: delta } });
        } else if (ev.type === 'assistant' || (ev.type === 'message' && ev.role === 'assistant')) {
          const whole = assistantText(ev) || open;
          open = '';
          if (whole) { last = whole; yield { type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: whole }] } } as unknown as SDKMessage; }
        } else if (ev.type === 'error') failed = str(ev.message) || str((ev.error as Ev | undefined)?.message) || failed;
        else if (ev.type === 'result') final = ev;
      }
      if (open) { last = open; yield { type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: last }] } } as unknown as SDKMessage; }
      const code = await child.exited;
      child = null;
      if (timedOut) { yield result({ is_error: true, result: 'Took too long and was stopped.', terminal_reason: undefined }); return; }
      if (aborted) { yield result({ is_error: true, result: 'Stopped' }); return; }
      if (final?.is_error === true || (final && str(final.status) && final.status !== 'success')) failed = str(final.result) || str((final.error as Ev | undefined)?.message) || failed || 'The turn failed';
      // eslint-disable-next-line no-control-regex
      if (failed || (!final && code !== 0)) { yield result({ is_error: true, result: failed ?? ((await errText).replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').pop() || `agy exited with code ${code}`) }); return; }
      const said = last || str(final?.result);
      if (!last && said) yield { type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: said }] } } as unknown as SDKMessage;
      let structured: unknown = final?.structured_output;
      if (o.schema && structured === undefined) { try { structured = JSON.parse(said.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '')); } catch { /* not JSON: the caller sees no output */ } }
      yield result({ result: said, structured_output: structured });
    } finally {
      if (timer) clearTimeout(timer);
      if (child) { child.kill('SIGKILL'); child = null; }
    }
  }

  async function* run(): AsyncGenerator<SDKMessage> {
    if (typeof prompt === 'string') { yield* turn(prompt, null); return; }
    for await (const m of prompt) {
      if (closed) return;
      yield* turn(textOf(m), m.uuid ?? null);
    }
  }
  const gen = run();
  const noop = async () => {};
  return Object.assign(gen, {
    interrupt: async () => stop(),
    close: () => { closed = true; stop(); void gen.return(undefined); },
    initializationResult: async () => ({}),
    setModel: async (m?: string) => { model = m; },
    supportedModels: async () => [],
    mcpServerStatus: async () => [],
    applyFlagSettings: noop, setMcpServers: async () => ({ added: [], removed: [], errors: {} }), toggleMcpServer: noop, reconnectMcpServer: noop,
  }) as unknown as Query;
}
