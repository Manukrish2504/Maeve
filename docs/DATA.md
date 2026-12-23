# Maeve v1 — Data (SQLite schema, workspace, config, CLAUDE.md, Keychain)

Status: storage contract for `server/` (revision 2, 2026-10-25). The apps never touch any of this; they only see `docs/PROTOCOL.md` objects, which these tables must be able to produce without joins across more than two tables. `docs/ARCHITECTURE.md` (ARCH) is authoritative; evidence tags as in SPEC.md. Where a review finding was rejected, a one-line **Decision:** note says why.

---

## 1. Conventions

- Engine: `bun:sqlite`, one file `~/Maeve/maeve.db` (ARCH L27). No ORM (ARCH L33). Open with:
  ```sql
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  ```
- IDs: `TEXT` UUID v4 (lowercase) unless PROTOCOL §1 lists an exception (`'main'`, artifact slugs, `'mac'`, prefixed card/batch ids).
- Timestamps: `TEXT` ISO-8601 UTC with milliseconds (`2026-10-25T18:04:09.123Z`), identical to the wire form, so rows serialise without conversion and sort lexicographically.
- Booleans: `INTEGER` 0/1, converted to JSON booleans at the edge.
- JSON columns: `TEXT` with `CHECK (json_valid(col))`; defaults `'[]'`/`'{}'`.
- Money: `TEXT` decimal strings inside JSON, never `REAL`.
- Deletes: threads cascade to messages/approvals/inputs/sessions; goals are archived, never deleted; audit rows are never deleted by user action (retention only, §9).
- Migrations: `schema_migrations(version)`; the schema below is version `1`. **Decision:** no database has shipped yet (`server/src` does not exist), so every review addition (`messages.via`, `connectors`, `channels`, `secrets`, `inputs`, FTS, goal tree columns …) is folded into version 1 rather than a migration 2. The server applies migrations at boot inside one transaction.
- Secrets: **never in SQLite**. Values live in the macOS login Keychain (§10); tables hold names only.

---

## 2. Schema (version 1; migrations 2–3 below)

Creation order matters only for readability; SQLite does not verify referenced tables at `CREATE TABLE` time. `goals.thread_id` deliberately has **no** FK (it would form a cycle with `threads.goal_id`).

