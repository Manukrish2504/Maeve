# Maeve v1 — Protocol (apps ⇄ Maeve Core)

Status: the exact wire contract (revision 2, 2026-10-25). `server/` implements it; `apps/` consumes it; neither may invent fields the other does not know. `docs/SPEC.md` says *why* and *what the UI does*; `docs/DATA.md` says how the server stores it. Protocol version **1** (`GET /health` → `protocol: 1`; `hello.protocol: 1`). Clients must ignore unknown event types and unknown fields; servers must never remove or retype a field within protocol 1. Where a review finding was rejected, a one-line **Decision:** note says why.

Evidence conventions as in SPEC.md (`ARCH Ln`, `SDK §n`, `APPLE §n`, `SAFETY §n`, `UI §n`).

---

## 1. Conventions

| Item | Value |
|---|---|
| Base URL | `https://<host>:7777` (ARCH L33; `Bun.serve` with `tls`, SPEC §4.17). Mac app default host `127.0.0.1`. The server binds `0.0.0.0` only while ≥ 1 device is paired, otherwise `127.0.0.1`. |
| TLS | Self-signed certificate generated at install (`~/Maeve/tls/`); clients pin its SPKI hash (`POST /pair` response `server.tls_spki_sha256`; Mac: `config.json.tlsSpkiHash`). No plaintext `http://`/`ws://`. |
| WebSocket | `wss://<host>:7777/ws` |
| Auth header | `Authorization: Bearer <token>` on every request except `GET /health`, `POST /pair`, `GET /artifacts/redteam/**` (fixtures), and static files that carry a scoped artifact cookie (§4). **`/api/*` and `/ws` accept the header only** — never a cookie, never `?token=`. |
| Tokens | Mac app: `pairingToken` from `~/Maeve/config.json` (ARCH L80). iOS: the per-device token returned by `POST /pair`. Both are 43-char base64url strings (32 random bytes). The server compares `sha256(token)` against `devices.token_hash` or the config token. Tokens never appear in URLs, logs or shared links. |
| Content type | `application/json; charset=utf-8` both ways. Bodies ≤ 24 MB (attachments are base64 inside JSON; ≤ 4 × 10 MB decoded). |
| IDs | UUID v4, lowercase, as strings, with these exceptions: the main thread id is the literal `main`; artifact ids are slugs (§3.9); the Mac's synthetic device id is `mac`; `batch_id` is `b-<YYYY-MM-DD>-<n>`; card ids of server-generated cards may be prefixed (`bt-`, `op-`, `n-`, `gr-`, `i-`, `au-` + UUID) — clients treat every id as an opaque string. |
| Timestamps | ISO-8601 UTC with milliseconds, e.g. `2026-10-25T18:04:09.123Z`. Local wall-clock settings (`"08:00"`) are `HH:MM` in `settings.timezone`. |
| Money | Decimal **strings** (`"97.41"`) plus a `currency` ISO-4217 code. Never floats. |
| Pagination | List endpoints take `?limit=` (default 50, max 200) and an opaque cursor `?before=<cursor>` (`<created_at>|<id>`, so two rows in the same millisecond never straddle a page); they return `{ "items": [...], "has_more": true, "next_before": "<cursor of the oldest item>" }`. Items are newest first unless stated. Message lists also accept `?after=<cursor>` returning oldest-first for incremental catch-up. |
| Errors | HTTP status + `{ "error": { "code": "<snake_case>", "message": "<human text>", "details"?: {...} } }`. Codes: `unauthorized` 401 · `forbidden` 403 · `not_found` 404 · `invalid_request` 400 (with `details.field` and optional `details.code`, e.g. `scope_not_allowed_on_channel`) · `conflict` 409 · `busy` 409 · `rate_limited` 429 · `gone` 410 · `server_error` 500 · `unavailable` 503 (agent not ready). |
| CORS | None. The apps are native; `WebPage`/`WKWebView` load artifacts from the artifact origin (§4). |
| Limits | 1 WS connection per device recommended; the server accepts up to 8 per token and broadcasts to all. |

Field naming is `snake_case` everywhere. Enum values are lowercase `snake_case` (SDK vocabularies with hyphens are mapped at the edge, e.g. `needs-auth` → `needs_auth`). Booleans are real JSON booleans (SQLite `INTEGER 0/1` is converted).

---

## 2. Discovery and pairing

### 2.1 Bonjour

The server advertises itself while running (ARCH L80–81):

```
dns-sd -R "Maeve" _maeve._tcp . 7777 v=1 id=<server_id> host=<mac hostname>
```

- Service type `_maeve._tcp`, instance name `Maeve` (if two Macs run Maeve on one LAN the second one is `Maeve (2)` by Bonjour's own renaming).
- TXT record keys: `v` (protocol, `1`), `id` (`server_id` from `config.json`), `host` (`scutil --get LocalHostName`).
- The iOS app browses with `NWBrowser(for: .bonjour(type: "_maeve._tcp", domain: nil))` and resolves to host:port by opening an `NWConnection` (APPLE §7.2). It then calls `GET /health` to confirm `server_id` before showing the Mac in the list.

### 2.2 `GET /health` — no auth

Liveness + identity. Safe to call from anyone on the LAN; reveals no owner data.

Response `200`:
```json
{ "ok": true, "name": "Maeve", "protocol": 1, "version": "0.1.0", "server_id": "6f1c2b1e-6b4e-4a1b-9c1d-2f0d1e3a7b55", "host": "Manus-MacBook-Pro", "pairing_open": true, "tls_spki_sha256": "base64…" }
```
`pairing_open` is `true` while an unexpired pairing code exists. `tls_spki_sha256` lets the iOS app pin before pairing (it is also returned by `POST /pair`).

### 2.3 `POST /api/devices/pairing-code` — auth (Mac app)

Creates a fresh 6-digit code (invalidates any previous one). Valid 600 s, single use, max 5 wrong attempts (ARCH L81 "valid 10 min").

Request: `{}`
Response `201`:
```json
{ "code": "483920", "expires_at": "2026-10-25T18:14:09.123Z", "ttl_s": 600 }
```

### 2.4 `POST /pair` — no auth

Request:
```json
{ "code": "483920", "name": "Manu's iPhone", "platform": "ios" }
```
`platform ∈ ios | mac`. `name` ≤ 64 chars.

Response `201`:
```json
{
  "token": "Qm9yZWFsaXMtMjAyNi1tYWV2ZS1kZXYtdG9rZW4tMDAx",
  "device": { "id": "0e4d6b2a-9d3f-4a8e-8f1a-5b7c2d9e1f00", "name": "Manu's iPhone", "platform": "ios", "created_at": "2026-10-25T18:05:00.000Z", "last_seen_at": null, "last_ip": "192.168.1.23", "current": true },
  "server": { "server_id": "6f1c2b1e-6b4e-4a1b-9c1d-2f0d1e3a7b55", "name": "Maeve", "host": "Manus-MacBook-Pro", "port": 7777, "version": "0.1.0", "protocol": 1, "tls_spki_sha256": "base64…",
              "hosts": ["manus-macbook-pro.tail1234.ts.net", "100.101.102.103"] }
}
```
`server.hosts`: the Mac's Tailscale addresses (MagicDNS name first, then 100.x IPv4), `[]` without Tailscale (SPEC §4.17 away from home). The phone stores them with its pairing host and `<host>.local`; the same pin validates every address.
Errors: `400 invalid_request` (code not 6 digits) · `404 not_found` `{"details":{"attempts_left":4}}` (wrong code) · `410 gone` (expired or already used) · `429 rate_limited` (5 wrong attempts; the code is dead; `Retry-After: 60`).

The server stores the token hashed (DATA.md `devices.token_hash`), emits `device.paired` on the WS, and the Mac app shows the new device under Settings → Devices.

### 2.5 Devices

- `GET /api/devices` → `{ "items": [Device, …] }`. The Mac's own config-token identity is the synthetic row `{ "id": "mac", "name": "This Mac", "platform": "mac", "created_at": null, "last_seen_at": null, "last_ip": null, "current": <bool> }`.
- `DELETE /api/devices/:id` → `204`; revokes the token; that device's sockets are closed with code `4001`. Emits `device.removed`. iOS "Forget this Mac" calls it with its own id (best effort) before wiping local state. `mac` cannot be deleted (`409`).
- `POST /api/devices/push-token` `{ "token": "<APNs device token, hex>", "environment": "development" | "production" }` → `{ "push": { "key", "source", "key_name", "devices" } }`; stores the token on the calling device's row (a token held by another device row moves). iOS sends it after notification permission is granted and on every `hello`. The config-token `mac` identity gets `400`. SPEC §4.13.
- `POST /api/notifications/test` → `{ "id": "n-test-…", "app": { "mac": <connected Mac sockets>, "ios": <connected iOS sockets> }, "push": { "status": "sent" | "not_configured" | "no_devices" | "error", "devices": [{ "id", "name", "status": "sent" | "error", "error": <string|null> }] } }`: one `notification` event (`source: system`, never quiet, no card) to every connected app plus an APNs push to every registered iPhone, foreground or not.

Device object:
```json
{ "id": "0e4d6b2a-9d3f-4a8e-8f1a-5b7c2d9e1f00", "name": "Manu's iPhone", "platform": "ios", "created_at": "2026-10-25T18:05:00.000Z", "last_seen_at": "2026-10-25T19:00:12.000Z", "last_ip": "192.168.1.23", "current": false }
```
`created_at`, `last_seen_at`, `last_ip` are nullable (the `mac` row).

---

## 3. HTTP API (`/api/...`, bearer auth)

All JSON API routes live under `/api/` so they never collide with static artifact paths. Every mutating route also emits the corresponding WS event to all connected clients (including the caller), so apps update from events, not from responses.

### 3.1 Status

`GET /api/status`

```json
{
  "ok": true, "version": "0.1.0", "protocol": 1, "server_id": "6f1c2b1e-6b4e-4a1b-9c1d-2f0d1e3a7b55",
  "started_at": "2026-10-25T08:00:00.000Z", "uptime_s": 36249,
  "claude_code_version": "2.1.310", "model": "claude-fable-5-1", "api_key_source": "none",
  "account": { "email": "owner@example.com", "subscription_type": "max" },
  "threads": { "running": 1, "waiting": 0 },
  "pending_approvals": 0, "pending_inputs": 0,
  "mascot": "working",
  "browser": { "state": "running", "url": "https://www.amazon.com/gp/cart/view.html", "host": "www.amazon.com", "title": "Amazon.com Shopping Cart", "owner_driving": false, "driving_thread_id": "main" },
  "scheduler": { "goals_active": 3, "next_goal_run_at": "2026-10-25T19:00:00.000Z", "runs_in_flight": 0 },
  "ideas": { "running": false, "last_batch_at": "2026-10-25T08:00:40.000Z", "last_batch_id": "b-2026-10-25-1" },
  "channels": { "whatsapp": "linked" },
  "rate_limit": { "status": "allowed", "type": null, "resets_at": null, "utilization": 0.34 },
  "sandbox": { "available": true },
  "checks": { "claude_login": true, "workspace": true, "browser_profile": true, "bonjour": true, "playwright": true, "whatsapp_bridge": true, "sandbox": true },
  "push": { "key": true, "source": "file", "key_name": "AuthKey_ABC123DEFG", "devices": 1 }
}
```
`remote_hosts: string[]` (SPEC §4.17): this Mac's Tailscale addresses, as in `POST /pair.server.hosts`; a paired iPhone replaces its stored remote addresses with it on every refresh. Not in `/health`.
`model` is the chat model in use: the configured model at boot, then the last session `init`'s model, updated at once when `settings.model` changes (`null` setting → `claude-fable-5-1`). `api_key_source: "none"` means the claude.ai login is in use (SDK §11g). `rate_limit` mirrors the last `rate_limit_event` (SDK §4) or is `null`; Settings → Connection and the Activity header render `utilization`/`resets_at` (SPEC §4.14). `checks.*` are what Mac onboarding renders (SPEC §13; Bun/Server/checkout are app-local checks).

### 3.2 Threads

| Method & path | Body | Response | Notes |
|---|---|---|---|
| `GET /api/threads` | `?archived=0\|1\|all` (default `0`), `?include_hidden=1` | `{ "items": [Thread] }` | visible threads only (`hidden: false`), `main` first, then pinned, then by `last_message_at` desc. `include_hidden=1` adds background threads. |
| `POST /api/threads` | `{ "title"?: string, "goal_id"?: string }` | `201 Thread` | kind `side`. Default title `"Side chat"`, replaced by the first 40 chars of the first owner message (`thread.updated`). With `goal_id` the server posts the goal context message (SPEC §3.2). Emits `thread.created`. |
| `GET /api/threads/:id` | — | `Thread` | |
| `PATCH /api/threads/:id` | `{ "title"?: string, "pinned"?: bool, "archived"?: bool }` | `Thread` | Emits `thread.updated`. |
| `DELETE /api/threads/:id` | — | `204` | `main` → `409 conflict`. Interrupts and closes the SDK session, then calls `deleteSession(session_id)` so the Claude Code transcript is removed too; messages and attachments are deleted; audit rows keep `thread_id`. Emits `thread.deleted`. |
| `GET /api/threads/:id/messages` | `?before=&after=&limit=` | `{ "items": [Message], "has_more", "next_before" }` | newest first (`before`); `after` returns oldest-first for catch-up after `hello.replay: reset`. |
| `POST /api/threads/:id/messages` | `UserMessageBody` (§6.1 `data`) | `201 Message` | Identical to the WS `user_message`; exists so a client can send while its socket is reconnecting. |
| `POST /api/threads/:id/stop` | `{}` | `202 { "cancelled_pending": 2 }` | Same as WS `stop`. Accepts a goal's hidden thread id (= stop that goal's running run). |
| `POST /api/threads/:id/clear-taint` | `{}` | `Thread` | Clears the injection taint (SPEC §6.7). Emits `thread.updated`. |

Thread:
```json
{
  "id": "main", "title": "Maeve", "kind": "main", "goal_id": null,
  "state": "running", "tainted": false, "pinned": false, "archived": false, "hidden": false,
  "created_at": "2026-10-01T09:00:00.000Z", "updated_at": "2026-10-25T18:04:09.123Z",
  "last_message_at": "2026-10-25T18:04:09.123Z", "last_message_preview": "Found three options under $120 —",
  "pending_approvals": 0, "pending_inputs": 0, "unread": 0
}
```
`kind ∈ main | side | goal | ideas | reflection | followup`. `state ∈ idle | running | waiting` (`waiting` = blocked on an approval or input, SPEC D4). `unread` is the server's count of Maeve messages since the last `viewing` from any device, incremented only when **no** connection views the thread. `main`'s title is `settings.agent_name`. **Preview rule**: card messages contribute the card's title prefixed by a glyph token the app maps — `approval.title`/`checkout` → `⚑ `, `artifact.title` → `▣ `, `goal_update.title` → `◎ `, `options.prompt` → `? `, `status.title` → `• `, `notification.title` → `! `, `needs_input.title` → `⚿ `; `pending_approvals` counts approvals whose `card_thread_id` is this thread (background approvals count on `main`).

### 3.3 Messages

| Method & path | Body | Response | Notes |
|---|---|---|---|
| `GET /api/messages/:id` | — | `Message` | |
| `PATCH /api/messages/:id` | `{ "reaction": "up" \| "down" \| null }` | `Message` | Maeve messages only (`400` otherwise). Emits `message.updated`. |
| `POST /api/messages/:id/card-action` | `{ "id": "revert" \| "pair" \| "keep" }` | `200 Message` | runs a `status` card action (§8.3); `400` when the card has no such action; emits `card.updated` |
| `DELETE /api/messages/:id` | — | `204` | `409 conflict` while `status: streaming` or when the message is an approval/needs_input card still `pending`. Deletes `attachments/<id>/`, recomputes the thread preview (`thread.updated`), emits `message.deleted`. The SDK transcript is **not** altered. |

Message (field table; every field always present):

| field | type | notes |
|---|---|---|
| `id`, `thread_id` | string | |
| `role` | `owner \| maeve \| system` | `system` = cards the server generates without the model (approval from the gate, goal_update, notification, status, needs_input recovery). Rendering: SPEC §4.2 |
| `via` | `app \| whatsapp \| whatsapp-contact \| whatsapp-forward \| idea \| card \| followup \| undo` | default `app`; owner messages only (Maeve/system messages carry `app`). `whatsapp` → badge |
| `text` | string (Markdown) | `""` for card messages |
| `cards` | `[Card]` | 0 or 1 element (§8.3); approval/checkout/needs_input/artifact cards are re-embedded from the live row on every read |
| `attachments` | `[Attachment]` | owner uploads and Maeve-produced images: `{ "kind": "image" \| "file", "url": "/attachments/<message_id>/0.jpg" \| "/artifacts/<id>/chart.png", "name": "receipt.jpg", "media_type": "image/jpeg", "width": 1600, "height": 1200, "bytes": 234567 }` (`width`/`height` null for files) |
| `reply_to` | `{ "id", "preview" } \| null` | quoted message (first 120 chars) |
| `reaction` | `up \| down \| null` | |
| `sources` | `[{ "url", "title", "host" }]` | URLs read during the turn (≤ 20); usually empty |
| `status` | `streaming \| complete \| aborted \| error` | owner messages are always `complete` |
| `error` | `{ "code", "message" } \| null` | set with `status: error` |
| `turn_id` | string \| null | |
| `client_id` | string \| null | echoed from the sender's `user_message` so the sending app can reconcile its optimistic bubble |
| `intent` | object \| null | echoed from the sender (`{ "type": "buy", "card_id": "...", "product_id": "p2" }`) |
| `created_at`, `completed_at` | timestamp \| null | |

