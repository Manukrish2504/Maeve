import SwiftUI

/// The Chat tab (SPEC §4.1–4.8, §4.21 in-thread search, §4.22 Call button; docs/design/REDESIGN.md): a floating header
/// (≡ Chats capsule, centred avatar + name that toggles the status panel with the thinking line under it, Find + Call),
/// taint banner, background-approval pill, the message list in a centred 720 pt column with grouped bubbles and cards,
/// the new-messages pill, empty state with starters, the floating composer, read-aloud of completed bubbles, the product
/// details panel (Mac) / sheet (iOS) and the artifact split panel (Mac) / push (iOS).
struct ChatView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var session = ChatSession()
    @State private var showThreads = false
    @State private var showSearch = false
    @State private var dropTargeted = false
    @FocusState private var searchFocused: Bool
    @State private var loadFailed = false
    @State private var nearBottom = true
    /// New rows that arrived while the owner was scrolled up (the "N messages" pill).
    @State private var unseen = 0
    @State private var spoken: Set<String> = []
    @State private var appearedAt = Date.now
    /// Message ids already on screen for this thread; anything newer that lands at the end animates in.
    @State private var known: Set<String> = []
    @State private var knownThread: String?

    private var threadId: String { model.selectedThreadId }
    private var thread: ChatThread? { model.thread(threadId) }
    private var messages: [Message] { model.messages(in: threadId) }
    private var visible: [Message] {
        let query = session.search.trimmingCharacters(in: .whitespaces)
        guard !query.isEmpty else { return messages }
        return messages.filter { $0.text.localizedCaseInsensitiveContains(query) }
    }
    private var loaded: Bool { model.loadedThreads.contains(threadId) }
    private var running: Bool { thread?.state == .running || model.turns[threadId] != nil }
    private var voiceIdentifier: String? {
        #if os(macOS)
        model.settings?.readAloudVoice.mac
        #else
        model.settings?.readAloudVoice.ios
        #endif
    }
    /// Background approvals pending in `main` → "N goals need you — Review" (SPEC §4.6).
    private var backgroundGoals: Int {
        Set(model.pendingApprovals.filter(\.background).map { $0.goalId ?? $0.id }).count
    }
    private var completionKey: [String] { messages.map { "\($0.id)|\($0.status.rawValue)" } }

    var body: some View {
        HStack(spacing: 0) {
            #if os(macOS)
            if model.isChatsSidebarOpen, model.presentedArtifact == nil {   // the artifact panel takes the thread list's room
                ChatThreadSwitcher().frame(width: MaeveLayout.sidebarWidth)
                    .transition(.move(edge: .leading).combined(with: .opacity))
                Rectangle().fill(MaeveColor.hairline).frame(width: 1)
            }
            #endif
            column
            #if os(macOS)
            if let product = session.product {
                Rectangle().fill(MaeveColor.hairline).frame(width: 1)
                ChatProductDetails(selection: product) { session.product = nil }.frame(width: 380)
            }
            #endif
        }
        .animation(Motion.respecting(reduceMotion), value: model.isChatsSidebarOpen)
        .background { MaeveBackdrop() }
        .artifactSplitPanel(for: .chat)
        .navigationTitle(thread?.kind == .main || thread == nil ? model.agentName : (thread?.title ?? "Chat"))
        #if os(iOS)
        .toolbar(.hidden, for: .navigationBar)
        .maeveSheet(isPresented: $showThreads) {
            NavigationStack {
                ChatThreadSwitcher { showThreads = false }
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { showThreads = false } } }
            }
        }
        .maeveSheet(item: Bindable(session).product) { product in ChatProductDetails(selection: product) { session.product = nil } }
        .fullScreenCover(item: Bindable(session).lightbox) { item in ChatLightbox(item: item) }
        #else
        .toolbar(removing: .title)
        .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
        .maeveSheet(item: Bindable(session).lightbox) { item in ChatLightbox(item: item) }
        #endif
        .environment(session)
        .task(id: threadId) { await load() }
        .task { if Credentials.setting("MAEVE_CALL") == "1" { model.isCallPresented = true } }   // dev shortcut: open call mode for screenshots
        .onChange(of: completionKey) { _, _ in autoRead() }
        .onChange(of: messages.map(\.id)) { _, ids in
            guard knownThread == threadId else { return }
            // Rows that arrived live while the owner is scrolled up feed the "N messages" pill (never history pages or replay).
            let fresh = messages.filter { !known.contains($0.id) && isLive($0) }.count
            if !nearBottom, fresh > 0 { unseen += fresh }
            known.formUnion(ids)
        }
        .onChange(of: model.deepLink?.messageId) { _, id in
            guard let id else { return }
            session.scrollTarget = id
            model.deepLink = nil
        }
        .onChange(of: model.scrollToMessageId, initial: true) { _, id in   // ⌘K hit (SPEC §4.21)
            guard let id else { return }
            session.scrollTarget = id
            model.scrollToMessageId = nil
        }
        .onChange(of: showSearch) { _, shown in if !shown { session.search = "" } }
    }

    // MARK: Column

    private var column: some View {
        list
            .safeAreaInset(edge: .top, spacing: 0) { topChrome }
            .safeAreaInset(edge: .bottom, spacing: 0) { bottomChrome }
            .frame(maxWidth: .infinity)
            // Files can be dropped anywhere on the chat, not only on the message box.
            .dropDestination(for: URL.self) { urls, _ in session.dropped = urls; return !urls.isEmpty } isTargeted: { dropTargeted = $0 }
            .overlay {
                if dropTargeted {
                    VStack(spacing: MaeveSpace.s) {
                        Image(systemName: "arrow.down.doc").font(.system(size: 30, weight: .light))
                        Text("Drop to attach").font(MaeveFont.label)
                    }
                    .foregroundStyle(MaeveColor.textPrimary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(MaeveColor.surface.opacity(0.88))
                    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(MaeveColor.textTertiary, style: StrokeStyle(lineWidth: 1.5, dash: [7, 5])).padding(MaeveSpace.m))
                    .allowsHitTesting(false)
                    .transition(.opacity)
                }
            }
            .animation(Motion.respecting(reduceMotion, .easeOut(duration: 0.12)), value: dropTargeted)
    }

    /// Floating header + banners. No bar: the list scrolls under a soft fade of the surface colour.
    private var topChrome: some View {
        VStack(spacing: MaeveSpace.s) {
            header
            Group {
                if thread?.tainted == true { taintBanner }
                if threadId == "main", backgroundGoals > 0 { backgroundPill }
                if showSearch { searchBar.transition(.move(edge: .top).combined(with: .opacity)) }
            }
            .frame(maxWidth: MaeveLayout.messageColumn)
            .padding(.horizontal, MaeveSpace.l)
        }
        .padding(.bottom, MaeveSpace.m)
        .frame(maxWidth: .infinity)
        .background {
            // Frost, not paint: the backdrop's colour carries on to the top of the window, and rows blur away as they scroll under.
            Rectangle().fill(.ultraThinMaterial)
                .padding(.bottom, -Self.headerFade)
                .mask(LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.55), .init(color: .clear, location: 1)],
                                     startPoint: .top, endPoint: .bottom))
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
        .animation(Motion.respecting(reduceMotion, Motion.gentle), value: showSearch)
    }

    /// ≡ Chats (left) · avatar + name + thinking line (centre) · Find / Call (right).
    private var header: some View {
        ZStack(alignment: .top) {
            HStack(spacing: MaeveSpace.s) {
                #if os(macOS)
                Button { model.isChatsSidebarOpen.toggle() } label: {
                    Label("Chats", systemImage: "line.3.horizontal")
                }
                .buttonStyle(.capsule(.raised))
                .help(model.isChatsSidebarOpen ? "Hide chats" : "Show chats")
                .accessibilityLabel("Threads")
                .accessibilityValue(model.isChatsSidebarOpen ? "Shown" : "Hidden")
                #else
                Button("Threads", systemImage: "line.3.horizontal") { showThreads = true }
                    .buttonStyle(.icon(size: 44, filled: true))
                #endif
                Spacer(minLength: 0)
                Button("Find in thread", systemImage: "magnifyingglass") { toggleSearch() }
                    .keyboardShortcut("f")
                    #if os(macOS)
                    .buttonStyle(.icon)
                    .help("Find in thread (⌘F)")
                    #else
                    .buttonStyle(.icon(size: 44, filled: true))
                    #endif
                #if os(macOS)
                Button { model.isCallPresented = true } label: { Label("Call", systemImage: "phone") }
                    .buttonStyle(.capsule(.raised))
                    .accessibilityHint("Starts a voice call with \(model.agentName)")
                #else
                Button("Call", systemImage: "phone") { model.isCallPresented = true }
                    .buttonStyle(.icon(size: 44, filled: true))
                    .accessibilityHint("Starts a voice call with \(model.agentName)")
                #endif
            }
            identity
        }
        .padding(.horizontal, MaeveSpace.l)
        .padding(.top, MaeveSpace.m)
    }

    /// Centred avatar with the capsule name label; tap → status panel. The thinking / activity line sits under it.
    private var identity: some View {
        VStack(spacing: MaeveSpace.xs) {
            Button { withAnimation(Motion.respecting(reduceMotion)) { model.isStatusPanelOpen.toggle() } } label: {
                VStack(spacing: -6) {
                    AvatarBadge(status: model.connectionState == .connected ? nil : MaeveColor.warning)
                    Text(model.agentName)
                        .font(MaeveFont.label)
                        .foregroundStyle(MaeveColor.textPrimary)
                        .padding(.horizontal, 10).padding(.vertical, 3)
                        .background(MaeveColor.surfaceRaised, in: .capsule)
                        .overlay(Capsule().strokeBorder(MaeveColor.hairline))
                        .softShadow(small: true)
                    if let label = model.nonDefaultModelLabel {
                        Text(label)
                            .font(MaeveFont.timestamp)
                            .foregroundStyle(MaeveColor.textTertiary)
                            .padding(.top, MaeveSpace.s)
                            .accessibilityLabel("Model \(label)")
                    }
                }
                .contentShape(.rect)
            }
            .buttonStyle(.pressable)
            .accessibilityLabel("Open \(model.agentName)'s activity")
            .accessibilityValue(model.isStatusPanelOpen ? "Open" : "Closed")
            statusLine
                .frame(height: 18)
                .animation(Motion.respecting(reduceMotion, Motion.gentle), value: statusKind)
        }
        .frame(maxWidth: 360)
    }

    private enum StatusKind: Hashable { case none, waiting, working, reconnecting }

    private var statusKind: StatusKind {
        if thread?.state == .waiting { return .waiting }
        if model.activity[threadId]?.line != nil || running { return .working }
        if model.connectionState != .connected { return .reconnecting }
        return .none
    }

    /// "Waiting for you" / the tool-activity line or the cycling thinking phrase / "Reconnecting…" (SPEC §4.4, D4).
    @ViewBuilder private var statusLine: some View {
        switch statusKind {
        case .waiting:
            Text("Waiting for you").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                .transition(.opacity).accessibilityLabel("Status: Waiting for you")
        case .working:
            ReasoningText(line: activityLine).transition(.opacity)
        case .reconnecting:
            Text("Reconnecting…").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textTertiary)
                .transition(.opacity).accessibilityLabel("Status: Reconnecting…")
        case .none:
            Color.clear
        }
    }

    private var activityLine: String? {
        model.activity[threadId]?.line   // server-computed and friendly (PROTOCOL §9); no sub-agent type prefix
    }

    /// SPEC §6.7: the taint survives the next owner message until "Clear warning".
    private var taintBanner: some View {
        HStack(spacing: MaeveSpace.s) {
            Image(systemName: "exclamationmark.shield.fill").foregroundStyle(MaeveColor.warning).accessibilityHidden(true)
            Text("Something \(model.agentName) read tried to instruct it. Approvals ask more until you clear this.")
                .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textPrimary)
            Spacer(minLength: 0)
            Button("Clear warning") { Task { try? await model.clearTaint(threadId) } }.buttonStyle(.capsule(.secondary))
        }
        .padding(.leading, MaeveSpace.m).padding(.trailing, MaeveSpace.s).padding(.vertical, MaeveSpace.s)
        .background(MaeveColor.warning.opacity(0.12), in: .rect(cornerRadius: MaeveRadius.card, style: .continuous))
    }

    private var backgroundPill: some View {
        Button { model.select(tab: .activity) } label: {
            HStack(spacing: MaeveSpace.s) {
                Image(systemName: "hand.raised.fill").foregroundStyle(MaeveColor.warning).accessibilityHidden(true)
                Text("^[\(backgroundGoals) goal](inflect: true) need you").foregroundStyle(MaeveColor.textPrimary)
                Text("Review").foregroundStyle(MaeveColor.accent)
            }
            .font(MaeveFont.label)
            .padding(.horizontal, 14).padding(.vertical, 7)
            .background(MaeveColor.surfaceRaised, in: .capsule)
            .overlay(Capsule().strokeBorder(MaeveColor.hairline))
            .softShadow(small: true)
        }
        .buttonStyle(.pressable)
        .accessibilityLabel("\(backgroundGoals) goals need you. Review")
    }

    private var searchBar: some View {
        HStack(spacing: MaeveSpace.s) {
            Image(systemName: "magnifyingglass").foregroundStyle(MaeveColor.textSecondary)
            TextField("Search this thread", text: Bindable(session).search)
                .textFieldStyle(.plain)
                .font(MaeveFont.body)
                .foregroundStyle(MaeveColor.textPrimary)
                .focused($searchFocused)
                .onSubmit { if let last = visible.last { session.scrollTarget = last.id } }
                #if os(macOS)
                .onExitCommand { showSearch = false }
                #endif
                .accessibilityLabel("Search this thread")
            if !session.search.isEmpty {
                Text("^[\(visible.count) match](inflect: true)").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
            Button("Close search", systemImage: "xmark.circle.fill") { showSearch = false }
                .labelStyle(.iconOnly).buttonStyle(.pressable).foregroundStyle(MaeveColor.textTertiary)
        }
        .padding(.horizontal, 14).padding(.vertical, 9)
        .searchLens()
    }

    private func toggleSearch() {
        showSearch.toggle()
        searchFocused = showSearch
    }

    // MARK: Composer + pill

    /// The floating composer; the new-messages pill (or the plain scroll-to-latest button) sits behind it and slides up.
    private var bottomChrome: some View {
        ChatComposer(threadId: threadId)
            .background(alignment: .top) {
                ZStack {
                    if unseen > 0 {
                        NewMessagesPill(count: unseen) { session.scrollTarget = "chat-bottom" }
                            .transition(reduceMotion ? .opacity : NewMessagesPill.transition)
                    } else if !nearBottom {
                        Button("Scroll to latest", systemImage: "arrow.down") { session.scrollTarget = "chat-bottom" }
                            .buttonStyle(.icon(size: 36, filled: true))
                            .transition(.opacity)
                    }
                }
                .alignmentGuide(.top) { $0[.bottom] + MaeveSpace.s }
                .animation(Motion.respecting(reduceMotion), value: unseen > 0)
                .animation(Motion.gentle, value: nearBottom)
            }
            .frame(maxWidth: MaeveLayout.messageColumn)
            .padding(.horizontal, MaeveSpace.l)
            .padding(.bottom, MaeveSpace.m)
            .frame(maxWidth: .infinity)
            .background {
                Rectangle().fill(.ultraThinMaterial)
                    .padding(.top, -MaeveSpace.xl)
                    .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.4)], startPoint: .top, endPoint: .bottom))
                    .ignoresSafeArea(edges: .bottom)
                    .allowsHitTesting(false)
            }
    }

    // MARK: List

    private var list: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    if model.messagesHasMore[threadId] == true, session.search.isEmpty {
                        Button("Load earlier messages") { Task { await model.loadOlderMessages(threadId) } }
                            .buttonStyle(.capsule(.secondary)).frame(maxWidth: .infinity).padding(.vertical, MaeveSpace.s)
                    }
                    if visible.isEmpty {
                        placeholder
                    }
                    ForEach(rows(visible)) { row in
                        ChatMessageRow(row: row)
                            .id(row.id)
                            .transition(isLive(row.message) ? Motion.appear(reduceMotion: reduceMotion) : .identity)
                    }
                    Color.clear.frame(height: 1).id("chat-bottom")
                }
                .frame(maxWidth: MaeveLayout.messageColumn)
                .padding(.horizontal, MaeveSpace.l).padding(.vertical, MaeveSpace.s)
                .frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom)
            .scrollIndicators(.never)   // scrolls by trackpad/wheel; no bar even with "Show scroll bars: Always"
            .scrollDismissesKeyboard(.interactively)
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentOffset.y + geometry.containerSize.height >= geometry.contentSize.height - geometry.containerSize.height
            } action: { _, near in
                nearBottom = near
                if near { unseen = 0 }
            }
            .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { old, new in
                // lazy rows and late-loading images grow the content after the first layout: stay pinned to the end
                if new > old, nearBottom { scrollToBottom(proxy) }
            }
            .onChange(of: messages.count) { _, _ in
                if nearBottom { scrollToBottom(proxy) }
            }
            .onChange(of: messages.last?.text.count) { _, _ in
                if nearBottom { scrollToBottom(proxy) }
            }
            .onChange(of: session.scrollTarget, initial: true) { _, target in   // initial: a link that opens another chat
                guard let target else { return }
                withAnimation(Motion.respecting(reduceMotion)) { proxy.scrollTo(target, anchor: target == "chat-bottom" ? .bottom : .center) }
                session.scrollTarget = nil
            }
        }
        // one scroll view per chat: this view serves every chat, and a long chat's offset carried into a short one showed
        // an empty page (until relaunch); a fresh one opens at the bottom
        .id(threadId)
    }

    @ViewBuilder private var placeholder: some View {
        if !loaded, loadFailed {
            VStack(spacing: MaeveSpace.m) {
                Text("Couldn't load messages").font(MaeveFont.body).foregroundStyle(MaeveColor.danger)
                Button("Reload") { Task { await load() } }.buttonStyle(.capsule(.secondary))
            }
            .frame(maxWidth: .infinity).padding(.top, 48)
        } else if !loaded {
            ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(.top, 48)
        } else if !session.search.isEmpty {
            Text("No matches").font(MaeveFont.body).foregroundStyle(MaeveColor.textSecondary).frame(maxWidth: .infinity).padding(.top, 48)
        } else {
            ChatEmptyState(threadId: threadId)
        }
    }

    private func scrollToBottom(_ proxy: ScrollViewProxy) {
        proxy.scrollTo("chat-bottom", anchor: .bottom)
    }

    /// A row animates in only when it arrived live after this thread's history was on screen (never history or replay).
    /// "Earlier messages" pages are excluded by age.
    private func isLive(_ message: Message) -> Bool {
        knownThread == threadId && !known.contains(message.id) && !model.replaying && message.createdAt > appearedAt.addingTimeInterval(-60)
    }

    /// Groups consecutive bubbles of one author, places centred timestamps and marks queued owner messages.
    private func rows(_ messages: [Message]) -> [ChatRow] {
        let queuedIds = Set(model.queuedMessages(in: threadId).map(\.id))
        var out: [ChatRow] = []
        out.reserveCapacity(messages.count)
        for (index, message) in messages.enumerated() {
            let previous = index > 0 ? messages[index - 1] : nil
            let next = index + 1 < messages.count ? messages[index + 1] : nil
            let first = previous.map { !Self.grouped($0, message) } ?? true
            let last = next.map { !Self.grouped(message, $0) } ?? true
            let stamp = previous.map {
                !Calendar.current.isDate($0.createdAt, inSameDayAs: message.createdAt) || message.createdAt.timeIntervalSince($0.createdAt) > Self.stampGap
            } ?? true
            let parts = message.role == .maeve && message.cards.isEmpty ? ChatRow.parts(message.text) : [message.text]
            if parts.count == 1 {
                out.append(ChatRow(message: message, first: first, last: last, stamp: stamp, queued: queuedIds.contains(message.id)))
            } else {
                for (part, text) in parts.enumerated() {
                    out.append(ChatRow(message: message, first: first && part == 0, last: last && part == parts.count - 1, stamp: stamp && part == 0,
                                       queued: false, part: part, parts: parts.count, text: text))
                }
            }
        }
        return out
    }

    /// The fade under the floating header: rows dissolve into the surface instead of running into the name / status line.
    nonisolated static let headerFade: CGFloat = 40

    /// A centred timestamp appears after this much silence, and on every new day.
    nonisolated static let stampGap: TimeInterval = 15 * 60

    nonisolated static func grouped(_ a: Message, _ b: Message) -> Bool {
        a.role == b.role && a.role != .system && a.cards.isEmpty && b.cards.isEmpty && abs(a.createdAt.timeIntervalSince(b.createdAt)) < 300
    }

    // MARK: Loading and read-aloud

    private func load() async {
        loadFailed = false
        if !model.loadedThreads.contains(threadId) {
            await model.loadMessages(threadId)
            loadFailed = !model.loadedThreads.contains(threadId)
        }
        spoken = Set(messages.filter { $0.role == .maeve }.map(\.id))
        known = Set(messages.map(\.id))
        knownThread = threadId
        appearedAt = .now
        session.search = ""
        showSearch = false
        session.product = nil
        nearBottom = true
        unseen = 0
    }

    /// `settings.read_aloud`: auto-read completed Maeve bubbles in the viewed thread (SPEC §11).
    private func autoRead() {
        guard model.settings?.readAloud == true, UserDefaults.standard.bool(forKey: "voice.auto_read"), model.isForeground, model.selectedTab == .chat, !model.isCallPresented else { return }
        for message in messages where message.role == .maeve && message.status == .complete && !message.text.isEmpty && !spoken.contains(message.id) {
            spoken.insert(message.id)
            if (message.completedAt ?? message.createdAt) >= appearedAt {
                session.readAloud.speak(message.text, id: message.id, voiceIdentifier: voiceIdentifier)
            }
        }
    }
}
