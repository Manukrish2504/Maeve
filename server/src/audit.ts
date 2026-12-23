// audit.ts — SPEC §4.14 / SAFETY §2.7 / PROTOCOL §3.6, §7.8, §9: the audit trail (rows upserted ON CONFLICT(tool_use_id), every write
// broadcast as `audit`), the server-computed activity line, and the six SDK hooks of SPEC §5: PreToolUse (decide() → row, deny/ask/defer),
// PostToolUse (result summary, §6.7 redaction + labelling + injection taint, browser page state, sources, §6.8 self-edit surfacing),
// PostToolUseFailure, PermissionDenied, StopFailure, UserPromptSubmit (SPEC §3.2 settings context).
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import type { HookCallback, HookCallbackMatcher, HookEvent, HookJSONOutput, PostToolUseHookInput, PreToolUseHookInput } from '@anthropic-ai/claude-agent-sdk';
import type { ThreadRuntime } from './agent.ts';
import { MAEVE_HOME, nowIso } from './config.ts';
import type { Audit, Ctx } from './ctx.ts';
import { auditToWire, getAuditByToolUse, getGoal, getThread, upsertAudit } from './db.ts';
import type { AuditDbRow } from './db.ts';
import { primeCallTarget } from './tools/apple.ts';
import { INJECTION_CONTEXT, READ_VERB, canonicalTool, whatsappContactName, decide, expandPath, inspectExternal, parseSnapshot, scanForInjection, splitTool, underMaeve, underMaeveDir } from './gate.ts';
import type { PageState, SnapshotState } from './gate.ts';
import type { AuditRow, Message, Proactivity } from './protocol.ts';
import { redactText, resultSummary, textOf } from './redact.ts';

type Source = Message['sources'][number];

/** SPEC §7 prompt bar text per proactivity level (CLAUDE.md "Current settings", the UserPromptSubmit context, background prompts). */
export const PROACTIVITY_BAR: Record<Proactivity, string> = {
  off: 'Never message the owner unprompted.',
  low: 'Only for deadlines inside 24 h or a decision that blocks a goal.',
  normal: 'Only when meaningfully new or it needs the owner.',
  high: 'Share useful observations and plan adjustments; still no routine progress.',
};
/** SPEC §3.2: the two settings lines injected on every owner message. */
export const settingsContext = (ctx: Ctx): string => {
  const s = ctx.settings.get();
  return `Current settings — proactivity: ${s.proactivity} (${PROACTIVITY_BAR[s.proactivity]}); caution: ${s.caution}.`;
};

const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const hostOf = (url: string): string | null => { try { return new URL(url).host.toLowerCase() || null; } catch { return null; } };
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