```json
{
  "id": "4b3a1c8e-0d1f-4e2a-9b7c-1a2b3c4d5e6f", "thread_id": "main", "role": "maeve", "via": "app",
  "text": "Found three options under $120. The Brooks is the safe pick.",
  "cards": [], "attachments": [], "reply_to": null, "reaction": null, "sources": [],
  "status": "complete", "error": null, "turn_id": "9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  "client_id": null, "intent": null,
  "created_at": "2026-10-25T18:04:05.000Z", "completed_at": "2026-10-25T18:04:09.123Z"
}
```

### 3.4 Approvals

| Method & path | Body | Response |
|---|---|---|
| `GET /api/approvals` | `?status=pending` (default) `\| allowed \| denied \| expired \| cancelled \| all`, `?thread_id=`, `?goal_id=`, `?before=&limit=` | `{ "items": [Approval], "has_more", "next_before" }` |
| `GET /api/approvals/:id` | — | `Approval` |
| `POST /api/approvals/:id/decision` | `ApprovalDecisionBody` (§6.3 `data` without `approval_id`) | `200 Approval` (now decided) |
| `POST /api/approvals/:id/undo` | `{}` | `202 { "message_id": "…" }` — only while `undo_until > now`; posts the inverse owner message (`via: "undo"`, SPEC §4.6) |

Errors on decision: `409 conflict` if not `pending`; `400 invalid_request` if `scope` is not in `offer`, if `draft` is sent for an approval with `draft: null`, or (`details.code: scope_not_allowed_on_channel`) if an `allow_scope` arrives from the WhatsApp channel.

Approval (full object; `details` varies by `kind`, §8.4):
```json
{
  "id": "a1f5c2d3-7e8b-4c9d-a0b1-c2d3e4f5a6b7",
  "thread_id": "main", "card_thread_id": "main", "message_id": "c0ffee00-1111-4222-8333-444455556666",
  "goal_id": null, "goal_title": null, "goal_run_id": null,
  "tool_use_id": "toolu_01HXYZ", "tool": "mcp__maeve__request_approval", "kind": "money", "site": "www.amazon.com",
  "title": "Place order on amazon.com",
  "summary": "Order 1 item from Amazon — total $97.41",
  "details": { "source": "request_approval", "merchant": "Amazon", "merchant_url": "https://www.amazon.com", "items": [ { "name": "Brooks Ghost 16, Men's 10.5, Black", "qty": 1, "price": "89.99", "url": "https://www.amazon.com/dp/B0CXXXXXXX", "image": null } ], "subtotal": "89.99", "shipping": "0.00", "tax": "7.42", "total": "97.41", "currency": "USD", "shipping_to": "Home — 12 Elm St, Austin TX 78701", "payment_hint": "Visa •••• 4242 (saved in browser)", "eta": "Tue Oct 28", "legal_url": null },
  "owner_asked": "Buy the Brooks Ghost 16 in 10.5 from Amazon",
  "maeve_says": "Placing the order for the Brooks Ghost 16 now — total $97.41 with free Prime shipping.",
  "draft": null, "attachments": [],
  "offer": [ { "scope": "once", "label": "Just this once" } ],
  "tainted": false, "background": false, "agent": null,
  "status": "pending", "decision": null, "cancel_reason": null, "undo_until": null,
  "created_at": "2026-10-25T18:06:00.000Z", "decided_at": null, "expires_at": null
}
```
- `kind ∈ money | send | action | delete | browser_input | action_remote | bash | network_bash | first_run | local_write | self_edit` (`action` = `request_approval(kind: other)`, badge "Confirm").
- `thread_id` = the originating thread (hidden for goal runs); `card_thread_id` = where the card was posted (`main` for background approvals); `goal_title` is denormalised for the deck row.
- `tool_use_id` is `null` when the server could not correlate a `request_approval`/`request_input` call (SPEC §4.6).
- `owner_asked`: server-sourced excerpt (≤ 200 chars) of the last owner message in the thread, or the goal title for background runs; shown above `maeve_says` (SAFETY S:L91).
- `offer`: ordered list of `{ scope ∈ once | task | hour | always, label }`; `always`'s label equals the `Rule.label` the decision would create. Which scopes appear: SPEC §6.5.
- `draft`: `null` or `{ "to": ["jane@x.com"], "cc": [], "bcc": [], "subject": "Re: invoice", "body": "…", "editable": ["to","cc","bcc","subject","body"] }`. Non-null **only** for the schemas listed in §8.4 (draft table); the editor is shown iff `draft != null`.
- `attachments`: files Maeve wants to send, as `[{ "name": "invoice.pdf", "url": "/artifacts/<id>/invoice.pdf", "media_type": "application/pdf", "bytes": 10240 }]` — rendered as chips (QuickLook) or thumbnails before deciding.
- `background: true` → raised by a goal run; `expires_at` is set (24 h). Foreground approvals have `expires_at: null` but are server-expired after 24 hours, or when their turn ended (SPEC §4.6).
- `agent`: `null` or `{ "id": "agent_…", "type": "researcher" }` for sub-agent calls (SAFETY §2.10).
- `decision` once `allowed|denied`: `{ "kind": "allow_once" | "allow_scope" | "deny", "scope": null | "task" | "hour" | "always", "note": null, "rule_id": null, "edited": false, "device_id": "0e4d…" | "mac" | "whatsapp", "device_name": "Manu's iPhone" | "This Mac" | "WhatsApp +1 512 555 0100" }`. For `expired|cancelled` it is `null`; `cancel_reason ∈ stop | thread_deleted | server_restart | null` says why. Receipts: SPEC §4.6.
- `undo_until`: timestamp while the 60-second Undo is available (allowed approvals of tools with a known inverse), else `null`.

### 3.5 Rules (always-allow grants)

- `GET /api/rules` → `{ "items": [Rule] }` (non-revoked, non-expired). `?goal_id=` filters per-goal rules (Goal detail → Permissions).
- `DELETE /api/rules/:id` → `204`; emits `rule.deleted`.
- `DELETE /api/rules` → `204`; revokes all (Settings "Reset all rules"); emits one `rule.deleted` per rule.

Rule:
```json
{ "id": "7d2c…", "kind": "delete", "tool": "mcp__claude.ai Gmail__trash_thread", "site": null, "pattern": null, "scope": "always", "thread_id": null, "goal_id": null, "expires_at": null, "label": "Always allow trash_thread in claude.ai Gmail", "use_count": 12, "last_used_at": "2026-10-25T17:00:00.000Z", "created_at": "2026-10-20T10:00:00.000Z", "approval_id": "…" }
```
`Rule.scope ∈ task | hour | always` — **one vocabulary on the wire and in storage** (`hour` rules carry `expires_at`; `task` rules carry `thread_id`/`goal_id` and expire with the turn, SPEC §6.5). For `browser_input` rules `site` is the host and `tool` is `mcp__browser__*`; for `bash` rules `pattern` is `argv[0] + first arg`; for `first_run` rules `pattern` is the tool-directory sha256 and `label` the path; for `send` rules `pattern` is the normalised recipient (`jane@x.com`, `+15125550100`; a WhatsApp user JID `15125550100@s.whatsapp.net` normalises to `+15125550100`) and `label` reads "Always email jane@x.com", or "Always allow messages to Priya Sharma" for WhatsApp (Permissions → People Maeve may message). WhatsApp groups (`…@g.us`) never get a rule. Rules never match `mcp__maeve__*`.

### 3.6 Audit

`GET /api/audit?thread_id=&goal_id=&tool=&decision=&tool_use_id=&approval_id=&before=&limit=` → `{ "items": [AuditRow], "has_more", "next_before" }` (newest first).

AuditRow:
```json
{ "id": "…", "tool_use_id": "toolu_01HXYZ", "thread_id": "main", "thread_title": "Maeve", "thread_kind": "main", "goal_id": null, "goal_title": null,
  "session_id": "640836f7-…", "agent_id": null, "goal_run_id": null,
  "ts": "2026-10-25T18:05:58.000Z", "tool": "mcp__browser__browser_click", "kind": "money", "site": "www.amazon.com",
  "line": "Browsing www.amazon.com — Place Your Order",
  "input_summary": "click button \"Place your order\" [ref=e12]",
  "decision": "ask", "decision_source": "owner_once", "approval_id": "a1f5…", "rule_id": null,
  "result_summary": "https://www.amazon.com/gp/buy/thankyou — Order placed", "ok": true, "duration_ms": 2310,
  "tainted": false, "injection_flag": false }
```
`kind` = `audit.kind` of §8.1 (adds `read`, `ui`, `channel`); `decision ∈ allow | ask | deny | defer`; `decision_source ∈ gate_read | gate_allow | gate_rule | gate_grant | owner_once | owner_scope | owner_deny | hard_deny | expired | cancelled | rule_deny | server` (SAFETY §2.7; `server` for server-initiated actions such as `channel.whatsapp.send`; `gate_grant` for a consumed one-time grant). `audit.id` is stable per `tool_use_id` (rows are upserted on conflict).

### 3.7 Goals

| Method & path | Body | Response | Notes |
|---|---|---|---|
| `GET /api/goals` | `?status=active\|paused\|needs_you\|done\|archived\|all` (default: not archived), `?kind=goal\|followup\|all` (default `goal`) | `{ "items": [Goal] }` | ordered: `needs_you`, `active`, `paused`, `done`; within a status by `position` |
| `POST /api/goals` | `{ "title", "steps": [string \| Step], "schedule"?: Schedule, "first_run"?: "now" \| "next_schedule", "parent_id"?: string, "idea_id"?: string, "trigger"?: GoalTrigger \| null }` | `201 Goal` | creates the hidden thread; emits `goal.updated`; `idea_id` marks that idea `done` |
| `GET /api/goals/:id` | — | `Goal` | |
| `PATCH /api/goals/:id` | `{ "title"?, "status"?: "active"\|"paused"\|"done"\|"archived", "steps"?: [Step], "schedule"?: Schedule, "progress"?: string, "parent_id"?: string\|null, "position"?: int, "seen"?: true, "trigger"?: GoalTrigger\|null }` | `Goal` | `trigger: null` removes the event trigger; `status: active` from `paused\|done\|archived` recomputes `next_run_at` (Resume / Reactivate; archived goals stay reactivatable); `status: done` = Mark complete (`next_run_at = null`, one completion `goal_update` card); `seen: true` resets `surfaced_blocked_count` |
| `DELETE /api/goals/:id` | — | `204` | archives (keeps runs; reactivatable via `PATCH`); emits `goal.deleted`. Follow-ups: Cancel |
| `POST /api/goals/:id/run` | `{}` | `202 GoalRun` (status `running`) | ignores schedule, caps and `off`; `409 busy` if already running |
| `POST /api/goals/:id/runs/:run_id/stop` | `{}` | `202 GoalRun` | interrupts the background `query()` → `status: failed`, `error: "stopped by owner"`, cancels its deferred approval, releases the browser mutex; emits `goal_run.updated` |
| `GET /api/goals/:id/runs` | `?before=&limit=` | `{ "items": [GoalRun], … }` | |

Goal:
```json
{
  "id": "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9", "title": "Watch the school emails and keep the family calendar current",
  "kind": "goal", "status": "active", "parent_id": null, "position": 2, "created_tainted": false,
  "steps": [ { "title": "Watch school emails and the district site weekly", "done": false, "note": null }, { "title": "Put key dates on the family calendar", "done": false, "note": "Needs approval for calendar_create" } ],
  "progress": "Checked the district site and both newsletters. Picture day moved to Nov 4.",
  "schedule": { "type": "weekly", "days": [1], "at": "07:30" },
  "next_run_at": "2026-10-27T12:30:00.000Z", "last_run_at": "2026-10-25T12:30:04.000Z",
  "thread_id": "2a1b…", "run_count": 6, "surfaced_blocked_count": 0, "last_surfaced_blocked_at": null, "blocked_message": null,
  "pending_approval_id": null, "running_run_id": null, "followup_message": null,
  "trigger": null, "replies_today": 0,
  "created_at": "2026-09-14T15:00:00.000Z", "updated_at": "2026-10-25T12:31:10.000Z"
}
```
`trigger` (SPEC §4.10 event triggers, `null` = schedule only): `GoalTrigger = { "type": "whatsapp_message", "chats": [jid] (1–10; `<digits>@s.whatsapp.net`, `<digits>@lid` or `<id>@g.us`), "contacts_label": string (≤ 120, what the UI shows: "When <label> messages"), "daily_reply_cap": int 0–200 (default 20) }`, e.g. `{ "type": "whatsapp_message", "chats": ["207700000000123@lid"], "contacts_label": "Leela", "daily_reply_cap": 20 }`. A new message in one of `chats` runs the goal 15 s later (`GoalRun.trigger: "message"`), never overlapping. `replies_today` = the goal's WhatsApp sends today (server-local day); at `daily_reply_cap` further rule-allowed sends ask.
`kind ∈ goal | followup` (`followup` = one-shot created by `schedule_followup`; `followup_message` is its text, delivered per SPEC §4.10). `Step = { "title": string, "done": bool, "note": string|null }`. `Schedule` as SPEC §8.1. `running_run_id` is set while a run is in flight (Stop control).

GoalRun:
```json
{ "id": "…", "goal_id": "5e6f…", "status": "completed", "trigger": "schedule",
  "started_at": "2026-10-25T12:30:04.000Z", "finished_at": "2026-10-25T12:31:10.000Z", "duration_ms": 66000,
  "progress": "Checked the district site and both newsletters. Picture day moved to Nov 4.",
  "surfaced": true, "message": "Picture day moved to Tue Nov 4 (was Oct 28). Want me to update the family calendar?",
  "output": { "progress": "…", "surface": true, "message": "…", "next_run_minutes": null, "steps": [], "status": "active" },
  "error": null, "session_id": "a4c1…", "approval_id": null, "num_turns": 7, "cost_usd": 0.42 }
```
`status ∈ running | completed | failed | deferred | skipped`; `trigger ∈ schedule | manual | resume | message` (follow-ups create no run; `message` = an event-triggered run, SPEC §4.10). `deferred` = paused on a background approval (`approval_id` set; `output: null`; `num_turns`/`cost_usd` recorded); the resumed run is a new row with `trigger: resume`.

### 3.8 Ideas

| Method & path | Body | Response |
|---|---|---|
| `GET /api/ideas` | `?status=new` (default) `\| done \| dismissed \| expired \| all`, `?before=&limit=` | `{ "items": [Idea], … }` |
| `POST /api/ideas/generate` | `{}` | `202 { "batch_id": "…" }` (`409 busy` if a run is in flight); progress via `ideas.batch` |
| `GET /api/ideas/batches/:id` | — | `IdeasBatch` (refetch after `hello.replay: reset`) |
| `POST /api/ideas/:id/do` | `{ "thread_id"?: "main", "prompt"?: string }` | `200 { "idea": Idea, "message_id": "…" }` — posts an `idea_reply` card then an owner message (`via: "idea"`) with `prompt` (edited) or `idea.prompt` into the thread (default `main`) |
| `POST /api/ideas/:id/dismiss` | `{ "reason"?: "not_useful" \| "already_done" \| "later" }` | `200 Idea` (`later` → `status: new` again after 7 days with `resurfaced: true`) |

Idea:
```json
{ "id": "…", "title": "Cancel the gym you haven't used since July", "why_now": "You mentioned the $49 charge twice and your runs moved outdoors.",
  "prompt": "Help me cancel my Equinox membership. Find the cancellation terms first and show me before you do anything.",
  "category": "money", "urgency": "soon", "related_goal_id": null,
  "proposes_goal": null,
  "status": "new", "batch_id": "b-2026-10-25-1", "created_at": "2026-10-25T08:00:40.000Z", "acted_at": null, "expires_at": "2026-11-08T08:00:40.000Z", "dismiss_reason": null, "resurfaced": false }
```
`proposes_goal` is `null` or `{ "title", "steps": [string], "schedule": Schedule }` (such ideas also appear in Goals → Suggested; Start → `POST /api/goals { …, idea_id }`).

