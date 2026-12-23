// db.ts — bun:sqlite in WAL mode (DATA §1), schema version 1 exactly as DATA §2 (+ §2.1 seeds) applied in one transaction,
// typed helpers for the DATA §2.3 hot-path queries, cursor paging (PROTOCOL §1) and row → wire converters (DATA §2.2).
import { Database } from 'bun:sqlite';
import type { SQLQueryBindings } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { SETTINGS_DEFAULTS, nowIso } from './config.ts';
import { Settings as SettingsSchema } from './contracts.ts';
import type {
  Approval, Artifact, AuditRow, Card, Channel, Device, Goal, GoalRun, Idea, IdeasBatch, InputRequest, Message, Rule, Settings, Thread,
} from './contracts.ts';

export type Db = Database;
export const uuid = (): string => randomUUID();
export { nowIso };

// ───────────────────────────── schema version 1 (DATA §2) ─────────────────────────────
export const SCHEMA_VERSION = 8;
export const SCHEMA_V1 = `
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
  parent_id               TEXT REFERENCES goals(id) ON DELETE SET NULL,
  position                INTEGER NOT NULL DEFAULT 0,
  steps                   TEXT NOT NULL DEFAULT '[]'     CHECK (json_valid(steps)),
  progress                TEXT NOT NULL DEFAULT '',
  schedule                TEXT NOT NULL DEFAULT '{"type":"manual"}' CHECK (json_valid(schedule)),
  next_run_at             TEXT,
  last_run_at             TEXT,
  thread_id               TEXT,
  pending_approval_id     TEXT,
  running_run_id          TEXT,
  run_count               INTEGER NOT NULL DEFAULT 0,
  surfaced_count          INTEGER NOT NULL DEFAULT 0,
  surfaced_blocked_count  INTEGER NOT NULL DEFAULT 0,
  last_surfaced_at        TEXT,
  last_surfaced_blocked_at TEXT,
  blocked_message         TEXT,
  followup_message        TEXT,
  idea_id                 TEXT,
  created_tainted         INTEGER NOT NULL DEFAULT 0,
  created_by              TEXT NOT NULL DEFAULT 'owner'  CHECK (created_by IN ('owner','maeve')),
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL
);
CREATE INDEX goals_due ON goals(status, next_run_at);
CREATE INDEX goals_parent ON goals(parent_id, position);

CREATE TABLE threads (
  id                    TEXT PRIMARY KEY,
  title                 TEXT NOT NULL,
  kind                  TEXT NOT NULL CHECK (kind IN ('main','side','goal','ideas','reflection','followup')),
  goal_id               TEXT REFERENCES goals(id) ON DELETE SET NULL,
  state                 TEXT NOT NULL DEFAULT 'idle' CHECK (state IN ('idle','running','waiting')),
  tainted               INTEGER NOT NULL DEFAULT 0,
  pinned                INTEGER NOT NULL DEFAULT 0,
  archived              INTEGER NOT NULL DEFAULT 0,
  hidden                INTEGER NOT NULL DEFAULT 0,
  title_auto            INTEGER NOT NULL DEFAULT 1,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  last_message_at       TEXT,
  last_message_preview  TEXT,
  last_viewed_at        TEXT
);
CREATE INDEX threads_visible ON threads(hidden, archived, pinned, last_message_at);

CREATE TABLE messages (
  id            TEXT PRIMARY KEY,
  thread_id     TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  role          TEXT NOT NULL CHECK (role IN ('owner','maeve','system')),
  via           TEXT NOT NULL DEFAULT 'app' CHECK (via IN ('app','whatsapp','whatsapp-contact','whatsapp-forward','idea','card','followup','undo')),
  text          TEXT NOT NULL DEFAULT '',
  cards         TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(cards)),
  attachments   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attachments)),
  reply_to      TEXT CHECK (reply_to IS NULL OR json_valid(reply_to)),
  reaction      TEXT CHECK (reaction IS NULL OR reaction IN ('up','down')),
  sources       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(sources)),
  status        TEXT NOT NULL CHECK (status IN ('streaming','complete','aborted','error')),
  error         TEXT CHECK (error IS NULL OR json_valid(error)),
  turn_id       TEXT,
  client_id     TEXT,
  intent        TEXT CHECK (intent IS NULL OR json_valid(intent)),
  channel_msg_id TEXT,
  sdk_uuid      TEXT,
  created_at    TEXT NOT NULL,
  completed_at  TEXT
);
CREATE INDEX messages_thread_created ON messages(thread_id, created_at, id);
CREATE INDEX messages_turn ON messages(turn_id);

CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text); END;
CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text); END;
CREATE TRIGGER messages_au AFTER UPDATE OF text ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
END;

CREATE TABLE sessions (
  thread_id            TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  session_id           TEXT NOT NULL,
  prompt_version       INTEGER NOT NULL,
  model                TEXT,
  claude_code_version  TEXT,
  created_at           TEXT NOT NULL,
  last_init_at         TEXT,
  last_result_at       TEXT,
  last_active_at       TEXT,
  turns                INTEGER NOT NULL DEFAULT 0,
  total_cost_usd       REAL NOT NULL DEFAULT 0
);

CREATE TABLE approvals (
  id             TEXT PRIMARY KEY,
  thread_id      TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  card_thread_id TEXT NOT NULL,
  message_id     TEXT REFERENCES messages(id) ON DELETE SET NULL,
  goal_id        TEXT REFERENCES goals(id) ON DELETE SET NULL,
  goal_run_id    TEXT,
  tool_use_id    TEXT,
  tool           TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('money','send','action','delete','browser_input','action_remote','bash','network_bash','first_run','local_write','self_edit','computer')),
  site           TEXT,
  title          TEXT NOT NULL,
  summary        TEXT NOT NULL,
  details        TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details)),
  owner_asked    TEXT,
  maeve_says     TEXT,
  draft          TEXT CHECK (draft IS NULL OR json_valid(draft)),
  attachments    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attachments)),
  offer          TEXT NOT NULL DEFAULT '[{"scope":"once","label":"Just this once"}]' CHECK (json_valid(offer)),
  tainted        INTEGER NOT NULL DEFAULT 0,
  background     INTEGER NOT NULL DEFAULT 0,
  agent          TEXT CHECK (agent IS NULL OR json_valid(agent)),
  deferred_input TEXT CHECK (deferred_input IS NULL OR json_valid(deferred_input)),
  grant_key      TEXT,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','allowed','denied','expired','cancelled')),
  decision       TEXT CHECK (decision IS NULL OR json_valid(decision)),
  cancel_reason  TEXT CHECK (cancel_reason IS NULL OR cancel_reason IN ('stop','thread_deleted','server_restart')),
  undo_until     TEXT,
  undo_inverse   TEXT,
  created_at     TEXT NOT NULL,
  decided_at     TEXT,
  expires_at     TEXT
);
CREATE INDEX approvals_status ON approvals(status, created_at);
CREATE INDEX approvals_thread ON approvals(thread_id, created_at);
CREATE INDEX approvals_card_thread ON approvals(card_thread_id, status);
CREATE INDEX approvals_grant ON approvals(grant_key, status, decided_at);

CREATE TABLE inputs (
  id            TEXT PRIMARY KEY,
  thread_id     TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  message_id    TEXT REFERENCES messages(id) ON DELETE SET NULL,
  tool_use_id   TEXT,
  title         TEXT NOT NULL,
  body          TEXT,
  fields        TEXT NOT NULL CHECK (json_valid(fields)),
  store         TEXT NOT NULL DEFAULT 'keychain' CHECK (store IN ('keychain','none')),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','cancelled')),
  cancel_reason TEXT CHECK (cancel_reason IS NULL OR cancel_reason IN ('stop','thread_deleted','server_restart','owner')),
  created_at    TEXT NOT NULL,
  resolved_at   TEXT
);
CREATE INDEX inputs_status ON inputs(status, created_at);

CREATE TABLE rules (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,
  tool          TEXT NOT NULL,
  site          TEXT,
  pattern       TEXT,
  scope         TEXT NOT NULL CHECK (scope IN ('task','hour','always')),
  thread_id     TEXT,
  goal_id       TEXT,
  turn_id       TEXT,
  expires_at    TEXT,
  label         TEXT NOT NULL,
  approval_id   TEXT REFERENCES approvals(id) ON DELETE SET NULL,
  use_count     INTEGER NOT NULL DEFAULT 0,
  last_used_at  TEXT,
  created_at    TEXT NOT NULL,
  revoked_at    TEXT
);
CREATE INDEX rules_lookup ON rules(tool, site, pattern, revoked_at);

CREATE TABLE audit (
  id               TEXT PRIMARY KEY,
  tool_use_id      TEXT UNIQUE,
  thread_id        TEXT NOT NULL,
  thread_title     TEXT,
  thread_kind      TEXT,
  goal_id          TEXT,
  goal_title       TEXT,
  session_id       TEXT,
  agent_id         TEXT,
  goal_run_id      TEXT,
  ts               TEXT NOT NULL,
  tool             TEXT NOT NULL,
  kind             TEXT,
  site             TEXT,
  line             TEXT,
  input_summary    TEXT,
  decision         TEXT CHECK (decision IN ('allow','ask','deny','defer')),
  decision_source  TEXT,
  approval_id      TEXT,
  rule_id          TEXT,
  result_summary   TEXT,
  ok               INTEGER,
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
  trigger       TEXT NOT NULL CHECK (trigger IN ('schedule','manual','resume')),
  started_at    TEXT NOT NULL,
  finished_at   TEXT,
  duration_ms   INTEGER,
  progress      TEXT,
  surfaced      INTEGER NOT NULL DEFAULT 0,
  message       TEXT,
  output        TEXT CHECK (output IS NULL OR json_valid(output)),
  error         TEXT,
  session_id    TEXT,
  approval_id   TEXT REFERENCES approvals(id) ON DELETE SET NULL,
  num_turns     INTEGER,
  cost_usd      REAL
);
CREATE INDEX goal_runs_goal ON goal_runs(goal_id, started_at);

CREATE TABLE ideas (
  id                TEXT PRIMARY KEY,
  title             TEXT NOT NULL,
  title_norm        TEXT NOT NULL,
  why_now           TEXT NOT NULL,
  prompt            TEXT NOT NULL,
  category          TEXT NOT NULL CHECK (category IN ('getting_started','money','health','home','work','people','travel','admin','learning','fun')),
  urgency           TEXT NOT NULL CHECK (urgency IN ('now','soon','whenever')),
  related_goal_id   TEXT REFERENCES goals(id) ON DELETE SET NULL,
  proposes_goal     TEXT CHECK (proposes_goal IS NULL OR json_valid(proposes_goal)),
  status            TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','done','dismissed','expired')),
  dismiss_reason    TEXT CHECK (dismiss_reason IS NULL OR dismiss_reason IN ('not_useful','already_done','later')),
  resurface_at      TEXT,
  resurfaced        INTEGER NOT NULL DEFAULT 0,
  batch_id          TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  acted_at          TEXT,
  expires_at        TEXT NOT NULL
);
CREATE INDEX ideas_status ON ideas(status, created_at);
CREATE UNIQUE INDEX ideas_dedupe ON ideas(title_norm, status) WHERE status = 'new';

CREATE TABLE ideas_batches (
  id            TEXT PRIMARY KEY,
  status        TEXT NOT NULL CHECK (status IN ('running','completed','failed','skipped')),
  trigger       TEXT NOT NULL CHECK (trigger IN ('manual','schedule','onboarding','import')),
  count         INTEGER NOT NULL DEFAULT 0,
  skipped_duplicates INTEGER NOT NULL DEFAULT 0,
  error         TEXT CHECK (error IS NULL OR json_valid(error)),
  started_at    TEXT NOT NULL,
  finished_at   TEXT
);

CREATE TABLE artifacts (
  id               TEXT PRIMARY KEY,
  title            TEXT NOT NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('html','md','pdf','file')),
  entry            TEXT NOT NULL,
  entry_media_type TEXT NOT NULL,
  entry_bytes      INTEGER NOT NULL DEFAULT 0,
  description      TEXT,
  thumbnail        INTEGER NOT NULL DEFAULT 0,
  bytes            INTEGER NOT NULL DEFAULT 0,
  pinned           INTEGER NOT NULL DEFAULT 0,
  thread_id        TEXT,
  message_id       TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  deleted_at       TEXT
);
CREATE INDEX artifacts_created ON artifacts(deleted_at, pinned, created_at);

CREATE TABLE connectors (
  name            TEXT PRIMARY KEY,
  type            TEXT NOT NULL CHECK (type IN ('http','sse','stdio')),
  url             TEXT,
  headers         TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(headers)),
  command         TEXT,
  args            TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(args)),
  env             TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(env)),
  secret_names    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(secret_names)),
  enabled         INTEGER NOT NULL DEFAULT 1,
  owner_added     INTEGER NOT NULL DEFAULT 1,
  built_by_maeve  INTEGER NOT NULL DEFAULT 0,
  preset_id       TEXT,
  description     TEXT,
  last_error      TEXT,
  applied_version INTEGER NOT NULL DEFAULT 0,
  version         INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE secrets (
  name            TEXT PRIMARY KEY,
  source          TEXT NOT NULL CHECK (source IN ('owner','needs_input')),
  agent_may_use   INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  last_used_at    TEXT,
  last_used_by    TEXT
);

CREATE TABLE channels (
  channel           TEXT PRIMARY KEY CHECK (channel IN ('whatsapp')),
  status            TEXT NOT NULL DEFAULT 'unlinked' CHECK (status IN ('unlinked','qr','connecting','linked','error')),
  phone             TEXT,
  jid               TEXT,
  enabled           INTEGER NOT NULL DEFAULT 1,
  mode              TEXT NOT NULL DEFAULT 'self' CHECK (mode IN ('self','contact')),
  allowed_numbers   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(allowed_numbers)),
  notify            INTEGER NOT NULL DEFAULT 1,
  reply_in_whatsapp INTEGER NOT NULL DEFAULT 1,
  linked_at         TEXT,
  last_error        TEXT,
  last_sent_approval_id TEXT,
  updated_at        TEXT NOT NULL
);

CREATE TABLE devices (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  platform      TEXT NOT NULL CHECK (platform IN ('mac','ios')),
  token_hash    TEXT NOT NULL UNIQUE,
  created_at    TEXT NOT NULL,
  last_seen_at  TEXT,
  last_ip       TEXT,
  revoked_at    TEXT
);

CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL CHECK (json_valid(value)),
  updated_at  TEXT NOT NULL
);
`;

