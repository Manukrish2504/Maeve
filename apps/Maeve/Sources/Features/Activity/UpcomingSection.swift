import SwiftUI

/// Upcoming (SPEC §4.14; UI §3.4 scheduled tasks): the next goal runs + follow-ups. Row context menu: Run now / Edit schedule /
/// History / Delete (confirm); running rows get Stop; follow-ups get Cancel. Follow-ups are fetched here because
/// `GET /api/goals` defaults to `kind=goal` (SPEC §4.10).
struct UpcomingSection: View {
    var filter: ActivityFilter? = nil
    var limit = 10
    @Environment(AppModel.self) private var model
    @State private var followups: [Goal] = []
    @State private var editing: Goal?
    @State private var history: Goal?
    @State private var deleting: Goal?
    @State private var failure: String?

    private var rows: [Goal] {
        var seen = Set<String>()
        return Array((model.goals + followups)
            .filter { seen.insert($0.id).inserted }
            .filter { ($0.status == .active || $0.status == .needsYou) && ($0.nextRunAt != nil || $0.runningRunId != nil) }
            .filter { filter?.matches($0) ?? true }
            .sorted { sortKey($0) < sortKey($1) }
            .prefix(limit))
    }

    private func sortKey(_ goal: Goal) -> Date { goal.runningRunId != nil ? .distantPast : (goal.nextRunAt ?? .distantFuture) }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            ActivityHeader(title: "Upcoming")
            if rows.isEmpty { ActivityEmpty(text: "Nothing scheduled.") }
            ForEach(rows) { goal in row(goal) }
            if let failure { ActivityError(text: failure) { Task { await loadFollowups() } } }
        }
        .task { await loadFollowups() }
        .maeveSheet(item: $editing, outsideClickCloses: false) { UpcomingScheduleSheet(goal: $0) }
        .maeveSheet(item: $history) { UpcomingHistorySheet(goal: $0) }
        .confirmationDialog(Text(deleting?.kind == .followup ? "Cancel this follow-up?" : "Delete \"\(deleting?.title ?? "")\"?"),
                            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible, presenting: deleting) { goal in
            Button(goal.kind == .followup ? "Cancel follow-up" : "Delete", role: .destructive) {
                Task {
                    await run { try await model.deleteGoal(goal.id) }
                    followups.removeAll { $0.id == goal.id }   // ponytail: cross-device cancels refresh on next appear
                }
            }
        } message: { goal in
            Text(goal.kind == .followup ? "\(model.agentName) won't follow up on this." : "The goal is archived with its history and can be reactivated from Goals.")
        }
    }

    private func row(_ goal: Goal) -> some View {
        ActivityRow(icon: goal.kind == .followup ? "clock" : "target",
                    tint: goal.status == .needsYou ? MaeveColor.warning : MaeveColor.textPrimary,
                    title: goal.kind == .followup ? (goal.followupMessage ?? goal.title) : goal.title,
                    subtitle: subtitle(goal)) {
            if let runId = goal.runningRunId {
                Button("Stop") { Task { await run { try await model.stopGoalRun(goalId: goal.id, runId: runId) } } }
                    .buttonStyle(.capsule())
            } else if goal.kind == .followup {
                Button("Cancel") { deleting = goal }.buttonStyle(.capsule())
            }
        }
        .contextMenu {
            if goal.kind == .followup {
                Button("Cancel follow-up", systemImage: "xmark.circle", role: .destructive) { deleting = goal }
            } else {
                Button("Run now", systemImage: "play") { Task { await run { _ = try await model.runGoal(goal.id) } } }
                Button("Edit schedule", systemImage: "calendar") { editing = goal }
                Button("History", systemImage: "clock.arrow.circlepath") { history = goal }
                Divider()
                Button("Delete", systemImage: "trash", role: .destructive) { deleting = goal }
            }
        }
    }

    private func subtitle(_ goal: Goal) -> String {
        if goal.runningRunId != nil { return "Running now" }
        if goal.status == .needsYou { return "Needs you" }
        guard let next = goal.nextRunAt else { return "Paused" }
        let relative = next.formatted(.relative(presentation: .named))
        return goal.kind == .followup ? "Follow-up \(relative)" : "Runs \(relative) · \(goal.schedule.upcomingText)"
    }

    private func loadFollowups() async {
        do { followups = try await model.api.goals(kind: "followup") } catch { failure = error.localizedDescription }
    }

    private func run(_ work: () async throws -> Void) async {
        do { try await work(); failure = nil } catch { failure = error.localizedDescription }
    }
}

nonisolated extension Schedule {
    /// Short human text for rows (SPEC §8.1 schedule object).
    var upcomingText: String {
        switch self {
        case .interval(let minutes):
            minutes % 60 == 0 ? "every \(minutes / 60) h" : "every \(minutes) min"
        case .daily(let at): "daily at \(at)"
        case .weekly(let days, let at):
            "weekly " + days.sorted().map { Calendar.current.shortWeekdaySymbols[max(0, min(6, $0))] }.joined(separator: ", ") + " at \(at)"
        case .cron(let expr): "cron \(expr)"
        case .manual: "manual"
        case .unknown(let type): type
        }
    }
}

