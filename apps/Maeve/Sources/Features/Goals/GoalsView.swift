import SwiftUI

/// Pushed destination (iOS) for a goal; macOS uses the list selection instead.
struct GoalRoute: Hashable {
    let id: String
}

/// Sort picker values, app-local (SPEC §11 task-list toggle states).
enum GoalOrder: String, CaseIterable, Identifiable {
    case manual, nextRun = "next_run", title, created
    var id: Self { self }
    var displayName: String {
        switch self {
        case .manual: "Manual"
        case .nextRun: "Next run"
        case .title: "Title"
        case .created: "Created"
        }
    }
}

/// Goals tab (SPEC §4.10 A; ARCH §Apps): rows with status chip, next step, next run, progress and badge,
/// grouped Active / Paused / Suggested / Completed (collapsed) / Archived, sub-goals indented under their parent, manual
/// order with Move up / Move down, New goal sheet, empty state with mascot + category chips + sample previews.
/// macOS: two columns (list · detail). iOS: navigation stack.
struct GoalsView: View {
    @Environment(AppModel.self) private var model
    @AppStorage("goals.order") private var order = GoalOrder.manual
    @AppStorage("goals.subtitles") private var subtitles = true
    @AppStorage("goals.completedExpanded") private var completedExpanded = false
    @SceneStorage("goals.selected") private var selectedGoalId: String?
    @State private var deepLinked: GoalRoute?
    @State private var showArchived = false
    @State private var newGoal: NewGoalRequest?
    @State private var preview: GoalSample?
    @State private var renaming: Goal?
    @State private var renameText = ""
    @State private var deleting: Goal?
    @State private var error: String?

    private struct NewGoalRequest: Identifiable {
        var parentId: String? = nil
        var id: String { parentId ?? "root" }
    }

    private struct Node {
        var goal: Goal
        var depth: Int
        var siblings: [Goal]
    }

    // MARK: Derived

    /// Follow-ups (`kind: followup`) belong to Activity → Upcoming (SPEC §4.10), never to this list.
    private var goals: [Goal] { model.goals.filter { $0.kind == .goal } }
    private var active: [Goal] { goals.filter { $0.status == .active || $0.status == .needsYou } }
    private var paused: [Goal] { goals.filter { $0.status == .paused } }
    private var done: [Goal] { goals.filter { $0.status == .done } }
    private var archived: [Goal] { goals.filter { $0.status == .archived } }
    /// Ideas that propose a goal (SPEC §4.11) → Suggested section with Start / Dismiss.
    private var suggested: [Idea] { model.ideas.filter { $0.status == .new && $0.proposesGoal != nil } }
    private var isEmpty: Bool { goals.allSatisfy { $0.status == .archived } && suggested.isEmpty }

