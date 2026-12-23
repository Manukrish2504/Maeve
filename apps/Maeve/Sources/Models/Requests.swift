import Foundation

// MARK: PROTOCOL §5.2 / §6 client → server frames

nonisolated struct ClientFrame<D: Encodable & Sendable>: Encodable, Sendable {
    var id: String
    var type: String
    var data: D
}

/// `user_message` data (§6.1) — also the body of `POST /api/threads/:id/messages`.
/// What the owner had selected in the app in front when they called Maeve Control (Mac).
nonisolated struct ControlSelection: Encodable, Hashable, Sendable {
    var app: String
    var text: String
}

nonisolated struct UserMessageBody: Encodable, Sendable {
    var threadId: String
    var text: String
    var clientId: String
    var attachments: [AttachmentUpload]?
    var replyToMessageId: String?
    var intent: Intent?
    /// "desktop": said from Maeve Control over another app
    var via: String?
    /// Maeve Control only: the text selected in the app in front, and a "Show Maeve how" recording to hand over
    var selection: ControlSelection?
    var recording: String?
}

/// ≤ 4 per message; images ≤ 5 MB and files ≤ 10 MB decoded (§6.1). `data` is base64.
nonisolated struct AttachmentUpload: Encodable, Hashable, Sendable {
    var kind: AttachmentKind
    var mediaType: String
    var data: String
    var name: String

    init(kind: AttachmentKind, mediaType: String, bytes: Data, name: String) {
        self.kind = kind; self.mediaType = mediaType; data = bytes.base64EncodedString(); self.name = name
    }
}

nonisolated struct StopBody: Encodable, Sendable {
    var threadId: String
    var cancelQueued: Bool
}

/// `approval_decision` data (§6.3); without `approvalId` it is the body of `POST /api/approvals/:id/decision`.
nonisolated struct ApprovalDecisionBody: Encodable, Sendable {
    var approvalId: String?
    var decision: DecisionKind
    var scope: Scope?
    var note: String?
    var draft: Draft?
}

/// `viewing` (§6.4): `thread_id: null` clears, so nulls are written explicitly.
nonisolated struct ViewingBody: Encodable, Sendable {
    var threadId: String?
    var tab: String?

    private enum CodingKeys: CodingKey { case threadId, tab }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(threadId, forKey: .threadId)
        try c.encode(tab, forKey: .tab)
    }
}

nonisolated struct PingBody: Encodable, Sendable {
    var t: Date
}

// MARK: §2–§3 request bodies

nonisolated struct EmptyBody: Encodable, Sendable {}

nonisolated struct PairBody: Encodable, Sendable {
    var code: String
    var name: String
    var platform: DevicePlatform
}

nonisolated struct CreateThreadBody: Encodable, Sendable {
    var title: String?
    var goalId: String?
}

nonisolated struct PatchThreadBody: Encodable, Sendable {
    var title: String?
    var pinned: Bool?
    var archived: Bool?
}

/// `PATCH /api/messages/:id { reaction }` — `null` clears, written explicitly.
nonisolated struct ReactionBody: Encodable, Sendable {
    var reaction: Reaction?

    private enum CodingKeys: CodingKey { case reaction }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(reaction, forKey: .reaction)
    }
}

nonisolated struct CardActionBody: Encodable, Sendable {
    var id: CardActionId
}

nonisolated struct CreateGoalBody: Encodable, Sendable {
    var title: String
    var steps: [GoalStep]
    var schedule: Schedule?
    var firstRun: String?
    var parentId: String?
    var ideaId: String?
    var trigger: GoalTrigger?
}