/// Edit schedule (UI §3.4 `status_task_edit_click`, `task_schedule_expand`): interval / daily / weekly / manual; cron is read-only
/// ("Set in chat") and can be replaced by picking another type (SPEC §4.10).
struct UpcomingScheduleSheet: View {
    let goal: Goal
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var type: String
    @State private var minutes = 60
    @State private var time = Date()
    @State private var days: Set<Int> = [1]
    @State private var cronExpr = ""
    @State private var failure: String?

    init(goal: Goal) {
        self.goal = goal
        _type = State(initialValue: goal.schedule.type)
        switch goal.schedule {
        case .interval(let minutes): _minutes = State(initialValue: minutes)
        case .daily(let at): _time = State(initialValue: Self.date(from: at))
        case .weekly(let days, let at):
            _days = State(initialValue: Set(days))
            _time = State(initialValue: Self.date(from: at))
        case .cron(let expr): _cronExpr = State(initialValue: expr)
        case .manual, .unknown: break
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                MaeveDropdown("Schedule", selection: $type, options: [("interval", "Every…"), ("daily", "Daily"), ("weekly", "Weekly"), ("manual", "Manual")]
                    .map { MaeveOption(value: $0.0, label: $0.1) } + (goal.schedule.type == "cron" ? [MaeveOption(value: "cron", label: "Cron")] : []))
                switch type {
                case "interval":
                    Stepper("Every \(minutes) min", value: $minutes, in: 5...10080, step: 5)
                case "daily":
                    DatePicker("At", selection: $time, displayedComponents: .hourAndMinute)
                case "weekly":
                    ForEach(0..<7, id: \.self) { day in
                        Toggle(Calendar.current.weekdaySymbols[day], isOn: Binding(
                            get: { days.contains(day) },
                            set: { if $0 { days.insert(day) } else { days.remove(day) } }
                        ))
                    }
                    DatePicker("At", selection: $time, displayedComponents: .hourAndMinute)
                case "cron":
                    LabeledContent("Expression", value: cronExpr)
                    Text("Set in chat — ask \(model.agentName) to change it, or pick another type above to replace it.")
                        .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                default:
                    Text("Runs only when you tap Run now.").foregroundStyle(MaeveColor.textSecondary)
                }
                if let failure { Text(failure).foregroundStyle(MaeveColor.danger) }
            }
            .formStyle(.maeve)
            .navigationTitle("Edit schedule")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        Task {
                            do { try await model.patchGoal(goal.id, PatchGoalBody(schedule: schedule)); dismiss() } catch { failure = error.localizedDescription }
                        }
                    }
                    .disabled(type == "cron" || (type == "weekly" && days.isEmpty))
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 360)
        #endif
    }

    private var schedule: Schedule {
        switch type {
        case "interval": .interval(minutes: minutes)
        case "daily": .daily(at: Self.hhmm(time))
        case "weekly": .weekly(days: days.sorted(), at: Self.hhmm(time))
        default: .manual
        }
    }

    private static let formatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm"
        return formatter
    }()

    private static func hhmm(_ date: Date) -> String { formatter.string(from: date) }
    private static func date(from hhmm: String) -> Date {
        let parts = hhmm.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2 else { return .now }
        return Calendar.current.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: .now) ?? .now
    }
}

/// Run history (UI §3.4 `status_task_view_history_click`): status, progress, duration, surfaced?, Stop on `running` (SPEC §4.10).
struct UpcomingHistorySheet: View {
    let goal: Goal
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                let runs = model.goalRuns[goal.id] ?? []
                if runs.isEmpty { Text("No runs yet.").foregroundStyle(MaeveColor.textSecondary) }
                ForEach(runs) { run in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(run.status.rawValue.capitalized)
                                .font(MaeveFont.label).padding(.horizontal, MaeveSpace.s).padding(.vertical, 2)
                                .background(color(run.status).opacity(0.15), in: .capsule).foregroundStyle(color(run.status))
                            Text(run.trigger.rawValue).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                            Spacer()
                            if let started = run.startedAt {
                                Text(started.formatted(date: .abbreviated, time: .shortened)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                            }
                        }
                        if let progress = run.progress ?? run.message { Text(progress).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary) }
                        HStack(spacing: 12) {
                            if let ms = run.durationMs { Text(Duration.milliseconds(ms).formatted(.units(allowed: [.minutes, .seconds], width: .narrow))) }
                            if run.surfaced == true { Label("Surfaced", systemImage: "bell") }
                            if let error = run.error { Text(error).foregroundStyle(MaeveColor.danger) }
                            Spacer()
                            if run.status == .running {
                                Button("Stop") { Task { try? await model.stopGoalRun(goalId: goal.id, runId: run.id) } }.buttonStyle(.capsule())
                            }
                        }
                        .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                    }
                }
            }
            .navigationTitle(goal.title)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .task { await model.loadGoalRuns(goalId: goal.id) }
        }
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 400)
        #endif
    }

    private func color(_ status: GoalRunStatus) -> Color {
        switch status {
        case .running: MaeveColor.accent
        case .completed: MaeveColor.success
        case .failed: MaeveColor.danger
        case .deferred: MaeveColor.warning
        case .skipped, .unknown: MaeveColor.textSecondary
        }
    }
}
