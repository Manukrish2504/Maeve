import Foundation
import Observation

/// All app state in one `@Observable` object. Every PROTOCOL §7 event mutates it (AppModel+Events.swift) and every §6
/// client event / §2–§3 REST call is an action on it (AppModel+Actions.swift). Views read it via `@Environment(AppModel.self)`.
@MainActor
@Observable
final class AppModel {
    // MARK: Connection

    /// Set by `use(_:)`; AppModel+Hosts also updates its address lists in place (no reconnect).
    var endpoint: ServerEndpoint?
    /// REST client for the current endpoint (a placeholder without a token before pairing — calls fail with 401).
    private(set) var api: APIClient
    private(set) var ws: WSClient?
    var hello: Hello?
    /// True between `hello` and `replay.done`.
    var replaying = false
    /// False until the first `hello` of this connection identity triggered the HTTP fetch of all state.
    var fetchedOnce = false
    var hasCredentials: Bool { endpoint != nil }
    var connectionState: WSClient.State { ws?.state ?? .disconnected }
    /// The server closed our socket with 4001: this device's token was revoked, pair again.
    var tokenRevoked: Bool { ws?.closeCode == 4001 }
    /// Last client-side failure worth showing (HTTP/transport), cleared by the next success.
    var lastClientError: String?

    // MARK: Server-owned state (PROTOCOL §3 objects, kept current by §7 events)

    var status: ServerStatus? { didSet { adoptRemoteHosts() } }   // SPEC §4.17: learn the Mac's Tailscale addresses
    var threads: [ChatThread] = []
    /// Thread id → messages, oldest first.
    var messages: [String: [Message]] = [:]
    /// Threads whose history page has been fetched (events alone leave a partial list).
    var loadedThreads: Set<String> = []
    var messagesHasMore: [String: Bool] = [:]
    var messagesNextBefore: [String: String] = [:]
    /// Thread id → newest activity with a non-null line (the tool-activity line under the mascot, SPEC §4.4).
    var activity: [String: ActivityEvent] = [:]
    /// SPEC §4.23: threads whose current turn used a `mcp__computer__*` tool (the Mac shows the control capsule while non-empty).
    var computerThreads: Set<String> = []
    /// SPEC §4.24: the latest computer tool was an `iphone_*` one (the capsule says "using your iPhone").
    var computerOnIPhone = false
    /// Thread id → the turn currently running.
    var turns: [String: TurnStarted] = [:]
    var lastTurn: [String: TurnCompleted] = [:]
    var mascot: MascotState = .idle
    var mascotReason: MascotReason?
    /// Bumped when this client should play `celebrate` once (it was viewing `celebrate.thread_id`, SPEC §10).
    var celebrateCount = 0
    /// Every approval seen this session (pending and decided), newest first.
    var approvals: [Approval] = []
    var inputs: [InputRequest] = []
    var goals: [Goal] = []
    /// Goal id → runs, newest first.
    var goalRuns: [String: [GoalRun]] = [:]
    var ideas: [Idea] = []
    var ideasBatch: IdeasBatch?
    var artifacts: [Artifact] = []
    /// Newest first; rows are upserted by id (stable per tool_use_id).
    var audit: [AuditRow] = []
    var settings: MaeveSettings?
    /// `GET /api/models`: the models Settings → General offers.
    var models: [ModelOption] = []
    var connectors: [Connector] = []
    var channels: [Channel] = []
    var devices: [Device] = []
    var secrets: [Secret] = []
    var memoryFiles: [MemoryFile] = []
    var skills: [Skill] = []
    /// "Use in chat" on the Skills tab: text the main composer picks up once ("/skill-name ").
    var skillDraft: String?
    var rules: [Rule] = []
    var browser: BrowserStatus?
    /// `GET /api/awareness/now`, kept current by `awareness.updated`; `nil` from a server without awareness.
    var awarenessNow: AwarenessNow?
    /// `GET /api/awareness/day` for today (Activity → Your day); `nil` from a server without awareness.
    var awarenessDay: AwarenessDay?
    /// `notification` events received this session, newest first (capped at 200).
    var notifications: [MaeveNotification] = []
    /// iOS: this phone's APNs device token, and whether the server stored it (`POST /api/devices/push-token`).
    var pushToken: String?
    var pushTokenRegistered = false
    /// Latest `server.status` (rate limit, auth, shutdown, …) for the banner.
    var serverNotice: ServerStatusNotice?
    /// Latest `error` event.
    var lastError: ServerError?

