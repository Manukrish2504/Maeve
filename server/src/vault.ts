// vault.ts — the owner's saved logins and payment cards (SPEC §4.15b). Secrets (username, password, TOTP secret, notes; card number + CVC)
// live ONLY in the macOS Keychain (`<prefix>.login.<id>` / `<prefix>.card.<id>`, base64 JSON on stdin, never argv); SQLite keeps metadata
// (label, domains, masked username, has_totp, last4, brand). Core uses a login by driving the shared Playwright browser itself (its own MCP
// client through the Core proxy): it checks the page origin against the login's registrable domains (the anti-phishing guard), types the
// values and returns only "Signed in to <domain>". Every stored value is scrubbed from what the model sees (`scrubText`, applied by the
// browser proxy and PostToolUse via the redaction list). Also: RFC 6238 TOTP, password-export CSV import, op/bw on-demand lookup.
import type { Database } from 'bun:sqlite';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { HOME, nowIso, wsPath } from './config.ts';
import type { Ctx } from './ctx.ts';
import { localDay } from './db.ts';
import { apiError } from './errors.ts';
import { PAGE_URL, REF_LINE, registerVaultGate } from './gate.ts';
import { addSecret } from './redact.ts';
import { withMcpClient } from './tools/connectors.ts';

// ───────────────────────────── Keychain ─────────────────────────────
/** Tests set `MAEVE_KEYCHAIN_PREFIX` so they never touch the owner's `ai.maeve.*` items. */
export const KEYCHAIN_PREFIX = process.env.MAEVE_KEYCHAIN_PREFIX || 'ai.maeve';
export const serviceOf = (kind: 'login' | 'card', id: string): string => `${KEYCHAIN_PREFIX}.${kind}.${id}`;
/** One generic-password item per entry; the value is base64(JSON) so `security -w` never switches to hex output. */
export const vaultKeychain = {
  async set(service: string, value: unknown): Promise<void> {
    const v = Buffer.from(JSON.stringify(value)).toString('base64');
    // `security -i` reads the command from stdin (never argv/ps); the `-w` prompt path would cut values at 128 characters
    if (v.length > 4000) throw apiError('invalid_request', 'This entry is too long for the Keychain (shorten the notes)', { field: 'notes' });
    const p = Bun.spawn(['security', '-i'], { stdin: 'pipe', stdout: 'ignore', stderr: 'pipe' });
    p.stdin.write(`add-generic-password -U -s ${service} -a maeve -l "Maeve saved login" -w ${v}\n`);
    await p.stdin.end();
    const [code, err] = await Promise.all([p.exited, new Response(p.stderr).text()]);
    if (code !== 0 || err.trim()) throw apiError('server_error', `Keychain write failed (exit ${code})`);
  },
  async get<T>(service: string): Promise<T | null> {
    const p = Bun.spawn(['security', 'find-generic-password', '-s', service, '-a', 'maeve', '-w'], { stdout: 'pipe', stderr: 'ignore' });
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    if (code !== 0) return null;
    try { return JSON.parse(Buffer.from(out.trim(), 'base64').toString('utf8')) as T; } catch { return null; }
  },
  delete(service: string): void {
    Bun.spawnSync(['security', 'delete-generic-password', '-s', service, '-a', 'maeve'], { stdout: 'ignore', stderr: 'ignore' });
  },
};

// ───────────────────────────── domains (the anti-phishing guard) ─────────────────────────────
// ponytail: a short list of two-label public suffixes instead of the full PSL; add a suffix here if a saved site lives under one.
// shared hosting and per-tenant sign-in domains count as suffixes too: a login saved for one tenant must not fill on another's page
const MULTI_SUFFIX = new Set(['okta.com', 'oktapreview.com', 'auth0.com', 'atlassian.net', 'myshopify.com', 'zendesk.com', 'web.app', 'firebaseapp.com', 'github.io', 'herokuapp.com', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev', 'azurewebsites.net', 'cloudfront.net', 'onrender.com', 'fly.dev', 'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'ne.jp', 'or.jp', 'co.in', 'net.in', 'org.in', 'com.br', 'com.mx', 'co.za', 'com.sg', 'com.tr', 'com.cn', 'com.hk', 'co.kr', 'com.tw', 'com.ar', 'co.id', 'com.my', 'com.ph', 'com.vn', 'co.il', 'com.sa', 'com.pk', 'com.ng', 'github.io', 'herokuapp.com', 'vercel.app', 'netlify.app', 'pages.dev']);
const isIp = (h: string): boolean => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':');
/** `accounts.google.co.uk` → `google.co.uk`; IPs and single labels stay as they are. */
export function registrable(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (isIp(h)) return h;
  const parts = h.split('.');
  if (parts.length <= 2) return h;
  const n = MULTI_SUFFIX.has(parts.slice(-2).join('.')) ? 3 : 2;
  return parts.slice(-n).join('.');
}
/** Reserved test names and loopback may match over plain http; every other domain entry needs https. */
const isTestHost = (h: string): boolean => /(^|\.)(test|localhost)$/.test(h) || h === 'localhost' || h === '127.0.0.1';
/** A saved domain entry: an exact origin when typed with a scheme (`https://login.example.com`), else a registrable domain (`example.com`). */
export function domainEntry(s: string): string | null {
  const t = s.trim();
  if (!t) return null;
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) { const u = new URL(t); return /^https?:$/.test(u.protocol) ? u.origin : null; }
    return registrable(new URL(`https://${t}`).hostname);
  } catch { return null; }
}
/** The registrable domain of a URL or bare host (CSV rows, the learn flow); null for non-web URLs (android://…). */
export function domainOfUrl(s: string): string | null {
  try { const u = new URL(/:\/\//.test(s) ? s.trim() : `https://${s.trim()}`); return /^https?:$/.test(u.protocol) && u.hostname ? registrable(u.hostname) : null; } catch { return null; }
}
const domainOfEntry = (d: string): string => (d.includes('://') ? (() => { try { return registrable(new URL(d).hostname); } catch { return d; } })() : d);
const lev = (a: string, b: string): number => {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length]![b.length]!;
};
/** A page registrable domain that imitates `saved` (typo distance ≤ 2 on the name, the name inside another domain, punycode). */
export function looksLike(pageHost: string, saved: string): boolean {
  const page = registrable(pageHost);
  if (page === saved) return false;
  const name = saved.split('.')[0]!;
  const pname = page.split('.')[0]!;
  if (name.length < 3) return false;
  return pname === name || lev(pname, name) <= 2 || pageHost.toLowerCase().includes(name) || pname.startsWith('xn--');
}
/** Exact match of the page against a login's entries: origin entries by origin, domain entries by registrable domain (+ https). */
/** VaultService.cardFilledOn: a fill (page, time) in the last 30 min on `url`'s site, or any recent fill when there is no page. */
export function cardOnScreen(fills: Iterable<{ url: string; at: number }>, url: string | null, now = Date.now()): boolean {
  const origin = (u: string) => { try { return new URL(u).origin; } catch { return u; } };
  return [...fills].some((c) => now - c.at < 30 * 60_000 && (!url || origin(c.url) === origin(url)));
}
export function matchPage(domains: string[], pageUrl: string | null): { ok: boolean; domain: string; reason: string | null } {
  const main = domainOfEntry(domains[0] ?? '');
  let u: URL;
  try { u = new URL(pageUrl ?? ''); } catch { return { ok: false, domain: main, reason: `open the ${main} sign-in page in the browser first` }; }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, domain: main, reason: `page is not ${main}` };
  for (const d of domains) {
    if (d.includes('://') ? u.origin === d : registrable(u.hostname) === d && (u.protocol === 'https:' || isTestHost(u.hostname))) return { ok: true, domain: domainOfEntry(d), reason: null };
  }
  const page = registrable(u.hostname);
  const like = domains.map(domainOfEntry).find((d) => looksLike(u.hostname, d));
  if (like) return { ok: false, domain: like, reason: `page is ${page}, which looks like ${like} but is not; never using the saved login there` };
  if (domains.some((d) => !d.includes('://') && registrable(u.hostname) === d)) return { ok: false, domain: main, reason: `page is not https; never using the saved login for ${main} there` };
  // same name, other port or scheme (a saved origin entry): name both origins, not "page is x, not x"
  return { ok: false, domain: main, reason: page === main ? `page is ${u.origin}, not ${domains[0]}` : `page is ${page}, not ${main}` };
}

