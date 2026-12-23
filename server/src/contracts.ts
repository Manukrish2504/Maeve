// contracts.ts — zod schemas for EVERY wire object of docs/PROTOCOL.md (revision 2) plus the SPEC §5 tool inputs
// and the SPEC §8 structured-output schemas. PROTOCOL §8.1 enumerations and §8.3 cards are the source of truth for names.
// Nothing else may define a wire name; `protocol.ts` re-exports the types and constants.
import { z } from 'zod';

// ───────────────────────────── §1 conventions: scalars ─────────────────────────────
/** ISO-8601 UTC with milliseconds (`2026-10-25T18:04:09.123Z`). */
export const Timestamp = z.iso.datetime();
/** Decimal string, never a float (`"97.41"`). */
export const Money = z.string().regex(/^-?\d+(\.\d+)?$/);
export const Id = z.string().min(1);
export const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const nstr = z.string().nullable();
const int = z.number().int();
const bool = z.boolean();
export const ARTIFACT_ID = /^[a-z0-9][a-z0-9-]{1,62}$/;
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,40}$/;
export const CONNECTOR_NAME = /^[a-z0-9-]{2,32}$/;

// ───────────────────────────── §8.1 enumerations (single source of truth) ─────────────────────────────
export const THREAD_KINDS = ['main', 'side', 'goal', 'ideas', 'reflection', 'followup'] as const;
export const THREAD_STATES = ['idle', 'running', 'waiting'] as const;
export const MESSAGE_ROLES = ['owner', 'maeve', 'system'] as const;
export const MESSAGE_VIAS = ['app', 'whatsapp', 'whatsapp-contact', 'whatsapp-forward', 'idea', 'card', 'followup', 'undo'] as const;
export const MESSAGE_STATUSES = ['streaming', 'complete', 'aborted', 'error'] as const;
export const REACTIONS = ['up', 'down'] as const;
export const CARD_TYPES = ['approval', 'checkout', 'products', 'artifact', 'browser_task', 'goal_update', 'notification', 'status', 'options', 'idea_reply', 'needs_input'] as const;
export const PRODUCTS_KINDS = ['products', 'flights', 'hotels', 'places'] as const;
export const APPROVAL_KINDS = ['money', 'send', 'action', 'delete', 'browser_input', 'action_remote', 'bash', 'network_bash', 'first_run', 'local_write', 'self_edit', 'computer'] as const;
export const APPROVAL_STATUSES = ['pending', 'allowed', 'denied', 'expired', 'cancelled'] as const;
export const CANCEL_REASONS = ['stop', 'thread_deleted', 'server_restart'] as const;
export const DECISION_KINDS = ['allow_once', 'allow_scope', 'deny'] as const;
/** decision/offer scope (`once` is decision-only); rules use RULE_SCOPES. */
export const SCOPES = ['once', 'task', 'hour', 'always'] as const;
export const RULE_SCOPES = ['task', 'hour', 'always'] as const;
export const AUDIT_DECISIONS = ['allow', 'ask', 'deny', 'defer'] as const;
export const AUDIT_DECISION_SOURCES = ['gate_read', 'gate_allow', 'gate_rule', 'gate_grant', 'owner_once', 'owner_scope', 'owner_deny', 'hard_deny', 'expired', 'cancelled', 'rule_deny', 'server'] as const;
export const INPUT_STATUSES = ['pending', 'done', 'cancelled'] as const;
export const INPUT_CANCEL_REASONS = ['stop', 'thread_deleted', 'server_restart', 'owner'] as const;
export const GOAL_KINDS = ['goal', 'followup'] as const;
export const GOAL_STATUSES = ['active', 'paused', 'needs_you', 'done', 'archived'] as const;
export const GOAL_RUN_STATUSES = ['running', 'completed', 'failed', 'deferred', 'skipped'] as const;
export const GOAL_RUN_TRIGGERS = ['schedule', 'manual', 'resume', 'message'] as const;
export const IDEA_STATUSES = ['new', 'done', 'dismissed', 'expired'] as const;
export const IDEA_CATEGORIES = ['getting_started', 'money', 'health', 'home', 'work', 'people', 'travel', 'admin', 'learning', 'fun'] as const;
export const IDEA_URGENCIES = ['now', 'soon', 'whenever'] as const;
export const IDEAS_BATCH_STATUSES = ['running', 'completed', 'failed', 'skipped'] as const;
export const IDEAS_BATCH_TRIGGERS = ['manual', 'schedule', 'onboarding', 'import'] as const;
export const DISMISS_REASONS = ['not_useful', 'already_done', 'later'] as const;
export const ARTIFACT_KINDS = ['html', 'md', 'pdf', 'file'] as const;
export const BROWSER_STATES = ['idle', 'running', 'needs_login', 'owner_driving', 'stopped'] as const;
export const MASCOT_STATES = ['idle', 'thinking', 'working', 'needs_you'] as const;
export const MASCOT_REASONS = ['idle', 'turn_running', 'tool_running', 'approval_pending', 'input_pending', 'needs_login', 'turn_completed', 'stopped', 'error'] as const;
export const CAUTIONS = ['relaxed', 'standard', 'cautious', 'autopilot'] as const;
export const PROACTIVITIES = ['off', 'low', 'normal', 'high'] as const;
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
/** SPEC §11 `model` / `background_model`: the Claude models the owner can pick (null = the SDK default, Fable 5.1). */
export const MODEL_IDS = ['claude-fable-5-1', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;
export const MODELS: { id: (typeof MODEL_IDS)[number]; label: string; description: string; default: boolean }[] = [
  { id: 'claude-fable-5-1', label: 'Fable 5.1', description: 'Most capable. Best for hard reasoning and long tasks.', default: true },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', description: 'Strong all-rounder for complex everyday work.', default: false },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', description: 'Faster, for everyday chats and errands.', default: false },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', description: 'Fastest and lightest, for quick, simple tasks.', default: false },
];
export const VIBES = ['warm', 'dry', 'upbeat', 'formal', 'minimal'] as const;
export const DEVICE_PLATFORMS = ['mac', 'ios'] as const;
export const CONNECTOR_SOURCES = ['claudeai', 'sdk', 'http', 'sse', 'stdio'] as const;
export const CONNECTOR_TYPES = ['http', 'sse', 'stdio'] as const;
export const CONNECTOR_STATUSES = ['connected', 'pending', 'needs_auth', 'failed', 'disabled'] as const;
export const CONNECTOR_MODES = ['default', 'read_only', 'always_ask'] as const;
export const SITE_MODES = ['default', 'always_ask', 'blocked'] as const;
export const CHANNEL_STATUSES = ['unlinked', 'qr', 'connecting', 'linked', 'error'] as const;
export const CHANNEL_MODES = ['self', 'contact'] as const;
export const NOTIFICATION_SOURCES = ['approval', 'input', 'goal', 'idea', 'browser', 'reflection', 'followup', 'channel', 'system', 'reply'] as const;
export const NOTIFICATION_PRIORITIES = ['normal', 'high'] as const;
export const STATUS_LEVELS = ['info', 'success', 'warning', 'error'] as const;
export const SERVER_STATUS_KINDS = ['rate_limit', 'auth', 'shutdown', 'agent_restart', 'sandbox', 'reset', 'info'] as const;
export const SERVER_STATUS_LEVELS = ['info', 'warning', 'error'] as const;
/** connector tool `class` (§3.12). */
export const TOOL_CLASSES = ['read', 'ui', 'action_remote', 'send', 'money', 'delete', 'browser_input', 'bash', 'local_write', 'self_edit', 'ask'] as const;
/** `audit.kind` (§3.6) = approval kinds + read, ui, action, channel. */
export const AUDIT_KINDS = ['read', 'ui', 'local_write', 'self_edit', 'browser_input', 'action_remote', 'send', 'money', 'delete', 'action', 'channel', 'bash', 'network_bash', 'first_run', 'computer'] as const;
/** SPEC §6.2 gate vocabulary. */
export const GATE_KINDS = ['READ', 'UI', 'LOCAL_WRITE', 'SELF_EDIT', 'BROWSER_INPUT', 'ACTION_REMOTE', 'SEND', 'MONEY', 'DELETE', 'ACTION', 'CHANNEL_REPLY', 'BASH_OTHER', 'NETWORK_BASH', 'FIRST_RUN', 'ASK', 'COMPUTER', 'LOGIN'] as const;
export const REQUEST_APPROVAL_KINDS = ['purchase', 'booking', 'send', 'post', 'delete', 'other'] as const;
export const SEND_CHANNELS = ['email', 'calendar', 'message', 'post', 'booking', 'call'] as const;
export const TABS = ['chat', 'goals', 'ideas', 'library', 'activity', 'settings'] as const;
/** intents apps may send (§6.1). */
export const INTENT_TYPES = ['add_to_cart', 'buy', 'book', 'visit', 'directions', 'view_more', 'view_cart', 'checkout', 'option', 'starter'] as const;
/** intents only the server sets (§6.1); apps get 400. */
export const SERVER_INTENT_TYPES = ['do_idea', 'talk_about_goal', 'undo', 'followup'] as const;
export const MEMORY_NAMES = ['CLAUDE', 'profile', 'preferences', 'people', 'routines', 'projects'] as const;
export const MEMORY_FILES = ['profile', 'preferences', 'people', 'routines', 'projects'] as const;
export const MEMORY_UPDATED_BY = ['owner', 'maeve', 'reflection', 'server', 'import'] as const;
export const SECRET_SOURCES = ['owner', 'needs_input'] as const;
export const INPUT_STORES = ['keychain', 'none'] as const;
export const INPUT_FIELD_KINDS = ['secret', 'text'] as const;
export const SEARCH_SCOPES = ['all', 'messages', 'threads', 'artifacts', 'goals'] as const;
export const ERROR_CODES = ['unauthorized', 'forbidden', 'not_found', 'invalid_request', 'conflict', 'busy', 'rate_limited', 'gone', 'server_error', 'unavailable'] as const;
export const REPLAY_MODES = ['partial', 'none', 'reset'] as const;
export const TURN_STATUSES = ['completed', 'aborted', 'error'] as const;
export const ACTIVITY_PHASES = ['start', 'end'] as const;
export const SCHEDULE_TYPES = ['interval', 'daily', 'weekly', 'cron', 'manual'] as const;
export const STATUS_ACTION_IDS = ['revert', 'pair', 'keep'] as const;
export const ATTACHMENT_KINDS = ['image', 'file'] as const;
export const IMAGE_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
export const FILE_MEDIA_TYPES = ['application/pdf', 'text/plain', 'text/csv', 'text/markdown'] as const;

