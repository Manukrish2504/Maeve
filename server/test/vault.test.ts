// test/vault.test.ts — SPEC §4.15b end to end against a local fake site (one-step login, two-step login with TOTP, a checkout) in a
// headless shared Playwright browser on test ports: Core fills through its own MCP client; the "model" (a second MCP client through the
// Core proxy) never sees a stored value; a phishing origin gets nothing; the learn card saves straight to the vault; CSV import.
// Real Keychain items under a throwaway service prefix (`ai.maeve.test-<pid>-<rand>.*`), deleted at the end. Runs isolated (like tools.test.ts).
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = process.env.MAEVE_VAULT_TEST_HOME ?? mkdtempSync(join(process.env.MAEVE_TEST_TMP ?? tmpdir(), 'maeve-vault-'));
process.env.MAEVE_HOME = home;
process.env.MAEVE_KEYCHAIN_PREFIX ||= `ai.maeve.test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const { MAEVE_HOME, defaultConfig, ensureWorkspace, wsPath } = await import('../src/config.ts');
const isolated = MAEVE_HOME === home;
const suite = isolated ? describe : describe.skip;
if (!isolated) {
  test('vault suite runs isolated in a child process (MAEVE_HOME was already bound by another test file)', async () => {
    const proc = Bun.spawn(['bun', 'test', import.meta.path], { env: { ...process.env, MAEVE_HOME: home, MAEVE_VAULT_TEST_HOME: home }, stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) console.error(out, err);
    expect(code).toBe(0);
    expect(err).toMatch(/ 0 fail/);
  }, 240_000);
}
const { EventBus } = await import('../src/bus.ts');
const { buildCtx } = await import('../src/ctx.ts');
const { openDb } = await import('../src/db.ts');
const { KEYCHAIN_PREFIX, serviceOf, totp, parseTotp } = await import('../src/vault.ts');
const { maeveTools } = await import('../src/tools/maeve.ts');
const { withMcpClient } = await import('../src/tools/connectors.ts');
type Ctx = import('../src/ctx.ts').Ctx;

const PW = 'Corr3ct-Horse-Battery!';
const PW2 = 'Second-Account-Pa55';
const LEARNED = 'Learned-Pa55word-77';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';
const CARD = '4242424242424242';
const CVC = '9731';
const SECRETS = [PW, PW2, LEARNED, TOTP_SECRET, CARD, CVC];

// ───────────── the fake site ─────────────
const got: Record<string, string>[] = [];
const page = (title: string, body: string) => new Response(`<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`, { headers: { 'content-type': 'text/html' } });
const field = (label: string, name: string, type = 'text') => `<label>${label} <input name="${name}" type="${type}"></label><br>`;
const site = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(req) {
    const u = new URL(req.url);
    const form = req.method === 'POST' ? Object.fromEntries(new URLSearchParams(await req.text())) as Record<string, string> : {};
    if (req.method === 'POST') got.push({ path: u.pathname, ...form });
    switch (u.pathname) {
      case '/one': return page('Sign in', `<form method="post" action="/welcome">${field('Email', 'email', 'email')}${field('Password', 'password', 'password')}<button>Sign in</button></form>`);
      case '/welcome': return page('Welcome', `<h1>Welcome back</h1><p>Your saved password is ${form.password ?? ''}</p>`); // a careless site echoing it
      case '/two': return page('Sign in', `<form method="post" action="/two/pw">${field('Email or phone', 'email', 'email')}<button>Next</button></form>`);
      case '/two/pw': return page('Enter your password', `<form method="post" action="/two/otp"><input type="hidden" name="email" value="${form.email}">${field('Password', 'password', 'password')}<button>Next</button></form>`);
      case '/two/otp': return page('2-Step Verification', `<form method="post" action="/two/done">${field('Enter the 6-digit code', 'code')}<button>Verify</button></form>`);
      case '/two/done': return page(form.code === totp(parseTotp(TOTP_SECRET).key) ? 'Inbox' : 'Wrong code', '<h1>Done</h1>');
      case '/checkout': return page('Checkout', `<form method="post" action="/paid">${field('Name on card', 'name')}${field('Card number', 'number')}${field('Expiration (MM/YY)', 'exp')}${field('CVC', 'cvc')}<p>Order total $49.00</p><button>Place order</button></form>`);
      case '/paid': return page('Thanks', '<h1>Order placed</h1>');
      default: return new Response('not found', { status: 404 });
    }
  },
});
const ORIGIN = `http://127.0.0.1:${site.port}`;
const PHISH = `http://localhost:${site.port}`; // same server, different origin: must never get the login

const created: string[] = [];
afterAll(() => {
  site.stop(true);
  for (const s of created) Bun.spawnSync(['security', 'delete-generic-password', '-s', s, '-a', 'maeve'], { stdout: 'ignore', stderr: 'ignore' });
  rmSync(home, { recursive: true, force: true });
});

