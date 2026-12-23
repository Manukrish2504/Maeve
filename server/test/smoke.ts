// test/smoke.ts — end-to-end smoke against the owner's Claude subscription (spends one tiny turn):
// boot Core on a random port with a fixed MAEVE_HOME, WS hello + replay.done, send "Reply with exactly: MAEVE OK" to `main`,
// expect message.delta frames then message.completed containing MAEVE OK, then GET /api/threads/main/messages and /health.
// Run: `bun test/smoke.ts` (exit 0 on success). MAEVE_SMOKE_HOME overrides the workspace path.
import { join } from 'node:path';
import { startTestServer } from './helpers.ts';
import type { Frame } from './helpers.ts';
import type { Message } from '../src/protocol.ts';

const home = process.env.MAEVE_SMOKE_HOME ?? join(process.env.TMPDIR ?? '/tmp', 'maeve-home-test');
const step = (s: string): void => console.log(`[smoke] ${s}`);
const fail = (s: string): never => { throw new Error(s); };

const server = await startTestServer({ home, timeoutMs: 60_000 });
let code = 0;
try {
  step(`server up at ${server.baseUrl} (MAEVE_HOME=${home})`);
  const ws = await server.ws();
  const frames: Frame[] = [];
  ws.addEventListener('message', (ev) => { try { frames.push(JSON.parse(String(ev.data)) as Frame); } catch { /* not JSON */ } });
  const hello = await server.waitForEvent(ws, 'hello');
  step(`hello: protocol ${hello.data.protocol}, replay ${hello.data.replay}, device ${hello.data.device.id}, epoch ${hello.data.epoch}`);
  await server.waitForEvent(ws, 'replay.done');
  step('replay.done');

  const clientId = crypto.randomUUID();
  const frameId = crypto.randomUUID();
  const completed = server.waitForEvent(ws, 'message.completed', (m) => m.thread_id === 'main' && m.role === 'maeve', 180_000);
  ws.send(JSON.stringify({ id: frameId, type: 'user_message', data: { thread_id: 'main', text: 'Reply with exactly: MAEVE OK', client_id: clientId } }));
  const ack = await server.waitForEvent(ws, 'ack', (a) => a.id === frameId, 30_000);
  if (!ack.data.ok) fail(`user_message rejected: ${JSON.stringify(ack.data.error)}`);
  step(`ack ok → owner message ${(ack.data.result as { message_id: string }).message_id}`);

  const done = await completed;
  const reply = done.data as Message;
  const deltas = frames.filter((f) => f.type === 'message.delta' && (f.data as { message_id: string }).message_id === reply.id);
  const types = frames.filter((f) => f.seq > 0).map((f) => f.type);
  step(`frames: ${types.join(' → ')}`);
  step(`message.delta frames for the reply: ${deltas.length}; message.completed status ${reply.status}: ${JSON.stringify(reply.text)}`);
  if (!deltas.length) fail('no message.delta frames before message.completed');
  if (deltas.some((d) => d.seq > done.seq)) fail('a delta arrived after message.completed');
  if (!reply.text.includes('MAEVE OK')) fail(`reply does not contain MAEVE OK: ${reply.text}`);
  await server.waitForEvent(ws, 'turn.completed', (t) => t.thread_id === 'main', 60_000).then((t) => step(`turn.completed ${t.data.status} (${t.data.duration_ms} ms, ${t.data.num_turns} turns)`)).catch(() => step('turn.completed not seen within 60 s'));

  const page = await server.http<{ items: Message[]; has_more: boolean }>('GET', '/api/threads/main/messages?limit=10');
  if (page.status !== 200) fail(`GET /api/threads/main/messages → ${page.status}`);
  const owner = page.json.items.find((m) => m.role === 'owner' && m.client_id === clientId);
  const stored = page.json.items.find((m) => m.id === reply.id);
  if (!owner || !stored || stored.status !== 'complete' || !stored.text.includes('MAEVE OK')) fail(`history mismatch: ${JSON.stringify(page.json.items.map((m) => [m.role, m.status, m.text.slice(0, 40)]))}`);
  step(`GET /api/threads/main/messages → 200, ${page.json.items.length} items (owner + "${stored!.text}")`);

  const health = await fetch(`${server.baseUrl}/health`, { tls: { rejectUnauthorized: false } } as RequestInit);
  const hj = (await health.json()) as { ok: boolean; protocol: number };
  if (health.status !== 200 || !hj.ok || hj.protocol !== 1) fail(`/health → ${health.status} ${JSON.stringify(hj)}`);
  step(`GET /health → 200 ${JSON.stringify(hj)}`);
  ws.close();
  step('PASS');
} catch (e) {
  code = 1;
  console.error(`[smoke] FAIL: ${e instanceof Error ? e.message : e}`);
  console.error('[smoke] server log tail:\n' + server.logs().split('\n').slice(-40).join('\n'));
} finally {
  await server.stop();
}
process.exit(code);
