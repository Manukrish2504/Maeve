// test/push.test.ts — SPEC §4.13: reply notifications (watchReplies), the APNs provider token (throwaway P-256 key), the APNs request,
// and the http2 sender against a local http2 server standing in for api.sandbox.push.apple.com (no real push is ever sent).
import { afterAll, describe, expect, test } from 'bun:test';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http2 from 'node:http2';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventBus } from '../src/bus.ts';
import type { Ctx } from '../src/ctx.ts';
import { getSettings, insertMessage, insertThread, openDb, patchSettings } from '../src/db.ts';
import { Notifications, plainText, watchReplies } from '../src/notifications.ts';
import { APNS_TOPIC, apnsJwt, apnsRequest, createPush, keyFileIn, liveRequest, pemOf } from '../src/push.ts';
import { mkdirSync, utimesSync } from 'node:fs';
import type { AwarenessNow, Envelope, NotificationEvent } from '../src/protocol.ts';

const dir = mkdtempSync(join(tmpdir(), 'maeve-push-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// throwaway APNs-style key: an EC P-256 PKCS#8 .p8, written to the temp dir like the download from developer.apple.com
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
writeFileSync(join(dir, 'AuthKey_TEST123456.p8'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
const P8 = readFileSync(join(dir, 'AuthKey_TEST123456.p8'), 'utf8');

function fakeCtx(name: string): { ctx: Ctx; frames: Envelope[]; wa: string[] } {
  const db = openDb(join(dir, `${name}.db`));
  const bus = new EventBus();
  const ctx = { db, bus, settings: { get: () => getSettings(db), patch: (p: object) => patchSettings(db, p) } } as unknown as Ctx;
  ctx.notifications = new Notifications(db, bus, { settings: () => getSettings(db), whatsapp: () => ({ linked: true, notify: true, sendText: async (t) => void wa.push(t) }) });
  const frames: Envelope[] = [];
  const wa: string[] = [];
  bus.subscribe((f) => frames.push(f));
  return { ctx, frames, wa };
}
const decode = (part: string): Record<string, unknown> => JSON.parse(Buffer.from(part, 'base64url').toString()) as Record<string, unknown>;

describe('provider token (ES256 JWT)', () => {
  test('header, claims and a raw r||s signature that verifies with the public key', () => {
    const jwt = apnsJwt(P8, 'TEST123456', 'TEAM000001', 1_700_000_000);
    const [h, c, s] = jwt.split('.');
    expect(decode(h!)).toEqual({ alg: 'ES256', kid: 'TEST123456' });
    expect(decode(c!)).toEqual({ iss: 'TEAM000001', iat: 1_700_000_000 });
    const sig = Buffer.from(s!, 'base64url');
    expect(sig.length).toBe(64);
    expect(verify('sha256', Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, sig)).toBe(true);
  });
  test('the .p8 stored on one line (Keychain values have no line breaks) or as the bare body signs the same', () => {
    const oneLine = P8.replace(/\n/g, ' ');
    const body = P8.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
    expect(pemOf(oneLine)).toBe(pemOf(P8));
    expect(pemOf(body)).toBe(pemOf(P8));
    const [h, c, s] = apnsJwt(body, 'K', 'T').split('.');
    expect(verify('sha256', Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s!, 'base64url'))).toBe(true);
  });
});

describe('APNs request', () => {
  const base: NotificationEvent = { id: 'n-1', title: 'Maeve', body: 'Done.', source: 'reply', thread_id: 't-1', ref: { message_id: 'm-1' }, priority: 'normal', quiet: false, channels: ['app'] };
  test('reply: alert, sound, thread grouping, per-thread collapse id, ref keys beside thread_id for tap routing', () => {
    const r = apnsRequest(base, 'ab12', 3);
    expect(r.headers).toMatchObject({ ':method': 'POST', ':path': '/3/device/ab12', 'apns-topic': APNS_TOPIC, 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-collapse-id': 'reply-t-1' });
    expect(JSON.parse(r.body)).toEqual({ aps: { alert: { title: 'Maeve', body: 'Done.' }, 'thread-id': 't-1', badge: 3, sound: 'default' }, id: 'n-1', source: 'reply', thread_id: 't-1', message_id: 'm-1' });
  });
  test('quiet hours: no sound, passive, priority 5; other sources collapse by their own id', () => {
    const r = apnsRequest({ ...base, source: 'approval', quiet: true, thread_id: null, ref: { approval_id: 'a-1' } }, 'ab12', 0);
    expect(r.headers['apns-priority']).toBe('5');
    expect(r.headers['apns-collapse-id']).toBe('n-1');
    const p = JSON.parse(r.body) as { aps: Record<string, unknown>; approval_id: string; thread_id: string };
    expect(p.aps.sound).toBeUndefined();
    expect(p.aps['interruption-level']).toBe('passive');
    expect(p.approval_id).toBe('a-1');
    expect(p.thread_id).toBe('main');
  });
  test('a nudge carries the nudge category and its id, so Useful / Not useful work on a pushed notification', () => {
    const p = JSON.parse(apnsRequest({ ...base, source: 'system', nudge_id: 'ng-1', nudge_kind: 'break' }, 'ab12', 0).body) as { aps: Record<string, unknown>; nudge_id: string };
    expect(p.aps.category).toBe('nudge');
    expect(p.nudge_id).toBe('ng-1');
    expect((JSON.parse(apnsRequest(base, 'ab12', 0).body) as { aps: Record<string, unknown> }).aps.category).toBeUndefined();
  });
});

describe('Live Activity request', () => {
  const idle: AwarenessNow = { line: 'Xcode · 38 min', paused: false, enabled: true, focus: null, next_event: null, pending_approvals: 0 };
  const focus: AwarenessNow = { ...idle, line: 'Focus: notch panel · 22 min left', focus: { id: 'f-1', title: 'notch panel', started_at: '2026-11-27T10:00:00.000Z', ends_at: '2026-11-27T10:45:00.000Z', ended_at: null, drift_minutes: 0 } };
  test('line-only update: liveactivity push type and topic, priority 5, content-state with null focus', () => {
    const r = liveRequest(idle, 'cd34', { nowS: 1_800_000_000 });
    expect(r.headers).toEqual({ ':method': 'POST', ':path': '/3/device/cd34', 'apns-topic': `${APNS_TOPIC}.push-type.liveactivity`, 'apns-push-type': 'liveactivity', 'apns-priority': '5', 'apns-expiration': '1800000900' });
    expect(JSON.parse(r.body)).toEqual({ aps: { timestamp: 1_800_000_000, event: 'update', 'content-state': { line: 'Xcode · 38 min', focus_title: null, focus_ends_at: null } } });
  });
  test('focus start is urgent (priority 10) and carries the end time in unix seconds; end dismisses now', () => {
    const r = liveRequest(focus, 'cd34', { urgent: true, nowS: 1_800_000_000 });
    expect(r.headers['apns-priority']).toBe('10');
    expect((JSON.parse(r.body) as { aps: { 'content-state': unknown } }).aps['content-state']).toEqual({ line: focus.line, focus_title: 'notch panel', focus_ends_at: Date.parse('2026-11-27T10:45:00.000Z') / 1000 });
    const end = JSON.parse(liveRequest(idle, 'cd34', { end: true, nowS: 1_800_000_000 }).body) as { aps: Record<string, unknown> };
    expect(end.aps).toMatchObject({ event: 'end', 'dismissal-date': 1_800_000_000 });
  });
});

describe('reply notifications', () => {
  test('markdown → plain text, clipped to 140 chars', () => {
    expect(plainText('## Plan\n\n- **Book** the [flight](https://x.y) at `09:40`\n- _then_ ~~call~~ Sam\n\n```\ncode\n```')).toBe('Plan Book the flight at 09:40 then call Sam code');
    const long = plainText('word '.repeat(60));
    expect(long.length).toBe(140);
    expect(long.endsWith('…')).toBe(true);
  });

  test('one event per completed turn when nobody views the thread; no card, no WhatsApp, quiet in quiet hours, gated by settings', async () => {
    const { ctx, frames, wa } = fakeCtx('replies');
    patchSettings(ctx.db, { quiet_hours: null });   // or this fails whenever it runs inside the default quiet hours
    let viewing = 0;
    watchReplies(ctx, () => viewing);
    const turn = (threadId: string, turnId: string, text: string, opts: { status?: 'completed' | 'aborted'; via?: string } = {}): void => {
      const owner = insertMessage(ctx.db, { thread_id: threadId, role: 'owner', text: 'hi', status: 'complete', via: (opts.via ?? 'app') as 'app' });
      ctx.bus.emit('turn.started', { thread_id: threadId, turn_id: turnId, owner_message_ids: [owner.id], queued_behind: 0 });
      insertMessage(ctx.db, { thread_id: threadId, role: 'maeve', text: 'Let me check.', status: 'complete', turn_id: turnId });
      insertMessage(ctx.db, { thread_id: threadId, role: 'maeve', text, status: 'complete', turn_id: turnId });
      ctx.bus.emit('turn.completed', { thread_id: threadId, turn_id: turnId, status: opts.status ?? 'completed', tool_calls: 0, duration_ms: 1, num_turns: 1, error: null, queued_turn_count: 0 });
    };
    const notes = (): NotificationEvent[] => frames.filter((f) => f.type === 'notification').map((f) => f.data as NotificationEvent);
    const tick = (): Promise<void> => Bun.sleep(5);

    turn('main', 'turn-1', '**Booked.** Your table is at 8.');
    await tick();
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toMatchObject({ title: 'Maeve', body: 'Booked. Your table is at 8.', source: 'reply', thread_id: 'main', quiet: false, channels: ['app'] });
    expect(frames.findIndex((f) => f.type === 'notification')).toBeGreaterThan(frames.findIndex((f) => f.type === 'turn.completed'));
    expect(frames.some((f) => f.type === 'message.created')).toBe(false); // event only: the reply is already in the thread

    const side = insertThread(ctx.db, { title: 'Trip', kind: 'side' });
    turn(side.id, 'turn-2', 'Flights found.');
    await tick();
    expect(notes()[1]).toMatchObject({ title: 'Maeve · Trip', body: 'Flights found.', thread_id: side.id });

    viewing = 1; turn('main', 'turn-3', 'seen'); await tick();
    viewing = 0; turn('main', 'turn-4', 'stopped', { status: 'aborted' }); await tick();
    turn('main', 'turn-5', 'from WhatsApp', { via: 'whatsapp' }); await tick();
    const goal = insertThread(ctx.db, { title: 'Goal', kind: 'goal', hidden: true });
    turn(goal.id, 'turn-6', 'background'); await tick();
    patchSettings(ctx.db, { notifications: false }); turn('main', 'turn-7', 'off'); await tick();
    expect(notes()).toHaveLength(2);

    patchSettings(ctx.db, { notifications: true, quiet_hours: { start: '00:00', end: '23:59' }, timezone: 'UTC' });
    turn('main', 'turn-8', 'late');
    await tick();
    expect(notes()[2]).toMatchObject({ body: 'late', quiet: true });
    expect(wa).toEqual([]); // main replies are mirrored to WhatsApp already
  });
});

describe('APNs sender (local http2 server)', () => {
  const cert = join(dir, 'c.pem');
  const key = join(dir, 'k.pem');
  Bun.spawnSync(['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost']);

  test('fan-out, foreground skip, retry on 5xx, 410 clears the token, test endpoint result, status', async () => {
    const seen: { headers: http2.IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
    const replies: { status: number; reason?: string }[] = [];
    const server = http2.createSecureServer({ key: readFileSync(key), cert: readFileSync(cert) });
    server.on('stream', (stream, headers) => {
      let data = '';
      stream.on('data', (c) => { data += c; });
      stream.on('end', () => {
        seen.push({ headers, body: JSON.parse(data) as Record<string, unknown> });
        const r = replies.shift() ?? { status: 200 };
        stream.respond({ ':status': r.status, 'apns-id': 'x' });
        stream.end(r.reason ? JSON.stringify({ reason: r.reason }) : '');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const origin = `https://localhost:${(server.address() as { port: number }).port}`;

    const { ctx } = fakeCtx('push');
    const secrets: Record<string, string> = {};
    let foreground = false;
    const keysDir = join(dir, 'home', 'keys'); // a temp MAEVE_HOME/keys, never the owner's
    mkdirSync(keysDir, { recursive: true, mode: 0o700 });
    const push = createPush(ctx, {
      readSecret: (n) => secrets[n] ?? null, clients: () => [{ deviceId: 'phone', platform: 'ios', foreground }], hosts: { development: origin, production: origin }, insecure: true, keysDir, liveMinMs: 300,
    });
    ctx.db.query("INSERT INTO devices (id, name, platform, token_hash, created_at) VALUES ('phone', 'iPhone', 'ios', 'h', '2026-11-01T00:00:00.000Z')").run();
    const notify = (title: string): NotificationEvent => ctx.notifications.notify({ title, body: 'b', source: 'system', persist: false });
    const settle = async (n: number): Promise<void> => { for (let i = 0; i < 100 && seen.length < n; i++) await Bun.sleep(20); await Bun.sleep(30); };

    expect(push.status()).toEqual({ key: false, source: null, key_name: null, devices: 0 });
    push.register('phone', 'a'.repeat(64), 'development');
    expect(() => push.register('mac', 'b'.repeat(64), 'development')).toThrow();
    expect((await push.test()).push.status).toBe('not_configured');

    // the key file Apple hands out, dropped in MAEVE_HOME/keys: Key ID from the name, the newest file wins
    writeFileSync(join(keysDir, 'AuthKey_OLDKEY0001.p8'), 'not a key', { mode: 0o600 });
    utimesSync(join(keysDir, 'AuthKey_OLDKEY0001.p8'), new Date(1_000_000), new Date(1_000_000));
    writeFileSync(join(keysDir, 'AuthKey_TEST123456.p8'), P8, { mode: 0o600 });
    writeFileSync(join(keysDir, 'notes.txt'), 'ignored');
    writeFileSync(join(keysDir, 'team-id.txt'), 'TEAM000001\n');
    expect(keyFileIn(keysDir)?.keyId).toBe('TEST123456');
    expect(push.status()).toEqual({ key: true, source: 'file', key_name: 'AuthKey_TEST123456', devices: 1 });

    notify('hello');
    await settle(1);
    expect(seen).toHaveLength(1);
    const h = seen[0]!.headers;
    expect(h[':path']).toBe(`/3/device/${'a'.repeat(64)}`);
    expect(h['apns-topic']).toBe(APNS_TOPIC);
    expect(h['apns-push-type']).toBe('alert');
    const [jh, jc, js] = String(h.authorization).replace(/^bearer /, '').split('.');
    expect(decode(jh!).kid).toBe('TEST123456'); // from the file name
    expect(decode(jc!).iss).toBe('TEAM000001'); // APNS_TEAM_ID unset → keys/team-id.txt
    expect(verify('sha256', Buffer.from(`${jh}.${jc}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(js!, 'base64url'))).toBe(true);
    expect((seen[0]!.body.aps as { alert: { title: string } }).alert.title).toBe('hello');

    foreground = true; notify('in foreground'); await Bun.sleep(100);
    expect(seen).toHaveLength(1); // a foreground app gets it over its WebSocket
    foreground = false;

    replies.push({ status: 503 }); notify('retry'); await settle(3);
    expect(seen).toHaveLength(3); // one 503, then the retry
    expect(String(seen[2]!.headers.authorization)).toBe(String(h.authorization)); // JWT cached

    foreground = true; // the test button pushes even to a foreground iPhone
    const t = await push.test();
    expect(t.app).toEqual({ mac: 0, ios: 1 });
    expect(t.push).toEqual({ status: 'sent', devices: [{ id: 'phone', name: 'iPhone', status: 'sent', error: null }] });
    expect(seen).toHaveLength(4);

    // Live Activity: first update goes out, a line-only change inside the minimum interval waits and only the newest is sent,
    // a focus start goes at once, and the focus end closes an activity registered with focus_only
    foreground = false;
    const now = (line: string, focusId: string | null = null): AwarenessNow => ({ line, paused: false, enabled: true, next_event: null, pending_approvals: 0,
      focus: focusId ? { id: focusId, title: 'deep work', started_at: '2026-11-27T10:00:00.000Z', ends_at: '2026-11-27T10:45:00.000Z', ended_at: null, drift_minutes: 0 } : null });
    const liveSeen = (): Record<string, unknown>[] => seen.filter((x) => x.headers['apns-push-type'] === 'liveactivity').map((x) => (x.body.aps as Record<string, unknown>));
    ctx.bus.emit('awareness.updated', now('ignored: no live token yet')); await Bun.sleep(50);
    expect(liveSeen()).toHaveLength(0);
    await Bun.sleep(320); // past the test interval
    expect(() => push.registerLive('mac', 'c'.repeat(64), 'development', true)).toThrow();
    push.registerLive('phone', 'c'.repeat(64), 'development', false);
    ctx.bus.emit('awareness.updated', now('Xcode · 1 min')); await settle(5);
    ctx.bus.emit('awareness.updated', now('Xcode · 2 min'));
    ctx.bus.emit('awareness.updated', now('Xcode · 3 min')); await Bun.sleep(60);
    expect(liveSeen()).toHaveLength(1); // rate-limited
    await settle(6);
    expect(liveSeen().map((a) => (a['content-state'] as { line: string }).line)).toEqual(['Xcode · 1 min', 'Xcode · 3 min']);
    expect(seen[5]!.headers[':path']).toBe(`/3/device/${'c'.repeat(64)}`);
    expect(seen[5]!.headers['apns-priority']).toBe('5');
    ctx.bus.emit('awareness.updated', now('Focus: deep work · 45 min left', 'f-1')); await settle(7);
    expect(seen[6]!.headers['apns-priority']).toBe('10'); // focus start is not held back
    push.registerLive('phone', 'c'.repeat(64), 'development', true); // the activity was started for this focus session only
    ctx.bus.emit('awareness.updated', now('Xcode · 4 min')); await settle(8);
    expect(liveSeen()[3]!.event).toBe('end');
    expect(ctx.db.query<{ live_token: string | null }, []>("SELECT live_token FROM devices WHERE id = 'phone'").get()!.live_token).toBeNull();
    const before = seen.length;

    // Keychain secrets, when both are stored, take precedence over the file
    secrets.APNS_KEY_P8 = P8.replace(/\n/g, ' ');
    secrets.APNS_KEY_ID = 'KCHAIN0001';
    secrets.APNS_TEAM_ID = 'TEAMX00001';
    for (const n of ['APNS_KEY_P8', 'APNS_KEY_ID', 'APNS_TEAM_ID']) ctx.db.query("INSERT INTO secrets (name, source, agent_may_use, created_at, updated_at) VALUES (?, 'owner', 0, 'x', 'x')").run(n);
    expect(push.status()).toMatchObject({ key: true, source: 'keychain', key_name: 'APNS_KEY_P8' });
    await push.test();
    const kc = String(seen[before]!.headers.authorization).replace(/^bearer /, '').split('.');
    expect(decode(kc[0]!).kid).toBe('KCHAIN0001');
    expect(decode(kc[1]!).iss).toBe('TEAMX00001');

    replies.push({ status: 410, reason: 'Unregistered' });
    const gone = await push.test();
    expect(gone.push.status).toBe('error');
    expect(gone.push.devices[0]!.error).toMatch(/Unregistered: token cleared/);
    expect(push.status()).toMatchObject({ key: true, devices: 0 });
    expect((await push.test()).push.status).toBe('no_devices');

    push.stop();
    server.close();
  });
});

describe('HTTP: status, push-token, notification test (temp server)', () => {
  test('wired end to end', async () => {
    const { startTestServer } = await import('./helpers.ts');
    const srv = await startTestServer();
    try {
      const status = await srv.http<{ push: { key: boolean; devices: number } }>('GET', '/api/status');
      expect(status.json.push).toEqual({ key: false, source: null, key_name: null, devices: 0 });
      const mac = await srv.http('POST', '/api/devices/push-token', { token: 'a'.repeat(64), environment: 'development' });
      expect(mac.status).toBe(400); // the config token is the Mac, not a paired iPhone
      expect((await srv.http('POST', '/api/devices/push-token', { token: 'nothex', environment: 'development' })).status).toBe(400);
      const ws = await srv.ws();
      await srv.waitForEvent(ws, 'replay.done' as never);
      const ev = srv.waitForEvent(ws, 'notification', (n) => n.title === 'Test notification');
      const r = await srv.http<{ id: string; app: { mac: number; ios: number }; push: { status: string } }>('POST', '/api/notifications/test');
      expect(r.status).toBe(200);
      expect(r.json.app).toEqual({ mac: 1, ios: 0 });
      expect(r.json.push.status).toBe('not_configured');
      expect((await ev).data).toMatchObject({ id: r.json.id, source: 'system', quiet: false });
      ws.close();
    } finally { await srv.stop(); }
  }, 60_000);
});