export const ThreadKind = z.enum(THREAD_KINDS);
export const ThreadState = z.enum(THREAD_STATES);
export const MessageRole = z.enum(MESSAGE_ROLES);
export const MessageVia = z.enum(MESSAGE_VIAS);
export const MessageStatus = z.enum(MESSAGE_STATUSES);
export const Reaction = z.enum(REACTIONS);
export const CardType = z.enum(CARD_TYPES);
export const ProductsKind = z.enum(PRODUCTS_KINDS);
export const ApprovalKind = z.enum(APPROVAL_KINDS);
export const ApprovalStatus = z.enum(APPROVAL_STATUSES);
export const CancelReason = z.enum(CANCEL_REASONS);
export const DecisionKind = z.enum(DECISION_KINDS);
export const Scope = z.enum(SCOPES);
export const RuleScope = z.enum(RULE_SCOPES);
export const AuditDecision = z.enum(AUDIT_DECISIONS);
export const AuditDecisionSource = z.enum(AUDIT_DECISION_SOURCES);
export const InputStatus = z.enum(INPUT_STATUSES);
export const InputCancelReason = z.enum(INPUT_CANCEL_REASONS);
export const GoalKind = z.enum(GOAL_KINDS);
export const GoalStatus = z.enum(GOAL_STATUSES);
export const GoalRunStatus = z.enum(GOAL_RUN_STATUSES);
export const GoalRunTrigger = z.enum(GOAL_RUN_TRIGGERS);
export const IdeaStatus = z.enum(IDEA_STATUSES);
export const IdeaCategory = z.enum(IDEA_CATEGORIES);
export const IdeaUrgency = z.enum(IDEA_URGENCIES);
export const IdeasBatchStatus = z.enum(IDEAS_BATCH_STATUSES);
export const IdeasBatchTrigger = z.enum(IDEAS_BATCH_TRIGGERS);
export const DismissReason = z.enum(DISMISS_REASONS);
export const ArtifactKind = z.enum(ARTIFACT_KINDS);
export const BrowserState = z.enum(BROWSER_STATES);
export const MascotState = z.enum(MASCOT_STATES);
export const MascotReason = z.enum(MASCOT_REASONS);
export const Caution = z.enum(CAUTIONS);
export const Proactivity = z.enum(PROACTIVITIES);
export const Effort = z.enum(EFFORTS);
/** Any provider's model id (the Claude ids above, or e.g. `google/gemini-3-pro` through OpenRouter). */
export const ModelId = z.string().min(1).max(160);
export const Vibe = z.enum(VIBES);
export const DevicePlatform = z.enum(DEVICE_PLATFORMS);
export const ConnectorSource = z.enum(CONNECTOR_SOURCES);
export const ConnectorType = z.enum(CONNECTOR_TYPES);
export const ConnectorStatus = z.enum(CONNECTOR_STATUSES);
export const ConnectorMode = z.enum(CONNECTOR_MODES);
export const SiteMode = z.enum(SITE_MODES);
export const ChannelStatus = z.enum(CHANNEL_STATUSES);
export const ChannelMode = z.enum(CHANNEL_MODES);
export const NotificationSource = z.enum(NOTIFICATION_SOURCES);
export const NotificationPriority = z.enum(NOTIFICATION_PRIORITIES);
export const StatusLevel = z.enum(STATUS_LEVELS);
export const ServerStatusKind = z.enum(SERVER_STATUS_KINDS);
export const ServerStatusLevel = z.enum(SERVER_STATUS_LEVELS);
export const ToolClass = z.enum(TOOL_CLASSES);
export const AuditKind = z.enum(AUDIT_KINDS);
export const GateKind = z.enum(GATE_KINDS);
export const RequestApprovalKind = z.enum(REQUEST_APPROVAL_KINDS);
export const SendChannel = z.enum(SEND_CHANNELS);
export const Tab = z.enum(TABS);
export const MemoryName = z.enum(MEMORY_NAMES);
export const MemoryFileName = z.enum(MEMORY_FILES);
export const MemoryUpdatedBy = z.enum(MEMORY_UPDATED_BY);
export const SecretSource = z.enum(SECRET_SOURCES);
export const InputStore = z.enum(INPUT_STORES);
export const InputFieldKind = z.enum(INPUT_FIELD_KINDS);
export const SearchScope = z.enum(SEARCH_SCOPES);
export const ErrorCode = z.enum(ERROR_CODES);
export const ReplayMode = z.enum(REPLAY_MODES);
export const TurnStatus = z.enum(TURN_STATUSES);
export const ActivityPhase = z.enum(ACTIVITY_PHASES);

export type ThreadKind = z.infer<typeof ThreadKind>;
export type ThreadState = z.infer<typeof ThreadState>;
export type MessageRole = z.infer<typeof MessageRole>;
export type MessageVia = z.infer<typeof MessageVia>;
export type MessageStatus = z.infer<typeof MessageStatus>;
export type CardType = z.infer<typeof CardType>;
export type ApprovalKind = z.infer<typeof ApprovalKind>;
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;
export type CancelReason = z.infer<typeof CancelReason>;
export type DecisionKind = z.infer<typeof DecisionKind>;
export type Scope = z.infer<typeof Scope>;
export type RuleScope = z.infer<typeof RuleScope>;
export type AuditDecision = z.infer<typeof AuditDecision>;
export type AuditDecisionSource = z.infer<typeof AuditDecisionSource>;
export type InputStatus = z.infer<typeof InputStatus>;
export type InputCancelReason = z.infer<typeof InputCancelReason>;
export type GoalStatus = z.infer<typeof GoalStatus>;
export type SearchScope = z.infer<typeof SearchScope>;
export type Tab = z.infer<typeof Tab>;
export type StatusLevel = z.infer<typeof StatusLevel>;
export type NotificationPriority = z.infer<typeof NotificationPriority>;
export type Caution = z.infer<typeof Caution>;
export type Proactivity = z.infer<typeof Proactivity>;
export type MascotState = z.infer<typeof MascotState>;
export type MascotReason = z.infer<typeof MascotReason>;
export type ConnectorMode = z.infer<typeof ConnectorMode>;
export type SiteMode = z.infer<typeof SiteMode>;
export type ChannelStatus = z.infer<typeof ChannelStatus>;
export type NotificationSource = z.infer<typeof NotificationSource>;
export type ToolClass = z.infer<typeof ToolClass>;
export type AuditKind = z.infer<typeof AuditKind>;
export type GateKind = z.infer<typeof GateKind>;
export type RequestApprovalKind = z.infer<typeof RequestApprovalKind>;
export type SendChannel = z.infer<typeof SendChannel>;
export type ErrorCode = z.infer<typeof ErrorCode>;
export type ReplayMode = z.infer<typeof ReplayMode>;

/**
 * §8.1 kind mapping — THE one table: gate kind (SPEC §6.2) → `approval.kind` → `audit.kind` → connector tool `class`.
 * `null` approval = never asks; `null` class = not a connector class.
 */
export const KIND_MAPPING = {
  READ: { approval: null, audit: 'read', class: 'read' },
  UI: { approval: null, audit: 'ui', class: 'ui' },
  LOCAL_WRITE: { approval: 'local_write', audit: 'local_write', class: 'local_write' },
  SELF_EDIT: { approval: 'self_edit', audit: 'self_edit', class: 'self_edit' },
  BROWSER_INPUT: { approval: 'browser_input', audit: 'browser_input', class: 'browser_input' },
  ACTION_REMOTE: { approval: 'action_remote', audit: 'action_remote', class: 'action_remote' },
  SEND: { approval: 'send', audit: 'send', class: 'send' },
  MONEY: { approval: 'money', audit: 'money', class: 'money' },
  DELETE: { approval: 'delete', audit: 'delete', class: 'delete' },
  ACTION: { approval: 'action', audit: 'action', class: null },
  CHANNEL_REPLY: { approval: null, audit: 'channel', class: null },
  BASH_OTHER: { approval: 'bash', audit: 'bash', class: 'bash' },
  NETWORK_BASH: { approval: 'network_bash', audit: 'network_bash', class: 'bash' },
  FIRST_RUN: { approval: 'first_run', audit: 'first_run', class: null },
  ASK: { approval: 'action_remote', audit: 'action_remote', class: 'ask' },
  /** SPEC §4.23 'Control my computer': screenshots and mouse/keyboard input on the owner's Mac */
  COMPUTER: { approval: 'computer', audit: 'computer', class: null },
  /** SPEC §4.15b `login_with_saved_password`: approval/audit reuse `action_remote` (no table rebuild); "Always for <domain>" is an action_remote rule */
  LOGIN: { approval: 'action_remote', audit: 'action_remote', class: null },
} as const satisfies Record<GateKind, { approval: ApprovalKind | null; audit: AuditKind; class: ToolClass | null }>;

/** §8.1: `request_approval.kind` → `approval.kind` + `details.channel` (`send` resolves email|message from the draft/details). */
export const REQUEST_APPROVAL_KIND_MAP = {
  purchase: { kind: 'money', channel: null },
  booking: { kind: 'send', channel: 'booking' },
  send: { kind: 'send', channel: 'email' },
  post: { kind: 'send', channel: 'post' },
  delete: { kind: 'delete', channel: null },
  other: { kind: 'action', channel: null },
} as const satisfies Record<RequestApprovalKind, { kind: ApprovalKind; channel: SendChannel | null }>;