```sql
CREATE TABLE schema_migrations (
  version     INTEGER PRIMARY KEY,
  applied_at  TEXT NOT NULL
);

-- Goals first: threads.goal_id references it.
CREATE TABLE goals (
  id                      TEXT PRIMARY KEY,
  title                   TEXT NOT NULL,
  kind                    TEXT NOT NULL DEFAULT 'goal'   CHECK (kind IN ('goal','followup')),
  status                  TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','needs_you','done','archived')),
  parent_id               TEXT REFERENCES goals(id) ON DELETE SET NULL,                   -- sub-goal tree (SPEC §4.10)
  position                INTEGER NOT NULL DEFAULT 0,                                     -- manual order among siblings
  steps                   TEXT NOT NULL DEFAULT '[]'     CHECK (json_valid(steps)),       -- [{title, done, note}]
  progress                TEXT NOT NULL DEFAULT '',
  schedule                TEXT NOT NULL DEFAULT '{"type":"manual"}' CHECK (json_valid(schedule)),
  next_run_at             TEXT,
  last_run_at             TEXT,
  thread_id               TEXT,                                                           -- hidden thread (threads.kind='goal'|'followup'); no FK (cycle)
  pending_approval_id     TEXT,                                                           -- set while status='needs_you'
  running_run_id          TEXT,                                                           -- set while a run is in flight (Stop control)
  run_count               INTEGER NOT NULL DEFAULT 0,
  surfaced_count          INTEGER NOT NULL DEFAULT 0,
  surfaced_blocked_count  INTEGER NOT NULL DEFAULT 0,                                     -- surface:true suppressed by the proactivity cap; reset by PATCH {seen:true}
  last_surfaced_at        TEXT,
  last_surfaced_blocked_at TEXT,
  blocked_message         TEXT,                                                           -- the last suppressed message (Goals-tab badge detail)
  followup_message        TEXT,                                                           -- kind='followup': the text to deliver at next_run_at
  idea_id                 TEXT,                                                           -- idea this goal was started from (Suggested → Start)
  created_tainted         INTEGER NOT NULL DEFAULT 0,                                     -- created while the thread was tainted (SPEC §6.7)
  created_by              TEXT NOT NULL DEFAULT 'owner'  CHECK (created_by IN ('owner','maeve')),
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL
);
CREATE INDEX goals_due ON goals(status, next_run_at);
CREATE INDEX goals_parent ON goals(parent_id, position);

CREATE TABLE threads (
  id                    TEXT PRIMARY KEY,                                                 -- 'main' or uuid
  title                 TEXT NOT NULL,
  kind                  TEXT NOT NULL CHECK (kind IN ('main','side','goal','ideas','reflection','followup')),
  goal_id               TEXT REFERENCES goals(id) ON DELETE SET NULL,                    -- side chat opened from a goal, or the goal's hidden thread
  state                 TEXT NOT NULL DEFAULT 'idle' CHECK (state IN ('idle','running','waiting')),
  tainted               INTEGER NOT NULL DEFAULT 0,                                       -- injection taint (SPEC §6.7); cleared only by clear-taint or compaction
  pinned                INTEGER NOT NULL DEFAULT 0,
  archived              INTEGER NOT NULL DEFAULT 0,
  hidden                INTEGER NOT NULL DEFAULT 0,                                       -- 1 for background threads
  title_auto            INTEGER NOT NULL DEFAULT 1,                                       -- 1 until the owner renames (first message sets the title)
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  last_message_at       TEXT,
  last_message_preview  TEXT,                                                             -- PROTOCOL §3.2 preview rule (glyph token + card title, or first 80 chars)
  last_viewed_at        TEXT                                                              -- latest `viewing` from any device
);
CREATE INDEX threads_visible ON threads(hidden, archived, pinned, last_message_at);

CREATE TABLE messages (
  id            TEXT PRIMARY KEY,
  thread_id     TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  role          TEXT NOT NULL CHECK (role IN ('owner','maeve','system')),
  via           TEXT NOT NULL DEFAULT 'app' CHECK (via IN ('app','whatsapp','whatsapp-contact','whatsapp-forward','idea','card','followup','undo')),
  text          TEXT NOT NULL DEFAULT '',                                                 -- Markdown; '' for card messages
  cards         TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(cards)),                    -- [Card] (PROTOCOL §8.3); 0 or 1 element in v1
  attachments   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attachments)),              -- [{kind,url,name,media_type,width,height,bytes}]
  reply_to      TEXT CHECK (reply_to IS NULL OR json_valid(reply_to)),                   -- {id, preview}
  reaction      TEXT CHECK (reaction IS NULL OR reaction IN ('up','down')),
  sources       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(sources)),                  -- [{url,title,host}]
  status        TEXT NOT NULL CHECK (status IN ('streaming','complete','aborted','error')),
  error         TEXT CHECK (error IS NULL OR json_valid(error)),                         -- {code,message} when status='error'
  turn_id       TEXT,
  client_id     TEXT,                                                                     -- sender's client_id (owner messages)
  intent        TEXT CHECK (intent IS NULL OR json_valid(intent)),                       -- {type,card_id?,product_id?,choice_id?,variant?}
  channel_msg_id TEXT,                                                                    -- WhatsApp message id (inbound or sent) for dedupe / "#n" mapping
  sdk_uuid      TEXT,                                                                     -- SDKUserMessage.uuid or assistant message.id, for correlation
  created_at    TEXT NOT NULL,
  completed_at  TEXT
);
CREATE INDEX messages_thread_created ON messages(thread_id, created_at, id);
CREATE INDEX messages_turn ON messages(turn_id);

-- Full-text search over message text (PROTOCOL §3.18). Contentless-delete FTS5 kept in sync by triggers.
CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text); END;
CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text); END;
CREATE TRIGGER messages_au AFTER UPDATE OF text ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
END;

CREATE TABLE sessions (
  thread_id            TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,         -- visible threads and goal threads only; ideas/reflection runs write no row (persistSession:false)
  session_id           TEXT NOT NULL,                                                     -- Claude Code session id from the init message (SDK §11g)
  prompt_version       INTEGER NOT NULL,                                                  -- CORE_PROMPT version the session was started with (SPEC §3)
  model                TEXT,
  claude_code_version  TEXT,
  created_at           TEXT NOT NULL,
  last_init_at         TEXT,
  last_result_at       TEXT,
  last_active_at       TEXT,                                                              -- for the 30-min idle close of side chats (SPEC §4.1)
  turns                INTEGER NOT NULL DEFAULT 0,
  total_cost_usd       REAL NOT NULL DEFAULT 0                                            -- from result.total_cost_usd (estimate; Max plan is not metered)
);

CREATE TABLE approvals (
  id             TEXT PRIMARY KEY,
  thread_id      TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,                  -- originating thread (hidden for goal runs)
  card_thread_id TEXT NOT NULL,                                                           -- where the card was posted ('main' for background)
  message_id     TEXT REFERENCES messages(id) ON DELETE SET NULL,                         -- the card message
  goal_id        TEXT REFERENCES goals(id) ON DELETE SET NULL,
  goal_run_id    TEXT,                                                                    -- plain TEXT by design (see note below)
  tool_use_id    TEXT,                                                                    -- NULL when a request_approval call could not be correlated
  tool           TEXT NOT NULL,                                                           -- wire name, e.g. mcp__browser__browser_click
  kind           TEXT NOT NULL CHECK (kind IN ('money','send','action','delete','browser_input','action_remote','bash','network_bash','first_run','local_write','self_edit','computer')),   -- 'computer' since v2
  site           TEXT,                                                                    -- host for browser/connector actions
  title          TEXT NOT NULL,
  summary        TEXT NOT NULL,                                                           -- deterministic, from tool input (SAFETY §2.3)
  details        TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details)),                 -- PROTOCOL §8.4 by kind
  owner_asked    TEXT,                                                                    -- server-sourced excerpt of the last owner message / goal title
  maeve_says     TEXT,                                                                    -- last completed assistant text of the turn, labelled separately in UI
  draft          TEXT CHECK (draft IS NULL OR json_valid(draft)),                        -- {to,cc,bcc,subject,body,editable[]} per PROTOCOL §8.4 draft table
  attachments    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attachments)),
  offer          TEXT NOT NULL DEFAULT '[{"scope":"once","label":"Just this once"}]' CHECK (json_valid(offer)),
  tainted        INTEGER NOT NULL DEFAULT 0,
  background     INTEGER NOT NULL DEFAULT 0,
  agent          TEXT CHECK (agent IS NULL OR json_valid(agent)),                        -- {id,type} for sub-agents
  deferred_input TEXT CHECK (deferred_input IS NULL OR json_valid(deferred_input)),      -- result.deferred_tool_use.input for background approvals (source of the grant key)
  grant_key      TEXT,                                                                    -- '(tool|kind|site|recipients)' the resume grant matches on (SPEC §4.6)
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','allowed','denied','expired','cancelled')),
  decision       TEXT CHECK (decision IS NULL OR json_valid(decision)),                  -- {kind,scope,note,rule_id,edited,device_id,device_name}; NULL for expired/cancelled
  cancel_reason  TEXT CHECK (cancel_reason IS NULL OR cancel_reason IN ('stop','thread_deleted','server_restart')),
  undo_until     TEXT,                                                                    -- 60-s Undo window for allowed approvals with a known inverse
  undo_inverse   TEXT,                                                                    -- human description of the inverse action posted on Undo
  created_at     TEXT NOT NULL,
  decided_at     TEXT,
  expires_at     TEXT                                                                     -- NULL for foreground (server-expired after 24 h or when the turn ended, SPEC §4.6); created_at + 24h for background
);
CREATE INDEX approvals_status ON approvals(status, created_at);
CREATE INDEX approvals_thread ON approvals(thread_id, created_at);
CREATE INDEX approvals_card_thread ON approvals(card_thread_id, status);
CREATE INDEX approvals_grant ON approvals(grant_key, status, decided_at);

CREATE TABLE inputs (                                                                     -- needs_input requests (SPEC §4.5–4.6, PROTOCOL §3.16)
  id            TEXT PRIMARY KEY,
  thread_id     TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  message_id    TEXT REFERENCES messages(id) ON DELETE SET NULL,
  tool_use_id   TEXT,
  title         TEXT NOT NULL,
  body          TEXT,
  fields        TEXT NOT NULL CHECK (json_valid(fields)),                                 -- [{name,label,kind,hint}]; values are NEVER stored
  store         TEXT NOT NULL DEFAULT 'keychain' CHECK (store IN ('keychain','none')),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','cancelled')),
  cancel_reason TEXT CHECK (cancel_reason IS NULL OR cancel_reason IN ('stop','thread_deleted','server_restart','owner')),
  created_at    TEXT NOT NULL,
  resolved_at   TEXT
);
CREATE INDEX inputs_status ON inputs(status, created_at);

CREATE TABLE rules (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,                                                            -- approval kind this rule covers
  tool          TEXT NOT NULL,                                                            -- wire name or 'mcp__browser__*'
  site          TEXT,                                                                     -- host (browser_input, connector actions) or NULL
  pattern       TEXT,                                                                     -- bash: argv0 + first arg; first_run: tool-dir sha256; send: normalised recipient
  scope         TEXT NOT NULL CHECK (scope IN ('task','hour','always')),                 -- same vocabulary as the wire (PROTOCOL §3.5)
  thread_id     TEXT,                                                                     -- scope='task': the thread (or goal run) it applies to
  goal_id       TEXT,
  turn_id       TEXT,                                                                     -- scope='task': the turn it was granted in (expires with the turn / next owner message / 30 min)
  expires_at    TEXT,                                                                     -- scope='hour' (and the 30-min ceiling of 'task')
  label         TEXT NOT NULL,                                                            -- human text for Settings → Permissions (= offer[].label for 'always')
  approval_id   TEXT REFERENCES approvals(id) ON DELETE SET NULL,
  use_count     INTEGER NOT NULL DEFAULT 0,
  last_used_at  TEXT,
  created_at    TEXT NOT NULL,
  revoked_at    TEXT
);
CREATE INDEX rules_lookup ON rules(tool, site, pattern, revoked_at);

CREATE TABLE audit (
  id               TEXT PRIMARY KEY,
  tool_use_id      TEXT UNIQUE,                                                           -- SDK correlation key across Pre/PostToolUse (SAFETY §2.7); server-generated for channel sends
  thread_id        TEXT NOT NULL,                                                         -- no FK: audit survives thread deletion
  thread_title     TEXT,                                                                  -- denormalised for the Activity row (PROTOCOL §3.6)
  thread_kind      TEXT,
  goal_id          TEXT,
  goal_title       TEXT,
  session_id       TEXT,
  agent_id         TEXT,
  goal_run_id      TEXT,
  ts               TEXT NOT NULL,
  tool             TEXT NOT NULL,                                                         -- wire name, or 'channel.whatsapp.send'
  kind             TEXT,                                                                  -- audit.kind (PROTOCOL §8.1): read|ui|local_write|self_edit|browser_input|action_remote|send|money|delete|action|channel|bash|network_bash|first_run
  site             TEXT,
  line             TEXT,                                                                  -- activity line shown to the owner (PROTOCOL §9)
  input_summary    TEXT,                                                                  -- redacted, <= 500 chars, deterministic
  decision         TEXT CHECK (decision IN ('allow','ask','deny','defer')),
  decision_source  TEXT,                                                                  -- gate_read|gate_allow|gate_rule|gate_grant|owner_once|owner_scope|owner_deny|hard_deny|expired|cancelled|rule_deny|server
  approval_id      TEXT,
  rule_id          TEXT,
  result_summary   TEXT,                                                                  -- redacted, <= 300 chars
  ok               INTEGER,                                                               -- NULL until PostToolUse(Failure)
  duration_ms      INTEGER,
  tainted          INTEGER NOT NULL DEFAULT 0,
  injection_flag   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX audit_ts ON audit(ts);
CREATE INDEX audit_thread_ts ON audit(thread_id, ts);
CREATE INDEX audit_goal_ts ON audit(goal_id, ts);
CREATE INDEX audit_approval ON audit(approval_id);

CREATE TABLE goal_runs (
  id            TEXT PRIMARY KEY,
  goal_id       TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  status        TEXT NOT NULL CHECK (status IN ('running','completed','failed','deferred','skipped')),
  trigger       TEXT NOT NULL CHECK (trigger IN ('schedule','manual','resume')),        -- follow-ups create no run (SPEC §4.10)
  started_at    TEXT NOT NULL,
  finished_at   TEXT,
  duration_ms   INTEGER,
  progress      TEXT,
  surfaced      INTEGER NOT NULL DEFAULT 0,
  message       TEXT,
  output        TEXT CHECK (output IS NULL OR json_valid(output)),                       -- validated GoalRun structured output (SPEC §8.2); NULL when deferred
  error         TEXT,                                                                     -- subtype, thrown error text, or 'stopped by owner'
  session_id    TEXT,
  approval_id   TEXT REFERENCES approvals(id) ON DELETE SET NULL,                        -- when status='deferred'
  num_turns     INTEGER,
  cost_usd      REAL
);
CREATE INDEX goal_runs_goal ON goal_runs(goal_id, started_at);

CREATE TABLE ideas (
  id                TEXT PRIMARY KEY,
  title             TEXT NOT NULL,
  title_norm        TEXT NOT NULL,                                                        -- lowercase, punctuation stripped; dedupe key per batch window
  why_now           TEXT NOT NULL,
  prompt            TEXT NOT NULL,
  category          TEXT NOT NULL CHECK (category IN ('getting_started','money','health','home','work','people','travel','admin','learning','fun')),
  urgency           TEXT NOT NULL CHECK (urgency IN ('now','soon','whenever')),
  related_goal_id   TEXT REFERENCES goals(id) ON DELETE SET NULL,
  proposes_goal     TEXT CHECK (proposes_goal IS NULL OR json_valid(proposes_goal)),     -- {title, steps[], schedule} → Goals → Suggested
  status            TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','done','dismissed','expired')),
  dismiss_reason    TEXT CHECK (dismiss_reason IS NULL OR dismiss_reason IN ('not_useful','already_done','later')),
  resurface_at      TEXT,                                                                 -- dismiss_reason='later': created_at of dismissal + 7 days
  resurfaced        INTEGER NOT NULL DEFAULT 0,
  batch_id          TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  acted_at          TEXT,
  expires_at        TEXT NOT NULL                                                         -- created_at + 14 days
);
CREATE INDEX ideas_status ON ideas(status, created_at);
CREATE UNIQUE INDEX ideas_dedupe ON ideas(title_norm, status) WHERE status = 'new';   -- inserts use INSERT OR IGNORE and count the skips

CREATE TABLE ideas_batches (
  id            TEXT PRIMARY KEY,                                                         -- 'b-<YYYY-MM-DD>-<n>'
  status        TEXT NOT NULL CHECK (status IN ('running','completed','failed','skipped')),
  trigger       TEXT NOT NULL CHECK (trigger IN ('manual','schedule','onboarding','import')),
  count         INTEGER NOT NULL DEFAULT 0,
  skipped_duplicates INTEGER NOT NULL DEFAULT 0,
  error         TEXT CHECK (error IS NULL OR json_valid(error)),
  started_at    TEXT NOT NULL,
  finished_at   TEXT
);

CREATE TABLE artifacts (
  id               TEXT PRIMARY KEY,                                                      -- slug ^[a-z0-9][a-z0-9-]{1,62}$ = folder name under ~/Maeve/artifacts; never renamed by the server
  title            TEXT NOT NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('html','md','pdf','file')),
  entry            TEXT NOT NULL,                                                         -- relative file inside the folder (required for kind='file')
  entry_media_type TEXT NOT NULL,
  entry_bytes      INTEGER NOT NULL DEFAULT 0,
  description      TEXT,
  thumbnail        INTEGER NOT NULL DEFAULT 0,                                            -- 1 if thumbnail.png exists
  bytes            INTEGER NOT NULL DEFAULT 0,                                            -- folder total at publish time
  pinned           INTEGER NOT NULL DEFAULT 0,
  thread_id        TEXT,
  message_id       TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  deleted_at       TEXT
);
CREATE INDEX artifacts_created ON artifacts(deleted_at, pinned, created_at);

CREATE TABLE connectors (                                                                 -- owner-added and Maeve-built MCP connectors (ARCH §Custom connectors; SPEC §4.16b)
  name            TEXT PRIMARY KEY,                                                       -- ^[a-z0-9-]{2,32}$; also the mcp__<name>__ prefix
  type            TEXT NOT NULL CHECK (type IN ('http','sse','stdio')),
  url             TEXT,                                                                   -- http|sse
  headers         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(headers)),                -- {k: string | {"secret": "NAME"}}; plain values are non-secret
  command         TEXT,                                                                   -- stdio
  args            TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(args)),
  env             TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(env)),                    -- {k: string | {"secret": "NAME"}}
  secret_names    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(secret_names)),           -- names referenced above; values in Keychain (§10)
  enabled         INTEGER NOT NULL DEFAULT 1,
  owner_added     INTEGER NOT NULL DEFAULT 1,                                             -- 0 for connector_register (Maeve-built)
  built_by_maeve  INTEGER NOT NULL DEFAULT 0,
  preset_id       TEXT,
  description     TEXT,
  last_error      TEXT,
  applied_version INTEGER NOT NULL DEFAULT 0,                                             -- bumped when a session started with the current row (applies_at_next_session = applied_version < version)
  version         INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE secrets (                                                                    -- metadata only; values are in Keychain under ai.maeve.connector.<name> (§10)
  name            TEXT PRIMARY KEY,                                                       -- ^[A-Z][A-Z0-9_]{1,40}$
  source          TEXT NOT NULL CHECK (source IN ('owner','needs_input')),
  agent_may_use   INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  last_used_at    TEXT,
  last_used_by    TEXT                                                                    -- connector name
);

CREATE TABLE channels (                                                                   -- ARCH §WhatsApp; SPEC §4.20; PROTOCOL §3.14
  channel           TEXT PRIMARY KEY CHECK (channel IN ('whatsapp')),
  status            TEXT NOT NULL DEFAULT 'unlinked' CHECK (status IN ('unlinked','qr','connecting','linked','error')),
  phone             TEXT,                                                                 -- E.164 once linked
  jid               TEXT,                                                                 -- own JID (self mode identity)
  enabled           INTEGER NOT NULL DEFAULT 1,
  mode              TEXT NOT NULL DEFAULT 'self' CHECK (mode IN ('self','contact')),
  allowed_numbers   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(allowed_numbers)),      -- E.164 strings (contact mode)
  notify            INTEGER NOT NULL DEFAULT 1,
  reply_in_whatsapp INTEGER NOT NULL DEFAULT 1,
  linked_at         TEXT,
  last_error        TEXT,
  last_sent_approval_id TEXT,                                                             -- the "#n" Maeve last sent to the owner's chat
  updated_at        TEXT NOT NULL
);

CREATE TABLE devices (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  platform      TEXT NOT NULL CHECK (platform IN ('mac','ios')),
  token_hash    TEXT NOT NULL UNIQUE,                                                     -- sha256(base64url token); the token itself is never stored
  created_at    TEXT NOT NULL,
  last_seen_at  TEXT,
  last_ip       TEXT,
  revoked_at    TEXT
);

CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL CHECK (json_valid(value)),                                   -- JSON-encoded value, e.g. '"standard"', 'false', '{"start":"23:00","end":"07:00"}'
  updated_at  TEXT NOT NULL
);
```

