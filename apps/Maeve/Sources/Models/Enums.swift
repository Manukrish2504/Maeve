import Foundation

// PROTOCOL §8.1 enumerations — the single source of truth for wire names. Every enum falls back to `.unknown`.

nonisolated enum ThreadKind: String, WireEnum { case main, side, goal, ideas, reflection, followup, unknown }
nonisolated enum ThreadState: String, WireEnum { case idle, running, waiting, unknown }
nonisolated enum MessageRole: String, WireEnum { case owner, maeve, system, unknown }
nonisolated enum MessageVia: String, WireEnum {
    case app, whatsapp, whatsappContact = "whatsapp-contact", whatsappForward = "whatsapp-forward", idea, card, followup, undo, unknown
}
nonisolated enum MessageStatus: String, WireEnum { case streaming, complete, aborted, error, unknown }
nonisolated enum Reaction: String, WireEnum { case up, down, unknown }
nonisolated enum ProductsKind: String, WireEnum { case products, flights, hotels, places, unknown }
nonisolated enum LayoutKind: String, WireEnum { case grid, list, unknown }
nonisolated enum ApprovalKind: String, WireEnum {
    case money, send, action, delete, browserInput = "browser_input", actionRemote = "action_remote", bash,
         networkBash = "network_bash", firstRun = "first_run", localWrite = "local_write", selfEdit = "self_edit", computer, unknown
}
nonisolated enum ApprovalStatus: String, WireEnum { case pending, allowed, denied, expired, cancelled, unknown }
nonisolated enum CancelReason: String, WireEnum { case stop, threadDeleted = "thread_deleted", serverRestart = "server_restart", owner, unknown }
nonisolated enum DecisionKind: String, WireEnum { case allowOnce = "allow_once", allowScope = "allow_scope", deny, unknown }
/// Decision, offer and rule scopes share one vocabulary; `once` is a decision-only value.
nonisolated enum Scope: String, WireEnum { case once, task, hour, always, unknown }
nonisolated enum AuditDecision: String, WireEnum { case allow, ask, deny, `defer`, unknown }
nonisolated enum DecisionSource: String, WireEnum {
    case gateRead = "gate_read", gateAllow = "gate_allow", gateRule = "gate_rule", gateGrant = "gate_grant", ownerOnce = "owner_once",
         ownerScope = "owner_scope", ownerDeny = "owner_deny", hardDeny = "hard_deny", expired, cancelled, ruleDeny = "rule_deny", server, unknown
}
/// `audit.kind` = approval kinds plus `read`, `ui`, `channel` (§8.1 kind mapping).
nonisolated enum AuditKind: String, WireEnum {
    case read, ui, channel, money, send, action, delete, browserInput = "browser_input", actionRemote = "action_remote", bash,
         networkBash = "network_bash", firstRun = "first_run", localWrite = "local_write", selfEdit = "self_edit", computer, unknown
}
nonisolated enum InputStatus: String, WireEnum { case pending, done, cancelled, unknown }
nonisolated enum InputFieldKind: String, WireEnum { case secret, text, unknown }
nonisolated enum GoalStatus: String, WireEnum { case active, paused, needsYou = "needs_you", done, archived, unknown }
nonisolated enum GoalKind: String, WireEnum { case goal, followup, unknown }
nonisolated enum GoalRunStatus: String, WireEnum { case running, completed, failed, deferred, skipped, unknown }
nonisolated enum GoalRunTrigger: String, WireEnum { case schedule, manual, resume, message, unknown }
nonisolated enum IdeaStatus: String, WireEnum { case new, done, dismissed, expired, unknown }
nonisolated enum IdeaCategory: String, WireEnum {
    case gettingStarted = "getting_started", money, health, home, work, people, travel, admin, learning, fun, unknown
}
nonisolated enum IdeaUrgency: String, WireEnum { case now, soon, whenever, unknown }
nonisolated enum IdeasBatchStatus: String, WireEnum { case running, completed, failed, skipped, unknown }
nonisolated enum IdeasBatchTrigger: String, WireEnum { case manual, schedule, onboarding, `import`, unknown }
nonisolated enum DismissReason: String, WireEnum { case notUseful = "not_useful", alreadyDone = "already_done", later, unknown }
nonisolated enum ArtifactKind: String, WireEnum { case html, md, pdf, file, unknown }
nonisolated enum BrowserState: String, WireEnum { case idle, running, needsLogin = "needs_login", ownerDriving = "owner_driving", stopped, unknown }
/// Wire `mascot.state` is idle/thinking/working/needs_you; `celebrate` is the app-side one-shot state (SPEC §10).
nonisolated enum MascotState: String, WireEnum, CaseIterable { case idle, thinking, working, needsYou = "needs_you", celebrate, unknown }
nonisolated enum MascotReason: String, WireEnum {
    case idle, turnRunning = "turn_running", toolRunning = "tool_running", approvalPending = "approval_pending", inputPending = "input_pending",
         needsLogin = "needs_login", turnCompleted = "turn_completed", stopped, error, unknown
}
nonisolated enum Caution: String, WireEnum, CaseIterable { case relaxed, standard, cautious, autopilot, unknown }
nonisolated enum Proactivity: String, WireEnum, CaseIterable { case off, low, normal, high, unknown }
nonisolated enum Effort: String, WireEnum, CaseIterable { case low, medium, high, xhigh, max, unknown }
nonisolated enum Vibe: String, WireEnum, CaseIterable { case warm, dry, upbeat, formal, minimal, unknown }
nonisolated enum DevicePlatform: String, WireEnum { case mac, ios, unknown }
nonisolated enum ConnectorSource: String, WireEnum { case claudeai, sdk, http, sse, stdio, unknown }
nonisolated enum ConnectorType: String, WireEnum, CaseIterable { case http, sse, stdio, unknown }
nonisolated enum ConnectorStatus: String, WireEnum { case connected, pending, needsAuth = "needs_auth", failed, disabled, unknown }
nonisolated enum ConnectorMode: String, WireEnum, CaseIterable { case `default`, readOnly = "read_only", alwaysAsk = "always_ask", unknown }
nonisolated enum SiteMode: String, WireEnum, CaseIterable { case `default`, alwaysAsk = "always_ask", blocked, unknown }
nonisolated enum ToolClass: String, WireEnum {
    case read, ui, actionRemote = "action_remote", send, money, delete, browserInput = "browser_input", bash,
         localWrite = "local_write", selfEdit = "self_edit", ask, unknown
}
nonisolated enum ChannelStatus: String, WireEnum { case unlinked, qr, connecting, linked, error, unknown }
nonisolated enum ChannelMode: String, WireEnum, CaseIterable { case selfMode = "self", contact, unknown }
nonisolated enum NotificationSource: String, WireEnum { case approval, input, goal, idea, browser, reflection, followup, channel, system, reply, unknown }
nonisolated enum NotificationPriority: String, WireEnum { case normal, high, unknown }
nonisolated enum StatusLevel: String, WireEnum { case info, success, warning, error, unknown }
nonisolated enum CardActionId: String, WireEnum { case revert, pair, keep, unknown }
nonisolated enum ServerStatusKind: String, WireEnum { case rateLimit = "rate_limit", auth, shutdown, agentRestart = "agent_restart", sandbox, reset, info, unknown }
nonisolated enum ServerStatusLevel: String, WireEnum { case info, warning, error, unknown }
nonisolated enum RateLimitStatus: String, WireEnum { case allowed, rejected, unknown }
nonisolated enum ReplayMode: String, WireEnum { case partial, none, reset, unknown }
nonisolated enum TurnStatus: String, WireEnum { case completed, aborted, error, unknown }
nonisolated enum ActivityPhase: String, WireEnum { case start, end, unknown }
nonisolated enum MemoryUpdatedBy: String, WireEnum { case owner, maeve, reflection, server, `import`, unknown }
nonisolated enum SecretSource: String, WireEnum { case owner, needsInput = "needs_input", unknown }
nonisolated enum AttachmentKind: String, WireEnum { case image, file, unknown }
/// `user_message.intent.type` (§6.1). `do_idea`, `talk_about_goal`, `undo`, `followup` are set only by the server.
nonisolated enum IntentType: String, WireEnum {
    case addToCart = "add_to_cart", buy, book, visit, directions, viewMore = "view_more", viewCart = "view_cart", checkout, option, starter,
         doIdea = "do_idea", talkAboutGoal = "talk_about_goal", undo, followup, unknown
}
/// `GET /api/search?scope=` (§3.18).
nonisolated enum SearchScope: String, Sendable, CaseIterable { case all, messages, threads, artifacts, goals }
