// config.ts — MAEVE_HOME, config.json (DATA §5), runtime-settings defaults (SPEC §11 / DATA §2.1)
// and the workspace layout the server re-creates at every boot (DATA §4, §7; SPEC §4.7 playwright.json).
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { protectedPaths } from './gate.ts';
import { AWARENESS_DEFAULTS } from './contracts.ts';
import type { Settings } from './contracts.ts';

export const HOME = homedir();
/** Workspace root (ARCH: `~/Maeve`); `MAEVE_HOME` env overrides it (tests, dev). */
export const MAEVE_HOME = resolve(process.env.MAEVE_HOME ?? join(HOME, 'Maeve'));
/** The server checkout (`config.settings.serverPath`; a protected path, SPEC §6.6). */
export const SERVER_PATH = resolve(import.meta.dir, '..');
export const VERSION = '0.1.0';
export const PROTOCOL_VERSION = 1 as const;
/** `scutil --get LocalHostName` analogue without a child process: the Mac's hostname minus `.local`. */
export const LOCAL_HOSTNAME = hostname().replace(/\.local$/i, '');
export const nowIso = (): string => new Date().toISOString();
/** Path inside the workspace. */
export const wsPath = (...parts: string[]): string => join(MAEVE_HOME, ...parts);
/** Children a hard-killed Core left behind (PPID 1): SIGKILL every orphan whose full command line matches `pattern` (pgrep -f regex), except `keep`. */
export function killStale(pattern: string, label: string, keep: number[] = []): void {
  // `-P 1`: only orphans (re-parented to launchd), never a child of another live process — e.g. a second Core in the same test run
  const r = Bun.spawnSync(['pgrep', '-P', '1', '-f', pattern]);
  let killed = 0;
  for (const pid of r.stdout.toString().split('\n').map(Number).filter((n) => n > 0 && n !== process.pid && !keep.includes(n))) {
    try { process.kill(pid, 'SIGKILL'); killed += 1; console.warn(`[boot] killed stale ${label} pid ${pid}`); } catch { /* already gone */ }
  }
  if (killed) Bun.sleepSync(300); // let the kernel re-parent their children (Chromium under playwright-mcp) before the next sweep
}
export const reEscape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ───────────────────────────── config.json (DATA §5) ─────────────────────────────

export const ConfigSchema = z.object({
  version: z.literal(1),
  serverId: z.string().min(1),
  port: z.number().int().min(0).max(65535),
  artifactPort: z.number().int().min(0).max(65535),
  /** Mac app bearer token: 32 random bytes, base64url, 43 chars (PROTOCOL §1). */
  pairingToken: z.string().length(43),
  /** SPKI SHA-256 of tls/cert.pem (base64); null only when openssl was unavailable at install. */
  tlsSpkiHash: z.string().nullable(),
  settings: z.object({
    bind: z.enum(['auto', '0.0.0.0', '127.0.0.1']),
    browserPort: z.number().int(),
    browserProxyPort: z.number().int(),
    whatsappBridgePort: z.number().int(),
    bonjourName: z.string(),
    logLevel: z.enum(['debug', 'info', 'warn', 'error']),
    serverPath: z.string(),
    playwrightMcpVersion: z.string(),
    chromeForTestingPath: z.string().nullable(),
    promptVersion: z.number().int(),
    installedAt: z.string(),
  }),
});
export type Config = z.infer<typeof ConfigSchema>;

const newToken = (): string => randomBytes(32).toString('base64url');

/** `--executable-path` for Playwright (SPEC §4.7): the Chrome for Testing install, or null (→ `--browser chrome` fallback, logged). */
export function findChromeForTesting(): string | null {
  const cache = join(HOME, 'Library', 'Caches', 'ms-playwright');
  try {
    // `install-browser chrome-for-testing` lands in `chromium-<rev>/chrome-mac-*/Google Chrome for Testing.app`; rev 1247 (ARCH) first
    const dirs = readdirSync(cache).filter((d) => d.startsWith('chrome-for-testing') || d.startsWith('chromium-')).sort().reverse();
    for (const dir of [...dirs.filter((d) => d.endsWith('-1247')), ...dirs.filter((d) => !d.endsWith('-1247'))]) {
      const root = join(cache, dir);
      const stack = [root];
      while (stack.length) {
        const cur = stack.pop()!;
        for (const e of readdirSync(cur, { withFileTypes: true })) {
          const full = join(cur, e.name);
          if (e.isDirectory()) {
            if (e.name.endsWith('.app')) {
              const bin = join(full, 'Contents', 'MacOS', e.name.replace(/\.app$/, ''));
              if (existsSync(bin)) return bin;
            } else stack.push(full);
          }
        }
      }
    }
  } catch {
    /* no Playwright cache */
  }
  return null;
}

