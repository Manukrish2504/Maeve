import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startTestServer } from './helpers.ts';
import type { TestServer } from './helpers.ts';

let s: TestServer;
beforeAll(async () => { s = await startTestServer(); }, 60_000);
afterAll(async () => { await s?.stop(); });

describe('test/helpers.ts (child server on a random port)', () => {
  test('GET /health needs no auth and has the PROTOCOL §2.2 shape', async () => {
    const res = await fetch(`${s.baseUrl}/health`, { tls: { rejectUnauthorized: false } } as RequestInit);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, name: 'Maeve', protocol: 1, version: '0.1.1', pairing_open: false });
    expect(typeof body.server_id).toBe('string');
    expect(typeof body.tls_spki_sha256).toBe('string');
    expect(s.baseUrl.startsWith('https://')).toBe(true);
    expect(s.token.length).toBe(43);
  });
  test('http() sends the bearer header and parses the PROTOCOL §1 error body', async () => {
    const r = await s.http<{ error: { code: string } }>('GET', '/api/nope');
    expect(r.status).toBe(404);
    expect(r.json.error.code).toBe('not_found');
  });
});
