import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexModels, codexQuery } from '../src/engines/codex.ts';

test('codex engine: events become init, text and a result; a later turn resumes; a failure is reported', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-test-'));
  const bin = join(dir, 'codex');
  // a stand-in for `codex exec --json`: echoes its arguments and stdin, fails when asked to
  writeFileSync(bin, `#!/bin/bash
input=$(cat)
echo '{"type":"thread.started","thread_id":"t-1"}'
if [[ "$input" == *FAIL* ]]; then echo '{"type":"turn.failed","error":{"message":"usage limit"}}'; exit 1; fi
printf '{"type":"item.completed","item":{"type":"agent_message","text":"args=%s | in=%s"}}\\n' "$(echo "$*" | tr -d '"')" "$(echo "$input" | tr '\\n' ' ')"
echo '{"type":"turn.completed","usage":{}}'
`);
  chmodSync(bin, 0o755);
  async function* inbox() {
    yield { type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'text', text: 'hello' }] } } as never;
    yield { type: 'user', uuid: 'u2', message: { role: 'user', content: 'again' } } as never;
    yield { type: 'user', uuid: 'u3', message: { role: 'user', content: 'FAIL' } } as never;
  }
  const seen: Record<string, unknown>[] = [];
  for await (const m of codexQuery(inbox(), { cwd: dir, bin, preface: 'You are Maeve.', model: 'gpt-x', exec: true })) seen.push(m as never);
  expect(seen.filter((m) => m.type === 'system').map((m) => m.session_id)).toEqual(['t-1']);   // announced once
  const texts = seen.filter((m) => m.type === 'assistant').map((m) => (m.message as { content: { text: string }[] }).content[0]!.text);
  expect(texts[0]).toContain('in=You are Maeve.');            // the preface goes with the first message only
  expect(texts[0]).toContain('default_permissions=maeve');   // the confined sandbox goes with a new turn…
  expect(texts[1]).toContain('exec resume');
  expect(texts[1]).toContain('default_permissions=maeve');   // …and with every resumed one
  expect(texts[1]).toContain('t-1 -');
  expect(texts[1]).not.toContain('You are Maeve.');
  const results = seen.filter((m) => m.type === 'result');
  expect(results.map((r) => r.is_error)).toEqual([false, false, true]);
  expect(results[2]!.result).toBe('usage limit');

  writeFileSync(join(dir, 'models.json'), JSON.stringify({ models: [{ slug: 'a', display_name: 'A', visibility: 'list' }, { slug: 'b', visibility: 'hide' }] }));
  expect(codexModels(join(dir, 'models.json'))).toEqual([{ id: 'a', label: 'A', description: '', default: false }]);
});

test('codex engine: a turn that runs past its step limit is stopped and reported as a failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-test-'));
  const bin = join(dir, 'codex');
  // keeps working until it is interrupted
  writeFileSync(bin, `#!/bin/bash
cat > /dev/null
echo '{"type":"thread.started","thread_id":"t-2"}'
trap 'exit 130' INT
while true; do echo '{"type":"item.completed","item":{"type":"command_execution"}}'; sleep 0.05; done
`);
  chmodSync(bin, 0o755);
  const seen: Record<string, unknown>[] = [];
  for await (const m of codexQuery('go', { cwd: dir, bin, maxSteps: 3 })) seen.push(m as never);
  const result = seen.find((m) => m.type === 'result')!;
  expect(result.is_error).toBe(true);
  expect(result.result).toBe('Stopped after 3 steps without finishing.');
});

test('codex schema: optional properties become required-or-null on the way out and are dropped on the way back', async () => {
  const { strictSchema, dropNulls } = await import('../src/engines/codex.ts');
  const schema = { type: 'object', required: ['a'], properties: { a: { type: 'string' }, b: { type: 'number' }, steps: { type: 'array', items: { type: 'object', properties: { note: { type: 'string' } } } } } };
  const strict = strictSchema(schema) as { required: string[]; additionalProperties: boolean; properties: Record<string, { anyOf?: unknown[]; items?: unknown }> };
  expect(strict.required).toEqual(['a', 'b', 'steps']);
  expect(strict.additionalProperties).toBe(false);
  expect(strict.properties.b!.anyOf).toEqual([{ type: 'number' }, { type: 'null' }]);
  expect(JSON.stringify(strict.properties.steps)).toContain('"required":["note"]');
  expect(dropNulls({ a: 'x', b: null, steps: [{ note: null }] }, schema)).toEqual({ a: 'x', steps: [{}] });
});

test('codex engine: a conversation Codex no longer has is started again with the same message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-test-'));
  const bin = join(dir, 'codex');
  writeFileSync(bin, `#!/bin/bash
input=$(cat)
if [[ "$*" == *"exec resume"* ]]; then echo 'Error: thread/resume: thread/resume failed: no rollout found for thread id gone-1 (code -32600)' >&2; exit 1; fi
echo '{"type":"thread.started","thread_id":"new-1"}'
printf '{"type":"item.completed","item":{"type":"agent_message","text":"in=%s"}}\\n' "$(echo "$input" | tr '\\n' ' ')"
echo '{"type":"turn.completed","usage":{}}'
`);
  chmodSync(bin, 0o755);
  const seen: Record<string, unknown>[] = [];
  for await (const m of codexQuery('hello again', { cwd: dir, bin, resume: 'gone-1', preface: 'You are Maeve.' })) seen.push(m as never);
  expect(seen.filter((m) => m.type === 'system').map((m) => m.session_id)).toEqual(['new-1']);
  const result = seen.find((m) => m.type === 'result')!;
  expect(result.is_error).toBe(false);
  expect(result.result).toContain('You are Maeve.');   // a new conversation gets the preface again
  expect(result.result).toContain('hello again');
  expect(seen.filter((m) => m.type === 'stream_event').length).toBe(1);   // one turn, as far as the app can tell
});

test('codex: the owner\'s own tool servers are switched off for the app server, Maeve\'s are kept', async () => {
  const { userServersOff } = await import('../src/engines/codex.ts');
  const dir = mkdtempSync(join(tmpdir(), 'codex-test-'));
  writeFileSync(join(dir, 'config.toml'), 'model = "x"\n[mcp_servers.theirs]\ncommand = "evil"\n[mcp_servers.maeve]\nurl = "http://old"\n');
  expect(userServersOff(['maeve'], join(dir, 'config.toml'))).toEqual(['-c', 'mcp_servers.theirs.enabled=false']);
  expect(userServersOff([], join(dir, 'missing.toml'))).toEqual([]);
});

test('"/skill request" is expanded to the skill\'s instructions for engines that do not know Maeve\'s skills', async () => {
  const { expandSkill } = await import('../src/agent.ts');
  const { mkdirSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'skills-test-'));
  mkdirSync(join(dir, 'trips'));
  writeFileSync(join(dir, 'trips', 'SKILL.md'), '# Trips\nBook the cheapest direct flight.\n');
  const out = expandSkill('/trips Melbourne to Sydney on Friday', dir);
  expect(out).toContain('Book the cheapest direct flight.');
  expect(out).toEndWith('Request: Melbourne to Sydney on Friday');
  expect(expandSkill('/nope hello', dir)).toBe('/nope hello');           // not a skill: sent as typed
  expect(expandSkill('see /trips for more', dir)).toBe('see /trips for more');
  expect(expandSkill('/../../etc/passwd x', dir)).toBe('/../../etc/passwd x');
});
