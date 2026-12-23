import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkForUpdate, isNewer, updateNotice } from '../src/update.ts';

test('update check: a newer release is announced once; same, older and missing releases are not', async () => {
  expect(isNewer('v0.2.0', '0.1.0')).toBe(true);
  expect(isNewer('v0.1.10', '0.1.9')).toBe(true);
  expect(isNewer('v0.1.0', '0.1.0')).toBe(false);
  expect(isNewer('0.0.9', '0.1.0')).toBe(false);
  const told: { title: string; body: string; details?: string; link?: { url: string } }[] = [];
  const ctx = { notifications: { notify: (n: (typeof told)[number]) => { told.push(n); } } } as never;
  const seen = join(mkdtempSync(join(tmpdir(), 'upd-')), 'seen');
  const release = (tag: string, ok = true) => (async () => new Response(JSON.stringify({ tag_name: tag, html_url: 'https://example.test/r' }), { status: ok ? 200 : 404 })) as unknown as typeof fetch;
  expect(await checkForUpdate(ctx, release('v0.2.0'), seen, '0.1.0')).toBe('v0.2.0');
  expect(await checkForUpdate(ctx, release('v0.2.0'), seen, '0.1.0')).toBeNull();   // told already
  expect(await checkForUpdate(ctx, release('v0.1.0'), seen, '0.1.0')).toBeNull();
  expect(await checkForUpdate(ctx, release('v9.0.0', false), seen, '0.1.0')).toBeNull();
  expect(told.length).toBe(1);
  expect(told[0]!.title).toBe('Maeve 0.2.0 is available');
  expect(told[0]!.body).toBe("You have 0.1.0. Click to see what's new and how to update.");
  expect(told[0]!.link?.url).toBe('https://example.test/r');
});

test('update notice: the release notes, the steps for this copy, and the release page; long notes are cut at a line end', () => {
  const n = updateNotice({ tag_name: 'v0.2.0', html_url: 'https://github.com/o/r/releases/tag/v0.2.0', published_at: '2026-12-20T03:00:00Z',
    body: '<!-- hidden -->\r\n## Highlights\r\n- Faster replies\r\n- A camera in Maeve Control' }, '0.1.0', '/Users/someone/projects/Maeve');
  expect(n.title).toBe('Maeve 0.2.0 is available');
  expect(n.details).toContain("**What's new** (released 20 December 2026)");
  expect(n.details).toContain('## Highlights\n- Faster replies\n- A camera in Maeve Control');
  expect(n.details).not.toContain('hidden');
  expect(n.details).toContain('**How to update** (you have 0.1.0)');
  expect(n.details).toContain('`git pull`');
  expect(n.details).toContain('`scripts/install.sh`');
  expect(n.link).toEqual({ label: 'Release on GitHub', url: 'https://github.com/o/r/releases/tag/v0.2.0' });
  expect(n.body).toBe('You have 0.1.0. New: Faster replies (+1 more).');
  const long = updateNotice({ tag_name: 'v0.3.0', body: Array.from({ length: 200 }, (_, i) => `- change ${i}`).join('\n') }, '0.2.0');
  expect(long.details).toContain('…the rest is on GitHub.');
  expect(long.details).not.toContain('change 199');
  expect(long.link?.url).toBe('https://github.com/Manukrish2504/Maeve/releases');
  expect(updateNotice({ tag_name: 'v0.3.0', body: '' }, '0.2.0').details).toContain('This release came without notes');
});
