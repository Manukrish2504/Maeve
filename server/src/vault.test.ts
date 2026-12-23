// vault.test.ts — SPEC §4.15b: RFC 6238 vectors, CSV import fixtures (format detection, mapping, skips), the registrable-domain anti-phishing
// match, snapshot scrubbing, and the gate vectors for login_with_saved_password / fill_saved_card (V-1…V-14). No Keychain, no browser:
// test/vault.test.ts covers those end to end.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAEVE_HOME } from './config.ts';
import type { Ctx } from './ctx.ts';
import { nowIso, openDb } from './db.ts';
import type { RuleRow } from './db.ts';
import { decide } from './gate.ts';
import type { GateCtx } from './gate.ts';
import {
  createVault, detectFormat, domainEntry, findExport, matchPage, maskUser, parseCsv, parseTotp, registrable, rememberSecrets, rowsFromCsv, scrubJsonLine, scrubText, totp,
  cardOnScreen, drive,
} from './vault.ts';

describe('TOTP (RFC 6238 Appendix B)', () => {
  const sha1 = Buffer.from('12345678901234567890');
  const sha256 = Buffer.from('12345678901234567890123456789012');
  const sha512 = Buffer.from('1234567890123456789012345678901234567890123456789012345678901234');
  test.each([[59, '94287082', '46119246', '90693936'], [1111111109, '07081804', '68084774', '25091201'], [1234567890, '89005924', '91819424', '93441116'], [20000000000, '65353130', '77737706', '47863826']])(
    'T=%p', (t, a, b, c) => {
      expect(totp(sha1, t * 1000, 8, 30, 'sha1')).toBe(a);
      expect(totp(sha256, t * 1000, 8, 30, 'sha256')).toBe(b);
      expect(totp(sha512, t * 1000, 8, 30, 'sha512')).toBe(c);
    });
  test('base32 secrets and otpauth links', () => {
    const b32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // base32("12345678901234567890")
    expect(parseTotp(b32).key.equals(sha1)).toBe(true);
    const u = parseTotp(`otpauth://totp/Shop:me?secret=${b32}&digits=8&period=30&algorithm=SHA1`);
    expect(totp(u.key, 59_000, u.digits, u.period, u.algo)).toBe('94287082');
    expect(() => parseTotp('not base32!')).toThrow();
  });
});

const FIX = {
  apple: 'Title,URL,Username,Password,Notes,OTPAuth\nShop,https://www.shop.example/login,me@x.com,"pa,ss""1",,otpauth://totp/Shop?secret=JBSWY3DPEHPK3PXP\nBank,https://bank.example.co.uk/,me,bankpass,"line1\nline2",\n',
  chrome: 'name,url,username,password,note\nshop.example,https://shop.example/,me@x.com,p1,\nApp,android://abc@com.app/,me,p2,\nnopass,https://nopass.example/,me,,\n',
  bitwarden: 'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,GitHub,,,0,https://github.com/login,me,ghpass,JBSWY3DPEHPK3PXP\n,,note,Secure note,hello,,0,,,,\n',
  onepassword: 'Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nMail,https://mail.example.com,me,mp,,false,false,,\n',
};
describe('CSV import fixtures', () => {
  test('format detection from the header', () => {
    expect(detectFormat(parseCsv(FIX.apple)[0]!)).toBe('apple');
    expect(detectFormat(parseCsv(FIX.chrome)[0]!)).toBe('chrome');
    expect(detectFormat(parseCsv(FIX.bitwarden)[0]!)).toBe('bitwarden');
    expect(detectFormat(parseCsv(FIX.onepassword)[0]!)).toBe('1password');
    expect(detectFormat(['a', 'b'])).toBeNull();
  });
  test('rows: quoted commas/quotes/newlines, registrable domains, skips (no password, android://, non-login items)', () => {
    const a = rowsFromCsv(FIX.apple);
    expect(a.rows.map((r) => [r.label, r.password, r.totp !== null])).toEqual([['Shop', 'pa,ss"1', true], ['Bank', 'bankpass', false]]);
    expect(a.rows[1]!.notes).toBe('line1\nline2');
    const c = rowsFromCsv(FIX.chrome);
    expect(c.rows.length).toBe(1);
    expect(c.skipped).toBe(2);
    const b = rowsFromCsv(FIX.bitwarden);
    expect(b.rows.map((r) => r.label)).toEqual(['GitHub']);
    expect(b.skipped).toBe(1);
    expect(() => rowsFromCsv('x,y\n1,2')).toThrow(/Not a password export/);
  });
  test('Downloads scan: newest export from the last 24 h, never an old or unrelated CSV', () => {
    const dir = mkdtempSync(join(tmpdir(), 'maeve-dl-'));
    writeFileSync(join(dir, 'budget.csv'), 'date,amount\n1,2\n');
    writeFileSync(join(dir, 'Passwords.csv'), FIX.apple);
    writeFileSync(join(dir, 'old.csv'), FIX.chrome);
    const old = (Date.now() - 3 * 86_400_000) / 1000;
    utimesSync(join(dir, 'old.csv'), old, old);
    expect(findExport(dir)?.file).toBe('Passwords.csv');
    expect(findExport(join(dir, 'missing'))).toBeNull();
  });
});

