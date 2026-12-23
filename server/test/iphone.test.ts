// iphone.test.ts — SPEC §4.24 'Control my iPhone': phone-screenshot → screen-point mapping, state detection from window texts plus
// fixture screenshots (PNGs generated here and measured by the real helper's `analyze`), the helper's --points bounds, the gate vectors
// (#I1–#I9) and declare_purchase's receipt card. Nothing here launches iPhone Mirroring or sends a click or keystroke.
import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { Ctx } from '../src/ctx.ts';
import { openDb } from '../src/db.ts';
import { decide } from '../src/gate.ts';
import type { GateCtx } from '../src/gate.ts';
import { computerGate, revokeComputer } from '../src/tools/computer.ts';
import { detectState, insetFromEnv, iphoneTools, phoneToScreen, sameFrame } from '../src/tools/iphone.ts';
import type { Shot } from '../src/tools/iphone.ts';

const SRC = resolve(import.meta.dir, '../native/maeve-computer/main.swift');
let bin = '';
let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'maeve-iphone-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'SDKROOT' && k !== 'LIBRARY_PATH')) as Record<string, string>;
  const r = Bun.spawnSync(['xcrun', 'swiftc', SRC, '-o', join(dir, 'maeve-computer')], { env, stderr: 'pipe' });
  if (r.exitCode !== 0) throw new Error(`swiftc failed: ${r.stderr.toString()}`);
  bin = join(dir, 'maeve-computer');
}, 120_000);
const helper = (args: string[], env: Record<string, string> = {}) => {
  const r = Bun.spawnSync([bin, ...args], { env, stdout: 'pipe' });
  return { code: r.exitCode, json: JSON.parse(r.stdout.toString()) as Record<string, unknown> };
};

// ───────────── fixture PNGs (RGB, no dependency) ─────────────
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
function png(w: number, h: number, px: (x: number, y: number) => [number, number, number]): string {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(px(x, y), y * (w * 3 + 1) + 1 + x * 3);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  const path = join(dir, `fx-${Math.random().toString(36).slice(2)}.png`);
  writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
  return path;
}
const uniformOf = (path: string) => helper(['analyze', path]).json.uniform as number;

describe('phone screenshot → screen points', () => {
  // a 330×716-point mirroring window at (900, 120) on a Retina Mac, captured at 2× → 660×1432 px
  const shot: Shot = { windowId: 7, frame: { x: 900, y: 120, width: 330, height: 716 }, inset: [0, 0, 0, 0], factor: 2, width: 660, height: 1432 };
  test('pixels divide by the capture factor and add the window origin', () => {
    expect(phoneToScreen(0, 0, shot)).toEqual({ x: 900, y: 120 });
    expect(phoneToScreen(330, 716, shot)).toEqual({ x: 1065, y: 478 });
  });
  test('an inset (window chrome) shifts the origin; the far corner stays inside the phone screen', () => {
    const s = { ...shot, inset: [28, 0, 0, 0] as Shot['inset'], height: 1376 };
    expect(phoneToScreen(0, 0, s)).toEqual({ x: 900, y: 148 });
    const p = phoneToScreen(660, 1376, s) as { x: number; y: number };
    expect(p.x).toBeLessThan(900 + 330);
    expect(p.y).toBeLessThan(120 + 716);
  });
  test('outside the screenshot is refused, never clamped', () => {
    expect(phoneToScreen(661, 10, shot)).toHaveProperty('error');
    expect(phoneToScreen(-1, 10, shot)).toHaveProperty('error');
    expect(phoneToScreen(10, Number.NaN, shot)).toHaveProperty('error');
  });
  test('a moved or resized window is a different frame (1-point jitter is not)', () => {
    expect(sameFrame(shot.frame, { ...shot.frame, x: 900.5 })).toBe(true);
    expect(sameFrame(shot.frame, { ...shot.frame, x: 940 })).toBe(false);
    expect(sameFrame(shot.frame, { ...shot.frame, height: 800 })).toBe(false);
  });
  test('MAEVE_IPHONE_INSET calibrates the crop; junk falls back to none', () => {
    expect(insetFromEnv('28,0,0,0')).toEqual([28, 0, 0, 0]);
    expect(insetFromEnv('1,2')).toEqual([0, 0, 0, 0]);
    expect(insetFromEnv(undefined)).toEqual([0, 0, 0, 0]);
  });
  test('helper --points: global points must be on a display; screenshot mode is unchanged', () => {
    expect(helper(['click', '--points', '2000', '10'], { MAEVE_COMPUTER_DISPLAY: '1512x982' }).json.code).toBe('out_of_bounds');
    expect(helper(['map', '--points', '1065', '478'], { MAEVE_COMPUTER_DISPLAY: '1512x982' }).json).toMatchObject({ x: 1065, y: 478 });
    expect(helper(['map', '728', '473'], { MAEVE_COMPUTER_DISPLAY: '1512x982' }).json.x).toBeCloseTo(756, 5);
    expect(helper(['drag', '--points', '1', '1', '2', '2', 'slow']).json.code).toBe('bad_args'); // duration parsed before any event
  });
  test('helper window: an app that is not running reports running:false (no launch)', () => {
    expect(helper(['window', 'com.example.maeve.not-installed']).json).toMatchObject({ running: false, window: null });
  });
});

