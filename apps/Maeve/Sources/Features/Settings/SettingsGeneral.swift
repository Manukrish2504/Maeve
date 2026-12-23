import SwiftUI
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
import ServiceManagement
#endif

// SPEC §4.15 rows: General · Connection · Data · About.

struct GeneralSection: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsRouter.self) private var router
    @AppStorage("theme") private var theme = AppTheme.system.rawValue
    @State private var name = ""
    @State private var alert: String?
    @State private var usage: Usage?
    @State private var confirmRestart = false
    @State private var restarting = false
    #if os(macOS)
    @State private var openAtLogin = SMAppService.mainApp.status == .enabled
    #endif

    var body: some View {
        Form {
            if let settings = model.settings {
                Section {
                    LabeledContent("Name") {
                        TextField("Name", text: $name, prompt: Text("Maeve"))
                            .labelsHidden()
                            .foregroundStyle(MaeveColor.textPrimary)
                            .frame(maxWidth: 240)
                            .onSubmit(saveName)
                    }
                    MaeveDropdown("Effort", selection: effortBinding(settings),
                                  options: [MaeveOption(value: "default", label: "Default")] + Effort.allCases.filter { $0 != .unknown }.map { MaeveOption(value: $0.rawValue, label: $0.rawValue.capitalized) })
                } header: {
                    Text("Agent")
                } footer: {
                    Text("The name shows in the chat header and notifications; renaming starts fresh sessions (memory still applies). Effort applies to running sessions; “max” lasts for the session only.")
                }
                Section {
                    ProviderPicker()
                } header: {
                    Text("Powered by")
                } footer: {
                    Text("Switching takes effect on the next message. Keys are kept in this Mac's Keychain.")
                }
                Section {
                    // a provider with no default row of its own (OpenRouter, a custom endpoint) gets one
                    MaeveDropdown("Chat", selection: modelBinding(settings, \.model),
                                  options: (model.models.contains(where: \.isDefault) ? [] : [MaeveOption(value: "default", label: "Provider default")])
                                      + model.models.map { MaeveOption(value: $0.id, label: $0.label, detail: $0.description) })
                    MaeveDropdown("Background tasks", selection: modelBinding(settings, \.backgroundModel),
                                  options: [MaeveOption(value: "default", label: "Same as chat")] + model.models.map { MaeveOption(value: $0.id, label: $0.label) })
                } header: {
                    Text("Model")
                } footer: {
                    Text("The list comes from your provider and refreshes daily. The chat model switches right away, even mid-conversation. Background tasks are goal runs, ideas and the nightly memory reflection.")
                }
                Section {
                    if let usage {
                        LabeledContent("Background work today", value: Self.usageText(usage.today))
                        LabeledContent("This week", value: Self.usageText(usage.week))
                    }
                    Button(restarting ? "Restarting…" : "Restart Maeve Core") { confirmRestart = true }.disabled(restarting)
                } header: {
                    Text("Maeve Core")
                } footer: {
                    Text("Background work is goal runs, ideas, reflection, meetings and awareness check-ins. The cost is an estimate of what they would cost by the token; on a Claude subscription it counts against your usage instead.")
                }
            } else {
                SettingsNotConnected()
            }
            Section("Appearance") {
                HStack {
                    Text("Theme")
                    Spacer(minLength: MaeveSpace.m)
                    MaeveSegmented(selection: $theme, options: AppTheme.allCases.map { MaeveOption(value: $0.rawValue, label: $0.title) }).frame(width: 240)
                }
            }
            #if os(macOS)
            Section {
                Toggle("Open at login", isOn: Binding(get: { openAtLogin }, set: setOpenAtLogin))
            } header: {
                Text("Always there")
            } footer: {
                Text("Maeve keeps running in the menu bar when her window is closed. Quitting takes her out of the Dock but she keeps noticing in the background; Quit Maeve in the menu bar stops her completely.")
            }
            #endif
            Section("Read aloud") {
                Button("Read-aloud defaults…") { router.go = .voice }
            }
        }
        .formStyle(.maeve)
        .onChange(of: model.settings?.agentName, initial: true) { _, value in name = value ?? "" }
        .task { await model.loadModels() }   // the server refreshes its list daily
        .task { usage = try? await model.api.usage() }   // nil (rows hidden) on a server without `/api/usage`
        .confirmationDialog("Restart Maeve Core?", isPresented: $confirmRestart, titleVisibility: .visible) {
            Button("Restart") { restart() }
        } message: {
            Text("Anything \(model.agentName) is doing right now stops. She is back in a few seconds.")
        }
        .settingsErrorAlert($alert)
    }

    static func usageText(_ bucket: UsageBucket) -> String {
        "\(bucket.runs) run\(bucket.runs == 1 ? "" : "s") · about \(bucket.costUsd.formatted(.currency(code: "USD")))"
    }

    /// `POST /api/admin/restart`, then the socket's own reconnect (backoff) brings the app back; `reconnect()` skips the wait.
    private func restart() {
        restarting = true
        Task {
            defer { restarting = false }
            do { _ = try await model.api.restartServer() } catch let error as APIError where error.status == 404 {
                alert = "This Maeve Core is from before it could restart itself. Restart it once by hand; after that this button works."
                return
            } catch {
                alert = error.localizedDescription
                return
            }
            try? await Task.sleep(for: .seconds(2))
            model.reconnect()
        }
    }

    #if os(macOS)
    private func setOpenAtLogin(_ on: Bool) {
        do { if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() } } catch { alert = error.localizedDescription }
        openAtLogin = SMAppService.mainApp.status == .enabled
    }
    #endif

    private func saveName() {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...24).contains(trimmed.count) else { alert = "The name must be 1–24 characters."; return }
        guard trimmed != model.settings?.agentName else { return }
        SettingsUI.attempt($alert) { try await model.updateSettings(SettingsPatch(agentName: trimmed)) }
    }

    /// `model` / `background_model`: always a full-copy PATCH, since `null` (default / same as chat) must be sent explicitly.
    /// The chat model's `null` shows as the default option's row.
    private func modelBinding(_ settings: MaeveSettings, _ key: WritableKeyPath<MaeveSettings, String?>) -> Binding<String> {
        let fallback = key == \.model ? (model.models.first(where: \.isDefault)?.id ?? "default") : "default"
        return Binding(get: { settings[keyPath: key] ?? fallback }) { raw in
            SettingsUI.attempt($alert) {
                var full = settings
                full[keyPath: key] = raw == "default" || raw == fallback ? nil : raw   // picking the default stores `null`
                try await model.updateSettings(full)
                await model.loadStatus()
            }
        }
    }

    /// `null` effort (CLI default) needs the full-copy PATCH; the partial patch omits nil keys.
    private func effortBinding(_ settings: MaeveSettings) -> Binding<String> {
        Binding(get: { settings.effort?.rawValue ?? "default" }) { raw in
            SettingsUI.attempt($alert) {
                if let effort = Effort(rawValue: raw), raw != "default" {
                    try await model.updateSettings(SettingsPatch(effort: effort))
                } else {
                    var full = settings
                    full.effort = nil
                    try await model.updateSettings(full)
                }
            }
        }
    }
}

