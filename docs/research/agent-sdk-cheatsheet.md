# Claude Agent SDK (TypeScript) — API cheat sheet for Maeve Core

Copy-paste-accurate signatures and minimal working snippets for the server implementer, read from the **installed**
`@anthropic-ai/claude-agent-sdk@0.3.310` type definitions and bundle (not from memory), the three doc excerpts in
`scratchpad/fetch/`, two `ctx7` doc pulls, and six live probe runs under Bun on this Mac. Every claim cites a source.
Anything not backed by a source is marked **inferred**. `docs/ARCHITECTURE.md` stays the authority on *what* Maeve is;
§14 lists the places where the SDK facts below change *how* it must be built.

## 0. Sources and versions

| Alias | What | Where |
|---|---|---|
| `sdk.d.ts` | SDK type definitions, 10,302 lines | `<scratch>/sdkprobe/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` |
| `sdk.mjs` | SDK runtime bundle (1.3 MB, minified); quoted strings are verbatim | same dir, `sdk.mjs` |
| `sdk-tools.d.ts` | Typed built-in tool inputs/outputs (`BashInput`, `FileEditInput`, …) | same dir, `sdk-tools.d.ts` |
| `pkg` | SDK `package.json`, `manifest.json`, `README.md` | same dir |
| DOCS1 / DOCS2 / DOCS3 | Doc excerpts (hooks, permission modes, MCP, canUseTool / structured output, ApiKeySource, interrupt / sessions, createSdkMcpServer, tool(), v2 preview, user-input, agent-loop message types) | `scratchpad/fetch/agent-sdk-docs-1.txt`, `-2.txt`, `-3.txt` |
| CTX7-SDK | `npx -y ctx7@latest docs /websites/code_claude_en_agent-sdk "streaming input mode …"` (returned the same pages as DOCS1–3) | run 2026-10-25 |
| CTX7-PW | `npx -y ctx7@latest library "Playwright MCP"` → `/microsoft/playwright-mcp`, then two `docs` pulls (CLI flags / config table; tool reference) | run 2026-10-25 |
| PW-README | Installed `@playwright/mcp@0.0.83` README + `--help` | `~/.npm/_npx/9833c18b2d85bc59/node_modules/@playwright/mcp/README.md` |
| PW-CORE | `playwright-core@1.64.0-alpha-1790635538000/lib/coreBundle.js` (the MCP implementation `@playwright/mcp` wraps) | same npx cache |
| PROBE1…6 | `smoke.ts`, `probe2.ts`, `probe3.ts`, `probe4.ts`, `probe5.ts`, `probe6.ts`, run with `bun <file>` from the `sdkprobe` dir; outputs reproduced in §15 | `scratchpad/sdkprobe/` |

Versions on this machine (verified): SDK `0.3.310` with `"claudeCodeVersion": "2.1.310"` (`pkg/package.json`); bundled native
binary `@anthropic-ai/claude-agent-sdk-darwin-arm64@0.3.310/claude` (Mach-O arm64, 274,068,224 bytes, `manifest.json`
checksum `ffb64331…`); the owner's own `claude` is `~/.local/bin/claude -> ~/.local/share/claude/versions/2.1.310`
(same size, same version, `claude --version` = `2.1.310 (Claude Code)`); `bun 1.3.10`; `node v22.14.0`; `zod 4.6.7`;
`@modelcontextprotocol/sdk 1.32.2`; `@playwright/mcp 0.0.83`. Default model reported by the CLI: `claude-fable-5-1` (PROBE1).
Login: claude.ai OAuth — init reports `apiKeySource: "none"` (PROBE1); macOS Keychain item `Claude Code-credentials` present.

## 1. Imports and entry points

```ts
import {
  query, tool, createSdkMcpServer,                        // runtime (sdk.d.ts L3322, L10079, L633)
  listSessions, getSessionInfo, getSessionMessages, forkSession, renameSession, tagSession, deleteSession, // L1124, L890, L920, L856, L3333, L10010, L690
  startup, prewarm,                                        // pre-spawned processes (L9884, L2890) — optional
  AbortError, HOOK_EVENTS, BUILTIN_TOOL_NAMES, SYSTEM_PROMPT_DYNAMIC_BOUNDARY, USAGE_LIMIT_ERROR_PREFIXES,
  type Options, type Query, type SDKMessage, type SDKUserMessage, type SDKResultMessage, type SDKSystemMessage,
  type SDKAssistantMessage, type SDKPartialAssistantMessage,
  type CanUseTool, type PermissionResult, type PermissionUpdate, type PermissionMode,
  type HookCallback, type HookCallbackMatcher, type HookEvent, type HookInput, type HookJSONOutput,
  type McpServerConfig, type McpStdioServerConfig, type McpHttpServerConfig, type McpSdkServerConfigWithInstance, type McpServerStatus,
  type AgentDefinition, type SettingSource, type EffortLevel, type ThinkingConfig,
} from "@anthropic-ai/claude-agent-sdk";
import type { BashInput, FileEditInput, FileWriteInput, FileReadInput, WebFetchInput, WebSearchInput } from "@anthropic-ai/claude-agent-sdk/sdk-tools"; // sdk-tools.d.ts L814, L864, L904, L882, L1108, L1122
import { z } from "zod";                                   // zod 4 installed; SDK peerDependency "zod": "^4.0.0" (pkg)
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"; // tool handlers return this (sdk.d.ts L4, L10079)
```

- Package exports (`pkg/package.json` `exports`): `.` (root), `./core` (same `query()/tool()/createSdkMcpServer()/startup()/resolveSettings()` + constants, **no** session helpers, does not inline `zod`/`@modelcontextprotocol/sdk`; "Import from either the root or /core in a given process, not both" — `pkg/README.md`), `./extract` (`extractFromBunfs(embeddedPath: string): string`), `./sdk-tools` (types only), `./browser`, `./bridge`.
- `tool()` accepts Zod 3 **or** Zod 4 raw shapes: `AnyZodRawShape = ZodRawShape | ZodRawShape_2` (`sdk.d.ts` L130; imports L13–15).
- There is **no** `unstable_v2_createSession` in this build (`grep unstable_v2 sdk.d.ts` → nothing); the v2 preview shown in DOCS3 is not installed. Use `query()` streaming mode.

## 2. `query()` and the `Query` handle

```ts
export declare function query(_params: {
    prompt: string | AsyncIterable<SDKUserMessage>;
    options?: Options;
}): Query;                                                 // sdk.d.ts L3322–3325

export declare interface Query extends AsyncGenerator<SDKMessage, void> { … }   // L2915
```

`query()` is synchronous: it spawns the CLI and returns the generator immediately. A `string` prompt is a one-shot run
("In single-prompt (non-streaming-input) mode the process exits after the turn" — `SDKResultMessage` JSDoc L5985–5994);
an `AsyncIterable<SDKUserMessage>` is **streaming input mode**: the process stays alive until your iterable ends (then the
SDK closes stdin: `sdk.mjs` `streamInput` → `"[Query] Calling transport.endInput() to close stdin to CLI process"`) or you
call `close()`. The SDK always launches the CLI with `--output-format stream-json --verbose --input-format stream-json`
(`sdk.mjs` L40535 of the split bundle) and with `--permission-prompt-tool=stdio` when `canUseTool` is set.

`Query` methods (all `sdk.d.ts`; "Control Requests … only supported when streaming input/output is used" L2916–2920):

| Method | Signature | Line |
|---|---|---|
| `interrupt` | `interrupt(): Promise<SDKControlInterruptResponse \| undefined>` — resolves `{ still_queued: string[]; cancelled?: string[] }` on CLIs with `interrupt_receipt_v1` (this one has it, PROBE5 `capabilities`) | L2929 |
| `setPermissionMode` | `(mode: PermissionMode): Promise<void>` | L2936 |
| `setMcpPermissionModeOverride` | `(serverName: string, mode: 'default' \| 'auto' \| null): Promise<{ warning?: string }>` (tighten-only) | L2953 |
| `setModel` | `(model?: string): Promise<void>` (undefined = default) | L2965 |
| `setMaxThinkingTokens` | `(n: number \| null, thinkingDisplay?: 'summarized' \| 'omitted' \| 'highlights' \| null)` — deprecated, use `thinking` option | L2992 |
| `applyFlagSettings` | `(settings: { [K in keyof Settings]?: K extends 'effortLevel' ? EffortLevel \| null : Settings[K] \| null }): Promise<void>` — mid-session effort/model/permissions in the flag layer | L3020 |
| `updateSettings` | `(source: 'localSettings' \| 'userSettings', settings: Record<string, unknown>)` — writes a settings file (allowlist: outputStyle / effortLevel) | L3035 |
| `initializationResult` | `(): Promise<SDKControlInitializeResponse>` → `{ commands, agents, output_style, available_output_styles, models, account: AccountInfo, hooks_applied?, plugins_applied?, claude_code_version?, fast_mode_* }` | L3044; response type L4760 |
| `reinitialize` | `(): Promise<SDKControlInitializeResponse>` (re-sends initialize; redelivers pending can_use_tool requests) | L3070 |
| `supportedCommands` / `supportedModels` / `supportedAgents` | `Promise<SlashCommand[]>` / `Promise<ModelInfo[]>` / `Promise<AgentInfo[]>` | L3076 / L3082 / L3088 |
| `mcpServerStatus` | `(): Promise<McpServerStatus[]>` — `{ name, status: 'connected'\|'failed'\|'needs-auth'\|'pending'\|'disabled', serverInfo?, error?, config?, scope?, source?, tools?: {name, description?, annotations?: {readOnly?, destructive?, openWorld?}}[] }` | L3094; type L1266 |
| `getContextUsage` | `(opts?: { detail?: 'summary' \| 'full' }): Promise<SDKControlGetContextUsageResponse>` | L3105 |
| `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET` | plan rate-limit windows (5h/7d) for claude.ai accounts | L3125 |
| `readFile` | `(path, { maxBytes?, encoding?: 'utf-8' \| 'base64' })` gated by Read rules | L3147 |
| `reloadPlugins` / `reloadSkills` / `reloadOutputStyles` | refresh from disk | L3170 / L3179 / L3189 |
| `accountInfo` | `(): Promise<AccountInfo>` → `{ email?, organization?, subscriptionType?, tokenSource?, apiKeySource?, apiProvider? }` | L3195; type L23 |
| `rewindFiles` | `(userMessageId, { dryRun? })` needs `enableFileCheckpointing` | L3204 |
| `seedReadState` | `(path, mtime)` | L3217 |
| `reconnectMcpServer` / `toggleMcpServer` | `(serverName)` / `(serverName, enabled)` | L3233 / L3241 |
| `readMcpResource` | `(serverName, 'ui://…')` MCP Apps widgets | L3254 |
| `setMcpServers` | `(servers: Record<string, McpServerConfig>): Promise<McpSetServersResult>` → `{ added, removed, errors }` (replaces the *dynamic* set only) | L3283 |
| `streamInput` | `(stream: AsyncIterable<SDKUserMessage>): Promise<void>` (what `query()` uses internally for the prompt iterable) | L3290 |
| `stopTask` | `(taskId)`; `backgroundTasks(toolUseId?)` | L3295 / L3310 |
| `close` | `(): void` — kills the subprocess, MCP transports, pending requests | L3319 |

