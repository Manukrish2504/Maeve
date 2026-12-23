import SwiftUI

/// SPEC §4.21 quick search: a capsule search field over clean grouped results — recent
/// conversations first, then grouped `GET /api/search` results with snippets. Mac: the ⌘K palette (↑↓ move, ⏎ opens —
/// a message hit opens its thread and scrolls to it — esc closes). iOS: the same layout in a sheet with Done.
/// Typing is debounced 250 ms.
struct SearchView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var query = Credentials.setting("MAEVE_SEARCH").map { $0 == "1" ? "" : $0 } ?? ""   // dev shortcut: prefilled ⌘K query
    @State private var results: SearchResults?
    @State private var error: String?
    @State private var selection: SearchRow.ID?
    @FocusState private var focused: Bool
    @State private var arrived = false
    @Environment(\.colorScheme) private var scheme
    @AppStorage("theme") private var theme = AppTheme.system   // the ⌘K dev window (DevSnapshot) is outside the themed scene

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: MaeveSpace.s) {
                field
                #if os(iOS)
                Button("Done") { close() }.font(MaeveFont.label).foregroundStyle(MaeveColor.accent)
                #endif
            }
            .padding(MaeveSpace.m)
            #if os(macOS)
            if !trimmed.isEmpty { results(height: min(380, max(96, CGFloat(rows.count) * 52 + 56))) }   // the field grows into its results
            #else
            results(height: nil)
            #endif
        }
        #if os(macOS)
        // Summoned, not slid down: one body of glass that arrives out of a blur, a little large, and grows as you type.
        .frame(width: 600)
        // Tinted so results stay readable over whatever page is behind.
        .background(scheme == .dark ? Color(white: 0.09).opacity(0.86) : Color(white: 0.9).opacity(0.9), in: .rect(cornerRadius: 28, style: .continuous))   // nearly solid: the page must not read through the results
        .maeveGlass(.rect(cornerRadius: 28, style: .continuous))
        .shadow(color: .black.opacity(0.25), radius: 30, y: 12)
        .scaleEffect(arrived ? 1 : 1.1).blur(radius: arrived ? 0 : 4).opacity(arrived ? 1 : 0)
        .animation(Motion.spring(omega: 9.1, zeta: 1), value: trimmed.isEmpty)
        .animation(Motion.spring(omega: 9.1, zeta: 1), value: rows.count)
        .onExitCommand { close() }
        #else
        .background(MaeveColor.surfaceRaised)
        #endif
        .preferredColorScheme(theme.colorScheme)
        .onAppear { focused = true; withAnimation(.easeOut(duration: 0.15)) { arrived = true } }
        .task(id: query) { await search() }
        .onChange(of: rows) { _, rows in
            if selection == nil || !rows.contains(where: { $0.id == selection }) { selection = rows.first?.id }
        }
    }

    @ViewBuilder private func results(height: CGFloat?) -> some View {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 2) { sections }
                        .padding(.horizontal, MaeveSpace.s)
                        .padding(.bottom, MaeveSpace.m)
                }
                .scrollDismissesKeyboard(.immediately)
                .onChange(of: selection) { _, id in if let id { proxy.scrollTo(id) } }
            }
            .frame(height: height)
            #if os(macOS)
            Rectangle().fill(MaeveColor.hairline).frame(height: 1)
            HStack {
                Text("↑↓ move · ⏎ open · esc close")
                Spacer()
                if let error { Text(error).foregroundStyle(MaeveColor.danger).lineLimit(1) }
            }
            .font(MaeveFont.timestamp)
            .foregroundStyle(MaeveColor.textTertiary)
            .padding(.horizontal, MaeveSpace.l)
            .padding(.vertical, MaeveSpace.s)
            #endif
    }

    /// The capsule search field.
    private var field: some View {
        HStack(spacing: MaeveSpace.s) {
            Image(systemName: "magnifyingglass").foregroundStyle(MaeveColor.textSecondary)
            TextField("Search messages, threads, artifacts, goals, memory", text: $query)
                .textFieldStyle(.plain)
                .font(MaeveFont.body)
                .foregroundStyle(MaeveColor.textPrimary)
                .focused($focused)
                .submitLabel(.search)
                .onSubmit { openSelected() }
                .onKeyPress(.upArrow) { move(-1); return .handled }
                .onKeyPress(.downArrow) { move(1); return .handled }
                .accessibilityLabel("Search")
            if !query.isEmpty {
                Button("Clear search", systemImage: "xmark.circle.fill") { query = "" }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.pressable)
                    .foregroundStyle(MaeveColor.textTertiary)
            }
        }
        .padding(.horizontal, 14)
        .frame(height: 40)
        #if os(iOS)
        .searchLens()
        #endif
    }

    // MARK: Rows

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Recent conversations without a query: the thread list itself (Main first, then pinned, then by last message).
    private var recentLocal: [SearchRow] {
        model.threads.filter { !$0.archived && !$0.hidden }.prefix(8).map { .recent(SearchRef(id: $0.id, title: $0.title)) }
    }

    /// Flat, ordered rows for keyboard navigation: recent conversations first, then the groups (SPEC §4.21).
    private var rows: [SearchRow] {
        guard !trimmed.isEmpty else { return recentLocal }
        guard let results else { return [] }
        return results.recentThreads.map(SearchRow.recent) + results.messages.map(SearchRow.message) + results.threads.map(SearchRow.thread)
            + results.artifacts.map(SearchRow.artifact) + results.goals.map(SearchRow.goal) + results.memory.map(SearchRow.memory)
    }

    @ViewBuilder
    private var sections: some View {
        if trimmed.isEmpty {
            group("Recent conversations", recentLocal)
        } else if let results {
            group("Recent conversations", results.recentThreads.map(SearchRow.recent))
            group("Messages", results.messages.map(SearchRow.message))
            group("Threads", results.threads.map(SearchRow.thread))
            group("Artifacts", results.artifacts.map(SearchRow.artifact))
            group("Goals", results.goals.map(SearchRow.goal))
            group("Memory", results.memory.map(SearchRow.memory))
            if rows.isEmpty { ContentUnavailableView.search(text: trimmed).padding(.top, MaeveSpace.xl) }
        } else if let error {
            Text(error).font(MaeveFont.secondary).foregroundStyle(MaeveColor.danger).frame(maxWidth: .infinity).padding(.top, MaeveSpace.xl)
        } else {
            ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(.top, MaeveSpace.xl)
        }
    }

    @ViewBuilder
    private func group(_ title: String, _ rows: [SearchRow]) -> some View {
        if !rows.isEmpty {
            Text(title)
                .font(MaeveFont.timestamp.weight(.semibold))
                .foregroundStyle(MaeveColor.textTertiary)
                .padding(.horizontal, MaeveSpace.s)
                .padding(.top, MaeveSpace.m).padding(.bottom, MaeveSpace.xs)
                .accessibilityAddTraits(.isHeader)
            ForEach(rows) { row($0) }
        }
    }

    private func row(_ row: SearchRow) -> some View {
        #if os(macOS)
        let selected = selection == row.id   // keyboard selection; iOS has no cursor, so no highlight
        #else
        let selected = false
        #endif
        return Button { open(row) } label: {
            HStack(spacing: MaeveSpace.m) {
                Image(systemName: row.icon)
                    .font(.system(size: 14))
                    .foregroundStyle(MaeveColor.textSecondary)
                    .frame(width: 32, height: 32)
                    .background(selected ? MaeveColor.surfaceRaised : MaeveColor.fillMuted, in: .rect(cornerRadius: 9, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    title(of: row).font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                    if let detail = detail(of: row) { detail.font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(2) }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, MaeveSpace.s).padding(.vertical, 6)
            .background(selected ? MaeveColor.fillMuted : .clear, in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
            .contentShape(.rect)
        }
        .buttonStyle(.pressable)
        .id(row.id)
        .onHover { if $0 { selection = row.id } }
        #if os(macOS)
        .accessibilityAddTraits(selected ? .isSelected : [])   // `selected` is constant false on iOS (dead-code warning there)
        #endif
    }

    private func title(of row: SearchRow) -> Text {
        switch row {
        case .recent(let ref), .thread(let ref), .artifact(let ref), .goal(let ref): Text(ref.title)
        case .message(let message): highlighted(message.snippet)
        case .memory(let memory): Text(memory.name)
        }
    }

    private func detail(of row: SearchRow) -> Text? {
        switch row {
        case .message(let message):
            Text([message.threadTitle, message.createdAt?.formatted(.relative(presentation: .named))].compactMap { $0 }.joined(separator: " · "))
        case .memory(let memory): highlighted(memory.snippet)
        default: nil
        }
    }

    /// FTS5 snippets carry `**` highlights (PROTOCOL §3.18); render them bold.
    private func highlighted(_ snippet: String) -> Text {
        if let attributed = try? AttributedString(markdown: snippet, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
            return Text(attributed)
        }
        return Text(snippet)
    }

    // MARK: Actions

    private func search() async {
        let text = trimmed
        error = nil
        guard !text.isEmpty else { results = nil; return }
        try? await Task.sleep(for: .milliseconds(250))   // debounce: the next keystroke cancels this task
        guard !Task.isCancelled else { return }
        do { results = try await model.search(text) } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
    }

    private func open(_ row: SearchRow) {
        switch row {
        case .recent(let ref), .thread(let ref): model.select(thread: ref.id)
        case .message(let message): Task { await model.open(messageId: message.messageId, in: message.threadId) }
        case .artifact(let ref): model.open(CardRef(artifactId: ref.id), threadId: nil)
        case .goal(let ref): model.open(CardRef(goalId: ref.id), threadId: nil)
        case .memory(let memory): model.open(CardRef(path: "memory/\(memory.name).md"), threadId: nil)
        }
        close()
    }

    private func openSelected() {
        if let row = rows.first(where: { $0.id == selection }) ?? rows.first { open(row) }
    }

    private func move(_ delta: Int) {
        let rows = rows
        guard !rows.isEmpty else { return }
        let index = rows.firstIndex { $0.id == selection } ?? -1
        selection = rows[max(0, min(rows.count - 1, index + delta))].id
    }

    private func close() {
        model.isSearchPresented = false
        dismiss()
    }
}

/// One palette row. The id carries the group so a thread listed under both "Recent" and "Threads" stays unique.
nonisolated enum SearchRow: Hashable, Identifiable {
    case recent(SearchRef), message(SearchMessage), thread(SearchRef), artifact(SearchRef), goal(SearchRef), memory(SearchMemory)

    var id: String {
        switch self {
        case .recent(let ref): "recent:\(ref.id)"
        case .message(let message): "message:\(message.messageId)"
        case .thread(let ref): "thread:\(ref.id)"
        case .artifact(let ref): "artifact:\(ref.id)"
        case .goal(let ref): "goal:\(ref.id)"
        case .memory(let memory): "memory:\(memory.name)"
        }
    }

    var icon: String {
        switch self {
        case .recent, .thread: "bubble.left.and.text.bubble.right"
        case .message: "text.quote"
        case .artifact: "doc.richtext"
        case .goal: "target"
        case .memory: "brain"
        }
    }
}
