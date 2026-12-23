import LocalAuthentication
import SwiftUI

// SPEC §4.15b Settings → Credentials → Passwords and Cards (PROTOCOL §3.21). One searchable list per kind, one "+" menu. Values live in
// the Mac's Keychain; the list carries metadata only. A value is read (`POST …/reveal`) only after an explicit tap and kept in view state.

nonisolated struct SavedLogin: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let label: String
    let domains: [String]
    let usernameHint: String
    let hasTotp: Bool
    let agentMayUse: Bool
    let source: String
    let lastUsedAt: Date?

    var site: String { domains.first.map { $0.replacingOccurrences(of: "https://", with: "").replacingOccurrences(of: "http://", with: "") } ?? label }
}
nonisolated struct SavedCard: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let label: String
    let cardholder: String
    let brand: String
    let last4: String
    let exp: String
    let agentMayUse: Bool
}
nonisolated struct VaultProvider: Decodable, Identifiable, Hashable, Sendable { let id: String; let name: String; let enabled: Bool }
nonisolated struct VaultList: Decodable, Sendable { let logins: [SavedLogin]; let cards: [SavedCard]; let providers: [VaultProvider] }
nonisolated struct VaultImportScan: Decodable, Sendable {
    nonisolated struct Found: Decodable, Sendable { let file: String; let format: String; let count: Int }
    let found: Found?
    let steps: String
}
nonisolated struct VaultImportResult: Decodable, Sendable { let message: String }
nonisolated struct LoginReveal: Decodable, Sendable { let username: String; let password: String; let totpCode: String?; let notes: String? }
nonisolated struct CardReveal: Decodable, Sendable { let number: String; let cvc: String }
nonisolated struct LoginBody: Encodable, Sendable {
    var label: String?; var domains: [String]?; var username: String?; var password: String?; var totp: String?; var notes: String?; var agentMayUse: Bool?
}
nonisolated struct CardBody: Encodable, Sendable { var label: String?; var cardholder: String?; var number: String?; var exp: String?; var cvc: String?; var agentMayUse: Bool? }
nonisolated struct ImportFileBody: Encodable, Sendable { let file: String }
nonisolated struct ProvidersPatch: Encodable, Sendable { var op: Bool?; var bw: Bool? }

/// Shared state of the two sections and their sheets (refetched after every change; the vault has no WS event).
@MainActor @Observable final class VaultStore {
    var list = VaultList(logins: [], cards: [], providers: [])
    var loaded = false
    var importLine: String?

    func refresh(_ api: APIClient) async throws { list = try await api.get("/api/vault"); loaded = true }
}

private enum VaultSheet: Identifiable {
    case addLogin, editLogin(SavedLogin), login(SavedLogin), addCard, editCard(SavedCard), card(SavedCard)
    var id: String {
        switch self {
        case .addLogin: "add-login"
        case .editLogin(let l): "edit-\(l.id)"
        case .login(let l): "login-\(l.id)"
        case .addCard: "add-card"
        case .editCard(let c): "edit-\(c.id)"
        case .card(let c): "card-\(c.id)"
        }
    }
}

/// The Passwords and Cards sections (placed at the top of the Credentials form).
struct VaultSections: View {
    @Environment(AppModel.self) private var model
    @State private var store = VaultStore()
    @State private var search = ""
    @State private var sheet: VaultSheet?
    @State private var scan: VaultImportScan?
    @State private var alert: String?

    private var logins: [SavedLogin] {
        let q = search.trimmingCharacters(in: .whitespaces).lowercased()
        return q.isEmpty ? store.list.logins : store.list.logins.filter { "\($0.label) \($0.domains.joined(separator: " ")) \($0.usernameHint)".lowercased().contains(q) }
    }