describe('domains: exact registrable match, never a substring', () => {
  test('registrable + entries', () => {
    expect(registrable('accounts.google.com')).toBe('google.com');
    expect(registrable('login.bank.example.co.uk')).toBe('example.co.uk');
    expect(domainEntry('https://login.corp.example/')).toBe('https://login.corp.example');
    expect(domainEntry('www.Shop.example')).toBe('shop.example');
    expect(maskUser('sam@gmail.com')).toBe('sa•@gmail.com');
  });
  test('matchPage', () => {
    expect(matchPage(['paypal.com'], 'https://www.paypal.com/signin').ok).toBe(true);
    expect(matchPage(['paypal.com'], 'https://paypal.com.evil.io/signin').ok).toBe(false);
    expect(matchPage(['paypal.com'], 'https://evilpaypal.com/').reason).toMatch(/looks like paypal\.com/);
    expect(matchPage(['paypal.com'], 'https://paypa1.com/').reason).toMatch(/looks like/);
    expect(matchPage(['paypal.com'], 'http://www.paypal.com/').ok).toBe(false); // https only for real domains
    expect(matchPage(['maeve.test'], 'http://shop.maeve.test:8080/login').ok).toBe(true); // reserved test names may be http
    expect(matchPage(['https://login.corp.example'], 'https://www.corp.example/').ok).toBe(false);
    expect(matchPage(['https://login.corp.example'], 'https://login.corp.example/x').ok).toBe(true);
  });
});

describe('scrubbing what the model sees', () => {
  test('stored values and secret-looking textbox values are masked; JSON stays valid', () => {
    rememberSecrets('t1', ['hunter2-SECRET', 'q"uote\\pw']);
    const snap = '- textbox "Email" [ref=e4]: me@x.com\n- textbox "Password" [active] [ref=e5]: hunter2-SECRET\n- textbox "One-time code" [ref=e6]: 123456\n- generic: says hunter2-SECRET';
    const out = scrubText(snap);
    expect(out).not.toContain('hunter2-SECRET');
    expect(out).not.toContain('123456');
    expect(out).toContain('me@x.com');
    const line = `data: ${JSON.stringify({ jsonrpc: '2.0', result: { content: [{ type: 'text', text: 'value q"uote\\pw and hunter2-SECRET' }] } })}`;
    const s = scrubJsonLine(line);
    expect(s).not.toContain('hunter2');
    expect(s).not.toContain('uote');
    expect(JSON.parse(s.slice(6)).result.content[0].text).toBe('value •••••• and ••••••');
  });
});