IdeasBatch:
```json
{ "id": "b-2026-10-25-1", "status": "completed", "trigger": "schedule", "count": 5, "skipped_duplicates": 2, "error": null, "started_at": "2026-10-25T08:00:00.000Z", "finished_at": "2026-10-25T08:00:40.000Z" }
```
`status ∈ running | completed | failed | skipped` (`skipped` = proactivity `off`); `trigger ∈ manual | schedule | onboarding | import`; `error` is `{ "code", "message" } | null`.

### 3.9 Artifacts

| Method & path | Body | Response | Notes |
|---|---|---|---|
| `GET /api/artifacts?before=&limit=&q=&pinned=1` | — | `{ "items": [Artifact], … }` | `q` = title/description substring; pinned first |
| `GET /api/artifacts/:id` | — | `Artifact` | metadata only |
| `PATCH /api/artifacts/:id` | `{ "title"?: string, "pinned"?: bool }` | `Artifact` | emits `artifact.updated` |
| `DELETE /api/artifacts/:id` | — | `204` | sets `deleted_at`, deletes the folder; emits `artifact.deleted` |
| `GET /api/artifacts/:id/history` | — | `{ "items": [ { "ts": "2026-10-25T18:20:00.000Z", "bytes": 18234 } ] }` | previous folder versions (`.history/<ts>/`, last 10) |
| `POST /api/artifacts/:id/restore` | `{ "ts": "…" }` | `Artifact` | current folder goes to history first; emits `artifact.updated` |
| `POST /api/artifacts/:id/ticket` | `{}` | `201 { "url": "https://<host>:7778/artifacts/<id>/?ticket=<opaque>", "expires_at": "…" }` | one-time 60 s ticket for web views / Open in browser (§4) |
| `GET /api/artifacts/:id/export?format=zip\|entry` | — | file download (bearer) | `zip` = the whole folder; `entry` = the entry file with `Content-Disposition: attachment` |
| `GET /artifacts/:id/` and `GET /artifacts/:id/<path>` | — | static | §4 (artifact origin, ticket/cookie auth) |

Artifact:
```json
{ "id": "lisbon-packing-list", "title": "Lisbon packing list", "kind": "html", "entry": "index.html", "entry_media_type": "text/html", "entry_bytes": 18234,
  "url": "/artifacts/lisbon-packing-list/", "thumbnail": "/artifacts/lisbon-packing-list/thumbnail.png",
  "description": "3-day trip, Oct 30 – Nov 2", "bytes": 18234, "pinned": false, "thread_id": "main", "message_id": "…",
  "created_at": "2026-10-25T18:20:00.000Z", "updated_at": "2026-10-25T18:20:00.000Z", "deleted_at": null }
```
`kind ∈ html | md | pdf | file`. Artifact ids are slugs `^[a-z0-9][a-z0-9-]{1,62}$` chosen by Maeve; the server **rejects** an invalid or taken id at `publish_artifact` (tool `isError` naming the folder to use) rather than renaming it (SPEC §4.9). `url` and `thumbnail` are **relative** to the artifact origin (§4); native views fetch `thumbnail` with the bearer header; web views load the ticketed URL. `deleted_at` non-null → cards render "Deleted".

### 3.10 Memory

| Method & path | Body | Response |
|---|---|---|
| `GET /api/memory` | — | `{ "items": [MemoryFile] }` |
| `GET /api/memory/:name` | — | `{ "name": "CLAUDE", "path": "CLAUDE.md", "content": "…", "bytes": 1203, "updated_at": "…", "updated_by": "server", "readonly_ranges": [ { "start_line": 31, "end_line": 41, "label": "Memory index (maintained by Maeve Core)" }, { "start_line": 43, "end_line": 50, "label": "Current settings (maintained by Maeve Core)" } ] }` |
| `PUT /api/memory/:name` | `{ "content": string }` | `200 MemoryFile` — copies the old version to `.history/` first; a `PUT` that edits inside a readonly range is accepted but the block is regenerated (the editor warns); emits `memory.updated` |
| `GET /api/memory/:name/history` | — | `{ "items": [ { "id": "preferences.2026-10-24T03-30-00.000Z.md", "ts": "…", "bytes": 1190 } ] }` |
| `POST /api/memory/:name/restore` | `{ "id": "preferences.2026-10-24T03-30-00.000Z.md" }` | `200 MemoryFile` |
| `POST /api/memory/import` | `{ "text"?: string, "file"?: { "name", "media_type", "data": "<base64>" } }` (≤ 2 MB) | `202 { "batch_id": "…" }` — merge run (SPEC §4.12); progress via `ideas.batch` with `trigger: import`, result via `memory.updated` |

`name ∈ CLAUDE | profile | preferences | people | routines | projects`. `CLAUDE` maps to `~/Maeve/CLAUDE.md`; the server regenerates its "Memory index" and "Current settings" blocks after any save (DATA.md §6). The block markers are `<!-- maeve:memory-index:start -->`/`:end` and `<!-- maeve:settings:start -->`/`:end`; `readonly_ranges` is the contract the editor uses (markers are informational).

MemoryFile: `{ "name": "preferences", "path": "memory/preferences.md", "bytes": 1203, "lines": 41, "updated_at": "2026-10-25T03:30:12.000Z", "updated_by": "owner" | "maeve" | "reflection" | "server" | "import" }`.

### 3.11 Settings