## 3. `Options` (sdk.d.ts L1558–2516)

Grouped; line = field declaration. Defaults/notes quoted from the JSDoc.

**Session / process**

| Field | Type | Notes | Line |
|---|---|---|---|
| `cwd` | `string` | "Defaults to `process.cwd()`" | L1635 |
| `resume` | `string` | "Session ID to resume. Loads the conversation history" (passed as `--resume`) | L2125 |
| `forkSession` | `boolean` | "resumed sessions will fork to a new session ID … Use with `resume`" (`--fork-session`) | L1747 |
| `sessionId` | `string` | "Use a specific session ID … Must be a valid UUID. Cannot be used with `continue` or `resume` unless `forkSession` is also set" | L2131 |
| `continue` | `boolean` | most recent conversation in cwd; mutually exclusive with `resume` | L1631 |
| `resumeSessionAt` / `resumeDropsTurn` | `string` | truncate on resume (print/headless lane only) | L2139 / L2190 |
| `persistSession` | `boolean` | "When false, disables session persistence … cannot be resumed later. @default true" (`--no-session-persistence`) | L1855 |
| `title` | `string` | "Custom title for a new session"; on resume the persisted title wins (use `renameSession`) | L2486 |
| `abortController` | `AbortController` | abort = stop + cleanup | L1563 |
| `env` | `{[k]: string \| undefined}` | "REPLACES the subprocess environment entirely — it is not merged with `process.env`. Spread `process.env` yourself"; `CLAUDE_AGENT_SDK_CLIENT_APP` goes into User-Agent | L1698 |
| `executable` | `'bun' \| 'deno' \| 'node'` | "JavaScript runtime to use for executing Claude Code. Auto-detected" — only used when the executable path is a JS file (§11h) | L1705 |
| `executableArgs` | `string[]` | args for that runtime | L1709 |
| `pathToClaudeCodeExecutable` | `string` | "Uses the built-in executable if not specified" (§11h) | L2017 |
| `spawnClaudeCodeProcess` | `(o: SpawnOptions) => SpawnedProcess` | custom spawn (VMs) | L2508 |
| `stderr` | `(data: string) => void` | CLI stderr callback | L2357 |
| `debug` / `debugFile` | | `--debug` / `--debug-file` | L2347 / L2352 |
| `extraArgs` | `Record<string, string \| null>` | raw CLI flags (`null` = boolean flag) | L1715 |

**Prompting / model**

| Field | Type | Notes | Line |
|---|---|---|---|
| `systemPrompt` | `string \| string[] \| { type:'custom'; prompt; snapshot? } \| { type:'preset'; preset:'claude_code'; append?; excludeDynamicSections?; snapshot? }` | "**Recommended: `snapshot: true`**" so a changed `append` across restarts does not invalidate the cached prefix; "a different `append` … passed on a later launch of the same session is ignored until compaction or a new session" | L2467 (JSDoc L2367–2466) |
| `model` | `string` | "Defaults to the CLI default model. Examples: 'claude-sonnet-5', 'claude-opus-4-8', 'claude-fable-5'" | L2000 |
| `fallbackModel` | `string` | comma-separated list | L1722 |
| `effort` | `EffortLevel` = `'low' \| 'medium' \| 'high' \| 'xhigh' \| 'max'` | passed as `--effort` | L1951; type L709 |
| `thinking` | `ThinkingConfig` = `{type:'adaptive'; display?} \| {type:'enabled'; budgetTokens?; display?} \| {type:'disabled'}` | adaptive is default on supporting models; supersedes deprecated `maxThinkingTokens` | L1944; L10053–10078 |
| `maxTurns` | `number` | "Maximum number of conversation turns before the query stops" → result `error_max_turns` | L1965 |
| `maxBudgetUsd` | `number` | → result `error_max_budget_usd` | L1970 |
| `outputFormat` | `{ type: 'json_schema'; schema: Record<string, unknown> }` | → `result.structured_output` | L2013; L1091 |
| `includePartialMessages` | `boolean` | emit `stream_event` messages | L1900 |
| `includeHookEvents` | `boolean` | emit `hook_started/progress/response` | L1895 |
| `forwardSubagentText` | `boolean` | full subagent transcript (default only tool blocks) | L1907 |
| `verbatimPrompts` | `boolean` | every message `client_composed: true` (no `@path`/slash expansion, **and** skips the turn-start CLAUDE.md/skills attachment pass) — do not use for Maeve's main thread | L1931 |
| `promptSuggestions` | `boolean` | `prompt_suggestion` message after each turn | L2110 |
| `betas` | `('context-1m-2025-08-07')[]` | | L1754 |

**Tools / permissions**

| Field | Type | Notes | Line |
|---|---|---|---|
| `permissionMode` | `'default' \| 'acceptEdits' \| 'bypassPermissions' \| 'plan' \| 'dontAsk' \| 'auto'` | "When omitted, Claude Code picks the starting mode as it does for `claude -p`: a `permissions.defaultMode` from the settings … else `'auto'` where that is the default … Pass `'default'` to keep manual approvals through `canUseTool`" | L2032 |
| `canUseTool` | `CanUseTool` | §6 | L1626 |
| `permissionPrompts` | `'host' \| 'none'` | `'none'`: "anything that would otherwise prompt is denied immediately … `canUseTool` is never called" (good for unattended background runs) | L2058 |
| `permissionPromptToolName` | `string` | alternative to canUseTool (mutually exclusive — `sdk.mjs` throws "canUseTool callback cannot be used with permissionPromptToolName") | L2049 |
| `allowedTools` | `string[]` | "auto-allowed without prompting" (`--allowedTools`); wildcard form `"mcp__filesystem__*"` used in DOCS1; permission-rule syntax like `Bash(git *)` | L1621 |
| `disallowedTools` | `string[]` | removed from the model's context | L1641 |
| `tools` | `string[] \| { type:'preset'; preset:'claude_code' }` | base built-in tool set; `[]` disables all built-ins | L1678 |
| `toolAliases` | `Record<string,string>` | redirect built-in names to MCP tools | L1667 |
| `allowDangerouslySkipPermissions` | `boolean` | required for `bypassPermissions` (never for Maeve) | L2044 |
| `hooks` | `Partial<Record<HookEvent, HookCallbackMatcher[]>>` | §7 | L1768 |
| `onElicitation` | `OnElicitation` | MCP elicitation (form / URL auth) — "If not provided … declined automatically"; connectors with `needs-auth` may use URL mode | L1789 |
| `onUserDialog` / `supportedDialogKinds` | | CLI-driven dialogs; opt-in per kind | L1803 / L1825 |
| `perTaskStopAffordance` | `boolean` | interrupt spares background tasks when true | L1845 |
| `sandbox` | `SandboxSettings` | optional OS sandbox for Bash | L2246 |

**Config sources / MCP / agents**

| Field | Type | Notes | Line |
|---|---|---|---|
| `settingSources` | `('user' \| 'project' \| 'local')[]` | "When omitted, all sources are loaded (matches CLI defaults). Pass `[]` to disable filesystem settings (SDK isolation mode). Must include `'project'` to load CLAUDE.md files." **Measured: the claude.ai connectors appear only when `'user'` is included** (PROBE3 vs PROBE5, §15) | L2316 |
| `settings` | `string \| Settings` | inline settings object or file path, highest user-controlled layer ("flag settings"); this is where `disableClaudeAiConnectors`, `permissions.{allow,deny,ask}`, `effortLevel`, `enabledMcpjsonServers` live (Settings interface L6995) | L2264 |
| `managedSettings` | `Settings` | restrictive policy tier | L2305 |
| `mcpServers` | `Record<string, McpServerConfig>` | key = server name = `mcp__<key>__<tool>` prefix; passed as `--mcp-config {"mcpServers":…}` (`sdk.mjs` L40571) | L1995 |
| `strictMcpConfig` | `boolean` | "Only use MCP servers passed via the `mcpServers` option … ignoring … project `.mcp.json`, user settings, plugins" — **measured: also drops the claude.ai connectors** (PROBE6) | L2365 |
| `agents` / `agent` | `Record<string, AgentDefinition>` / `string` | programmatic subagents / main-thread agent | L1613 / L1597 |
| `skills` | `string[] \| 'all'` | filter which skills load; omitted = CLI defaults | L2339 |
| `plugins` / `pluginDelivery` | `SdkPluginConfig[]` / `'argv' \| 'initialize'` | local plugins | L2073 / L2088 |
| `additionalDirectories` / `projectConfigRoot` | | `--add-dir` / trusted config root | L1568 / L1578 |
| `enableFileCheckpointing` | `boolean` | for `rewindFiles` | L1731 |
| `sessionStore` / `sessionStoreFlush` / `loadTimeoutMs` | | mirror transcripts to your own store (alpha) | L1867 / L1875 / L1885 |
| `agentProgressSummaries` | `boolean` | `task_progress.summary` for subagents | L2120 |
| `taskBudget` | `{ total: number }` | API-side token budget (alpha) | L1978 |

`disableClaudeAiConnectors` is **not** an `Options` field. It is `Settings.disableClaudeAiConnectors?: boolean` (L7243–7245):
"When true in any settings source, claude.ai MCP cloud connectors are not auto-fetched or connected … Any-source-true wins".
Default is off, so Maeve passes nothing; to turn connectors off: `settings: { disableClaudeAiConnectors: true }`.

## 4. `SDKMessage` union — every member (L5579)

Discriminate on `type`, then `subtype`. "Consumers should ignore types and subtypes they do not recognize: the set grows over time." Every member carries `uuid: UUID` and `session_id: string`.

