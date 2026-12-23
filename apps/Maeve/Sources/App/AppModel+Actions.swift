import Foundation

// PROTOCOL §6 client events and §2–§3 REST calls as AppModel actions. Mutations rely on the server's events for state;
// GETs store their results. Failures are rethrown so the calling view can show them; loads just `report`.
extension AppModel {
    // MARK: Fetching

    /// `hello.replay == reset` (§5.3) and first connect: refetch everything over HTTP.
    func refetchAll() async {
        async let a: Void = loadStatus()
        async let b: Void = loadThreads()
        async let c: Void = loadApprovals()
        async let d: Void = loadInputs()
        async let e: Void = loadGoals()
        async let f: Void = loadIdeas()
        async let g: Void = loadArtifacts()
        async let h: Void = loadSettings()
        async let i: Void = loadChannels()
        async let j: Void = loadConnectors()
        async let k: Void = loadRules()
        async let l: Void = loadDevices()
        async let m: Void = loadSecrets()
        async let n: Void = loadMemory()
        async let o: Void = loadSkills()
        async let p: Void = loadAudit()
        async let q: Void = loadBrowser()
        async let r: Void = loadModels()
        async let s: Void = loadAwareness()
        _ = await (a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p, q, r, s)
        for threadId in loadedThreads.union([selectedThreadId]) { await loadMessages(threadId) }
    }

    func loadStatus() async { do { status = try await api.status() } catch { report(error) } }
    func loadThreads() async {
        do { threads = []; for thread in try await api.threads() { upsert(thread: thread) } } catch { report(error) }
    }
    func loadApprovals(status: String? = "pending") async {
        do { for approval in try await api.approvals(status: status).items.reversed() { upsert(approval: approval) } } catch { report(error) }
    }
    func loadInputs() async { do { inputs = try await api.inputs() } catch { report(error) } }
    func loadGoals(status: String? = nil, kind: String? = nil) async { do { goals = try await api.goals(status: status, kind: kind) } catch { report(error) } }
    func loadGoalRuns(goalId: String) async { do { goalRuns[goalId] = try await api.goalRuns(goalId: goalId).items } catch { report(error) } }
    func loadIdeas(status: String? = "new") async { do { ideas = try await api.ideas(status: status).items } catch { report(error) } }
    func loadArtifacts() async {
        do { artifacts = try await api.artifacts().items } catch { report(error) }
        // dev shortcut MAEVE_ARTIFACT=<id>: open that artifact's viewer once (screenshots/tests)
        if presentedArtifact == nil, let id = Credentials.setting("MAEVE_ARTIFACT") { presentedArtifact = artifacts.first { $0.id == id } }
    }
    func loadSettings() async { do { settings = try await api.settings() } catch { report(error) } }
    func loadModels() async { do { models = try await api.models() } catch { report(error) } }
    func loadChannels() async { do { channels = try await api.channels() } catch { report(error) } }
    func loadConnectors() async { do { connectors = try await api.connectors() } catch { report(error) } }
    func loadRules() async { do { rules = try await api.rules() } catch { report(error) } }
    func loadDevices() async { do { devices = try await api.devices() } catch { report(error) } }
    func loadSecrets() async { do { secrets = try await api.secrets() } catch { report(error) } }
    func loadMemory() async { do { memoryFiles = try await api.memory() } catch { report(error) } }
    func loadSkills() async { do { skills = try await api.skills() } catch { report(error) } }
    func loadAudit(threadId: String? = nil, goalId: String? = nil) async {
        do { audit = try await api.audit(threadId: threadId, goalId: goalId).items } catch { report(error) }
    }
    func loadBrowser() async { do { browser = try await api.browser() } catch { report(error) } }
    /// Silent on failure: a server from before awareness answers 404.
    func loadAwareness() async { if let now = try? await api.awarenessNow() { awarenessNow = now } }
    /// Silent on failure, like `loadAwareness`.
    func loadAwarenessDay() async { if let day = try? await api.awarenessDay() { awarenessDay = day } }

    /// Newest page of a thread (replaces what events accumulated), oldest first in `messages[threadId]`.
    func loadMessages(_ threadId: String) async {
        do {
            let page = try await api.messages(threadId: threadId)
            messages[threadId] = page.items.reversed()
            messagesHasMore[threadId] = page.hasMore ?? false
            messagesNextBefore[threadId] = page.nextBefore
            loadedThreads.insert(threadId)
        } catch { report(error) }
    }

    func loadOlderMessages(_ threadId: String) async {
        guard messagesHasMore[threadId] == true, let before = messagesNextBefore[threadId] else { return }
        do {
            let page = try await api.messages(threadId: threadId, before: before)
            messages[threadId] = page.items.reversed() + (messages[threadId] ?? [])
            messagesHasMore[threadId] = page.hasMore ?? false
            messagesNextBefore[threadId] = page.nextBefore
        } catch { report(error) }
    }

