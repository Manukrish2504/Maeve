import SwiftUI

/// SPEC §4.1 thread switcher (docs/design/REDESIGN.md): a Search capsule that filters by title,
/// "Main chat", a "Side chats" header with "+" (New side chat, ⌘N on Mac), pinned side chats then the rest by `last_message_at`,
/// and a collapsed Archived section (first 5, Show more). iOS adds Settings at the bottom (the ≡ list is its way in).
/// Context menu: Rename, Pin/Unpin, Archive/Unarchive, Delete (confirm; never on `main`).
struct ChatThreadSwitcher: View {
    @Environment(AppModel.self) private var model
    /// iOS sheet: dismiss after a pick.
    var onSelect: (() -> Void)? = nil
    @State private var archivedFetched: [ChatThread] = []
    @State private var archivedExpanded = false
    @State private var showAllArchived = false
    @State private var renaming: ChatThread?
    @State private var newTitle = ""
    @State private var deleting: ChatThread?
    @State private var failure: String?
    @State private var query = ""

    private func matches(_ thread: ChatThread) -> Bool {
        let text = query.trimmingCharacters(in: .whitespaces)
        return text.isEmpty || thread.title.localizedCaseInsensitiveContains(text)
    }
    private var sideChats: [ChatThread] { model.threads.filter { $0.kind != .main && !$0.archived && !$0.hidden && matches($0) } }
    private var archived: [ChatThread] {
        let live = model.threads.filter(\.archived)
        let known = Set(model.threads.map(\.id))
        return (live + archivedFetched.filter { !known.contains($0.id) })
            .filter(matches)
            .sorted { ($0.lastMessageAt ?? $0.createdAt) > ($1.lastMessageAt ?? $1.createdAt) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            searchField
                .padding(.horizontal, MaeveSpace.m)
                .padding(.top, MaeveSpace.m)
                .padding(.bottom, MaeveSpace.s)
            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    if let main = model.mainThread { row(main) }
                    sideChatsHeader
                    if sideChats.isEmpty {
                        Text(query.isEmpty ? "No side chats yet" : "No matches")
                            .font(MaeveFont.secondary).foregroundStyle(MaeveColor.textTertiary)
                            .padding(.horizontal, MaeveSpace.m).padding(.vertical, 6)
                    }
                    ForEach(sideChats) { row($0) }
                    if !archived.isEmpty { archivedSection }
                    if let failure {
                        Text(failure).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger)
                            .padding(.horizontal, MaeveSpace.m).padding(.top, MaeveSpace.s)
                    }
                }
                .padding(.horizontal, MaeveSpace.s)
                .padding(.bottom, MaeveSpace.l)
            }
            .scrollIndicators(.never)
            #if os(iOS)
            skillsRow
            settingsRow
            #endif
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(MaeveColor.surfaceRail.ignoresSafeArea())
        .navigationTitle("Threads")
        .task { archivedFetched = (try? await model.api.threads(archived: "1")) ?? [] }
        .alert("Rename thread", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { thread in
            TextField("Title", text: $newTitle)
            Button("Save") { rename(thread) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("The title shown in the thread list.")
        }
        .confirmationDialog("Delete this side chat?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { thread in
            Button("Delete", role: .destructive) { run { try await model.deleteThread(thread.id) } }
            Button("Cancel", role: .cancel) {}
        } message: { thread in
            Text("“\(thread.title)” and its messages are removed from \(model.agentName)'s history.")
        }
    }

    // MARK: Pieces

    private var searchField: some View {
        HStack(spacing: MaeveSpace.s) {
            Image(systemName: "magnifyingglass").foregroundStyle(MaeveColor.textSecondary)
            TextField("Search", text: $query)
                .textFieldStyle(.plain)
                .foregroundStyle(MaeveColor.textPrimary)
            if !query.isEmpty {
                Button("Clear search", systemImage: "xmark.circle.fill") { query = "" }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.plain)
                    .foregroundStyle(MaeveColor.textTertiary)
            }
        }
        .font(MaeveFont.body)
        .padding(.horizontal, MaeveSpace.m)
        .frame(height: 36)
        .searchLens()
    }

    private var sideChatsHeader: some View {
        HStack {
            Text("Side chats").font(MaeveFont.body).foregroundStyle(MaeveColor.textSecondary)
                .accessibilityAddTraits(.isHeader)
            Spacer()
            Button("New side chat", systemImage: "plus") { newSideChat() }
                .buttonStyle(.icon(size: 28))
                .help("New side chat (⌘N)")
        }
        .padding(.leading, MaeveSpace.m)
        .padding(.top, MaeveSpace.m)
        .padding(.bottom, 2)
    }

    private var archivedSection: some View {
        VStack(alignment: .leading, spacing: 2) {
            Button { withAnimation(Motion.gentle) { archivedExpanded.toggle() } } label: {
                HStack {
                    Text("Archived (\(archived.count))")
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .rotationEffect(.degrees(archivedExpanded ? 90 : 0))
                }
                .font(MaeveFont.body)
                .foregroundStyle(MaeveColor.textSecondary)
                .padding(.horizontal, MaeveSpace.m).padding(.vertical, MaeveSpace.s)
                .contentShape(.rect)
            }
            .buttonStyle(.pressable)
            .accessibilityLabel("Archived threads")
            .accessibilityValue(archivedExpanded ? "Expanded" : "Collapsed")
            if archivedExpanded {
                ForEach(showAllArchived ? archived : Array(archived.prefix(5))) { row($0) }
                if !showAllArchived, archived.count > 5 {
                    Button("Show more") { showAllArchived = true }
                        .buttonStyle(.capsule())
                        .padding(.horizontal, MaeveSpace.m).padding(.top, MaeveSpace.xs)
                }
            }
        }
        .padding(.top, MaeveSpace.m)
    }

    #if os(iOS)
    private var settingsRow: some View {
        Button {
            model.select(tab: .settings)
            onSelect?()
        } label: {
            Label(AppTab.settings.title, systemImage: "gearshape")
                .font(MaeveFont.body)
                .foregroundStyle(MaeveColor.textPrimary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, MaeveSpace.m).padding(.vertical, MaeveSpace.m)
                .contentShape(.rect)
        }
        .buttonStyle(.pressable)
        .padding(.horizontal, MaeveSpace.s)
        .overlay(alignment: .top) { Rectangle().fill(MaeveColor.hairline).frame(height: 1) }
    }

    private var skillsRow: some View {
        Button {
            model.select(tab: .skills)
            onSelect?()
        } label: {
            Label(AppTab.skills.title, systemImage: AppTab.skills.icon)
                .font(MaeveFont.body)
                .foregroundStyle(MaeveColor.textPrimary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, MaeveSpace.m).padding(.vertical, MaeveSpace.m)
                .contentShape(.rect)
        }
        .buttonStyle(.pressable)
        .padding(.horizontal, MaeveSpace.s)
        .overlay(alignment: .top) { Rectangle().fill(MaeveColor.hairline).frame(height: 1) }
    }
    #endif

    private func row(_ thread: ChatThread) -> some View {
        ThreadRow(thread: thread, title: thread.kind == .main ? "Main chat" : thread.title,
                  selected: thread.id == model.selectedThreadId && model.selectedTab == .chat) {
            model.select(thread: thread.id)
            onSelect?()
        } hoverActions: {
            if thread.kind != .main {
                Button("Rename", systemImage: "pencil") { newTitle = thread.title; renaming = thread }.buttonStyle(.icon(size: 24)).help("Rename")
                Button(thread.pinned ? "Unpin" : "Pin", systemImage: thread.pinned ? "pin.slash" : "pin") { run { try await model.patchThread(thread.id, pinned: !thread.pinned) } }
                    .buttonStyle(.icon(size: 24)).help(thread.pinned ? "Unpin" : "Pin")
                Button(thread.archived ? "Unarchive" : "Archive", systemImage: "archivebox") { run { try await model.patchThread(thread.id, archived: !thread.archived) } }
                    .buttonStyle(.icon(size: 24)).help(thread.archived ? "Unarchive" : "Archive")
                HoverDeleteButton { run { try await model.deleteThread(thread.id) } }
            }
        }
        .contextMenu {
            if thread.kind != .main {
                Button("Rename", systemImage: "pencil") { newTitle = thread.title; renaming = thread }
                Button(thread.pinned ? "Unpin" : "Pin", systemImage: thread.pinned ? "pin.slash" : "pin") { run { try await model.patchThread(thread.id, pinned: !thread.pinned) } }
                Button(thread.archived ? "Unarchive" : "Archive", systemImage: "archivebox") { run { try await model.patchThread(thread.id, archived: !thread.archived) } }
                Divider()
                Button("Delete", systemImage: "trash", role: .destructive) { deleting = thread }
            }
        }
        .accessibilityLabel(thread.kind == .main ? model.agentName : thread.title)
        .accessibilityValue(thread.state == .waiting ? "Waiting for you" : thread.state == .running ? "Working" : "")
    }

    /// PROTOCOL §3.2 preview rule: the leading glyph token is mapped to a symbol.
    nonisolated static func preview(_ text: String?) -> Text? {
        guard let text, !text.isEmpty else { return nil }
        let glyphs: [(String, String)] = [("⚑ ", "flag.fill"), ("▣ ", "doc.richtext"), ("◎ ", "target"), ("? ", "questionmark.circle"),
                                          ("• ", "info.circle"), ("! ", "bell.fill"), ("⚿ ", "key.fill")]
        for (token, symbol) in glyphs where text.hasPrefix(token) {
            return Text("\(Image(systemName: symbol)) \(String(text.dropFirst(token.count)))")
        }
        return Text(text)
    }

    private func newSideChat() { run { try await model.createThread(); onSelect?() } }

    private func rename(_ thread: ChatThread) {
        let title = newTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        run { try await model.patchThread(thread.id, title: title) }
    }

    private func run(_ action: @escaping @Sendable @MainActor () async throws -> Void) {
        Task {
            do { try await action(); failure = nil } catch { failure = error.localizedDescription }
        }
    }
}