/// `PATCH /api/goals/:id`; `parent` distinguishes "leave alone" (nil) from "set" and "clear" (null).
nonisolated struct PatchGoalBody: Encodable, Sendable {
    enum Parent: Sendable { case set(String), clear }

    var title: String?
    var status: GoalStatus?
    var steps: [GoalStep]?
    var schedule: Schedule?
    var progress: String?
    var parent: Parent?
    var position: Int?
    var seen: Bool?
    /// nil = leave alone; `.some(nil)` = remove the trigger.
    var trigger: GoalTrigger?? = nil

    private enum CodingKeys: CodingKey { case title, status, steps, schedule, progress, parentId, position, seen, trigger }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(title, forKey: .title)
        try c.encodeIfPresent(status, forKey: .status)
        try c.encodeIfPresent(steps, forKey: .steps)
        try c.encodeIfPresent(schedule, forKey: .schedule)
        try c.encodeIfPresent(progress, forKey: .progress)
        try c.encodeIfPresent(position, forKey: .position)
        try c.encodeIfPresent(seen, forKey: .seen)
        if let trigger { if let trigger { try c.encode(trigger, forKey: .trigger) } else { try c.encodeNil(forKey: .trigger) } }
        switch parent {
        case .set(let id): try c.encode(id, forKey: .parentId)
        case .clear: try c.encodeNil(forKey: .parentId)
        case nil: break
        }
    }
}

nonisolated struct IdeaDoBody: Encodable, Sendable {
    var threadId: String?
    var prompt: String?
}

nonisolated struct IdeaDismissBody: Encodable, Sendable {
    var reason: DismissReason?
}

nonisolated struct PatchArtifactBody: Encodable, Sendable {
    var title: String?
    var pinned: Bool?
}

nonisolated struct RestoreTsBody: Encodable, Sendable {
    var ts: Date
}

nonisolated struct RestoreIdBody: Encodable, Sendable {
    var id: String
}

nonisolated struct MemoryContentBody: Encodable, Sendable {
    var content: String
}

nonisolated struct MemoryImportBody: Encodable, Sendable {
    var text: String?
    var file: ImportFile?
}

nonisolated struct ImportFile: Encodable, Sendable {
    var name: String
    var mediaType: String
    var data: String
}

/// Partial `PATCH /api/settings`; nil keys are omitted. Use a full `MaeveSettings` copy to set a key to `null`.
nonisolated struct SettingsPatch: Encodable, Sendable {
    var agentName: String?
    var vibe: Vibe?
    var avatar: String?
    var caution: Caution?
    var proactivity: Proactivity?
    var effort: Effort?
    var quietHours: QuietHours?
    var ideasTime: String?
    var reflectionTime: String?
    var connectorsDisabled: [String]?
    var connectorModes: [String: ConnectorMode]?
    var siteModes: [String: SiteMode]?
    var browserBlockedOrigins: [String]?
    var readAloud: Bool?
    var readAloudVoice: ReadAloudVoice?
    var notifications: Bool?
    var timezone: String?
    var onboardingDone: Bool?
    /// SPEC §4.23 "Control this Mac" (set directly: `var p = SettingsPatch(); p.computerControl = true`).
    var computerControl: Bool?
    /// SPEC §4.7b "maeve" or "safari" (set directly, like `computerControl`).
    var webBrowser: String?
    /// SPEC §6.3 autopilot spend limit: `.some(nil)` sends `null` (no limit), `nil` omits the key.
    var autopilotSpendLimit: Double??
    /// The whole `awareness` object (set directly, like `computerControl`).
    var awareness: AwarenessSettings?

    init(agentName: String? = nil, vibe: Vibe? = nil, avatar: String? = nil, caution: Caution? = nil, proactivity: Proactivity? = nil,
         effort: Effort? = nil, quietHours: QuietHours? = nil, ideasTime: String? = nil, reflectionTime: String? = nil,
         connectorsDisabled: [String]? = nil, connectorModes: [String: ConnectorMode]? = nil, siteModes: [String: SiteMode]? = nil,
         browserBlockedOrigins: [String]? = nil, readAloud: Bool? = nil, readAloudVoice: ReadAloudVoice? = nil, notifications: Bool? = nil,
         timezone: String? = nil, onboardingDone: Bool? = nil) {
        self.agentName = agentName; self.vibe = vibe; self.avatar = avatar; self.caution = caution; self.proactivity = proactivity
        self.effort = effort; self.quietHours = quietHours; self.ideasTime = ideasTime; self.reflectionTime = reflectionTime
        self.connectorsDisabled = connectorsDisabled; self.connectorModes = connectorModes; self.siteModes = siteModes
        self.browserBlockedOrigins = browserBlockedOrigins; self.readAloud = readAloud; self.readAloudVoice = readAloudVoice
        self.notifications = notifications; self.timezone = timezone; self.onboardingDone = onboardingDone
    }
}

