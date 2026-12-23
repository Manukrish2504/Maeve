// push.ts — SPEC §4.13 APNs for the iPhone: token-based auth (ES256 JWT signed with node:crypto, cached 50 min) over node:http2 to
// api.sandbox.push.apple.com (development tokens) or api.push.apple.com (production). The key: Keychain secrets APNS_KEY_P8 + APNS_KEY_ID
// when both are stored (they win), else the newest MAEVE_HOME/keys/AuthKey_<KEYID>.p8 (a gate-protected folder the model can never touch);
// team = the APNS_TEAM_ID secret, the APNS_TEAM_ID environment variable or the first line of MAEVE_HOME/keys/team-id.txt. Key material is read only here, at signing time, and never logged or returned. Every `notification`
// event goes to each paired iOS device that has a token and no foreground WebSocket; 410 / 400 BadDeviceToken clears the token.
// Live Activity (the awareness line on the Lock Screen / Dynamic Island): each `awareness.updated` goes to the devices that registered an
// ActivityKit push token (`POST /api/devices/live-token`), at most one per minute unless a focus session starts or ends.
import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import http2 from 'node:http2';
import { join } from 'node:path';
import { wsPath } from './config.ts';
import type { Ctx } from './ctx.ts';
import { countPending, nowIso } from './db.ts';
import { apiError } from './errors.ts';
import type { AwarenessNow, NotificationEvent, NotificationTestResult } from './protocol.ts';

/** The iOS app's bundle id. Set MAEVE_IOS_BUNDLE_ID if you changed `bundleIdPrefix` in apps/Maeve/project.yml. */
export const APNS_TOPIC = process.env.MAEVE_IOS_BUNDLE_ID || 'com.manushresth.maeve.ios';
export const APNS_SECRETS = ['APNS_KEY_P8', 'APNS_KEY_ID', 'APNS_TEAM_ID'] as const;
export const APNS_HOSTS = { development: 'https://api.sandbox.push.apple.com', production: 'https://api.push.apple.com' } as const;
export type ApnsEnv = keyof typeof APNS_HOSTS;
const JWT_TTL_MS = 50 * 60_000; // Apple rejects tokens older than 60 min and throttles refreshes more often than every 20
const TIMEOUT_MS = 10_000;
const BACKOFF_MS = [500, 2_000];
/** Apple's Live Activity update budget: line-only updates at most this often (and at priority 5, which the budget does not count) */
export const LIVE_MIN_MS = 60_000;

/** The .p8 as stored: PEM with or without line breaks (a Keychain value is one line), or only the base64 body. */
export function pemOf(p8: string): string {
  const b64 = p8.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  return `-----BEGIN PRIVATE KEY-----\n${(b64.match(/.{1,64}/g) ?? []).join('\n')}\n-----END PRIVATE KEY-----\n`;
}

/** APNs provider token: `{alg: ES256, kid}.{iss: team, iat}` signed with the P-256 key, raw r‖s signature (JWS), base64url. */
export function apnsJwt(p8: string, keyId: string, teamId: string, nowS = Math.floor(Date.now() / 1000)): string {
  const enc = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url');
  const input = `${enc({ alg: 'ES256', kid: keyId })}.${enc({ iss: teamId, iat: nowS })}`;
  const sig = sign('sha256', Buffer.from(input), { key: createPrivateKey(pemOf(p8)), dsaEncoding: 'ieee-p1363' });
  return `${input}.${sig.toString('base64url')}`;
}

/**
 * The APNs request for one notification: alert title/body, `thread-id` grouping, replies collapse per thread (a burst shows the latest),
 * quiet → no sound + passive + priority 5, the ref keys flattened beside `thread_id` so a tap routes exactly like a local notification.
 */
