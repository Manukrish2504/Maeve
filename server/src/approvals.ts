// approvals.ts — SPEC §4.6 approvals and `needs_input` requests (SPEC §4.5, PROTOCOL §3.4, §3.16, §10.2, §10.3, §10.11):
// rows + card messages + events, pending promises resolved by WS/HTTP decisions (allow_once / allow_scope with offered scopes /
// deny with note / cancel), 7-day foreground and 24-hour background expiry, background `defer` semantics, one-time grant minting
// (SPEC §4.6 binding, §6.5), restart copy (`cancel_reason: server_restart`), and the WhatsApp `#n yes|no` parser (SPEC §4.20).
import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import type { EventBus } from './bus.ts';
import {
  approvalToWire, getApproval, getInput, getMessage, getThread, insertCardMessage, insertRule, inputToWire, messageToWire, nowIso, pageRows, ruleToWire,
  threadToWire, updateThread, uuid,
} from './db.ts';
import type { ApprovalRow, InputRow, Page, RuleRow } from './db.ts';
import { apiError } from './errors.ts';
import { PERMANENT_DELETE, normRecipient, pickList, pickStr, sendPattern, withinSpendLimit } from './gate.ts';
import type { Decision, Grant } from './gate.ts';
import { KIND_MAPPING, REQUEST_APPROVAL_KIND_MAP } from './protocol.ts';
import type {
  ActionDetails, Approval, ApprovalAttachment, ApprovalDecision, ApprovalDecisionBody, ApprovalDetails, ApprovalKind, Card, CancelReason, CheckoutDetails,
  DeleteDetails, Draft, DraftEdit, GateKind, InputCancelReason, InputField, InputRequest, Offer, RequestApprovalInput, SendChannel, SendDetails, RuleScope,
} from './protocol.ts';

export const FOREGROUND_EXPIRY_MS = 24 * 60 * 60 * 1000; // stale 'Needs you' never lingers past a day (was 7 days)
export const BACKGROUND_EXPIRY_MS = 24 * 60 * 60 * 1000;
export const GRANT_TTL_MS = 10 * 60 * 1000;
export const BACKGROUND_GRANT_TTL_MS = 15 * 60 * 1000;
export const UNDO_WINDOW_MS = 60 * 1000;
export const TASK_RULE_MAX_MS = 30 * 60 * 1000;
export const HOUR_RULE_MS = 60 * 60 * 1000;
export const ONCE_OFFER: Offer = { scope: 'once', label: 'Just this once' };

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const str = (v: unknown): string | null => (v == null ? null : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));
/** Links and pictures on a card: absolute http(s) only, never a path the app would fetch from Core with its token. */
const web = (v: unknown): string | null => { const s = str(v); return s && /^https?:\/\/[^/]/i.test(s) ? s : null; };
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null);
const money = (v: unknown): string | null => {
  if (typeof v === 'number') return v.toFixed(2);
  if (typeof v === 'string') { const m = v.replace(/[^\d.-]/g, ''); return /^-?\d+(\.\d+)?$/.test(m) ? m : null; }
  return null;
};
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const hostOf = (url: string | null): string | null => {
  if (!url) return null;
  try { return new URL(url).host.toLowerCase() || null; } catch { return null; }
};

/** What `create()` needs to know about the action; built from a gate Decision or a `request_approval` call. */
export interface ApprovalSpec {
  kind: ApprovalKind; title: string; summary: string; details: ApprovalDetails; offer: Offer[]; site: string | null;
  banner?: string | null; draft?: Draft | null; recipients?: string[]; channel?: SendChannel | null; reversible?: boolean;
  /** human description of the inverse action for the 60-s Undo (§4.6), null when not undoable */
  undoInverse?: string | null;
  /** the grant a `request_approval` approval mints: purchase/booking → MONEY, send/post → SEND (§4.6 binding) */
  requestKind?: RequestApprovalInput['kind'] | null;
}
export interface CreateApprovalParams {
  threadId: string; toolUseId: string | null; tool: string; spec: ApprovalSpec;
  ownerAsked: string | null; maeveSays: string | null; tainted: boolean; background: boolean; agent?: { id: string; type: string } | null;
  goalId?: string | null; goalRunId?: string | null; turnId?: string | null; attachments?: ApprovalAttachment[];
  /** background: `result.deferred_tool_use.input` (DATA approvals.deferred_input) */
  deferredInput?: unknown;
}
export type ApprovalOutcome =
  | { status: 'allowed'; decision: ApprovalDecision; draft: DraftEdit | null; approval: Approval }
  | { status: 'denied'; decision: ApprovalDecision; approval: Approval }
  | { status: 'cancelled' | 'expired'; cancel_reason: CancelReason | null; approval: Approval };
export type InputOutcome = { status: 'done'; values: Record<string, string> } | { status: 'cancelled'; cancel_reason: InputCancelReason | null };
export interface DecidingDevice { id: string; name: string }

export interface ApprovalDeps {
  agentName(): string;
  /** SPEC §4.13: approvals and inputs always notify (never capped, never quiet). */
  notify(n: { title: string; body: string; source: 'approval' | 'input'; thread_id: string; ref: { approval_id?: string; input_id?: string }; priority: 'high' }): void;
  /** called after a thread's `state` changed (the sessions manager recomputes the mascot, PROTOCOL §7.5) */
  onThreadState?(threadId: string): void;
}

