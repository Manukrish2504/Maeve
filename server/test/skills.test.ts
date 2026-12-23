import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MAEVE_HOME ??= mkdtempSync(join(tmpdir(), 'maeve-skills-'));
const { availableSkills, deleteSkill, frontmatter, importSkills, saveSkill } = await import('../src/skills.ts');
const { wsPath } = await import('../src/config.ts');

test('skills: frontmatter blocks, import from another agent, save, delete, names cannot escape', () => {
  expect(frontmatter('---\nname: a\ndescription: >\n  Two\n  lines.\nstarter: Go\n---\n', 'description')).toBe('Two lines.');
  const dir = mkdtempSync(join(tmpdir(), 'other-skills-'));
  mkdirSync(join(dir, 'zz-other-test', 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'zz-other-test', 'SKILL.md'), '---\nname: zz-other-test\ndescription: Drive it.\n---\n');
  writeFileSync(join(dir, 'zz-other-test', 'scripts', 'a.sh'), 'echo hi');
  const sources = [{ id: 'shared', label: 'this Mac', dir }];
  expect(availableSkills(sources)).toEqual([{ name: 'zz-other-test', description: 'Drive it.', source: 'shared', source_label: 'this Mac' }]);
  expect(importSkills([{ source: 'shared', name: 'zz-other-test' }], sources)).toBe(1);
  expect(existsSync(wsPath('.claude', 'skills', 'zz-other-test', 'scripts', 'a.sh'))).toBe(true);
  expect(availableSkills(sources)).toEqual([]);   // already Maeve's
  expect(() => importSkills([{ source: 'shared', name: '../x' }], sources)).toThrow();
  expect(() => saveSkill('../evil', '---\ndescription: x\n---')).toThrow();
  expect(() => saveSkill('zz-mine', 'no frontmatter')).toThrow();
  saveSkill('zz-mine', '---\nname: zz-mine\ndescription: Mine.\n---\n');
  deleteSkill('zz-mine');
  deleteSkill('zz-other-test');
  expect(existsSync(wsPath('.claude', 'skills', 'zz-mine'))).toBe(false);
  expect(() => deleteSkill('zz-mine')).toThrow();
});