    var body: some View {
        Group {
            #if os(macOS)
            HSplitView {
                listOrEmpty
                    .frame(minWidth: 380, idealWidth: 420, maxWidth: 560, maxHeight: .infinity)
                    .background { MaeveBackdrop() }
                detailColumn
                    .frame(minWidth: 380, maxWidth: .infinity, maxHeight: .infinity)
                    .background { MaeveBackdrop() }
            }
            #else
            listOrEmpty
                .background { MaeveBackdrop() }
                .navigationDestination(for: GoalRoute.self) { GoalDetailView(goalId: $0.id) }
                .navigationDestination(item: $deepLinked) { GoalDetailView(goalId: $0.id) }
                .toolbar { toolbar }
            #endif
        }
        .navigationTitle("Goals")
        .maeveSheet(item: $newGoal, outsideClickCloses: false) { request in
            GoalEditorSheet(parentId: request.parentId) { goal in open(goal.id) }.environment(model)
        }
        .maeveSheet(item: $preview) { sample in
            GoalSamplePreview(sample: sample, onDiscuss: { discuss(sample) }, onStart: { start(sample) })
        }
        .alert("Rename goal", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { goal in
            TextField("Title", text: $renameText)
            Button("Save") {
                let title = renameText.trimmingCharacters(in: .whitespaces)
                if !title.isEmpty { patch(goal, PatchGoalBody(title: title)) }
            }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Delete \"\(deleting?.title ?? "")\"?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { goal in
            Button("Delete", role: .destructive) {
                run { try await model.deleteGoal(goal.id); if selectedGoalId == goal.id { selectedGoalId = nil } }
            }
        } message: { _ in
            Text("Its run history is kept. You can reactivate it from Archived.")
        }
        .alert("Something went wrong", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK") {}
        } message: {
            Text(error ?? "")
        }
        .onChange(of: model.deepLink?.goalId, initial: true) { _, id in
            // Notification tap / goal_update "Open goal" (`model.open`). Refs tagged `deeplink` are for other tabs.
            guard let id, model.deepLink?.deeplink == nil, model.selectedTab == .goals else { return }
            model.deepLink = nil
            open(id)
        }
        #if os(macOS)
        .onChange(of: active.first?.id, initial: true) { _, first in
            // Master-detail: open the first active goal instead of an empty detail column.
            // a restored selection from another server (or an archived goal) counts as none; `MAEVE_GOAL` picks one for screenshots
            if let dev = Credentials.setting("MAEVE_GOAL"), let hit = active.first(where: { $0.id == dev || $0.title.hasPrefix(dev) }) { selectedGoalId = hit.id; return }
            if selectedGoalId == nil || !active.contains(where: { $0.id == selectedGoalId }), let first { selectedGoalId = first }
        }
        #endif
        .onChange(of: showArchived) { _, show in
            Task { await model.loadGoals(status: show ? "all" : nil) }
        }
    }

    // MARK: Columns

    @ViewBuilder
    private var listOrEmpty: some View {
        if isEmpty {
            if !model.fetchedOnce {
                ProgressView("Loading goals…").frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if model.connectionState != .connected {
                ContentUnavailableView {
                    Label("Maeve Core is unavailable", systemImage: "wifi.slash")
                } description: {
                    Text("Goals live on your Mac. Reconnect to see them.")
                } actions: {
                    Button("Retry") { model.reconnect(); Task { await model.loadGoals() } }.buttonStyle(.capsule(.primary))
                }
            } else {
                ScrollView {
                    VStack(spacing: MaeveSpace.xl) {
                        #if os(macOS)
                        header
                        #endif
                        emptyState
                    }
                    .padding(MaeveSpace.xl)
                }
            }
        } else {
            list
        }
    }

    #if os(macOS)
    @ViewBuilder
    private var detailColumn: some View {
        if let id = selectedGoalId {
            GoalDetailView(goalId: id) { selectedGoalId = $0 }
                .id(id)
        } else {
            ContentUnavailableView("Select a goal", systemImage: "target", description: Text("Its plan, schedule and history show here."))
                .foregroundStyle(MaeveColor.textSecondary)
        }
    }

    /// Mac title row: the toolbar's Sort menu and New goal live here (the window has no toolbar bar).
    private var header: some View {
        ScreenHeader(title: "Goals") {
            sortMenu
            Button("New goal", systemImage: "plus") { newGoal = NewGoalRequest() }
                .buttonStyle(.capsule(.primary))
                .keyboardShortcut("n", modifiers: [.command, .shift])
        }
    }
    #endif

    private var sortMenu: some View {
        Menu {
            Picker("Sort", selection: $order) {
                ForEach(GoalOrder.allCases) { Text($0.displayName).tag($0) }
            }
            .pickerStyle(.inline)
            Divider()
            Toggle("Show details", isOn: $subtitles)
            Toggle("Show archived", isOn: $showArchived)
        } label: {
            Label("Sort", systemImage: "arrow.up.arrow.down")
        }
        .menuIndicator(.hidden)
        #if os(macOS)
        .menuStyle(.button)
        .buttonStyle(.icon)
        .fixedSize()
        .help("Sort and view options")
        #endif
    }

    private var list: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: MaeveSpace.xl) {
                #if os(macOS)
                header
                #endif
                sections
            }
            .padding(.horizontal, MaeveSpace.l)
            .padding(.vertical, MaeveSpace.xl)
        }
        .refreshable { await model.loadGoals(status: showArchived ? "all" : nil) }
        .animation(Motion.gentle, value: completedExpanded)
    }

    @ViewBuilder
    private var sections: some View {
        goalSection("Active", active)
        goalSection("Paused", paused)
        suggestedSection
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            SectionHeader(title: "Add another", subtitle: "Start from a sample goal")
            GoalSamplesView(compact: true) { preview = $0 }
                .softCard()
        }
        if !done.isEmpty {
            VStack(alignment: .leading, spacing: MaeveSpace.s) {
                Button {
                    withAnimation(Motion.snappy) { completedExpanded.toggle() }
                } label: {
                    SectionHeader(title: "Completed", systemImage: "checkmark.circle") {
                        HStack(spacing: 6) {
                            Text("\(done.count)").foregroundStyle(MaeveColor.textSecondary)
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(MaeveColor.textTertiary)
                                .rotationEffect(.degrees(completedExpanded ? 90 : 0))
                        }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.pressable)
                .accessibilityLabel("Completed (\(done.count))")
                .accessibilityValue(completedExpanded ? "Expanded" : "Collapsed")
                if completedExpanded {
                    ForEach(tree(done), id: \.goal.id) { node in row(node) }
                }
            }
        }
        if showArchived, !archived.isEmpty {
            goalSection("Archived", archived)
        }
    }

    @ViewBuilder
    private func goalSection(_ title: String, _ items: [Goal]) -> some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: MaeveSpace.s) {
                SectionHeader(title: title) {
                    Text("\(items.count)").foregroundStyle(MaeveColor.textTertiary)
                }
                ForEach(tree(items), id: \.goal.id) { node in row(node) }
            }
        }
    }

    @ViewBuilder
    private var suggestedSection: some View {
        if !suggested.isEmpty {
            VStack(alignment: .leading, spacing: MaeveSpace.s) {
                SectionHeader(title: "Suggested", systemImage: "sparkles")
                ForEach(suggested) { idea in
                    if let proposal = idea.proposesGoal {
                        VStack(alignment: .leading, spacing: MaeveSpace.s) {
                            Text(proposal.title).font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary)
                            if let why = idea.whyNow, !why.isEmpty {
                                Text(why).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            Label("\(proposal.steps.count) steps · \(proposal.schedule.summary)", systemImage: "calendar")
                                .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary)
                            HStack(spacing: MaeveSpace.s) {
                                Button("Start") { start(idea, proposal) }.buttonStyle(.capsule(.primary))
                                Button("Dismiss") { run { try await model.dismissIdea(idea) } }.buttonStyle(.capsule(.secondary))
                            }
                            .padding(.top, 2)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .softCard()
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func row(_ node: Node) -> some View {
        #if os(macOS)
        let selected = selectedGoalId == node.goal.id
        Button { withAnimation(Motion.snappy) { selectedGoalId = node.goal.id } } label: {
            rowCard(node, selected: selected)
        }
        .buttonStyle(.pressable)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .padding(.leading, CGFloat(node.depth) * 20)
        #else
        NavigationLink(value: GoalRoute(id: node.goal.id)) { rowCard(node, selected: false) }
            .buttonStyle(.pressable)
            .padding(.leading, CGFloat(node.depth) * 20)
        #endif
    }

    private func rowCard(_ node: Node, selected: Bool) -> some View {
        HStack(alignment: .top, spacing: MaeveSpace.s) {
            GoalRow(goal: node.goal, depth: node.depth, subtitles: subtitles)
            VStack(alignment: .trailing, spacing: MaeveSpace.s) {
                Menu {
                    rowMenu(node.goal, siblings: node.siblings)
                } label: {
                    Image(systemName: "ellipsis")
                }
                .menuStyle(.button)
                .buttonStyle(.icon(size: 28))
                .menuIndicator(.hidden)
                .fixedSize()
                .accessibilityLabel("More actions")
                if node.goal.surfacedBlockedCount > 0 {
                    Text("\(node.goal.surfacedBlockedCount)")
                        .font(.system(size: 11, weight: .bold)).monospacedDigit()
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6).frame(minWidth: 20, minHeight: 20)
                        .background(MaeveColor.accent, in: .capsule)
                        .accessibilityLabel("\(node.goal.surfacedBlockedCount) held back")
                }
            }
        }
        .softCard(padding: MaeveSpace.m)
        .overlay {
            RoundedRectangle(cornerRadius: MaeveRadius.card, style: .continuous)
                .strokeBorder(MaeveColor.accent.opacity(selected ? 0.9 : 0), lineWidth: 1.5)
        }
        .contentShape(.rect(cornerRadius: MaeveRadius.card))
        .contextMenu { rowMenu(node.goal, siblings: node.siblings) }
    }

    /// Row overflow / context menu.
    @ViewBuilder
    private func rowMenu(_ goal: Goal, siblings: [Goal]) -> some View {
        if goal.isRunning {
            Button("Stop", role: .destructive) {
                if let runId = goal.runningRunId { run { try await model.stopGoalRun(goalId: goal.id, runId: runId) } }
            }
        } else if goal.status != .archived {
            Button("Run now") { run { _ = try await model.runGoal(goal.id) } }
        }
        if goal.status == .active || goal.status == .needsYou {
            Button("Pause") { patch(goal, PatchGoalBody(status: .paused)) }
        } else if goal.status == .paused {
            Button("Resume") { patch(goal, PatchGoalBody(status: .active)) }
        }
        if goal.status == .done || goal.status == .archived {
            Button("Reactivate") { patch(goal, PatchGoalBody(status: .active)) }
        } else {
            Button("Mark complete") { patch(goal, PatchGoalBody(status: .done)) }
        }
        Button("Discuss") { discuss(goal) }
        Divider()
        Button("Add sub-goal") { newGoal = NewGoalRequest(parentId: goal.id) }
        if goal.parentId != nil {
            Button("Detach") { patch(goal, PatchGoalBody(parent: .clear)) }
        }
        let candidates = nestCandidates(for: goal)
        if !candidates.isEmpty {
            Menu("Nest under…") {
                ForEach(candidates) { parent in
                    Button(parent.title) { patch(goal, PatchGoalBody(parent: .set(parent.id))) }
                }
            }
        }
        if order == .manual, siblings.count > 1 {
            let index = siblings.firstIndex { $0.id == goal.id } ?? 0
            Button("Move up") { move(goal, in: siblings, by: -1) }.disabled(index == 0)
            Button("Move down") { move(goal, in: siblings, by: 1) }.disabled(index >= siblings.count - 1)
        }
        Divider()
        Button("Rename") { renameText = goal.title; renaming = goal }
        Button("Delete", role: .destructive) { deleting = goal }
    }

    /// Empty state: mascot, copy, New goal, category chips with sample previews.
    private var emptyState: some View {
        VStack(spacing: MaeveSpace.l) {
            MascotView(state: model.mascot, celebrate: model.celebrateCount).frame(width: 120, height: 120)
            Text("No goals yet").font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
            Text("Tell \(model.agentName) a goal once and she keeps working on it in the background — on a schedule, step by step — and reports back when it matters.")
                .font(MaeveFont.body)
                .multilineTextAlignment(.center)
                .foregroundStyle(MaeveColor.textSecondary)
            Button("New goal", systemImage: "plus") { newGoal = NewGoalRequest() }.buttonStyle(.capsule(.primary))
            GoalSamplesView(compact: false) { preview = $0 }
                .softCard()
                .padding(.top, MaeveSpace.s)
        }
        .frame(maxWidth: 520)
        .frame(maxWidth: .infinity)
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            sortMenu
            Button { newGoal = NewGoalRequest() } label: { Label("New goal", systemImage: "plus") }
                .keyboardShortcut("n", modifiers: [.command, .shift])
        }
    }

    // MARK: Tree and order

    /// Display order for one section: roots first (a goal whose parent is outside the section counts as a root), each
    /// followed by its sub-goals, indented (SPEC §4.10 A). Siblings follow the sort picker; `needs_you` always first.
    private func tree(_ items: [Goal]) -> [Node] {
        let ids = Set(items.map(\.id))
        var out: [Node] = []
        var visited = Set<String>()
        func children(of parent: String?) -> [Goal] {
            sorted(items.filter { goal in
                let effectiveParent = goal.parentId.flatMap { ids.contains($0) ? $0 : nil }
                return effectiveParent == parent
            })
        }
        func walk(_ parent: String?, _ depth: Int) {
            let siblings = children(of: parent)
            for goal in siblings where !visited.contains(goal.id) {
                visited.insert(goal.id)
                out.append(Node(goal: goal, depth: depth, siblings: siblings))
                walk(goal.id, depth + 1)
            }
        }
        walk(nil, 0)
        return out
    }

    private func sorted(_ goals: [Goal]) -> [Goal] {
        goals.sorted { a, b in
            if (a.status == .needsYou) != (b.status == .needsYou) { return a.status == .needsYou }
            switch order {
            case .manual:
                return a.position != b.position ? a.position < b.position : a.createdAt < b.createdAt
            case .nextRun:
                switch (a.nextRunAt, b.nextRunAt) {
                case let (x?, y?): return x < y
                case (.some, nil): return true
                case (nil, .some): return false
                default: return a.createdAt < b.createdAt
                }
            case .title:
                return a.title.localizedStandardCompare(b.title) == .orderedAscending
            case .created:
                return a.createdAt > b.createdAt
            }
        }
    }

    /// Goals this one may be nested under: not itself, not its descendants, not its current parent, not archived.
    private func nestCandidates(for goal: Goal) -> [Goal] {
        var descendants = Set<String>()
        var frontier = [goal.id]
        while let id = frontier.popLast() {
            for child in goals where child.parentId == id && !descendants.contains(child.id) {
                descendants.insert(child.id)
                frontier.append(child.id)
            }
        }
        return goals.filter { $0.id != goal.id && $0.id != goal.parentId && $0.status != .archived && !descendants.contains($0.id) }
    }

    /// Move up / down: renumber the siblings in the new order (positions are "manual order among siblings").
    /// ponytail: one PATCH per sibling whose position changes; fine for the handful of goals one owner keeps.
    private func move(_ goal: Goal, in siblings: [Goal], by delta: Int) {
        guard let index = siblings.firstIndex(where: { $0.id == goal.id }) else { return }
        let target = index + delta
        guard siblings.indices.contains(target) else { return }
        var reordered = siblings
        reordered.swapAt(index, target)
        run {
            for (position, item) in reordered.enumerated() where item.position != position {
                try await model.patchGoal(item.id, PatchGoalBody(position: position))
            }
        }
    }

    // MARK: Actions

    private func open(_ id: String) {
        #if os(macOS)
        selectedGoalId = id
        #else
        deepLinked = GoalRoute(id: id)
        #endif
    }

    private func patch(_ goal: Goal, _ body: PatchGoalBody) {
        run { try await model.patchGoal(goal.id, body) }
    }

    /// Discuss on a goal: side chat with `goal_id` (the server posts the goal context, SPEC §3.2).
    private func discuss(_ goal: Goal) {
        run { _ = try await model.createThread(title: goal.title, goalId: goal.id) }
    }

    /// Discuss on a sample (`goals_null_state_sample_discuss_click`): there is no goal yet, so start the conversation in main.
    private func discuss(_ sample: GoalSample) {
        let plan = sample.steps.enumerated().map { "\($0.offset + 1). \($0.element)" }.joined(separator: " ")
        let text = "I'm thinking about a goal: \"\(sample.title)\". The plan could be: \(plan) Schedule: \(sample.schedule.summary). What would you change before we start?"
        run {
            try await model.sendMessage(text, threadId: "main")
            model.select(thread: "main")
        }
    }

    private func start(_ sample: GoalSample) {
        let body = CreateGoalBody(title: sample.title, steps: sample.steps.map { GoalStep(title: $0) }, schedule: sample.schedule,
                                  firstRun: "now", parentId: nil, ideaId: nil)
        run { open(try await model.createGoal(body).id) }
    }

    /// Suggested → Start (`POST /api/goals { …, idea_id }` marks the idea done).
    private func start(_ idea: Idea, _ proposal: ProposedGoal) {
        let body = CreateGoalBody(title: proposal.title, steps: proposal.steps.map { GoalStep(title: $0) }, schedule: proposal.schedule,
                                  firstRun: nil, parentId: nil, ideaId: idea.id)
        run { open(try await model.createGoal(body).id) }
    }

    private func run(_ operation: @MainActor @escaping () async throws -> Void) {
        Task {
            do { try await operation() } catch { self.error = error.localizedDescription }
        }
    }
}

/// One goal row (SPEC §4.10 A): status glyph, title, status chip, next run, next step, progress line and capsule bar,
/// `created_tainted` glyph. Sub-goals are indented by the caller (`depth` only switches the glyph).
struct GoalRow: View {
    let goal: Goal
    var depth = 0
    var subtitles = true

    var body: some View {
        HStack(alignment: .top, spacing: MaeveSpace.m) {
            Image(systemName: depth > 0 ? "arrow.turn.down.right" : goal.status.symbolName)
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(goal.status.chipColor)
                .frame(width: 32, height: 32)
                .background(MaeveColor.fillMuted, in: .rect(cornerRadius: 10, style: .continuous))
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text(goal.title)
                        .font(MaeveFont.cardTitle)
                        .foregroundStyle(MaeveColor.textPrimary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    if goal.createdTainted {
                        Image(systemName: "exclamationmark.shield").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.warning)
                            .help("Created while a thread was flagged for prompt injection")
                    }
                    if goal.isRunning { ProgressView().controlSize(.mini) }
                }
                HStack(spacing: 6) {
                    GoalsChip(text: goal.status.displayName, color: goal.status.chipColor)
                    Text(goal.nextRunText).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                }
                if subtitles {
                    if let step = goal.nextStep {
                        Label(step.title, systemImage: "arrow.right.circle")
                            .font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                    }
                    if let progress = goal.progress, !progress.isEmpty {
                        Text(progress).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary).lineLimit(2)
                    }
                    if !goal.steps.isEmpty {
                        HStack(spacing: MaeveSpace.s) {
                            CapsuleProgress(value: Double(goal.doneCount) / Double(goal.steps.count),
                                            tint: goal.status == .done ? MaeveColor.success : MaeveColor.accent)
                            Text("\(goal.doneCount)/\(goal.steps.count)")
                                .font(MaeveFont.timestamp).monospacedDigit().foregroundStyle(MaeveColor.textTertiary)
                        }
                        .padding(.top, 2)
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .contentShape(.rect)
    }
}
