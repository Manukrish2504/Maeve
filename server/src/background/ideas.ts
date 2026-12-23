// background/ideas.ts — SPEC §4.11 + §8.3: one ideas batch per run (`ideas_batches`, id `b-<local date>-<n>`), the §8.3 prompt
// (goal summaries, recent owner themes, "## What to look for" owner prompts, dismissed titles, first-day "Getting started"
// instruction of §13), `INSERT OR IGNORE` rows with `idea.created`, `ideas.batch` running → completed|failed|skipped, and the
// capped "New ideas" notification for scheduled batches. "Generate ideas now" / "Suggest more" = `beginIdeas(ctx, 'manual')`.
import { existsSync, readFileSync } from 'node:fs';
import { IDEAS_JSON_SCHEMA, IdeasOutput } from '../contracts.ts';
import { wsPath } from '../config.ts';
import type { BackgroundRunResult, Ctx } from '../ctx.ts';
import { getGoal, ideaToWire, ideasBatchToWire, insertIdeaOrIgnore, insertThread, uuid } from '../db.ts';
import type { Db, IdeaRow, IdeasBatchRow } from '../db.ts';
import { apiError } from '../errors.ts';
import type { IdeasBatch, ThreadKind } from '../protocol.ts';
import { backgroundMcp } from './goals.ts';
import { localDate, localDayLabel, notify } from './notifications.ts';

export const IDEAS_MAX_TURNS = 15;
// SPEC is silent on the ideas budget; live runs were estimated at $3.40–$4.94 for 5–8 turns (and $1/$3 caps failed runs), so the cap sits
// above IDEAS_MAX_TURNS × ~$0.6 and maxTurns is the binding limit (the estimate is not a bill on Max).
export const IDEAS_MAX_BUDGET_USD = 10;
export const IDEA_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const GETTING_STARTED =
  'This is the owner\'s first day. Make the first 5 ideas category "getting_started": short tasks that show what you can do (inbox triage, calendar look-ahead, a shopping comparison, a small artifact, setting one goal — include "Set your first goal" with proposes_goal filled from what you know).';

let runningBatch: string | null = null;
export const ideasRunning = (): string | null => runningBatch;

/** The one hidden thread per background kind (SPEC §4.1) — found or created. */
export function hiddenThread(db: Db, kind: ThreadKind, title: string): string {
  return db.query<{ id: string }, [string]>('SELECT id FROM threads WHERE kind = ? AND hidden = 1 ORDER BY created_at LIMIT 1').get(kind)?.id
    ?? insertThread(db, { title, kind, hidden: true, title_auto: false }).id;
}
const getBatch = (db: Db, id: string): IdeasBatchRow | null => db.query<IdeasBatchRow, [string]>('SELECT * FROM ideas_batches WHERE id = ?').get(id) ?? null;
export const getIdea = (db: Db, id: string): IdeaRow | null => db.query<IdeaRow, [string]>('SELECT * FROM ideas WHERE id = ?').get(id) ?? null;
function emitBatch(ctx: Ctx, id: string): IdeasBatch {
  const w = ideasBatchToWire(getBatch(ctx.db, id)!);
  ctx.bus.emit('ideas.batch', w);
  return w;
}
/** PROTOCOL §1: `b-<YYYY-MM-DD>-<n>` (local date). */
export function newBatchId(db: Db, date: string): string {
  const n = db.query<{ c: number }, [string]>("SELECT COUNT(*) c FROM ideas_batches WHERE id LIKE ? || '-%'").get(`b-${date}`)?.c ?? 0;
  return `b-${date}-${n + 1}`;
}
/** Owner-authored idea prompts: the lines under `## What to look for` in memory/preferences.md (SPEC §4.11). */
export function whatToLookFor(): string[] {
  const file = wsPath('memory', 'preferences.md');
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').split('\n');
  const start = lines.findIndex((l) => /^##\s+What to look for\s*$/i.test(l));
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^##\s/.test(l)) break;
    const t = l.replace(/^[-*]\s*/, '').trim();
    if (t && !t.startsWith('(')) out.push(t);
  }
  return out;
}
const list = (items: string[], empty = 'none'): string => (items.length ? items.join('; ') : empty);

export const openIdeas = (db: Db): IdeaRow[] => db.query<IdeaRow, []>("SELECT * FROM ideas WHERE status = 'new' ORDER BY created_at DESC").all();