// ───────────────────────────── PROTOCOL §9 activity line ─────────────────────────────
// Friendly, present-tense, built only from safe metadata: never a command, a path, JSON, a tool id or an mcp__ name.
const BASH_PHRASES: [RegExp, string][] = [
  [/^(ls|find|fd|tree|du|df|stat|file|mdls|realpath|basename|dirname|pwd|which|type)$/, 'Checking files…'],
  [/^(cat|head|tail|grep|rg|wc|diff|cmp|sort|uniq|cut|tr|column|paste|join|jq|yq|mdfind|awk|sed|md5|shasum)$/, 'Looking through files…'],
  [/^(mkdir|touch|cp|mv|ln|zip|unzip|gzip|gunzip|tar|chmod|tee)$/, 'Organizing files…'],
  [/^(rm|rmdir|unlink|trash)$/, 'Cleaning up files…'],
  [/^(curl|wget)$/, 'Downloading…'],
  [/^(brew|npm|pnpm|yarn|pip|pip3)$/, 'Installing software…'],
  [/^(git|gh)$/, 'Working with code…'],
  [/^(python3?|node|bun|bunx|deno|tsc|prettier)$/, 'Running a tool…'],
  [/^(sips|textutil|qlmanage|ffmpeg|magick|convert|pandoc)$/, 'Converting a file…'],
  [/^(say|afplay)$/, 'Playing audio…'],
  [/^(date|cal|uptime|uname|sw_vers|whoami|hostname)$/, 'Checking your Mac…'],
  [/^open$/, 'Opening something…'],
];
const human = (name: string): string => name.replace(/^claude\.ai /, '').replace(/[_-]+/g, ' ').trim();
const bashPhrase = (command: string): string => {
  const a0 = basename(command.trim().split(/\s+/).find((w) => !/^\w+=/.test(w)) ?? '');
  return BASH_PHRASES.find(([re]) => re.test(a0))?.[1] ?? 'Working on your Mac…';
};
export function activityLine(tool: string, input: Record<string, unknown>, page: PageState | null): string {
  const { server, bare } = splitTool(tool);
  if (!server) {
    switch (bare) {
      case 'Read': case 'Glob': case 'Grep': return 'Looking through files…';
      case 'Write': case 'Edit': case 'NotebookEdit': return 'Writing things down…';
      case 'Bash': return bashPhrase(str(input.command));
      case 'WebSearch': return 'Searching the web…';
      case 'WebFetch': { const h = hostOf(str(input.url)); return h ? `Reading ${h.replace(/^www\./, '')}…` : 'Reading a page…'; }
      case 'Task': case 'Agent': return 'Thinking it through…';
      case 'Skill': case 'ToolSearch': return 'Getting ready…';
      case 'TodoWrite': return 'Planning…';
      default: return 'Working…';
    }
  }
  const at = (h: string | null | undefined) => (h ? ` ${h.replace(/^www\./, '')}` : '');
  switch (server) {
    case 'browser': {
      const host = bare === 'browser_navigate' ? hostOf(str(input.url)) : page?.host;
      if (/^browser_(type|fill_form|select_option|file_upload)$/.test(bare)) return host ? `Filling in a form on${at(host)}…` : 'Filling in a form…';
      return host ? `Browsing${at(host)}…` : 'Browsing…';
    }
    case 'claude.ai Gmail': return /^(create_draft|update_draft|send_message|reply|forward)$/.test(bare) ? 'Writing an email…' : 'Checking your inbox…';
    case 'claude.ai Google Calendar': return READ_VERB.test(bare) ? 'Checking your calendar…' : 'Updating your calendar…';
    case 'claude.ai Google Drive': return 'Looking in your Drive…';
    case 'whatsapp': {
      if (!bare.startsWith('send_')) return 'Checking WhatsApp…';
      const name = whatsappContactName(str(input.recipient).trim());
      return name ? `Messaging ${clip(name.replace(/[<>\p{Cc}]/gu, ' ').trim(), 40)}…` : 'Sending a WhatsApp message…';
    }
    case 'computer': return bare === 'screenshot' ? 'Looking at your screen…' : bare === 'wait' ? 'Waiting a moment…' : bare === 'declare_purchase' ? 'Checking the order total…' : bare.startsWith('iphone_') ? 'Using your iPhone…' : 'Using your Mac…';
    case 'apple':
      if (bare === 'mail_search' || bare === 'mail_read') return 'Checking your inbox…';
      if (bare === 'mail_draft' || bare === 'mail_send') return 'Writing an email…';
      if (bare === 'calendar_list') return 'Checking your calendar…';
      if (bare.startsWith('calendar_')) return 'Updating your calendar…';
      if (bare === 'reminders_list') return 'Checking your reminders…';
      if (bare.startsWith('reminders_')) return 'Updating your reminders…';
      if (bare === 'contacts_search') return 'Looking up a contact…';
      if (bare === 'place_call') return 'Placing a call…';
      if (bare === 'notes_search') return 'Looking through your notes…';
      if (bare === 'notes_create') return 'Writing a note…';
      if (bare === 'open_url') return 'Opening a page…';
      return 'Working…';
    case 'maeve':
      if (bare === 'show_products') return 'Preparing options…';
      if (bare === 'publish_artifact') return str(input.title) ? `Publishing ${clip(str(input.title), 40)}…` : 'Publishing…';
      if (bare === 'request_approval' || bare === 'request_input') return 'Confirming the details…';
      if (bare === 'remember') return 'Remembering that…';
      if (bare.startsWith('goal_')) return 'Updating your goals…';
      if (bare === 'connector_register') return 'Setting up a connector…';
      if (bare === 'login_with_saved_password') return page?.host ? `Signing in to ${page.host.replace(/^www\./, '')}…` : 'Signing in…';
      if (bare === 'fill_saved_card') return 'Filling in your card…';
      return 'Working…';
    default: return `Using ${clip(human(server), 30)}…`;
  }
}

