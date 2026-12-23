import Foundation

// "Awareness" contract: what the owner is doing on the Mac (app, bundle id, window title, browser URL — no screenshots, no OCR),
// the server-computed status line, focus sessions, nudges and usage. Names avoid "Activity", which is the audit trail.
// Everything a window title or URL says is untrusted external content; the apps only display it.

/// `settings.awareness`. Decoding never fails (a missing or odd key takes its default), so a server that changes this object
/// cannot break `hello`. Encodes every key, `paused_until` as an explicit `null`: PATCH the whole object back.
nonisolated struct AwarenessSettings: Codable, Hashable, Sendable {
    var enabled = true
    var pausedUntil: Date?
    /// Bundle ids.
    var excludeApps: [String] = []
    var excludeDomains: [String] = []
    var retentionDays = 30
    var beats = Beats()
    var nudges = Nudges()
    var breakMinutes = 90
    var mutedKinds: [String] = []

    nonisolated struct Beats: Codable, Hashable, Sendable {
        var morning = "09:00"
        var midday = "13:30"
        var evening = "18:30"
        var weekly = true

        init() {}
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            morning = (try? c.decode(String.self, forKey: .morning)) ?? "09:00"
            midday = (try? c.decode(String.self, forKey: .midday)) ?? "13:30"
            evening = (try? c.decode(String.self, forKey: .evening)) ?? "18:30"
            weekly = (try? c.decode(Bool.self, forKey: .weekly)) ?? true
        }
    }

    nonisolated struct Nudges: Codable, Hashable, Sendable {
        var drift = true
        var breaks = true
        var meetings = true
        var automation = true
        var openLoops = true

        init() {}
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            drift = (try? c.decode(Bool.self, forKey: .drift)) ?? true
            breaks = (try? c.decode(Bool.self, forKey: .breaks)) ?? true
            meetings = (try? c.decode(Bool.self, forKey: .meetings)) ?? true
            automation = (try? c.decode(Bool.self, forKey: .automation)) ?? true
            openLoops = (try? c.decode(Bool.self, forKey: .openLoops)) ?? true
        }
    }

    private enum CodingKeys: String, CodingKey {
        case enabled, pausedUntil, excludeApps, excludeDomains, retentionDays, beats, nudges, breakMinutes, mutedKinds
    }

    init() {}
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = (try? c.decode(Bool.self, forKey: .enabled)) ?? true
        pausedUntil = try? c.decode(Date.self, forKey: .pausedUntil)
        excludeApps = (try? c.decode([String].self, forKey: .excludeApps)) ?? []
        excludeDomains = (try? c.decode([String].self, forKey: .excludeDomains)) ?? []
        retentionDays = (try? c.decode(Int.self, forKey: .retentionDays)) ?? 30
        beats = (try? c.decode(Beats.self, forKey: .beats)) ?? Beats()
        nudges = (try? c.decode(Nudges.self, forKey: .nudges)) ?? Nudges()
        breakMinutes = (try? c.decode(Int.self, forKey: .breakMinutes)) ?? 90
        mutedKinds = (try? c.decode([String].self, forKey: .mutedKinds)) ?? []
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(enabled, forKey: .enabled)
        try c.encode(pausedUntil, forKey: .pausedUntil)   // nil → null ("Resume")
        try c.encode(excludeApps, forKey: .excludeApps)
        try c.encode(excludeDomains, forKey: .excludeDomains)
        try c.encode(retentionDays, forKey: .retentionDays)
        try c.encode(beats, forKey: .beats)
        try c.encode(nudges, forKey: .nudges)
        try c.encode(breakMinutes, forKey: .breakMinutes)
        try c.encode(mutedKinds, forKey: .mutedKinds)
    }

    var isPaused: Bool { (pausedUntil ?? .distantPast) > .now }
}

/// `GET /api/awareness/now` and the `awareness.updated` event. `line` is server-computed, short and human
/// ("Xcode · 38 min", "Standup in 8 min", "Paused", "2 need you").
nonisolated struct AwarenessNow: Decodable, Hashable, Sendable {
    var line: String
    var paused: Bool
    var enabled: Bool
    var focus: FocusSession?
    var nextEvent: NextEvent?
    var pendingApprovals: Int

    nonisolated struct NextEvent: Decodable, Hashable, Sendable {
        var title: String
        var startsAt: Date
    }
}

/// One at a time; starting a new one ends the old. Minutes are `Double` so a fractional value from the server still decodes.
nonisolated struct FocusSession: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var title: String
    var startedAt: Date
    var endsAt: Date
    var endedAt: Date?
    var driftMinutes: Double
}

nonisolated enum NudgeKind: String, WireEnum {
    case morning, midday, evening, weekly, drift, `break`, meeting, automation, openLoop = "open_loop", unknown
}

nonisolated struct Nudge: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var kind: NudgeKind
    var text: String
    var createdAt: Date
    var useful: Bool?
}

