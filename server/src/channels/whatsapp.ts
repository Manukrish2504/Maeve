// channels/whatsapp.ts — SPEC §4.20 / ARCH §WhatsApp / PROTOCOL §3.14, §7.13, §10.9 / DATA §2 `channels`, §4 channels/ bin/ logs/.
// Supervises the vendored whatsapp-bridge (per-boot secrets, logs/whatsapp.log, restart with backoff), renders the QR string to a PNG data URL
// → `channel.updated`, turns inbound bridge events (webhook, or the messages.db poll when the webhook is silent) into owner messages in `main`
// (`via: whatsapp | whatsapp-contact | whatsapp-forward`), decides approvals from `#n YES|NO`, mirrors every completed Maeve message / card of
// `main` back as text, and audits every outbound send as `channel.whatsapp.send` (kind `channel`, gate kind CHANNEL_REPLY).
import { Database } from 'bun:sqlite';
import type { Subprocess } from 'bun';
import type { McpStdioServerConfig } from '@anthropic-ai/claude-agent-sdk';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import QRCode from 'qrcode';
import { parseChannelDecision } from '../approvals.ts';
import { SERVER_PATH, killStale, reEscape, wsPath } from '../config.ts';
import { WhatsappInboundEvent as InboundSchema } from '../contracts.ts';
import type { Ctx, WaInbound, WhatsappChannel } from '../ctx.ts';
import { auditToWire, channelToWire, getChannel, getThread, nowIso, upsertAudit, uuid } from '../db.ts';
import type { ChannelRow } from '../db.ts';
import { ApiError, apiError } from '../errors.ts';
import { TAINT_BANNER, minimalEnv, registerWhatsappContacts, registerWhatsappLid } from '../gate.ts';
import { inQuietHours } from '../notifications.ts';
import type {
  Approval, AttachmentUpload, AuditRow, Card, Channel, CheckoutDetails, Message, PatchChannelBody, SendDetails, ServerEventData, ServerEventType, WatchedChat, WhatsappChat,
  WhatsappInboundEvent,
} from '../protocol.ts';

export const BRIDGE_BIN = (): string => process.env.MAEVE_WA_BRIDGE_BIN ?? wsPath('bin', 'whatsapp-bridge');
export const STORE_DIR = (): string => wsPath('channels', 'whatsapp', 'store');
const LOG_FILE = (): string => wsPath('logs', 'whatsapp.log');
const MCP_DIR = join(SERVER_PATH, 'vendor', 'whatsapp-mcp', 'whatsapp-mcp-server');
/** Voice notes → text on this Mac (ffmpeg + whisper.cpp); the same script serves the MCP's `download_media`. */
const TRANSCRIBE = join(MCP_DIR, 'transcribe.sh');
const WHISPER_MODEL = (): string => process.env.WHISPER_MODEL ?? wsPath('models', 'ggml-large-v3-turbo-q5_0.bin');
const IMAGE_FILE = /\.(jpe?g|png|webp|gif|heic|heif)$/i;
const POLL_MS = 2_000;
const LINKING_TICK_MS = 1_000;
const STATUS_EVERY_TICKS = 5; // linked: status every 10 s, messages.db poll every 2 s
const WEBHOOK_FRESH_MS = 5_000;
const DECISION_TTL_MS = 10 * 60 * 1000;
const MAX_BACKOFF_MS = 30_000;
const MAX_FAST_CRASHES = 5;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

const digits = (s: string | null | undefined): string => (s ?? '').replace(/\D/g, '');
const userOf = (jid: string): string => jid.split('@')[0]!.split(':')[0]!;
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const isLoopback = (ip: string): boolean => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const money = (v: string | null, currency: string | null): string => (v == null ? '' : (currency ?? 'USD') === 'USD' ? `$${v}` : `${v} ${currency}`);
const errJson = (e: ApiError): Response => new Response(JSON.stringify(e.toJSON()), { status: e.status, headers: { 'content-type': 'application/json; charset=utf-8' } });

// ───────────────────────────── text rendering (SPEC §4.20 outbound) ─────────────────────────────

