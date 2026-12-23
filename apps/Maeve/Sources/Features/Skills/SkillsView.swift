import SwiftUI

/// A skill another agent on this Mac has that Maeve could copy (`GET /api/skills/available`).
nonisolated struct AvailableSkill: Decodable, Hashable, Sendable, Identifiable {
    var id: String { "\(source)/\(name)" }
    var name: String
    var description: String?
    var source: String
    var sourceLabel: String
}

/// Skills tab: what Maeve knows how to do. Search, filter (Yours · Built in · one chip per place to add from), a card grid;
/// a card opens the skill's SKILL.md to read or edit. New skills: written with Maeve in chat, or by hand. Skills that other agents
/// already have on this Mac are copied in with "Add" (or "Add all").
struct SkillsView: View {
    @Environment(AppModel.self) private var model
    @State private var query = ""
    @State private var filter = "all"
    @State private var available: [AvailableSkill] = []
    @State private var editing: SkillDraft?
    @State private var creating = false
    @State private var busy = false
    @State private var error: String?

    private var sources: [(id: String, label: String, count: Int)] {
        Dictionary(grouping: available, by: \.source).map { ($0.key, $0.value[0].sourceLabel, $0.value.count) }.sorted { $0.label < $1.label }
    }
    private func matches(_ name: String, _ description: String?) -> Bool {
        query.isEmpty || name.localizedCaseInsensitiveContains(query) || (description ?? "").localizedCaseInsensitiveContains(query)
    }
    private var mine: [Skill] {
        guard !sources.contains(where: { $0.id == filter }) else { return [] }
        return model.skills.filter { matches($0.name, $0.description) && (filter == "all" || (filter == "builtin") == ($0.builtIn == true)) }
    }
    private var addable: [AvailableSkill] {
        available.filter { matches($0.name, $0.description) && ($0.source == filter || (filter == "all" && !query.isEmpty)) }
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: MaeveSpace.l) {
                ScreenHeader(title: "Skills", subtitle: "What \(model.agentName) knows how to do. Add your own, or bring them from your other agents.") {
                    Button("Write one", systemImage: "square.and.pencil") { editing = .new }.buttonStyle(.capsule(.secondary))
                    Button("Create with \(model.agentName)", systemImage: "sparkles") { creating = true }.buttonStyle(.capsule(.primary))
                }
                HStack(spacing: MaeveSpace.s) {
                    Image(systemName: "magnifyingglass").foregroundStyle(MaeveColor.textTertiary)
                    TextField("Search skills", text: $query).textFieldStyle(.plain).font(MaeveFont.body)
                }
                .padding(.horizontal, MaeveSpace.m).frame(height: 40)
                .searchLens(.rect(cornerRadius: 12, style: .continuous))
                ScrollView(.horizontal) {
                    HStack(spacing: MaeveSpace.xs) {
                        chip("All", model.skills.count, "all")
                        chip("Yours", model.skills.filter { $0.builtIn != true }.count, "yours")
                        chip("Built in", model.skills.filter { $0.builtIn == true }.count, "builtin")
                        ForEach(sources, id: \.id) { chip("From \($0.label)", $0.count, $0.id, icon: "plus") }
                    }
                }
                .scrollIndicators(.never)
                if let error { Text(error).font(MaeveFont.secondary).foregroundStyle(MaeveColor.danger) }
                if !mine.isEmpty { grid { ForEach(mine) { skillCard($0) } } }
                if !addable.isEmpty {
                    HStack {
                        Text(filter == "all" ? "Not added yet" : "On this Mac, not added yet").font(MaeveFont.label).foregroundStyle(MaeveColor.textSecondary)
                        Spacer()
                        Button("Add all \(addable.count)") { add(addable) }.buttonStyle(.capsule(.secondary)).disabled(busy)
                    }
                    grid { ForEach(addable) { availableCard($0) } }
                }
                if mine.isEmpty, addable.isEmpty {
                    Text(query.isEmpty ? "Nothing here yet." : "No skills match “\(query)”.")
                        .font(MaeveFont.secondary).foregroundStyle(MaeveColor.textTertiary).frame(maxWidth: .infinity).padding(.top, MaeveSpace.xl)
                }
            }
            .padding(.horizontal, MaeveLayout.gutter).padding(.vertical, MaeveSpace.xl)
            .frame(maxWidth: 1040 + 2 * MaeveLayout.gutter)
            .frame(maxWidth: .infinity)
            .animation(Motion.gentle, value: filter)
        }
        .background { MaeveBackdrop() }
        .navigationTitle("Skills")
        .task { await loadAvailable() }
        .onChange(of: model.skills) { _, _ in Task { await loadAvailable() } }
        .maeveSheet(item: $editing, outsideClickCloses: false) { SkillEditorSheet(draft: $0).environment(model) }
        .maeveSheet(isPresented: $creating, outsideClickCloses: false) { SkillCreateSheet().environment(model) }
    }

    private func grid(@ViewBuilder _ content: () -> some View) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 300), spacing: MaeveSpace.m, alignment: .top)], spacing: MaeveSpace.m, content: content)
    }

    private func chip(_ title: String, _ count: Int, _ id: String, icon: String? = nil) -> some View {
        let picked = filter == id
        return Button { filter = id } label: {
            HStack(spacing: 6) {
                if let icon { Image(systemName: icon).font(.system(size: 10, weight: .bold)) }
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

    private func cardBody(icon: String, name: String, description: String?, tag: String) -> some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            HStack(spacing: MaeveSpace.s) {
                Image(systemName: icon).font(.system(size: 15)).foregroundStyle(MaeveColor.accent)
                    .frame(width: 32, height: 32).background(MaeveColor.accent.opacity(0.12), in: .rect(cornerRadius: 9, style: .continuous))
                VStack(alignment: .leading, spacing: 1) {
                    Text(Self.title(name)).font(MaeveFont.bodyEmphasized).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                    Text(tag).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary).lineLimit(1)
                }
            }
            Text(description ?? "").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary).lineLimit(3).multilineTextAlignment(.leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func skillCard(_ skill: Skill) -> some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            Button { open(skill) } label: {
                cardBody(icon: "sparkles", name: skill.name, description: skill.description,
                         tag: skill.builtIn == true ? (skill.editedByOwner == true ? "Built in · edited" : "Built in") : "Yours")
                    .contentShape(.rect)
            }
            .buttonStyle(.pressable)
            Spacer(minLength: 0)
            Button("Use in chat") { use(skill) }.buttonStyle(.capsule(.secondary))
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .softCard()
        .hoverDelete(alignment: .topTrailing, enabled: skill.builtIn != true) { run { try await model.api.deleteSkill(skill.name) } }
    }

    private func availableCard(_ skill: AvailableSkill) -> some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            cardBody(icon: "square.and.arrow.down", name: skill.name, description: skill.description, tag: "From \(skill.sourceLabel)")
            Spacer(minLength: 0)
            Button("Add", systemImage: "plus") { add([skill]) }.buttonStyle(.capsule(.primary)).disabled(busy)
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .softCard()
    }

    /// "email-triage" → "Email triage".
    static func title(_ name: String) -> String {
        let words = name.replacingOccurrences(of: "-", with: " ")
        return words.prefix(1).uppercased() + words.dropFirst()
    }

    // MARK: Actions

    private func loadAvailable() async {
        do { available = try await model.api.availableSkills() } catch { available = [] }   // an older server has no such list
    }

    private func add(_ skills: [AvailableSkill]) {
        run { try await model.api.importSkills(skills) }
    }

    private func open(_ skill: Skill) {
        run {
            let data = try await model.api.download("/api/files/raw", query: ["path": skill.path ?? ".claude/skills/\(skill.name)/SKILL.md"])
            editing = SkillDraft(name: skill.name, content: String(decoding: data, as: UTF8.self), isNew: false)
        }
    }

    /// Leaves "/name " in the main chat's message box, ready for the owner's words.
    private func use(_ skill: Skill) {
        model.skillDraft = "/\(skill.name) "
        model.select(tab: .chat)
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        busy = true
        Task {
            do { try await work(); error = nil } catch { self.error = error.localizedDescription }
            busy = false
        }
    }
}

