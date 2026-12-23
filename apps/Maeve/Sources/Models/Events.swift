import Foundation

/// One server → client frame (PROTOCOL §5.2): `{ seq, ts, type, data }`. Control frames carry `seq: 0`.
nonisolated struct ServerFrame: Decodable, Sendable {
    let seq: Int64
    let ts: Date?
    let type: String
    let event: ServerEvent

    private enum CodingKeys: String, CodingKey { case seq, ts, type, data }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seq = try c.decodeIfPresent(Int64.self, forKey: .seq) ?? 0
        ts = try? c.decode(Date.self, forKey: .ts)
        type = try c.decode(String.self, forKey: .type)
        func data<T: Decodable>(_: T.Type) throws -> T { try c.decode(T.self, forKey: .data) }
        switch type {
        case "hello": event = .hello(try data(Hello.self))
        case "replay.done": event = .replayDone(try data(ReplayDone.self))
        case "ack": event = .ack(try data(Ack.self))
        case "pong": event = .pong(try data(Pong.self))
        case "error": event = .error(try data(ServerError.self))
        case "server.status": event = .serverStatus(try data(ServerStatusNotice.self))
        case "thread.created": event = .threadCreated(try data(ChatThread.self))
        case "thread.updated": event = .threadUpdated(try data(ChatThread.self))
        case "thread.deleted": event = .threadDeleted(id: try data(IdOnly.self).id)
        case "message.created": event = .messageCreated(try data(Message.self))
        case "message.delta": event = .messageDelta(try data(MessageDelta.self))
        case "message.completed": event = .messageCompleted(try data(Message.self))
        case "message.updated": event = .messageUpdated(try data(Message.self))
        case "message.deleted": event = .messageDeleted(try data(MessageDeleted.self))
        case "card.updated": event = .cardUpdated(try data(CardUpdated.self))
        case "turn.started": event = .turnStarted(try data(TurnStarted.self))
        case "turn.completed": event = .turnCompleted(try data(TurnCompleted.self))
        case "activity": event = .activity(try data(ActivityEvent.self))
        case "mascot": event = .mascot(try data(MascotEvent.self))
        case "approval.requested": event = .approvalRequested(try data(Approval.self))
        case "approval.resolved": event = .approvalResolved(try data(Approval.self))
        case "input.requested": event = .inputRequested(try data(InputRequest.self))
        case "input.resolved": event = .inputResolved(try data(InputRequest.self))
        case "notification": event = .notification(try data(MaeveNotification.self))
        case "audit": event = .audit(try data(AuditRow.self))
        case "goal.updated": event = .goalUpdated(try data(Goal.self))
        case "goal.deleted": event = .goalDeleted(id: try data(IdOnly.self).id)
        case "goal_run.updated": event = .goalRunUpdated(try data(GoalRun.self))
        case "idea.created": event = .ideaCreated(try data(Idea.self))
        case "idea.updated": event = .ideaUpdated(try data(Idea.self))
        case "ideas.batch": event = .ideasBatch(try data(IdeasBatch.self))
        case "artifact.created": event = .artifactCreated(try data(Artifact.self))
        case "artifact.updated": event = .artifactUpdated(try data(Artifact.self))
        case "artifact.deleted": event = .artifactDeleted(id: try data(IdOnly.self).id)
        case "browser.status": event = .browserStatus(try data(BrowserStatus.self))
        case "settings.updated": event = .settingsUpdated(try data(MaeveSettings.self))
        case "connectors.updated": event = .connectorsUpdated(try data(Items<Connector>.self).items)
        case "channel.updated": event = .channelUpdated(try data(Channel.self))
        case "secrets.updated": event = .secretsUpdated(try data(Items<Secret>.self).items)
        case "skills.updated": event = .skillsUpdated(try data(Items<Skill>.self).items)
        case "rule.created": event = .ruleCreated(try data(Rule.self))
        case "rule.deleted": event = .ruleDeleted(id: try data(IdOnly.self).id)
        case "device.paired": event = .devicePaired(try data(Device.self))
        case "device.removed": event = .deviceRemoved(id: try data(IdOnly.self).id)
        case "memory.updated": event = .memoryUpdated(try data(MemoryFile.self))
        case "awareness.updated": event = .awarenessUpdated(try data(AwarenessNow.self))
        default: event = .unknown(type: type)
        }
    }
}

