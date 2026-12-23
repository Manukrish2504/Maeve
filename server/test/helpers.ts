// test/helpers.ts — start Maeve Core on a random port with a temporary MAEVE_HOME (as a child process, so it never collides with the
// module state of the test file), call the API with the bearer token, open the WebSocket with the token (never `?token=`), and wait
// for a frame by type/predicate.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ServerEventData, ServerEventType } from '../src/protocol.ts';

const SERVER_DIR = resolve(import.meta.dir, '..');

export interface Frame<T extends ServerEventType = ServerEventType> { seq: number; ts: string; type: T; data: ServerEventData<T> }
export interface HttpResult<T = unknown> { status: number; json: T; headers: Headers }
export interface TestServer {
  home: string;
  token: string;
  baseUrl: string;
  wsUrl: string;
  /** JSON request with `Authorization: Bearer <token>`; `json` is the parsed body (or the raw text when not JSON). */
  http<T = unknown>(method: string, path: string, body?: unknown): Promise<HttpResult<T>>;
  /** Opens `wss://…/ws[?since=N]` with the bearer header; resolves once open. */
  ws(since?: number): Promise<WebSocket>;
  /** First frame of `type` whose `data` satisfies `predicate` within `timeoutMs` (default 5 s). */
  waitForEvent<T extends ServerEventType>(ws: WebSocket, type: T, predicate?: (data: ServerEventData<T>) => boolean, timeoutMs?: number): Promise<Frame<T>>;
  /** The server's stdout/stderr so far. */
  logs(): string;
  stop(): Promise<void>;
}

/** `settings`: config.json `settings` overrides (e.g. `whatsappBridgePort`); `env`: extra environment (e.g. `MAEVE_WA_BRIDGE_BIN`). */
export async function startTestServer(opts: { timeoutMs?: number; home?: string; settings?: Record<string, unknown>; env?: Record<string, string> } = {}): Promise<TestServer> {
  // `home`: a fixed MAEVE_HOME (test/smoke.ts); it is wiped first and removed on stop like the temp one
  if (opts.home) { rmSync(opts.home, { recursive: true, force: true }); mkdirSync(opts.home, { recursive: true, mode: 0o700 }); }
  const home = opts.home ?? mkdtempSync(join(process.env.MAEVE_TEST_TMP ?? tmpdir(), 'maeve-home-'));
  const { defaultConfig } = await import('../src/config.ts');
  const cfg = defaultConfig({ port: 0, artifactPort: 0 }); // 0 → the OS picks a free port
  Object.assign(cfg.settings, opts.settings ?? {});
  writeFileSync(join(home, 'config.json'), JSON.stringify(cfg), { mode: 0o600 });
  const proc = Bun.spawn(['bun', 'run', join(SERVER_DIR, 'src', 'index.ts')], {
    cwd: SERVER_DIR,
    env: { ...process.env, MAEVE_HOME: home, NODE_TLS_REJECT_UNAUTHORIZED: '0', ...opts.env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let log = '';
  const pump = async (stream: ReadableStream<Uint8Array> | null) => {
    if (!stream) return;
    for await (const chunk of stream) log += new TextDecoder().decode(chunk);
  };
  void pump(proc.stdout);
  void pump(proc.stderr);
  const deadline = Date.now() + (opts.timeoutMs ?? 30_000);
  let baseUrl: string | null = null;
  while (!baseUrl) {
    const m = /Maeve Core [^\s·]+ · (https?:\/\/[^\s·]+)/.exec(log);
    if (m) baseUrl = m[1]!;
    else if (proc.exitCode !== null) throw new Error(`server exited with ${proc.exitCode}:\n${log}`);
    else if (Date.now() > deadline) { proc.kill(); throw new Error(`server did not start within ${opts.timeoutMs ?? 30_000} ms:\n${log}`); }
    else await Bun.sleep(50);
  }
  const token = (JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as { pairingToken: string }).pairingToken;
  return {
    home, ...client(baseUrl, token),
    logs: () => log,
    async stop() {
      proc.kill('SIGTERM');
      await Promise.race([proc.exited, Bun.sleep(5_000).then(() => proc.kill('SIGKILL'))]);
      rmSync(home, { recursive: true, force: true });
    },
  };
}

/** API + WebSocket client for a running server (`baseUrl` = `https://host:port`), bearer `token` in the header only. */
export function client(baseUrl: string, token: string): Pick<TestServer, 'token' | 'baseUrl' | 'wsUrl' | 'http' | 'ws' | 'waitForEvent'> {
  const wsUrl = baseUrl.replace(/^http/, 'ws') + '/ws';
  const tls = { rejectUnauthorized: false }; // self-signed cert from ensureTls()
  return {
    token, baseUrl, wsUrl,
    async http<T>(method: string, path: string, body?: unknown): Promise<HttpResult<T>> {
      const init: RequestInit & { tls?: typeof tls } = {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json; charset=utf-8' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        tls,
      };
      const res = await fetch(baseUrl + path, init);
      const text = await res.text();
      let json: unknown = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = text; }
      return { status: res.status, json: json as T, headers: res.headers };
    },
    ws(since?: number): Promise<WebSocket> {
      return new Promise((resolvePromise, reject) => {
        const url = wsUrl + (since !== undefined ? `?since=${since}` : '');
        const socket = new WebSocket(url, { headers: { authorization: `Bearer ${token}` }, tls } as unknown as string[]);
        socket.addEventListener('open', () => resolvePromise(socket), { once: true });
        socket.addEventListener('error', () => reject(new Error(`WebSocket connection to ${url} failed`)), { once: true });
        socket.addEventListener('close', (e) => reject(new Error(`WebSocket closed before open (${e.code} ${e.reason})`)), { once: true });
      });
    },
    waitForEvent<T extends ServerEventType>(socket: WebSocket, type: T, predicate?: (data: ServerEventData<T>) => boolean, timeoutMs = 5_000): Promise<Frame<T>> {
      return new Promise((resolvePromise, reject) => {
        const timer = setTimeout(() => { socket.removeEventListener('message', onMessage); reject(new Error(`timed out after ${timeoutMs} ms waiting for ${type}`)); }, timeoutMs);
        const onMessage = (ev: MessageEvent) => {
          let frame: Frame<T>;
          try { frame = JSON.parse(String(ev.data)) as Frame<T>; } catch { return; }
          if (frame.type !== type) return;
          if (predicate && !predicate(frame.data)) return;
          clearTimeout(timer);
          socket.removeEventListener('message', onMessage);
          resolvePromise(frame);
        };
        socket.addEventListener('message', onMessage);
      });
    },
  };
}