/// `GET /api/awareness/day?date=YYYY-MM-DD`.
nonisolated struct AwarenessDay: Decodable, Hashable, Sendable {
    var date: String
    var trackedMinutes: Double
    var focusMinutes: Double
    var switches: Int
    var top: [AppMinutes]
    var spans: [Span]
    var intentions: [String]
    var focusSessions: [FocusSession]

    nonisolated struct AppMinutes: Decodable, Hashable, Sendable {
        var app: String
        var minutes: Double
    }

    nonisolated struct Span: Decodable, Hashable, Sendable {
        var startedAt: Date
        var endedAt: Date
        var app: String
        var title: String?
        var host: String?
    }
}

/// `PUT /api/awareness/intentions` response.
nonisolated struct AwarenessIntentions: Decodable, Hashable, Sendable {
    var date: String
    var items: [String]
}

/// `GET /api/usage`. `byKind` keys are the server's run kinds, untouched (`Wire.passthroughParents`).
nonisolated struct Usage: Decodable, Hashable, Sendable {
    var today: UsageBucket
    var week: UsageBucket
}

nonisolated struct UsageBucket: Decodable, Hashable, Sendable {
    var runs: Int
    var costUsd: Double
    var byKind: [String: KindUsage]

    nonisolated struct KindUsage: Decodable, Hashable, Sendable {
        var runs: Int
        var costUsd: Double
    }
}

nonisolated struct RestartResult: Decodable, Hashable, Sendable { var restarting: Bool }

// MARK: Request bodies

/// One sensor reading. `title` and `url` are always sent, as `null` when unknown.
nonisolated struct AwarenessEvent: Encodable, Hashable, Sendable {
    var at: Date
    var app: String
    var bundleId: String
    var title: String?
    var url: String?
    var idle: Bool

    private enum CodingKeys: String, CodingKey { case at, app, bundleId, title, url, idle }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(at, forKey: .at)
        try c.encode(app, forKey: .app)
        try c.encode(bundleId, forKey: .bundleId)
        try c.encode(title, forKey: .title)
        try c.encode(url, forKey: .url)
        try c.encode(idle, forKey: .idle)
    }
}

nonisolated struct AwarenessEventsBody: Encodable, Sendable { var events: [AwarenessEvent] }
nonisolated struct AwarenessAccepted: Decodable, Sendable { var accepted: Int }
/// `PUT /api/awareness/calendar` (Mac): timed events from EventKit, now to about +36 h.
nonisolated struct CalendarFeedEvent: Encodable, Hashable, Sendable { var id: String; var title: String; var start: Date }
nonisolated struct CalendarFeedBody: Encodable, Sendable { var events: [CalendarFeedEvent] }
nonisolated struct FocusBody: Encodable, Sendable { var title: String; var minutes: Int }
nonisolated struct IntentionsBody: Encodable, Sendable { var date: String?; var items: [String] }
nonisolated struct NudgeFeedbackBody: Encodable, Sendable { var useful: Bool }

// MARK: Routes (bearer auth). A server from before awareness answers 404: callers stay silent on it (`APIError.status == 404`).

nonisolated extension APIClient {
    @discardableResult
    func postAwarenessEvents(_ events: [AwarenessEvent]) async throws -> Int {
        try await (send("POST", "/api/awareness/events", body: AwarenessEventsBody(events: events)) as AwarenessAccepted).accepted
    }
    func putCalendarFeed(_ events: [CalendarFeedEvent]) async throws {
        let _: AwarenessAccepted = try await send("PUT", "/api/awareness/calendar", body: CalendarFeedBody(events: events))
    }
    func awarenessNow() async throws -> AwarenessNow { try await get("/api/awareness/now") }
    /// `date` = `YYYY-MM-DD` in local time; `nil` = today.
    func awarenessDay(date: String? = nil) async throws -> AwarenessDay { try await get("/api/awareness/day", query: ["date": date]) }
    func startFocus(title: String, minutes: Int) async throws -> FocusSession {
        try await send("POST", "/api/awareness/focus", body: FocusBody(title: title, minutes: minutes))
    }
    func endFocus() async throws -> FocusSession { try await send("DELETE", "/api/awareness/focus", body: nil) }
    /// At most 3 items.
    func putIntentions(date: String? = nil, items: [String]) async throws -> AwarenessIntentions {
        try await send("PUT", "/api/awareness/intentions", body: IntentionsBody(date: date, items: items))
    }
    func nudgeFeedback(_ id: String, useful: Bool) async throws -> Nudge {
        try await send("POST", "/api/awareness/nudges/\(id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id)/feedback", body: NudgeFeedbackBody(useful: useful))
    }
    func usage() async throws -> Usage { try await get("/api/usage") }
    /// The server answers, then exits so launchd restarts it.
    func restartServer() async throws -> RestartResult { try await send("POST", "/api/admin/restart") }
}