| `type` / `subtype` | Type name (line) | Key fields |
|---|---|---|
| `system` / `init` | `SDKSystemMessage` L6192 | `apiKeySource: ApiKeySource` (L6199; `'ANTHROPIC_API_KEY' \| 'apiKeyHelper' \| '/login managed key' \| 'none'` + legacy members, L135), `claude_code_version`, `cwd`, `tools: string[]`, `mcp_servers: {name; status; source?}[]` (L6205), `model`, `permissionMode`, `slash_commands`, `terminal_slash_commands?`, `output_style`, `skills: string[]`, `plugins: {name; path; version?}[]`, `plugin_errors?`, `agents?`, `betas?`, `fast_mode_state?`, `effort?: EffortLevel \| null`, `view_mode?`, `capabilities?: string[]` (L6263). "emits at the start of each turn, normally ahead of every other message of that turn" |
| `assistant` | `SDKAssistantMessage` L3688 | `message: BetaMessage` (Anthropic Messages API shape), `parent_tool_use_id: string \| null` (non-null inside subagents), `error?: SDKAssistantMessageError`, `request_id?`, `user_message_uuid?`, `user_message_uuids?`, `aborted?: true`, `agent_id?`, `subagent_type?`, `timestamp?`, `context_usage?`, `usage_report?`. "one assistant message per completed content block, so several consecutive assistant messages can share message.id … stop_reason is null and message.usage is not final" |
| `user` | `SDKUserMessage` L6533 (also what you *send*, §5) | `message: MessageParam`, `parent_tool_use_id`, `isSynthetic?`, `tool_use_result?: unknown` (structured tool Output), `priority?`, `origin?`, `shouldQuery?`, `timestamp?`, `client_composed?`, `uuid?`, `pasted_content?`, `inline_pastes?`, `session_id?`, `agent_id?`. The CLI emits one per tool_result it adds |
| `user` + `isReplay: true` | `SDKUserMessageReplay` L6630 | echo of a message you sent, plus `file_attachments?` |
| `stream_event` | `SDKPartialAssistantMessage` L5739 | `event: BetaRawMessageStreamEvent` (`message_start`, `content_block_start`, `content_block_delta`, `content_block_stop`, `message_delta`, `message_stop`), `parent_tool_use_id`, `ttft_ms?`, `user_message_uuid?`. Only with `includePartialMessages: true` |
| `result` / `success` | `SDKResultSuccess` L5997 | `result: string` (final text, or error text when `is_error`), `is_error`, `api_error_status?`, `num_turns`, `stop_reason`, `duration_ms`, `duration_api_ms`, `ttft_ms?`, `total_cost_usd` (cumulative per `query()`), `usage: NonNullableUsage` (main loop, per turn), `modelUsage: Record<string, ModelUsage>` (cumulative, "The correct field for token/cost accounting"), `permission_denials: SDKPermissionDenial[]`, `queued_turn_count?`, `structured_output?: unknown`, `deferred_tool_use?`, `terminal_reason?: TerminalReason`, `user_message_uuid?`, `user_message_uuids?`, `result_index?`, `origin?` |
| `result` / `error_during_execution` \| `error_max_turns` \| `error_max_budget_usd` \| `error_max_structured_output_retries` | `SDKResultError` L5933 | same accounting fields + `errors: string[]`, `startup_failure_reason?: SDKStartupFailureReason` (L6171) |
| `system` / `status` | `SDKStatusMessage` L6175 | `status: 'compacting' \| 'requesting' \| null`, `permissionMode?`, `compact_result?`, `compact_error?` |
| `system` / `compact_boundary` | `SDKCompactBoundaryMessage` L3836 | `compact_metadata: { trigger: 'manual' \| 'auto'; pre_tokens; post_tokens?; duration_ms?; preserved_* }` |
| `system` / `api_retry` | `SDKAPIRetryMessage` L3666 | `attempt`, `max_retries`, `retry_delay_ms`, `error_status: number \| null`, `error: SDKAssistantMessageError`, `no_response?` |
| `system` / `session_state_changed` | `SDKSessionStateChangedMessage` L6142 | `state: 'idle' \| 'running' \| 'requires_action'` — "'idle' … authoritative turn-over signal" |
| `system` / `permission_denied` | `SDKPermissionDeniedMessage` L5776 | `tool_name`, `tool_use_id`, `agent_id?`, `decision_reason_type?`, `decision_reason?`, `message` (auto-denials: classifier, dontAsk, deny rule, or an 'ask' with no canUseTool) |
| `system` / `notification` | `SDKNotificationMessage` L5724 | `key`, `text`, `priority: 'low' \| 'medium' \| 'high' \| 'immediate'`, `color?`, `timeout_ms?` |
| `system` / `informational` | `SDKInformationalMessage` L5484 | `content`, `level: 'info' \| 'notice' \| 'suggestion' \| 'warning'`, `tool_use_id?`, `prevent_continuation?`, `tag?` |
| `system` / `local_command_output` | `SDKLocalCommandOutputMessage` L5519 | `content` |
| `system` / `task_started` \| `task_progress` \| `task_updated` \| `task_notification` | L6344 / L6315 / L6389 / L6279 | background tasks (subagents, backgrounded Bash): `task_id`, `run_id?`, `tool_use_id?`, `description`, `subagent_type?`, `usage`, `summary?`, `patch`, `status: 'completed' \| 'failed' \| 'stopped'`, `output_file`, `resource_links?` |
| `system` / `background_tasks_changed` | L3791 | `tasks[]` REPLACE semantics |
| `system` / `thinking_tokens` | `SDKThinkingTokensMessage` L6415 | `estimated_tokens`, `estimated_tokens_delta` (spinner progress) |
| `system` / `hook_started` \| `hook_progress` \| `hook_response` | L5471 / L5443 / L5456 | with `includeHookEvents` (SessionStart/Setup always) |
| `system` / `model_refusal_fallback` \| `model_refusal_no_fallback` | L5671 / L5708 | refusal handling, `retracted_message_uuids?` |
| `system` / `commands_changed` | L3828 | `commands: SlashCommand[]` REPLACE |
| `system` / `files_persisted` \| `elicitation_complete` \| `memory_recall` \| `mirror_error` \| `plugin_install` \| `worker_shutting_down` | L5403 / L5394 / L5554 / L5655 / L5870 / L6711 | misc |
| `tool_progress` | `SDKToolProgressMessage` L6428 | `tool_use_id`, `tool_name`, `parent_tool_use_id`, `elapsed_time_seconds`, `task_id?`, `heartbeat?`, `subagent_retry?` — drive the "tool-activity line" |
| `tool_use_summary` | `SDKToolUseSummaryMessage` L6449 | `summary`, `preceding_tool_use_ids` |
| `auth_status` | `SDKAuthStatusMessage` L3779 | `isAuthenticating`, `output: string[]`, `error?` |
| `rate_limit_event` | `SDKRateLimitEvent` L5893 | `rate_limit_info: { status: 'allowed' \| 'allowed_warning' \| 'rejected'; resetsAt?; rateLimitType?: 'five_hour' \| 'seven_day' \| 'seven_day_opus' \| 'seven_day_sonnet' \| 'seven_day_overage_included' \| 'overage'; utilization?; … }` (L5906) — the Max-plan usage meter |
| `prompt_suggestion` | L5883 | `suggestion` (after `result`) |
| `conversation_reset` | L5366 | `/clear` etc. |
| `control_request_progress` | `SDKControlRequestProgressMessage` L5239 | long control requests |

Also in the stream (not SDKMessage): the SDK filters the control protocol (`control_request`/`control_response`/`keep_alive`), `StdoutMessage` L9900.

`TerminalReason` (L10048): `'blocking_limit' | 'rapid_refill_breaker' | 'prompt_too_long' | 'image_error' | 'model_error' | 'api_error' | 'malformed_tool_use_exhausted' | 'aborted_streaming' | 'aborted_tools' | 'stop_hook_prevented' | 'hook_stopped' | 'tool_deferred' | 'max_turns' | 'background_requested' | 'completed' | 'budget_exhausted' | 'structured_output_retry_exhausted' | 'tool_deferred_unavailable' | 'turn_setup_failed'`.

## 5. `SDKUserMessage` — the shape you push in streaming mode (L6533–6629)

```ts
const msg: SDKUserMessage = {
  type: "user",
  message: { role: "user", content: [{ type: "text", text: "Find me running shoes under $120" }] }, // MessageParam; content may be a string or blocks: text | image | document | tool_result
  parent_tool_use_id: null,               // required field, null for top-level user turns
  uuid: crypto.randomUUID(),              // optional; echoed on stream_event/assistant/result as user_message_uuid (PROBE4)
  session_id: "",                         // optional (`session_id?: string`); CLI stamps the real one
  // shouldQuery: false  -> "appended to the transcript without triggering an assistant turn … merged into the next user message that does query"
  // client_composed: true -> deliver verbatim, no @path / slash expansion (skips the turn-start attachment pass too)
  // priority: 'now' | 'next' | 'later'
};
```
Images: `{ type: "image", source: { type: "base64", media_type: "image/png", data } }` (Messages API block; the JSDoc says "send images and documents in `message.content`").

## 6. `canUseTool`, `PermissionResult`, `PermissionUpdate`

```ts
export declare type CanUseTool = (toolName: string, input: Record<string, unknown>, options: {
    signal: AbortSignal;                        // "Signaled if the operation should be aborted."
    suggestions?: PermissionUpdate[];           // return as updatedPermissions to implement "always allow"
    blockedPath?: string;
    mcpServer?: { name: string; source: string }; // 'sdk' = your in-process server; 'claudeai' = connector; key trust on source
    decisionReason?: string;
    title?: string;                             // "Claude wants to read foo.txt" — use as the prompt text when present
    displayName?: string;                       // "Read file"
    description?: string;
    defaultToNo?: boolean;                      // do not pre-select approve
    suppressAlwaysAllowRule?: boolean;          // do not offer "always allow"
    toolUseID: string;
    agentID?: string;
    requestId: string;
    matchedAskRule?: { source: string; toolName: string; ruleContent?: string };
}) => Promise<PermissionResult | null>;         // sdk.d.ts L228–331

export declare type PermissionResult = {
    behavior: 'allow';
    updatedInput?: Record<string, unknown>;
    updatedPermissions?: PermissionUpdate[];
    toolUseID?: string;
    decisionClassification?: 'user_temporary' | 'user_permanent' | 'user_reject';
} | {
    behavior: 'deny';
    message: string;                            // what Claude reads
    interrupt?: boolean;                        // also stop the turn
    toolUseID?: string;
    decisionClassification?: PermissionDecisionClassification;
};                                              // L2571–2584

export declare type PermissionUpdate =
  | { type: 'addRules' | 'replaceRules' | 'removeRules'; rules: { toolName: string; ruleContent?: string }[]; behavior: 'allow' | 'deny' | 'ask'; destination: PermissionUpdateDestination }
  | { type: 'setMode'; mode: PermissionMode; destination: PermissionUpdateDestination }
  | { type: 'addDirectories' | 'removeDirectories'; directories: string[]; destination: PermissionUpdateDestination };   // L2590–2618
export declare type PermissionUpdateDestination = 'userSettings' | 'projectSettings' | 'localSettings' | 'session' | 'cliArg'; // L2619
```