    // MARK: UI state

    var selectedTab: AppTab = .chat
    var selectedThreadId = "main"
    private(set) var isForeground = true
    /// What the server was told we are looking at (`viewing`, PROTOCOL §6.4).
    private(set) var viewingThreadId: String?
    var isSearchPresented = false
    var isCallPresented = false
    var isShortcutsPresented = false
    /// Mac chats sidebar beside the chat (the "≡ Chats" capsule toggles it); remembered across launches.
    var isChatsSidebarOpen = UserDefaults.standard.object(forKey: "chat.sidebarOpen") as? Bool ?? true {
        didSet { UserDefaults.standard.set(isChatsSidebarOpen, forKey: "chat.sidebarOpen") }
    }
    /// The status panel (Mac: right column in RootView; iOS: sheet). The chat header avatar toggles it.
    var isStatusPanelOpen = Credentials.setting("MAEVE_STATUS_PANEL") == "1"   // dev shortcut: open at launch for screenshots
    /// Artifact open in the viewer (SPEC §4.9): Mac split panel beside the tab content (`.artifactSplitPanel(for:)`), iOS push.
    /// Set by the chat artifact card and by Library; `nil` closes it.
    var presentedArtifact: Artifact?
    /// Where a tapped notification wants to go; the destination feature consumes and clears it.
    var deepLink: CardRef?
    /// Text a card's Reply action wants in the composer (ChatComposer takes it, focuses the field, clears this).
    var composerPrefill: String?
    /// A ⌘K / search hit: ChatView scrolls to this message once it is on screen, then clears it (SPEC §4.21).
    var scrollToMessageId: String?

    // MARK: Derived

    var pendingApprovals: [Approval] { approvals.filter { $0.status == .pending } }
    var pendingInputs: [InputRequest] { inputs.filter { $0.status == .pending } }
    var agentName: String { settings?.agentName ?? "Maeve" }
    /// The chat model in use (`status.model`), as its label when known.
    var activeModelLabel: String? { modelLabel(status?.model) }
    func modelLabel(_ id: String?) -> String? { id.map { id in models.first { $0.id == id }?.label ?? id } }
    /// Set only while the chosen chat model is not the default (the chat header's thin label).
    var nonDefaultModelLabel: String? {
        guard let id = settings?.model, models.first(where: \.isDefault)?.id != id else { return nil }
        return modelLabel(id)
    }
    var mainThread: ChatThread? { threads.first { $0.id == "main" } }
    var activityLine: String? { activity[selectedThreadId]?.line }
    func thread(_ id: String) -> ChatThread? { threads.first { $0.id == id } }
    func messages(in threadId: String) -> [Message] { messages[threadId] ?? [] }
    /// Owner messages sent while a reply runs, after the ones it is answering (SPEC §4.2 "queued, never dropped"): the chat and
    /// Maeve Control mark them and offer "Send now".
    func queuedMessages(in threadId: String) -> [Message] {
        guard let turn = turns[threadId] else { return [] }
        let ids = Set(turn.ownerMessageIds ?? [])
        let list = messages(in: threadId)
        guard let last = list.lastIndex(where: { ids.contains($0.id) }) else { return [] }
        return list[(last + 1)...].filter { $0.role == .owner }
    }