// ───────────────────────────── TOTP (RFC 6238) ─────────────────────────────
export function base32(s: string): Buffer {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0; let val = 0; const out: number[] = [];
  for (const c of s.toUpperCase().replace(/[\s=-]/g, '')) {
    const i = A.indexOf(c);
    if (i < 0) throw new Error('not base32');
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
/** `otpauth://totp/…?secret=…&digits=&period=&algorithm=` or a bare base32 secret. */
export function parseTotp(s: string): { key: Buffer; digits: number; period: number; algo: string } {
  if (/^otpauth:/i.test(s)) {
    const u = new URL(s);
    return { key: base32(u.searchParams.get('secret') ?? ''), digits: Number(u.searchParams.get('digits') ?? 6), period: Number(u.searchParams.get('period') ?? 30), algo: (u.searchParams.get('algorithm') ?? 'SHA1').toLowerCase() };
  }
  return { key: base32(s), digits: 6, period: 30, algo: 'sha1' };
}
export function totp(key: Buffer, at = Date.now(), digits = 6, period = 30, algo = 'sha1'): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / period)));
  const h = createHmac(algo, key).update(counter).digest();
  const off = h[h.length - 1]! & 15;
  const bin = ((h[off]! & 127) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(bin % 10 ** digits).padStart(digits, '0');
}
const totpNow = (secret: string): string => { const t = parseTotp(secret); return totp(t.key, Date.now(), t.digits, t.period, t.algo); };

// ───────────────────────────── CSV import ─────────────────────────────
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = []; let f = ''; let q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
export type CsvFormat = 'apple' | 'chrome' | 'bitwarden' | '1password' | 'firefox';
export const FORMAT_NAMES: Record<CsvFormat, string> = { apple: 'Apple Passwords', chrome: 'Chrome', bitwarden: 'Bitwarden', '1password': '1Password', firefox: 'Firefox' };
export function detectFormat(header: string[]): CsvFormat | null {
  const h = header.map((x) => x.trim().toLowerCase());
  const has = (...k: string[]) => k.every((x) => h.includes(x));
  if (has('login_uri', 'login_username', 'login_password')) return 'bitwarden';
  if (has('title', 'url', 'username', 'password', 'otpauth') && (h.includes('favorite') || h.includes('archived') || h.includes('tags'))) return '1password';
  if (has('title', 'url', 'username', 'password')) return 'apple';
  if (has('name', 'url', 'username', 'password')) return 'chrome';
  if (has('url', 'username', 'password') && h.includes('formactionorigin')) return 'firefox';
  return null;
}
export interface ImportRow { label: string; url: string; username: string; password: string; totp: string | null; notes: string | null }
export function rowsFromCsv(text: string): { format: CsvFormat; rows: ImportRow[]; skipped: number } {
  const all = parseCsv(text);
  const format = all[0] ? detectFormat(all[0]) : null;
  if (!format) throw apiError('invalid_request', 'Not a password export (Apple Passwords, Chrome, Bitwarden, 1Password or Firefox CSV)', { field: 'csv' });
  const h = all[0]!.map((x) => x.trim().toLowerCase());
  const col = (r: string[], ...names: string[]): string => { for (const n of names) { const i = h.indexOf(n); if (i >= 0 && r[i]?.trim()) return r[i]!.trim(); } return ''; };
  const rows: ImportRow[] = [];
  let skipped = 0;
  for (const r of all.slice(1)) {
    if (format === 'bitwarden' && col(r, 'type') && col(r, 'type') !== 'login') { skipped++; continue; }
    const url = col(r, 'url', 'login_uri');
    const password = col(r, 'password', 'login_password');
    if (!url || !password || !domainOfUrl(url)) { skipped++; continue; }
    rows.push({ label: col(r, 'title', 'name') || domainOfUrl(url)!, url, username: col(r, 'username', 'login_username'), password, totp: col(r, 'otpauth', 'login_totp') || null, notes: col(r, 'notes', 'note') || null });
  }
  return { format, rows, skipped };
}
/** Downloads holds the export (`MAEVE_DOWNLOADS_DIR` in tests). */
export const downloadsDir = (): string => process.env.MAEVE_DOWNLOADS_DIR || join(HOME, 'Downloads');
const EXPORT_MAX_AGE_MS = 24 * 3_600_000;
/** The newest password-export CSV in Downloads from the last 24 h (format from the header line only). */
export function findExport(dir = downloadsDir()): { file: string; path: string; format: CsvFormat; modified_at: string } | null {
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => /\.csv$/i.test(n)); } catch { return null; }
  const fresh = names.map((n) => ({ n, p: join(dir, n), m: statSync(join(dir, n)).mtimeMs })).filter((f) => Date.now() - f.m < EXPORT_MAX_AGE_MS).sort((a, b) => b.m - a.m);
  for (const f of fresh) {
    const head = readFileSync(f.p, 'utf8').split(/\r?\n/, 1)[0] ?? '';
    const format = detectFormat(parseCsv(head)[0] ?? []);
    if (format) return { file: f.n, path: f.p, format, modified_at: new Date(f.m).toISOString() };
  }
  return null;
}
export const EXPORT_STEPS = 'In the Passwords app: File → Export All Passwords… (save it to Downloads), then tap Import again. Chrome, Bitwarden and 1Password CSV exports work too.';

// ───────────────────────────── wire ─────────────────────────────
interface LoginRow { id: string; label: string; domains: string; username_hint: string; has_totp: number; agent_may_use: number; source: string; dup_key: string; created_at: string; updated_at: string; last_used_at: string | null }
interface CardRow { id: string; label: string; cardholder: string; brand: string; last4: string; exp: string; billing: string | null; agent_may_use: number; created_at: string; updated_at: string; last_used_at: string | null }
export interface LoginSecret { username: string; password: string; totp: string | null; notes: string | null }
export interface CardSecret { number: string; cvc: string }
export interface SavedLogin { id: string; label: string; domains: string[]; username_hint: string; has_totp: boolean; agent_may_use: boolean; source: string; created_at: string; updated_at: string; last_used_at: string | null }
export interface SavedCard { id: string; label: string; cardholder: string; brand: string; last4: string; exp: string; billing: Record<string, string> | null; agent_may_use: boolean; created_at: string; updated_at: string; last_used_at: string | null }

