import SwiftUI

/// One category group in the feed; `getting_started` is the first-day tips group (SPEC §4.11, §13).
struct IdeaGroup: Identifiable {
    var category: IdeaCategory
    var ideas: [Idea]
    var id: IdeaCategory { category }
}

/// Ideas tab (SPEC §4.11 A; ARCH §Apps): cards grouped by category with "See more" beyond 3, each card =
/// title, "why now", source (goal / pattern / tip), Do it / Dismiss (+ reason chips); tap → preview sheet with the
/// editable prompt. Pull-to-refresh reloads; "Generate ideas now" starts a batch (`ideas.batch` drives the spinner,
/// failed → Retry, proactivity off → skipped). Empty, loading and unavailable states; link to the Ideas prompts editor.
struct IdeasView: View {
    @Environment(AppModel.self) private var model
    /// The category chip picked in the filter row; `nil` = all.
    @State private var category: IdeaCategory?
    @State private var selected: Idea?
    @State private var requestedBatch = false
    @State private var nothingNew = false
    @State private var unavailableIdea = false
    @State private var error: String?

    private var fresh: [Idea] { model.ideas.filter { $0.status == .new } }
    private var running: Bool { model.ideasBatch?.status == .running }
    private var proactivityOff: Bool { model.settings?.proactivity == .off }

    private var groups: [IdeaGroup] {
        IdeaCategory.ordered.compactMap { category in
            let items = fresh.filter { $0.category == category }.sorted(by: ideaOrder)
            return items.isEmpty ? nil : IdeaGroup(category: category, ideas: items)
        }
    }

    var body: some View {
        content
            .background { MaeveBackdrop() }
            .navigationTitle("Ideas")
            #if os(iOS)
            .toolbar { toolbar }
            #endif
        .maeveSheet(item: $selected) { idea in
            IdeaPreviewSheet(idea: idea).environment(model)
        }
        .alert("This idea is no longer available", isPresented: $unavailableIdea) {
            Button("OK") {}
        } message: {
            Text("It was already done, dismissed or has expired.")
        }
        .alert("Something went wrong", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK") {}
        } message: {
            Text(error ?? "")
        }
        .onChange(of: model.deepLink?.ideaId, initial: true) { _, id in
            // Notification tap (`model.open` with an idea ref). Says so when it is gone.
            guard let id, model.deepLink?.deeplink == nil, model.selectedTab == .ideas else { return }
            model.deepLink = nil
            if let idea = fresh.first(where: { $0.id == id }) { selected = idea } else { unavailableIdea = true }
        }
        .onChange(of: model.ideasBatch) { _, batch in
            guard let batch, requestedBatch, batch.status != .running else { return }
            requestedBatch = false
            if batch.status == .completed, (batch.count ?? 0) == 0 { nothingNew = true }   // SPEC §4.11 acceptance
        }
    }

    // MARK: Content