/** SPEC §8.3 prompt. `open` = the ideas still on the owner's list; the run numbers them so the answer can retire the stale and repeated ones. */
export function ideasPrompt(ctx: Ctx, now: Date, firstRun: boolean, open: IdeaRow[] = openIdeas(ctx.db)): string {
  const db = ctx.db;
  const tz = ctx.settings.get().timezone;
  const goals = db.query<{ title: string; status: string }, []>("SELECT title, status FROM goals WHERE kind = 'goal' AND status IN ('active', 'paused', 'needs_you') ORDER BY updated_at DESC LIMIT 20").all().map((g) => `${g.title} (${g.status})`);
  const themes = db.query<{ text: string }, []>("SELECT text FROM messages WHERE thread_id = 'main' AND role = 'owner' AND text <> '' ORDER BY created_at DESC LIMIT 20").all().map((m) => m.text.split('\n')[0]!.trim().slice(0, 120));
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const since = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000).toISOString();
  // ponytail: the last 60 days of feedback, 40 titles per kind, straight into the prompt; summarise into memory/preferences.md if this outgrows it
  const acted = (where: string): string[] => db.query<{ title: string }, [string]>(`SELECT title FROM ideas WHERE ${where} AND COALESCE(acted_at, created_at) > ? ORDER BY COALESCE(acted_at, created_at) DESC LIMIT 40`).all(since).map((r) => r.title);
  const notUseful = acted("status = 'dismissed' AND (dismiss_reason = 'not_useful' OR dismiss_reason IS NULL)");
  const alreadyDone = acted("status = 'dismissed' AND dismiss_reason = 'already_done'");
  const later = db.query<{ title: string }, [string]>("SELECT title FROM ideas WHERE status = 'dismissed' AND dismiss_reason = 'later' AND COALESCE(acted_at, created_at) > ? LIMIT 40").all(weekAgo).map((r) => r.title);
  const taken = acted("status = 'done'");
  const openList = open.map((i, n) => `[${n + 1}] ${i.title} (${i.created_at.slice(0, 10)})`);
  return `Think about what you could do for your owner this week. Use their memory files, their goals (${list(goals)}), recent conversation themes (${list(themes)}), what they asked you to look for (${list(whatToLookFor())}), and the date (${localDayLabel(tz, now)}).

Learn from how they answered earlier ideas:
- They took these up, so more like them is welcome, but never the same thing again: ${list(taken)}.
- They marked these "not useful". Do not suggest them again, and steer away from that kind of idea: ${list(notUseful)}.
- They marked these "already done": they handle this themselves or it is finished. Do not suggest it or a variation of it: ${list(alreadyDone)}.
- They said "later" to these in the last 7 days. Leave them alone for now: ${list(later)}.

These ideas are still open on their list: ${list(openList)}.
In "retire", give the numbers of open ideas that should come off the list: the thing is already done or handled (check memory and goals), its date or event has passed, or it says the same thing as another open idea (keep only the best-worded one of each group and retire the rest). Be strict about repeats: two ideas about the same task are repeats even when the wording differs.

Then propose up to 8 new ideas that are concrete, actionable by you, and worth their attention. Never propose something an open idea you are keeping already covers, or anything already in goals. Fewer good ideas beat eight; an empty list is fine. When an idea is really an ongoing goal, fill proposes_goal with a title, 2–5 steps and a schedule.${firstRun ? ` ${GETTING_STARTED}` : ''}`;
}

/** `POST /api/ideas/generate` (202 `{ batch_id }`) and the scheduler: `409 busy` while a batch runs; `done` settles with the final batch. */
export function beginIdeas(ctx: Ctx, trigger: IdeasBatch['trigger'], now = new Date()): { batch: IdeasBatch; done: Promise<IdeasBatch> } {
  if (runningBatch) throw apiError('busy', 'An ideas run is already in progress', { batch_id: runningBatch });
  const id = newBatchId(ctx.db, localDate(ctx.settings.get().timezone, now));
  ctx.db.query('INSERT INTO ideas_batches (id, status, trigger, started_at) VALUES (?, ?, ?, ?)').run(id, 'running', trigger, now.toISOString());
  runningBatch = id;
  const batch = emitBatch(ctx, id);
  const done = run(ctx, id, trigger, now)
    .catch((e): IdeasBatch => finishBatch(ctx, id, { status: 'failed', error: { code: 'server_error', message: e instanceof Error ? e.message : String(e) } }, now))
    .finally(() => { if (runningBatch === id) runningBatch = null; });
  return { batch, done };
}
export const startIdeas = (ctx: Ctx, trigger: IdeasBatch['trigger'], now = new Date()): Promise<IdeasBatch> => beginIdeas(ctx, trigger, now).done;