- `GET /api/settings` → `Settings`.
- `GET /api/models` → `{ "items": [{ "id": "claude-fable-5-1", "label": "Fable 5.1", "description": "Most capable. Best for hard reasoning and long tasks.", "default": true }, …] }`: the values `model`/`background_model` accept (`claude-fable-5-1`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`), in picker order; `default` marks the model `null` means.
- `PATCH /api/settings` → `Settings` (partial body; unknown keys → `400`; read-only keys `updated_at` are **ignored**, so a client may PATCH a modified full copy). Emits `settings.updated`. Applies live: `effort` → `applyFlagSettings` on running sessions; `caution`/`proactivity` → gate + scheduler + CLAUDE.md "Current settings" rewrite + per-turn hook context; `connectors_disabled` → `toggleMcpServer` on live sessions + gate deny now, `disallowedTools` at next session start; `agent_name`/`vibe` → CLAUDE.md rewrite + `prompt_version` bump (fresh sessions); `connector_modes`/`site_modes` → gate now; `model` → `Query.setModel()` on every live session (if that fails, an idle session closes and resumes with the new model on its next turn) and `GET /api/status` `model` follows at once; `background_model` → the next goal, ideas or reflection run.

Settings (all keys always present):
```json
{ "agent_name": "Maeve", "vibe": "warm", "avatar": "alpaca",
  "caution": "standard", "proactivity": "normal", "effort": null, "model": null, "background_model": null,
  "quiet_hours": { "start": "23:00", "end": "07:00" }, "ideas_time": "08:00", "reflection_time": "03:30",
  "connectors_disabled": [], "connector_modes": {}, "site_modes": {}, "browser_blocked_origins": [],
  "read_aloud": false, "read_aloud_voice": { "mac": null, "ios": null }, "notifications": true,
  "timezone": "America/Chicago", "onboarding_done": true, "computer_control": false,
  "updated_at": "2026-10-25T18:00:00.000Z" }
```
`autopilot_spend_limit` (number or `null`, default `200`; SPEC §6.3): with `caution: autopilot`, purchases above it still ask, `null` = no limit. Apps PATCH `null` explicitly to remove the limit and treat the key as optional on older servers.

`web_browser` (SPEC §4.7b): `"maeve"` (default, Chrome for Testing) or `"safari"` (the `browser` server works in a window of the owner's Safari); a change reopens idle sessions like `computer_control`.

`computer_control` (SPEC §4.23): the `computer` MCP server is registered only while `true`; turning it on reopens idle sessions (resumed) with the server, turning it off revokes every task grant and the gate denies `mcp__computer__*` at once. Apps must treat the key as optional (older servers omit it) and never PATCH it as `null`.
`awareness` (§3.22; always present, every field has a default; a `PATCH` may send any subset of its keys, merged key by key):
```json
{ "enabled": true, "paused_until": null,
  "exclude_apps": ["com.1password.1password", "com.agilebits.onepassword7", "com.bitwarden.desktop", "com.apple.keychainaccess", "com.apple.Passwords", "com.manushresth.maeve.mac"],
  "exclude_domains": [], "retention_days": 30,
  "beats": { "morning": "09:00", "midday": "13:30", "evening": "18:30", "weekly": true },
  "nudges": { "drift": true, "breaks": true, "meetings": true, "automation": true, "open_loops": true },
  "break_minutes": 90, "muted_kinds": [] }
```
`beats` and `nudges` are sent whole (all their keys) when they are sent. `muted_kinds` holds `Nudge.kind` values; the server adds a kind after three "not useful" (§3.22).

**Decision:** channel settings are not in `Settings`; they live on the `Channel` object (§3.14) so this object stays strict and there is one source of truth.

### 3.12 Connectors

| Method & path | Body | Response | Notes |
|---|---|---|---|
| `GET /api/connectors` | — | `{ "items": [Connector] }` | from the `main` Query's `mcpServerStatus()` (polled until no server is `pending`, ≤ 30 s) merged with the `connectors` table and settings |
| `POST /api/connectors` | `{ "name": "^[a-z0-9-]{2,32}$", "type": "http" \| "sse" \| "stdio", "url"?: string, "headers"?: { k: string \| { "secret": "NAME" } }, "command"?: string, "args"?: string[], "env"?: { k: string \| { "secret": "NAME" } }, "secrets"?: { "NAME": "<value>" }, "preset_id"?: string }` | `201 Connector` | `409 conflict` on name clash (incl. `maeve`, `browser`, `apple`, `whatsapp`, claude.ai names); `400` with `details.field`. Secret values are written to Keychain (`ai.maeve.connector.<NAME>`) and never echoed. Emits `connectors.updated`, `secrets.updated`. |
| `PATCH /api/connectors/:name` | `{ "enabled"?: bool, "url"?, "headers"?, "command"?, "args"?, "env"?, "secrets"?: { "NAME": "<value>" } }` | `Connector` | `enabled` applies live (`toggleMcpServer` + gate); other fields at the next session start (`applies_at_next_session: true`). `:name` is URL-encoded (`claude.ai%20Gmail`). Built-in and claude.ai connectors accept `enabled` only. Emits `connectors.updated`. |
| `DELETE /api/connectors/:name` | — | `204` | owner-added/Maeve-built only (`403` otherwise); deletes its Keychain items; emits `connectors.updated`, `secrets.updated` |
| `POST /api/connectors/:name/test` | `{}` | `200 { "ok": true, "tools": [string] } \| 200 { "ok": false, "error": "…" }` | starts the server once in a throwaway client (Add sheet "Test connection") |
| `POST /api/connectors/:name/reconnect` | `{}` | `202 { "auth_url": "https://…" \| null }` | `reconnectMcpServer` on `main`, re-poll; `auth_url` is the cached elicitation URL (SPEC §4.16) |

Connector:
```json
{ "name": "linear", "source": "stdio", "type": "stdio", "status": "connected", "enabled": true, "mode": "default",
  "owner_added": true, "built_by_maeve": false, "preset_id": "linear",
  "description": "Linear (added by you)",
  "url": null, "command": "npx", "args": ["-y", "@linear/mcp-server"], "env_keys": ["LINEAR_API_KEY"], "header_keys": [], "secret_names": ["LINEAR_API_KEY"],
  "tools": [ { "name": "list_issues", "wire": "mcp__linear__list_issues", "class": "read" }, { "name": "create_issue", "wire": "mcp__linear__create_issue", "class": "action_remote" } ],
  "tool_count": 9, "auth_url": null, "last_error": null, "applies_at_next_session": false, "starter_prompt": "What's assigned to me in Linear?", "active_in_sessions": true,
  "created_at": "2026-10-25T18:00:00.000Z", "updated_at": "2026-10-25T18:00:00.000Z" }
```
`source ∈ claudeai | sdk | http | sse | stdio`; `type ∈ http | sse | stdio | null` (owner-added/Maeve-built only); `status ∈ connected | pending | needs_auth | failed | disabled` (SDK `McpServerStatus`, hyphen mapped); `mode ∈ default | read_only | always_ask` (= `settings.connector_modes[name]`); `class ∈ read | ui | action_remote | send | money | delete | browser_input | bash | local_write | self_edit | ask` (`ask` = unclassified tool of an unknown server, SPEC §4.16). `maeve`, `browser`, `apple`, `whatsapp` are always listed with `source: sdk | http | sdk | stdio` and `owner_added: false`. Header/env **values** are never returned — only `header_keys`/`env_keys` (the key names) and `secret_names`. Presets are an app-bundled JSON (`connector-presets.json`: `{ id, name, type, url|command, args, secret_names, docs_url, env_template }`); no endpoint.

### 3.13 Browser

| Method & path | Body | Response | Effect |
|---|---|---|---|
| `POST /api/browser/open` | `{}` | `200 BrowserStatus` | Mac: raises the Chromium window (SPEC §4.7). |
| `POST /api/browser/takeover` | `{ "driving": true }` | `200 BrowserStatus` | sets/clears `owner_driving` (10-min idle auto-clear; set automatically on login detection). |
| `POST /api/browser/stop` | `{ "thread_id": "main" }` | `202 BrowserStatus` | interrupts the driving thread's turn; the `browser_task` card goes `stopped`. |
| `GET /api/browser` | — | `BrowserStatus` | |

BrowserStatus (also the payload of the `browser.status` event):
```json
{ "state": "running", "thread_id": "main", "url": "https://www.amazon.com/gp/cart/view.html", "host": "www.amazon.com", "title": "Amazon.com Shopping Cart", "favicon": "https://www.amazon.com/favicon.ico", "owner_driving": false, "card_message_id": "…", "cart": { "merchant": "Amazon", "host": "www.amazon.com", "count": 2, "url": "https://www.amazon.com/gp/cart/view.html" }, "updated_at": "2026-10-25T18:05:30.000Z" }
```
`state ∈ idle | running | needs_login | owner_driving | stopped`; `cart` is `null` when none is tracked (SPEC §4.8).

### 3.13b Computer control (SPEC §4.23)

| Method & path | Body | Response | Effect |
|---|---|---|---|
| `GET /api/computer` | — | `{ "enabled": true, "helper": true, "accessibility": true, "screen_recording": false, "active_threads": ["main"], "error": null }` | `enabled` = `settings.computer_control`; `helper` = `~/Maeve/bin/maeve-computer` exists; `accessibility` / `screen_recording` = what macOS grants **the server process** (`null` when the helper cannot run, `error` says why); `active_threads` = threads that used a computer tool in the last 15 min. |
| `POST /api/computer/stop` | `{}` | `{ "stopped_threads": ["main"] }` | the capsule's Stop / ⌘⎋: revokes every computer task grant and interrupts each active thread exactly like `POST /api/threads/:id/stop`. |
| `POST /api/computer/iphone/test` | `{}` | `{ "state": "connected", "message": "Connected to the iPhone.", "image": "data:image/png;base64,…" }` | SPEC §4.24 Settings → Test iPhone: opens iPhone Mirroring (≤ 15 s), captures its window once. `state` ∈ `connected · connecting · locked · unavailable · not_set_up · unknown · error`; `image` is null when nothing could be captured (`message` says why, e.g. the Screen Recording fix). Works whether or not `computer_control` is on. |

The app shows the "controlling your Mac" capsule from `activity` frames: an `activity { phase: start }` whose `tool` starts with `mcp__computer__` adds the thread; `turn.completed` for that thread removes it.

### 3.14 Channels (ARCH §WhatsApp; SPEC §4.20)

| Method & path | Body | Response | Notes |
|---|---|---|---|
| `GET /api/channels` | — | `{ "items": [Channel] }` | v1: one item, `whatsapp` |
| `POST /api/channels/whatsapp/link` | `{}` | `202 Channel` (`status: qr` once the bridge emits a code, else `connecting`) | starts the bridge if needed; `409 conflict` when already `linked` |
| `PATCH /api/channels/whatsapp` | `{ "enabled"?: bool, "mode"?: "self" \| "contact", "allowed_numbers"?: string[] (E.164), "notify"?: bool, "reply_in_whatsapp"?: bool, "watched_chats"?: [{ "jid", "name"?, "muted"? }] (≤ 50, replaces the list) }` | `Channel` | `enabled: false` stops routing (bridge stays linked); `watched_chats` names/phones are resolved by the server (LID map); emits `channel.updated` |
| `GET /api/channels/whatsapp/chats` | `?q=<name or number>&limit=` (default 20, max 50) | `{ "items": [WhatsappChat] }` | chats (LID and phone) and address-book people matching `q`; empty `q` = most recent chats. For the trigger / watched-chat pickers |
| `DELETE /api/channels/whatsapp` | — | `204` | unlink: stops the bridge, deletes `~/Maeve/channels/whatsapp/store`, `status: unlinked`; emits `channel.updated` |
| `POST /api/channels/whatsapp/inbound` | bridge event JSON | `204` | **not for apps**: loopback only, auth = `X-Maeve-Secret` (per-boot webhook secret passed to the bridge via env); bearer tokens are rejected here |

Channel:
```json
{ "channel": "whatsapp", "status": "linked", "phone": "+15125550100", "enabled": true,
  "mode": "self", "allowed_numbers": [], "notify": true, "reply_in_whatsapp": true,
  "watched_chats": [ { "jid": "207700000000123@lid", "name": "Leela Kapoor", "phone": "+447700900123" } ],
  "linked_at": "2026-10-25T18:30:00.000Z", "last_error": null, "qr_png": null, "updated_at": "2026-10-25T18:30:00.000Z" }
```
`watched_chats` ("Notify me when <name> messages", SPEC §4.20): a message from someone else in one of these chats → a `notification` (source `channel`, `ref: { channel: "whatsapp", chat_jid }`) and its card in `main` with `reply_prefill`. `muted: true` = the card only, no `notification`; it is absent when off, and a PATCH that leaves it out keeps the stored value. `phone` is `null` for groups and unmapped LIDs.
WhatsappChat: `{ "jid": "207700000000123@lid", "name": "Leela Kapoor", "phone": "+447700900123", "is_group": false, "last_message_at": "2026-10-29T22:00:00.000Z" }` (`name` falls back to the phone, `last_message_at` is `null` for address-book people without a chat).
`status ∈ unlinked | qr | connecting | linked | error`; `phone` is `null` unless `linked`; `qr_png` is a `data:image/png;base64,…` URL **only while `status == qr`** (every QR refresh re-emits `channel.updated`); `last_error` is set with `error` (Settings shows it + Retry).

### 3.15 Secrets (Keychain-backed; names only on the wire)

| Method & path | Body | Response | Notes |
|---|---|---|---|
| `GET /api/secrets` | — | `{ "items": [Secret] }` | names and metadata only |
| `PUT /api/secrets/:name` | `{ "value": string, "agent_may_use"?: bool }` | `200 Secret` | create or replace (`name` `^[A-Z][A-Z0-9_]{1,40}$`); the value goes to Keychain `ai.maeve.connector.<NAME>` via stdin, never logged; emits `secrets.updated` |
| `PATCH /api/secrets/:name` | `{ "agent_may_use": bool }` | `200 Secret` | off → connectors/tools needing it fail to start with `last_error: "secret disabled"` |
| `DELETE /api/secrets/:name` | — | `204` | `409 conflict` while a connector references it (the error lists them); emits `secrets.updated` |

Secret: `{ "name": "LINEAR_API_KEY", "used_by": ["linear"], "agent_may_use": true, "created_at": "…", "updated_at": "…", "last_used_at": "…", "source": "owner" | "needs_input" }`. Values are write-only everywhere in this protocol.

### 3.16 Inputs (`needs_input` flow, SPEC §4.5–4.6)

| Method & path | Body | Response | Notes |
|---|---|---|---|
| `GET /api/inputs?status=pending` | — | `{ "items": [InputRequest] }` | |
| `POST /api/inputs/:id` | `{ "values": { "<name>": "<value>" } }` | `200 InputRequest` (`status: done`) | secret fields → Keychain (`PUT /api/secrets` semantics, `source: needs_input`), resolved to the model as `STORED as $NAME`; text fields returned verbatim; values never stored in messages/audit/logs; `409` if not pending |
| `POST /api/inputs/:id/cancel` | `{}` | `200 InputRequest` (`status: cancelled`) | the tool returns `CANCELLED` |

InputRequest (also embedded in the `needs_input` card):
```json
{ "id": "…", "thread_id": "main", "message_id": "…", "title": "Linear API key", "body": "Create one under Linear → Settings → API. Maeve only ever sees its name.",
  "fields": [ { "name": "LINEAR_API_KEY", "label": "API key", "kind": "secret", "hint": "starts with lin_api_" } ],
  "store": "keychain", "status": "pending", "created_at": "…", "resolved_at": null, "cancel_reason": null }
```
`status ∈ pending | done | cancelled`; `cancel_reason ∈ stop | thread_deleted | server_restart | owner | null`. A pending input blocks its turn exactly like an approval (thread `waiting`, mascot `needs_you`).

### 3.17 Skills

`GET /api/skills` → `{ "items": [ { "name": "shopping", "description": "Find, compare and buy products…", "starter": "Find me a good deal on …", "path": ".claude/skills/shopping/SKILL.md", "updated_at": "…", "edited_by_owner": false } ] }` from SKILL.md frontmatter (SPEC §9); `starter` defaults to the first sentence of `description`. Emits `skills.updated` after Maeve or the owner edits a skill.

### 3.18 Search

`GET /api/search?q=<text>&scope=all|messages|threads|artifacts|goals&limit=20` → 
```json
{ "messages": [ { "message_id": "…", "thread_id": "main", "thread_title": "Maeve", "snippet": "…remember I'm **vegetarian**…", "created_at": "…" } ],
  "threads": [ { "id": "…", "title": "Lisbon trip" } ], "artifacts": [ { "id": "lisbon-packing-list", "title": "Lisbon packing list" } ], "goals": [ { "id": "…", "title": "…" } ],
  "memory": [ { "name": "preferences", "snippet": "- vegetarian (2026-10-25)" } ], "recent_threads": [ { "id": "main", "title": "Maeve" } ] }
```
Messages via SQLite FTS5 (`messages_fts`, snippets with `**` highlights); the rest by case-insensitive substring. `recent_threads` = last 5 viewed (for the ⌘K palette's first rows).

### 3.19 Data and diagnostics

| Method & path | Body | Response | Notes |
|---|---|---|---|
| `POST /api/data/export` | `{}` | `200` zip download | `~/Maeve` minus `browser-profile/`, `browser-out/`, `channels/`, `bin/`, `tls/`, `logs/`, `secrets.json`, `maeve.db-wal/-shm` (a checkpoint runs first) |
| `POST /api/data/reset` | `{ "what": "ideas" \| "all" }` | `200 { "reset": [...] }` | `ideas` = delete all idea rows; `all` = wipe memory (history kept in the export the app offers first), threads except a fresh `main`, goals, ideas, artifacts, approvals; keeps devices, settings, connectors, channels, secrets; emits `server.status { kind: "reset" }` then every client refetches |
| `GET /api/diagnostics` | — | `200` zip download | last 2,000 server log lines (tokens/secrets redacted), db row counts per table, versions, `GET /api/status`, last 50 audit rows redacted, connector statuses |

### 3.21 Vault: saved logins and cards (SPEC §4.15b)

Metadata only on the wire; the two `reveal` calls are the only way a value leaves Core, and only to a paired device after an explicit tap. No WS event: the app refetches after a change.

| Method & path | Body → response | Notes |
|---|---|---|
| `GET /api/vault` | → `{ logins: [ { id, label, domains[], username_hint, has_totp, agent_may_use, source, created_at, updated_at, last_used_at } ], cards: [ { id, label, cardholder, brand, last4, exp, billing, agent_may_use, … } ], providers: [ { id: "op" \| "bw", name, enabled } ] }` | `providers` lists only installed CLIs |
| `POST /api/vault/logins` | `{ label?, domains[], username, password, totp?, notes?, agent_may_use? }` → `201` login | `domains`: `example.com` (registrable) or `https://login.example.com` (exact origin); `totp`: base32 or `otpauth://` |
| `PATCH /api/vault/logins/:id` | any subset → login | omitted secret fields keep their value |
| `DELETE /api/vault/logins/:id` | → `204` | deletes the Keychain item |
| `POST /api/vault/logins/:id/reveal` | → `{ username, password, totp, totp_code, notes }` | owner UI only |
| `POST /api/vault/cards` · `PATCH`/`DELETE /api/vault/cards/:id` · `POST /api/vault/cards/:id/reveal` | `{ label?, cardholder, number, exp: "MM/YY", cvc, billing? }` / reveal → `{ number, cvc }` | |
| `GET /api/vault/import` | → `{ found: { file, format, count, modified_at } \| null, steps }` | newest export CSV in `~/Downloads` (last 24 h) |
| `POST /api/vault/import` | `{ file }` (from `GET`) or `{ csv }` → `{ format, imported, duplicates, skipped, deleted_file, message }` | `file` is deleted after import; `message` = "Imported 214 logins, 3 skipped. Deleted Passwords.csv from Downloads." |
| `PATCH /api/vault/providers` | `{ op?, bw? }` → `{ providers }` | on-demand lookup by domain through the `op` / `bw` CLI |

### 3.22 Awareness (frontmost app, bundle id, window title, browser URL; no screenshots, no OCR)

The Mac app reports what is in front; the server derives spans, the day rollup and the one-line status. Settings: `Settings.awareness` (§3.11).
App names, titles and URLs are untrusted external content: the server redacts titles on ingest, stores URLs without query or fragment, and labels
them `<external-content source="awareness">` wherever they reach the model.

| Method & path | Body → response | Notes |
|---|---|---|
| `POST /api/awareness/events` | `{ events: [AwarenessEvent] }` (≤ 500) → `{ accepted }` | send on app / title / URL change, on idle (`idle: true`, after 120 s without input) and on return, plus a heartbeat with the unchanged context every 60 s. Dropped (nothing stored): while `enabled: false` or paused, excluded apps/domains, events older than the newest stored one |
- `PUT /api/awareness/calendar` `{ events: [{ id, title, start }] }` → `{ accepted }` — the Mac app's EventKit snapshot (timed events, now to +36 h); replaces the previous one, held in memory, stale after 20 minutes.
| `GET /api/awareness/now` | → `AwarenessNow` | |
| `GET /api/awareness/day?date=YYYY-MM-DD` | → `AwarenessDay` | default today in `Settings.timezone` |
| `POST /api/awareness/focus` | `{ title, minutes }` (1–720) → `FocusSession` | one at a time; a new one ends the running one |
| `DELETE /api/awareness/focus` | → `FocusSession` (ended) | `404` when none runs |
| `PUT /api/awareness/intentions` | `{ date?, items: [string] }` (≤ 3) → `{ date, items }` | replaces that day's list |
| `POST /api/awareness/nudges/:id/feedback` | `{ useful }` → `Nudge` | 3+ "not useful" and no "useful" for a kind within 14 days → the kind joins `awareness.muted_kinds` (`settings.updated`) |

```
AwarenessEvent = { at: ISO, app: "Xcode", bundle_id: "com.apple.dt.Xcode", title: string|null, url: string|null, idle: bool }
AwarenessNow   = { line, paused, enabled, focus: FocusSession|null, next_event: { title, starts_at }|null, pending_approvals }
AwarenessDay   = { date, tracked_minutes, focus_minutes, switches, top: [{ app, minutes }], spans: [{ started_at, ended_at, app, title, host }],
                   intentions: [string], focus_sessions: [FocusSession] }
FocusSession   = { id, title, started_at, ends_at, ended_at: ISO|null, drift_minutes }
Nudge          = { id, kind: morning|midday|evening|weekly|drift|break|meeting|automation|open_loop, text, created_at, useful: bool|null }
```
Spans: a span runs from its first event to the last event with the same `(bundle_id, title, url)`. A switch within 3 minutes ends the previous
span at the switch; an idle event ends it at its last event; a silence over 3 minutes closes it where it stood.
`line` (server-computed, first that applies): `"2 need you"` (pending approvals) · `"Standup in 8 min"` (`next_event` within 15 min) · `"Paused"` ·
`"Focus: notch panel · 22 min left"` · `"Xcode · 38 min"` (time in the app in front, across title changes) · `""`.
`focus_minutes` = focus session length minus `drift_minutes`. `top` holds at most 8 apps.
`next_event` is the next timed Apple Calendar event in the coming 12 hours, read every 10 minutes while `nudges.meetings` is on (SPEC §4.25); otherwise null.
While a focus session runs the server holds non-urgent `notification` events and their cards and sends them when it ends (SPEC §4.25).
Beats and nudges arrive as `notification` events with `source: "system"` plus `nudge_id` / `nudge_kind`; break, meeting and drift nudges have no card in the thread.

### 3.23 Usage and restart

| Method & path | Response | Notes |
|---|---|---|
| `GET /api/usage` | `{ today: UsageBucket, week: UsageBucket }` | `UsageBucket = { runs, cost_usd, by_kind: { [kind]: { runs, cost_usd } } }`; background runs only (`goal`, `ideas`, `reflection`, `import`, `meeting`, `awareness`), cost as estimated by the SDK; `today` = since local midnight, `week` = the last 7 local days |
| `POST /api/admin/restart` | `{ restarting: true }` | Core stops gracefully about 200 ms later; launchd starts it again (started by hand, it re-runs its own command line). Clients reconnect as after any restart (§5.3) |

### 3.20 Files (read-only; Library → Files/Media, status-card paths)

| Method & path | Response | Notes |
|---|---|---|
| `GET /api/files?path=tools` | `{ "path": "tools", "entries": [ { "name": "spending", "kind": "dir" \| "file", "bytes": 0, "media_type": null, "updated_at": "…" } ] }` | roots: `tools`, `artifacts`, `attachments`, `.claude/skills`; `..` and symlinks out → `400` |
| `GET /api/files/raw?path=.claude/skills/shopping/SKILL.md` | file bytes with `Content-Type`, `Content-Disposition: inline; filename=` | bearer; same roots; used by QuickLook and the `status` card `ref.path` tap (opens read-only with `details.diff_preview` when present) |
| `GET /api/files/media` | `{ "items": [ { "path": "artifacts/trip/map.png", "url": "/artifacts/trip/map.png", "media_type": "image/png", "bytes": 1234, "updated_at": "…" } ] }` | images under `artifacts/**` and `attachments/**` |

---

## 4. Static files: `/artifacts/`, `/attachments/` and the artifact origin

- **Two origins.** The API/WS origin is `https://<host>:7777`. Model-authored HTML is served from a **separate artifact origin** `https://<host>:7778` (same certificate), so an artifact script can never reach `/api/*` or `/ws` same-origin, and no cookie is ever valid for the API. Artifact responses carry `Content-Security-Policy: default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'` and `Referrer-Policy: no-referrer`; web views block external navigation (links open in the system browser).
- `GET /artifacts/<id>/` serves the artifact's `entry` file; `GET /artifacts/<id>/<path>` serves any file inside `~/Maeve/artifacts/<id>/` (no `..`, no symlinks out of the folder, correct `Content-Type` by extension, `Content-Disposition: inline; filename=<name>`, `Cache-Control: no-cache`) **only for ids with a non-deleted `artifacts` row**; `browser-out/`, `downloads/` and anything without a row are `404`. `GET /artifacts/<id>` (no slash) → `301` to the slash form. `GET /artifacts/redteam/**` (fixtures) needs no auth so the red-team acceptance can run from Maeve's own browser (SPEC §4.6).
- `GET /attachments/<message_id>/<file>` serves owner and Maeve attachments (API origin or artifact origin, bearer or scoped cookie).
- **Auth for static files**, any of: `Authorization: Bearer` header (native views — the only method they use, through a `URLSession`-based image/file loader with an in-memory cache; `AsyncImage` is never used for protected media); or a scoped cookie `maeve_art_<id>=<opaque>` obtained from a **ticket**: `POST /api/artifacts/:id/ticket` → URL with `?ticket=<opaque>` (60 s, single use, bound to that artifact). A request with a valid `?ticket=` responds `302 Location: <same path without the query>` with `Set-Cookie: maeve_art_<id>=<opaque>; Path=/artifacts/<id>/; HttpOnly; Secure; SameSite=Lax; Max-Age=86400`, so sub-resources (css/js/images referenced relatively) load with the cookie. The cookie value is **not** the bearer; it is a per-artifact random secret the server stores in memory and invalidates on device revocation and restart. Bearer tokens are never accepted in a query string.
- Revoking a device (`DELETE /api/devices/:id`) also invalidates the tickets and cookies it minted.
- Markdown artifacts (`kind: md`): the app fetches the entry file with the bearer header and renders natively; the artifact origin also serves `GET /artifacts/<id>/?render=1` as a minimal HTML wrapper for "Open in browser" (server-side Markdown → HTML, no scripts).
- Sharing: apps share **files** (`GET /api/artifacts/:id/export`, attachments, QuickLook temp files), never URLs with credentials (SPEC §4.9).

---

## 5. WebSocket

### 5.1 Connect

`GET wss://<host>:7777/ws?since=<seq>` with `Authorization: Bearer <token>` (URLSession sets custom headers on WebSocket tasks — APPLE §7.1; both apps use URLSession, so **`?token=` is not accepted**). Unauthorised → HTTP `401` before upgrade. Revoked token mid-session → close code `4001` "token revoked". Protocol mismatch → close `4002`.

Immediately after upgrade the server sends `hello`, then replays (§5.3), then `replay.done`, then live events.

### 5.2 Envelope

Server → client, one JSON text frame per event:
```json
{ "seq": 10421, "ts": "2026-10-25T18:04:09.123Z", "type": "message.delta", "data": { "thread_id": "main", "message_id": "4b3a…", "text": " safe pick" } }
```
- `seq`: strictly increasing 64-bit integer per server process, shared by all connections (one global event log; **every connection receives the same frames** — nothing is per-connection except control frames). Restarting the server restarts `seq` at `1` with a new `hello.epoch`. Control frames (`hello`, `replay.done`, `ack`, `pong`) carry `seq: 0`; clients advance their replay cursor only on frames with `seq > 0`.
- `ts`: server time.
- `type`: dotted lowercase name (§7). `data`: object, never null.

Client → server:
```json
{ "id": "f0e1d2c3-b4a5-4968-8776-655443322110", "type": "user_message", "data": { "thread_id": "main", "text": "Find me running shoes under $120", "client_id": "f0e1d2c3-b4a5-4968-8776-655443322110" } }
```
- `id`: client-generated UUID; the server answers every client frame with an `ack` carrying the same `id`.
- `type`: one of §6. Unknown type → `ack { ok: false, error: { code: "invalid_request" } }`.

### 5.3 Reconnect and replay (`since`)

- The server keeps the last **10,000** events (or 24 h, whichever is smaller) in a ring buffer. On connect with `since=<seq>`:
  - `since < current` and `since ≥ buffer_start` → `hello.replay = "partial"`, then every event with `seq > since` in order, then `replay.done`.
  - `since ≥ current` → `hello.replay = "none"`, then `replay.done`.
  - `since` older than the buffer, or `since` from a previous `epoch`, or no `since` → `hello.replay = "reset"`: the client must refetch state over HTTP (`/api/threads`, `/api/threads/:id/messages?after=<last cursor>` for open threads, `/api/approvals`, `/api/inputs`, `/api/goals`, `/api/ideas`, `/api/artifacts`, `/api/settings`, `/api/channels`, `/api/status`) and then treat live events from `hello.seq` onward.
- Clients persist `(epoch, seq)` of the last processed event and send `since` on reconnect only when `epoch` matches `hello.epoch` — they learn the epoch from `hello`, so the first connection after a server restart always ends in `reset`.
- Replayed `message.delta` events are replayed verbatim; applying them is idempotent because every `message.completed` carries the full text. Clients may skip deltas for messages they already hold as `complete`.
- Reconnect backoff: 2, 4, 8, 16, 30, 30 … seconds (APPLE §7.1). iOS reconnects on `scenePhase == .active`.

### 5.4 Heartbeat

- Client sends `{ "id": "…", "type": "ping", "data": { "t": "2026-10-25T18:04:09.123Z" } }` every 20 s; server answers `pong { t, server_time }` (as an `ack`-less event, §7.1).
- The server closes a connection that has sent no frame for 60 s (code `4000` "idle"); the client reconnects with `since`.
- WebSocket protocol-level pings are also fine; they do not reset the 60 s timer (text frames do).

### 5.5 Ordering guarantees

Per thread, the server emits in this order and clients may rely on it: `message.created` (owner) → `turn.started` → [`activity`*, `message.created` (maeve, streaming) → `message.delta`* → `message.completed`, card `message.created`*, `approval.requested`/`approval.resolved`*, `input.requested`/`input.resolved`*]* → `turn.completed` → `mascot`. `thread.updated` may appear anywhere. Events from different threads interleave freely but each has a global `seq`.

---

## 6. Client → server events

Every client frame gets exactly one `ack` (§7.1).

### 6.1 `user_message`

```json
{ "id": "f0e1d2c3-b4a5-4968-8776-655443322110", "type": "user_message",
  "data": {
    "thread_id": "main",
    "text": "Buy the Brooks Ghost 16 in 10.5 from Amazon",
    "client_id": "f0e1d2c3-b4a5-4968-8776-655443322110",
    "attachments": [ { "kind": "image", "media_type": "image/jpeg", "data": "<base64>", "name": "receipt.jpg" } ],
    "reply_to_message_id": null,
    "intent": { "type": "buy", "card_id": "9f8e…", "product_id": "p2", "variant": { "name": "Color", "option": "Black" } }
  } }
```
- `text` required (1–20,000 chars) unless `attachments` is non-empty (then it may be `""`). **≤ 4 attachments** (SPEC §4.3): images `image/jpeg | image/png | image/webp | image/gif` ≤ 5 MB decoded, files `application/pdf | text/plain | text/csv | text/markdown` ≤ 10 MB decoded (`kind: "file"`).
- `reply_to_message_id` optional (quote; SPEC §4.2).
- `intent` optional: `{ "type": "add_to_cart" | "buy" | "book" | "visit" | "directions" | "view_more" | "view_cart" | "checkout" | "option" | "starter", "card_id"?: string, "product_id"?: string, "choice_id"?: string, "variant"?: { "name", "option" } }`. Button texts the app generates: add_to_cart → `Add <name> to cart` (with variant: `Add <name> (<option>) to cart`); buy → `Buy <name> from <merchant>`; book → `Book <name>`; visit → `Open <name> on <merchant>`; directions → `Directions to <name>`; view_more → `Show me more options` (with `product_id`: `Show me options similar to <name>`); view_cart → `Show me my cart at <merchant>`; checkout → `Check out my cart at <merchant>`; option → the choice's `text` (or `label`); starter → the starter text. **`do_idea`, `talk_about_goal`, `undo`, `followup` intents are set only by the server** on the owner messages it posts (via `POST /api/ideas/:id/do`, `POST /api/threads {goal_id}`, `POST /api/approvals/:id/undo`, follow-up delivery); apps never send them (`400` if they do).
- Effect: `messages` row (role `owner`, `via: app`) → `message.created` to all clients (with `client_id`) → pushed to the thread's SDK inbox (queued if a turn is running). `ack.result = { "message_id": "…" }`.
- Errors in `ack.error`: `not_found` (thread), `invalid_request`, `unavailable` (agent session failed to start; the server retries and emits `server.status`).

### 6.2 `stop`

```json
{ "id": "…", "type": "stop", "data": { "thread_id": "main", "cancel_queued": true } }
```
Calls `interrupt()` on the thread's session (SDK §2); `cancel_queued: true` (default) also drops Maeve-side queued owner messages and, when the runtime supports it, the CLI's queued turns: the server calls `(q.interrupt as (o?: { cancelQueued: boolean }) => Promise<void>)({ cancelQueued: true })` **only when** `q.capabilities.includes('interrupt_cancel_queued_v1')` (the parameter is untyped in sdk.d.ts); otherwise it flushes its own inbox only and reports what stayed queued. Pending approvals and inputs of that thread → `cancelled` (`cancel_reason: stop`). The streaming bubble finalises with `status: aborted`. `ack.result = { "cancelled_pending": 1, "dropped_queued": 0, "still_queued": 0 }`.

### 6.3 `approval_decision`

```json
{ "id": "…", "type": "approval_decision",
  "data": { "approval_id": "a1f5c2d3-7e8b-4c9d-a0b1-c2d3e4f5a6b7", "decision": "allow_scope", "scope": "always", "note": null,
            "draft": { "to": ["jane@x.com"], "cc": [], "bcc": [], "subject": "Re: invoice", "body": "Hi Jane — paid this morning, ref 4471. Thanks!" } } }
```
- `decision ∈ allow_once | allow_scope | deny`; `scope` required for `allow_scope` and must be in the approval's `offer`; `note` optional (≤ 500 chars) and returned to the model on deny as `The owner declined: <note>`; `draft` optional and only for approvals with `draft != null` — the server substitutes the edited fields into the tool input (`updatedInput`, SDK §6) or returns them to `request_approval` as `APPROVED with edits`.
- Effect: approval row decided → `approval.resolved` → `card.updated` for the card → the blocked `canUseTool`/tool promise resolves (or the goal run is resumed, SPEC §4.6) → one-time grant minted for `request_approval` kinds. `ack.result = { "approval": Approval }`. Errors: `conflict` (already decided), `invalid_request`.

### 6.4 `viewing`

```json
{ "id": "…", "type": "viewing", "data": { "thread_id": "main", "tab": "chat" } }
```
Tells the server which thread this device is looking at (`thread_id: null` to clear; `tab ∈ chat | goals | ideas | library | activity | settings | null`). Used for `unread` counts (incremented only while **no** connection views the thread) and to decide whether a client plays `celebrate`. Client rules: send `thread_id: null` on window close, `scenePhase != .active`, or leaving the Chat tab; re-send the current thread on return. The server clears a connection's viewing on disconnect. Notification suppression for the viewed thread is **client-side** (the server never filters frames per connection). `tab` does not clear Goals-tab badges; they clear per goal via `PATCH { seen: true }` when the goal is opened (SPEC §7 rule 2).

### 6.5 `ping`

```json
{ "id": "…", "type": "ping", "data": { "t": "2026-10-25T18:04:09.123Z" } }
```
Answered by `pong` (§7.1) instead of `ack`.

---

## 7. Server → client events

Each entry: when it fires, `data` schema, one complete example (envelope omitted except where `seq` matters).

### 7.1 Connection events

**`hello`** — first frame after upgrade.
```json
{ "seq": 0, "ts": "2026-10-25T18:04:00.000Z", "type": "hello",
  "data": { "protocol": 1, "version": "0.1.0", "server_id": "6f1c2b1e-6b4e-4a1b-9c1d-2f0d1e3a7b55", "epoch": "2026-10-25T08:00:00.000Z",
            "seq": 10400, "replay": "partial", "replay_from": 10388,
            "device": { "id": "0e4d…", "name": "Manu's iPhone", "platform": "ios" },
            "pending_approvals": 1, "pending_inputs": 0, "mascot": "needs_you",
            "settings": { "agent_name": "Maeve", "vibe": "warm", "avatar": "alpaca", "caution": "standard", "proactivity": "normal", "effort": null, "model": null, "background_model": null, "quiet_hours": { "start": "23:00", "end": "07:00" }, "ideas_time": "08:00", "reflection_time": "03:30", "connectors_disabled": [], "connector_modes": {}, "site_modes": {}, "browser_blocked_origins": [], "read_aloud": false, "read_aloud_voice": { "mac": null, "ios": null }, "notifications": true, "timezone": "America/Chicago", "onboarding_done": true, "updated_at": "2026-10-25T18:00:00.000Z" },
            "channels": [ { "channel": "whatsapp", "status": "linked", "phone": "+15125550100", "enabled": true, "mode": "self", "allowed_numbers": [], "notify": true, "reply_in_whatsapp": true, "linked_at": "…", "last_error": null, "qr_png": null, "updated_at": "…" } ],
            "server_time": "2026-10-25T18:04:00.000Z" } }
```
`replay ∈ partial | none | reset`; `replay_from` present only for `partial`. `data.seq` is the server's current head (the envelope `seq` is 0 for control frames); replayed events follow with their original `seq` values (all ≤ head). `device` for a config-token (Mac) connection is `{ "id": "mac", "name": "This Mac", "platform": "mac" }`.

**`replay.done`** — after replay (always sent, even for `none`/`reset`).
```json
{ "seq": 0, "ts": "…", "type": "replay.done", "data": { "seq": 10400, "replayed": 12 } }
```

**`ack`** — reply to a client frame. Carries the client's `id`; has no `seq` of its own (`seq: 0`).
```json
{ "seq": 0, "ts": "…", "type": "ack", "data": { "id": "f0e1d2c3-b4a5-4968-8776-655443322110", "ok": true, "result": { "message_id": "4b3a1c8e-0d1f-4e2a-9b7c-1a2b3c4d5e6f" } } }
```
Failure: `{ "id": "…", "ok": false, "error": { "code": "not_found", "message": "No such thread" } }`.

**`pong`** — reply to `ping` (`seq: 0`).
```json
{ "seq": 0, "ts": "…", "type": "pong", "data": { "t": "2026-10-25T18:04:09.123Z", "server_time": "2026-10-25T18:04:09.130Z" } }
```

**`error`** — a server-side problem not tied to a client frame (`seq` assigned).
```json
{ "seq": 10402, "ts": "…", "type": "error", "data": { "code": "unavailable", "message": "Claude session for thread main exited; restarting", "thread_id": "main", "retry_in_s": 5 } }
```

**`server.status`** — auth/rate-limit/shutdown changes (SDK §12.2).
```json
{ "seq": 10403, "ts": "…", "type": "server.status",
  "data": { "kind": "rate_limit", "level": "warning", "title": "Usage limit reached", "body": "Your Claude Max 5-hour window resets at 19:30.", "rate_limit": { "status": "rejected", "type": "five_hour", "resets_at": "2026-10-25T19:30:00.000Z", "utilization": 1.0 } } }
```
`kind ∈ rate_limit | auth | shutdown | agent_restart | sandbox | reset | info`; `level ∈ info | warning | error`. `auth` carries `body: "Open Terminal and run `claude` to log in again."`. `shutdown` is sent before a graceful stop; clients show "Maeve Core stopped". `reset` follows `POST /api/data/reset` (clients refetch).

### 7.2 Threads

**`thread.created`** `data: Thread` · **`thread.updated`** `data: Thread` (state/taint/title/unread/pending changes) · **`thread.deleted`** `data: { "id": "…" }`.
```json
{ "seq": 10405, "ts": "…", "type": "thread.updated", "data": { "id": "main", "title": "Maeve", "kind": "main", "goal_id": null, "state": "waiting", "tainted": false, "pinned": false, "archived": false, "hidden": false, "created_at": "2026-10-01T09:00:00.000Z", "updated_at": "2026-10-25T18:06:00.000Z", "last_message_at": "2026-10-25T18:06:00.000Z", "last_message_preview": "⚑ Place order on amazon.com", "pending_approvals": 1, "pending_inputs": 0, "unread": 0 } }
```

### 7.3 Messages and streaming

**`message.created`** `data: Message` — for owner messages (echo to all devices; `via` set), for a new Maeve bubble (`status: streaming`, `text` may be `""` or the first chunk), and for card messages (`status: complete`).
```json
{ "seq": 10410, "ts": "2026-10-25T18:04:05.000Z", "type": "message.created",
  "data": { "id": "4b3a1c8e-0d1f-4e2a-9b7c-1a2b3c4d5e6f", "thread_id": "main", "role": "maeve", "via": "app", "text": "", "cards": [], "attachments": [], "reply_to": null, "reaction": null, "sources": [], "status": "streaming", "error": null, "turn_id": "9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", "client_id": null, "intent": null, "created_at": "2026-10-25T18:04:05.000Z", "completed_at": null } }
```

**`message.delta`** — append `text` to the bubble (from `content_block_delta.text_delta`, SDK §12.11). The server coalesces deltas to at most ~20 frames/s per message.
```json
{ "seq": 10411, "ts": "…", "type": "message.delta", "data": { "thread_id": "main", "message_id": "4b3a1c8e-0d1f-4e2a-9b7c-1a2b3c4d5e6f", "text": "Found three options under $120. " } }
```

**`message.completed`** `data: Message` — authoritative final text; the client **replaces** its accumulated text. `status ∈ complete | aborted | error`; `error` is `{ "code": "rate_limit", "message": "…" }` or `null` (SDK §12.2 `SDKAssistantMessageError`). `attachments` (Maeve images) and `sources` are final here.
```json
{ "seq": 10418, "ts": "…", "type": "message.completed",
  "data": { "id": "4b3a1c8e-0d1f-4e2a-9b7c-1a2b3c4d5e6f", "thread_id": "main", "role": "maeve", "via": "app", "text": "Found three options under $120. The Brooks is the safe pick; the Saucony is lighter but runs narrow.", "cards": [], "attachments": [], "reply_to": null, "reaction": null, "sources": [ { "url": "https://www.runningwarehouse.com/…", "title": "Running Warehouse — Brooks Ghost 16", "host": "www.runningwarehouse.com" } ], "status": "complete", "error": null, "turn_id": "9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", "client_id": null, "intent": null, "created_at": "2026-10-25T18:04:05.000Z", "completed_at": "2026-10-25T18:04:09.123Z" } }
```

**`message.updated`** `data: Message` — reaction changed. **`message.deleted`** `data: { "thread_id", "id" }`.

**`card.updated`** — a card inside an existing message changed (`browser_task` state, `goal_update` progress, `options.selected`, `status` edits, `needs_input.status`, `artifact` deleted/renamed). Not used for approvals (they have their own events; the app updates the card by `approval.id`).
```json
{ "seq": 10430, "ts": "…", "type": "card.updated", "data": { "thread_id": "main", "message_id": "c0ffee00-…", "card": { "type": "browser_task", "id": "bt-7c1…", "thread_id": "main", "state": "stopped", "url": "https://www.amazon.com/gp/cart/view.html", "host": "www.amazon.com", "title": "Amazon.com Shopping Cart", "favicon": "https://www.amazon.com/favicon.ico", "cart": null, "started_at": "2026-10-25T18:05:00.000Z", "updated_at": "2026-10-25T18:07:00.000Z", "owner_driving": false } } }
```

### 7.4 Turns

**`turn.started`**
```json
{ "seq": 10409, "ts": "…", "type": "turn.started", "data": { "thread_id": "main", "turn_id": "9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", "owner_message_ids": ["0a1b…", "1b2c…"], "queued_behind": 0 } }
```
`owner_message_ids` lists every owner message coalesced into this turn (SDK §12.13 `user_message_uuids`).

**`turn.completed`**
```json
{ "seq": 10419, "ts": "…", "type": "turn.completed", "data": { "thread_id": "main", "turn_id": "9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", "status": "completed", "tool_calls": 4, "duration_ms": 18233, "num_turns": 5, "error": null, "queued_turn_count": 1 } }
```
`status ∈ completed | aborted | error`; `error` is `{ "code": "…", "message": "…" }` or `null` (from `SDKResultError` / `terminal_reason`, SDK §12.1).

### 7.5 Activity and mascot

**`activity`** — the tool-activity line under the mascot (ARCH L88). `line: null` clears it. One per tool start/end; the app shows the newest non-null line per thread.
```json
{ "seq": 10412, "ts": "…", "type": "activity", "data": { "thread_id": "main", "tool_use_id": "toolu_01HXYZ", "tool": "mcp__browser__browser_navigate", "line": "Browsing www.amazon.com — Amazon.com: running shoes", "phase": "start", "agent": null } }
```
`phase ∈ start | end`. `agent` is `{ "id", "type" }` for sub-agent tool calls (SDK §12.18) so the app can show "researcher · Reading …".

**`mascot`** — global state (SPEC §10). One frame for everyone; `celebrate` is a sub-object the client plays only if it is viewing `celebrate.thread_id`.
```json
{ "seq": 10413, "ts": "…", "type": "mascot", "data": { "state": "idle", "reason": "turn_completed", "thread_id": "main", "celebrate": { "thread_id": "main", "once": true } } }
```
`state ∈ idle | thinking | working | needs_you`; `celebrate` is `null` or `{ thread_id, once: true }`. `reason ∈ idle | turn_running | tool_running | approval_pending | input_pending | needs_login | turn_completed | stopped | error`.

### 7.6 Approvals

**`approval.requested`** `data: Approval` (status `pending`). Also a card message was created (`message.created` with `cards: [{ type: approval|checkout, approval }]`, same `approval.id`, in `card_thread_id`) — the card message precedes this event.
```json
{ "seq": 10420, "ts": "2026-10-25T18:06:00.000Z", "type": "approval.requested",
  "data": { "id": "a1f5c2d3-7e8b-4c9d-a0b1-c2d3e4f5a6b7", "thread_id": "main", "card_thread_id": "main", "message_id": "c0ffee00-1111-4222-8333-444455556666", "goal_id": null, "goal_title": null, "goal_run_id": null, "tool_use_id": "toolu_01HXYZ", "tool": "mcp__maeve__request_approval", "kind": "money", "site": "www.amazon.com", "title": "Place order on amazon.com", "summary": "Order 1 item from Amazon — total $97.41", "details": { "source": "request_approval", "merchant": "Amazon", "merchant_url": "https://www.amazon.com", "items": [ { "name": "Brooks Ghost 16, Men's 10.5, Black", "qty": 1, "price": "89.99", "url": "https://www.amazon.com/dp/B0CXXXXXXX", "image": null } ], "subtotal": "89.99", "shipping": "0.00", "tax": "7.42", "total": "97.41", "currency": "USD", "shipping_to": "Home — 12 Elm St, Austin TX 78701", "payment_hint": "Visa •••• 4242 (saved in browser)", "eta": "Tue Oct 28", "legal_url": null }, "owner_asked": "Buy the Brooks Ghost 16 in 10.5 from Amazon", "maeve_says": "Placing the order for the Brooks Ghost 16 now — total $97.41 with free Prime shipping.", "draft": null, "attachments": [], "offer": [ { "scope": "once", "label": "Just this once" } ], "tainted": false, "background": false, "agent": null, "status": "pending", "decision": null, "cancel_reason": null, "undo_until": null, "created_at": "2026-10-25T18:06:00.000Z", "decided_at": null, "expires_at": null } }
```

**`approval.resolved`** `data: Approval` with `status ∈ allowed | denied | expired | cancelled`; `decision` filled for `allowed|denied`, `null` with `cancel_reason` otherwise.
```json
{ "seq": 10425, "ts": "…", "type": "approval.resolved",
  "data": { "id": "a1f5c2d3-7e8b-4c9d-a0b1-c2d3e4f5a6b7", "thread_id": "main", "card_thread_id": "main", "message_id": "c0ffee00-1111-4222-8333-444455556666", "goal_id": null, "goal_title": null, "goal_run_id": null, "tool_use_id": "toolu_01HXYZ", "tool": "mcp__maeve__request_approval", "kind": "money", "site": "www.amazon.com", "title": "Place order on amazon.com", "summary": "Order 1 item from Amazon — total $97.41", "details": { "source": "request_approval", "merchant": "Amazon", "merchant_url": "https://www.amazon.com", "items": [ { "name": "Brooks Ghost 16, Men's 10.5, Black", "qty": 1, "price": "89.99", "url": null, "image": null } ], "subtotal": "89.99", "shipping": "0.00", "tax": "7.42", "total": "97.41", "currency": "USD", "shipping_to": "Home — 12 Elm St, Austin TX 78701", "payment_hint": "Visa •••• 4242 (saved in browser)", "eta": "Tue Oct 28", "legal_url": null }, "owner_asked": "Buy the Brooks Ghost 16 in 10.5 from Amazon", "maeve_says": "Placing the order for the Brooks Ghost 16 now — total $97.41 with free Prime shipping.", "draft": null, "attachments": [], "offer": [ { "scope": "once", "label": "Just this once" } ], "tainted": false, "background": false, "agent": null, "status": "allowed", "decision": { "kind": "allow_once", "scope": null, "note": null, "rule_id": null, "edited": false, "device_id": "0e4d6b2a-9d3f-4a8e-8f1a-5b7c2d9e1f00", "device_name": "Manu's iPhone" }, "cancel_reason": null, "undo_until": null, "created_at": "2026-10-25T18:06:00.000Z", "decided_at": "2026-10-25T18:06:41.000Z", "expires_at": null } }
```

**`input.requested`** `data: InputRequest` (§3.16; the `needs_input` card message precedes it) · **`input.resolved`** `data: InputRequest` (`done|cancelled`).

### 7.7 Notifications

**`notification`** — the apps post a system notification (Mac always; iOS when backgrounded) and the same payload exists as a `notification` card in the thread (SPEC §4.13).
```json
{ "seq": 10421, "ts": "…", "type": "notification",
  "data": { "id": "n-3f2…", "title": "Maeve needs you", "body": "Approve the $97.41 Amazon order?", "source": "approval", "thread_id": "main", "ref": { "approval_id": "a1f5c2d3-7e8b-4c9d-a0b1-c2d3e4f5a6b7" }, "priority": "high", "quiet": false, "channels": ["app", "whatsapp"] } }
```
`source ∈ approval | input | goal | idea | browser | reflection | followup | channel | system | reply`; `reply` notifications have no card (the reply is in the thread), `ref.message_id` = the reply, and `channels: ["app"]` (SPEC §4.13); the Settings test notification has an id starting `n-test-` and is never hidden as "already on screen". `ref` has at most one of `approval_id | input_id | goal_id | idea_id | artifact_id | message_id | channel`; `priority ∈ normal | high`; `quiet: true` means "deliver silently" (quiet hours, SPEC §7 rule 3); `channels` lists where the server delivered it.

Awareness nudges and beats add `"nudge_id"` and `"nudge_kind"` (a `Nudge.kind`, §3.22) to the event and to the `notification` card: the apps show
Useful / Not useful and answer with `POST /api/awareness/nudges/:id/feedback`. Both keys are absent on every other notification.

### 7.8 Audit

**`audit`** `data: AuditRow` — on insert and on each update of the same `tool_use_id` (the app upserts by `id`, which is stable per `tool_use_id`).
```json
{ "seq": 10414, "ts": "…", "type": "audit", "data": { "id": "au-91…", "tool_use_id": "toolu_01HXYZ", "thread_id": "main", "thread_title": "Maeve", "thread_kind": "main", "goal_id": null, "goal_title": null, "session_id": "640836f7-…", "agent_id": null, "goal_run_id": null, "ts": "2026-10-25T18:05:58.000Z", "tool": "mcp__browser__browser_navigate", "kind": "browser_input", "site": "www.amazon.com", "line": "Browsing www.amazon.com", "input_summary": "navigate https://www.amazon.com/s?k=running+shoes", "decision": "allow", "decision_source": "gate_allow", "approval_id": null, "rule_id": null, "result_summary": null, "ok": null, "duration_ms": null, "tainted": false, "injection_flag": false } }
```

### 7.9 Goals

**`goal.updated`** `data: Goal` · **`goal.deleted`** `data: { "id" }` · **`goal_run.updated`** `data: GoalRun` (on start, defer, stop, finish).
```json
{ "seq": 10440, "ts": "…", "type": "goal_run.updated", "data": { "id": "gr-55…", "goal_id": "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9", "status": "completed", "trigger": "schedule", "started_at": "2026-10-25T12:30:04.000Z", "finished_at": "2026-10-25T12:31:10.000Z", "duration_ms": 66000, "progress": "Checked the district site and both newsletters. Picture day moved to Nov 4.", "surfaced": true, "message": "Picture day moved to Tue Nov 4 (was Oct 28). Want me to update the family calendar?", "output": { "progress": "Checked the district site and both newsletters. Picture day moved to Nov 4.", "surface": true, "message": "Picture day moved to Tue Nov 4 (was Oct 28). Want me to update the family calendar?", "next_run_minutes": null, "steps": [ { "title": "Watch school emails and the district site weekly", "done": false }, { "title": "Put key dates on the family calendar", "done": false, "note": "Needs approval for calendar_create" } ], "status": "active" }, "error": null, "session_id": "a4c1…", "approval_id": null, "num_turns": 7, "cost_usd": 0.42 } }
```

### 7.10 Ideas

**`idea.created`** `data: Idea` (one per idea in a batch) · **`idea.updated`** `data: Idea` (done/dismissed/expired/resurfaced) · **`ideas.batch`** `data: IdeasBatch` (on start and finish of every batch, scheduled or manual, and for memory imports with `trigger: import`).
```json
{ "seq": 10450, "ts": "…", "type": "idea.created", "data": { "id": "i-77…", "title": "Cancel the gym you haven't used since July", "why_now": "You mentioned the $49 charge twice and your runs moved outdoors.", "prompt": "Help me cancel my Equinox membership. Find the cancellation terms first and show me before you do anything.", "category": "money", "urgency": "soon", "related_goal_id": null, "proposes_goal": null, "status": "new", "batch_id": "b-2026-10-25-1", "created_at": "2026-10-25T08:00:40.000Z", "acted_at": null, "expires_at": "2026-11-08T08:00:40.000Z", "dismiss_reason": null, "resurfaced": false } }
{ "seq": 10451, "ts": "…", "type": "ideas.batch", "data": { "id": "b-2026-10-25-1", "status": "completed", "trigger": "schedule", "count": 5, "skipped_duplicates": 2, "error": null, "started_at": "2026-10-25T08:00:00.000Z", "finished_at": "2026-10-25T08:00:40.000Z" } }
```

### 7.11 Artifacts

**`artifact.created`** `data: Artifact` · **`artifact.updated`** `data: Artifact` (re-publish, rename, pin, restore) · **`artifact.deleted`** `data: { "id" }`.
```json
{ "seq": 10460, "ts": "…", "type": "artifact.created", "data": { "id": "lisbon-packing-list", "title": "Lisbon packing list", "kind": "html", "entry": "index.html", "entry_media_type": "text/html", "entry_bytes": 18234, "url": "/artifacts/lisbon-packing-list/", "thumbnail": null, "description": "3-day trip, Oct 30 – Nov 2", "bytes": 18234, "pinned": false, "thread_id": "main", "message_id": "…", "created_at": "2026-10-25T18:20:00.000Z", "updated_at": "2026-10-25T18:20:00.000Z", "deleted_at": null } }
```

### 7.12 Browser

**`browser.status`** `data: BrowserStatus` (§3.13) — on every page change, state change, takeover, stop, cart change.
```json
{ "seq": 10415, "ts": "…", "type": "browser.status", "data": { "state": "needs_login", "thread_id": "main", "url": "https://www.chase.com/login", "host": "www.chase.com", "title": "Sign in", "favicon": "https://www.chase.com/favicon.ico", "owner_driving": true, "card_message_id": "…", "cart": null, "updated_at": "2026-10-25T18:30:00.000Z" } }
```

### 7.13 Settings, connectors, channels, secrets, skills, rules, devices, memory

**`settings.updated`** `data: Settings` (§3.11 object).

**`connectors.updated`** `data: { "items": [Connector] }` — on init of any session, on status change, on toggle, after `POST/PATCH/DELETE /api/connectors`, after `connector_register`.
```json
{ "seq": 10471, "ts": "…", "type": "connectors.updated", "data": { "items": [ { "name": "maeve", "source": "sdk", "type": null, "status": "connected", "enabled": true, "mode": "default", "owner_added": false, "built_by_maeve": false, "preset_id": null, "description": "Maeve's own UI tools", "url": null, "command": null, "args": [], "env_keys": [], "header_keys": [], "secret_names": [], "tools": [ { "name": "show_products", "wire": "mcp__maeve__show_products", "class": "ui" } ], "tool_count": 15, "auth_url": null, "last_error": null, "applies_at_next_session": false, "starter_prompt": null, "active_in_sessions": true, "created_at": null, "updated_at": null }, { "name": "claude.ai Google Calendar", "source": "claudeai", "type": null, "status": "needs_auth", "enabled": true, "mode": "default", "owner_added": false, "built_by_maeve": false, "preset_id": null, "description": "Google Calendar via your Claude account", "url": null, "command": null, "args": [], "env_keys": [], "header_keys": [], "secret_names": [], "tools": [], "tool_count": 0, "auth_url": "https://claude.ai/…", "last_error": null, "applies_at_next_session": false, "starter_prompt": "What's on my calendar this week?", "active_in_sessions": false, "created_at": null, "updated_at": null } ] } }
```

**`channel.updated`** `data: Channel` (§3.14) — on every status change and every QR refresh.
```json
{ "seq": 10475, "ts": "…", "type": "channel.updated", "data": { "channel": "whatsapp", "status": "qr", "phone": null, "enabled": true, "mode": "self", "allowed_numbers": [], "notify": true, "reply_in_whatsapp": true, "linked_at": null, "last_error": null, "qr_png": "data:image/png;base64,iVBORw0…", "updated_at": "2026-10-25T18:29:10.000Z" } }
```

**`secrets.updated`** `data: { "items": [Secret] }` (§3.15) · **`skills.updated`** `data: { "items": [Skill] }` (§3.17).

**`rule.created`** `data: Rule` · **`rule.deleted`** `data: { "id" }`.
```json
{ "seq": 10472, "ts": "…", "type": "rule.created", "data": { "id": "7d2c…", "kind": "send", "tool": "mcp__claude.ai Gmail__send_message", "site": null, "pattern": "jane@x.com", "scope": "always", "thread_id": null, "goal_id": null, "expires_at": null, "label": "Always email jane@x.com", "use_count": 0, "last_used_at": null, "created_at": "2026-10-25T18:45:00.000Z", "approval_id": "…" } }
```

**`device.paired`** `data: Device` · **`device.removed`** `data: { "id" }`.

**`memory.updated`** `data: MemoryFile` (§3.10) — after `remember`, reflection, import, or an owner save.
```json
{ "seq": 10474, "ts": "…", "type": "memory.updated", "data": { "name": "preferences", "path": "memory/preferences.md", "bytes": 1240, "lines": 42, "updated_at": "2026-10-25T18:50:00.000Z", "updated_by": "maeve" } }
```

### 7.13b Awareness

**`awareness.updated`** `data: AwarenessNow` (§3.22) — when focus, pause, `enabled`, `next_event` or `pending_approvals` changes (at once), and when
only `line` changes (at most once per 30 s; a held-back line follows when the 30 s are over). Fetch `GET /api/awareness/now` after a reconnect.

### 7.14 SDK frame → wire event mapping (server contract)

| SDK frame (streaming input mode, `includePartialMessages: true`) | Wire |
|---|---|
| owner message pushed into the inbox | `message.created` (owner) — before the SDK sees it |
| first `stream_event` of a turn (`message_start`) — or `session_state_changed: running` if it comes first | `turn.started` (`turn_id` = server-minted UUID; `owner_message_ids` from the following `user_message_uuids`/the inbox batch) |
| `content_block_start` type `text` | `message.created` (maeve, `streaming`); one bubble per text block; `thinking`/`tool_use` blocks open nothing |
| `content_block_delta` `text_delta` | `message.delta` (coalesced ≤ 20/s) |
| `content_block_stop` of a text block, then the `assistant` frame carrying the block at the same `index` (several `assistant` frames share `message.id`) | `message.completed` with the authoritative text from the `assistant` frame |
| `PreToolUse` hook | `activity { phase: start }`, `audit` insert, `mascot { working }`, browser `browser.status`/`browser_task` card; `tool_calls` += 1 |
| `PostToolUse` / `PostToolUseFailure` / `PermissionDenied` | `activity { phase: end }`, `audit` update |
| `canUseTool` ask | card `message.created` → `approval.requested` → `notification` → `thread.updated { waiting }` → `mascot { needs_you }` |
| `result` (`subtype: success`) | `turn.completed { status: completed }` (`num_turns`, `duration_ms` from the result; `error: null`) |
| `result` with `aborted: true` | `turn.completed { status: aborted }` and the open bubble `message.completed { status: aborted }` |
| `result` error subtypes / `terminal_reason` | `turn.completed { status: error, error }`, open bubble `status: error` |
| `result` with `terminal_reason: tool_deferred` (background) | `goal_run.updated { deferred }` (no turn events for hidden threads) |
| `session_state_changed: idle` | ignored (turn end is the `result`) |
| `rate_limit_event` | `server.status { kind: rate_limit }` |
| `system/init` | `connectors.updated` after the status poll; session id persisted |
| any frame on a hidden thread | `audit` only (no `activity`/`message.*`), except the cards the server posts to `main` |

---

## 8. Shared object schemas

### 8.1 Enumerations (single source of truth)

| Enum | Values |
|---|---|
| thread.kind | `main` `side` `goal` `ideas` `reflection` `followup` |
| thread.state | `idle` `running` `waiting` |
| message.role | `owner` `maeve` `system` |
| message.via | `app` `whatsapp` `whatsapp-contact` `whatsapp-forward` `idea` `card` `followup` `undo` |
| message.status | `streaming` `complete` `aborted` `error` |
| message.reaction | `up` `down` `null` |
| card.type | `approval` `checkout` `products` `artifact` `browser_task` `goal_update` `notification` `status` `options` `idea_reply` `needs_input` |
| products.kind | `products` `flights` `hotels` `places` |
| approval.kind | `money` `send` `action` `delete` `browser_input` `action_remote` `bash` `network_bash` `first_run` `local_write` `self_edit` `computer` |
| approval.status | `pending` `allowed` `denied` `expired` `cancelled` |
| approval.cancel_reason | `stop` `thread_deleted` `server_restart` `null` |
| decision.kind | `allow_once` `allow_scope` `deny` |
| scope (decision, offer, rule) | `once` (decision only) `task` `hour` `always` |
| audit.decision | `allow` `ask` `deny` `defer` |
| audit.decision_source | `gate_read` `gate_allow` `gate_rule` `gate_grant` `owner_once` `owner_scope` `owner_deny` `hard_deny` `expired` `cancelled` `rule_deny` `server` |
| input.status | `pending` `done` `cancelled` |
| goal.status | `active` `paused` `needs_you` `done` `archived` |
| goal_run.status | `running` `completed` `failed` `deferred` `skipped` |
| goal_run.trigger | `schedule` `manual` `resume` `message` |
| idea.status | `new` `done` `dismissed` `expired` |
| idea.category | `getting_started` `money` `health` `home` `work` `people` `travel` `admin` `learning` `fun` |
| idea.urgency | `now` `soon` `whenever` |
| ideas_batch.status | `running` `completed` `failed` `skipped` |
| artifact.kind | `html` `md` `pdf` `file` |
| browser.state | `idle` `running` `needs_login` `owner_driving` `stopped` |
| mascot.state | `idle` `thinking` `working` `needs_you` (celebrate is a sub-object) |
| caution | `relaxed` `standard` `cautious` `autopilot` |
| proactivity | `off` `low` `normal` `high` |
| effort | `null` `low` `medium` `high` `xhigh` `max` |
| model, background_model | `null` `claude-fable-5-1` `claude-opus-5-5` `claude-sonnet-5-5` `claude-haiku-5-5` |
| vibe | `warm` `dry` `upbeat` `formal` `minimal` `null` |
| device.platform | `mac` `ios` |
| connector.source | `claudeai` `sdk` `http` `sse` `stdio` |
| connector.type | `http` `sse` `stdio` `null` |
| connector.status | `connected` `pending` `needs_auth` `failed` `disabled` |
| connector.mode | `default` `read_only` `always_ask` |
| site.mode | `default` `always_ask` `blocked` |
| channel.status | `unlinked` `qr` `connecting` `linked` `error` |
| channel.mode | `self` `contact` |
| notification.source | `approval` `input` `goal` `idea` `browser` `reflection` `followup` `channel` `system` `reply` |

**Kind mapping (the one table; the gate code imports it):**

| gate kind (SPEC §6.2) | `approval.kind` | `audit.kind` | connector tool `class` |
|---|---|---|---|
| READ | — (never asks) | `read` | `read` |
| UI | — | `ui` | `ui` |
| LOCAL_WRITE | `local_write` | `local_write` | `local_write` |
| SELF_EDIT | `self_edit` | `self_edit` | `self_edit` |
| BROWSER_INPUT | `browser_input` | `browser_input` | `browser_input` |
| ACTION_REMOTE | `action_remote` | `action_remote` | `action_remote` |
| SEND | `send` | `send` | `send` |
| MONEY | `money` | `money` | `money` |
| DELETE | `delete` | `delete` | `delete` |
| ACTION | `action` | `action` | — |
| CHANNEL_REPLY | — (never asks) | `channel` | — |
| BASH_OTHER | `bash` | `bash` | `bash` |
| NETWORK_BASH | `network_bash` | `network_bash` | `bash` |
| FIRST_RUN | `first_run` | `first_run` | — |
| ASK (unnamed tool) | `action_remote` (details `{connector, method, args_digest}`) | `action_remote` | `ask` |
| COMPUTER (SPEC §4.23, `mcp__computer__*` screenshot + input) | `computer` (details = `action` lines; badge "Your Mac") | `computer` | — |

`request_approval.kind` → `approval.kind` + `details.channel`: `purchase → money`; `booking → send, channel: booking`; `send → send, channel: email|message` (from `draft`/details); `post → send, channel: post`; `delete → delete`; `other → action`.

### 8.2 Schedule

As SPEC §8.1: `{ "type": "interval", "minutes": n } | { "type": "daily", "at": "HH:MM" } | { "type": "weekly", "days": [0-6], "at": "HH:MM" } | { "type": "cron", "expr": "…" } | { "type": "manual" }`.

### 8.3 Cards (discriminated on `type`)

A card message is `Message` with `text: ""` and `cards: [Card]`. Every card has `type`; approval-like cards embed the full `Approval` (re-embedded from the live row on every read, as are `needs_input.input` and `artifact.artifact`).

**approval** (`type: approval` is used for every kind except the itemised checkout; also for `money` approvals that lack `details.total`/`details.merchant`)
```json
{ "type": "approval", "approval": { "id": "b2c3…", "thread_id": "main", "card_thread_id": "main", "message_id": "…", "goal_id": null, "goal_title": null, "goal_run_id": null, "tool_use_id": "toolu_01ABC", "tool": "mcp__claude.ai Gmail__send_message", "kind": "send", "site": "mail.google.com", "title": "Send email to jane@x.com", "summary": "Send mail to jane@x.com — \"Re: invoice\"", "details": { "channel": "email", "to": ["jane@x.com"], "cc": [], "bcc": [], "reply_to": null, "from": null, "subject": "Re: invoice", "body_preview": "Hi Jane — paid this morning, ref 4471…", "attachments": [], "other_addresses": [], "connector": "claude.ai Gmail", "venue": null, "date": null, "time": null, "party": null, "charge": null, "policy": null, "url": null }, "owner_asked": "Reply to Jane that the invoice is paid", "maeve_says": "Sending Jane the payment confirmation.", "draft": { "to": ["jane@x.com"], "cc": [], "bcc": [], "subject": "Re: invoice", "body": "Hi Jane — paid this morning, ref 4471. Thanks!", "editable": ["to", "cc", "bcc", "subject", "body"] }, "attachments": [], "offer": [ { "scope": "once", "label": "Just this once" }, { "scope": "task", "label": "For this task" }, { "scope": "hour", "label": "For 1 hour" }, { "scope": "always", "label": "Always email jane@x.com" } ], "tainted": false, "background": false, "agent": null, "status": "pending", "decision": null, "cancel_reason": null, "undo_until": null, "created_at": "2026-10-25T18:06:00.000Z", "decided_at": null, "expires_at": null } }
```

**checkout** — used **iff** `approval.kind == money && details.total != null && details.merchant != null` (otherwise the money approval is an `approval` card with `browser_input`-shaped details). Renders Items / Totals / Payment sections (UI §7.2 `shopify_checkout_approval_impression`); `details.source == "gate_click"` shows "Totals read from the page". `CheckoutDetails` (every field present, nullable): `source ∈ request_approval | gate_click`, `merchant`, `merchant_url`, `items: [{ name, qty, price, url, image }] | null`, `subtotal`, `shipping`, `tax`, `total`, `currency`, `shipping_to`, `payment_hint`, `eta`, `legal_url`, `url`, `host`.
```json
{ "type": "checkout", "approval": { "id": "a1f5c2d3-7e8b-4c9d-a0b1-c2d3e4f5a6b7", "thread_id": "main", "card_thread_id": "main", "message_id": "c0ffee00-1111-4222-8333-444455556666", "goal_id": null, "goal_title": null, "goal_run_id": null, "tool_use_id": "toolu_01HXYZ", "tool": "mcp__maeve__request_approval", "kind": "money", "site": "www.amazon.com", "title": "Place order on amazon.com", "summary": "Order 1 item from Amazon — total $97.41", "details": { "source": "request_approval", "merchant": "Amazon", "merchant_url": "https://www.amazon.com", "items": [ { "name": "Brooks Ghost 16, Men's 10.5, Black", "qty": 1, "price": "89.99", "url": "https://www.amazon.com/dp/B0CXXXXXXX", "image": "https://m.media-amazon.com/images/I/71x.jpg" } ], "subtotal": "89.99", "shipping": "0.00", "tax": "7.42", "total": "97.41", "currency": "USD", "shipping_to": "Home — 12 Elm St, Austin TX 78701", "payment_hint": "Visa •••• 4242 (saved in browser)", "eta": "Tue Oct 28", "legal_url": "https://www.amazon.com/gp/help/customer/display.html?nodeId=508088", "url": null, "host": null }, "owner_asked": "Buy the Brooks Ghost 16 in 10.5 from Amazon", "maeve_says": "Placing the order for the Brooks Ghost 16 now — total $97.41 with free Prime shipping.", "draft": null, "attachments": [], "offer": [ { "scope": "once", "label": "Just this once" } ], "tainted": false, "background": false, "agent": null, "status": "pending", "decision": null, "cancel_reason": null, "undo_until": null, "created_at": "2026-10-25T18:06:00.000Z", "decided_at": null, "expires_at": null } }
```

**products** (from `show_products`; `kind` selects buttons — SPEC §4.8)
```json
{ "type": "products", "id": "9f8e7d6c-5b4a-4392-8172-6f5e4d3c2b1a", "kind": "products", "title": "Running shoes under $120", "layout": "grid",
  "products": [
    { "id": "p1", "name": "Brooks Ghost 16", "subtitle": null, "price": "89.99", "price_display": "$89.99", "currency": "USD", "image": "https://m.media-amazon.com/images/I/71x.jpg", "images": ["https://m.media-amazon.com/images/I/71x.jpg", "https://m.media-amazon.com/images/I/72y.jpg"], "merchant": "Amazon", "url": "https://www.amazon.com/dp/B0CXXXXXXX", "rating": 4.6, "reviews": 12034, "note": "Prime · arrives Tue", "variants": [ { "name": "Color", "options": ["Black", "Grey/Blue"] } ] },
    { "id": "p2", "name": "Saucony Ride 17", "subtitle": null, "price": "104.95", "price_display": "$104.95", "currency": "USD", "image": "https://www.saucony.com/dw/image/ride17.jpg", "images": [], "merchant": "Saucony", "url": "https://www.saucony.com/en/ride-17/", "rating": 4.4, "reviews": 2310, "note": "Lighter, runs narrow", "variants": [] },
    { "id": "p3", "name": "ASICS Gel-Cumulus 26", "subtitle": null, "price": null, "price_display": "from $80", "currency": "USD", "image": null, "images": [], "merchant": "Running Warehouse", "url": "https://www.runningwarehouse.com/ASICS_Gel-Cumulus_26/", "rating": null, "reviews": null, "note": null, "variants": [] }
  ],
  "actions": ["add_to_cart", "buy", "visit", "view_more", "view_cart", "checkout"], "cart": null }
```
`kind ∈ products | flights | hotels | places` (`flights|hotels` → `actions: ["book","visit"]`, `places` → `["book","visit","directions"]`); `layout ∈ grid | list`; 1–12 products; `price` decimal string or `null` (then `price_display` is free text like `"from $80"`); **`price_display` is always present**; `images[0] == image` when both exist. `cart` is `{ merchant, host, count, url } | null` (SPEC §4.8). Buttons → `user_message` with `intent` (§6.1).

**artifact** (from `publish_artifact`; `artifact` re-embedded live — `deleted_at` non-null renders "Deleted")
```json
{ "type": "artifact", "artifact": { "id": "lisbon-packing-list", "title": "Lisbon packing list", "kind": "html", "entry": "index.html", "entry_media_type": "text/html", "entry_bytes": 18234, "url": "/artifacts/lisbon-packing-list/", "thumbnail": "/artifacts/lisbon-packing-list/thumbnail.png", "description": "3-day trip, Oct 30 – Nov 2", "bytes": 18234, "pinned": false, "thread_id": "main", "message_id": "…", "created_at": "2026-10-25T18:20:00.000Z", "updated_at": "2026-10-25T18:20:00.000Z", "deleted_at": null } }
```

**browser_task** (server-generated on the first `mcp__browser__*` call of a turn; updated via `card.updated`)
```json
{ "type": "browser_task", "id": "bt-7c1a…", "thread_id": "main", "state": "running", "url": "https://www.amazon.com/gp/cart/view.html", "host": "www.amazon.com", "title": "Amazon.com Shopping Cart", "favicon": "https://www.amazon.com/favicon.ico", "cart": { "merchant": "Amazon", "host": "www.amazon.com", "count": 2, "url": "https://www.amazon.com/gp/cart/view.html" }, "started_at": "2026-10-25T18:05:00.000Z", "updated_at": "2026-10-25T18:05:30.000Z", "owner_driving": false }
```
Buttons: Stop → `POST /api/browser/stop`; Show browser (Mac) → `POST /api/browser/open`; I'll take over / Done → `POST /api/browser/takeover`.

**goal_update** (posted to `main` when a run surfaces, on Mark complete, or when `goal_update` is called from a visible thread)
```json
{ "type": "goal_update", "goal_id": "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9", "title": "Watch the school emails and keep the family calendar current", "status": "active", "progress": "Checked the district site and both newsletters. Picture day moved to Nov 4.", "message": "Picture day moved to Tue Nov 4 (was Oct 28). Want me to update the family calendar?", "steps": [ { "title": "Watch school emails and the district site weekly", "done": false, "note": null }, { "title": "Put key dates on the family calendar", "done": false, "note": "Needs approval for calendar_create" } ], "next_run_at": "2026-10-27T12:30:00.000Z", "run_id": "gr-55…" }
```
Buttons: Open goal (navigate), **Discuss** (`POST /api/threads {goal_id}` then switch).

**notification** (persisted twin of the `notification` event)
```json
{ "type": "notification", "id": "n-3f2…", "title": "Picture day moved", "body": "Picture day moved to Tue Nov 4 (was Oct 28). Want me to update the family calendar?", "source": "goal", "ref": { "goal_id": "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9" }, "priority": "normal", "created_at": "2026-10-25T12:31:10.000Z" }
```
Follow-up delivery uses `source: followup`, `ref: { goal_id }` (SPEC §4.10). A watched WhatsApp chat (§3.14) uses `source: channel`, `ref: { channel: "whatsapp", chat_jid }` and the optional `reply_prefill` (e.g. `"Reply to Leela Kapoor on WhatsApp: "`): the card shows the message preview as `body` and a **Reply** button that puts `reply_prefill` into the composer of `main` (nothing is sent until the owner sends it). Clients ignore `reply_prefill` when absent.

**status** (from `show_card` or server-side events: order placed, stopped, self-edit surfaced, turn error, proactivity changed, fresh session, pairing launcher, sandbox unavailable)
```json
{ "type": "status", "level": "success", "title": "Order placed", "body": "Amazon · $97.41 · order 113-5558899-1234567 · arrives Tue Oct 28", "ref": { "approval_id": "a1f5c2d3-7e8b-4c9d-a0b1-c2d3e4f5a6b7" }, "actions": [] }
```
`level ∈ info | success | warning | error`; `ref` may hold `approval_id | path | goal_id | artifact_id | deeplink`; `actions` is `[]` or `[{ "id": "revert" | "pair" | "keep", "label": "Revert" }]` (tap → `POST /api/messages/:id/card-action { id }`; `revert` restores the history copy of a self-edit, `pair` deep-links to Settings → Devices). Tapping `ref.path` opens the file read-only via `GET /api/files/raw` (memory/CLAUDE paths open the Memory editor). Other canonical bodies: `{ "level": "info", "title": "Maeve updated its instructions", "body": "skills/shopping/SKILL.md (+12/−3)", "ref": { "path": ".claude/skills/shopping/SKILL.md" }, "actions": [{ "id": "revert", "label": "Revert" }] }`; `{ "level": "warning", "title": "Stopped", "body": "You stopped Maeve." }`; `{ "level": "error", "title": "Turn failed", "body": "Usage limit reached — resets at 19:30." }`; `{ "level": "info", "title": "Proactivity set to low", "body": "Maeve will only interrupt for deadlines inside 24 h." }`; `{ "level": "info", "title": "Started a fresh session", "body": "Memory files still apply." }`; `{ "level": "info", "title": "Use Maeve on your iPhone", "body": "Pair it in Settings → Devices.", "actions": [{ "id": "pair", "label": "Pair" }] }`.

**options** (from `show_card`; `variant: "proposal"` renders the build glyph — SPEC §4.9)
```json
{ "type": "options", "id": "op-4d…", "variant": null, "prompt": "Which one should I book?", "choices": [ { "id": "c1", "label": "Thu 7:30 pm — Suerte", "text": "Book Suerte, Thursday 7:30 pm" }, { "id": "c2", "label": "Fri 8:00 pm — Uchiko", "text": "Book Uchiko, Friday 8:00 pm" } ], "allow_custom": true, "selected": null }
```
Tap → `user_message { text: choice.text, intent: { type: "option", card_id, choice_id } }`; the server sets `selected`, marks the owner message `via: "card"` and emits `card.updated`.

**idea_reply** (posted when "Do it" is tapped, just before the owner message carrying the prompt)
```json
{ "type": "idea_reply", "idea_id": "i-77…", "title": "Cancel the gym you haven't used since July", "why_now": "You mentioned the $49 charge twice and your runs moved outdoors." }
```

**needs_input** (from `request_input`; `input` re-embedded live — SPEC §4.5)
```json
{ "type": "needs_input", "input": { "id": "…", "thread_id": "main", "message_id": "…", "title": "Linear API key", "body": "Create one under Linear → Settings → API. Maeve only ever sees its name.", "fields": [ { "name": "LINEAR_API_KEY", "label": "API key", "kind": "secret", "hint": "starts with lin_api_" } ], "store": "keychain", "status": "pending", "created_at": "…", "resolved_at": null, "cancel_reason": null } }
```
Buttons: Save → `POST /api/inputs/:id { values }`; Cancel → `POST /api/inputs/:id/cancel`. Secret fields are `SecureField`s with a visibility toggle, never prefilled.

### 8.4 Approval `details` by kind

Every listed field is present (`null` when unknown).

| kind | details |
|---|---|
| `money` | `CheckoutDetails` (§8.3): `source ∈ request_approval \| gate_click`, `merchant, merchant_url, items[{name, qty, price, url, image}] \| null, subtotal, shipping, tax, total, currency, shipping_to, payment_hint, eta, legal_url, url, host`. Gate-raised clicks carry `{ source: "gate_click", url, host, element: { role, name }, action: "click" \| "press" \| "submit" }` and `null` money fields (**no totals parser**; SPEC §4.8). |
| `send` | `channel ∈ email \| calendar \| message \| post \| booking \| call`, `to[]`, `cc[]`, `bcc[]`, `reply_to`, `from`, `subject`, `body_preview` (≤ 300 chars), `attachments[{name, bytes}]`, `other_addresses[]` (email addresses found in the raw input outside the recipient fields — flagged on the card), `connector`; booking rows add `venue, date, time, party, charge, policy, url`. WhatsApp sends (`connector: "whatsapp"`) carry `to: ["Priya Sharma <+447700900123>"]` — the contact's name from the bridge store (address book, else chat name, else `~push name`) with the normalised number or group JID in brackets (the bracket is the rule key), or the bare number when no name is known; title `Send WhatsApp message to Priya Sharma (+447700900123)` / `… to Family (group)`. |
| `action` (`request_approval other`) | `lines: [{ label, value }]` (≤ 8, each ≤ 120 chars; built by flattening the model's `details` object: keys → labels, non-string values JSON-stringified, truncated), `url`, `host`. |
| `delete` | `target` (human text), `count`, `connector`, `reversible: bool` (trash/archive/label = true; permanent = false), `inverse` (`"untrash_thread"` etc. or `null` — drives Undo). |
| `browser_input` | `url, host, element {role, name, href}, action ∈ click \| type \| press \| dialog \| upload \| navigate`, `text_preview`, `pii_kind` (`email \| phone \| address \| null` for PII-typing asks) |
| `action_remote` | `connector, method, args_digest` |
| `computer` | the `action` shape: `lines` (`Action`, and `Text` / `Keys` / `App`, `In front` = the frontmost app), `url: null`, `host: null`; title `Let Maeve see your screen?`, `Click at (x, y)`, `Type "…"`, … (SPEC §4.23) |
| `send` with `channel: call` (`mcp__apple__place_call`) | `to: ["Jane Doe (+15551234567)"]` (contact name + the number Contacts resolved, or the bare number), `subject` = `Phone call` \| `FaceTime` \| `FaceTime audio`, `url` = the `tel:` / `facetime:` / `facetime-audio:` URL that will open; offer is `once` only |
| `bash` / `network_bash` | `command` (redacted, full text; the card scrolls), `cwd`, `hosts[]` |
| `first_run` | `path, sha256, lines, diff` (unified diff vs last approved hash or `null`), `files[]` (the hashed closure) |
| `local_write` / `self_edit` | `path, op ∈ write \| edit, diff_preview` (≤ 1,000 chars) |

**Draft table** (when `Approval.draft` is non-null; SPEC §4.6):

| tool | draft fields | applied as |
|---|---|---|
| `mcp__maeve__request_approval(kind: send\|post)` | `to, cc, bcc, subject, body` (those the model supplied) | returned to the model as `APPROVED with edits: {…}` |
| `mcp__apple__mail_send`, `mcp__apple__mail_draft` | `to, subject, body` | `updatedInput` |
| `mcp__claude.ai Gmail__send_message`, `reply`, `forward`, `create_draft` | `to, cc, bcc, subject, body` | `updatedInput` |
| `mcp__whatsapp__send_message` | `body` (the `message` argument; the recipient is not editable) | `updatedInput.message` |
| everything else | `draft: null` | — |

`updatedInput` takes only the fields in `draft.editable` (an edit to any other field is ignored), and `body` replaces the tool's own body argument (`body`, `text`, `message`, `content` or `html`, whichever the call used).

---

## 9. Activity line (server-computed `activity.line`)

Friendly, present tense, ending in "…", built only from safe metadata: never a command, file path, JSON, tool id or `mcp__` name (SPEC §4.4). The audit row's `line` is the same text (Activity shows it as the row title; `input_summary`/`result_summary`/`tool` only under the expanded row's **Details**).

| Tool (bare name) | Line |
|---|---|
| `Read` / `Glob` / `Grep` | `Looking through files…` |
| `Write` / `Edit` / `NotebookEdit` | `Writing things down…` |
| `Bash` | by argv[0] of the first segment: `Checking files…` (ls, find, stat…), `Looking through files…` (cat, grep, jq…), `Organizing files…` (mkdir, cp, mv, zip…), `Cleaning up files…` (rm), `Downloading…` (curl, wget), `Installing software…` (brew, npm, pip), `Working with code…` (git, gh), `Running a tool…` (python3, node, bun), `Converting a file…` (sips, ffmpeg…), `Playing audio…`, `Checking your Mac…` (date, uname…), `Opening something…` (open); anything else `Working on your Mac…` |
| `WebSearch` | `Searching the web…` |
| `WebFetch` | `Reading <host without www.>…` |
| `browser_type` / `browser_fill_form` / `browser_select_option` / `browser_file_upload` | `Filling in a form on <host>…` |
| other `mcp__browser__*` | `Browsing <host>…` (host of the URL for `browser_navigate`, else of the last page) |
| `mcp__claude.ai Gmail__*`, `apple.mail_*` | `Writing an email…` (drafts, sends, replies, forwards) / `Checking your inbox…` |
| `mcp__claude.ai Google Calendar__*`, `apple.calendar_*` | `Checking your calendar…` / `Updating your calendar…` |
| `mcp__claude.ai Google Drive__*` | `Looking in your Drive…` |
| `mcp__whatsapp__send_*` | `Messaging <saved contact name>…` (`Sending a WhatsApp message…` when unknown); other WhatsApp tools `Checking WhatsApp…` |
| `channel.whatsapp.send` (server) | `WhatsApp → +<number>` |
| `mcp__computer__*` | `Looking at your screen…` (screenshot), `Waiting a moment…` (wait), else `Using your Mac…` |
| `apple.reminders_*` / `contacts_search` / `notes_*` / `place_call` / `open_url` | `Checking your reminders…` / `Updating your reminders…` / `Looking up a contact…` / `Looking through your notes…` / `Writing a note…` / `Placing a call…` / `Opening a page…` |
| `mcp__maeve__show_products` | `Preparing options…` |
| `mcp__maeve__publish_artifact` | `Publishing <title>…` |
| `mcp__maeve__request_approval` / `request_input` | `Confirming the details…` |
| `mcp__maeve__remember` | `Remembering that…` |
| `mcp__maeve__goal_*` | `Updating your goals…` |
| `mcp__maeve__connector_register` | `Setting up a connector…` |
| other connectors | `Using <connector name, without "claude.ai ", _ and - as spaces>…` |
| `Task` / `Agent` (sub-agents) | `Thinking it through…` (no sub-agent type prefix in the app) |
| `Skill` / `ToolSearch` | `Getting ready…` |
| `TodoWrite` | `Planning…` |
| anything else | `Working…` |

---

## 10. Flows (sequence of frames)

### 10.1 Send a message and stream the reply

1. C→S `user_message` (id X).
2. S→C `ack {id: X, ok, result.message_id}`; S→all `message.created` (owner, `client_id` = X's client_id).
3. S→all `thread.updated {state: running}`; `turn.started`; `mascot {thinking}`.
4. Per tool call: `activity {phase: start}` + `audit` (insert) + `mascot {working}`; browser tools also `browser.status` and a `browser_task` card `message.created` (first time) / `card.updated`; on finish `activity {phase: end}` + `audit` (update).
5. Per text block: `message.created` (maeve, streaming) → `message.delta`* → `message.completed`.
6. Cards produced by tools: `message.created` with `cards: [card]`.
7. `turn.completed {status: completed}` → `thread.updated {state: idle}` → `mascot { state: idle, celebrate: { thread_id, once: true } }` (one frame to everyone; clients viewing that thread play it).

### 10.2 Approval (foreground)

1. Gate decides `ask` → S→all `message.created` (card `approval`/`checkout`) → `approval.requested` → `notification {source: approval}` (also WhatsApp text when `notify`) → `thread.updated {state: waiting, pending_approvals: 1}` → `mascot {needs_you}`.
2. Owner taps on any device → C→S `approval_decision` (or `POST /api/approvals/:id/decision`), or replies `#n YES` in WhatsApp.
3. S→C `ack`; S→all `approval.resolved`; if `allow_scope`: `rule.created`; `audit` update; `thread.updated {state: running, pending_approvals: 0}`; `mascot {working}`; for `request_approval` kinds a one-time grant is minted (SPEC §4.6).
4. The model continues; a deny makes it read `The owner declined: <note>`; the next matching action consumes the grant with `audit.decision_source: gate_grant` and no second card.

### 10.3 Approval (background goal run)

1. Gate returns `defer`; the run ends with `tool_deferred`; `goal_run.updated {status: deferred, approval_id}`; `goal.updated {status: needs_you, pending_approval_id}`; the approval card is posted to **main** (`message.created`, `card_thread_id: main`), `approval.requested {background: true, expires_at}`, `notification`.
2. On allow: `approval.resolved`; the server starts a new run (`goal_run.updated {status: running, trigger: resume}`) with `Approved: <summary>` and a one-time grant `(tool, kind, site/host, recipients?)` … then as §10.4.
3. On deny or 24 h expiry: `approval.resolved {status: denied|expired}`; `goal.updated {status: active}` with `progress` noting the denial; `goal_run.updated {status: failed|skipped}`.

### 10.4 Goal run surfacing

1. Scheduler tick → `goal_run.updated {status: running}` → (tool `audit` events carry the hidden `thread_id` and `goal_title`; apps show audit, no `activity`).
2. Run completes → `goal_run.updated {status: completed}` → `goal.updated` (steps, progress, next_run_at).
3. If `surface: true` and the cap allows: `message.created` in `main` with a `goal_update` card → `notification {source: goal, quiet: <quiet hours>}`; if capped: `goal.updated` with `surfaced_blocked_count`, `blocked_message`.

### 10.5 Publish an artifact

`publish_artifact` → `artifact.created` → `message.created` (card `artifact`) → app opens the viewer on tap: `POST /api/artifacts/:id/ticket` → load `https://<host>:7778/artifacts/<id>/?ticket=…` → `302` + scoped cookie → page.

### 10.6 Stop

C→S `stop` → S→C `ack` → `approval.resolved {cancelled, cancel_reason: stop}`* / `input.resolved {cancelled}`* → `message.completed {status: aborted}` for the streaming bubble → `turn.completed {status: aborted}` → `browser.status {stopped}` + `card.updated` if a browser task was live → `thread.updated {idle}` → `mascot {idle, reason: stopped}`.

### 10.7 Reconnect

1. C connects with `?since=10388` → S `hello {replay: partial, replay_from: 10388, seq: 10400}` → 12 replayed frames → `replay.done`.
2. If the server restarted since: `hello {replay: reset, epoch: <new>}` → C refetches via HTTP (messages with `?after=`) → `replay.done`.
3. C sends `viewing` for its current thread, then `ping` every 20 s.

### 10.8 Pairing (iOS)

`NWBrowser` → `GET /health` (shows `server_id`, `pairing_open`, `tls_spki_sha256`) → Mac: `POST /api/devices/pairing-code` → code on screen → iOS `POST /pair` → token + pin → Keychain → connect `wss://` → `hello {replay: reset}` → HTTP fetch → chat.

### 10.9 Link WhatsApp

Settings → Channels → Link → `POST /api/channels/whatsapp/link` → `202 Channel {connecting}` → `channel.updated {qr, qr_png}` (repeated on each QR refresh) → owner scans → `channel.updated {connecting}` → `channel.updated {linked, phone}` → `connectors.updated` (the `whatsapp` connector appears; live sessions get it via `setMcpServers` + `toggleMcpServer`, no restart) → `notification {source: channel, title: "WhatsApp linked"}`. On failure `channel.updated {error, last_error}` → Retry = `POST …/link` again. Unlink: `DELETE` → `channel.updated {unlinked}`.

### 10.10 Add a connector

Add sheet → (optional) `POST /api/connectors/:name/test` → `POST /api/connectors {…, secrets}` → `201` → `connectors.updated` (`applies_at_next_session: true`), `secrets.updated` → the next session start loads it → `connectors.updated` (`status: connected`, tools listed).

### 10.11 `needs_input`

Model calls `request_input` → `message.created` (card `needs_input`) → `input.requested` → `notification {source: input}` → `thread.updated {waiting, pending_inputs: 1}` → `mascot {needs_you}` → owner submits `POST /api/inputs/:id {values}` → Keychain write → `secrets.updated` → `input.resolved {done}` → `card.updated` → the tool returns `STORED as $NAME` → `thread.updated {running}`.

### 10.12 Stop a goal run

Activity/Goal detail Stop → `POST /api/goals/:id/runs/:run_id/stop` → `202` → `goal_run.updated {failed, error: "stopped by owner"}` → `approval.resolved {cancelled}` if one was deferred → `goal.updated {running_run_id: null}`.

---

## 11. Compatibility rules

- Servers add fields and event types only; clients ignore what they do not know. Removing or retyping a field is protocol 2.
- Every list endpoint and every event payload uses the object schemas in §3/§8 unchanged; there are no "lite" variants. `Message` always carries `via`, `reply_to`, `reaction`, `sources`, `error` (nullable/empty when unused).
- `seq` is only meaningful within one `epoch`.
- Message `text` is always the full Markdown source; clients never receive pre-rendered HTML except artifacts.
- Secret values never appear in any response, event, audit row or log; only names.
