// notifications.ts — SPEC §4.13 / PROTOCOL §7.7: every notification is a `notification` event plus a persisted `notification` card
// in the thread (default `main`); quiet hours (SPEC §7 rule 3) and the master switch deliver silently (`quiet: true`); approvals
// and inputs are never quiet; WhatsApp delivery when the channel is linked with `notify: true` (SPEC §7 rule 5).
// `watchReplies`: a completed Maeve reply in a thread nobody is viewing → one `reply` notification (event only, no card, no WhatsApp).
import type { Database } from 'bun:sqlite';
import type { EventBus } from './bus.ts';
import type { Ctx } from './ctx.ts';
import { getThread, insertCardMessage, messageToWire, nowIso, uuid } from './db.ts';
import type { Card, NudgeKind, NotificationEvent, NotificationRef, NotificationSource, ServerEventData, Settings } from './protocol.ts';

export interface NotifyParams {
  title: string; body: string; source: NotificationSource; thread_id?: string | null; ref?: NotificationRef; priority?: 'normal' | 'high';
  /** watched WhatsApp chats: the card's Reply action pre-fills the composer with this */
  reply_prefill?: string;
  /** false = event only, no card in the thread (`reply` notifications: the reply itself is already there) */
  persist?: boolean;
  /** true = card only: no event, so no banner, no push and no WhatsApp copy (a muted watched chat) */
  muted?: boolean;
  /** overrides the quiet-hours / master-switch rule (the Settings test button is never silent) */
  quiet?: boolean;
  /** fixed event id (`n-test-…` for the Settings test: apps never hide it as "already on screen") */
  id?: string;
  /** awareness nudges: carried on the card and the event so the apps show Useful / Not useful */
  nudge?: { id: string; kind: NudgeKind };
  /** false = never held back by a focus session (the drift nudge, and held notifications on their way out) */
  hold?: boolean;
  /** card only: Markdown under the body, and a button to a web page (the update notice) */
  details?: string;
  link?: { label: string; url: string };
}
export interface NotificationDeps {
  settings(): Settings;
  /** the WhatsApp channel when linked: `notify` toggle + a send that only reaches the owner's own chat (SPEC §4.20) */
  whatsapp(): { linked: boolean; notify: boolean; sendText(text: string): Promise<void> } | null;
  /** SPEC §4.25: a focus session is running — non-urgent notifications wait until it ends */
  focusActive?(): boolean;
}

/** Local `HH:MM` in `tz`, or the process zone when `tz` is invalid. */
export function localHHMM(tz: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(now).replace(/^24/, '00');
  } catch {
    return now.toTimeString().slice(0, 5);
  }
}

/** SPEC §7 rule 3: inside `[start, end)` local time; windows may wrap past midnight (`23:00–07:00`). */
export function inQuietHours(q: Settings['quiet_hours'], tz: string, now = new Date()): boolean {
  if (!q) return false;
  const t = localHHMM(tz, now);
  return q.start <= q.end ? t >= q.start && t < q.end : t >= q.start || t < q.end;
}

export class Notifications {
  // ponytail: held in memory, so a restart during a focus session drops them; persist the queue if that ever loses something that matters
  private held: NotifyParams[] = [];
  constructor(private readonly db: Database, private readonly bus: EventBus, private readonly deps: NotificationDeps) {}

  /** Delivers what a focus session held back (called when the session ends). */
  flushHeld(): NotificationEvent[] {
    return this.held.splice(0).map((n) => this.notify({ ...n, hold: false }));
  }