// ───────────────────────────── audit rows ─────────────────────────────
function toDb(p: Partial<AuditRow>): Partial<AuditDbRow> {
  const { ok, tainted, injection_flag, thread_kind, kind, decision_source, ...rest } = p;
  return {
    ...rest, thread_kind: thread_kind ?? undefined, kind: kind ?? undefined, decision_source: decision_source ?? undefined,
    ok: ok == null ? undefined : ok ? 1 : 0, tainted: tainted ? 1 : undefined, injection_flag: injection_flag ? 1 : undefined,
  } as Partial<AuditDbRow>;
}

export function createAudit(ctx: Ctx): Audit {
  const emit = (r: AuditDbRow): AuditRow => { const w = auditToWire(r); ctx.bus.emit('audit', w); return w; };
  return {
    record(row) {
      const t = getThread(ctx.db, row.thread_id);
      const goalId = row.goal_id ?? t?.goal_id ?? null;
      const goal = goalId ? getGoal(ctx.db, goalId) : null;
      const line = row.line ?? (row.tool === 'channel.whatsapp.send' ? 'Replying on WhatsApp' : null);
      return emit(upsertAudit(ctx.db, {
        ...toDb(row), tool: row.tool, thread_id: row.thread_id, line, ts: row.ts ?? nowIso(),
        thread_title: row.thread_title ?? (t ? (t.id === 'main' ? ctx.settings.get().agent_name : t.title) : null), thread_kind: row.thread_kind ?? t?.kind ?? null,
        goal_id: goalId, goal_title: row.goal_title ?? goal?.title ?? null,
      }));
    },
    update(toolUseId, patch) {
      const existing = getAuditByToolUse(ctx.db, toolUseId);
      if (!existing) return null;
      return emit(upsertAudit(ctx.db, { ...toDb(patch), tool_use_id: toolUseId, tool: existing.tool, thread_id: existing.thread_id, ts: existing.ts }));
    },
  };
}

// ───────────────────────────── §6.7 labelling helpers ─────────────────────────────
type Rewrite = (text: string) => { text: string; flagged: boolean };
/** Rewrites the text the model will read (string | MCP CallToolResult | block[] | WebFetch | WebSearch | Read); `output: undefined` = unknown shape. */
function rewriteExternal(resp: unknown, fn: Rewrite): { output: unknown; flagged: boolean } {
  let flagged = false;
  const apply = (t: string): string => { const r = fn(t); flagged = flagged || r.flagged; return r.text; };
  const blocks = (arr: unknown[]): unknown[] => arr.map((b) => (b && typeof b === 'object' && (b as { type?: string }).type === 'text' ? { ...(b as object), text: apply(String((b as { text?: unknown }).text ?? '')) } : b));
  if (typeof resp === 'string') return { output: apply(resp), flagged };
  if (Array.isArray(resp)) return { output: blocks(resp), flagged };
  if (resp && typeof resp === 'object') {
    const o = resp as Record<string, unknown>;
    if (Array.isArray(o.content)) return { output: { ...o, content: blocks(o.content) }, flagged };
    if (typeof o.result === 'string') return { output: { ...o, result: apply(o.result) }, flagged };
    const file = o.file as { content?: unknown } | undefined;
    if (file && typeof file.content === 'string') return { output: { ...o, file: { ...file, content: apply(file.content) } }, flagged };
    if (Array.isArray(o.results)) {
      const results = o.results.map((r) => {
        if (typeof r === 'string') return apply(r);
        const rr = r as { content?: unknown };
        if (rr && Array.isArray(rr.content)) return { ...rr, content: rr.content.map((c) => (c && typeof (c as { snippet?: unknown }).snippet === 'string' ? { ...(c as object), snippet: apply((c as { snippet: string }).snippet) } : c)) };
        return r;
      });
      return { output: { ...o, results }, flagged };
    }
  }
  return { output: undefined, flagged: false };
}