/// Header/env value for connectors: a literal or `{ "secret": "NAME" }` (§3.12).
nonisolated enum ConnectorValue: Encodable, Hashable, Sendable {
    case literal(String)
    case secret(String)

    private enum CodingKeys: CodingKey { case secret }

    func encode(to encoder: Encoder) throws {
        switch self {
        case .literal(let value): var c = encoder.singleValueContainer(); try c.encode(value)
        case .secret(let name): var c = encoder.container(keyedBy: CodingKeys.self); try c.encode(name, forKey: .secret)
        }
    }
}

nonisolated struct CreateConnectorBody: Encodable, Sendable {
    var name: String
    var type: ConnectorType
    var url: String?
    var headers: [String: ConnectorValue]?
    var command: String?
    var args: [String]?
    var env: [String: ConnectorValue]?
    var secrets: [String: String]?
    var presetId: String?
}

nonisolated struct PatchConnectorBody: Encodable, Sendable {
    var enabled: Bool?
    var url: String?
    var headers: [String: ConnectorValue]?
    var command: String?
    var args: [String]?
    var env: [String: ConnectorValue]?
    var secrets: [String: String]?
}

nonisolated struct ConnectorTestResult: Decodable, Hashable, Sendable {
    var ok: Bool
    var tools: [String]?
    var error: String?
}

nonisolated struct ReconnectResult: Decodable, Hashable, Sendable {
    var authUrl: String?
}

nonisolated struct BrowserTakeoverBody: Encodable, Sendable {
    var driving: Bool
}

nonisolated struct BrowserStopBody: Encodable, Sendable {
    var threadId: String
}

nonisolated struct PatchChannelBody: Encodable, Sendable {
    var enabled: Bool?
    var mode: ChannelMode?
    var allowedNumbers: [String]?
    var notify: Bool?
    var replyInWhatsapp: Bool?
    var watchedChats: [WatchedChatBody]?
}

nonisolated struct WatchedChatBody: Encodable, Sendable {
    var jid: String
    var name: String?
    var muted: Bool?
}

nonisolated struct PutSecretBody: Encodable, Sendable {
    var value: String
    var agentMayUse: Bool?
}

nonisolated struct PatchSecretBody: Encodable, Sendable {
    var agentMayUse: Bool
}

nonisolated struct InputValuesBody: Encodable, Sendable {
    var values: [String: String]
}

nonisolated struct DataResetBody: Encodable, Sendable {
    var what: String
}

// MARK: small response shapes

nonisolated struct DataResetResult: Decodable, Hashable, Sendable { var reset: [String] }
nonisolated struct BatchStarted: Decodable, Hashable, Sendable { var batchId: String }
nonisolated struct MessageIdResult: Decodable, Hashable, Sendable { var messageId: String }
nonisolated struct StopResult: Decodable, Hashable, Sendable { var cancelledPending: Int? }
nonisolated struct IdeaDoResult: Decodable, Hashable, Sendable { var idea: Idea; var messageId: String }

/// `POST /api/devices/push-token` (iOS, after notification permission).
nonisolated struct PushTokenBody: Encodable, Sendable {
    var token: String
    var environment: String
}
nonisolated struct PushTokenResponse: Decodable, Sendable { var push: PushStatus }

/// `POST /api/notifications/test`: connected apps per platform + the APNs leg.
nonisolated struct NotificationTestResult: Decodable, Sendable {
    struct App: Decodable, Sendable { var mac: Int; var ios: Int }
    struct PushDevice: Decodable, Sendable, Identifiable { var id: String; var name: String; var status: String; var error: String? }
    struct Push: Decodable, Sendable { var status: String; var devices: [PushDevice] }
    var id: String
    var app: App
    var push: Push
}