    init() {
        let loaded = Credentials.load()
        endpoint = loaded
        api = APIClient(endpoint: loaded ?? .placeholder)
        if let raw = Credentials.setting("MAEVE_TAB"), let tab = AppTab(rawValue: raw) { selectedTab = tab }  // dev shortcut: initial tab for screenshots/tests
        if let thread = Credentials.setting("MAEVE_THREAD") { selectedThreadId = thread }  // dev shortcut: initial thread
        #if os(macOS)
        DevSnapshot.scheduleIfRequested(model: self)
        ComputerOverlay.shared.start(model: self)
        MaeveControl.shared.start(model: self)
        AwarenessSensor.shared.start(model: self)
        CalendarFeed.shared.start(model: self)
        Task { self.start() }   // Maeve runs with no window open (login item, window closed) for the sensor and the menu bar: connect anyway, not only from RootView
        #else
        if Credentials.setting("MAEVE_SEARCH") != nil { isSearchPresented = true }  // dev shortcut: open search
        HostMonitor.shared.start(model: self)   // SPEC §4.17: pick LAN / Bonjour / Tailscale address, follow network changes
        #endif
        NotificationDelegate.shared.onOpen = { [weak self] ref, threadId in self?.open(ref, threadId: threadId) }
        NotificationDelegate.shared.onNudgeFeedback = { [weak self] id, useful in _ = try? await self?.api.nudgeFeedback(id, useful: useful) }
        NotificationDelegate.shared.onPushToken = { [weak self] token in self?.pushToken = token; self?.registerPushToken() }
    }

    // MARK: Lifecycle

    /// Called once from RootView: connects when credentials exist (Mac: config.json; iOS: pairing; tests: MAEVE_SERVER_URL).
    func start() {
        guard ws == nil, let endpoint else { return }
        use(endpoint)
    }

    /// Re-read credentials (after onboarding wrote config.json or the dev shortcut defaults) and connect.
    func reloadCredentials() {
        if let endpoint = Credentials.load() { use(endpoint) }
    }

    /// Switch to a server identity: rebuild the REST client, reconnect the socket, refetch everything.
    func use(_ endpoint: ServerEndpoint) {
        self.endpoint = endpoint
        api = APIClient(endpoint: endpoint)
        ws?.disconnect()
        let socket = WSClient(endpoint: endpoint, session: api.session)
        socket.onFrame = { [weak self] frame in self?.apply(frame) }
        ws = socket
        fetchedOnce = false
        socket.connect()
        if Credentials.setting("MAEVE_NO_PROMPTS") == nil { Task { _ = await NotificationDelegate.shared.requestAuthorization() } }
        #if os(macOS)
        Task { await startServerIfNeeded() }
        #endif
    }

    /// Pairing succeeded (iOS, PROTOCOL §10.8): persist token + pin + host, then connect.
    func adoptPairing(_ response: PairResponse, host: String) throws {
        let bonjour = response.server.host.flatMap { $0.isEmpty || $0.contains(".") ? nil : "\($0).local" }   // SPEC §4.17: Bonjour name too
        let endpoint = ServerEndpoint(host: host, port: UInt16(response.server.port), token: response.token,
                                      serverId: response.server.serverId, tlsSpkiSha256: response.server.tlsSpkiSha256,
                                      hosts: [host] + [bonjour].compactMap { $0 }, remoteHosts: response.server.hosts ?? [])
        try Credentials.save(endpoint)
        use(endpoint)
    }

    /// "Forget this Mac": revoke our device (best effort), wipe local credentials and every cached object.
    func forget() async {
        if let id = hello?.device.id, id != "mac" { try? await api.deleteDevice(id) }
        Credentials.forget()
        ws?.disconnect()
        ws = nil
        endpoint = nil
        api = APIClient(endpoint: .placeholder)
        hello = nil
        status = nil; threads = []; messages = [:]; loadedThreads = []; messagesHasMore = [:]; messagesNextBefore = [:]
        activity = [:]; turns = [:]; lastTurn = [:]; approvals = []; inputs = []; goals = []; goalRuns = [:]; ideas = []; ideasBatch = nil
        artifacts = []; audit = []; settings = nil; connectors = []; channels = []; devices = []; secrets = []; memoryFiles = []; skills = []
        rules = []; browser = nil; awarenessNow = nil; awarenessDay = nil; notifications = []; serverNotice = nil; lastError = nil
    }