/// One sidebar row: plain text, a 12 pt rounded `fillMuted` background when selected, a lighter one on Mac hover.
/// On hover the trailing edge shows `hoverActions` (rename, pin, archive, delete) so nothing needs a right-click.
private struct ThreadRow<Actions: View>: View {
    let thread: ChatThread
    let title: String
    let selected: Bool
    let action: () -> Void
    @ViewBuilder var hoverActions: Actions
    @State private var hovering = false

    var body: some View {
        row
            #if os(macOS)
            .overlay(alignment: .trailing) {
                if hovering {
                    HStack(spacing: 0) { hoverActions }
                        .padding(.leading, MaeveSpace.l).padding(.trailing, 6)
                        .frame(maxHeight: .infinity)
                        .background(LinearGradient(stops: [.init(color: rowFill.opacity(0), location: 0), .init(color: rowFill, location: 0.18)],
                                                   startPoint: .leading, endPoint: .trailing))
                        .clipShape(.rect(cornerRadius: MaeveRadius.inner, style: .continuous))
                        .transition(.opacity)
                }
            }
            #endif
            .onHover { hovering = $0 }
            .animation(Motion.gentle, value: hovering)
    }

    /// The opaque colour under the row, so the actions cover the text they sit on.
    private var rowFill: Color { selected ? MaeveColor.fillMuted : MaeveColor.surfaceRail }