/** The §6.3/§8.4 draft editor: non-null only for the draft-table schemas (the gate sets `draftFields`). */
export function buildDraft(input: Record<string, unknown>, fields: NonNullable<Decision['draftFields']>): Draft {
  return {
    to: pickList(input, ['to', 'recipients']), cc: pickList(input, ['cc']), bcc: pickList(input, ['bcc']),
    subject: pickStr(input, ['subject']) ?? '', body: pickStr(input, ['body', 'text', 'message', 'content', 'html']) ?? '', editable: fields,
  };
}

/**
 * The owner's draft edits → the tool's own input (§4.6 "use the edited version"): only the card's editable fields, and `body` lands on
 * whichever body key the tool used (`message` for WhatsApp `send_message`, `body` for mail), so an edit never adds arguments the tool lacks.
 */
export function applyDraftEdit(input: Record<string, unknown>, edit: DraftEdit | null, editable: readonly string[]): Record<string, unknown> {
  const out = { ...input };
  for (const [k, v] of Object.entries(edit ?? {})) {
    if (v === undefined || !editable.includes(k)) continue;
    out[k === 'body' ? (['body', 'text', 'message', 'content', 'html'].find((f) => typeof input[f] === 'string') ?? k) : k] = v;
  }
  return out;
}

/** A gate `ask` → ApprovalSpec (details/offer/title/summary come from the gate, never from model text). */
export function specFromDecision(d: Decision, input: Record<string, unknown>): ApprovalSpec {
  const kind = KIND_MAPPING[d.kind].approval ?? 'action_remote';
  const del = d.kind === 'DELETE' ? (d.details as DeleteDetails) : null;
  return {
    kind, title: d.title, summary: d.summary, details: d.details, offer: d.offer ?? [ONCE_OFFER], site: d.site, banner: d.banner ?? null,
    draft: d.draftFields ? buildDraft(input, d.draftFields) : null, recipients: d.recipients, channel: d.channel ?? null, reversible: d.reversible,
    undoInverse: del?.inverse ? `${del.inverse}${del.target ? ` ${del.target}` : ''}${del.connector ? ` in ${del.connector}` : ''}` : null,
  };
}

/** `request_approval` → ApprovalSpec (PROTOCOL §8.1 kind map, §8.4 details per kind; SPEC §4.6 `other` → `action` with ≤ 8 lines). */
export function specFromRequestApproval(input: RequestApprovalInput, page: { url: string; host: string } | null = null): ApprovalSpec {
  const map = REQUEST_APPROVAL_KIND_MAP[input.kind];
  const d = input.details ?? {};
  const draftIn = input.draft ?? {};
  const url = str(d.url ?? d.merchant_url) ?? page?.url ?? null;
  const host = hostOf(url) ?? page?.host ?? null;
  switch (input.kind) {
    case 'purchase': {
      const items = Array.isArray(d.items)
        ? (d.items as unknown[]).map((it) => {
            const o = (typeof it === 'object' && it ? it : { name: it }) as Record<string, unknown>;
            return { name: str(o.name ?? o.title) ?? '', qty: num(o.qty ?? o.quantity) ?? 1, price: money(o.price), url: web(o.url), image: web(o.image) };
          })
        : null;
      const details: CheckoutDetails = {
        source: 'request_approval', merchant: str(d.merchant), merchant_url: web(d.merchant_url), items, subtotal: money(d.subtotal), shipping: money(d.shipping),
        tax: money(d.tax), total: money(d.total), currency: str(d.currency) ?? 'USD', shipping_to: str(d.shipping_to ?? d.shipping), payment_hint: str(d.payment_hint ?? d.payment),
        eta: str(d.eta ?? d.delivery), legal_url: web(d.legal_url), url: web(d.url), host,
      };
      return { kind: 'money', title: `Place order on ${host ?? details.merchant ?? 'merchant'}`, summary: input.summary, details, offer: [ONCE_OFFER], site: host, requestKind: 'purchase' };
    }
    case 'booking': case 'send': case 'post': {
      const channel: SendChannel = input.kind === 'booking' ? 'booking' : input.kind === 'post' ? 'post' : d.channel === 'message' ? 'message' : (map.channel as SendChannel);
      const to = draftIn.to ?? pickList(d, ['to', 'recipients', 'recipient']);
      const cc = draftIn.cc ?? pickList(d, ['cc']);
      const bcc = draftIn.bcc ?? pickList(d, ['bcc']);
      const subject = draftIn.subject ?? pickStr(d, ['subject']);
      const body = draftIn.body ?? pickStr(d, ['body', 'text', 'message']);
      const details: SendDetails = {
        channel, to, cc, bcc, reply_to: pickStr(d, ['reply_to']), from: pickStr(d, ['from']), subject: subject ?? null, body_preview: body ? clip(body, 300) : null,
        attachments: (Array.isArray(d.attachments) ? d.attachments : []).map((a) => ({ name: str((a as Record<string, unknown>)?.name ?? a) ?? '', bytes: null })),
        other_addresses: [], connector: null,
        venue: pickStr(d, ['venue', 'place', 'restaurant']), date: pickStr(d, ['date']), time: pickStr(d, ['time']), party: str(d.party ?? d.party_size), charge: str(d.charge ?? d.deposit),
        policy: pickStr(d, ['policy', 'cancellation_policy']), url,
      };
      const editable = (['to', 'cc', 'bcc', 'subject', 'body'] as const).filter((f) => draftIn[f] !== undefined);
      const draft: Draft | null = input.kind === 'booking' || !editable.length ? null : { to, cc, bcc, subject: subject ?? '', body: body ?? '', editable };
      const title = input.kind === 'booking' ? `Book ${details.venue ?? 'a reservation'}` : input.kind === 'post' ? `Post${host ? ` on ${host}` : ''}` : `Send ${channel === 'message' ? 'message' : 'email'} to ${to.join(', ') || 'nobody named'}`;
      return { kind: 'send', title, summary: input.summary, details, offer: [ONCE_OFFER], site: host, draft, recipients: [...to, ...cc, ...bcc].map(normRecipient), channel, requestKind: input.kind };
    }
    case 'delete': {
      const reversible = d.reversible === true || /trash|archive/i.test(JSON.stringify(d));
      const details: DeleteDetails = { target: pickStr(d, ['target', 'what', 'name']), count: num(d.count) ?? 1, connector: pickStr(d, ['connector', 'where']), reversible, inverse: pickStr(d, ['inverse']) };
      return { kind: 'delete', title: `Delete ${details.target ?? 'items'}`, summary: input.summary, details, offer: [ONCE_OFFER], site: host, reversible, requestKind: 'delete' };
    }
    default: {
      const lines: ActionDetails['lines'] = Object.entries(d).slice(0, 8).map(([k, v]) => ({ label: clip(k, 120), value: clip(typeof v === 'string' ? v : JSON.stringify(v), 120) }));
      return { kind: 'action', title: `Confirm: ${clip(input.summary, 60)}`, summary: input.summary, details: { lines, url, host }, offer: [ONCE_OFFER], site: host, requestKind: 'other' };
    }
  }
}