struct SkillDraft: Identifiable {
    var id: String { isNew ? "new" : name }
    var name: String
    var content: String
    var isNew: Bool

    static let new = SkillDraft(name: "", content: """
    ---
    name: my-skill
    description: When to use this, in one sentence.
    starter: A message that starts it …
    ---

    # My skill

    ## Playbook

    1. First step.
    2. Second step.
    """, isNew: true)
}

/// Read or edit a skill's SKILL.md; for a new one, the name comes from its `name:` line.
struct SkillEditorSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State var draft: SkillDraft
    @State private var error: String?
    @State private var saving = false

    private var name: String {
        guard draft.isNew else { return draft.name }
        let line = draft.content.split(separator: "\n").first { $0.hasPrefix("name:") } ?? ""
        return line.dropFirst(5).trimmingCharacters(in: .whitespaces)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            HStack {
                Text(draft.isNew ? "New skill" : SkillsView.title(draft.name)).font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
                Spacer()
                Button("Cancel") { dismiss() }.buttonStyle(.capsule(.secondary)).keyboardShortcut(.cancelAction)
                Button(saving ? "Saving…" : "Save") { save() }.buttonStyle(.capsule(.primary)).disabled(saving || name.isEmpty).keyboardShortcut("s")
            }
            TextEditor(text: $draft.content)
                .font(.system(.body, design: .monospaced))
                .scrollContentBackground(.hidden)
                .innerBox(padding: MaeveSpace.s)
            Text(error ?? "The description line decides when \(model.agentName) reaches for this skill. Keep it specific.")
                .font(MaeveFont.timestamp).foregroundStyle(error == nil ? MaeveColor.textTertiary : MaeveColor.danger)
        }
        .padding(MaeveSpace.xl)
        .background { MaeveBackdrop() }
        #if os(macOS)
        .frame(minWidth: 640, minHeight: 560)
        #endif
    }

    private func save() {
        saving = true
        Task {
            do { try await model.api.saveSkill(name, content: draft.content); dismiss() } catch { self.error = error.localizedDescription }
            saving = false
        }
    }
}

