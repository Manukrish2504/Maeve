// devices.test.ts — only the Mac adds or removes devices; a paired phone can remove only itself.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { client, startTestServer } from './helpers.ts';
import type { TestServer } from './helpers.ts';

let s: TestServer;
beforeAll(async () => { s = await startTestServer(); }, 60_000);
afterAll(async () => { await s.stop(); });

test('a paired phone cannot mint pairing codes or remove other devices, and can remove itself', async () => {
  const pair = async (name: string) => {
    const code = (await s.http<{ code: string }>('POST', '/api/devices/pairing-code')).json.code;
    const r = await fetch(`${s.baseUrl}/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name, platform: 'ios' }), tls: { rejectUnauthorized: false } } as RequestInit);
    return (await r.json()) as { token: string; device: { id: string } };
  };
  const a = await pair('Phone A'); const b = await pair('Phone B');
  const phone = client(s.baseUrl, a.token);
  expect((await phone.http('POST', '/api/devices/pairing-code')).status).toBe(403);
  expect((await phone.http('DELETE', `/api/devices/${b.device.id}`)).status).toBe(403);
  expect((await phone.http('DELETE', `/api/devices/${a.device.id}`)).status).toBe(204);
  expect((await phone.http('GET', '/api/devices')).status).toBe(401);                    // its own token is gone
  expect((await s.http('DELETE', `/api/devices/${b.device.id}`)).status).toBe(204);      // the Mac still can
});