function finishBatch(ctx: Ctx, id: string, r: { status: 'completed' | 'failed' | 'skipped'; count?: number; skipped_duplicates?: number; error?: { code: string; message: string } }, now: Date): IdeasBatch {
  ctx.db.query('UPDATE ideas_batches SET status = ?, count = ?, skipped_duplicates = ?, error = ?, finished_at = ? WHERE id = ?')
    .run(r.status, r.count ?? 0, r.skipped_duplicates ?? 0, r.error ? JSON.stringify(r.error) : null, new Date(Math.max(now.getTime(), Date.now())).toISOString(), id);
  return emitBatch(ctx, id);
}

async function run(ctx: Ctx, batchId: string, trigger: IdeasBatch['trigger'], now: Date): Promise<IdeasBatch> {
  const db = ctx.db;
  const s = ctx.settings.get();
  if (trigger === 'schedule' && !s.onboarding_done) return finishBatch(ctx, batchId, { status: 'skipped' }, now);
  const threadId = hiddenThread(db, 'ideas', 'Ideas');
  const firstRun = (db.query<{ c: number }, []>('SELECT COUNT(*) c FROM ideas').get()?.c ?? 0) === 0;
  const open = openIdeas(db);
  let result: BackgroundRunResult;
  try {
    result = await ctx.sessions.runBackground({
      kind: 'ideas', threadId, prompt: ideasPrompt(ctx, now, firstRun, open), schema: IDEAS_JSON_SCHEMA, resume: null, persistSession: false,
      maxTurns: IDEAS_MAX_TURNS, maxBudgetUsd: IDEAS_MAX_BUDGET_USD, title: 'Ideas', tools: ['Read', 'Glob', 'Grep'], mcpServers: backgroundMcp(ctx, threadId, ['maeve'], ['goal_list', 'list_memory']),
    });
  } catch (e) {
    result = { status: 'failed', output: null, sessionId: null, numTurns: null, costUsd: null, error: e instanceof Error ? e.message : String(e) };
  }
  const parsed = result.status === 'completed' ? IdeasOutput.safeParse(result.output) : null;
  if (!parsed?.success) {
    const message = result.error ?? (parsed ? `invalid structured output: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}` : `run ${result.status}`);
    return finishBatch(ctx, batchId, { status: 'failed', error: { code: result.status === 'deferred' ? 'deferred' : 'run_failed', message } }, now);
  }
  // Retire first, so a fresh idea may reuse the title of one that just came off the list.
  for (const n of new Set(parsed.data.retire ?? [])) {
    const r = open[n - 1];
    if (!r) continue;
    db.query("UPDATE ideas SET status = 'expired' WHERE id = ? AND status = 'new'").run(r.id);
    ctx.bus.emit('idea.updated', ideaToWire(getIdea(db, r.id)!));
  }
  const created = now.toISOString();
  const expires = new Date(now.getTime() + IDEA_TTL_MS).toISOString();
  let count = 0, skipped = 0;
  for (const idea of parsed.data.ideas) {
    const id = `i-${uuid()}`;
    const inserted = insertIdeaOrIgnore(db, {
      id, title: idea.title, why_now: idea.why_now, prompt: idea.prompt, category: idea.category, urgency: idea.urgency,
      related_goal_id: idea.related_goal_id && getGoal(db, idea.related_goal_id) ? idea.related_goal_id : null,
      proposes_goal: idea.proposes_goal ? JSON.stringify(idea.proposes_goal) : null, batch_id: batchId, created_at: created, expires_at: expires,
    });
    if (inserted) { count++; ctx.bus.emit('idea.created', ideaToWire(getIdea(db, id)!)); } else skipped++;
  }
  const batch = finishBatch(ctx, batchId, { status: 'completed', count, skipped_duplicates: skipped }, now);
  if (trigger === 'schedule' && count > 0) notify(ctx, { title: 'New ideas', body: `${count} new idea${count === 1 ? '' : 's'} in Ideas`, source: 'idea' }, now);
  return batch;
}
