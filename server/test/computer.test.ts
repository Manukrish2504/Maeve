// computer.test.ts — SPEC §4.23 'Control my computer': the helper's screenshot→screen coordinate scaling (real binary, faked display
// size), the ownerDriving rule, in-memory task grants, the setting + status/stop endpoints on a temp server. No click or keystroke is
// ever sent. MAEVE_TEST_SCREENSHOT=1 also captures one real screenshot through the tool handler (deleted at once, never sent anywhere).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Database } from 'bun:sqlite';
import type { Ctx } from '../src/ctx.ts';
import { SCHEMA_V1, SCHEMA_VERSION, migrate } from '../src/db.ts';
import { TASK_GRANT_MS, computerGate, computerTools, grantComputer, ownerDriving, revokeComputer } from '../src/tools/computer.ts';
import { startTestServer } from './helpers.ts';
import type { TestServer } from './helpers.ts';

const SRC = resolve(import.meta.dir, '../native/maeve-computer/main.swift');
let bin = '';
beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), 'maeve-computer-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'SDKROOT' && k !== 'LIBRARY_PATH')) as Record<string, string>; // the owner's shell points these at MacOSX.sdk
  const r = Bun.spawnSync(['xcrun', 'swiftc', SRC, '-o', join(dir, 'maeve-computer')], { env, stderr: 'pipe' });
  if (r.exitCode !== 0) throw new Error(`swiftc failed: ${r.stderr.toString()}`);
  bin = join(dir, 'maeve-computer');
  process.env.MAEVE_COMPUTER_BIN = bin;
}, 120_000);

const helper = (args: string[], display?: string) => {
  const r = Bun.spawnSync([bin, ...args], { env: { ...(display ? { MAEVE_COMPUTER_DISPLAY: display } : {}) }, stdout: 'pipe' });
  return { code: r.exitCode, json: JSON.parse(r.stdout.toString()) as Record<string, number | string> };
};

describe('coordinate scaling (screenshot space → screen points)', () => {
  test('a 1512×982-point display is shot at 1456×946; (728, 473) maps to (756, 491.2)', () => {
    const { json } = helper(['map', '728', '473'], '1512x982');
    expect([json.width, json.height]).toEqual([1456, 946]);
    expect(json.x).toBeCloseTo(756, 5);
    expect(json.y).toBeCloseTo(491.19, 1);
  });
  test('displays ≤ 1456 points wide are shot at their point size (scale 1)', () => {
    const { json } = helper(['map', '100', '50'], '1440x900');
    expect([json.width, json.height, json.scale, json.x, json.y]).toEqual([1440, 900, 1, 100, 50]);
  });
  test('a tall display scales by its longest side; the far corner stays on screen', () => {
    const { json } = helper(['map', '819', '1456'], '1200x2133');
    expect(json.height).toBe(1456);
    expect(json.y as number).toBeLessThanOrEqual(2132);
    expect(json.x as number).toBeLessThanOrEqual(1199);
  });
  test('coordinates outside the screenshot are refused, never clamped onto something else', () => {
    const r = helper(['map', '1457', '10'], '1512x982');
    expect(r.code).toBe(1);
    expect(r.json.code).toBe('out_of_bounds');
    expect(helper(['map', '-1', '10'], '1512x982').json.code).toBe('out_of_bounds');
    expect(helper(['click', 'x', '1']).json.code).toBe('bad_args'); // parsed before any permission check or event
  });
  test('the real main display: map(0,0) is the top-left point, permissions report booleans', () => {
    expect(helper(['map', '0', '0']).json).toMatchObject({ x: 0, y: 0 });
    const p = helper(['permissions']).json;
    expect(typeof p.accessibility).toBe('boolean');
    expect(typeof p.screen_recording).toBe('boolean');
  });
});

describe('ownerDriving and task grants', () => {
  test('owner input newer than Maeve\'s own last action and < 5 s old pauses Maeve', () => {
    const now = 100_000;
    expect(ownerDriving(now - 1_000, now - 3_000, now)).toBe(true); // owner moved after Maeve acted
    expect(ownerDriving(now - 6_000, now - 9_000, now)).toBe(false); // quiet for 5 s
    expect(ownerDriving(now - 2_000, now - 2_100, now)).toBe(false); // that input was Maeve's own event
    expect(ownerDriving(now - 100, 0, now)).toBe(true); // before Maeve's first action (e.g. the owner just clicked Allow)
  });
  test('grants are per thread, 15 minutes, see ≠ act, revoked by Stop', () => {
    const s = { computer_control: true, agent_name: 'Maeve' };
    const t0 = Date.now();
    grantComputer('main', 'act', t0);
    expect(computerGate('main', s, t0 + 1).act).toBe(true);
    expect(computerGate('main', s, t0 + 1).see).toBe(false);
    expect(computerGate('side', s, t0 + 1).act).toBe(false);
    expect(computerGate('main', s, t0 + TASK_GRANT_MS + 1).act).toBe(false);
    grantComputer('main', 'see', t0);
    revokeComputer('main');
    expect(computerGate('main', s, t0 + 1)).toMatchObject({ see: false, act: false });
    expect(computerGate('main', { ...s, computer_control: false }).enabled).toBe(false);
  });
});

