import SwiftUI

/// One idea card (SPEC §4.11 A): title, "why now", category + urgency chips, source line
/// (goal / pattern / tip), Do it / Dismiss; Dismiss swaps in reason chips (Not useful / Already done / Later →
/// `POST /api/ideas/:id/dismiss { reason }`). Tapping the body opens the preview sheet.
struct IdeaCardView: View {
    @Environment(AppModel.self) private var model
    let idea: Idea
    var onOpen: () -> Void

    @State private var dismissing = false
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            Button(action: onOpen) {
                VStack(alignment: .leading, spacing: MaeveSpace.s) {
                    // one quiet line instead of chips: "● Now · Work"
                    HStack(spacing: 6) {
                        Circle().fill(urgencyColor).frame(width: 7, height: 7).accessibilityHidden(true)
                        Text(idea.urgency.displayName).foregroundStyle(urgencyColor)
                        Text("· \(idea.category.displayName)\(idea.resurfaced ? " · Back again" : "")").foregroundStyle(MaeveColor.textTertiary)
                    }
                    .font(MaeveFont.timestamp.weight(.semibold))
                    .lineLimit(1)
                    Text(idea.title)
                        .font(MaeveFont.bodyEmphasized)
                        .foregroundStyle(MaeveColor.textPrimary)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    if let why = idea.whyNow, !why.isEmpty {
                        Text(why)
                            .font(MaeveFont.secondary)
                            .foregroundStyle(MaeveColor.textSecondary)
                            .multilineTextAlignment(.leading)
                            .lineLimit(3)
                    }
                    IdeaSourceLine(idea: idea)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
            }
            .buttonStyle(.pressable)
            Spacer(minLength: 0)
            Group {
                if dismissing { reasons } else { actions }
            }
            .transition(.opacity)
        }
        .animation(Motion.gentle, value: dismissing)
        .opacity(busy ? 0.6 : 1)
        .disabled(busy)
        .contextMenu { IdeaMenu(idea: idea, onDismiss: dismiss, onDo: doIt, onStartGoal: startGoal) }
        .alert("Something went wrong", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK") {}
        } message: {
            Text(error ?? "")
        }
    }

    private var urgencyColor: Color {
        switch idea.urgency {
        case .now: MaeveColor.warning
        case .soon: MaeveColor.accent
        case .whenever, .unknown: MaeveColor.textSecondary
        }
    }

    private var actions: some View {
        HStack(spacing: MaeveSpace.s) {
            Button("Do it") { doIt() }.buttonStyle(.capsule(.primary))
            if idea.proposesGoal != nil {
                Button("Start as goal") { startGoal() }.buttonStyle(.capsule(.secondary))
            }
            Spacer(minLength: 0)
            Button("Dismiss", systemImage: "xmark") { dismissing = true }.labelStyle(.iconOnly).buttonStyle(.icon(size: 30)).help("Dismiss")
        }
    }

    /// Reason chips; "Later" re-surfaces after 7 days.
    private var reasons: some View {
        FlowLayout(spacing: MaeveSpace.xs) {
            ForEach([DismissReason.notUseful, .alreadyDone, .later], id: \.self) { reason in
                Button(reason.displayName) { dismiss(reason) }.buttonStyle(.capsule(.secondary))
            }
            Button("Cancel", systemImage: "xmark") { dismissing = false }.buttonStyle(.icon(size: 28))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func doIt() {
        busy = true
        Task {
            do { try await model.doIdea(idea) } catch { self.error = error.localizedDescription }
            busy = false
        }
    }

    private func dismiss(_ reason: DismissReason) {
        busy = true
        Task {
            do { try await model.dismissIdea(idea, reason: reason) } catch { self.error = error.localizedDescription }
            busy = false
            dismissing = false
        }
    }

    private func startGoal() {
        guard let proposal = idea.proposesGoal else { return }
        busy = true
        Task {
            do { try await IdeaGoalStart.start(idea, proposal, in: model) } catch { self.error = error.localizedDescription }
            busy = false
        }
    }
}

/// "From goal: …" (tap → the goal), "Suggests a goal", "Tip" or "From your patterns" (SPEC §4.11: goals, patterns, tips).
private struct IdeaSourceLine: View {
    @Environment(AppModel.self) private var model
    let idea: Idea

    var body: some View {
        Group {
            if let goalId = idea.relatedGoalId, let goal = model.goals.first(where: { $0.id == goalId }) {
                Button { model.open(CardRef(goalId: goal.id), threadId: nil) } label: {
                    Label("From goal: \(goal.title)", systemImage: "target").lineLimit(1)
                }
                .buttonStyle(.pressable)
            } else if idea.category == .gettingStarted {
                Label("Tip", systemImage: "lightbulb")
            } else if idea.proposesGoal != nil {
                Label("Suggests a goal", systemImage: "target")
            } else {
                Label("From your patterns", systemImage: "sparkles")
            }
        }
        .font(MaeveFont.timestamp)
        .foregroundStyle(MaeveColor.textSecondary)
        .lineLimit(1)
    }
}

/// Card overflow / context menu.
private struct IdeaMenu: View {
    let idea: Idea
    var onDismiss: (DismissReason) -> Void
    var onDo: () -> Void
    var onStartGoal: () -> Void

    var body: some View {
        Button("Do it", action: onDo)
        if idea.proposesGoal != nil { Button("Start as goal", action: onStartGoal) }
        Menu("Dismiss") {
            ForEach([DismissReason.notUseful, .alreadyDone, .later], id: \.self) { reason in
                Button(reason.displayName) { onDismiss(reason) }
            }
        }
    }
}

/// Start a proposed goal from an idea: `POST /api/goals { …, idea_id }` (marks the idea done), then open it.
enum IdeaGoalStart {
    static func start(_ idea: Idea, _ proposal: ProposedGoal, in model: AppModel) async throws {
        let body = CreateGoalBody(title: proposal.title, steps: proposal.steps.map { GoalStep(title: $0) }, schedule: proposal.schedule,
                                  firstRun: nil, parentId: nil, ideaId: idea.id)
        let goal = try await model.createGoal(body)
        model.open(CardRef(goalId: goal.id), threadId: nil)
    }
}

/// Preview sheet: why now, the editable prompt
/// (sent as `prompt` when changed), the proposed goal if any, Do it / Dismiss with reasons.
struct IdeaPreviewSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let idea: Idea

    @State private var prompt = ""
    @State private var dismissing = false
    @State private var busy = false
    @State private var error: String?

    @ViewBuilder private var panel: some View {
        #if os(macOS)
        // One quiet panel (like search): no title bar, no cards inside cards. Esc or a click outside closes it.
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            VStack(alignment: .leading, spacing: MaeveSpace.s) { summary }
            TextEditor(text: $prompt)
                .frame(minHeight: 96)
                .font(MaeveFont.body)
                .scrollContentBackground(.hidden)
                .padding(MaeveSpace.s)
                .background(MaeveColor.fillMuted.opacity(0.6), in: .rect(cornerRadius: 14, style: .continuous))
                .accessibilityLabel("Message to \(model.agentName)")
            Text("Do it sends this to the main chat as your message; edit it first if you like.")
                .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            if let proposal = idea.proposesGoal { VStack(alignment: .leading, spacing: MaeveSpace.xs) { proposalRows(proposal) } }
            actions.padding(.top, MaeveSpace.xs)
        }
        .padding(MaeveSpace.xl)
        .frame(width: 500)
        .fixedSize(horizontal: false, vertical: true)
        .presentationBackground(.thickMaterial)
        .disabled(busy)
        #else
        NavigationStack {
            Form {
                Section { summary }
                Section {
                    TextEditor(text: $prompt)
                        .frame(minHeight: 110)
                        .font(MaeveFont.body)
                        .scrollContentBackground(.hidden)
                        .innerBox(padding: MaeveSpace.s)
                } header: {
                    Text("Message to \(model.agentName)")
                } footer: {
                    Text("Do it sends this to the main chat as your message; edit it first if you like.")
                }
                if let proposal = idea.proposesGoal { Section("Proposed goal") { proposalRows(proposal) } }
                Section { actions }
            }
            .formStyle(.maeve)
            .disabled(busy)
            .navigationTitle("Idea")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
        #endif
    }

    @ViewBuilder private var summary: some View {
                    Text(idea.title).font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
                    if let why = idea.whyNow, !why.isEmpty { Text(why).foregroundStyle(MaeveColor.textSecondary) }
                    HStack(spacing: 6) {
                        GoalsChip(text: idea.category.displayName, color: MaeveColor.accent)
                        GoalsChip(text: idea.urgency.displayName)
                        if idea.resurfaced { GoalsChip(text: "Back again", color: MaeveColor.accent) }
                    }
                    IdeaSourceLine(idea: idea)
    }

    @ViewBuilder private func proposalRows(_ proposal: ProposedGoal) -> some View {
                        Text(proposal.title).font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary)
                        ForEach(Array(proposal.steps.enumerated()), id: \.offset) { index, step in
                            Text("\(index + 1). \(step)")
                        }
                        Text(proposal.schedule.summary).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                        Button("Start as goal") {
                            perform { try await IdeaGoalStart.start(idea, proposal, in: model); dismiss() }
                        }
                        .buttonStyle(.capsule(.secondary))
    }

    @ViewBuilder private var actions: some View {
                    if dismissing {
                        HStack(spacing: 6) {
                            Text("Why?").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                            ForEach([DismissReason.notUseful, .alreadyDone, .later], id: \.self) { reason in
                                Button(reason.displayName) {
                                    perform { try await model.dismissIdea(idea, reason: reason); dismiss() }
                                }
                                .buttonStyle(.capsule(.secondary))
                            }
                            Button("Cancel", systemImage: "xmark") { dismissing = false }.buttonStyle(.icon(size: 28))
                        }
                    } else {
                        HStack {
                            Button("Do it") {
                                let edited = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
                                perform {
                                    try await model.doIdea(idea, prompt: edited == idea.prompt || edited.isEmpty ? nil : edited)
                                    dismiss()
                                }
                            }
                            .buttonStyle(.capsule(.primary))
                            Button("Dismiss") { dismissing = true }.buttonStyle(.capsule(.secondary))
                        }
                    }
    }

    var body: some View {
        panel
        .onAppear { if prompt.isEmpty { prompt = idea.prompt } }
        .alert("Something went wrong", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK") {}
        } message: {
            Text(error ?? "")
        }
    }

    private func perform(_ operation: @MainActor @escaping () async throws -> Void) {
        busy = true
        Task {
            do { try await operation() } catch { self.error = error.localizedDescription }
            busy = false
        }
    }
}