    private var row: some View {
        Button(action: action) {
            HStack(spacing: MaeveSpace.s) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: MaeveSpace.xs) {
                        Text(title)
                            .font(selected ? MaeveFont.bodyEmphasized : MaeveFont.body)
                            .foregroundStyle(MaeveColor.textPrimary)
                            .lineLimit(1)
                        if thread.pinned { Image(systemName: "pin.fill").font(.system(size: 10)).foregroundStyle(MaeveColor.textTertiary) }
                        if thread.goalId != nil { Image(systemName: "target").font(.system(size: 10)).foregroundStyle(MaeveColor.textTertiary) }
                    }
                    if let preview = ChatThreadSwitcher.preview(thread.lastMessagePreview) {
                        preview.font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                    }
                    stateLine
                }
                Spacer(minLength: 0)
                if thread.unread > 0 {
                    Text("\(thread.unread)")
                        .font(.system(size: 11, weight: .bold)).monospacedDigit()
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6).frame(minWidth: 18, minHeight: 18)
                        .background(MaeveColor.accent, in: .capsule)
                        .accessibilityLabel("\(thread.unread) unread")
                }
            }
            .padding(.horizontal, MaeveSpace.m)
            .padding(.vertical, MaeveSpace.s)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MaeveColor.fillMuted.opacity(selected ? 1 : hovering ? 0.5 : 0),
                        in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
            .contentShape(.rect)
        }
        .buttonStyle(.pressable)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    @ViewBuilder private var stateLine: some View {
        switch thread.state {
        case .waiting:
            Label("Waiting for you", systemImage: "hand.raised.fill").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.warning)
        case .running:
            HStack(spacing: MaeveSpace.xs) {
                ProgressView().controlSize(.mini)
                Text("Working…").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
        default:
            if thread.pendingApprovals > 0 {
                Text("^[\(thread.pendingApprovals) approval](inflect: true) waiting").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.warning)
            }
        }
    }
}