    @ViewBuilder
    private var content: some View {
        if fresh.isEmpty {
            if !model.fetchedOnce {
                ProgressView("Loading ideas…").frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if model.connectionState != .connected {
                ContentUnavailableView {
                    Label("Maeve Core is unavailable", systemImage: "wifi.slash")
                } description: {
                    Text("Ideas live on your Mac. Reconnect to see them.")
                } actions: {
                    Button("Retry") { model.reconnect(); Task { await model.loadIdeas() } }.buttonStyle(.capsule(.primary))
                }
            } else {
                ScrollView { column { emptyState } }
                    .refreshable { await model.loadIdeas() }
            }
        } else {
            ScrollView {
                column {
                    filterRow
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 300), spacing: MaeveSpace.m, alignment: .top)], spacing: MaeveSpace.m) {
                        ForEach(shown) { idea in
                            IdeaCardView(idea: idea) { selected = idea }
                                .frame(maxHeight: .infinity, alignment: .top)
                                .softCard()
                                .transition(Motion.appear)
                        }
                    }
                }
            }
            .refreshable { await model.loadIdeas() }
        }
    }

    /// The feed column: Mac title row, the batch banner, then the content, centred at the message-column width.
    private func column(@ViewBuilder _ body: () -> some View) -> some View {
        LazyVStack(alignment: .leading, spacing: MaeveSpace.xl) {
            #if os(macOS)
            ScreenHeader(title: "Ideas", subtitle: "Things \(model.agentName) could do for you") { headerActions }
            #endif
            batchBanner
            body()
        }
        .padding(.horizontal, MaeveLayout.gutter)
        .padding(.vertical, MaeveSpace.xl)
        .frame(maxWidth: 1040 + 2 * MaeveLayout.gutter)
        .frame(maxWidth: .infinity)
        .animation(Motion.gentle, value: category)
    }

    /// What the grid shows: the picked category (or everything), most urgent first.
    private var shown: [Idea] {
        let picked = groups.first { $0.category == category }
        return (picked?.ideas ?? fresh).sorted(by: ideaOrder)
    }

    /// "All 24 · Work 19 · People 2 …": one tap filters the grid.
    private var filterRow: some View {
        ScrollView(.horizontal) {
            HStack(spacing: MaeveSpace.xs) {
                chip("All", count: fresh.count, picked: category == nil || !groups.contains { $0.category == category }) { category = nil }
                ForEach(groups) { group in
                    chip(group.category == .gettingStarted ? "Getting started" : group.category.displayName, count: group.ideas.count,
                         picked: category == group.category) { category = group.category }
                }
            }
        }
        .scrollIndicators(.never)
    }

    private func chip(_ title: String, count: Int, picked: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title)
                Text("\(count)").foregroundStyle(picked ? MaeveColor.surface.opacity(0.7) : MaeveColor.textTertiary).monospacedDigit()
            }
            .font(MaeveFont.label)
            .foregroundStyle(picked ? MaeveColor.surface : MaeveColor.textPrimary)
            .padding(.horizontal, MaeveSpace.m).frame(height: 32)
            .background(picked ? MaeveColor.textPrimary : MaeveColor.fillMuted, in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.pressable)
        .accessibilityAddTraits(picked ? .isSelected : [])
    }

    /// `ideas.batch` states (SPEC §4.11): running spinner, failed → Retry, skipped (proactivity off), "Nothing new today".
    @ViewBuilder
    private var batchBanner: some View {
        if let batch = model.ideasBatch {
            Group {
                switch batch.status {
                case .running:
                    ReasoningText(line: "Thinking about what \(model.agentName) could do for you…")
                case .failed:
                    HStack {
                        Label(batch.error?.message ?? "Couldn't generate ideas", systemImage: "exclamationmark.triangle").foregroundStyle(MaeveColor.danger).lineLimit(2)
                        Spacer()
                        Button("Retry") { generate() }
                    }
                case .skipped:
                    HStack {
                        Label(proactivityOff ? "Ideas are off while proactivity is off." : "The last ideas run was skipped.", systemImage: "moon.zzz")
                        Spacer()
                        if proactivityOff { Button("Settings") { openProactivity() } }
                    }
                case .completed, .unknown:
                    if nothingNew {
                        Label("Nothing new today", systemImage: "checkmark.circle")
                            .foregroundStyle(MaeveColor.textSecondary)
                            .task {
                                try? await Task.sleep(for: .seconds(8))
                                if !Task.isCancelled { nothingNew = false }
                            }
                    }
                }
            }
            .font(MaeveFont.secondary)
            .foregroundStyle(MaeveColor.textPrimary)
            .buttonStyle(.capsule(.secondary))
            .frame(maxWidth: .infinity, alignment: .leading)
            .innerBox()
            .transition(Motion.appear)
        }
    }

    /// Empty state (SPEC §4.11 "Empty state copy").
    private var emptyState: some View {
        VStack(spacing: MaeveSpace.l) {
            MascotView(state: model.mascot, celebrate: model.celebrateCount).frame(width: 120, height: 120)
            Text("No ideas right now").font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
            Text(proactivityOff
                 ? "Ideas are off while proactivity is off. Turn it back on in Settings → Proactivity, or generate a batch now."
                 : "\(model.agentName) thinks about what she could do for you every day at \(model.settings?.ideasTime ?? "08:00") — from your goals, your patterns and what you asked her to look for.")
                .font(MaeveFont.body)
                .multilineTextAlignment(.center)
                .foregroundStyle(MaeveColor.textSecondary)
            HStack(spacing: MaeveSpace.s) {
                Button("Generate ideas now", systemImage: "sparkles") { generate() }
                    .buttonStyle(.capsule(.primary))
                    .disabled(running)
                Button("What to look for…") { openProactivity() }.buttonStyle(.capsule(.secondary))
            }
        }
        .frame(maxWidth: 480)
        .frame(maxWidth: .infinity)
        .padding(.top, MaeveSpace.xl)
    }

    /// Mac title-row actions (iOS keeps them in the navigation bar).
    @ViewBuilder
    private var headerActions: some View {
        Menu {
            Button("Ideas prompts…") { openProactivity() }
            Button("Refresh") { Task { await model.loadIdeas() } }
        } label: {
            Label("More", systemImage: "ellipsis")
        }
        .menuIndicator(.hidden)
        #if os(macOS)
        .menuStyle(.button)
        .buttonStyle(.icon)
        .fixedSize()
        .help("More")
        #endif
        MaeveActionButton(title: "Generate ideas", systemImage: "sparkles", pendingTitle: "Generating…", isPending: running,
                          failed: error != nil) { generate() }
        .help("Generate ideas now")
        .disabled(model.connectionState != .connected)
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            Menu {
                Button("Ideas prompts…") { openProactivity() }
                Button("Refresh") { Task { await model.loadIdeas() } }
            } label: {
                Label("More", systemImage: "ellipsis.circle")
            }
            Button { generate() } label: {
                if running { ProgressView().controlSize(.small) } else { Label("Generate ideas now", systemImage: "sparkles") }
            }
            .help("Generate ideas now")
            .disabled(running || model.connectionState != .connected)
        }
    }

    // MARK: Actions

    private func ideaOrder(_ a: Idea, _ b: Idea) -> Bool {
        let rank: [IdeaUrgency: Int] = [.now: 0, .soon: 1, .whenever: 2, .unknown: 3]
        let ra = rank[a.urgency] ?? 3, rb = rank[b.urgency] ?? 3
        return ra != rb ? ra < rb : a.createdAt > b.createdAt
    }

    /// "Generate ideas now" → `POST /api/ideas/generate`; `409 busy` while one runs.
    private func generate() {
        requestedBatch = true
        nothingNew = false
        Task {
            do { try await model.generateIdeas() } catch { requestedBatch = false; self.error = error.localizedDescription }
        }
    }

    /// The Ideas prompts editor lives in Settings → Proactivity (SPEC §4.11 A, §4.15); Settings reads `deepLink`.
    private func openProactivity() {
        model.deepLink = CardRef(deeplink: "settings/proactivity")
        model.select(tab: .settings)
    }
}
