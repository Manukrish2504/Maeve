import Foundation

// PROTOCOL §2–§3 objects. Field names mirror the wire (snake_case → camelCase via `Wire`).

nonisolated struct Page<T: Decodable & Sendable>: Decodable, Sendable {
    var items: [T]
    var hasMore: Bool?
    var nextBefore: String?
}

nonisolated struct Items<T: Decodable & Sendable>: Decodable, Sendable {
    var items: [T]
}

/// `{ "error": { "code", "message", "details"? } }` (§1 Errors) and the `error` field of messages/turns/batches.
nonisolated struct WireError: Codable, Hashable, Sendable {
    var code: String
    var message: String
    var details: ErrorDetails?
}

nonisolated struct ErrorDetails: Codable, Hashable, Sendable {
    var field: String?
    var code: String?
    var attemptsLeft: Int?
}

nonisolated struct ErrorBody: Decodable, Sendable {
    var error: WireError
}

// MARK: §2 Discovery, pairing, devices

nonisolated struct ServerHealth: Decodable, Hashable, Sendable {
    var ok: Bool
    var name: String
    var protocolVersion: Int
    var version: String
    var serverId: String
    var host: String?
    var pairingOpen: Bool
    var tlsSpkiSha256: String?

    private enum CodingKeys: String, CodingKey { case ok, name, protocolVersion = "protocol", version, serverId, host, pairingOpen, tlsSpkiSha256 }
}

nonisolated struct PairingCode: Decodable, Hashable, Sendable {
    var code: String
    var expiresAt: Date
    var ttlS: Int
}

nonisolated struct PairResponse: Decodable, Hashable, Sendable {
    var token: String
    var device: Device
    var server: PairedServer
}

nonisolated struct PairedServer: Decodable, Hashable, Sendable {
    var serverId: String
    var name: String
    var host: String?
    var port: Int
    var version: String
    var protocolVersion: Int
    var tlsSpkiSha256: String?
    /// The Mac's Tailscale addresses (SPEC §4.17 away from home); absent from older servers.
    var hosts: [String]?

    private enum CodingKeys: String, CodingKey { case serverId, name, host, port, version, protocolVersion = "protocol", tlsSpkiSha256, hosts }
}

nonisolated struct Device: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var platform: DevicePlatform
    var createdAt: Date?
    var lastSeenAt: Date?
    var lastIp: String?
    var current: Bool
}

// MARK: §3.1 Status

nonisolated struct ServerStatus: Decodable, Hashable, Sendable {
    var ok: Bool
    var version: String
    var protocolVersion: Int
    var serverId: String
    var startedAt: Date?
    var uptimeS: Int?
    var claudeCodeVersion: String?
    var model: String?
    var apiKeySource: String?
    var account: ServerAccount?
    var threads: ThreadCounts?
    var pendingApprovals: Int
    var pendingInputs: Int
    var mascot: MascotState?
    var browser: StatusBrowser?
    var scheduler: SchedulerStatus?
    var ideas: IdeasStatus?
    var channels: [String: ChannelStatus]?
    var rateLimit: RateLimit?
    var sandbox: SandboxStatus?
    var checks: ServerChecks?
    var push: PushStatus?
    /// The Mac's Tailscale addresses (SPEC §4.17 away from home); a paired iPhone stores them on every refresh.
    var remoteHosts: [String]?

    private enum CodingKeys: String, CodingKey {
        case ok, version, protocolVersion = "protocol", serverId, startedAt, uptimeS, claudeCodeVersion, model, apiKeySource, account, threads,
             pendingApprovals, pendingInputs, mascot, browser, scheduler, ideas, channels, rateLimit, sandbox, checks, push, remoteHosts
    }
}

/// `status.push` (SPEC §4.13): an APNs signing key is available (`source` keychain | file, `keyName` APNS_KEY_P8 / AuthKey_<KEYID>,
/// never contents) · how many paired iPhones registered a push token.
nonisolated struct PushStatus: Decodable, Hashable, Sendable {
    var key: Bool
    var source: String?
    var keyName: String?
    var devices: Int
}