Rules: "Return `null` ONLY after the consumer has already sent the control_response out-of-band … Fail-closed: an
accidental null means … the tool stays blocked indefinitely — permission prompts have no park deadline" (L221–227).
`permissionMode: 'default'` with no `canUseTool`: "no callback means deny" (DOCS1 "Permission mode"). canUseTool "will
not trigger for tools that are already auto-approved by permission rules or modes" (DOCS1 "Configure canUseTool callback").
`PermissionDecisionClassification` (L2529): set `user_temporary` for allow-once, `user_permanent` for always-allow, `user_reject` for deny.
Related hooks: `PermissionRequest` (L2550; output `decision: {behavior:'allow'|'deny'}`) can answer *before* canUseTool;
`PermissionDenied` (L2531) observes denials. `result.permission_denials: { tool_name; tool_use_id; tool_input }[]` (L5767) is the authoritative per-turn record.

## 7. Hooks

```ts
export declare const HOOK_EVENTS: readonly ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PostToolBatch', 'Notification', 'UserPromptSubmit', 'UserPromptExpansion', 'SessionStart', 'SessionEnd', 'Stop', 'StopFailure', 'SubagentStart', 'SubagentStop', 'PreCompact', 'PostCompact', 'PreModelSwitch', 'PostModelSwitch', 'PermissionRequest', 'PermissionDenied', 'Setup', 'TeammateIdle', 'TaskCreated', 'TaskCompleted', 'Elicitation', 'ElicitationResult', 'ConfigChange', 'WorktreeCreate', 'WorktreeRemove', 'InstructionsLoaded', 'CwdChanged', 'FileChanged', 'DirectoryAdded', 'MessageDisplay'];   // L977

export declare type HookCallback = (input: HookInput, toolUseID: string | undefined, options: { signal: AbortSignal }) => Promise<HookJSONOutput>;   // L982
export declare interface HookCallbackMatcher { matcher?: string; hooks: HookCallback[]; timeout?: number /* seconds */ }   // L989
export declare type HookJSONOutput = AsyncHookJSONOutput | SyncHookJSONOutput;   // L1000
export declare type AsyncHookJSONOutput = { async: true; asyncTimeout?: number };   // L137
export declare type SyncHookJSONOutput = {
    continue?: boolean; suppressOutput?: boolean; stopReason?: string; decision?: 'approve' | 'block'; systemMessage?: string; terminalSequence?: string; reason?: string;
    hookSpecificOutput?: PreToolUseHookSpecificOutput | PostToolUseHookSpecificOutput | PostToolUseFailureHookSpecificOutput | StopHookSpecificOutput | SessionStartHookSpecificOutput | UserPromptSubmitHookSpecificOutput | PermissionRequestHookSpecificOutput | /* … */ ;
};   // L9977–10001

export declare type BaseHookInput = { session_id: string; transcript_path: string; cwd: string; prompt_id?: string; permission_mode?: string; agent_id?: string; agent_type?: string; effort?: { level: string } };   // L175
export declare type PreToolUseHookInput = BaseHookInput & { hook_event_name: 'PreToolUse'; tool_name: string; tool_input: unknown; tool_use_id: string; mcp_server?: McpServerProvenance };   // L2804
export declare type PreToolUseHookSpecificOutput = { hookEventName: 'PreToolUse'; permissionDecision?: 'allow' | 'deny' | 'ask' | 'defer'; permissionDecisionReason?: string; updatedInput?: Record<string, unknown>; additionalContext?: string };   // L2812; HookPermissionDecision L1002
export declare type PostToolUseHookInput = BaseHookInput & { hook_event_name: 'PostToolUse'; tool_name: string; tool_input: unknown; tool_response: unknown; tool_use_id: string; duration_ms?: number; mcp_server?: McpServerProvenance };   // L2721
export declare type PostToolUseHookSpecificOutput = { hookEventName: 'PostToolUse'; additionalContext?: string; classifierContext?: string; updatedToolOutput?: unknown; updatedMCPToolOutput?: unknown };   // L2734
export declare type PostToolUseFailureHookInput = BaseHookInput & { hook_event_name: 'PostToolUseFailure'; tool_name; tool_input; tool_use_id; error: string; is_interrupt?: boolean; duration_ms?: number; mcp_server? };   // L2702
export declare type StopHookInput = BaseHookInput & { hook_event_name: 'Stop'; stop_hook_active: boolean; last_assistant_message?: string; background_tasks?: BackgroundTaskSummary[]; session_crons?: SessionCronSummary[] };   // L9909
export declare type StopFailureHookInput = BaseHookInput & { hook_event_name: 'StopFailure'; error: SDKAssistantMessageError; error_details?: string; last_assistant_message?: string };   // L9902
export declare type SessionStartHookInput = BaseHookInput & { hook_event_name: 'SessionStart'; source: 'startup' | 'resume' | 'clear' | 'compact' | 'fork'; … };   // L6799
export declare type UserPromptSubmitHookInput = BaseHookInput & { hook_event_name: 'UserPromptSubmit'; prompt: string; source?: 'user' | 'sdk' | 'system' | 'loop_wakeup' | 'schedule_wakeup' | 'poll_event'; session_title?: string };   // L~10090
```

- Return `{}` to express no opinion ("Empty object: allow the tool to proceed" — DOCS1 PreToolUse example). `permissionDecision: 'allow'` makes the call proceed without the prompt ("Same contract as PreToolUse: allow proceeds (skipping the interactive … confirm), deny cancels, ask asks" — `PreModelSwitchHookSpecificOutput` JSDoc L2795–2802), so an audit hook must return `{}`, not `'allow'`, or `canUseTool` is skipped.
- `matcher` is "String pattern to match (e.g. tool names like "Write")" (`Settings.hooks` JSDoc L7306); DOCS1 uses `{ matcher: "Bash", hooks: [auditBash] }`. Omit it to match every tool. **Inferred** (Claude Code hooks docs, not in d.ts): the pattern is a regex, so `"Edit|Write"` and `"mcp__browser__.*"` work.
- `McpServerProvenance = { name: string; source: string }` (L1255): `source` is `sdk | plugin | user | project | local | dynamic | managed | enterprise | claudeai | agent` — "Key trust on `source`, not on the name".
- Hooks + canUseTool + in-process MCP servers all need the stdin control channel; the SDK keeps stdin open until the run ends when any is set (`sdk.mjs` `hasBidirectionalNeeds()`: `sdkMcpServers.size>0 || hooks || canUseTool || onElicitation || onUserDialog …`).

## 8. MCP: configs, in-process servers, `tool()`

```ts
export declare type McpStdioServerConfig = { type?: 'stdio'; command: string; args?: string[]; env?: Record<string, string>; timeout?: number; alwaysLoad?: boolean };   // L1370
export declare type McpSSEServerConfig   = { type: 'sse';  url: string; headers?: Record<string, string>; tools?: McpServerToolPolicy[]; timeout?: number; alwaysLoad?: boolean };   // L1353
export declare type McpHttpServerConfig  = { type: 'http'; url: string; headers?: Record<string, string>; tools?: McpServerToolPolicy[]; timeout?: number; alwaysLoad?: boolean };   // L1205
export declare type McpSdkServerConfig   = { type: 'sdk'; name: string; timeout?: number; tools?: McpServerToolPolicy[] };   // L1222
export declare type McpSdkServerConfigWithInstance = McpSdkServerConfig & { instance: McpServer };   // L1241 (what createSdkMcpServer returns)
export declare type McpServerConfig = McpStdioServerConfig | McpSSEServerConfig | McpHttpServerConfig | McpSdkServerConfigWithInstance;   // L1248
export declare type McpClaudeAIProxyServerConfig = { type: 'claudeai-proxy'; url: string; id: string; timeout?: number };   // L1195 — how connectors appear in McpServerStatus.config
export declare type McpServerToolPolicy = { name: string; permission_policy?: 'always_allow' | 'always_ask' | 'always_deny'; org_max_permission?: 'allow' | 'ask' | 'blocked' };   // L1326

export declare function createSdkMcpServer(_options: { name: string; version?: string; instructions?: string; tools?: Array<SdkMcpToolDefinition<any>>; alwaysLoad?: boolean; timeout?: number }): McpSdkServerConfigWithInstance;   // L633–664
export declare function tool<Schema extends AnyZodRawShape>(_name: string, _description: string, _inputSchema: Schema,
    _handler: (args: InferShape<Schema>, extra: unknown) => Promise<CallToolResult>,
    _extras?: { annotations?: ToolAnnotations; searchHint?: string; alwaysLoad?: boolean }): SdkMcpToolDefinition<Schema>;   // L10079
```

- `CallToolResult` (MCP SDK 1.32.2 `types.d.ts` L2501): `{ content: ({type:'text'; text} | {type:'image'; data; mimeType} | {type:'resource_link'; …} | …)[]; structuredContent?; isError?: boolean; _meta? }`. `ToolAnnotations` = `{ title?, readOnlyHint?, destructiveHint?, idempotentHint?, openWorldHint? }` (L2361).
- `timeout` on any server: "Per-server tool-call timeout in milliseconds … Values below 1000ms are ignored (falls through to MCP_TOOL_TIMEOUT or the default)" — default is "effectively unbounded" (`createSdkMcpServer` JSDoc).
- `alwaysLoad: true`: "all tools from this server are always included in the prompt and never deferred behind tool search … true also blocks startup until the server is connected (capped at the standard 5s connect timeout)" (L1374–1386). Without it MCP tools are deferred behind `ToolSearch`: PROBE2's init `tools` contained **no** `mcp__*` names and the model listed `[]` when asked for its MCP tools.
- Policy on `sdk` servers: "`always_allow` and `org_max_permission` are ignored on sdk servers; grant allows with `allowedTools` or `canUseTool`" (L1229–1237). `always_ask` forces a prompt even if allowed; `always_deny` denies.
- Tool wire names are `mcp__<serverKey>__<toolName>` ("Wire name, e.g. "mcp__linear__create_issue"" — `SDKContextUsage.mcp_tools` L3900). For `createSdkMcpServer` the key you register in `mcpServers` must equal the `name` you gave the server (`McpServerProvenance` JSDoc L1253: "for `source: "sdk"`, exactly the name the SDK host registered").
- An in-process server is per `query()`/per process: tool handlers that need the thread id should be created by a factory per thread (§11d).
- Elicitation (`onElicitation`, L1522): connectors reporting `needs-auth` may ask via URL mode (`request.mode === 'url'`, `request.url`); return `{ action: 'accept' }` after opening the URL (pattern from `Options.onElicitation` JSDoc).

