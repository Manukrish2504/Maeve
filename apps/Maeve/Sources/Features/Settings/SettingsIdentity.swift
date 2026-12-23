import SwiftUI

/// SPEC §3.3/§4.15 Identity & Avatar: display name, vibe presets, avatar cycle, per-state clip presence from the bundle
/// manifest, regenerate instructions, reduced-motion note.
struct IdentitySection: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var name = ""
    @State private var alert: String?

    private static let states: [MascotState] = [.idle, .thinking, .working, .needsYou, .celebrate]

    var body: some View {
        Form {
            if let settings = model.settings {
                SettingsIdentityEditor(
                    name: $name,
                    vibe: Binding(get: { settings.vibe }, set: { vibe in if let vibe { patch(SettingsPatch(vibe: vibe)) } }),
                    avatar: Binding(get: { settings.avatar }, set: { patch(SettingsPatch(avatar: $0)) }),
                    onNameCommit: saveName)
                Section {
                    ForEach(Self.states, id: \.self) { state in
                        LabeledContent(state.rawValue.replacingOccurrences(of: "_", with: " ")) {
                            SettingsChip(text: presence(state).text, color: presence(state).color)
                        }
                    }
                } header: {
                    Text("Clips in this build")
                } footer: {
                    Text("More avatars require scripts/mascot.ts. Regenerate with scripts/mascot.ts: in the Maeve checkout run `bun run scripts/mascot.ts`, then rebuild the app — it writes Resources/Mascot/<state>.mov, <state>.png and manifest.json.\n\n\(reduceMotion ? "Reduce Motion is on: " : "With Reduce Motion on, ")\(model.agentName) shows each state's still instead of its clip.")
                }
            } else {
                SettingsNotConnected()
            }
        }
        .formStyle(.maeve)
        .onChange(of: model.settings?.agentName, initial: true) { _, value in name = value ?? "" }
        .settingsErrorAlert($alert)
    }

    private func saveName() {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...24).contains(trimmed.count) else { alert = "The name must be 1–24 characters."; return }
        guard trimmed != model.settings?.agentName else { return }
        patch(SettingsPatch(agentName: trimmed))
    }

    private func patch(_ patch: SettingsPatch) {
        SettingsUI.attempt($alert) { try await model.updateSettings(patch) }
    }

    /// Manifest first (SPEC §10 contract), then the bundle itself.
    private func presence(_ state: MascotState) -> (text: String, color: Color) {
        let info = MascotAssets.manifest?.states?[state.rawValue]
        if info?.mov == true || MascotAssets.url(state, "mov") != nil {
            let seconds = info?.durationS ?? 0
            return (seconds > 0 ? "Clip · \(seconds.formatted(.number.precision(.fractionLength(0...1)))) s loop" : "Clip", MaeveColor.success)
        }
        if info?.png == true || MascotAssets.url(state, "png") != nil { return ("Still", MaeveColor.warning) }
        return ("Missing — glyph fallback", MaeveColor.textSecondary)
    }
}

/// Name · avatar cycle (◀ ▶ over the manifest renders) · vibe chips with one-line previews. Shared with onboarding (SPEC §13 step 4).
struct SettingsIdentityEditor: View {
    @Binding var name: String
    @Binding var vibe: Vibe?
    @Binding var avatar: String
    var onNameCommit: () -> Void = {}

    static let vibes: [(Vibe, String, String)] = [
        (.warm, "Warm", "Warm, direct, brief. Answer first, reasons second."),
        (.dry, "Dry", "Deadpan and economical. No exclamation marks. Facts first, one wry aside at most."),
        (.upbeat, "Upbeat", "Energetic and encouraging. Celebrate wins briefly. Still no filler."),
        (.formal, "Formal", "Measured, precise, complete sentences. No slang, no humour. Address the owner by name sparingly."),
        (.minimal, "Minimal", "Shortest correct answer. Fragments are fine. Lists over prose. No pleasantries."),
    ]

    /// The shipped render plus any alternates (`manifest.alternates`), always including the current choice.
    private var renders: [String] {
        var list = [MascotAssets.manifest?.avatar ?? "alpaca"] + (MascotAssets.manifest?.alternates ?? [])
        if !list.contains(avatar) { list.append(avatar) }
        return list
    }

    var body: some View {
        Section("Name") {
            LabeledContent("Name") {
                TextField("Name", text: $name, prompt: Text("Maeve"))
                    .labelsHidden()
                    .foregroundStyle(MaeveColor.textPrimary)
                    .onSubmit(onNameCommit)
            }
        }
        // one render ships: nothing to choose, so no avatar card
        if renders.count > 1 { Section {
            HStack {
                Button { cycle(-1) } label: { Image(systemName: "chevron.left") }.buttonStyle(.capsule(.secondary)).disabled(renders.count < 2)
                Spacer()
                VStack(spacing: 6) {
                    if avatar == (MascotAssets.manifest?.avatar ?? "alpaca") {
                        MascotView(state: .idle).frame(width: 112, height: 112)
                    } else {
                        Image("Glyph").resizable().scaledToFit().frame(width: 112, height: 112).opacity(0.6)
                    }
                    Text(avatar).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                }
                Spacer()
                Button { cycle(1) } label: { Image(systemName: "chevron.right") }.buttonStyle(.capsule(.secondary)).disabled(renders.count < 2)
            }
            .padding(.vertical, 4)
        } header: {
            Text("Avatar")
        } }
        Section {
            ForEach(Self.vibes, id: \.0) { item in
                Button { vibe = item.0 } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.1).fontWeight(.medium)
                            Text(item.2).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                        }
                        Spacer()
                        if vibe == item.0 { Image(systemName: "checkmark").foregroundStyle(MaeveColor.accent) }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        } header: {
            Text("Style")
        } footer: {
            if vibe == nil { Text("Custom — the Style section was edited by hand in Settings → Memory (CLAUDE.md). Pick a preset to replace it.") }
        }
    }

    private func cycle(_ step: Int) {
        let list = renders
        guard let index = list.firstIndex(of: avatar) else { avatar = list[0]; return }
        avatar = list[(index + step + list.count) % list.count]
    }
}