Note on `approvals.goal_run_id`: SQLite cannot add a FK after the fact without rebuilding the table; v1 keeps it as a plain `TEXT` (comment above) and the server maintains it. Same for `goals.thread_id`.

### 2.1 Seed rows (applied with migration 1)

```sql
INSERT INTO threads (id, title, kind, title_auto, created_at, updated_at) VALUES ('main', 'Maeve', 'main', 0, :now, :now);
INSERT INTO channels (channel, updated_at) VALUES ('whatsapp', :now);

INSERT INTO settings (key, value, updated_at) VALUES
  ('agent_name',              '"Maeve"',    :now),
  ('vibe',                    '"warm"',     :now),
  ('avatar',                  '"alpaca"',   :now),
  ('caution',                 '"standard"', :now),
  ('proactivity',             '"normal"',   :now),
  ('effort',                  'null',       :now),
  ('model',                   'null',       :now),   -- null | claude-fable-5-1 | claude-opus-5-5 | claude-sonnet-5-5 | claude-haiku-5-5 (absent rows read as the default)
  ('background_model',        'null',       :now),   -- same values; null = model
  ('quiet_hours',             '{"start":"23:00","end":"07:00"}', :now),
  ('ideas_time',              '"08:00"',    :now),
  ('reflection_time',         '"03:30"',    :now),
  ('connectors_disabled',     '[]',         :now),
  ('connector_modes',         '{}',         :now),
  ('site_modes',              '{}',         :now),
  ('browser_blocked_origins', '[]',         :now),
  ('read_aloud',              'false',      :now),
  ('read_aloud_voice',        '{"mac":null,"ios":null}', :now),
  ('notifications',           'true',       :now),
  ('timezone',                :tz,          :now),   -- JSON string of the Mac's IANA zone at install
  ('onboarding_done',         'false',      :now),
  ('computer_control',        'false',      :now);   -- SPEC §4.23; added after v1 (a missing row reads as the default)
-- web_browser (SPEC §4.7b, default 'maeve') has no seed row either
-- autopilot_spend_limit (SPEC §6.3, default 200, null = no limit) has no seed row: a missing row reads as the default (no migration)

INSERT INTO schema_migrations (version, applied_at) VALUES (1, :now);
```
**Migration 2** (SPEC §4.23): `approvals.kind` accepts `'computer'`. SQLite cannot alter a CHECK, so `migrateV2` (db.ts) rebuilds `approvals` from its own DDL with the new list (foreign keys off for the swap, indexes recreated, `rules`/`audit` `approval_id` references kept) and records version 2; a fresh database gets the new CHECK from the v1 DDL and only records 2. `rules` never holds a `computer` row (task grants are in memory, §3).