nonisolated struct ServerAccount: Decodable, Hashable, Sendable { var email: String?; var subscriptionType: String? }
nonisolated struct ThreadCounts: Decodable, Hashable, Sendable { var running: Int; var waiting: Int }
nonisolated struct StatusBrowser: Decodable, Hashable, Sendable {
    var state: BrowserState
    var url: String?
    var host: String?
    var title: String?
    var ownerDriving: Bool?
    var drivingThreadId: String?
}
nonisolated struct SchedulerStatus: Decodable, Hashable, Sendable { var goalsActive: Int; var nextGoalRunAt: Date?; var runsInFlight: Int }
nonisolated struct IdeasStatus: Decodable, Hashable, Sendable { var running: Bool; var lastBatchAt: Date?; var lastBatchId: String? }
nonisolated struct RateLimit: Decodable, Hashable, Sendable {
    var status: RateLimitStatus
    var type: String?
    var resetsAt: Date?
    var utilization: Double?
}
nonisolated struct SandboxStatus: Decodable, Hashable, Sendable { var available: Bool }
nonisolated struct ServerChecks: Decodable, Hashable, Sendable {
    var claudeLogin: Bool?
    var workspace: Bool?
    var browserProfile: Bool?
    var bonjour: Bool?
    var playwright: Bool?
    var whatsappBridge: Bool?
    var sandbox: Bool?
}

// MARK: §3.2 Threads

nonisolated struct ChatThread: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var title: String
    var kind: ThreadKind
    var goalId: String?
    var state: ThreadState
    var tainted: Bool
    var pinned: Bool
    var archived: Bool
    var hidden: Bool
    var createdAt: Date
    var updatedAt: Date?
    var lastMessageAt: Date?
    var lastMessagePreview: String?
    var pendingApprovals: Int
    var pendingInputs: Int
    var unread: Int
}

// MARK: §3.3 Messages

nonisolated struct Message: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var threadId: String
    var role: MessageRole
    var via: MessageVia
    var text: String
    var cards: [Card]
    var attachments: [Attachment]
    var replyTo: ReplyTo?
    var reaction: Reaction?
    var sources: [Source]
    var status: MessageStatus
    var error: WireError?
    var turnId: String?
    var clientId: String?
    var intent: Intent?
    var createdAt: Date
    var completedAt: Date?

    /// The owner bubble shown immediately on send; replaced by the server's `message.created` carrying the same `client_id`.
    static func optimistic(clientId: String, threadId: String, text: String, intent: Intent? = nil, replyTo: ReplyTo? = nil) -> Message {
        Message(id: clientId, threadId: threadId, role: .owner, via: .app, text: text, cards: [], attachments: [], replyTo: replyTo, reaction: nil,
                sources: [], status: .complete, error: nil, turnId: nil, clientId: clientId, intent: intent, createdAt: .now, completedAt: .now)
    }
}

nonisolated struct Attachment: Decodable, Hashable, Sendable {
    var kind: AttachmentKind
    var url: String
    var name: String?
    var mediaType: String?
    var width: Int?
    var height: Int?
    var bytes: Int?
}

nonisolated struct ReplyTo: Codable, Hashable, Sendable {
    var id: String
    var preview: String
}

nonisolated struct Source: Decodable, Hashable, Sendable {
    var url: String
    var title: String?
    var host: String?
}

/// `user_message.intent` (§6.1); echoed back on the owner message.
nonisolated struct Intent: Codable, Hashable, Sendable {
    var type: IntentType
    var cardId: String?
    var productId: String?
    var choiceId: String?
    var variant: IntentVariant?

    init(type: IntentType, cardId: String? = nil, productId: String? = nil, choiceId: String? = nil, variant: IntentVariant? = nil) {
        self.type = type; self.cardId = cardId; self.productId = productId; self.choiceId = choiceId; self.variant = variant
    }
}

nonisolated struct IntentVariant: Codable, Hashable, Sendable {
    var name: String
    var option: String
}

// MARK: §3.4 Approvals