## 9. `AgentDefinition` (L38–112)

```ts
export declare type AgentDefinition = {
    description: string; prompt: string;
    tools?: string[]; disallowedTools?: string[];
    model?: string;                     // 'fable' | 'opus' | 'sonnet' | 'haiku' | full id | 'inherit'
    mcpServers?: AgentMcpServerSpec[];  // string | Record<string, McpServerConfigForProcessTransport>
    skills?: string[]; initialPrompt?: string; maxTurns?: number; autoCompactWindow?: number;
    background?: boolean; omitClaudeMd?: boolean; memory?: 'user' | 'project' | 'local';
    effort?: EffortLevel | number; permissionMode?: PermissionMode;
    observer?: string; observerMessage?: string; criticalSystemReminder_EXPERIMENTAL?: string;
};
```
Pass as `options.agents = { researcher: {...} }`; the model invokes them through the `Agent` tool; their messages arrive with `parent_tool_use_id` set and `agent_id`/`subagent_type` (L3754–3766).

## 10. Session helpers (local JSONL transcripts)

```ts
listSessions(opts?: { dir?: string; limit?; offset?; includeWorktrees?; includeProgrammatic?; sessionStore? }): Promise<SDKSessionInfo[]>   // L1124; SDKSessionInfo L6096: { sessionId, summary, lastModified, fileSize?, customTitle?, firstPrompt?, gitBranch?, cwd?, tag?, createdAt? }
getSessionInfo(sessionId, { dir? }): Promise<SDKSessionInfo | undefined>     // L890
getSessionMessages(sessionId, { dir?, limit?, offset?, includeSystemMessages? }): Promise<SessionMessage[]>  // L920; SessionMessage L6766 { type: 'user'|'assistant'|'system'; uuid; session_id; message; parent_tool_use_id; parent_agent_id }
forkSession(sessionId, { dir?, upToMessageId?, title? }): Promise<{ sessionId }>   // L856
renameSession(sessionId, title, { dir? }) / tagSession(sessionId, tag | null) / deleteSession(sessionId)   // L3333 / L10010 / L690
```
Transcripts live under `~/.claude/projects/<dir>/<sessionId>.jsonl`, subagents under `<sessionId>/subagents/agent-<id>.jsonl` (`listSubagents` JSDoc L1170–1178). Pass `dir: "~/Maeve"` (the `cwd` you run with) to list only Maeve's sessions.

## 11. Recipes (verified under `bun` unless marked inferred; the recipe code below, with Maeve-side symbols stubbed, type-checks as one file with `tsc 5.9.3` against the installed types — `scratchpad/sdkprobe/typecheck.ts`, exit 0)

### (a) Long-lived streaming session with a push queue, resume on restart, interrupt

Verified by PROBE4 (two queued turns answered `ONE`/`TWO`, each `result.user_message_uuid` equal to the uuid pushed, then the
same `session_id` resumed and answered "ONE, TWO").

```ts
// server/agent/thread.ts
import { query, type Options, type Query, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

/** Unbounded push queue as an AsyncIterable. Ending it closes the CLI's stdin, so never end the main thread's. */
export class Inbox implements AsyncIterable<SDKUserMessage> {
  #buf: SDKUserMessage[] = []; #wake: (() => void) | null = null; #closed = false;
  push(m: SDKUserMessage) { this.#buf.push(m); this.#wake?.(); this.#wake = null; }
  close() { this.#closed = true; this.#wake?.(); this.#wake = null; }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      if (this.#buf.length) { yield this.#buf.shift()!; continue; }
      if (this.#closed) return;
      await new Promise<void>(r => { this.#wake = r; });
    }
  }
}

export function userMessage(text: string, images: { mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif"; base64: string }[] = []): SDKUserMessage {
  return {
    type: "user", uuid: crypto.randomUUID(), session_id: "", parent_tool_use_id: null,
    message: { role: "user", content: [
      { type: "text", text },
      ...images.map(i => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mediaType, data: i.base64 } })),
    ] },
  };
}

export class Thread {
  readonly inbox = new Inbox();
  readonly q: Query;
  sessionId?: string;
  constructor(readonly id: string, opts: { resume?: string; options: Options; onMessage: (m: SDKMessage) => void; onExit: (err?: unknown) => void }) {
    this.sessionId = opts.resume;
    this.q = query({ prompt: this.inbox, options: { ...opts.options, resume: opts.resume } });   // resume: undefined => new session
    void this.#pump(opts.onMessage, opts.onExit);
  }
  async #pump(onMessage: (m: SDKMessage) => void, onExit: (err?: unknown) => void) {
    try {
      for await (const m of this.q) {
        if (m.type === "system" && m.subtype === "init") this.sessionId = m.session_id;   // persist: sessions table
        onMessage(m);
      }
      onExit();                       // inbox was closed and the run finished
    } catch (err) { onExit(err); }    // CLI exited/crashed: recreate with { resume: this.sessionId }
  }
  /** Queue a turn; safe mid-turn (the CLI queues it: result.queued_turn_count). Returns the uuid echoed on replies. */
  send(text: string, images?: Parameters<typeof userMessage>[1]): string { const m = userMessage(text, images); this.inbox.push(m); return m.uuid!; }
  /** Stop button. Interrupted turn ends with result.terminal_reason 'aborted_streaming' | 'aborted_tools' (DOCS2). */
  stop() { return this.q.interrupt(); }
  end() { this.inbox.close(); }      // graceful: finish current run, then exit
  kill() { this.q.close(); }         // immediate
}
```

Notes: `interrupt()` alone leaves already-queued user sends to run (`still_queued`); the runtime also accepts an
undocumented `interrupt({ cancelQueued: true })` (`sdk.mjs`: `async interrupt(e){ … e?.cancelQueued===!0 && { cancel_queued: !0 } }`),
honoured by this CLI (`interrupt_cancel_queued_v1` in PROBE5 `capabilities`) — the typed signature has no parameter, so
either call it through a cast or simply drop Maeve's own pending sends on Stop. Restart: on `onExit(err)` back off and
`new Thread(id, { resume: sessionId, … })` — the init message then reports the **same** `session_id` (PROBE4 `same: true`).
Use `forkSession: true` only to branch (new id, DOCS2 "Fork and resume").

Shared options for Maeve threads:

```ts
import { homedir } from "node:os";
const HOME = homedir();
const { ANTHROPIC_API_KEY: _drop, ...baseEnv } = process.env;          // never let an API key override the claude.ai login

export function maeveOptions(threadId: string): Options {
  return {
    cwd: `${HOME}/Maeve`,
    settingSources: ["user", "project"],       // 'user' carries the claude.ai connectors (PROBE5); 'project' loads ~/Maeve/CLAUDE.md + .claude/skills
    systemPrompt: { type: "preset", preset: "claude_code", append: MAEVE_PERSONA, snapshot: true },
    permissionMode: "default",
    canUseTool: makeCanUseTool(threadId),      // §11b
    hooks: maeveHooks(threadId),               // §11c
    mcpServers: { maeve: makeMaeveServer(threadId), browser: BROWSER_MCP, apple: makeAppleServer(threadId) },   // §11d/e
    allowedTools: ["mcp__maeve__*", "Read", "Glob", "Grep", "WebFetch", "WebSearch"],   // auto-allow reads + Maeve UI tools; everything else -> canUseTool
    includePartialMessages: true,
    effort: settings.effort,                   // 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined (CLI default)
    env: { ...baseEnv, CLAUDE_AGENT_SDK_CLIENT_APP: "maeve/0.1.0" },
    stderr: line => log.debug("claude", line),
    title: threadId === "main" ? "Maeve" : `Maeve side chat ${threadId}`,
  };
}
```

### (b) `canUseTool` approval bridge resolved by an external decision (WebSocket / app)

```ts
import type { CanUseTool, PermissionResult, PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";

type Pending = { threadId: string; toolName: string; input: Record<string, unknown>; suggestions?: PermissionUpdate[]; resolve: (r: PermissionResult) => void };
const pending = new Map<string, Pending>();            // keyed by toolUseID (unique per tool call, L310–314)

export const makeCanUseTool = (threadId: string): CanUseTool => async (toolName, input, opts) => {
  const d = policy.decide({ threadId, toolName, input, mcpServer: opts.mcpServer, suggestions: opts.suggestions });   // ARCHITECTURE "Approval gate"; returns allow | deny | ask
  if (d.kind === "allow") return { behavior: "allow", updatedInput: input };                        // e.g. source === 'sdk', browser navigate/snapshot, allowlisted Bash, stored "always" rule
  if (d.kind === "deny")  return { behavior: "deny", message: d.reason };
  return new Promise<PermissionResult>(resolve => {
    const id = opts.toolUseID;
    pending.set(id, { threadId, toolName, input, suggestions: opts.suggestions, resolve });
    db.insertApproval({ id, threadId, toolName, input, title: opts.title, displayName: opts.displayName, description: opts.description, agentId: opts.agentID });
    ws.broadcast({ type: "approval", id, threadId, toolName, input, title: opts.title, displayName: opts.displayName, description: opts.description,
                   canAlways: !opts.suppressAlwaysAllowRule && (opts.suggestions?.length ?? 0) > 0, defaultToNo: opts.defaultToNo === true });
    opts.signal.addEventListener("abort", () => {                      // turn interrupted / CLI gone: never leave the promise hanging
      if (pending.delete(id)) resolve({ behavior: "deny", message: "Cancelled" });
    }, { once: true });
  });
};

/** Called from POST /approvals/:id { decision: 'once' | 'always' | 'deny', note? } */
export function decideApproval(id: string, decision: "once" | "always" | "deny", note?: string): boolean {
  const p = pending.get(id); if (!p) return false; pending.delete(id);
  if (decision === "deny") p.resolve({ behavior: "deny", message: note ? `The owner declined: ${note}` : "The owner declined this action.", decisionClassification: "user_reject" });
  else if (decision === "always") {
    rules.save(p.threadId, p.toolName, p.input);                       // Maeve's own rule store (tool + site), consulted by policy.decide()
    p.resolve({ behavior: "allow", updatedInput: p.input, updatedPermissions: p.suggestions ?? [], decisionClassification: "user_permanent" });   // suggestions also stop CLI re-asks (destination chosen by the CLI, often 'localSettings' -> ~/Maeve/.claude/settings.local.json)
  } else p.resolve({ behavior: "allow", updatedInput: p.input, decisionClassification: "user_temporary" });
  return true;
}
```

