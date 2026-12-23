// tools/index.ts — SPEC §5 `mcpServers` for every session: `maeve` (in-process, per thread), `browser` (ONE shared Playwright MCP behind the
// Core proxy), `apple` (in-process JXA), `whatsapp` (stdio `uv --directory server/vendor/whatsapp-mcp/whatsapp-mcp-server run main.py`
// while the channel is linked), plus the owner-added / Maeve-built connectors with their Keychain secrets resolved in-process (SPEC §4.16b).
// Background runs get the reduced set of SPEC §8 (`only`, `maeveTools`, no SELF_EDIT tools; whatsapp only for goals with a WhatsApp trigger).
import { join } from 'node:path';
import type { McpServerConfig, McpStdioServerConfig } from '@anthropic-ai/claude-agent-sdk';
import { SERVER_PATH, wsPath } from '../config.ts';
import type { Ctx, Tools } from '../ctx.ts';
import { getChannel } from '../db.ts';
import { minimalEnv } from '../gate.ts';
import type { Connector } from '../protocol.ts';
import { appleTools, makeAppleServer } from './apple.ts';
import { createPlaywrightSupervisor } from './browser.ts';
import { makeComputerServer, initComputer } from './computer.ts';
import { makeSafariServer } from './safari.ts';
import { createConnectors, toolClass } from './connectors.ts';
import { MAEVE_TOOL_NAMES, makeMaeveServer } from './maeve.ts';

export const WHATSAPP_MCP_DIR = join(SERVER_PATH, 'vendor', 'whatsapp-mcp', 'whatsapp-mcp-server');
export const WHATSAPP_TOOLS = ['search_contacts', 'list_messages', 'list_chats', 'get_chat', 'get_direct_chat_by_contact', 'get_contact_chats', 'get_last_interaction', 'get_message_context', 'send_message', 'send_file', 'send_audio_message', 'download_media'] as const;

export function createTools(ctx: Ctx): Tools {
  const playwright = createPlaywrightSupervisor(ctx);
  const connectors = createConnectors(ctx);
  initComputer(ctx);
  const uv = Bun.which('uv'); // resolved once at startup (`which uv`)
  if (!uv) console.warn('[tools] uv not found on PATH — the whatsapp connector cannot be registered');

  /** SPEC §4.20: the channel module owns the bridge secret; without it the paths alone are passed. */
  const whatsapp = (): McpStdioServerConfig | null => {
    try {
      const fromChannel = ctx.channels.whatsapp.mcpConfig?.();
      if (fromChannel !== undefined) return fromChannel;
    } catch { /* channel module not wired yet */ }
    const ch = getChannel(ctx.db);
    if (!uv || !ch || ch.status !== 'linked' || ch.enabled !== 1) return null;
    let env: Record<string, string> = { MESSAGES_DB_PATH: wsPath('channels', 'whatsapp', 'store', 'messages.db'), WHATSAPP_API_BASE_URL: `http://127.0.0.1:${ctx.config.settings.whatsappBridgePort}/api` };
    try { env = { ...env, ...(ctx.channels.whatsapp.connectorEnv?.() ?? {}) }; } catch { /* keep defaults */ }
    return { type: 'stdio', command: uv, args: ['--directory', WHATSAPP_MCP_DIR, 'run', 'main.py'], env: { ...minimalEnv(), ...env } };
  };

  return {
    playwright,
    connectors,
    buildMcpServers(threadId, opts = {}) {
      const want = (name: string): boolean => !opts.only || opts.only.includes(name);
      const servers: Record<string, McpServerConfig> = {};
      if (want('maeve')) servers.maeve = makeMaeveServer(ctx, threadId, { background: opts.background, maeveTools: opts.maeveTools });
      // SPEC §4.7b: the owner's Safari, or Maeve's own Chrome for Testing
      if (want('browser')) servers.browser = ctx.settings.get().web_browser === 'safari' ? makeSafariServer(ctx) : playwright.mcpConfig();
      if (want('apple')) servers.apple = makeAppleServer(ctx, threadId);
      if (want('computer') && ctx.settings.get().computer_control) servers.computer = makeComputerServer(ctx, threadId); // SPEC §4.23: only while the owner turned it on
      if (want('whatsapp') && (!opts.background || opts.whatsapp)) {
        const wa = whatsapp();
        if (wa) servers.whatsapp = wa;
      }
      Object.assign(servers, connectors.mcpServers(opts.only));
      return servers;
    },
  };
}

/** SPEC §4.16 "fixed descriptions of maeve/browser/apple/whatsapp" for `GET /api/connectors`; live status/tool lists are merged by the sessions module. */
export function builtinConnectors(ctx: Ctx): Connector[] {
  const s = ctx.settings.get();
  const ch = getChannel(ctx.db);
  const linked = !!ch && ch.status === 'linked' && ch.enabled === 1;
  const base = (name: string, source: Connector['source'], description: string, tools: Connector['tools'], starter: string | null): Connector => {
    const enabled = !s.connectors_disabled.includes(name);
    return {
      name, source, type: source === 'stdio' ? 'stdio' : null, status: enabled ? 'connected' : 'disabled', enabled, mode: s.connector_modes[name] ?? 'default', owner_added: false, built_by_maeve: false,
      preset_id: null, description, url: null, command: null, args: [], env_keys: [], header_keys: [], secret_names: [], tools, tool_count: tools.length, auth_url: null, last_error: null,
      applies_at_next_session: false, starter_prompt: starter, active_in_sessions: enabled, created_at: null, updated_at: null,
    };
  };
  const apple = appleTools(ctx).map((t) => ({ name: t.name, wire: `mcp__apple__${t.name}`, class: t.name === 'mail_send' || t.name === 'calendar_create' || t.name === 'place_call' ? 'send' as const : t.annotations?.readOnlyHint ? 'read' as const : 'action_remote' as const }));
  const wa = linked ? WHATSAPP_TOOLS.map((n) => ({ name: n, wire: `mcp__whatsapp__${n}`, class: n.startsWith('send_') ? 'send' as const : 'read' as const })) : [];
  const out = [
    base('maeve', 'sdk', `${s.agent_name}'s own UI tools`, MAEVE_TOOL_NAMES.map((n) => ({ name: n, wire: `mcp__maeve__${n}`, class: 'ui' as const })), null),
    base('browser', 'http', `${s.agent_name}'s browser (shared Chromium window on this Mac)`, [], null),
    base('apple', 'sdk', 'Mail, Calendar, Reminders, Contacts and Notes on this Mac', apple, "What's on my calendar this week?"),
    base('whatsapp', 'stdio', linked ? `WhatsApp (${ch?.phone ?? 'linked device'})` : 'WhatsApp — link it in Settings → Channels', wa, linked ? 'What did I last message about on WhatsApp?' : null),
  ];
  if (!linked) out[3]!.status = 'disabled';
  return out;
}
export { toolClass };