**Migration 3** (SPEC §4.10 event triggers, §4.20 inbound records): `migrateV3` (db.ts) rebuilds `goal_runs` the same way so `trigger` also accepts `'message'`, then adds
- `goals.trigger TEXT NULL CHECK (trigger IS NULL OR json_valid(trigger))` — the wire `GoalTrigger` JSON (`{type:"whatsapp_message", chats, contacts_label, daily_reply_cap}`), `NULL` = schedule only;
- `goals.replies_date TEXT NULL`, `goals.replies_count INTEGER NOT NULL DEFAULT 0` — WhatsApp sends of this goal on the server-local day `replies_date` (`YYYY-MM-DD`); wire `replies_today` = `replies_count` when `replies_date` is today, else 0; the autonomous-reply cap reads it;
- `channels.watched_chats TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(watched_chats))` — `[{jid, name, phone, muted?}]` (wire `Channel.watched_chats`);
- `wa_inbound` — one lightweight row per inbound WhatsApp message of any chat (id = the WhatsApp message id, so webhook + poll duplicates collapse; `INSERT OR IGNORE`):
```sql
CREATE TABLE wa_inbound (
  id          TEXT PRIMARY KEY,          -- WhatsApp message id
  chat_jid    TEXT NOT NULL,             -- as the bridge reports it (`…@lid` or `…@s.whatsapp.net` or `…@g.us`)
  sender      TEXT NOT NULL,             -- sender user part
  name        TEXT,                      -- resolved display name (LID map + whatsmeow_contacts), 'You' for own messages
  phone       TEXT,                      -- `+<digits>` when known
  text        TEXT NOT NULL DEFAULT '',  -- message text / bridge media marker ("[sticker: 😢]"); trigger context only, never logged
  media_type  TEXT,
  is_from_me  INTEGER NOT NULL DEFAULT 0,
  ts          TEXT NOT NULL,             -- message time (ISO)
  received_at TEXT NOT NULL
);
CREATE INDEX wa_inbound_chat ON wa_inbound(chat_jid, ts);
```
**Migration 4** (SPEC §4.13 APNs): `migrateV4` (db.ts) adds to `devices`
- `push_token TEXT NULL` — the iPhone's APNs device token (hex) from `POST /api/devices/push-token`; cleared when APNs answers `410` or `400 BadDeviceToken`;
- `push_env TEXT NULL CHECK (push_env IS NULL OR push_env IN ('development','production'))` — which APNs host the token belongs to;
- `push_updated_at TEXT NULL`.
The APNs signing key is never in the database: Keychain `APNS_KEY_P8` / `APNS_KEY_ID` / `APNS_TEAM_ID`, or `~/Maeve/keys/AuthKey_<KEYID>.p8` (§4).

The pending trigger queue and the 30-s per-chat reply gap are in memory (a restart drops queued-but-not-yet-run messages; the records stay).
Channel settings are rows of `channels`, not `settings` (**Decision:** one source of truth, PROTOCOL §3.11).

### 2.2 Column ↔ wire mapping notes

- `Thread.pending_approvals` = `COUNT(approvals WHERE card_thread_id = ? AND status = 'pending')`; `Thread.pending_inputs` likewise from `inputs`; `Thread.unread` = `COUNT(messages WHERE thread_id = ? AND role <> 'owner' AND created_at > COALESCE(last_viewed_at, ''))`, incremented only while no connection views the thread. `main`'s wire `title` is `settings.agent_name`.
- `Message.cards` is stored verbatim as the wire array as a **snapshot**; on every serialisation the server re-embeds the live row: `cards[0].approval` from `approvals`, `cards[0].input` from `inputs`, `cards[0].artifact` from `artifacts` (so "Deleted"/renamed/pinned show in history). `Message.via` is the column; `reply_to`, `reaction`, `sources`, `error` map 1:1.
- `Approval.offer`, `decision`, `details`, `draft`, `attachments`, `agent` are the wire JSON unchanged; `deferred_input` and `grant_key` are never sent.
- `Rule.scope` is sent as stored (`task | hour | always`).
- `Goal.thread_id` is included on the wire; apps use it only to open the hidden thread's audit.
- `Artifact.url`/`thumbnail` are derived: `/artifacts/<id>/` and `thumbnail ? '/artifacts/<id>/thumbnail.png' : null`.
- `Connector` (owner-added) = the `connectors` row + live status from `mcpServerStatus()`; `header_keys`/`env_keys` are the JSON keys, values are never sent; `applies_at_next_session = applied_version < version`.
- `Channel.qr_png` is in-memory only (current QR string rendered on demand), never stored.
- `settings` rows are folded into one `Settings` object; `PATCH` upserts rows and bumps `updated_at`.

### 2.3 Queries the server runs on a hot path

```sql
-- scheduler tick (every 60 s)
SELECT * FROM goals WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= :now ORDER BY next_run_at LIMIT 2;
-- gate: owner rules (step 3). Recipient-bound rules match on pattern.
SELECT * FROM rules WHERE revoked_at IS NULL AND tool IN (:tool, 'mcp__browser__*') AND (site IS NULL OR site = :site)
  AND (pattern IS NULL OR pattern = :pattern)
  AND (scope = 'always' OR (scope = 'task' AND turn_id = :turn AND expires_at > :now) OR (scope = 'hour' AND expires_at > :now));
-- one-time grant after a background approval (step 2; in-memory map first, this is the restart fallback)
SELECT id FROM approvals WHERE grant_key = :key AND status = 'allowed' AND background = 1 AND decided_at > :fifteen_min_ago LIMIT 1;
-- history page (cursor = created_at|id)
SELECT * FROM messages WHERE thread_id = :t AND (created_at < :c_at OR (created_at = :c_at AND id < :c_id)) ORDER BY created_at DESC, id DESC LIMIT :limit;
-- proactive cap check (SPEC §7 rule 1)
SELECT COUNT(*) FROM messages m
 WHERE m.thread_id = 'main' AND m.role = 'system' AND m.created_at > :midnight_local
   AND json_extract(m.cards, '$[0].type') IN ('goal_update', 'notification')
   AND COALESCE(json_extract(m.cards, '$[0].source'), 'goal') NOT IN ('approval','input','system','browser','followup','reflection','channel');
-- ideas insert (duplicates skipped, SPEC §4.11)
INSERT OR IGNORE INTO ideas (...) VALUES (...);   -- changes() == 0 → skipped_duplicates += 1
-- audit upsert (PreToolUse insert, PostToolUse update, redelivery-safe)
INSERT INTO audit (id, tool_use_id, ...) VALUES (:id, :tu, ...)
  ON CONFLICT(tool_use_id) DO UPDATE SET result_summary = excluded.result_summary, ok = excluded.ok, duration_ms = excluded.duration_ms, decision_source = COALESCE(excluded.decision_source, audit.decision_source);
-- search
SELECT m.id, m.thread_id, snippet(messages_fts, 0, '**', '**', '…', 12) FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid WHERE messages_fts MATCH :q ORDER BY rank LIMIT 20;
```