/** Markdown → WhatsApp formatting: `*bold*`, `_italic_`, ``` fences kept, links as `text (url)`, bullets as `•`. */
export function toWhatsApp(md: string): string {
  return md
    .replace(/```[\w-]*\n([\s\S]*?)```/g, '```$1```')
    .replace(/(^|[^*\w])\*([^*\n]+?)\*(?![*\w])/g, '$1_$2_') // *italic* first, so the bold pass below is not re-italicised
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/__(.+?)__/g, '*$1*')
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/!\[[^\]]*\]\(([^)\s]+)\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
    .replace(/^(\s*)[-*+]\s+\[( |x|X)\]\s+/gm, (_m, ind: string, c: string) => `${ind}${c === ' ' ? '☐' : '☑'} `)
    .replace(/^(\s*)[-*+]\s+/gm, '$1• ')
    .replace(/^>\s?/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The approval card as WhatsApp text: "<title> — <summary>" + money items/total/merchant or send recipients + preview, then the `#n` prompt. */
export function renderApproval(a: Approval, n: number): string {
  const lines: string[] = [];
  if (a.tainted) lines.push(`⚠ ${TAINT_BANNER}`);
  lines.push(`${a.title} — ${a.summary}`);
  if (a.kind === 'money') {
    const d = a.details as CheckoutDetails;
    for (const it of d.items ?? []) lines.push(`• ${it.qty ?? 1}× ${it.name}${it.price ? ` — ${money(it.price, d.currency)}` : ''}`);
    if (d.total) lines.push(`Total ${money(d.total, d.currency)}${d.merchant ? ` · ${d.merchant}` : ''}`);
    if (d.shipping_to) lines.push(`Ships to ${d.shipping_to}`);
  } else if (a.kind === 'send') {
    const d = a.details as SendDetails;
    const to = [...d.to, ...d.cc, ...d.bcc];
    if (to.length) lines.push(`To: ${to.join(', ')}`);
    if (d.subject) lines.push(`Subject: ${d.subject}`);
    if (d.body_preview) lines.push(clip(d.body_preview, 300));
  }
  lines.push(`Approve? Reply #${n} YES or #${n} NO`);
  return lines.join('\n');
}

/** Every card type as text (SPEC §4.20); `null` = nothing to send (live `browser_task` cards). `n` is the `#n` of approval cards. */
export function renderCard(card: Card, n = 1): string | null {
  switch (card.type) {
    case 'approval': case 'checkout': return renderApproval(card.approval, n);
    case 'products': {
      const head = card.title ? [card.title] : [];
      const items = card.products.map((p, i) => {
        const meta = [p.price_display, p.merchant, p.note].filter(Boolean).join(' · ');
        return `${i + 1}. ${p.name}${meta ? ` — ${meta}` : ''}\n${p.url}`;
      });
      return [...head, ...items].join('\n');
    }
    case 'artifact': return `${card.artifact.title} — open it in the Maeve app (Library): ${card.artifact.url}`;
    case 'options': {
      const choices = card.choices.map((c, i) => `${i + 1}. ${c.label}`);
      return [card.prompt, ...choices, `Reply with a number${card.allow_custom ? ' or type your own answer' : ''}.`].join('\n');
    }
    case 'status': case 'notification': return `${card.title}: ${card.body}`;
    case 'goal_update': return `${card.title}: ${card.message ?? card.progress}`;
    case 'idea_reply': return `${card.title}: ${card.why_now}`;
    case 'needs_input': return `Open the Maeve app to enter ${card.input.fields.map((f) => f.label).join(', ')}`;
    case 'browser_task': return null;
  }
}

// ───────────────────────────── contacts and LID resolution (SPEC §4.20) ─────────────────────────────

/** One row of what whatsmeow knows about a person, under either spelling of their JID (privacy LID or phone number). */
interface WaPerson { jid: string; lid: string | null; pn: string | null; full: string; first: string; push: string; business: string; chat: string }
const bare = (jid: string): string => jid.trim().replace(/:\d+@/, '@');
function withDb<T>(storeDir: string, file: string, fn: (db: Database) => T, fallback: T): T {
  const path = join(storeDir, file);
  if (!existsSync(path)) return fallback;
  let db: Database | null = null;
  try { db = new Database(path, { readonly: true }); return fn(db); } catch { return fallback; } finally { db?.close(); }
}
/** `<digits>@lid` ↔ `<digits>@s.whatsapp.net` through `whatsmeow_lid_map`, and the address-book / push / business names of both spellings. */
export function lookupPerson(recipient: string, storeDir = STORE_DIR()): WaPerson {
  const r = recipient.trim();
  const jid = r.includes('@') ? bare(r) : `${digits(r)}@s.whatsapp.net`;
  const user = userOf(jid);
  const p: WaPerson = { jid, lid: null, pn: null, full: '', first: '', push: '', business: '', chat: '' };
  if (jid.endsWith('@lid')) p.lid = user; else if (jid.endsWith('@s.whatsapp.net')) p.pn = user;
  withDb(storeDir, 'whatsapp.db', (db) => {
    if (p.lid && !p.pn) p.pn = db.query<{ pn: string }, [string]>('SELECT pn FROM whatsmeow_lid_map WHERE lid = ?').get(p.lid)?.pn ?? null;
    else if (p.pn && !p.lid) p.lid = db.query<{ lid: string }, [string]>('SELECT lid FROM whatsmeow_lid_map WHERE pn = ?').get(p.pn)?.lid ?? null;
    const jids = [p.lid && `${p.lid}@lid`, p.pn && `${p.pn}@s.whatsapp.net`, jid].filter((x): x is string => !!x);
    const rows = db.query<{ full_name: string | null; first_name: string | null; push_name: string | null; business_name: string | null }, string[]>(
      `SELECT full_name, first_name, push_name, business_name FROM whatsmeow_contacts WHERE their_jid IN (${jids.map(() => '?').join(', ')})`,
    ).all(...jids);
    for (const c of rows) {
      p.full ||= c.full_name?.trim() ?? ''; p.first ||= c.first_name?.trim() ?? ''; p.push ||= c.push_name?.trim() ?? ''; p.business ||= c.business_name?.trim() ?? '';
    }
    return null;
  }, null);
  const chat = withDb(storeDir, 'messages.db', (db) => db.query<{ name: string | null }, [string]>('SELECT name FROM chats WHERE jid = ?').get(jid)?.name?.trim() ?? '', '');
  p.chat = chat && digits(chat) !== chat ? chat : ''; // the bridge stored bare digits when it knew no name
  return p;
}
/** SPEC §4.20 display name: address-book full name, else push name, else business name (else first name / a named chat), or null. */
export const displayName = (p: WaPerson): string | null => p.full || p.push || p.business || p.first || p.chat || null;
/** `+<phone>` of a JID (LID resolved), or null for groups / unmapped LIDs. */
export const phoneOf = (p: WaPerson): string | null => (p.pn ? `+${p.pn}` : null);
/** The one key a person's chat matches under: the phone JID when the LID is mapped, else the JID itself. */
export const chatKey = (jid: string, storeDir = STORE_DIR()): string => {
  const b = bare(jid);
  if (!b.endsWith('@lid')) return b;
  const pn = lookupPerson(b, storeDir).pn;
  return pn ? `${pn}@s.whatsapp.net` : b;
};

/**
 * A send recipient (digits, `+digits`, a user / LID / group JID) → the name the owner knows them by (approval cards): the address-book
 * name, else a named chat (groups), else the contact's self-chosen push name marked `~` as WhatsApp does. Null when nothing is known.
 */
export function contactName(recipient: string, storeDir = STORE_DIR()): string | null {
  const p = lookupPerson(recipient, storeDir);
  return p.full || p.first || p.business || p.chat || (p.push ? `~${p.push}` : null);
}

/** `GET /api/channels/whatsapp/chats?q=`, `whatsapp_find_chat`: chats (any spelling) and address-book people matching a name or number. */
export function findChats(query: string, limit = 20, storeDir = STORE_DIR()): WhatsappChat[] {
  type Contact = { their_jid: string; full_name: string | null; first_name: string | null; push_name: string | null; business_name: string | null };
  const lidMap = new Map<string, string>(withDb(storeDir, 'whatsapp.db', (db) => db.query<{ lid: string; pn: string }, []>('SELECT lid, pn FROM whatsmeow_lid_map').all().map((r) => [r.lid, r.pn] as [string, string]), []));
  const contacts = withDb(storeDir, 'whatsapp.db', (db) => db.query<Contact, []>('SELECT their_jid, full_name, first_name, push_name, business_name FROM whatsmeow_contacts').all(), [] as Contact[]);
  const chats = withDb(storeDir, 'messages.db', (db) => db.query<{ jid: string; name: string | null; t: string | null }, []>('SELECT jid, name, last_message_time t FROM chats ORDER BY last_message_time DESC').all(), []);
  const pnOf = (jid: string): string | null => (jid.endsWith('@lid') ? lidMap.get(userOf(jid)) ?? null : jid.endsWith('@s.whatsapp.net') ? userOf(jid) : null);
  const names = new Map<string, Contact>(); // phone (or raw jid) → best contact row
  for (const c of contacts) {
    const k = pnOf(c.their_jid) ?? c.their_jid;
    const prev = names.get(k);
    if (!prev || (!prev.full_name && c.full_name)) names.set(k, { ...prev, ...Object.fromEntries(Object.entries(c).filter(([, v]) => v)) } as Contact);
  }
  const nameOf = (jid: string, chatName: string | null): string => {
    const c = names.get(pnOf(jid) ?? jid);
    const n = c?.full_name || c?.push_name || c?.business_name || c?.first_name || '';
    return n || (chatName && digits(chatName) !== chatName ? chatName : '') || (pnOf(jid) ? `+${pnOf(jid)}` : userOf(jid));
  };
  const toIso = (t: string | null): string | null => { const ms = t ? Date.parse(t.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')) : NaN; return Number.isFinite(ms) ? new Date(ms).toISOString() : null; };
  const q = query.trim().toLowerCase();
  const qd = digits(q);
  const hit = (name: string, phone: string | null, jid: string): boolean => {
    if (!q) return true;
    const c = names.get(pnOf(jid) ?? jid);
    const hay = [name, c?.full_name, c?.first_name, c?.push_name, c?.business_name].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(q) || (qd.length >= 3 && (phone ?? '').includes(qd));
  };
  const out: WhatsappChat[] = [];
  const seen = new Set<string>();
  for (const c of chats) {
    if (!/@(s\.whatsapp\.net|lid|g\.us)$/.test(c.jid)) continue;
    const pn = pnOf(c.jid);
    const isGroup = c.jid.endsWith('@g.us');
    const name = isGroup ? (c.name || 'Group') : nameOf(c.jid, c.name);
    if (pn) seen.add(pn);
    if (!hit(name, pn, c.jid)) continue;
    out.push({ jid: c.jid, name, phone: pn ? `+${pn}` : null, is_group: isGroup, last_message_at: toIso(c.t) });
    if (out.length >= limit) return out;
  }
  if (!q) return out;
  for (const [k, c] of names) { // address-book people without a chat on this device yet
    if (seen.has(k) || !/^\d+$/.test(k)) continue;
    const jid = `${k}@s.whatsapp.net`;
    const name = nameOf(jid, null);
    if (!hit(name, `+${k}`, jid) || !(c.full_name || c.push_name || c.business_name || c.first_name)) continue;
    out.push({ jid, name, phone: `+${k}`, is_group: false, last_message_at: null });
    if (out.length >= limit) break;
  }
  return out;
}

// ───────────────────────────── the channel ─────────────────────────────

interface BridgeStatus { connected: boolean; logged_in: boolean; jid: string; phone: string; qr: boolean }

export function createWhatsapp(ctx: Ctx): WhatsappChannel {
  const { db, bus } = ctx;
  registerWhatsappContacts((r) => contactName(r));
  registerWhatsappLid((lid) => lookupPerson(`${lid}@lid`).pn);
  // DATA §3 per-boot secrets: handed to the bridge through its environment, never written to disk (pinned by env only in tests)
  const apiSecret = process.env.MAEVE_WA_SECRET ?? randomBytes(24).toString('base64url');
  const webhookSecret = process.env.MAEVE_WA_WEBHOOK_SECRET ?? randomBytes(24).toString('base64url');
  const port = Number(process.env.MAEVE_WA_PORT ?? ctx.config.settings.whatsappBridgePort);
  const base = `http://127.0.0.1:${port}`;

  const st = {
    proc: null as Subprocess | null,
    wanted: false,
    spawnedAt: 0,
    backoffMs: 1_000,
    fastCrashes: 0,
    restartTimer: null as ReturnType<typeof setTimeout> | null,
    loopTimer: null as ReturnType<typeof setTimeout> | null,
    ticks: 0,
    qr: null as string | null,
    qrPng: null as string | null,
    store: null as Database | null,
    pollRowid: null as number | null,
    lastWebhookAt: 0,
    sentIds: new Set<string>(),
    seenIds: new Set<string>(),
    acceptedChats: new Set<string>(),
    msgJid: new Map<string, string>(),
    turnJid: new Map<string, string | null>(),
    activeTurn: null as string | null,
    /** approval id → the chat it was sent to, when, and its stable `#n` there */
    sentApprovals: new Map<string, { jid: string; at: number; n: number }>(),
    /** per chat: the next `#n` (numbers restart at 1 only after 10 quiet minutes, so an old card's number never lands on a new approval) */
    chatSeq: new Map<string, { next: number; at: number }>(),
    lastOptions: new Map<string, Extract<Card, { type: 'options' }>>(),
    recentNeedsYou: new Map<string, number>(),
  };

  const row = (): ChannelRow => getChannel(db)!;
  const resolveWatch = (w: { jid: string; name?: string; muted?: boolean }): WatchedChat => {
    const p = lookupPerson(w.jid);
    return { jid: bare(w.jid), name: w.name?.trim() || displayName(p) || phoneOf(p) || userOf(w.jid), phone: phoneOf(p), ...(w.muted ? { muted: true } : {}) };
  };
  const ownJid = (r = row()): string | null => (r.phone ? `${digits(r.phone)}@s.whatsapp.net` : null);
  const agentName = (): string => ctx.settings.get().agent_name;
  const settingsNow = () => ctx.settings.get();

  function update(patch: Partial<Omit<ChannelRow, 'channel'>>, force = false): void {
    const before = row();
    const keys = Object.keys(patch).filter((k) => (before as unknown as Record<string, unknown>)[k] !== (patch as Record<string, unknown>)[k]);
    if (!keys.length && !force) return;
    if (keys.length) {
      db.query(`UPDATE channels SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE channel = 'whatsapp'`)
        .run(...keys.map((k) => (patch as Record<string, string | number | null>)[k] ?? null), nowIso());
    } else db.query("UPDATE channels SET updated_at = ? WHERE channel = 'whatsapp'").run(nowIso());
    bus.emit('channel.updated', status());
  }
  const status = (): Channel => channelToWire(row(), st.qrPng);

  function audit(r: Partial<AuditRow> & { tool: string; thread_id: string }): void {
    try {
      ctx.audit.record(r);
    } catch {
      // the audit module is not wired yet: write the row the same way it will (db.upsertAudit + `audit` event)
      const saved = upsertAudit(db, { ...r, ok: r.ok == null ? null : r.ok ? 1 : 0, tainted: r.tainted ? 1 : 0, injection_flag: r.injection_flag ? 1 : 0 } as never);
      bus.emit('audit', auditToWire(saved));
    }
  }

  // ───────────── bridge REST ─────────────
  async function api<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 1_500): Promise<T | null> {
    try {
      const res = await fetch(base + path, {
        method, body: body === undefined ? undefined : JSON.stringify(body),
        headers: { 'X-Maeve-Secret': apiSecret, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      try { return JSON.parse(text) as T; } catch { return null; }
    } catch {
      return null;
    }
  }

  // ───────────── supervisor ─────────────
  function spawn(): void {
    const bin = BRIDGE_BIN();
    if (!existsSync(bin)) {
      st.wanted = false;
      update({ status: 'error', last_error: 'WhatsApp bridge is not built — run scripts/install.sh' });
      return;
    }
    killStale(`^${reEscape(bin)}$`, 'whatsapp bridge', st.proc ? [st.proc.pid] : []); // one bridge per workspace
    mkdirSync(STORE_DIR(), { recursive: true, mode: 0o700 });
    mkdirSync(wsPath('logs'), { recursive: true, mode: 0o700 });
    mkdirSync(wsPath('artifacts', 'downloads'), { recursive: true, mode: 0o700 });
    const fd = openSync(LOG_FILE(), 'a');
    const tls = existsSync(wsPath('tls', 'cert.pem'));
    const webhook = process.env.MAEVE_WA_WEBHOOK ?? `${tls ? 'https' : 'http'}://127.0.0.1:${ctx.config.port}/api/channels/whatsapp/inbound`;
    const env = {
      ...minimalEnv(), WA_STORE_DIR: STORE_DIR(), WA_MEDIA_ROOT: wsPath('artifacts'), WA_PORT: String(port), WA_BIND: '127.0.0.1',
      WA_WEBHOOK: webhook, WA_WEBHOOK_SECRET: webhookSecret, WA_API_SECRET: apiSecret,
      // the bridge accepts only this certificate for Core's own webhook (PATCHES.md)
      WA_WEBHOOK_SPKI: tls && !process.env.MAEVE_WA_WEBHOOK ? ctx.config.tlsSpkiHash ?? '' : '',
    };
    st.spawnedAt = Date.now();
    const proc = Bun.spawn([bin], {
      env, stdin: 'ignore', stdout: fd, stderr: fd,
      onExit: (p, code) => {
        closeSync(fd);
        if (st.proc === p) st.proc = null;
        onExit(code);
      },
    });
    st.proc = proc;
    console.log(`[whatsapp] bridge started (pid ${proc.pid}, port ${port})`);
  }

  function onExit(code: number | null): void {
    if (!st.wanted) return;
    if (code === 3) {
      // whatsmeow deleted the device after a logout from the phone: the owner has to link again
      st.wanted = false;
      resetStore();
      update({ status: 'error', phone: null, jid: null, last_error: 'WhatsApp logged this device out. Link again to continue.' });
      ctx.notifications.notify({ title: 'WhatsApp needs attention', body: 'WhatsApp logged Maeve out. Link again in Settings → Channels.', source: 'channel', ref: { channel: 'whatsapp' } });
      ctx.sessions.toggleMcpServer('whatsapp', false).catch(() => {});
      return;
    }
    const lived = Date.now() - st.spawnedAt;
    if (lived >= 60_000) { st.backoffMs = 1_000; st.fastCrashes = 0; } else st.fastCrashes += 1;
    if (st.fastCrashes >= MAX_FAST_CRASHES) {
      st.wanted = false;
      update({ status: 'error', last_error: `WhatsApp bridge keeps exiting (code ${code}) — see logs/whatsapp.log` });
      ctx.notifications.notify({ title: 'WhatsApp needs attention', body: 'The WhatsApp bridge keeps crashing. Check logs/whatsapp.log and retry.', source: 'channel', ref: { channel: 'whatsapp' } });
      return;
    }
    console.warn(`[whatsapp] bridge exited (code ${code}); restarting in ${st.backoffMs} ms`);
    st.restartTimer = setTimeout(() => { st.restartTimer = null; if (st.wanted && !st.proc) spawn(); }, st.backoffMs);
    st.backoffMs = Math.min(st.backoffMs * 2, MAX_BACKOFF_MS);
  }

  async function stopBridge(): Promise<void> {
    if (st.restartTimer) { clearTimeout(st.restartTimer); st.restartTimer = null; }
    const p = st.proc;
    if (!p) return;
    st.proc = null;
    p.kill('SIGTERM');
    const code = await Promise.race([p.exited, Bun.sleep(3_000).then(() => null)]);
    if (code === null) { p.kill('SIGKILL'); await p.exited; }
  }

  function resetStore(): void {
    st.store?.close();
    st.store = null;
    st.pollRowid = null;
    rmSync(STORE_DIR(), { recursive: true, force: true });
    mkdirSync(STORE_DIR(), { recursive: true, mode: 0o700 });
  }

  // ───────────── status loop: /api/status + /api/qr while linking, messages.db poll while linked ─────────────
  async function tick(): Promise<void> {
    const r = row();
    const linked = r.status === 'linked';
    st.ticks += 1;
    if (!linked || st.ticks % STATUS_EVERY_TICKS === 1) {
      const s = await api<BridgeStatus>('GET', '/api/status');
      if (s) await applyStatus(s, r);
    }
    if (row().status === 'linked' && Date.now() - st.lastWebhookAt > WEBHOOK_FRESH_MS) await pollStore();
  }

  async function applyStatus(s: BridgeStatus, r: ChannelRow): Promise<void> {
    if (s.logged_in) {
      if (!s.connected) { update({ status: 'connecting', last_error: null }); return; }
      const wasLinked = r.status === 'linked';
      st.qr = null;
      st.qrPng = null;
      update({ status: 'linked', phone: `+${s.phone}`, jid: s.jid, linked_at: r.linked_at ?? nowIso(), last_error: null });
      if (!wasLinked) {
        st.backoffMs = 1_000;
        ctx.sessions.toggleMcpServer('whatsapp', true).catch(() => {});
        // said once, when it is first linked: a restart also passes through here (linked → connecting → linked)
        if (!r.linked_at) ctx.notifications.notify({ title: 'WhatsApp linked', body: `Message yourself in WhatsApp (+${s.phone}) to talk to ${agentName()}.`, source: 'channel', ref: { channel: 'whatsapp' } });
      }
      return;
    }
    if (r.status === 'linked') { update({ status: 'connecting' }); return; } // the bridge restarted and is reconnecting
    if (s.qr) {
      const q = await api<{ code: string }>('GET', '/api/qr');
      if (q?.code && q.code !== st.qr) {
        st.qr = q.code;
        st.qrPng = await QRCode.toDataURL(q.code, { margin: 1, width: 512 });
        update({ status: 'qr', last_error: null }, true); // every QR refresh re-emits channel.updated (PROTOCOL §3.14)
      } else if (r.status !== 'qr' && st.qrPng) update({ status: 'qr' });
      return;
    }
    if (r.status !== 'connecting') update({ status: 'connecting' });
  }

  function startLoop(): void {
    if (st.loopTimer) return;
    const run = async () => {
      st.loopTimer = null;
      if (!st.wanted) return;
      try { await tick(); } catch (e) { console.warn('[whatsapp] tick failed:', e instanceof Error ? e.message : e); }
      if (st.wanted) st.loopTimer = setTimeout(run, row().status === 'linked' ? POLL_MS : LINKING_TICK_MS);
    };
    st.loopTimer = setTimeout(run, 0);
  }
  function stopLoop(): void {
    if (st.loopTimer) { clearTimeout(st.loopTimer); st.loopTimer = null; }
  }

  /** Fallback when the webhook is silent: new rows of the bridge's messages.db (rowid order; only rows newer than the poller start). */
  async function pollStore(): Promise<void> {
    const path = join(STORE_DIR(), 'messages.db');
    if (!existsSync(path)) return;
    try {
      st.store ??= new Database(path, { readonly: true });
      if (st.pollRowid === null) {
        st.pollRowid = st.store.query<{ m: number | null }, []>('SELECT MAX(rowid) m FROM messages').get()?.m ?? 0;
        return;
      }
      const rows = st.store.query<{ rowid: number; id: string; chat_jid: string; sender: string; content: string; timestamp: string; is_from_me: number; media_type: string | null; filename: string | null }, [number]>(
        'SELECT rowid, id, chat_jid, sender, content, timestamp, is_from_me, media_type, filename FROM messages WHERE rowid > ? ORDER BY rowid LIMIT 50',
      ).all(st.pollRowid);
      const cutoff = Date.now() - 10 * 60 * 1000;
      for (const m of rows) {
        st.pollRowid = Math.max(st.pollRowid, m.rowid);
        const ts = Date.parse(String(m.timestamp).replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1'));
        if (Number.isFinite(ts) && ts < cutoff) continue; // history sync, not a live message
        await onInbound({ id: m.id, chat_jid: m.chat_jid, sender: m.sender, content: m.content ?? '', timestamp: Number.isFinite(ts) ? new Date(ts).toISOString() : undefined, is_from_me: m.is_from_me === 1, is_forwarded: false, media_type: m.media_type, filename: m.filename });
      }
    } catch (e) {
      if (/SQLITE_BUSY|locked/i.test(String(e))) return;
      console.warn('[whatsapp] messages.db poll failed:', e instanceof Error ? e.message : e);
      // after an I/O error the open connection keeps failing although the file is fine: the next poll opens a new one (pollRowid stays, so nothing is missed)
      try { st.store?.close(); } catch { /* already broken */ }
      st.store = null;
    }
  }

  // ───────────── outbound ─────────────
  function allowedTarget(r: ChannelRow, jid: string): boolean {
    if (jid === ownJid(r)) return true;
    if (st.acceptedChats.has(jid)) return true;
    const allowed = (JSON.parse(r.allowed_numbers) as string[]).map(digits);
    return jid.endsWith('@s.whatsapp.net') && allowed.includes(userOf(jid));
  }

  /** CHANNEL_REPLY: only the owner's own chat or an allowed number; every send is an audit row `channel.whatsapp.send`. */
  async function deliver(jid: string, text: string): Promise<void> {
    const r = row();
    if (r.status !== 'linked' || r.enabled !== 1) throw apiError('unavailable', 'WhatsApp is not linked');
    if (!allowedTarget(r, jid)) throw apiError('forbidden', `WhatsApp channel may only message the owner's own chat or allowed numbers (not ${jid})`);
    const t0 = Date.now();
    const res = await api<{ success: boolean; message: string; id?: string }>('POST', '/api/send', { recipient: jid, message: text }, 20_000);
    const ok = res?.success === true;
    if (res?.id) st.sentIds.add(res.id);
    audit({
      tool: 'channel.whatsapp.send', tool_use_id: `wa-${uuid()}`, thread_id: 'main', thread_title: agentName(), thread_kind: 'main', ts: nowIso(), kind: 'channel',
      site: null, line: `WhatsApp → +${userOf(jid)}`, input_summary: clip(`→ ${jid}: ${text}`, 500), decision: 'allow', decision_source: 'server',
      result_summary: res ? clip(res.message, 300) : 'bridge unreachable', ok, duration_ms: Date.now() - t0, tainted: false, injection_flag: false,
    });
    if (!ok) throw new Error(res?.message ?? 'WhatsApp bridge unreachable');
  }

  const mirrorTarget = (r = row()): string | null => (r.mode === 'self' && r.reply_in_whatsapp === 1 ? ownJid(r) : null);
  const quiet = (): boolean => { const s = settingsNow(); return inQuietHours(s.quiet_hours, s.timezone); };
  /** Where a message of `main` goes: the chat whose message started the turn, else the owner's own chat for app-originated turns (self mode + reply_in_whatsapp). */
  const targetFor = (turnId: string | null): string | null => {
    const t = turnId ?? st.activeTurn;
    if (t && st.turnJid.has(t)) return st.turnJid.get(t) ?? mirrorTarget();
    return mirrorTarget();
  };

  function numberFor(id: string, jid: string): number {
    const prev = st.sentApprovals.get(id);
    if (prev?.jid === jid) return prev.n;
    const seq = st.chatSeq.get(jid);
    const live = [...st.sentApprovals.values()].some((x) => x.jid === jid);
    const n = !seq || (!live && Date.now() - seq.at > DECISION_TTL_MS) ? 1 : seq.next;
    st.chatSeq.set(jid, { next: n + 1, at: Date.now() });
    return n;
  }
  /** The owner's chat: self mode → the own "Message yourself" chat; contact mode → allowed_numbers[0] (SPEC §4.20). */
  const ownerChat = (r = row()): string | null => {
    if (r.mode === 'self') return ownJid(r);
    const first = (JSON.parse(r.allowed_numbers) as string[])[0];
    return first ? `${digits(first)}@s.whatsapp.net` : null;
  };

  async function sendApprovalCard(a: Approval, jid: string): Promise<void> {
    const n = numberFor(a.id, jid);
    // markers first: Notifications' "<agent> needs you: <summary>" line follows synchronously and must see them (SPEC §4.20: one WhatsApp text per approval)
    if (jid === ownJid()) st.recentNeedsYou.set(`${agentName()} needs you: ${a.summary}`, Date.now());
    st.sentApprovals.set(a.id, { jid, at: Date.now(), n });
    try {
      await deliver(jid, renderApproval(a, n));
      db.query("UPDATE channels SET last_sent_approval_id = ? WHERE channel = 'whatsapp'").run(a.id);
    } catch (e) {
      st.sentApprovals.delete(a.id);
      throw e;
    }
  }

  async function onMessage(m: Message, completed: boolean): Promise<void> {
    const r = row();
    if (m.thread_id !== 'main' || r.status !== 'linked' || r.enabled !== 1) return;
    const card = m.cards[0];
    if (!completed && card) {
      const proactive = !m.turn_id && !st.activeTurn;
      // notifications — and the notification twin of a surfaced goal run — are delivered by Notifications under SPEC §7 caps and quiet hours
      if (card.type === 'notification' || card.type === 'browser_task' || (card.type === 'goal_update' && proactive)) return;
      const needsYou = card.type === 'approval' || card.type === 'checkout' || card.type === 'needs_input';
      let jid = targetFor(m.turn_id);
      if (proactive) jid = needsYou ? (r.notify === 1 ? ownJid(r) : mirrorTarget(r)) : r.notify === 1 && !quiet() ? ownJid(r) : null;
      // approvals and input requests go to the owner only: a contact who started the turn must not read recipients, bodies or totals
      if (needsYou && jid && jid !== ownJid(r) && jid !== ownerChat(r)) jid = ownerChat(r);
      if (!jid) return;
      if (card.type === 'approval' || card.type === 'checkout') return void (await sendApprovalCard(card.approval, jid));
      const text = renderCard(card);
      if (!text) return;
      if (card.type === 'options') st.lastOptions.set(jid, card);
      if (card.type === 'needs_input' && jid === ownJid(r)) st.recentNeedsYou.set(`${agentName()} needs you: ${card.input.title}`, Date.now());
      await deliver(jid, text);
      return;
    }
    if (completed && m.role === 'maeve' && !card && m.text.trim() && (m.status === 'complete' || m.status === 'aborted')) {
      const jid = targetFor(m.turn_id);
      if (jid) await deliver(jid, toWhatsApp(m.text));
    }
  }

  // ───────────── inbound ─────────────
  async function decide(text: string, chat: string, senderDigits: string): Promise<boolean> {
    const slots: string[] = [];
    for (const [id, x] of st.sentApprovals) if (x.jid === chat && ctx.approvals.get(id)?.status === 'pending') slots[x.n - 1] = id;
    const parsed = parseChannelDecision(text, Array.from(slots, (id) => id ?? ''));
    if (!parsed) return false;
    const reply = (t: string) => deliver(chat, t).catch((e) => console.warn('[whatsapp] reply failed:', e instanceof Error ? e.message : e));
    const refuseTainted = () => reply(`Not from WhatsApp right now: ${TAINT_BANNER.toLowerCase()}. Please decide in the ${agentName()} app.`);
    if (getThread(db, 'main')?.tainted === 1) { await refuseTainted(); return true; }
    if (parsed.kind === 'hint') {
      // nothing was sent to this chat yet: send what is waiting (newest 5) so each card carries its own number
      const pending = slots.some(Boolean) ? [] : ctx.approvals.pendingIds().slice(-5);
      for (const id of pending) { const p = ctx.approvals.get(id); if (p) await sendApprovalCard(p, chat).catch(() => {}); }
      if (!pending.length) await reply(parsed.hint);
      return true;
    }
    const a = ctx.approvals.get(parsed.approval_id);
    if (!a || a.status !== 'pending') { await reply('That approval is gone.'); return true; }
    if (a.tainted || getThread(db, a.thread_id)?.tainted === 1) { await refuseTainted(); return true; } // SPEC §4.20: the approval's own thread, not only main
    const sent = st.sentApprovals.get(a.id)!;
    if (Date.now() - sent.at > DECISION_TTL_MS) {
      await sendApprovalCard(a, chat).catch(() => {});
      await reply(`Here it is again — reply #${sent.n} YES or #${sent.n} NO.`);
      return true;
    }
    try {
      const decided = ctx.approvals.decide(a.id, { decision: parsed.decision }, { id: 'whatsapp', name: `WhatsApp +${senderDigits}` });
      const d = decided.details as CheckoutDetails & SendDetails;
      const echo = decided.kind === 'money' && d.total ? ` (${money(d.total, d.currency)}${d.merchant ? ` at ${d.merchant}` : ''})` : decided.kind === 'send' && d.to?.length ? ` (to ${d.to.join(', ')})` : '';
      await reply(`${decided.status === 'allowed' ? 'Approved' : 'Denied'} #${sent.n} — ${decided.title}${echo}`);
    } catch (e) {
      await reply(e instanceof Error ? e.message : 'Could not record that decision.');
    }
    return true;
  }

  /** The message's media, saved by the bridge under artifacts/downloads/<chat>/ → its path, or null (logged: a silent miss hid a 403 for weeks). */
  async function download(ev: WhatsappInboundEvent): Promise<string | null> {
    const res = await api<{ success: boolean; message?: string; path?: string }>('POST', '/api/download', { message_id: ev.id, chat_jid: ev.chat_jid }, 30_000);
    if (res?.success && res.path) return res.path;
    console.warn(`[whatsapp] ${ev.media_type} download failed: ${res?.message ?? 'bridge unreachable'}`);
    return null;
  }

  /** A photo (or an image sent as a document) as a JPEG of at most 1568 px, the most the model looks at: HD photos stay under the size cap
   *  and HEIC / WebP files become something it reads. */
  async function imageAttachment(ev: WhatsappInboundEvent): Promise<AttachmentUpload[]> {
    const path = await download(ev);
    if (!path) return [];
    const out = `${path}.maeve.jpg`;
    try {
      const p = Bun.spawn(['/usr/bin/sips', '-s', 'format', 'jpeg', '-Z', '1568', path, '--out', out], { stdout: 'ignore', stderr: 'ignore', timeout: 30_000 });
      if ((await p.exited) !== 0) throw new Error(`sips exited ${p.exitCode}`);
      const buf = readFileSync(out);
      if (buf.byteLength > IMAGE_MAX_BYTES) return [];
      return [{ kind: 'image', media_type: 'image/jpeg', data: buf.toString('base64'), name: basename(path).replace(/^[^_]+_/, '') }];
    } catch (e) {
      console.warn('[whatsapp] could not read the image:', e instanceof Error ? e.message : e);
      return [];
    } finally {
      rmSync(out, { force: true });
    }
  }

  /** "[voice note, 7s]" → "[voice note, 7s]: <what was said>", or a note that it could not be heard. */
  async function voiceText(ev: WhatsappInboundEvent, marker: string): Promise<string> {
    const label = marker || '[voice note]';
    const path = await download(ev);
    if (!path) return `${label} (could not download it)`;
    const p = Bun.spawn(['/bin/sh', TRANSCRIBE, path], { env: { ...minimalEnv(), WHISPER_MODEL: WHISPER_MODEL() }, stdout: 'pipe', stderr: 'ignore', timeout: 300_000 });
    const heard = (await new Response(p.stdout).text()).trim();
    const code = await p.exited;
    if (code === 0) return `${label}: ${heard || '(no words in it)'}`;
    console.warn(`[whatsapp] voice note not transcribed (exit ${code}${code === 3 ? ': ffmpeg, whisper-cli or the model is missing, run scripts/install.sh' : ''})`);
    return `${label} (could not transcribe it)`;
  }

  const watched = (): WatchedChat[] => JSON.parse(row().watched_chats || '[]') as WatchedChat[];
  /** `wa_inbound` row (no text in any log), then triggered goals and "Notify me when <name> messages". False when the id was seen before. */
  function recordInbound(ev: WhatsappInboundEvent, sender: string, isGroup: boolean): boolean {
    const chat = lookupPerson(ev.chat_jid);
    const from = isGroup ? lookupPerson(typeof ev.sender_jid === 'string' && ev.sender_jid ? ev.sender_jid : `${sender}@s.whatsapp.net`) : chat;
    const name = ev.is_from_me ? 'You' : displayName(from) ?? (typeof ev.push_name === 'string' && ev.push_name.trim() ? `~${ev.push_name.trim()}` : null);
    const ts = ev.timestamp && Number.isFinite(Date.parse(ev.timestamp)) ? new Date(ev.timestamp).toISOString() : nowIso();
    const text = (ev.content ?? '').trim() || (ev.media_type ? `[${ev.media_type}${ev.filename ? `: ${ev.filename}` : ''}]` : '');
    const res = db.query('INSERT OR IGNORE INTO wa_inbound (id, chat_jid, sender, name, phone, text, media_type, is_from_me, ts, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(ev.id, ev.chat_jid, sender, name, phoneOf(from), text, ev.media_type || null, ev.is_from_me ? 1 : 0, ts, nowIso());
    if (res.changes === 0) return false;
    const rec: WaInbound = {
      id: ev.id, chat_jid: ev.chat_jid, chat_key: chatKey(ev.chat_jid), chat_name: isGroup ? (chat.chat || 'a group') : name ?? phoneOf(chat) ?? userOf(ev.chat_jid),
      sender, name, phone: phoneOf(from), text, media_type: ev.media_type || null, is_from_me: !!ev.is_from_me, is_group: isGroup, ts,
    };
    try { ctx.background?.whatsappInbound?.(rec); } catch (e) { console.warn('[whatsapp] trigger dispatch failed:', e instanceof Error ? e.message : e); }
    const w = rec.is_from_me ? null : watched().find((x) => chatKey(x.jid) === rec.chat_key);
    if (w) {
      const who = w.name || rec.chat_name;
      ctx.notifications.notify({
        title: `${who} messaged you on WhatsApp`, body: clip(isGroup && name ? `${name}: ${text}` : text, 300), source: 'channel',
        ref: { channel: 'whatsapp', chat_jid: ev.chat_jid }, reply_prefill: `Reply to ${who} on WhatsApp: `, muted: w.muted,
      });
    }
    return true;
  }

  async function onInbound(ev: WhatsappInboundEvent): Promise<void> {
    if (st.sentIds.has(ev.id) || st.seenIds.has(ev.id)) return; // our own sends and webhook/poll duplicates
    st.seenIds.add(ev.id);
    if (st.seenIds.size > 1_000) st.seenIds.delete(st.seenIds.values().next().value!);
    if (db.query<{ c: number }, [string]>("SELECT COUNT(*) c FROM messages WHERE channel_msg_id = ? AND via LIKE 'whatsapp%'").get(ev.id)?.c) return;
    const r = row();
    const sender = digits(ev.sender ?? (typeof ev.sender_jid === 'string' ? userOf(ev.sender_jid) : ''));
    const chatUser = userOf(ev.chat_jid);
    const isGroup = ev.is_group === true || ev.chat_jid.endsWith('@g.us');
    const deny = (reason: string) => audit({
      tool: 'channel.whatsapp.inbound', tool_use_id: `wa-${uuid()}`, thread_id: 'main', thread_title: agentName(), thread_kind: 'main', ts: nowIso(), kind: 'channel', site: null,
      line: 'WhatsApp message dropped', input_summary: clip(`from +${sender} in ${ev.chat_jid}: ${reason}`, 500), decision: 'deny', decision_source: 'server', ok: false, tainted: false, injection_flag: false,
    });
    if (r.status !== 'linked' || r.enabled !== 1) return deny(r.enabled !== 1 ? 'channel disabled' : 'channel not linked');
    // SPEC §4.20: every message of every chat becomes a lightweight inbound record (never an owner command) that event-triggered goals and
    // watched chats react to; only the owner's own chat (self mode) or allowed numbers (contact mode) continue below as messages in `main`
    if (!recordInbound(ev, sender, isGroup)) return; // already recorded (webhook + poll duplicate)
    let via: 'whatsapp' | 'whatsapp-contact' | 'whatsapp-forward' | null = null;
    if (r.mode === 'self') {
      // the "Message yourself" chat: from me, and the chat is my own number (or, with LID addressing, the chat equals the sender)
      if (ev.is_from_me && !isGroup && (chatUser === digits(r.phone) || chatUser === sender)) via = 'whatsapp';
    } else if (!ev.is_from_me && !isGroup) {
      // contact mode: allowed_numbers[0] is the owner's own number; the rest are contacts (never owner authority)
      const idx = (JSON.parse(r.allowed_numbers) as string[]).map(digits).indexOf(sender);
      via = idx === 0 ? 'whatsapp' : idx > 0 ? 'whatsapp-contact' : null;
    }
    if (!via) return;
    if (ev.is_forwarded && via === 'whatsapp') via = 'whatsapp-forward';   // a contact's forward stays a contact's message: never the owner's
    st.acceptedChats.add(ev.chat_jid);

    let text = (ev.content ?? '').trim();
    if (via === 'whatsapp' && text && (await decide(text, ev.chat_jid, sender))) return;
    let intent: Message['intent'] = null;
    const opts = st.lastOptions.get(ev.chat_jid);
    if (via === 'whatsapp' && opts && /^\d{1,2}$/.test(text)) {
      const choice = opts.choices[Number(text) - 1];
      if (choice) { text = choice.text; intent = { type: 'option', card_id: opts.id, choice_id: choice.id }; st.lastOptions.delete(ev.chat_jid); }
    }
    const isImage = ev.media_type === 'image' || (ev.media_type === 'document' && IMAGE_FILE.test(ev.filename ?? ''));
    const attachments = isImage ? await imageAttachment(ev) : [];
    if (ev.media_type === 'image' && attachments.length && text === '[image]') text = ''; // the bridge's marker for a caption-less image; the image itself is attached
    if (ev.media_type === 'audio') text = await voiceText(ev, text);
    // the patched bridge already marks media in the text ("[sticker: 😢]", "[voice note, 7s]"); older events get the generic line
    if (ev.media_type && ev.media_type !== 'image' && !text.startsWith('[')) text = `${text}${text ? '\n' : ''}(sent a WhatsApp ${ev.media_type}${ev.filename ? `: ${ev.filename}` : ''})`;
    if (!text && !attachments.length) return;
    if (via === 'whatsapp-contact') text = `+${sender}${ev.is_forwarded ? ' (forwarded)' : ''}: ${text}`; // sessions.send() labels contact/forward text as external content (SPEC §3.2, §6.7)
    try {
      const { message_id } = await ctx.sessions.send('main', { text, via, channel_msg_id: ev.id, attachments, intent });
      st.msgJid.set(message_id, ev.chat_jid);
    } catch (e) {
      console.warn('[whatsapp] could not post the inbound message:', e instanceof Error ? e.message : e);
    }
  }

  // ───────────── bus wiring (PROTOCOL §5.5 order: message.created(owner) → turn.started → … → turn.completed) ─────────────
  bus.subscribe((f) => {
    const run = (p: Promise<unknown>) => p.catch((e) => console.warn('[whatsapp] outbound failed:', e instanceof Error ? e.message : e));
    const data = <T extends ServerEventType>(_type: T): ServerEventData<T> => f.data as ServerEventData<T>; // the envelope's `data` is not narrowed by `type`
    switch (f.type) {
      case 'turn.started': {
        const e = data('turn.started');
        if (e.thread_id !== 'main') return;
        const jid = e.owner_message_ids.map((id) => st.msgJid.get(id)).find((j): j is string => !!j) ?? null;
        if (!st.turnJid.get(e.turn_id)) st.turnJid.set(e.turn_id, jid); // sent again when a queued message joins the turn: keep the chat it answers
        st.activeTurn = e.turn_id;
        for (const id of e.owner_message_ids) st.msgJid.delete(id);
        return;
      }
      case 'turn.completed': {
        const e = data('turn.completed');
        if (e.thread_id !== 'main') return;
        if (st.activeTurn === e.turn_id) st.activeTurn = null;
        setTimeout(() => st.turnJid.delete(e.turn_id), 60_000).unref?.();
        return;
      }
      case 'message.created': return void run(onMessage(data('message.created'), false));
      case 'message.completed': return void run(onMessage(data('message.completed'), true));
      case 'approval.resolved': {
        const a = data('approval.resolved');
        const sent = st.sentApprovals.get(a.id);
        if (!sent) return;
        st.sentApprovals.delete(a.id);
        const dev = a.decision?.device_id;
        if (dev && dev !== 'whatsapp') run(deliver(sent.jid, `"${a.title}" — ${a.status === 'allowed' ? 'approved' : 'denied'} from ${a.decision?.device_name ?? dev}`));
        else if (a.status === 'expired' || a.status === 'cancelled') run(deliver(sent.jid, `"${a.title}" — ${a.status}`));
        return;
      }
      default: return;
    }
  });

  /** What the patched whatsapp.py reads: the bridge API secret, store dir and port (both the SPEC names and the Python constants' names). */
  const connectorEnv = (): Record<string, string> => ({
    WA_API_SECRET: apiSecret, WA_STORE_DIR: STORE_DIR(), WA_PORT: String(port), WHISPER_MODEL: WHISPER_MODEL(),
    MESSAGES_DB_PATH: join(STORE_DIR(), 'messages.db'), WHATSAPP_API_BASE_URL: `${base}/api`,
  });

  // boot: a device that was linked before the restart reconnects; a stale QR/connecting row without a device goes back to unlinked (DATA §3)
  const boot = getChannel(db);
  setTimeout(() => {
    if (!boot || st.wanted) return; // link() already ran
    const hasStore = existsSync(join(STORE_DIR(), 'whatsapp.db'));
    if ((boot.status === 'linked' || boot.status === 'connecting') && hasStore) { st.wanted = true; spawn(); startLoop(); update({ status: 'connecting' }); }
    else if (boot.status === 'qr' || boot.status === 'connecting') { resetStore(); update({ status: 'unlinked', phone: null, jid: null, linked_at: null }); }
  }, 0).unref?.();

  return {
    async link(): Promise<Channel> {
      const r = row();
      if (r.status === 'linked' && st.proc) throw apiError('conflict', 'WhatsApp is already linked');
      st.wanted = true;
      st.backoffMs = 1_000;
      st.fastCrashes = 0;
      if (!st.proc) spawn();
      if (!st.wanted) return status(); // spawn() failed (no binary) → error row
      if (row().status !== 'linked') update({ status: 'connecting', last_error: null });
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && row().status === 'connecting') { await tick(); if (row().status === 'connecting') await Bun.sleep(250); }
      startLoop();
      return status();
    },
    /** Server shutdown (SIGTERM/SIGINT): stop the child so it never outlives Core; the channel row keeps its status for the next boot. */
    async shutdown(): Promise<void> {
      st.wanted = false;
      stopLoop();
      await stopBridge();
    },
    async unlink(): Promise<void> {
      st.wanted = false;
      stopLoop();
      await stopBridge();
      resetStore();
      st.qr = null; st.qrPng = null; st.sentApprovals.clear(); st.chatSeq.clear(); st.lastOptions.clear(); st.acceptedChats.clear(); st.turnJid.clear(); st.msgJid.clear();
      update({ status: 'unlinked', phone: null, jid: null, linked_at: null, last_error: null }, true);
      ctx.sessions.toggleMcpServer('whatsapp', false).catch(() => {});
    },
    patch(body: PatchChannelBody): Channel {
      const patch: Partial<ChannelRow> = {};
      if (body.enabled !== undefined) patch.enabled = body.enabled ? 1 : 0;
      if (body.mode !== undefined) patch.mode = body.mode;
      if (body.allowed_numbers !== undefined) patch.allowed_numbers = JSON.stringify(body.allowed_numbers);
      if (body.notify !== undefined) patch.notify = body.notify ? 1 : 0;
      if (body.reply_in_whatsapp !== undefined) patch.reply_in_whatsapp = body.reply_in_whatsapp ? 1 : 0;
      if (body.watched_chats !== undefined) {
        const muted = new Map(watched().map((x) => [chatKey(x.jid), x.muted])); // an app that doesn't know `muted` leaves it out: keep it
        patch.watched_chats = JSON.stringify(body.watched_chats.map((w) => resolveWatch({ ...w, muted: w.muted ?? muted.get(chatKey(w.jid)) })));
      }
      update(patch, true);
      return status();
    },
    status,
    chats: (q, limit) => findChats(q, limit),
    chatKey: (jid) => chatKey(jid),
    /** `whatsapp_watch`: add or remove one watched chat ("Notify me when <name> messages"). */
    watch(jid: string, on: boolean, name?: string): Channel {
      const list = watched().filter((x) => chatKey(x.jid) !== chatKey(jid));
      if (on) list.push(resolveWatch({ jid, name }));
      update({ watched_chats: JSON.stringify(list) }, true);
      return status();
    },
    /** `jid` null = the owner's own chat. From Notifications the text is "<agent> needs you: <summary>"; it is skipped when the `#n` card text just went out. */
    async sendText(jid: string | null, text: string): Promise<void> {
      if (jid === null) {
        const at = st.recentNeedsYou.get(text);
        if (at !== undefined) { st.recentNeedsYou.delete(text); if (Date.now() - at < 10_000) return; }
        for (const [k, v] of st.recentNeedsYou) if (Date.now() - v > 10_000) st.recentNeedsYou.delete(k);
      }
      const target = jid ?? ownJid();
      if (!target) throw apiError('unavailable', 'WhatsApp is not linked');
      await deliver(target, text);
    },
    onInbound,
    async handleInbound(req: Request, ip?: string | null): Promise<Response> {
      if (req.headers.get('authorization')) return errJson(apiError('unauthorized', 'bearer tokens are not accepted on the bridge webhook'));
      if ((ip && !isLoopback(ip)) || req.headers.has('x-forwarded-for') || req.headers.has('cf-connecting-ip')) return errJson(apiError('forbidden', 'loopback only'));
      const got = req.headers.get('x-maeve-secret') ?? '';
      if (got.length !== webhookSecret.length || !timingSafeEqual(Buffer.from(got), Buffer.from(webhookSecret))) return errJson(apiError('unauthorized', 'bad or missing X-Maeve-Secret'));
      const parsed = InboundSchema.safeParse(await req.json().catch(() => null));
      if (!parsed.success) return errJson(apiError('invalid_request', 'not a bridge message event', { field: 'body' }));
      st.lastWebhookAt = Date.now();
      await onInbound(parsed.data);
      return new Response(null, { status: 204 });
    },
    connectorEnv,
    mcpConfig(): McpStdioServerConfig | null {
      const r = row();
      if (r.status !== 'linked' || r.enabled !== 1) return null;
      return { type: 'stdio', command: Bun.which('uv') ?? 'uv', args: ['--directory', MCP_DIR, 'run', 'main.py'], env: { ...minimalEnv(), ...connectorEnv() } };
    },
  };
}