export const maskUser = (u: string): string => {
  const [name, at] = u.includes('@') ? [u.slice(0, u.indexOf('@')), u.slice(u.indexOf('@'))] : [u, ''];
  if (!name) return at;
  return name.length <= 2 ? `${name[0]}•${at}` : `${name.slice(0, 2)}${'•'.repeat(Math.min(4, name.length - 2))}${at}`;
};
const dupKey = (domains: string[], username: string): string => createHash('sha256').update(`${domains.map(domainOfEntry)[0]}\n${username.trim().toLowerCase()}`).digest('hex').slice(0, 24);
const brandOf = (n: string): string => (/^4/.test(n) ? 'Visa' : /^(5[1-5]|2[2-7])/.test(n) ? 'Mastercard' : /^3[47]/.test(n) ? 'Amex' : /^6(011|5)/.test(n) ? 'Discover' : 'Card');
const loginWire = (r: LoginRow): SavedLogin => ({ id: r.id, label: r.label, domains: JSON.parse(r.domains), username_hint: r.username_hint, has_totp: r.has_totp === 1, agent_may_use: r.agent_may_use === 1, source: r.source, created_at: r.created_at, updated_at: r.updated_at, last_used_at: r.last_used_at });
const cardWire = (r: CardRow): SavedCard => ({ id: r.id, label: r.label, cardholder: r.cardholder, brand: r.brand, last4: r.last4, exp: r.exp, billing: r.billing ? JSON.parse(r.billing) : null, agent_may_use: r.agent_may_use === 1, created_at: r.created_at, updated_at: r.updated_at, last_used_at: r.last_used_at });

const Domains = z.array(z.string().min(1).max(300)).min(1).max(20);
export const CreateLoginBody = z.object({
  label: z.string().max(120).optional(), domains: Domains, username: z.string().max(300), password: z.string().min(1).max(1000),
  totp: z.string().max(500).nullish(), notes: z.string().max(2000).nullish(), agent_may_use: z.boolean().optional(),
});
export const PatchLoginBody = CreateLoginBody.partial();
const Billing = z.object({ line1: z.string().max(200).optional(), line2: z.string().max(200).optional(), city: z.string().max(100).optional(), region: z.string().max(100).optional(), postal_code: z.string().max(20).optional(), country: z.string().max(60).optional() }).nullish();
export const CreateCardBody = z.object({
  label: z.string().max(120).optional(), cardholder: z.string().max(200), number: z.string().regex(/^[\d ]{12,23}$/), exp: z.string().regex(/^(0?[1-9]|1[0-2])\s*\/\s*(\d{2}|\d{4})$/),
  cvc: z.string().regex(/^\d{3,4}$/), billing: Billing, agent_may_use: z.boolean().optional(),
});
export const PatchCardBody = CreateCardBody.partial();
export const ImportBody = z.object({ file: z.string().max(255).optional(), csv: z.string().max(20_000_000).optional() });
export const ProvidersBody = z.object({ op: z.boolean().optional(), bw: z.boolean().optional() });

// ───────────────────────────── scrubbing (what the model sees) ─────────────────────────────
const MASK = '••••••';
/** textbox names whose value is always masked in snapshot text, saved or not */
export const SECRET_BOX = /pass(word|code|phrase)|\bpin\b|cvc|cvv|csc|security code|card ?number|one.?time|\botp\b|2fa|verification code/i;
const BOX_VALUE = /^(\s*-\s*(?:textbox|spinbutton|searchbox|combobox)\s+"((?:[^"\\]|\\.)*)"(?:\s*\[[^\]]*\])*):\s.+$/gm;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const secretValues = new Map<string, string[]>(); // entry id → values
let secretRe: RegExp | null = null;
const rebuild = (): void => {
  const all = [...new Set([...secretValues.values()].flat().filter((v) => v.length >= 4))];
  const forms = [...new Set(all.flatMap((v) => [v, JSON.stringify(v).slice(1, -1)]))].sort((a, b) => b.length - a.length);
  secretRe = forms.length ? new RegExp(forms.map(escapeRe).join('|'), 'g') : null;
};
export function rememberSecrets(id: string, values: (string | null | undefined)[]): void {
  const vs = values.filter((v): v is string => !!v);
  secretValues.set(id, vs);
  for (const v of vs) addSecret(v); // PostToolUse redaction of every other tool result
  rebuild();
}
const forgetSecrets = (id: string): void => { secretValues.delete(id); rebuild(); };
/** Masks every stored value and the value of every secret-looking textbox in Playwright snapshot text. */
export function scrubText(text: string): string {
  let out = secretRe ? text.replace(secretRe, MASK) : text;
  out = out.replace(BOX_VALUE, (line, head: string, name: string) => (SECRET_BOX.test(name) ? `${head}: ${MASK}` : line));
  return out;
}
/** One MCP JSON-RPC message (or SSE `data:` line): scrub every string inside, keep the JSON valid. */
export function scrubJsonLine(line: string): string {
  const pre = line.startsWith('data: ') ? 'data: ' : line.startsWith('data:') ? 'data:' : '';
  const body = line.slice(pre.length);
  if (!body.trim().startsWith('{') && !body.trim().startsWith('[')) return line;
  try {
    const walk = (v: unknown): unknown => (typeof v === 'string' ? scrubText(v) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
    return pre + JSON.stringify(walk(JSON.parse(body)));
  } catch { return pre + scrubText(body); }
}
/** The browser proxy's response filter: line-buffered, so SSE streams stay streams. */
export function scrubStream(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  let buf = '';
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, c) {
      buf += dec.decode(chunk, { stream: true });
      const i = buf.lastIndexOf('\n');
      if (i < 0) return;
      c.enqueue(enc.encode(buf.slice(0, i + 1).split('\n').map(scrubJsonLine).join('\n')));
      buf = buf.slice(i + 1);
    },
    flush(c) { buf += dec.decode(); if (buf) c.enqueue(enc.encode(buf.split('\n').map(scrubJsonLine).join('\n'))); },
  }));
}

