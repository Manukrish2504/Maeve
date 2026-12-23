// tools/browser.ts — SPEC §4.7 / ARCH D2: ONE shared `@playwright/mcp` child for every session, spawned with the canonical argv,
// bound to 127.0.0.1:browserPort and reached only through the Core-owned reverse proxy on 127.0.0.1:browserProxyPort that requires
// `X-Maeve-Browser: <per-boot secret>` (the model never sees headers). Restart with backoff, MCP `initialize` readiness probe (≤ 30 s),
// stdout/stderr → logs/browser.log, `--blocked-origins` from settings, and helpers turning a tool result into `BrowserStatus`.
// `browser.ts` (status, takeover, login detection) builds the ctx `BrowserSupervisor` on top of `ctx.tools.playwright`.
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Subprocess } from 'bun';
import type { McpHttpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import { MAEVE_HOME, VERSION, findChromeForTesting, killStale, reEscape, wsPath } from '../config.ts';
import type { Ctx } from '../ctx.ts';
import { nowIso } from '../db.ts';
import { PAGE_TITLE, PAGE_URL, minimalEnv } from '../gate.ts';
import type { BrowserStatus, Settings } from '../protocol.ts';
import { scrubStream } from '../vault.ts';

export const PLAYWRIGHT_MCP_VERSION = '0.0.83';
const READY_TIMEOUT_MS = 30_000;
const MAX_BACKOFF_MS = 60_000;
const HEALTHY_RESET_MS = 5 * 60_000;

export interface PlaywrightInfo {
  running: boolean; pid: number | null; restarts: number; last_error: string | null; started_at: string | null;
  /** direct (unauthenticated, loopback) and proxied (authenticated) MCP endpoints */
  url: string; proxy_url: string; executable: string | null;
}
export interface PlaywrightSupervisor {
  /** spawn (or re-spawn) + proxy, then wait for the MCP `initialize` round-trip (≤ 30 s). */
  ensureRunning(): Promise<void>;
  /** kill the child and the proxy (shutdown; a settings change to blocked origins → `stop()` + `ensureRunning()`). */
  stop(): Promise<void>;
  /** `{ type: 'http', url: <proxy>/mcp, headers: { 'X-Maeve-Browser': secret }, alwaysLoad: true }` for every session. */
  mcpConfig(): McpHttpServerConfig;
  /** MCP `initialize` against the direct endpoint. */
  probe(timeoutMs?: number): Promise<boolean>;
  /** fired after a crash + successful respawn (sessions call `reconnectMcpServer('browser')`). */
  onRestart(cb: () => void): () => void;
  /** the canonical argv of SPEC §4.7 (after `bunx`). */
  argv(): string[];
  info(): PlaywrightInfo;
}

/** `- Page URL:` / `- Page Title:` of a Playwright tool result (SPEC §4.7 PostToolUse). */
export function parsePageState(text: string): { url: string | null; title: string | null; host: string | null } {
  const url = PAGE_URL.exec(text)?.[1] ?? null;
  const title = PAGE_TITLE.exec(text)?.[1]?.trim() ?? null;
  let host: string | null = null;
  try { host = url ? new URL(url).host.toLowerCase() : null; } catch { host = null; }
  return { url, title, host };
}
/** A `browser.status` payload after a `mcp__browser__*` result (keeps the previous page when the result carries none). */
export function browserStatusFrom(prev: BrowserStatus, resultText: string, threadId: string): BrowserStatus {
  const p = parsePageState(resultText);
  const url = p.url ?? prev.url;
  const host = p.host ?? prev.host;
  return {
    ...prev, state: prev.owner_driving ? 'owner_driving' : 'running', thread_id: threadId, url, host, title: p.title ?? prev.title,
    favicon: host ? `https://${host}/favicon.ico` : null, updated_at: nowIso(),
  };
}
/** `--blocked-origins a;b` from `settings.browser_blocked_origins` (SPEC §11: not a security boundary; `site_modes.blocked` is the gate). */
export function blockedOriginsArgs(settings: Pick<Settings, 'browser_blocked_origins'>): string[] {
  const list = settings.browser_blocked_origins.map((o) => o.trim()).filter(Boolean);
  return list.length ? ['--blocked-origins', list.join(';')] : [];
}

export function createPlaywrightSupervisor(ctx: Ctx): PlaywrightSupervisor {
  const port = ctx.config.settings.browserPort;
  const proxyPort = ctx.config.settings.browserProxyPort;
  const url = `http://127.0.0.1:${port}/mcp`;
  const proxyUrl = `http://127.0.0.1:${proxyPort}/mcp`;
  const secret = randomBytes(24).toString('base64url');
  // Playwright's DNS-rebinding check only admits `Host: localhost:<port>` (verified against 0.0.83), even when bound to 127.0.0.1
  const HOST_HEADER = `localhost:${port}`;
  const logFile = wsPath('logs', 'browser.log');
  const restartCbs = new Set<() => void>();
  let child: Subprocess | null = null;
  let proxy: ReturnType<typeof Bun.serve> | null = null;
  let starting: Promise<void> | null = null;
  let stopping = false;
  let restarts = 0;
  let backoff = 1_000;
  let lastError: string | null = null;
  let startedAt: string | null = null;
  let executable: string | null = null;

  const log = (line: string): void => {
    try {
      mkdirSync(wsPath('logs'), { recursive: true, mode: 0o700 });
      appendFileSync(logFile, `${nowIso()} [supervisor] ${line}\n`);
    } catch { /* logs dir unavailable */ }
  };
  const pump = async (stream: ReadableStream<Uint8Array> | null): Promise<void> => {
    if (!stream) return;
    try { for await (const chunk of stream) appendFileSync(logFile, chunk); } catch { /* child gone */ }
  };

  const argv = (): string[] => {
    const cft = ctx.config.settings.chromeForTestingPath && existsSync(ctx.config.settings.chromeForTestingPath) ? ctx.config.settings.chromeForTestingPath : findChromeForTesting();
    executable = cft;
    const browser = cft ? ['--executable-path', cft] : ['--browser', 'chrome'];
    return [
      `@playwright/mcp@${ctx.config.settings.playwrightMcpVersion || PLAYWRIGHT_MCP_VERSION}`, ...browser,
      '--user-data-dir', wsPath('browser-profile'), '--port', String(port), '--host', '127.0.0.1', '--shared-browser-context',
      '--output-dir', wsPath('browser-out'), '--image-responses', 'omit', '--viewport-size', '1280x800', '--no-webmcp', '--block-service-workers',
      '--timeout-action', '8000', '--config', runtimeConfig(), ...blockedOriginsArgs(ctx.settings.get()),
    ];
  };

  /**
   * `.claude/playwright.json` + Chromium's `--ignore-certificate-errors-spki-list=<Maeve's SPKI>`, so Maeve's own self-signed origin
   * (the red-team fixtures at https://127.0.0.1:7777/artifacts/redteam/, SPEC §4.6) loads without an interstitial while every other
   * certificate error still blocks. Written under tls/ (protected: the model can never edit the launch flags).
   */
  const runtimeConfig = (): string => {
    const base = wsPath('.claude', 'playwright.json');
    const spki = ctx.config.tlsSpkiHash;
    if (!spki) return base;
    let cfg: { browser?: { launchOptions?: { args?: string[] } & Record<string, unknown> } & Record<string, unknown> } & Record<string, unknown> = {};
    try { cfg = JSON.parse(readFileSync(base, 'utf8')); } catch { /* no base config */ }
    const lo = { ...cfg.browser?.launchOptions };
    lo.args = [...(lo.args ?? []).filter((a) => !a.startsWith('--ignore-certificate-errors-spki-list=')), `--ignore-certificate-errors-spki-list=${spki}`];
    const out = wsPath('tls', 'playwright.runtime.json');
    mkdirSync(wsPath('tls'), { recursive: true, mode: 0o700 });
    writeFileSync(out, JSON.stringify({ ...cfg, browser: { ...cfg.browser, launchOptions: lo } }, null, 2), { mode: 0o600 });
    return out;
  };

  const probe = async (timeoutMs = 3_000, target = url): Promise<boolean> => {
    try {
      const res = await fetch(target, {
        method: 'POST', signal: AbortSignal.timeout(timeoutMs),
        headers: { host: HOST_HEADER, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'maeve-probe', version: VERSION } } }),
      });
      const text = await res.text();
      const sid = res.headers.get('mcp-session-id');
      if (sid) fetch(target, { method: 'DELETE', headers: { host: HOST_HEADER, 'mcp-session-id': sid }, signal: AbortSignal.timeout(2_000) }).catch(() => {});
      return res.ok && text.includes('"serverInfo"');
    } catch {
      return false;
    }
  };

  const spawn = (): void => {
    const args = argv();
    if (!executable) log('Chrome for Testing binary not found — falling back to --browser chrome');
    // one Playwright server + Chromium per profile: a hard-killed Core leaves both holding the port and the profile lock
    const profile = reEscape(wsPath('browser-profile'));
    killStale(`playwright-mcp.*--user-data-dir ${profile}( |$)`, 'playwright-mcp');
    killStale(`--user-data-dir=${profile}( |$)`, 'Chromium');
    const bunx = Bun.which('bunx') ?? 'bunx';
    log(`spawn ${bunx} ${args.join(' ')}`);
    const proc = Bun.spawn([bunx, ...args], { cwd: MAEVE_HOME, env: minimalEnv(), stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
    child = proc;
    startedAt = nowIso();
    const bornAt = Date.now();
    void pump(proc.stdout);
    void pump(proc.stderr);
    void proc.exited.then((code) => {
      if (child !== proc) return;
      child = null;
      if (stopping) return;
      lastError = `playwright mcp exited with ${code}`;
      log(`${lastError}; respawn in ${backoff} ms`);
      if (Date.now() - bornAt > HEALTHY_RESET_MS) backoff = 1_000;
      const delay = backoff;
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      setTimeout(() => {
        if (stopping) return;
        restarts += 1;
        spawn();
        void waitReady().then((ok) => { if (ok) for (const cb of restartCbs) cb(); });
      }, delay);
    });
  };

  const waitReady = async (): Promise<boolean> => {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (await probe()) { lastError = null; return true; }
      if (!child) return false;
      await Bun.sleep(250);
    }
    return false;
  };

  const startProxy = (): void => {
    if (proxy) return;
    proxy = Bun.serve({
      hostname: '127.0.0.1', port: proxyPort, idleTimeout: 0,
      async fetch(req) {
        if (req.headers.get('x-maeve-browser') !== secret) return new Response('unauthorized', { status: 401 });
        const u = new URL(req.url);
        const headers = new Headers(req.headers);
        headers.set('host', HOST_HEADER);
        headers.delete('x-maeve-browser');
        const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.arrayBuffer();
        try {
          const res = await fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { method: req.method, headers, body, redirect: 'manual' });
          // SPEC §4.15b: saved passwords/cards and secret-looking textbox values never reach a client (the model) in a snapshot
          if (!res.body || !/json|event-stream/.test(res.headers.get('content-type') ?? '')) return res;
          const out = new Headers(res.headers);
          out.delete('content-length');
          out.delete('content-encoding');
          return new Response(scrubStream(res.body), { status: res.status, statusText: res.statusText, headers: out });
        } catch (e) {
          return new Response(`browser unavailable: ${e instanceof Error ? e.message : String(e)}`, { status: 502 });
        }
      },
    });
    log(`proxy listening on 127.0.0.1:${proxyPort} → 127.0.0.1:${port}`);
  };

  return {
    ensureRunning() {
      if (starting) return starting;
      starting = (async () => {
        stopping = false;
        startProxy();
        if (child && (await probe())) return;
        if (!child) spawn();
        if (!(await waitReady())) throw new Error(lastError ?? `Playwright MCP did not answer on ${url} within ${READY_TIMEOUT_MS / 1000} s (see logs/browser.log)`);
      })().finally(() => { starting = null; });
      return starting;
    },
    async stop() {
      stopping = true;
      const proc = child;
      child = null;
      if (proc) {
        proc.kill();
        await Promise.race([proc.exited, Bun.sleep(5_000).then(() => proc.kill('SIGKILL'))]);
      }
      proxy?.stop(true);
      proxy = null;
      log('stopped');
    },
    mcpConfig: () => ({ type: 'http', url: proxyUrl, headers: { 'X-Maeve-Browser': secret }, alwaysLoad: true }),
    probe: (timeoutMs) => probe(timeoutMs),
    onRestart(cb) {
      restartCbs.add(cb);
      return () => void restartCbs.delete(cb);
    },
    argv,
    info: () => ({ running: !!child, pid: child?.pid ?? null, restarts, last_error: lastError, started_at: startedAt, url, proxy_url: proxyUrl, executable }),
  };
}
