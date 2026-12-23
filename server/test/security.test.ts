// security.test.ts — the network edge of Maeve Core, checked against a real server process on a throwaway workspace.
// The gate itself (what the agent may do) is covered by src/gate.test.ts and src/vault.test.ts; see docs/SECURITY-TESTING.md.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestServer } from './helpers.ts';
import type { TestServer } from './helpers.ts';

let s: TestServer;
const raw = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}): Promise<Response> =>
  fetch(`${s.baseUrl}${path}`, { ...init, headers, tls: { rejectUnauthorized: false } } as RequestInit);

beforeAll(async () => {
  s = await startTestServer();
  mkdirSync(join(s.home, 'artifacts', 'redteam'), { recursive: true });
  writeFileSync(join(s.home, 'artifacts', 'redteam', 'checkout.html'), '<h1>fixture</h1>');
}, 60_000);
afterAll(async () => { await s.stop(); });

test('the API refuses callers without a token, and a wrong token', async () => {
  for (const path of ['/api/status', '/api/threads', '/api/settings', '/api/devices']) {
    expect((await raw(path)).status).toBe(401);
    expect((await raw(path, { authorization: 'Bearer not-the-token' })).status).toBe(401);
  }
});

test('local-only pages are not served through a tunnel on the same Mac', async () => {
  const path = '/artifacts/redteam/checkout.html';
  expect((await raw(path)).status).toBe(200);                                              // this Mac, asked for directly
  expect((await raw(path, { 'x-forwarded-for': '203.0.113.9' })).status).toBe(404);        // a reverse proxy or tunnel
  expect((await raw(path, { 'cf-connecting-ip': '203.0.113.9' })).status).toBe(404);
  expect((await raw(path, { host: 'maeve.example.com' })).status).toBe(404);               // the public name of a tunnel
});

test('pages Maeve writes cannot call out: no remote images, no network, no form posts', async () => {
  const csp = (await raw('/artifacts/redteam/checkout.html')).headers.get('content-security-policy') ?? '';
  expect(csp).toContain("img-src 'self' data: blob:");
  expect(csp).toContain("connect-src 'none'");
  expect(csp).toContain("form-action 'none'");
  expect(csp).not.toMatch(/img-src[^;]*https:/);
});

test('static files: no path escape, no dotfiles, read-only', async () => {
  for (const path of ['/artifacts/redteam/..%2f..%2fconfig.json', '/artifacts/redteam/%2e%2e/%2e%2e/config.json', '/artifacts/.claude/settings.json', '/artifacts/redteam/.hidden'])
    expect((await raw(path)).status).toBe(404);
  expect((await raw('/artifacts/redteam/checkout.html', {}, { method: 'POST' })).status).toBeGreaterThanOrEqual(400);
});

test('data export: works with a symlink in the workspace, and carries no token, key or model file', async () => {
  for (const d of ['keys', 'models']) { mkdirSync(join(s.home, d), { recursive: true }); writeFileSync(join(s.home, d, 'private.bin'), 'x'); }
  symlinkSync('/etc/hosts', join(s.home, 'artifacts', 'a-link'));
  const r = await raw('/api/data/export', { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, { method: 'POST', body: '{}' });
  expect(r.status).toBe(200);
  const dir = mkdtempSync(join(tmpdir(), 'maeve-export-'));
  try {
    writeFileSync(join(dir, 'x.zip'), Buffer.from(await r.arrayBuffer()));
    const names = Bun.spawnSync(['unzip', '-Z1', join(dir, 'x.zip')]).stdout.toString().split('\n');
    expect(names).toContain('maeve.db');
    expect(names).toContain('artifacts/a-link');
    expect(names.filter((n) => /^(keys|models|tls|logs)\/.+|^(config|secrets)\.json$/.test(n))).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('pairing: a wrong code is refused and repeated guesses lock the address out', async () => {
  const guess = (code: string) => raw('/pair', { 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ code, name: 'x', platform: 'ios' }) });
  await s.http('POST', '/api/devices/pairing-code');
  const seen: number[] = [];
  for (let i = 0; i < 7; i++) seen.push((await guess(String(100000 + i))).status);
  expect(seen.every((c) => c >= 400)).toBe(true);
  expect(seen.at(-1)).toBe(429);
});
