import { expect, test } from 'bun:test';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { startBridge, type Guard } from '../src/engines/bridge.ts';

test('bridge: lists tools, runs the guard before every call, hides disabled tools, needs the secret path', async () => {
  const server = new McpServer({ name: 'demo', version: '1' });
  let ran = 0;
  for (const name of ['echo', 'send', 'off']) server.registerTool(name, { description: name, inputSchema: { text: z.string() } }, async ({ text }) => { ran++; return { content: [{ type: 'text', text: `${name}:${text}` }] }; });
  const seen: string[] = [];
  const guard: Guard = {
    before: async (s, source, tool, args) => {
      seen.push(`before ${s}/${source}/${tool}`);
      return tool === 'send' ? { id: 'x', allow: false, message: 'The owner declined this action.' } : { id: 'x', allow: true, args: { ...args, text: `${String(args.text)}!` } };
    },
    after: async (_id, _s, _source, tool, _args, out) => { seen.push(`after ${tool} ${'error' in out ? 'error' : 'ok'}`); return { note: 'checked' }; },
  };
  const bridge = startBridge({ demo: { type: 'sdk', name: 'demo', instance: server } as never, 'bad name': { type: 'sdk' } as never }, guard, ['mcp__demo__off']);
  const rpc = async (method: string, params: unknown = {}, url = bridge.urls.demo!, token = bridge.token) =>
    (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }));
  try {
    expect(Object.keys(bridge.urls)).toEqual(['demo']);
    expect((await rpc('initialize', { protocolVersion: '2025-06-18' })).status).toBe(200);
    const listed = (await (await rpc('tools/list')).json()) as { result: { tools: { name: string }[] } };
    expect(listed.result.tools.map((t) => t.name)).toEqual(['echo', 'send']);
    const ok = (await (await rpc('tools/call', { name: 'echo', arguments: { text: 'hi' } })).json()) as { result: { content: { text: string }[]; isError?: boolean } };
    expect(ok.result.content.map((c) => c.text)).toEqual(['echo:hi!', 'checked']);   // the guard's edited input ran; its note is appended
    const denied = (await (await rpc('tools/call', { name: 'send', arguments: { text: 'x' } })).json()) as { result: { content: { text: string }[]; isError: boolean } };
    expect(denied.result).toEqual({ content: [{ type: 'text', text: 'The owner declined this action.' }], isError: true });
    const off = (await (await rpc('tools/call', { name: 'off', arguments: { text: 'x' } })).json()) as { result: { isError: boolean } };
    expect(off.result.isError).toBe(true);
    expect(ran).toBe(1);                                                              // neither the denied nor the hidden tool ran
    expect(seen).toEqual(['before demo/sdk/echo', 'after echo ok', 'before demo/sdk/send']);
    expect((await rpc('tools/list', {}, bridge.urls.demo!, 'wrong')).status).toBe(401);
    const odd = (await (await rpc('tools/call', { name: 'other__echo', arguments: ['x'] })).json()) as { result: { isError: boolean } };
    expect(odd.result.isError).toBe(true);                                             // a name that could pass for another server's tool
  } finally { bridge.close(); }
});