const SNAKE = /(?<![\w.@/-])([a-z]+(?:_[a-z0-9]+)+)(?![\w@./-])/g;
const PATHLIKE = /(?<![\w:/.~])(?:~|\$HOME)?(?:\/[\w.@%+~-]+){2,}\/?/g;
const MCP_NAME = /mcp__(.+?)__(\w+)/g;
const human = (t: string): string => t.replace(/claude\.ai /g, '').replace(/[_-]+/g, ' ').trim();
/** Owner-facing text: no mcp__ ids, `claude.ai` prefixes, snake_case tool names or full paths (a path keeps only its file name). */
export const tidyText = (t: string): string =>
  t.replace(MCP_NAME, (_, srv: string, bare: string) => `${human(bare)} in ${human(srv)}`).replace(/claude\.ai /g, '')
    .replace(PATHLIKE, (p: string) => p.replace(/\/$/, '').split('/').pop() ?? p).replace(SNAKE, (w: string) => w.replace(/_/g, ' '));
const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
/**
 * PROTOCOL §8.4 card copy: the title and summary an approval card and its notification lead with are plain language; the command,
 * path or raw arguments stay in `details` (shown under "Details").
 */
export function plainCopy(kind: ApprovalKind, spec: Pick<ApprovalSpec, 'title' | 'summary' | 'details'>, agent = 'Maeve'): { title: string; summary: string } {
  const cmd = String((spec.details as { command?: unknown }).command ?? '');
  const a0 = cmd.trim().split(/\s+/).find((w) => !/^\w+=/.test(w))?.replace(/^.*\//, '') ?? '';
  switch (kind) {
    case 'bash':
      if (/^(rm|rmdir|unlink|shred|srm)$/.test(a0) || /\s-delete\b/.test(cmd)) return { title: 'Delete files for good', summary: `${agent} wants to permanently delete files outside your Maeve folder.` };
      if (/^(kill|killall|pkill)$/.test(a0)) return { title: 'Quit a program', summary: `${agent} wants to quit a program on your Mac.` };
      if (a0 === 'open') return { title: 'Open something on your Mac', summary: `${agent} wants to open a file or page on your Mac.` };
      return { title: 'Run something on your Mac', summary: `${agent} wants to run a program on your Mac.` };
    case 'network_bash': return { title: 'Download from the internet', summary: `${agent} wants to download or install something from the internet.` };
    case 'first_run': return { title: 'Run a new tool', summary: `${agent} wants to run a tool it built, for the first time.` };
    case 'local_write': return { title: 'Save a file', summary: `${agent} wants to save a file in your Maeve folder.` };
    case 'self_edit':
      if (spec.title === 'Update memory') return { title: `Update ${agent}'s memory`, summary: `${agent} wants to save something to its memory.` };
      if (spec.title === 'Update instructions') return { title: `Change ${agent}'s instructions`, summary: `${agent} wants to change how it works (its instructions or skills).` };
      return { title: cap(tidyText(spec.title)), summary: `${cap(tidyText(spec.title))}.` };
    default: return { title: cap(tidyText(spec.title)), summary: cap(tidyText(spec.summary)) };
  }
}

/** SPEC §6.3 autopilot: a `request_approval` that proceeds without a card (purchases up to the limit, everything but deleting for good). */
export function autopilotApproves(spec: ApprovalSpec, limit: number | null): boolean {
  if (spec.requestKind === 'purchase') return withinSpendLimit((spec.details as CheckoutDetails).total, limit);
  if (spec.requestKind === 'delete') return !PERMANENT_DELETE.test(`${spec.title} ${spec.summary}`);
  return true;
}

/** The restart fallback key stored on background approvals (DATA approvals.grant_key). */
export const grantKey = (tool: string, kind: GateKind, site: string | null, recipients: string[] | null): string => `(${tool}|${kind}|${site ?? ''}|${(recipients ?? []).slice().sort().join(',')})`;
const gateKindOf = (k: ApprovalKind): GateKind => (Object.entries(KIND_MAPPING).find(([, v]) => v.approval === k)?.[0] as GateKind) ?? 'ACTION_REMOTE';

/**
 * SPEC §4.20: `#<n> yes|no|approve|deny` decides the approval Maeve sent to this chat as #n. `slots[n-1]` = that approval's id ('' = no
 * pending card with that number, so numbers never shift when another approval resolves). A bare yes/no never decides: it gets the hint.
 */
export function parseChannelDecision(text: string, slots: string[]): { kind: 'decide'; approval_id: string; index: number; decision: 'allow_once' | 'deny' } | { kind: 'hint'; hint: string } | null {
  const m = /^\s*(?:#\s*(\d+)\s+)?(yes|no|approve|deny)\b(?:\s*#\s*(\d+))?\s*$/i.exec(text);
  if (!m) return null;
  const n = m[1] ?? m[3];
  const decision = /^(yes|approve)$/i.test(m[2]!) ? 'allow_once' : 'deny';
  const open = slots.flatMap((id, i) => (id ? [i + 1] : []));
  if (!open.length) return { kind: 'hint', hint: 'Nothing is waiting for your approval.' };
  const hint = `Reply ${open.map((k) => `#${k} YES or #${k} NO`).join(', ')}`;
  if (!n) return { kind: 'hint', hint };
  const index = Number(n) - 1;
  if (!slots[index]) return { kind: 'hint', hint: `No pending approval #${n}. ${hint}` };
  return { kind: 'decide', approval_id: slots[index]!, index, decision };
}

export class Approvals {
  private pending = new Map<string, (o: ApprovalOutcome) => void>();
  private pendingInputs = new Map<string, (o: InputOutcome) => void>();
  private grants: { threadId: string | null; grant: Grant }[] = [];

  constructor(private readonly db: Database, private readonly bus: EventBus, private readonly deps: ApprovalDeps) {}

  // ───────────── approvals ─────────────

  /** PROTOCOL §10.2 step 1: row → card message (`approval`|`checkout`) → `approval.requested` → `notification` → `thread.updated {waiting}`. */
  create(p: CreateApprovalParams): Approval {
    const now = nowIso();
    const id = uuid();
    const s = { ...p.spec, ...plainCopy(p.spec.kind, p.spec, this.deps.agentName()) };
    const cardThread = p.background ? 'main' : p.threadId;
    const expires = p.background ? new Date(Date.now() + BACKGROUND_EXPIRY_MS).toISOString() : null;
    const recipients = s.recipients?.length ? s.recipients : null;
    const gk = p.background ? grantKey(p.tool, gateKindOf(s.kind), s.site, recipients) : null;
    this.db.query(
      `INSERT INTO approvals (id, thread_id, card_thread_id, goal_id, goal_run_id, tool_use_id, tool, kind, site, title, summary, details, owner_asked, maeve_says, draft, attachments, offer,
                              tainted, background, agent, deferred_input, grant_key, undo_inverse, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, p.threadId, cardThread, p.goalId ?? null, p.goalRunId ?? null, p.toolUseId, p.tool, s.kind, s.site, s.title, s.summary, JSON.stringify(s.details),
      p.ownerAsked ? clip(p.ownerAsked, 200) : null, p.maeveSays, s.draft ? JSON.stringify(s.draft) : null, JSON.stringify(p.attachments ?? []), JSON.stringify(s.offer.length ? s.offer : [ONCE_OFFER]),
      p.tainted ? 1 : 0, p.background ? 1 : 0, p.agent ? JSON.stringify(p.agent) : null, p.deferredInput === undefined ? null : JSON.stringify(p.deferredInput), gk, s.undoInverse ?? null, now, expires,
    );
    const row = getApproval(this.db, id)!;
    const wire = approvalToWire(this.db, row);
    const d = wire.details as CheckoutDetails;
    const card: Card = { type: wire.kind === 'money' && d.total != null && d.merchant != null ? 'checkout' : 'approval', approval: wire };
    const msg = insertCardMessage(this.db, cardThread, card, 'system', { turn_id: p.turnId ?? null });
    this.db.query('UPDATE approvals SET message_id = ? WHERE id = ?').run(msg.id, id);
    const final = approvalToWire(this.db, getApproval(this.db, id)!);
    this.bus.emit('message.created', messageToWire(this.db, msg));
    this.bus.emit('approval.requested', final);
    this.deps.notify({ title: `${this.deps.agentName()} needs you`, body: final.summary, source: 'approval', thread_id: cardThread, ref: { approval_id: id }, priority: 'high' });
    if (!p.background) this.setState(p.threadId, 'waiting');
    else this.emitThread(cardThread);
    return final;
  }

  /** Blocks the caller (canUseTool / the `request_approval` handler) until decided; `signal` abort (Stop) cancels with `stop`. */
  wait(id: string, signal?: AbortSignal): Promise<ApprovalOutcome> {
    const row = getApproval(this.db, id);
    if (!row) return Promise.reject(apiError('not_found', 'No such approval'));
    if (row.status !== 'pending') return Promise.resolve(this.outcomeOf(row));
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      signal?.addEventListener('abort', () => { if (this.pending.has(id)) this.cancel(id, 'stop'); }, { once: true });
    });
  }

  /** §6.3 / §3.4 decision: validates scope ∈ offer, draft only when editable, no scopes from WhatsApp; inserts the rule; mints grants. */
  decide(id: string, body: ApprovalDecisionBody, device: DecidingDevice): Approval {
    const row = getApproval(this.db, id);
    if (!row) throw apiError('not_found', 'No such approval');
    if (row.status !== 'pending') throw apiError('conflict', `This approval is already ${row.status}`);
    const offer = JSON.parse(row.offer) as Offer[];
    if (body.decision === 'allow_scope') {
      if (device.id === 'whatsapp') throw apiError('invalid_request', 'Scopes cannot be granted from WhatsApp; use the app', { field: 'scope', code: 'scope_not_allowed_on_channel' });
      if (!body.scope || !offer.some((o) => o.scope === body.scope)) throw apiError('invalid_request', `scope "${body.scope}" is not offered for this approval`, { field: 'scope' });
    }
    if (body.draft && Object.keys(body.draft).length && !row.draft) throw apiError('invalid_request', 'This approval has no editable draft', { field: 'draft' });
    const now = nowIso();
    let rule: RuleRow | null = null;
    // SPEC §4.23: a `computer` task grant lives in memory only (tools/computer.ts listens for `approval.resolved`), never as a rules row
    if (body.decision === 'allow_scope' && row.kind !== 'computer') rule = insertRule(this.db, this.ruleFrom(row, body.scope!, offer));
    const edited = !!body.draft && Object.keys(body.draft).length > 0;
    const decision: ApprovalDecision = { kind: body.decision, scope: body.decision === 'allow_scope' ? body.scope! : null, note: body.note ?? null, rule_id: rule?.id ?? null, edited, device_id: device.id, device_name: device.name };
    const allowed = body.decision !== 'deny';
    const undoUntil = allowed && row.undo_inverse ? new Date(Date.now() + UNDO_WINDOW_MS).toISOString() : null;
    this.db.query('UPDATE approvals SET status = ?, decision = ?, decided_at = ?, undo_until = ? WHERE id = ?').run(allowed ? 'allowed' : 'denied', JSON.stringify(decision), now, undoUntil, id);
    const fresh = getApproval(this.db, id)!;
    const wire = approvalToWire(this.db, fresh);
    if (allowed) this.mintGrantFor(fresh, body.draft ?? null);
    this.bus.emit('approval.resolved', wire);
    if (rule) this.bus.emit('rule.created', ruleToWire(rule));
    this.settle(id, allowed ? { status: 'allowed', decision, draft: body.draft ?? null, approval: wire } : { status: 'denied', decision, approval: wire });
    if (!fresh.background) this.maybeResume(fresh.thread_id);
    else this.emitThread(fresh.card_thread_id);
    return wire;
  }

  /** `cancelled` with `cancel_reason` (Stop, thread deleted, server restart). */
  cancel(id: string, reason: CancelReason): Approval | null {
    const row = getApproval(this.db, id);
    if (!row) return null;
    if (row.status !== 'pending') return approvalToWire(this.db, row);
    this.db.query('UPDATE approvals SET status = ?, cancel_reason = ?, decided_at = ? WHERE id = ?').run('cancelled', reason, nowIso(), id);
    const wire = approvalToWire(this.db, getApproval(this.db, id)!);
    this.bus.emit('approval.resolved', wire);
    this.settle(id, { status: 'cancelled', cancel_reason: reason, approval: wire });
    this.emitThread(row.card_thread_id);
    return wire;
  }

  /** Stop / thread deletion: every pending approval and input of the thread. Returns the count (`ack.result.cancelled_pending`). */
  cancelThread(threadId: string, reason: CancelReason): number {
    const ids = this.db.query<{ id: string }, [string]>("SELECT id FROM approvals WHERE thread_id = ? AND status = 'pending'").all(threadId).map((r) => r.id);
    for (const id of ids) this.cancel(id, reason);
    const inputs = this.db.query<{ id: string }, [string]>("SELECT id FROM inputs WHERE thread_id = ? AND status = 'pending'").all(threadId).map((r) => r.id);
    for (const id of inputs) this.cancelInput(id, reason);
    return ids.length + inputs.length;
  }

  /** DATA §3: at boot, pending foreground rows are cancelled with `server_restart` (background ones survive); background grants are restored. */
  cancelForegroundOnBoot(): number {
    const ids = this.db.query<{ id: string }, []>("SELECT id FROM approvals WHERE status = 'pending' AND background = 0").all().map((r) => r.id);
    for (const id of ids) this.cancel(id, 'server_restart');
    const inputs = this.db.query<{ id: string }, []>("SELECT id FROM inputs WHERE status = 'pending'").all().map((r) => r.id);
    for (const id of inputs) this.cancelInput(id, 'server_restart');
    for (const t of this.db.query<{ id: string }, []>("SELECT id FROM threads WHERE state <> 'idle'").all()) updateThread(this.db, t.id, { state: 'idle' });
    const since = new Date(Date.now() - BACKGROUND_GRANT_TTL_MS).toISOString();
    for (const row of this.db.query<ApprovalRow, [string]>("SELECT * FROM approvals WHERE status = 'allowed' AND background = 1 AND decided_at > ?").all(since)) this.mintGrantFor(row, null);
    return ids.length + inputs.length;
  }

  /** DATA §9 / SPEC §4.6: foreground pending > 24 h and background past `expires_at` → `expired` (the waiter reads a deny); inputs > 24 h → cancelled. */
  sweepExpired(now = Date.now()): number {
    const iso = new Date(now).toISOString();
    const cutoff = new Date(now - FOREGROUND_EXPIRY_MS).toISOString();
    const rows = this.db.query<ApprovalRow, [string, string]>("SELECT * FROM approvals WHERE status = 'pending' AND ((background = 1 AND expires_at <= ?) OR (background = 0 AND created_at <= ?))").all(iso, cutoff);
    for (const row of rows) this.expire(row, iso);
    const inputs = this.db.query<{ id: string }, [string]>("SELECT id FROM inputs WHERE status = 'pending' AND created_at <= ?").all(cutoff);
    for (const r of inputs) this.cancelInput(r.id, null);
    return rows.length + inputs.length;
  }

  /** A foreground turn ended: its still-pending approvals/inputs can no longer be answered (the session exited around them) → expired/cancelled. */
  sweepThread(threadId: string): number {
    const iso = nowIso();
    const rows = this.db.query<ApprovalRow, [string]>("SELECT * FROM approvals WHERE status = 'pending' AND background = 0 AND thread_id = ?").all(threadId);
    for (const row of rows) this.expire(row, iso);
    const inputs = this.db.query<{ id: string }, [string]>("SELECT id FROM inputs WHERE status = 'pending' AND thread_id = ?").all(threadId);
    for (const r of inputs) this.cancelInput(r.id, null);
    return rows.length + inputs.length;
  }

  private expire(row: ApprovalRow, iso: string): void {
    this.db.query('UPDATE approvals SET status = ?, decided_at = ? WHERE id = ?').run('expired', iso, row.id);
    const wire = approvalToWire(this.db, getApproval(this.db, row.id)!);
    this.bus.emit('approval.resolved', wire);
    this.settle(row.id, { status: 'expired', cancel_reason: null, approval: wire });
    if (!row.background) this.setState(row.thread_id, 'idle');
    else this.emitThread(row.card_thread_id);
  }

  get(id: string): Approval | null {
    const row = getApproval(this.db, id);
    return row ? approvalToWire(this.db, row) : null;
  }

  /** `GET /api/approvals` (§3.4). */
  list(q: { status?: string; thread_id?: string; goal_id?: string; before?: string | null; limit?: number } = {}): Page<Approval> {
    const where: string[] = [];
    const params: string[] = [];
    const status = q.status ?? 'pending';
    if (status !== 'all') { where.push('status = ?'); params.push(status); }
    if (q.thread_id) { where.push('(thread_id = ? OR card_thread_id = ?)'); params.push(q.thread_id, q.thread_id); }
    if (q.goal_id) { where.push('goal_id = ?'); params.push(q.goal_id); }
    const page = pageRows<ApprovalRow>(this.db, { table: 'approvals', where, params, limit: q.limit ?? 50, before: q.before });
    return { ...page, items: page.items.map((r) => approvalToWire(this.db, r)) };
  }

  /** Pending approval ids for a channel chat, newest last (the `#n` numbering of SPEC §4.20). */
  pendingIds(): string[] {
    return this.db.query<{ id: string }, []>("SELECT id FROM approvals WHERE status = 'pending' ORDER BY created_at ASC").all().map((r) => r.id);
  }

  /** `POST /api/approvals/:id/undo` (§3.4): valid while `undo_until > now`; returns the inverse owner message to post with `via: "undo"`. */
  undo(id: string): { thread_id: string; text: string } {
    const row = getApproval(this.db, id);
    if (!row) throw apiError('not_found', 'No such approval');
    if (row.status !== 'allowed' || !row.undo_inverse || !row.undo_until || row.undo_until <= nowIso()) throw apiError('conflict', 'Undo is no longer available');
    this.db.query('UPDATE approvals SET undo_until = NULL WHERE id = ?').run(id);
    return { thread_id: row.thread_id, text: `Undo that: ${row.undo_inverse}` };
  }

  // ───────────── grants (SPEC §4.6 binding, §6.5; in memory, DATA §3) ─────────────

  /** Live grants for the gate's `ctx.grants` (the gate marks `used` on the shared object). */
  grantsFor(threadId: string): Grant[] {
    const now = Date.now();
    this.grants = this.grants.filter((g) => !g.grant.used && g.grant.expiresAt > now);
    return this.grants.filter((g) => g.threadId === null || g.threadId === threadId).map((g) => g.grant);
  }

  /** Autopilot purchase (no card): the same MONEY grant an approved card mints, so the checkout click still checks host and total (§4.6). */
  autoGrant(threadId: string, spec: ApprovalSpec): void {
    if (spec.requestKind !== 'purchase') return;
    const d = spec.details as CheckoutDetails;
    this.mintGrant(threadId, { id: `autopilot-${uuid()}`, kind: 'MONEY', tool: null, host: hostOf(d.merchant_url ?? d.url) ?? spec.site, recipients: null, total: d.total ?? null, bodyHash: null, channel: null, expiresAt: Date.now() + GRANT_TTL_MS, used: false });
  }

  mintGrant(threadId: string | null, grant: Grant): Grant {
    this.grants.push({ threadId, grant });
    return grant;
  }

  private mintGrantFor(row: ApprovalRow, edit: DraftEdit | null): void {
    const details = JSON.parse(row.details) as ApprovalDetails;
    const now = Date.now();
    if (row.tool === 'mcp__maeve__request_approval') {
      const channel = (details as SendDetails).channel as string | undefined;
      if (row.kind === 'money' || channel === 'booking') {
        const d = details as CheckoutDetails & SendDetails;
        this.mintGrant(row.thread_id, { id: row.id, kind: 'MONEY', tool: null, host: hostOf(d.merchant_url ?? d.url) ?? row.site, recipients: null, total: d.total ?? null, bodyHash: null, channel: null, expiresAt: now + GRANT_TTL_MS, used: false });
      } else if (row.kind === 'send') {
        const d = details as SendDetails;
        const draft = row.draft ? (JSON.parse(row.draft) as Draft) : null;
        const to = edit?.to ?? draft?.to ?? d.to;
        const cc = edit?.cc ?? draft?.cc ?? d.cc;
        const bcc = edit?.bcc ?? draft?.bcc ?? d.bcc;
        const body = edit?.body ?? draft?.body ?? d.body_preview ?? '';
        this.mintGrant(row.thread_id, { id: row.id, kind: 'SEND', tool: null, host: null, recipients: [...to, ...cc, ...bcc].map(normRecipient), total: null, bodyHash: sha256(body), channel: d.channel, expiresAt: now + GRANT_TTL_MS, used: false });
      }
      return;
    }
    if (row.background) {
      const recipients = row.kind === 'send' ? (details as SendDetails).to.map(normRecipient) : null;
      const command = (details as { command?: string }).command;
      this.mintGrant(row.thread_id, { id: row.id, kind: gateKindOf(row.kind), tool: row.tool, host: row.site, recipients, total: null, bodyHash: null, channel: null, expiresAt: now + BACKGROUND_GRANT_TTL_MS, used: false, commandHash: command ? sha256(command) : null });
    }
  }

  // ───────────── inputs (`needs_input`, SPEC §4.5–§4.6, PROTOCOL §3.16, §10.11) ─────────────

  createInput(p: { threadId: string; toolUseId: string | null; title: string; body?: string | null; fields: InputField[]; store?: 'keychain' | 'none'; turnId?: string | null }): InputRequest {
    const id = uuid();
    const now = nowIso();
    this.db.query('INSERT INTO inputs (id, thread_id, tool_use_id, title, body, fields, store, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, p.threadId, p.toolUseId, p.title, p.body ?? null, JSON.stringify(p.fields), p.store ?? 'keychain', now);
    const wire = inputToWire(getInput(this.db, id)!);
    const msg = insertCardMessage(this.db, p.threadId, { type: 'needs_input', input: wire }, 'system', { turn_id: p.turnId ?? null });
    this.db.query('UPDATE inputs SET message_id = ? WHERE id = ?').run(msg.id, id);
    const final = inputToWire(getInput(this.db, id)!);
    this.bus.emit('message.created', messageToWire(this.db, msg));
    this.bus.emit('input.requested', final);
    this.deps.notify({ title: `${this.deps.agentName()} needs you`, body: p.title, source: 'input', thread_id: p.threadId, ref: { input_id: id }, priority: 'high' });
    this.setState(p.threadId, 'waiting');
    return final;
  }

  waitInput(id: string, signal?: AbortSignal): Promise<InputOutcome> {
    const row = getInput(this.db, id);
    if (!row) return Promise.reject(apiError('not_found', 'No such input request'));
    if (row.status !== 'pending') return Promise.resolve({ status: 'cancelled', cancel_reason: row.cancel_reason });
    return new Promise((resolve) => {
      this.pendingInputs.set(id, resolve);
      signal?.addEventListener('abort', () => { if (this.pendingInputs.has(id)) this.cancelInput(id, 'stop'); }, { once: true });
    });
  }

  /** `POST /api/inputs/:id`: values go only to the waiting tool (secrets to Keychain by the caller); never stored. */
  resolveInput(id: string, values: Record<string, string>): InputRequest {
    const row = getInput(this.db, id);
    if (!row) throw apiError('not_found', 'No such input request');
    if (row.status !== 'pending') throw apiError('conflict', `This request is already ${row.status}`);
    const fields = JSON.parse(row.fields) as InputField[];
    const missing = fields.filter((f) => !(f.name in values));
    if (missing.length) throw apiError('invalid_request', `missing values: ${missing.map((f) => f.name).join(', ')}`, { field: 'values' });
    this.db.query('UPDATE inputs SET status = ?, resolved_at = ? WHERE id = ?').run('done', nowIso(), id);
    const wire = this.finishInput(id, row);
    this.pendingInputs.get(id)?.({ status: 'done', values });
    this.pendingInputs.delete(id);
    return wire;
  }

  cancelInput(id: string, reason: InputCancelReason | null): InputRequest | null {
    const row = getInput(this.db, id);
    if (!row) return null;
    if (row.status !== 'pending') return inputToWire(row);
    this.db.query('UPDATE inputs SET status = ?, cancel_reason = ?, resolved_at = ? WHERE id = ?').run('cancelled', reason, nowIso(), id);
    const wire = this.finishInput(id, row);
    this.pendingInputs.get(id)?.({ status: 'cancelled', cancel_reason: reason });
    this.pendingInputs.delete(id);
    return wire;
  }

  listInputs(status: string = 'pending'): InputRequest[] {
    const rows = status === 'all'
      ? this.db.query<InputRow, []>('SELECT * FROM inputs ORDER BY created_at DESC').all()
      : this.db.query<InputRow, [string]>('SELECT * FROM inputs WHERE status = ? ORDER BY created_at DESC').all(status);
    return rows.map(inputToWire);
  }

  // ───────────── internals ─────────────

  private finishInput(id: string, row: InputRow): InputRequest {
    const wire = inputToWire(getInput(this.db, id)!);
    this.bus.emit('input.resolved', wire);
    if (row.message_id) {
      const msg = getMessage(this.db, row.message_id);
      if (msg) this.bus.emit('card.updated', { thread_id: row.thread_id, message_id: msg.id, card: { type: 'needs_input', input: wire } });
    }
    this.maybeResume(row.thread_id);
    return wire;
  }

  private settle(id: string, outcome: ApprovalOutcome): void {
    this.pending.get(id)?.(outcome);
    this.pending.delete(id);
  }

  private outcomeOf(row: ApprovalRow): ApprovalOutcome {
    const approval = approvalToWire(this.db, row);
    if (row.status === 'allowed') return { status: 'allowed', decision: approval.decision!, draft: null, approval };
    if (row.status === 'denied') return { status: 'denied', decision: approval.decision!, approval };
    return { status: row.status === 'expired' ? 'expired' : 'cancelled', cancel_reason: row.cancel_reason, approval };
  }

  /** §6.5 rule from an `allow_scope` decision: key = (kind, tool, site, pattern), scope task|hour|always, label = the offered label. */
  private ruleFrom(row: ApprovalRow, scope: RuleScope, offer: Offer[]): Omit<RuleRow, 'id' | 'use_count' | 'last_used_at' | 'created_at' | 'revoked_at'> {
    const now = Date.now();
    const details = JSON.parse(row.details) as ApprovalDetails;
    const alwaysLabel = offer.find((o) => o.scope === 'always')?.label;
    const scopeLabel = offer.find((o) => o.scope === scope)?.label ?? scope;
    const turnId = row.message_id ? getMessage(this.db, row.message_id)?.turn_id ?? null : null;
    return {
      kind: row.kind, tool: row.kind === 'browser_input' ? 'mcp__browser__*' : row.tool, site: row.site, pattern: this.patternOf(row, details), scope,
      thread_id: scope === 'task' ? row.thread_id : null, goal_id: scope === 'task' ? row.goal_id : null, turn_id: scope === 'task' ? turnId : null,
      expires_at: scope === 'task' ? new Date(now + TASK_RULE_MAX_MS).toISOString() : scope === 'hour' ? new Date(now + HOUR_RULE_MS).toISOString() : null,
      label: scope === 'always' ? alwaysLabel ?? row.title : `${row.title} — ${scopeLabel}`, approval_id: row.id,
    };
  }

  /** PROTOCOL §3.5 `Rule.pattern`: bash `argv0 + first arg`, first_run sha256, send normalised recipient, browser `pii`. */
  private patternOf(row: ApprovalRow, details: ApprovalDetails): string | null {
    switch (row.kind) {
      case 'bash': case 'network_bash': {
        const cmd = (details as { command?: string }).command ?? '';
        const argv = cmd.trim().split(/\s+/);
        return argv.length ? `${argv[0]!.replace(/^.*\//, '')} ${argv[1] ?? ''}`.trim() : null;
      }
      case 'first_run': return (details as { sha256?: string }).sha256 ?? null;
      case 'send': { const d = details as SendDetails; return sendPattern([...d.to, ...d.cc, ...d.bcc]); } // same key as the gate (recipient-bound, §6.5)
      case 'browser_input': return (details as { pii_kind?: string | null }).pii_kind ? 'pii' : null;
      default: return null;
    }
  }

  private emitThread(threadId: string): void {
    const t = getThread(this.db, threadId);
    if (t) this.bus.emit('thread.updated', threadToWire(this.db, t, this.deps.agentName()));
  }

  private setState(threadId: string, state: 'idle' | 'running' | 'waiting'): void {
    const t = getThread(this.db, threadId);
    if (!t) return;
    if (t.state !== state) updateThread(this.db, threadId, { state });
    this.emitThread(threadId);
    this.deps.onThreadState?.(threadId);
  }

  /** Nothing pending any more → the blocked turn continues (`running`), PROTOCOL §10.2 step 3. */
  private maybeResume(threadId: string): void {
    const pending = this.db.query<{ c: number }, [string, string]>("SELECT (SELECT COUNT(*) FROM approvals WHERE thread_id = ? AND status = 'pending') + (SELECT COUNT(*) FROM inputs WHERE thread_id = ? AND status = 'pending') c").get(threadId, threadId)?.c ?? 0;
    const t = getThread(this.db, threadId);
    if (!t) return;
    if (pending === 0 && t.state === 'waiting') this.setState(threadId, 'running');
    else this.emitThread(threadId);
  }
}