export function apnsRequest(ev: NotificationEvent, deviceToken: string, badge: number): { headers: Record<string, string>; body: string } {
  const thread = ev.thread_id ?? 'main';
  const aps = { alert: { title: ev.title, body: ev.body }, 'thread-id': thread, badge, ...(ev.quiet ? { 'interruption-level': 'passive' } : { sound: 'default' }) };
  const ref = Object.fromEntries(Object.entries(ev.ref).filter(([, v]) => typeof v === 'string'));
  if (ev.nudge_id) Object.assign(aps, { category: 'nudge' }); // Useful / Not useful actions (the app registers the category)
  return {
    headers: {
      ':method': 'POST', ':path': `/3/device/${deviceToken}`, 'apns-topic': APNS_TOPIC, 'apns-push-type': 'alert', 'apns-priority': ev.quiet ? '5' : '10',
      'apns-collapse-id': (ev.source === 'reply' ? `reply-${thread}` : ev.id).slice(0, 64), 'apns-expiration': String(Math.floor(Date.now() / 1000) + 86_400),
    },
    body: JSON.stringify({ aps, id: ev.id, source: ev.source, thread_id: thread, ...ref, ...(ev.nudge_id ? { nudge_id: ev.nudge_id } : {}) }),
  };
}

/**
 * The ActivityKit request for the awareness line. `content-state` is decoded by ActivityKit into the widget's `LiveLineAttributes.ContentState`
 * (apps/Maeve/Sources/Features/Awareness/LiveLineAttributes.swift): keep the three keys in step; `focus_ends_at` is unix seconds.
 * `urgent` (focus started / ended) = priority 10; a line-only update = priority 5. `end` dismisses the activity at once.
 */
export function liveRequest(now: AwarenessNow, liveToken: string, opts: { urgent?: boolean; end?: boolean; nowS?: number } = {}): { headers: Record<string, string>; body: string } {
  const ts = opts.nowS ?? Math.floor(Date.now() / 1000);
  const aps = {
    timestamp: ts, event: opts.end ? 'end' : 'update',
    'content-state': { line: now.line, focus_title: now.focus?.title ?? null, focus_ends_at: now.focus ? Math.floor(Date.parse(now.focus.ends_at) / 1000) : null },
    ...(opts.end ? { 'dismissal-date': ts } : {}),
  };
  return {
    headers: {
      ':method': 'POST', ':path': `/3/device/${liveToken}`, 'apns-topic': `${APNS_TOPIC}.push-type.liveactivity`, 'apns-push-type': 'liveactivity',
      'apns-priority': opts.urgent || opts.end ? '10' : '5', 'apns-expiration': String(ts + 15 * 60), // a line older than 15 min is not worth delivering
    },
    body: JSON.stringify({ aps }),
  };
}

/** `AuthKey_<KEYID>.p8` as Apple names the download. */
const KEY_FILE = /^AuthKey_([A-Za-z0-9]+)\.p8$/;
/** Where the signing key comes from, without its contents (`status.push`, the Settings row). */
export interface KeySource { source: 'keychain' | 'file'; name: string; keyId: string | null; path: string | null; mtimeMs: number }
/** Newest `AuthKey_<KEYID>.p8` in `dir` (names and mtimes only; the file is read at signing time). */
export function keyFileIn(dir: string): KeySource | null {
  let best: KeySource | null = null;
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return null; }
  for (const n of names) {
    const m = KEY_FILE.exec(n);
    if (!m) continue;
    let mtimeMs = 0;
    try { const st = statSync(join(dir, n)); if (!st.isFile()) continue; mtimeMs = st.mtimeMs; } catch { continue; }
    if (!best || mtimeMs > best.mtimeMs) best = { source: 'file', name: n.slice(0, -'.p8'.length), keyId: m[1]!, path: join(dir, n), mtimeMs };
  }
  return best;
}

export interface PushDeps {
  /** Keychain value by secret name (tests swap it); never logged */
  readSecret(name: string): string | null;
  /** test override of MAEVE_HOME/keys */
  keysDir?: string;
  /** live sockets (ws.ts `clients()`): a device with a foreground socket gets the event over WebSocket instead */
  clients(): { deviceId: string; platform: 'mac' | 'ios'; foreground: boolean }[];
  /** test override of the APNs origins */
  hosts?: Record<ApnsEnv, string>;
  /** test override: accept the local http2 test server's self-signed cert */
  insecure?: boolean;
  /** test override of LIVE_MIN_MS */
  liveMinMs?: number;
}
interface PushDevice { id: string; name: string; push_token: string; push_env: ApnsEnv }
type Outcome = { ok: true } | { ok: false; error: string };