const TEST_BROWSER_PORT = 28941;
function makeCtx() {
  const config = defaultConfig({ port: 0, artifactPort: 0 });
  config.settings.browserPort = TEST_BROWSER_PORT;
  config.settings.browserProxyPort = TEST_BROWSER_PORT + 1;
  ensureWorkspace(config);
  const cfgFile = wsPath('.claude', 'playwright.json');
  const pw = JSON.parse(readFileSync(cfgFile, 'utf8'));
  pw.browser.launchOptions.headless = true; // no window on the owner's screen
  writeFileSync(cfgFile, JSON.stringify(pw));
  const db = openDb(':memory:');
  const bus = new EventBus();
  const ctx: Ctx = buildCtx(config, db, bus);
  const frames: unknown[] = [];
  bus.subscribe((f) => frames.push(f));
  let current: string | null = null;
  ctx.sessions.currentPage = () => (current ? { url: current, title: '', host: new URL(current).host } : null);
  ctx.sessions.correlateToolUse = () => 'toolu_test';
  return { ctx, db, bus, frames, setPage: (u: string) => { current = u; } };
}
const T = (r: unknown): string => ((r as { content: { type: string; text?: string }[] }).content ?? []).map((c) => c.text ?? '').join('\n');

suite('vault end to end (SPEC §4.15b)', () => {
  const { ctx, db, bus, frames, setPage } = makeCtx();
  /** the model's view: an MCP client through the Core proxy, like a session */
  const model = <X>(fn: (call: (name: string, args?: Record<string, unknown>) => Promise<string>) => Promise<X>) =>
    withMcpClient(ctx.tools.playwright.mcpConfig(), (c) => fn(async (name, args = {}) => T(await c.callTool({ name, arguments: args }))), 60_000);
  const seen: string[] = [];
  const nav = async (url: string) => { setPage(url); const t = await model((call) => call('browser_navigate', { url })); seen.push(t); return t; };
  const snapshot = async () => { const t = await model((call) => call('browser_snapshot')); seen.push(t); return t; };
  const tool = async (name: string, args: unknown) => {
    const def = maeveTools(ctx, 'main').find((d) => d.name === name)!;
    const r = await def.handler(args as never, { signal: new AbortController().signal });
    const t = T(r);
    seen.push(t);
    return t;
  };

  test('Keychain items use the test prefix; API objects carry metadata only', async () => {
    expect(KEYCHAIN_PREFIX).toMatch(/^ai\.maeve\.test-/);
    const l = await ctx.vault.createLogin({ label: 'Fake site', domains: [ORIGIN], username: 'owner@maeve.test', password: PW, totp: TOTP_SECRET });
    const l2 = await ctx.vault.createLogin({ label: 'Other account', domains: ['otherbank.example'], username: 'x', password: PW2 });
    created.push(serviceOf('login', l.id), serviceOf('login', l2.id));
    expect(JSON.stringify(ctx.vault.list())).not.toMatch(new RegExp(SECRETS.map((s) => s.replace(/[!]/g, '\\$&')).join('|')));
    expect(l.username_hint).toBe('ow•••@maeve.test');
    expect((await ctx.vault.revealLogin(l.id)).password).toBe(PW);
    expect(Bun.spawnSync(['security', 'find-generic-password', '-s', serviceOf('login', l.id), '-a', 'maeve'], { stdout: 'ignore', stderr: 'ignore' }).exitCode).toBe(0);
  });

  test('one-step login: Core fills, the model sees "Signed in" and never the password (even when the site echoes it)', async () => {
    await ctx.browser.ensureRunning();
    await nav(`${ORIGIN}/one`);
    const out = await tool('login_with_saved_password', { site_or_label: 'Fake site' });
    expect(out).toMatch(/^Signed in to 127\.0\.0\.1/);
    expect(got.at(-1)).toMatchObject({ path: '/welcome', email: 'owner@maeve.test', password: PW });
    const after = await snapshot();
    expect(after).toContain('Welcome back');
    expect(after).not.toContain(PW);
    expect(after).toContain('••••••');
  }, 90_000);

  test('a value the model itself puts in a password field is masked in its own snapshot', async () => {
    await nav(`${ORIGIN}/one`);
    const snap = await snapshot();
    const ref = /textbox "Password" \[ref=(\w+)\]/.exec(snap)![1]!;
    const typed = await model((call) => call('browser_type', { element: 'Password', target: ref, text: 'not-a-saved-one' }));
    seen.push(typed);
    expect(await snapshot()).toMatch(/textbox "Password"[^\n]*: ••••••/);
  }, 60_000);

  test('two-step login with TOTP (email → Next → password → 6-digit code)', async () => {
    await nav(`${ORIGIN}/two`);
    const out = await tool('login_with_saved_password', { site_or_label: '127.0.0.1' });
    expect(out).toMatch(/^Signed in to/);
    expect(got.at(-1)!.path).toBe('/two/done');
    expect(await snapshot()).toContain('Page Title: Inbox');
  }, 90_000);

  test('phishing origin: nothing is typed, the tool says the page is not the saved site', async () => {
    const before = got.length;
    await nav(`${PHISH}/one`);
    const out = await tool('login_with_saved_password', { site_or_label: 'Fake site' });
    expect(out).toMatch(/page is localhost, not 127\.0\.0\.1/);
    expect(got.length).toBe(before);
  }, 60_000);

  test('no saved login: one input card, the owner types it, it is saved and used', async () => {
    const answer = new Promise<void>((resolve) => {
      const off = bus.subscribe((f) => {
        if (f.type !== 'input.requested') return;
        off();
        const input = f.data as { id: string; title: string };
        expect(input.title).toBe('Sign in to localhost once');
        setTimeout(() => { ctx.approvals.resolveInput(input.id, { USERNAME: 'learned@maeve.test', PASSWORD: LEARNED }); resolve(); }, 50);
      });
    });
    await nav(`${PHISH}/one`); // localhost has no saved login of its own
    const out = await tool('login_with_saved_password', { site_or_label: '' });
    await answer;
    expect(out).toMatch(/^Signed in to localhost/);
    expect(got.at(-1)).toMatchObject({ email: 'learned@maeve.test', password: LEARNED });
    const learned = ctx.vault.list().logins.find((l) => l.source === 'learned')!;
    created.push(serviceOf('login', learned.id));
    expect(learned.domains).toEqual(['localhost']);
  }, 90_000);

  test('card fill at checkout: Core types it, the model clicks Place order, the number never reaches the model', async () => {
    const card = await ctx.vault.createCard({ cardholder: 'Maeve Owner', number: CARD, exp: '4/31', cvc: CVC });
    created.push(serviceOf('card', card.id));
    expect(card).toMatchObject({ brand: 'Visa', last4: '4242', exp: '04/2031' });
    await nav(`${ORIGIN}/checkout`);
    const out = await tool('fill_saved_card', {});
    expect(out).toMatch(/^Filled Visa ending 4242/);
    expect(ctx.approvals.grantsFor('main').some((g) => g.kind === 'MONEY' && g.host === `127.0.0.1:${site.port}`)).toBe(true); // one card per purchase
    const snap = await snapshot();
    const ref = /button "Place order" \[ref=(\w+)\]/.exec(snap)![1]!;
    seen.push(await model((call) => call('browser_click', { element: 'Place order', target: ref })));
    expect(got.at(-1)).toMatchObject({ path: '/paid', name: 'Maeve Owner', number: CARD, exp: '04/31', cvc: CVC });
  }, 90_000);

  test('CSV import: duplicates skipped, summary line', async () => {
    const csv = `Title,URL,Username,Password,Notes,OTPAuth\nFake site,${ORIGIN}/,owner@maeve.test,x1y2z3w4,,\nNew,https://new.example/,me,newpass99,,\nNew again,https://www.new.example/login,me,newpass99,,\n`;
    const r = await ctx.vault.importCsv(csv);
    expect(r).toMatchObject({ format: 'Apple Passwords', imported: 1, duplicates: 2 }); // Fake site exists; new.example twice
    for (const l of ctx.vault.list().logins) created.push(serviceOf('login', l.id));
  });

  test('no stored value in anything the model saw, the bus, the DB, logs or Playwright output files', async () => {
    const files = (dir: string): string[] => { try { return readdirSync(dir, { recursive: true }).map((n) => join(dir, String(n))).filter((p) => statSync(p).isFile()); } catch { return []; } };
    const blobs = [...seen, JSON.stringify(frames), ...['vault_logins', 'vault_cards', 'audit', 'messages', 'inputs', 'settings'].map((t) => JSON.stringify(db.query(`SELECT * FROM ${t}`).all())),
      ...files(wsPath('logs')).map((p) => readFileSync(p, 'utf8')), ...files(wsPath('browser-out')).map((p) => readFileSync(p, 'utf8'))];
    for (const s of SECRETS) for (const b of blobs) expect(b.includes(s)).toBe(false);
    for (const l of ctx.vault.list().logins) ctx.vault.deleteLogin(l.id);
    for (const c of ctx.vault.list().cards) ctx.vault.deleteCard(c.id);
    for (const s of created) expect(Bun.spawnSync(['security', 'find-generic-password', '-s', s, '-a', 'maeve'], { stdout: 'ignore', stderr: 'ignore' }).exitCode).not.toBe(0);
    await ctx.tools.playwright.stop();
  }, 60_000);
});
