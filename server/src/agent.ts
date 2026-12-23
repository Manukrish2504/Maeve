// agent.ts — SessionManager: SPEC §4.1–§4.4, §5 (one long-lived streaming-input query() per visible thread with every §5 option, MINIMAL_ENV,
// canUseTool bridge, hooks from audit.ts), §6.7 taint, §8 background one-shots, §10 mascot; PROTOCOL §5.5 ordering, §7.14 SDK frame → wire
// mapping, §9 activity lines, §3.12 connector merge. Also owns the CLAUDE.md server blocks (DATA §6) and the skills list (PROTOCOL §3.17).
import { PROVIDER_KEY, providerEnv } from './providers.ts';
import { codexQuery } from './engines/codex.ts';
import { geminiQuery } from './engines/gemini.ts';
import { antigravityQuery } from './engines/antigravity.ts';
import { startBridge, type Guard } from './engines/bridge.ts';
import { RESERVED_CONNECTOR_NAMES, keychain } from './tools/connectors.ts';
import { frontmatter } from './skills.ts';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, relative } from 'node:path';
import { deleteSession, getSessionInfo, query, USAGE_LIMIT_ERROR_PREFIXES } from '@anthropic-ai/claude-agent-sdk';
import type {
  CanUseTool, McpServerStatus, Options, PermissionResult, Query, SDKAssistantMessageError, SDKMessage, SDKResultMessage, SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { applyDraftEdit, specFromDecision } from './approvals.ts';
import { activityLine, hooksFor, settingsContext } from './audit.ts';
import { memoryFileInfo, regenerateClaudeMd } from './background/index.ts';
import { noteReply, replyLimit } from './background/triggers.ts';
import { HOME, MAEVE_HOME, SERVER_PATH, nowIso, wsPath } from './config.ts';
import type { BackgroundRunParams, BackgroundRunResult, Ctx, SendParams, SessionInfo, SessionManagerApi, ThreadContext } from './ctx.ts';
import {
  activeRules, countPending, getGoal, getMessage, getThread, insertCardMessage, insertMessage, insertThread, messageToWire, recomputeThreadPreview, threadToWire,
  updateMessage, updateThread, uuid,
} from './db.ts';
import type { ThreadRow } from './db.ts';
import { apiError } from './errors.ts';
import { ALLOWED_TOOLS, TOOLS, canonicalTool, decide, disallowedTools, minimalEnv, registerMcpServerNames, sandboxSettings, protectedPaths, scanForInjection } from './gate.ts';
import type { Decision, GateCtx, PageState, RefEntry, SnapshotState, ToolMeta } from './gate.ts';
import { computerGate, grantComputer, recordingFinish, revokeComputer } from './tools/computer.ts';
import { MODELS, IMAGE_MEDIA_TYPES } from './contracts.ts';
import { KIND_MAPPING } from './protocol.ts';
import type {
  Agent, Attachment, AuditDecisionSource, BrowserStatus, Card, Cart, Connector, ConnectorTool, Mascot, MascotReason, Message, RateLimit, Settings, Skill,
  Thread, ThreadState, WireError,
} from './protocol.ts';
import { EMAIL_RE, PHONE_RE, inputSummary, labelExternal } from './redact.ts';

type Source = Message['sources'][number];
type TurnStatus = 'completed' | 'aborted' | 'error';

// ───────────────────────────── core prompt (SPEC §3.1) ─────────────────────────────
const PERSONA = readFileSync(join(SERVER_PATH, 'prompts', 'persona.md'), 'utf8').replace(/^<!--[\s\S]*?-->\s*\n/, '');
/** SPEC §3.1 `append`, `<name>` substituted. */
export const corePrompt = (agentName: string): string => PERSONA.replaceAll('<name>', agentName);
/** `sessions.prompt_version`: a hash of the exact append text, so persona edits and renames start fresh sessions (SPEC §3). */
/** Where on the owner's screen a computer action lands, in screenshot pixels, for the Mac app's ring (null: none, or the iPhone). */
export function screenPoint(tool: string, input: Record<string, unknown>): { x: number; y: number; label: string | null } | null {
  const bare = tool.startsWith('mcp__computer__') ? tool.slice('mcp__computer__'.length) : '';
  const [x, y] = bare === 'drag' ? [input.x1, input.y1] : [input.x, input.y];
  if (!['click', 'double_click', 'right_click', 'move', 'scroll', 'drag', 'point'].includes(bare) || typeof x !== 'number' || typeof y !== 'number') return null;
  return { x, y, label: bare === 'point' && typeof input.label === 'string' ? input.label.slice(0, 80) : null };
}
export const promptVersion = (agentName: string): number => parseInt(createHash('sha256').update(corePrompt(agentName)).digest('hex').slice(0, 7), 16);

/** The name Maeve Control gives a photo from the Mac's camera (SPEC §4.23b). */
export const CAMERA_PHOTO = 'camera.jpg';
/** A background run whose conversation passed this many tokens leaves no session to resume (see runBackground). */
export const FRESH_AFTER_TOKENS = 100_000;
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const hostOf = (url: string): string | null => { try { return new URL(url).host.toLowerCase() || null; } catch { return null; } };
const queryOf = (url: string): string => { try { return new URL(url).search.slice(1); } catch { return ''; } };
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf', 'text/plain': 'txt', 'text/csv': 'csv', 'text/markdown': 'md' };
const MEDIA: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', md: 'text/markdown', html: 'text/html', json: 'application/json' };
export const mediaTypeOf = (file: string): string => MEDIA[extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream';
const DECISION_SOURCE: Record<Decision['source'], AuditDecisionSource | null> = { hard_deny: 'hard_deny', rule_deny: 'rule_deny', gate_grant: 'gate_grant', gate_rule: 'gate_rule', gate_read: 'gate_read', gate_allow: 'gate_allow', ask: null };
const VIBE_LINES: Record<string, string[]> = {
  warm: ['- Warm, direct, brief. Answer first, reasons second.', '- Use the owner\'s first name once in a while, never in every message.', '- Prefer concrete options over open questions. When asking, ask one thing.', '- Humour: light, never at the owner\'s expense.'],
  dry: ['- Deadpan and economical. No exclamation marks. Facts first, one wry aside at most.'],
  upbeat: ['- Energetic and encouraging. Celebrate wins briefly. Still no filler.'],
  formal: ['- Measured, precise, complete sentences. No slang, no humour. Address the owner by name sparingly.'],
  minimal: ['- Shortest correct answer. Fragments are fine. Lists over prose. No pleasantries.'],
};
const UNITS_LINE = '- Default units and formats: metric unless the owner\'s region says otherwise; 24-hour times; dates as "Tue Oct 28".';
const localTime = (tz: string, d: Date): string => {
  try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(d).replace(/^24/, '00'); } catch { return d.toISOString().slice(11, 16); }
};

/** SPEC §3.3 / DATA §6: a vibe preset rewrites CLAUDE.md `## Style` (then the server blocks are regenerated). */
export function applyVibe(ctx: Ctx, vibe: string): void {
  const file = wsPath('CLAUDE.md');
  const lines = VIBE_LINES[vibe];
  if (!lines || !existsSync(file)) return;
  const body = ['## Style', '', ...lines, UNITS_LINE, ''].join('\n');
  const text = readFileSync(file, 'utf8');
  const re = /^## Style\n[\s\S]*?(?=^## |^<!-- maeve:)/m;
  writeFileSync(file, re.test(text) ? text.replace(re, `${body}\n`) : text.replace(/^(## Owner preferences)/m, `${body}\n$1`));
  regenerateClaudeMd(ctx);
}

/** PROTOCOL §3.17: skills from `.claude/skills/<name>/SKILL.md` frontmatter; `edited_by_owner` = differs from the shipped copy. */
export function listSkills(): Skill[] {
  const dir = wsPath('.claude', 'skills');
  const out: Skill[] = [];
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => !n.startsWith('.')).sort(); } catch { return out; }
  for (const name of names) {
    const rel = `.claude/skills/${name}/SKILL.md`;
    const abs = wsPath(rel);
    if (!existsSync(abs)) continue;
    const body = readFileSync(abs, 'utf8');
    const get = (k: string) => frontmatter(body, k);
    const description = get('description');
    const shipped = join(SERVER_PATH, 'skills', name, 'SKILL.md');
    const edited = existsSync(shipped) ? sha256(readFileSync(shipped, 'utf8')) !== sha256(body) : true;
    out.push({ name: get('name') || name, description, starter: get('starter') || (description.split(/(?<=\.)\s/)[0] ?? ''), path: rel, updated_at: statSync(abs).mtime.toISOString(), edited_by_owner: edited, built_in: existsSync(shipped) });
  }
  return out;
}

// ───────────────────────────── streaming inbox (SDK §11a) ─────────────────────────────
/** Unbounded push queue; ending it closes the CLI's stdin, so the main thread's is never ended (SDK §12.4). */
class Inbox implements AsyncIterable<SDKUserMessage> {
  private buf: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;
  push(m: SDKUserMessage): void { this.buf.push(m); this.wake?.(); this.wake = null; }
  /** Stop with `cancel_queued`: the sends the CLI has not read yet. */
  drain(): SDKUserMessage[] { const out = this.buf; this.buf = []; return out; }
  close(): void { this.closed = true; this.wake?.(); this.wake = null; }
  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    for (;;) {
      if (this.buf.length) { yield this.buf.shift()!; continue; }
      if (this.closed) return;
      await new Promise<void>((r) => { this.wake = r; });
    }
  }
}

// ───────────────────────────── per-thread runtime (gate state, turn, hooks' counterpart) ─────────────────────────────
interface Block { index: number; messageId: string; text: string; pending: string; timer: ReturnType<typeof setTimeout> | null; stopped: boolean; completed: boolean }
interface Turn {
  id: string; startedAt: number; ownerMessageIds: string[]; toolCalls: number; blocks: Block[]; lastText: string | null; sources: Map<string, Source>;
  stopped: boolean; errored: WireError | null; limitNotified: boolean; fallback: ReturnType<typeof setTimeout> | null;
}
export interface GateState {
  checkoutArmed: boolean; lastPage: PageState | null; refIndex: Map<string, RefEntry>; actionRemoteCount: number; visitedHosts: Set<string>;
  queryBytes: number; queryHour: number; textboxes: string[]; dialogText: string | null; loginDetected: boolean;
  browserCard: { messageId: string; id: string; startedAt: string } | null; cart: Cart | null;
}
const freshGate = (): GateState => ({ checkoutArmed: false, lastPage: null, refIndex: new Map(), actionRemoteCount: 0, visitedHosts: new Set(), queryBytes: 0, queryHour: Math.floor(Date.now() / 3_600_000), textboxes: [], dialogText: null, loginDetected: false, browserCard: null, cart: null });

export class ThreadRuntime {
  gate: GateState = freshGate();
  turn: Turn | null = null;
  sessionId: string | null = null;
  /** A background run on a bridged engine stopped here for the owner (the SDK reports its own in the result). */
  deferred: { id: string; name: string; input: Record<string, unknown> } | null = null;
  readonly toolsInFlight = new Map<string, { tool: string; startedAt: number; agent: Agent | null }>();
  readonly decisions = new Map<string, { tool: string; input: Record<string, unknown>; decision: Decision }>();
  private readonly correlation = new Map<string, string>();
  private readonly written = new Set<string>();
  private readonly historyCopies = new Map<string, string>();

  constructor(readonly sm: SessionManager, readonly threadId: string, readonly background: boolean, readonly goal: { id: string; title: string; runId: string | null } | null) {}
  get ctx(): Ctx { return this.sm.ctx; }
  gateCtx(serverSource: string | null = null): GateCtx { return this.sm.buildGateCtx(this, serverSource); }
  currentPage(): PageState | null { return this.gate.lastPage; }
  isConnector(server: string): boolean { return this.sm.connectorNames().includes(server); }
  wrote(abs: string): boolean { return this.written.has(abs); }
  noteWrite(abs: string): void { this.written.add(abs); }
  noteHistoryCopy(abs: string, copy: string | null): void { if (copy) this.historyCopies.set(abs, copy); }
  tainted(): boolean { return getThread(this.ctx.db, this.threadId)?.tainted === 1; }

  rememberDecision(toolUseId: string, tool: string, input: Record<string, unknown>, decision: Decision): void {
    this.decisions.set(toolUseId, { tool, input, decision });
    if (this.decisions.size > 200) this.decisions.delete(this.decisions.keys().next().value!);
    if (tool === 'mcp__maeve__request_approval' || tool === 'mcp__maeve__request_input') this.correlation.set(sha256(JSON.stringify(input)), toolUseId);
  }
  correlate(input: unknown): string | null { return this.correlation.get(sha256(JSON.stringify(input))) ?? null; }
  /**
   * canUseTool's decision. When PreToolUse already allowed this exact call by consuming a one-time grant, that decision stands: deciding
   * again would find the grant spent and raise a second card for one purchase (§4.6), or deny an approved background resume.
   */
  recheck(toolUseId: string, tool: string, input: Record<string, unknown>, serverSource: string | null): Decision {
    const prior = this.decisions.get(toolUseId);
    if (prior && prior.decision.source === 'gate_grant' && prior.tool === tool && JSON.stringify(prior.input) === JSON.stringify(input)) return prior.decision;
    return decide(tool, input, this.gateCtx(serverSource));
  }

  private spendQuery(bytes: number): void {
    const hour = Math.floor(Date.now() / 3_600_000);
    if (hour !== this.gate.queryHour) { this.gate.queryHour = hour; this.gate.queryBytes = 0; }
    this.gate.queryBytes += bytes;
  }

  /** PreToolUse: audit insert, `activity { start }`, counters, browser mutex/card, mascot `working`. */
  toolStarted(ev: { toolUseId: string; tool: string; input: Record<string, unknown>; decision: Decision; agent: Agent | null; sessionId: string | null }): void {
    const { decision: d, tool, input } = ev;
    this.toolsInFlight.set(ev.toolUseId, { tool, startedAt: Date.now(), agent: ev.agent });
    if (this.turn) this.turn.toolCalls += 1;
    if (d.verdict === 'allow') {
      if (d.kind === 'ACTION_REMOTE') this.gate.actionRemoteCount += 1;
      if (tool === 'WebSearch') this.spendQuery(Buffer.byteLength(str(input.query)));
      if (tool === 'WebFetch') { this.spendQuery(Buffer.byteLength(queryOf(str(input.url)))); const h = hostOf(str(input.url)); if (h) this.gate.visitedHosts.add(h); }
      if (tool === 'mcp__browser__browser_navigate' || tool === 'mcp__apple__open_url') this.spendQuery(Buffer.byteLength(queryOf(str(input.url))));
    }
    const line = activityLine(tool, input, this.gate.lastPage);
    this.ctx.audit.record({
      tool_use_id: ev.toolUseId, thread_id: this.threadId, session_id: ev.sessionId ?? this.sessionId, agent_id: ev.agent?.id ?? null,
      goal_id: this.goal?.id ?? null, goal_title: this.goal?.title ?? null, goal_run_id: this.goal?.runId ?? null, tool, kind: KIND_MAPPING[d.kind].audit, site: d.site, line,
      input_summary: inputSummaryOf(tool, input), decision: d.verdict === 'ask' ? (this.background ? 'defer' : 'ask') : d.verdict, decision_source: DECISION_SOURCE[d.source],
      approval_id: d.grantId ?? null, rule_id: d.ruleId ?? null, tainted: this.tainted(),
      ...(d.verdict === 'deny' ? { result_summary: clip(`Denied: ${d.reason}`, 300), ok: false } : {}),
    });
    if ((tool.startsWith('mcp__browser__') || tool === 'mcp__maeve__login_with_saved_password' || tool === 'mcp__maeve__fill_saved_card') && d.verdict !== 'deny') this.sm.acquireBrowser(this);
    if (!this.background) {
      this.ctx.bus.emit('activity', { thread_id: this.threadId, tool_use_id: ev.toolUseId, tool, line, phase: 'start', agent: ev.agent, point: screenPoint(tool, input) });
      this.sm.recomputeMascot('tool_running', this.threadId);
    }
  }
  /** PostToolUse / PostToolUseFailure: audit update, `activity { end }`. */
  toolEnded(ev: { toolUseId: string; tool: string; ok: boolean; durationMs: number | null; resultSummary: string; injectionFlag: boolean; interrupted: boolean }): void {
    const inflight = this.toolsInFlight.get(ev.toolUseId);
    const d = this.decisions.get(ev.toolUseId)?.decision;
    // SPEC §4.10: a goal's WhatsApp send that went out starts the 30-s gap for that chat and counts toward the goal's daily replies
    if (ev.ok && this.goal && d?.kind === 'SEND' && d.server === 'whatsapp') { try { noteReply(this.ctx, this.goal.id, d.pattern ?? null); } catch { /* counters only */ } }
    this.toolsInFlight.delete(ev.toolUseId);
    this.ctx.audit.update(ev.toolUseId, { result_summary: ev.resultSummary, ok: ev.ok, duration_ms: ev.durationMs ?? (inflight ? Date.now() - inflight.startedAt : null), injection_flag: ev.injectionFlag });
    if (!this.background) {
      this.ctx.bus.emit('activity', { thread_id: this.threadId, tool_use_id: ev.toolUseId, tool: ev.tool, line: null, phase: 'end', agent: inflight?.agent ?? null });
      this.sm.recomputeMascot('turn_running', this.threadId);
    }
  }
  /** A call that ended without running (bridge denials): closes its activity line; the audit row is already written. */
  toolOver(toolUseId: string, tool: string): void {
    const inflight = this.toolsInFlight.get(toolUseId);
    this.toolsInFlight.delete(toolUseId);
    if (!this.background) this.ctx.bus.emit('activity', { thread_id: this.threadId, tool_use_id: toolUseId, tool, line: null, phase: 'end', agent: inflight?.agent ?? null });
  }
  /** PermissionDenied: a denial the gate did not make (settings deny rule, CLI). */
  toolDenied(toolUseId: string, tool: string, input: Record<string, unknown>, reason: string, agentId: string | null): void {
    const inflight = this.toolsInFlight.get(toolUseId);
    this.toolsInFlight.delete(toolUseId);
    const patch = { decision: 'deny' as const, decision_source: 'rule_deny' as const, result_summary: clip(reason, 300), ok: false };
    if (!this.ctx.audit.update(toolUseId, patch)) {
      this.ctx.audit.record({ tool_use_id: toolUseId, thread_id: this.threadId, tool, session_id: this.sessionId, agent_id: agentId, goal_id: this.goal?.id ?? null, goal_run_id: this.goal?.runId ?? null, line: activityLine(tool, input, this.gate.lastPage), input_summary: inputSummaryOf(tool, input), tainted: this.tainted(), ...patch });
    }
    if (!this.background) {
      this.ctx.bus.emit('activity', { thread_id: this.threadId, tool_use_id: toolUseId, tool, line: null, phase: 'end', agent: inflight?.agent ?? null });
      this.sm.recomputeMascot('turn_running', this.threadId);
    }
  }
  /** PostToolUse on `mcp__browser__*` (SPEC §4.7): page state, ref index, arming, login detection → `browser.status` + `browser_task` card. */
  browserResult(bare: string, _input: Record<string, unknown>, snap: SnapshotState): void {
    const g = this.gate;
    if (snap.url) {
      g.lastPage = { url: snap.url, title: snap.title ?? '', host: snap.host ?? '', total: snap.total };
      if (snap.host) g.visitedHosts.add(snap.host);
    }
    if (snap.refIndex.size || bare === 'browser_snapshot' || bare === 'browser_navigate' || bare === 'browser_navigate_back') g.refIndex = snap.refIndex;
    g.checkoutArmed = snap.checkoutArmed;
    g.textboxes = snap.textboxes;
    let saved = false; // §4.15b: a site with a usable saved login is not handed to the owner; Maeve signs in with login_with_saved_password
    try { saved = snap.loginDetected && this.ctx.vault.hasLoginFor(snap.host); } catch { saved = false; }
    if (snap.loginDetected && !g.loginDetected && !saved) {
      g.loginDetected = true;
      try { this.ctx.browser.setOwnerDriving(true, this.threadId); } catch (e) { console.warn('[browser] setOwnerDriving:', e instanceof Error ? e.message : e); }
      this.ctx.notifications.notify({ title: `${this.sm.agentName()} needs you`, body: `Sign in to ${snap.host ?? 'the site'} in ${this.ctx.settings.get().web_browser === 'safari' ? `${this.sm.agentName()}'s Safari window` : 'the Maeve browser window'}.`, source: 'browser', thread_id: this.background ? 'main' : this.threadId, priority: 'high' });
    } else if (!snap.loginDetected && g.loginDetected && bare === 'browser_navigate') g.loginDetected = false;
    this.sm.emitBrowser(this);
  }
  /** §6.7: marker hit → `threads.tainted = 1` until "Clear warning" or compaction. */
  taint(): void {
    const t = getThread(this.ctx.db, this.threadId);
    if (!t || t.tainted === 1) return;
    updateThread(this.ctx.db, this.threadId, { tainted: 1 });
    this.sm.emitThread(this.threadId);
  }
  addSource(s: Source): void { if (this.turn && this.turn.sources.size < 20 && !this.turn.sources.has(s.url)) this.turn.sources.set(s.url, s); }
  /** §6.8 self-edit surfacing: status card (Revert while the history copy exists), `memory.updated`, CLAUDE.md index. */
  selfEdited(kind: 'memory' | 'instructions', rel: string, abs: string): void {
    const hist = this.historyCopies.get(abs) ?? null;
    // owner-facing copy (no paths): "Saved to your preferences (+2/−0)", "Changed the shopping skill (+12/−3)"; the path stays in `ref`
    const skill = /^\.claude\/skills\/([^/]+)\//.exec(rel)?.[1];
    let body = rel === 'CLAUDE.md' ? 'Changed its core instructions' : skill ? `Changed the ${skill.replace(/[-_]+/g, ' ')} skill` : kind === 'memory' ? `Saved to your ${basename(rel, '.md')}` : 'Changed its instructions';
    if (hist && existsSync(abs)) {
      const before = new Set(readFileSync(hist, 'utf8').split('\n'));
      const after = new Set(readFileSync(abs, 'utf8').split('\n'));
      let added = 0; let removed = 0;
      for (const l of after) if (!before.has(l)) added += 1;
      for (const l of before) if (!after.has(l)) removed += 1;
      body = `${body} (+${added}/−${removed})`;
    }
    const name = this.sm.agentName();
    if (!this.background) {
      this.sm.postCard(this.threadId, { type: 'status', level: 'info', title: kind === 'memory' ? `${name} updated its memory` : `${name} updated its instructions`, body, ref: { path: rel }, actions: hist ? [{ id: 'revert', label: 'Revert' }] : [] }, this.turn?.id ?? null);
    }
    if (kind === 'memory' || rel === 'CLAUDE.md') {
      const mem = rel === 'CLAUDE.md' ? 'CLAUDE' : basename(rel, '.md');
      if (MEMORY_NAMES.includes(mem)) this.ctx.bus.emit('memory.updated', memoryFileInfo(mem as Parameters<typeof memoryFileInfo>[0], 'maeve')); // background/index.ts regenerates the CLAUDE.md index on this event
    }
    if (rel.startsWith('.claude/skills/')) this.ctx.bus.emit('skills.updated', { items: listSkills() });
  }
  /** StopFailure: the turn is ending with an API-level error (SDK §12.2). */
  turnFailed(error: SDKAssistantMessageError, details: string | null): void {
    if (this.turn) this.turn.errored = { code: error, message: details ?? error };
    this.sm.onAssistantError(this, error, details);
  }
}
const inputSummaryOf = inputSummary;
const MEMORY_NAMES: readonly string[] = ['CLAUDE', 'profile', 'preferences', 'people', 'routines', 'projects'];

interface Live {
  rt: ThreadRuntime; inbox: Inbox; q: Query; resume: string | null; pendingOwner: Map<string, string>; lastActive: number; closed: boolean;
  restartFresh: boolean; backoff: number; caps: string[];
}

// ───────────────────────────── SessionManager ─────────────────────────────
/** `/name rest` → the skill's own instructions followed by the request, for engines that do not know Maeve's skills. */
export function expandSkill(text: string, dir = wsPath('.claude', 'skills')): string {
  const m = /^\/([a-z0-9][a-z0-9-]{0,63})(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return text;
  let skill: string;
  try { skill = readFileSync(join(dir, m[1]!, 'SKILL.md'), 'utf8'); } catch { return text; }   // not a skill: sent as typed
  return `Follow this skill ("${m[1]}") for the request below.\n\n${skill.trim()}\n\n---\n\nRequest: ${m[2]?.trim() || `use the ${m[1]} skill`}`;
}
function withSkills<T extends string | AsyncIterable<SDKUserMessage>>(prompt: T): T {
  if (typeof prompt === 'string') return prompt;
  const source = prompt as AsyncIterable<SDKUserMessage>;
  return (async function* () {
    for await (const m of source) {
      const c = m.message.content;
      yield typeof c === 'string' ? { ...m, message: { ...m.message, content: expandSkill(c) } }
        : { ...m, message: { ...m.message, content: c.map((b) => (b.type === 'text' ? { ...b, text: expandSkill(b.text) } : b)) } };
    }
  })() as unknown as T;
}

export class SessionManager implements SessionManagerApi {
  private live = new Map<string, Live>();
  private backgroundRuns = new Map<string, { rt: ThreadRuntime; q: Query }>();
  private browserHolder: ThreadRuntime | null = null;
  private mascot: Mascot = { state: 'idle', reason: 'idle', thread_id: null, celebrate: null };
  private mcpStatuses: McpServerStatus[] = [];
  private toolMeta = new Map<string, ToolMeta>();
  private authUrls = new Map<string, string>();
  private initInfo: { claude_code_version: string | null; model: string | null; api_key_source: string | null } = { claude_code_version: null, model: null, api_key_source: null };
  private account: { email: string | null; subscription_type: string | null } = { email: null, subscription_type: null };
  private rateLimit: RateLimit | null = null;
  private userScopeMcpServers: string[] = [];
  private overrideLevel = 0;
  private probed = false;
  private timers: ReturnType<typeof setInterval>[] = [];
  private pii: { at: number; patterns: RegExp[] } = { at: 0, patterns: [] };
  readonly sandboxAvailable = existsSync('/usr/bin/sandbox-exec');

  constructor(readonly ctx: Ctx) {
    ctx.bus.subscribe((f) => {
      if (f.type === 'approval.requested' || f.type === 'approval.resolved' || f.type === 'input.requested' || f.type === 'input.resolved') {
        this.recomputeMascot(f.type.startsWith('input') ? 'input_pending' : 'approval_pending', (f.data as { thread_id: string }).thread_id);
      }
    });
  }
  agentName(): string { return this.ctx.settings.get().agent_name; }

  // ───────────── lifecycle ─────────────
  async start(): Promise<void> {
    this.initInfo.model = this.ctx.settings.get().model ?? DEFAULT_MODEL; // until the first `init` reports it
    try {
      const cfg = JSON.parse(readFileSync(join(HOME, '.claude.json'), 'utf8')) as { mcpServers?: Record<string, unknown> };
      this.userScopeMcpServers = Object.keys(cfg.mcpServers ?? {});
    } catch { this.userScopeMcpServers = []; }
    // SPEC §4.7: a respawned Playwright child → `reconnectMcpServer('browser')` on every live Query
    try {
      this.offBrowserRestart = this.ctx.tools.playwright.onRestart(() => {
        for (const live of this.live.values()) live.q.reconnectMcpServer('browser').catch((e: unknown) => console.warn('[sessions] browser reconnect:', e instanceof Error ? e.message : e));
      });
    } catch { /* tools not wired */ }
    this.ensureLive('main');
    this.timers.push(setInterval(() => this.sweep(), 60_000));
  }
  private offBrowserRestart: (() => void) | null = null;
  async shutdown(): Promise<void> {
    this.ctx.bus.emit('server.status', { kind: 'shutdown', level: 'info', title: 'Maeve Core stopped', body: 'The server is shutting down.' });
    for (const t of this.timers) clearInterval(t);
    this.offBrowserRestart?.();
    for (const live of this.live.values()) { live.closed = true; live.q.close(); }
    for (const run of this.backgroundRuns.values()) run.q.close();
    this.live.clear();
  }
  private sweep(): void {
    const now = Date.now();
    for (const live of this.live.values()) {
      if (live.rt.threadId !== 'main' && !live.rt.turn && now - live.lastActive > 30 * 60_000) this.closeLive(live);
    }
  }
  private closeLive(live: Live): void {
    live.closed = true;
    live.q.close();
    if (this.live.get(live.rt.threadId) === live) this.live.delete(live.rt.threadId);
  }
  /** SPEC §4.1: at most 3 live side-chat sessions (LRU close of the oldest idle one). */
  private evictSideChats(): void {
    const side = [...this.live.values()].filter((l) => l.rt.threadId !== 'main' && !l.rt.turn).sort((a, b) => a.lastActive - b.lastActive);
    while (side.length >= 3) this.closeLive(side.shift()!);
  }
  private ensureLive(threadId: string): Live {
    const cur = this.live.get(threadId);
    if (cur && !cur.closed) return cur;
    const t = getThread(this.ctx.db, threadId);
    if (!t) throw apiError('not_found', 'No such thread');
    if (t.hidden) throw apiError('invalid_request', 'Background threads do not take messages');
    if (threadId !== 'main') this.evictSideChats();
    return this.startLive(t, false);
  }
  private sessionRow(threadId: string): { session_id: string; prompt_version: number } | null {
    return this.ctx.db.query<{ session_id: string; prompt_version: number }, [string]>('SELECT session_id, prompt_version FROM sessions WHERE thread_id = ?').get(threadId) ?? null;
  }
  private startLive(t: ThreadRow, fresh: boolean): Live {
    const rt = new ThreadRuntime(this, t.id, false, null);
    const row = this.sessionRow(t.id);
    const resume = !fresh && row && row.prompt_version === promptVersion(this.agentName()) ? row.session_id : null;
    if (row && !resume) {
      this.ctx.db.query('DELETE FROM sessions WHERE thread_id = ?').run(t.id);
      this.postCard(t.id, { type: 'status', level: 'info', title: 'Started a fresh session', body: 'Memory files still apply.', ref: null, actions: [] }, null);
    }
    const inbox = new Inbox();
    const q = this.engine(inbox, this.options(rt, resume), undefined, rt);
    const live: Live = { rt, inbox, q, resume, pendingOwner: new Map(), lastActive: Date.now(), closed: false, restartFresh: false, backoff: 2, caps: [] };
    this.live.set(t.id, live);
    this.ctx.db.query('UPDATE connectors SET applied_version = version WHERE enabled = 1').run();
    void this.pump(live);
    void this.afterStart(live);
    return live;
  }
  /** Claude Agent SDK, or the Codex agent when the owner chose their ChatGPT account (engines/codex.ts). */
  private engine(prompt: string | AsyncIterable<SDKUserMessage>, o: Options, schema?: unknown, rt?: ThreadRuntime): Query {
    const s = this.ctx.settings.get();
    if (s.provider !== 'codex' && s.provider !== 'gemini' && s.provider !== 'antigravity') return query({ prompt, options: o });
    prompt = withSkills(prompt);   // Claude runs `/skill` itself; the other engines get the skill's text
    const preface = `${corePrompt(s.agent_name)}\n\nYour standing instructions are in CLAUDE.md in this folder: read it first and follow it.`;
    // Gemini and Antigravity accept their own file edits and cannot be told to keep off chosen paths (Codex can: `deny` below),
    // so they work inside artifacts/ only, never in the folder that holds config.json, keys and the agent's own instructions.
    // ponytail: they get the instructions inline and reach memory through Maeve's tools, not as files; give them the workspace when either CLI gains a deny list
    const work = join(MAEVE_HOME, 'artifacts');
    mkdirSync(work, { recursive: true });
    let standing = '';
    try { standing = readFileSync(join(MAEVE_HOME, 'CLAUDE.md'), 'utf8'); } catch { /* none yet */ }
    const inlined = `${corePrompt(s.agent_name)}${standing ? `\n\nYour standing instructions:\n\n${standing}` : ''}`;
    if (s.provider === 'antigravity') return antigravityQuery(prompt, { cwd: work, model: o.model, resume: o.resume, env: minimalEnv(), preface: inlined, schema, timeoutMs: typeof prompt === 'string' ? 30 * 60_000 : undefined });
    const bridge = rt ? startBridge((o.mcpServers ?? {}) as Parameters<typeof startBridge>[0], this.bridgeGuard(rt), o.disallowedTools ?? []) : null;
    if (s.provider === 'gemini') return geminiQuery(prompt, { cwd: work, model: o.model, resume: o.resume, env: minimalEnv(), preface: inlined, schema, mcp: bridge?.urls, mcpToken: bridge?.token, onClose: () => bridge?.close() });
    // what Maeve's own sandbox protects inside the workspace (gate.ts `protectedPaths`), as workspace-relative entries
    const deny = protectedPaths(HOME, MAEVE_HOME, SERVER_PATH).filter((p) => p.startsWith(`${MAEVE_HOME}/`)).map((p) => p.slice(MAEVE_HOME.length + 1).replace(/\/\*\*$/, ''));
    return codexQuery(prompt, {
      cwd: MAEVE_HOME, model: o.model, resume: o.resume, env: minimalEnv(), preface, schema, mcp: bridge?.urls, mcpToken: bridge?.token, onClose: () => bridge?.close(),
      // memory and instructions change only through Maeve's own tools (`remember`), which keep history and tell the owner
      deny, readOnly: ['CLAUDE.md', 'memory', '.claude'], context: () => settingsContext(this.ctx),
      ephemeral: o.persistSession === false, timeoutMs: typeof prompt === 'string' ? 30 * 60_000 : undefined, maxSteps: o.maxTurns,   // a background run has no one to press Stop
    });
  }
  /** The SDK runs these as hooks and `canUseTool`; for another engine the bridge calls them around every tool call. */
  private bridgeGuard(rt: ThreadRuntime): Guard {
    const hooks = hooksFor(this.ctx, rt);
    const can = this.canUseTool(rt);
    const hook = async (event: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure', input: Record<string, unknown>): Promise<Record<string, unknown>> =>
      ((await hooks[event]![0]!.hooks[0]!({ hook_event_name: event, session_id: rt.sessionId ?? '', ...input } as never, input.tool_use_id as string, { signal: new AbortController().signal })) ?? {}) as Record<string, unknown>;
    return {
      before: async (server, source, tool, args, signal) => {
        const id = `bridge_${uuid()}`;
        const name = `mcp__${server}__${tool}`;
        const pre = (await hook('PreToolUse', { tool_name: name, tool_input: args, tool_use_id: id, mcp_server: { source } })).hookSpecificOutput as { permissionDecision?: string; permissionDecisionReason?: string } | undefined;
        if (pre?.permissionDecision === 'deny') { rt.toolOver(id, name); return { id, allow: false, message: pre.permissionDecisionReason ?? 'Denied' }; }
        // a background run has no one to ask: the run stops here, the owner gets the card, and the approval resumes the session
        // ("Approved: …"), where the same call passes on the grant the card minted (SPEC §4.6)
        if (pre?.permissionDecision === 'defer') {
          rt.deferred ??= { id, name, input: args };
          rt.toolOver(id, name);
          const q = this.backgroundRuns.get(rt.threadId)?.q;
          void q?.interrupt().catch(() => q.close());
          return { id, allow: false, message: 'Paused: this needs the owner\'s approval. Stop here.' };
        }
        const r = await can(name, args, { toolUseID: id, signal, mcpServer: { source } } as never);
        if (r?.behavior === 'allow') return { id, allow: true, args: (r.updatedInput ?? args) as Record<string, unknown> };
        const message = r?.behavior === 'deny' ? r.message : 'Denied';   // no answer = closed
        rt.toolOver(id, name);   // the audit row already says who denied it
        return { id, allow: false, message };
      },
      after: async (id, server, source, tool, args, out, ms) => {
        const base = { tool_name: `mcp__${server}__${tool}`, tool_input: args, tool_use_id: id, duration_ms: ms, mcp_server: { source } };
        if ('error' in out) { await hook('PostToolUseFailure', { ...base, error: out.error }); return {}; }
        const post = (await hook('PostToolUse', { ...base, tool_response: out.result })).hookSpecificOutput as { updatedToolOutput?: unknown; additionalContext?: string } | undefined;
        return { result: post?.updatedToolOutput, note: post?.additionalContext };
      },
    };
  }
  private async afterStart(live: Live): Promise<void> {
    try {
      const init = await live.q.initializationResult();
      this.initInfo.claude_code_version = init.claude_code_version ?? this.initInfo.claude_code_version;
      this.account = { email: init.account?.email ?? this.account.email, subscription_type: init.account?.subscriptionType ?? this.account.subscription_type };
      this.initInfo.api_key_source = init.account?.apiKeySource ?? this.initInfo.api_key_source ?? 'none';
    } catch (e) { if (!live.closed) console.warn('[sessions] initializationResult:', e instanceof Error ? e.message : e); }
    if (live.rt.threadId !== 'main' || live.closed || ['codex', 'gemini', 'antigravity'].includes(this.ctx.settings.get().provider)) return;
    await this.pollConnectors(live.q);
    // SPEC D1 boot probe: the flag-layer override must not hide the claude.ai connectors
    if (!this.probed && !live.closed && this.live.get('main') === live) {
      const seen = this.mcpStatuses.some((s) => s.source === 'claudeai' || s.name.startsWith('claude.ai '));
      if (!seen && this.overrideLevel < 2 && this.initInfo.api_key_source !== 'ANTHROPIC_API_KEY') {
        this.overrideLevel += 1;
        console.warn(`[sessions] D1 probe: no claude.ai connectors with override level ${this.overrideLevel - 1}; retrying with level ${this.overrideLevel} (${this.overrideLevel === 1 ? 'enabledPlugins dropped' : 'disableAllHooks dropped'})`);
        if (!live.rt.turn && !live.pendingOwner.size) { this.closeLive(live); this.startLive(getThread(this.ctx.db, 'main')!, false); }
        return;
      }
      this.probed = true;
      if (!seen && this.overrideLevel > 0) { console.warn('[sessions] D1 probe: no override level restored the connectors — keeping the full override'); this.overrideLevel = 0; }
      else if (this.overrideLevel > 0) console.warn(`[sessions] D1 probe: connectors appear only at override level ${this.overrideLevel} — ${this.overrideLevel === 1 ? 'enabledPlugins: {}' : 'disableAllHooks: true'} hid them`);
    }
  }
  private settingsOverride(): Options['settings'] {
    const base: Record<string, unknown> = { permissions: { allow: [], ask: [] } };
    if (this.overrideLevel < 2) base.disableAllHooks = true;
    // `{}` merges with user settings and disables nothing — turn each user plugin off by name
    // (the owner's Ava plugin was speaking every reply aloud via its Stop hook).
    base.enabledPlugins = userPluginsOff();
    return base as Options['settings'];
  }

  // ───────────── SPEC §5 options ─────────────
  private options(rt: ThreadRuntime, resume: string | null): Options {
    const s = this.ctx.settings.get();
    return {
      cwd: MAEVE_HOME,
      settingSources: ['user', 'project'],
      settings: this.settingsOverride(),
      systemPrompt: { type: 'preset', preset: 'claude_code', append: corePrompt(s.agent_name), snapshot: true },
      permissionMode: 'default',
      canUseTool: this.canUseTool(rt),
      hooks: hooksFor(this.ctx, rt),
      mcpServers: this.ctx.tools.buildMcpServers(rt.threadId, { background: rt.background }),
      tools: [...TOOLS],
      allowedTools: [...ALLOWED_TOOLS],
      disallowedTools: disallowedTools(s.connectors_disabled, this.userScopeMcpServers),
      sandbox: sandboxSettings(this.connectorHosts()) as Options['sandbox'],
      includePartialMessages: true,
      effort: s.effort ?? undefined,
      model: s.model ?? undefined,
      env: { ...minimalEnv(), ...providerEnv(s, s.provider === 'claude' ? null : keychain.get(PROVIDER_KEY)) },
      title: rt.threadId === 'main' ? s.agent_name : `${s.agent_name} side chat ${rt.threadId}`,
      resume: resume ?? undefined,
      onElicitation: async (request) => {
        if (request.mode === 'url' && request.url) {
          this.authUrls.set(request.serverName, request.url);
          this.ctx.bus.emit('connectors.updated', { items: await this.connectors() });
          return { action: 'accept', content: {} };
        }
        return { action: 'decline' };
      },
      stderr: (line) => { if (this.ctx.config.settings.logLevel === 'debug') console.error(`[claude ${rt.threadId}]`, line.trimEnd()); },
    };
  }

  // ───────────── canUseTool (SPEC §4.6 raising + deciding) ─────────────
  private canUseTool(rt: ThreadRuntime): CanUseTool {
    return async (wireName, input, opts): Promise<PermissionResult> => {
      const toolName = canonicalTool(wireName);
      const tuid = opts.toolUseID;
      const d = rt.recheck(tuid, toolName, input, opts.mcpServer?.source ?? null);
      const agent = opts.agentID ? { id: opts.agentID, type: 'subagent' } : null;
      if (d.verdict === 'allow') {
        this.ctx.audit.update(tuid, { decision: 'allow', decision_source: DECISION_SOURCE[d.source] ?? 'gate_allow', approval_id: d.grantId ?? null, rule_id: d.ruleId ?? null });
        return { behavior: 'allow', updatedInput: input, decisionClassification: 'user_temporary' };
      }
      if (d.verdict === 'deny') {
        this.ctx.audit.update(tuid, { decision: 'deny', decision_source: DECISION_SOURCE[d.source] ?? 'hard_deny', result_summary: clip(`Denied: ${d.reason}`, 300), ok: false });
        return { behavior: 'deny', message: d.reason, decisionClassification: 'user_reject' };
      }
      if (rt.background) return { behavior: 'deny', message: 'This action needs the owner; the run will resume once they decide.', decisionClassification: 'user_reject' };
      const approval = this.ctx.approvals.create({
        threadId: rt.threadId, toolUseId: tuid, tool: toolName, spec: specFromDecision(d, input), ownerAsked: this.ownerAsked(rt), maeveSays: rt.turn?.lastText ?? null,
        tainted: rt.tainted(), background: false, agent, turnId: rt.turn?.id ?? null,
      });
      this.ctx.audit.update(tuid, { decision: 'ask', approval_id: approval.id });
      const outcome = await this.ctx.approvals.wait(approval.id, opts.signal);
      switch (outcome.status) {
        case 'allowed': {
          const scope = outcome.decision.kind === 'allow_scope';
          this.ctx.audit.update(tuid, { decision: 'allow', decision_source: scope ? 'owner_scope' : 'owner_once', approval_id: approval.id, rule_id: outcome.decision.rule_id });
          const updated = applyDraftEdit(input, outcome.draft, outcome.approval.draft?.editable ?? []);
          return { behavior: 'allow', updatedInput: updated, decisionClassification: scope ? 'user_permanent' : 'user_temporary' };
        }
        case 'denied':
          this.ctx.audit.update(tuid, { decision: 'deny', decision_source: 'owner_deny', approval_id: approval.id, result_summary: clip(`Denied by the owner${outcome.decision.note ? `: ${outcome.decision.note}` : ''}`, 300), ok: false });
          return { behavior: 'deny', message: outcome.decision.note ? `The owner declined: ${outcome.decision.note}` : 'The owner declined this action.', decisionClassification: 'user_reject' };
        case 'expired':
          this.ctx.audit.update(tuid, { decision: 'deny', decision_source: 'expired', approval_id: approval.id, result_summary: 'Approval expired', ok: false });
          return { behavior: 'deny', message: 'Approval expired', decisionClassification: 'user_reject' };
        default:
          this.ctx.audit.update(tuid, { decision: 'deny', decision_source: 'cancelled', approval_id: approval.id, result_summary: 'Cancelled before the owner answered', ok: false });
          return { behavior: 'deny', message: 'Cancelled', decisionClassification: 'user_reject' };
      }
    };
  }
  /** SPEC §4.6 `owner_asked`: ≤ 200 chars of the last owner message in the thread (the goal title for background runs). */
  private ownerAsked(rt: ThreadRuntime): string | null {
    if (rt.goal) return clip(rt.goal.title, 200);
    const row = this.ctx.db.query<{ text: string }, [string]>("SELECT text FROM messages WHERE thread_id = ? AND role = 'owner' AND text <> '' ORDER BY created_at DESC, id DESC LIMIT 1").get(rt.threadId);
    return row ? clip(row.text.replace(/\s+/g, ' ').trim(), 200) : null;
  }

  // ───────────── SDK frames → wire events (PROTOCOL §7.14) ─────────────
  private async pump(live: Live): Promise<void> {
    let err: unknown = null;
    try { for await (const m of live.q) this.onFrame(live, m); } catch (e) { err = e; }
    this.onExit(live, err);
  }
  private onExit(live: Live, err: unknown): void {
    const id = live.rt.threadId;
    if (this.live.get(id) === live) this.live.delete(id);
    if (live.rt.turn) this.finishTurn(live, null, { code: 'unavailable', message: `Claude session for thread ${id} exited` });
    if (live.closed) return;
    const fresh = live.restartFresh;
    console.warn(`[sessions] thread ${id} session exited${err ? `: ${err instanceof Error ? err.message : String(err)}` : ''}; ${id === 'main' ? `restarting in ${live.backoff} s` : 'reopens on the next message'}`);
    if (id !== 'main') return;
    this.ctx.bus.emit('error', { code: 'unavailable', message: `Claude session for thread ${id} exited; restarting`, thread_id: id, retry_in_s: live.backoff });
    setTimeout(() => {
      if (this.live.has('main')) return;
      const t = getThread(this.ctx.db, 'main');
      if (!t) return;
      const next = this.startLive(t, fresh);
      next.backoff = Math.min(30, live.backoff * 2);
      for (const [u, mid] of live.pendingOwner) next.pendingOwner.set(u, mid);
    }, live.backoff * 1000);
  }
  private onFrame(live: Live, m: SDKMessage): void {
    live.lastActive = Date.now();
    // SPEC §4.1 failure path, extended to refusals: the refused exchange stays in the CLI transcript and would keep tripping later turns,
    // so the thread gets a fresh session once this turn ends (messages stay; memory files still apply)
    if (isRefusal(m) && !live.restartFresh) { live.restartFresh = true; console.warn(`[sessions] thread ${live.rt.threadId}: model refusal — next turn starts a fresh session`); }
    switch (m.type) {
      case 'system':
        if (m.subtype === 'init') this.onInit(live, m);
        else if (m.subtype === 'session_state_changed' && m.state === 'running') this.ensureTurn(live, []);
        else if (m.subtype === 'compact_boundary') { const t = getThread(this.ctx.db, live.rt.threadId); if (t?.tainted) { updateThread(this.ctx.db, t.id, { tainted: 0 }); this.emitThread(t.id); } }
        else if (m.subtype === 'elicitation_complete') { this.authUrls.delete(m.mcp_server_name); void this.connectors().then((items) => this.ctx.bus.emit('connectors.updated', { items })); }
        return;
      case 'stream_event': {
        if (m.parent_tool_use_id) return;
        const ev = m.event;
        if (ev.type === 'message_start') { this.ensureTurn(live, m.user_message_uuids ?? (m.user_message_uuid ? [m.user_message_uuid] : [])); return; }
        const turn = live.rt.turn ?? this.ensureTurn(live, []);
        if (ev.type === 'content_block_start' && ev.content_block.type === 'text') this.openBlock(live, turn, ev.index);
        else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') this.delta(live, turn, ev.index, ev.delta.text);
        else if (ev.type === 'content_block_stop') { const b = turn.blocks.find((x) => x.index === ev.index && !x.completed); if (b) b.stopped = true; }
        return;
      }
      case 'assistant': {
        if (m.parent_tool_use_id) return;
        const turn = this.ensureTurn(live, m.user_message_uuids ?? (m.user_message_uuid ? [m.user_message_uuid] : []));
        if (m.error) { turn.errored = { code: m.error, message: textBlocks(m.message.content) || m.error }; this.onAssistantError(live.rt, m.error, textBlocks(m.message.content) || null); }
        for (const block of m.message.content) {
          if (block.type !== 'text') continue;
          const open = turn.blocks.find((b) => !b.completed);
          const status = m.aborted ? 'aborted' : m.error ? 'error' : 'complete';
          if (open) this.completeBlock(live, turn, open, block.text, status, m.error ? turn.errored : null);
          else { const b = this.openBlock(live, turn, -1); this.completeBlock(live, turn, b, block.text, status, m.error ? turn.errored : null); }
        }
        return;
      }
      case 'result': this.finishTurn(live, m, null); return;
      case 'rate_limit_event': this.onRateLimit(m.rate_limit_info); return;
      case 'auth_status': if (m.error) this.ctx.bus.emit('server.status', { kind: 'auth', level: 'error', title: 'Sign in to Claude again', body: 'Open Terminal and run `claude` to log in again.' }); return;
      default: return;
    }
  }
  private onInit(live: Live, m: Extract<SDKMessage, { type: 'system'; subtype: 'init' }>): void {
    const rt = live.rt;
    rt.sessionId = m.session_id;
    live.caps = m.capabilities ?? live.caps;
    this.initInfo = { claude_code_version: m.claude_code_version, model: m.model, api_key_source: m.apiKeySource };
    const now = nowIso();
    const row = this.sessionRow(rt.threadId);
    if (live.resume && m.session_id !== live.resume) {
      console.warn(`[sessions] thread ${rt.threadId}: resume of ${live.resume} yielded ${m.session_id} — fresh session`);
      this.postCard(rt.threadId, { type: 'status', level: 'info', title: 'Started a fresh session', body: 'Memory files still apply.', ref: null, actions: [] }, null);
      live.resume = m.session_id;
    }
    this.ctx.db.query(
      `INSERT INTO sessions (thread_id, session_id, prompt_version, model, claude_code_version, created_at, last_init_at, last_active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(thread_id) DO UPDATE SET session_id = excluded.session_id, prompt_version = excluded.prompt_version, model = excluded.model,
       claude_code_version = excluded.claude_code_version, last_init_at = excluded.last_init_at, last_active_at = excluded.last_active_at`,
    ).run(rt.threadId, m.session_id, promptVersion(this.agentName()), m.model, m.claude_code_version, row ? (this.ctx.db.query<{ c: string }, [string]>('SELECT created_at c FROM sessions WHERE thread_id = ?').get(rt.threadId)?.c ?? now) : now, now, now);
    if (rt.threadId === 'main') void this.pollConnectors(live.q);
  }
  private ensureTurn(live: Live, uuids: string[]): Turn {
    const rt = live.rt;
    if (rt.turn) {
      const before = rt.turn.ownerMessageIds.length;
      for (const u of uuids) { const mid = live.pendingOwner.get(u); if (mid) { rt.turn.ownerMessageIds.push(mid); live.pendingOwner.delete(u); } }
      // a queued message folded into this reply: say so again (same turn id), or the apps keep offering "Send now" for it,
      // and pressing that would stop the very reply that is answering it
      if (rt.turn.ownerMessageIds.length > before) this.ctx.bus.emit('turn.started', { thread_id: rt.threadId, turn_id: rt.turn.id, owner_message_ids: [...rt.turn.ownerMessageIds], queued_behind: live.pendingOwner.size });
      return rt.turn;
    }
    const ids: string[] = [];
    for (const u of uuids) { const mid = live.pendingOwner.get(u); if (mid) { ids.push(mid); live.pendingOwner.delete(u); } }
    if (!ids.length) { for (const [u, mid] of live.pendingOwner) { ids.push(mid); live.pendingOwner.delete(u); } }
    const turn: Turn = { id: uuid(), startedAt: Date.now(), ownerMessageIds: ids, toolCalls: 0, blocks: [], lastText: null, sources: new Map(), stopped: false, errored: null, limitNotified: false, fallback: null };
    rt.turn = turn;
    this.setThreadState(rt.threadId, 'running');
    this.ctx.bus.emit('turn.started', { thread_id: rt.threadId, turn_id: turn.id, owner_message_ids: ids, queued_behind: live.pendingOwner.size });
    this.recomputeMascot('turn_running', rt.threadId);
    return turn;
  }
  private openBlock(live: Live, turn: Turn, index: number): Block {
    const row = insertMessage(this.ctx.db, { thread_id: live.rt.threadId, role: 'maeve', text: '', status: 'streaming', turn_id: turn.id });
    this.ctx.bus.emit('message.created', messageToWire(this.ctx.db, row));
    const b: Block = { index, messageId: row.id, text: '', pending: '', timer: null, stopped: false, completed: false };
    turn.blocks.push(b);
    return b;
  }
  private delta(live: Live, turn: Turn, index: number, text: string): void {
    const b = turn.blocks.find((x) => x.index === index && !x.completed);
    if (!b) return;
    b.pending += text;
    if (!b.timer) b.timer = setTimeout(() => this.flush(live, b), 50); // ≤ 20 frames/s per message (PROTOCOL §7.3)
  }
  private flush(live: Live, b: Block): void {
    if (b.timer) { clearTimeout(b.timer); b.timer = null; }
    if (!b.pending) return;
    b.text += b.pending;
    this.ctx.bus.emit('message.delta', { thread_id: live.rt.threadId, message_id: b.messageId, text: b.pending });
    b.pending = '';
  }
  /** `message.completed` with the authoritative text (SPEC §4.2: inline artifact images → attachments, sources attached once). */
  private completeBlock(live: Live, turn: Turn, b: Block, text: string, status: 'complete' | 'aborted' | 'error', error: WireError | null): void {
    this.flush(live, b);
    b.completed = true;
    const final = text || b.text;
    if (!final && status === 'complete') {
      this.ctx.db.query('DELETE FROM messages WHERE id = ?').run(b.messageId);
      recomputeThreadPreview(this.ctx.db, live.rt.threadId);
      this.ctx.bus.emit('message.deleted', { thread_id: live.rt.threadId, id: b.messageId });
      return;
    }
    const attachments: Attachment[] = [];
    for (const m of final.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const p = m[1]!;
      const abs = p.startsWith('/artifacts/') ? wsPath(p.slice(1)) : p.startsWith('~/Maeve/') ? wsPath(p.slice('~/Maeve/'.length)) : p.startsWith('/') ? p : wsPath(p);
      const rel = relative(wsPath('artifacts'), abs);
      if (rel.startsWith('..') || !existsSync(abs)) continue;
      attachments.push({ kind: 'image', url: `/artifacts/${rel}`, name: basename(abs), media_type: mediaTypeOf(abs), width: null, height: null, bytes: statSync(abs).size });
    }
    const sources = status === 'complete' ? [...turn.sources.values()] : [];
    if (sources.length) turn.sources.clear();
    const row = updateMessage(this.ctx.db, b.messageId, { text: final, status, completed_at: nowIso(), attachments, sources, error: status === 'error' ? error : null });
    recomputeThreadPreview(this.ctx.db, live.rt.threadId);
    if (row) this.ctx.bus.emit('message.completed', messageToWire(this.ctx.db, row));
    if (status === 'complete' && final) turn.lastText = final;
  }
  private finishTurn(live: Live, r: SDKResultMessage | null, exitError: WireError | null): void {
    const rt = live.rt;
    const turn = rt.turn;
    if (r) {
      this.ctx.db.query('UPDATE sessions SET last_result_at = ?, last_active_at = ?, turns = turns + 1, total_cost_usd = ? WHERE thread_id = ?').run(nowIso(), nowIso(), r.total_cost_usd, rt.threadId);
    }
    if (!turn) return;
    if (turn.fallback) clearTimeout(turn.fallback);
    // the chat was deleted mid-reply: nothing is left to write to (a card would break the foreign key and take Maeve Core down)
    if (!getThread(this.ctx.db, rt.threadId)) {
      rt.turn = null;
      rt.toolsInFlight.clear();
      this.releaseBrowser(rt, 'stopped');
      return;
    }
    let status: TurnStatus = 'completed';
    let error: WireError | null = null;
    if (!r) { status = 'error'; error = exitError; }
    else if (r.subtype !== 'success') { status = 'error'; error = { code: r.subtype, message: r.errors.join('; ') || r.subtype }; }
    else if (r.is_error) { status = 'error'; error = { code: classifyErrorText(r.result), message: r.result }; }
    const aborted = turn.stopped || (r?.terminal_reason ?? '').startsWith('aborted');
    if (aborted) { status = 'aborted'; error = null; }
    else if (turn.errored && status === 'completed') { status = 'error'; error = turn.errored; }
    for (const b of turn.blocks) if (!b.completed) this.completeBlock(live, turn, b, b.text + b.pending, status === 'completed' ? 'complete' : status, error);
    for (const [id, t] of rt.toolsInFlight) this.ctx.bus.emit('activity', { thread_id: rt.threadId, tool_use_id: id, tool: t.tool, line: null, phase: 'end', agent: t.agent });
    rt.toolsInFlight.clear();
    this.ctx.bus.emit('turn.completed', {
      thread_id: rt.threadId, turn_id: turn.id, status, tool_calls: turn.toolCalls, duration_ms: r?.duration_ms ?? Date.now() - turn.startedAt, num_turns: r?.num_turns ?? 0, error,
      queued_turn_count: r?.queued_turn_count ?? live.pendingOwner.size,
    });
    if (status === 'aborted') this.postCard(rt.threadId, { type: 'status', level: 'warning', title: 'Stopped', body: `You stopped ${this.agentName()}.`, ref: null, actions: [] }, turn.id);
    else if (status === 'error' && error) {
      if (error.code === 'rate_limit') { if (!turn.limitNotified) { turn.limitNotified = true; this.usageLimitReached(rt.threadId, turn.id); } }
      else { console.warn(`[turn] ${rt.threadId} failed: ${error.code}: ${clip(error.message, 300)}`); this.postCard(rt.threadId, { type: 'status', level: 'error', title: "Couldn't finish that", body: friendlyError(error.code, this.agentName()), ref: null, actions: [] }, turn.id); }
    }
    rt.turn = null;
    rt.gate.actionRemoteCount = 0;
    this.releaseBrowser(rt, status === 'aborted' ? 'stopped' : 'idle');
    live.lastActive = Date.now();
    live.backoff = 2;
    this.ctx.approvals.sweepThread(rt.threadId); // nothing can answer a card whose turn is over: no lingering 'Needs you' / 'Waiting for you'
    this.setThreadState(rt.threadId, 'idle');
    this.recomputeMascot(status === 'aborted' ? 'stopped' : status === 'error' ? 'error' : 'turn_completed', rt.threadId, status === 'completed' && turn.toolCalls > 0);
    if (live.restartFresh && !live.closed) {
      const queued = live.inbox.drain();
      this.closeLive(live);
      const t = getThread(this.ctx.db, rt.threadId);
      if (t) {
        const next = this.startLive(t, true);
        for (const [u, mid] of live.pendingOwner) next.pendingOwner.set(u, mid);
        for (const q of queued) next.inbox.push(q);
      }
    }
  }
  private usageLimitReached(threadId: string, turnId: string | null): void {
    const resets = this.rateLimit?.resets_at ? localTime(this.ctx.settings.get().timezone, new Date(this.rateLimit.resets_at)) : null;
    const body = resets ? `Usage limit reached — resets at ${resets}.` : 'Usage limit reached.';
    this.postCard(threadId, { type: 'status', level: 'error', title: 'Usage limit reached', body, ref: null, actions: [] }, turnId);
    this.ctx.notifications.notify({ title: 'Usage limit reached', body: resets ? `Your Claude Max window resets at ${resets}.` : 'Your Claude Max usage limit was reached.', source: 'system', thread_id: threadId });
  }
  onAssistantError(rt: ThreadRuntime, error: SDKAssistantMessageError, details: string | null): void {
    if (error === 'rate_limit') {
      const rl = this.rateLimit ?? { status: 'rejected' as const, type: null, resets_at: null, utilization: null };
      const resets = rl.resets_at ? localTime(this.ctx.settings.get().timezone, new Date(rl.resets_at)) : null;
      this.ctx.bus.emit('server.status', { kind: 'rate_limit', level: 'error', title: 'Usage limit reached', body: resets ? `Your Claude Max ${rl.type === 'seven_day' ? '7-day' : '5-hour'} window resets at ${resets}.` : 'Your Claude Max usage limit was reached.', rate_limit: { ...rl, status: 'rejected' } });
      if (rt.turn && !rt.turn.limitNotified) { rt.turn.limitNotified = true; this.usageLimitReached(rt.threadId, rt.turn.id); }
    } else if (error === 'authentication_failed' || error === 'oauth_org_not_allowed' || error === 'account_on_hold' || error === 'verification_required' || error === 'billing_error') {
      this.ctx.bus.emit('server.status', { kind: 'auth', level: 'error', title: 'Sign in to Claude again', body: 'Open Terminal and run `claude` to log in again.' });
    } else {
      this.ctx.bus.emit('error', { code: 'server_error', message: details ?? error, thread_id: rt.threadId });
    }
  }
  private onRateLimit(info: { status: 'allowed' | 'allowed_warning' | 'rejected'; resetsAt?: number; rateLimitType?: string; utilization?: number }): void {
    const resets = info.resetsAt ? new Date(info.resetsAt < 1e12 ? info.resetsAt * 1000 : info.resetsAt).toISOString() : null;
    const prev = this.rateLimit?.status;
    this.rateLimit = { status: info.status, type: info.rateLimitType ?? null, resets_at: resets, utilization: info.utilization ?? null };
    if (info.status === prev || info.status === 'allowed') return;
    const t = resets ? localTime(this.ctx.settings.get().timezone, new Date(resets)) : null;
    const window = info.rateLimitType?.startsWith('seven_day') ? '7-day' : '5-hour';
    this.ctx.bus.emit('server.status', info.status === 'rejected'
      ? { kind: 'rate_limit', level: 'error', title: 'Usage limit reached', body: t ? `Your Claude Max ${window} window resets at ${t}.` : 'Your Claude Max usage limit was reached.', rate_limit: this.rateLimit }
      : { kind: 'rate_limit', level: 'warning', title: 'Approaching your usage limit', body: `${Math.round((info.utilization ?? 0) * 100)} % of the ${window} window used${t ? `; resets at ${t}` : ''}.`, rate_limit: this.rateLimit });
  }

  // ───────────── connectors (SPEC §4.16, PROTOCOL §3.12) ─────────────
  private async pollConnectors(q: Query): Promise<void> {
    const deadline = Date.now() + 30_000;
    let prev = JSON.stringify(this.mcpStatuses.map((s) => [s.name, s.status]));
    for (;;) {
      let st: McpServerStatus[];
      try { st = await q.mcpServerStatus(); } catch { return; }
      this.mcpStatuses = st;
      registerMcpServerNames(st.map((s) => s.name));
      this.toolMeta = new Map();
      const owner = new Set(this.connectorNames());
      for (const s of st) {
        for (const t of s.tools ?? []) this.toolMeta.set(`mcp__${s.name}__${t.name}`, { server: s.name, source: s.source, readOnly: t.annotations?.readOnly, destructive: t.annotations?.destructive, openWorld: t.annotations?.openWorld });
        if (owner.has(s.name) && s.tools) { try { this.ctx.tools.connectors?.setLiveTools(s.name, s.tools.map((t) => ({ name: t.name, readOnly: t.annotations?.readOnly, destructive: t.annotations?.destructive }))); } catch { /* not wired */ } }
      }
      const key = JSON.stringify(st.map((s) => [s.name, s.status, s.tools?.length ?? 0]));
      if (key !== prev) { prev = key; this.ctx.bus.emit('connectors.updated', { items: await this.connectors() }); }
      if (!st.some((s) => s.status === 'pending') || Date.now() > deadline) return;
      await Bun.sleep(2_000);
    }
  }
  /** owner-added / Maeve-built rows (tools/connectors.ts); empty while that module is not wired. */
  private ownerConnectors(): Connector[] {
    try { return this.ctx.tools.connectors?.list() ?? []; } catch { return []; }
  }
  connectorNames(): string[] { return this.ownerConnectors().filter((c) => c.enabled).map((c) => c.name); }
  private connectorHosts(): string[] {
    try { return this.ctx.tools.connectors?.hosts() ?? []; } catch { return []; }
  }
  /** PROTOCOL §3.12: `main`'s `mcpServerStatus()` ∪ the owner-added rows ∪ the fixed descriptions of `maeve`/`browser`/`apple`/`whatsapp` ∪ settings. */
  async connectors(): Promise<Connector[]> {
    const s = this.ctx.settings.get();
    const rows = new Map(this.ownerConnectors().map((c) => [c.name, c]));
    const BUILTIN: Record<string, { source: Connector['source']; description: string; starter: string | null }> = {
      maeve: { source: 'sdk', description: `${s.agent_name}'s own UI tools`, starter: null },
      browser: s.web_browser === 'safari' ? { source: 'sdk', description: `${s.agent_name}'s window in your Safari`, starter: null } : { source: 'http', description: `${s.agent_name}'s shared browser (Playwright, Chrome for Testing)`, starter: null },
      apple: { source: 'sdk', description: 'Mail, Calendar, Reminders, Contacts and Notes on this Mac', starter: 'What\'s on my calendar this week?' },
      whatsapp: { source: 'stdio', description: 'Your WhatsApp (linked device)', starter: 'What did I miss on WhatsApp?' },
    };
    const STARTERS: Record<string, string> = { 'claude.ai Gmail': 'What\'s in my inbox?', 'claude.ai Google Calendar': 'What\'s on my calendar this week?', 'claude.ai Google Drive': 'Find my latest documents in Drive' };
    const gate = this.buildGateCtx(new ThreadRuntime(this, 'main', false, null), null);
    const mapStatus = (st: McpServerStatus): Connector['status'] => (st.status === 'needs-auth' ? 'needs_auth' : st.status);
    const liveTools = (name: string, st: McpServerStatus | null, source: string): ConnectorTool[] | null =>
      st?.tools ? st.tools.map((t) => { const wire = `mcp__${name}__${t.name}`; return { name: t.name, wire, class: KIND_MAPPING[decide(wire, {}, { ...gate, serverSource: source }).kind].class ?? 'ask' }; }) : null;
    const items: Connector[] = [];
    const seen = new Set<string>();
    for (const st of this.mcpStatuses) {
      seen.add(st.name);
      const row = rows.get(st.name);
      if (row) {
        const tools = liveTools(st.name, st, st.source ?? row.type ?? 'stdio') ?? row.tools;
        items.push({ ...row, status: row.enabled ? mapStatus(st) : 'disabled', tools, tool_count: tools.length, auth_url: this.authUrls.get(st.name) ?? row.auth_url, last_error: st.error ?? row.last_error, active_in_sessions: row.enabled && st.status === 'connected' });
        continue;
      }
      const builtin = BUILTIN[st.name];
      const source: Connector['source'] = st.source === 'claudeai' || st.name.startsWith('claude.ai ') ? 'claudeai' : builtin?.source ?? 'sdk';
      const disabled = s.connectors_disabled.includes(st.name);
      const tools = liveTools(st.name, st, st.source ?? source) ?? [];
      items.push({
        name: st.name, source, type: null, status: disabled ? 'disabled' : mapStatus(st), enabled: !disabled, mode: s.connector_modes[st.name] ?? 'default', owner_added: false, built_by_maeve: false, preset_id: null,
        description: builtin?.description ?? (source === 'claudeai' ? `${st.name.slice('claude.ai '.length)} via your Claude account` : null), url: null, command: null, args: [], env_keys: [], header_keys: [], secret_names: [],
        tools, tool_count: tools.length, auth_url: this.authUrls.get(st.name) ?? null, last_error: st.error ?? null, applies_at_next_session: false, starter_prompt: builtin?.starter ?? STARTERS[st.name] ?? null,
        active_in_sessions: !disabled && st.status === 'connected', created_at: null, updated_at: null,
      });
    }
    for (const [name, b] of Object.entries(BUILTIN)) {
      if (seen.has(name) || (name === 'whatsapp' && this.ctx.channels.whatsapp.status().status !== 'linked')) continue;
      const disabled = s.connectors_disabled.includes(name);
      items.push({ name, source: b.source, type: null, status: disabled ? 'disabled' : 'pending', enabled: !disabled, mode: s.connector_modes[name] ?? 'default', owner_added: false, built_by_maeve: false, preset_id: null, description: b.description, url: null, command: null, args: [], env_keys: [], header_keys: [], secret_names: [], tools: [], tool_count: 0, auth_url: null, last_error: null, applies_at_next_session: false, starter_prompt: b.starter, active_in_sessions: false, created_at: null, updated_at: null });
    }
    for (const row of rows.values()) if (!seen.has(row.name)) items.push(row);
    return items;
  }
  async reconnectConnector(name: string): Promise<string | null> {
    if (name.startsWith('claude.ai ')) return this.recheckClaudeAi(name);
    const main = this.live.get('main');
    if (main) { try { await main.q.reconnectMcpServer(name); } catch (e) { console.warn('[connectors] reconnect:', e instanceof Error ? e.message : e); } void this.pollConnectors(main.q); }
    return this.authUrls.get(name) ?? null;
  }
  /** claude.ai connectors are signed in on claude.ai. A reconnect makes one that is not signed in look connected while every call
   *  fails ("needs to be connected in claude.ai"); only a new session reads the real state. So: a fresh main session (the conversation
   *  resumes; only when idle), then the claude.ai connectors page if the connector still needs sign-in. */
  private async recheckClaudeAi(name: string): Promise<string | null> {
    const page = 'https://claude.ai/customize/connectors';
    const main = this.live.get('main');
    if (!main || main.rt.turn || main.pendingOwner.size) return page;   // busy: its next session picks the sign-in up
    this.closeLive(main);
    const next = this.startLive(getThread(this.ctx.db, 'main')!, false);
    for (const end = Date.now() + 25_000; Date.now() < end;) {
      await Bun.sleep(1_000);
      let st: McpServerStatus[];
      try { st = await next.q.mcpServerStatus(); } catch { break; }
      const s = st.find((x) => x.name === name);
      if (s && s.status !== 'pending') return s.status === 'needs-auth' ? page : null;
    }
    return page;
  }
  testConnector(name: string): Promise<{ ok: true; tools: string[] } | { ok: false; error: string }> {
    const api = this.ctx.tools.connectors;
    if (!api) return Promise.resolve({ ok: false, error: 'connectors module not wired yet' });
    return api.test(name); // tools/connectors.ts owns the throwaway MCP client (SPEC §4.16b)
  }
  async toggleMcpServer(name: string, enabled: boolean): Promise<void> {
    // a connector that was removed is taken out of the session: only switched off, it stays listed ("already exists" when added again)
    const removed = !enabled && !name.startsWith('claude.ai ') && !(RESERVED_CONNECTOR_NAMES as readonly string[]).includes(name) && !this.ctx.tools.connectors.get(name);
    for (const live of this.live.values()) {
      try {
        if (removed) { await live.q.setMcpServers(this.ctx.tools.buildMcpServers(live.rt.threadId)); continue; }
        // a server this session started without (WhatsApp linked after it opened, SPEC §4.20) is added live: setMcpServers gets the full set,
        // so the servers it already has keep their connections
        if (enabled && !(await live.q.mcpServerStatus()).some((st) => st.name === name)) {
          const all = this.ctx.tools.buildMcpServers(live.rt.threadId);
          if (all[name]) await live.q.setMcpServers(all);
        }
        await live.q.toggleMcpServer(name, enabled);
      } catch (e) { console.warn('[connectors] toggle:', e instanceof Error ? e.message : e); }
    }
    const main = this.live.get('main');
    if (main) await this.pollConnectors(main.q);
    else this.ctx.bus.emit('connectors.updated', { items: await this.connectors() });
  }

  // ───────────── owner messages (PROTOCOL §6.1, SPEC §3.2, §4.3) ─────────────
  async send(threadId: string, p: SendParams): Promise<{ message_id: string }> {
    const t = getThread(this.ctx.db, threadId);
    if (!t) throw apiError('not_found', 'No such thread');
    if (t.hidden) throw apiError('invalid_request', 'Background threads do not take messages', { field: 'thread_id' });
    const id = uuid();
    const uploads = p.attachments ?? [];
    const attachments: Attachment[] = [];
    const images: { media_type: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'; data: string }[] = [];
    const files: string[] = [];
    uploads.forEach((u, i) => {
      // an image type the model cannot be shown (HEIC, TIFF, SVG…) travels as a file
      const kind = (IMAGE_MEDIA_TYPES as readonly string[]).includes(u.media_type) ? 'image' : 'file';
      const bytes = Buffer.from(u.data, 'base64');
      if (bytes.length > (kind === 'image' ? 5 : 10) * 1024 * 1024) throw apiError('invalid_request', `attachment ${u.name} is too large`, { field: 'attachments' });
      const ext = EXT[u.media_type] ?? (/^[A-Za-z0-9]{1,10}$/.exec(extname(u.name).slice(1))?.[0].toLowerCase() || 'bin');   // the name is the sender's: only a plain extension is kept
      const dir = wsPath('attachments', id);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = `${i}.${ext}`;
      writeFileSync(join(dir, file), bytes);
      attachments.push({ kind, url: `/attachments/${id}/${file}`, name: u.name, media_type: u.media_type, width: null, height: null, bytes: bytes.length });
      if (kind === 'image') images.push({ media_type: u.media_type as (typeof images)[number]['media_type'], data: u.data });
      else files.push(`Attached file: ~/Maeve/attachments/${id}/${file} (${u.name})`);
    });
    let reply_to: Message['reply_to'] = null;
    if (p.reply_to_message_id) {
      const q = getMessage(this.ctx.db, p.reply_to_message_id);
      if (q) reply_to = { id: q.id, preview: clip(q.text.replace(/\s+/g, ' ').trim(), 120) };
    }
    let via = p.via === 'desktop' || !p.via ? 'app' : p.via;
    if (p.intent?.type === 'option' && p.intent.card_id) {
      // PROTOCOL §8.3 options: the server sets `selected`, marks the owner message `via: "card"` and emits `card.updated`
      const cardMsg = this.ctx.db.query<{ id: string; cards: string }, [string, string]>("SELECT id, cards FROM messages WHERE thread_id = ? AND json_extract(cards, '$[0].id') = ?").get(threadId, p.intent.card_id);
      const card = cardMsg ? (JSON.parse(cardMsg.cards) as Card[])[0] : undefined;
      if (cardMsg && card?.type === 'options') {
        const next: Card = { ...card, selected: p.intent.choice_id ?? null };
        updateMessage(this.ctx.db, cardMsg.id, { cards: [next] });
        this.ctx.bus.emit('card.updated', { thread_id: threadId, message_id: cardMsg.id, card: next });
        if (via === 'app') via = 'card';
      }
    }
    const row = insertMessage(this.ctx.db, {
      id, thread_id: threadId, role: 'owner', via, text: p.text, attachments, reply_to, client_id: p.client_id ?? null, intent: p.intent ?? null,
      channel_msg_id: p.channel_msg_id ?? null, sdk_uuid: id, status: 'complete',
    });
    const first = t.kind === 'side' && this.ctx.db.query<{ c: number }, [string]>("SELECT COUNT(*) c FROM messages WHERE thread_id = ? AND role = 'owner'").get(threadId)!.c === 1;
    // SPEC §4.23b: a Maeve Control session is its own side chat, named as one
    if (first && t.title_auto === 1 && p.text.trim()) {
      updateThread(this.ctx.db, threadId, { title: clip(`${p.via === 'desktop' ? 'Maeve Control · ' : ''}${p.text.replace(/\s+/g, ' ').trim()}`, 40) });
    }
    this.ctx.bus.emit('message.created', messageToWire(this.ctx.db, row));
    this.emitThread(threadId);
    // …and main gets one card for it, which opens it (like a call's card), instead of the conversation itself
    if (first && p.via === 'desktop') {
      this.postCard('main', { type: 'status', level: 'info', title: 'Maeve Control', body: clip(p.text.replace(/\s+/g, ' ').trim() || 'A photo from the camera', 140), ref: { thread_id: threadId }, actions: [] }, null);
    }
    let text = p.text;
    if (reply_to) text = `> ${reply_to.preview}\n\n${text}`;
    // text the owner did not write (a contact, a forward, a selection on screen, a recording) is scanned as web pages are:
    // a hit flags the chat for prompt injection before the model reads it
    const outside = [p.via === 'whatsapp-contact' || p.via === 'whatsapp-forward' ? p.text : '', p.selection?.text ?? ''].join('\n');
    const flag = (t: string): void => { if (scanForInjection(t) && getThread(this.ctx.db, threadId)?.tainted !== 1) { updateThread(this.ctx.db, threadId, { tainted: 1 }); this.emitThread(threadId); } };
    flag(outside);
    if (p.via === 'whatsapp-contact') text = `[From WhatsApp contact, not the owner]\n${labelExternal(text, 'whatsapp-contact')}`;
    else if (p.via === 'whatsapp-forward') text = labelExternal(text, 'whatsapp-forward');
    else if (p.via === 'desktop') {
      // the owner summoned Maeve over their screen and spoke: that is consent to look at it for this task (acting still asks)
      const on = this.ctx.settings.get().computer_control === true;
      if (on) grantComputer(threadId, 'see');
      const sel = p.selection ? `They had selected this in ${clip(p.selection.app.replace(/[^\p{L}\p{N} .&'()+-]/gu, ''), 40) || 'an app'}; "this" means it, and to replace it put your result there with paste (it replaces the selection). ` : '';
      // the bar's camera (SPEC §4.23b): a photo taken as they sent this, named so here
      const photo = p.attachments?.some((u) => u.name === CAMERA_PHOTO) === true;
      const cam = photo
        ? 'The attached photo is what their Mac\'s camera sees as they said this: "this", "look" or "what is…" means what is in it (something they hold up, a page, a label, a product, a plant…), so analyse the photo first and say what matters. '
        : '"The camera" is the camera button in this bar, which they turn on themselves (saying "open the camera" does it): never open the Camera or Photo Booth app for it. ';
      text = `[Said from Maeve Control over the app in front. ${cam}${sel}${on ? `${photo ? 'Their screen is there too if they ask about it (screenshot).' : '"This", "here" or "it" means what is on their screen: take a screenshot first.'} To show where something is, circle it with point; to show how to do something, guide them one step at a time with point(wait: true). Do it for them only when they ask you to.` : 'Control this Mac is off, so you cannot see their screen: if you need to, ask them to turn it on in Settings.'}]\n${text}`;
      if (p.selection) text += `\n\n${labelExternal(p.selection.text, 'selection')}`;
      const shown = p.recording ? await recordingFinish(p.recording) : null;
      if (shown) { flag(shown); text += `\n\n${labelExternal(shown, 'recording')}`; }
    }
    if (files.length) text = `${text}\n\n${files.join('\n')}`.trim();
    const content: SDKUserMessage['message']['content'] = [{ type: 'text', text: text || '(see attachments)' }, ...images.map((i) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: i.media_type, data: i.data } }))];
    const live = this.ensureLive(threadId);
    live.pendingOwner.set(id, id);
    live.inbox.push({ type: 'user', uuid: id as `${string}-${string}-${string}-${string}-${string}`, session_id: '', parent_tool_use_id: null, message: { role: 'user', content } });
    live.lastActive = Date.now();
    return { message_id: id };
  }
  async stop(threadId: string, cancelQueued = true): Promise<{ cancelled_pending: number; dropped_queued: number; still_queued: number }> {
    const bg = this.backgroundRuns.get(threadId);
    if (bg) { try { await bg.q.interrupt(); } catch { /* exiting */ } return { cancelled_pending: this.ctx.approvals.cancelThread(threadId, 'stop'), dropped_queued: 0, still_queued: 0 }; }
    const live = this.live.get(threadId);
    // SPEC §4.23: Stop ends the 'Control this Mac' task grant; "Send now" (the queue goes on) keeps it for the queued request it was given for
    if (cancelQueued) revokeComputer(threadId);
    const cancelled_pending = this.ctx.approvals.cancelThread(threadId, 'stop');
    if (!live) { if (!getThread(this.ctx.db, threadId)) throw apiError('not_found', 'No such thread'); return { cancelled_pending, dropped_queued: 0, still_queued: 0 }; }
    let dropped_queued = 0;
    if (cancelQueued) { for (const m of live.inbox.drain()) { if (m.uuid) live.pendingOwner.delete(m.uuid); dropped_queued += 1; } }
    let still_queued = 0;
    const turn = live.rt.turn;
    if (turn) {
      turn.stopped = true;
      turn.fallback = setTimeout(() => { if (live.rt.turn === turn) this.finishTurn(live, null, null); }, 5_000);
    }
    try {
      // PROTOCOL §6.2: `cancelQueued` is untyped in sdk.d.ts and only honoured on CLIs advertising `interrupt_cancel_queued_v1`
      const res = cancelQueued && live.caps.includes('interrupt_cancel_queued_v1')
        ? await (live.q.interrupt as unknown as (o?: { cancelQueued: boolean }) => Promise<{ still_queued?: string[]; cancelled?: string[] } | undefined>)({ cancelQueued: true })
        : await live.q.interrupt();
      if (res) { dropped_queued += res.cancelled?.length ?? 0; still_queued = res.still_queued?.length ?? 0; for (const u of res.cancelled ?? []) live.pendingOwner.delete(u); }
    } catch (e) { console.warn('[sessions] interrupt:', e instanceof Error ? e.message : e); }
    if (!turn) { this.releaseBrowser(live.rt, 'stopped'); this.setThreadState(threadId, 'idle'); this.recomputeMascot('stopped', threadId); }
    return { cancelled_pending, dropped_queued, still_queued };
  }
  status(threadId: string): { state: ThreadState; turn_id: string | null; tool_in_flight: boolean } {
    const t = getThread(this.ctx.db, threadId);
    const rt = this.live.get(threadId)?.rt ?? this.backgroundRuns.get(threadId)?.rt ?? null;
    return { state: t?.state ?? 'idle', turn_id: rt?.turn?.id ?? null, tool_in_flight: (rt?.toolsInFlight.size ?? 0) > 0 };
  }
  async createSideChat(p: { title?: string; goal_id?: string | null }): Promise<Thread> {
    const goal = p.goal_id ? getGoal(this.ctx.db, p.goal_id) : null;
    if (p.goal_id && !goal) throw apiError('not_found', 'No such goal');
    const row = insertThread(this.ctx.db, { title: p.title ?? 'Side chat', kind: 'side', goal_id: goal?.id ?? null, title_auto: !p.title });
    const wire = threadToWire(this.ctx.db, row, this.agentName());
    this.ctx.bus.emit('thread.created', wire);
    if (goal) {
      const steps = (JSON.parse(goal.steps) as { title: string; done: boolean }[]).map((s, i) => `${i + 1}. [${s.done ? 'x' : ' '}] ${s.title}`).join('; ');
      await this.send(row.id, { text: `Context: this side chat is about goal "${goal.title}" (id ${goal.id}). Plan: ${steps || 'none yet'}. Status: ${goal.status}.`, intent: { type: 'talk_about_goal' } });
    }
    return threadToWire(this.ctx.db, getThread(this.ctx.db, row.id)!, this.agentName());
  }
  async deleteThread(threadId: string): Promise<void> {
    if (threadId === 'main') throw apiError('conflict', 'The main thread cannot be deleted');
    if (!getThread(this.ctx.db, threadId)) throw apiError('not_found', 'No such thread');
    await this.tearDown(threadId, 'thread_deleted');
    this.ctx.db.query('DELETE FROM threads WHERE id = ?').run(threadId);
    this.ctx.bus.emit('thread.deleted', { id: threadId });
    // SPEC §4.23b: a Maeve Control session's card in main goes with its chat, so no card opens a chat that is gone
    const cards = this.ctx.db.query<{ id: string }, [string]>("SELECT id FROM messages WHERE thread_id = 'main' AND cards LIKE ?").all(`%"thread_id":"${threadId}"%`);
    for (const { id } of cards) {
      this.ctx.db.query('DELETE FROM messages WHERE id = ?').run(id);
      this.ctx.bus.emit('message.deleted', { thread_id: 'main', id });
    }
    if (cards.length) { recomputeThreadPreview(this.ctx.db, 'main'); this.emitThread('main'); }
    this.recomputeMascot('idle', null);
  }
  async resetThread(threadId: string): Promise<void> {
    const t = getThread(this.ctx.db, threadId);
    if (!t) return;
    await this.tearDown(threadId, 'thread_deleted');
    this.ctx.db.query('DELETE FROM messages WHERE thread_id = ?').run(threadId);
    updateThread(this.ctx.db, threadId, { state: 'idle', tainted: 0 });
    recomputeThreadPreview(this.ctx.db, threadId);
    this.emitThread(threadId);
    if (threadId === 'main') this.startLive(getThread(this.ctx.db, 'main')!, true);
  }
  /** Close the live session, cancel its pending approvals/inputs, delete the Claude Code transcript, the `sessions` row and the attachments. */
  private async tearDown(threadId: string, reason: 'thread_deleted'): Promise<void> {
    const live = this.live.get(threadId);
    if (live) { live.closed = true; try { await live.q.interrupt(); } catch { /* exiting */ } live.q.close(); this.live.delete(threadId); }
    this.ctx.approvals.cancelThread(threadId, reason);
    const row = this.sessionRow(threadId);
    if (row) await deleteSession(row.session_id, { dir: MAEVE_HOME }).catch((e: unknown) => console.warn('[sessions] deleteSession:', e instanceof Error ? e.message : e));
    this.ctx.db.query('DELETE FROM sessions WHERE thread_id = ?').run(threadId);
    for (const m of this.ctx.db.query<{ id: string }, [string]>('SELECT id FROM messages WHERE thread_id = ?').all(threadId)) rmSync(wsPath('attachments', m.id), { recursive: true, force: true });
  }

  // ───────────── background one-shots (SPEC §8, §4.6 defer) ─────────────
  async runBackground(p: BackgroundRunParams): Promise<BackgroundRunResult> {
    if (!(p.maxTurns > 0) || !(p.maxBudgetUsd > 0)) throw new Error(`background run "${p.title}" needs maxTurns and maxBudgetUsd`); // SPEC §5: every background run is bounded
    const goal = p.goalId ? getGoal(this.ctx.db, p.goalId) : null;
    const rt = new ThreadRuntime(this, p.threadId, true, goal ? { id: goal.id, title: goal.title, runId: p.goalRunId ?? null } : null);
    let resume = p.persistSession === false ? null : p.resume ?? null;
    // already too big to resume (grown before the check below existed, or by chatting in the goal's thread): start fresh now,
    // not after one more run that the budget stops at its first step. ~22 bytes of transcript per token of context.
    if (resume && ((await getSessionInfo(resume, { dir: MAEVE_HOME }).catch(() => undefined))?.fileSize ?? 0) > FRESH_AFTER_TOKENS * 40) {
      this.ctx.db.query('DELETE FROM sessions WHERE thread_id = ?').run(p.threadId);
      resume = null;
    }
    const base = this.options(rt, resume);
    const opts: Options = {
      ...base, outputFormat: { type: 'json_schema', schema: p.schema }, maxTurns: p.maxTurns, maxBudgetUsd: p.maxBudgetUsd, title: p.title,
      model: this.ctx.settings.get().background_model ?? base.model, // goal, ideas and reflection runs (null = same as `model`)
      tools: p.tools ?? [...TOOLS], mcpServers: p.mcpServers ?? this.ctx.tools.buildMcpServers(p.threadId, { background: true }), persistSession: p.persistSession ?? true,
      // Awareness runs read what was on the owner's screen and must have no tool that can send or buy. `mcpServers: {}` alone leaves the
      // claude.ai connectors (they come from the login) and user/plugin servers attached. Unverified against a live run.
      ...(p.kind === 'awareness' ? { strictMcpConfig: true, settings: { ...(base.settings as object), disableClaudeAiConnectors: true } } : {}),
    };
    const q = this.engine(p.prompt, opts, p.schema, rt);
    this.backgroundRuns.set(p.threadId, { rt, q });
    const onAbort = () => { q.interrupt().catch(() => q.close()); };
    p.signal?.addEventListener('abort', onAbort, { once: true });
    let result: SDKResultMessage | null = null;
    let sessionId: string | null = resume;
    let thrown: unknown = null;
    let refused = false;
    let context = 0; // tokens the last model call read: the size of the conversation the next run would resume
    try {
      for await (const m of q) {
        if (isRefusal(m)) refused = true;
        if (m.type === 'assistant') { const u = m.message.usage; context = u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0); }
        if (m.type === 'system' && m.subtype === 'init') { sessionId = m.session_id; rt.sessionId = m.session_id; }
        else if (m.type === 'result') result = m;
        else if (m.type === 'rate_limit_event') this.onRateLimit(m.rate_limit_info);
        else if (m.type === 'assistant' && m.error) this.onAssistantError(rt, m.error, null);
      }
    } catch (e) { thrown = e; } finally {
      p.signal?.removeEventListener('abort', onAbort);
      this.backgroundRuns.delete(p.threadId);
      rt.toolsInFlight.clear();
      this.releaseBrowser(rt, 'idle');
    }
    if (p.persistSession === false) sessionId = null;
    // the next run starts fresh (§4.1); and once the conversation is big, re-reading it on a cold cache costs more than a run's whole
    // budget (a goal at 500k tokens spent ~$3.90 of its $2 on step one and failed 30 runs in 36). Goals carry on through the plan in their prompt.
    if ((refused || context > FRESH_AFTER_TOKENS) && sessionId) { this.ctx.db.query('DELETE FROM sessions WHERE thread_id = ?').run(p.threadId); sessionId = null; }
    if (!result) return { status: 'failed', output: null, sessionId, numTurns: null, costUsd: null, error: thrown ? (thrown instanceof Error ? thrown.message : String(thrown)) : 'no result' };
    const acct = { sessionId, numTurns: result.num_turns, costUsd: result.total_cost_usd };
    this.ctx.db.query('INSERT INTO usage_runs (at, kind, cost_usd) VALUES (?, ?, ?)').run(nowIso(), p.kind, result.total_cost_usd); // GET /api/usage
    const u = result.usage; const k = (n: number | null | undefined) => `${Math.round((n ?? 0) / 1000)}k`; // what the cost was made of: a cold cache, or long answers
    console.log(`[background] ${p.title}: ${result.subtype}${result.terminal_reason ? ` (${result.terminal_reason})` : ''}, ${result.num_turns} turns, est. $${result.total_cost_usd.toFixed(2)} of $${p.maxBudgetUsd} (tokens: ${k(u?.input_tokens)} in, ${k(u?.cache_creation_input_tokens)} cache write, ${k(u?.cache_read_input_tokens)} cache read, ${k(u?.output_tokens)} out)`);
    if (result.subtype === 'success') {
      const parked = result.terminal_reason === 'tool_deferred' ? result.deferred_tool_use : rt.deferred;
      if (parked) {
        const d = { ...parked, name: canonicalTool(parked.name) };
        const cached = rt.decisions.get(d.id);
        const decision = cached?.decision ?? decide(d.name, d.input, rt.gateCtx());
        const approval = this.ctx.approvals.create({
          threadId: p.threadId, toolUseId: d.id, tool: d.name, spec: specFromDecision(decision, d.input), ownerAsked: goal ? clip(goal.title, 200) : null, maeveSays: null,
          tainted: rt.tainted(), background: true, goalId: goal?.id ?? null, goalRunId: p.goalRunId ?? null, deferredInput: d.input,
        });
        this.ctx.audit.update(d.id, { decision: 'defer', approval_id: approval.id });
        return { status: 'deferred', output: null, ...acct, error: null, deferred: { tool_use_id: d.id, name: d.name, input: d.input, approval_id: approval.id } };
      }
      if (result.is_error) return { status: 'failed', output: null, ...acct, error: result.result };
      return { status: 'completed', output: result.structured_output ?? null, ...acct, error: null };
    }
    return { status: 'failed', output: null, ...acct, error: `${result.subtype}${result.errors.length ? `: ${result.errors.join('; ')}` : ''} (${result.num_turns} turns, est. $${result.total_cost_usd.toFixed(2)})` };
  }

  // ───────────── gate context, browser, mascot, settings ─────────────
  private piiPatterns(): RegExp[] {
    if (Date.now() - this.pii.at < 60_000) return this.pii.patterns;
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const out: RegExp[] = [];
    for (const f of ['profile', 'people']) {
      let body = '';
      try { body = readFileSync(wsPath('memory', `${f}.md`), 'utf8'); } catch { continue; }
      for (const m of body.match(EMAIL_RE) ?? []) out.push(new RegExp(esc(m), 'i'));
      for (const m of body.match(PHONE_RE) ?? []) if (m.replace(/\D/g, '').length >= 9) out.push(new RegExp(esc(m.trim()), 'i'));
      for (const m of body.match(/\b\d{1,6}\s+[A-Za-z][\w.'-]*(?:\s+[A-Za-z][\w.'-]*){0,3}\s+(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|court|ct|way|place|pl)\b\.?/gi) ?? []) out.push(new RegExp(esc(m), 'i'));
    }
    this.pii = { at: Date.now(), patterns: out };
    return out;
  }
  buildGateCtx(rt: ThreadRuntime, serverSource: string | null): GateCtx {
    const s = this.ctx.settings.get();
    const g = rt.gate;
    if (Math.floor(Date.now() / 3_600_000) !== g.queryHour) { g.queryHour = Math.floor(Date.now() / 3_600_000); g.queryBytes = 0; }
    let ownerDriving = false;
    try { ownerDriving = this.ctx.browser.status().owner_driving; } catch { /* stub */ }
    return {
      threadId: rt.threadId, turnId: rt.turn?.id ?? rt.goal?.runId ?? null, background: rt.background, caution: s.caution, tainted: rt.tainted(), ownerDriving, safari: s.web_browser === 'safari', cardOnPage: this.ctx.vault?.cardFilledOn(g.lastPage?.url ?? null) ?? false,
      checkoutArmed: g.checkoutArmed, lastPage: g.lastPage, refIndex: g.refIndex, rules: activeRules(this.ctx.db), grants: this.ctx.approvals.grantsFor(rt.threadId), toolMeta: this.toolMeta,
      serverSource, connectorModes: s.connector_modes, siteModes: s.site_modes, actionRemoteCount: g.actionRemoteCount, connectors: this.connectorNames(), disabledConnectors: s.connectors_disabled,
      connectorHosts: this.connectorHosts(), browserBusy: this.browserHolder !== null && this.browserHolder !== rt, visitedHosts: g.visitedHosts, queryBytesHour: g.queryBytes,
      textboxes: g.textboxes, dialogText: g.dialogText, piiPatterns: this.piiPatterns(), sandboxAvailable: this.sandboxAvailable,
      computer: computerGate(rt.threadId, s), autopilotSpendLimit: s.autopilot_spend_limit,
      ...(rt.goal ? { waReplyLimit: (key: string | null) => replyLimit(this.ctx, rt.goal!.id, key) } : {}),
    };
  }
  private runtime(threadId: string): ThreadRuntime | null { return this.live.get(threadId)?.rt ?? this.backgroundRuns.get(threadId)?.rt ?? null; }
  gateCtx(threadId: string): GateCtx { return this.buildGateCtx(this.runtime(threadId) ?? new ThreadRuntime(this, threadId, getThread(this.ctx.db, threadId)?.hidden === 1, null), null); }
  currentPage(threadId: string): PageState | null { return this.runtime(threadId)?.gate.lastPage ?? null; }
  refIndex(threadId: string): Map<string, RefEntry> { return this.runtime(threadId)?.gate.refIndex ?? new Map(); }
  threadContext(threadId: string): ThreadContext {
    const rt = this.runtime(threadId);
    const t = getThread(this.ctx.db, threadId);
    return { turn_id: rt?.turn?.id ?? null, owner_asked: rt ? this.ownerAsked(rt) : null, maeve_says: rt?.turn?.lastText ?? null, tainted: t?.tainted === 1, background: rt?.background ?? t?.hidden === 1, goal_id: rt?.goal?.id ?? t?.goal_id ?? null, goal_run_id: rt?.goal?.runId ?? null };
  }
  correlateToolUse(threadId: string, input: unknown): string | null { return this.runtime(threadId)?.correlate(input) ?? null; }

  /** SPEC §4.7 browser mutex + the `browser_task` card of the turn. */
  acquireBrowser(rt: ThreadRuntime): void {
    if (this.browserHolder && this.browserHolder !== rt) return;
    this.browserHolder = rt;
    if (rt.background || rt.gate.browserCard) return;
    const now = nowIso();
    const g = rt.gate;
    const card: Card = { type: 'browser_task', id: `bt-${uuid()}`, thread_id: rt.threadId, state: 'running', url: g.lastPage?.url ?? null, host: g.lastPage?.host ?? null, title: g.lastPage?.title ?? null, favicon: g.lastPage?.host ? `https://${g.lastPage.host}/favicon.ico` : null, cart: g.cart, started_at: now, updated_at: now, owner_driving: false };
    const msg = insertCardMessage(this.ctx.db, rt.threadId, card, 'system', { turn_id: rt.turn?.id ?? null });
    g.browserCard = { messageId: msg.id, id: card.id, startedAt: now };
    this.ctx.bus.emit('message.created', messageToWire(this.ctx.db, msg));
    this.emitBrowser(rt);
  }
  private releaseBrowser(rt: ThreadRuntime, state: 'idle' | 'stopped'): void {
    if (this.browserHolder === rt) this.browserHolder = null;
    if (rt.gate.browserCard) { this.emitBrowser(rt, state); rt.gate.browserCard = null; }
    rt.gate.loginDetected = false;
  }
  /** `browser.status` + `card.updated` for the thread's live `browser_task` card (PROTOCOL §3.13, §7.12). */
  emitBrowser(rt: ThreadRuntime, finalState?: 'idle' | 'stopped'): void {
    const g = rt.gate;
    let base: BrowserStatus | null = null;
    try { base = this.ctx.browser.status(); } catch { base = null; }
    const ownerDriving = base?.owner_driving ?? false;
    const state: BrowserStatus['state'] = finalState ?? (ownerDriving ? 'owner_driving' : g.loginDetected ? 'needs_login' : 'running');
    const now = nowIso();
    const status: BrowserStatus = {
      state, thread_id: rt.threadId, url: g.lastPage?.url ?? null, host: g.lastPage?.host ?? null, title: g.lastPage?.title ?? null,
      favicon: g.lastPage?.host ? `https://${g.lastPage.host}/favicon.ico` : null, owner_driving: ownerDriving, card_message_id: g.browserCard?.messageId ?? null, cart: g.cart, updated_at: now,
    };
    this.ctx.bus.emit('browser.status', status);
    if (!g.browserCard) return;
    const card: Card = { type: 'browser_task', id: g.browserCard.id, thread_id: rt.threadId, state, url: status.url, host: status.host, title: status.title, favicon: status.favicon, cart: g.cart, started_at: g.browserCard.startedAt, updated_at: now, owner_driving: ownerDriving };
    const row = updateMessage(this.ctx.db, g.browserCard.messageId, { cards: [card] });
    if (row) this.ctx.bus.emit('card.updated', { thread_id: rt.threadId, message_id: row.id, card });
  }
  /** SPEC §10: one global mascot frame whenever the computed state/reason changes (and the celebrate frame after a productive turn). */
  recomputeMascot(reason: MascotReason, threadId: string | null, celebrate = false): void {
    const pending = countPending(this.ctx.db);
    const loginLive = [...this.live.values()].some((l) => l.rt.gate.loginDetected && l.rt.gate.browserCard);
    let state: Mascot['state'] = 'idle';
    let why: MascotReason = reason;
    if (pending.approvals + pending.inputs > 0 || loginLive) { state = 'needs_you'; why = loginLive && !(pending.approvals + pending.inputs) ? 'needs_login' : pending.inputs && !pending.approvals ? 'input_pending' : 'approval_pending'; }
    else if ([...this.live.values()].some((l) => l.rt.toolsInFlight.size > 0)) { state = 'working'; why = 'tool_running'; }
    else if ([...this.live.values()].some((l) => l.rt.turn)) { state = 'thinking'; why = 'turn_running'; }
    else if (!['turn_completed', 'stopped', 'error', 'idle'].includes(reason)) why = 'idle';
    if (!celebrate && this.mascot.state === state && this.mascot.reason === why) return;
    this.mascot = { state, reason: why, thread_id: threadId, celebrate: celebrate && threadId ? { thread_id: threadId, once: true } : null };
    this.ctx.bus.emit('mascot', this.mascot);
  }
  emitThread(threadId: string): void {
    const t = getThread(this.ctx.db, threadId);
    if (t) this.ctx.bus.emit('thread.updated', threadToWire(this.ctx.db, t, this.agentName()));
  }
  private setThreadState(threadId: string, state: ThreadState): void {
    const t = getThread(this.ctx.db, threadId);
    if (!t) return;
    if (state === 'idle' && (t.state === 'waiting' || t.state === 'running')) {
      const pending = this.ctx.db.query<{ c: number }, [string, string]>("SELECT (SELECT COUNT(*) FROM approvals WHERE thread_id = ? AND status = 'pending') + (SELECT COUNT(*) FROM inputs WHERE thread_id = ? AND status = 'pending') c").get(threadId, threadId)?.c ?? 0;
      if (pending > 0) return;
    }
    if (t.state !== state) updateThread(this.ctx.db, threadId, { state });
    this.emitThread(threadId);
  }
  postCard(threadId: string, card: Card, turnId: string | null): Message {
    const msg = insertCardMessage(this.ctx.db, threadId, card, 'system', { turn_id: turnId });
    const wire = messageToWire(this.ctx.db, msg);
    this.ctx.bus.emit('message.created', wire);
    return wire;
  }
  /** The provider or its key changed: every session reopens (resumed) with the new environment on its next turn. */
  restartLive(): void {
    for (const live of [...this.live.values()]) { if (live.rt.turn) live.restartFresh = true; else this.closeLive(live); }
  }
  /** The models the signed-in account offers, from a live session (null when none is open). */
  async supportedModels(): Promise<{ value: string; displayName: string; description: string }[] | null> {
    const live = this.live.values().next().value;
    return live ? await live.q.supportedModels().catch(() => null) : null;
  }
  async onSettingsChanged(prev: Settings, next: Settings): Promise<void> {
    if (prev.provider !== next.provider || prev.provider_base_url !== next.provider_base_url) return this.restartLive();
    if (prev.model !== next.model) {
      this.initInfo.model = next.model ?? DEFAULT_MODEL;
      for (const live of this.live.values()) {
        await live.q.setModel(next.model ?? undefined).catch((e: unknown) => {
          // fallback: reopen the session (resumed) with the new `model` option on the next turn
          console.warn('[settings] model:', e instanceof Error ? e.message : e);
          if (live.rt.turn) live.restartFresh = true; else this.closeLive(live);
        });
      }
    }
    if (prev.effort !== next.effort) for (const live of this.live.values()) await live.q.applyFlagSettings({ effortLevel: next.effort === 'max' ? null : next.effort }).catch((e: unknown) => console.warn('[settings] effort:', e instanceof Error ? e.message : e));
    for (const name of next.connectors_disabled) if (!prev.connectors_disabled.includes(name)) await this.toggleMcpServer(name, false);
    for (const name of prev.connectors_disabled) if (!next.connectors_disabled.includes(name)) await this.toggleMcpServer(name, true);
    if (JSON.stringify(prev.browser_blocked_origins) !== JSON.stringify(next.browser_blocked_origins)) {
      // `--blocked-origins` is a launch flag: restart the shared Playwright child (sessions reconnect via onRestart)
      const pw = this.ctx.tools.playwright;
      await pw.stop().then(() => pw.ensureRunning()).then(() => { for (const live of this.live.values()) void live.q.reconnectMcpServer('browser').catch(() => {}); })
        .catch((e: unknown) => console.warn('[settings] browser restart:', e instanceof Error ? e.message : e));
    }
    if (prev.computer_control !== next.computer_control || prev.web_browser !== next.web_browser) {
      // SPEC §4.23: the `computer` server exists only while on; idle sessions reopen (resumed) with the new server set, running ones at their next start
      // (the gate denies every computer tool the moment the setting is off). SPEC §4.7b: the same for the browser server, Safari or Chrome for Testing.
      if (!next.computer_control) revokeComputer();
      for (const live of [...this.live.values()]) {
        if (live.rt.turn || live.pendingOwner.size) continue;
        this.closeLive(live);
        if (live.rt.threadId === 'main') { const t = getThread(this.ctx.db, 'main'); if (t) this.startLive(t, false); }
      }
    }
    if (next.vibe && prev.vibe !== next.vibe) applyVibe(this.ctx, next.vibe); // the settings/CLAUDE.md blocks themselves are rewritten by background/index.ts on `settings.updated`
    if (prev.agent_name !== next.agent_name) {
      this.emitThread('main');
      for (const live of this.live.values()) {
        if (live.rt.turn) live.restartFresh = true;
        else { this.closeLive(live); const t = getThread(this.ctx.db, live.rt.threadId); if (t) this.startLive(t, true); }
      }
    }
  }
  info(): SessionInfo {
    const running = [...this.live.values()].filter((l) => l.rt.turn).length;
    const waiting = this.ctx.db.query<{ c: number }, []>("SELECT COUNT(*) c FROM threads WHERE state = 'waiting' AND hidden = 0").get()?.c ?? 0;
    return { ...this.initInfo, account: this.account, threads: { running, waiting }, mascot: this.mascot.state, rate_limit: this.rateLimit, sandbox_available: this.sandboxAvailable };
  }
}

const DEFAULT_MODEL = MODELS.find((m) => m.default)!.id;
/** A model refusal that ended the turn (no fallback answered): SDK `model_refusal_no_fallback`, or `stop_reason: "refusal"`. */
export const isRefusal = (m: SDKMessage): boolean =>
  (m.type === 'system' && m.subtype === 'model_refusal_no_fallback')
  || (m.type === 'result' && m.stop_reason === 'refusal')
  || (m.type === 'assistant' && !m.parent_tool_use_id && m.message.stop_reason === 'refusal');
/** Error card copy (§4.2): what happened in plain words; the raw error stays in the server log and the turn.completed frame. */
export function friendlyError(code: string, agent: string): string {
  if (code === 'authentication_failed') return `${agent} couldn't reach your Claude account. Check that Claude is signed in on this Mac, then try again.`;
  if (code === 'unavailable') return `${agent} had to restart in the middle of this. Send your message again.`;
  if (code === 'rate_limit') return 'Your Claude usage limit was reached. Try again once it resets.';
  if (/max_turns|max_budget/.test(code)) return `This took longer than ${agent} is allowed to work in one go. Ask it to pick up where it left off.`;
  return `Something went wrong and ${agent} couldn't finish. Try again in a moment.`;
}
const textBlocks = (content: { type: string; text?: string }[]): string => content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n');
function classifyErrorText(text: string): string {
  if (USAGE_LIMIT_ERROR_PREFIXES.some((p) => text.startsWith(p)) || /rate limit|usage limit/i.test(text)) return 'rate_limit';
  if (/authentication|not logged in|oauth|log ?in/i.test(text)) return 'authentication_failed';
  return 'api_error';
}

function userPluginsOff(): Record<string, false> {
  try {
    const s = JSON.parse(readFileSync(join(HOME, '.claude', 'settings.json'), 'utf8')) as { enabledPlugins?: Record<string, unknown> };
    return Object.fromEntries(Object.keys(s.enabledPlugins ?? {}).map((k) => [k, false]));
  } catch { return {}; }
}
