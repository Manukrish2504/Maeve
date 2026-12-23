import SwiftUI

/// Goal detail (SPEC §4.10 A): plan steps with checkboxes (→ `PATCH steps`),
/// schedule editor, Run now / Stop / Pause / Resume / Mark complete / Reactivate / Discuss / Add sub-goal / Rename / Delete,
/// History (goal runs with deferred approvals), Related (side chats, audit, pending approval) and Permissions (per-goal rules).
/// Reads the live goal from `AppModel.goals` so every `goal.updated` is reflected.
struct GoalDetailView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let goalId: String
    /// macOS two-column layout: taps on sub-goals move the list selection. iOS pushes a `NavigationLink` instead.
    var onOpenGoal: ((String) -> Void)? = nil

    @State private var editedSchedule: Schedule?
    /// nil = untouched; `.some(nil)` = the owner switched the trigger off in the schedule editor.
    @State private var editedTrigger: GoalTrigger??
    @State private var pickingInstant = Credentials.setting("MAEVE_PICK_INSTANT") == "1"   // dev shortcut: open "Make this instant" for screenshots
    @State private var newStep = ""
    @State private var relatedAudit: [AuditRow] = []
    @State private var addingSubgoal = false
    @State private var renaming = false
    @State private var renameText = ""
    @State private var confirmDelete = false
    @State private var error: String?

    var body: some View {
        if let goal = model.goals.first(where: { $0.id == goalId }) {
            content(goal)
        } else {
            ContentUnavailableView("Goal not found", systemImage: "target", description: Text("It may have been deleted or archived."))
        }
    }

    private func content(_ goal: Goal) -> some View {
        Form {
            header(goal)
            if goal.isRunning { runningSection(goal) }
            triggerSection(goal)
            planSection(goal)
            scheduleSection(goal)
            subgoalsSection(goal)
            historySection(goal)
            relatedSection(goal)
            permissionsSection(goal)
        }
        .formStyle(.maeve)
        .navigationTitle(goal.title)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        #if os(iOS)
        .toolbar { toolbar(goal) }
        #endif
        .task(id: goal.id) { await load(goal) }
        .maeveSheet(isPresented: $pickingInstant) {
            WhatsAppChatPicker(title: "Make this instant", initialQuery: goal.guessedContactName) { chat in
                patch(goal, PatchGoalBody(trigger: .some(.whatsapp(chat))))
            }
            .environment(model)
        }
        .maeveSheet(isPresented: $addingSubgoal, outsideClickCloses: false) {
            GoalEditorSheet(parentId: goal.id) { created in onOpenGoal?(created.id) }.environment(model)
        }
        .alert("Rename goal", isPresented: $renaming) {
            TextField("Title", text: $renameText)
            Button("Save") {
                let title = renameText.trimmingCharacters(in: .whitespaces)
                if !title.isEmpty { patch(goal, PatchGoalBody(title: title)) }
            }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Delete \"\(goal.title)\"?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                run { try await model.deleteGoal(goal.id); dismiss() }
            }
        } message: {
            Text("Its run history is kept. You can reactivate it from Archived.")
        }
        .alert("Something went wrong", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK") {}
        } message: {
            Text(error ?? "")
        }
    }

    // MARK: Sections

    private func header(_ goal: Goal) -> some View {
        Section {
            VStack(alignment: .leading, spacing: MaeveSpace.m) {
                #if os(macOS)
                HStack(alignment: .firstTextBaseline, spacing: MaeveSpace.s) {
                    Text(goal.title).font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: MaeveSpace.s)
                    moreMenu(goal)
                        .menuStyle(.button)
                        .buttonStyle(.icon)
                        .menuIndicator(.hidden)
                        .fixedSize()
                }
                #endif
                HStack(spacing: MaeveSpace.s) {
                    GoalsChip(text: goal.status.displayName, color: goal.status.chipColor)
                    Text(goal.nextRunText).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                    Spacer()
                    if goal.createdTainted {
                        Image(systemName: "exclamationmark.shield").foregroundStyle(MaeveColor.warning)
                            .help("Created while a thread was flagged for prompt injection; its steps are treated with extra care.")
                    }
                }
                if !goal.steps.isEmpty {
                    HStack(spacing: MaeveSpace.s) {
                        CapsuleProgress(value: Double(goal.doneCount) / Double(goal.steps.count),
                                        tint: goal.status == .done ? MaeveColor.success : MaeveColor.accent)
                        Text("\(goal.doneCount) of \(goal.steps.count) steps")
                            .font(MaeveFont.timestamp).monospacedDigit().foregroundStyle(MaeveColor.textSecondary)
                    }
                }
                if let progress = goal.progress, !progress.isEmpty {
                    Text(progress).font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary)
                }
                if goal.surfacedBlockedCount > 0, let blocked = goal.blockedMessage {
                    Label(blocked, systemImage: "bell.slash")
                        .font(MaeveFont.secondary)
                        .foregroundStyle(MaeveColor.textPrimary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .innerBox()
                }
                FlowLayout {
                    if goal.isRunning {
                        Button("Stop", systemImage: "stop.fill", role: .destructive) { stopRun(goal) }.buttonStyle(.capsule(.destructive))
                    } else if goal.status != .archived {
                        Button("Run now", systemImage: "play.fill") { run { _ = try await model.runGoal(goal.id) } }.buttonStyle(.capsule(.primary))
                    }
                    if goal.status == .active || goal.status == .needsYou {
                        Button("Pause") { patch(goal, PatchGoalBody(status: .paused)) }.buttonStyle(.capsule(.secondary))
                    } else if goal.status == .paused {
                        Button("Resume") { patch(goal, PatchGoalBody(status: .active)) }.buttonStyle(.capsule(.secondary))
                    }
                    if goal.status == .done || goal.status == .archived {
                        Button("Reactivate") { patch(goal, PatchGoalBody(status: .active)) }.buttonStyle(.capsule(.secondary))
                    } else {
                        Button("Mark complete") { patch(goal, PatchGoalBody(status: .done)) }.buttonStyle(.capsule(.secondary))
                    }
                    Button("Discuss", systemImage: "bubble.left") { discuss(goal) }.buttonStyle(.capsule(.secondary))
                }
                .padding(.top, 2)
            }
            .padding(.vertical, MaeveSpace.xs)
        }
    }

    private func runningSection(_ goal: Goal) -> some View {
        Section {
            HStack {
                ProgressView().controlSize(.small)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Working on it…").font(MaeveFont.cardTitle)
                    if let run = currentRun(goal), let started = run.startedAt {
                        Text("Started \(ScheduleTime.relative(started)) · \(run.trigger.displayName)").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                    }
                }
                Spacer()
                Button("Stop", role: .destructive) { stopRun(goal) }.buttonStyle(.capsule(.destructive))
            }
        }
    }

    private func planSection(_ goal: Goal) -> some View {
        Section {
            ForEach(Array(goal.steps.enumerated()), id: \.offset) { index, step in
                Button {
                    var steps = goal.steps
                    steps[index].done.toggle()
                    patch(goal, PatchGoalBody(steps: steps))
                } label: {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: step.done ? "checkmark.circle.fill" : "circle")
                            .font(.system(size: 17))
                            .foregroundStyle(step.done ? MaeveColor.accent : MaeveColor.textTertiary)
                            .contentTransition(.symbolEffect(.replace))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(step.title).strikethrough(step.done).foregroundStyle(step.done ? MaeveColor.textSecondary : MaeveColor.textPrimary)
                            if let note = step.note, !note.isEmpty {
                                Text(note).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                            }
                        }
                        Spacer()
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .contextMenu {
                    Button("Remove step", role: .destructive) {
                        var steps = goal.steps
                        steps.remove(at: index)
                        patch(goal, PatchGoalBody(steps: steps))
                    }
                }
            }
            .onDelete { offsets in
                var steps = goal.steps
                steps.remove(atOffsets: offsets)
                patch(goal, PatchGoalBody(steps: steps))
            }
            HStack {
                TextField("Add a step", text: $newStep).textFieldStyle(.plain).onSubmit { addStep(goal) }
                Button("Add") { addStep(goal) }
                    .buttonStyle(.capsule(.secondary))
                    .disabled(newStep.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        } header: {
            Text(goal.steps.isEmpty ? "Plan" : "Plan · \(goal.doneCount) of \(goal.steps.count) done")
        }
    }

    /// SPEC §4.10 event trigger: what wakes the goal, today's replies against the cap, Remove; or "Make this instant" for
    /// a goal that talks about WhatsApp but still runs on a timer (the owner picks the chat — never guessed silently).
    @ViewBuilder
    private func triggerSection(_ goal: Goal) -> some View {
        if let trigger = goal.trigger {
            Section("Instant") {
                Label(trigger.summary, systemImage: "bolt.fill").foregroundStyle(MaeveColor.textPrimary)
                LabeledContent("Replies today", value: "\(goal.repliesToday ?? 0) of \(trigger.dailyReplyCap ?? 20)")
                Text("Replies still ask first unless you chose “Always allow messages to \(trigger.contactsLabel)”. At most one reply per 30 seconds.")
                    .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                HStack {
                    Button("Change chat") { pickingInstant = true }.buttonStyle(.capsule(.secondary))
                    Button("Remove trigger", role: .destructive) { patch(goal, PatchGoalBody(trigger: .some(nil))) }.buttonStyle(.capsule(.destructive))
                }
            }
        } else if goal.kind == .goal, goal.mentionsWhatsApp, goal.status != .archived {
            Section {
                VStack(alignment: .leading, spacing: MaeveSpace.s) {
                    Label("This goal runs on a timer", systemImage: "clock")
                        .font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary)
                    Text("Make it instant to run within seconds whenever the person messages you on WhatsApp.")
                        .font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                    Button("Make this instant", systemImage: "bolt.fill") { pickingInstant = true }.buttonStyle(.capsule(.primary))
                }
                .padding(.vertical, MaeveSpace.xs)
            }
        }
    }

    private func scheduleSection(_ goal: Goal) -> some View {
        Section("Schedule") {
            ScheduleEditor(schedule: Binding(get: { editedSchedule ?? goal.schedule }, set: { editedSchedule = $0 }),
                           trigger: Binding(get: { editedTrigger ?? goal.trigger }, set: { editedTrigger = .some($0) }),
                           guessedName: goal.guessedContactName)
            let triggerChanged = editedTrigger.map { $0 != goal.trigger } ?? false
            if (editedSchedule.map { $0 != goal.schedule } ?? false) || triggerChanged {
                HStack {
                    Button("Save schedule") {
                        run {
                            try await model.patchGoal(goal.id, PatchGoalBody(schedule: editedSchedule, trigger: triggerChanged ? editedTrigger : nil))
                            editedSchedule = nil
                            editedTrigger = nil
                        }
                    }
                    .buttonStyle(.capsule(.primary))
                    Button("Revert") { editedSchedule = nil; editedTrigger = nil }.buttonStyle(.capsule(.secondary))
                }
            }
            if let next = goal.nextRunAt {
                LabeledContent("Next run", value: "\(ScheduleTime.relative(next)) · \(next.formatted(date: .abbreviated, time: .shortened))")
            }
            if let last = goal.lastRunAt {
                LabeledContent("Last run", value: last.formatted(date: .abbreviated, time: .shortened))
            }
            LabeledContent("Runs so far", value: "\(goal.runCount)")
        }
    }

    @ViewBuilder
    private func subgoalsSection(_ goal: Goal) -> some View {
        let children = model.goals.filter { $0.parentId == goal.id && $0.kind == .goal && $0.status != .archived }
        if !children.isEmpty {
            Section("Sub-goals") {
                ForEach(children) { child in
                    goalLink(child) {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(child.title)
                                if let step = child.nextStep { Text(step.title).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1) }
                            }
                            Spacer()
                            GoalsChip(text: child.status.displayName, color: child.status.chipColor)
                        }
                    }
                }
            }
        }
        if let parentId = goal.parentId, let parent = model.goals.first(where: { $0.id == parentId }) {
            Section("Part of") {
                goalLink(parent) { Label(parent.title, systemImage: "arrow.turn.left.up") }
            }
        }
    }

    @ViewBuilder
    private func goalLink(_ goal: Goal, @ViewBuilder label: () -> some View) -> some View {
        #if os(macOS)
        Button { onOpenGoal?(goal.id) } label: { label().contentShape(.rect) }.buttonStyle(.plain)
        #else
        NavigationLink(value: GoalRoute(id: goal.id)) { label() }
        #endif
    }

    private func historySection(_ goal: Goal) -> some View {
        Section("History") {
            let runs = model.goalRuns[goal.id] ?? []
            if runs.isEmpty {
                Text(goal.runCount == 0 ? "No runs yet." : "Loading…").foregroundStyle(MaeveColor.textSecondary)
            }
            ForEach(runs) { run in
                GoalRunRow(run: run, approval: approval(for: run),
                           onStop: { stopRun(goal, runId: run.id) },
                           onOpenApproval: { approval in model.open(CardRef(approvalId: approval.id), threadId: approval.cardThreadId) })
            }
        }
    }

    private func relatedSection(_ goal: Goal) -> some View {
        Section("Related") {
            let chats = model.threads.filter { $0.goalId == goal.id && $0.kind == .side }
            let pending = goal.pendingApprovalId.flatMap { id in model.approvals.first { $0.id == id } }
            if chats.isEmpty && relatedAudit.isEmpty && pending == nil {
                Text("Nothing yet. Discuss opens a side chat about this goal.").foregroundStyle(MaeveColor.textSecondary)
            }
            if let pending {
                Button { model.open(CardRef(approvalId: pending.id), threadId: pending.cardThreadId) } label: {
                    Label {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(pending.title)
                            Text("Waiting for you" + (pending.summary.map { " · \($0)" } ?? "")).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(2)
                        }
                    } icon: {
                        Image(systemName: "flag.fill").foregroundStyle(MaeveColor.warning)
                    }
                }
            }
            ForEach(chats) { thread in
                Button { model.select(thread: thread.id) } label: {
                    Label {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(thread.title)
                            if let preview = thread.lastMessagePreview, !preview.isEmpty {
                                Text(preview).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                            }
                        }
                    } icon: {
                        Image(systemName: "bubble.left.and.bubble.right")
                    }
                }
            }
            ForEach(relatedAudit) { row in
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.line ?? row.tool).lineLimit(1)
                    Text("\(ScheduleTime.relative(row.ts)) · \(row.decision.rawValue)").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                }
            }
            if goal.runCount > 0 || !relatedAudit.isEmpty {
                Button("See all in Activity", systemImage: "arrow.right") {
                    model.deepLink = CardRef(goalId: goal.id, deeplink: "activity")
                    model.select(tab: .activity)
                }
            }
        }
    }

    private func permissionsSection(_ goal: Goal) -> some View {
        Section {
            let rules = model.rules.filter { $0.goalId == goal.id }
            if rules.isEmpty {
                Text("No rules for this goal yet. Approvals raised by this goal offer \"For this goal\".").foregroundStyle(MaeveColor.textSecondary)
            }
            ForEach(rules) { rule in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(rule.label)
                        Text("\(rule.scope.rawValue) · used \(rule.useCount)×").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                    }
                    Spacer()
                    Button("Revoke") { run { try await model.deleteRule(rule.id) } }.buttonStyle(.capsule(.secondary))
                }
            }
        } header: {
            Text("Permissions")
        }
    }

    @ToolbarContentBuilder
    private func toolbar(_ goal: Goal) -> some ToolbarContent {
        ToolbarItem(placement: .primaryAction) { moreMenu(goal) }
    }

    private func moreMenu(_ goal: Goal) -> some View {
        Menu {
            if goal.status == .done || goal.status == .archived {
                Button("Reactivate") { patch(goal, PatchGoalBody(status: .active)) }
            } else {
                Button("Mark complete") { patch(goal, PatchGoalBody(status: .done)) }
            }
            Button("Discuss") { discuss(goal) }
            Divider()
            Button("Add sub-goal") { addingSubgoal = true }
            Button("Rename") { renameText = goal.title; renaming = true }
            Divider()
            Button("Delete", role: .destructive) { confirmDelete = true }
        } label: {
            Label("More", systemImage: "ellipsis")
        }
        .help("More")
    }

    // MARK: Data and actions

    private func load(_ goal: Goal) async {
        editedSchedule = nil
        editedTrigger = nil
        relatedAudit = []
        await model.loadGoalRuns(goalId: goal.id)
        if goal.surfacedBlockedCount > 0 {
            try? await model.patchGoal(goal.id, PatchGoalBody(seen: true))   // SPEC §4.10: opening the goal clears the badge
        }
        relatedAudit = (try? await model.api.audit(goalId: goal.id, limit: 5).items) ?? []
    }

    private func currentRun(_ goal: Goal) -> GoalRun? {
        guard let id = goal.runningRunId else { return nil }
        return model.goalRuns[goal.id]?.first { $0.id == id }
    }

    private func approval(for run: GoalRun) -> Approval? {
        guard let id = run.approvalId else { return nil }
        return model.approvals.first { $0.id == id }
    }

    private func addStep(_ goal: Goal) {
        let text = newStep.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return }
        newStep = ""
        patch(goal, PatchGoalBody(steps: goal.steps + [GoalStep(title: text)]))
    }

    private func stopRun(_ goal: Goal, runId: String? = nil) {
        guard let runId = runId ?? goal.runningRunId else { return }
        run { try await model.stopGoalRun(goalId: goal.id, runId: runId) }
    }

    /// Discuss: a side chat with `goal_id`; the server posts the goal context (SPEC §3.2).
    private func discuss(_ goal: Goal) {
        run { _ = try await model.createThread(title: goal.title, goalId: goal.id) }
    }

    private func patch(_ goal: Goal, _ body: PatchGoalBody) {
        run { try await model.patchGoal(goal.id, body) }
    }

    private func run(_ operation: @MainActor @escaping () async throws -> Void) {
        Task {
            do { try await operation() } catch { self.error = error.localizedDescription }
        }
    }
}

