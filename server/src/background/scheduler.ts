// background/scheduler.ts — SPEC §4.10 60-second tick with an injectable clock: due goals (`status = active`, `next_run_at <= now`,
// proactivity ≠ off, ≤ 2 concurrent runs, never two runs of one goal, SPEC §7 interval clamp), follow-up delivery, the ideas slot
// (`settings.ideas_time`; weekly on Monday at `low`, plus 18:00 at `high`), nightly reflection (`settings.reflection_time`),
// housekeeping daily at 04:00 (DATA §9), expiry sweeps, the end-of-quiet-hours summary, the local-midnight `Today:` refresh and the
// awareness beats and nudges (beats.ts, SPEC §4.25).
import { checkForUpdate } from '../update.ts';
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { wsPath } from '../config.ts';
import type { Ctx } from '../ctx.ts';
import { dueGoals, ideaToWire } from '../db.ts';
import type { IdeaRow } from '../db.ts';
import { inQuietHours, localHHMM } from '../notifications.ts';
import { createBeats } from './beats.ts';
import type { Beats } from './beats.ts';
import { clampNext, deliverFollowup, isRunning, runGoal, runsInFlight } from './goals.ts';
import { startIdeas } from './ideas.ts';
import { PROACTIVITY, flushQuietSummary, localDate, localParts } from './notifications.ts';
import { pruneHistory, pruneMemoryFolders, regenerateClaudeMd, runReflection } from './reflection.ts';

export { clampNext, cronNext, nextRunAt } from './goals.ts';

export const TICK_MS = 60_000;
export const FIRST_TICK_DELAY_MS = 5_000;
export const MAX_CONCURRENT_RUNS = 2;
export const HOUSEKEEPING_AT = '04:00';
export const SECOND_IDEAS_AT = '18:00';
export interface Clock { now(): Date }
export const systemClock: Clock = { now: () => new Date() };
const warn = (what: string) => (e: unknown): void => console.warn(`[scheduler] ${what}:`, e instanceof Error ? e.message : e);

export interface Scheduler {
  /** One tick; resolves when everything it started has been recorded (tests). */
  tick(): Promise<void>;
  /** Marks the daily slots already past today as fired (no catch-up across restarts; sleep/wake still catches up). */
  seed(now: Date): void;
  /** `seed()` + the 60-s interval; returns the stop function. */
  start(): () => void;
}

export function createScheduler(ctx: Ctx, clock: Clock = systemClock, beats: Beats = createBeats(ctx)): Scheduler {
  const fired = new Map<string, string>(); // slot → local date it fired
  let lastDate: string | null = null;
  let wasQuiet: boolean | null = null;

  function seed(now: Date): void {
    const s = ctx.settings.get();
    const today = localDate(s.timezone, now), hhmm = localHHMM(s.timezone, now);
    for (const [slot, at] of [['ideas', s.ideas_time], ['ideas2', SECOND_IDEAS_AT], ['reflection', s.reflection_time]] as const) if (hhmm >= at) fired.set(slot, today);
    lastDate = today;
    wasQuiet = inQuietHours(s.quiet_hours, s.timezone, now);
  }

  async function tick(): Promise<void> {
    const now = clock.now();
    const s = ctx.settings.get();
    const tz = s.timezone, today = localDate(tz, now), hhmm = localHHMM(tz, now);
    try { ctx.approvals.sweepExpired(now.getTime()); } catch (e) { warn('approval sweep failed')(e); }
    if (lastDate !== today) { lastDate = today; try { regenerateClaudeMd(ctx, now); } catch (e) { warn('CLAUDE.md refresh failed')(e); } }
    const quiet = inQuietHours(s.quiet_hours, tz, now);
    if (wasQuiet && !quiet) flushQuietSummary(ctx);
    wasQuiet = quiet;

    const started: Promise<unknown>[] = [];
    const level = PROACTIVITY[s.proactivity];
    for (const g of dueGoals(ctx.db, now.toISOString(), 50)) {
      if (g.kind === 'followup') { started.push(deliverFollowup(ctx, g, now)); continue; }
      if (s.proactivity === 'off' || isRunning(g.id) || runsInFlight() >= MAX_CONCURRENT_RUNS) continue;
      const clamped = clampNext(g.next_run_at, g.last_run_at, s.proactivity);
      if (clamped && clamped > now.toISOString()) {
        ctx.db.query('UPDATE goals SET next_run_at = ?, updated_at = ? WHERE id = ?').run(clamped, now.toISOString(), g.id);
        continue;
      }
      started.push(runGoal(ctx, g, { trigger: 'schedule', now: () => clock.now() }));
    }

    const due = (slot: string, at: string): boolean => {
      if (hhmm < at || fired.get(slot) === today) return false;
      fired.set(slot, today);
      return true;
    };
    const ideasDay = level.ideas !== 'weekly' || localParts(tz, now).weekday === 1;
    if (level.ideas !== 'none' && ideasDay && due('ideas', s.ideas_time) && s.onboarding_done) started.push(startIdeas(ctx, 'schedule', now).catch(warn('ideas run failed')));
    if (level.ideas === 'twice' && due('ideas2', SECOND_IDEAS_AT) && s.onboarding_done) started.push(startIdeas(ctx, 'schedule', now).catch(warn('ideas run failed')));
    if (due('reflection', s.reflection_time)) started.push(runReflection(ctx, now).catch(warn('reflection failed')));
    started.push(beats.tick(now).catch(warn('awareness beats failed'))); // SPEC §4.25 daily beats and nudges
    if (due('housekeeping', HOUSEKEEPING_AT)) { try { housekeeping(ctx, now); } catch (e) { warn('housekeeping failed')(e); } }
    if (process.env.NODE_ENV !== 'test' && due('update', HOUSEKEEPING_AT)) void checkForUpdate(ctx).catch(() => { /* offline: tomorrow */ });
    await Promise.allSettled(started);
  }

  return {
    tick,
    seed,
    start() {
      seed(clock.now());
      const safeTick = (): void => void tick().catch(warn('tick failed'));
      const first = setTimeout(safeTick, FIRST_TICK_DELAY_MS);
      const timer = setInterval(safeTick, TICK_MS);
      return () => { clearTimeout(first); clearInterval(timer); };
    },
  };
}