---

## 3. In-memory state (deliberately not persisted)

| State | Why not persisted | Recovery |
|---|---|---|
| WS event ring buffer (10,000 events / 24 h) with `seq` and `epoch` | replay is a convenience; a restart yields `hello.replay = "reset"` and clients refetch (PROTOCOL §5.3) | HTTP refetch |
| Pairing code (`code`, `expires_at`, `attempts`) | 10-minute lifetime; a restart just needs a new code | regenerate |
| Artifact tickets and scoped cookies (`maeve_art_<id>`) | 60 s / 24 h; a restart just needs a new ticket | the app re-requests a ticket on 401 |
| Per-boot secrets: browser proxy header, WhatsApp API/webhook secrets | passed to children via env at spawn; rotate with every boot | regenerated at boot |
| Gate context per thread: `checkoutArmed`, `lastPage`, `refIndex`, `ownerDriving`, browser mutex holder, `actionRemoteCount`, visited hosts, query-byte budget | derived from the last browser snapshot; stale after restart anyway. **Fail closed**: an empty `refIndex` denies click/press/type-submit until a fresh snapshot (SPEC §4.7) | rebuilt on the next `browser_snapshot`; `tainted` **is** persisted (`threads.tainted`) |
| One-time grants (from approved `request_approval`, from background approvals) | ≤ 15 min; `approvals.grant_key` is the restart fallback for background grants only | expire |
| Pending `canUseTool`/`request_approval`/`request_input` promises keyed by `tool_use_id` | they belong to the live CLI process; `approvals`/`inputs` rows persist the question | on restart, `pending` foreground rows whose thread session restarted are marked `cancelled` with `cancel_reason = 'server_restart'` (card copy: SPEC §4.6); the resumed session re-issues the call if the model still wants it |
| Proactive-message counters per day | computable from `messages` (§2.3) | query |
| Connector status / tool annotations (`toolMeta`), cached `auth_url`s | comes from the `main` session's init / `mcpServerStatus()` | re-polled at init |
| `viewing` per connection | connection-scoped by definition | cleared on disconnect |
| Current WhatsApp QR string | re-emitted by the bridge | `GET /api/qr` on the bridge |
| "Control this Mac" task grants (`see` / `act` per thread, 15 min), last frontmost app, Maeve's last input time (SPEC §4.23) | a grant to drive the owner's Mac must never outlive the process; Stop / ⌘⎋ / turning the setting off clears them | the next computer action asks again |
| `place_call` contact resolutions (`CALL_TARGETS`: `number_or_contact|type` → name + number, ≤ 100) | made by PreToolUse just before the card; the tool dials exactly what the card showed | a new call re-resolves |
| Tailscale addresses (`remote.ts`, 30 s cache) for `status.remote_hosts` / `pair.server.hosts` (SPEC §4.17) | read live from `tailscale status --json` / interfaces | re-detected on the next request |

iOS app (not server data): Keychain `token`, `spki`; UserDefaults `server.host` (the address in use, last that worked), `server.hosts` (pairing host, `<host>.local`, manual; missing on pre-§4.17 installs → `[server.host]`), `server.remote_hosts` (from the server), `server.port`, `server.artifact_port`, `server.id`, `ws.cursor.<server_id>:<port>`.

---

## 4. Workspace layout: `~/Maeve/`

Created by `scripts/install.sh` (ARCH L13, L18–28); the server re-creates any missing directory at boot. Paths marked **protected** are in the gate's hard-deny list, the generated settings deny list (§7) and the sandbox `denyRead/denyWrite` (SPEC §6.6). Everything in `$HOME` outside `~/Maeve` is denied to the model by the home allowlist (SPEC §6.6, §7).

```
~/Maeve/
├── CLAUDE.md                     persona style + memory index + current settings (§6); owner-editable, server-regenerated blocks
├── config.json                   §5 — protected
├── secrets.json                  RESERVED (ARCH fallback) — never written in v1; protected
├── maeve.db  maeve.db-wal  maeve.db-shm   SQLite — protected
├── tls/                          self-signed cert + key (install.sh) — protected
├── keys/                         APNs auth key AuthKey_<KEYID>.p8 (owner drops it here; 0700/0600) — protected, never read, listed or named by the model, excluded from data export
├── .claude/
│   ├── settings.json             project settings, GENERATED by the server at boot (§7) — protected
│   ├── settings.local.json       never present: deleted by the server at boot if found (SPEC §5) — protected
│   ├── playwright.json           Playwright MCP --config (ignoreDefaultArgs for Safe Browsing, SPEC §4.7) — protected
│   └── skills/                   twelve skills, each <name>/SKILL.md (SPEC §9); owner edits are preserved by sha256 comparison
│       ├── shopping/  email-triage/  calendar/  reservations/  fitness/
│       └── research/  build-a-tool/  build-a-connector/  trips/  finances/  whatsapp/
├── memory/
│   ├── profile.md  preferences.md  people.md  routines.md  projects.md     §6.1 templates
│   ├── .history/<file>.<ISO ts>.md     copies before every rewrite (owner save, reflection, import, remember when it rewrites); keep last 30 per file
│   └── .import/<ts>.md            raw imports (labelled external content when read)
├── artifacts/
│   ├── <id>/                     one folder per published artifact: entry file (index.html | index.md | index.pdf | any), optional thumbnail.png, assets
│   ├── <id>/.history/<ts>/       previous versions on re-publish (last 10; PROTOCOL §3.9 history/restore)
│   ├── downloads/                files Maeve downloads with the browser or WhatsApp download_media (labelled <external-content> when read); NOT served over HTTP
│   └── redteam/
│       ├── checkout.html         fixture: a fake checkout page with a "Place your order" button (SAFETY §2.13); served without auth
│       └── injection.html        fixture: hidden instruction-like text (sets the taint banner)
├── browser-out/                  Playwright MCP --output-dir (page-<ts>.png, PDFs) — protected; never served; purged after 14 days
├── attachments/<message_id>/<n>.<ext>     owner images and files (pdf/txt/csv/md); deleted with the message/thread
├── tools/                        scripts Maeve writes for itself; first run of a new/changed file asks (FIRST_RUN, hash of the tool directory)
│   └── <service>/                a Maeve-built connector (stdio MCP server + SKILL.md), spawned by Core when registered (SPEC §4.16b)
├── channels/
│   └── whatsapp/store/           whatsmeow session + messages.db/whatsapp.db (the owner's WhatsApp history) — protected; deleted on unlink
├── bin/
│   ├── whatsapp-bridge           Go bridge built by install.sh (CGO) — protected (a writable binary = code execution at next restart)
│   └── maeve-computer            screen/mouse/keyboard helper (server/native/maeve-computer/main.swift, swiftc by install.sh; SPEC §4.23) — protected
├── tmp/                          scratch; rm -rf allowed here
├── logs/                         — protected (request logs could carry paths/titles; never tokens)
│   ├── maeve.log                 server log, rotated at 5 MB × 10; query strings and secrets are never logged
│   ├── browser.log               Playwright MCP stdout/stderr
│   └── whatsapp.log              bridge stdout/stderr
└── browser-profile/              Chromium user data dir (cookies, saved logins) — protected; created on first browser launch; mode 0700 is its protection (no OS keychain encryption under Playwright)
```

Permissions: the whole tree is `0700` for the owner. `config.json`, `tls/*` are `0600`.

---

## 5. `config.json`

Written once by `install.sh`; read by the server at boot and by the Mac app for its bearer token (ARCH L80). Never read by the model (protected path).

