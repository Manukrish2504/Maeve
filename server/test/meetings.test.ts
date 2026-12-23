// test/meetings.test.ts — the caption → transcript logic and wake word of the meeting bot, and the /api/meetings + /meetings routes.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { captionStream, startBot, wakeWord } from '../src/meetings/bot.ts';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryForMeetings } from '../src/meetings/index.ts';
import { startTestServer } from './helpers.ts';
import type { TestServer } from './helpers.ts';

test('captions: growing blocks become lines, no repeats', () => {
  const said: string[] = [];
  const c = captionStream((s: string, t: string) => said.push(`${s}: ${t}`), 0);
  c.update(1, 'Ana', 'Let us ship');
  c.update(1, 'Ana', 'Let us ship the beta');
  c.flush();
  c.update(1, 'Ana', 'Let us ship the beta Friday.');
  c.update(2, 'Raj', 'Maeve, draft a checklist.');
  c.flush();
  c.flush();
  expect(said).toEqual(['Ana: Let us ship the beta', 'Ana: Friday.', 'Raj: Maeve, draft a checklist.']);
});

test('captions: zoom rolling window is not repeated', () => {
  const said: string[] = [];
  const c = captionStream((_s: string, t: string) => said.push(t), 0);
  c.update(1, 'Manu', 'Okay. Captions are now on for the live box.'); c.flush();
  c.update(2, 'Manu', 'Okay. Captions are now on for the live box. Maeve draft a project plan.'); c.flush();
  c.update(2, 'Manu', '.'); c.flush();
  c.update(3, 'Manu', 'Maeve draft a project plan. The transcript works.'); c.flush();
  expect(said).toEqual(['Okay. Captions are now on for the live box.', 'Maeve draft a project plan.', 'The transcript works.']);
});

test('only answers when addressed', () => {
  const w = wakeWord('Maeve');
  for (const s of ['Maeve, can you give me a scope document?', 'Hey Maeve can you make', 'OK. Hey, Maeve, make a whiteboard', 'Mave, can you give us an Excel', 'maeve?', 'May what are you doing?', 'Okay. Hey May, draft a plan', 'Meer what is the weather like in Chennai today?', 'Okay so Mav, tell me', 'Um, Meeve, can you', 'Ma what time is it in London?', 'Hey Mae, make a doc', 'maave? What is the weather', 'What is the weather in Chennai today hey Maeve can you make a plan']) expect(w.test(s)).toBe(true);
  for (const s of ['Yeah. In fact, Maeve meetings also does the same thing', 'I am not talking to Maeve.', 'Oh, it has done something.', 'Make a whiteboard based on the meeting', 'Maybe we move it.', 'May I share my screen?', 'May be later.', 'We ship in May.', "You call it Mav and tell what it needs to do", 'So the mayor said no.', 'And maybe not.', 'They said hey may I come in', 'Hello everyone, matching the plan']) expect(w.test(s)).toBe(false);
  expect(wakeWord('C.J').test('cxj, hello')).toBe(false); // a renamed agent: the name is matched literally
});

test('meeting answers get the memory without contact details', () => {
  const dir = mkdtempSync(join(tmpdir(), 'maeve-mem-'));
  writeFileSync(join(dir, 'people.md'), '# People\n- Sam — co-founder, pricing lead. WhatsApp +1 555 010 4477, chat 11122233344455@lid, sam@example.com, +15550104478. (2026-10-30)\n');
  writeFileSync(join(dir, 'projects.md'), '# Projects\n- Launch on 12 Jan, budget $1,200 (2026-12-05)\n');
  const mem = memoryForMeetings(dir);
  expect(mem).toContain('Sam — co-founder, pricing lead.');
  expect(mem).toContain('(2026-10-30)'); // dates are not phone numbers
  expect(mem).toContain('budget $1,200');
  for (const gone of ['010 4477', '11122233344455', '@lid', 'example.com', '5550104478']) expect(mem).not.toContain(gone);
  expect(memoryForMeetings(join(dir, 'none'))).toBe('(nothing yet)');
});

const insecure = { tls: { rejectUnauthorized: false } }; // the test server's self-signed certificate
let srv: TestServer;
beforeAll(async () => { srv = await startTestServer(); });
afterAll(async () => { await srv.stop(); });

test('routes: the API needs the bearer, the dashboard and share links do not', async () => {
  expect((await srv.http('GET', '/api/meetings')).json).toEqual([]);
  expect((await fetch(`${srv.baseUrl}/api/meetings`, insecure)).status).toBe(401);
  const page = await fetch(`${srv.baseUrl}/meetings/m/abc`, insecure); // client route → index.html (503 with a hint when the dashboard is not built)
  expect([200, 503]).toContain(page.status);
  if (page.status === 200) expect(await page.text()).toContain('<div id="root">');
  expect((await fetch(`${srv.baseUrl}/meetings/share-api/${'x'.repeat(22)}`, insecure)).status).toBe(404);
  expect((await fetch(`${srv.baseUrl}/meetings/..%2f..%2fpackage.json`, insecure)).headers.get('content-type') ?? '').not.toContain('json');
  expect((await srv.http('POST', '/api/meetings', { meetingUrl: 'https://example.com/call' })).status).toBe(400); // not Meet / Teams / Zoom
  expect((await srv.http('POST', '/api/meetings', { meetingUrl: 'notalink' })).status).toBe(400);
  expect((await srv.http('POST', '/api/meetings/ask', { question: ' ' })).status).toBe(400);
  expect((await srv.http('GET', '/api/meetings/nope')).status).toBe(404);
  expect((await srv.http('GET', '/api/meetings')).json).toEqual([]); // the refused links left nothing behind
});

test('only real Meet, Teams and Zoom hosts over https are joined, not links that merely mention one', () => {
  // the getter stops startBot right after the link check, before any browser opens
  const join = (url: string) => () => startBot(url, { get name(): string { throw new Error('accepted'); } } as any);
  for (const url of ['https://meet.google.com/abc-defg-hij', 'https://teams.microsoft.com/l/meetup-join/1', 'https://teams.live.com/meet/1', 'https://zoom.us/j/123456789', 'https://us02web.zoom.us/j/123456789?pwd=x', 'https://app.zoom.com/wc/123456789']) expect(join(url)).toThrow('accepted');
  for (const url of ['https://evil.example/?meet.google.com', 'https://meet.google.com.evil.example/a', 'https://meet.google.com@evil.example/', 'https://notzoom.us/j/123456789', 'https://evil.example/zoom.us/j/123456789', 'http://meet.google.com/abc-defg-hij', 'not a link']) expect(join(url)).toThrow('Unsupported link');
});