    // MARK: §6 client events

    /// `user_message` (§6.1): optimistic owner bubble now, the server echo replaces it by `client_id`.
    /// Falls back to `POST /api/threads/:id/messages` while the socket is reconnecting (§3.2).
    @discardableResult
    func sendMessage(_ text: String, threadId: String? = nil, attachments: [AttachmentUpload] = [], replyTo: Message? = nil, intent: Intent? = nil, via: String? = nil, selection: ControlSelection? = nil, recording: String? = nil) async throws -> String? {
        let thread = threadId ?? selectedThreadId
        let clientId = UUID().uuidString.lowercased()
        let body = UserMessageBody(threadId: thread, text: text, clientId: clientId, attachments: attachments.isEmpty ? nil : attachments,
                                   replyToMessageId: replyTo?.id, intent: intent, via: via, selection: selection, recording: recording)
        let quote = replyTo.map { ReplyTo(id: $0.id, preview: String($0.text.prefix(120))) }
        insert(message: .optimistic(clientId: clientId, threadId: thread, text: text, intent: intent, replyTo: quote))
        do {
            if let ws, ws.state == .connected {
                return try await ws.send("user_message", body).result?.messageId
            }
            let message = try await api.postMessage(threadId: thread, body)
            insert(message: message)
            return message.id
        } catch {
            messages[thread]?.removeAll { $0.id == clientId }
            throw error
        }
    }

    /// `stop` (§6.2).
    @discardableResult
    func stop(threadId: String? = nil, cancelQueued: Bool = true) async throws -> AckResult? {
        let thread = threadId ?? selectedThreadId
        if let ws, ws.state == .connected { return try await ws.send("stop", StopBody(threadId: thread, cancelQueued: cancelQueued)).result }
        let result = try await api.stopThread(thread, cancelQueued: cancelQueued)
        return AckResult(messageId: nil, cancelledPending: result.cancelledPending, droppedQueued: nil, stillQueued: nil, approval: nil)
    }

    /// "Send now" on a queued message: the reply in progress stops and the queue goes on (`stop` keeping the queue).
    func sendNow(threadId: String) async throws { try await stop(threadId: threadId, cancelQueued: false) }

    /// `approval_decision` (§6.3): `allow_once`, `allow_scope` (scope from `offer`), or `deny` with an optional note.
    @discardableResult
    func decide(_ approvalId: String, _ decision: DecisionKind, scope: Scope? = nil, note: String? = nil, draft: Draft? = nil) async throws -> Approval? {
        let body = ApprovalDecisionBody(approvalId: approvalId, decision: decision, scope: scope, note: note, draft: draft)
        if let ws, ws.state == .connected { return try await ws.send("approval_decision", body).result?.approval }
        let approval = try await api.decide(approvalId: approvalId, body)
        upsert(approval: approval)
        return approval
    }

    // MARK: §3.2–3.3 Threads and messages

    @discardableResult
    func createThread(title: String? = nil, goalId: String? = nil, select open: Bool = true) async throws -> ChatThread {
        let thread = try await api.createThread(title: title, goalId: goalId)
        upsert(thread: thread)
        if open { select(thread: thread.id) }
        return thread
    }
    func patchThread(_ id: String, title: String? = nil, pinned: Bool? = nil, archived: Bool? = nil) async throws {
        upsert(thread: try await api.patchThread(id, title: title, pinned: pinned, archived: archived))
    }
    func deleteThread(_ id: String) async throws { try await api.deleteThread(id) }
    func clearTaint(_ threadId: String) async throws { upsert(thread: try await api.clearTaint(threadId: threadId)) }
    func react(_ message: Message, _ reaction: Reaction?) async throws { insert(message: try await api.setReaction(messageId: message.id, reaction)) }
    func cardAction(_ message: Message, _ action: CardActionId) async throws { insert(message: try await api.cardAction(messageId: message.id, action)) }
    func deleteMessage(_ message: Message) async throws { try await api.deleteMessage(message.id) }
    func undo(_ approval: Approval) async throws { _ = try await api.undo(approvalId: approval.id) }

    // MARK: §3.5 Rules

    func deleteRule(_ id: String) async throws { try await api.deleteRule(id) }
    func deleteAllRules() async throws { try await api.deleteAllRules() }

    // MARK: §3.7 Goals

