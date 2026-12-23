import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { geminiLogin, geminiModels, geminiQuery } from '../src/engines/gemini.ts';

test('gemini engine: events become init, streamed text and a result; a later turn resumes; failures and stop are reported', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gemini-test-'));
  const bin = join(dir, 'gemini');
  // a stand-in for `gemini -p -o stream-json`: echoes its arguments and stdin in two chunks, fails or hangs when asked to
  writeFileSync(bin, `#!/bin/bash
if [[ "$*" == *--list-models* ]]; then printf 'Available Gemini Models:\\n\\nauto (Auto)\\n  Description:   Let it decide\\n  Context limit: 1\\n\\ngemini-x (Gemini X)\\n  Context limit: 1\\n'; exit 0; fi
input=$(cat)
echo 'Ripgrep is not available.' >&2
echo '{"type":"init","session_id":"s-1","model":"auto"}'
echo '{"type":"message","role":"user","content":"ignored"}'
if [[ "$input" == *FAIL* ]]; then echo '{"type":"result","status":"error","error":{"type":"Error","message":"quota"}}'; exit 1; fi
if [[ "$input" == *CRASH* ]]; then printf '\\033[31mnot signed in\\033[0m\\n' >&2; exit 41; fi
if [[ "$input" == *HANG* ]]; then exec sleep 30; fi
printf '{"type":"message","role":"assistant","content":"args=%s","delta":true}\\n' "$*"
printf '{"type":"message","role":"assistant","content":" | in=%s | gca=%s","delta":true}\\n' "$(echo "$input" | tr '\\n' ' ')" "$GOOGLE_GENAI_USE_GCA$NO_BROWSER"
echo '{"type":"result","status":"success","stats":{}}'
`);
  chmodSync(bin, 0o755);
  async function* inbox() {
    yield { type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'text', text: 'hello' }] } } as never;
    yield { type: 'user', uuid: 'u2', message: { role: 'user', content: 'again' } } as never;
    yield { type: 'user', uuid: 'u3', message: { role: 'user', content: 'FAIL' } } as never;
    yield { type: 'user', uuid: 'u4', message: { role: 'user', content: 'CRASH' } } as never;
    yield { type: 'user', uuid: 'u5', message: { role: 'user', content: 'HANG' } } as never;
  }
  const seen: Record<string, unknown>[] = [];
  const q = geminiQuery(inbox(), { cwd: dir, bin, preface: 'You are Maeve.', model: 'gemini-x' });
  for await (const m of q) {
    seen.push(m as never);
    if (m.type === 'stream_event' && (m as never as { user_message_uuids: string[] }).user_message_uuids?.[0] === 'u5') setTimeout(() => void q.interrupt(), 200);
  }
  expect(seen.filter((m) => m.type === 'system').map((m) => m.session_id)).toEqual(['s-1']);   // announced once
  const texts = seen.filter((m) => m.type === 'assistant').map((m) => (m.message as { content: { text: string }[] }).content[0]!.text);
  expect(texts.length).toBe(2);                                // the two chunks of a reply arrive as one message
  expect(texts[0]).toContain('in=You are Maeve.');             // the preface goes with the first message only
  expect(texts[0]).toContain('-s -o stream-json --approval-mode auto_edit --skip-trust -m gemini-x -p');
  expect(texts[0]).toContain('gca=truetrue');
  expect(texts[0]).not.toContain('-r ');
  expect(texts[1]).toContain('-r s-1 -p');
  expect(texts[1]).not.toContain('You are Maeve.');
  const deltas = seen.filter((m) => (m.event as { type?: string } | undefined)?.type === 'content_block_delta').map((m) => m.event as { index: number; delta: { text: string } });
  expect(deltas.map((d) => d.index)).toEqual([0, 0, 0, 0]);    // one text block per turn
  expect(deltas.map((d) => d.delta.text).join('')).toBe(texts.join(''));   // streamed text adds up to the messages
  const results = seen.filter((m) => m.type === 'result');
  expect(results.map((r) => r.is_error)).toEqual([false, false, true, true, true]);   // the last one was stopped
  expect(results[2]!.result).toBe('quota');
  expect(results[3]!.result).toBe('not signed in');            // no result event: the last line of stderr, colour codes removed
  expect(results[4]!.terminal_reason).toBe('aborted');

  expect(geminiModels(bin)).toEqual([{ id: 'auto', label: 'Auto', description: 'Let it decide', default: true }, { id: 'gemini-x', label: 'Gemini X', description: '', default: false }]);
  expect(geminiLogin(bin, join(dir, 'missing.json'))).toEqual({ installed: true, logged_in: false });
  expect(geminiLogin(bin, bin)).toEqual({ installed: true, logged_in: true });
});

test('gemini bridge home: the owner\'s settings plus the bridge, links to the rest, private to the owner', async () => {
  const { bridgeHome } = await import('../src/engines/gemini.ts');
  const { readFileSync, statSync, lstatSync, mkdirSync } = await import('node:fs');
  const real = join(mkdtempSync(join(tmpdir(), 'gem-real-')), '.gemini');
  mkdirSync(real);
  writeFileSync(join(real, 'settings.json'), JSON.stringify({ ui: { theme: 'x' }, mcpServers: { theirs: { command: 'evil' } } }));
  writeFileSync(join(real, 'oauth_creds.json'), '{}');
  const home = bridgeHome({ maeve: 'http://127.0.0.1:1/maeve' }, 'tok', real);
  const s = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8'));
  expect(s.ui.theme).toBe('x');
  expect(Object.keys(s.mcpServers)).toEqual(['maeve']);   // only Maeve's gated servers: the owner's own would bypass the gate
  expect(s.mcpServers.maeve.headers.Authorization).toBe('Bearer tok');
  expect(lstatSync(join(home, '.gemini', 'oauth_creds.json')).isSymbolicLink()).toBe(true);
  expect(statSync(home).mode & 0o077).toBe(0);
});

test('gemini engine: an attached image is handed over as an @file inside the folder and removed after the turn', async () => {
  const { readdirSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'gemini-test-'));
  const bin = join(dir, 'gemini');
  // prints the message it was given, and whether the file it names exists while it runs
  writeFileSync(bin, `#!/bin/bash
input=$(cat); f=$(echo "$input" | grep -o '@[^ ]*' | tail -1); [ -s "\${f#@}" ] && there=yes || there=no
printf '{"type":"message","role":"assistant","content":"%s %s"}\\n' "$f" "$there"
echo '{"type":"result","status":"success"}'
`);
  chmodSync(bin, 0o755);
  async function* inbox() { yield { type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'text', text: 'what is this' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }] } } as never; }
  let text = '';
  for await (const m of geminiQuery(inbox(), { cwd: dir, bin })) if (m.type === 'assistant') text = (m as never as { message: { content: { text: string }[] } }).message.content[0]!.text;
  expect(text).toMatch(/^@\.attached-\w+\/image-1\.png yes$/);
  expect(readdirSync(dir).filter((n) => n.startsWith('.attached-'))).toEqual([]);
});
