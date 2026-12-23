// test/whatsapp-out.test.ts — SPEC §4.20 "text Priya on WhatsApp that I'm running late" end to end, without WhatsApp: a fake bridge store
// (messages.db + whatsapp.db), a fake bridge REST server, and the REAL vendored whatsapp MCP server (uv) talking to them. Covers contact
// lookup + disambiguation data, the one send card (name + number + exact text, editable body), Allow with an edited body → the bridge gets
// exactly that text, "Always allow messages to Priya" → a recipient rule that lets the next send through, and the group / file rules.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Approvals, applyDraftEdit, specFromDecision } from '../src/approvals.ts';
import { EventBus } from '../src/bus.ts';
import { contactName } from '../src/channels/whatsapp.ts';
import { MAEVE_HOME } from '../src/config.ts';
import { activeRules, openDb } from '../src/db.ts';
import { decide, minimalEnv, registerWhatsappContacts } from '../src/gate.ts';
import type { GateCtx } from '../src/gate.ts';
import { withMcpClient } from '../src/tools/connectors.ts';
import { WHATSAPP_MCP_DIR } from '../src/tools/index.ts';

const STORE = mkdtempSync(join(process.env.MAEVE_TEST_TMP ?? tmpdir(), 'maeve-wa-store-'));
const PRIYA = '447700900123@s.whatsapp.net';
const PRIYA_P = '447700900456@s.whatsapp.net';
const FAMILY = '120363000000000001@g.us';
const sends: Record<string, unknown>[] = [];
let bridge: ReturnType<typeof Bun.serve>;
const uv = Bun.which('uv');
const mcpReady = !!uv && existsSync(join(WHATSAPP_MCP_DIR, '.venv'));

beforeAll(() => {
  // the bridge's own store, as whatsmeow / the patched bridge lay it out
  const m = new Database(join(STORE, 'messages.db'));
  m.run('CREATE TABLE chats (jid TEXT PRIMARY KEY, name TEXT, last_message_time TIMESTAMP)');
  m.run('CREATE TABLE messages (id TEXT, chat_jid TEXT, sender TEXT, content TEXT, timestamp TIMESTAMP, is_from_me BOOLEAN, media_type TEXT, filename TEXT, url TEXT, media_key BLOB, file_sha256 BLOB, file_enc_sha256 BLOB, file_length INTEGER, PRIMARY KEY (id, chat_jid))');
  m.run("INSERT INTO chats VALUES (?, 'Priya Sharma', '2026-10-28 18:00:00+00:00'), (?, 'Family', '2026-10-28 19:00:00+00:00'), ('15550001111@s.whatsapp.net', '15550001111', NULL)", [PRIYA, FAMILY]);
  m.close();
  const w = new Database(join(STORE, 'whatsapp.db'));
  w.run('CREATE TABLE whatsmeow_contacts (our_jid TEXT, their_jid TEXT, first_name TEXT, full_name TEXT, push_name TEXT, business_name TEXT, redacted_phone TEXT, PRIMARY KEY (our_jid, their_jid))');
  w.run('CREATE TABLE whatsmeow_lid_map (lid TEXT PRIMARY KEY, pn TEXT UNIQUE NOT NULL)');
  w.run("INSERT INTO whatsmeow_contacts VALUES ('me', ?, 'Priya', 'Priya Sharma', 'Pri', '', NULL), ('me', ?, 'Priya', 'Priya Patel', 'PP', '', NULL), ('me', '15550001111@s.whatsapp.net', '', '', 'Dave B', '', NULL), ('me', '99999@lid', '', 'Lid Person', '', '', NULL)", [PRIYA, PRIYA_P]);
  w.run("INSERT INTO whatsmeow_lid_map VALUES ('99999', '15550002222')");
  w.close();
  bridge = Bun.serve({
    port: 0,
    async fetch(req) {
      if (req.headers.get('x-maeve-secret') !== 'out-secret') return new Response('unauthorized', { status: 401 });
      if (new URL(req.url).pathname === '/api/send') { sends.push((await req.json()) as Record<string, unknown>); return Response.json({ success: true, message: 'Message sent', id: `3EB0${sends.length}` }); }
      return new Response('not found', { status: 404 });
    },
  });
  registerWhatsappContacts((r) => contactName(r, STORE));
});
afterAll(() => { bridge.stop(true); registerWhatsappContacts(null); rmSync(STORE, { recursive: true, force: true }); });

const mcp = () => ({
  type: 'stdio' as const, command: uv!, args: ['--directory', WHATSAPP_MCP_DIR, 'run', 'main.py'],
  env: { ...minimalEnv(), WA_API_SECRET: 'out-secret', WA_STORE_DIR: STORE, MESSAGES_DB_PATH: join(STORE, 'messages.db'), WHATSAPP_API_BASE_URL: `http://127.0.0.1:${bridge.port}/api` },
});
const list = (r: unknown): unknown[] => (r as { content: { text: string }[] }).content.map((b) => JSON.parse(b.text)); // FastMCP: one block per list item
const json = (r: unknown): unknown => list(r)[0];
const gctx = (over: Partial<GateCtx> = {}): GateCtx => ({
  threadId: 'main', turnId: 't1', background: false, caution: 'standard', tainted: false, ownerDriving: false, checkoutArmed: false, lastPage: null,
  refIndex: new Map(), rules: [], grants: [], toolMeta: new Map(), connectorModes: {}, siteModes: {}, actionRemoteCount: 0, serverSource: 'stdio', ...over,
});

