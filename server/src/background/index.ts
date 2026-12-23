// background/index.ts — startBackground(ctx): the 60-s scheduler (goals, follow-ups, ideas, reflection, housekeeping, expiry sweeps),
// the bus wiring (background approval decisions → resume/deny, settings/channel/memory changes → CLAUDE.md blocks, onboarding
// done → first "Getting started" ideas batch), the boot `Today:` refresh and the Bonjour advertisement. Returns the stop function.
// The HTTP/tools layers import the goal, ideas and memory operations from ./goals.ts, ./ideas.ts and ./reflection.ts directly.
import type { Background, Ctx } from '../ctx.ts';
import { getGoal } from '../db.ts';
import { apiError } from '../errors.ts';
import { startBonjour } from '../pairing.ts';
import type { Approval, MemoryFile, Settings } from '../protocol.ts';
import { archiveGoal, createGoal, isRunning, onApprovalResolved, patchGoal, runsInFlight, startRun, stopRun } from './goals.ts';
import { beginIdeas, ideasRunning, startIdeas } from './ideas.ts';
import { beginMemoryImport, regenerateClaudeMd } from './reflection.ts';
import { createScheduler } from './scheduler.ts';
import { createTriggers } from './triggers.ts';
import type { Triggers } from './triggers.ts';
import type { Clock } from './scheduler.ts';

export { archiveGoal, createGoal, nextRunAt, onApprovalResolved, patchGoal, runNow, runsInFlight, scheduleFollowup, stopRun } from './goals.ts';
export { beginIdeas, ideasRunning, startIdeas } from './ideas.ts';
export { beginMemoryImport, memoryFileInfo, regenerateClaudeMd, runReflection } from './reflection.ts';
export { createScheduler, housekeeping } from './scheduler.ts';
export { createTriggers } from './triggers.ts';
export { notify } from './notifications.ts';

const warn = (what: string, e: unknown): void => console.warn(`[background] ${what}:`, e instanceof Error ? e.message : e);

/** The `Background` contract over the module functions. */
export function createBackgroundApi(ctx: Ctx, clock: Clock, triggers: Triggers = createTriggers(ctx)): Background {
  return {
    whatsappInbound: (rec) => triggers.onInbound(rec),
    createGoal: async (body, opts) => createGoal(ctx, { ...body, ...opts }, clock.now()),
    patchGoal: (id, body) => patchGoal(ctx, id, body, clock.now()),
    archiveGoal: (id) => archiveGoal(ctx, id),
    async runGoal(id, trigger) {
      const g = getGoal(ctx.db, id);
      if (!g) throw apiError('not_found', 'No such goal');
      if (g.kind !== 'goal') throw apiError('invalid_request', 'Follow-ups are delivered at their time, not run');
      if (isRunning(id)) throw apiError('busy', 'This goal is already running');
      return startRun(ctx, g, { trigger, now: () => clock.now() }).run;
    },
    stopRun: async (goalId, runId) => stopRun(ctx, goalId, runId, clock.now()),
    generateIdeas: async (trigger) => beginIdeas(ctx, trigger, clock.now()).batch.id,
    importMemory: async (text, filename) => beginMemoryImport(ctx, { text, name: filename }, clock.now()).batch.id,
    status() {
      const db = ctx.db;
      const sched = db.query<{ n: number; next: string | null }, []>("SELECT COUNT(*) n, MIN(next_run_at) next FROM goals WHERE kind = 'goal' AND status = 'active'").get()!;
      const last = db.query<{ id: string; started_at: string }, []>("SELECT id, started_at FROM ideas_batches WHERE trigger <> 'import' ORDER BY started_at DESC LIMIT 1").get() ?? null;
      return {
        scheduler: { goals_active: sched.n, next_goal_run_at: sched.next, runs_in_flight: runsInFlight() },
        ideas: { running: ideasRunning() !== null, last_batch_at: last?.started_at ?? null, last_batch_id: last?.id ?? null },
      };
    },
  };
}

export function startBackground(ctx: Ctx, opts: { clock?: Clock; bonjour?: boolean } = {}): () => void {
  ctx.background = createBackgroundApi(ctx, opts.clock ?? { now: () => new Date() });
  try { regenerateClaudeMd(ctx); } catch (e) { warn('CLAUDE.md regeneration failed', e); }
  const scheduler = createScheduler(ctx, opts.clock);
  const stopTick = scheduler.start();
  let onboardingDone = ctx.settings.get().onboarding_done;
  const unsubscribe = ctx.bus.subscribe((frame) => {
    try {
      switch (frame.type) {
        case 'approval.resolved': onApprovalResolved(ctx, frame.data as Approval); break;
        case 'settings.updated': {
          regenerateClaudeMd(ctx);
          const done = (frame.data as Settings).onboarding_done;
          if (done && !onboardingDone) startIdeas(ctx, 'onboarding').catch((e) => warn('first ideas run failed', e)); // SPEC §13 step 8
          onboardingDone = done;
          break;
        }
        case 'channel.updated': regenerateClaudeMd(ctx); break;
        case 'memory.updated': if ((frame.data as MemoryFile).name !== 'CLAUDE') regenerateClaudeMd(ctx); break; // index rows after remember / owner saves
      }
    } catch (e) {
      warn(`${frame.type} handler failed`, e);
    }
  });
  const stopBonjour = opts.bonjour === false ? () => {} : startBonjour(ctx);
  return () => {
    stopTick();
    unsubscribe();
    stopBonjour();
  };
}
