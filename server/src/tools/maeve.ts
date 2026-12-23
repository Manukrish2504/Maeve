// tools/maeve.ts — the in-process `maeve` MCP server: EXACTLY the SPEC §5 tool table (inputs = contracts.ts schemas, annotations as
// specified), created per thread with `createSdkMcpServer({ name: 'maeve', alwaysLoad: true })` and NO `timeout` (request_approval /
// request_input block while the owner decides). Every effect goes through `ctx` and emits the PROTOCOL events/cards by name.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import type { McpSdkServerConfigWithInstance, SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { SECRET_FIELD, TAINT_BANNER } from '../gate.ts';
import { autopilotApproves, specFromRequestApproval } from '../approvals.ts';
import { MAEVE_HOME, wsPath } from '../config.ts';
import {
  ConnectorRegisterInput, GoalCreateInput, GoalListInput, GoalUpdateInput, ListMemoryInput, NotifyOwnerInput, PublishArtifactInput, RememberInput, RequestApprovalInput,
  RequestInputInput, ScheduleFollowupInput, SetProactivityInput, ShowCardInput, ShowCardShape, ShowProductsInput, WhatsappFindChatInput, WhatsappWatchInput,
} from '../contracts.ts';
import type { Ctx, ThreadContext } from '../ctx.ts';
import { artifactToWire, getArtifact, getGoal, getThread, goalToWire, insertCardMessage, insertThread, messageToWire, nowIso, proactiveCountSince, uuid } from '../db.ts';
import type { ArtifactRow, GoalRow } from '../db.ts';
import { ARTIFACT_ID, MEMORY_FILES, PRODUCTS_KINDS } from '../protocol.ts';
import type { Card, Goal, GoalStep, Message, Product, ProductCardItem, Schedule } from '../protocol.ts';
import { localMidnight, nextRunAt, parseCron, safeTz } from './schedule.ts';
import { vaultTools } from '../vault.ts';
import { AWARENESS_TOOL_NAMES, awarenessTools } from '../awareness/index.ts';
import { MEETING_TOOL_NAMES, meetingTools } from '../meetings/index.ts';

export interface MaeveToolOpts {
  background?: boolean;
  /** restrict to these tool names (SPEC §8 ideas: `goal_list`, `list_memory`) */
  maeveTools?: string[];
}
export const MAEVE_TOOL_NAMES = [
  'show_products', 'show_card', 'publish_artifact', 'request_approval', 'request_input', 'connector_register', 'notify_owner', 'remember', 'list_memory',
  'goal_create', 'goal_update', 'goal_list', 'schedule_followup', 'set_proactivity', 'whatsapp_find_chat', 'whatsapp_watch',
  'list_saved_logins', 'login_with_saved_password', 'fill_saved_card', // SPEC §4.15b (vault.ts)
  ...AWARENESS_TOOL_NAMES, // PROTOCOL §3.22 (awareness/index.ts)
  ...MEETING_TOOL_NAMES, // meetings/index.ts
] as const;
/** SPEC §6.3 / §8: SELF_EDIT-class tools dropped from background runs unless the plan names them. */
export const SELF_EDIT_TOOLS = ['remember', 'connector_register'] as const;

const text = (t: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text: t }], isError });
const issues = (e: z.ZodError): string => e.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const safe = <T>(fn: () => T): T | null => { try { return fn(); } catch { return null; } };
const toJson = (v: unknown): string => JSON.stringify(v, null, 1);

