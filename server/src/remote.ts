// remote.ts — SPEC §4.17 "Away from home": the Mac's Tailscale addresses, so a paired iPhone can reach Maeve Core over the owner's
// private tailnet. Never a public tunnel. `tailscale status --json` when the CLI exists (PATH or inside Tailscale.app), else any local
// interface address in 100.64.0.0/10 (the tailnet range). Reported in `GET /api/status.remote_hosts` and `POST /pair.server.hosts`.
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';

export const TAILSCALE_APP_CLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
type Ifaces = ReturnType<typeof networkInterfaces>;

/** IPv4 in 100.64.0.0/10 (CGNAT space; Tailscale hands out its addresses from it). */
export function inTailnetRange(ip: string): boolean {
  const o = ip.split('.').map(Number);
  return o.length === 4 && o.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) && o[0] === 100 && o[1]! >= 64 && o[1]! <= 127;
}

export function interfaceTailnetIps(ifaces: Ifaces = networkInterfaces()): string[] {
  return Object.values(ifaces).flatMap((list) => list ?? []).filter((a) => a.family === 'IPv4' && !a.internal && inTailnetRange(a.address)).map((a) => a.address);
}

/** `tailscale status --json` → the MagicDNS name (trailing dot dropped), then its IPv4 tailnet addresses; [] unless it is running. */
export function parseTailscaleStatus(raw: string): string[] {
  try {
    const s = JSON.parse(raw) as { BackendState?: string; Self?: { DNSName?: string; TailscaleIPs?: string[] }; CurrentTailnet?: { MagicDNSEnabled?: boolean } | null };
    if (s.BackendState !== 'Running' || !s.Self) return [];
    const ips = (s.Self.TailscaleIPs ?? []).filter(inTailnetRange);
    const name = s.CurrentTailnet?.MagicDNSEnabled === false ? '' : (s.Self.DNSName ?? '').replace(/\.$/, '');
    return name ? [name, ...ips] : ips;
  } catch { return []; }
}

export function tailscaleCli(): string | null {
  return Bun.which('tailscale') ?? (existsSync(TAILSCALE_APP_CLI) ? TAILSCALE_APP_CLI : null);
}

async function runCli(cli: string): Promise<string> {
  const p = Bun.spawn([cli, 'status', '--json'], { stdout: 'pipe', stderr: 'ignore' });
  const timer = setTimeout(() => p.kill(), 3_000);
  try { return await new Response(p.stdout).text(); } finally { clearTimeout(timer); }
}

let cache: { at: number; hosts: string[] } | null = null;

/** Tailscale addresses of this Mac: CLI result plus any 100.64/10 interface address, de-duplicated; cached 30 s. */
export async function remoteHosts(opts: { ifaces?: Ifaces; cli?: string | null; run?: (cli: string) => Promise<string>; fresh?: boolean } = {}): Promise<string[]> {
  if (!opts.fresh && cache && Date.now() - cache.at < 30_000) return cache.hosts;
  const cli = opts.cli !== undefined ? opts.cli : tailscaleCli();
  const fromCli = cli ? parseTailscaleStatus(await (opts.run ?? runCli)(cli).catch(() => '')) : [];
  const hosts = [...new Set([...fromCli, ...interfaceTailnetIps(opts.ifaces)])];
  cache = { at: Date.now(), hosts };
  return hosts;
}
