import SwiftUI

/// "New goal" sheet (SPEC §4.10 A): Title, Steps (reorderable,
/// add/remove), Schedule editor, "Run now" toggle → `POST /api/goals { title, steps, schedule, first_run }`.
/// Save is disabled until title + ≥ 1 step. Also used for Add sub-goal (`parentId`) and to start a sample (`prefill`).
struct GoalEditorSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var parentId: String? = nil
    var prefill: GoalSample? = nil
    var onCreated: ((Goal) -> Void)? = nil

    @State private var title = ""
    @State private var steps: [EditableStep] = []
    @State private var newStep = ""
    @State private var schedule: Schedule = .daily(at: "08:00")
    @State private var trigger: GoalTrigger?
    @State private var runNow = true
    @State private var saving = false
    @State private var error: String?

    struct EditableStep: Identifiable, Hashable {
        let id = UUID()
        var title: String
    }

    private var canSave: Bool {
        !title.trimmingCharacters(in: .whitespaces).isEmpty && steps.contains { !$0.title.trimmingCharacters(in: .whitespaces).isEmpty } && !saving
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Title") {
                    TextField("What should \(model.agentName) work on?", text: $title)
                }
                Section {
                    ForEach($steps) { $step in
                        TextField("Step", text: $step.title)
                    }
                    .onMove { steps.move(fromOffsets: $0, toOffset: $1) }
                    .onDelete { steps.remove(atOffsets: $0) }
                    HStack {
                        TextField("Add a step", text: $newStep).onSubmit(addStep)
                        Button("Add", action: addStep).buttonStyle(.capsule(.secondary)).disabled(newStep.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                } header: {
                    Text("Steps")
                } footer: {
                    Text(steps.isEmpty ? "Add at least one step. \(model.agentName) refines the plan as she works." : "Drag to reorder; swipe or right-click to remove.")
                }
                Section("Schedule") {
                    ScheduleEditor(schedule: $schedule, trigger: $trigger)
                }
                Section {
                    Toggle("Run now", isOn: $runNow)
                } footer: {
                    Text(runNow ? "\(model.agentName) starts right away; later runs follow the schedule." : "The first run waits for the next scheduled time.")
                }
            }
            // Stays a grouped Form: `.onMove` / `.onDelete` (drag to reorder, swipe to remove) need list rows.
            .formStyle(.grouped)
            .scrollContentBackground(.hidden)
            .background { MaeveBackdrop() }
            .navigationTitle(parentId == nil ? "New goal" : "New sub-goal")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                #if os(iOS)
                ToolbarItem(placement: .primaryAction) { EditButton() }
                #endif
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Saving…" : "Save", action: save).disabled(!canSave)
                }
            }
        }
        .onAppear {
            guard let prefill, title.isEmpty else { return }
            title = prefill.title
            steps = prefill.steps.map { EditableStep(title: $0) }
            schedule = prefill.schedule
        }
        .alert("Couldn't save the goal", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK") {}
        } message: {
            Text(error ?? "")
        }
        #if os(macOS)
        .frame(minWidth: 480, minHeight: 560)
        #endif
    }

    private func addStep() {
        let text = newStep.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return }
        steps.append(EditableStep(title: text))
        newStep = ""
    }

    private func save() {
        saving = true
        let body = CreateGoalBody(
            title: title.trimmingCharacters(in: .whitespaces),
            steps: steps.map { GoalStep(title: $0.title.trimmingCharacters(in: .whitespaces)) }.filter { !$0.title.isEmpty },
            schedule: schedule,
            firstRun: runNow ? "now" : "next_schedule",
            parentId: parentId,
            ideaId: nil,
            trigger: trigger)
        Task {
            do {
                let goal = try await model.createGoal(body)
                onCreated?(goal)
                dismiss()
            } catch {
                self.error = error.localizedDescription
                saving = false
            }
        }
    }
}

/// Every SPEC §8.1 schedule form: interval minutes / daily at / weekly days + at / manual. `cron` is shown read-only
/// with "Set in chat" and "Replace with…" (SPEC §4.10 A). Times are `HH:MM` in the Mac's time zone.
struct ScheduleEditor: View {
    @Environment(AppModel.self) private var model
    @Binding var schedule: Schedule
    /// When set, the editor also offers "When <name> messages" (a WhatsApp trigger; the schedule becomes manual).
    var trigger: Binding<GoalTrigger?>? = nil
    var guessedName = ""
    @State private var picking = false

    private enum Kind: String, CaseIterable, Identifiable {
        case interval = "Every…", daily = "Daily", weekly = "Weekly", manual = "Manual", message = "When someone messages"
        var id: Self { self }
    }

    private var kinds: [Kind] { trigger == nil ? Kind.allCases.filter { $0 != .message } : Kind.allCases }