/** Which tool results are untrusted external content (SPEC §6.7 labelling list). */
function externalLabel(rt: ThreadRuntime, tool: string, server: string | null, bare: string, input: Record<string, unknown>, source: string | null | undefined): { source: string; host: string | null } | null {
  if (server === 'maeve' && bare === 'meetings_read') return { source: 'meetings', host: null }; // transcripts are what other people said
  if (server === 'maeve') return bare === 'activity_query' || bare === 'open_loop_list' ? { source: 'awareness', host: null } : null; // window titles and URLs are written by other people; the evening beat derives open loops from them
  if (server === 'browser') return bare === 'browser_take_screenshot' ? null : { source: 'browser', host: null };
  if (server === 'apple') return /^(mail_|calendar_|notes_search|reminders_list|contacts_search)/.test(bare) ? { source: 'apple', host: null } : null;
  if (server === 'whatsapp') return { source: 'whatsapp', host: null };
  if (server === 'computer') return bare === 'frontmost_app' || bare === 'list_windows' || bare === 'screenshot' || bare === 'iphone_screenshot' || bare === 'iphone_open' ? { source: 'computer', host: null } : null; // window titles are other people's text
  if (server) return source === 'claudeai' || source === 'http' || source === 'sse' || source === 'stdio' || source === 'dynamic' || rt.isConnector(server) ? { source: server, host: null } : null;
  if (tool === 'WebFetch') return { source: 'web', host: hostOf(str(input.url)) };
  if (tool === 'WebSearch') return { source: 'websearch', host: null };
  if (tool === 'Read' && str(input.file_path)) {
    const p = expandPath(str(input.file_path));
    if ((!underMaeve(p) || underMaeveDir(p, 'artifacts') || underMaeveDir(p, 'attachments') || underMaeveDir(p, 'recordings')) && !rt.wrote(p)) return { source: 'file', host: null };
  }
  return null;
}

/** SPEC §4.2: URLs read during the turn → `Message.sources`. */
function sourcesOf(tool: string, input: Record<string, unknown>, resp: unknown, snap: SnapshotState | null): Source[] {
  if (tool === 'WebFetch') { const url = str(input.url); const host = hostOf(url); return host ? [{ url, title: host, host }] : []; }
  if (tool === 'WebSearch' && resp && typeof resp === 'object' && Array.isArray((resp as { results?: unknown }).results)) {
    const out: Source[] = [];
    for (const r of (resp as { results: unknown[] }).results) {
      const content = (r as { content?: unknown })?.content;
      if (!Array.isArray(content)) continue;
      for (const c of content as { url?: unknown; title?: unknown }[]) {
        const url = str(c.url); const host = hostOf(url);
        if (host) out.push({ url, title: str(c.title) || host, host });
      }
    }
    return out.slice(0, 20);
  }
  if (tool === 'mcp__browser__browser_navigate' && snap?.url && snap.host) return [{ url: snap.url, title: snap.title ?? snap.host, host: snap.host }];
  return [];
}

// ───────────────────────────── §6.8 self-edit history copies ─────────────────────────────
export type SelfEditKind = 'memory' | 'instructions';
/** memory/*.md → memory; CLAUDE.md and .claude/skills/** → instructions; else null. */
export function selfEditKind(abs: string): { kind: SelfEditKind; rel: string } | null {
  const rel = relative(MAEVE_HOME, abs);
  if (rel.startsWith('..')) return null;
  if (rel === 'CLAUDE.md' || rel.startsWith('.claude/skills/')) return { kind: 'instructions', rel };
  if (rel.startsWith('memory/') && !rel.includes('/.') && rel.endsWith('.md')) return { kind: 'memory', rel };
  return null;
}
/** DATA §6.2: `<dir>/.history/<file>.<ISO ts with ':' → '-'>.md`, newest 30 kept; returns the copy's path (null when the file did not exist). */
export function historyCopy(abs: string): string | null {
  if (!existsSync(abs)) return null;
  const dir = basename(abs) === 'CLAUDE.md' ? join(MAEVE_HOME, 'memory', '.history') : join(dirname(abs), '.history');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = basename(abs).replace(/\.md$/, '');
  const copy = join(dir, `${name}.${nowIso().replace(/:/g, '-')}.md`);
  copyFileSync(abs, copy);
  const mine = readdirSync(dir).filter((f) => f.startsWith(`${name}.`)).sort();
  for (const f of mine.slice(0, Math.max(0, mine.length - 30))) rmSync(join(dir, f), { force: true });
  return copy;
}