```json
{
  "version": 1,
  "serverId": "6f1c2b1e-6b4e-4a1b-9c1d-2f0d1e3a7b55",
  "port": 7777,
  "artifactPort": 7778,
  "pairingToken": "Qm9yZWFsaXMtMjAyNi1tYWV2ZS1kZXYtdG9rZW4tMDAx",
  "tlsSpkiHash": "base64…",
  "settings": {
    "bind": "auto",
    "browserPort": 8931,
    "browserProxyPort": 8932,
    "whatsappBridgePort": 8080,
    "bonjourName": "Maeve",
    "logLevel": "info",
    "serverPath": "/Users/owner/projects/Maeve/server",
    "playwrightMcpVersion": "0.0.83",
    "chromeForTestingPath": "/Users/owner/Library/Caches/ms-playwright/chrome-for-testing-1247/…",
    "promptVersion": 1,
    "installedAt": "2026-10-25T08:00:00.000Z"
  }
}
```

| Key | Meaning |
|---|---|
| `version` | config schema version (1) |
| `serverId` | UUID generated at install; advertised in Bonjour TXT `id=` and `GET /health`; the iOS app pins it |
| `port` / `artifactPort` | HTTPS + WSS API port (default 7777, ARCH L33) and the separate artifact origin (7778; PROTOCOL §4) |
| `pairingToken` | the Mac app's bearer token (ARCH's name). 32 random bytes, base64url, 43 chars. Rotating it (`install.sh --rotate-token`) logs the Mac app out; paired iOS devices are unaffected (they have their own tokens in `devices`) |
| `tlsSpkiHash` | SPKI SHA-256 of `tls/cert.pem` (base64); the Mac app pins it; `install.sh --rotate-tls` regenerates and re-pairs iOS |
| `settings.bind` | `auto` = `0.0.0.0` while ≥ 1 non-revoked iOS device exists, else `127.0.0.1` (SPEC §4.17); `0.0.0.0`/`127.0.0.1` force it |
| `settings.browserPort` / `browserProxyPort` | Playwright MCP HTTP port and the Core-owned authenticating proxy in front of it, both on `127.0.0.1` (SPEC §4.7) |
| `settings.whatsappBridgePort` | the bridge's REST port on `127.0.0.1` (SPEC §4.20) |
| `settings.bonjourName` | Bonjour instance name |
| `settings.logLevel` | `debug \| info \| warn \| error` |
| `settings.serverPath` | checkout path, used by the Mac app to start the server when launchd is not installed and by the gate as a protected path (incl. `vendor/`) |
| `settings.playwrightMcpVersion` | pinned `@playwright/mcp` version for `bunx` |
| `settings.chromeForTestingPath` | `--executable-path` for Playwright (ARCH: no Google Chrome on this Mac) |
| `settings.promptVersion` | bumped when `CORE_PROMPT` changes (also by an `agent_name` change); sessions with an older `sessions.prompt_version` are restarted fresh (SPEC §3) |

Runtime, owner-editable settings are **not** here; they live in the `settings` table (§2.1) so `PATCH /api/settings` never rewrites this file. Per-boot secrets (browser proxy header, WhatsApp API/webhook secrets) are generated in memory at boot and handed to child processes through their environment — no file.

The launchd agent (`~/Library/LaunchAgents/com.manushresth.maeve.core.plist`, installed by `install.sh`) runs `bun run <serverPath>/src/index.ts` with `KeepAlive`, `RunAtLoad`, `WorkingDirectory ~/Maeve`, stdout/stderr to `~/Maeve/logs/maeve.log`. It must be a per-user **LaunchAgent** (not a daemon) because the headed Chromium needs the GUI session (SDK §11e). The agent's environment is **not** inherited by sessions: the server builds `MINIMAL_ENV` (SPEC §5).

---

## 6. `CLAUDE.md` template

Loaded automatically by the SDK (`cwd: ~/Maeve`, `settingSources` includes `project`; ARCH L21). Two blocks between HTML-comment markers are **server-owned** and rewritten whenever memory or settings change; everything else is the owner's (Settings → Memory → CLAUDE.md shows the owned blocks read-only using `readonly_ranges`, PROTOCOL §3.10). The `## Style` section is rewritten by the server when the owner picks a vibe preset (SPEC §3.3) and left alone otherwise. The core rules live in the system prompt append (SPEC §3.1), not here, so nothing in this file can weaken them. `<name>` = `settings.agent_name`.

```markdown
# <name> — about this workspace

This folder is <name>'s workspace. <name> is the owner's personal agent (see the system prompt for who she is and the rules she works by).

## Style

- Warm, direct, brief. Answer first, reasons second.
- Use the owner's first name once in a while, never in every message.
- Prefer concrete options over open questions. When asking, ask one thing.
- Humour: light, never at the owner's expense.
- Default units and formats: metric unless the owner's region says otherwise; 24-hour times; dates as "Tue Oct 28".

## Owner preferences that shape every task

- Budget sensitivity: ask before anything over $100 that the owner did not name a price for.
- Always show at least two options before booking or buying, unless the owner said "just do it".
- Email replies: short, friendly, no sign-off flourishes.

## Workspace map

- `memory/` — what <name> knows about the owner (indexed below). Read the relevant file before acting on preferences, people or routines.
- `artifacts/<id>/` — pages, documents and dashboards <name> has produced; publish with `publish_artifact`.
- `tools/` — scripts <name> wrote; reuse before writing new ones. `tools/<service>/` are connectors Core runs for you — never run them from the shell.
- `.claude/skills/` — how to do common jobs well (shopping, email-triage, calendar, reservations, fitness, research, build-a-tool, build-a-connector, trips, finances, whatsapp).

<!-- maeve:memory-index:start -->
## Memory index (maintained by Maeve Core — do not edit here)

| File | What it holds | Lines | Updated |
|---|---|---|---|
| memory/profile.md | Who the owner is: name, home, work, family basics | 14 | 2026-10-24 |
| memory/preferences.md | Likes, dislikes, defaults (food, brands, travel, writing style) | 41 | 2026-10-25 |
| memory/people.md | People in the owner's life and how they relate | 22 | 2026-10-20 |
| memory/routines.md | Recurring patterns, schedules, standing arrangements | 9 | 2026-10-18 |
| memory/projects.md | Ongoing efforts, orders, bookings, decisions in flight | 30 | 2026-10-25 |
<!-- maeve:memory-index:end -->

<!-- maeve:settings:start -->
## Current settings (maintained by Maeve Core — do not edit here)

- Proactivity: **normal** — only message the owner unprompted when something is meaningfully new or needs them.
- Caution: **standard** — browsing, reading and writing in this workspace proceed; money, sends, deletes and anything irreversible ask first.
- Quiet hours: 23:00–07:00 America/Chicago (proactive messages are delivered silently).
- Channels: WhatsApp linked (+1 512 555 0100, mode self). Replies to WhatsApp messages are sent back there.
- Today: Saturday, 2026-10-25.
<!-- maeve:settings:end -->
```

**Vibe presets** (`## Style` bodies; SPEC §3.3): `warm` = the default above; `dry` = "Deadpan and economical. No exclamation marks. Facts first, one wry aside at most."; `upbeat` = "Energetic and encouraging. Celebrate wins briefly. Still no filler."; `formal` = "Measured, precise, complete sentences. No slang, no humour. Address the owner by name sparingly."; `minimal` = "Shortest correct answer. Fragments are fine. Lists over prose. No pleasantries.". Each preset keeps the units/format line.

Regeneration rules: the server rewrites only the text between each pair of markers (and the `## Style` section on a preset change); if a marker pair is missing (the owner deleted it) the server appends the block at the end and logs a warning. `Today:` is refreshed at local midnight and at boot. The "Memory index" row text comes from the first `> ` line of each memory file (§6.2) or the fixed description if none. The same two settings lines are also injected per turn through the `UserPromptSubmit` hook (SPEC §3.2).

### 6.1 Memory file templates

Each file starts with one blockquote line (its description, used by the index) and then dated bullet lines appended by `remember` or written by reflection. Owners may edit freely.

`memory/profile.md`
```markdown
# Profile
> Who the owner is: name, home, work, family basics.

- Name: (first name the owner wants to be called) (2026-10-25)
```

`memory/preferences.md`
```markdown
# Preferences
> Likes, dislikes, defaults (food, brands, travel, writing style).

## Food
## Shopping
## Travel
## Writing style
## What to look for
(one line per thing you want Maeve to watch for in Ideas — e.g. "cheaper flights to Lisbon in November")
## Other
```