    var body: some View {
        Section {
            if store.list.logins.count > 6 || !search.isEmpty {
                HStack(spacing: MaeveSpace.s) {
                    Image(systemName: "magnifyingglass").foregroundStyle(MaeveColor.textTertiary)
                    TextField("Search", text: $search).settingsCodeField().textFieldStyle(.plain)
                }
            }
            if store.loaded && store.list.logins.isEmpty {
                Text("No saved logins yet. Tap + to import them from the Passwords app.").foregroundStyle(MaeveColor.textSecondary)
            }
            ForEach(logins) { login in
                Button { sheet = .login(login) } label: { LoginRow(login: login) }.buttonStyle(.plain)
            }
            if let line = store.importLine { Text(line).font(MaeveFont.secondary).foregroundStyle(MaeveColor.success) }
            ForEach(store.list.providers) { p in
                Toggle("Look up logins in \(p.name)", isOn: Binding(get: { p.enabled }, set: { on in
                    SettingsUI.attempt($alert) {
                        _ = try await model.api.send("PATCH", "/api/vault/providers", body: p.id == "op" ? ProvidersPatch(op: on) : ProvidersPatch(bw: on)) as EmptyResponse
                        try await store.refresh(model.api)
                    }
                }))
            }
        } header: {
            HStack {
                Text("Passwords")
                Spacer()
                Menu {
                    Button { sheet = .addLogin } label: { Label("Add login", systemImage: "key") }
                    Button { startImport() } label: { Label("Import from Passwords app", systemImage: "square.and.arrow.down") }
                    Button { sheet = .addCard } label: { Label("Add card", systemImage: "creditcard") }
                } label: {
                    Image(systemName: "plus").font(.body.weight(.semibold)).foregroundStyle(MaeveColor.accent)
                }
                .menuStyle(.button).menuIndicator(.hidden).buttonStyle(.borderless).fixedSize()
                .accessibilityLabel("Add")
            }
        } footer: {
            Text("\(model.agentName) signs in with these and never sees them. They live in this Mac's Keychain.")
        }
        .task { await load() }
        .maeveSheet(item: $sheet, outsideClickCloses: false, onDismiss: { Task { await load() } }) { s in
            Group {
                switch s {
                case .addLogin: LoginEditSheet(editing: nil)
                case .editLogin(let l): LoginEditSheet(editing: l)
                case .login(let l): LoginDetailSheet(login: l, edit: { sheet = .editLogin(l) })
                case .addCard: CardEditSheet(editing: nil)
                case .editCard(let c): CardEditSheet(editing: c)
                case .card(let c): CardDetailSheet(card: c, edit: { sheet = .editCard(c) })
                }
            }
            .environment(model)
        }
        .confirmationDialog(scan?.found.map { "Found \($0.file) (\($0.count) logins). Import?" } ?? "", isPresented: Binding(get: { scan?.found != nil }, set: { if !$0 { scan = nil } }), titleVisibility: .visible) {
            Button("Import") { if let f = scan?.found { finishImport(f.file) } }
            Button("Cancel", role: .cancel) { scan = nil }
        } message: {
            Text("\(model.agentName) imports them into your Keychain, then deletes the file from Downloads.")
        }
        .alert("No password export found", isPresented: Binding(get: { scan != nil && scan?.found == nil }, set: { if !$0 { scan = nil } })) {
            Button("OK") { scan = nil }
        } message: {
            Text(scan?.steps ?? "")
        }
        .settingsErrorAlert($alert)
        .onAppear {
            switch Credentials.setting("MAEVE_VAULT_SHEET") { // dev shortcut for screenshots
            case "add": sheet = .addLogin
            case "import": startImport()
            default: break
            }
        }

        if !store.list.cards.isEmpty {
            Section("Cards") {
                ForEach(store.list.cards) { card in
                    Button { sheet = .card(card) } label: { CardRow(card: card) }.buttonStyle(.plain)
                }
            }
        }
    }

    private func load() async { try? await store.refresh(model.api) }
    private func startImport() { SettingsUI.attempt($alert) { scan = try await model.api.get("/api/vault/import") } }
    private func finishImport(_ file: String) {
        SettingsUI.attempt($alert) {
            let r: VaultImportResult = try await model.api.send("POST", "/api/vault/import", body: ImportFileBody(file: file))
            store.importLine = r.message
            scan = nil
            try await store.refresh(model.api)
        }
    }
}

nonisolated struct EmptyResponse: Decodable, Sendable {}

private struct SiteBadge: View {
    let text: String
    var body: some View {
        Text(String(text.prefix(1)).uppercased())
            .font(MaeveFont.label)
            .foregroundStyle(MaeveColor.textSecondary)
            .frame(width: 28, height: 28)
            .background(MaeveColor.fillMuted, in: .rect(cornerRadius: 8, style: .continuous))
    }
}

private struct LoginRow: View {
    let login: SavedLogin
    var body: some View {
        HStack(spacing: MaeveSpace.m) {
            SiteBadge(text: login.site)
            VStack(alignment: .leading, spacing: 2) {
                Text(login.site).font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                Text(login.usernameHint.isEmpty ? login.label : login.usernameHint).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
            }
            Spacer()
            if login.hasTotp { SettingsChip(text: "2FA", color: MaeveColor.accent) }
            if !login.agentMayUse { Image(systemName: "hand.raised").foregroundStyle(MaeveColor.textTertiary).accessibilityLabel("Not used by Maeve") }
        }
        .contentShape(.rect)
    }
}