export interface Push {
  /** `GET /api/status.push` */
  status(): { key: boolean; source: 'keychain' | 'file' | null; key_name: string | null; devices: number };
  /** `POST /api/devices/push-token` */
  register(deviceId: string, token: string, env: ApnsEnv): void;
  /** `POST /api/notifications/test`: one notification over every path, APNs to every token regardless of foreground */
  test(): Promise<NotificationTestResult>;
  /** `POST /api/devices/live-token`: the Live Activity's push token (null = the activity ended); `focusOnly` = end it when focus ends */
  registerLive(deviceId: string, token: string | null, env: ApnsEnv, focusOnly: boolean): void;
  /** one push (tests); resolves with the outcome */
  send(device: PushDevice, ev: NotificationEvent): Promise<Outcome>;
  stop(): void;
}

export function createPush(ctx: Ctx, deps: PushDeps): Push {
  const hosts = deps.hosts ?? APNS_HOSTS;
  const keysDir = deps.keysDir ?? wsPath('keys');
  let jwt: { token: string; at: number; from: string } | null = null;
  let muted = false;
  const sessions = new Map<ApnsEnv, http2.ClientHttp2Session>();

  const stored = (names: string[]): boolean =>
    (ctx.db.query<{ c: number }, string[]>(`SELECT COUNT(*) c FROM secrets WHERE name IN (${names.map(() => '?').join(', ')})`).get(...names)?.c ?? 0) === names.length;
  /** Keychain pair first (an explicit choice), else the key file; null = push not configured */
  const keySource = (): KeySource | null =>
    stored(['APNS_KEY_P8', 'APNS_KEY_ID']) ? { source: 'keychain', name: 'APNS_KEY_P8', keyId: null, path: null, mtimeMs: 0 } : keyFileIn(keysDir);
  const keyStored = (): boolean => keySource() !== null;
  const devices = (): PushDevice[] =>
    ctx.db.query<PushDevice, []>("SELECT id, name, push_token, push_env FROM devices WHERE revoked_at IS NULL AND platform = 'ios' AND push_token IS NOT NULL").all();
  const clearToken = (id: string): void => void ctx.db.query('UPDATE devices SET push_token = NULL, push_env = NULL WHERE id = ?').run(id);

  /** cached provider token (50 min, or until the key source changes); null when no key is configured or it cannot be read */
  function bearer(): string | null {
    const src = keySource();
    if (!src) return null;
    const from = `${src.source}:${src.name}:${src.mtimeMs}`;
    if (jwt && jwt.from === from && Date.now() - jwt.at < JWT_TTL_MS) return jwt.token;
    let p8: string | null;
    let keyId = src.keyId;
    if (src.source === 'keychain') { p8 = deps.readSecret('APNS_KEY_P8'); keyId = deps.readSecret('APNS_KEY_ID')?.trim() ?? null; }
    else { try { p8 = readFileSync(src.path!, 'utf8'); } catch { console.warn(`[push] cannot read ${src.name}.p8 in ${keysDir}`); return null; } }
    if (!p8 || !keyId) return null;
    const teamFile = (): string | null => { try { return readFileSync(join(keysDir, 'team-id.txt'), 'utf8').trim().split(/\s/)[0] || null; } catch { return null; } };
    const team = (stored(['APNS_TEAM_ID']) ? deps.readSecret('APNS_TEAM_ID')?.trim() : null) || process.env.APNS_TEAM_ID?.trim() || teamFile();
    if (!team) { console.warn(`[push] no Apple team id: store APNS_TEAM_ID or put it in ${join(keysDir, 'team-id.txt')}`); return null; }
    try {
      jwt = { token: apnsJwt(p8, keyId, team), at: Date.now(), from };
      return jwt.token;
    } catch {
      console.warn(`[push] ${src.name} is not a valid P-256 private key (.p8)`); // never the value
      return null;
    }
  }

  function session(env: ApnsEnv): http2.ClientHttp2Session {
    const live = sessions.get(env);
    if (live && !live.closed && !live.destroyed) return live;
    const s = http2.connect(hosts[env], deps.insecure ? { rejectUnauthorized: false } : {});
    const drop = (): void => { if (sessions.get(env) === s) sessions.delete(env); };
    s.on('error', drop);
    s.on('close', drop);
    s.on('goaway', drop);
    s.setTimeout(10 * 60_000, () => s.close()); // idle connections are closed; the next push reconnects
    sessions.set(env, s);
    return s;
  }

  function post(env: ApnsEnv, headers: Record<string, string>, body: string): Promise<{ status: number; reason: string | null }> {
    return new Promise((resolve, reject) => {
      let req: http2.ClientHttp2Stream;
      try { req = session(env).request(headers); } catch (e) { reject(e); return; }
      let status = 0;
      let data = '';
      const timer = setTimeout(() => req.close(http2.constants.NGHTTP2_CANCEL), TIMEOUT_MS);
      req.setEncoding('utf8');
      req.on('response', (h) => { status = Number(h[':status']); });
      req.on('data', (c: string) => { data += c; });
      req.on('end', () => {
        clearTimeout(timer);
        if (!status) { reject(new Error('no response')); return; }
        let reason: string | null = null;
        try { reason = (JSON.parse(data) as { reason?: string }).reason ?? null; } catch { /* empty body on 200 */ }
        resolve({ status, reason });
      });
      req.on('error', (e) => { clearTimeout(timer); reject(e); });
      req.end(body);
    });
  }

  const send = (device: PushDevice, ev: NotificationEvent): Promise<Outcome> =>
    deliver(device.push_env, apnsRequest(ev, device.push_token, countPending(ctx.db).approvals), () => clearToken(device.id));

  /** one APNs request with the retry / token-refresh rules; `gone` runs when Apple says the device or activity token is dead */
  async function deliver(env: ApnsEnv, { headers, body }: { headers: Record<string, string>; body: string }, gone: () => void): Promise<Outcome> {
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const token = bearer();
      if (!token) return { ok: false, error: 'not_configured' };
      let r: { status: number; reason: string | null };
      try {
        r = await post(env, { ...headers, authorization: `bearer ${token}` }, body);
      } catch (e) {
        if (attempt < BACKOFF_MS.length) { await Bun.sleep(BACKOFF_MS[attempt]!); continue; }
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
      if (r.status === 200) return { ok: true };
      if (r.status === 410 || (r.status === 400 && (r.reason === 'BadDeviceToken' || r.reason === 'DeviceTokenNotForTopic'))) {
        gone();
        return { ok: false, error: `${r.reason ?? r.status}: token cleared; the iPhone registers again next launch` };
      }
      if (r.status === 403 && !refreshed && (r.reason === 'ExpiredProviderToken' || r.reason === 'InvalidProviderToken')) { refreshed = true; jwt = null; if (r.reason === 'ExpiredProviderToken') continue; }
      if ((r.status === 429 || r.status >= 500) && attempt < BACKOFF_MS.length) { await Bun.sleep(BACKOFF_MS[attempt]!); continue; }
      return { ok: false, error: `${r.status} ${r.reason ?? ''}`.trim() };
    }
  }

  const fanOut = async (ev: NotificationEvent): Promise<void> => {
    const fg = new Set(deps.clients().filter((c) => c.foreground).map((c) => c.deviceId));
    const targets = devices().filter((d) => !fg.has(d.id));
    if (!targets.length || !keyStored()) return;
    for (const d of targets) {
      const r = await send(d, ev);
      if (!r.ok) console.warn(`[push] ${d.name}: ${r.error}`);
    }
  };

  // ── Live Activity: the latest AwarenessNow to every registered activity whose app is not in the foreground (that one updates itself) ──
  const liveMinMs = deps.liveMinMs ?? LIVE_MIN_MS;
  const live: { sentAt: number; focusId: string | null | undefined; pending: AwarenessNow | null; timer: ReturnType<typeof setTimeout> | null } = { sentAt: 0, focusId: undefined, pending: null, timer: null };
  const clearLive = (id: string): void => void ctx.db.query('UPDATE devices SET live_token = NULL, live_env = NULL, live_focus_only = 0 WHERE id = ?').run(id);
  const sendLive = async (now: AwarenessNow, urgent: boolean): Promise<void> => {
    live.sentAt = Date.now();
    live.pending = null;
    if (live.timer) { clearTimeout(live.timer); live.timer = null; }
    const fg = new Set(deps.clients().filter((c) => c.foreground).map((c) => c.deviceId));
    const targets = ctx.db.query<{ id: string; name: string; live_token: string; live_env: ApnsEnv; live_focus_only: number }, []>(
      "SELECT id, name, live_token, live_env, live_focus_only FROM devices WHERE revoked_at IS NULL AND platform = 'ios' AND live_token IS NOT NULL").all().filter((d) => !fg.has(d.id));
    if (!targets.length || !keyStored()) return;
    for (const d of targets) {
      const end = !now.focus && d.live_focus_only === 1; // started for a focus session only: it ends with the session
      const r = await deliver(d.live_env, liveRequest(now, d.live_token, { urgent, end }), () => clearLive(d.id));
      if (end && r.ok) clearLive(d.id);
      if (!r.ok) console.warn(`[push] live activity, ${d.name}: ${r.error}`);
    }
  };
  /** focus started / ended → now; anything else at most once per LIVE_MIN_MS, the newest state sent when the minute is over */
  const onAwareness = (now: AwarenessNow): void => {
    const focusId = now.focus?.id ?? null;
    const urgent = live.focusId !== undefined && focusId !== live.focusId;
    live.focusId = focusId;
    const wait = liveMinMs - (Date.now() - live.sentAt);
    if (urgent || wait <= 0) { void sendLive(now, urgent).catch((e) => console.warn('[push]', e instanceof Error ? e.message : e)); return; }
    live.pending = now;
    live.timer ??= setTimeout(() => { live.timer = null; if (live.pending) void sendLive(live.pending, false).catch((e) => console.warn('[push]', e instanceof Error ? e.message : e)); }, wait);
    live.timer.unref?.();
  };

  const off = ctx.bus.subscribe((f) => {
    if (f.type === 'secrets.updated') jwt = null; // a replaced key takes effect on the next push
    else if (f.type === 'awareness.updated') onAwareness(f.data as AwarenessNow);
    else if (f.type === 'notification' && !muted) void fanOut(f.data as NotificationEvent).catch((e) => console.warn('[push]', e instanceof Error ? e.message : e));
  });

  return {
    status: () => { const k = keySource(); return { key: k !== null, source: k?.source ?? null, key_name: k?.name ?? null, devices: devices().length }; },
    register(deviceId, token, env) {
      if (deviceId === 'mac') throw apiError('invalid_request', 'Only a paired iPhone registers a push token', { field: 'token' });
      ctx.db.query('UPDATE devices SET push_token = NULL, push_env = NULL WHERE push_token = ? AND id != ?').run(token, deviceId); // re-paired phone
      ctx.db.query('UPDATE devices SET push_token = ?, push_env = ?, push_updated_at = ? WHERE id = ?').run(token, env, nowIso(), deviceId);
    },
    registerLive(deviceId, token, env, focusOnly) {
      if (deviceId === 'mac') throw apiError('invalid_request', 'Only a paired iPhone registers a Live Activity token', { field: 'token' });
      ctx.db.query('UPDATE devices SET live_token = ?, live_env = ?, live_focus_only = ? WHERE id = ?').run(token, token ? env : null, token && focusOnly ? 1 : 0, deviceId);
    },
    async test() {
      muted = true; // the APNs leg below goes to every token, not only backgrounded ones
      let ev: NotificationEvent;
      try {
        ev = ctx.notifications.notify({ id: `n-test-${randomUUID()}`, title: 'Test notification', body: 'Notifications from Maeve reach this device.', source: 'system', persist: false, quiet: false });
      } finally { muted = false; }
      const live = deps.clients();
      const app = { mac: live.filter((c) => c.platform === 'mac').length, ios: live.filter((c) => c.platform === 'ios').length };
      const targets = devices();
      if (!keyStored()) return { id: ev.id, app, push: { status: 'not_configured', devices: [] } };
      if (!targets.length) return { id: ev.id, app, push: { status: 'no_devices', devices: [] } };
      const results = await Promise.all(targets.map(async (d) => ({ d, r: await send(d, ev) })));
      const out = results.map(({ d, r }) => ({ id: d.id, name: d.name, status: r.ok ? 'sent' as const : 'error' as const, error: r.ok ? null : r.error }));
      const status = out.some((o) => o.status === 'sent') ? 'sent' : results.every(({ r }) => !r.ok && r.error === 'not_configured') ? 'not_configured' : 'error';
      return { id: ev.id, app, push: { status, devices: out } };
    },
    send,
    stop() { off(); if (live.timer) clearTimeout(live.timer); for (const s of sessions.values()) s.close(); sessions.clear(); },
  };
}
