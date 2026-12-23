// test/background.test.ts — scheduler, goals, notifications, ideas, reflection and pairing with an injectable clock and a fake
// `sessions.runBackground` (no Claude session is started). MAEVE_HOME is a temp workspace, set before the modules load. `config.ts`
// binds MAEVE_HOME once per process, so when another test file loaded it first (whole-suite `bun test`) this file re-runs itself in a
// child process instead of touching the real ~/Maeve (the same isolation test/helpers.ts uses for the server).
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = process.env.MAEVE_BG_TEST_HOME ?? mkdtempSync(join(process.env.MAEVE_TEST_TMP ?? tmpdir(), 'maeve-bg-'));
process.env.MAEVE_HOME = home;
const { MAEVE_HOME, defaultConfig, ensureWorkspace } = await import('../src/config.ts');
const isolated = MAEVE_HOME === home;
const suite = isolated ? describe : describe.skip;
if (!isolated) {
  test('background suite runs isolated in a child process (MAEVE_HOME was already bound by another test file)', async () => {
    const proc = Bun.spawn(['bun', 'test', import.meta.path], { env: { ...process.env, MAEVE_HOME: home, MAEVE_BG_TEST_HOME: home }, stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) console.error(out, err);
    expect(code).toBe(0);
    expect(err).toMatch(/ 0 fail/);
  }, 120_000);
}
const { EventBus } = await import('../src/bus.ts');
const { buildCtx } = await import('../src/ctx.ts');
const { getGoal, insertCardMessage, openDb, patchSettings } = await import('../src/db.ts');
const goals = await import('../src/background/goals.ts');
const { createScheduler, housekeeping } = await import('../src/background/scheduler.ts');
const { beginIdeas } = await import('../src/background/ideas.ts');
const { runReflection, regenerateClaudeMd } = await import('../src/background/reflection.ts');
const { capReached, flushQuietSummary, localToUtc, notify } = await import('../src/background/notifications.ts');
const { createPairing } = await import('../src/pairing.ts');
type Ctx = import('../src/ctx.ts').Ctx;
type RunParams = import('../src/ctx.ts').BackgroundRunParams;
type RunResult = import('../src/ctx.ts').BackgroundRunResult;
type Envelope = import('../src/protocol.ts').Envelope;

afterAll(() => rmSync(home, { recursive: true, force: true }));

const T0 = new Date('2026-10-25T12:00:00.000Z'); // Sunday
const ok = (over: Partial<Record<string, unknown>> = {}): RunResult => ({
  status: 'completed', sessionId: 'sess-1', numTurns: 3, costUsd: 0.1, error: null,
  output: { progress: 'Checked.', surface: false, message: '', next_run_minutes: null, steps: [{ title: 'Step 1', done: true }], status: 'active', ...over },
});
function makeCtx(run?: (p: RunParams) => Promise<RunResult>) {
  const config = defaultConfig({ port: 0, artifactPort: 0 });
  ensureWorkspace(config);
  const db = openDb(':memory:');
  const bus = new EventBus();
  const ctx: Ctx = buildCtx(config, db, bus);
  patchSettings(db, { timezone: 'UTC', quiet_hours: null, reflection_time: '23:59', ideas_time: '23:59' }); // daily slots stay out of the goal tests
  const calls: RunParams[] = [];
  const frames: Envelope[] = [];
  bus.subscribe((f) => frames.push(f));
  ctx.sessions.runBackground = async (p) => { calls.push(p); return run ? run(p) : ok(); };
  const sent: { threadId: string; text: string; via?: string }[] = [];
  ctx.sessions.send = async (threadId, p) => { sent.push({ threadId, text: p.text, via: p.via }); return { message_id: 'm-1' }; };
  ctx.sessions.gateCtx = () => { throw new Error('not wired'); };
  const clock = { t: T0.getTime(), now: () => new Date(clock.t) };
  const sched = createScheduler(ctx, clock);
  sched.seed(clock.now());
  return { ctx, db, bus, calls, frames, sent, clock, sched };
}
/** Fake runs that stay pending until released, in start order. */
function pendingRuns() {
  const waiting: ((r: RunResult) => void)[] = [];
  return { run: () => new Promise<RunResult>((r) => { waiting.push(r); }), release: (r: RunResult) => waiting.shift()?.(r), get pending() { return waiting.length; } };
}
const of = (frames: Envelope[], type: string) => frames.filter((f) => f.type === type);

suite('schedule → next_run_at (SPEC §8.1)', () => {
  test('interval, daily, weekly, cron, manual in UTC and in a DST zone', () => {
    expect(goals.nextRunAt({ type: 'interval', minutes: 30 }, T0, 'UTC')).toBe('2026-10-25T12:30:00.000Z');
    expect(goals.nextRunAt({ type: 'daily', at: '08:00' }, T0, 'UTC')).toBe('2026-10-26T08:00:00.000Z');
    expect(goals.nextRunAt({ type: 'daily', at: '13:00' }, T0, 'UTC')).toBe('2026-10-25T13:00:00.000Z');
    expect(goals.nextRunAt({ type: 'weekly', days: [1], at: '07:30' }, T0, 'UTC')).toBe('2026-10-26T07:30:00.000Z');
    expect(goals.nextRunAt({ type: 'weekly', days: [0], at: '09:00' }, T0, 'UTC')).toBe('2026-11-01T09:00:00.000Z');
    expect(goals.nextRunAt({ type: 'cron', expr: '0 8 * * 1-5' }, T0, 'UTC')).toBe('2026-10-26T08:00:00.000Z');
    expect(goals.nextRunAt({ type: 'cron', expr: '*/15 9 * * *' }, new Date('2026-10-25T09:20:00.000Z'), 'UTC')).toBe('2026-10-25T09:30:00.000Z');
    expect(goals.nextRunAt({ type: 'cron', expr: 'nope' }, T0, 'UTC')).toBeNull();
    expect(goals.nextRunAt({ type: 'manual' }, T0, 'UTC')).toBeNull();
    // 07:00 CDT → 08:00 CDT the same day; across the Nov 1 DST change 08:00 CST is 14:00Z
    expect(goals.nextRunAt({ type: 'daily', at: '08:00' }, T0, 'America/Chicago')).toBe('2026-10-25T13:00:00.000Z');
    expect(localToUtc('America/Chicago', 2026, 11, 2, 8, 0).toISOString()).toBe('2026-11-02T14:00:00.000Z');
  });
  test('clampNext enforces the level minimum interval after the last run', () => {
    const last = '2026-10-25T11:00:00.000Z';
    expect(goals.clampNext('2026-10-25T11:10:00.000Z', last, 'normal')).toBe('2026-10-25T11:30:00.000Z');
    expect(goals.clampNext('2026-10-25T18:00:00.000Z', last, 'low')).toBe('2026-10-25T18:00:00.000Z');
    expect(goals.clampNext('2026-10-25T11:10:00.000Z', null, 'high')).toBe('2026-10-25T11:10:00.000Z');
    expect(goals.clampNext(null, last, 'normal')).toBeNull();
  });
});

suite('scheduler tick (SPEC §4.10, §7)', () => {
  test('selects due active goals only, caps at 2 concurrent runs and never overlaps runs of one goal', async () => {
    const runs = pendingRuns();
    const { ctx, db, calls, sched, clock } = makeCtx(runs.run);
    const due = (title: string, minutesAgo: number) => goals.createGoal(ctx, { title, steps: ['s'], schedule: { type: 'interval', minutes: 60 }, first_run: 'now' }, new Date(T0.getTime() - minutesAgo * 60_000));
    const a = due('A', 5);
    due('B', 3);
    due('C', 1);
    const future = goals.createGoal(ctx, { title: 'Future', steps: ['s'], schedule: { type: 'daily', at: '20:00' } }, T0);
    const paused = due('Paused', 10);
    goals.patchGoal(ctx, paused.id, { status: 'paused' }, T0);
    expect(future.next_run_at).toBe('2026-10-25T20:00:00.000Z');

    const tick1 = sched.tick();
    await Bun.sleep(5);
    expect(calls.map((c) => c.title)).toEqual(['Goal: A', 'Goal: B']);
    expect(goals.runsInFlight()).toBe(2);
    expect(getGoal(db, a.id)!.running_run_id).toMatch(/^gr-/);
    // a second tick while both are still running starts nothing (overlap guard + concurrency)
    const tick2 = sched.tick();
    await Bun.sleep(5);
    expect(calls.length).toBe(2);
    expect(() => goals.runNow(ctx, a.id)).toThrow(/already running/);

    runs.release(ok());
    await Bun.sleep(5);
    runs.release(ok());
    await Promise.all([tick1, tick2]);
    expect(goals.runsInFlight()).toBe(0);
    const g = getGoal(db, a.id)!;
    expect(g.running_run_id).toBeNull();
    expect(g.run_count).toBe(1);
    expect(g.progress).toBe('Checked.');
    expect(JSON.parse(g.steps)).toEqual([{ title: 'Step 1', done: true, note: null }]);
    expect(g.next_run_at).toBe('2026-10-25T13:00:00.000Z'); // interval 60 from the finish time
    expect(calls[0]!.resume).toBeNull();
    expect(calls[0]!.schema).toMatchObject({ type: 'object', additionalProperties: false });
    expect(db.query<{ status: string }, [string]>('SELECT status FROM goal_runs WHERE goal_id = ?').get(a.id)!.status).toBe('completed');
    expect(db.query<{ session_id: string }, [string]>('SELECT session_id FROM sessions WHERE thread_id = ?').get(g.thread_id!)!.session_id).toBe('sess-1');

    // C is still due; the next tick picks it up
    clock.t += 60_000;
    const tick3 = sched.tick();
    await Bun.sleep(5);
    runs.release(ok());
    await tick3;
    expect(runs.pending).toBe(0);
    expect(calls.map((c) => c.title)).toEqual(['Goal: A', 'Goal: B', 'Goal: C']);
    expect(calls[2]!.prompt).toContain('Work on the goal "C"');
    expect(calls[2]!.prompt).toContain('Proactivity level: normal. Only when meaningfully new or it needs the owner.');
  });

  test('proactivity clamp: at low a goal that ran 1 h ago is pushed to last_run_at + 6 h; off never runs scheduled goals', async () => {
    const { ctx, db, calls, sched } = makeCtx();
    patchSettings(db, { proactivity: 'low' });
    const g = goals.createGoal(ctx, { title: 'Clamped', steps: ['s'], schedule: { type: 'interval', minutes: 30 }, first_run: 'now' }, T0);
    db.query('UPDATE goals SET last_run_at = ? WHERE id = ?').run('2026-10-25T11:00:00.000Z', g.id);
    await sched.tick();
    expect(calls.length).toBe(0);
    expect(getGoal(db, g.id)!.next_run_at).toBe('2026-10-25T17:00:00.000Z');
    patchSettings(db, { proactivity: 'off' });
    db.query('UPDATE goals SET last_run_at = NULL, next_run_at = ? WHERE id = ?').run(T0.toISOString(), g.id);
    await sched.tick();
    expect(calls.length).toBe(0);
    // Run now ignores `off`
    goals.runNow(ctx, g.id, T0);
    await Bun.sleep(10);
    expect(calls.length).toBe(1);
  });

  test('next_run_minutes overrides the schedule once (clamped) and done/blocked map to goal statuses', async () => {
    const { ctx, db, sched } = makeCtx(async (p) => (p.title === 'Goal: Soon' ? ok({ next_run_minutes: 5 }) : p.title === 'Goal: Finish' ? ok({ status: 'done', message: 'All set' }) : ok({ status: 'blocked', surface: true, message: 'Which card?' })));
    const soon = goals.createGoal(ctx, { title: 'Soon', steps: ['s'], schedule: { type: 'daily', at: '20:00' }, first_run: 'now' }, T0);
    const finish = goals.createGoal(ctx, { title: 'Finish', steps: ['s'], schedule: { type: 'interval', minutes: 60 }, first_run: 'now' }, T0);
    await sched.tick();
    expect(getGoal(db, soon.id)!.next_run_at).toBe('2026-10-25T12:30:00.000Z'); // 5 min clamped to the 30-min normal floor
    const f = getGoal(db, finish.id)!;
    expect(f.status).toBe('done');
    expect(f.next_run_at).toBeNull();
    const blocked = goals.createGoal(ctx, { title: 'Blocked', steps: ['s'], schedule: { type: 'interval', minutes: 60 }, first_run: 'now' }, T0);
    await sched.tick();
    expect(getGoal(db, blocked.id)!.status).toBe('needs_you');
  });
});

suite('surfacing, caps and quiet hours (SPEC §4.10, §7, §4.13)', () => {
  test('surface:true posts a goal_update card + notification; at the daily cap it is stored on the goal instead; Run now ignores the cap', async () => {
    const { ctx, db, frames, sched, clock } = makeCtx(async () => ok({ surface: true, message: 'Picture day moved' }));
    clock.t = Date.now(); // cards are stamped with the wall clock (db.nowIso); the cap counts since local midnight of the scheduler's "now"
    const T0 = clock.now();
    const g = goals.createGoal(ctx, { title: 'School', steps: ['s'], schedule: { type: 'interval', minutes: 60 }, first_run: 'now' }, T0);
    await sched.tick();
    const cards = of(frames, 'message.created').map((f) => (f.data as { cards: { type: string }[] }).cards[0]?.type);
    expect(cards).toEqual(['goal_update', 'notification']);
    const n = of(frames, 'notification')[0]!.data as { source: string; quiet: boolean; ref: { goal_id?: string } };
    expect(n).toMatchObject({ source: 'goal', quiet: false, ref: { goal_id: g.id } });
    expect(db.query<{ surfaced: number }, [string]>('SELECT surfaced FROM goal_runs WHERE goal_id = ? ORDER BY started_at DESC').get(g.id)!.surfaced).toBe(1);

    // five more proactive notifications today → cap (6 at normal) reached
    for (let i = 0; i < 5; i++) notify(ctx, { title: `n${i}`, body: 'b', source: 'idea' }, T0);
    expect(capReached(ctx, T0)).toBe(true);
    expect(notify(ctx, { title: 'blocked', body: 'b', source: 'goal' }, T0)).toBeNull();
    frames.length = 0;
    db.query('UPDATE goals SET next_run_at = ? WHERE id = ?').run(T0.toISOString(), g.id);
    db.query('UPDATE goals SET last_run_at = NULL WHERE id = ?').run(g.id);
    await sched.tick();
    const after = getGoal(db, g.id)!;
    expect(after.surfaced_blocked_count).toBe(1);
    expect(after.blocked_message).toBe('Picture day moved');
    expect(after.last_surfaced_blocked_at).toBeTruthy();
    expect(of(frames, 'message.created').length).toBe(0);
    expect(of(frames, 'notification').length).toBe(0);
    // PATCH { seen: true } clears the badge; Run now surfaces despite the cap
    expect(goals.patchGoal(ctx, g.id, { seen: true }, T0).surfaced_blocked_count).toBe(0);
    frames.length = 0;
    goals.runNow(ctx, g.id, T0);
    await Bun.sleep(10);
    expect(of(frames, 'message.created').map((f) => (f.data as { cards: { type: string }[] }).cards[0]?.type)).toEqual(['goal_update', 'notification']);
  });

  test('quiet hours deliver silently and one summary fires when they end', async () => {
    const { ctx, db, frames, sched, clock } = makeCtx(async () => ok({ surface: true, message: 'late news' }));
    // Notifications.notify judges quiet hours on the wall clock, so the window is built around the real time and the fake clock follows it
    clock.t = Date.now();
    const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
    patchSettings(db, { quiet_hours: { start: hhmm(clock.t - 60 * 60_000), end: hhmm(clock.t + 60 * 60_000) } });
    sched.seed(clock.now());
    goals.createGoal(ctx, { title: 'Night', steps: ['s'], schedule: { type: 'interval', minutes: 60 }, first_run: 'now' }, clock.now());
    await sched.tick();
    expect((of(frames, 'notification')[0]!.data as { quiet: boolean }).quiet).toBe(true);
    frames.length = 0;
    patchSettings(db, { quiet_hours: null }); // quiet hours end
    clock.t += 60_000;
    await sched.tick();
    const summary = of(frames, 'notification').map((f) => f.data as { title: string; source: string; quiet: boolean });
    expect(summary).toEqual([expect.objectContaining({ title: '1 update while you were away', source: 'system', quiet: false })]);
    expect(flushQuietSummary(ctx)).toBeNull();
  });
});

suite('background approvals (SPEC §4.6, PROTOCOL §10.3, §10.12)', () => {
  const deferred = (): RunResult => ({
    status: 'deferred', output: null, sessionId: 'sess-d', numTurns: 2, costUsd: 0.05, error: null,
    deferred: { tool_use_id: 'toolu_1', name: 'mcp__claude.ai Gmail__send_message', input: { to: ['jane@x.com'], subject: 'Re: invoice', body: 'Paid.' }, approval_id: null },
  });
  test('deferred run → approval card in main + needs_you; allow resumes with "Approved: …"; deny returns the goal to active', async () => {
    let first = true;
    const { ctx, db, bus, calls, frames, sched, clock } = makeCtx(async () => { if (first) { first = false; return deferred(); } return ok(); });
    bus.subscribe((f) => { if (f.type === 'approval.resolved') goals.onApprovalResolved(ctx, f.data as import('../src/protocol.ts').Approval, clock.now()); });
    const g = goals.createGoal(ctx, { title: 'Invoices', steps: ['s'], schedule: { type: 'interval', minutes: 60 }, first_run: 'now' }, T0);
    await sched.tick();
    const row = getGoal(db, g.id)!;
    expect(row.status).toBe('needs_you');
    expect(row.pending_approval_id).toBeTruthy();
    const approval = ctx.approvals.get(row.pending_approval_id!)!;
    expect(approval).toMatchObject({ background: true, goal_id: g.id, card_thread_id: 'main', tool: 'mcp__claude.ai Gmail__send_message', status: 'pending' });
    expect(approval.expires_at).toBeTruthy();
    const run = db.query<{ status: string; approval_id: string }, [string]>('SELECT status, approval_id FROM goal_runs WHERE goal_id = ?').get(g.id)!;
    expect(run).toEqual({ status: 'deferred', approval_id: approval.id });
    expect(of(frames, 'approval.requested').length).toBe(1);

    ctx.approvals.decide(approval.id, { decision: 'allow_once' }, { id: 'mac', name: 'This Mac' });
    await Bun.sleep(10);
    expect(calls.length).toBe(2);
    expect(calls[1]!.prompt).toBe(`Approved: ${approval.summary}`);
    expect(calls[1]!.resume).toBe('sess-d');
    const runs = db.query<{ status: string; trigger: string }, [string]>('SELECT status, trigger FROM goal_runs WHERE goal_id = ? ORDER BY started_at').all(g.id);
    expect(runs).toEqual([{ status: 'deferred', trigger: 'schedule' }, { status: 'completed', trigger: 'resume' }]);
    expect(getGoal(db, g.id)!.status).toBe('active');

    // deny path
    first = true;
    db.query('UPDATE goals SET next_run_at = ?, last_run_at = NULL WHERE id = ?').run(T0.toISOString(), g.id);
    await sched.tick();
    const a2 = ctx.approvals.get(getGoal(db, g.id)!.pending_approval_id!)!;
    ctx.approvals.decide(a2.id, { decision: 'deny', note: 'not now' }, { id: 'mac', name: 'This Mac' });
    const after = getGoal(db, g.id)!;
    expect(after.status).toBe('active');
    expect(after.pending_approval_id).toBeNull();
    expect(after.progress).toContain('Owner declined: not now');
    expect(db.query<{ status: string }, [string]>('SELECT status FROM goal_runs WHERE approval_id = ?').get(a2.id)!.status).toBe('failed');
  });

  test('Stop on a running run → failed "stopped by owner"; Stop on a deferred run cancels its approval', async () => {
    const runs = pendingRuns();
    const { ctx, db, frames, clock } = makeCtx(runs.run);
    const g = goals.createGoal(ctx, { title: 'Stoppable', steps: ['s'], schedule: { type: 'interval', minutes: 60 } }, T0);
    const run = goals.runNow(ctx, g.id, T0);
    expect(run.status).toBe('running');
    goals.stopRun(ctx, g.id, run.id, clock.now());
    runs.release(ok());
    await Bun.sleep(10);
    expect(db.query<{ status: string; error: string }, [string]>('SELECT status, error FROM goal_runs WHERE id = ?').get(run.id)!).toEqual({ status: 'failed', error: 'stopped by owner' });
    expect(getGoal(db, g.id)!.running_run_id).toBeNull();

    const ctx2 = makeCtx(async () => deferred());
    const g2 = goals.createGoal(ctx2.ctx, { title: 'Deferred', steps: ['s'], schedule: { type: 'manual' } }, T0);
    const r2 = goals.runNow(ctx2.ctx, g2.id, T0);
    await Bun.sleep(10);
    const approvalId = getGoal(ctx2.db, g2.id)!.pending_approval_id!;
    goals.stopRun(ctx2.ctx, g2.id, r2.id, T0);
    expect(ctx2.ctx.approvals.get(approvalId)!).toMatchObject({ status: 'cancelled', cancel_reason: 'stop' });
    expect(getGoal(ctx2.db, g2.id)!).toMatchObject({ status: 'active', pending_approval_id: null, running_run_id: null });
    expect(of(frames, 'goal_run.updated').length).toBeGreaterThan(0);
  });
});

suite('follow-ups (SPEC §4.10)', () => {
  test('delivered at next_run_at as a followup notification + system-authored owner message, then done; never a run', async () => {
    const { ctx, db, sent, frames, sched, clock } = makeCtx();
    const f = goals.scheduleFollowup(ctx, { in_minutes: 10, message: 'check the oven' }, T0);
    expect(f).toMatchObject({ kind: 'followup', followup_message: 'check the oven', next_run_at: '2026-10-25T12:10:00.000Z' });
    await sched.tick();
    expect(sent.length).toBe(0);
    clock.t = T0.getTime() + 11 * 60_000;
    await sched.tick();
    expect(sent).toEqual([{ threadId: 'main', text: 'Follow-up you scheduled: check the oven', via: 'followup' }]);
    expect(of(frames, 'notification').map((x) => (x.data as { source: string }).source)).toEqual(['followup']);
    expect(getGoal(db, f.id)!.status).toBe('done');
    expect(db.query<{ c: number }, [string]>('SELECT COUNT(*) c FROM goal_runs WHERE goal_id = ?').get(f.id)!.c).toBe(0);
  });
});

suite('ideas (SPEC §4.11, §8.3)', () => {
  test('batch: running → completed with duplicates counted, idea.created per row, first-run Getting started instruction', async () => {
    const idea = (title: string) => ({ title, why_now: 'because', prompt: 'do it', category: 'money', urgency: 'soon', related_goal_id: 'nope', proposes_goal: null });
    const { ctx, calls, frames, clock } = makeCtx(async () => ({ status: 'completed', sessionId: null, numTurns: 1, costUsd: 0, error: null, output: { ideas: [idea('Cancel the gym'), idea('Cancel the gym!'), idea('Book the dentist')] } }));
    const { batch, done } = beginIdeas(ctx, 'manual', clock.now());
    expect(batch).toMatchObject({ id: 'b-2026-10-25-1', status: 'running', trigger: 'manual' });
    expect(() => beginIdeas(ctx, 'manual', clock.now())).toThrow(/already in progress/);
    const final = await done;
    expect(final).toMatchObject({ status: 'completed', count: 2, skipped_duplicates: 1 });
    expect(calls[0]!.tools).toEqual(['Read', 'Glob', 'Grep']);
    expect(calls[0]!.prompt).toContain("This is the owner's first day");
    const created = of(frames, 'idea.created').map((f) => f.data as { title: string; related_goal_id: string | null; expires_at: string; status: string });
    expect(created.map((i) => i.title)).toEqual(['Cancel the gym', 'Book the dentist']);
    expect(created[0]).toMatchObject({ related_goal_id: null, status: 'new', expires_at: '2026-11-08T12:00:00.000Z' });
    expect(of(frames, 'ideas.batch').map((f) => (f.data as { status: string }).status)).toEqual(['running', 'completed']);
    expect(beginIdeas(ctx, 'manual', clock.now()).batch.id).toBe('b-2026-10-25-2');
  });
  test('a run retires the open ideas it names and the prompt carries the open list and the owner\'s feedback', async () => {
    const { ctx, db, calls, frames, clock } = makeCtx(async () => ({ status: 'completed', sessionId: null, numTurns: 1, costUsd: 0, error: null, output: { ideas: [], retire: [2, 2, 99] } }));
    const row = (id: string, title: string, at: string, status = 'new', reason: string | null = null) =>
      db.query("INSERT INTO ideas (id, title, title_norm, why_now, prompt, category, urgency, status, dismiss_reason, batch_id, created_at, expires_at) VALUES (?, ?, ?, 'w', 'p', 'fun', 'whenever', ?, ?, 'b-1', ?, '2026-11-30T00:00:00.000Z')").run(id, title, title.toLowerCase(), status, reason, at);
    row('i-a', 'Book a haircut', '2026-10-24T00:00:00.000Z');
    row('i-b', 'Book a fade', '2026-10-23T00:00:00.000Z');
    row('i-c', 'Buy socks', '2026-10-22T00:00:00.000Z', 'dismissed', 'not_useful');
    row('i-d', 'Pay rent', '2026-10-22T00:00:00.000Z', 'dismissed', 'already_done');
    await beginIdeas(ctx, 'manual', clock.now()).done;
    expect(calls[0]!.prompt).toContain('[1] Book a haircut (2026-10-24); [2] Book a fade (2026-10-23)');
    expect(calls[0]!.prompt).toMatch(/"not useful".*Buy socks/);
    expect(calls[0]!.prompt).toMatch(/"already done".*Pay rent/);
    expect(db.query<{ id: string; status: string }, []>("SELECT id, status FROM ideas WHERE id IN ('i-a', 'i-b') ORDER BY id").all()).toEqual([{ id: 'i-a', status: 'new' }, { id: 'i-b', status: 'expired' }]);
    expect(of(frames, 'idea.updated').map((f) => (f.data as { id: string }).id)).toEqual(['i-b']);
  });
  test('housekeeping expires old ideas and resurfaces "later" ones', () => {
    const { ctx, db, frames } = makeCtx();
    db.query("INSERT INTO ideas (id, title, title_norm, why_now, prompt, category, urgency, batch_id, created_at, expires_at) VALUES ('i-old', 'Old', 'old', 'w', 'p', 'fun', 'whenever', 'b-1', '2026-10-01T00:00:00.000Z', '2026-10-15T00:00:00.000Z')").run();
    db.query("INSERT INTO ideas (id, title, title_norm, why_now, prompt, category, urgency, status, dismiss_reason, resurface_at, batch_id, created_at, expires_at) VALUES ('i-later', 'Later', 'later', 'w', 'p', 'fun', 'whenever', 'dismissed', 'later', '2026-10-20T00:00:00.000Z', 'b-1', '2026-10-13T00:00:00.000Z', '2026-10-27T00:00:00.000Z')").run();
    housekeeping(ctx, T0);
    const rows = db.query<{ id: string; status: string; resurfaced: number }, []>('SELECT id, status, resurfaced FROM ideas ORDER BY id').all();
    expect(rows).toEqual([{ id: 'i-later', status: 'new', resurfaced: 1 }, { id: 'i-old', status: 'expired', resurfaced: 0 }]);
    expect(of(frames, 'idea.updated').length).toBe(2);
  });
});

suite('reflection (SPEC §4.12, §8.4, DATA §6)', () => {
  test('history copy before the rewrite, memory.updated per changed file, audit tolerated, CLAUDE.md index regenerated; status card only at high', async () => {
    const prefs = join(home, 'memory', 'preferences.md');
    const original = readFileSync(prefs, 'utf8');
    const { ctx, calls, frames } = makeCtx(async () => {
      writeFileSync(prefs, `${original}- Vegetarian (2026-10-24)\n- Prefers window seats (2026-10-20)\n`);
      return { status: 'completed', sessionId: null, numTurns: 4, costUsd: 0.2, error: null, output: { summary: 'Merged two preferences.', changed: ['preferences'] } };
    });
    const r = await runReflection(ctx, T0);
    expect(r).toEqual({ summary: 'Merged two preferences.', changed: ['preferences'], error: null });
    expect(calls[0]).toMatchObject({ kind: 'reflection', tools: ['Read', 'Write', 'Glob', 'Grep'], mcpServers: {}, maxTurns: 20, maxBudgetUsd: 4, persistSession: false });
    expect(calls[0]!.prompt).toContain('Nightly memory reflection.');
    const history = readdirSync(join(home, 'memory', '.history'));
    const copy = history.find((f) => f.startsWith('preferences.2026-10-25T12-00-00.000Z'));
    expect(copy).toBeTruthy();
    expect(readFileSync(join(home, 'memory', '.history', copy!), 'utf8')).toBe(original);
    expect(history.filter((f) => f.startsWith('profile.')).length).toBe(1);
    const updated = of(frames, 'memory.updated').map((f) => f.data as { name: string; updated_by: string });
    expect(updated).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'preferences', updated_by: 'reflection' }), expect.objectContaining({ name: 'CLAUDE', updated_by: 'server' })]));
    expect(of(frames, 'message.created').length).toBe(0); // normal → no status card
    const claude = readFileSync(join(home, 'CLAUDE.md'), 'utf8');
    const lines = readFileSync(prefs, 'utf8').split('\n').length;
    expect(claude).toMatch(new RegExp(`\\| memory/preferences\\.md \\| Likes, dislikes, defaults \\(food, brands, travel, writing style\\) \\| ${lines} \\| \\d{4}-\\d{2}-\\d{2} \\|`));
    expect(claude).toContain('- Proactivity: **normal** — only message the owner unprompted when something is meaningfully new or needs them.');
    expect(claude).toContain('- Today: Sunday, 2026-10-25.');
    expect(claude).not.toContain('<name>');
    expect(claude).toContain('# Maeve — about this workspace');
  });
  test('at proactivity high a changed file posts a status card in main; a failed run reports the error', async () => {
    const { ctx, db, frames } = makeCtx(async () => { writeFileSync(join(home, 'memory', 'people.md'), '# People\n> People.\n\n- Jane — sister (2026-10-25)\n'); return { status: 'failed', output: null, sessionId: null, numTurns: null, costUsd: null, error: 'error_max_turns' }; });
    patchSettings(db, { proactivity: 'high' });
    const r = await runReflection(ctx, T0);
    expect(r.error).toBe('error_max_turns');
    expect(r.changed).toEqual(['people']);
    const card = (of(frames, 'message.created')[0]!.data as { cards: { type: string; level: string; title: string }[] }).cards[0]!;
    expect(card).toMatchObject({ type: 'status', level: 'warning', title: 'Memory reflection failed' });
    expect(regenerateClaudeMd(ctx, T0)).toBe(false); // nothing changed since
  });
});