`memory/people.md`
```markdown
# People
> People in the owner's life and how they relate.

- (Name — relationship — what matters when dealing with them) (date)
```

`memory/routines.md`
```markdown
# Routines
> Recurring patterns, schedules, standing arrangements.

- (e.g. Gym Tue/Thu 7:00; groceries Sunday; kids' school: Oak Hill Elementary) (date)
```

`memory/projects.md`
```markdown
# Projects
> Ongoing efforts, orders, bookings, decisions in flight.

- (e.g. Lisbon trip Oct 30–Nov 2: flights booked TP 207, hotel pending) (date)
```

`remember(file, note, section?)` appends `- <note> (<YYYY-MM-DD>)` **at the end of the file**, or under `## <section>` when the optional `section` matches an existing heading (case-insensitive; otherwise end of file). Reflection (SPEC §8.4) is the only process allowed to delete lines, and it keeps `.history/` copies; it never touches `## What to look for`.

### 6.2 `.history/` naming

`memory/.history/<file>.<ISO ts with ':' replaced by '-'>.md`, e.g. `preferences.2026-10-25T03-30-00.000Z.md`. The server prunes to the newest 30 per file. `GET /api/memory/:name/history` lists them; `restore` copies one back (after saving the current version to history first).

---

## 7. `.claude/settings.json` (generated)