/// "Create with Maeve": one sentence about what the skill should do; Maeve writes it in the main chat.
struct SkillCreateSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var what = ""
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            Text("Create a skill with \(model.agentName)").font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
            Text("Say what it should do and when. \(model.agentName) writes the skill, asks if something is unclear, and it shows up here.")
                .font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
            TextField("e.g. Every Friday, turn my week's notes into a short update for my manager", text: $what, axis: .vertical)
                .lineLimit(3...6).textFieldStyle(.maeve).focused($focused)
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.buttonStyle(.capsule(.secondary)).keyboardShortcut(.cancelAction)
                Button("Create") { create() }.buttonStyle(.capsule(.primary)).keyboardShortcut(.defaultAction)
                    .disabled(what.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(MaeveSpace.xl)
        .frame(minWidth: 460)
        .background { MaeveBackdrop() }
        .onAppear { focused = true }
    }

    private func create() {
        let text = "Create a new skill for yourself that does this: \(what.trimmingCharacters(in: .whitespacesAndNewlines))\n\nWrite it to .claude/skills/<short-name>/SKILL.md with name, description and starter in the frontmatter and a short playbook. Ask me first if anything important is unclear, and tell me the skill's name when it is saved."
        Task { do { try await model.sendMessage(text, threadId: "main") } catch { model.report(error) } }
        model.select(thread: "main")
        model.select(tab: .chat)
        dismiss()
    }
}