struct ConnectionSection: View {
    @Environment(AppModel.self) private var model
    @State private var confirmForget = false

    var body: some View {
        Form {
            Section("Maeve Core") {
                LabeledContent("Host", value: model.endpoint?.host ?? "—")
                LabeledContent("Port", value: model.endpoint.map { String($0.port) } ?? "—")
                LabeledContent("Status") { SettingsChip(text: statusText, color: statusColor) }
                LabeledContent("Server version", value: model.status?.version ?? model.hello?.version ?? "—")
                if let account = model.status?.account {
                    LabeledContent("Account", value: [account.email, account.subscriptionType.map { "Claude \($0.capitalized)" }].compactMap { $0 }.joined(separator: " · "))
                }
                LabeledContent("Usage", value: SettingsUI.usageText(model.status?.rateLimit))
                Button("Reconnect") { model.reconnect() }
            }
            #if os(iOS)
            ConnectionAddressSections()
            Section {
                Button("Forget this Mac", role: .destructive) { confirmForget = true }
            } footer: {
                Text("Removes this iPhone from your Mac's device list and clears the pairing stored here.")
            }
            #endif
        }
        .formStyle(.maeve)
        .confirmationDialog("Forget this Mac?", isPresented: $confirmForget, titleVisibility: .visible) {
            Button("Forget", role: .destructive) { Task { await model.forget() } }
        } message: {
            Text("You can pair again any time with a new code from Settings → Devices on the Mac.")
        }
    }

    private var statusText: String {
        if model.tokenRevoked { return "Removed" }
        switch model.connectionState {
        case .connected: return model.replaying ? "Catching up…" : "Connected"
        case .connecting: return "Connecting…"
        case .disconnected: return model.hasCredentials ? "Disconnected" : "Not paired"
        }
    }

    private var statusColor: Color {
        switch model.connectionState {
        case .connected: MaeveColor.success
        case .connecting: MaeveColor.warning
        case .disconnected: MaeveColor.danger
        }
    }
}

struct DataSection: View {
    @Environment(AppModel.self) private var model
    @State private var export: SettingsZipDocument?
    @State private var confirmIdeas = false
    @State private var resetSheet = false
    @State private var busy = false
    @State private var alert: String?
    #if os(iOS)
    @AppStorage("onboarding.ios_done") private var iosOnboardingDone = false
    #endif