// ───────────────────────────── products (SPEC §4.8, §5 Product → PROTOCOL §8.3 item) ─────────────────────────────
const PRICE = /^\s*(?:[A-Z]{3}\s*|[^\w\s]\s*)?(-?\d[\d,]*(?:\.\d+)?)\s*(?:[A-Z]{3})?\s*$/;
/** `"$89.99"` / `"89.99"` / `"1,299 USD"` → `"89.99"`; free text (`"from $80"`) → null. */
export const decimalPrice = (v: string | null | undefined): string | null => {
  if (v == null) return null;
  const m = PRICE.exec(v);
  return m ? m[1]!.replace(/,/g, '') : null;
};
const formatPrice = (price: string, currency: string): string => {
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(price)); } catch { return `${price} ${currency}`; }
};
export const PRODUCT_ACTIONS_BY_KIND: Record<(typeof PRODUCTS_KINDS)[number], ProductCardItemActions> = {
  products: ['add_to_cart', 'buy', 'visit', 'view_more', 'view_cart', 'checkout'], flights: ['book', 'visit'], hotels: ['book', 'visit'], places: ['book', 'visit', 'directions'],
};
type ProductCardItemActions = Extract<Card, { type: 'products' }>['actions'];
/** ids `p1..`, `undefined → null`, `price_display` always set, `images[0] == image`. */
export function normaliseProducts(products: Product[]): ProductCardItem[] {
  const seen = new Set<string>();
  return products.map((p, i) => {
    let id = p.id?.trim() || `p${i + 1}`;
    while (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    const currency = (p.currency ?? 'USD').toUpperCase();
    const price = decimalPrice(p.price);
    const images = [...(p.images ?? [])];
    const image = p.image ?? images[0] ?? null;
    if (image && images[0] !== image) images.unshift(image);
    return {
      id, name: p.name, subtitle: p.subtitle ?? null, price, price_display: p.price_display ?? (price !== null ? formatPrice(price, currency) : p.price?.trim() || 'See site'),
      currency, image, images, merchant: p.merchant ?? null, url: p.url, rating: p.rating ?? null, reviews: p.reviews ?? null, note: p.note ?? null, variants: p.variants ?? [],
    };
  });
}

// ───────────────────────────── memory (SPEC §4.12, DATA §6) ─────────────────────────────
const MEMORY_DESCRIPTIONS: Record<(typeof MEMORY_FILES)[number], string> = {
  profile: 'Who the owner is: name, home, work, family basics', preferences: 'Likes, dislikes, defaults (food, brands, travel, writing style)',
  people: "People in the owner's life and how they relate", routines: 'Recurring patterns, schedules, standing arrangements', projects: 'Ongoing efforts, orders, bookings, decisions in flight',
};
const INDEX_RE = /<!-- maeve:memory-index:start -->[\s\S]*?<!-- maeve:memory-index:end -->/;
const lineCount = (s: string): number => (s ? s.replace(/\n$/, '').split('\n').length : 0);
/** DATA §6.2: `memory/.history/<file>.<ISO ts with ':' → '-'>.md`, newest 30 kept. Returns the copy's path (null when the file did not exist). */
export function snapshotMemory(file: string): string | null {
  const src = wsPath('memory', `${file}.md`);
  if (!existsSync(src)) return null;
  const dir = wsPath('memory', '.history');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dst = join(dir, `${file}.${nowIso().replace(/:/g, '-')}.md`);
  cpSync(src, dst);
  const copies = readdirSync(dir).filter((n) => n.startsWith(`${file}.`) && n.endsWith('.md')).sort();
  for (const old of copies.slice(0, Math.max(0, copies.length - 30))) rmSync(join(dir, old), { force: true });
  return dst;
}
/** DATA §6: rewrites the server-owned "Memory index" block of CLAUDE.md (appends it when the markers are gone). */
export function regenerateMemoryIndex(): boolean {
  const claude = wsPath('CLAUDE.md');
  if (!existsSync(claude)) return false;
  const rows = MEMORY_FILES.map((f) => {
    const p = wsPath('memory', `${f}.md`);
    const body = existsSync(p) ? readFileSync(p, 'utf8') : '';
    const desc = body.split('\n').find((l) => l.startsWith('> '))?.slice(2).trim().replace(/\.$/, '') || MEMORY_DESCRIPTIONS[f];
    const updated = existsSync(p) ? statSync(p).mtime.toISOString().slice(0, 10) : '—';
    return `| memory/${f}.md | ${desc} | ${body ? lineCount(body) : '—'} | ${updated} |`;
  });
  const block = `<!-- maeve:memory-index:start -->\n## Memory index (maintained by Maeve Core — do not edit here)\n\n| File | What it holds | Lines | Updated |\n|---|---|---|---|\n${rows.join('\n')}\n<!-- maeve:memory-index:end -->`;
  const src = readFileSync(claude, 'utf8');
  let out: string;
  if (INDEX_RE.test(src)) out = src.replace(INDEX_RE, block);
  else {
    console.warn('[memory] CLAUDE.md lost its memory-index markers; appending the block');
    out = `${src.trimEnd()}\n\n${block}\n`;
  }
  if (out !== src) writeFileSync(claude, out);
  return true;
}
/** DATA §6.1: `- <note> (<YYYY-MM-DD>)` at the end of the file, or at the end of `## <section>` when that heading exists (case-insensitive). */
export function appendMemoryNote(file: (typeof MEMORY_FILES)[number], note: string, section: string | undefined, today: string): { path: string; bytes: number; lines: number; placed: 'section' | 'end' } {
  const path = wsPath('memory', `${file}.md`);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const current = existsSync(path) ? readFileSync(path, 'utf8') : `# ${file[0]!.toUpperCase()}${file.slice(1)}\n> ${MEMORY_DESCRIPTIONS[file]}.\n\n`;
  const line = `- ${note.replace(/\s*\n\s*/g, ' ').trim()} (${today})`;
  const lines = current.replace(/\n$/, '').split('\n');
  let placed: 'section' | 'end' = 'end';
  if (section) {
    const want = section.trim().replace(/^#+\s*/, '').toLowerCase();
    const start = lines.findIndex((l) => /^##\s+/.test(l) && l.replace(/^##\s+/, '').trim().toLowerCase() === want);
    if (start >= 0) {
      let end = lines.findIndex((l, i) => i > start && /^#{1,2}\s/.test(l));
      if (end < 0) end = lines.length;
      let insertAt = end;
      while (insertAt > start + 1 && lines[insertAt - 1]!.trim() === '') insertAt -= 1;
      lines.splice(insertAt, 0, line);
      placed = 'section';
    }
  }
  if (placed === 'end') lines.push(line);
  const out = lines.join('\n') + '\n';
  writeFileSync(path, out);
  return { path, bytes: Buffer.byteLength(out), lines: lineCount(out), placed };
}

// ───────────────────────────── artifacts (SPEC §4.9, DATA §8) ─────────────────────────────
const MEDIA: Record<string, string> = {
  html: 'text/html', htm: 'text/html', md: 'text/markdown', pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', json: 'application/json', ics: 'text/calendar',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', zip: 'application/zip', js: 'text/javascript', css: 'text/css',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', mp4: 'video/mp4', mp3: 'audio/mpeg', m4a: 'audio/mp4',
};
export const mediaTypeOf = (file: string): string => MEDIA[extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream';
const DEFAULT_ENTRY: Record<string, string> = { html: 'index.html', md: 'index.md', pdf: 'index.pdf' };
export const slugify = (title: string): string => title.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 63);
function folderBytes(dir: string): number {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.history') continue;
    const p = join(dir, e.name);
    total += e.isDirectory() ? folderBytes(p) : statSync(p).size;
  }
  return total;
}
/** DATA §8: copies the current folder content to `.history/<ISO ts>/` (newest 10 kept). */
export function snapshotArtifact(dir: string): string {
  const hist = join(dir, '.history');
  const dst = join(hist, nowIso().replace(/:/g, '-'));
  mkdirSync(dst, { recursive: true, mode: 0o700 });
  for (const e of readdirSync(dir)) if (e !== '.history') cpSync(join(dir, e), join(dst, e), { recursive: true });
  const versions = readdirSync(hist).sort();
  for (const old of versions.slice(0, Math.max(0, versions.length - 10))) rmSync(join(hist, old), { recursive: true, force: true });
  return dst;
}

// ───────────────────────────── goals (SPEC §4.10) — local path when `ctx.background` is not wired ─────────────────────────────
const toSteps = (steps: (string | GoalStep)[]): GoalStep[] => steps.map((s) => (typeof s === 'string' ? { title: s, done: false, note: null } : { title: s.title, done: s.done, note: s.note ?? null }));
function localCreateGoal(ctx: Ctx, input: z.infer<typeof GoalCreateInput>, createdTainted: boolean): Goal {
  const { db } = ctx;
  const id = uuid();
  const now = nowIso();
  const schedule: Schedule = input.schedule ?? { type: 'manual' };
  const tz = ctx.settings.get().timezone;
  const next = input.first_run === 'now' ? now : nextRunAt(schedule, Date.now(), tz);
  const position = (db.query<{ n: number }, [string | null]>('SELECT COUNT(*) n FROM goals WHERE parent_id IS ?').get(input.parent_id ?? null)?.n ?? 0);
  db.query(
    `INSERT INTO goals (id, title, kind, status, parent_id, position, steps, progress, schedule, next_run_at, created_tainted, created_by, created_at, updated_at)
     VALUES (?, ?, 'goal', 'active', ?, ?, ?, '', ?, ?, ?, 'maeve', ?, ?)`,
  ).run(id, input.title, input.parent_id ?? null, position, JSON.stringify(toSteps(input.steps)), JSON.stringify(schedule), next, createdTainted ? 1 : 0, now, now);
  const thread = insertThread(db, { title: input.title, kind: 'goal', goal_id: id, hidden: true, title_auto: false });
  db.query('UPDATE goals SET thread_id = ? WHERE id = ?').run(thread.id, id);
  const goal = goalToWire(getGoal(db, id)!);
  ctx.bus.emit('goal.updated', goal);
  return goal;
}
function localPatchGoal(ctx: Ctx, row: GoalRow, input: z.infer<typeof GoalUpdateInput>): Goal {
  const { db } = ctx;
  const tz = ctx.settings.get().timezone;
  const schedule: Schedule = input.schedule ?? (JSON.parse(row.schedule) as Schedule);
  const status = input.status ?? row.status;
  let next: string | null = row.next_run_at;
  if (status === 'done' || status === 'paused') next = null;
  else if (input.schedule || row.status !== 'active') next = nextRunAt(schedule, Date.now(), tz);
  db.query('UPDATE goals SET status = ?, steps = ?, progress = ?, schedule = ?, next_run_at = ?, updated_at = ? WHERE id = ?').run(
    status, JSON.stringify(input.steps ? toSteps(input.steps) : (JSON.parse(row.steps) as GoalStep[])), input.progress ?? row.progress, JSON.stringify(schedule), next, nowIso(), row.id,
  );
  const goal = goalToWire(getGoal(db, row.id)!);
  ctx.bus.emit('goal.updated', goal);
  return goal;
}
function localThreadContext(ctx: Ctx, threadId: string): ThreadContext {
  const t = getThread(ctx.db, threadId);
  const goal = t?.goal_id ? getGoal(ctx.db, t.goal_id) : null;
  const background = !!t?.hidden;
  const owner = ctx.db.query<{ text: string }, [string]>("SELECT text FROM messages WHERE thread_id = ? AND role = 'owner' AND text <> '' ORDER BY created_at DESC, id DESC LIMIT 1").get(threadId)?.text ?? null;
  return { turn_id: null, owner_asked: background ? goal?.title ?? null : owner ? clip(owner, 200) : null, maeve_says: null, tainted: t?.tainted === 1, background, goal_id: goal?.id ?? null, goal_run_id: goal?.running_run_id ?? null };
}

// ───────────────────────────── the tool table ─────────────────────────────
/** The `maeve` tools of SPEC §5; exported so tests call `handler(args, extra)` directly. */
export function maeveTools(ctx: Ctx, threadId: string, opts: MaeveToolOpts = {}): SdkMcpToolDefinition<any>[] {
  const { db, bus } = ctx;
  const agentName = (): string => ctx.settings.get().agent_name;
  const tz = (): string => safeTz(ctx.settings.get().timezone);
  const today = (): string => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const threadCtx = (): ThreadContext => safe(() => ctx.sessions.threadContext(threadId)) ?? localThreadContext(ctx, threadId);
  const visible = (): boolean => !(getThread(db, threadId)?.hidden === 1 || opts.background);
  const turnId = (): string | null => safe(() => ctx.sessions.status(threadId).turn_id) ?? null;
  const toolUseId = (input: unknown): string | null => safe(() => ctx.sessions.correlateToolUse(threadId, input)) ?? null;
  const signalOf = (extra: unknown): AbortSignal | undefined => (extra as { signal?: AbortSignal } | undefined)?.signal;
  const post = (card: Card, role: Message['role'], thread = threadId): Message => {
    const row = insertCardMessage(db, thread, card, role, { turn_id: turnId() });
    const wire = messageToWire(db, row);
    bus.emit('message.created', wire);
    return wire;
  };
  const statusCard = (title: string, body: string, extra: Partial<Extract<Card, { type: 'status' }>> = {}): Message | null =>
    visible() ? post({ type: 'status', level: 'info', title, body, ref: null, actions: [], ...extra }, 'system') : null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const defs: SdkMcpToolDefinition<any>[] = [];
  const add = <S extends z.ZodRawShape>(def: SdkMcpToolDefinition<S>): void => void defs.push(def as unknown as SdkMcpToolDefinition<any>);

  add(tool('show_products', 'Show 1–12 priced options as a card (products, flights, hotels or places). Buttons send chat intents such as "Buy <name>". Returns the card id.',
    ShowProductsInput.shape, async (args) => {
      const parsed = ShowProductsInput.safeParse(args);
      if (!parsed.success) return text(`show_products: ${issues(parsed.error)}`, true);
      const kind = parsed.data.kind ?? 'products';
      const bs = safe(() => ctx.browser.status());
      const card: Card = {
        type: 'products', id: uuid(), kind, title: parsed.data.title ?? null, layout: parsed.data.layout ?? 'grid', products: normaliseProducts(parsed.data.products),
        actions: PRODUCT_ACTIONS_BY_KIND[kind], cart: bs && bs.thread_id === threadId ? bs.cart : null,
      };
      post(card, 'maeve');
      return text(`Shown ${card.products.length} ${kind} as card ${card.id}. Buttons send chat intents (${card.actions.join(', ')}); product ids: ${card.products.map((p) => p.id).join(', ')}.`);
    }, { annotations: { readOnlyHint: true } }));

  add(tool('show_card', 'Show an options card ({type:"options", prompt, choices[{id?,label,text?}], allow_custom?, variant?: "proposal"}) or a status card ({type:"status", level, title, body}).',
    ShowCardShape, async (args) => {
      const parsed = ShowCardInput.safeParse(args);
      if (!parsed.success) return text(`show_card: ${issues(parsed.error)}`, true);
      const c = parsed.data;
      const card: Card = c.type === 'options'
        ? { type: 'options', id: `op-${uuid()}`, variant: c.variant ?? null, prompt: c.prompt, choices: c.choices.map((ch, i) => ({ id: ch.id ?? `c${i + 1}`, label: ch.label, text: ch.text ?? ch.label })), allow_custom: c.allow_custom ?? false, selected: null }
        : { type: 'status', level: c.level, title: c.title, body: c.body, ref: null, actions: [] };
      const msg = post(card, 'maeve');
      return text(card.type === 'options' ? `Shown options card ${card.id} (${card.choices.length} choices). The owner's pick arrives as a chat message.` : `Shown status card (message ${msg.id}).`);
    }, { annotations: { readOnlyHint: true } }));

  add(tool('publish_artifact', 'Publish a folder you wrote under ~/Maeve/artifacts/<id>/ as an artifact card (html → index.html, md → index.md, pdf → index.pdf; kind "file" needs entry). For html, follow the artifact-design skill first so the page looks designed, and update an existing artifact (same id) instead of making a new one for the same ongoing thing.',
    PublishArtifactInput.shape, async (args) => {
      const parsed = PublishArtifactInput.safeParse(args);
      if (!parsed.success) return text(`publish_artifact: ${issues(parsed.error)}`, true);
      const a = parsed.data;
      const id = a.id ?? slugify(a.title);
      if (!ARTIFACT_ID.test(id)) return text(`id '${id}' is invalid; folder names match ^[a-z0-9][a-z0-9-]{1,62}$ — use id '${slugify(a.title) || 'artifact'}'`, true);
      const existing = getArtifact(db, id);
      if (existing?.deleted_at) {
        let n = 2;
        while (getArtifact(db, `${id}-${n}`)) n += 1;
        return text(`id '${id}' is taken; move the folder to ${MAEVE_HOME}/artifacts/${id}-${n}/ and publish with id '${id}-${n}'`, true);
      }
      const dir = wsPath('artifacts', id);
      const entry = a.entry ?? DEFAULT_ENTRY[a.kind]!;
      const entryAbs = resolve(dir, entry);
      if (!entryAbs.startsWith(dir + '/')) return text(`entry must be a file inside ${dir}/`, true);
      if (!existsSync(dir) || !statSync(dir).isDirectory()) return text(`folder ${dir}/ not found; write the files there (entry ${entry}) and publish with id '${id}'`, true);
      if (!existsSync(entryAbs) || !statSync(entryAbs).isFile()) return text(`entry not found: ${dir}/${entry}`, true);
      if (existing) snapshotArtifact(dir);
      const now = nowIso();
      const fields = { title: a.title, kind: a.kind, entry, entry_media_type: mediaTypeOf(entry), entry_bytes: statSync(entryAbs).size, description: a.description ?? null, thumbnail: existsSync(join(dir, 'thumbnail.png')) ? 1 : 0, bytes: folderBytes(dir) };
      if (existing) {
        db.query('UPDATE artifacts SET title = ?, kind = ?, entry = ?, entry_media_type = ?, entry_bytes = ?, description = ?, thumbnail = ?, bytes = ?, updated_at = ? WHERE id = ?')
          .run(fields.title, fields.kind, fields.entry, fields.entry_media_type, fields.entry_bytes, fields.description, fields.thumbnail, fields.bytes, now, id);
        if (existing.thread_id !== threadId) {
          const msg = post({ type: 'artifact', artifact: artifactToWire(getArtifact(db, id)!) }, 'maeve');
          db.query('UPDATE artifacts SET thread_id = ?, message_id = ? WHERE id = ?').run(threadId, msg.id, id);
        }
        bus.emit('artifact.updated', artifactToWire(getArtifact(db, id)!));
        return text(`Updated artifact '${id}' (${fields.kind}, ${fields.bytes} bytes) at /artifacts/${id}/; the previous version is in .history/.`);
      }
      db.query('INSERT INTO artifacts (id, title, kind, entry, entry_media_type, entry_bytes, description, thumbnail, bytes, thread_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, fields.title, fields.kind, fields.entry, fields.entry_media_type, fields.entry_bytes, fields.description, fields.thumbnail, fields.bytes, threadId, now, now);
      const row: ArtifactRow = getArtifact(db, id)!;
      const msgRow = insertCardMessage(db, threadId, { type: 'artifact', artifact: artifactToWire(row) }, 'maeve', { turn_id: turnId() });
      db.query('UPDATE artifacts SET message_id = ? WHERE id = ?').run(msgRow.id, id);
      const final = artifactToWire(getArtifact(db, id)!);
      bus.emit('artifact.created', final);
      bus.emit('message.created', messageToWire(db, msgRow));
      return text(`Published '${a.title}' as artifact '${id}' (${fields.kind}, ${fields.bytes} bytes) at /artifacts/${id}/ — card message ${msgRow.id}.`);
    }, { annotations: { readOnlyHint: true } }));

  add(tool('request_approval', 'Ask the owner to approve a purchase, booking, send, post, delete or other action before doing it. Blocks until decided. Returns APPROVED, "APPROVED with edits: {…}", or "DENIED: <reason>".',
    RequestApprovalInput.shape, async (args, extra) => {
      const parsed = RequestApprovalInput.safeParse(args);
      if (!parsed.success) return text(`request_approval: ${issues(parsed.error)}`, true);
      const page = safe(() => ctx.sessions.currentPage(threadId));
      const spec = specFromRequestApproval(parsed.data, page ? { url: page.url, host: page.host } : null);
      const tc = threadCtx();
      if (tc.tainted) spec.banner = TAINT_BANNER;
      const s = ctx.settings.get();
      if (s.caution === 'autopilot' && !tc.tainted && autopilotApproves(spec, s.autopilot_spend_limit)) { ctx.approvals.autoGrant(threadId, spec); return text('APPROVED'); } // §6.3: no card
      const approval = ctx.approvals.create({
        threadId, toolUseId: toolUseId(args), tool: 'mcp__maeve__request_approval', spec, ownerAsked: tc.owner_asked, maeveSays: tc.maeve_says, tainted: tc.tainted,
        background: tc.background || !!opts.background, goalId: tc.goal_id, goalRunId: tc.goal_run_id, turnId: tc.turn_id ?? turnId(),
      });
      const outcome = await ctx.approvals.wait(approval.id, signalOf(extra));
      switch (outcome.status) {
        case 'allowed': {
          const edits = outcome.draft && Object.keys(outcome.draft).length ? outcome.draft : null;
          return text(edits ? `APPROVED with edits: ${JSON.stringify(edits)}` : 'APPROVED');
        }
        case 'denied': return text(`DENIED: ${outcome.decision.note?.trim() || 'the owner declined'}`);
        case 'cancelled': return text('DENIED: cancelled');
        case 'expired': return text('DENIED: Approval expired');
      }
    }, { annotations: { destructiveHint: true, title: 'Ask the owner to approve' } }));

  add(tool('request_input', 'Ask the owner to type something in the app — API keys and passwords as `secret` fields (stored in their Keychain; you only ever get "STORED as $NAME"), plain answers as `text`. Blocks until saved or cancelled.',
    RequestInputInput.shape, async (args, extra) => {
      const parsed = RequestInputInput.safeParse(args);
      if (!parsed.success) return text(`request_input: ${issues(parsed.error)}`, true);
      const i = parsed.data;
      const store = i.store ?? 'keychain';
      // a field that asks for a password or code is a secret whatever the caller labelled it: its value never goes back to the model
      const fields = i.fields.map((f) => ({ name: f.name, label: f.label, kind: SECRET_FIELD.test(`${f.name.replace(/_/g, ' ')} ${f.label}`) ? 'secret' as const : f.kind, hint: f.hint ?? null }));
      const req = ctx.approvals.createInput({ threadId, toolUseId: toolUseId(args), title: i.title, body: i.body ?? null, fields, store, turnId: turnId() });
      const outcome = await ctx.approvals.waitInput(req.id, signalOf(extra));
      if (outcome.status === 'cancelled') return text('CANCELLED');
      const lines: string[] = [];
      for (const f of fields) {
        const value = outcome.values[f.name];
        if (value === undefined) continue;
        if (f.kind === 'secret') {
          if (store === 'none') { lines.push(`DISCARDED $${f.name} (store: none)`); continue; }
          await ctx.tools.connectors.secrets.put(f.name, value, { source: 'needs_input' });
          lines.push(`STORED as $${f.name}`);
        } else lines.push(`${f.name}: ${value}`);
      }
      return text(lines.join('\n') || 'STORED');
    }, { annotations: { destructiveHint: true, title: 'Ask the owner for input' } }));

  add(tool('connector_register', 'Register a stdio MCP connector you built under ~/Maeve/tools/<service>/ so Maeve Core runs it with its secrets (never from your shell). Tools appear in your next session.',
    ConnectorRegisterInput.shape, async (args) => {
      const parsed = ConnectorRegisterInput.safeParse(args);
      if (!parsed.success) return text(`connector_register: ${issues(parsed.error)}`, true);
      try {
        const c = ctx.tools.connectors.register(parsed.data);
        return text(`Registered connector '${c.name}' (${c.command} ${c.args.join(' ')}; secrets: ${c.secret_names.join(', ') || 'none'}). Its tools (mcp__${c.name}__*) appear in your next session.`);
      } catch (e) {
        return text(`connector_register: ${e instanceof Error ? e.message : String(e)}`, true);
      }
    }));

  add(tool('notify_owner', 'Send the owner a notification (also posted as a card in the main thread). From background work it counts against the daily proactive cap.',
    NotifyOwnerInput.shape, async (args) => {
      const parsed = NotifyOwnerInput.safeParse(args);
      if (!parsed.success) return text(`notify_owner: ${issues(parsed.error)}`, true);
      const tc = threadCtx();
      const background = tc.background || !!opts.background;
      const source = parsed.data.source ?? (background ? 'goal' : 'system');
      if (background) {
        const level = ctx.settings.get().proactivity;
        const cap = { off: 0, low: 2, normal: 6, high: Number.POSITIVE_INFINITY }[level];
        const used = proactiveCountSince(db, new Date(localMidnight(tz())).toISOString());
        if (used >= cap) return text(`Not delivered: proactivity is ${level} and ${used}/${Number.isFinite(cap) ? cap : '∞'} proactive messages were already sent today. Put it in your progress report instead.`);
      }
      const ev = ctx.notifications.notify({ title: parsed.data.title, body: parsed.data.body, source, thread_id: 'main', ref: tc.goal_id ? { goal_id: tc.goal_id } : {} });
      return text(`Notified the owner${ev.quiet ? ' (quiet hours: delivered silently)' : ''}: ${parsed.data.title}`);
    }, { annotations: { readOnlyHint: true } }));

  add(tool('remember', 'Append one durable fact to a memory file (profile, preferences, people, routines, projects), optionally under a "## Section" heading.',
    RememberInput.shape, async (args) => {
      const parsed = RememberInput.safeParse(args);
      if (!parsed.success) return text(`remember: ${issues(parsed.error)}`, true);
      const { file, note, section } = parsed.data;
      snapshotMemory(file);
      const r = appendMemoryNote(file, note, section, today());
      regenerateMemoryIndex();
      const updated = nowIso();
      bus.emit('memory.updated', { name: file, path: `memory/${file}.md`, bytes: r.bytes, lines: r.lines, updated_at: updated, updated_by: 'maeve' });
      if (existsSync(wsPath('CLAUDE.md'))) {
        const c = readFileSync(wsPath('CLAUDE.md'), 'utf8');
        bus.emit('memory.updated', { name: 'CLAUDE', path: 'CLAUDE.md', bytes: Buffer.byteLength(c), lines: lineCount(c), updated_at: updated, updated_by: 'server' });
      }
      statusCard(`${agentName()} updated its memory`, `Saved to your ${file === 'people' ? 'people notes' : file}.`, { ref: { path: `memory/${file}.md` }, actions: [{ id: 'revert', label: 'Revert' }] });
      return text(`Remembered in memory/${file}.md${r.placed === 'section' ? ` under "## ${section}"` : ''}.`);
    }));

  add(tool('list_memory', 'List the memory files with size, line count, description and first lines.', ListMemoryInput.shape, async () => {
    const files = MEMORY_FILES.map((f) => {
      const p = wsPath('memory', `${f}.md`);
      if (!existsSync(p)) return { file: f, path: `memory/${f}.md`, exists: false, bytes: 0, lines: 0, description: MEMORY_DESCRIPTIONS[f], head: [] as string[] };
      const body = readFileSync(p, 'utf8');
      const nonEmpty = body.split('\n').filter((l) => l.trim());
      return { file: f, path: `memory/${f}.md`, exists: true, bytes: Buffer.byteLength(body), lines: lineCount(body), description: nonEmpty.find((l) => l.startsWith('> '))?.slice(2) ?? MEMORY_DESCRIPTIONS[f], head: nonEmpty.slice(0, 6) };
    });
    return text(toJson(files));
  }, { annotations: { readOnlyHint: true } }));

  add(tool('goal_create', 'Create a goal Maeve keeps working on: title, plan steps, optional schedule ({type:"interval",minutes}|{type:"daily",at}|{type:"weekly",days,at}|{type:"cron",expr}|{type:"manual"}), first_run "now"|"next_schedule", optional trigger {type:"whatsapp_message", chats:[chat_jid from whatsapp_find_chat], contacts_label:"<name>"} to run it the moment that person messages (e.g. "reply to X whenever she texts"; replies still need the owner\'s approval unless they set "Always allow messages to <name>"). Returns the goal id.',
    GoalCreateInput.shape, async (args) => {
      const parsed = GoalCreateInput.safeParse(args);
      if (!parsed.success) return text(`goal_create: ${issues(parsed.error)}`, true);
      const g = parsed.data;
      if (g.schedule?.type === 'cron' && !parseCron(g.schedule.expr)) return text(`goal_create: invalid cron expression "${g.schedule.expr}" (five fields: min hour dom mon dow)`, true);
      if (g.parent_id && !getGoal(db, g.parent_id)) return text(`goal_create: no goal with id ${g.parent_id} to nest under`, true);
      const tainted = threadCtx().tainted;
      const bg = (ctx as Partial<Ctx>).background;
      const goal = bg ? await bg.createGoal({ title: g.title, steps: g.steps, schedule: g.schedule, first_run: g.first_run, parent_id: g.parent_id, trigger: g.trigger }, { created_by: 'maeve', created_tainted: tainted })
        : localCreateGoal(ctx, g, tainted);
      return text(`Created goal ${goal.id} "${goal.title}" (${goal.schedule.type}${goal.next_run_at ? `, next run ${goal.next_run_at}` : ', runs when asked'}${goal.trigger ? `; runs instantly when ${goal.trigger.contacts_label || 'that chat'} messages on WhatsApp` : ''}).`);
    }));

  add(tool('goal_update', 'Update a goal: status (active|paused|done), steps (full plan), progress text, schedule, trigger ({type:"whatsapp_message", chats:[chat_jid], contacts_label} to run on every new message from that chat; null removes it).',
    GoalUpdateInput.shape, async (args) => {
      const parsed = GoalUpdateInput.safeParse(args);
      if (!parsed.success) return text(`goal_update: ${issues(parsed.error)}`, true);
      const u = parsed.data;
      const row = getGoal(db, u.goal_id);
      if (!row) return text(`goal_update: no goal with id ${u.goal_id}`, true);
      if (u.schedule?.type === 'cron' && !parseCron(u.schedule.expr)) return text(`goal_update: invalid cron expression "${u.schedule.expr}"`, true);
      const bg = (ctx as Partial<Ctx>).background;
      const goal = bg ? bg.patchGoal(u.goal_id, { status: u.status, steps: u.steps, progress: u.progress, schedule: u.schedule, trigger: u.trigger }) : localPatchGoal(ctx, row, u);
      // the background module posts the one completion card itself (SPEC §4.10 Mark complete)
      if (visible() && !(bg && u.status === 'done')) {
        post({ type: 'goal_update', goal_id: goal.id, title: goal.title, status: goal.status, progress: goal.progress, message: u.progress ?? null, steps: goal.steps, next_run_at: goal.next_run_at, run_id: null }, 'system');
      }
      return text(`Updated goal ${goal.id}: status ${goal.status}, ${goal.steps.filter((s) => s.done).length}/${goal.steps.length} steps done${goal.next_run_at ? `, next run ${goal.next_run_at}` : ''}.`);
    }));

  add(tool('goal_list', 'List goals (optionally by status: active|paused|needs_you|done|archived) with their next step and next run.', GoalListInput.shape, async (args) => {
    const parsed = GoalListInput.safeParse(args);
    if (!parsed.success) return text(`goal_list: ${issues(parsed.error)}`, true);
    const status = parsed.data.status && parsed.data.status !== 'all' ? parsed.data.status : null;
    const rows = db.query<GoalRow, [string | null, string | null]>("SELECT * FROM goals WHERE kind = 'goal' AND (? IS NULL OR status = ?) ORDER BY position, created_at").all(status, status);
    const items = rows.map(goalToWire).map((g) => ({
      id: g.id, title: g.title, status: g.status, parent_id: g.parent_id, next_step: g.steps.find((s) => !s.done)?.title ?? null, steps_done: `${g.steps.filter((s) => s.done).length}/${g.steps.length}`,
      schedule: g.schedule, next_run_at: g.next_run_at, last_run_at: g.last_run_at, progress: clip(g.progress, 300),
    }));
    return text(items.length ? toJson(items) : 'No goals yet.');
  }, { annotations: { readOnlyHint: true } }));

  add(tool('schedule_followup', 'Have Maeve come back to something later: `at` (ISO date-time) or `in_minutes`, and the message to act on then.',
    ScheduleFollowupInput.shape, async (args) => {
      const parsed = ScheduleFollowupInput.safeParse(args);
      if (!parsed.success) return text(`schedule_followup: ${issues(parsed.error)}`, true);
      const f = parsed.data;
      const at = f.at ? new Date(f.at) : new Date(Date.now() + (f.in_minutes ?? 0) * 60_000);
      if (Number.isNaN(at.getTime()) || at.getTime() <= Date.now()) return text('schedule_followup: the time must be in the future', true);
      const id = uuid();
      const now = nowIso();
      db.query(
        `INSERT INTO goals (id, title, kind, status, steps, progress, schedule, next_run_at, followup_message, created_tainted, created_by, created_at, updated_at)
         VALUES (?, ?, 'followup', 'active', '[]', '', '{"type":"manual"}', ?, ?, ?, 'maeve', ?, ?)`,
      ).run(id, clip(f.message, 80), at.toISOString(), f.message, threadCtx().tainted ? 1 : 0, now, now);
      const thread = insertThread(db, { title: clip(f.message, 80), kind: 'followup', goal_id: id, hidden: true, title_auto: false });
      db.query('UPDATE goals SET thread_id = ? WHERE id = ?').run(thread.id, id);
      bus.emit('goal.updated', goalToWire(getGoal(db, id)!));
      const local = new Intl.DateTimeFormat('en-US', { timeZone: tz(), weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
      return text(`Follow-up scheduled for ${local} (${at.toISOString()}), id ${id}. The message will reach you then: "${clip(f.message, 120)}".`);
    }));

  add(tool('set_proactivity', 'Set how proactive Maeve is: off | low | normal | high (the owner asked to dial it up or down).', SetProactivityInput.shape, async (args) => {
    const parsed = SetProactivityInput.safeParse(args);
    if (!parsed.success) return text(`set_proactivity: ${issues(parsed.error)}`, true);
    const level = parsed.data.level;
    ctx.settings.patch({ proactivity: level });
    const name = agentName();
    const body = {
      off: `${name} will not message you unprompted. Approvals and follow-ups you asked for still come through.`,
      low: `${name} will only interrupt for deadlines inside 24 h.`,
      normal: `${name} will only message you when something is meaningfully new or needs you.`,
      high: `${name} will share useful observations and plan adjustments; still no routine progress.`,
    }[level];
    statusCard(`Proactivity set to ${level}`, body);
    return text(`Proactivity set to ${level}. ${body}`);
  }));

  add(tool('whatsapp_find_chat', 'Find a WhatsApp chat by the person\'s name or number (privacy-ID "@lid" chats included). Returns chat_jid, name and phone for goal triggers, whatsapp_watch and sends.',
    WhatsappFindChatInput.shape, async (args) => {
      const parsed = WhatsappFindChatInput.safeParse(args);
      if (!parsed.success) return text(`whatsapp_find_chat: ${issues(parsed.error)}`, true);
      const items = safe(() => ctx.channels.whatsapp.chats?.(parsed.data.query, 10)) ?? null;
      if (items === null) return text('whatsapp_find_chat: WhatsApp is not linked', true);
      return text(items.length ? toJson(items.map((c) => ({ chat_jid: c.jid, name: c.name, phone: c.phone, group: c.is_group, last_message_at: c.last_message_at }))) : `No WhatsApp chat or contact matches "${parsed.data.query}".`);
    }, { annotations: { readOnlyHint: true } }));

  add(tool('whatsapp_watch', 'Notify the owner the moment a WhatsApp chat gets a new message ("tell me when X messages"): a notification plus a card with the preview and a Reply button. watch:false stops it.',
    WhatsappWatchInput.shape, async (args) => {
      const parsed = WhatsappWatchInput.safeParse(args);
      if (!parsed.success) return text(`whatsapp_watch: ${issues(parsed.error)}`, true);
      const w = parsed.data;
      const ch = safe(() => ctx.channels.whatsapp.watch?.(w.chat_jid, w.watch, w.name));
      if (!ch) return text('whatsapp_watch: WhatsApp is not linked', true);
      const it = ch.watched_chats.find((x) => x.jid === w.chat_jid.replace(/:\d+@/, '@'));
      return text(w.watch ? `Watching ${it?.name ?? w.chat_jid}${it?.phone ? ` (${it.phone})` : ''}: the owner gets a notification for each new message.` : `Stopped watching ${w.name ?? w.chat_jid}.`);
    }));

  for (const d of vaultTools(ctx, threadId, turnId)) add(d as unknown as SdkMcpToolDefinition<z.ZodRawShape>);
  for (const d of awarenessTools(ctx)) add(d as unknown as SdkMcpToolDefinition<z.ZodRawShape>);
  for (const d of meetingTools()) add(d as unknown as SdkMcpToolDefinition<z.ZodRawShape>);
  const allow = new Set(opts.maeveTools ?? MAEVE_TOOL_NAMES);
  return defs.filter((d) => allow.has(d.name as (typeof MAEVE_TOOL_NAMES)[number]) && !(opts.background && !opts.maeveTools && (SELF_EDIT_TOOLS as readonly string[]).includes(d.name)));
}

/** SPEC §5: `createSdkMcpServer({ name: 'maeve', alwaysLoad: true })` per thread, deliberately without `timeout`. */
export function makeMaeveServer(ctx: Ctx, threadId: string, opts: MaeveToolOpts = {}): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name: 'maeve', version: '1.0.0', alwaysLoad: true,
    instructions: `${ctx.settings.get().agent_name}'s own app tools: show_products for shopping/travel/places shortlists, show_card for choices and status, publish_artifact after writing files under ~/Maeve/artifacts/<id>/, request_approval before any purchase, booking, send, post or delete, request_input for keys the owner must type, remember for durable facts, goal_* and schedule_followup for background work.`,
    tools: maeveTools(ctx, threadId, opts),
  });
}