nonisolated struct Approval: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var threadId: String
    var cardThreadId: String?
    var messageId: String?
    var goalId: String?
    var goalTitle: String?
    var goalRunId: String?
    var toolUseId: String?
    var tool: String
    var kind: ApprovalKind
    var site: String?
    var title: String
    var summary: String?
    var details: ApprovalDetails
    var ownerAsked: String?
    var maeveSays: String?
    var draft: Draft?
    var attachments: [ApprovalAttachment]
    var offer: [ScopeOffer]
    var tainted: Bool
    var background: Bool
    var agent: AgentRef?
    var status: ApprovalStatus
    var decision: ApprovalDecision?
    var cancelReason: CancelReason?
    var undoUntil: Date?
    var createdAt: Date
    var decidedAt: Date?
    var expiresAt: Date?

    /// `checkout` card rule (§8.3): money with totals and a merchant.
    var isCheckout: Bool { kind == .money && details.total != nil && details.merchant != nil }
}

/// Editable draft on send-like approvals (§3.4). The same shape goes back in `approval_decision.draft` (without `editable`).
nonisolated struct Draft: Codable, Hashable, Sendable {
    var to: [String]?
    var cc: [String]?
    var bcc: [String]?
    var subject: String?
    var body: String?
    var editable: [String]?
}

nonisolated struct ApprovalAttachment: Decodable, Hashable, Sendable {
    var name: String
    var url: String?
    var mediaType: String?
    var bytes: Int?
}

nonisolated struct ScopeOffer: Decodable, Hashable, Sendable {
    var scope: Scope
    var label: String
}

nonisolated struct AgentRef: Decodable, Hashable, Sendable {
    var id: String
    var type: String?
}

nonisolated struct ApprovalDecision: Decodable, Hashable, Sendable {
    var kind: DecisionKind
    var scope: Scope?
    var note: String?
    var ruleId: String?
    var edited: Bool?
    var deviceId: String?
    var deviceName: String?
}

/// §8.4 — one flat shape for every kind; every field is optional because the server only sends the kind's own fields.
nonisolated struct ApprovalDetails: Decodable, Hashable, Sendable {
    // money (CheckoutDetails) / gate_click
    var source: String?
    var merchant: String?
    var merchantUrl: String?
    var items: [CheckoutItem]?
    var subtotal: String?
    var shipping: String?
    var tax: String?
    var total: String?
    var currency: String?
    var shippingTo: String?
    var paymentHint: String?
    var eta: String?
    var legalUrl: String?
    var url: String?
    var host: String?
    // browser_input
    var element: DetailElement?
    var action: String?
    var textPreview: String?
    var piiKind: String?
    // send (+ booking)
    var channel: String?
    var to: [String]?
    var cc: [String]?
    var bcc: [String]?
    var replyTo: String?
    var from: String?
    var subject: String?
    var bodyPreview: String?
    var attachments: [DetailAttachment]?
    var otherAddresses: [String]?
    var connector: String?
    var venue: String?
    var date: String?
    var time: String?
    var party: JSONValue?
    var charge: JSONValue?
    var policy: String?
    // action (`lines[]`) — `first_run` reuses the key for a line count
    var lines: LinesOrCount?
    // delete
    var target: String?
    var count: JSONValue?
    var reversible: Bool?
    var inverse: String?
    // action_remote
    var method: String?
    var argsDigest: String?
    // bash / network_bash
    var command: String?
    var cwd: String?
    var hosts: [String]?
    // first_run
    var path: String?
    var sha256: String?
    var diff: String?
    var files: [JSONValue]?
    // local_write / self_edit
    var op: String?
    var diffPreview: String?
}

nonisolated struct CheckoutItem: Decodable, Hashable, Sendable {
    var name: String
    var qty: Int?
    var price: String?
    var url: String?
    var image: String?
}

nonisolated struct DetailElement: Decodable, Hashable, Sendable {
    var role: String?
    var name: String?
    var href: String?
}

nonisolated struct DetailAttachment: Decodable, Hashable, Sendable {
    var name: String?
    var bytes: Int?
}

nonisolated struct DetailLine: Decodable, Hashable, Sendable {
    var label: String
    var value: String?
}

nonisolated enum LinesOrCount: Decodable, Hashable, Sendable {
    case lines([DetailLine])
    case count(Int)

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let count = try? container.decode(Int.self) { self = .count(count) } else { self = .lines(try container.decode([DetailLine].self)) }
    }
}

// MARK: §3.5 Rules