/** A fresh config.json body (exported so tests can pre-write one with random ports). */
export function defaultConfig(overrides: Partial<Config> = {}): Config {
  return {
    version: 1,
    serverId: randomUUID(),
    port: 7777,
    artifactPort: 7778,
    pairingToken: newToken(),
    tlsSpkiHash: null,
    settings: {
      bind: 'auto',
      browserPort: 8931,
      browserProxyPort: 8932,
      whatsappBridgePort: 8080,
      bonjourName: 'Maeve',
      logLevel: 'info',
      serverPath: SERVER_PATH,
      playwrightMcpVersion: '0.0.83',
      chromeForTestingPath: findChromeForTesting(),
      promptVersion: 1,
      installedAt: nowIso(),
    },
    ...overrides,
  };
}

function writeConfig(cfg: Config): void {
  const file = wsPath('config.json');
  writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
}

/** Self-signed cert for `Bun.serve({ tls })` (PROTOCOL §1); returns the SPKI SHA-256 (base64) or null without openssl. */
export function ensureTls(): string | null {
  const dir = wsPath('tls');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const cert = join(dir, 'cert.pem');
  const key = join(dir, 'key.pem');
  if (!existsSync(cert) || !existsSync(key)) {
    const r = Bun.spawnSync([
      'openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-keyout', key, '-out', cert, '-days', '3650', '-subj', '/CN=Maeve',
      '-addext', `subjectAltName=DNS:localhost,DNS:${LOCAL_HOSTNAME}.local,IP:127.0.0.1`,
    ], { stdout: 'ignore', stderr: 'ignore' });
    if (r.exitCode !== 0) return null;
  }
  for (const f of [cert, key]) chmodSync(f, 0o600);
  const pub = Bun.spawnSync(['openssl', 'x509', '-in', cert, '-pubkey', '-noout'], { stderr: 'ignore' });
  if (pub.exitCode !== 0) return null;
  const der = Buffer.from(pub.stdout.toString().replace(/-----(BEGIN|END) PUBLIC KEY-----|\s/g, ''), 'base64');
  return createHash('sha256').update(der).digest('base64');
}

/** Reads `MAEVE_HOME/config.json`; creates it once with random tokens, mode 0600 (DATA §5). */
export function loadConfig(): Config {
  mkdirSync(MAEVE_HOME, { recursive: true, mode: 0o700 });
  chmodSync(MAEVE_HOME, 0o700);
  const spki = ensureTls();
  const file = wsPath('config.json');
  let cfg: Config;
  if (!existsSync(file)) {
    cfg = defaultConfig({ tlsSpkiHash: spki });
    writeConfig(cfg);
    return cfg;
  }
  cfg = ConfigSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  if (spki && cfg.tlsSpkiHash !== spki) {
    cfg = { ...cfg, tlsSpkiHash: spki }; // cert (re)generated → the pinned hash follows it
    writeConfig(cfg);
  } else chmodSync(file, 0o600);
  return cfg;
}

// ───────────────────────────── settings defaults (SPEC §11, DATA §2.1) ─────────────────────────────

export const SETTINGS_DEFAULTS = (): Omit<Settings, 'updated_at'> => ({
  agent_name: 'Maeve',
  vibe: 'warm',
  avatar: 'alpaca',
  caution: 'standard',
  proactivity: 'normal',
  effort: null,
  model: null,
  background_model: null,
  provider: 'claude',
  provider_base_url: null,
  quiet_hours: { start: '23:00', end: '07:00' },
  ideas_time: '08:00',
  reflection_time: '03:30',
  connectors_disabled: [],
  connector_modes: {},
  site_modes: {},
  browser_blocked_origins: [],
  web_browser: 'maeve',
  computer_control: false,
  autopilot_spend_limit: 200,
  read_aloud: false,
  read_aloud_voice: { mac: null, ios: null },
  notifications: true,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  onboarding_done: false,
  awareness: AWARENESS_DEFAULTS(),
});

// ───────────────────────────── workspace (DATA §4, §7; SPEC §4.7) ─────────────────────────────