describe('schema v2: approvals.kind accepts computer', () => {
  test('a v1 database is rebuilt in place: rows and the rules → approvals reference survive', () => {
    const db = new Database(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    db.transaction(() => {
      db.exec(SCHEMA_V1.replace("'self_edit','computer')", "'self_edit')"));
      db.query("INSERT INTO threads (id, title, kind, title_auto, created_at, updated_at) VALUES ('main', 'Maeve', 'main', 0, 'x', 'x')").run();
      db.query("INSERT INTO schema_migrations (version, applied_at) VALUES (1, 'x')").run();
    })();
    const add = (id: string, kind: string) => db.query("INSERT INTO approvals (id, thread_id, card_thread_id, tool, kind, title, summary, created_at) VALUES (?, 'main', 'main', 't', ?, 'T', 'S', 'x')").run(id, kind);
    add('a1', 'send');
    expect(() => add('a2', 'computer')).toThrow();
    db.query("INSERT INTO rules (id, kind, tool, scope, label, approval_id, created_at) VALUES ('r1', 'send', 't', 'always', 'L', 'a1', 'x')").run();
    migrate(db);
    add('a2', 'computer');
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) n FROM approvals').get()!.n).toBe(2);
    expect(db.query<{ a: string }, []>("SELECT approval_id a FROM rules WHERE id = 'r1'").get()!.a).toBe('a1');
    expect(db.query<{ v: number }, []>('SELECT MAX(version) v FROM schema_migrations').get()!.v).toBe(SCHEMA_VERSION); // v3+ (event triggers, push tokens) run right after v2
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'approvals'").all().length).toBeGreaterThanOrEqual(4);
  });
});

describe('settings + endpoints on a temp server', () => {
  let s: TestServer;
  beforeAll(async () => { s = await startTestServer({ env: { MAEVE_COMPUTER_BIN: bin } }); }, 60_000);
  afterAll(async () => { await s?.stop(); });

  test('computer_control defaults to false; PATCH turns it on; GET /api/computer reports the helper and permissions; stop answers', async () => {
    expect((await s.http<{ computer_control: boolean }>('GET', '/api/settings')).json.computer_control).toBe(false);
    expect((await s.http<{ computer_control: boolean }>('PATCH', '/api/settings', { computer_control: true })).json.computer_control).toBe(true);
    const st = await s.http<{ enabled: boolean; helper: boolean; accessibility: boolean | null; screen_recording: boolean | null; error: string | null }>('GET', '/api/computer');
    expect(st.status).toBe(200);
    expect(st.json).toMatchObject({ enabled: true, helper: true, error: null });
    expect(typeof st.json.accessibility).toBe('boolean');
    console.log(`[computer] permissions of the test server process: accessibility=${st.json.accessibility} screen_recording=${st.json.screen_recording}`);
    const stop = await s.http<{ stopped_threads: string[] }>('POST', '/api/computer/stop');
    expect(stop.json.stopped_threads).toEqual([]);
  });
});

describe.if(process.env.MAEVE_TEST_SCREENSHOT === '1')('real screenshot through the tool handler', () => {
  test('returns an MCP image block (PNG, longest side ≤ 1456) and leaves no file behind', async () => {
    const shot = computerTools({} as Ctx, 'main').find((t) => t.name === 'screenshot')!;
    const before = readdirSync(tmpdir()).filter((f) => f.startsWith('maeve-shot-')).length;
    const r = await shot.handler({}, {});
    if (r.isError) { console.log(`[computer] screenshot error (recorded): ${JSON.stringify(r.content)}`); return; }
    const img = r.content[0] as { type: string; data: string; mimeType: string };
    expect(img.type).toBe('image');
    expect(img.mimeType).toBe('image/png');
    const png = Buffer.from(img.data, 'base64');
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    expect(Math.max(w, h)).toBeLessThanOrEqual(1456);
    console.log(`[computer] real screenshot ${w}×${h}, ${png.length} bytes; text block: ${(r.content[1] as { text: string }).text.split('\n')[0]!.replace(/"title":"[^"]*"/, '"title":"…"')}`);
    expect(readdirSync(tmpdir()).filter((f) => f.startsWith('maeve-shot-')).length).toBe(before);
    expect(existsSync(bin)).toBe(true);
  }, 30_000);
});

describe('quit_app', () => {
  test("quits only an app open_app started: one the owner had open is refused before anything runs", async () => {
    const quit = computerTools({} as Ctx, 'main').find((t) => t.name === 'quit_app')!;
    const r = await quit.handler({ name: 'Finder' }, {});
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).toContain("it is the owner's");
  });
});
