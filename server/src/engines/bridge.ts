// engines/bridge.ts — Maeve's own tools for an engine that is not the Claude Agent SDK (Codex, Gemini).
// The other agent connects to a loopback MCP endpoint per tool server; every `tools/call` passes through `guard` first
// (the same approval gate, cards, audit and injection labelling the SDK path runs as hooks), and only then reaches the real server.
// ponytail: plain JSON responses, no SSE stream and no server-initiated messages (progress, elicitation); switch to the SDK's
// streamable-HTTP server transport if a tool ever needs those.
import { randomBytes } from 'node:crypto';
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

export interface Guard {
  /** Decide (and, when the owner must be asked, wait). `id` names the call in the audit trail. */
  /** `source` is how the server is attached (sdk, http, sse, stdio): the gate only trusts servers that are Maeve's own. */
  before(server: string, source: string, tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<{ id: string; allow: true; args: Record<string, unknown> } | { id: string; allow: false; message: string }>;
  /** Record the outcome; may return a rewritten result (external content is labelled) and a note for the model. */
  after(id: string, server: string, source: string, tool: string, args: Record<string, unknown>, out: { result: unknown } | { error: string }, ms: number): Promise<{ result?: unknown; note?: string }>;
}
export interface Bridge { urls: Record<string, string>; token: string; close(): void }

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const TOOL_TIMEOUT_MS = 30 * 60_000;   // an approval card can wait this long

export function startBridge(configs: Record<string, McpServerConfig>, guard: Guard, hidden: string[] = []): Bridge {
  const token = randomBytes(24).toString('base64url');
  const clients = new Map<string, Promise<Client>>();
  const abort = new AbortController();
  const names = Object.keys(configs).filter((n) => NAME.test(n) && !hidden.includes(`mcp__${n}`) && !hidden.includes(`mcp__${n}__*`));

  const client = (name: string): Promise<Client> => {
    let c = clients.get(name);
    if (!c) {
      c = (async () => {
        const cfg = configs[name] as Record<string, unknown> & { type?: string };
        const cl = new Client({ name: 'maeve-bridge', version: '1' });
        if (cfg.type === 'sdk') {
          const [a, b] = InMemoryTransport.createLinkedPair();
          await (cfg.instance as { connect(t: unknown): Promise<void> }).connect(b);
          await cl.connect(a);
        } else if (cfg.type === 'http') await cl.connect(new StreamableHTTPClientTransport(new URL(cfg.url as string), { requestInit: { headers: cfg.headers as Record<string, string> | undefined } }));
        else if (cfg.type === 'sse') await cl.connect(new SSEClientTransport(new URL(cfg.url as string), { requestInit: { headers: cfg.headers as Record<string, string> | undefined } }));
        else await cl.connect(new StdioClientTransport({ command: cfg.command as string, args: (cfg.args as string[] | undefined) ?? [], env: cfg.env as Record<string, string> | undefined, stderr: 'ignore' }));
        return cl;
      })();
      clients.set(name, c);
      c.catch(() => clients.delete(name));   // a server that was down may be up for the next call
    }
    return c;
  };

  const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], isError });

  async function rpc(server: string, m: { id?: unknown; method?: string; params?: Record<string, unknown> }, gone: AbortSignal): Promise<unknown> {
    const signal = AbortSignal.any([abort.signal, gone]);   // Stop kills the other agent, which drops the request: the tool call ends with it
    const p = m.params ?? {};
    switch (m.method) {
      case 'initialize': return { protocolVersion: (p.protocolVersion as string) ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: server, version: '1' } };
      case 'ping': return {};
      case 'tools/list': {
        const { tools } = await (await client(server)).listTools();
        return { tools: tools.filter((t) => !hidden.includes(`mcp__${server}__${t.name}`)) };
      }
      case 'tools/call': {
        const tool = String(p.name ?? '');
        const args = (p.arguments && typeof p.arguments === 'object' && !Array.isArray(p.arguments) ? p.arguments : {}) as Record<string, unknown>;
        // `__` separates server and tool in the gate's names: a tool name carrying one could be read as another server's
        if (!tool || tool.includes('__') || hidden.includes(`mcp__${server}__${tool}`)) return text('This tool is turned off.', true);
        const source = String((configs[server] as { type?: string }).type ?? 'stdio');
        const d = await guard.before(server, source, tool, args, signal);
        if (!d.allow) return text(d.message, true);
        const started = Date.now();
        try {
          const result = await (await client(server)).callTool({ name: tool, arguments: d.args }, undefined, { timeout: TOOL_TIMEOUT_MS, signal });
          if (result.isError) {
            await guard.after(d.id, server, source, tool, d.args, { error: JSON.stringify(result.content).slice(0, 2000) }, Date.now() - started);
            return result;
          }
          const a = await guard.after(d.id, server, source, tool, d.args, { result }, Date.now() - started);
          const out = (a.result ?? result) as { content?: unknown[] };
          return a.note ? { ...out, content: [...(Array.isArray(out.content) ? out.content : []), { type: 'text', text: a.note }] } : out;
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          await guard.after(d.id, server, source, tool, d.args, { error: message }, Date.now() - started);
          return text(message, true);
        }
      }
      default: throw Object.assign(new Error(`Method not found: ${m.method}`), { code: -32601 });
    }
  }

  const http = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 0,
    async fetch(req) {
      const [, server] = new URL(req.url).pathname.split('/');
      // loopback only, named by its own address (no rebinding from a web page), and the token travels in a header, not in argv
      if (req.headers.get('host') !== `127.0.0.1:${http.port}` || req.headers.get('authorization') !== `Bearer ${token}`) return new Response('unauthorized', { status: 401 });
      if (!server || !names.includes(server)) return new Response('not found', { status: 404 });
      if (req.method === 'DELETE') return new Response(null, { status: 200 });
      if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
      let body: unknown;
      try { body = await req.json(); } catch { return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 }); }
      if (!body || typeof body !== 'object') return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }, { status: 400 });
      const one = async (m: { id?: unknown; method?: string; params?: Record<string, unknown> } | null) => {
        if (!m || m.id === undefined || m.id === null) return null;   // a notification: nothing to answer
        try { return { jsonrpc: '2.0', id: m.id, result: await rpc(server, m, req.signal) }; } catch (e) {
          return { jsonrpc: '2.0', id: m.id, error: { code: (e as { code?: number }).code ?? -32603, message: e instanceof Error ? e.message : String(e) } };
        }
      };
      const out = Array.isArray(body) ? (await Promise.all(body.map(one))).filter(Boolean) : await one(body as never);
      return out === null || (Array.isArray(out) && !out.length) ? new Response(null, { status: 202 }) : Response.json(out);
    },
  });

  return {
    urls: Object.fromEntries(names.map((n) => [n, `http://127.0.0.1:${http.port}/${n}`])),
    token,
    close() {
      abort.abort();
      void http.stop(true);
      for (const c of clients.values()) void c.then((cl) => cl.close()).catch(() => {});
    },
  };
}