// ───────────────────────────── the six hooks (SPEC §5) ─────────────────────────────
export function hooksFor(ctx: Ctx, rt: ThreadRuntime): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  const one = (fn: HookCallback): HookCallbackMatcher[] => [{ hooks: [fn], timeout: 120 }];
  return {
    PreToolUse: one(async (input) => {
      if (input.hook_event_name !== 'PreToolUse') return {};
      try {
        if (canonicalTool(input.tool_name) === 'mcp__apple__place_call') await primeCallTarget(input.tool_input); // §4.23: the card shows the resolved name + number
        return preToolUse(rt, input);
      } catch (e) {
        // fail closed: a throwing hook is non-blocking for the CLI, which would then let an `allowedTools` entry (WebFetch, mcp__maeve__*) through
        console.error('[gate] PreToolUse failed:', e instanceof Error ? e.message : e);
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Maeve could not check this action; try again.' } };
      }
    }),
    PostToolUse: one(async (input) => (input.hook_event_name === 'PostToolUse' ? postToolUse(rt, input) : {})),
    PostToolUseFailure: one(async (input) => {
      if (input.hook_event_name !== 'PostToolUseFailure') return {};
      // a connector's error text reaches the model too: scanned like its results
      if (splitTool(canonicalTool(input.tool_name)).server && scanForInjection(input.error)) rt.taint();
      rt.toolEnded({ toolUseId: input.tool_use_id, tool: canonicalTool(input.tool_name), ok: false, durationMs: input.duration_ms ?? null, resultSummary: clip(redactText(input.error), 300), injectionFlag: false, interrupted: input.is_interrupt === true });
      return {};
    }),
    PermissionDenied: one(async (input) => {
      if (input.hook_event_name !== 'PermissionDenied') return {};
      rt.toolDenied(input.tool_use_id, canonicalTool(input.tool_name), (input.tool_input ?? {}) as Record<string, unknown>, input.reason, input.agent_id ?? null);
      return {};
    }),
    StopFailure: one(async (input) => {
      if (input.hook_event_name === 'StopFailure') rt.turnFailed(input.error, input.error_details ?? null);
      return {};
    }),
    UserPromptSubmit: one(async (input) =>
      input.hook_event_name === 'UserPromptSubmit' ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: settingsContext(ctx) } } : {}),
  };
}

function preToolUse(rt: ThreadRuntime, input: PreToolUseHookInput): HookJSONOutput {
  const tool = canonicalTool(input.tool_name);
  const args = (input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}) as Record<string, unknown>;
  const agent = input.agent_id ? { id: input.agent_id, type: input.agent_type ?? 'subagent' } : null;
  const d = decide(tool, args, rt.gateCtx(input.mcp_server?.source ?? null));
  rt.rememberDecision(input.tool_use_id, tool, args, d);
  if ((tool === 'Write' || tool === 'Edit') && str(args.file_path)) {
    const abs = expandPath(str(args.file_path));
    if (selfEditKind(abs)) rt.noteHistoryCopy(abs, historyCopy(abs));
  }
  rt.toolStarted({ toolUseId: input.tool_use_id, tool, input: args, decision: d, agent, sessionId: input.session_id });
  if (d.verdict === 'deny') return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: d.reason } };
  if (d.verdict === 'ask') return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: rt.background ? 'defer' : 'ask', permissionDecisionReason: d.reason } };
  return {};
}

function postToolUse(rt: ThreadRuntime, input: PostToolUseHookInput): HookJSONOutput {
  const tool = canonicalTool(input.tool_name);
  const args = (input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}) as Record<string, unknown>;
  const resp = input.tool_response;
  const { server, bare } = splitTool(tool);
  let snap: SnapshotState | null = null;
  if (server === 'browser') {
    snap = parseSnapshot(textOf(resp));
    rt.browserResult(bare, args, snap);
  }
  let output: unknown;
  let flagged = false;
  const label = externalLabel(rt, tool, server, bare, args, input.mcp_server?.source);
  if (label) {
    const host = label.host ?? snap?.host ?? rt.currentPage()?.host ?? null;
    const r = rewriteExternal(resp, (t) => { const x = inspectExternal(t, label.source, host, null); return { text: x.text, flagged: x.flagged }; });
    output = r.output;
    flagged = r.flagged;
    if (flagged) rt.taint();
  }
  for (const s of sourcesOf(tool, args, resp, snap)) rt.addSource(s);
  if ((tool === 'Write' || tool === 'Edit') && str(args.file_path)) {
    const abs = expandPath(str(args.file_path));
    rt.noteWrite(abs);
    const se = selfEditKind(abs);
    if (se) rt.selfEdited(se.kind, se.rel, abs);
  }
  rt.toolEnded({ toolUseId: input.tool_use_id, tool, ok: true, durationMs: input.duration_ms ?? null, resultSummary: resultSummary(tool, resp), injectionFlag: flagged, interrupted: false });
  if (output === undefined && !flagged) return {};
  return {
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      ...(output !== undefined ? { updatedToolOutput: output } : {}),
      ...(flagged ? { additionalContext: INJECTION_CONTEXT } : {}),
    },
  };
}
