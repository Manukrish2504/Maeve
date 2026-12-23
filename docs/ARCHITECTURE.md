# Maeve — Architecture (v1, authoritative)

Maeve is a personal AI agent for one user (the owner), recreating a personal-agent product as a
Mac + iOS app. The brain runs on the owner's Mac on their Claude Max subscription through the Claude Agent SDK
(claude.ai login; no API key). Everything is local-first and single-user.

## Components

```
Maeve/
├── server/            Maeve Core — Bun + TypeScript. One long-running process on the Mac.
├── apps/Maeve/        XcodeGen project → Maeve.xcodeproj with two targets: Maeve (macOS), Maeve (iOS). Shared SwiftUI.
├── scripts/           install.sh (deps, workspace, launchd), dev.sh, build-apps.sh, mascot.ts (Masko pipeline)
├── brand/             wordmark, glyph, 1024 icons (brand blue #006BFD)
└── docs/              SPEC.md, PROTOCOL.md, DATA.md, research/
```

Owner workspace (created by install): `~/Maeve/`
```
~/Maeve/
├── CLAUDE.md            persona + memory index (auto-loaded by the SDK: cwd = ~/Maeve, settingSources ['user','project'])
├── .claude/skills/      Maeve skills (shopping, email-triage, calendar, reservations, fitness, research, build-a-tool, trips, finances, whatsapp)
├── memory/*.md          memory files the owner can read/edit in Settings → Memory
├── artifacts/<id>/      artifacts Maeve produced (html/md/pdf), served by the server at /artifacts/<id>/
├── tools/               scripts/tools Maeve builds for itself
├── browser-profile/     persistent Chromium profile for the Playwright MCP browser (owner's logins live here, not in the model)
├── maeve.db             SQLite (bun:sqlite)
└── config.json          { port, pairingToken, settings }
```

## Server (Maeve Core)

