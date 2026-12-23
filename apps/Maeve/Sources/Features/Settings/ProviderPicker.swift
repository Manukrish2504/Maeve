import SwiftUI

/// `GET/PUT /api/provider`: what powers the agent. The key is stored in the Mac's Keychain by Maeve Core and never comes back.
nonisolated struct ProviderOption: Decodable, Hashable, Sendable, Identifiable {
    var id: String
    var label: String
    var description: String
    var needsKey: Bool
    var needsUrl: Bool
    var keyUrl: String?
    /// A subscription sign-in in the browser instead of a key.
    var needsLogin: Bool?
    var installCommand: String?
    /// Typed in Terminal to sign in, when Maeve cannot open the sign-in page itself.
    var loginCommand: String?
}

nonisolated struct ProviderState: Decodable, Sendable {
    var items: [ProviderOption]
    var provider: String
    var baseUrl: String?
    var hasKey: Bool
    var logins: [String: Login]?
    nonisolated struct Login: Decodable, Sendable { var installed: Bool; var loggedIn: Bool }
}

/// The provider list with its key and URL fields. Onboarding and Settings → General both show it.
struct ProviderPicker: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @State private var state: ProviderState?
    @State private var picked = "claude"
    @State private var key = ""
    @State private var url = ""
    @State private var saving = false
    @State private var signingIn = false
    @State private var alert: String?

    private var option: ProviderOption? { state?.items.first { $0.id == picked } }
    private var dirty: Bool { picked != state?.provider || !key.isEmpty || (option?.needsUrl == true && url != (state?.baseUrl ?? "")) }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            ForEach(state?.items ?? []) { item in
                Button { picked = item.id; key = "" } label: {
                    HStack(spacing: MaeveSpace.m) {
                        Image(systemName: picked == item.id ? "largecircle.fill.circle" : "circle")
                            .foregroundStyle(picked == item.id ? MaeveColor.accent : MaeveColor.textTertiary)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.label).font(MaeveFont.bodyEmphasized).foregroundStyle(MaeveColor.textPrimary)
                            Text(item.description).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                        }
                        Spacer(minLength: 0)
                        if state?.provider == item.id { Text("In use").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary) }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .padding(.vertical, 6)
                .accessibilityAddTraits(picked == item.id ? .isSelected : [])
                if picked == item.id { extras.padding(.leading, 34).padding(.bottom, 4) }
            }
            if dirty, option?.needsLogin != true || state?.logins?[picked]?.loggedIn == true {
                Button(saving ? "Saving…" : "Use \(option?.label ?? "this")", action: save).buttonStyle(.capsule(.primary)).disabled(saving)
            }
        }
        .task { await load() }
        .settingsErrorAlert($alert)
    }

    /// What the picked option still needs: a key, an address, or a sign-in. Shown right under its row.
    @ViewBuilder private var extras: some View {
    if let option, option.needsKey || option.needsUrl {
        if option.needsUrl {
            TextField("Endpoint", text: $url, prompt: Text("https://…")).textFieldStyle(.maeve).autocorrectionDisabled()
        }
        HStack(spacing: MaeveSpace.s) {
            SecureField("Key", text: $key, prompt: Text(state?.hasKey == true && state?.provider == option.id ? "Saved — paste to replace" : option.needsKey ? "Paste your key" : "Key (optional)"))
                .textFieldStyle(.maeve).onSubmit(save)
            if let link = option.keyUrl.flatMap(URL.init(string:)) { Button("Get a key") { openURL(link) }.buttonStyle(.capsule(.secondary)) }
        }
    }
    if let option, option.needsLogin == true, let login = state?.logins?[option.id] {
        HStack(spacing: MaeveSpace.s) {
            if !login.installed {
                Text("Install it first, in Terminal:").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                Button("Copy install command") { SettingsUI.copyToClipboard(option.installCommand ?? "") }.buttonStyle(.capsule(.secondary))
                Button("Check again") { Task { await refresh() } }.buttonStyle(.capsule(.secondary))
            } else if login.loggedIn {
                Label("Signed in", systemImage: "checkmark.circle.fill").font(MaeveFont.secondary).foregroundStyle(MaeveColor.success)
            } else if let command = option.loginCommand {
                Text("Run \(command) in Terminal and sign in:").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                Button("Copy command") { SettingsUI.copyToClipboard(command) }.buttonStyle(.capsule(.secondary))
                Button("Check again") { Task { await refresh() } }.buttonStyle(.capsule(.secondary))
            } else {
                Button(signingIn ? "Waiting for your browser…" : "Sign in", action: signIn).buttonStyle(.capsule(.primary)).disabled(signingIn)
            }
        }
    }
    }

    private func load() async {
        guard let fresh: ProviderState = try? await model.api.get("/api/provider") else { return }
        state = fresh; picked = fresh.provider; url = fresh.baseUrl ?? ""; key = ""
    }

    /// Keeps the owner's pick; only the sign-in state is re-read.
    private func refresh() async {
        if let fresh: ProviderState = try? await model.api.get("/api/provider") { state?.logins = fresh.logins }
    }

    /// Maeve Core opens the sign-in page in the browser; this waits (two minutes at most) for it to finish.
    private func signIn() {
        signingIn = true
        Task {
            defer { signingIn = false }
            do { try await model.api.noContent("POST", "/api/provider/login") } catch { alert = error.localizedDescription; return }
            for _ in 0..<60 {
                try? await Task.sleep(for: .seconds(2))
                await refresh()
                if state?.logins?[picked]?.loggedIn == true { return }
            }
        }
    }

    private func save() {
        guard dirty, !saving else { return }
        saving = true
        var body = ["provider": picked]
        if !key.isEmpty { body["key"] = key }
        if option?.needsUrl == true { body["base_url"] = url.trimmingCharacters(in: .whitespaces) }
        Task {
            defer { saving = false }
            do {
                let fresh: ProviderState = try await model.api.send("PUT", "/api/provider", body: body)
                state = fresh; key = ""
                await model.loadModels()   // the new provider's own model list
            } catch { alert = error.localizedDescription }
        }
    }
}