/// PROTOCOL §7 — every server → client event with its payload.
nonisolated enum ServerEvent: Sendable {
    case hello(Hello)
    case replayDone(ReplayDone)
    case ack(Ack)
    case pong(Pong)
    case error(ServerError)
    case serverStatus(ServerStatusNotice)
    case threadCreated(ChatThread)
    case threadUpdated(ChatThread)
    case threadDeleted(id: String)
    case messageCreated(Message)
    case messageDelta(MessageDelta)
    case messageCompleted(Message)
    case messageUpdated(Message)
    case messageDeleted(MessageDeleted)
    case cardUpdated(CardUpdated)
    case turnStarted(TurnStarted)
    case turnCompleted(TurnCompleted)
    case activity(ActivityEvent)
    case mascot(MascotEvent)
    case approvalRequested(Approval)
    case approvalResolved(Approval)
    case inputRequested(InputRequest)
    case inputResolved(InputRequest)
    case notification(MaeveNotification)
    case audit(AuditRow)
    case goalUpdated(Goal)
    case goalDeleted(id: String)
    case goalRunUpdated(GoalRun)
    case ideaCreated(Idea)
    case ideaUpdated(Idea)
    case ideasBatch(IdeasBatch)
    case artifactCreated(Artifact)
    case artifactUpdated(Artifact)
    case artifactDeleted(id: String)
    case browserStatus(BrowserStatus)
    case settingsUpdated(MaeveSettings)
    case connectorsUpdated([Connector])
    case channelUpdated(Channel)
    case secretsUpdated([Secret])
    case skillsUpdated([Skill])
    case ruleCreated(Rule)
    case ruleDeleted(id: String)
    case devicePaired(Device)
    case deviceRemoved(id: String)
    case memoryUpdated(MemoryFile)
    case awarenessUpdated(AwarenessNow)
    case unknown(type: String)
}

nonisolated struct IdOnly: Decodable, Sendable { var id: String }

// MARK: §7.1 Connection events

nonisolated struct Hello: Decodable, Hashable, Sendable {
    var protocolVersion: Int
    var version: String
    var serverId: String
    var epoch: String
    var seq: Int64
    var replay: ReplayMode
    var replayFrom: Int64?
    var device: HelloDevice
    var pendingApprovals: Int
    var pendingInputs: Int
    var mascot: MascotState
    var settings: MaeveSettings
    var channels: [Channel]
    var serverTime: Date?

    private enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol", version, serverId, epoch, seq, replay, replayFrom, device, pendingApprovals, pendingInputs, mascot,
             settings, channels, serverTime
    }
}

nonisolated struct HelloDevice: Decodable, Hashable, Sendable {
    var id: String
    var name: String
    var platform: DevicePlatform
}

nonisolated struct ReplayDone: Decodable, Hashable, Sendable {
    var seq: Int64
    var replayed: Int
}

nonisolated struct Ack: Decodable, Hashable, Sendable {
    var id: String
    var ok: Bool
    var result: AckResult?
    var error: WireError?
}

/// Union of every `ack.result` shape (§6): `user_message`, `stop`, `approval_decision`.
nonisolated struct AckResult: Decodable, Hashable, Sendable {
    var messageId: String?
    var cancelledPending: Int?
    var droppedQueued: Int?
    var stillQueued: Int?
    var approval: Approval?
}

nonisolated struct Pong: Decodable, Hashable, Sendable {
    var t: Date?
    var serverTime: Date?
}

nonisolated struct ServerError: Decodable, Hashable, Sendable {
    var code: String
    var message: String
    var threadId: String?
    var retryInS: Int?
}

nonisolated struct ServerStatusNotice: Decodable, Hashable, Sendable {
    var kind: ServerStatusKind
    var level: ServerStatusLevel
    var title: String?
    var body: String?
    var rateLimit: RateLimit?
}

// MARK: §7.3–7.5 Streaming, turns, activity, mascot

nonisolated struct MessageDelta: Decodable, Hashable, Sendable {
    var threadId: String
    var messageId: String
    var text: String
}

nonisolated struct MessageDeleted: Decodable, Hashable, Sendable {
    var threadId: String
    var id: String
}

nonisolated struct CardUpdated: Decodable, Hashable, Sendable {
    var threadId: String
    var messageId: String
    var card: Card
}

nonisolated struct TurnStarted: Decodable, Hashable, Sendable {
    var threadId: String
    var turnId: String
    var ownerMessageIds: [String]?
    var queuedBehind: Int?
}

nonisolated struct TurnCompleted: Decodable, Hashable, Sendable {
    var threadId: String
    var turnId: String
    var status: TurnStatus
    var toolCalls: Int?
    var durationMs: Int?
    var numTurns: Int?
    var error: WireError?
    var queuedTurnCount: Int?
}

nonisolated struct ActivityEvent: Decodable, Hashable, Sendable {
    var threadId: String
    var toolUseId: String?
    var tool: String?
    var line: String?
    var phase: ActivityPhase
    var agent: AgentRef?
    /// A Mac click / move / scroll / drag / point: where it lands, in screenshot pixels (ControlPointer rings it).
    var point: ScreenPoint?
}
nonisolated struct ScreenPoint: Decodable, Hashable, Sendable {
    var x: Double
    var y: Double
    var label: String?
}

nonisolated struct MascotEvent: Decodable, Hashable, Sendable {
    var state: MascotState
    var reason: MascotReason?
    var threadId: String?
    var celebrate: Celebrate?
}

nonisolated struct Celebrate: Decodable, Hashable, Sendable {
    var threadId: String?
    var once: Bool?
}

// MARK: §7.7 Notifications

nonisolated struct MaeveNotification: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var title: String
    var body: String?
    var source: NotificationSource
    var threadId: String?
    var ref: CardRef?
    var priority: NotificationPriority?
    var quiet: Bool?
    var channels: [String]?
    /// Set on notifications produced by awareness: show Useful / Not useful (`APIClient.nudgeFeedback`).
    var nudgeId: String?
    var nudgeKind: NudgeKind?
}