    @discardableResult
    func createGoal(_ body: CreateGoalBody) async throws -> Goal { let goal = try await api.createGoal(body); upsert(goal: goal); return goal }
    func patchGoal(_ id: String, _ body: PatchGoalBody) async throws { upsert(goal: try await api.patchGoal(id, body)) }
    func deleteGoal(_ id: String) async throws { try await api.deleteGoal(id) }
    @discardableResult
    func runGoal(_ id: String) async throws -> GoalRun { let run = try await api.runGoal(id); upsert(run: run); return run }
    func stopGoalRun(goalId: String, runId: String) async throws { upsert(run: try await api.stopGoalRun(goalId: goalId, runId: runId)) }

    // MARK: §3.8 Ideas

    func generateIdeas() async throws { _ = try await api.generateIdeas() }
    func doIdea(_ idea: Idea, threadId: String? = nil, prompt: String? = nil) async throws {
        let result = try await api.doIdea(idea.id, threadId: threadId, prompt: prompt)
        if let index = ideas.firstIndex(where: { $0.id == idea.id }) { ideas[index] = result.idea }
        select(thread: threadId ?? "main")
    }
    func dismissIdea(_ idea: Idea, reason: DismissReason? = nil) async throws {
        let updated = try await api.dismissIdea(idea.id, reason: reason)
        if let index = ideas.firstIndex(where: { $0.id == idea.id }) { ideas[index] = updated }
    }

    // MARK: §3.9 Artifacts

    func patchArtifact(_ id: String, title: String? = nil, pinned: Bool? = nil) async throws { upsert(artifact: try await api.patchArtifact(id, title: title, pinned: pinned)) }
    func deleteArtifact(_ id: String) async throws { try await api.deleteArtifact(id) }
    func restoreArtifact(_ id: String, ts: Date) async throws { upsert(artifact: try await api.restoreArtifact(id, ts: ts)) }
    /// Ticketed URL for web views and "Open in browser" (§4); never share it — share files instead (SPEC §4.9).
    func artifactTicketURL(_ id: String) async throws -> URL {
        guard let url = URL(string: try await api.artifactTicket(id).url) else { throw APIError.badResponse }
        return url
    }

    // MARK: §3.10 Memory

    func saveMemory(_ name: String, content: String) async throws {
        let file = try await api.putMemory(name, content: content)
        if let index = memoryFiles.firstIndex(where: { $0.name == file.name }) { memoryFiles[index] = file } else { memoryFiles.append(file) }
    }
    /// Onboarding's "Your name" → the `- Name:` line of memory/profile.md (the template's placeholder until then), so Maeve knows her
    /// owner from day one: meetings recognise the owner as the speaker with this name.
    func saveOwnerName(_ name: String) async throws {
        let profile = try await api.memoryFile("profile").content
        try await saveMemory("profile", content: Self.profile(profile, name: name, on: Date.now.formatted(.iso8601.year().month().day())))
    }
    /// `text` with its `- Name:` line set to `name` (replaced if there is one, else added under the title and its "> …" description).
    nonisolated static func profile(_ text: String, name: String, on day: String) -> String {
        let line = "- Name: \(name.replacingOccurrences(of: "\n", with: " ")) (\(day))"
        var lines = text.components(separatedBy: "\n")
        if let i = lines.firstIndex(where: { $0.hasPrefix("- Name:") }) {
            lines[i] = line
        } else {
            var at = lines.lastIndex(where: { $0.hasPrefix("#") || $0.hasPrefix(">") }).map { $0 + 1 } ?? 0
            if at < lines.count, lines[at].isEmpty { at += 1 }
            lines.insert(line, at: at)
        }
        return lines.joined(separator: "\n")
    }
    func restoreMemory(_ name: String, id: String) async throws { _ = try await api.restoreMemory(name, id: id) }
    func importMemory(text: String? = nil, file: ImportFile? = nil) async throws { _ = try await api.importMemory(text: text, file: file) }

    // MARK: §3.11 Settings

    func updateSettings(_ patch: SettingsPatch) async throws { settings = try await api.patchSettings(patch) }
    func updateSettings(_ full: MaeveSettings) async throws { settings = try await api.patchSettings(full) }

    // MARK: Awareness

    /// Pause until `until`, or resume with `nil`. Sends the whole `awareness` object (`null` clears `paused_until`).
    func pauseAwareness(until: Date?) async throws {
        try await updateAwareness { $0.pausedUntil = until }
        await loadAwareness()
    }
    /// Edits `settings.awareness` and PATCHes the whole object. The local copy changes first, so two quick edits never undo each other.
    func updateAwareness(_ edit: (inout AwarenessSettings) -> Void) async throws {
        guard var awareness = settings?.awareness else { return }
        edit(&awareness)
        settings?.awareness = awareness
        var patch = SettingsPatch()
        patch.awareness = awareness
        do { try await updateSettings(patch) } catch {
            await loadSettings()   // back to what the server has
            throw error
        }
    }
    /// At most 3; replaces today's list.
    func setIntentions(_ items: [String]) async throws {
        _ = try await api.putIntentions(items: items)
        await loadAwarenessDay()
    }
    func startFocus(title: String, minutes: Int) async throws { _ = try await api.startFocus(title: title, minutes: minutes); await loadAwareness() }
    func endFocus() async throws { _ = try await api.endFocus(); await loadAwareness() }