nonisolated struct Rule: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var kind: ApprovalKind
    var tool: String?
    var site: String?
    var pattern: String?
    var scope: Scope
    var threadId: String?
    var goalId: String?
    var expiresAt: Date?
    var label: String
    var useCount: Int
    var lastUsedAt: Date?
    var createdAt: Date
    var approvalId: String?
}

// MARK: §3.6 Audit

nonisolated struct AuditRow: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var toolUseId: String?
    var threadId: String?
    var threadTitle: String?
    var threadKind: ThreadKind?
    var goalId: String?
    var goalTitle: String?
    var sessionId: String?
    var agentId: String?
    var goalRunId: String?
    var ts: Date
    var tool: String
    var kind: AuditKind
    var site: String?
    var line: String?
    var inputSummary: String?
    var decision: AuditDecision
    var decisionSource: DecisionSource?
    var approvalId: String?
    var ruleId: String?
    var resultSummary: String?
    var ok: Bool?
    var durationMs: Int?
    var tainted: Bool
    var injectionFlag: Bool
}

// MARK: §3.7 Goals

nonisolated struct Goal: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var title: String
    var kind: GoalKind
    var status: GoalStatus
    var parentId: String?
    var position: Int
    var createdTainted: Bool
    var steps: [GoalStep]
    var progress: String?
    var schedule: Schedule
    var nextRunAt: Date?
    var lastRunAt: Date?
    var threadId: String?
    var runCount: Int
    var surfacedBlockedCount: Int
    var lastSurfacedBlockedAt: Date?
    var blockedMessage: String?
    var pendingApprovalId: String?
    var runningRunId: String?
    var followupMessage: String?
    /// SPEC §4.10 event trigger (nil on older servers and on scheduled-only goals).
    var trigger: GoalTrigger?
    var repliesToday: Int?
    var createdAt: Date
    var updatedAt: Date?
}

/// PROTOCOL §3.7 `GoalTrigger`: run the goal as soon as a message arrives in one of `chats`.
nonisolated struct GoalTrigger: Codable, Hashable, Sendable {
    var type = "whatsapp_message"
    var chats: [String]
    var contactsLabel: String
    var dailyReplyCap: Int?
}

nonisolated struct GoalStep: Codable, Hashable, Sendable {
    var title: String
    var done: Bool
    var note: String?

    init(title: String, done: Bool = false, note: String? = nil) { self.title = title; self.done = done; self.note = note }
}

/// SPEC §8.1 / PROTOCOL §8.2 schedule object, discriminated on `type`.
nonisolated enum Schedule: Codable, Hashable, Sendable {
    case interval(minutes: Int)
    case daily(at: String)
    case weekly(days: [Int], at: String)
    case cron(expr: String)
    case manual
    case unknown(type: String)

    private enum CodingKeys: String, CodingKey { case type, minutes, at, days, expr }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(String.self, forKey: .type) {
        case "interval": self = .interval(minutes: try container.decode(Int.self, forKey: .minutes))
        case "daily": self = .daily(at: try container.decode(String.self, forKey: .at))
        case "weekly": self = .weekly(days: try container.decode([Int].self, forKey: .days), at: try container.decode(String.self, forKey: .at))
        case "cron": self = .cron(expr: try container.decode(String.self, forKey: .expr))
        case "manual": self = .manual
        case let other: self = .unknown(type: other)
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(type, forKey: .type)
        switch self {
        case .interval(let minutes): try container.encode(minutes, forKey: .minutes)
        case .daily(let at): try container.encode(at, forKey: .at)
        case .weekly(let days, let at): try container.encode(days, forKey: .days); try container.encode(at, forKey: .at)
        case .cron(let expr): try container.encode(expr, forKey: .expr)
        case .manual, .unknown: break
        }
    }

    var type: String {
        switch self {
        case .interval: "interval"
        case .daily: "daily"
        case .weekly: "weekly"
        case .cron: "cron"
        case .manual: "manual"
        case .unknown(let type): type
        }
    }
}

nonisolated struct GoalRun: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var goalId: String
    var status: GoalRunStatus
    var trigger: GoalRunTrigger
    var startedAt: Date?
    var finishedAt: Date?
    var durationMs: Int?
    var progress: String?
    var surfaced: Bool?
    var message: String?
    var output: GoalRunOutput?
    var error: String?
    var sessionId: String?
    var approvalId: String?
    var numTurns: Int?
    var costUsd: Double?
}