// ───────────────────────────── browser driving (Core-side) ─────────────────────────────
interface Field { role: string; name: string; ref: string }
const fieldsOf = (snap: string): Field[] => snap.split('\n').flatMap((l) => { const m = REF_LINE.exec(l); return m ? [{ role: m[1]!, name: (m[2] ?? '').replace(/\\(.)/g, '$1'), ref: m[3]! }] : []; });
const OTP_BOX = /one.?time|\botp\b|\bcode\b|2fa|two.?factor|verification|authenticat|security code|\btoken\b/i;
const PASS_BOX = /pass(word|code|phrase)/i;
const USER_BOX = /e-?mail|user|login|account|phone|identifier|sign.?in/i;
const isBox = (f: Field): boolean => f.role === 'textbox' || f.role === 'combobox' || f.role === 'spinbutton';
const kindOf = (f: Field): 'otp' | 'pass' | 'user' | null => (!isBox(f) ? null : OTP_BOX.test(f.name) && !/^password$/i.test(f.name) ? 'otp' : PASS_BOX.test(f.name) ? 'pass' : USER_BOX.test(f.name) ? 'user' : null);
type Call = (name: string, args: Record<string, unknown>) => Promise<string>;
const textOfResult = (r: unknown): string => ((r as { content?: { type: string; text?: string }[] }).content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n');

export async function drive<T>(ctx: Ctx, run: (call: Call) => Promise<T>, alive: () => boolean = () => true): Promise<T> {
  // Stop (or the turn ending) between two steps ends the fill: no value is typed after the owner pressed Stop
  const fn = (call: Call) => run(async (name, args) => { if (!alive()) throw new Error('stopped'); return call(name, args); });
  if (ctx.settings.get().web_browser === 'safari') {
    // Maeve's window in the owner's Safari: Core calls the page tools itself (dynamic import: safari.ts imports this module)
    const safari = (await import('./tools/safari.ts')).safariCall(ctx);
    return fn(async (name, args) => {
      const r = await safari(name, args);
      if (r.isError) throw new Error(`${name} failed`);
      return textOfResult(r);
    });
  }
  await ctx.tools.playwright.ensureRunning();
  return withMcpClient(ctx.tools.playwright.mcpConfig(), (client) => fn(async (name, args) => {
    const { origin: _, ...rest } = args; // the Safari path's origin pin; Playwright's tools take no such argument
    const r = await client.callTool({ name, arguments: rest });
    if ((r as { isError?: boolean }).isError) throw new Error(`${name} failed`); // the raw Playwright text may echo a typed value: never surfaced
    return textOfResult(r);
  }), 60_000);
}
/** Make the Core client's current tab the one the model is on (a new MCP client starts on the first tab). */
async function focusTab(call: Call, wantUrl: string | null): Promise<string> {
  let snap = await call('browser_snapshot', {});
  if (!wantUrl || PAGE_URL.exec(snap)?.[1] === wantUrl) return snap;
  const list = await call('browser_tabs', { action: 'list' });
  for (const m of list.matchAll(/^- (\d+):.*\] ?\((\S+)\)$/gm)) { // Playwright `[title](url)`, Safari `[title] (url)`
    if (m[2] === wantUrl) { await call('browser_tabs', { action: 'select', index: Number(m[1]) }); snap = await call('browser_snapshot', {}); break; }
  }
  return snap;
}
/** Removes stored values from Playwright's own snapshot files (browser-out/, written for some results) touched since `since`. */
function scrubOutputDir(since: number): void {
  const dir = wsPath('browser-out');
  try {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (!/\.(yml|yaml|md|txt|log)$/.test(n) || statSync(p).mtimeMs < since - 1000) continue;
      const t = readFileSync(p, 'utf8');
      const s = scrubText(t);
      if (s !== t) writeFileSync(p, s);
    }
  } catch { /* no output dir */ }
}

// ───────────────────────────── the vault ─────────────────────────────
export type LoginResult = { ok: true; text: string } | { ok: false; text: string };
export interface Vault {
  list(): { logins: SavedLogin[]; cards: SavedCard[] };
  createLogin(b: z.infer<typeof CreateLoginBody>, source?: string): Promise<SavedLogin>;
  patchLogin(id: string, b: z.infer<typeof PatchLoginBody>): Promise<SavedLogin>;
  deleteLogin(id: string): void;
  revealLogin(id: string): Promise<LoginSecret & { totp_code: string | null }>;
  createCard(b: z.infer<typeof CreateCardBody>): Promise<SavedCard>;
  patchCard(id: string, b: z.infer<typeof PatchCardBody>): Promise<SavedCard>;
  deleteCard(id: string): void;
  revealCard(id: string): Promise<CardSecret>;
  importCsv(text: string): Promise<{ format: string; imported: number; duplicates: number; skipped: number }>;
  /** model-facing: labels, domains, 2FA; usable logins only */
  forModel(): { label: string; domains: string[]; has_totp: boolean }[];
  /** a usable saved login for this page host (so the browser does not hand a login page to the owner) */
  hasLoginFor(host: string | null): boolean;
  /** the tool body of `login_with_saved_password` (gate already allowed it) */
  signIn(threadId: string, siteOrLabel: string, pageUrl: string | null, opts: { learn?: (domain: string) => Promise<{ username: string; password: string } | null>; alive?: () => boolean }): Promise<LoginResult>;
  fillCard(threadId: string, label: string | null, pageUrl: string | null, alive?: () => boolean): Promise<LoginResult & { host?: string }>;
  /** A card was typed in the last 30 min and a screenshot from a chat on `url` could show it: one on that site (any chat, any path:
   *  checkouts move with pushState), or one with no page of its own (Maeve Control, the main chat), whose screen may show it. */
  cardFilledOn(url: string | null): boolean;
  providers(): { id: 'op' | 'bw'; name: string; enabled: boolean }[];
  setProviders(b: z.infer<typeof ProvidersBody>): void;
  /** startup: load every stored value into the scrub list (async, Keychain reads) */
  load(): Promise<void>;
}