    // MARK: §3.12 Connectors

    func createConnector(_ body: CreateConnectorBody) async throws -> Connector { try await api.createConnector(body) }
    func patchConnector(_ name: String, _ body: PatchConnectorBody) async throws -> Connector { try await api.patchConnector(name, body) }
    func setConnectorEnabled(_ name: String, _ enabled: Bool) async throws { _ = try await api.patchConnector(name, PatchConnectorBody(enabled: enabled)) }
    func deleteConnector(_ name: String) async throws { try await api.deleteConnector(name) }
    func testConnector(_ name: String) async throws -> ConnectorTestResult { try await api.testConnector(name) }
    func reconnectConnector(_ name: String) async throws -> ReconnectResult { try await api.reconnectConnector(name) }

    // MARK: §3.13 Browser

    func openBrowser() async throws { browser = try await api.openBrowser() }
    func browserTakeover(driving: Bool) async throws { browser = try await api.browserTakeover(driving: driving) }
    func browserStop(threadId: String? = nil) async throws { browser = try await api.browserStop(threadId: threadId ?? selectedThreadId) }

    // MARK: §3.14 Channels

    func linkWhatsApp() async throws { _ = try await api.linkWhatsApp() }
    func patchWhatsApp(_ body: PatchChannelBody) async throws { _ = try await api.patchWhatsApp(body) }
    func unlinkWhatsApp() async throws { try await api.unlinkWhatsApp() }

    // MARK: §3.15 Secrets

    func putSecret(_ name: String, value: String, agentMayUse: Bool? = nil) async throws { _ = try await api.putSecret(name, value: value, agentMayUse: agentMayUse) }
    func setSecretAgentMayUse(_ name: String, _ allowed: Bool) async throws { _ = try await api.patchSecret(name, agentMayUse: allowed) }
    func deleteSecret(_ name: String) async throws { try await api.deleteSecret(name) }

    // MARK: §3.16 Inputs

    func submitInput(_ id: String, values: [String: String]) async throws { upsert(input: try await api.submitInput(id, values: values)) }
    func cancelInput(_ id: String) async throws { upsert(input: try await api.cancelInput(id)) }

    // MARK: §3.18–3.20 Search, data, diagnostics, files

    func search(_ query: String, scope: SearchScope = .all) async throws -> SearchResults { try await api.search(query, scope: scope) }
    func exportData() async throws -> Data { try await api.exportData() }
    func resetData(what: String) async throws -> DataResetResult { try await api.resetData(what: what) }
    func diagnostics() async throws -> Data { try await api.diagnostics() }
    func files(path: String) async throws -> FilesListing { try await api.files(path: path) }
    func media() async throws -> [MediaItem] { try await api.media() }

    // MARK: §2 Devices and pairing

    func createPairingCode() async throws -> PairingCode { try await api.createPairingCode() }
    func deleteDevice(_ id: String) async throws { try await api.deleteDevice(id) }

    /// iOS onboarding (§10.8): `GET /health` on the chosen Mac, `POST /pair`, then persist and connect.
    func pair(host: String, port: UInt16 = 7777, code: String, deviceName: String) async throws {
        // Trust on first use: read the certificate the Mac presents, and only continue if it is the one the Mac reports.
        let probe = APIClient(endpoint: ServerEndpoint(host: host, port: port, token: ""), trustOnFirstUse: true)
        let health = try await probe.health()
        guard let seen = probe.trust.observedSpki ?? (ServerTrust.isLoopback(host) ? ServerTrust.pinBytes(health.tlsSpkiSha256 ?? "") : nil),
              let reported = health.tlsSpkiSha256.flatMap(ServerTrust.pinBytes), seen == reported else {
            throw PairingTrustError()
        }
        let client = APIClient(endpoint: ServerEndpoint(host: host, port: port, token: "", serverId: health.serverId, tlsSpkiSha256: health.tlsSpkiSha256))
        let response = try await client.pair(code: code, name: deviceName, platform: .ios)
        try adoptPairing(response, host: host)
    }
}

/// The certificate presented during pairing did not match the fingerprint the Mac reported.
struct PairingTrustError: LocalizedError {
    var errorDescription: String? { "This Mac's security certificate didn't match what it reported, so pairing stopped. Make sure you're on your own Wi-Fi and try again." }
}