suite('pairing (SPEC §4.17, PROTOCOL §2)', () => {
  test('code lifecycle: TTL, single use, 5 wrong attempts kill the code, tokens authenticate until revoked', () => {
    const { ctx, frames } = makeCtx();
    let t = T0.getTime();
    const pairing = createPairing(ctx, () => t);
    expect(pairing.pairingOpen()).toBe(false);
    expect(() => pairing.redeem({ code: '123456', name: 'iPhone', platform: 'ios' }, null)).toThrow(expect.objectContaining({ code: 'gone' }));
    const c = pairing.createCode();
    expect(c.code).toMatch(/^\d{6}$/);
    expect(c).toMatchObject({ ttl_s: 600, expires_at: new Date(t + 600_000).toISOString() });
    expect(pairing.pairingOpen()).toBe(true);
    const wrong = String((Number(c.code) + 1) % 1_000_000).padStart(6, '0');
    for (let i = 1; i <= 4; i++) {
      try { pairing.redeem({ code: wrong, name: 'iPhone', platform: 'ios' }, '192.168.1.23'); throw new Error('unreachable'); }
      catch (e) { expect(e).toMatchObject({ code: 'not_found', status: 404, details: { attempts_left: 5 - i } }); }
    }
    expect(() => pairing.redeem({ code: wrong, name: 'iPhone', platform: 'ios' }, '192.168.1.23')).toThrow(expect.objectContaining({ code: 'rate_limited', status: 429 }));
    // that address is out (even with the right code), but it could not burn the owner's code for everyone else…
    expect(() => pairing.redeem({ code: c.code, name: 'iPhone', platform: 'ios' }, '192.168.1.23')).toThrow(expect.objectContaining({ code: 'rate_limited' }));
    expect(pairing.pairingOpen()).toBe(true);
    // …until 30 wrong guesses in all, from however many addresses
    for (let i = 0; i < 25; i++) expect(() => pairing.redeem({ code: wrong, name: 'iPhone', platform: 'ios' }, `10.0.0.${i}`)).toThrow();
    expect(pairing.pairingOpen()).toBe(false);
    expect(() => pairing.redeem({ code: c.code, name: 'iPhone', platform: 'ios' }, null)).toThrow(expect.objectContaining({ code: 'gone' })); // dead code

    // TTL
    pairing.createCode();
    t += 600_001;
    expect(pairing.pairingOpen()).toBe(false);
    expect(() => pairing.redeem({ code: '000000', name: 'iPhone', platform: 'ios' }, null)).toThrow(expect.objectContaining({ code: 'gone', status: 410 }));

    // success, single use
    const fresh = pairing.createCode();
    const res = pairing.redeem({ code: fresh.code, name: "Manu's iPhone", platform: 'ios' }, '192.168.1.23');
    expect(res.token).toHaveLength(43);
    expect(res.device).toMatchObject({ name: "Manu's iPhone", platform: 'ios', last_ip: '192.168.1.23', current: true, last_seen_at: null });
    expect(res.server).toMatchObject({ server_id: ctx.config.serverId, name: 'Maeve', protocol: 1, version: '0.1.1', tls_spki_sha256: ctx.config.tlsSpkiHash });
    expect(of(frames, 'device.paired').length).toBe(1);
    expect(() => pairing.redeem({ code: fresh.code, name: 'again', platform: 'ios' }, null)).toThrow(expect.objectContaining({ code: 'gone' }));
    expect(ctx.db.query<{ token_hash: string }, []>('SELECT token_hash FROM devices').get()!.token_hash).not.toContain(res.token);

    // authenticate: device token, config token (mac), garbage
    const dev = pairing.authenticate(res.token)!;
    expect(dev).toMatchObject({ id: res.device.id, current: true });
    expect(dev.last_seen_at).toBe(new Date(t).toISOString());
    expect(pairing.authenticate(ctx.config.pairingToken)).toMatchObject({ id: 'mac', name: 'This Mac', platform: 'mac', current: true });
    expect(pairing.authenticate('nope')).toBeNull();
    expect(pairing.listDevices('mac').map((d) => [d.id, d.current])).toEqual([['mac', true], [res.device.id, false]]);

    // revoke
    expect(() => pairing.revoke('mac')).toThrow(expect.objectContaining({ code: 'conflict' }));
    pairing.revoke(res.device.id);
    expect(pairing.authenticate(res.token)).toBeNull();
    expect(pairing.listDevices(null).map((d) => d.id)).toEqual(['mac']);
    expect(of(frames, 'device.removed').length).toBe(1);
    expect(() => pairing.revoke(res.device.id)).toThrow(expect.objectContaining({ code: 'not_found' }));
  });
});