nonisolated struct GoalRunOutput: Decodable, Hashable, Sendable {
    var progress: String?
    var surface: Bool?
    var message: String?
    var nextRunMinutes: Int?
    var steps: [GoalStep]?
    var status: String?
}

// MARK: §3.8 Ideas

nonisolated struct Idea: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var title: String
    var whyNow: String?
    var prompt: String
    var category: IdeaCategory
    var urgency: IdeaUrgency
    var relatedGoalId: String?
    var proposesGoal: ProposedGoal?
    var status: IdeaStatus
    var batchId: String?
    var createdAt: Date
    var actedAt: Date?
    var expiresAt: Date?
    var dismissReason: DismissReason?
    var resurfaced: Bool
}

nonisolated struct ProposedGoal: Decodable, Hashable, Sendable {
    var title: String
    var steps: [String]
    var schedule: Schedule
}

nonisolated struct IdeasBatch: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var status: IdeasBatchStatus
    var trigger: IdeasBatchTrigger
    var count: Int?
    var skippedDuplicates: Int?
    var error: WireError?
    var startedAt: Date?
    var finishedAt: Date?
}

// MARK: §3.9 Artifacts

nonisolated struct Artifact: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var title: String
    var kind: ArtifactKind
    var entry: String?
    var entryMediaType: String?
    var entryBytes: Int?
    var url: String
    var thumbnail: String?
    var description: String?
    var bytes: Int?
    var pinned: Bool
    var threadId: String?
    var messageId: String?
    var createdAt: Date
    var updatedAt: Date?
    var deletedAt: Date?
}

nonisolated struct ArtifactVersion: Decodable, Hashable, Sendable {
    var ts: Date
    var bytes: Int?
}

/// `POST /api/artifacts/:id/ticket` — a 60 s single-use URL for web views and "Open in browser" (§4).
nonisolated struct ArtifactTicket: Decodable, Hashable, Sendable {
    var url: String
    var expiresAt: Date?
}

// MARK: §3.10 Memory

nonisolated struct MemoryFile: Decodable, Hashable, Sendable, Identifiable {
    var id: String { name }
    var name: String
    var path: String
    var bytes: Int?
    var lines: Int?
    var updatedAt: Date?
    var updatedBy: MemoryUpdatedBy?
}

nonisolated struct MemoryDocument: Decodable, Hashable, Sendable {
    var name: String
    var path: String
    var content: String
    var bytes: Int?
    var updatedAt: Date?
    var updatedBy: MemoryUpdatedBy?
    var readonlyRanges: [ReadonlyRange]?
}

nonisolated struct ReadonlyRange: Decodable, Hashable, Sendable {
    var startLine: Int
    var endLine: Int
    var label: String?
}

nonisolated struct MemoryVersion: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var ts: Date?
    var bytes: Int?
}

// MARK: §3.11 Settings