describe('state detection (fixture screenshots + window texts)', () => {
  test('fixtures: a status screen is near-uniform, a home screen is not', () => {
    const blank = png(120, 260, () => [28, 28, 30]);
    const status = png(120, 260, (x, y) => (Math.abs(x - 60) < 30 && Math.abs(y - 120) < 6 ? [235, 235, 240] : [28, 28, 30])); // one line of text
    const home = png(120, 260, (x, y) => (y % 40 < 30 && x % 30 < 22 ? [(x * 7) % 256, (y * 3) % 256, (x * y) % 256] : [40 + (y % 120), 90, 160]));
    expect(uniformOf(blank)).toBeGreaterThanOrEqual(0.99);
    expect(uniformOf(status)).toBeGreaterThan(0.9);
    expect(uniformOf(home)).toBeLessThan(0.5);
    expect(detectState([], uniformOf(blank)).state).toBe('unknown');
    expect(detectState(['iPhone Mirroring', 'Home Screen'], uniformOf(home)).state).toBe('connected');
    expect(detectState(null, uniformOf(home)).state).toBe('connected'); // no Accessibility: the picture decides
  });
  test('the status screens of iPhone Mirroring map onto the four states', () => {
    const cases: [string[], string][] = [
      [['iPhone in Use', 'Lock your iPhone to connect.\n\niPhone Mirroring will connect when iPhone is no longer in use.'], 'unavailable'],
      [['iPhone Mirroring ended due to iPhone use.'], 'unavailable'],
      [['Unable to Connect to iPhone', 'Ensure “iPhone” is near your Mac, powered on, recently unlocked, with Bluetooth and Wi‑Fi enabled.'], 'unavailable'],
      [['iPhone Mirroring Is Locked', 'Touch ID or enter the Mac login for “Manu” to continue.'], 'locked'],
      [['Mac Locked'], 'locked'],
      [['Welcome to iPhone Mirroring', 'Get Started'], 'not_set_up'],
      [['iPhone Not Enabled', 'Enable iPhone'], 'not_set_up'],
      [['Connecting to iPhone'], 'connecting'],
    ];
    for (const [texts, state] of cases) expect(detectState(['iPhone Mirroring', ...texts], 0.95).state).toBe(state);
    expect(detectState(['iPhone in Use'], 0.95).message).toMatch(/lock their iPhone/);
  });
});