private struct CardRow: View {
    let card: SavedCard
    var body: some View {
        HStack(spacing: MaeveSpace.m) {
            Image(systemName: "creditcard").foregroundStyle(MaeveColor.textSecondary).frame(width: 28, height: 28)
                .background(MaeveColor.fillMuted, in: .rect(cornerRadius: 8, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(card.label).font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary)
                Text("\(card.brand) •••• \(card.last4) · \(card.exp)").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
            }
            Spacer()
        }
        .contentShape(.rect)
    }
}

/// A login's details. Values appear only after the eye button is tapped and vanish when the sheet closes.
private struct LoginDetailSheet: View {
    let login: SavedLogin
    let edit: () -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var revealed: LoginReveal?
    @State private var allowed: Bool
    @State private var confirmDelete = false
    @State private var alert: String?

    init(login: SavedLogin, edit: @escaping () -> Void) { self.login = login; self.edit = edit; _allowed = State(initialValue: login.agentMayUse) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Website", value: login.domains.joined(separator: ", "))
                    LabeledContent("Username", value: revealed?.username ?? login.usernameHint)
                    HStack {
                        Text("Password")
                        Spacer()
                        Text(revealed?.password ?? "••••••••").font(.system(.body, design: .monospaced)).textSelection(.enabled)
                        Button { toggleReveal() } label: { Image(systemName: revealed == nil ? "eye" : "eye.slash") }
                            .buttonStyle(.borderless).accessibilityLabel(revealed == nil ? "Show" : "Hide")
                    }
                    if login.hasTotp { LabeledContent("2FA code", value: revealed?.totpCode ?? "••• •••") }
                    if let notes = revealed?.notes, !notes.isEmpty { LabeledContent("Notes", value: notes) }
                }
                Section {
                    Toggle("Allow \(model.agentName) to use", isOn: Binding(get: { allowed }, set: { on in
                        allowed = on
                        SettingsUI.attempt($alert) { _ = try await model.api.send("PATCH", "/api/vault/logins/\(login.id)", body: LoginBody(agentMayUse: on)) as SavedLoginDecodable }
                    }))
                } footer: {
                    Text(login.lastUsedAt.map { "Last used \(SettingsUI.shortDate($0))" } ?? "Not used yet")
                }
            }
            .formStyle(.maeve)
            .navigationTitle(login.label)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Button { edit() } label: { Label("Edit", systemImage: "pencil") }
                        Button(role: .destructive) { confirmDelete = true } label: { Label("Delete", systemImage: "trash") }
                    } label: { Image(systemName: "ellipsis.circle") }
                }
            }
            .confirmationDialog("Delete the login for \(login.site)?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) {
                    SettingsUI.attempt($alert) { try await model.api.noContent("DELETE", "/api/vault/logins/\(login.id)"); dismiss() }
                }
            } message: { Text("Removes it from the Keychain. This cannot be undone.") }
        }
        .frame(minWidth: 420, minHeight: 320)
        .settingsErrorAlert($alert)
    }

    private func toggleReveal() {
        if revealed != nil { revealed = nil; return }
        SettingsUI.attempt($alert) {
            guard await OwnerCheck.confirm("show the saved password for \(login.label)") else { return }
            revealed = try await model.api.send("POST", "/api/vault/logins/\(login.id)/reveal")
        }
    }
}
nonisolated struct SavedLoginDecodable: Decodable, Sendable { let id: String }

/// Add or edit a login. On edit, an empty password keeps the saved one.
private struct LoginEditSheet: View {
    let editing: SavedLogin?
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var site = ""
    @State private var username = ""
    @State private var password = ""
    @State private var totp = ""
    @State private var label = ""
    @State private var busy = false
    @State private var alert: String?

    private var domains: [String] { site.split(whereSeparator: { $0 == "," || $0 == " " }).map(String.init).filter { !$0.isEmpty } }
    private var valid: Bool { !domains.isEmpty && (editing != nil || !password.isEmpty) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Website (example.com)", text: $site).settingsCodeField()
                    TextField("Email or username", text: $username).settingsCodeField()
                    SettingsSecretField(title: editing == nil ? "Password" : "New password (optional)", value: $password)
                    TextField("2FA setup key or otpauth:// link (optional)", text: $totp).settingsCodeField()
                    TextField("Name (optional)", text: $label)
                } footer: {
                    Text("Saved in this Mac's Keychain. \(model.agentName) fills it on that website only and never sees it.")
                }
            }
            .formStyle(.maeve)
            .navigationTitle(editing == nil ? "Add login" : "Edit login")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { save() }.disabled(!valid || busy) }
            }
        }
        .frame(minWidth: 440, minHeight: 320)
        .settingsErrorAlert($alert)
        .onAppear {
            guard let e = editing else { return }
            site = e.domains.joined(separator: ", ")
            label = e.label
        }
    }

    private func save() {
        busy = true
        SettingsUI.attempt($alert) {
            defer { busy = false }
            var body = LoginBody(label: label.isEmpty ? nil : label, domains: domains)
            if !username.isEmpty || editing == nil { body.username = username }
            if !password.isEmpty { body.password = password }
            if !totp.isEmpty { body.totp = totp }
            if let e = editing {
                _ = try await model.api.send("PATCH", "/api/vault/logins/\(e.id)", body: body) as SavedLoginDecodable
            } else {
                _ = try await model.api.send("POST", "/api/vault/logins", body: body) as SavedLoginDecodable
            }
            password = ""
            dismiss()
        }
    }
}