/** DATA §1 pragmas + migration to version 1 (schema + §2.1 seeds in one transaction). */
export function openDb(path: string): Database {
  const db = new Database(path, { create: true });
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

export function migrate(db: Database): void {
  const has = db.query<{ n: number }, []>("SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()!.n > 0;
  const applied = has ? db.query<{ v: number }, []>('SELECT MAX(version) v FROM schema_migrations').get()?.v ?? 0 : 0;
  if (applied >= SCHEMA_VERSION) return;
  if (applied < 1) db.transaction(() => {
    db.exec(SCHEMA_V1);
    const now = nowIso();
    db.query("INSERT INTO threads (id, title, kind, title_auto, created_at, updated_at) VALUES ('main', 'Maeve', 'main', 0, ?, ?)").run(now, now);
    db.query("INSERT INTO channels (channel, updated_at) VALUES ('whatsapp', ?)").run(now);
    const ins = db.query('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
    for (const [k, v] of Object.entries(SETTINGS_DEFAULTS())) ins.run(k, JSON.stringify(v), now);
    db.query('INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?)').run(now);
  })();
  if (applied < 2) migrateV2(db);
  if (applied < 3) migrateV3(db);
  if (applied < 4) migrateV4(db);
  if (applied < 5) migrateV5(db);
  if (applied < 6) migrateV6(db);
  if (applied < 7) migrateV7(db);
  if (applied < 8) migrateV8(db);
}

/** v8 (Live Activity): the iPhone's ActivityKit push token on its device row (`POST /api/devices/live-token`); cleared when the activity ends. */
export function migrateV8(db: Database): void {
  db.transaction(() => {
    if (!db.query<{ name: string }, []>('PRAGMA table_info(devices)').all().some((c) => c.name === 'live_token')) {
      db.exec(`ALTER TABLE devices ADD COLUMN live_token TEXT;
               ALTER TABLE devices ADD COLUMN live_env TEXT;
               ALTER TABLE devices ADD COLUMN live_focus_only INTEGER NOT NULL DEFAULT 0;`);
    }
    db.query('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (8, ?)').run(nowIso());
  })();
}

/** v7 (SPEC §4.25 beats and nudges): one row per thing that fires once — a beat per local day, a meeting, a break stretch, a due open loop. */
export function migrateV7(db: Database): void {
  db.transaction(() => {
    db.exec('CREATE TABLE IF NOT EXISTS awareness_marks (key TEXT PRIMARY KEY, at TEXT NOT NULL)');
    db.query('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (7, ?)').run(nowIso());
  })();
}

/** v6 (PROTOCOL §3.22 awareness + §3.23 usage): additive only. Spans hold app, bundle id, window title and URL without its query; never pixels. */
export function migrateV6(db: Database): void {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS awareness_spans (
      id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, ended_at TEXT NOT NULL, app TEXT NOT NULL, bundle_id TEXT NOT NULL,
      title TEXT, url TEXT, host TEXT, closed INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS awareness_spans_time ON awareness_spans(ended_at);
    CREATE TABLE IF NOT EXISTS focus_sessions (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, started_at TEXT NOT NULL, ends_at TEXT NOT NULL, ended_at TEXT, drift_minutes INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS intentions (date TEXT PRIMARY KEY, items TEXT NOT NULL CHECK (json_valid(items)), updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS nudges (id TEXT PRIMARY KEY, kind TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL, useful INTEGER);
    CREATE INDEX IF NOT EXISTS nudges_kind ON nudges(kind, created_at);
    CREATE TABLE IF NOT EXISTS open_loops (id TEXT PRIMARY KEY, text TEXT NOT NULL, due_at TEXT, created_at TEXT NOT NULL, resolved_at TEXT);
    CREATE TABLE IF NOT EXISTS usage_runs (id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, cost_usd REAL NOT NULL);
    CREATE INDEX IF NOT EXISTS usage_runs_at ON usage_runs(at);`);
    db.query('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (6, ?)').run(nowIso());
  })();
}

/** v5 (SPEC §4.15b vault): metadata of saved logins and cards. Every secret (username, password, TOTP, notes, card number, CVC) is in the Keychain. */
export function migrateV5(db: Database): void {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS vault_logins (
      id TEXT PRIMARY KEY, label TEXT NOT NULL, domains TEXT NOT NULL CHECK (json_valid(domains)), username_hint TEXT NOT NULL DEFAULT '',
      has_totp INTEGER NOT NULL DEFAULT 0, agent_may_use INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL DEFAULT 'owner', dup_key TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_used_at TEXT);
    CREATE TABLE IF NOT EXISTS vault_cards (
      id TEXT PRIMARY KEY, label TEXT NOT NULL, cardholder TEXT NOT NULL DEFAULT '', brand TEXT NOT NULL, last4 TEXT NOT NULL, exp TEXT NOT NULL,
      billing TEXT CHECK (billing IS NULL OR json_valid(billing)), agent_may_use INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_used_at TEXT);`);
    db.query('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (5, ?)').run(nowIso());
  })();
}

/** v4 (SPEC §4.13 APNs): the iPhone's push token on its device row (`POST /api/devices/push-token`); cleared when APNs rejects it. */
export function migrateV4(db: Database): void {
  db.transaction(() => {
    const cols = db.query<{ name: string }, []>('PRAGMA table_info(devices)').all().map((c) => c.name);
    if (!cols.includes('push_token')) {
      db.exec(`ALTER TABLE devices ADD COLUMN push_token TEXT;
               ALTER TABLE devices ADD COLUMN push_env TEXT CHECK (push_env IS NULL OR push_env IN ('development','production'));
               ALTER TABLE devices ADD COLUMN push_updated_at TEXT;`);
    }
    db.query('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (4, ?)').run(nowIso());
  })();
}

/**
 * v2 (SPEC §4.23): `approvals.kind` also accepts 'computer'. SQLite cannot alter a CHECK, so the table is rebuilt from its own DDL
 * (SQLite's documented 12-step procedure: foreign keys off for the swap, so rules/audit `approval_id` references survive).
 */
export function migrateV2(db: Database): void {
  const ddl = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'approvals'").get()?.sql ?? '';
  const record = () => db.query('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (2, ?)').run(nowIso());
  if (ddl.includes("'computer'")) { record(); return; }
  const indexes = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'approvals' AND sql IS NOT NULL").all();
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(ddl.replace(/^CREATE TABLE "?approvals"?/, 'CREATE TABLE approvals_v2').replace("'self_edit')", "'self_edit','computer')"));
      db.exec('INSERT INTO approvals_v2 SELECT * FROM approvals; DROP TABLE approvals; ALTER TABLE approvals_v2 RENAME TO approvals;');
      for (const i of indexes) db.exec(i.sql);
      record();
    })();
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/**
 * v3 (SPEC §4.10 event triggers, §4.20 inbound records): `goal_runs.trigger` also accepts 'message' (table rebuilt like v2), goals gain
 * `trigger` + the per-day autonomous reply counter, channels gain `watched_chats`, and `wa_inbound` keeps a lightweight record per inbound message.
 */
export function migrateV3(db: Database): void {
  const ddl = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'goal_runs'").get()?.sql ?? '';
  const cols = (t: string) => db.query<{ name: string }, []>(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const indexes = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'goal_runs' AND sql IS NOT NULL").all();
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.transaction(() => {
      if (!ddl.includes("'message'")) {
        db.exec(ddl.replace(/^CREATE TABLE "?goal_runs"?/, 'CREATE TABLE goal_runs_v3').replace("'resume')", "'resume','message')"));
        db.exec('INSERT INTO goal_runs_v3 SELECT * FROM goal_runs; DROP TABLE goal_runs; ALTER TABLE goal_runs_v3 RENAME TO goal_runs;');
        for (const i of indexes) db.exec(i.sql);
      }
      if (!cols('goals').includes('trigger')) {
        db.exec(`ALTER TABLE goals ADD COLUMN trigger TEXT CHECK (trigger IS NULL OR json_valid(trigger));
                 ALTER TABLE goals ADD COLUMN replies_date TEXT;
                 ALTER TABLE goals ADD COLUMN replies_count INTEGER NOT NULL DEFAULT 0;`);
      }
      if (!cols('channels').includes('watched_chats')) db.exec("ALTER TABLE channels ADD COLUMN watched_chats TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(watched_chats))");
      db.exec(`CREATE TABLE IF NOT EXISTS wa_inbound (
        id          TEXT PRIMARY KEY,
        chat_jid    TEXT NOT NULL,
        sender      TEXT NOT NULL,
        name        TEXT,
        phone       TEXT,
        text        TEXT NOT NULL DEFAULT '',
        media_type  TEXT,
        is_from_me  INTEGER NOT NULL DEFAULT 0,
        ts          TEXT NOT NULL,
        received_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS wa_inbound_chat ON wa_inbound(chat_jid, ts);`);
      db.query('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (3, ?)').run(nowIso());
    })();
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

// ───────────────────────────── generic helpers ─────────────────────────────
const J = <T>(s: string | null | undefined, fallback: T): T => (s == null ? fallback : (JSON.parse(s) as T));
const B = (n: number | null | undefined): boolean => n === 1;
const toSql = (v: unknown): string | number | null =>
  v === undefined || v === null ? null : typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'object' ? JSON.stringify(v) : (v as string | number);

function setClause(patch: Record<string, unknown>): { sql: string; params: (string | number | null)[] } {
  const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
  return { sql: keys.map((k) => `${k} = ?`).join(', '), params: keys.map((k) => toSql(patch[k])) };
}

/** Opaque list cursor `<created_at>|<id>` (PROTOCOL §1). */
export const cursorOf = (row: { created_at: string; id: string }): string => `${row.created_at}|${row.id}`;
export function parseCursor(c: string): { at: string; id: string } | null {
  const i = c.indexOf('|');
  return i > 0 ? { at: c.slice(0, i), id: c.slice(i + 1) } : null;
}

export interface Page<T> { items: T[]; has_more: boolean; next_before: string | null }

/**
 * Generic cursor paging over `table` (PROTOCOL §1): newest first with `before`; `after` returns oldest-first for catch-up.
 * `where` fragments use `?` placeholders bound from `params`; the cursor condition is appended by this helper.
 */
export function pageRows<T extends { created_at: string; id: string }>(
  db: Database,
  opts: { table: string; where?: string[]; params?: SQLQueryBindings[]; limit: number; before?: string | null; after?: string | null; col?: string },
): Page<T> {
  const col = opts.col ?? 'created_at';
  const where = [...(opts.where ?? [])];
  const params: SQLQueryBindings[] = [...(opts.params ?? [])];
  const after = opts.after ? parseCursor(opts.after) : null;
  const before = !after && opts.before ? parseCursor(opts.before) : null;
  if (after) {
    where.push(`(${col} > ? OR (${col} = ? AND id > ?))`);
    params.push(after.at, after.at, after.id);
  } else if (before) {
    where.push(`(${col} < ? OR (${col} = ? AND id < ?))`);
    params.push(before.at, before.at, before.id);
  }
  const order = after ? `${col} ASC, id ASC` : `${col} DESC, id DESC`;
  const sql = `SELECT * FROM ${opts.table}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order} LIMIT ?`;
  const rows = db.query<T, SQLQueryBindings[]>(sql).all(...params, opts.limit + 1);
  const has_more = rows.length > opts.limit;
  const items = has_more ? rows.slice(0, opts.limit) : rows;
  const oldest = after ? items[0] : items[items.length - 1];
  return { items, has_more, next_before: oldest ? `${(oldest as unknown as Record<string, string>)[col]}|${oldest.id}` : null };
}

// ───────────────────────────── settings (DATA §2.2: rows folded into one object) ─────────────────────────────
export function getSettings(db: Database): Settings {
  const out: Record<string, unknown> = { ...SETTINGS_DEFAULTS() };
  let updated = '1970-01-01T00:00:00.000Z';
  for (const r of db.query<{ key: string; value: string; updated_at: string }, []>('SELECT key, value, updated_at FROM settings').all()) {
    if (r.key in out) out[r.key] = r.key === 'awareness' ? { ...(out.awareness as object), ...JSON.parse(r.value) } : JSON.parse(r.value); // keys added later take their default
    if (r.updated_at > updated) updated = r.updated_at;
  }
  out.updated_at = updated;
  return SettingsSchema.parse(out);
}

/** Upserts the given keys (validated by the caller with `SettingsPatch`); `updated_at` is ignored. */
export function patchSettings(db: Database, patch: Partial<Omit<Settings, 'awareness'>> & { awareness?: Partial<Settings['awareness']> }): Settings {
  const now = nowIso();
  const { updated_at: _ignored, ...rest } = patch;
  if (rest.awareness) rest.awareness = { ...getSettings(db).awareness, ...rest.awareness }; // a partial `awareness` patch merges key by key
  const stmt = db.query('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at');
  db.transaction(() => {
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) stmt.run(k, JSON.stringify(v), now);
  })();
  return getSettings(db);
}

// ───────────────────────────── threads ─────────────────────────────
export interface ThreadRow {
  id: string; title: string; kind: Thread['kind']; goal_id: string | null; state: Thread['state']; tainted: number; pinned: number;
  archived: number; hidden: number; title_auto: number; created_at: string; updated_at: string; last_message_at: string | null;
  last_message_preview: string | null; last_viewed_at: string | null;
}
const count = (db: Database, sql: string, ...params: SQLQueryBindings[]): number => db.query<{ c: number }, SQLQueryBindings[]>(sql).get(...params)?.c ?? 0;

export const getThread = (db: Database, id: string): ThreadRow | null => db.query<ThreadRow, [string]>('SELECT * FROM threads WHERE id = ?').get(id) ?? null;

export function listThreads(db: Database, opts: { archived?: '0' | '1' | 'all'; includeHidden?: boolean } = {}): ThreadRow[] {
  const where: string[] = [];
  if (!opts.includeHidden) where.push('hidden = 0');
  if ((opts.archived ?? '0') !== 'all') where.push(`archived = ${opts.archived === '1' ? 1 : 0}`);
  return db
    .query<ThreadRow, []>(`SELECT * FROM threads${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY (id = 'main') DESC, pinned DESC, last_message_at DESC, created_at DESC`)
    .all();
}

export function insertThread(db: Database, t: { id?: string; title: string; kind: Thread['kind']; goal_id?: string | null; hidden?: boolean; title_auto?: boolean }): ThreadRow {
  const id = t.id ?? uuid();
  const now = nowIso();
  db.query('INSERT INTO threads (id, title, kind, goal_id, hidden, title_auto, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, t.title, t.kind, t.goal_id ?? null, t.hidden ? 1 : 0, t.title_auto === false ? 0 : 1, now, now);
  return getThread(db, id)!;
}

export function updateThread(
  db: Database,
  id: string,
  patch: Partial<Pick<ThreadRow, 'title' | 'state' | 'tainted' | 'pinned' | 'archived' | 'title_auto' | 'last_viewed_at' | 'goal_id'>>,
): ThreadRow | null {
  const { sql, params } = setClause({ ...patch, updated_at: nowIso() });
  db.query(`UPDATE threads SET ${sql} WHERE id = ?`).run(...params, id);
  return getThread(db, id);
}

/** DATA §2.2: `pending_*` from approvals/inputs, `unread` since `last_viewed_at`; `main`'s title is `settings.agent_name`. */
export function threadToWire(db: Database, t: ThreadRow, agentName: string): Thread {
  return {
    id: t.id,
    title: t.id === 'main' ? agentName : t.title,
    kind: t.kind,
    goal_id: t.goal_id,
    state: t.state,
    tainted: B(t.tainted),
    pinned: B(t.pinned),
    archived: B(t.archived),
    hidden: B(t.hidden),
    created_at: t.created_at,
    updated_at: t.updated_at,
    last_message_at: t.last_message_at,
    last_message_preview: t.last_message_preview,
    pending_approvals: count(db, "SELECT COUNT(*) c FROM approvals WHERE card_thread_id = ? AND status = 'pending'", t.id),
    pending_inputs: count(db, "SELECT COUNT(*) c FROM inputs WHERE thread_id = ? AND status = 'pending'", t.id),
    unread: count(db, "SELECT COUNT(*) c FROM messages WHERE thread_id = ? AND role <> 'owner' AND created_at > COALESCE(?, '')", t.id, t.last_viewed_at),
  };
}

export const countPending = (db: Database): { approvals: number; inputs: number } => ({
  approvals: count(db, "SELECT COUNT(*) c FROM approvals WHERE status = 'pending'"),
  inputs: count(db, "SELECT COUNT(*) c FROM inputs WHERE status = 'pending'"),
});

// ───────────────────────────── messages ─────────────────────────────
export interface MessageRow {
  id: string; thread_id: string; role: Message['role']; via: Message['via']; text: string; cards: string; attachments: string;
  reply_to: string | null; reaction: 'up' | 'down' | null; sources: string; status: Message['status']; error: string | null; turn_id: string | null;
  client_id: string | null; intent: string | null; channel_msg_id: string | null; sdk_uuid: string | null; created_at: string; completed_at: string | null;
}

/** PROTOCOL §3.2 preview rule: card title prefixed by its glyph token, else the first 80 chars of text. */
export const PREVIEW_GLYPH: Record<string, string> = {
  approval: '⚑ ', checkout: '⚑ ', artifact: '▣ ', goal_update: '◎ ', options: '? ', status: '• ', notification: '! ', needs_input: '⚿ ',
};
export function previewOf(m: { text: string; cards: Card[] }): string {
  const c = m.cards[0];
  if (c) {
    const glyph = PREVIEW_GLYPH[c.type] ?? '';
    switch (c.type) {
      case 'approval': case 'checkout': return glyph + c.approval.title;
      case 'artifact': return glyph + c.artifact.title;
      case 'goal_update': case 'status': case 'notification': case 'idea_reply': return glyph + c.title;
      case 'options': return glyph + c.prompt;
      case 'needs_input': return glyph + c.input.title;
      case 'products': return c.title ?? 'Options';
      case 'browser_task': return c.title ?? `Browsing ${c.host ?? ''}`.trim();
    }
  }
  return m.text.replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function insertMessage(
  db: Database,
  m: Partial<Omit<MessageRow, 'cards' | 'attachments' | 'reply_to' | 'sources' | 'error' | 'intent'>> & {
    thread_id: string; role: Message['role']; cards?: Card[]; attachments?: Message['attachments']; reply_to?: Message['reply_to'];
    sources?: Message['sources']; error?: Message['error']; intent?: Message['intent'];
  },
): MessageRow {
  const id = m.id ?? uuid();
  const now = m.created_at ?? nowIso();
  const cards = m.cards ?? [];
  const text = m.text ?? '';
  db.transaction(() => {
    db.query(
      `INSERT INTO messages (id, thread_id, role, via, text, cards, attachments, reply_to, reaction, sources, status, error, turn_id, client_id, intent, channel_msg_id, sdk_uuid, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, m.thread_id, m.role, m.via ?? 'app', text, JSON.stringify(cards), JSON.stringify(m.attachments ?? []), toSql(m.reply_to ?? null), m.reaction ?? null,
      JSON.stringify(m.sources ?? []), m.status ?? 'complete', toSql(m.error ?? null), m.turn_id ?? null, m.client_id ?? null, toSql(m.intent ?? null),
      m.channel_msg_id ?? null, m.sdk_uuid ?? null, now, m.completed_at ?? (m.status === 'streaming' ? null : now),
    );
    db.query('UPDATE threads SET last_message_at = ?, last_message_preview = ?, updated_at = ? WHERE id = ?').run(now, previewOf({ text, cards }), now, m.thread_id);
  })();
  return getMessage(db, id)!;
}

/** A card message: `role: system` by default, `text: ""`, one card (SPEC §4.2). */
export const insertCardMessage = (db: Database, threadId: string, card: Card, role: Message['role'] = 'system', extra: { turn_id?: string | null } = {}): MessageRow =>
  insertMessage(db, { thread_id: threadId, role, text: '', cards: [card], turn_id: extra.turn_id ?? null });

export const getMessage = (db: Database, id: string): MessageRow | null => db.query<MessageRow, [string]>('SELECT * FROM messages WHERE id = ?').get(id) ?? null;

export function updateMessage(
  db: Database,
  id: string,
  patch: Partial<Pick<MessageRow, 'text' | 'status' | 'completed_at' | 'reaction' | 'turn_id' | 'via' | 'sdk_uuid'>> & { cards?: Card[]; attachments?: Message['attachments']; sources?: Message['sources']; error?: Message['error']; intent?: Message['intent'] },
): MessageRow | null {
  const { sql, params } = setClause(patch as Record<string, unknown>);
  if (sql) db.query(`UPDATE messages SET ${sql} WHERE id = ?`).run(...params, id);
  return getMessage(db, id);
}

/** Recomputes a thread's preview from its newest message (after a delete, PROTOCOL §3.3). */
export function recomputeThreadPreview(db: Database, threadId: string): void {
  const last = db.query<MessageRow, [string]>('SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(threadId);
  db.query('UPDATE threads SET last_message_at = ?, last_message_preview = ?, updated_at = ? WHERE id = ?')
    .run(last?.created_at ?? null, last ? previewOf({ text: last.text, cards: J<Card[]>(last.cards, []) }) : null, nowIso(), threadId);
}

/** DATA §2.2: `cards` is a snapshot; approval/needs_input/artifact cards are re-embedded from the live row on every read. */
export function messageToWire(db: Database, m: MessageRow): Message {
  const cards = J<Card[]>(m.cards, []).map((c): Card => {
    if (c.type === 'approval' || c.type === 'checkout') {
      const live = getApproval(db, c.approval.id);
      return live ? { type: c.type, approval: approvalToWire(db, live) } : c;
    }
    if (c.type === 'needs_input') {
      const live = getInput(db, c.input.id);
      return live ? { type: 'needs_input', input: inputToWire(live) } : c;
    }
    if (c.type === 'artifact') {
      const live = getArtifact(db, c.artifact.id);
      return live ? { type: 'artifact', artifact: artifactToWire(live) } : c;
    }
    return c;
  });
  return {
    id: m.id, thread_id: m.thread_id, role: m.role, via: m.via, text: m.text, cards,
    attachments: J(m.attachments, []), reply_to: J(m.reply_to, null), reaction: m.reaction, sources: J(m.sources, []),
    status: m.status, error: J(m.error, null), turn_id: m.turn_id, client_id: m.client_id, intent: J(m.intent, null),
    created_at: m.created_at, completed_at: m.completed_at,
  };
}

/** DATA §2.3 history page: cursor = `created_at|id`; `after` = oldest-first catch-up. */
export function pageMessages(db: Database, threadId: string, q: { before?: string | null; after?: string | null; limit?: number }): Page<Message> {
  const page = pageRows<MessageRow>(db, { table: 'messages', where: ['thread_id = ?'], params: [threadId], limit: q.limit ?? 50, before: q.before, after: q.after });
  return { ...page, items: page.items.map((r) => messageToWire(db, r)) };
}

// ───────────────────────────── rules (DATA §2.3 gate step 3) ─────────────────────────────
export interface RuleRow {
  id: string; kind: Rule['kind']; tool: string; site: string | null; pattern: string | null; scope: Rule['scope']; thread_id: string | null;
  goal_id: string | null; turn_id: string | null; expires_at: string | null; label: string; approval_id: string | null; use_count: number;
  last_used_at: string | null; created_at: string; revoked_at: string | null;
}
/** Every live rule (the gate filters by tool/site/pattern/scope in memory). */
export const activeRules = (db: Database, now = nowIso()): RuleRow[] =>
  db.query<RuleRow, [string]>("SELECT * FROM rules WHERE revoked_at IS NULL AND (scope = 'always' OR expires_at > ?) ORDER BY created_at").all(now);

/** The exact DATA §2.3 hot-path query (step 3). */
export const matchRules = (db: Database, q: { tool: string; site: string | null; pattern: string | null; turnId: string | null; now?: string }): RuleRow[] =>
  db.query<RuleRow, [string, string | null, string | null, string | null, string, string]>(
    `SELECT * FROM rules WHERE revoked_at IS NULL AND tool IN (?, 'mcp__browser__*') AND (site IS NULL OR site = ?)
       AND (pattern IS NULL OR pattern = ?)
       AND (scope = 'always' OR (scope = 'task' AND turn_id = ? AND expires_at > ?) OR (scope = 'hour' AND expires_at > ?))`,
  ).all(q.tool, q.site, q.pattern, q.turnId, q.now ?? nowIso(), q.now ?? nowIso());

export function insertRule(db: Database, r: Omit<RuleRow, 'id' | 'use_count' | 'last_used_at' | 'created_at' | 'revoked_at'> & { id?: string }): RuleRow {
  const id = r.id ?? uuid();
  db.query('INSERT INTO rules (id, kind, tool, site, pattern, scope, thread_id, goal_id, turn_id, expires_at, label, approval_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, r.kind, r.tool, r.site, r.pattern, r.scope, r.thread_id, r.goal_id, r.turn_id, r.expires_at, r.label, r.approval_id, nowIso());
  return getRule(db, id)!;
}
export const getRule = (db: Database, id: string): RuleRow | null => db.query<RuleRow, [string]>('SELECT * FROM rules WHERE id = ?').get(id) ?? null;
export const useRule = (db: Database, id: string): void => void db.query('UPDATE rules SET use_count = use_count + 1, last_used_at = ? WHERE id = ?').run(nowIso(), id);
export const revokeRule = (db: Database, id: string): boolean => db.query('UPDATE rules SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(nowIso(), id).changes > 0;
export const ruleToWire = (r: RuleRow): Rule => ({
  id: r.id, kind: r.kind, tool: r.tool, site: r.site, pattern: r.pattern, scope: r.scope, thread_id: r.thread_id, goal_id: r.goal_id,
  expires_at: r.expires_at, label: r.label, use_count: r.use_count, last_used_at: r.last_used_at, created_at: r.created_at, approval_id: r.approval_id,
});

// ───────────────────────────── approvals / inputs ─────────────────────────────
export interface ApprovalRow {
  id: string; thread_id: string; card_thread_id: string; message_id: string | null; goal_id: string | null; goal_run_id: string | null;
  tool_use_id: string | null; tool: string; kind: Approval['kind']; site: string | null; title: string; summary: string; details: string;
  owner_asked: string | null; maeve_says: string | null; draft: string | null; attachments: string; offer: string; tainted: number; background: number;
  agent: string | null; deferred_input: string | null; grant_key: string | null; status: Approval['status']; decision: string | null;
  cancel_reason: Approval['cancel_reason']; undo_until: string | null; undo_inverse: string | null; created_at: string; decided_at: string | null; expires_at: string | null;
}
export const getApproval = (db: Database, id: string): ApprovalRow | null => db.query<ApprovalRow, [string]>('SELECT * FROM approvals WHERE id = ?').get(id) ?? null;
export function approvalToWire(db: Database, a: ApprovalRow): Approval {
  const goalTitle = a.goal_id ? db.query<{ title: string }, [string]>('SELECT title FROM goals WHERE id = ?').get(a.goal_id)?.title ?? null : null;
  return {
    id: a.id, thread_id: a.thread_id, card_thread_id: a.card_thread_id, message_id: a.message_id, goal_id: a.goal_id, goal_title: goalTitle, goal_run_id: a.goal_run_id,
    tool_use_id: a.tool_use_id, tool: a.tool, kind: a.kind, site: a.site, title: a.title, summary: a.summary, details: J(a.details, {} as Approval['details']),
    owner_asked: a.owner_asked, maeve_says: a.maeve_says, draft: J(a.draft, null), attachments: J(a.attachments, []), offer: J(a.offer, []),
    tainted: B(a.tainted), background: B(a.background), agent: J(a.agent, null), status: a.status, decision: J(a.decision, null), cancel_reason: a.cancel_reason,
    undo_until: a.undo_until, created_at: a.created_at, decided_at: a.decided_at, expires_at: a.expires_at,
  };
}
/** DATA §2.3 step 2 restart fallback: a background grant decided within the last 15 minutes. */
export const findBackgroundGrant = (db: Database, key: string, sinceIso: string): string | null =>
  db.query<{ id: string }, [string, string]>("SELECT id FROM approvals WHERE grant_key = ? AND status = 'allowed' AND background = 1 AND decided_at > ? LIMIT 1").get(key, sinceIso)?.id ?? null;

export interface InputRow {
  id: string; thread_id: string; message_id: string | null; tool_use_id: string | null; title: string; body: string | null; fields: string; store: InputRequest['store'];
  status: InputRequest['status']; cancel_reason: InputRequest['cancel_reason']; created_at: string; resolved_at: string | null;
}
export const getInput = (db: Database, id: string): InputRow | null => db.query<InputRow, [string]>('SELECT * FROM inputs WHERE id = ?').get(id) ?? null;
export const inputToWire = (i: InputRow): InputRequest => ({
  id: i.id, thread_id: i.thread_id, message_id: i.message_id, title: i.title, body: i.body, fields: J(i.fields, []), store: i.store, status: i.status,
  created_at: i.created_at, resolved_at: i.resolved_at, cancel_reason: i.cancel_reason,
});

// ───────────────────────────── audit (DATA §2.3 upsert) ─────────────────────────────
export interface AuditDbRow {
  id: string; tool_use_id: string | null; thread_id: string; thread_title: string | null; thread_kind: string | null; goal_id: string | null; goal_title: string | null;
  session_id: string | null; agent_id: string | null; goal_run_id: string | null; ts: string; tool: string; kind: string | null; site: string | null; line: string | null;
  input_summary: string | null; decision: AuditRow['decision']; decision_source: string | null; approval_id: string | null; rule_id: string | null;
  result_summary: string | null; ok: number | null; duration_ms: number | null; tainted: number; injection_flag: number;
}
export const getAudit = (db: Database, id: string): AuditDbRow | null => db.query<AuditDbRow, [string]>('SELECT * FROM audit WHERE id = ?').get(id) ?? null;
export const getAuditByToolUse = (db: Database, toolUseId: string): AuditDbRow | null =>
  db.query<AuditDbRow, [string]>('SELECT * FROM audit WHERE tool_use_id = ?').get(toolUseId) ?? null;

/** PreToolUse insert / PostToolUse update in one redelivery-safe statement; `id` is stable per `tool_use_id` (`au-<uuid>`). */
export function upsertAudit(db: Database, row: Partial<AuditDbRow> & { tool: string; thread_id: string }): AuditDbRow {
  const existing = row.tool_use_id ? getAuditByToolUse(db, row.tool_use_id) : row.id ? getAudit(db, row.id) : null;
  const id = existing?.id ?? row.id ?? `au-${uuid()}`;
  db.query(
    `INSERT INTO audit (id, tool_use_id, thread_id, thread_title, thread_kind, goal_id, goal_title, session_id, agent_id, goal_run_id, ts, tool, kind, site, line, input_summary,
                        decision, decision_source, approval_id, rule_id, result_summary, ok, duration_ms, tainted, injection_flag)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(tool_use_id) DO UPDATE SET
       result_summary = COALESCE(excluded.result_summary, audit.result_summary), ok = COALESCE(excluded.ok, audit.ok),
       duration_ms = COALESCE(excluded.duration_ms, audit.duration_ms), decision_source = COALESCE(excluded.decision_source, audit.decision_source),
       decision = COALESCE(excluded.decision, audit.decision), approval_id = COALESCE(excluded.approval_id, audit.approval_id),
       rule_id = COALESCE(excluded.rule_id, audit.rule_id), line = COALESCE(excluded.line, audit.line), kind = COALESCE(excluded.kind, audit.kind),
       site = COALESCE(excluded.site, audit.site), input_summary = COALESCE(excluded.input_summary, audit.input_summary),
       injection_flag = MAX(excluded.injection_flag, audit.injection_flag), tainted = MAX(excluded.tainted, audit.tainted)`,
  ).run(
    id, row.tool_use_id ?? null, row.thread_id, row.thread_title ?? null, row.thread_kind ?? null, row.goal_id ?? null, row.goal_title ?? null, row.session_id ?? null,
    row.agent_id ?? null, row.goal_run_id ?? null, row.ts ?? nowIso(), row.tool, row.kind ?? null, row.site ?? null, row.line ?? null, row.input_summary ?? null,
    row.decision ?? null, row.decision_source ?? null, row.approval_id ?? null, row.rule_id ?? null, row.result_summary ?? null, row.ok ?? null, row.duration_ms ?? null,
    row.tainted ?? 0, row.injection_flag ?? 0,
  );
  return (row.tool_use_id ? getAuditByToolUse(db, row.tool_use_id) : getAudit(db, id))!;
}
export const auditToWire = (r: AuditDbRow): AuditRow => ({
  id: r.id, tool_use_id: r.tool_use_id, thread_id: r.thread_id, thread_title: r.thread_title, thread_kind: r.thread_kind as AuditRow['thread_kind'], goal_id: r.goal_id,
  goal_title: r.goal_title, session_id: r.session_id, agent_id: r.agent_id, goal_run_id: r.goal_run_id, ts: r.ts, tool: r.tool, kind: r.kind as AuditRow['kind'], site: r.site,
  line: r.line, input_summary: r.input_summary, decision: r.decision, decision_source: r.decision_source as AuditRow['decision_source'], approval_id: r.approval_id,
  rule_id: r.rule_id, result_summary: r.result_summary, ok: r.ok === null ? null : B(r.ok), duration_ms: r.duration_ms, tainted: B(r.tainted), injection_flag: B(r.injection_flag),
});

// ───────────────────────────── goals / runs (DATA §2.3 scheduler tick, proactive cap) ─────────────────────────────
export interface GoalRow {
  id: string; title: string; kind: Goal['kind']; status: Goal['status']; parent_id: string | null; position: number; steps: string; progress: string; schedule: string;
  next_run_at: string | null; last_run_at: string | null; thread_id: string | null; pending_approval_id: string | null; running_run_id: string | null; run_count: number;
  surfaced_count: number; surfaced_blocked_count: number; last_surfaced_at: string | null; last_surfaced_blocked_at: string | null; blocked_message: string | null;
  followup_message: string | null; idea_id: string | null; created_tainted: number; created_by: 'owner' | 'maeve'; created_at: string; updated_at: string;
  trigger: string | null; replies_date: string | null; replies_count: number;
}
/** The server's local calendar day (`YYYY-MM-DD`) — the key of the per-goal autonomous reply counter (SPEC §4.10). */
export const localDay = (d = new Date()): string => d.toLocaleDateString('en-CA');
export const getGoal = (db: Database, id: string): GoalRow | null => db.query<GoalRow, [string]>('SELECT * FROM goals WHERE id = ?').get(id) ?? null;
/** Scheduler tick (every 60 s). */
export const dueGoals = (db: Database, now = nowIso(), limit = 2): GoalRow[] =>
  db.query<GoalRow, [string, number]>("SELECT * FROM goals WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at LIMIT ?").all(now, limit);
export const goalToWire = (g: GoalRow): Goal => ({
  id: g.id, title: g.title, kind: g.kind, status: g.status, parent_id: g.parent_id, position: g.position, created_tainted: B(g.created_tainted),
  steps: J(g.steps, []), progress: g.progress, schedule: J(g.schedule, { type: 'manual' }), next_run_at: g.next_run_at, last_run_at: g.last_run_at,
  thread_id: g.thread_id, run_count: g.run_count, surfaced_blocked_count: g.surfaced_blocked_count, last_surfaced_blocked_at: g.last_surfaced_blocked_at,
  blocked_message: g.blocked_message, pending_approval_id: g.pending_approval_id, running_run_id: g.running_run_id, followup_message: g.followup_message,
  trigger: J(g.trigger, null), replies_today: g.replies_date === localDay() ? g.replies_count : 0,
  created_at: g.created_at, updated_at: g.updated_at,
});
export interface GoalRunRow {
  id: string; goal_id: string; status: GoalRun['status']; trigger: GoalRun['trigger']; started_at: string; finished_at: string | null; duration_ms: number | null;
  progress: string | null; surfaced: number; message: string | null; output: string | null; error: string | null; session_id: string | null; approval_id: string | null;
  num_turns: number | null; cost_usd: number | null;
}
export const goalRunToWire = (r: GoalRunRow): GoalRun => ({
  id: r.id, goal_id: r.goal_id, status: r.status, trigger: r.trigger, started_at: r.started_at, finished_at: r.finished_at, duration_ms: r.duration_ms,
  progress: r.progress, surfaced: B(r.surfaced), message: r.message, output: J(r.output, null), error: r.error, session_id: r.session_id, approval_id: r.approval_id,
  num_turns: r.num_turns, cost_usd: r.cost_usd,
});
/** SPEC §7 rule 1 cap check: proactive cards in `main` since local midnight. */
export const proactiveCountSince = (db: Database, sinceIso: string): number =>
  count(
    db,
    `SELECT COUNT(*) c FROM messages m
      WHERE m.thread_id = 'main' AND m.role = 'system' AND m.created_at > ?
        AND json_extract(m.cards, '$[0].type') IN ('goal_update', 'notification')
        AND COALESCE(json_extract(m.cards, '$[0].source'), 'goal') NOT IN ('approval','input','system','browser','followup','reflection','channel')`,
    sinceIso,
  );

// ───────────────────────────── ideas ─────────────────────────────
export interface IdeaRow {
  id: string; title: string; title_norm: string; why_now: string; prompt: string; category: Idea['category']; urgency: Idea['urgency']; related_goal_id: string | null;
  proposes_goal: string | null; status: Idea['status']; dismiss_reason: Idea['dismiss_reason']; resurface_at: string | null; resurfaced: number; batch_id: string;
  created_at: string; acted_at: string | null; expires_at: string;
}
export const normTitle = (t: string): string => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
/** SPEC §4.11: `INSERT OR IGNORE`; returns false when a `new` idea with the same normalised title exists (counted as a skipped duplicate). */
export function insertIdeaOrIgnore(db: Database, i: Omit<IdeaRow, 'id' | 'title_norm' | 'status' | 'dismiss_reason' | 'resurface_at' | 'resurfaced' | 'acted_at'> & { id?: string }): boolean {
  const r = db.query(
    'INSERT OR IGNORE INTO ideas (id, title, title_norm, why_now, prompt, category, urgency, related_goal_id, proposes_goal, batch_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(i.id ?? `i-${uuid()}`, i.title, normTitle(i.title), i.why_now, i.prompt, i.category, i.urgency, i.related_goal_id, i.proposes_goal, i.batch_id, i.created_at, i.expires_at);
  return r.changes > 0;
}
export const ideaToWire = (i: IdeaRow): Idea => ({
  id: i.id, title: i.title, why_now: i.why_now, prompt: i.prompt, category: i.category, urgency: i.urgency, related_goal_id: i.related_goal_id,
  proposes_goal: J(i.proposes_goal, null), status: i.status, batch_id: i.batch_id, created_at: i.created_at, acted_at: i.acted_at, expires_at: i.expires_at,
  dismiss_reason: i.dismiss_reason, resurfaced: B(i.resurfaced),
});
export interface IdeasBatchRow { id: string; status: IdeasBatch['status']; trigger: IdeasBatch['trigger']; count: number; skipped_duplicates: number; error: string | null; started_at: string; finished_at: string | null }
export const ideasBatchToWire = (b: IdeasBatchRow): IdeasBatch => ({ ...b, error: J(b.error, null) });

// ───────────────────────────── artifacts ─────────────────────────────
export interface ArtifactRow {
  id: string; title: string; kind: Artifact['kind']; entry: string; entry_media_type: string; entry_bytes: number; description: string | null; thumbnail: number;
  bytes: number; pinned: number; thread_id: string | null; message_id: string | null; created_at: string; updated_at: string; deleted_at: string | null;
}
export const getArtifact = (db: Database, id: string): ArtifactRow | null => db.query<ArtifactRow, [string]>('SELECT * FROM artifacts WHERE id = ?').get(id) ?? null;
/** DATA §2.2: `url`/`thumbnail` are derived. */
export const artifactToWire = (a: ArtifactRow): Artifact => ({
  id: a.id, title: a.title, kind: a.kind, entry: a.entry, entry_media_type: a.entry_media_type, entry_bytes: a.entry_bytes, url: `/artifacts/${a.id}/`,
  thumbnail: a.thumbnail ? `/artifacts/${a.id}/thumbnail.png` : null, description: a.description, bytes: a.bytes, pinned: B(a.pinned), thread_id: a.thread_id,
  message_id: a.message_id, created_at: a.created_at, updated_at: a.updated_at, deleted_at: a.deleted_at,
});

// ───────────────────────────── channels / devices ─────────────────────────────
export interface ChannelRow {
  channel: 'whatsapp'; status: Channel['status']; phone: string | null; jid: string | null; enabled: number; mode: Channel['mode']; allowed_numbers: string;
  notify: number; reply_in_whatsapp: number; linked_at: string | null; last_error: string | null; last_sent_approval_id: string | null; updated_at: string;
  watched_chats: string;
}
export const getChannel = (db: Database, channel = 'whatsapp'): ChannelRow | null => db.query<ChannelRow, [string]>('SELECT * FROM channels WHERE channel = ?').get(channel) ?? null;
/** `qr_png` is in-memory only (DATA §2.2). */
export const channelToWire = (c: ChannelRow, qrPng: string | null = null): Channel => ({
  channel: c.channel, status: c.status, phone: c.status === 'linked' ? c.phone : null, enabled: B(c.enabled), mode: c.mode, allowed_numbers: J(c.allowed_numbers, []),
  notify: B(c.notify), reply_in_whatsapp: B(c.reply_in_whatsapp), watched_chats: J(c.watched_chats, []), linked_at: c.linked_at, last_error: c.last_error, qr_png: c.status === 'qr' ? qrPng : null, updated_at: c.updated_at,
});
export interface DeviceRow { id: string; name: string; platform: Device['platform']; token_hash: string; created_at: string; last_seen_at: string | null; last_ip: string | null; revoked_at: string | null; push_token?: string | null; push_env?: string | null; push_updated_at?: string | null }
export const MAC_DEVICE = (current: boolean): Device => ({ id: 'mac', name: 'This Mac', platform: 'mac', created_at: null, last_seen_at: null, last_ip: null, current });
export const deviceToWire = (d: DeviceRow, current: boolean): Device => ({ id: d.id, name: d.name, platform: d.platform, created_at: d.created_at, last_seen_at: d.last_seen_at, last_ip: d.last_ip, current });

// ───────────────────────────── search (DATA §2.3) ─────────────────────────────
/** FTS5 match with each token quoted so user text never reaches the query parser as syntax. */
export const ftsQuery = (q: string): string => q.trim().split(/\s+/).filter(Boolean).map((t) => `"${t.replace(/"/g, '""')}"`).join(' ');
export const searchMessages = (db: Database, q: string, limit = 20): { message_id: string; thread_id: string; thread_title: string; snippet: string; created_at: string }[] =>
  ftsQuery(q)
    ? db.query<{ message_id: string; thread_id: string; thread_title: string; snippet: string; created_at: string }, [string, number]>(
        `SELECT m.id message_id, m.thread_id, t.title thread_title, snippet(messages_fts, 0, '**', '**', '…', 12) snippet, m.created_at
           FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid JOIN threads t ON t.id = m.thread_id
          WHERE messages_fts MATCH ? ORDER BY rank LIMIT ?`,
      ).all(ftsQuery(q), limit)
    : [];