// ───────────────────────────── DATA §9 retention and housekeeping ─────────────────────────────
const DAY = 24 * 60 * 60 * 1000;
function pruneOld(dir: string, maxAgeMs: number, now: Date): void {
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    try { if (statSync(p).mtimeMs < now.getTime() - maxAgeMs) rmSync(p, { recursive: true, force: true }); } catch { /* raced */ }
  }
}
export function housekeeping(ctx: Ctx, now = new Date()): void {
  const db = ctx.db;
  const ago = (days: number): string => new Date(now.getTime() - days * DAY).toISOString();
  const iso = now.toISOString();
  db.query('DELETE FROM audit WHERE ts < ?').run(ago(90));
  db.query('DELETE FROM awareness_spans WHERE ended_at < ?').run(ago(ctx.settings.get().awareness.retention_days)); // owner-set retention (default 30 days)
  for (const [t, col] of [['focus_sessions', 'started_at'], ['nudges', 'created_at'], ['usage_runs', 'at']] as const) db.query(`DELETE FROM ${t} WHERE ${col} < ?`).run(ago(90));
  db.query('DELETE FROM intentions WHERE date < ?').run(ago(90).slice(0, 10));
  db.query('DELETE FROM awareness_marks WHERE at < ?').run(ago(90));
  db.query('DELETE FROM open_loops WHERE resolved_at IS NOT NULL AND resolved_at < ?').run(ago(90));
  db.query('DELETE FROM wa_inbound WHERE received_at < ?').run(ago(14)); // DATA §9: inbound WhatsApp records are trigger context, not an archive
  db.query('DELETE FROM goal_runs WHERE id IN (SELECT r.id FROM goal_runs r WHERE (SELECT COUNT(*) FROM goal_runs x WHERE x.goal_id = r.goal_id AND x.started_at > r.started_at) >= 200)').run();
  for (const r of db.query<IdeaRow, [string]>("SELECT * FROM ideas WHERE status = 'new' AND expires_at < ?").all(iso)) {
    db.query("UPDATE ideas SET status = 'expired' WHERE id = ?").run(r.id);
    ctx.bus.emit('idea.updated', ideaToWire({ ...r, status: 'expired' }));
  }
  for (const r of db.query<IdeaRow, [string]>("SELECT * FROM ideas WHERE status = 'dismissed' AND dismiss_reason = 'later' AND resurfaced = 0 AND resurface_at IS NOT NULL AND resurface_at < ?").all(iso)) {
    try {
      db.query("UPDATE ideas SET status = 'new', resurfaced = 1, resurface_at = NULL, expires_at = ? WHERE id = ?").run(new Date(now.getTime() + 14 * DAY).toISOString(), r.id);
      ctx.bus.emit('idea.updated', ideaToWire(db.query<IdeaRow, [string]>('SELECT * FROM ideas WHERE id = ?').get(r.id)!));
    } catch { /* a newer `new` idea with the same title exists (ideas_dedupe) — stays dismissed */ }
  }
  db.query("DELETE FROM ideas WHERE status IN ('expired', 'dismissed') AND COALESCE(acted_at, created_at) < ?").run(ago(60));
  db.query('DELETE FROM ideas_batches WHERE id IN (SELECT id FROM ideas_batches ORDER BY started_at DESC LIMIT -1 OFFSET 100)').run();
  db.query("DELETE FROM approvals WHERE status <> 'pending' AND created_at < ? AND id NOT IN (SELECT approval_id FROM rules WHERE approval_id IS NOT NULL)").run(ago(180));
  for (const r of db.query<{ id: string }, [string]>("SELECT id FROM inputs WHERE status = 'pending' AND created_at < ?").all(ago(7))) ctx.approvals.cancelInput(r.id, null);
  db.query("DELETE FROM inputs WHERE status <> 'pending' AND created_at < ?").run(ago(180));
  db.query("DELETE FROM rules WHERE scope IN ('task', 'hour') AND expires_at IS NOT NULL AND expires_at < ?").run(ago(7));
  pruneMemoryFolders(now);
  const artifacts = wsPath('artifacts');
  if (existsSync(artifacts)) {
    for (const id of readdirSync(artifacts)) {
      const hist = join(artifacts, id, '.history');
      if (existsSync(hist)) pruneHistory(hist, () => true, 10);
    }
  }
  pruneOld(wsPath('browser-out'), 14 * DAY, now);
  pruneOld(wsPath('artifacts', 'downloads'), 30 * DAY, now);
  const attachments = wsPath('attachments');
  if (existsSync(attachments)) {
    for (const id of readdirSync(attachments)) {
      if (!db.query<{ c: number }, [string]>('SELECT COUNT(*) c FROM messages WHERE id = ?').get(id)?.c) rmSync(join(attachments, id), { recursive: true, force: true });
    }
  }
  if (localParts(ctx.settings.get().timezone, now).weekday === 0) {
    try { db.exec("PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO messages_fts(messages_fts) VALUES('optimize');"); } catch (e) { warn('weekly sqlite maintenance failed')(e); }
  }
  // ponytail: logs/ rotation is left to launchd's redirect target (rotating a file another process holds open loses lines); add logrotate-style copy-truncate if maeve.log ever matters
}
