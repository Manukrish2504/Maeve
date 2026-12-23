import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { antigravityQuery } from '../src/engines/antigravity.ts';

test('antigravity engine: reads streamed, Claude-style and result-only output; resumes; reports a failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-test-'));
  const bin = join(dir, 'agy');
  // a stand-in for `agy -p --output-format stream-json`: the shape depends on the prompt
  writeFileSync(bin, `#!/bin/bash
all="$*"
if [[ "$all" == *FAIL* ]]; then echo '{"type":"result","is_error":true,"result":"quota used up","conversation_id":"c-1"}'; exit 1; fi
if [[ "$all" == *STREAM* ]]; then
  echo '{"type":"init","conversation_id":"c-1"}'
  echo '{"text_delta":"Hel"}'; echo '{"text_delta":"lo"}'
  echo '{"type":"result","conversation_id":"c-1"}'
elif [[ "$all" == *"--conversation c-1"* ]]; then
  echo '{"type":"assistant","session_id":"c-1","message":{"content":[{"type":"text","text":"resumed"}]}}'
  echo '{"type":"result","result":"resumed","session_id":"c-1"}'
else
  echo '{"type":"result","result":"only a result","conversation_id":"c-1"}'
fi
`);
  chmodSync(bin, 0o755);
  async function* inbox() {
    for (const [i, text] of ['STREAM', 'again', 'FAIL'].entries()) yield { type: 'user', uuid: `u${i}`, message: { role: 'user', content: text } } as never;
  }
  const seen: Record<string, unknown>[] = [];
  for await (const m of antigravityQuery(inbox(), { cwd: dir, bin, preface: 'You are Maeve.' })) seen.push(m as never);
  expect(seen.filter((m) => m.type === 'system').map((m) => m.session_id)).toEqual(['c-1']);
  const texts = seen.filter((m) => m.type === 'assistant').map((m) => (m.message as { content: { text: string }[] }).content[0]!.text);
  expect(texts).toEqual(['Hello', 'resumed']);
  const results = seen.filter((m) => m.type === 'result');
  expect(results.map((r) => [r.is_error, r.result])).toEqual([[false, 'Hello'], [false, 'resumed'], [true, 'quota used up']]);

  const one: Record<string, unknown>[] = [];
  for await (const m of antigravityQuery('plain', { cwd: dir, bin })) one.push(m as never);
  expect(one.filter((m) => m.type === 'assistant').length).toBe(1);   // a result-only answer still becomes a message
  expect(one.find((m) => m.type === 'result')!.result).toBe('only a result');
});