    var body: some View {
        Form {
            Section {
                Button("Export workspace") { exportWorkspace() }.disabled(busy)
            } header: {
                Text("Export")
            } footer: {
                Text("A zip of ~/Maeve without the browser profile, channel data, binaries, stored keys and logs.")
            }
            Section {
                Button("Reset ideas", role: .destructive) { confirmIdeas = true }
                Button("Restart onboarding") {
                    SettingsUI.attempt($alert) {
                        try await model.updateSettings(SettingsPatch(onboardingDone: false))
                        #if os(iOS)
                        iosOnboardingDone = false
                        #endif
                    }
                }
                Button("Reset Maeve…", role: .destructive) { resetSheet = true }
            } header: {
                Text("Reset")
            } footer: {
                Text("Reset Maeve wipes memory, threads, goals, ideas and artifacts. Devices, settings, connectors and stored keys are kept.")
            }
        }
        .formStyle(.maeve)
        .fileExporter(isPresented: Binding(get: { export != nil }, set: { if !$0 { export = nil } }), document: export, contentType: .zip,
                      defaultFilename: "maeve-workspace") { result in
            if case .failure(let error) = result { alert = error.localizedDescription }
        }
        .confirmationDialog("Reset ideas?", isPresented: $confirmIdeas, titleVisibility: .visible) {
            Button("Reset ideas", role: .destructive) { SettingsUI.attempt($alert) { _ = try await model.resetData(what: "ideas") } }
        } message: {
            Text("Deletes every idea. The next ideas run starts fresh.")
        }
        .maeveSheet(isPresented: $resetSheet, outsideClickCloses: false) { ResetMaeveSheet() }
        .settingsErrorAlert($alert)
    }

    private func exportWorkspace() {
        busy = true
        SettingsUI.attempt($alert) {
            defer { busy = false }
            export = SettingsZipDocument(data: try await model.exportData())
        }
    }
}

/// Reset dialog with an "I understand" checkbox; the export is offered first (PROTOCOL §3.19).
struct ResetMaeveSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var understood = false
    @State private var export: SettingsZipDocument?
    @State private var busy = false
    @State private var alert: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("This wipes \(model.agentName)'s memory, every thread except a fresh main conversation, goals, ideas, approvals and artifacts. Devices, settings, connectors and stored keys are kept. This cannot be undone.")
                    Button("Export workspace first") {
                        busy = true
                        SettingsUI.attempt($alert) {
                            defer { busy = false }
                            export = SettingsZipDocument(data: try await model.exportData())
                        }
                    }
                    .disabled(busy)
                }
                Section {
                    Toggle("I understand", isOn: $understood)
                    Button("Reset Maeve", role: .destructive) {
                        busy = true
                        SettingsUI.attempt($alert) {
                            defer { busy = false }
                            _ = try await model.resetData(what: "all")
                            dismiss()
                        }
                    }
                    .disabled(!understood || busy)
                }
            }
            .formStyle(.maeve)
            .navigationTitle("Reset Maeve")
            .toolbar { Button("Cancel") { dismiss() } }
        }
        .frame(minWidth: 420, minHeight: 320)
        .fileExporter(isPresented: Binding(get: { export != nil }, set: { if !$0 { export = nil } }), document: export, contentType: .zip,
                      defaultFilename: "maeve-workspace") { result in
            if case .failure(let error) = result { alert = error.localizedDescription }
        }
        .settingsErrorAlert($alert)
    }
}

struct AboutSection: View {
    @Environment(AppModel.self) private var model
    @State private var diagnostics: SettingsZipDocument?
    @State private var busy = false
    @State private var alert: String?

    var body: some View {
        Form {
            Section("Versions") {
                LabeledContent("Maeve app", value: appVersion)
                LabeledContent("Maeve Core", value: model.status?.version ?? model.hello?.version ?? "—")
                LabeledContent("Claude Code", value: model.status?.claudeCodeVersion ?? "—")
                LabeledContent("Model", value: model.activeModelLabel.map { label in label == model.status?.model ? label : "\(label) (\(model.status?.model ?? ""))" } ?? "—")
            }
            Section("Workspace") {
                LabeledContent("Path", value: workspacePath)
                #if os(macOS)
                Button("Open logs folder") { NSWorkspace.shared.open(Credentials.maeveHome.appendingPathComponent("logs", isDirectory: true)) }
                #endif
            }
            Section {
                Button("Export diagnostics") {
                    busy = true
                    SettingsUI.attempt($alert) {
                        defer { busy = false }
                        diagnostics = SettingsZipDocument(data: try await model.diagnostics())
                    }
                }
                .disabled(busy)
            } footer: {
                Text("A zip with the server log tail (tokens and secrets redacted), database row counts, versions, status and the last 50 audit rows.")
            }
        }
        .formStyle(.maeve)
        .fileExporter(isPresented: Binding(get: { diagnostics != nil }, set: { if !$0 { diagnostics = nil } }), document: diagnostics, contentType: .zip,
                      defaultFilename: "maeve-diagnostics") { result in
            if case .failure(let error) = result { alert = error.localizedDescription }
        }
        .settingsErrorAlert($alert)
    }

    private var appVersion: String {
        let info = Bundle.main.infoDictionary
        let short = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "\(short) (\(build))"
    }

    private var workspacePath: String {
        #if os(macOS)
        Credentials.maeveHome.path
        #else
        "~/Maeve on \(model.endpoint?.host ?? "your Mac")"
        #endif
    }
}