/// All keys always present (§3.11). Encodes every key — including explicit `null`s — so a modified full copy can be PATCHed.
nonisolated struct MaeveSettings: Codable, Hashable, Sendable {
    var agentName: String
    var vibe: Vibe?
    var avatar: String
    var caution: Caution
    var proactivity: Proactivity
    var effort: Effort?
    /// `null` = SDK default (Fable 5.1); ids from `GET /api/models`.
    var model: String?
    /// Goal, ideas and reflection runs; `null` = same as `model`.
    var backgroundModel: String?
    var quietHours: QuietHours?
    var ideasTime: String
    var reflectionTime: String
    var connectorsDisabled: [String]
    var connectorModes: [String: ConnectorMode]
    var siteModes: [String: SiteMode]
    var browserBlockedOrigins: [String]
    var readAloud: Bool
    var readAloudVoice: ReadAloudVoice
    var notifications: Bool
    var timezone: String
    var onboardingDone: Bool
    /// SPEC §4.23 "Control this Mac"; optional so an older server (no key) still decodes, and is never echoed back as null.
    var computerControl: Bool?
    /// SPEC §4.7b where Maeve browses: "maeve" (her own Chrome for Testing) or "safari" (a window of the owner's Safari); nil from an older server.
    var webBrowser: String?
    /// SPEC §6.3 autopilot per-purchase limit (owner's currency); `nil` = no limit (or an older server). Set it with `SettingsPatch.autopilotSpendLimit`.
    var autopilotSpendLimit: Double?
    /// What Maeve notices on the Mac (Models/Awareness.swift); `nil` from a server without it.
    var awareness: AwarenessSettings?
    var updatedAt: Date?

    private enum CodingKeys: String, CodingKey {
        case agentName, vibe, avatar, caution, proactivity, effort, model, backgroundModel, quietHours, ideasTime, reflectionTime, connectorsDisabled, connectorModes,
             siteModes, browserBlockedOrigins, readAloud, readAloudVoice, notifications, timezone, onboardingDone, computerControl, webBrowser, autopilotSpendLimit, awareness, updatedAt
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(agentName, forKey: .agentName)
        try c.encode(vibe, forKey: .vibe)
        try c.encode(avatar, forKey: .avatar)
        try c.encode(caution, forKey: .caution)
        try c.encode(proactivity, forKey: .proactivity)
        try c.encode(effort, forKey: .effort)
        try c.encode(model, forKey: .model)
        try c.encode(backgroundModel, forKey: .backgroundModel)
        try c.encode(quietHours, forKey: .quietHours)
        try c.encode(ideasTime, forKey: .ideasTime)
        try c.encode(reflectionTime, forKey: .reflectionTime)
        try c.encode(connectorsDisabled, forKey: .connectorsDisabled)
        try c.encode(connectorModes, forKey: .connectorModes)
        try c.encode(siteModes, forKey: .siteModes)
        try c.encode(browserBlockedOrigins, forKey: .browserBlockedOrigins)
        try c.encode(readAloud, forKey: .readAloud)
        try c.encode(readAloudVoice, forKey: .readAloudVoice)
        try c.encode(notifications, forKey: .notifications)
        try c.encode(timezone, forKey: .timezone)
        try c.encode(onboardingDone, forKey: .onboardingDone)
        try c.encodeIfPresent(computerControl, forKey: .computerControl)
        try c.encodeIfPresent(webBrowser, forKey: .webBrowser)
        try c.encodeIfPresent(autopilotSpendLimit, forKey: .autopilotSpendLimit)
        try c.encodeIfPresent(awareness, forKey: .awareness)
    }
}

/// `GET /api/models` row (PROTOCOL §3.11).
nonisolated struct ModelOption: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var label: String
    var description: String
    var isDefault: Bool

    private enum CodingKeys: String, CodingKey { case id, label, description, isDefault = "default" }
}

nonisolated struct QuietHours: Codable, Hashable, Sendable {
    var start: String
    var end: String
}

nonisolated struct ReadAloudVoice: Codable, Hashable, Sendable {
    var mac: String?
    var ios: String?

    private enum CodingKeys: String, CodingKey { case mac, ios }
    /// Always send both keys (null when unset): the server schema requires them.
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(mac, forKey: .mac)
        try c.encode(ios, forKey: .ios)
    }
}

// MARK: §3.12 Connectors

nonisolated struct Connector: Decodable, Hashable, Sendable, Identifiable {
    var id: String { name }
    var name: String
    var source: ConnectorSource
    var type: ConnectorType?
    var status: ConnectorStatus
    var enabled: Bool
    var mode: ConnectorMode
    var ownerAdded: Bool
    var builtByMaeve: Bool
    var presetId: String?
    var description: String?
    var url: String?
    var command: String?
    var args: [String]?
    var envKeys: [String]?
    var headerKeys: [String]?
    var secretNames: [String]?
    var tools: [ConnectorTool]
    var toolCount: Int?
    var authUrl: String?
    var lastError: String?
    var appliesAtNextSession: Bool?
    var starterPrompt: String?
    var activeInSessions: Bool?
    var createdAt: Date?
    var updatedAt: Date?
}

nonisolated struct ConnectorTool: Decodable, Hashable, Sendable {
    var name: String
    var wire: String?
    var toolClass: ToolClass

    private enum CodingKeys: String, CodingKey { case name, wire, toolClass = "class" }
}