// ───────────────────────────── §8.2 schedule ─────────────────────────────
export const Schedule = z.discriminatedUnion('type', [
  z.object({ type: z.literal('interval'), minutes: int.min(1) }),
  z.object({ type: z.literal('daily'), at: HHMM }),
  z.object({ type: z.literal('weekly'), days: z.array(int.min(0).max(6)).min(1), at: HHMM }),
  z.object({ type: z.literal('cron'), expr: z.string().min(1) }),
  z.object({ type: z.literal('manual') }),
]);
export type Schedule = z.infer<typeof Schedule>;
/** SPEC §4.10 event triggers: a WhatsApp JID (`<digits>@s.whatsapp.net`, `<digits>@lid`, `<id>@g.us`). */
export const WaJid = z.string().regex(/^[\w.:-]+@(s\.whatsapp\.net|lid|g\.us)$/);
/** SPEC §4.10 / PROTOCOL §3.7: run the goal when a message arrives in one of `chats` (debounced; never overlapping). */
export const GoalTrigger = z.object({
  type: z.literal('whatsapp_message'), chats: z.array(WaJid).min(1).max(10), contacts_label: z.string().max(120).default(''),
  /** autonomous replies (an "Always allow messages to <name>" rule) per local day; at the cap every further send asks */
  daily_reply_cap: int.min(0).max(200).default(20),
});
export type GoalTrigger = z.infer<typeof GoalTrigger>;

// ───────────────────────────── §2 devices ─────────────────────────────
export const Device = z.object({
  id: Id, name: z.string(), platform: DevicePlatform,
  created_at: Timestamp.nullable(), last_seen_at: Timestamp.nullable(), last_ip: nstr, current: bool,
});
export type Device = z.infer<typeof Device>;
export const Health = z.object({
  ok: z.literal(true), name: z.literal('Maeve'), protocol: z.literal(1), version: z.string(), server_id: z.string(),
  host: z.string(), pairing_open: bool, tls_spki_sha256: nstr,
});
export type Health = z.infer<typeof Health>;
export const PairingCodeResponse = z.object({ code: z.string().regex(/^\d{6}$/), expires_at: Timestamp, ttl_s: int });
export type PairingCodeResponse = z.infer<typeof PairingCodeResponse>;
export const PairBody = z.object({ code: z.string().regex(/^\d{6}$/), name: z.string().min(1).max(64), platform: DevicePlatform });
export type PairBody = z.infer<typeof PairBody>;
export const PairServer = z.object({
  server_id: z.string(), name: z.literal('Maeve'), host: z.string(), port: int, version: z.string(), protocol: z.literal(1), tls_spki_sha256: nstr,
  hosts: z.array(z.string()), // Tailscale addresses (SPEC §4.17 away from home)
});
export const PairResponse = z.object({ token: z.string(), device: Device, server: PairServer });
export type PairResponse = z.infer<typeof PairResponse>;

// ───────────────────────────── §1 errors, paging ─────────────────────────────
export const ErrorBody = z.object({ code: ErrorCode, message: z.string(), details: z.record(z.string(), z.unknown()).optional() });
export const ErrorResponse = z.object({ error: ErrorBody });
export type ErrorResponse = z.infer<typeof ErrorResponse>;
export const PagingQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: z.string().optional() });
export const Paged = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), has_more: bool, next_before: nstr });
export const Items = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item) });
export const IdOnly = z.object({ id: Id });