describe('WhatsApp contact names for send cards (SPEC §4.20)', () => {
  test('address-book name first, then the chat name, then the push name marked ~; groups by chat name; LIDs via the lid map; unknown → null', () => {
    expect(contactName('447700900123', STORE)).toBe('Priya Sharma');
    expect(contactName('+44 7700 900456', STORE)).toBe('Priya Patel'); // no chat yet: the address book still knows her
    expect(contactName(`${PRIYA.replace('@', ':3@')}`, STORE)).toBe('Priya Sharma');
    expect(contactName(FAMILY, STORE)).toBe('Family');
    expect(contactName('15550001111', STORE)).toBe('~Dave B'); // the chat name is just the number → the self-chosen push name
    expect(contactName('15550002222', STORE)).toBe('Lid Person');
    expect(contactName('15559999999', STORE)).toBeNull();
    expect(contactName('447700900123', join(STORE, 'missing'))).toBeNull();
  });
});

describe('"text Priya on WhatsApp that I\'m running late" (fake bridge + the real whatsapp MCP server)', () => {
  test.skipIf(!mcpReady)('search_contacts finds both Priyas (the model disambiguates with an options card); get_direct_chat_by_contact resolves the JID', async () => {
    await withMcpClient(mcp(), async (c) => {
      const found = list(await c.callTool({ name: 'search_contacts', arguments: { query: 'priya' } })) as { name: string; jid: string }[];
      expect(found.map((f) => [f.name, f.jid]).sort()).toEqual([['Priya Patel (+447700900456)', PRIYA_P], ['Priya Sharma (+447700900123)', PRIYA]]); // name + phone, so two Priyas are told apart
      expect(list(await c.callTool({ name: 'search_contacts', arguments: { query: 'family' } }))).toEqual([]); // groups are not contacts
      expect(json(await c.callTool({ name: 'get_direct_chat_by_contact', arguments: { sender_phone_number: '447700900123' } }))).toMatchObject({ jid: PRIYA, name: 'Priya Sharma (+447700900123)' });
    }, 60_000);
  }, 90_000);

  test.skipIf(!mcpReady)('one send card → Allow with an edited body sends exactly that text; "Always allow messages to Priya Sharma" lets the next one through', async () => {
    const db = openDb(join(MAEVE_HOME, 'wa-out.db'));
    const approvals = new Approvals(db, new EventBus(), { agentName: () => 'Maeve', notify: () => {} });
    const tool = 'mcp__whatsapp__send_message';
    const input = { recipient: '447700900123', message: "Running 10 min late, sorry!" };
    const d = decide(tool, input, gctx());
    expect(d.verdict).toBe('ask');
    const spec = specFromDecision(d, input);
    expect(spec).toMatchObject({ kind: 'send', title: 'Send WhatsApp message to Priya Sharma (+447700900123)', channel: 'message' });
    expect(spec.draft).toMatchObject({ body: "Running 10 min late, sorry!", editable: ['body'] });
    const a = approvals.create({ threadId: 'main', toolUseId: 'tu1', tool, spec, ownerAsked: "text Priya on WhatsApp that I'm running late", maeveSays: null, tainted: false, background: false });
    expect(a.details).toMatchObject({ to: ['Priya Sharma <+447700900123>'] });
    const outcome = approvals.wait(a.id);
    // the app sends every draft field when the owner edits; only `body` is editable here, and it lands on `message`
    approvals.decide(a.id, { decision: 'allow_scope', scope: 'always', draft: { to: ['+15550009999'], cc: [], bcc: [], subject: '', body: "Running 15 min late, sorry! 🙏" } }, { id: 'dev1', name: 'Mac' });
    const o = await outcome;
    expect(o.status).toBe('allowed');
    const updated = applyDraftEdit(input, o.status === 'allowed' ? o.draft : null, o.approval.draft?.editable ?? []);
    expect(updated).toEqual({ recipient: '447700900123', message: "Running 15 min late, sorry! 🙏" });
    const rules = activeRules(db);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ kind: 'send', tool, pattern: '+447700900123', scope: 'always', label: 'Always allow messages to Priya Sharma' });
    await withMcpClient(mcp(), async (c) => {
      expect(json(await c.callTool({ name: tool.split('__')[2]!, arguments: updated }))).toEqual({ success: true, message: 'Message sent' });
    }, 60_000);
    expect(sends.at(-1)).toEqual({ recipient: '447700900123', message: "Running 15 min late, sorry! 🙏" });
    // next time: the rule allows a send to Priya (any spelling), never to Priya Patel, a group, or while tainted
    expect(decide(tool, { recipient: PRIYA, message: 'On my way' }, gctx({ rules })).source).toBe('gate_rule');
    expect(decide(tool, { recipient: '447700900456', message: 'On my way' }, gctx({ rules })).verdict).toBe('ask');
    expect(decide(tool, { recipient: FAMILY, message: 'On my way' }, gctx({ rules: [{ ...rules[0]!, pattern: FAMILY }] })).verdict).toBe('ask');
    expect(decide(tool, { recipient: PRIYA, message: 'On my way' }, gctx({ rules, tainted: true })).verdict).toBe('ask');
    expect(decide('mcp__whatsapp__send_file', { recipient: PRIYA, media_path: '~/Maeve/memory/people.md' }, gctx({ rules })).verdict).toBe('deny');
    db.close();
  }, 90_000);
});