suite('goal creation and PATCH (PROTOCOL §3.7)', () => {
  test('hidden thread, position among siblings, idea_id marks the idea done, Mark complete posts one card, Reactivate recomputes', () => {
    const { ctx, db, frames } = makeCtx();
    db.query("INSERT INTO ideas (id, title, title_norm, why_now, prompt, category, urgency, batch_id, created_at, expires_at) VALUES ('i-1', 'Train', 'train', 'w', 'p', 'health', 'soon', 'b-1', ?, ?)").run(T0.toISOString(), T0.toISOString());
    const parent = goals.createGoal(ctx, { title: 'Parent', steps: ['a', { title: 'b', done: true, note: 'n' }], schedule: { type: 'daily', at: '08:00' }, idea_id: 'i-1' }, T0);
    expect(parent).toMatchObject({ status: 'active', position: 0, next_run_at: '2026-10-26T08:00:00.000Z', steps: [{ title: 'a', done: false, note: null }, { title: 'b', done: true, note: 'n' }] });
    expect(db.query<{ kind: string; hidden: number; goal_id: string }, [string]>('SELECT kind, hidden, goal_id FROM threads WHERE id = ?').get(parent.thread_id!)).toEqual({ kind: 'goal', hidden: 1, goal_id: parent.id });
    expect(db.query<{ status: string }, []>("SELECT status FROM ideas WHERE id = 'i-1'").get()!.status).toBe('done');
    const child = goals.createGoal(ctx, { title: 'Child', steps: ['c'], parent_id: parent.id }, T0);
    const child2 = goals.createGoal(ctx, { title: 'Child 2', steps: ['c'], parent_id: parent.id }, T0);
    expect([child.position, child2.position, child.next_run_at]).toEqual([0, 1, null]);
    const done = goals.patchGoal(ctx, parent.id, { status: 'done' }, T0);
    expect(done.next_run_at).toBeNull();
    expect(of(frames, 'message.created').map((f) => (f.data as { cards: { type: string }[] }).cards[0]?.type)).toEqual(['goal_update']);
    const back = goals.patchGoal(ctx, parent.id, { status: 'active' }, T0);
    expect(back.next_run_at).toBe('2026-10-26T08:00:00.000Z');
    goals.archiveGoal(ctx, child.id);
    expect(getGoal(db, child.id)!.status).toBe('archived');
    expect(of(frames, 'goal.deleted').length).toBe(1);
    expect(() => goals.patchGoal(ctx, 'missing', {}, T0)).toThrow(expect.objectContaining({ code: 'not_found' }));
  });
});

(isolated ? test : test.skip)('workspace sanity: the temp MAEVE_HOME was used', () => {
  expect(existsSync(join(home, 'CLAUDE.md'))).toBe(true);
  expect(insertCardMessage).toBeFunction();
});