Facts the deck must respect: a blocked tool blocks **its turn** — "Maeve keeps working on other things" is only true for
parallel tool calls in the same assistant message, other threads, and background sessions (inferred from the single-turn
loop; the type gives no park deadline). Approvals survive a reconnect: `reinitialize()` redelivers pending
`can_use_tool` requests ("callbacks should be idempotent per request_id", L3046–3068).

### (c) PreToolUse / PostToolUse hooks for audit + browser URL extraction

```ts
import type { HookCallback, HookCallbackMatcher, HookEvent } from "@anthropic-ai/claude-agent-sdk";

function textOf(resp: unknown): string {          // MCP tool_response is unknown-typed: handle string | CallToolResult | block[] (inferred)
  if (typeof resp === "string") return resp;
  const blocks = Array.isArray(resp) ? resp : (resp as { content?: unknown })?.content;
  return Array.isArray(blocks) ? blocks.filter((b: any) => b?.type === "text").map((b: any) => String(b.text)).join("\n") : JSON.stringify(resp ?? "");
}
// Playwright MCP writes these lines into every action/snapshot response (PW-CORE coreBundle.js: `- Page URL: ${tab2.url}`, `- Page Title: ${tab2.title}`)
const PAGE_URL = /^- Page URL: (\S+)/m, PAGE_TITLE = /^- Page Title: (.*)$/m;

export const auditHook = (threadId: string): HookCallback => async (input) => {
  switch (input.hook_event_name) {
    case "PreToolUse":
      db.auditStart({ threadId, toolUseId: input.tool_use_id, tool: input.tool_name, server: input.mcp_server?.name, source: input.mcp_server?.source,
                      input: input.tool_input, agentId: input.agent_id, sessionId: input.session_id, at: Date.now() });
      return {};                                   // {} = no opinion. 'allow' here would SKIP canUseTool (§7); 'deny' blocks with permissionDecisionReason
    case "PostToolUse": {
      db.auditEnd(input.tool_use_id, { response: input.tool_response, durationMs: input.duration_ms });
      if (input.tool_name.startsWith("mcp__browser__")) {
        const t = textOf(input.tool_response);
        const url = PAGE_URL.exec(t)?.[1], title = PAGE_TITLE.exec(t)?.[1];
        if (url) { browserState.set(threadId, { url, title }); ws.broadcast({ type: "browser_status", threadId, url, title, host: new URL(url).hostname }); }
      }
      return {};
    }
    case "PostToolUseFailure":
      db.auditEnd(input.tool_use_id, { error: input.error, interrupted: input.is_interrupt, durationMs: input.duration_ms });
      return {};
    default: return {};
  }
};

export const maeveHooks = (threadId: string): Partial<Record<HookEvent, HookCallbackMatcher[]>> => ({
  PreToolUse:         [{ hooks: [auditHook(threadId)] }],          // no matcher = every tool (built-in and mcp__*)
  PostToolUse:        [{ hooks: [auditHook(threadId)] }],
  PostToolUseFailure: [{ hooks: [auditHook(threadId)] }],
  StopFailure:        [{ hooks: [async i => { if (i.hook_event_name === "StopFailure") ws.broadcast({ type: "turn_failed", threadId, error: i.error }); return {}; }] }],   // error: SDKAssistantMessageError
});
```
The last page URL per thread also feeds `policy.decide()` for browser clicks (ARCHITECTURE: "browser click/press whose
element text or page URL matches …"): `browser_click.input.element` is the human-readable element description, `target`
the ref (PW-README `browser_click` params).

### (d) In-process MCP server with zod tools

```ts
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

export function makeMaeveServer(threadId: string) {
  return createSdkMcpServer({
    name: "maeve",                                 // must equal the mcpServers key -> tools are mcp__maeve__<name>
    version: "1.0.0",
    instructions: "UI tools of the Maeve app. Call show_products for shopping results, publish_artifact after writing files under ~/Maeve/artifacts/<id>/, and request_approval before any purchase, booking or send.",
    alwaysLoad: true,                               // keep these out of ToolSearch deferral (PROBE2 showed deferred MCP tools are invisible until searched)
    timeout: 120_000,
    tools: [
      tool("show_products", "Show a product grid card in the chat", {
        title: z.string().optional(),
        products: z.array(z.object({ name: z.string(), price: z.string(), url: z.string().url(), image: z.string().url().optional(), merchant: z.string().optional(), rating: z.number().min(0).max(5).optional() })).min(1).max(12),
      }, async ({ title, products }) => {
        const card = cards.insert(threadId, { kind: "products", title, products });
        return { content: [{ type: "text", text: `Shown ${products.length} products as card ${card.id}. Buttons send chat intents like "Buy <name>".` }] };
      }, { annotations: { readOnlyHint: true } }),

      tool("request_approval", "Ask the owner to approve an order/booking/send before doing it", {
        summary: z.string(), merchant: z.string().optional(), total: z.string().optional(), items: z.array(z.string()).default([]), payment_hint: z.string().optional(),
      }, async (a) => {
        const ok = await approvals.ask(threadId, { kind: "checkout", ...a });    // same deck as canUseTool (§11b); resolves on owner tap
        return { content: [{ type: "text", text: ok ? "APPROVED by the owner." : "DENIED by the owner. Do not proceed." }], isError: !ok };
      }, { annotations: { destructiveHint: true, title: "Request approval" } }),

      tool("remember", "Append a durable memory note", { file: z.enum(["profile", "preferences", "people", "routines", "projects"]), note: z.string().min(1) },
        async ({ file, note }) => { await Bun.write(`${HOME}/Maeve/memory/${file}.md`, `${await Bun.file(`${HOME}/Maeve/memory/${file}.md`).text().catch(() => "")}\n- ${note}\n`);
                                     return { content: [{ type: "text", text: `Remembered in ${file}.md` }] }; }),
    ],
  });
}
// options.mcpServers = { maeve: makeMaeveServer(threadId) }; options.allowedTools includes "mcp__maeve__*" (sdk servers cannot be allowed via tools policy, L1229)
```
Handler signature: `(args: InferShape<Schema>, extra: unknown) => Promise<CallToolResult>` (L10079). A schema that cannot
convert to JSON Schema is dropped with warning `CLAUDE_SDK_MCP_TOOL_SCHEMA_UNCONVERTIBLE` (L625–631).

### (e) `@playwright/mcp` over stdio — persistent profile, headed

```ts
import type { McpStdioServerConfig, McpHttpServerConfig } from "@anthropic-ai/claude-agent-sdk";

export const BROWSER_MCP: McpStdioServerConfig = {
  type: "stdio",
  command: "npx",                                // or "bunx"; the CLI spawns it with this env
  args: ["-y", "@playwright/mcp@0.0.83",
    "--user-data-dir", `${HOME}/Maeve/browser-profile`,   // persistent profile: "All the logged in information will be stored in the persistent profile" (PW-README)
    "--output-dir", `${HOME}/Maeve/artifacts/browser`,    // auto-named screenshots/PDFs; explicit filenames resolve against the workspace root
    "--viewport-size", "1280x800",
    "--caps", "vision,pdf",                                // 0.0.83 --help: "possible values: vision, pdf, devtools"
    "--save-session",                                      // session-<ts>/session.md in output dir (audit copy)
    // headed is the default ("run browser in headless mode, headed by default"); do NOT pass --isolated (profile kept in memory only)
    // default browser = Google Chrome stable channel (PW-CORE: `channel = "chrome"`); --browser accepts chrome | firefox | webkit | msedge (0.0.83 --help)
  ],
  env: { ...baseEnv as Record<string, string> },
  timeout: 120_000,
  alwaysLoad: true,
};
```

**Profile lock (changes the architecture, §14):** "A persistent profile can only be used by one browser instance at a
time, so concurrent MCP clients sharing the same workspace will conflict. To run several clients in parallel, start each
additional client with `--isolated` or point it at a distinct `--user-data-dir`" (PW-README, User profile). Maeve runs
several sessions at once (main, side chats, background goals), each `query()` would spawn its own stdio server on the same
profile. Run **one** standalone Playwright MCP as a long-lived child of Maeve Core and hand every session the HTTP endpoint:

```ts
// boot: one browser server for all sessions (PW-README "Standalone MCP server": --port enables HTTP; endpoint is /mcp)
Bun.spawn(["npx", "-y", "@playwright/mcp@0.0.83", "--port", "8931", "--host", "127.0.0.1",
  "--user-data-dir", `${HOME}/Maeve/browser-profile`, "--output-dir", `${HOME}/Maeve/artifacts/browser`,
  "--viewport-size", "1280x800", "--caps", "vision,pdf", "--shared-browser-context"], { stdout: "inherit", stderr: "inherit" });
export const BROWSER_MCP_HTTP: McpHttpServerConfig = { type: "http", url: "http://127.0.0.1:8931/mcp", timeout: 120_000, alwaysLoad: true };
```
`--shared-browser-context`: "reuse the same browser context between all connected HTTP clients" (PW-README). The headed
window needs a GUI session: run Maeve Core as a per-user LaunchAgent, not a LaunchDaemon (inferred from macOS, not from docs).

### (f) Structured output for background runs (goals, ideas, reflection)

```ts
import { z } from "zod";
const GoalRun = z.object({ progress: z.string(), surface: z.boolean(), message: z.string(), next_run_minutes: z.number().int().min(0).nullable(), steps: z.array(z.object({ title: z.string(), done: z.boolean() })) });
const schema = z.toJSONSchema(GoalRun, { target: "draft-7" });          // zod 4; "the draft-07 target the SDK expects" (DOCS2)

export async function runGoal(goal: Goal) {
  let out: z.infer<typeof GoalRun> | undefined; let sessionId = goal.sessionId;
  try {
    for await (const m of query({
      prompt: `Work on goal "${goal.title}". Plan: ${JSON.stringify(goal.steps)}. Report progress as the structured output.`,
      options: { ...maeveOptions(`goal:${goal.id}`), resume: goal.sessionId, outputFormat: { type: "json_schema", schema },
                 maxTurns: 30, maxBudgetUsd: 2, title: `Goal: ${goal.title}`,
                 permissionPrompts: proactivity === "unattended" ? "none" : "host" },   // 'none' = anything that would prompt is denied, canUseTool never called (L2058)
    })) {
      if (m.type === "system" && m.subtype === "init") sessionId = m.session_id;
      if (m.type === "result") {
        if (m.subtype === "success") { const p = GoalRun.safeParse(m.structured_output); if (p.success) out = p.data; }
        else db.goalRunFailed(goal.id, m.subtype, m.errors);           // 'error_max_turns' | 'error_max_budget_usd' | 'error_max_structured_output_retries' | 'error_during_execution'
      }
    }
  } catch (err) { /* "A single-shot query() throws after yielding an error result" (DOCS2) */ db.goalRunFailed(goal.id, "thrown", [String(err)]); }
  db.saveGoalSession(goal.id, sessionId);
  if (out?.surface) notifyOwner(out.message);
  return out;
}
```

### (g) Reading the init message: `session_id`, `mcp_servers` (connectors), `apiKeySource`

```ts
for await (const m of q) {
  if (m.type === "system" && m.subtype === "init") {
    db.saveSession(threadId, m.session_id);
    const connectors = m.mcp_servers.filter(s => s.source === "claudeai");        // [{ name: "claude.ai Gmail", status: "pending" | "needs-auth" | "connected" | "failed" | "disabled", source: "claudeai" }]
    ws.broadcast({ type: "connectors", items: m.mcp_servers, apiKeySource: m.apiKeySource /* 'none' = claude.ai login */, model: m.model, version: m.claude_code_version, capabilities: m.capabilities ?? [] });
  }
}
// later, for tool lists and auth state: const status = await q.mcpServerStatus();  // McpServerStatus[] with tools[] once 'connected'
// account: const { account } = await q.initializationResult();  // { email?, organization?, subscriptionType?, apiProvider? }
```
Measured on this Mac (PROBE1/2/5): `apiKeySource: "none"`, `model: "claude-fable-5-1"`, `claude_code_version: "2.1.310"`,
`permissionMode: "default"`, six connectors `claude.ai Claude Docs | Higgsfield | Canva | Google Drive | Gmail | Google Calendar`
(`pending` or `needs-auth`), `capabilities: [interrupt_receipt_v1, interrupt_cancel_queued_v1, interrupt_send_now_v1, interrupt_requeue_taken_v1, msg_lifecycle_v1, request_marker_lists_v1, lifecycle_wakeup_source_v1, sdk_mcp_tools_list_changed, sdk_mcp_manifests, mcp_read_resource_v1, mcp_tool_ui_meta_v1, ui_surface_v1, prompts_screened_v1, mcp_call_result_not_for_model_v1]`.
Connectors are `pending` at init (MCP startup is non-blocking) and their tools are deferred behind ToolSearch, so the init
`tools` list has no `mcp__*` entries (PROBE2). Exact connector tool wire names: read `mcpServerStatus()[i].tools[].name`
rather than guessing (server names contain spaces: `"claude.ai Gmail"`).

### (h) Running under Bun, and which `claude` binary runs

- **The SDK does not use the owner's `~/.local/bin/claude`.** With `pathToClaudeCodeExecutable` unset it resolves the native
  binary from the platform optional dependency `@anthropic-ai/claude-agent-sdk-darwin-arm64@0.3.310/claude` next to `sdk.mjs`
  (`pkg/package.json` `optionalDependencies`; `sdk.mjs`: "Native CLI binary for ${process.platform}-${process.arch} not found.
  Reinstall @anthropic-ai/claude-agent-sdk without --omit=optional, or set options.pathToClaudeCodeExecutable."). Installed
  here by `bun install` (sdkprobe `node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude`, Mach-O arm64, same size
  as `~/.local/share/claude/versions/2.1.310`). Login state is shared (same Keychain/`~/.claude`), so "verify `claude` login"
  in install.sh is still right; the binary version is pinned by the npm package (`manifest.json` `sdkCompat.testedWrapperVersions`).
- `executable` default = `process.versions.bun !== undefined ? "bun" : "node"` (`sdk.mjs` `getDefaultExecutable()`/`al()`), but
  it is only used when the executable path ends in `.js/.mjs/.ts/.tsx/.jsx` (`sdk.mjs` `FYe`): `command = isNative ? path : executable;
  args = isNative ? [...executableArgs, ...cliArgs] : [...executableArgs, path, ...cliArgs]`. With the native binary, `executable` is irrelevant.
- Env the SDK adds: `CLAUDE_CODE_ENTRYPOINT=sdk-ts` if unset, deletes `NODE_OPTIONS`; `DEBUG_CLAUDE_AGENT_SDK=1` turns on debug (`sdk.mjs`).
- All six probes ran with `bun <file>.ts` from a `bun init` project (`sdkprobe/package.json`): no Node shim needed.
- `bun build --compile`: `import binPath from '@anthropic-ai/claude-agent-sdk-darwin-arm64/claude' with { type: 'file' }` +
  `extractFromBunfs(binPath)` → `pathToClaudeCodeExecutable` (`pkg/README.md` "Compiled binaries").
- To pin the owner's install instead: `pathToClaudeCodeExecutable: `${HOME}/.local/bin/claude``.

### (i) Gotchas — see §12.

## 12. Gotchas

1. **Result subtypes.** `SDKResultError.subtype` ∈ `error_during_execution | error_max_turns | error_max_budget_usd | error_max_structured_output_retries` (L5935). `success` with `is_error: true` means the turn ended on an API error and `result` holds the error text (L5985–5994). One-shot `query()` **throws** after yielding an error result (DOCS2); streaming sessions keep going. Check `terminal_reason` (`'max_turns'`, `'budget_exhausted'`, `'aborted_streaming'`, `'api_error'`, …).
2. **Assistant-level errors.** `SDKAssistantMessage.error?: SDKAssistantMessageError` = `'authentication_failed' | 'oauth_org_not_allowed' | 'account_on_hold' | 'verification_required' | 'billing_error' | 'rate_limit' | 'overloaded' | 'invalid_request' | 'model_not_found' | 'server_error' | 'unknown' | 'max_output_tokens' | 'cloud_credential_error'` (L3777). Retries show up first as `system/api_retry` with the same `error` field and `retry_delay_ms` (L3666); `StopFailure` hooks get it too (L9902). Map `rate_limit` + `rate_limit_event.rate_limit_info.status === 'rejected'` (with `resetsAt`, `rateLimitType`) to a "usage limit reached" card; `USAGE_LIMIT_ERROR_PREFIXES` (`"You've hit your"`, `"You've reached your"`, …) classify the result text; `authentication_failed` → "open Terminal and run `claude` to log in again".
3. **`maxTurns` on the main thread ends the session** with `error_max_turns`; use it only for background runs. `maxBudgetUsd` likewise (the cost is an estimate — the Max plan is not billed per token, but the guard still fires).
4. **Ending the input iterable ends the process** (stdin EOF after the run; `sdk.mjs` `streamInput`). Keep the main thread's `Inbox` open forever; use `q.close()` to stop.
5. **`interrupt()` leaves queued sends** (`still_queued`); the undocumented `{ cancelQueued: true }` or your own queue flush handles "Stop means stop". Interrupted assistant messages carry `aborted: true` and may end mid-word (L3736).
6. **`canUseTool` fail-closed contract**: never return `null`; resolve on `signal` abort; `default` mode without a callback denies; `allowedTools` bypass the callback entirely (hooks still fire — that is what the audit trail is for).
7. **`settingSources` default is ALL sources**, not none (L2316 JSDoc). `['project']` alone **drops the claude.ai connectors** (PROBE3 `mcp_servers: []`), `['user']` or `['user','project']` keep them (PROBE5). Trade-off: `user` also loads the owner's `~/.claude/settings.json` hooks, permissions, plugins and skills into Maeve's sessions (PROBE3 → 4 plugins / 56 commands; PROBE6 with `user` → 10 plugins / 102 commands). `strictMcpConfig: true` removes the connectors too (PROBE6) — do not use it. The `Settings` flag layer (`options.settings`) can override individual user keys (`enabledPlugins`, `disableAllHooks`, `permissions`) — effect on connectors untested.
8. **`disableClaudeAiConnectors` is a `Settings` key**, not an `Options` key (L7245); default off, any-source-true disables.
9. **MCP tools are deferred behind ToolSearch by default** (no `mcp__*` in init `tools`, PROBE2). Set `alwaysLoad: true` on Maeve's in-process server and the browser server so they are in the prompt from turn 1; `alwaysLoad` on a stdio/http server blocks startup up to 5 s until connected (L1383–1386).
10. **In-process server tools cannot be pre-allowed by `tools` policy** on sdk servers (L1229); use `allowedTools: ["mcp__maeve__*"]` or allow in `canUseTool` when `opts.mcpServer?.source === 'sdk'`.
11. **`includePartialMessages`**: one `stream_event` per API event; the complete `assistant` message still follows per content block, with `stop_reason: null` until the `result` (L3684–3687). Render text from `content_block_delta.delta.text_delta`; tool-use inputs stream as `input_json_delta`.
12. **`result` is the turn-complete signal but not the last frame**: `prompt_suggestion`, `task_notification`, `session_state_changed: 'idle'` can follow (DOCS3 "Message types"; the SDK itself waits for `idle`). Never `break` on `result` in streaming mode.
13. **Several sends close together run as one turn** whose `user_message_uuid` is the *last* member's; `user_message_uuids` lists all (L3703–3710). Correlate by searching your uuid in that list.
14. **`env` replaces the whole subprocess env** (L1698): always spread `process.env`; strip `ANTHROPIC_API_KEY` so `apiKeySource` stays `'none'` (claude.ai login).
15. **`systemPrompt.append` is recorded with `snapshot: true`** (the default when omitted): changing the persona text does not take effect on a resumed session until compaction or a new session (L2420–2460). Persona changes → start a fresh session (or `snapshot: false` and accept cache misses).
16. **Permission mode default is not `default`**: omit `permissionMode` and the CLI may start in `auto` (L2024–2031). Always pass `'default'`.
17. **Thinking/effort**: `effort` is a CLI flag (`--effort`); `applyFlagSettings({ effortLevel: 'high' })` changes it mid-session; `Settings.effortLevel` excludes `'max'` ("session-only", L3031–3033). `init.effort` reports the level that will be sent (`null` when none).
18. **Subagent frames** have `parent_tool_use_id !== null` and `agent_id`; hide them from the main transcript, show them in the tool-activity line.
19. **Hook timeouts**: `HookCallbackMatcher.timeout` is in **seconds** (L993); `createSdkMcpServer.timeout` and MCP server `timeout` are in **milliseconds** (≥1000).
20. **Playwright profile lock**: one browser instance per `--user-data-dir` (PW-README) → one shared HTTP Playwright server (§11e).
21. **Playwright default browser is Google Chrome** (`channel = "chrome"`, PW-CORE); if Chrome is missing, `npx @playwright/mcp install-browser` / `--browser msedge` / `--executable-path`. Headed by default; `--headless` only for tests.
22. **`timeout` (macOS)**: there is no `timeout(1)` on macOS — the probes failed with "command not found: timeout" until run bare; scripts should use Bun timers instead.

## 13. Appendix — `@playwright/mcp@0.0.83` quick reference

CLI flags (PW-README table / `--help`; every flag has an env twin `PLAYWRIGHT_MCP_*`):

| Flag | Meaning |
|---|---|
| `--browser <chrome\|firefox\|webkit\|msedge>` | browser or chrome channel (0.0.83 help); default Chromium with `channel = "chrome"` (PW-CORE) |
| `--user-data-dir <path>` | "path to the user data directory. If not specified, a temporary directory will be created" — Maeve: `~/Maeve/browser-profile` |
| `--headless` | "run browser in headless mode, headed by default" |
| `--isolated` | "keep the browser profile in memory, do not save it to disk" (not for Maeve) |
| `--storage-state <path>` | cookies/localStorage file for isolated sessions |
| `--output-dir <path>` | auto-named outputs (screenshots `page-<ts>.png`, PDFs, session logs) |
| `--viewport-size "1280x720"` | viewport |
| `--save-session` | "save the Playwright MCP session into the output directory" (`session-<ts>/session.md`, CTX7-PW) |
| `--caps <list>` | extra tool groups: `vision, pdf, devtools` (0.0.83 help); README sections also show `config, network, storage, testing` |
| `--port <n>` / `--host <h>` | HTTP transport at `http://host:port/mcp`; `--shared-browser-context` shares one context across HTTP clients |
| `--timeout-action 5000` / `--timeout-navigation 60000` / `--timeout-settle 500` | timeouts (ms) |
| `--idle-timeout <ms>` | close browser after inactivity ("never for headed ones") |
| `--allowed-origins` / `--blocked-origins` | request filters ("does not serve as a security boundary") |
| `--image-responses allow\|omit\|only`, `--snapshot-mode full\|none`, `--snapshot-boxes`, `--console-level`, `--device`, `--mobile`, `--proxy-server`, `--secrets <dotenv>`, `--init-page`, `--init-script`, `--grant-permissions`, `--executable-path`, `--cdp-endpoint`, `--extension`, `--config <json>` | as named |

Tools (PW-README generated section; wire names in Maeve are `mcp__browser__<name>`):

- Core: `browser_click` (`target`, `element?`, `doubleClick?`, `button?`, `modifiers?`), `browser_type` (`target`, `text`, `submit?`, `slowly?`), `browser_press_key` (`key`), `browser_hover`, `browser_drag`, `browser_drop`, `browser_select_option` (`values[]`), `browser_fill_form` (`fields[]`), `browser_file_upload` (`paths[]`), `browser_handle_dialog` (`accept`, `promptText?`), `browser_navigate` (`url`), `browser_navigate_back`, `browser_snapshot` (`target?`, `filename?`, `depth?`, `boxes?`; read-only), `browser_find` (`text|regex`; read-only), `browser_take_screenshot` (`type?`, `filename?`, `fullPage?`, `scale?`; read-only), `browser_wait_for` (`time?` ≤30 s, `text?`, `textGone?`), `browser_evaluate` (`function`), `browser_run_code_unsafe` (RCE-equivalent — put in Maeve's deny list), `browser_console_messages`, `browser_network_requests` / `browser_network_request`, `browser_resize`, `browser_emulate_media`, `browser_close`.
- Tabs: `browser_tabs` (`action`, `index?`, `url?`).
- Opt-in caps: `config` → `browser_get_config`; `network` → `browser_network_state_set`, `browser_route`, `browser_route_list`, `browser_unroute`; `storage` → `browser_cookie_*`, `browser_localstorage_*`, `browser_sessionstorage_*`, `browser_storage_state`, `browser_set_storage_state`; `devtools` → `browser_annotate`, `browser_highlight`, `browser_hide_highlight`, …; `vision` (coordinate-based), `pdf`, `testing`.
- Every action response includes a `### Page state` block with `- Page URL: …` / `- Page Title: …` / `- Page Snapshot:` (PW-CORE; `playwright/lib/mcp/test/browserBackend.js` L85–96 has the same lines) — the hook in §11c parses it.
- Profile paths when `--user-data-dir` is omitted: macOS `~/Library/Caches/ms-playwright/mcp-{channel}-{workspace-hash}` (PW-README).

## 14. What this changes in `docs/ARCHITECTURE.md`

| ARCHITECTURE.md says | SDK fact | Change |
|---|---|---|
| `settingSources ['project']` + "claude.ai connectors … auto-connect" | `['project']` → `mcp_servers: []` (PROBE3); `['user','project']` → six connectors (PROBE5) | use `settingSources: ["user", "project"]` and accept (or override via `settings`) the owner's user-level plugins/hooks |
| "`disableClaudeAiConnectors` stays false" | not an `Options` key; `Settings.disableClaudeAiConnectors` (L7245), default off | nothing to pass; document the Settings toggle for Settings → Connectors "off" |
| `browser`: `@playwright/mcp` over stdio per session with `--user-data-dir ~/Maeve/browser-profile` | one browser instance per persistent profile (PW-README) | one shared Playwright MCP over HTTP (`--port 8931 --shared-browser-context`), `type: 'http'` in every session |
| "Pending approvals are queued … Maeve keeps working on other things while one waits" | a pending `canUseTool` blocks that turn | true across threads/background sessions and parallel tool calls only; say so in the UI ("waiting for you") |
| "`resume: <session_id>` per thread" | verified: same id on resume, memory intact (PROBE4) | keep; store `init.session_id` per thread |
| "Model: default (owner's Claude Code default)" | `claude-fable-5-1` reported (PROBE1) | keep |
| install.sh "verifies `claude` login" | SDK spawns its own bundled `claude` 2.1.310 (optional dep); login shared via Keychain | keep the login check; add `bun install` of the SDK to pull the darwin-arm64 binary |
| "`effort` configurable in settings" | `Options.effort` + `applyFlagSettings({ effortLevel })` for live changes | keep |
| "Multiple user messages while Maeve is working are queued" | CLI queues (`queued_turn_count`) and may coalesce sends into one turn | keep; correlate via `user_message_uuids` |

## 15. Evidence — probe outputs (verbatim)

PROBE1 `bun smoke.ts` (string prompt, `allowedTools: []`, no `settingSources`):
```json
{"ok":true,"result":"MAEVE OK","apiKeySource":"none","model":"claude-fable-5-1","sessionId":"3203bf62-705e-42be-95d1-e6a4f42cf74c",
 "mcp":["claude.ai Claude Docs:pending","claude.ai Higgsfield:pending","claude.ai Canva:pending","claude.ai Google Drive:needs-auth","claude.ai Gmail:pending","claude.ai Google Calendar:needs-auth"],"ms":6202}
```
PROBE2 `bun probe2.ts` (`settingSources: ["user","project","local"]`, model asked to list its `mcp__*` tools): six `source: "claudeai"` servers, `toolsAtInit` (mcp__ names in `init.tools`) `[]`, model reply `"[]"`.

PROBE3 `bun probe3.ts` (`settingSources: ["project"]`): `mcp_servers: []`; `tools` = `Task, Bash, CronCreate, CronDelete, CronList, DesignSync, Edit, EnterWorktree, ExitWorktree, ListAgents, Monitor, NotebookEdit, PushNotification, Read, RemoteTrigger, ReportFindings, ScheduleWakeup, SendMessage, Skill, TaskStop, ToolSearch, WebFetch, WebSearch, Workflow, Write`; 56 slash commands; 19 skills; 4 plugins (`matrix`, three `cc-plugin-*@builtin`).

PROBE4 `bun probe4.ts` (streaming inbox, two sends, then `resume`):
```json
{"sessionId":"640836f7-8c62-480e-aea2-4eec4e568782",
 "results":[{"subtype":"success","result":"ONE","num_turns":1,"user_message_uuid":"68c4c8db-0a87-4fc5-a4b0-be8f310eebec","queued_turn_count":0,"terminal_reason":"completed","cost":0.3516935,"t":2445},
            {"subtype":"success","result":"TWO","num_turns":1,"user_message_uuid":"acfd06a8-830e-4497-ac8e-3f3286cf769b","queued_turn_count":0,"terminal_reason":"completed","cost":0.48227875,"t":3988}],
 "deltas":12,"userEchoes":0,"ended_ms":4778}
{"resumed_session_id":"640836f7-8c62-480e-aea2-4eec4e568782","same":true,"r2":"ONE, TWO"}
```
PROBE5 `bun probe5.ts` (`["user"]` and `["user","project"]`): both `apiKeySource: "none"`, `model: "claude-fable-5-1"`, `permissionMode: "default"`, `claude_code_version: "2.1.310"`, `output_style: "default"`, the 14 `capabilities` listed in §11g, and the same six `claudeai` servers as PROBE1.

PROBE6 `bun probe6.ts` (`["user","project"]` + `strictMcpConfig: true`): `mcp_servers: []`, 102 slash commands, plugins `matrix, manu, ponytail, frontend-design, firecrawl, mobilities, ava, cc-plugin-agents-md, cc-plugin-telemetry, cc-plugin-plugin-authoring`.
