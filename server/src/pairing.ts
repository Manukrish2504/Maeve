// pairing.ts — SPEC §4.17 / PROTOCOL §2.1–§2.5: Bonjour advertisement (`dns-sd -R`, respawned when it dies), 6-digit pairing codes
// (600 s, single use, 5 wrong attempts → 429 and the code is dead; in memory, DATA §3), per-device tokens (32 random bytes base64url,
// stored as sha256 in `devices.token_hash`), the synthetic `mac` device for the config token, bearer authentication, list and revoke.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { LOCAL_HOSTNAME, PROTOCOL_VERSION, VERSION, killStale, reEscape } from './config.ts';
import type { Ctx, Pairing } from './ctx.ts';
import { MAC_DEVICE, deviceToWire, nowIso, uuid } from './db.ts';
import type { DeviceRow } from './db.ts';
import { apiError } from './errors.ts';
import type { Device, PairBody, PairingCodeResponse, PairResponse } from './protocol.ts';

export const CODE_TTL_MS = 600_000;
export const MAX_ATTEMPTS = 5;
export const RETRY_AFTER_S = 60;
const LAST_SEEN_MIN_MS = 60_000;
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Wrong guesses are counted per address, so one device on the network cannot burn the owner's code before they type it;
 * `MAX_TOTAL` still ends a code that many addresses are guessing at (30 in a million). */
export const MAX_TOTAL = 30;
interface Code { code: string; expiresAt: number; attempts: number; by: Map<string, number> }

export function createPairing(ctx: Ctx, now: () => number = Date.now): Pairing {
  let current: Code | null = null;
  const live = (): Code | null => (current && current.expiresAt > now() ? current : (current = null));
  const configHash = sha256(ctx.config.pairingToken);

  return {
    createCode(): PairingCodeResponse {
      current = { code: String(randomInt(0, 1_000_000)).padStart(6, '0'), expiresAt: now() + CODE_TTL_MS, attempts: 0, by: new Map() };
      return { code: current.code, expires_at: new Date(current.expiresAt).toISOString(), ttl_s: CODE_TTL_MS / 1000 };
    },

    redeem(body: PairBody, ip: string | null, hosts: string[] = []): PairResponse {
      const c = live();
      if (!c) throw apiError('gone', 'That pairing code expired or was already used. Generate a new code on your Mac.');
      const limited = () => apiError('rate_limited', 'Too many wrong codes; that code is no longer valid. Generate a new one.', { retry_after_s: RETRY_AFTER_S });
      if ((c.by.get(ip ?? '') ?? 0) >= MAX_ATTEMPTS) throw limited();   // refused before comparing: no more guesses from here
      if (!same(c.code, body.code)) {
        const mine = (c.by.get(ip ?? '') ?? 0) + 1;
        c.by.set(ip ?? '', mine);
        c.attempts += 1;
        if (c.attempts >= MAX_TOTAL) current = null;
        if (mine >= MAX_ATTEMPTS) throw limited();
        throw apiError('not_found', "That code didn't work", { attempts_left: MAX_ATTEMPTS - mine });
      }
      current = null; // single use
      const token = randomBytes(32).toString('base64url');
      const id = uuid();
      const created = new Date(now()).toISOString();
      ctx.db.query('INSERT INTO devices (id, name, platform, token_hash, created_at, last_ip) VALUES (?, ?, ?, ?, ?, ?)').run(id, body.name, body.platform, sha256(token), created, ip);
      const device: Device = { id, name: body.name, platform: body.platform, created_at: created, last_seen_at: null, last_ip: ip, current: true };
      ctx.bus.emit('device.paired', { ...device, current: false });
      return {
        token, device,
        server: { server_id: ctx.config.serverId, name: 'Maeve', host: LOCAL_HOSTNAME, port: ctx.config.port, version: VERSION, protocol: PROTOCOL_VERSION, tls_spki_sha256: ctx.config.tlsSpkiHash, hosts },
      };
    },

    listDevices(currentDeviceId: string | null): Device[] {
      const rows = ctx.db.query<DeviceRow, []>('SELECT * FROM devices WHERE revoked_at IS NULL ORDER BY created_at').all();
      return [MAC_DEVICE(currentDeviceId === 'mac'), ...rows.map((d) => deviceToWire(d, d.id === currentDeviceId))];
    },

    revoke(id: string): void {
      if (id === 'mac') throw apiError('conflict', 'This Mac cannot be removed');
      const r = ctx.db.query('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(nowIso(), id);
      if (!r.changes) throw apiError('not_found', 'No such device');
      ctx.bus.emit('device.removed', { id });
    },

    authenticate(token: string): Device | null {
      if (!token) return null;
      const hash = sha256(token);
      if (same(hash, configHash)) return MAC_DEVICE(true);
      const row = ctx.db.query<DeviceRow, [string]>('SELECT * FROM devices WHERE token_hash = ? AND revoked_at IS NULL').get(hash);
      if (!row) return null;
      if (!row.last_seen_at || Date.parse(row.last_seen_at) < now() - LAST_SEEN_MIN_MS) {
        row.last_seen_at = new Date(now()).toISOString();
        ctx.db.query('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(row.last_seen_at, row.id);
      }
      return deviceToWire(row, true);
    },

    pairingOpen: () => live() !== null,
  };
}

let bonjourLive = false;
/** `GET /api/status` `checks.bonjour`: the `dns-sd -R` advertisement is registered and its process alive. */
export const bonjourActive = (): boolean => bonjourLive;

/** PROTOCOL §2.1: `dns-sd -R "Maeve" _maeve._tcp . <port> v=1 id=<server_id> host=<hostname>`, respawned with backoff while the server runs. */
export function startBonjour(ctx: Ctx, port = ctx.config.port): () => void {
  if (!port) return () => {}; // tests / port 0: nothing to advertise
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const spawn = (): void => {
    if (stopped) return;
    try {
      const startedAt = Date.now();
      killStale(`^dns-sd -R .*_maeve\\._tcp.* ${port} .*id=${reEscape(ctx.config.serverId)}`, 'dns-sd'); // a hard-killed Core's advertisement (dns-sd blanks its `.` arg in ps)
      const p = Bun.spawn(['dns-sd', '-R', ctx.config.settings.bonjourName, '_maeve._tcp', '.', String(port), 'v=1', `id=${ctx.config.serverId}`, `host=${LOCAL_HOSTNAME}`], { stdout: 'pipe', stderr: 'ignore' });
      proc = p;
      // live = dns-sd printed "Name now registered and active" (the advertisement is up), not merely "dns-sd exists"
      void (async () => { let buf = ''; try { for await (const c of p.stdout) { buf += new TextDecoder().decode(c); if (/registered and active/.test(buf)) { bonjourLive = true; buf = ''; } else buf = buf.slice(-200); } } catch { /* exited */ } })();
      p.exited.then((code) => {
        bonjourLive = false;
        if (stopped) return;
        failures = Date.now() - startedAt > 60_000 ? 0 : failures + 1;
        const delay = Math.min(60_000, 1_000 * 2 ** failures);
        console.warn(`[bonjour] dns-sd exited (${code}); restarting in ${delay / 1000}s`);
        timer = setTimeout(spawn, delay);
      });
    } catch (e) {
      console.warn('[bonjour] dns-sd unavailable:', e instanceof Error ? e.message : e);
    }
  };
  spawn();
  return () => {
    stopped = true;
    bonjourLive = false;
    if (timer) clearTimeout(timer);
    proc?.kill();
  };
}
