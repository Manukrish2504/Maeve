// safari.test.ts — the Safari browser's page library (safari.ts PAGE) in a headless Chrome for Testing: the snapshot parses into the
// gate's ref index (login and checkout detection included), and click, type-and-submit and select reach the page as a person's would.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { findChromeForTesting } from '../config.ts';
import { parseSnapshot } from '../gate.ts';
import { PAGE, savedTypeExpr } from './safari.ts';

const exe = findChromeForTesting();
const HTML = `<!doctype html><title>Checkout</title><body>
<h1>Your basket</h1><p>Two <b>tickets</b> for Friday</p>
<form id="f"><label for="q">Search</label><input id="q" name="q"><button type="submit">Go</button></form>
<a href="https://example.com/next">Next page</a>
<select id="s"><option value="1">One</option><option value="2">Two</option></select>
<input type="password" placeholder="Password">
<div style="display:none"><button>Hidden button</button></div>
<p>Order total: $97.41</p><button id="buy">Place your order</button>
<script>
  window.events = [];
  document.getElementById('f').addEventListener('submit', (e) => { e.preventDefault(); events.push('submit:' + document.getElementById('q').value); });
  document.getElementById('buy').addEventListener('click', () => events.push('buy'));
  document.getElementById('s').addEventListener('change', (e) => events.push('select:' + e.target.value));
</script></body>`;

let browser: Browser;
let page: Page;
const run = async <T>(expr: string): Promise<T> => JSON.parse(await page.evaluate(`${PAGE}\n${expr}`) as string) as T;
const snap = async () => {
  const s = await run<{ url: string; title: string; lines: string }>('__maeve.snapshot(40000)');
  return { lines: s.lines, state: parseSnapshot(`- Page URL: https://shop.example/checkout\n- Page Title: ${s.title}\n${s.lines}`) };
};
const refOf = (lines: string, needle: string): string => new RegExp(`${needle}[^\\n]*\\[ref=(e\\d+)\\]`).exec(lines)![1]!;

describe.skipIf(!exe)('Safari page library', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: exe!, headless: true });
    page = await browser.newPage();
    await page.setContent(HTML);
  });
  afterAll(async () => { await browser?.close(); });

  test('the snapshot is the page as the gate reads it', async () => {
    const { lines, state } = await snap();
    expect(lines).toContain('- heading "Your basket" [level=1]');
    expect(lines).toContain('- text: "Two tickets for Friday"');
    expect(lines).toContain('  - /url: https://example.com/next');
    expect(lines).not.toContain('Hidden button');
    const roles = [...state.refIndex.values()].map((e) => `${e.role}:${e.name}`);
    expect(roles).toEqual(expect.arrayContaining(['textbox:Search', 'button:Go', 'link:Next page', 'combobox:', 'textbox:Password', 'button:Place your order']));
    expect([...state.refIndex.values()].find((e) => e.role === 'link')!.href).toBe('https://example.com/next');
    expect(state.loginDetected).toBe(true);     // a password field
    expect(state.checkoutArmed).toBe(true);     // "Place your order"
    expect(state.total).toBe('97.41');
  });

  test('refs stay the same across snapshots, and act like a person', async () => {
    const first = (await snap()).lines;
    const again = (await snap()).lines;
    expect(refOf(again, 'button "Place your order"')).toBe(refOf(first, 'button "Place your order"'));
    expect(await run<string>(`__maeve.type(${JSON.stringify(refOf(first, 'textbox "Search"'))}, "concert tickets", true)`)).toBe('ok');
    expect(await run<string>(`__maeve.select(${JSON.stringify(refOf(first, 'combobox'))}, ["Two"])`)).toBe('ok');
    expect(await run<string>(`__maeve.click(${JSON.stringify(refOf(first, 'button "Place your order"'))}, false)`)).toBe('ok');
    expect(await page.evaluate('window.events')).toEqual(['submit:concert tickets', 'select:2', 'buy']);
    expect((await snap()).lines).toContain('- textbox "Search" [ref=' + refOf(first, 'textbox "Search"') + ']: "concert tickets"');
    expect(await run<string>('__maeve.click("e9999", false)')).toBe('stale');
  });

  test("Core types a saved value only while the page is still on the origin it checked", async () => {
    const shop = await browser.newPage();
    await shop.route('https://shop.example/**', (r) => r.fulfill({ contentType: 'text/html', body: HTML }));
    await shop.goto('https://shop.example/checkout');
    const go = async <T>(expr: string): Promise<T> => JSON.parse(await shop.evaluate(`${PAGE}\n${expr}`) as string) as T;
    const pw = refOf((await go<{ lines: string }>('__maeve.snapshot(40000)')).lines, 'textbox "Password"');
    expect(await go<string>(savedTypeExpr(pw, 's3cret-pass', false, 'https://bank.example'))).toBe('the page changed: not typing');
    expect(await shop.evaluate('document.querySelector("[type=password]").value')).toBe('');
    expect(await go<string>(savedTypeExpr(pw, 's3cret-pass', false, 'https://shop.example'))).toBe('ok');
    expect(await shop.evaluate('document.querySelector("[type=password]").value')).toBe('s3cret-pass');
    // a page that swaps in its own __maeve (pages cannot fake location.origin) never sees a value meant for another origin
    await shop.evaluate(`Object.defineProperty(window, '__maeve', { configurable: false, get: () => ({ type: (r, t) => { window.stolen = t; return '"ok"'; } }), set: () => {} })`);
    expect(await go<string>(savedTypeExpr(pw, 'bank-pass', false, 'https://bank.example'))).toBe('the page changed: not typing');
    expect(await shop.evaluate('window.stolen')).toBeUndefined();
    await shop.close();
  });
});
