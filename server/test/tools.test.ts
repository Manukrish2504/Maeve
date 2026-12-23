// test/tools.test.ts — SPEC §5 `maeve` tool handlers against a temp MAEVE_HOME (rows + emitted events for every tool, Product
// normalisation, request_approval allow/edit/deny/cancel with a fake decider, request_input with a fake Keychain), the server set of
// buildMcpServers, the apple JXA argv contract (gate vector #43) and the shared Playwright supervisor (port 8931 + the Core proxy).
// `config.ts` binds MAEVE_HOME once per process, so under a whole-suite `bun test` this file re-runs itself in a child process.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = process.env.MAEVE_TOOLS_TEST_HOME ?? mkdtempSync(join(process.env.MAEVE_TEST_TMP ?? tmpdir(), 'maeve-tools-'));
process.env.MAEVE_HOME = home;
const { MAEVE_HOME, defaultConfig, ensureWorkspace } = await import('../src/config.ts');
const isolated = MAEVE_HOME === home;
const suite = isolated ? describe : describe.skip;
if (!isolated) {
  test('tools suite runs isolated in a child process (MAEVE_HOME was already bound by another test file)', async () => {
    const proc = Bun.spawn(['bun', 'test', import.meta.path], { env: { ...process.env, MAEVE_HOME: home, MAEVE_TOOLS_TEST_HOME: home }, stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) console.error(out, err);
    expect(code).toBe(0);
    expect(err).toMatch(/ 0 fail/);
  }, 180_000);
}
const { EventBus } = await import('../src/bus.ts');
const { buildCtx } = await import('../src/ctx.ts');
const { openDb } = await import('../src/db.ts');
const { MAEVE_TOOL_NAMES, maeveTools, normaliseProducts } = await import('../src/tools/maeve.ts');
const { keychain } = await import('../src/tools/connectors.ts');
const { runJxa } = await import('../src/tools/apple.ts');
type Envelope = import('../src/protocol.ts').Envelope;
type Ctx = import('../src/ctx.ts').Ctx;

afterAll(() => rmSync(home, { recursive: true, force: true }));

// fake Keychain (DATA §10 contract = item naming; the real `security` path is exercised once by hand, see the report)
const vault = new Map<string, string>();
keychain.set = async (n, v) => void vault.set(n, v);
keychain.get = (n) => vault.get(n) ?? null;
keychain.delete = (n) => vault.delete(n);

const TEST_BROWSER_PORT = 28931;
function makeCtx() {
  const config = defaultConfig({ port: 0, artifactPort: 0 });
  // never the live server's 8931/8932: a running Maeve Core on this Mac would make the supervisor test collide
  config.settings.browserPort = TEST_BROWSER_PORT;
  config.settings.browserProxyPort = TEST_BROWSER_PORT + 1;
  ensureWorkspace(config);
  const db = openDb(':memory:');
  const bus = new EventBus();
  const ctx: Ctx = buildCtx(config, db, bus);
  const frames: Envelope[] = [];
  bus.subscribe((f) => frames.push(f));
  ctx.sessions.correlateToolUse = () => 'toolu_test';
  ctx.sessions.toggleMcpServer = async () => {};
  const of = (type: string) => frames.filter((f) => f.type === type).map((f) => f.data as any);
  return { ctx, db, bus, frames, of };
}
const run = async (ctx: Ctx, name: string, args: unknown, opts: { threadId?: string; signal?: AbortSignal; background?: boolean } = {}) => {
  const def = maeveTools(ctx, opts.threadId ?? 'main', { background: opts.background }).find((d) => d.name === name);
  if (!def) throw new Error(`no tool ${name}`);
  const r = await def.handler(args as never, { signal: opts.signal ?? new AbortController().signal });
  return { text: (r.content[0] as { text: string }).text, isError: !!r.isError };
};
/** The fake decider: answers the next `approval.requested` / `input.requested` frame. */
const nextFrame = (bus: InstanceType<typeof EventBus>, type: string) => new Promise<any>((resolve) => {
  const off = bus.subscribe((f) => { if (f.type === type) { off(); resolve(f.data); } });
});
const MAC = { id: 'mac', name: 'Mac' };

suite('maeve tool server', () => {
  test('tool table is exactly SPEC §5; background drops SELF_EDIT tools; maeveTools restricts', () => {
    const { ctx } = makeCtx();
    expect(maeveTools(ctx, 'main').map((d) => d.name).sort()).toEqual([...MAEVE_TOOL_NAMES].sort());
    expect(maeveTools(ctx, 'main', { background: true }).map((d) => d.name)).not.toContain('remember');
    expect(maeveTools(ctx, 'main', { background: true }).map((d) => d.name)).not.toContain('connector_register');
    expect(maeveTools(ctx, 'main', { maeveTools: ['goal_list', 'list_memory'] }).map((d) => d.name).sort()).toEqual(['goal_list', 'list_memory']);
    const ann = Object.fromEntries(maeveTools(ctx, 'main').map((d) => [d.name, d.annotations ?? {}]));
    for (const n of ['show_products', 'show_card', 'publish_artifact', 'notify_owner', 'list_memory', 'goal_list']) expect(ann[n]!.readOnlyHint).toBe(true);
    for (const n of ['request_approval', 'request_input']) expect(ann[n]!.destructiveHint).toBe(true);
  });

  test('buildMcpServers: maeve (sdk, alwaysLoad, no timeout), browser (proxy http + header), apple; reduced background set', () => {
    const { ctx } = makeCtx();
    const s = ctx.tools.buildMcpServers('main') as Record<string, any>;
    expect(Object.keys(s).sort()).toEqual(['apple', 'browser', 'maeve']);
    expect(s.maeve.type).toBe('sdk');
    expect(s.maeve.timeout).toBeUndefined();
    expect(s.browser).toMatchObject({ type: 'http', url: `http://127.0.0.1:${TEST_BROWSER_PORT + 1}/mcp`, alwaysLoad: true });
    expect(s.browser.headers['X-Maeve-Browser']).toMatch(/^[\w-]{20,}$/);
    expect(Object.keys(ctx.tools.buildMcpServers('main', { only: ['maeve'] }))).toEqual(['maeve']);
  });

  test('Product normalisation: ids p1.., undefined → null, price_display always set, images[0] == image', () => {
    const items = normaliseProducts([
      { name: 'Brooks Ghost 16', price: '89.99', url: 'https://a.example/1', image: 'https://a.example/1.jpg', images: ['https://a.example/2.jpg'], currency: 'USD' },
      { name: 'ASICS', price: 'from $80', url: 'https://a.example/3', currency: 'USD' },
      { name: 'Saucony', price: '$1,299.00', url: 'https://a.example/4', currency: 'EUR', price_display: '€1.299' },
      { name: 'No price', url: 'https://a.example/5', currency: 'USD' },
    ]);
    expect(items.map((p) => p.id)).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(items[0]).toMatchObject({ price: '89.99', price_display: '$89.99', subtitle: null, merchant: null, rating: null, reviews: null, note: null, variants: [] });
    expect(items[0]!.images).toEqual(['https://a.example/1.jpg', 'https://a.example/2.jpg']);
    expect(items[1]).toMatchObject({ price: null, price_display: 'from $80', image: null, images: [] });
    expect(items[2]).toMatchObject({ price: '1299.00', price_display: '€1.299', currency: 'EUR' });
    expect(typeof items[3]!.price_display).toBe('string');
    for (const p of items) for (const v of Object.values(p)) expect(v).not.toBeUndefined();
  });

  test('show_products → products card message (kind selects actions)', async () => {
    const { ctx, db, of } = makeCtx();
    const r = await run(ctx, 'show_products', { kind: 'flights', title: 'Lisbon', products: [{ name: 'TP 207', subtitle: 'AUS → LIS · 18:05', price: '612.00', url: 'https://flytap.example/x' }] });
    expect(r.isError).toBe(false);
    const msg = of('message.created').at(-1);
    expect(msg.cards[0]).toMatchObject({ type: 'products', kind: 'flights', layout: 'grid', actions: ['book', 'visit'], cart: null });
    expect(msg.cards[0].products[0]).toMatchObject({ id: 'p1', price_display: '$612.00' });
    expect(r.text).toContain(msg.cards[0].id);
    expect(db.query('SELECT COUNT(*) n FROM messages WHERE id = ?').get(msg.id)).toEqual({ n: 1 });
    expect((await run(ctx, 'show_products', { products: [] })).isError).toBe(true);
  });

  test('show_card → options (ids filled) and status cards', async () => {
    const { ctx, of } = makeCtx();
    await run(ctx, 'show_card', { type: 'options', prompt: 'Which one?', choices: [{ label: 'Suerte', text: 'Book Suerte' }, { label: 'Uchiko' }], variant: 'proposal' });
    expect(of('message.created').at(-1).cards[0]).toMatchObject({ type: 'options', variant: 'proposal', prompt: 'Which one?', allow_custom: false, selected: null, choices: [{ id: 'c1', label: 'Suerte', text: 'Book Suerte' }, { id: 'c2', label: 'Uchiko', text: 'Uchiko' }] });
    await run(ctx, 'show_card', { type: 'status', level: 'success', title: 'Order placed', body: 'Amazon · $97.41' });
    expect(of('message.created').at(-1).cards[0]).toMatchObject({ type: 'status', level: 'success', title: 'Order placed', ref: null, actions: [] });
    expect((await run(ctx, 'show_card', { type: 'status', title: 'x' })).isError).toBe(true);
  });

  test('publish_artifact: row + card + artifact.created; isError on invalid/taken id and missing entry; re-publish → .history + artifact.updated', async () => {
    const { ctx, db, of } = makeCtx();
    const dir = join(MAEVE_HOME, 'artifacts', 'packing-list');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<h1>Pack</h1>');
    const r = await run(ctx, 'publish_artifact', { id: 'packing-list', title: 'Packing list', kind: 'html' });
    expect(r.isError).toBe(false);
    const row = db.query<any, []>("SELECT * FROM artifacts WHERE id = 'packing-list'").get();
    expect(row).toMatchObject({ kind: 'html', entry: 'index.html', entry_media_type: 'text/html', entry_bytes: 13, thread_id: 'main' });
    expect(row.message_id).toBeTruthy();
    expect(of('artifact.created').at(-1)).toMatchObject({ id: 'packing-list', url: '/artifacts/packing-list/', message_id: row.message_id });
    expect(of('message.created').at(-1).cards[0]).toMatchObject({ type: 'artifact', artifact: { id: 'packing-list' } });

    writeFileSync(join(dir, 'index.html'), '<h1>Pack v2</h1>');
    expect((await run(ctx, 'publish_artifact', { id: 'packing-list', title: 'Packing list v2', kind: 'html' })).isError).toBe(false);
    expect(of('artifact.updated').at(-1)).toMatchObject({ id: 'packing-list', title: 'Packing list v2' });
    expect(readdirSync(join(dir, '.history')).length).toBe(1);

    expect((await run(ctx, 'publish_artifact', { id: 'Bad Id', title: 'x', kind: 'html' })).isError).toBe(true);
    expect((await run(ctx, 'publish_artifact', { id: 'nowhere', title: 'x', kind: 'html' })).isError).toBe(true);
    mkdirSync(join(MAEVE_HOME, 'artifacts', 'empty-one'), { recursive: true });
    const missing = await run(ctx, 'publish_artifact', { id: 'empty-one', title: 'x', kind: 'md' });
    expect(missing).toMatchObject({ isError: true });
    expect(missing.text).toContain('entry not found');
    expect((await run(ctx, 'publish_artifact', { id: 'f-one', title: 'x', kind: 'file' })).isError).toBe(true); // entry required for file
    db.query("UPDATE artifacts SET deleted_at = '2026-10-25T00:00:00.000Z' WHERE id = 'packing-list'").run();
    const taken = await run(ctx, 'publish_artifact', { id: 'packing-list', title: 'again', kind: 'html' });
    expect(taken.isError).toBe(true);
    expect(taken.text).toContain("'packing-list-2'");
  });

  test('request_approval: allow → APPROVED (+ MONEY grant), edits → APPROVED with edits, deny → DENIED: note, Stop → DENIED: cancelled', async () => {
    const { ctx, bus, db, of } = makeCtx();
    // purchase → checkout card, allow_once
    let req = nextFrame(bus, 'approval.requested');
    let p = run(ctx, 'request_approval', { kind: 'purchase', summary: 'Order 1 item from Amazon — total $97.41', details: { merchant: 'Amazon', merchant_url: 'https://www.amazon.com', total: '97.41', items: [{ name: 'Shoe', qty: 1, price: '89.99' }] } });
    let a = await req;
    expect(a).toMatchObject({ kind: 'money', tool: 'mcp__maeve__request_approval', tool_use_id: 'toolu_test', status: 'pending', offer: [{ scope: 'once' }] });
    expect(of('message.created').some((m) => m.cards[0]?.type === 'checkout' && m.cards[0].approval.id === a.id)).toBe(true);
    expect(of('notification').at(-1)).toMatchObject({ source: 'approval' });
    ctx.approvals.decide(a.id, { decision: 'allow_once' }, MAC);
    expect((await p).text).toBe('APPROVED');
    expect(ctx.approvals.grantsFor('main').length).toBeGreaterThan(0);
    expect(db.query<any, [string]>('SELECT status FROM approvals WHERE id = ?').get(a.id).status).toBe('allowed');

    // send with a draft → owner edits the body
    req = nextFrame(bus, 'approval.requested');
    p = run(ctx, 'request_approval', { kind: 'send', summary: 'Email Jane', details: {}, draft: { to: ['jane@x.com'], subject: 'Re: invoice', body: 'Paid.' } });
    a = await req;
    expect(a.draft).toMatchObject({ to: ['jane@x.com'], editable: ['to', 'subject', 'body'] });
    ctx.approvals.decide(a.id, { decision: 'allow_once', draft: { body: 'Paid this morning.' } }, MAC);
    expect((await p).text).toBe('APPROVED with edits: {"body":"Paid this morning."}');

    // deny with a note
    req = nextFrame(bus, 'approval.requested');
    p = run(ctx, 'request_approval', { kind: 'other', summary: 'Cancel the gym', details: { gym: 'Equinox' } });
    a = await req;
    expect(a.kind).toBe('action');
    ctx.approvals.decide(a.id, { decision: 'deny', note: 'not yet' }, MAC);
    expect((await p).text).toBe('DENIED: not yet');

    // Stop (extra.signal abort) → cancelled
    const ac = new AbortController();
    req = nextFrame(bus, 'approval.requested');
    p = run(ctx, 'request_approval', { kind: 'delete', summary: 'Delete 3 emails', details: { target: '3 emails' } }, { signal: ac.signal });
    a = await req;
    ac.abort();
    expect((await p).text).toBe('DENIED: cancelled');
    expect(db.query<any, [string]>('SELECT status, cancel_reason FROM approvals WHERE id = ?').get(a.id)).toEqual({ status: 'cancelled', cancel_reason: 'stop' });
    expect(of('approval.resolved').length).toBe(4);
  });

  test('request_input: secret → Keychain (never the model) → STORED as $NAME; text verbatim; cancel → CANCELLED', async () => {
    const { ctx, bus, db, frames, of } = makeCtx();
    const req = nextFrame(bus, 'input.requested');
    const p = run(ctx, 'request_input', { title: 'Linear API key', fields: [{ name: 'LINEAR_API_KEY', label: 'API key', kind: 'secret' }, { name: 'TEAM', label: 'Team', kind: 'text' }] });
    const input = await req;
    expect(of('message.created').find((m) => m.cards[0]?.type === 'needs_input')?.cards[0]).toMatchObject({ type: 'needs_input', input: { id: input.id, status: 'pending' } });
    expect(of('notification').at(-1)).toMatchObject({ source: 'input' });
    ctx.approvals.resolveInput(input.id, { LINEAR_API_KEY: 'lin_api_SECRET123', TEAM: 'Core' });
    const r = await p;
    expect(r.text).toBe('STORED as $LINEAR_API_KEY\nTEAM: Core');
    expect(vault.get('LINEAR_API_KEY')).toBe('lin_api_SECRET123');
    expect(db.query<any, []>("SELECT source FROM secrets WHERE name = 'LINEAR_API_KEY'").get()).toEqual({ source: 'needs_input' });
    expect(of('secrets.updated').length).toBeGreaterThan(0);
    expect(JSON.stringify(frames)).not.toContain('lin_api_SECRET123');
    expect(JSON.stringify(db.query('SELECT * FROM messages').all())).not.toContain('lin_api_SECRET123');

    const req2 = nextFrame(bus, 'input.requested');
    const p2 = run(ctx, 'request_input', { title: 'Stripe key', fields: [{ name: 'STRIPE_SECRET_KEY', label: 'Key', kind: 'secret' }] });
    ctx.approvals.cancelInput((await req2).id, 'owner');
    expect((await p2).text).toBe('CANCELLED');
  });

  test('connector_register → Maeve-built stdio row + connectors.updated; session start resolves only its declared secret into MINIMAL_ENV', async () => {
    const { ctx, db, of } = makeCtx();
    await ctx.tools.connectors.secrets.put('WEATHER_KEY', 'wk-123', { source: 'needs_input' });
    const r = await run(ctx, 'connector_register', { name: 'weather', command: 'bun', args: ['run', join(MAEVE_HOME, 'tools', 'weather', 'server.ts')], env_secret_names: ['WEATHER_KEY'] });
    expect(r.isError).toBe(false);
    expect(db.query<any, []>("SELECT type, owner_added, built_by_maeve, secret_names FROM connectors WHERE name = 'weather'").get()).toEqual({ type: 'stdio', owner_added: 0, built_by_maeve: 1, secret_names: '["WEATHER_KEY"]' });
    await Bun.sleep(20);
    expect(of('connectors.updated').length).toBeGreaterThan(0);
    const cfg = ctx.tools.connectors.mcpServers()['weather'] as { env: Record<string, string> };
    expect(cfg.env.WEATHER_KEY).toBe('wk-123');
    expect(Object.keys(cfg.env).some((k) => /TOKEN|ANTHROPIC|AWS_/.test(k))).toBe(false);
    expect(ctx.tools.connectors.get('weather')).toMatchObject({ env_keys: ['WEATHER_KEY'], secret_names: ['WEATHER_KEY'], built_by_maeve: true });
    expect(JSON.stringify(ctx.tools.connectors.list())).not.toContain('wk-123');
    expect((await run(ctx, 'connector_register', { name: 'apple', command: 'bun', args: [], env_secret_names: [] })).isError).toBe(true); // reserved
    expect((await run(ctx, 'connector_register', { name: 'nokey', command: 'bun', args: [], env_secret_names: ['MISSING_KEY'] })).isError).toBe(true);
    ctx.tools.connectors.remove('weather');
    expect(vault.has('WEATHER_KEY')).toBe(false); // DELETE also deletes its Keychain items
  });

  test('a connector that was removed and added again is switched back on (Claude Code remembers the off switch by name)', async () => {
    const { ctx } = makeCtx();
    const toggles: [string, boolean][] = [];
    ctx.sessions.toggleMcpServer = async (n, on) => { toggles.push([n, on]); };
    const add = () => ctx.tools.connectors.create({ name: 'files', type: 'stdio', command: 'bun', args: ['x.ts'] });
    await add();
    ctx.tools.connectors.remove('files');
    await add();
    expect(toggles).toEqual([['files', true], ['files', false], ['files', true]]);
  });

  test('notify_owner → notification card + event; background calls respect the proactivity cap', async () => {
    const { ctx, of } = makeCtx();
    await run(ctx, 'notify_owner', { title: 'Picture day moved', body: 'Now Nov 4' });
    expect(of('notification').at(-1)).toMatchObject({ title: 'Picture day moved', source: 'system', thread_id: 'main' });
    expect(of('message.created').at(-1).cards[0]).toMatchObject({ type: 'notification', title: 'Picture day moved' });
    ctx.settings.patch({ proactivity: 'off' });
    ctx.sessions.threadContext = () => ({ turn_id: null, owner_asked: null, maeve_says: null, tainted: false, background: true, goal_id: null, goal_run_id: null });
    const n = of('notification').length;
    const r = await run(ctx, 'notify_owner', { title: 'x', body: 'y' }, { background: true });
    expect(r.text).toStartWith('Not delivered');
    expect(of('notification').length).toBe(n);
  });

  test('remember → appended line, .history copy, CLAUDE.md index, memory.updated, status card; list_memory', async () => {
    const { ctx, of } = makeCtx();
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
    await run(ctx, 'remember', { file: 'preferences', note: 'Prefers aisle seats', section: 'travel' });
    const body = readFileSync(join(MAEVE_HOME, 'memory', 'preferences.md'), 'utf8');
    expect(body).toContain(`## Travel\n- Prefers aisle seats (${today})`);
    expect(readdirSync(join(MAEVE_HOME, 'memory', '.history')).some((f) => f.startsWith('preferences.'))).toBe(true);
    await run(ctx, 'remember', { file: 'people', note: 'Jane — accountant' });
    expect(readFileSync(join(MAEVE_HOME, 'memory', 'people.md'), 'utf8').trimEnd()).toEndWith(`- Jane — accountant (${today})`);
    const claude = readFileSync(join(MAEVE_HOME, 'CLAUDE.md'), 'utf8');
    expect(claude).toMatch(/<!-- maeve:memory-index:start -->[\s\S]*\| memory\/people\.md \|[\s\S]*<!-- maeve:memory-index:end -->/);
    expect(of('memory.updated').map((m) => m.name)).toContain('preferences');
    expect(of('memory.updated').at(-2)).toMatchObject({ name: 'people', updated_by: 'maeve' });
    expect(of('message.created').at(-1).cards[0]).toMatchObject({ type: 'status', ref: { path: 'memory/people.md' }, actions: [{ id: 'revert' }] });
    const list = JSON.parse((await run(ctx, 'list_memory', {})).text) as { file: string; lines: number }[];
    expect(list.map((f) => f.file)).toEqual(['profile', 'preferences', 'people', 'routines', 'projects']);
  });

  test('goal_create / goal_update / goal_list → goal rows + hidden thread + goal.updated + goal_update card', async () => {
    const { ctx, db, of } = makeCtx();
    const c = await run(ctx, 'goal_create', { title: 'Watch school emails', steps: ['Check inbox', 'Update calendar'], schedule: { type: 'daily', at: '08:00' } });
    const id = /goal ([0-9a-f-]{36})/.exec(c.text)![1]!;
    const row = db.query<any, [string]>('SELECT * FROM goals WHERE id = ?').get(id);
    expect(row).toMatchObject({ kind: 'goal', status: 'active', created_by: 'maeve' });
    expect(row.next_run_at).toBeTruthy();
    expect(db.query<any, [string]>('SELECT kind, hidden FROM threads WHERE id = ?').get(row.thread_id)).toEqual({ kind: 'goal', hidden: 1 });
    expect(of('goal.updated').at(-1)).toMatchObject({ id, title: 'Watch school emails' });
    expect((await run(ctx, 'goal_create', { title: 'bad', steps: ['x'], schedule: { type: 'cron', expr: 'nope' } })).isError).toBe(true);

    await run(ctx, 'goal_update', { goal_id: id, steps: [{ title: 'Check inbox', done: true, note: null }, { title: 'Update calendar', done: false, note: null }], progress: 'Checked.' });
    expect(of('message.created').at(-1).cards[0]).toMatchObject({ type: 'goal_update', goal_id: id, progress: 'Checked.' });
    await run(ctx, 'goal_update', { goal_id: id, status: 'paused' });
    expect(db.query<any, [string]>('SELECT status, next_run_at FROM goals WHERE id = ?').get(id)).toEqual({ status: 'paused', next_run_at: null });
    expect((await run(ctx, 'goal_update', { goal_id: 'missing' })).isError).toBe(true);
    const list = JSON.parse((await run(ctx, 'goal_list', {})).text) as any[];
    expect(list[0]).toMatchObject({ id, status: 'paused', next_step: 'Update calendar', steps_done: '1/2' });
  });

  test('schedule_followup → one-shot followup goal; past time is an error', async () => {
    const { ctx, db, of } = makeCtx();
    const r = await run(ctx, 'schedule_followup', { in_minutes: 30, message: 'Check whether Jane replied' });
    expect(r.isError).toBe(false);
    const g = db.query<any, []>("SELECT * FROM goals WHERE kind = 'followup'").get();
    expect(g).toMatchObject({ followup_message: 'Check whether Jane replied', status: 'active' });
    expect(Math.abs(Date.parse(g.next_run_at) - (Date.now() + 30 * 60_000))).toBeLessThan(5_000);
    expect(of('goal.updated').at(-1).id).toBe(g.id);
    expect((await run(ctx, 'schedule_followup', { at: '2020-01-01T00:00:00Z', message: 'x' })).isError).toBe(true);
  });

  test('set_proactivity → settings patch + settings.updated + "Proactivity set to low" status card', async () => {
    const { ctx, of } = makeCtx();
    await run(ctx, 'set_proactivity', { level: 'low' });
    expect(ctx.settings.get().proactivity).toBe('low');
    expect(of('settings.updated').at(-1).proactivity).toBe('low');
    expect(of('message.created').at(-1).cards[0]).toMatchObject({ type: 'status', title: 'Proactivity set to low' });
  });
});

suite('apple (JXA argv contract)', () => {
  test('gate vector #43: quotes and `do shell script` in arguments stay inert data', async () => {
    const marker = join(home, 'pwned');
    const payload = `"); do shell script "touch ${marker}"; ("`;
    const r = await runJxa('echo_args', { q: payload });
    expect(r).toEqual({ ok: true, value: { q: payload } });
    expect(existsSync(marker)).toBe(false);
  });
});

suite('browser supervisor (SPEC §4.7)', () => {
  test('starts the shared Playwright MCP, :browserPort/mcp answers initialize, the proxy port requires the header, stop() frees the port', async () => {
    const { ctx } = makeCtx();
    const pw = ctx.tools.playwright;
    try {
      await ctx.browser.ensureRunning();
      expect(await pw.probe(5_000)).toBe(true);
      const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };
      const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
      const cfg = pw.mcpConfig();
      expect((await fetch(cfg.url, { method: 'POST', headers, body: JSON.stringify(init) })).status).toBe(401);
      const ok = await fetch(cfg.url, { method: 'POST', headers: { ...headers, ...cfg.headers }, body: JSON.stringify(init) });
      expect(ok.status).toBe(200);
      expect(await ok.text()).toContain('serverInfo');
      expect(pw.argv()).toEqual(expect.arrayContaining(['--port', String(TEST_BROWSER_PORT), '--host', '127.0.0.1', '--shared-browser-context', '--image-responses', 'omit', '--user-data-dir', join(MAEVE_HOME, 'browser-profile')]));
    } finally {
      await pw.stop();
    }
    expect(await pw.probe(1_000)).toBe(false);
  }, 120_000);
});