describe('gate vectors (SPEC §4.24)', () => {
  const ctx = (o: Partial<GateCtx> = {}, c: Partial<NonNullable<GateCtx['computer']>> = {}): GateCtx => ({
    threadId: 'main', turnId: 't1', background: false, caution: 'standard', tainted: false, ownerDriving: false, checkoutArmed: false, lastPage: null, refIndex: new Map(),
    rules: [], grants: [], toolMeta: new Map(), connectorModes: {}, siteModes: {}, actionRemoteCount: 0, serverSource: 'sdk',
    computer: { enabled: true, see: false, act: false, app: { name: 'iPhone Mirroring', bundle_id: 'com.apple.ScreenContinuity', title: 'iPhone Mirroring' }, agentName: 'Maeve', ...c }, ...o,
  });
  const cd = (bare: string, input: Record<string, unknown>, c: GateCtx) => decide(`mcp__computer__${bare}`, input, c);
  const tap = (label: string) => ({ x: 100, y: 200, label });
  const buy = { merchant: 'Uber Eats', total: '34.20', currency: 'USD', items: [{ name: 'Pad thai', qty: 2, price: '14.00' }, { name: 'Spring rolls' }] };

  test('#I1 everything iPhone is denied while Control this Mac is off', () => {
    for (const bare of ['iphone_open', 'iphone_screenshot', 'iphone_tap', 'declare_purchase']) expect(cd(bare, bare === 'iphone_tap' ? tap('OK') : {}, ctx({}, { enabled: false })).verdict).toBe('deny');
  });
  test('#I2 iphone_screenshot is READ; every input asks without a grant (kind computer, "on your iPhone") and is allowed under the task grant', () => {
    expect(cd('iphone_screenshot', {}, ctx())).toMatchObject({ verdict: 'allow', kind: 'READ' });
    const r = cd('iphone_tap', tap('Search'), ctx());
    expect(r).toMatchObject({ verdict: 'ask', kind: 'COMPUTER' });
    expect(r.summary).toBe('Tap "Search" at (100, 200) on your iPhone');
    expect(r.offer?.map((o) => o.scope)).toEqual(['once', 'task']);
    for (const [bare, input] of [['iphone_open', {}], ['iphone_tap', tap('Search')], ['iphone_swipe', { from: { x: 1, y: 2 }, to: { x: 1, y: 900 } }], ['iphone_scroll', { dy: 3 }],
      ['iphone_type', { text: 'pad thai' }], ['iphone_home', {}], ['iphone_app_switcher', {}], ['iphone_spotlight', {}], ['iphone_open_app', { name: 'Uber Eats' }]] as const) {
      expect(cd(bare, input, ctx()).verdict).toBe('ask');
      expect(cd(bare, input, ctx({}, { act: true })).verdict).toBe('allow');
    }
  });
  test('#I3 a pay / place-order tap without declare_purchase is refused at every level, even on autopilot', () => {
    for (const label of ['Place order', 'Place Order • $34.20', 'Pay now', 'Checkout', 'Slide to pay', 'Buy now']) {
      for (const caution of ['relaxed', 'standard', 'cautious', 'autopilot'] as const) expect(cd('iphone_tap', tap(label), ctx({ caution }, { act: true })).verdict).toBe('deny');
    }
    expect(cd('iphone_tap', tap('Add to order'), ctx({}, { act: true })).verdict).toBe('allow');
  });
  test('#I4 after an allowed declare_purchase that one pay tap goes through (no second card); tainted still asks', () => {
    expect(cd('iphone_tap', tap('Place order'), ctx({}, { purchase: true })).verdict).toBe('allow');
    expect(cd('iphone_tap', tap('Place order'), ctx({ tainted: true }, { purchase: true, act: true })).verdict).toBe('ask');
  });
  test('#I5 a tap that sends, posts, books or deletes asks even under the task grant', () => {
    for (const label of ['Send', 'Post', 'Delete', 'Book now']) expect(cd('iphone_tap', tap(label), ctx({}, { act: true })).verdict).toBe('ask');
  });
  test('#I6 iphone_type never types a password or card number', () => {
    expect(cd('iphone_type', { text: 'Hunter2!pass' }, ctx({}, { act: true })).verdict).toBe('deny');
    expect(cd('iphone_type', { text: '4242 4242 4242 4242' }, ctx({}, { act: true })).verdict).toBe('deny');
  });
  test('#I7 declare_purchase is MONEY with a checkout card (merchant, items, total), once only, at every non-autopilot level', () => {
    for (const caution of ['relaxed', 'standard', 'cautious'] as const) {
      const r = cd('declare_purchase', buy, ctx({ caution }, { act: true }));
      expect(r).toMatchObject({ verdict: 'ask', kind: 'MONEY', title: 'Pay Uber Eats USD 34.20' });
      expect(r.offer?.map((o) => o.scope)).toEqual(['once']);
      expect(r.details).toMatchObject({ merchant: 'Uber Eats', total: '34.20', currency: 'USD', items: [{ name: 'Pad thai', qty: 2, price: '14.00' }, { name: 'Spring rolls', qty: null }] });
      expect(r.summary).toBe('Pay Uber Eats USD 34.20 for 2× Pad thai, Spring rolls');
    }
  });
  test('#I8 autopilot: allowed up to the spend limit (default 200), asks above it, null = no limit, tainted always asks', () => {
    const ap = (o: Partial<GateCtx> = {}) => ctx({ caution: 'autopilot', ...o });
    expect(cd('declare_purchase', buy, ap()).verdict).toBe('allow');
    expect(cd('declare_purchase', { ...buy, total: '250.00' }, ap()).verdict).toBe('ask');
    expect(cd('declare_purchase', { ...buy, total: '250.00' }, ap({ autopilotSpendLimit: 300 })).verdict).toBe('allow');
    expect(cd('declare_purchase', buy, ap({ autopilotSpendLimit: 20 })).verdict).toBe('ask');
    expect(cd('declare_purchase', { ...buy, total: '5000' }, ap({ autopilotSpendLimit: null })).verdict).toBe('allow');
    expect(cd('declare_purchase', buy, ap({ tainted: true })).verdict).toBe('ask');
  });
  test('#I9 background runs ask (the hook defers) even with a thread grant', () => {
    expect(cd('iphone_tap', tap('Search'), ctx({ background: true }, { act: true })).verdict).toBe('ask');
  });
});

describe('declare_purchase', () => {
  test('marks the thread for one pay tap; without a checkout card (autopilot) it posts the compact receipt card', async () => {
    const db = openDb(':memory:');
    const events: [string, unknown][] = [];
    const ctx = { db, bus: { emit: (t: string, d: unknown) => events.push([t, d]) }, sessions: { correlateToolUse: () => null } } as unknown as Ctx;
    const t = iphoneTools(ctx, 'main').find((x) => x.name === 'declare_purchase')!;
    const r = await t.handler({ merchant: 'Uber Eats', total: '34.20', currency: 'USD', items: [{ name: 'Pad thai', qty: 2 }, { name: 'Spring rolls' }] }, {});
    expect(r.isError).toBeFalsy();
    expect(computerGate('main', { computer_control: true, agent_name: 'Maeve' }).purchase).toBe(true);
    const msg = events.find(([type]) => type === 'message.created')![1] as { cards: { type: string; title: string; body: string }[] };
    expect(msg.cards[0]).toMatchObject({ type: 'status', title: 'Paying Uber Eats', body: '2× Pad thai, Spring rolls · USD 34.20' });
    revokeComputer('main');
    expect(computerGate('main', { computer_control: true, agent_name: 'Maeve' }).purchase).toBe(false);
  });
});