export function createVault(ctx: Ctx): Vault {
  const db: Database = ctx.db;
  const loginRows = (): LoginRow[] => db.query<LoginRow, []>('SELECT * FROM vault_logins ORDER BY label COLLATE NOCASE').all();
  const loginRow = (id: string): LoginRow => { const r = db.query<LoginRow, [string]>('SELECT * FROM vault_logins WHERE id = ?').get(id); if (!r) throw apiError('not_found', 'No such saved login'); return r; };
  const cardRow = (id: string): CardRow => { const r = db.query<CardRow, [string]>('SELECT * FROM vault_cards WHERE id = ?').get(id); if (!r) throw apiError('not_found', 'No such saved card'); return r; };
  const cleanDomains = (ds: string[]): string[] => {
    const out = [...new Set(ds.map(domainEntry).filter((d): d is string => !!d))];
    if (!out.length) throw apiError('invalid_request', 'Add at least one website (example.com or https://login.example.com)', { field: 'domains' });
    return out;
  };
  const getSecret = (id: string) => vaultKeychain.get<LoginSecret>(serviceOf('login', id));
  const touch = (table: 'vault_logins' | 'vault_cards', id: string): void => void db.query(`UPDATE ${table} SET last_used_at = ? WHERE id = ?`).run(nowIso(), id);
  const settingsKey = 'vault_providers';
  const providerPrefs = (): { op?: boolean; bw?: boolean } => { try { return JSON.parse(db.query<{ value: string }, [string]>('SELECT value FROM settings WHERE key = ?').get(settingsKey)?.value ?? '{}'); } catch { return {}; } };

  /** usable logins matching a label, a domain or a URL */
  const resolve = (q: string): LoginRow[] => {
    const rows = loginRows().filter((r) => r.agent_may_use === 1);
    const byLabel = rows.filter((r) => r.label.toLowerCase() === q.trim().toLowerCase());
    if (byLabel.length) return byLabel;
    const host = (() => { try { return new URL(/:\/\//.test(q) ? q : `https://${q.trim()}`).hostname; } catch { return ''; } })();
    if (!host) return [];
    const reg = registrable(host);
    return rows.filter((r) => (JSON.parse(r.domains) as string[]).some((d) => domainOfEntry(d) === reg));
  };
  /** the login the gate and the tool agree on: named by the model, else the page's site; must match the page */
  const pick = (siteOrLabel: string, pageUrl: string | null): { row: LoginRow | null; candidates: LoginRow[] } => {
    const named = siteOrLabel.trim() ? resolve(siteOrLabel) : [];
    const cands = named.length ? named : pageUrl ? resolve(pageUrl) : [];
    const row = cands.find((r) => matchPage(JSON.parse(r.domains), pageUrl).ok) ?? cands[0] ?? null;
    return { row, candidates: cands };
  };
  const pageHost = (url: string | null): string | null => { try { return url ? new URL(url).hostname : null; } catch { return null; } };
  const cardPages = new Map<string, { url: string; at: number }>(); // thread → the page a card was typed into

  // the gate's view (SPEC §6): deny on origin mismatch / lookalike, "used today" for the once-a-day ask
  registerVaultGate({
    login(siteOrLabel, pageUrl) {
      if (!pageUrl || !/^https?:/.test(pageUrl)) return { deny: 'open the sign-in page in the browser first', domain: null, label: null, usedToday: false, none: false };
      const { row } = pick(siteOrLabel, pageUrl);
      if (!row) {
        const host = pageHost(pageUrl)!;
        const like = loginRows().flatMap((r) => (JSON.parse(r.domains) as string[]).map(domainOfEntry)).find((d) => looksLike(host, d));
        if (like) return { deny: `page is ${registrable(host)}, which looks like ${like} but is not; never using a saved login there`, domain: registrable(host), label: null, usedToday: false, none: true };
        const named = siteOrLabel.trim() && !/:\/\//.test(siteOrLabel) ? domainEntry(siteOrLabel) : null;
        if (named && named !== registrable(host) && /\./.test(siteOrLabel)) return { deny: `page is ${registrable(host)}, not ${named}`, domain: named, label: null, usedToday: false, none: true };
        return { deny: null, domain: registrable(host), label: null, usedToday: false, none: true };
      }
      const m = matchPage(JSON.parse(row.domains), pageUrl);
      return { deny: m.reason, domain: m.domain, label: row.label, usedToday: !!row.last_used_at && localDay(new Date(row.last_used_at)) === localDay(), none: false };
    },
    card(label) {
      const rows = db.query<CardRow, []>('SELECT * FROM vault_cards WHERE agent_may_use = 1 ORDER BY last_used_at DESC').all();
      const r = label ? rows.find((x) => x.label.toLowerCase() === label.toLowerCase() || x.last4 === label.replace(/\D/g, '').slice(-4)) : rows[0];
      return r ? { label: r.label, last4: r.last4, brand: r.brand } : null;
    },
  });

  const fillLogin = async (call: Call, domains: string[], secret: LoginSecret, pageUrl: string | null): Promise<LoginResult> => {
    let snap = await focusTab(call, pageUrl);
    let user = false; let pass = false; let otp = false;
    let domain = domainOfEntry(domains[0]!);
    for (let step = 0; step < 6; step++) {
      const url = PAGE_URL.exec(snap)?.[1] ?? null;
      const m = matchPage(domains, url); // re-checked before every keystroke: a redirect off the saved site stops here
      if (!m.ok) return { ok: false, text: m.reason ?? `page is not ${domain}` };
      domain = m.domain;
      const origin = new URL(url!).origin; // passed with every value typed: Safari types only while the page is still here
      const fs = fieldsOf(snap);
      const pf = fs.find((f) => kindOf(f) === 'pass');
      const uf = fs.find((f) => kindOf(f) === 'user');
      const of = fs.find((f) => kindOf(f) === 'otp');
      if (pf && !pass) {
        if (uf && !user && secret.username) {
          const after = await call('browser_type', { element: uf.name || 'username', target: uf.ref, text: secret.username, origin });
          user = true;
          const now = PAGE_URL.exec(after)?.[1];
          if (now && now !== url) { snap = await call('browser_snapshot', {}); continue; } // the page moved: check it again before the password
        }
        await call('browser_type', { element: pf.name || 'password', target: pf.ref, text: secret.password, submit: true, origin });
        pass = true;
      } else if (uf && !user && !pass && secret.username) {
        await call('browser_type', { element: uf.name || 'username', target: uf.ref, text: secret.username, submit: true, origin }); // two-step: email → Next
        user = true;
      } else if (of && pass && !otp) {
        if (!secret.totp) return { ok: true, text: `Filled login on ${domain}; the site now asks for a one-time code (ask the owner for it)` };
        await call('browser_type', { element: of.name || 'code', target: of.ref, text: totpNow(secret.totp), submit: true, origin });
        otp = true;
      } else break;
      await call('browser_wait_for', { time: 1 }).catch(() => '');
      snap = await call('browser_snapshot', {});
    }
    if (!user && !pass) return { ok: false, text: `no sign-in form found on ${domain}` };
    if (!pass) return { ok: true, text: `Filled the username on ${domain}; no password field appeared` };
    const still = fieldsOf(snap).some((f) => kindOf(f) === 'pass');
    return { ok: true, text: still ? `Filled login on ${domain} (the sign-in page is still showing; check it)` : `Signed in to ${domain}` };
  };

  const providerLookup = async (domain: string): Promise<LoginSecret | null> => {
    const prefs = providerPrefs();
    const run = async (argv: string[]): Promise<string | null> => {
      const p = Bun.spawn(argv, { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore' });
      const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
      return code === 0 ? out : null;
    };
    // ponytail: first matching item only; no caching, nothing stored (values stay in this process for one fill)
    if (prefs.op && Bun.which('op')) {
      const items = JSON.parse((await run(['op', 'item', 'list', '--categories', 'Login', '--format', 'json'])) ?? '[]') as { id: string; urls?: { href: string }[] }[];
      const hit = items.find((i) => (i.urls ?? []).some((u) => domainOfUrl(u.href) === domain));
      if (hit) {
        const item = JSON.parse((await run(['op', 'item', 'get', hit.id, '--format', 'json', '--reveal'])) ?? 'null') as { fields?: { id?: string; purpose?: string; type?: string; value?: string; totp?: string }[] } | null;
        const f = item?.fields ?? [];
        const password = f.find((x) => x.purpose === 'PASSWORD')?.value;
        if (password) return { username: f.find((x) => x.purpose === 'USERNAME')?.value ?? '', password, totp: f.find((x) => x.type === 'OTP')?.value ?? null, notes: null };
      }
    }
    if (prefs.bw && Bun.which('bw')) {
      const items = JSON.parse((await run(['bw', 'list', 'items', '--url', domain])) ?? '[]') as { login?: { username?: string; password?: string; totp?: string } }[];
      const l = items.find((i) => i.login?.password)?.login;
      if (l?.password) return { username: l.username ?? '', password: l.password, totp: l.totp ?? null, notes: null };
    }
    return null;
  };

  const vault: Vault = {
    list: () => ({ logins: loginRows().map(loginWire), cards: db.query<CardRow, []>('SELECT * FROM vault_cards ORDER BY label COLLATE NOCASE').all().map(cardWire) }),
    async createLogin(b, source = 'owner') {
      const id = randomUUID();
      const domains = cleanDomains(b.domains);
      const secret: LoginSecret = { username: b.username, password: b.password, totp: b.totp?.trim() || null, notes: b.notes ?? null };
      if (secret.totp) { try { parseTotp(secret.totp); } catch { throw apiError('invalid_request', 'The 2FA secret is not a base32 key or an otpauth:// link', { field: 'totp' }); } }
      await vaultKeychain.set(serviceOf('login', id), secret);
      const now = nowIso();
      db.query('INSERT INTO vault_logins (id, label, domains, username_hint, has_totp, agent_may_use, source, dup_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, b.label?.trim() || domainOfEntry(domains[0]!), JSON.stringify(domains), maskUser(b.username), secret.totp ? 1 : 0, b.agent_may_use === false ? 0 : 1, source, dupKey(domains, b.username), now, now);
      rememberSecrets(id, [secret.password, secret.totp]);
      return loginWire(loginRow(id));
    },
    async patchLogin(id, b) {
      const row = loginRow(id);
      const domains = b.domains ? cleanDomains(b.domains) : (JSON.parse(row.domains) as string[]);
      let hint = row.username_hint; let hasTotp = row.has_totp; let key = row.dup_key;
      if (b.username !== undefined || b.password !== undefined || b.totp !== undefined || b.notes !== undefined || b.domains) {
        const cur = (await getSecret(id)) ?? { username: '', password: '', totp: null, notes: null };
        const next: LoginSecret = { username: b.username ?? cur.username, password: b.password ?? cur.password, totp: b.totp === undefined ? cur.totp : b.totp?.trim() || null, notes: b.notes === undefined ? cur.notes : b.notes };
        if (next.totp) { try { parseTotp(next.totp); } catch { throw apiError('invalid_request', 'The 2FA secret is not a base32 key or an otpauth:// link', { field: 'totp' }); } }
        if (b.username !== undefined || b.password !== undefined || b.totp !== undefined || b.notes !== undefined) await vaultKeychain.set(serviceOf('login', id), next);
        hint = maskUser(next.username); hasTotp = next.totp ? 1 : 0; key = dupKey(domains, next.username);
        rememberSecrets(id, [next.password, next.totp]);
      }
      db.query('UPDATE vault_logins SET label = ?, domains = ?, username_hint = ?, has_totp = ?, agent_may_use = ?, dup_key = ?, updated_at = ? WHERE id = ?')
        .run(b.label?.trim() || row.label, JSON.stringify(domains), hint, hasTotp, b.agent_may_use === undefined ? row.agent_may_use : b.agent_may_use ? 1 : 0, key, nowIso(), id);
      return loginWire(loginRow(id));
    },
    deleteLogin(id) { loginRow(id); vaultKeychain.delete(serviceOf('login', id)); db.query('DELETE FROM vault_logins WHERE id = ?').run(id); forgetSecrets(id); },
    async revealLogin(id) {
      loginRow(id);
      const s = await getSecret(id);
      if (!s) throw apiError('not_found', 'The Keychain item for this login is missing');
      let code: string | null = null;
      try { code = s.totp ? totpNow(s.totp) : null; } catch { code = null; }
      return { ...s, totp_code: code };
    },
    async createCard(b) {
      const id = randomUUID();
      const number = b.number.replace(/\D/g, '');
      const [mm, yy] = b.exp.split('/').map((x) => x.trim()) as [string, string];
      await vaultKeychain.set(serviceOf('card', id), { number, cvc: b.cvc } satisfies CardSecret);
      const now = nowIso();
      db.query('INSERT INTO vault_cards (id, label, cardholder, brand, last4, exp, billing, agent_may_use, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, b.label?.trim() || `${brandOf(number)} ${number.slice(-4)}`, b.cardholder, brandOf(number), number.slice(-4), `${mm.padStart(2, '0')}/${yy.length === 2 ? `20${yy}` : yy}`, b.billing ? JSON.stringify(b.billing) : null, b.agent_may_use === false ? 0 : 1, now, now);
      rememberSecrets(id, [number, b.cvc.length >= 4 ? b.cvc : null]);
      return cardWire(cardRow(id));
    },
    async patchCard(id, b) {
      const row = cardRow(id);
      let { brand, last4, exp } = row;
      if (b.number !== undefined || b.cvc !== undefined) {
        const cur = (await vaultKeychain.get<CardSecret>(serviceOf('card', id))) ?? { number: '', cvc: '' };
        const next = { number: b.number?.replace(/\D/g, '') ?? cur.number, cvc: b.cvc ?? cur.cvc };
        await vaultKeychain.set(serviceOf('card', id), next);
        brand = brandOf(next.number); last4 = next.number.slice(-4);
        rememberSecrets(id, [next.number, next.cvc.length >= 4 ? next.cvc : null]);
      }
      if (b.exp) { const [mm, yy] = b.exp.split('/').map((x) => x.trim()) as [string, string]; exp = `${mm.padStart(2, '0')}/${yy.length === 2 ? `20${yy}` : yy}`; }
      db.query('UPDATE vault_cards SET label = ?, cardholder = ?, brand = ?, last4 = ?, exp = ?, billing = ?, agent_may_use = ?, updated_at = ? WHERE id = ?')
        .run(b.label?.trim() || row.label, b.cardholder ?? row.cardholder, brand, last4, exp, b.billing === undefined ? row.billing : b.billing ? JSON.stringify(b.billing) : null, b.agent_may_use === undefined ? row.agent_may_use : b.agent_may_use ? 1 : 0, nowIso(), id);
      return cardWire(cardRow(id));
    },
    deleteCard(id) { cardRow(id); vaultKeychain.delete(serviceOf('card', id)); db.query('DELETE FROM vault_cards WHERE id = ?').run(id); forgetSecrets(id); },
    async revealCard(id) { cardRow(id); const s = await vaultKeychain.get<CardSecret>(serviceOf('card', id)); if (!s) throw apiError('not_found', 'The Keychain item for this card is missing'); return s; },
    async importCsv(text) {
      const { format, rows, skipped } = rowsFromCsv(text);
      const seen = new Set(loginRows().map((r) => r.dup_key));
      let imported = 0; let duplicates = 0;
      for (const r of rows) {
        const domains = [domainOfUrl(r.url)!];
        const key = dupKey(domains, r.username);
        if (seen.has(key)) { duplicates++; continue; }
        seen.add(key);
        let totpOk = r.totp;
        if (totpOk) { try { parseTotp(totpOk); } catch { totpOk = null; } }
        await vault.createLogin({ label: r.label, domains, username: r.username, password: r.password, totp: totpOk, notes: r.notes }, `import:${format}`);
        imported++;
      }
      return { format: FORMAT_NAMES[format], imported, duplicates, skipped };
    },
    forModel: () => loginRows().filter((r) => r.agent_may_use === 1).map((r) => ({ label: r.label, domains: (JSON.parse(r.domains) as string[]).map(domainOfEntry), has_totp: r.has_totp === 1 })),
    hasLoginFor(host) {
      if (!host) return false;
      return loginRows().some((r) => r.agent_may_use === 1 && matchPage(JSON.parse(r.domains), `https://${host}/`).ok);
    },
    async signIn(_threadId, siteOrLabel, pageUrl, opts) {
      const started = Date.now();
      try {
        const { row } = pick(siteOrLabel, pageUrl);
        if (!row) {
          const all = loginRows();
          const named = all.find((r) => r.label.toLowerCase() === siteOrLabel.trim().toLowerCase() && r.agent_may_use === 0);
          if (named) return { ok: false, text: `the owner turned off ${named.label} for ${ctx.settings.get().agent_name}; ask them to allow it in Settings → Credentials` };
          const host = pageHost(pageUrl);
          if (!host) return { ok: false, text: 'open the sign-in page in the browser first' };
          const domain = registrable(host);
          const fromProvider = await providerLookup(domain).catch(() => null);
          if (fromProvider) {
            rememberSecrets(`provider:${domain}`, [fromProvider.password, fromProvider.totp]);
            return await drive(ctx, (call) => fillLogin(call, [domain], fromProvider, pageUrl), opts.alive);
          }
          const learned = opts.learn ? await opts.learn(domain) : null;
          if (!learned) return { ok: false, text: `no saved login for ${domain}; the owner can add one in Settings → Credentials → Passwords` };
          const saved = await vault.createLogin({ domains: [domain], username: learned.username, password: learned.password }, 'learned');
          touch('vault_logins', saved.id);
          const secret = (await getSecret(saved.id))!;
          return await drive(ctx, (call) => fillLogin(call, [domain], secret, pageUrl), opts.alive);
        }
        const domains = JSON.parse(row.domains) as string[];
        const m = matchPage(domains, pageUrl);
        if (!m.ok) return { ok: false, text: m.reason! };
        const secret = await getSecret(row.id);
        if (!secret) return { ok: false, text: `the Keychain item for ${row.label} is missing; the owner can re-add it in Settings → Credentials` };
        touch('vault_logins', row.id);
        try { ctx.browser.setOwnerDriving(false); } catch { /* browser not wired */ }
        return await drive(ctx, (call) => fillLogin(call, domains, secret, pageUrl), opts.alive);
      } catch (e) {
        return { ok: false, text: `could not use the saved login (${e instanceof Error && /^(browser_\w+ failed|stopped)$/.test(e.message) ? e.message : 'browser error'})` };
      } finally {
        scrubOutputDir(started);
      }
    },
    async fillCard(threadId, label, pageUrl, alive) {
      const started = Date.now();
      const rows = db.query<CardRow, []>('SELECT * FROM vault_cards WHERE agent_may_use = 1 ORDER BY last_used_at DESC').all();
      const row = label ? rows.find((x) => x.label.toLowerCase() === label.toLowerCase() || x.last4 === label.replace(/\D/g, '').slice(-4)) : rows[0];
      if (!row) return { ok: false, text: label ? `no saved card "${label}"` : 'no saved card; the owner can add one in Settings → Credentials → Cards' };
      const secret = await vaultKeychain.get<CardSecret>(serviceOf('card', row.id));
      if (!secret) return { ok: false, text: `the Keychain item for ${row.label} is missing` };
      const host = (() => { try { return new URL(pageUrl ?? '').host; } catch { return null; } })(); // with the port, like the gate's site
      const [mm, yyyy] = row.exp.split('/') as [string, string];
      const billing = row.billing ? (JSON.parse(row.billing) as Record<string, string>) : {};
      try {
        if (pageUrl) cardPages.set(threadId, { url: pageUrl, at: Date.now() }); // before the first digit: a fill cut short leaves some on the page
        const filled = await drive(ctx, async (call) => {
          const snap = await focusTab(call, pageUrl);
          if (PAGE_URL.exec(snap)?.[1] !== pageUrl) throw new Error('page changed');
          const fs = fieldsOf(snap).filter(isBox);
          const by = (re: RegExp, not?: RegExp) => fs.find((f) => re.test(f.name) && !(not && not.test(f.name)));
          const plan: [Field | undefined, string][] = [
            [by(/card ?(number|no)|credit card|debit card|cc.?num|^number$/i), secret.number],
            [by(/cvc|cvv|csc|security code/i), secret.cvc],
            [by(/name on card|card ?holder|cardholder/i), row.cardholder],
            [by(/zip|postal/i), billing.postal_code ?? ''],
          ];
          const exp = by(/expir|exp\.?( date)?\b|mm ?\/ ?yy/i, /month|year/i);
          if (exp) plan.push([exp, /yyyy/i.test(exp.name) ? `${mm}/${yyyy}` : `${mm}/${yyyy.slice(-2)}`]);
          else { plan.push([by(/month|^mm$/i), mm]); plan.push([by(/year|^yy(yy)?$/i), /yyyy/i.test(by(/year/i)?.name ?? '') ? yyyy : yyyy.slice(-2)]); }
          const origin = new URL(pageUrl!).origin;
          let n = 0;
          for (const [f, v] of plan) {
            if (!f || !v) continue;
            const after = f.role === 'combobox' ? await call('browser_select_option', { element: f.name, target: f.ref, values: [v] }).catch(() => '')
              : await call('browser_type', { element: f.name || 'card field', target: f.ref, text: v, origin });
            n++;
            const now = PAGE_URL.exec(after)?.[1];
            if (now && now !== pageUrl) throw new Error('page changed'); // no more card values once the page has moved
          }
          return n;
        }, alive);
        if (!filled) return { ok: false, text: `no card fields found on ${host}` };
        touch('vault_cards', row.id);
        return { ok: true, text: `Filled ${row.brand} ending ${row.last4} on ${host}`, host: host ?? undefined };
      } catch {
        return { ok: false, text: `could not fill the card on ${host ?? 'this page'}` };
      } finally {
        scrubOutputDir(started);
      }
    },
    cardFilledOn: (url) => cardOnScreen(cardPages.values(), url),
    providers() {
      const p = providerPrefs();
      return ([['op', '1Password'], ['bw', 'Bitwarden']] as const).filter(([bin]) => !!Bun.which(bin)).map(([id, name]) => ({ id, name, enabled: !!p[id] }));
    },
    setProviders(b) {
      const next = { ...providerPrefs(), ...b };
      db.query('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(settingsKey, JSON.stringify(next), nowIso());
    },
    async load() {
      for (const r of loginRows()) { const s = await getSecret(r.id); if (s) rememberSecrets(r.id, [s.password, s.totp]); }
      for (const r of db.query<{ id: string }, []>('SELECT id FROM vault_cards').all()) {
        const s = await vaultKeychain.get<CardSecret>(serviceOf('card', r.id));
        if (s) rememberSecrets(r.id, [s.number, s.cvc.length >= 4 ? s.cvc : null]);
      }
    },
  };
  return vault;
}

// ───────────────────────────── HTTP (PROTOCOL §3.21) ─────────────────────────────
type On = (method: string, path: string, h: (c: { req: Request; p: Record<string, string> }) => unknown) => void;
type Body = <S extends z.ZodType>(req: Request, schema: S) => Promise<z.infer<S>>;
export function vaultRoutes(ctx: Ctx, on: On, body: Body): void {
  const v = (): Vault => ctx.vault;
  const created = (x: unknown) => new Response(JSON.stringify(x), { status: 201, headers: { 'content-type': 'application/json; charset=utf-8' } });
  const gone = () => new Response(null, { status: 204 });
  on('GET', '/api/vault', () => ({ ...v().list(), providers: v().providers() }));
  on('POST', '/api/vault/logins', async (c) => created(await v().createLogin(await body(c.req, CreateLoginBody))));
  on('PATCH', '/api/vault/logins/:id', async (c) => v().patchLogin(c.p.id!, await body(c.req, PatchLoginBody)));
  on('DELETE', '/api/vault/logins/:id', (c) => { v().deleteLogin(c.p.id!); return gone(); });
  on('POST', '/api/vault/logins/:id/reveal', (c) => v().revealLogin(c.p.id!));
  on('POST', '/api/vault/cards', async (c) => created(await v().createCard(await body(c.req, CreateCardBody))));
  on('PATCH', '/api/vault/cards/:id', async (c) => v().patchCard(c.p.id!, await body(c.req, PatchCardBody)));
  on('DELETE', '/api/vault/cards/:id', (c) => { v().deleteCard(c.p.id!); return gone(); });
  on('POST', '/api/vault/cards/:id/reveal', (c) => v().revealCard(c.p.id!));
  on('PATCH', '/api/vault/providers', async (c) => { v().setProviders(await body(c.req, ProvidersBody)); return { providers: v().providers() }; });
  /** The newest password export in Downloads (last 24 h): name + login count only. */
  on('GET', '/api/vault/import', () => {
    const f = findExport();
    if (!f) return { found: null, steps: EXPORT_STEPS };
    const { rows } = rowsFromCsv(readFileSync(f.path, 'utf8'));
    return { found: { file: f.file, format: FORMAT_NAMES[f.format], count: rows.length, modified_at: f.modified_at }, steps: EXPORT_STEPS };
  });
  /** Import `{file}` (a name `GET` found in Downloads; deleted afterwards) or `{csv}` text. */
  on('POST', '/api/vault/import', async (c) => {
    const b = await body(c.req, ImportBody);
    let text = b.csv ?? null;
    let path: string | null = null;
    if (!text) {
      const f = findExport();
      if (!f || !b.file || basename(b.file) !== f.file) throw apiError('not_found', 'No password export in Downloads from the last 24 hours', { field: 'file' });
      path = f.path;
      text = readFileSync(path, 'utf8');
    }
    const r = await v().importCsv(text);
    let deleted = false;
    if (path) { try { rmSync(path); deleted = !existsSync(path); } catch { deleted = false; } }
    const skipped = r.duplicates + r.skipped;
    return { ...r, deleted_file: deleted, message: `Imported ${r.imported} login${r.imported === 1 ? '' : 's'}${skipped ? `, ${skipped} skipped` : ''}.${path ? (deleted ? ` Deleted ${basename(path)} from Downloads.` : ` Delete ${basename(path)} from Downloads now.`) : ''}` };
  });
}

// ───────────────────────────── maeve tools (SPEC §5 table, §4.15b) ─────────────────────────────
const say = (t: string, isError = false) => ({ content: [{ type: 'text' as const, text: t }], isError });
export const VAULT_TOOL_NAMES = ['list_saved_logins', 'login_with_saved_password', 'fill_saved_card'] as const;
export function vaultTools(ctx: Ctx, threadId: string, turnId: () => string | null) {
  const page = (): string | null => { try { return ctx.sessions.currentPage(threadId)?.url ?? null; } catch { return null; } };
  const name = (): string => ctx.settings.get().agent_name;
  /** Still the turn the tool started in, and not cancelled: Stop ends both, and the fill stops before its next step. */
  const aliveFor = (extra: unknown): (() => boolean) => {
    const started = turnId();
    const signal = (extra as { signal?: AbortSignal } | undefined)?.signal;
    return () => !signal?.aborted && turnId() === started;
  };
  return [
    tool('list_saved_logins', 'List the websites the owner saved a login for (labels and domains only; you never see usernames or passwords) and the saved payment cards (label, brand, last 4).',
      {}, async () => {
        const logins = ctx.vault.forModel();
        const cards = ctx.vault.list().cards.filter((c) => c.agent_may_use).map((c) => ({ label: c.label, brand: c.brand, last4: c.last4 }));
        return say(JSON.stringify({ logins, cards }, null, 1));
      }, { annotations: { readOnlyHint: true, title: 'List saved logins' } }),
    tool('login_with_saved_password', 'Sign in on the page that is open in the browser with the owner\'s saved login for that site. Maeve Core fills the username, password and 2FA code itself; you never see them. Open the site\'s sign-in page first. Returns "Signed in to <domain>", "Filled login on <domain>" or an error.',
      { site_or_label: z.string().max(300).describe('the site (example.com) or the saved login\'s label; empty = the open page') }, async (args, extra) => {
        const r = await ctx.vault.signIn(threadId, args.site_or_label ?? '', page(), {
          alive: aliveFor(extra),
          learn: async (domain) => {
            const req = ctx.approvals.createInput({
              threadId, toolUseId: null, turnId: turnId(), title: `Sign in to ${domain} once`,
              body: `Type your ${domain} login here and I'll remember it in your Keychain. ${name()} never sees it.`,
              fields: [{ name: 'USERNAME', label: 'Email or username', kind: 'text', hint: null }, { name: 'PASSWORD', label: 'Password', kind: 'secret', hint: null }],
              store: 'none',
            });
            const out = await ctx.approvals.waitInput(req.id);
            return out.status === 'done' && out.values.PASSWORD ? { username: out.values.USERNAME ?? '', password: out.values.PASSWORD } : null;
          },
        });
        return say(r.ok ? `${r.text}. Take a snapshot to continue.` : r.text, !r.ok);
      }, { annotations: { title: 'Sign in with a saved login' } }),
    tool('fill_saved_card', 'Fill the owner\'s saved payment card into the checkout form open in the browser (Maeve Core types the number, expiry and CVC; you never see them). This is the purchase approval: after it, clicking the final Place order / Pay button on the same site goes through without a second card.',
      { label: z.string().max(120).optional().describe('the saved card\'s label or last 4 digits; default = the most recently used card') }, async (args, extra) => {
        const url = page();
        const r = await ctx.vault.fillCard(threadId, args.label ?? null, url, aliveFor(extra));
        if (r.ok && r.host) {
          const p = ctx.sessions.currentPage(threadId);
          ctx.approvals.mintGrant(threadId, { id: `card-${randomUUID()}`, kind: 'MONEY', tool: null, host: r.host, recipients: null, total: p?.total ?? null, bodyHash: null, channel: null, expiresAt: Date.now() + 15 * 60_000, used: false });
        }
        return say(r.ok ? `${r.text}. Review the order, then place it.` : r.text, !r.ok);
      }, { annotations: { destructiveHint: true, title: 'Fill a saved card' } }),
  ];
}