  notify(n: NotifyParams): NotificationEvent {
    const s = this.deps.settings();
    const id = n.id ?? `n-${uuid()}`;
    const threadId = n.thread_id ?? 'main';
    const needsYou = n.source === 'approval' || n.source === 'input';
    const priority = n.priority ?? (needsYou ? 'high' : 'normal');
    const quiet = n.quiet ?? (!needsYou && (s.notifications === false || inQuietHours(s.quiet_hours, s.timezone)));
    const ref = n.ref ?? {};
    const nudge = n.nudge ? { nudge_id: n.nudge.id, nudge_kind: n.nudge.kind } : {};
    // SPEC §4.25: during a focus session everything but approvals, inputs, high priority, replies to the owner and explicit overrides waits
    if (!n.muted && !needsYou && priority !== 'high' && n.hold !== false && n.quiet === undefined && n.source !== 'reply' && this.deps.focusActive?.()) {
      this.held.push({ ...n, id });
      return { id, title: n.title, body: n.body, source: n.source, thread_id: threadId, ref, priority, quiet: false, channels: [], ...nudge };
    }
    if (n.persist !== false && !needsYou) { // an approval/input already has its own card in the thread: no second "needs you" card
      const card: Card = { type: 'notification', id, title: n.title, body: n.body, source: n.source, ref, priority, created_at: nowIso(), ...(n.reply_prefill ? { reply_prefill: n.reply_prefill } : {}), ...nudge,
        ...(n.details ? { details: n.details } : {}), ...(n.link ? { link: n.link } : {}) };
      const msg = insertCardMessage(this.db, threadId, card);
      this.bus.emit('message.created', messageToWire(this.db, msg));
    }
    if (n.muted) return { id, title: n.title, body: n.body, source: n.source, thread_id: threadId, ref, priority, quiet: true, channels: [], ...nudge };
    const channels: ('app' | 'whatsapp')[] = ['app'];
    const wa = n.source === 'reply' ? null : this.deps.whatsapp(); // main replies are mirrored to WhatsApp already
    if (wa?.linked && wa.notify && !quiet) {
      channels.push('whatsapp');
      wa.sendText(`${n.title}: ${n.body}${n.link ? `\n${n.link.url}` : ''}`)   // no button there: the link itself.catch((e) => console.warn('[notifications] WhatsApp delivery failed:', e instanceof Error ? e.message : e));
    }
    const ev: NotificationEvent = { id, title: n.title, body: n.body, source: n.source, thread_id: threadId, ref, priority, quiet, channels, ...nudge };
    this.bus.emit('notification', ev);
    return ev;
  }
}

/** Notification body text: markdown → plain text, whitespace collapsed, clipped to `max` chars with an ellipsis. */
export function plainText(md: string, max = 140): string {
  const t = md
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, '$1') // fenced code → its content
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // images → alt
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // links → label
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '') // headings, quotes, list markers
    .replace(/^\s*([-*_]\s*){3,}$/gm, '') // rules
    .replace(/(\*\*|__|~~|`)/g, '') // strong, strike, inline code
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,!?:;]|$)/g, '$1$2') // emphasis
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/**
 * SPEC §4.13 reply notifications: a turn that completes with a Maeve reply in a visible thread (main / side chat) while no client
 * views that thread in the foreground → ONE `reply` notification (the turn's last reply block). Event only (no card), never WhatsApp,
 * never counted toward the proactive cap; off with `settings.notifications`; quiet hours deliver it silently. Skipped when the
 * owner wrote that turn from WhatsApp (the reply is mirrored there).
 */
export function watchReplies(ctx: Ctx, viewers: (threadId: string) => number): () => void {
  const owners = new Map<string, string[]>();
  return ctx.bus.subscribe((f) => {
    if (f.type === 'turn.started') { const t = f.data as ServerEventData<'turn.started'>; owners.set(t.turn_id, t.owner_message_ids); return; }
    if (f.type !== 'turn.completed') return;
    const t = f.data as ServerEventData<'turn.completed'>;
    const ownerIds = owners.get(t.turn_id) ?? [];
    owners.delete(t.turn_id);
    if (t.status !== 'completed' || !ctx.settings.get().notifications || viewers(t.thread_id) > 0) return;
    const thread = getThread(ctx.db, t.thread_id);
    if (!thread || thread.hidden || (thread.kind !== 'main' && thread.kind !== 'side')) return;
    const reply = ctx.db.query<{ id: string; text: string }, [string, string]>(
      "SELECT id, text FROM messages WHERE thread_id = ? AND turn_id = ? AND role = 'maeve' AND status = 'complete' AND text != '' ORDER BY created_at DESC, rowid DESC LIMIT 1",
    ).get(t.thread_id, t.turn_id);
    const body = reply ? plainText(reply.text) : '';
    if (!reply || !body) return;
    if (ownerIds.length) {
      const vias = ctx.db.query<{ via: string }, string[]>(`SELECT via FROM messages WHERE id IN (${ownerIds.map(() => '?').join(',')})`).all(...ownerIds);
      if (vias.length && vias.every((m) => (m.via ?? '').startsWith('whatsapp'))) return;
    }
    const name = ctx.settings.get().agent_name;
    // after the current fan-out, so every socket sees turn.completed before this notification (seq order)
    queueMicrotask(() => ctx.notifications.notify({
      title: thread.kind === 'side' ? `${name} · ${thread.title}` : name, body, source: 'reply', thread_id: thread.id, ref: { message_id: reply.id }, persist: false,
    }));
  });
}