// ───────────────────────────── §3.2 threads ─────────────────────────────
export const Thread = z.object({
  id: Id, title: z.string(), kind: ThreadKind, goal_id: nstr,
  state: ThreadState, tainted: bool, pinned: bool, archived: bool, hidden: bool,
  created_at: Timestamp, updated_at: Timestamp, last_message_at: Timestamp.nullable(), last_message_preview: nstr,
  pending_approvals: int, pending_inputs: int, unread: int,
});
export type Thread = z.infer<typeof Thread>;
export const ThreadsQuery = z.object({ archived: z.enum(['0', '1', 'all']).default('0'), include_hidden: z.enum(['0', '1']).default('0') });
export const CreateThreadBody = z.object({ title: z.string().min(1).max(200).optional(), goal_id: Id.optional() });
export const PatchThreadBody = z.object({ title: z.string().min(1).max(200).optional(), pinned: bool.optional(), archived: bool.optional() }).strict();
export const MessagesQuery = z.object({ before: z.string().optional(), after: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
export const StopResponse = z.object({ cancelled_pending: int });

// ───────────────────────────── §3.3 messages ─────────────────────────────
export const Attachment = z.object({
  kind: z.enum(ATTACHMENT_KINDS), url: z.string(), name: z.string(), media_type: z.string(),
  width: int.nullable(), height: int.nullable(), bytes: int,
});
export type Attachment = z.infer<typeof Attachment>;
export const ReplyTo = z.object({ id: Id, preview: z.string() });
export const Source = z.object({ url: z.string(), title: z.string(), host: z.string() });
export const WireError = z.object({ code: z.string(), message: z.string() });
export type WireError = z.infer<typeof WireError>;
export const Variant = z.object({ name: z.string(), option: z.string() });
/** Intent as stored/echoed (apps send INTENT_TYPES only; server-only types are set by the server). */
export const Intent = z.object({
  type: z.enum([...INTENT_TYPES, ...SERVER_INTENT_TYPES]),
  card_id: z.string().optional(), product_id: z.string().optional(), choice_id: z.string().optional(), variant: Variant.optional(),
});
export type Intent = z.infer<typeof Intent>;
export const ClientIntent = Intent.extend({ type: z.enum(INTENT_TYPES) });

// ───────────────────────────── §3.4 approvals (+ §8.4 details) ─────────────────────────────
export const Offer = z.object({ scope: Scope, label: z.string() });
export type Offer = z.infer<typeof Offer>;
export const DRAFT_FIELDS = ['to', 'cc', 'bcc', 'subject', 'body'] as const;
export const Draft = z.object({
  to: z.array(z.string()), cc: z.array(z.string()), bcc: z.array(z.string()), subject: z.string(), body: z.string(),
  editable: z.array(z.enum(DRAFT_FIELDS)),
});
export type Draft = z.infer<typeof Draft>;
/** The owner's edits sent with a decision (§6.3): any subset of the draft fields. */
export const DraftEdit = z.object({
  to: z.array(z.string()).optional(), cc: z.array(z.string()).optional(), bcc: z.array(z.string()).optional(),
  subject: z.string().optional(), body: z.string().optional(),
}).strict();
export type DraftEdit = z.infer<typeof DraftEdit>;
export const ApprovalAttachment = z.object({ name: z.string(), url: z.string(), media_type: z.string(), bytes: int });
export type ApprovalAttachment = z.infer<typeof ApprovalAttachment>;
export const Agent = z.object({ id: z.string(), type: z.string() });
export type Agent = z.infer<typeof Agent>;
export const ApprovalDecision = z.object({
  kind: DecisionKind, scope: RuleScope.nullable(), note: nstr, rule_id: nstr, edited: bool, device_id: z.string(), device_name: z.string(),
});
export type ApprovalDecision = z.infer<typeof ApprovalDecision>;

export const CheckoutItem = z.object({ name: z.string(), qty: int.nullable(), price: Money.nullable(), url: nstr, image: nstr });
/** §8.3 `CheckoutDetails` — `money`; gate-raised clicks add `element`/`action` and null money fields. */
export const CheckoutDetails = z.object({
  source: z.enum(['request_approval', 'gate_click']),
  merchant: nstr, merchant_url: nstr, items: z.array(CheckoutItem).nullable(),
  subtotal: Money.nullable(), shipping: Money.nullable(), tax: Money.nullable(), total: Money.nullable(), currency: nstr,
  shipping_to: nstr, payment_hint: nstr, eta: nstr, legal_url: nstr, url: nstr, host: nstr,
  element: z.object({ role: z.string(), name: z.string() }).nullable().optional(),
  action: z.enum(['click', 'press', 'submit']).nullable().optional(),
}).strict();
export type CheckoutDetails = z.infer<typeof CheckoutDetails>;
export const SendDetails = z.object({
  channel: SendChannel, to: z.array(z.string()), cc: z.array(z.string()), bcc: z.array(z.string()), reply_to: nstr, from: nstr,
  subject: nstr, body_preview: z.string().max(300).nullable(), attachments: z.array(z.object({ name: z.string(), bytes: int.nullable() })),
  other_addresses: z.array(z.string()), connector: nstr,
  venue: nstr, date: nstr, time: nstr, party: nstr, charge: nstr, policy: nstr, url: nstr,
}).strict();
export type SendDetails = z.infer<typeof SendDetails>;
export const ActionDetails = z.object({
  lines: z.array(z.object({ label: z.string().max(120), value: z.string().max(120) })).max(8), url: nstr, host: nstr,
}).strict();
export type ActionDetails = z.infer<typeof ActionDetails>;
export const DeleteDetails = z.object({ target: nstr, count: int.nullable(), connector: nstr, reversible: bool, inverse: nstr }).strict();
export type DeleteDetails = z.infer<typeof DeleteDetails>;
export const BrowserInputDetails = z.object({
  url: nstr, host: nstr, element: z.object({ role: nstr, name: nstr, href: nstr }).nullable(),
  action: z.enum(['click', 'type', 'press', 'dialog', 'upload', 'navigate']), text_preview: nstr, pii_kind: z.enum(['email', 'phone', 'address']).nullable(),
}).strict();
export type BrowserInputDetails = z.infer<typeof BrowserInputDetails>;
export const ActionRemoteDetails = z.object({ connector: nstr, method: nstr, args_digest: nstr }).strict();
export type ActionRemoteDetails = z.infer<typeof ActionRemoteDetails>;
export const BashDetails = z.object({ command: z.string(), cwd: nstr, hosts: z.array(z.string()) }).strict();
export type BashDetails = z.infer<typeof BashDetails>;
export const FirstRunDetails = z.object({ path: z.string(), sha256: z.string(), lines: int.nullable(), diff: nstr, files: z.array(z.string()) }).strict();
export type FirstRunDetails = z.infer<typeof FirstRunDetails>;
export const LocalWriteDetails = z.object({ path: z.string(), op: z.enum(['write', 'edit']), diff_preview: z.string().max(1000).nullable() }).strict();
export type LocalWriteDetails = z.infer<typeof LocalWriteDetails>;
export const ApprovalDetails = z.union([
  CheckoutDetails, SendDetails, ActionDetails, DeleteDetails, BrowserInputDetails, ActionRemoteDetails, BashDetails, FirstRunDetails, LocalWriteDetails,
]);
export type ApprovalDetails = z.infer<typeof ApprovalDetails>;

export const Approval = z.object({
  id: Id, thread_id: Id, card_thread_id: Id, message_id: nstr,
  goal_id: nstr, goal_title: nstr, goal_run_id: nstr,
  tool_use_id: nstr, tool: z.string(), kind: ApprovalKind, site: nstr,
  title: z.string(), summary: z.string(), details: ApprovalDetails,
  owner_asked: z.string().max(200).nullable(), maeve_says: nstr,
  draft: Draft.nullable(), attachments: z.array(ApprovalAttachment),
  offer: z.array(Offer), tainted: bool, background: bool, agent: Agent.nullable(),
  status: ApprovalStatus, decision: ApprovalDecision.nullable(), cancel_reason: CancelReason.nullable(), undo_until: Timestamp.nullable(),
  created_at: Timestamp, decided_at: Timestamp.nullable(), expires_at: Timestamp.nullable(),
});
export type Approval = z.infer<typeof Approval>;
export const ApprovalsQuery = PagingQuery.extend({
  status: z.enum([...APPROVAL_STATUSES, 'all']).default('pending'), thread_id: Id.optional(), goal_id: Id.optional(),
});
const decisionShape = {
  decision: DecisionKind,
  scope: RuleScope.optional(),
  note: z.string().max(500).nullable().optional(),
  draft: DraftEdit.optional(),
};
const decisionRefine = (d: { decision: string; scope?: string }) => d.decision !== 'allow_scope' || d.scope !== undefined;
/** `POST /api/approvals/:id/decision` body (§3.4). */
export const ApprovalDecisionBody = z.object(decisionShape).strict().refine(decisionRefine, { message: 'scope is required for allow_scope', path: ['scope'] });
export type ApprovalDecisionBody = z.infer<typeof ApprovalDecisionBody>;
/** WS `approval_decision.data` (§6.3). */
export const ApprovalDecisionEvent = z.object({ approval_id: Id, ...decisionShape }).strict().refine(decisionRefine, { message: 'scope is required for allow_scope', path: ['scope'] });
export type ApprovalDecisionEvent = z.infer<typeof ApprovalDecisionEvent>;
export const UndoResponse = z.object({ message_id: Id });

// ───────────────────────────── §3.5 rules ─────────────────────────────
export const Rule = z.object({
  id: Id, kind: ApprovalKind, tool: z.string(), site: nstr, pattern: nstr, scope: RuleScope,
  thread_id: nstr, goal_id: nstr, expires_at: Timestamp.nullable(), label: z.string(),
  use_count: int, last_used_at: Timestamp.nullable(), created_at: Timestamp, approval_id: nstr,
});
export type Rule = z.infer<typeof Rule>;
export const RulesQuery = z.object({ goal_id: Id.optional() });

// ───────────────────────────── §3.6 audit ─────────────────────────────
export const AuditRow = z.object({
  id: Id, tool_use_id: nstr, thread_id: Id, thread_title: nstr, thread_kind: ThreadKind.nullable(), goal_id: nstr, goal_title: nstr,
  session_id: nstr, agent_id: nstr, goal_run_id: nstr,
  ts: Timestamp, tool: z.string(), kind: AuditKind.nullable(), site: nstr,
  line: nstr, input_summary: z.string().max(500).nullable(),
  decision: AuditDecision.nullable(), decision_source: AuditDecisionSource.nullable(), approval_id: nstr, rule_id: nstr,
  result_summary: z.string().max(300).nullable(), ok: bool.nullable(), duration_ms: int.nullable(),
  tainted: bool, injection_flag: bool,
});
export type AuditRow = z.infer<typeof AuditRow>;
export const AuditQuery = PagingQuery.extend({
  thread_id: Id.optional(), goal_id: Id.optional(), tool: z.string().optional(), decision: AuditDecision.optional(),
  tool_use_id: z.string().optional(), approval_id: Id.optional(),
});

// ───────────────────────────── §3.7 goals ─────────────────────────────
/** Wire `Step` of a Goal (§3.7): `note` is always present, nullable. SPEC §8.2's structured-output `Step` is below. */
export const GoalStep = z.object({ title: z.string(), done: bool, note: nstr });
export type GoalStep = z.infer<typeof GoalStep>;
export const Goal = z.object({
  id: Id, title: z.string(), kind: GoalKind, status: GoalStatus, parent_id: nstr, position: int, created_tainted: bool,
  steps: z.array(GoalStep), progress: z.string(), schedule: Schedule,
  next_run_at: Timestamp.nullable(), last_run_at: Timestamp.nullable(),
  thread_id: nstr, run_count: int, surfaced_blocked_count: int, last_surfaced_blocked_at: Timestamp.nullable(), blocked_message: nstr,
  pending_approval_id: nstr, running_run_id: nstr, followup_message: nstr,
  trigger: GoalTrigger.nullable(), replies_today: int,
  created_at: Timestamp, updated_at: Timestamp,
});
export type Goal = z.infer<typeof Goal>;
export const GoalRun = z.object({
  id: Id, goal_id: Id, status: GoalRunStatus, trigger: GoalRunTrigger,
  started_at: Timestamp, finished_at: Timestamp.nullable(), duration_ms: int.nullable(),
  progress: nstr, surfaced: bool, message: nstr, output: z.record(z.string(), z.unknown()).nullable(),
  error: nstr, session_id: nstr, approval_id: nstr, num_turns: int.nullable(), cost_usd: z.number().nullable(),
});
export type GoalRun = z.infer<typeof GoalRun>;
export const GoalsQuery = z.object({
  status: z.enum([...GOAL_STATUSES, 'all']).optional(), kind: z.enum([...GOAL_KINDS, 'all']).default('goal'),
});
export const CreateGoalBody = z.object({
  title: z.string().min(1).max(200), steps: z.array(z.union([z.string().min(1), GoalStep])).min(1),
  schedule: Schedule.optional(), first_run: z.enum(['now', 'next_schedule']).optional(), parent_id: Id.optional(), idea_id: Id.optional(),
  trigger: GoalTrigger.nullable().optional(),
});
export type CreateGoalBody = z.infer<typeof CreateGoalBody>;
export const PatchGoalBody = z.object({
  title: z.string().min(1).max(200).optional(), status: z.enum(['active', 'paused', 'done', 'archived']).optional(),
  steps: z.array(GoalStep).optional(), schedule: Schedule.optional(), progress: z.string().optional(),
  parent_id: Id.nullable().optional(), position: int.optional(), seen: z.literal(true).optional(), trigger: GoalTrigger.nullable().optional(),
}).strict();
export type PatchGoalBody = z.infer<typeof PatchGoalBody>;

// ───────────────────────────── §3.8 ideas ─────────────────────────────
export const ProposesGoal = z.object({ title: z.string(), steps: z.array(z.string()), schedule: Schedule });
export const Idea = z.object({
  id: Id, title: z.string(), why_now: z.string(), prompt: z.string(), category: IdeaCategory, urgency: IdeaUrgency,
  related_goal_id: nstr, proposes_goal: ProposesGoal.nullable(),
  status: IdeaStatus, batch_id: z.string(), created_at: Timestamp, acted_at: Timestamp.nullable(), expires_at: Timestamp,
  dismiss_reason: DismissReason.nullable(), resurfaced: bool,
});
export type Idea = z.infer<typeof Idea>;
export const IdeasBatch = z.object({
  id: z.string(), status: IdeasBatchStatus, trigger: IdeasBatchTrigger, count: int, skipped_duplicates: int,
  error: WireError.nullable(), started_at: Timestamp, finished_at: Timestamp.nullable(),
});
export type IdeasBatch = z.infer<typeof IdeasBatch>;
export const IdeasQuery = PagingQuery.extend({ status: z.enum([...IDEA_STATUSES, 'all']).default('new') });
export const GenerateIdeasResponse = z.object({ batch_id: z.string() });
export const DoIdeaBody = z.object({ thread_id: Id.default('main'), prompt: z.string().min(1).optional() });
export const DoIdeaResponse = z.object({ idea: Idea, message_id: Id });
export const DismissIdeaBody = z.object({ reason: DismissReason.optional() });

// ───────────────────────────── §3.9 artifacts ─────────────────────────────
export const Artifact = z.object({
  id: z.string().regex(ARTIFACT_ID), title: z.string(), kind: ArtifactKind, entry: z.string(), entry_media_type: z.string(), entry_bytes: int,
  url: z.string(), thumbnail: nstr, description: nstr, bytes: int, pinned: bool, thread_id: nstr, message_id: nstr,
  created_at: Timestamp, updated_at: Timestamp, deleted_at: Timestamp.nullable(),
});
export type Artifact = z.infer<typeof Artifact>;
export const ArtifactsQuery = PagingQuery.extend({ q: z.string().optional(), pinned: z.enum(['1']).optional() });
export const PatchArtifactBody = z.object({ title: z.string().min(1).max(200).optional(), pinned: bool.optional() }).strict();
export const ArtifactHistoryItem = z.object({ ts: Timestamp, bytes: int });
export const RestoreArtifactBody = z.object({ ts: Timestamp });
export const TicketResponse = z.object({ url: z.string(), expires_at: Timestamp });
export const ExportQuery = z.object({ format: z.enum(['zip', 'entry']).default('zip') });

// ───────────────────────────── §3.10 memory ─────────────────────────────
export const MemoryFile = z.object({
  name: MemoryName, path: z.string(), bytes: int, lines: int, updated_at: Timestamp, updated_by: MemoryUpdatedBy,
});
export type MemoryFile = z.infer<typeof MemoryFile>;
export const ReadonlyRange = z.object({ start_line: int, end_line: int, label: z.string() });
export const MemoryFileContent = z.object({
  name: MemoryName, path: z.string(), content: z.string(), bytes: int, updated_at: Timestamp, updated_by: MemoryUpdatedBy,
  readonly_ranges: z.array(ReadonlyRange),
});
export type MemoryFileContent = z.infer<typeof MemoryFileContent>;
export const PutMemoryBody = z.object({ content: z.string() });
export const MemoryHistoryItem = z.object({ id: z.string(), ts: Timestamp, bytes: int });
export const RestoreMemoryBody = z.object({ id: z.string().min(1) });
export const MemoryImportBody = z.object({
  text: z.string().max(2 * 1024 * 1024).optional(),
  file: z.object({ name: z.string(), media_type: z.string(), data: z.string() }).optional(),
}).refine((b) => !!b.text || !!b.file, { message: 'text or file is required' });

// ───────────────────────────── §3.11 settings ─────────────────────────────
export const QuietHours = z.object({ start: HHMM, end: HHMM });
/** PROTOCOL §3.22 awareness (frontmost app / window title / URL only). `PATCH` takes any subset of the keys and merges them (db.ts `patchSettings`). */
export const NUDGE_KINDS = ['morning', 'midday', 'evening', 'weekly', 'drift', 'break', 'meeting', 'automation', 'open_loop'] as const;
export const AWARENESS_EXCLUDE_APPS = ['com.1password.1password', 'com.agilebits.onepassword7', 'com.bitwarden.desktop', 'com.apple.keychainaccess', 'com.apple.Passwords', 'com.manushresth.maeve.mac'];
export const AwarenessSettings = z.object({
  enabled: bool, paused_until: Timestamp.nullable(), exclude_apps: z.array(z.string()), exclude_domains: z.array(z.string()),
  retention_days: int.min(1).max(3650),
  beats: z.object({ morning: HHMM, midday: HHMM, evening: HHMM, weekly: bool }),
  nudges: z.object({ drift: bool, breaks: bool, meetings: bool, automation: bool, open_loops: bool }),
  break_minutes: int.min(10).max(600), muted_kinds: z.array(z.string()),
});
export const AWARENESS_DEFAULTS = (): z.infer<typeof AwarenessSettings> => ({
  enabled: true, paused_until: null, exclude_apps: [...AWARENESS_EXCLUDE_APPS], exclude_domains: [], retention_days: 30,
  beats: { morning: '09:00', midday: '13:30', evening: '18:30', weekly: true },
  nudges: { drift: true, breaks: true, meetings: true, automation: true, open_loops: true },
  break_minutes: 90, muted_kinds: [],
});
export type AwarenessSettings = z.infer<typeof AwarenessSettings>;
export const Settings = z.object({
  agent_name: z.string().min(1).max(24), vibe: Vibe.nullable(), avatar: z.string(),
  caution: Caution, proactivity: Proactivity, effort: Effort.nullable(),
  model: ModelId.nullable(), background_model: ModelId.nullable(),
  /** providers.ts: what powers the agent; the key lives in the Keychain */
  provider: z.enum(['claude', 'codex', 'gemini', 'antigravity', 'anthropic', 'openrouter', 'custom']), provider_base_url: nstr,
  quiet_hours: QuietHours.nullable(), ideas_time: HHMM, reflection_time: HHMM,
  connectors_disabled: z.array(z.string()), connector_modes: z.record(z.string(), ConnectorMode), site_modes: z.record(z.string(), SiteMode),
  browser_blocked_origins: z.array(z.string()),
  /** SPEC §4.7b: where Maeve browses — her own Chrome for Testing, or a window of the owner's Safari */
  web_browser: z.enum(['maeve', 'safari']),
  read_aloud: bool, read_aloud_voice: z.object({ mac: nstr.default(null), ios: nstr.default(null) }) /* apps omit nil keys */, notifications: bool,
  timezone: z.string(), onboarding_done: bool,
  /** SPEC §4.23: the `computer` MCP server (screen + mouse + keyboard) is registered only while true */
  computer_control: bool,
  /** SPEC §6.3 autopilot: purchases above this amount (owner's currency) still ask; null = no limit */
  autopilot_spend_limit: z.number().nonnegative().nullable(),
  awareness: AwarenessSettings,
  updated_at: Timestamp,
}).strict();
export type Settings = z.infer<typeof Settings>;
/** `PATCH /api/settings`: partial, unknown keys → 400, `updated_at` ignored. */
export const SettingsPatch = Settings.partial().extend({ awareness: AwarenessSettings.partial().optional() }).strict();
export type SettingsPatch = z.infer<typeof SettingsPatch>;

// ───────────────────────────── §3.12 connectors ─────────────────────────────
export const ConnectorTool = z.object({ name: z.string(), wire: z.string(), class: ToolClass });
export type ConnectorTool = z.infer<typeof ConnectorTool>;
export const Connector = z.object({
  name: z.string(), source: ConnectorSource, type: ConnectorType.nullable(), status: ConnectorStatus, enabled: bool, mode: ConnectorMode,
  owner_added: bool, built_by_maeve: bool, preset_id: nstr, description: nstr,
  url: nstr, command: nstr, args: z.array(z.string()), env_keys: z.array(z.string()), header_keys: z.array(z.string()), secret_names: z.array(z.string()),
  tools: z.array(ConnectorTool), tool_count: int, auth_url: nstr, last_error: nstr, applies_at_next_session: bool, starter_prompt: nstr,
  active_in_sessions: bool, created_at: Timestamp.nullable(), updated_at: Timestamp.nullable(),
});
export type Connector = z.infer<typeof Connector>;
const SecretRef = z.union([z.string(), z.object({ secret: z.string().regex(SECRET_NAME) })]);
export const CreateConnectorBody = z.object({
  name: z.string().regex(CONNECTOR_NAME), type: ConnectorType,
  url: z.string().optional(), headers: z.record(z.string(), SecretRef).optional(),
  command: z.string().optional(), args: z.array(z.string()).optional(), env: z.record(z.string(), SecretRef).optional(),
  secrets: z.record(z.string().regex(SECRET_NAME), z.string()).optional(), preset_id: z.string().optional(),
}).refine((c) => (c.type === 'stdio' ? !!c.command : !!c.url), { message: 'stdio needs command; http/sse need url' });
export type CreateConnectorBody = z.infer<typeof CreateConnectorBody>;
export const PatchConnectorBody = z.object({
  enabled: bool.optional(), url: z.string().optional(), headers: z.record(z.string(), SecretRef).optional(),
  command: z.string().optional(), args: z.array(z.string()).optional(), env: z.record(z.string(), SecretRef).optional(),
  secrets: z.record(z.string().regex(SECRET_NAME), z.string()).optional(),
}).strict();
export const TestConnectorResponse = z.union([z.object({ ok: z.literal(true), tools: z.array(z.string()) }), z.object({ ok: z.literal(false), error: z.string() })]);
export const ReconnectResponse = z.object({ auth_url: nstr });

// ───────────────────────────── §3.13 browser ─────────────────────────────
export const Cart = z.object({ merchant: z.string(), host: z.string(), count: int, url: z.string() });
export type Cart = z.infer<typeof Cart>;
export const BrowserStatus = z.object({
  state: BrowserState, thread_id: nstr, url: nstr, host: nstr, title: nstr, favicon: nstr, owner_driving: bool,
  card_message_id: nstr, cart: Cart.nullable(), updated_at: Timestamp,
});
export type BrowserStatus = z.infer<typeof BrowserStatus>;
export const BrowserTakeoverBody = z.object({ driving: bool });
export const BrowserStopBody = z.object({ thread_id: Id });

// ───────────────────────────── §3.14 channels ─────────────────────────────
export const E164 = z.string().regex(/^\+[1-9]\d{6,14}$/);
/** A chat the owner asked to be told about ("Notify me when <name> messages"); `name`/`phone` resolved through the LID map.
 *  `muted`: new messages still get their card in `main`, but no notification anywhere. */
export const WatchedChat = z.object({ jid: WaJid, name: z.string(), phone: nstr, muted: bool.optional() });
export type WatchedChat = z.infer<typeof WatchedChat>;
/** `GET /api/channels/whatsapp/chats?q=` row: a chat (or address-book contact) with its resolved name and phone. */
export const WhatsappChat = z.object({ jid: WaJid, name: z.string(), phone: nstr, is_group: bool, last_message_at: Timestamp.nullable() });
export type WhatsappChat = z.infer<typeof WhatsappChat>;
export const Channel = z.object({
  channel: z.literal('whatsapp'), status: ChannelStatus, phone: nstr, enabled: bool, mode: ChannelMode,
  allowed_numbers: z.array(z.string()), notify: bool, reply_in_whatsapp: bool, watched_chats: z.array(WatchedChat),
  linked_at: Timestamp.nullable(), last_error: nstr, qr_png: nstr, updated_at: Timestamp,
});
export type Channel = z.infer<typeof Channel>;
export const PatchChannelBody = z.object({
  enabled: bool.optional(), mode: ChannelMode.optional(), allowed_numbers: z.array(E164).optional(), notify: bool.optional(), reply_in_whatsapp: bool.optional(),
  watched_chats: z.array(z.object({ jid: WaJid, name: z.string().max(120).optional(), muted: bool.optional() })).max(50).optional(),
}).strict();
export type PatchChannelBody = z.infer<typeof PatchChannelBody>;
/** Bridge → Core inbound event (loopback, `X-Maeve-Secret`); shape of the vendored bridge's message event, kept loose. */
export const WhatsappInboundEvent = z.object({
  id: z.string(), chat_jid: z.string(), sender: z.string().optional(), content: z.string().default(''), timestamp: z.string().optional(),
  is_from_me: bool.default(false), is_forwarded: bool.default(false), media_type: z.string().nullable().optional(), filename: z.string().nullable().optional(),
}).passthrough();
export type WhatsappInboundEvent = z.infer<typeof WhatsappInboundEvent>;

// ───────────────────────────── §3.15 secrets ─────────────────────────────
export const Secret = z.object({
  name: z.string().regex(SECRET_NAME), used_by: z.array(z.string()), agent_may_use: bool,
  created_at: Timestamp, updated_at: Timestamp, last_used_at: Timestamp.nullable(), source: SecretSource,
});
export type Secret = z.infer<typeof Secret>;
export const PutSecretBody = z.object({ value: z.string().min(1), agent_may_use: bool.optional() });
export const PatchSecretBody = z.object({ agent_may_use: bool }).strict();

// ───────────────────────────── §3.16 inputs ─────────────────────────────
export const InputField = z.object({ name: z.string().regex(SECRET_NAME), label: z.string(), kind: InputFieldKind, hint: nstr });
export type InputField = z.infer<typeof InputField>;
export const InputRequest = z.object({
  id: Id, thread_id: Id, message_id: nstr, title: z.string(), body: nstr, fields: z.array(InputField), store: InputStore,
  status: InputStatus, created_at: Timestamp, resolved_at: Timestamp.nullable(), cancel_reason: InputCancelReason.nullable(),
});
export type InputRequest = z.infer<typeof InputRequest>;
export const InputsQuery = z.object({ status: z.enum([...INPUT_STATUSES, 'all']).default('pending') });
export const SubmitInputBody = z.object({ values: z.record(z.string().regex(SECRET_NAME), z.string()) });

// ───────────────────────────── §3.17 skills · §3.18 search · §3.19 data · §3.20 files ─────────────────────────────
export const Skill = z.object({ name: z.string(), description: z.string(), starter: z.string(), path: z.string(), updated_at: Timestamp, edited_by_owner: bool, built_in: bool });
export const PutProviderBody = z.object({ provider: z.enum(['claude', 'codex', 'gemini', 'antigravity', 'anthropic', 'openrouter', 'custom']), base_url: nstr.optional(), key: z.string().min(1).max(4000).optional() }).strict();
export const ImportSkillsBody = z.object({ items: z.array(z.object({ source: z.string(), name: z.string() })).min(1).max(200) });
export const PutSkillBody = z.object({ content: z.string().min(1).max(200_000) });
export type Skill = z.infer<typeof Skill>;
export const SearchQuery = z.object({ q: z.string().min(1), scope: SearchScope.default('all'), limit: z.coerce.number().int().min(1).max(100).default(20) });
export const SearchResponse = z.object({
  messages: z.array(z.object({ message_id: Id, thread_id: Id, thread_title: z.string(), snippet: z.string(), created_at: Timestamp })),
  threads: z.array(z.object({ id: Id, title: z.string() })),
  artifacts: z.array(z.object({ id: z.string(), title: z.string() })),
  goals: z.array(z.object({ id: Id, title: z.string() })),
  memory: z.array(z.object({ name: z.string(), snippet: z.string() })),
  recent_threads: z.array(z.object({ id: Id, title: z.string() })),
});
export type SearchResponse = z.infer<typeof SearchResponse>;
export const DataResetBody = z.object({ what: z.enum(['ideas', 'all']) });
export const DataResetResponse = z.object({ reset: z.array(z.string()) });
export const FILE_ROOTS = ['tools', 'artifacts', 'attachments', '.claude/skills'] as const;
export const FilesQuery = z.object({ path: z.string().min(1) });
export const FileEntry = z.object({ name: z.string(), kind: z.enum(['dir', 'file']), bytes: int, media_type: nstr, updated_at: Timestamp });
export const FilesResponse = z.object({ path: z.string(), entries: z.array(FileEntry) });
export const MediaItem = z.object({ path: z.string(), url: z.string(), media_type: z.string(), bytes: int, updated_at: Timestamp });
export const MediaResponse = Items(MediaItem);

// ───────────────────────────── §3.1 status ─────────────────────────────
export const RateLimit = z.object({
  status: z.enum(['allowed', 'allowed_warning', 'rejected']), type: nstr, resets_at: Timestamp.nullable(), utilization: z.number().nullable(),
});
export type RateLimit = z.infer<typeof RateLimit>;
export const Status = z.object({
  ok: z.literal(true), version: z.string(), protocol: z.literal(1), server_id: z.string(), started_at: Timestamp, uptime_s: int,
  claude_code_version: nstr, model: nstr, api_key_source: nstr,
  account: z.object({ email: nstr, subscription_type: nstr }),
  threads: z.object({ running: int, waiting: int }), pending_approvals: int, pending_inputs: int, mascot: MascotState,
  browser: z.object({ state: BrowserState, url: nstr, host: nstr, title: nstr, owner_driving: bool, driving_thread_id: nstr }),
  scheduler: z.object({ goals_active: int, next_goal_run_at: Timestamp.nullable(), runs_in_flight: int }),
  ideas: z.object({ running: bool, last_batch_at: Timestamp.nullable(), last_batch_id: nstr }),
  channels: z.object({ whatsapp: ChannelStatus }),
  rate_limit: RateLimit.nullable(), sandbox: z.object({ available: bool }),
  checks: z.object({ claude_login: bool, workspace: bool, browser_profile: bool, bonjour: bool, playwright: bool, whatsapp_bridge: bool, sandbox: bool }),
  /** APNs readiness (SPEC §4.13): `key` = a signing key is available — Keychain APNS_KEY_P8 + APNS_KEY_ID (wins) or MAEVE_HOME/keys/AuthKey_<KEYID>.p8;
   *  `key_name` = `APNS_KEY_P8` / `AuthKey_<KEYID>` (never contents); `devices` = paired iPhones with a push token */
  push: z.object({ key: bool, source: z.enum(['keychain', 'file']).nullable(), key_name: nstr, devices: int }),
  /** SPEC §4.17 away from home: this Mac's Tailscale addresses (remote.ts); never in /health */
  remote_hosts: z.array(z.string()),
});
export type Status = z.infer<typeof Status>;
/** `POST /api/devices/push-token` (iOS, after notification permission): the APNs device token, stored on the device row. */
export const PushTokenBody = z.object({ token: z.string().regex(/^[0-9a-fA-F]{32,200}$/), environment: z.enum(['development', 'production']) });
export type PushTokenBody = z.infer<typeof PushTokenBody>;
/** `POST /api/devices/live-token` (iOS): the Live Activity's ActivityKit push token; `token: null` when the activity ended. */
export const LiveTokenBody = z.object({ token: z.string().regex(/^[0-9a-fA-F]{32,400}$/).nullable().default(null), environment: z.enum(['development', 'production']), focus_only: z.boolean().default(false) });
/** `POST /api/notifications/test`: what each delivery path did. */
export const PushResult = z.enum(['sent', 'not_configured', 'no_devices', 'error']);
export const NotificationTestResult = z.object({
  id: Id, app: z.object({ mac: int, ios: int }),
  push: z.object({ status: PushResult, devices: z.array(z.object({ id: Id, name: z.string(), status: z.enum(['sent', 'error']), error: nstr })) }),
});
export type NotificationTestResult = z.infer<typeof NotificationTestResult>;

// ───────────────────────────── §8.3 cards (discriminated on `type`) ─────────────────────────────
export const ApprovalCard = z.object({ type: z.literal('approval'), approval: Approval });
export const CheckoutCard = z.object({ type: z.literal('checkout'), approval: Approval });
/** Wire product inside a `products` card: `id` and `price_display` always present, `undefined → null`. */
export const ProductCardItem = z.object({
  id: z.string(), name: z.string(), subtitle: nstr, price: Money.nullable(), price_display: z.string(), currency: z.string(),
  image: nstr, images: z.array(z.string()), merchant: nstr, url: z.string(), rating: z.number().nullable(), reviews: int.nullable(), note: nstr,
  variants: z.array(z.object({ name: z.string(), options: z.array(z.string()) })),
});
export type ProductCardItem = z.infer<typeof ProductCardItem>;
export const PRODUCT_ACTIONS = ['add_to_cart', 'buy', 'visit', 'view_more', 'view_cart', 'checkout', 'book', 'directions'] as const;
export const ProductsCard = z.object({
  type: z.literal('products'), id: Id, kind: ProductsKind, title: nstr, layout: z.enum(['grid', 'list']),
  products: z.array(ProductCardItem).min(1).max(12), actions: z.array(z.enum(PRODUCT_ACTIONS)), cart: Cart.nullable(),
});
export const ArtifactCard = z.object({ type: z.literal('artifact'), artifact: Artifact });
export const BrowserTaskCard = z.object({
  type: z.literal('browser_task'), id: Id, thread_id: Id, state: BrowserState, url: nstr, host: nstr, title: nstr, favicon: nstr,
  cart: Cart.nullable(), started_at: Timestamp, updated_at: Timestamp, owner_driving: bool,
});
export const GoalUpdateCard = z.object({
  type: z.literal('goal_update'), goal_id: Id, title: z.string(), status: GoalStatus, progress: z.string(), message: nstr,
  steps: z.array(GoalStep), next_run_at: Timestamp.nullable(), run_id: nstr,
});
/** `ref` holds at most one key. */
export const NotificationRef = z.object({
  approval_id: Id, input_id: Id, goal_id: Id, idea_id: Id, artifact_id: z.string(), message_id: Id, channel: z.string(), chat_jid: z.string(),
}).partial();
export type NotificationRef = z.infer<typeof NotificationRef>;
export const NotificationCard = z.object({
  type: z.literal('notification'), id: Id, title: z.string(), body: z.string(), source: NotificationSource, ref: NotificationRef,
  priority: NotificationPriority, created_at: Timestamp,
  /** "Notify me when <name> messages": the Reply action pre-fills the composer with this text (PROTOCOL §8.3) */
  reply_prefill: z.string().optional(),
  /** awareness nudges (PROTOCOL §3.22): the apps show Useful / Not useful → `POST /api/awareness/nudges/:id/feedback` */
  nudge_id: Id.optional(), nudge_kind: z.enum(NUDGE_KINDS).optional(),
  /** Markdown shown under the body, in the card only (the banner and WhatsApp get the body): an update's notes and steps */
  details: z.string().optional(),
  /** a button that opens this web page (an update's release on GitHub) */
  link: z.object({ label: z.string(), url: z.string().url() }).optional(),
});
export const StatusAction = z.object({ id: z.enum(STATUS_ACTION_IDS), label: z.string() });
export const StatusRef = z.object({ approval_id: Id, path: z.string(), goal_id: Id, artifact_id: z.string(), deeplink: z.string(), thread_id: Id }).partial();
export const StatusCard = z.object({
  type: z.literal('status'), level: StatusLevel, title: z.string(), body: z.string(), ref: StatusRef.nullable(), actions: z.array(StatusAction),
});
export const Choice = z.object({ id: z.string(), label: z.string(), text: z.string() });
export const OptionsCard = z.object({
  type: z.literal('options'), id: Id, variant: z.enum(['proposal']).nullable(), prompt: z.string(), choices: z.array(Choice).min(1),
  allow_custom: bool, selected: nstr,
});
export const IdeaReplyCard = z.object({ type: z.literal('idea_reply'), idea_id: Id, title: z.string(), why_now: z.string() });
export const NeedsInputCard = z.object({ type: z.literal('needs_input'), input: InputRequest });
export const Card = z.discriminatedUnion('type', [
  ApprovalCard, CheckoutCard, ProductsCard, ArtifactCard, BrowserTaskCard, GoalUpdateCard, NotificationCard, StatusCard, OptionsCard, IdeaReplyCard, NeedsInputCard,
]);
export type Card = z.infer<typeof Card>;
export type CardOf<T extends CardType> = Extract<Card, { type: T }>;

export const Message = z.object({
  id: Id, thread_id: Id, role: MessageRole, via: MessageVia, text: z.string(), cards: z.array(Card).max(1), attachments: z.array(Attachment),
  reply_to: ReplyTo.nullable(), reaction: Reaction.nullable(), sources: z.array(Source), status: MessageStatus, error: WireError.nullable(),
  turn_id: nstr, client_id: nstr, intent: Intent.nullable(), created_at: Timestamp, completed_at: Timestamp.nullable(),
});
export type Message = z.infer<typeof Message>;
export const PatchMessageBody = z.object({ reaction: Reaction.nullable() }).strict();
export const CardActionBody = z.object({ id: z.enum(STATUS_ACTION_IDS) });

// ───────────────────────────── §6 client → server ─────────────────────────────
export const AttachmentUpload = z.object({
  // any file can be attached: it is saved in the workspace and the agent is told where it is (only the four image types are shown to it directly)
  kind: z.enum(ATTACHMENT_KINDS).optional(), media_type: z.string().min(1).max(127).regex(/^[\w.+-]+\/[\w.+-]+$/), data: z.string().min(1), name: z.string().min(1).max(255),
});
export type AttachmentUpload = z.infer<typeof AttachmentUpload>;
/** §6.1 `user_message.data` = `POST /api/threads/:id/messages` body (`thread_id` from the path there). */
export const UserMessageBody = z.object({
  thread_id: Id, text: z.string().max(20000).default(''), client_id: z.string().max(100).optional(),
  attachments: z.array(AttachmentUpload).max(10).default([]), reply_to_message_id: Id.nullable().optional(), intent: ClientIntent.nullable().optional(),
  /** `desktop`: said from the Mac's summon bar (⌥Space) over whatever app is in front */
  via: z.enum(['app', 'desktop']).optional(),
  /** desktop only: the text the owner had selected in the app in front, and a "Show Maeve how" recording to hand over */
  selection: z.object({ app: z.string().max(100), text: z.string().min(1).max(20000) }).optional(),
  recording: z.string().regex(/^\d{14}$/).optional(),
}).refine((m) => m.text.length > 0 || m.attachments.length > 0, { message: 'text is required unless attachments are present', path: ['text'] });
export type UserMessageBody = z.infer<typeof UserMessageBody>;
export const StopBody = z.object({ thread_id: Id, cancel_queued: bool.default(true) });
export type StopBody = z.infer<typeof StopBody>;
export const ViewingBody = z.object({ thread_id: Id.nullable(), tab: Tab.nullable().optional() });
export type ViewingBody = z.infer<typeof ViewingBody>;
export const PingBody = z.object({ t: z.string() });
export const ClientEventPayloads = {
  user_message: UserMessageBody, stop: StopBody, approval_decision: ApprovalDecisionEvent, viewing: ViewingBody, ping: PingBody,
} as const;
export type ClientEventType = keyof typeof ClientEventPayloads;
export const CLIENT_EVENT_TYPES = Object.keys(ClientEventPayloads) as ClientEventType[];
export const ClientFrame = z.object({ id: z.string().min(1), type: z.string().min(1), data: z.record(z.string(), z.unknown()).default({}) });
export type ClientFrame = z.infer<typeof ClientFrame>;

// ───────────────────────────── §7 server → client ─────────────────────────────
export const Hello = z.object({
  protocol: z.literal(1), version: z.string(), server_id: z.string(), epoch: Timestamp, seq: int, replay: ReplayMode, replay_from: int.optional(),
  device: Device.pick({ id: true, name: true, platform: true }), pending_approvals: int, pending_inputs: int, mascot: MascotState,
  settings: Settings, channels: z.array(Channel), server_time: Timestamp,
});
export type Hello = z.infer<typeof Hello>;
export const ReplayDone = z.object({ seq: int, replayed: int });
export const Ack = z.object({ id: z.string(), ok: bool, result: z.unknown().optional(), error: ErrorBody.optional() });
export type Ack = z.infer<typeof Ack>;
export const Pong = z.object({ t: z.string(), server_time: Timestamp });
export const ErrorEvent = z.object({ code: ErrorCode, message: z.string(), thread_id: nstr.optional(), retry_in_s: int.optional() });
export const ServerStatusEvent = z.object({
  kind: ServerStatusKind, level: ServerStatusLevel, title: z.string(), body: z.string(), rate_limit: RateLimit.nullable().optional(),
});
export type ServerStatusEvent = z.infer<typeof ServerStatusEvent>;
export const MessageDelta = z.object({ thread_id: Id, message_id: Id, text: z.string() });
export const MessageDeleted = z.object({ thread_id: Id, id: Id });
export const CardUpdated = z.object({ thread_id: Id, message_id: Id, card: Card });
export const TurnStarted = z.object({ thread_id: Id, turn_id: Id, owner_message_ids: z.array(Id), queued_behind: int });
export const TurnCompleted = z.object({
  thread_id: Id, turn_id: Id, status: TurnStatus, tool_calls: int, duration_ms: int, num_turns: int, error: WireError.nullable(), queued_turn_count: int,
});
export const Activity = z.object({
  thread_id: Id, tool_use_id: nstr, tool: z.string(), line: nstr, phase: ActivityPhase, agent: Agent.nullable(),
  /** start of a `mcp__computer__` click / move / scroll / drag / point: where it lands, in screenshot pixels (the Mac app rings it) */
  point: z.object({ x: z.number(), y: z.number(), label: nstr }).nullable().optional(),
});
export type Activity = z.infer<typeof Activity>;
export const Mascot = z.object({
  state: MascotState, reason: MascotReason, thread_id: nstr, celebrate: z.object({ thread_id: Id, once: z.literal(true) }).nullable(),
});
export type Mascot = z.infer<typeof Mascot>;
export const NotificationEvent = z.object({
  id: Id, title: z.string(), body: z.string(), source: NotificationSource, thread_id: nstr, ref: NotificationRef, priority: NotificationPriority,
  quiet: bool, channels: z.array(z.enum(['app', 'whatsapp'])),
  nudge_id: Id.optional(), nudge_kind: z.enum(NUDGE_KINDS).optional(),
});
export type NotificationEvent = z.infer<typeof NotificationEvent>;

// ───────────────────────────── §3.22 awareness ─────────────────────────────
export const NudgeKind = z.enum(NUDGE_KINDS);
export type NudgeKind = z.infer<typeof NudgeKind>;
export const LocalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const AwarenessEvent = z.object({
  at: Timestamp, app: z.string().max(200), bundle_id: z.string().max(200), title: z.string().max(2000).nullable().default(null),
  url: z.string().max(4000).nullable().default(null), idle: bool.default(false),
});
export type AwarenessEvent = z.infer<typeof AwarenessEvent>;
export const AwarenessEventsBody = z.object({ events: z.array(AwarenessEvent).max(500) });
/** `PUT /api/awareness/calendar`: the Mac app's EventKit snapshot of timed events from now to about +36 h (it replaces the previous one). */
export const CalendarFeedBody = z.object({ events: z.array(z.object({ id: z.string().max(300), title: z.string().max(500), start: Timestamp })).max(200) });
export const FocusSession = z.object({ id: Id, title: z.string(), started_at: Timestamp, ends_at: Timestamp, ended_at: Timestamp.nullable(), drift_minutes: int });
export type FocusSession = z.infer<typeof FocusSession>;
export const AwarenessNow = z.object({
  line: z.string(), paused: bool, enabled: bool, focus: FocusSession.nullable(),
  next_event: z.object({ title: z.string(), starts_at: Timestamp }).nullable(), pending_approvals: int,
});
export type AwarenessNow = z.infer<typeof AwarenessNow>;
export const AwarenessDay = z.object({
  date: LocalDate, tracked_minutes: int, focus_minutes: int, switches: int, top: z.array(z.object({ app: z.string(), minutes: int })),
  spans: z.array(z.object({ started_at: Timestamp, ended_at: Timestamp, app: z.string(), title: nstr, host: nstr })),
  intentions: z.array(z.string()), focus_sessions: z.array(FocusSession),
});
export type AwarenessDay = z.infer<typeof AwarenessDay>;
export const Nudge = z.object({ id: Id, kind: NudgeKind, text: z.string(), created_at: Timestamp, useful: bool.nullable() });
export type Nudge = z.infer<typeof Nudge>;
export const AwarenessDayQuery = z.object({ date: LocalDate.optional() });
export const FocusStartBody = z.object({ title: z.string().min(1).max(200), minutes: int.min(1).max(720) });
export const IntentionsBody = z.object({ date: LocalDate.optional(), items: z.array(z.string().min(1).max(200)).max(3) });
export const NudgeFeedbackBody = z.object({ useful: bool });
export const UsageBucket = z.object({ runs: int, cost_usd: z.number(), by_kind: z.record(z.string(), z.object({ runs: int, cost_usd: z.number() })) });
export type UsageBucket = z.infer<typeof UsageBucket>;
export const OpenLoop = z.object({ id: Id, text: z.string(), due_at: Timestamp.nullable(), created_at: Timestamp, resolved_at: Timestamp.nullable() });
export type OpenLoop = z.infer<typeof OpenLoop>;

/** Every server → client event type and its `data` schema (§7). Control frames (`hello`, `replay.done`, `ack`, `pong`) carry `seq: 0`. */
export const ServerEventPayloads = {
  hello: Hello, 'replay.done': ReplayDone, ack: Ack, pong: Pong, error: ErrorEvent, 'server.status': ServerStatusEvent,
  'thread.created': Thread, 'thread.updated': Thread, 'thread.deleted': IdOnly,
  'message.created': Message, 'message.delta': MessageDelta, 'message.completed': Message, 'message.updated': Message, 'message.deleted': MessageDeleted,
  'card.updated': CardUpdated, 'turn.started': TurnStarted, 'turn.completed': TurnCompleted, activity: Activity, mascot: Mascot,
  'approval.requested': Approval, 'approval.resolved': Approval, 'input.requested': InputRequest, 'input.resolved': InputRequest,
  notification: NotificationEvent, audit: AuditRow,
  'goal.updated': Goal, 'goal.deleted': IdOnly, 'goal_run.updated': GoalRun,
  'idea.created': Idea, 'idea.updated': Idea, 'ideas.batch': IdeasBatch,
  'artifact.created': Artifact, 'artifact.updated': Artifact, 'artifact.deleted': IdOnly,
  'browser.status': BrowserStatus, 'settings.updated': Settings, 'connectors.updated': Items(Connector), 'channel.updated': Channel,
  'secrets.updated': Items(Secret), 'skills.updated': Items(Skill), 'rule.created': Rule, 'rule.deleted': IdOnly,
  'device.paired': Device, 'device.removed': IdOnly, 'memory.updated': MemoryFile,
  'awareness.updated': AwarenessNow,
} as const;
export type ServerEventType = keyof typeof ServerEventPayloads;
export type ServerEventData<T extends ServerEventType> = z.infer<(typeof ServerEventPayloads)[T]>;
export const EVENT_TYPES = Object.keys(ServerEventPayloads) as ServerEventType[];
export const CONTROL_EVENT_TYPES = ['hello', 'replay.done', 'ack', 'pong'] as const satisfies readonly ServerEventType[];
/** §5.2 envelope. */
export const Envelope = z.object({ seq: int.min(0), ts: Timestamp, type: z.string(), data: z.record(z.string(), z.unknown()) });
export type Envelope<T extends ServerEventType = ServerEventType> = { seq: number; ts: string; type: T; data: ServerEventData<T> };

// ───────────────────────────── SPEC §5 `maeve` tool inputs ─────────────────────────────
/** SPEC §5 `Product` (model-facing input of `show_products`); the wire item is `ProductCardItem`. */
export const Product = z.object({
  id: z.string().optional(), name: z.string().min(1).max(120), subtitle: z.string().max(120).optional(),
  price: z.string().nullable().optional(), price_display: z.string().optional(), currency: z.string().length(3).default('USD'),
  image: z.url().optional(), images: z.array(z.url()).optional(), merchant: z.string().optional(), url: z.url(),
  rating: z.number().min(0).max(5).optional(), reviews: int.optional(), note: z.string().max(60).optional(),
  variants: z.array(z.object({ name: z.string(), options: z.array(z.string()) })).optional(),
});
export type Product = z.infer<typeof Product>;
export const ShowProductsInput = z.object({
  title: z.string().optional(), kind: ProductsKind.optional(), layout: z.enum(['grid', 'list']).optional(), products: z.array(Product).min(1).max(12),
});
export type ShowProductsInput = z.infer<typeof ShowProductsInput>;
export const ShowCardOptionsInput = z.object({
  type: z.literal('options'), prompt: z.string().min(1),
  choices: z.array(z.object({ id: z.string().optional(), label: z.string().min(1), text: z.string().optional() })).min(1).max(12),
  allow_custom: bool.optional(), variant: z.literal('proposal').optional(),
});
export const ShowCardStatusInput = z.object({ type: z.literal('status'), level: StatusLevel, title: z.string().min(1), body: z.string() });
export const ShowCardInput = z.discriminatedUnion('type', [ShowCardOptionsInput, ShowCardStatusInput]);
export type ShowCardInput = z.infer<typeof ShowCardInput>;
/** Flat raw shape for `tool()` (which takes a ZodRawShape, not a union); the handler re-validates with `ShowCardInput`. */
export const ShowCardShape = {
  type: z.enum(['options', 'status']), prompt: z.string().optional(),
  choices: ShowCardOptionsInput.shape.choices.optional(), allow_custom: bool.optional(), variant: z.literal('proposal').optional(),
  level: StatusLevel.optional(), title: z.string().optional(), body: z.string().optional(),
};
export const PublishArtifactInput = z.object({
  id: z.string().regex(ARTIFACT_ID).optional(), title: z.string().min(1).max(200), kind: ArtifactKind, entry: z.string().min(1).optional(), description: z.string().max(500).optional(),
}).refine((a) => a.kind !== 'file' || !!a.entry, { message: 'entry is required when kind is "file"', path: ['entry'] });
export type PublishArtifactInput = z.infer<typeof PublishArtifactInput>;
export const RequestApprovalInput = z.object({
  kind: RequestApprovalKind, summary: z.string().min(1).max(500), details: z.record(z.string(), z.unknown()).default({}),
  draft: DraftEdit.optional(),
});
export type RequestApprovalInput = z.infer<typeof RequestApprovalInput>;
export const RequestInputInput = z.object({
  title: z.string().min(1).max(120), body: z.string().max(500).optional(),
  fields: z.array(z.object({ name: z.string().regex(SECRET_NAME), label: z.string().min(1), kind: InputFieldKind, hint: z.string().optional() })).min(1).max(4),
  store: InputStore.optional(),
});
export type RequestInputInput = z.infer<typeof RequestInputInput>;
export const ConnectorRegisterInput = z.object({
  name: z.string().regex(CONNECTOR_NAME), command: z.string().min(1), args: z.array(z.string()), env_secret_names: z.array(z.string().regex(SECRET_NAME)),
});
export type ConnectorRegisterInput = z.infer<typeof ConnectorRegisterInput>;
export const NotifyOwnerInput = z.object({ title: z.string().min(1).max(120), body: z.string().max(500), source: z.enum(['goal', 'idea', 'browser', 'system']).optional() });
export const RememberInput = z.object({ file: MemoryFileName, note: z.string().min(1).max(500), section: z.string().optional() });
export const ListMemoryInput = z.object({});
export const GoalCreateInput = z.object({
  title: z.string().min(1).max(200), steps: z.array(z.string().min(1)).min(1), schedule: Schedule.optional(),
  first_run: z.enum(['now', 'next_schedule']).optional(), parent_id: z.string().optional(), trigger: GoalTrigger.nullable().optional(),
});
export const GoalUpdateInput = z.object({
  goal_id: z.string(), status: z.enum(['active', 'paused', 'done']).optional(), steps: z.array(GoalStep).optional(),
  progress: z.string().optional(), schedule: Schedule.optional(), trigger: GoalTrigger.nullable().optional(),
});
export const WhatsappFindChatInput = z.object({ query: z.string().min(1).max(120) });
export const WhatsappWatchInput = z.object({ chat_jid: WaJid, name: z.string().max(120).optional(), watch: bool.default(true) });
export const GoalListInput = z.object({ status: z.string().optional() });
export const ScheduleFollowupInput = z.object({
  at: z.iso.datetime({ offset: true }).optional(), in_minutes: int.min(1).optional(), message: z.string().min(1).max(500),
}).refine((a) => (a.at !== undefined) !== (a.in_minutes !== undefined), { message: 'exactly one of at / in_minutes' });
export const SetProactivityInput = z.object({ level: Proactivity });

// ───────────────────────────── SPEC §8 background structured output (canonical zod) ─────────────────────────────
/** SPEC §8.2 structured-output step (`note` optional); the wire Goal step is `GoalStep`. */
export const Step = z.object({ title: z.string().max(200), done: z.boolean(), note: z.string().max(300).optional() });
export type Step = z.infer<typeof Step>;
export const GoalRunOutput = z.object({
  progress: z.string().max(1200), surface: z.boolean(), message: z.string().max(1200),
  next_run_minutes: z.number().int().min(0).nullable(), steps: z.array(Step).max(30),
  status: z.enum(['active', 'done', 'blocked']),
}).strict();
export type GoalRunOutput = z.infer<typeof GoalRunOutput>;
/** SPEC §8.3 names this `Idea`; it is `IdeaOutput` here because PROTOCOL §3.8 `Idea` is the wire object. */
export const IdeaOutput = z.object({
  title: z.string().max(80), why_now: z.string().max(240),
  prompt: z.string().max(500).describe('The message to send to chat when the owner taps Do it, written as the owner would'),
  category: z.enum(['getting_started', 'money', 'health', 'home', 'work', 'people', 'travel', 'admin', 'learning', 'fun']),
  urgency: z.enum(['now', 'soon', 'whenever']), related_goal_id: z.string().nullable(),
  proposes_goal: z.object({ title: z.string().max(120), steps: z.array(z.string().max(200)).min(2).max(5), schedule: Schedule }).nullable(),
}).strict();
export type IdeaOutput = z.infer<typeof IdeaOutput>;
/** `retire`: numbers of the open ideas (as listed in the prompt) that are satisfied, out of date, or repeat another open idea. */
export const IdeasOutput = z.object({ ideas: z.array(IdeaOutput).max(8), retire: z.array(z.number().int()).max(200).optional() }).strict();
export type IdeasOutput = z.infer<typeof IdeasOutput>;
export const ReflectionOutput = z.object({
  summary: z.string().max(600), changed: z.array(z.enum(['profile', 'preferences', 'people', 'routines', 'projects'])),
}).strict();
export type ReflectionOutput = z.infer<typeof ReflectionOutput>;
/** SPEC §8: the JSON Schema handed to `outputFormat`, generated from the canonical zod object. */
export const jsonSchema = (schema: z.ZodType): Record<string, unknown> => z.toJSONSchema(schema, { target: 'draft-7' }) as Record<string, unknown>;
export const GOAL_RUN_JSON_SCHEMA = jsonSchema(GoalRunOutput);
export const IDEAS_JSON_SCHEMA = jsonSchema(IdeasOutput);
export const REFLECTION_JSON_SCHEMA = jsonSchema(ReflectionOutput);