private struct CardDetailSheet: View {
    let card: SavedCard
    let edit: () -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var revealed: CardReveal?
    @State private var confirmDelete = false
    @State private var alert: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Name on card", value: card.cardholder)
                    HStack {
                        Text("Number")
                        Spacer()
                        Text(revealed?.number ?? "•••• \(card.last4)").font(.system(.body, design: .monospaced)).textSelection(.enabled)
                        Button { if revealed != nil { revealed = nil } else { SettingsUI.attempt($alert) { guard await OwnerCheck.confirm("show the saved card \(card.label)") else { return }; revealed = try await model.api.send("POST", "/api/vault/cards/\(card.id)/reveal") } } } label: {
                            Image(systemName: revealed == nil ? "eye" : "eye.slash")
                        }.buttonStyle(.borderless).accessibilityLabel(revealed == nil ? "Show" : "Hide")
                    }
                    LabeledContent("Expires", value: card.exp)
                    LabeledContent("CVC", value: revealed?.cvc ?? "•••")
                } footer: {
                    Text("\(model.agentName) fills this card at a checkout only after you approve the purchase.")
                }
            }
            .formStyle(.maeve)
            .navigationTitle(card.label)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Button { edit() } label: { Label("Edit", systemImage: "pencil") }
                        Button(role: .destructive) { confirmDelete = true } label: { Label("Delete", systemImage: "trash") }
                    } label: { Image(systemName: "ellipsis.circle") }
                }
            }
            .confirmationDialog("Delete \(card.label)?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { SettingsUI.attempt($alert) { try await model.api.noContent("DELETE", "/api/vault/cards/\(card.id)"); dismiss() } }
            }
        }
        .frame(minWidth: 420, minHeight: 300)
        .settingsErrorAlert($alert)
    }
}

private struct CardEditSheet: View {
    let editing: SavedCard?
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var cardholder = ""
    @State private var number = ""
    @State private var exp = ""
    @State private var cvc = ""
    @State private var label = ""
    @State private var alert: String?

    private var valid: Bool { editing != nil || (number.filter(\.isNumber).count >= 12 && exp.contains("/") && cvc.count >= 3 && !cardholder.isEmpty) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name on card", text: $cardholder)
                    SettingsSecretField(title: editing == nil ? "Card number" : "New card number (optional)", value: $number)
                    TextField("Expiry (MM/YY)", text: $exp).settingsCodeField()
                    SettingsSecretField(title: editing == nil ? "CVC" : "New CVC (optional)", value: $cvc)
                    TextField("Name (optional)", text: $label)
                } footer: {
                    Text("The number and CVC are saved in this Mac's Keychain; \(model.agentName) only ever sees the last 4 digits.")
                }
            }
            .formStyle(.maeve)
            .navigationTitle(editing == nil ? "Add card" : "Edit card")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { save() }.disabled(!valid) }
            }
        }
        .frame(minWidth: 440, minHeight: 320)
        .settingsErrorAlert($alert)
        .onAppear { if let e = editing { cardholder = e.cardholder; exp = e.exp; label = e.label } }
    }

    private func save() {
        SettingsUI.attempt($alert) {
            var body = CardBody(label: label.isEmpty ? nil : label, cardholder: cardholder.isEmpty ? nil : cardholder, exp: exp.isEmpty ? nil : exp)
            if !number.isEmpty { body.number = number }
            if !cvc.isEmpty { body.cvc = cvc }
            if let e = editing {
                _ = try await model.api.send("PATCH", "/api/vault/cards/\(e.id)", body: body) as SavedLoginDecodable
            } else {
                _ = try await model.api.send("POST", "/api/vault/cards", body: body) as SavedLoginDecodable
            }
            dismiss()
        }
    }
}

/// Face ID, Touch ID or the device password before a saved password or card is shown, as the Passwords app asks.
enum OwnerCheck {
    @MainActor static func confirm(_ reason: String) async -> Bool {
        let context = LAContext()
        var error: NSError?
        // a device with no passcode at all has nothing to ask for
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else { return error?.code == LAError.passcodeNotSet.rawValue }
        return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) ?? false
    }
}