    func reconnect() { ws?.reconnectNow() }

    // MARK: Foreground and viewing (PROTOCOL §6.4, SPEC §12)

    func setForeground(_ active: Bool) {
        isForeground = active
        if active { ws?.reconnectNow() }
        sendViewing()
    }

    func select(tab: AppTab) {
        selectedTab = tab
        sendViewing()
    }

    func select(thread id: String) {
        selectedThreadId = id
        selectedTab = .chat
        sendViewing()
        if !loadedThreads.contains(id) { Task { await loadMessages(id) } }
    }

    /// Tells the server which thread this device is looking at; `nil` when backgrounded or off the Chat tab.
    func sendViewing() {
        let thread: String? = isForeground && selectedTab == .chat ? selectedThreadId : nil
        viewingThreadId = thread
        guard let ws, ws.state == .connected else { return }
        Task { _ = try? await ws.send("viewing", ViewingBody(threadId: thread, tab: isForeground ? selectedTab.rawValue : nil)) }
    }

    /// Notification tap / status-card ref → the right tab; the feature reads `deepLink`.
    func open(_ ref: CardRef, threadId: String?) {
        deepLink = ref
        if let thread = ref.threadId { select(thread: thread) }
        else if ref.approvalId != nil || ref.inputId != nil { select(tab: .activity) }
        else if ref.goalId != nil { select(tab: .goals) }
        else if ref.ideaId != nil { select(tab: .ideas) }
        else if ref.artifactId != nil { select(tab: .library) }
        else if ref.channel != nil || ref.path != nil { select(tab: .settings) }   // memory/CLAUDE paths → Memory editor (PROTOCOL §8.3)
        else { select(thread: threadId ?? "main") }
    }

    /// Search result (SPEC §4.21): open the thread and scroll to the message, paging history back until it is loaded.
    func open(messageId: String, in threadId: String) async {
        selectedThreadId = threadId
        selectedTab = .chat
        sendViewing()
        if !loadedThreads.contains(threadId) { await loadMessages(threadId) }
        var pages = 0   // ponytail: 10 pages (500 messages) back is plenty for a palette hit; a deeper hit just opens the thread
        while index(of: messageId, in: threadId) == nil, messagesHasMore[threadId] == true, pages < 10 {
            await loadOlderMessages(threadId)
            pages += 1
        }
        scrollToMessageId = messageId
    }

    func report(_ error: any Error) {
        lastClientError = error.localizedDescription
        Toasts.shared.show(error.localizedDescription, .error)
        NSLog("Maeve: %@", String(describing: error))
    }

    #if os(macOS)
    /// SPEC §4.19: start Maeve Core if `GET /health` fails at launch — launchd first, then `bun run` in the recorded checkout.
    func startServerIfNeeded() async {
        guard (try? await api.health()) == nil else { return }
        let launchctl = Process()
        launchctl.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        launchctl.arguments = ["kickstart", "-k", "gui/\(getuid())/com.manushresth.maeve.core"]
        var started = false
        do {
            try launchctl.run()
            launchctl.waitUntilExit()
            started = launchctl.terminationStatus == 0
        } catch {}
        guard !started, let repo = UserDefaults.standard.string(forKey: "repo.path") else { return }
        let bun = Process()
        bun.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        bun.arguments = ["bun", "run", "src/index.ts"]
        bun.currentDirectoryURL = URL(fileURLWithPath: repo).appendingPathComponent("server")
        try? bun.run()
    }
    #endif
}