// MARK: §3.13 Browser

nonisolated struct BrowserStatus: Decodable, Hashable, Sendable {
    var state: BrowserState
    var threadId: String?
    var url: String?
    var host: String?
    var title: String?
    var favicon: String?
    var ownerDriving: Bool
    var cardMessageId: String?
    var cart: Cart?
    var updatedAt: Date?
}

nonisolated struct Cart: Decodable, Hashable, Sendable {
    var merchant: String?
    var host: String?
    var count: Int?
    var url: String?
}

// MARK: §3.14 Channels

nonisolated struct Channel: Decodable, Hashable, Sendable, Identifiable {
    var id: String { channel }
    var channel: String
    var status: ChannelStatus
    var phone: String?
    var enabled: Bool
    var mode: ChannelMode
    var allowedNumbers: [String]
    var notify: Bool
    var replyInWhatsapp: Bool
    var linkedAt: Date?
    var lastError: String?
    var qrPng: String?
    /// "Notify me when <name> messages" (nil on older servers).
    var watchedChats: [WatchedChat]?
    var updatedAt: Date?
}

nonisolated struct WatchedChat: Decodable, Hashable, Sendable, Identifiable {
    var id: String { jid }
    var jid: String
    var name: String
    var phone: String?
    /// New messages still get a card in Main, but no notification (nil = notify).
    var muted: Bool?
}

/// `GET /api/channels/whatsapp/chats` row: a chat or contact with its resolved name.
nonisolated struct WhatsappChat: Decodable, Hashable, Sendable, Identifiable {
    var id: String { jid }
    var jid: String
    var name: String
    var phone: String?
    var isGroup: Bool
    var lastMessageAt: Date?
}

// MARK: §3.15 Secrets

nonisolated struct Secret: Decodable, Hashable, Sendable, Identifiable {
    var id: String { name }
    var name: String
    var usedBy: [String]
    var agentMayUse: Bool
    var createdAt: Date?
    var updatedAt: Date?
    var lastUsedAt: Date?
    var source: SecretSource?
}

// MARK: §3.16 Inputs

nonisolated struct InputRequest: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var threadId: String
    var messageId: String?
    var title: String
    var body: String?
    var fields: [InputField]
    var store: String?
    var status: InputStatus
    var createdAt: Date
    var resolvedAt: Date?
    var cancelReason: CancelReason?
}

nonisolated struct InputField: Decodable, Hashable, Sendable {
    var name: String
    var label: String?
    var kind: InputFieldKind
    var hint: String?
}

// MARK: §3.17 Skills

nonisolated struct Skill: Decodable, Hashable, Sendable, Identifiable {
    var id: String { name }
    var name: String
    var description: String?
    var starter: String?
    var path: String?
    var updatedAt: Date?
    var editedByOwner: Bool?
    var builtIn: Bool?
}

// MARK: §3.18 Search

nonisolated struct SearchResults: Decodable, Hashable, Sendable {
    var messages: [SearchMessage]
    var threads: [SearchRef]
    var artifacts: [SearchRef]
    var goals: [SearchRef]
    var memory: [SearchMemory]
    var recentThreads: [SearchRef]
}

nonisolated struct SearchMessage: Decodable, Hashable, Sendable, Identifiable {
    var id: String { messageId }
    var messageId: String
    var threadId: String
    var threadTitle: String?
    var snippet: String
    var createdAt: Date?
}

nonisolated struct SearchRef: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var title: String
}

nonisolated struct SearchMemory: Decodable, Hashable, Sendable, Identifiable {
    var id: String { name }
    var name: String
    var snippet: String
}

// MARK: §3.20 Files

nonisolated struct FilesListing: Decodable, Hashable, Sendable {
    var path: String
    var entries: [FileEntry]
}

nonisolated struct FileEntry: Decodable, Hashable, Sendable, Identifiable {
    var id: String { name }
    var name: String
    var kind: String
    var bytes: Int?
    var mediaType: String?
    var updatedAt: Date?
}

nonisolated struct MediaItem: Decodable, Hashable, Sendable, Identifiable {
    var id: String { path }
    var path: String
    var url: String
    var mediaType: String?
    var bytes: Int?
    var updatedAt: Date?
}