    private let presets = [15, 30, 60, 180, 360, 720, 1440, 10080]

    var body: some View {
        switch schedule {
        case .cron(let expr):
            LabeledContent("Cron", value: expr)
            Text("Set in chat — ask for a different schedule there, or replace it here.")
                .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            Menu("Replace with…") {
                Button("Every hour") { schedule = .interval(minutes: 60) }
                Button("Daily at 08:00") { schedule = .daily(at: "08:00") }
                Button("Weekdays at 08:00") { schedule = .weekly(days: [1, 2, 3, 4, 5], at: "08:00") }
                Button("Manual") { schedule = .manual }
            }
        default:
            MaeveDropdown("Repeat", selection: kind, options: kinds.map { MaeveOption(value: $0, label: $0.rawValue) })
            .maeveSheet(isPresented: $picking) {
                WhatsAppChatPicker(title: "When who messages?", initialQuery: guessedName) { chat in
                    trigger?.wrappedValue = .whatsapp(chat)
                    schedule = .manual
                }
                .environment(model)
            }
            if let current = trigger?.wrappedValue {
                LabeledContent("WhatsApp", value: current.summary)
                Button("Change chat") { picking = true }.buttonStyle(.capsule(.secondary))
                Text("Runs within seconds of a new message, never twice at once.").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            } else {
                switch schedule {
                case .interval(let minutes):
                    MaeveDropdown("Every", selection: presetBinding(minutes),
                                  options: presets.map { MaeveOption(value: $0, label: ScheduleTime.duration(minutes: $0)) } + (presets.contains(minutes) ? [] : [MaeveOption(value: -1, label: "Custom")]))
                    HStack {
                        Text("Minutes")
                        Spacer()
                        TextField("Minutes", value: Binding(get: { minutes }, set: { schedule = .interval(minutes: max(1, $0)) }), format: .number)
                            .multilineTextAlignment(.trailing)
                            .frame(width: 90)
                            #if os(iOS)
                            .keyboardType(.numberPad)
                            #endif
                    }
                case .daily(let at):
                    DatePicker("At", selection: timeBinding(at) { .daily(at: $0) }, displayedComponents: .hourAndMinute)
                case .weekly(let days, let at):
                    weekdayRow(days, at)
                    DatePicker("At", selection: timeBinding(at) { .weekly(days: days, at: $0) }, displayedComponents: .hourAndMinute)
                case .manual:
                    Text("Runs only when you tap Run now.").foregroundStyle(MaeveColor.textSecondary)
                case .cron, .unknown:
                    EmptyView()
                }
            }
        }
    }

    private var kind: Binding<Kind> {
        Binding(get: {
            if trigger?.wrappedValue != nil { return .message }
            return switch schedule {
            case .interval: .interval
            case .daily: .daily
            case .weekly: .weekly
            case .manual, .cron, .unknown: .manual
            }
        }, set: { kind in
            let at = currentTime
            if kind == .message { if trigger?.wrappedValue == nil { picking = true }; return }
            trigger?.wrappedValue = nil
            switch kind {
            case .interval: schedule = .interval(minutes: 60)
            case .daily: schedule = .daily(at: at)
            case .weekly: schedule = .weekly(days: [1, 2, 3, 4, 5], at: at)
            case .manual, .message: schedule = .manual
            }
        })
    }

    private var currentTime: String {
        switch schedule {
        case .daily(let at), .weekly(_, let at): at
        default: "08:00"
        }
    }

    private func presetBinding(_ minutes: Int) -> Binding<Int> {
        Binding(get: { presets.contains(minutes) ? minutes : -1 }, set: { if $0 > 0 { schedule = .interval(minutes: $0) } })
    }

    private func timeBinding(_ at: String, _ make: @escaping (String) -> Schedule) -> Binding<Date> {
        Binding(get: { ScheduleTime.date(from: at) }, set: { schedule = make(ScheduleTime.hhmm($0)) })
    }

    /// Seven toggles, Sunday first (`days` 0 = Sunday).
    private func weekdayRow(_ days: [Int], _ at: String) -> some View {
        HStack(spacing: 6) {
            ForEach(0..<7, id: \.self) { day in
                let on = days.contains(day)
                Button {
                    var set = Set(days)
                    if on { set.remove(day) } else { set.insert(day) }
                    schedule = .weekly(days: set.sorted(), at: at)
                } label: {
                    Text(Calendar.current.veryShortWeekdaySymbols[day])
                        .font(.caption.weight(.semibold))
                        .frame(width: 30, height: 30)
                        .background(on ? MaeveColor.accent : MaeveColor.fillMuted, in: .circle)
                        .foregroundStyle(on ? Color.white : MaeveColor.textPrimary)
                }
                .buttonStyle(.plain)
            }
            Spacer()
        }
    }
}