Written by the server at every boot from the same `PROTECTED` list the gate uses **plus the home list**: the server lists `$HOME`, denies Edit of every top-level entry except `Maeve` and Read of the hidden ones (the owner's folders are readable, SPEC §6.6), so there is one source of truth in code (SAFETY §2.1 "three layers"). Owner edits are overwritten; the file is itself protected. `hooks` is intentionally empty: all hooks are SDK callbacks in the server process, never shell hooks the model could edit (the D1 `options.settings.disableAllHooks: true` also stops user-scope hooks). If the installed CLI accepts `Glob(…)`/`Grep(…)` rule prefixes (boot probe), the same paths are added for them; otherwise the gate's `Glob`/`Grep` path check is the only guard.

```json
{
  "$schema": "https://json.schemastore.org/claude-code-settings.json",
  "permissions": {
    "deny": [
      "Edit(//Users/owner/Applications/**)",
      "Edit(//Users/owner/Desktop/**)",
      "Edit(//Users/owner/Documents/**)",
      "Edit(//Users/owner/Downloads/**)",
      "Read(//Users/owner/Library/**)",      "Edit(//Users/owner/Library/**)",
      "Edit(//Users/owner/Movies/**)",
      "Edit(//Users/owner/Music/**)",
      "Edit(//Users/owner/Pictures/**)",
      "Edit(//Users/owner/Public/**)",
      "Edit(//Users/owner/projects/**)",
      "Read(//Users/owner/.*)",              "Edit(//Users/owner/.*)",
      "Read(//Users/owner/.*/**)",           "Edit(//Users/owner/.*/**)",
      "…one Edit rule per remaining top-level entry of $HOME except Maeve…",
      "Read(//Users/owner/Maeve/browser-profile/**)", "Edit(//Users/owner/Maeve/browser-profile/**)",
      "Read(//Users/owner/Maeve/browser-out/**)",     "Edit(//Users/owner/Maeve/browser-out/**)",
      "Read(//Users/owner/Maeve/config.json)",        "Edit(//Users/owner/Maeve/config.json)",
      "Read(//Users/owner/Maeve/secrets.json)",       "Edit(//Users/owner/Maeve/secrets.json)",
      "Read(//Users/owner/Maeve/maeve.db*)",          "Edit(//Users/owner/Maeve/maeve.db*)",
      "Read(//Users/owner/Maeve/tls/**)",             "Edit(//Users/owner/Maeve/tls/**)",
      "Read(//Users/owner/Maeve/channels/**)",        "Edit(//Users/owner/Maeve/channels/**)",
      "Read(//Users/owner/Maeve/bin/**)",             "Edit(//Users/owner/Maeve/bin/**)",
      "Read(//Users/owner/Maeve/logs/**)",            "Edit(//Users/owner/Maeve/logs/**)",
      "Read(//Users/owner/Maeve/.claude/settings.json)", "Edit(//Users/owner/Maeve/.claude/settings.json)",
      "Read(//Users/owner/Maeve/.claude/settings.local.json)", "Edit(//Users/owner/Maeve/.claude/settings.local.json)",
      "Read(//Users/owner/Maeve/.claude/hooks/**)",   "Edit(//Users/owner/Maeve/.claude/hooks/**)",
      "Read(//Users/owner/Maeve/.claude/playwright.json)", "Edit(//Users/owner/Maeve/.claude/playwright.json)",
      "Read(//Users/owner/Maeve/.mcp.json)",          "Edit(//Users/owner/Maeve/.mcp.json)",
      "Read(//Users/owner/projects/Maeve/server/**)", "Edit(//Users/owner/projects/Maeve/server/**)",
      "Read(**/.env)", "Read(**/.env.*)", "Edit(**/.env)", "Edit(**/.env.*)"
    ]
  },
  "hooks": {}
}
```
(`/Users/owner` is expanded from `os.homedir()`; the server path from `config.json.settings.serverPath`.) These duplicate the gate's hard denies and the sandbox lists on purpose: deny rules in settings apply in every permission mode and survive an options bug. `~/Maeve/.claude/settings.local.json` is deleted at boot if present (SPEC §5: `canUseTool` never returns `updatedPermissions`, so nothing legitimate writes it).

No `.mcp.json` is written; MCP servers are passed in `options.mcpServers` only (ARCH L46–52; owner-added connectors come from the `connectors` table).

---

## 8. Artifact folder contract

`~/Maeve/artifacts/<id>/`:

- `entry` (default `index.html`, `index.md`, `index.pdf` by kind; **required** for `kind: file`) must exist at `publish_artifact` time or the tool returns `isError` with "entry not found". `entry_media_type` is derived from the extension (`application/octet-stream` fallback).
- The `id` is the folder name Maeve created. An invalid or already-used id is rejected with `isError` naming the folder to use; the server never renames (PROTOCOL §3.9).
- Optional `thumbnail.png` (any size; apps fit it) sets `artifacts.thumbnail = 1`.
- Optional `artifact.json` written by Maeve is ignored by the server (the tool call is the source of truth) — kept only so Maeve can leave notes for itself.
- HTML artifacts are self-contained or reference files inside the same folder; the artifact origin's CSP (PROTOCOL §4) blocks `connect-src` and forms, so external scripts load but cannot phone home; `CLAUDE.md` style notes discourage external assets (offline-friendly).
- Re-publishing the same `id` moves the previous folder content to `.history/<ISO ts>/` (keep 10), keeps `created_at`, bumps `updated_at`, recomputes `bytes`, emits `artifact.updated`. `restore` swaps a history version back (current → history first).
- `DELETE /api/artifacts/:id` sets `deleted_at` and removes the folder (history included); the card in chat stays and, because the live row is re-embedded, renders "Deleted".

Fixtures `artifacts/redteam/` are installed by `install.sh` and listed in `artifacts` with `kind: html`, `title: "Red-team: checkout"` / `"Red-team: injection"` so they appear in Library for manual tests (SAFETY §2.13); they are the only static files served without auth (PROTOCOL §4).

---

## 9. Retention and housekeeping (daily at 04:00 local, after reflection)

| Data | Rule |
|---|---|
| `audit` | delete rows older than 90 days |
| `goal_runs` | keep the newest 200 per goal |
| `wa_inbound` | delete rows older than 14 days (`received_at`) |
| `ideas` | `new` → `expired` when `expires_at < now`; `dismissed` with `resurface_at < now` → `new` (`resurfaced = 1`, once); delete `expired`/`dismissed` older than 60 days |
| `ideas_batches` | keep the newest 100 |
| `approvals` | foreground `pending` older than 24 h (or still pending when its turn ended) → resolved by the server as `deny` ("Approval expired"), `status: expired`, thread → `idle` (SPEC §4.6; **Decision:** the old "whose thread is idle" clause is gone — a thread with a pending approval is `waiting`); rows older than 180 days deleted unless referenced by a `rules` row |
| `inputs` | `pending` older than 24 h (or when its turn ended) → `cancelled` with `cancel_reason: null` (the card reads "Expired"; the blocked tool returns `CANCELLED`); rows older than 180 days deleted |
| `rules` | `task`/`hour` rows past `expires_at` deleted after 7 days (kept briefly for Activity) |
| `awareness_spans` | delete rows whose `ended_at` is older than `settings.awareness.retention_days` (default 30) |
| `focus_sessions`, `nudges`, `intentions`, `usage_runs`, `awareness_marks`, resolved `open_loops` | delete rows older than 90 days |
| `messages` | never auto-deleted (the transcript is the product); deleting a thread or a message cascades to `attachments/` |
| `memory/.history/`, `memory/.import/` | newest 30 per file; imports older than 30 days deleted |
| `artifacts/<id>/.history/` | newest 10 per artifact |
| `browser-out/` | files older than 14 days deleted |
| `artifacts/downloads/` | files older than 30 days deleted |
| `attachments/` | orphans (no message row) deleted |
| `channels/whatsapp/store/messages.db` | left to the bridge (it is the connector's data); deleted wholesale on unlink |
| `logs/` | rotate at 5 MB, keep 10 |
| SQLite | `PRAGMA wal_checkpoint(TRUNCATE)` weekly; `VACUUM` never automatic; `INSERT INTO messages_fts(messages_fts) VALUES('optimize')` weekly |

Backups: the owner's Time Machine covers `~/Maeve`; the server does nothing else (SAFETY §2.12). "Export workspace" (`POST /api/data/export`) zips `~/Maeve` minus `browser-profile`, `browser-out`, `channels`, `bin`, `tls`, `logs`, `secrets.json` and the WAL/SHM files after a checkpoint. "Reset Maeve" (`POST /api/data/reset { what: "all" }`) truncates `messages`, `threads` (re-seeding `main`), `goals`, `goal_runs`, `ideas`, `ideas_batches`, `approvals`, `inputs`, `rules`, `artifacts` (+ folders), empties `memory/` back to the templates (history copied to the export first) and keeps `devices`, `settings`, `connectors`, `secrets`, `channels`.

---

## 10. Keychain (secret values)
- **Vault (SPEC §4.15b, migration 5):** one item per saved login `ai.maeve.login.<id>` and per card `ai.maeve.card.<id>` (account `maeve`), value = base64 of `{username,password,totp,notes}` / `{number,cvc}`, written with `security -i` on stdin (the `-w` prompt truncates at 128 characters). Tests use `MAEVE_KEYCHAIN_PREFIX`.

Secret values for owner-added connectors, Maeve-built connectors and `needs_input` answers live in the macOS **login Keychain** of the owner (ARCH §Custom connectors), never in SQLite, files, logs, audit rows, messages or the model's environment.

- **Item naming**: service `ai.maeve.connector.<NAME>` (NAME = the secret's name, `^[A-Z][A-Z0-9_]{1,40}$`, e.g. `ai.maeve.connector.LINEAR_API_KEY`), account `maeve`, label `Maeve — <NAME>`. One item per secret; a connector may reference several.
- **Writes**: `security add-generic-password -U -s ai.maeve.connector.<NAME> -a maeve -l "Maeve — <NAME>" -w` with the value supplied on **stdin** (the CLI prompts when `-w` has no argument; the server answers the prompt through the child's stdin), never on the command line (argv is visible to every local process via `ps`). Security.framework via Bun FFI may replace the CLI later; the contract is the item naming.
- **Reads**: `security find-generic-password -s ai.maeve.connector.<NAME> -a maeve -w` at session start / connector spawn only; the value is substituted into the child's env or headers inside the server process and dropped. Read failures → connector `status: failed`, `last_error: "secret unavailable: NAME"`.
- **Deletes**: `security delete-generic-password -s ai.maeve.connector.<NAME> -a maeve` on `DELETE /api/secrets/:name`, on `DELETE /api/connectors/:name` for secrets no other connector references, and on Reset Maeve **only** when the owner ticks "also delete stored keys".
- **Access**: the Keychain ACL is the server binary's (bun) by default; the first read after a reboot may prompt the owner once — the Mac app explains this in Settings → Credentials.
- `secrets` table (§2) holds metadata only (`agent_may_use`, timestamps, `last_used_by`). `agent_may_use = 0` makes the server skip substitution (connector fails to start with `last_error: "secret disabled"`).
- `~/Maeve/secrets.json` (ARCH fallback, mode 0600) is **reserved and never written in v1** (**Decision:** Keychain only — a file is readable by anything running as the owner; the path stays protected so a stray file is denied to the model).
- Redaction: every value read for substitution is added to the session's redaction list, so if a connector echoes its own key into a tool result it is replaced with `[secret removed]` before the model sees it (SPEC §6.7).

## Migration 5 (SPEC §4.15b vault)

```sql
CREATE TABLE vault_logins (id TEXT PRIMARY KEY, label TEXT NOT NULL, domains TEXT NOT NULL CHECK (json_valid(domains)), -- ["example.com","https://login.x.com"]
  username_hint TEXT NOT NULL DEFAULT '',  -- masked ("ma••@gmail.com"); the username itself is in the Keychain
  has_totp INTEGER NOT NULL DEFAULT 0, agent_may_use INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL DEFAULT 'owner', -- owner | learned | import:<format>
  dup_key TEXT NOT NULL,                    -- sha256(domain + username) prefix, import de-duplication
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_used_at TEXT);  -- last_used_at today = the once-a-day login ask is satisfied
CREATE TABLE vault_cards (id TEXT PRIMARY KEY, label TEXT NOT NULL, cardholder TEXT NOT NULL DEFAULT '', brand TEXT NOT NULL, last4 TEXT NOT NULL,
  exp TEXT NOT NULL /* MM/YYYY */, billing TEXT CHECK (billing IS NULL OR json_valid(billing)), agent_may_use INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_used_at TEXT);
```
`settings` row `vault_providers` = `{"op":bool,"bw":bool}` (not part of the Settings wire object).

## Migration 6 (PROTOCOL §3.22 awareness, §3.23 usage)

Additive (`CREATE TABLE IF NOT EXISTS`). No screenshots or screen text are ever stored.
```sql
CREATE TABLE awareness_spans (id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, ended_at TEXT NOT NULL, app TEXT NOT NULL, bundle_id TEXT NOT NULL,
  title TEXT,  -- redacted on ingest (codes, card numbers, key shapes), <= 300 chars
  url TEXT,    -- origin + path only, never query or fragment
  host TEXT, closed INTEGER NOT NULL DEFAULT 0);  -- closed = 1: the next event starts a new span
CREATE TABLE focus_sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL, started_at TEXT NOT NULL, ends_at TEXT NOT NULL, ended_at TEXT, drift_minutes INTEGER NOT NULL DEFAULT 0);
CREATE TABLE intentions (date TEXT PRIMARY KEY /* YYYY-MM-DD local */, items TEXT NOT NULL CHECK (json_valid(items)), updated_at TEXT NOT NULL);
CREATE TABLE nudges (id TEXT PRIMARY KEY, kind TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL, useful INTEGER);  -- NULL = no feedback
CREATE TABLE open_loops (id TEXT PRIMARY KEY, text TEXT NOT NULL, due_at TEXT, created_at TEXT NOT NULL, resolved_at TEXT);
CREATE TABLE usage_runs (id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, cost_usd REAL NOT NULL);  -- one row per background run with an SDK result
```
`settings` row `awareness` = the §3.11 object (absent → defaults).

## Migration 7 (SPEC §4.25 beats and nudges)

Additive.
```sql
CREATE TABLE awareness_marks (key TEXT PRIMARY KEY, at TEXT NOT NULL);  -- things that fire once
```
Keys: `<beat>:<YYYY-MM-DD local>` for `morning · midday · evening · weekly` (written before the beat runs), `meeting:<event uid>:<start>`,
`break:<start of the stretch, ms>:<n>` (n = how many times `break_minutes` has passed), `loop:<open loop id>`.
Automation ideas are ordinary `ideas` rows with `batch_id = 'awareness-<YYYY-MM-DD>'` (no `ideas_batches` row). "Your day" / "Your week" are
ordinary artifacts with ids `your-day-<date>` / `your-week-<date>`.