/// One `goal_runs` row (PROTOCOL §3.7 GoalRun): status, trigger, when, duration, progress or error, surfaced glyph,
/// Stop on `running`, the deferred approval on `deferred`.
private struct GoalRunRow: View {
    let run: GoalRun
    let approval: Approval?
    var onStop: () -> Void
    var onOpenApproval: (Approval) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                GoalsChip(text: run.status.displayName, color: run.status.chipColor)
                Text(run.trigger.displayName).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                if let started = run.startedAt { Text(ScheduleTime.relative(started)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary) }
                Spacer()
                if run.surfaced == true {
                    Image(systemName: "paperplane.fill").foregroundStyle(MaeveColor.accent).help("Surfaced to the main chat")
                }
                if run.status == .running {
                    Button("Stop", role: .destructive, action: onStop).buttonStyle(.capsule(.destructive))
                }
            }
            if let message = run.message, run.surfaced == true, !message.isEmpty {
                Text(message).font(MaeveFont.secondary)
            } else if let progress = run.progress, !progress.isEmpty {
                Text(progress).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary).lineLimit(3)
            }
            if let error = run.error, !error.isEmpty {
                Text(error).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger)
            }
            if run.status == .deferred {
                if let approval {
                    Button {
                        onOpenApproval(approval)
                    } label: {
                        Label(approval.status == .pending ? "Waiting for your approval: \(approval.title)" : "Approval \(approval.status.rawValue): \(approval.title)",
                              systemImage: "flag")
                            .font(MaeveFont.timestamp)
                    }
                } else {
                    Text("Paused on an approval.").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.warning)
                }
            }
            HStack(spacing: 10) {
                if let ms = run.durationMs { Text(ScheduleTime.duration(ms: ms)) }
                if let turns = run.numTurns { Text("\(turns) turns") }
                if let cost = run.costUsd { Text(cost, format: .currency(code: "USD")) }
            }
            .font(.caption2).foregroundStyle(MaeveColor.textTertiary)
        }
        .padding(.vertical, 2)
    }
}
