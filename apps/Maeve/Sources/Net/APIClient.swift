import Foundation

nonisolated enum APIError: Error, LocalizedError, Sendable {
    case http(status: Int, error: WireError?)
    case badResponse

    var errorDescription: String? {
        switch self {
        case .http(let status, let error): error?.message ?? "HTTP \(status)"
        case .badResponse: "Unexpected response from Maeve Core"
        }
    }

    var status: Int? { if case .http(let status, _) = self { status } else { nil } }
    var code: String? { if case .http(_, let error) = self { error?.code } else { nil } }
}

/// REST client for PROTOCOL §2–§3: one typed method per endpoint. Bearer header on every call except `GET /health`
/// and `POST /pair`; JSON both ways through `Wire`; the server's certificate is trusted via `ServerTrust`.
nonisolated final class APIClient: Sendable {
    let endpoint: ServerEndpoint
    let session: URLSession
    let trust: ServerTrust

    init(endpoint: ServerEndpoint, trustOnFirstUse: Bool = false) {
        self.endpoint = endpoint
        trust = ServerTrust(pin: endpoint.tlsSpkiSha256, allowUnpinnedLoopback: true, trustOnFirstUse: trustOnFirstUse)
        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = 120
        session = URLSession(configuration: configuration, delegate: trust, delegateQueue: nil)
    }

    // MARK: Core

    func raw(_ method: String, _ path: String, query: [String: String?] = [:], body: (any Encodable & Sendable)? = nil,
             auth: Bool = true, origin: URL? = nil) async throws -> (Data, HTTPURLResponse) {
        // the token only ever goes to Core: a path like `//other.host/x` would resolve to another server
        let base = origin ?? endpoint.baseURL
        guard let url = URL(string: path, relativeTo: base)?.absoluteURL,
              url.scheme == base.scheme, url.host == base.host, url.port == base.port,
              var components = URLComponents(url: url, resolvingAgainstBaseURL: true) else {
            throw APIError.badResponse
        }
        let items = query.compactMap { key, value in value.map { URLQueryItem(name: key, value: $0) } }.sorted { $0.name < $1.name }
        if !items.isEmpty { components.queryItems = items }
        var request = URLRequest(url: components.url!)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if auth { request.setValue("Bearer \(endpoint.token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.httpBody = try Wire.encode(body)
            request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw APIError.badResponse }
        guard (200..<300).contains(http.statusCode) else {
            throw APIError.http(status: http.statusCode, error: (try? Wire.decode(ErrorBody.self, from: data))?.error)
        }
        return (data, http)
    }

    func get<T: Decodable>(_ path: String, query: [String: String?] = [:], auth: Bool = true) async throws -> T {
        try Wire.decode(T.self, from: try await raw("GET", path, query: query, auth: auth).0)
    }

    func send<T: Decodable>(_ method: String, _ path: String, body: (any Encodable & Sendable)? = EmptyBody(), auth: Bool = true) async throws -> T {
        try Wire.decode(T.self, from: try await raw(method, path, body: body, auth: auth).0)
    }

    func noContent(_ method: String, _ path: String, body: (any Encodable & Sendable)? = nil) async throws {
        _ = try await raw(method, path, body: body)
    }

    /// Bytes of a protected file (`/attachments/**`, artifact thumbnails, `/api/files/raw`, exports) with the bearer header (§4).
    func download(_ path: String, query: [String: String?] = [:], origin: URL? = nil) async throws -> Data {
        try await raw("GET", path, query: query, origin: origin).0
    }

    private func encoded(_ component: String) -> String {
        component.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? component
    }

    // MARK: §2 Discovery, pairing, devices

    func health() async throws -> ServerHealth { try await get("/health", auth: false) }
    func createPairingCode() async throws -> PairingCode { try await send("POST", "/api/devices/pairing-code") }
    func pair(code: String, name: String, platform: DevicePlatform) async throws -> PairResponse {
        try await send("POST", "/pair", body: PairBody(code: code, name: name, platform: platform), auth: false)
    }
    func devices() async throws -> [Device] { try await (get("/api/devices") as Items<Device>).items }
    func deleteDevice(_ id: String) async throws { try await noContent("DELETE", "/api/devices/\(encoded(id))") }
    func registerPushToken(_ body: PushTokenBody) async throws -> PushTokenResponse { try await send("POST", "/api/devices/push-token", body: body) }
    func testNotification() async throws -> NotificationTestResult { try await send("POST", "/api/notifications/test") }

    // MARK: §3.1 Status

    func status() async throws -> ServerStatus { try await get("/api/status") }

    // MARK: §3.2 Threads

    func threads(archived: String? = nil, includeHidden: Bool = false) async throws -> [ChatThread] {
        try await (get("/api/threads", query: ["archived": archived, "include_hidden": includeHidden ? "1" : nil]) as Items<ChatThread>).items
    }
    func createThread(title: String? = nil, goalId: String? = nil) async throws -> ChatThread {
        try await send("POST", "/api/threads", body: CreateThreadBody(title: title, goalId: goalId))
    }
    func thread(_ id: String) async throws -> ChatThread { try await get("/api/threads/\(encoded(id))") }
    func patchThread(_ id: String, title: String? = nil, pinned: Bool? = nil, archived: Bool? = nil) async throws -> ChatThread {
        try await send("PATCH", "/api/threads/\(encoded(id))", body: PatchThreadBody(title: title, pinned: pinned, archived: archived))
    }
    func deleteThread(_ id: String) async throws { try await noContent("DELETE", "/api/threads/\(encoded(id))") }
    func messages(threadId: String, before: String? = nil, after: String? = nil, limit: Int = 50) async throws -> Page<Message> {
        try await get("/api/threads/\(encoded(threadId))/messages", query: ["before": before, "after": after, "limit": String(limit)])
    }
    func postMessage(threadId: String, _ body: UserMessageBody) async throws -> Message {
        try await send("POST", "/api/threads/\(encoded(threadId))/messages", body: body)
    }
    func stopThread(_ id: String, cancelQueued: Bool = true) async throws -> StopResult {
        try await send("POST", "/api/threads/\(encoded(id))/stop", body: StopBody(threadId: id, cancelQueued: cancelQueued))
    }
    func clearTaint(threadId: String) async throws -> ChatThread { try await send("POST", "/api/threads/\(encoded(threadId))/clear-taint") }

    // MARK: §3.3 Messages

    func message(_ id: String) async throws -> Message { try await get("/api/messages/\(encoded(id))") }
    func setReaction(messageId: String, _ reaction: Reaction?) async throws -> Message {
        try await send("PATCH", "/api/messages/\(encoded(messageId))", body: ReactionBody(reaction: reaction))
    }
    func cardAction(messageId: String, _ action: CardActionId) async throws -> Message {
        try await send("POST", "/api/messages/\(encoded(messageId))/card-action", body: CardActionBody(id: action))
    }
    func deleteMessage(_ id: String) async throws { try await noContent("DELETE", "/api/messages/\(encoded(id))") }

    // MARK: §3.4 Approvals

    func approvals(status: String? = "pending", threadId: String? = nil, goalId: String? = nil, before: String? = nil, limit: Int = 50) async throws -> Page<Approval> {
        try await get("/api/approvals", query: ["status": status, "thread_id": threadId, "goal_id": goalId, "before": before, "limit": String(limit)])
    }
    func approval(_ id: String) async throws -> Approval { try await get("/api/approvals/\(encoded(id))") }
    func decide(approvalId: String, _ body: ApprovalDecisionBody) async throws -> Approval {
        var body = body
        body.approvalId = nil
        return try await send("POST", "/api/approvals/\(encoded(approvalId))/decision", body: body)
    }
    func undo(approvalId: String) async throws -> MessageIdResult { try await send("POST", "/api/approvals/\(encoded(approvalId))/undo") }

    // MARK: §3.5 Rules

    func rules(goalId: String? = nil) async throws -> [Rule] { try await (get("/api/rules", query: ["goal_id": goalId]) as Items<Rule>).items }
    func deleteRule(_ id: String) async throws { try await noContent("DELETE", "/api/rules/\(encoded(id))") }
    func deleteAllRules() async throws { try await noContent("DELETE", "/api/rules") }

    // MARK: §3.6 Audit

    func audit(threadId: String? = nil, goalId: String? = nil, tool: String? = nil, decision: AuditDecision? = nil, toolUseId: String? = nil,
               approvalId: String? = nil, before: String? = nil, limit: Int = 50) async throws -> Page<AuditRow> {
        try await get("/api/audit", query: ["thread_id": threadId, "goal_id": goalId, "tool": tool, "decision": decision?.rawValue,
                                            "tool_use_id": toolUseId, "approval_id": approvalId, "before": before, "limit": String(limit)])
    }

    // MARK: §3.7 Goals

    func goals(status: String? = nil, kind: String? = nil) async throws -> [Goal] {
        try await (get("/api/goals", query: ["status": status, "kind": kind]) as Items<Goal>).items
    }
    func createGoal(_ body: CreateGoalBody) async throws -> Goal { try await send("POST", "/api/goals", body: body) }
    func goal(_ id: String) async throws -> Goal { try await get("/api/goals/\(encoded(id))") }
    func patchGoal(_ id: String, _ body: PatchGoalBody) async throws -> Goal { try await send("PATCH", "/api/goals/\(encoded(id))", body: body) }
    func deleteGoal(_ id: String) async throws { try await noContent("DELETE", "/api/goals/\(encoded(id))") }
    func runGoal(_ id: String) async throws -> GoalRun { try await send("POST", "/api/goals/\(encoded(id))/run") }
    func stopGoalRun(goalId: String, runId: String) async throws -> GoalRun {
        try await send("POST", "/api/goals/\(encoded(goalId))/runs/\(encoded(runId))/stop")
    }
    func goalRuns(goalId: String, before: String? = nil, limit: Int = 50) async throws -> Page<GoalRun> {
        try await get("/api/goals/\(encoded(goalId))/runs", query: ["before": before, "limit": String(limit)])
    }

    // MARK: §3.8 Ideas

    func ideas(status: String? = "new", before: String? = nil, limit: Int = 50) async throws -> Page<Idea> {
        try await get("/api/ideas", query: ["status": status, "before": before, "limit": String(limit)])
    }
    func generateIdeas() async throws -> BatchStarted { try await send("POST", "/api/ideas/generate") }
    func ideasBatch(_ id: String) async throws -> IdeasBatch { try await get("/api/ideas/batches/\(encoded(id))") }
    func doIdea(_ id: String, threadId: String? = nil, prompt: String? = nil) async throws -> IdeaDoResult {
        try await send("POST", "/api/ideas/\(encoded(id))/do", body: IdeaDoBody(threadId: threadId, prompt: prompt))
    }
    func dismissIdea(_ id: String, reason: DismissReason? = nil) async throws -> Idea {
        try await send("POST", "/api/ideas/\(encoded(id))/dismiss", body: IdeaDismissBody(reason: reason))
    }

    // MARK: §3.9 Artifacts

    func artifacts(before: String? = nil, limit: Int = 50, q: String? = nil, pinned: Bool? = nil) async throws -> Page<Artifact> {
        try await get("/api/artifacts", query: ["before": before, "limit": String(limit), "q": q, "pinned": pinned == true ? "1" : nil])
    }
    func artifact(_ id: String) async throws -> Artifact { try await get("/api/artifacts/\(encoded(id))") }
    func patchArtifact(_ id: String, title: String? = nil, pinned: Bool? = nil) async throws -> Artifact {
        try await send("PATCH", "/api/artifacts/\(encoded(id))", body: PatchArtifactBody(title: title, pinned: pinned))
    }
    func deleteArtifact(_ id: String) async throws { try await noContent("DELETE", "/api/artifacts/\(encoded(id))") }
    func artifactHistory(_ id: String) async throws -> [ArtifactVersion] {
        try await (get("/api/artifacts/\(encoded(id))/history") as Items<ArtifactVersion>).items
    }
    func restoreArtifact(_ id: String, ts: Date) async throws -> Artifact {
        try await send("POST", "/api/artifacts/\(encoded(id))/restore", body: RestoreTsBody(ts: ts))
    }
    func artifactTicket(_ id: String) async throws -> ArtifactTicket { try await send("POST", "/api/artifacts/\(encoded(id))/ticket") }
    /// `format` ∈ `zip` | `entry`; returns the file bytes.
    func exportArtifact(_ id: String, format: String) async throws -> Data {
        try await download("/api/artifacts/\(encoded(id))/export", query: ["format": format])
    }
    /// A file inside an artifact folder, fetched with the bearer header from the artifact origin (§4).
    func artifactFile(_ id: String, path: String = "") async throws -> Data {
        try await download("/artifacts/\(encoded(id))/\(path)", origin: endpoint.artifactOrigin)
    }

    // MARK: §3.10 Memory

    func memory() async throws -> [MemoryFile] { try await (get("/api/memory") as Items<MemoryFile>).items }
    func memoryFile(_ name: String) async throws -> MemoryDocument { try await get("/api/memory/\(encoded(name))") }
    func putMemory(_ name: String, content: String) async throws -> MemoryFile {
        try await send("PUT", "/api/memory/\(encoded(name))", body: MemoryContentBody(content: content))
    }
    func memoryHistory(_ name: String) async throws -> [MemoryVersion] {
        try await (get("/api/memory/\(encoded(name))/history") as Items<MemoryVersion>).items
    }
    func restoreMemory(_ name: String, id: String) async throws -> MemoryFile {
        try await send("POST", "/api/memory/\(encoded(name))/restore", body: RestoreIdBody(id: id))
    }
    func importMemory(text: String? = nil, file: ImportFile? = nil) async throws -> BatchStarted {
        try await send("POST", "/api/memory/import", body: MemoryImportBody(text: text, file: file))
    }

    // MARK: §3.11 Settings

    func settings() async throws -> MaeveSettings { try await get("/api/settings") }
    func models() async throws -> [ModelOption] { try await (get("/api/models") as Items<ModelOption>).items }
    func patchSettings(_ patch: SettingsPatch) async throws -> MaeveSettings { try await send("PATCH", "/api/settings", body: patch) }
    /// Full modified copy (the server ignores `updated_at`); the only way to set a nullable key to `null`.
    func patchSettings(_ full: MaeveSettings) async throws -> MaeveSettings { try await send("PATCH", "/api/settings", body: full) }

    // MARK: §3.12 Connectors

    func connectors() async throws -> [Connector] { try await (get("/api/connectors") as Items<Connector>).items }
    func createConnector(_ body: CreateConnectorBody) async throws -> Connector { try await send("POST", "/api/connectors", body: body) }
    func patchConnector(_ name: String, _ body: PatchConnectorBody) async throws -> Connector {
        try await send("PATCH", "/api/connectors/\(encoded(name))", body: body)
    }
    func deleteConnector(_ name: String) async throws { try await noContent("DELETE", "/api/connectors/\(encoded(name))") }
    func testConnector(_ name: String) async throws -> ConnectorTestResult { try await send("POST", "/api/connectors/\(encoded(name))/test") }
    func reconnectConnector(_ name: String) async throws -> ReconnectResult { try await send("POST", "/api/connectors/\(encoded(name))/reconnect") }

    // MARK: §3.13 Browser

    func openBrowser() async throws -> BrowserStatus { try await send("POST", "/api/browser/open") }
    func browserTakeover(driving: Bool) async throws -> BrowserStatus {
        try await send("POST", "/api/browser/takeover", body: BrowserTakeoverBody(driving: driving))
    }
    func browserStop(threadId: String) async throws -> BrowserStatus {
        try await send("POST", "/api/browser/stop", body: BrowserStopBody(threadId: threadId))
    }
    func browser() async throws -> BrowserStatus { try await get("/api/browser") }

    // MARK: §3.14 Channels

    func channels() async throws -> [Channel] { try await (get("/api/channels") as Items<Channel>).items }
    func linkWhatsApp() async throws -> Channel { try await send("POST", "/api/channels/whatsapp/link") }
    func patchWhatsApp(_ body: PatchChannelBody) async throws -> Channel { try await send("PATCH", "/api/channels/whatsapp", body: body) }
    func unlinkWhatsApp() async throws { try await noContent("DELETE", "/api/channels/whatsapp") }
    func whatsappChats(query: String, limit: Int = 20) async throws -> [WhatsappChat] {
        try await (get("/api/channels/whatsapp/chats", query: ["q": query, "limit": String(limit)]) as Items<WhatsappChat>).items
    }

    // MARK: §3.15 Secrets

    func secrets() async throws -> [Secret] { try await (get("/api/secrets") as Items<Secret>).items }
    func putSecret(_ name: String, value: String, agentMayUse: Bool? = nil) async throws -> Secret {
        try await send("PUT", "/api/secrets/\(encoded(name))", body: PutSecretBody(value: value, agentMayUse: agentMayUse))
    }
    func patchSecret(_ name: String, agentMayUse: Bool) async throws -> Secret {
        try await send("PATCH", "/api/secrets/\(encoded(name))", body: PatchSecretBody(agentMayUse: agentMayUse))
    }
    func deleteSecret(_ name: String) async throws { try await noContent("DELETE", "/api/secrets/\(encoded(name))") }

    // MARK: §3.16 Inputs

    func inputs(status: String = "pending") async throws -> [InputRequest] {
        try await (get("/api/inputs", query: ["status": status]) as Items<InputRequest>).items
    }
    func submitInput(_ id: String, values: [String: String]) async throws -> InputRequest {
        try await send("POST", "/api/inputs/\(encoded(id))", body: InputValuesBody(values: values))
    }
    func cancelInput(_ id: String) async throws -> InputRequest { try await send("POST", "/api/inputs/\(encoded(id))/cancel") }

    // MARK: §3.17 Skills

    func skills() async throws -> [Skill] { try await (get("/api/skills") as Items<Skill>).items }
    func availableSkills() async throws -> [AvailableSkill] { try await (get("/api/skills/available") as Items<AvailableSkill>).items }
    func importSkills(_ skills: [AvailableSkill]) async throws {
        try await noContent("POST", "/api/skills/import", body: ["items": skills.map { ["source": $0.source, "name": $0.name] }])
    }
    func saveSkill(_ name: String, content: String) async throws { try await noContent("PUT", "/api/skills/\(encoded(name))", body: ["content": content]) }
    func deleteSkill(_ name: String) async throws { try await noContent("DELETE", "/api/skills/\(encoded(name))") }

    // MARK: §3.18 Search

    func search(_ q: String, scope: SearchScope = .all, limit: Int = 20) async throws -> SearchResults {
        try await get("/api/search", query: ["q": q, "scope": scope.rawValue, "limit": String(limit)])
    }

    // MARK: §3.19 Data and diagnostics

    func exportData() async throws -> Data { try await raw("POST", "/api/data/export", body: EmptyBody()).0 }
    /// `what` ∈ `ideas` | `all`.
    func resetData(what: String) async throws -> DataResetResult { try await send("POST", "/api/data/reset", body: DataResetBody(what: what)) }
    func diagnostics() async throws -> Data { try await download("/api/diagnostics") }

    // MARK: §3.20 Files

    func files(path: String) async throws -> FilesListing { try await get("/api/files", query: ["path": path]) }
    func fileRaw(path: String) async throws -> Data { try await download("/api/files/raw", query: ["path": path]) }
    func media() async throws -> [MediaItem] { try await (get("/api/files/media") as Items<MediaItem>).items }
}
