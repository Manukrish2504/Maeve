// skills.ts — the owner's side of skills (PROTOCOL §3.17): skills other agents on this Mac already have (the shared ~/.agents/skills folder
// and ~/.claude/skills) can be copied into Maeve's own ~/Maeve/.claude/skills, and the owner can write, edit and delete skills.
// A skill is a folder with a SKILL.md; names are lowercase-with-dashes, so a name can never leave the skills folder.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { SERVER_PATH, wsPath } from './config.ts';
import { apiError } from './errors.ts';

export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
export type SkillSource = { id: string; label: string; dir: string };
export const SKILL_SOURCES: SkillSource[] = [
  { id: 'shared', label: 'this Mac', dir: join(homedir(), '.agents', 'skills') },
  { id: 'claude-code', label: 'Claude Code', dir: join(homedir(), '.claude', 'skills') },
];

/** One frontmatter value; `key: >` / `key: |` blocks are joined into one line. */
export function frontmatter(body: string, key: string): string {
  const fm = /^---\n([\s\S]*?)\n---/.exec(body)?.[1] ?? '';
  const m = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(fm);
  if (!m) return '';
  let v = m[1]!.trim();
  if (/^[>|][+-]?$/.test(v)) v = (/^((?:[ \t]+.*\n?)+)/.exec(fm.slice(m.index + m[0].length + 1))?.[1] ?? '').split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
  return v.replace(/^["']|["']$/g, '');
}

const mine = (name: string): string => wsPath('.claude', 'skills', name);
export const builtIn = (name: string): boolean => existsSync(join(SERVER_PATH, 'skills', name, 'SKILL.md'));

/** Skills found in the other agents' folders that Maeve does not have yet. The first source that has a name wins. */
export function availableSkills(sources = SKILL_SOURCES): { name: string; description: string; source: string; source_label: string }[] {
  const out: { name: string; description: string; source: string; source_label: string }[] = [], seen = new Set<string>();
  for (const s of sources) {
    let names: string[] = [];
    try { names = readdirSync(s.dir).sort(); } catch { continue; }
    for (const name of names) {
      const file = join(s.dir, name, 'SKILL.md');
      if (!SKILL_NAME.test(name) || seen.has(name) || existsSync(mine(name)) || !existsSync(file)) continue;
      seen.add(name);
      out.push({ name, description: frontmatter(readFileSync(file, 'utf8'), 'description'), source: s.id, source_label: s.label });
    }
  }
  return out;
}

/** Copies whole skill folders (scripts and references too) into Maeve's skills. Returns how many were copied. */
export function importSkills(items: { source: string; name: string }[], sources = SKILL_SOURCES): number {
  let n = 0;
  for (const it of items) {
    const dir = sources.find((s) => s.id === it.source)?.dir;
    if (!dir || !SKILL_NAME.test(it.name)) throw apiError('invalid_request', `Unknown skill ${it.source}/${it.name}`, { field: 'items' });
    const from = join(dir, it.name);
    if (!existsSync(join(from, 'SKILL.md')) || existsSync(mine(it.name))) continue;
    cpSync(from, mine(it.name), { recursive: true, dereference: true });
    n++;
  }
  return n;
}

export function saveSkill(name: string, content: string): void {
  if (!SKILL_NAME.test(name)) throw apiError('invalid_request', 'Use lowercase letters, numbers and dashes for the name', { field: 'name' });
  if (!frontmatter(content, 'description')) throw apiError('invalid_request', 'A skill needs a description line at the top, so Maeve knows when to use it', { field: 'content' });
  mkdirSync(mine(name), { recursive: true });
  writeFileSync(join(mine(name), 'SKILL.md'), content);
}

/** Built-in skills come back at the next start, so they are not deleted: edit them instead. */
export function deleteSkill(name: string): void {
  if (!SKILL_NAME.test(name) || !existsSync(mine(name)) || !statSync(mine(name)).isDirectory()) throw apiError('not_found', 'No such skill');
  if (builtIn(name)) throw apiError('conflict', 'Built-in skills cannot be deleted');
  rmSync(mine(name), { recursive: true, force: true });
}
