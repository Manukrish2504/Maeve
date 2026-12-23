import { expect, test } from 'bun:test';
import type { NetworkInterfaceInfo } from 'node:os';
import { inTailnetRange, interfaceTailnetIps, parseTailscaleStatus, remoteHosts } from './remote.ts';

const v4 = (address: string, internal = false): NetworkInterfaceInfo => ({ address, family: 'IPv4', internal, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: null });
const v6 = (address: string): NetworkInterfaceInfo => ({ address, family: 'IPv6', internal: false, netmask: 'ffff::', mac: '00:00:00:00:00:00', cidr: null, scopeid: 0 });

test('100.64.0.0/10 range', () => {
  for (const ip of ['100.64.0.1', '100.101.102.103', '100.127.255.255']) expect(inTailnetRange(ip)).toBe(true);
  for (const ip of ['100.63.255.255', '100.128.0.0', '10.0.0.205', '192.168.1.2', '127.0.0.1', '100.64.0', 'fd7a:115c:a1e0::1', '100.64.0.256']) expect(inTailnetRange(ip)).toBe(false);
});

test('interface scan keeps only external IPv4 tailnet addresses', () => {
  const ifaces = {
    lo0: [v4('127.0.0.1', true)],
    en0: [v4('10.0.0.205'), v6('fe80::1')],
    utun4: [v4('100.101.102.103'), v6('fd7a:115c:a1e0::1')],
  };
  expect(interfaceTailnetIps(ifaces)).toEqual(['100.101.102.103']);
  expect(interfaceTailnetIps({ en0: [v4('192.168.1.4')] })).toEqual([]);
});

test('tailscale status --json: MagicDNS name then IPs, only while running', () => {
  const status = (over: object) => JSON.stringify({
    BackendState: 'Running', Self: { DNSName: 'macintosh.tail1234.ts.net.', TailscaleIPs: ['100.101.102.103', 'fd7a:115c:a1e0::1'] },
    CurrentTailnet: { MagicDNSEnabled: true }, ...over,
  });
  expect(parseTailscaleStatus(status({}))).toEqual(['macintosh.tail1234.ts.net', '100.101.102.103']);
  expect(parseTailscaleStatus(status({ CurrentTailnet: { MagicDNSEnabled: false } }))).toEqual(['100.101.102.103']);
  expect(parseTailscaleStatus(status({ BackendState: 'NeedsLogin' }))).toEqual([]);
  expect(parseTailscaleStatus('not json')).toEqual([]);
});

test('remoteHosts merges the CLI and interfaces, falls back to interfaces without a CLI', async () => {
  const ifaces = { utun4: [v4('100.101.102.103')], en0: [v4('10.0.0.2')] };
  const run = async () => JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'mac.tail1.ts.net.', TailscaleIPs: ['100.101.102.103'] } });
  expect(await remoteHosts({ ifaces, cli: '/x/tailscale', run, fresh: true })).toEqual(['mac.tail1.ts.net', '100.101.102.103']);
  expect(await remoteHosts({ ifaces, cli: null, fresh: true })).toEqual(['100.101.102.103']);
  expect(await remoteHosts({ ifaces: { en0: [v4('10.0.0.2')] }, cli: null, fresh: true })).toEqual([]);
  expect(await remoteHosts({ ifaces: {}, cli: '/x/tailscale', run: () => Promise.reject(new Error('boom')), fresh: true })).toEqual([]);
});

test('POST /pair → server.hosts, GET /api/status → remote_hosts, /health has neither; paired server answers off-loopback', async () => {
  const { startTestServer } = await import('../test/helpers.ts');
  const { networkInterfaces } = await import('node:os');
  const s = await startTestServer();
  try {
    const tls = { rejectUnauthorized: false };
    const health = (await (await fetch(`${s.baseUrl}/health`, { tls } as RequestInit)).json()) as Record<string, unknown>;
    expect(health).not.toHaveProperty('remote_hosts');
    expect(health).not.toHaveProperty('hosts');
    const status = await s.http<{ remote_hosts: unknown }>('GET', '/api/status');
    expect(Array.isArray(status.json.remote_hosts)).toBe(true);
    const code = (await s.http<{ code: string }>('POST', '/api/devices/pairing-code')).json.code;
    const pair = await fetch(`${s.baseUrl}/pair`, { method: 'POST', tls, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Test iPhone', platform: 'ios' }) } as RequestInit);
    expect(pair.status).toBe(201);
    const paired = (await pair.json()) as { server: { hosts: unknown; host: string } };
    expect(paired.server.hosts).toEqual(status.json.remote_hosts);
    // one server, several addresses: the same pinned certificate answers on 127.0.0.1, localhost and (once paired, 0.0.0.0) a LAN address
    const port = new URL(s.baseUrl).port;
    const lan = Object.values(networkInterfaces()).flatMap((l) => l ?? []).find((a) => a.family === 'IPv4' && !a.internal)?.address;
    for (const host of ['127.0.0.1', 'localhost', ...(lan ? [lan] : [])]) {
      const r = (await (await fetch(`https://${host}:${port}/health`, { tls } as RequestInit)).json()) as { server_id: string };
      expect(r.server_id).toBe(health.server_id as string);
    }
  } finally { await s.stop(); }
}, 60_000);
