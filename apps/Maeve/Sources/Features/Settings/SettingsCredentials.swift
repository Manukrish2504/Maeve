import SwiftUI

/// SPEC §4.15 Credentials: the browser-profile explainer, Open Maeve's browser (Mac), "I'll take over / Done", and the
/// Keychain-backed Stored keys list (`GET /api/secrets`) with Add / Replace / Delete / Allow Maeve to use.
struct CredentialsSection: View {
    @Environment(AppModel.self) private var model
    @State private var adding = false
    @State private var replacing: Secret?
    @State private var deleting: Secret?
    @State private var alert: String?

    static let explainer = "Maeve's browser keeps its own cookies on this Mac. For sites without a saved password, or a check only you can solve, take over the window yourself."

    private var ownerDriving: Bool { model.browser?.ownerDriving ?? false }

    var body: some View {
        Form {
            VaultSections() // SPEC §4.15b Passwords and Cards
            Section {
                Text(Self.explainer)
                #if os(macOS)
                Button("Open Maeve's browser") { SettingsUI.attempt($alert) { try await model.openBrowser() } }
                #endif
                Button(ownerDriving ? "Done" : "I'll take over") {
                    SettingsUI.attempt($alert) { try await model.browserTakeover(driving: !ownerDriving) }
                }
            } header: {
                Text("Maeve's browser")
            } footer: {
                Text(ownerDriving
                     ? "You're driving the browser. \(model.agentName) waits until you press Done (or 10 minutes pass)."
                     : "Take over when a site needs you — sign in or solve a check — then hand the browser back with Done.")
            }

            Section {
                if model.secrets.isEmpty {
                    Text("No keys stored yet.").foregroundStyle(MaeveColor.textSecondary)
                }
                ForEach(model.secrets) { secret in
                    SecretRow(secret: secret, replace: { replacing = secret }, delete: { deleting = secret }, alert: $alert)
                }
                Button { adding = true } label: { Label("Add key", systemImage: "plus") }
            } header: {
                Text("Stored keys")
            } footer: {
                Text("Keys live in your Mac's login Keychain (ai.maeve.connector.<NAME>). Maeve Core reads one only when the connector that needs it starts; after a restart macOS may ask once to allow that. \(model.agentName) never sees the values.")
            }
        }
        .formStyle(.maeve)
        .maeveSheet(isPresented: $adding, outsideClickCloses: false) { SecretValueSheet(replacing: nil) }
        .maeveSheet(item: $replacing, outsideClickCloses: false) { SecretValueSheet(replacing: $0.name) }
        .confirmationDialog("Delete \(deleting?.name ?? "")?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                guard let secret = deleting else { return }
                SettingsUI.attempt($alert) { try await model.deleteSecret(secret.name) }
            }
        } message: {
            Text(deleting?.usedBy.isEmpty == false
                 ? "Used by \(deleting?.usedBy.joined(separator: ", ") ?? ""). Remove that connector first, or the server refuses."
                 : "Removes the key from the Keychain. This cannot be undone.")
        }
        .settingsErrorAlert($alert)
    }
}

struct SecretRow: View {
    let secret: Secret
    let replace: () -> Void
    let delete: () -> Void
    @Binding var alert: String?
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(secret.name).font(.system(.body, design: .monospaced))
                Spacer()
                if secret.source == .needsInput { SettingsChip(text: "asked by \(model.agentName)") }
            }
            Text(detail).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            Toggle("Allow \(model.agentName) to use", isOn: Binding(get: { secret.agentMayUse }, set: { on in
                SettingsUI.attempt($alert) { try await model.setSecretAgentMayUse(secret.name, on) }
            }))
            HStack {
                Button("Replace", action: replace)
                Button("Delete", role: .destructive, action: delete)
            }
            .buttonStyle(.borderless)
        }
    }

    private var detail: String {
        let used = secret.usedBy.isEmpty ? "Not used by a connector yet" : "Used by \(secret.usedBy.joined(separator: ", "))"
        return "\(used) · added \(SettingsUI.shortDate(secret.createdAt)) · last used \(SettingsUI.shortDate(secret.lastUsedAt))"
    }
}

/// Add (name + value) or Replace (write-only value). `PUT /api/secrets/:name`; the value is never read back.
struct SecretValueSheet: View {
    let replacing: String?
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var value = ""
    @State private var agentMayUse = true
    @State private var busy = false
    @State private var alert: String?

    private static let pattern = /^[A-Z][A-Z0-9_]{1,40}$/
    private var finalName: String { replacing ?? name.trimmingCharacters(in: .whitespaces).uppercased() }
    private var valid: Bool { (try? Self.pattern.wholeMatch(in: finalName)) != nil && !value.isEmpty }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if replacing == nil {
                        TextField("Name (e.g. LINEAR_API_KEY)", text: $name).settingsCodeField()
                    } else {
                        LabeledContent("Name", value: replacing ?? "")
                    }
                    SettingsSecretField(title: "Value", value: $value)
                    if replacing == nil { Toggle("Allow \(model.agentName) to use", isOn: $agentMayUse) }
                } footer: {
                    Text("Stored in the Keychain as ai.maeve.connector.\(finalName.isEmpty ? "<NAME>" : finalName). Reference it from a connector's headers or environment as a Secret.")
                }
            }
            .formStyle(.maeve)
            .navigationTitle(replacing == nil ? "Add key" : "Replace key")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { save() }.disabled(!valid || busy) }
            }
        }
        .frame(minWidth: 440, minHeight: 260)
        .settingsErrorAlert($alert)
    }

    private func save() {
        busy = true
        SettingsUI.attempt($alert) {
            defer { busy = false }
            // a Keychain value is one line: a pasted multi-line value (e.g. a .p8 key) is joined with spaces, edges trimmed
            let oneLine = value.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")
            try await model.putSecret(finalName, value: oneLine, agentMayUse: replacing == nil ? agentMayUse : nil)
            value = ""
            dismiss()
        }
    }
}