/** Every directory of DATA §4 the server re-creates when missing. */
export const WORKSPACE_DIRS = [
  '.claude/skills', 'memory/.history', 'memory/.import', 'artifacts/downloads', 'artifacts/redteam', 'browser-out',
  'attachments', 'tools', 'channels/whatsapp/store', 'bin', 'tmp', 'logs', 'tls', 'keys', 'browser-profile',
] as const;

/** SPEC §4.7: Playwright's defaults disable Safe Browsing; `playwright.json` re-enables it. */
export const PLAYWRIGHT_IGNORE_DEFAULT_ARGS = [
  '--disable-background-networking', '--disable-client-side-phishing-detection', '--disable-component-update', '--disable-popup-blocking',
];

/** Copies `from/**` into `to/**`, skipping every target that already exists (owner edits are preserved; SPEC §9). */
export function copyMissing(from: string, to: string): void {
  if (!existsSync(from)) return;
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, e.name);
    const dst = join(to, e.name);
    if (e.isDirectory()) {
      mkdirSync(dst, { recursive: true, mode: 0o700 });
      copyMissing(src, dst);
    } else if (!existsSync(dst)) cpSync(src, dst);
  }
}

/** DATA §7: the generated `.claude/settings.json` — no edits outside ~/Maeve, no reads of $HOME's hidden entries, the gate's PROTECTED list; `hooks` empty. */
export function generatedSettings(config: Config): { $schema: string; permissions: { deny: string[] }; hooks: Record<string, never> } {
  const rule = (abs: string) => [`Read(//${abs.replace(/^\//, '')})`, `Edit(//${abs.replace(/^\//, '')})`];
  const deny: string[] = [];
  const keep = dirname(MAEVE_HOME) === HOME ? basename(MAEVE_HOME) : null;
  let entries: string[] = [];
  try { entries = readdirSync(HOME); } catch { /* unreadable home */ }
  for (const e of entries.filter((n) => !n.startsWith('.') && n !== keep).sort()) {
    let isDir = false;
    try { isDir = statSync(join(HOME, e)).isDirectory(); } catch { /* broken symlink */ }
    deny.push(rule(join(HOME, e) + (isDir ? '/**' : ''))[1]!);   // the owner's folders: readable (the gate still guards hidden/key files), never edited
  }
  deny.push(...rule(join(HOME, '.*')), ...rule(join(HOME, '.*', '**')));
  for (const p of protectedPaths(HOME, MAEVE_HOME, config.settings.serverPath)) deny.push(...rule(p));
  deny.push('Read(**/.env)', 'Read(**/.env.*)', 'Edit(**/.env)', 'Edit(**/.env.*)');
  return { $schema: 'https://json.schemastore.org/claude-code-settings.json', permissions: { deny: [...new Set(deny)] }, hooks: {} };
}

/** Creates every missing directory, regenerates the protected `.claude/*.json` files, installs templates/skills, fixes modes. */
export function ensureWorkspace(config: Config): void {
  mkdirSync(MAEVE_HOME, { recursive: true, mode: 0o700 });
  for (const d of WORKSPACE_DIRS) {
    mkdirSync(wsPath(d), { recursive: true, mode: 0o700 });
    let cur = wsPath(d);
    while (cur !== MAEVE_HOME) { chmodSync(cur, 0o700); cur = dirname(cur); }
  }
  chmodSync(MAEVE_HOME, 0o700);
  // another agent ships server/templates (CLAUDE.md, memory/*.md, artifacts/redteam/*) and server/skills; copy whatever exists
  copyMissing(join(SERVER_PATH, 'templates'), MAEVE_HOME);
  copyMissing(join(SERVER_PATH, 'skills'), wsPath('.claude', 'skills'));
  writeFileSync(wsPath('.claude', 'settings.json'), JSON.stringify(generatedSettings(config), null, 2) + '\n', { mode: 0o600 });
  writeFileSync(
    wsPath('.claude', 'playwright.json'),
    JSON.stringify({ browser: { launchOptions: { ignoreDefaultArgs: PLAYWRIGHT_IGNORE_DEFAULT_ARGS } } }, null, 2) + '\n',
    { mode: 0o600 },
  );
  rmSync(wsPath('.claude', 'settings.local.json'), { force: true }); // SPEC §5: nothing legitimate writes it
  for (const f of ['config.json', '.claude/settings.json', '.claude/playwright.json', 'tls/cert.pem', 'tls/key.pem']) {
    if (existsSync(wsPath(f))) chmodSync(wsPath(f), 0o600);
  }
}
