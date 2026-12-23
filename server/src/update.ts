// update.ts — "a new Maeve is out": once a day, ask GitHub for the latest release and tell the owner once per version, with the
// release notes, the steps to update this copy and the release's page.
// ponytail: it only tells; the owner updates by hand (git pull, install, rebuild). Add a self-updater when there are signed builds to fetch.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { SERVER_PATH, VERSION, wsPath } from './config.ts';
import type { Ctx } from './ctx.ts';
import { plainText } from './notifications.ts';
import type { NotifyParams } from './notifications.ts';

export const RELEASES_REPO = 'Manukrish2504/Maeve';
/** Release notes longer than this are cut at a line end, with the rest on GitHub. */
const NOTES_MAX = 1_500;

/** "v1.2.10" is newer than "1.2.9": numbers compared part by part, anything after a dash ignored. */
export function isNewer(tag: string, current: string): boolean {
  const parts = (v: string) => v.replace(/^v/i, '').split('-')[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const [a, b] = [parts(tag), parts(current)];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

export interface Release { tag_name: string; name?: string | null; body?: string | null; html_url?: string | null; published_at?: string | null }

/** The notice: a short line for the banner and WhatsApp; in the card, what is new, how to update this copy, and the release page. */
export function updateNotice(rel: Release, current: string, repo = resolve(SERVER_PATH, '..')): NotifyParams {
  const version = rel.tag_name.replace(/^v/i, '');
  const url = rel.html_url || `https://github.com/${RELEASES_REPO}/releases`;
  const when = rel.published_at ? new Date(rel.published_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : null;
  let notes = (rel.body ?? '').replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n/g, '\n').trim();
  if (notes.length > NOTES_MAX) notes = `${notes.slice(0, notes.lastIndexOf('\n', NOTES_MAX) > 0 ? notes.lastIndexOf('\n', NOTES_MAX) : NOTES_MAX).trimEnd()}\n\n…the rest is on GitHub.`;
  // the banner: what is new in a line (the first item of the notes, and how many more), never a raw link
  const items = notes.split('\n').filter((l) => /^\s*([-*+]|\d+[.)])\s+\S/.test(l)).map((l) => plainText(l, 90));
  const first = items[0] ?? (notes ? plainText(notes, 90) : '');
  const more = items.length > 1 ? ` (+${items.length - 1} more)` : '';
  const folder = repo.startsWith(homedir()) ? `~${repo.slice(homedir().length)}` : repo;
  const details = [
    `**What's new**${when ? ` (released ${when})` : ''}`,
    notes || 'This release came without notes: see GitHub for what changed.',
    `**How to update** (you have ${current})`,
    [
      `1. In Terminal, go to Maeve's folder: \`cd ${folder}\``,
      '2. Get the new version: `git pull`',
      '3. Update the server and workspace (your chats, memory and settings stay): `scripts/install.sh`',
      '4. Rebuild and reopen the Mac app: `scripts/build-apps.sh mac --run`',
    ].join('\n'),
  ].join('\n\n');
  return {
    title: `Maeve ${version} is available`,
    body: first ? `You have ${current}. New: ${first}${more}.` : `You have ${current}. Click to see what's new and how to update.`,   // banner and WhatsApp
    details, link: { label: 'Release on GitHub', url }, source: 'system', thread_id: 'main',
  };
}

export async function checkForUpdate(ctx: Pick<Ctx, 'notifications'>, fetcher: typeof fetch = fetch, seenFile = wsPath('.update-seen'), current = VERSION): Promise<string | null> {
  const r = await fetcher(`https://api.github.com/repos/${RELEASES_REPO}/releases/latest`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'maeve' }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) return null;   // no release yet, offline, or rate-limited: try again tomorrow
  const rel = (await r.json()) as Partial<Release>;
  const tag = rel.tag_name;
  if (!tag || !isNewer(tag, current)) return null;
  if (existsSync(seenFile) && readFileSync(seenFile, 'utf8').trim() === tag) return null;   // already told
  writeFileSync(seenFile, tag);
  ctx.notifications.notify(updateNotice({ ...rel, tag_name: tag }, current));
  return tag;
}