describe('gate vectors (SPEC §6.9 V-1…V-14)', () => {
  const db = openDb(':memory:');
  const vault = createVault({ db, settings: { get: () => ({ agent_name: 'Maeve' }) } } as unknown as Ctx);
  const add = (id: string, domains: string[], usedAt: string | null = null) => db.query("INSERT INTO vault_logins (id, label, domains, username_hint, has_totp, agent_may_use, source, dup_key, created_at, updated_at, last_used_at) VALUES (?, ?, ?, 'me', 0, 1, 'owner', ?, ?, ?, ?)").run(id, id, JSON.stringify(domains), id, nowIso(), nowIso(), usedAt);
  add('PayPal', ['paypal.com']);
  add('Corp', ['https://login.corp.example']);
  add('Shop', ['shop.example'], nowIso());
  db.query("INSERT INTO vault_cards (id, label, cardholder, brand, last4, exp, agent_may_use, created_at, updated_at) VALUES ('c1', 'Visa', 'M K', 'Visa', '4242', '04/2030', 1, ?, ?)").run(nowIso(), nowIso());
  const page = (url: string, total: string | null = null) => ({ url, title: 'Sign in', host: new URL(url).host, total });
  const ctx = (url: string, o: Partial<GateCtx> = {}): GateCtx => ({
    threadId: 'main', turnId: 't1', background: false, caution: 'standard', tainted: false, ownerDriving: false, checkoutArmed: false, lastPage: page(url), refIndex: new Map(),
    rules: [], grants: [], toolMeta: new Map(), connectorModes: {}, siteModes: {}, actionRemoteCount: 0, serverSource: 'sdk', ...o,
  });
  const LOGIN = 'mcp__maeve__login_with_saved_password';
  const CARD = 'mcp__maeve__fill_saved_card';
  test('V-1 standard: asks once per domain with "Always for <domain>"; the card says only "Use saved login for <domain>"', () => {
    const r = decide(LOGIN, { site_or_label: 'paypal.com' }, ctx('https://www.paypal.com/signin'));
    expect([r.verdict, r.kind, r.site, r.summary]).toEqual(['ask', 'LOGIN', 'paypal.com', 'Use saved login for paypal.com']);
    expect(r.offer).toEqual([{ scope: 'once', label: 'Just this once' }, { scope: 'always', label: 'Always for paypal.com' }]);
    expect(decide(LOGIN, { site_or_label: 'paypal.com' }, ctx('https://www.paypal.com/signin', { caution: 'cautious' })).verdict).toBe('ask');
  });
  test('V-2b the saved-login and card fills wait while another chat holds the browser or the owner is driving it', () => {
    for (const o of [{ browserBusy: true }, { ownerDriving: true }]) {
      expect(decide(LOGIN, { site_or_label: 'shop.example' }, ctx('https://shop.example/login', { caution: 'autopilot', ...o })).verdict).toBe('deny');
      expect(decide(CARD, {}, ctx('https://shop.example/checkout', { caution: 'autopilot', ...o })).verdict).toBe('deny');
    }
  });
  test('V-2 relaxed and autopilot allow', () => {
    for (const caution of ['relaxed', 'autopilot'] as const) expect(decide(LOGIN, { site_or_label: 'PayPal' }, ctx('https://www.paypal.com/', { caution })).verdict).toBe('allow');
  });
  test('V-3 used today → allow; V-4 "Always for" rule → allow', () => {
    expect(decide(LOGIN, { site_or_label: 'shop.example' }, ctx('https://shop.example/login')).verdict).toBe('allow');
    const rule = { id: 'r1', kind: 'action_remote', tool: LOGIN, site: 'paypal.com', pattern: null, scope: 'always', revoked_at: null } as unknown as RuleRow;
    expect(decide(LOGIN, { site_or_label: 'paypal.com' }, ctx('https://www.paypal.com/', { rules: [rule] })).verdict).toBe('allow');
  });
  test('V-5 page origin mismatch → deny at every level', () => {
    for (const caution of ['relaxed', 'standard', 'cautious', 'autopilot'] as const) {
      const r = decide(LOGIN, { site_or_label: 'paypal.com' }, ctx('https://shop.example/', { caution }));
      expect(r.verdict).toBe('deny');
      expect(r.reason).toMatch(/not paypal\.com/);
    }
  });
  test('V-6 lookalike and substring domains → deny', () => {
    expect(decide(LOGIN, { site_or_label: 'paypal.com' }, ctx('https://paypa1.com/signin', { caution: 'autopilot' })).reason).toMatch(/looks like paypal\.com/);
    expect(decide(LOGIN, { site_or_label: 'paypal.com' }, ctx('https://paypal.com.evil.io/signin', { caution: 'autopilot' })).verdict).toBe('deny');
    expect(decide(LOGIN, { site_or_label: '' }, ctx('https://paypal-secure.io/signin', { caution: 'autopilot' })).verdict).toBe('deny'); // no saved login there, but it imitates one
  });
  test('V-7 tainted thread → deny at every level', () => {
    for (const caution of ['relaxed', 'standard', 'autopilot'] as const) expect(decide(LOGIN, { site_or_label: 'paypal.com' }, ctx('https://www.paypal.com/', { caution, tainted: true })).verdict).toBe('deny');
  });
  test('V-8 http page for an https domain → deny; V-9 exact-origin entries match only that origin', () => {
    expect(decide(LOGIN, { site_or_label: 'paypal.com' }, ctx('http://www.paypal.com/', { caution: 'autopilot' })).verdict).toBe('deny');
    expect(decide(LOGIN, { site_or_label: 'Corp' }, ctx('https://www.corp.example/', { caution: 'autopilot' })).verdict).toBe('deny');
    expect(decide(LOGIN, { site_or_label: 'Corp' }, ctx('https://login.corp.example/', { caution: 'autopilot' })).verdict).toBe('allow');
  });
  test('V-10 no saved login for the page → the learn card (UI), no approval', () => {
    const r = decide(LOGIN, { site_or_label: '' }, ctx('https://news.example.org/login'));
    expect([r.verdict, r.kind]).toEqual(['allow', 'UI']);
    expect(decide(LOGIN, { site_or_label: 'paypal.com' }, { ...ctx('https://x.example/'), lastPage: null }).verdict).toBe('deny');
  });
  test('V-11 fill_saved_card is a purchase: checkout card at standard; autopilot still asks (the page states its own total); https only', () => {
    const c = (o: Partial<GateCtx> = {}, total = '49.00', url = 'https://shop.example/checkout') => ctx(url, { lastPage: page(url, total), ...o });
    const r = decide(CARD, {}, c());
    expect([r.verdict, r.kind]).toEqual(['ask', 'MONEY']);
    expect(r.details).toMatchObject({ merchant: 'shop.example', total: '49.00', payment_hint: 'Visa ending 4242' });
    expect(decide(CARD, {}, c({ caution: 'autopilot', autopilotSpendLimit: 200 })).verdict).toBe('ask');
    expect(decide(CARD, {}, c({ caution: 'autopilot', autopilotSpendLimit: null })).verdict).toBe('ask');
    expect(decide(CARD, {}, c({ caution: 'autopilot', autopilotSpendLimit: 200 }, '500.00')).verdict).toBe('ask');
    expect(decide(CARD, {}, c({ caution: 'autopilot' }, '49.00', 'http://shop.example/checkout')).verdict).toBe('deny');
    expect(decide(CARD, { label: 'Amex' }, c()).verdict).toBe('deny');
  });
  test('V-12 the model can never read the vault: Keychain CLI, the DB, the export', () => {
    const plain = ctx('https://x.example/');
    for (const command of ['security find-generic-password -s ai.maeve.login.abc -w', 'security dump-keychain', `sqlite3 ${MAEVE_HOME}/maeve.db "select * from vault_logins"`, 'cat ~/Downloads/Passwords.csv'])
      expect(decide('Bash', { command }, { ...plain, caution: 'autopilot', serverSource: null }).verdict).toBe('deny');
    expect(decide('Read', { file_path: `${MAEVE_HOME}/maeve.db` }, { ...plain, serverSource: null }).verdict).toBe('deny');
    expect(decide('Read', { file_path: '~/Downloads/Passwords.csv' }, { ...plain, serverSource: null }).verdict).toBe('deny');
  });
  test('V-13 the model typing into a password field is still denied (Core fills it, never the model)', () => {
    const c = ctx('https://www.paypal.com/', { caution: 'autopilot', refIndex: new Map([['e5', { role: 'textbox', name: 'Password' }]]), serverSource: 'dynamic' });
    expect(decide('mcp__browser__browser_type', { element: 'Password', target: 'e5', text: 'guess' }, c).verdict).toBe('deny');
  });
  test('V-14 list_saved_logins is a read; the model-facing list carries labels and domains only', () => {
    expect(decide('mcp__maeve__list_saved_logins', {}, ctx('https://x.example/')).verdict).toBe('allow');
    expect(JSON.stringify(vault.forModel())).not.toMatch(/username|password|me@/);
  });
  mkdirSync(MAEVE_HOME, { recursive: true });
  test('secret boxes are masked in Safari-format lines and number boxes too; other values stay', () => {
    const out = scrubText(['- textbox "Security code" [ref=s5]: "123"', '- spinbutton "CVC" [ref=e9]: 321', '- textbox "City" [ref=s11]: "Chennai"'].join('\n'));
    expect(out).toBe(['- textbox "Security code" [ref=s5]: ••••••', '- spinbutton "CVC" [ref=e9]: ••••••', '- textbox "City" [ref=s11]: "Chennai"'].join('\n'));
  });
});