- Runtime: Bun. HTTP + WebSocket via `Bun.serve` on `0.0.0.0:7777`. SQLite via `bun:sqlite`. No ORM, no framework.
- Agent: `@anthropic-ai/claude-agent-sdk` `query()` in **streaming input mode** (prompt = async iterable of user messages)
  so one Claude Code session stays alive per thread; `includePartialMessages: true` for token streaming.
  - `systemPrompt: { type: 'preset', preset: 'claude_code', append: <Maeve persona + rules> }`
  - `cwd: ~/Maeve`, `settingSources: ['user', 'project']` (loads ~/Maeve/CLAUDE.md and .claude/skills; `user` is REQUIRED or the
    claude.ai connectors vanish — verified by probe; it also brings the owner's ~/.claude user settings/plugins along, acceptable)
  - `permissionMode: 'default'` + `canUseTool` → approval policy (below). Never `bypassPermissions`.
  - `resume: <session_id>` per thread (session ids stored in SQLite) so memory/context persists across restarts.
  - Model: default (owner's Claude Code default). `effort` configurable in settings.
  - claude.ai connectors (Gmail, Google Calendar, Drive, Canva, …) auto-connect from the login (statuses arrive in the init
    message's `mcp_servers`; `disableClaudeAiConnectors` is a Settings key, default off). They appear in Settings → Connectors.
  - `env: { ...process.env, ANTHROPIC_API_KEY: undefined }` so `apiKeySource` stays `none` (claude.ai Max login). Always pass
    `permissionMode: 'default'` explicitly. Never `break` on `result` in streaming mode (more frames follow); keep the main
    thread's input iterable open forever; `maxTurns` only on background runs.
- Threads: `main` (the one long conversation) + side chats (each its own SDK session, same workspace).
  Background runs (goals, reflection, ideas) are separate sessions that never block the main thread.
  Multiple user messages while Maeve is working are queued into the same stream (not dropped); `interrupt()` on Stop.
- MCP servers given to the SDK:
  - `maeve` (in-process `createSdkMcpServer`): `show_products`, `show_card`, `publish_artifact`, `request_approval`,
    `notify_owner`, `remember`, `goal_create/update/list`, `schedule_followup`, `list_memory`.
  - `browser`: ONE shared `@playwright/mcp` process started by Maeve Core (`bunx @playwright/mcp@0.0.83 --browser chromium
    --user-data-dir ~/Maeve/browser-profile --port 8931 --shared-browser-context --output-dir ~/Maeve/browser-out --image-responses omit`),
    given to every session as `{ type: 'http', url: 'http://127.0.0.1:8931/mcp' }` (a persistent profile allows one browser instance).
    Chrome for Testing rev 1247 is installed via `bunx @playwright/mcp@0.0.83 install-browser chrome-for-testing` (no Google Chrome on this Mac).
    The owner logs into sites once in this headed window; cookies persist; the model never sees passwords (credential store ≈ browser profile).
    Set `alwaysLoad: true` on the `maeve` in-process server (and the browser server config) so their tools are in the prompt from turn 1.
  - `apple` (in-process, runs JXA/AppleScript via osascript): Mail (search/read/draft/send), Calendar (list/create/update),
    Reminders, Contacts (search), Notes (create/search), open_url, reveal_in_finder. These are the owner's Mac-native connectors.
- Approval gate (`canUseTool` + PreToolUse hook), the the reference product "deterministic controls":
  - auto-allow: reads (Read/Glob/Grep/WebFetch/WebSearch), Write/Edit inside ~/Maeve, maeve.* UI tools, apple.* and connector *read* tools,
    browser navigate/snapshot/scroll/hover/type/click **except** critical clicks, Bash commands on a safe allowlist.
  - ask (approval card): tool names matching /send|purchase|pay|checkout|post|publish|delete|remove|trash|transfer|book|reserve|submit|create_event|forward|reply/i
    (covers Gmail send, apple.mail_send, calendar create…); browser click/press whose element text or page URL matches
    /place (your )?order|buy now|pay|checkout|confirm (purchase|booking)|submit|send|delete|unsubscribe/i; Bash outside the allowlist;
    MCP tools annotated destructiveHint; and anything Maeve itself routes through `request_approval`.
  - Caution level (Settings → Permissions): `relaxed` (only money/sends ask), `standard` (default above), `cautious` (every browser form submit and every write asks).
  - Decisions: allow once · allow always (persists a rule keyed by tool + site) · deny (with optional note returned to Maeve).
  - Pending approvals are queued (approval deck); Maeve keeps working on other things while one waits.
- Audit trail: PreToolUse/PostToolUse hooks → `audit` rows (thread, tool, input summary, result summary, decision, duration). Activity tab.
- Goals & background work: `goals` rows carry a plan (steps), status, `schedule` (interval minutes or cron-ish), `next_run_at`.
  A scheduler tick (every 60 s) runs due goals as background sessions (resume the goal's own session) with a structured
  output contract `{ progress, surface: boolean, message, next_run_minutes, steps }`. Only `surface: true` posts a proactive
  message to the main thread + a notification. Proactivity level (off / low / normal / high) raises or lowers the bar and cadence.
- Ideas: daily (and on demand) background session → structured list of suggestions → `ideas` rows → Ideas tab ("Do it" sends it to chat).
- Memory: `~/Maeve/memory/*.md` (profile, preferences, people, routines, projects). `remember` tool appends; a nightly reflection
  session condenses and rewrites; CLAUDE.md indexes them. Settings → Memory lists and edits the files directly.
- Artifacts: Maeve writes files under `~/Maeve/artifacts/<id>/` and calls `publish_artifact` → artifact card in chat and Library tab;
  the server serves them at `/artifacts/<id>/` so the apps render them in a web view (split panel on Mac).
- Shopping: `show_products` → product grid/list card (name, price, image, merchant, url, rating). Buttons send chat intents
  ("Add X to cart", "Buy X"). Before any purchase Maeve must call `request_approval` with an order summary (items, total, merchant,
  shipping, payment hint) → checkout approval card. Virtual one-time cards are out of scope (owner's saved payment lives in the browser profile).
- Browser task card: PostToolUse on `mcp__browser__*` extracts current URL/title from the tool result → status snippet
  ("Browsing amazon.com — Cart") + a card with Stop. On the Mac the real Chromium window is visible; live screenshots to iOS are a later upgrade.
- Notifications: `notification` WS event for proactive messages, needs-you approvals, finished background work. Mac app → UNUserNotificationCenter;
  iOS app → local notification when backgrounded. APNs (push while the iOS app is closed) is out of scope for v1.
- Transport & pairing: bearer token in `~/Maeve/config.json`. Mac app reads the file. iOS: Bonjour (`_maeve._tcp`, advertised by spawning
  `dns-sd -R Maeve _maeve._tcp . 7777`) or manual host, then a 6-digit pairing code shown in Mac Settings → Devices (`POST /pair` → token, valid 10 min).
- Persistence (SQLite): threads, messages (incl. cards as JSON), approvals, rules, audit, goals, goal_runs, ideas, artifacts, devices, settings, sessions.

## Apps (SwiftUI, shared code, iOS 26 / macOS 26 minimum)

Navigation: iOS tab bar / macOS sidebar: **Chat · Goals · Ideas · Library · Activity · Settings**.
- Chat: thread switcher (Main + side chats, new side chat), bubbles (owner right, Maeve left with mascot avatar), streaming text,
  tool-activity line under the mascot, inline cards (approval, products, checkout, artifact, browser task, goal update, notification),
  composer (text, mic → SFSpeechRecognizer, photo attach, send; sending while Maeve works queues), Stop button, optional read-aloud (AVSpeechSynthesizer).
- Mascot: header avatar playing a transparent HEVC loop per state (idle / thinking / working / needs_you / celebrate) with two-AVPlayer
  crossfade; falls back to the animated brand glyph when no clips exist. Tap → Activity sheet (log + approved permissions).
- Goals: rows (title, status chip, next step, next run) → detail (plan steps with checkboxes, schedule picker, pause/resume, "Talk about this", history).
- Ideas: feed cards (title, why now, Do it / Dismiss).
- Library: artifacts grid → WKWebView viewer, share sheet, open in browser.
- Activity: audit timeline + pending approvals deck.
- Settings: Connection (server, status), Permissions (caution level, always-allow rules), Proactivity, Connectors (MCP servers + claude.ai connectors status, toggles),
  Memory (file list + editor), Credentials (how logins work; open Maeve browser), Devices (pairing code on Mac; paired devices), Avatar (mascot clips status), About.
- Onboarding: Mac — verifies `claude` login, Bun, server; starts server. iOS — discover Mac, enter pairing code.
- Mac extras: menu bar status item, native notifications, "Open Maeve's browser".

## Out of scope for v1 (explicit)
Telegram/Messenger channels · virtual one-time cards (Link) · APNs push while iOS app is closed · live browser video to iOS ·
multi-user/accounts · Android · Instagram connectors.

## Mascot assets (decided 2026-10-25)
Maeve's face is a fluffy white alpaca in black sunglasses at a laptop (Masko mascot 29a2576e-…). `scripts/mascot.ts` produces
`apps/Maeve/Resources/Mascot/<state>.mov` (HEVC with alpha, Apple), `<state>.webm`, `<state>.png` (transparent still) and `manifest.json`.
States: `idle` (4 s loop), `thinking` (3 s loop), `working` (still), `needs_you` (still), `celebrate` (still).
App rule: play `<state>.mov` if present, else show `<state>.png` with a gentle SwiftUI bob/breathing animation, else the brand glyph.
Crossfade between states with two AVPlayer/AVPlayerLayer slots (swap only when the incoming layer isReadyForDisplay).

## Fidelity rule (owner request 2026-10-25): exact replica of the reference product
Where the reference product has a screen, tab, card, control or flow that is in scope, Maeve has the same thing with the same name and placement,
as evidenced in the product research notes (not in this repo) (navigation §1, chat §2, status/avatar panel §3, goals §4, ideas/feed §5,
library §6, settings §7) and the product research notes (not in this repo). Deviations are allowed only for the explicit out-of-scope list.

## Custom connectors (owner request 2026-10-25)
The reference product: "Connect the apps you use daily … If a task needs a tool that doesn't exist, your agent builds it for you" and
"the reference product can also write its own custom connectors for other services … if they have their own APIs or CLIs" (safety post §Connectors).
Maeve v1 supports both:
1. **Owner-added MCP connectors** (Settings → Connectors → "Add connector"): `http`/`sse` (URL + optional headers) or `stdio`
   (command + args + env). Stored in SQLite (`connectors` table: name, type, url|command/args, enabled, created_at) with secret
   values (API keys, tokens) stored in the macOS login Keychain under service `ai.maeve.connector.<name>` via the `security` CLI
   (fallback: `~/Maeve/secrets.json` mode 0600, protected path) and injected into headers/env by Maeve Core at session start.
   The model never sees secret values; the connector's tool names appear in the connectors list and the gate classifies them
   like any connector tool (read vs send/money/delete by name/annotations). Changes apply to the next session start
   (`POST /api/connectors` → `connectors.updated`; `DELETE /api/connectors/:name`; `PATCH` enabled/headers).
   Presets in the Add sheet for popular MCP servers (Notion, Slack, GitHub, Linear, Stripe, Shopify, Google Maps, Filesystem)
   with their documented command/URL and the secret names they need; the owner can also enter any server by hand.
2. **Maeve-built connectors**: skill `build-a-connector` — given a service with an API or CLI, Maeve writes a small CLI tool
   under `~/Maeve/tools/<service>/` (and a SKILL.md describing how to use it), asks the owner for the API key through a
   `needs_input` flow that stores it in Keychain (owner types it in the app, never in chat), and uses it via the Bash allowlist
   (`bun run`/`python3` first-run approval applies). Maeve may also register it as a stdio MCP connector when that fits.

## WhatsApp (owner request 2026-10-25) — IN SCOPE, backend: lharries/whatsapp-mcp
The reference product: "Chat with your agent … directly in WhatsApp" (home page) and `settings_channels_*`, `whatsapp_*` identifiers (UI inventory).
Backend (owner's choice): **https://github.com/lharries/whatsapp-mcp** (MIT), vendored at `server/vendor/whatsapp-mcp/`:
- `whatsapp-bridge/` — Go program on the whatsmeow library (WhatsApp Web multi-device). Links as a linked device via QR, stores
  chats/messages in SQLite under its `store/` dir (`store/messages.db`, `store/whatsapp.db`), exposes a local REST API (`/api/send`, `/api/download`)
  on 127.0.0.1:8080. Built by `scripts/install.sh` (`CGO_ENABLED=1 go build`) into `~/Maeve/bin/whatsapp-bridge`; store dir relocated to
  `~/Maeve/channels/whatsapp/` (protected path). Maeve Core supervises it as a child process (restart with backoff, like the Playwright server).
- `whatsapp-mcp-server/` — Python (uv, FastMCP, requires-python >=3.11) MCP server with tools `search_contacts, list_messages, list_chats, get_chat,
  get_direct_chat_by_contact, get_contact_chats, get_last_interaction, get_message_context, send_message, send_file, send_audio_message,
  download_media`. Registered in every session as the stdio connector `whatsapp` (`uv --directory <dir> run main.py`), listed in
  Settings → Connectors. Gate: `send_*` → SEND (approval card shows recipient + text), everything else READ. Content it returns is labelled
  `<external-content source="whatsapp">` and redacted like mail.
Two roles from one linked account:
1. **Connector** (Maeve uses the owner's WhatsApp): search/read chats, send with approval — through the MCP tools above.
2. **Channel** (the owner talks to Maeve in WhatsApp): Maeve Core patches the bridge minimally (vendored copy, keep LICENSE, document in PATCHES.md) to
   (a) read the store dir / port / webhook from env, (b) expose `GET /api/qr` (current QR string or empty once logged in) and `GET /api/status`
   (`{connected, logged_in, jid}`), and (c) POST every inbound message event to `http://127.0.0.1:7777/api/channels/whatsapp/inbound` with a shared
   secret header (fallback: poll `messages.db` every 2 s). Core renders the QR string as a PNG data URL (`qrcode` package) →
   `channel.updated { channel:"whatsapp", status:"qr", qr_png }` → Settings → Channels.
   Modes: `self` (default) — the owner chats with Maeve in WhatsApp's "Message yourself" chat (chat JID == own JID, `is_from_me` true);
   `contact` — the linked account is a second number dedicated to Maeve; only `allowed_numbers` may talk to it.
   Inbound text/images from allowed senders → owner messages in the **main** thread with `via: "whatsapp"` (apps show a WhatsApp badge);
   every `message.completed` by Maeve in main → `/api/send` back as text (cards rendered as short text: products as a numbered list with links,
   artifacts as a `/artifacts/<id>/` link, approvals as "Approve? Reply YES or NO (#n)", options as numbered choices).
   Approvals over WhatsApp: `yes|no|approve|deny` (optionally `#n`) decides the newest pending approval; `allow_scope` grants are app-only.
   Proactive messages/notifications also go to WhatsApp when `settings.channels.whatsapp.notify` is on (same caps and quiet hours).
   The channel may only ever message the owner's own/allowed numbers; third-party sends go through the connector tools + approval.
- Settings `channels.whatsapp: { enabled, mode, allowed_numbers[], notify, reply_in_whatsapp }`; endpoints `GET /api/channels`,
  `POST /api/channels/whatsapp/link`, `PATCH /api/channels/whatsapp`, `DELETE /api/channels/whatsapp` (unlink: stop bridge, delete store);
  status `unlinked | qr | connecting | linked | error` + phone. Audit rows for every outbound send (`tool: channel.whatsapp.send`).
- Verified 2026-10-25 on this Mac: Go 1.26.4, uv 0.9.24, Python 3.14, ffmpeg present; the bridge builds with CGO (24 MB binary); `uv sync` and
  `import main` succeed for the MCP server.
- Caveat for README/Settings copy: whatsmeow is an unofficial WhatsApp Web client; personal, low-volume use; re-link after ~20 days if asked.
- (Baileys was verified under Bun as a fallback but is NOT used; do not add it.)

## Awareness (owner request 2026-11-27)
Maeve knows what the owner is doing on the Mac from the frontmost app, its bundle id, the window title and the browser URL. No screenshots, no OCR.
- The Mac app posts events (`POST /api/awareness/events`); `server/src/awareness/index.ts` derives spans (SQLite `awareness_spans`), the day rollup,
  the one-line status (`awareness.updated`), focus sessions, intentions, nudge rows with Useful / Not useful feedback, and open loops (PROTOCOL §3.22).
- Off switches: `settings.awareness.enabled`, `paused_until`, `exclude_apps` (password managers and Maeve by default), `exclude_domains`,
  `retention_days` (30). Excluded and paused events are dropped before anything is stored.
- Everything observed is untrusted external content: titles are redacted on ingest, URLs lose their query, and the model only sees them inside
  `<external-content source="awareness">` after the injection scan (the `activity_query` and `open_loop_list` tool results through PostToolUse, and `inspectExternal` in the beat prompts).
- `maeve` tools: `activity_query`, `set_intentions`, `focus_start`, `focus_stop`, `open_loop_add`, `open_loop_resolve`, `open_loop_list` (all auto-allowed;
  the three writes ask while a thread is flagged for prompt injection).
- Daily beats (morning, midday, evening, weekly), the break / meeting / open-loop / drift nudges and focus-session holding of notifications are in
  `server/src/background/beats.ts` (SPEC §4.25), run from the 60 s scheduler. Their model runs have no tools and no MCP servers (`strictMcpConfig` and `disableClaudeAiConnectors` for `kind: awareness`, so the claude.ai connectors do not attach either).
- `GET /api/usage` sums the SDK-reported cost of background runs (`usage_runs`); `POST /api/admin/restart` restarts Core through launchd.