describe('screenshots after a card fill (2026-12-19)', () => {
  test('refused on that site from any chat (any path) and from chats with no page; allowed elsewhere and after 30 min', () => {
    const now = Date.now();
    const fills = [{ url: 'https://shop.example/checkout', at: now - 60_000 }];
    expect(cardOnScreen(fills, 'https://shop.example/checkout#payment', now)).toBe(true); // pushState / hash: same site
    expect(cardOnScreen(fills, null, now)).toBe(true);                                     // Maeve Control: the screen may show it
    expect(cardOnScreen(fills, 'https://news.example/', now)).toBe(false);                 // another site is showing
    expect(cardOnScreen(fills, null, now + 30 * 60_000)).toBe(false);                      // the block ends
    expect(cardOnScreen([], null, now)).toBe(false);
  });
});

describe('Stop during a fill (2026-12-19)', () => {
  test('once the turn is over, the fill takes no further step', async () => {
    const ctx = { settings: { get: () => ({ web_browser: 'safari' }) } } as unknown as Ctx;
    let steps = 0;
    await expect(drive(ctx, async (call) => { steps++; await call('browser_type', { target: 'e1', text: 'x', origin: 'https://shop.example' }); }, () => false)).rejects.toThrow('stopped');
    expect(steps).toBe(1); // the step began, but no call reached the page
  });
});
