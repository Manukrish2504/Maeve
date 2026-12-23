import SwiftUI
#if os(macOS)
import AppKit
#endif

/// Settings → Awareness (PROTOCOL §3.11 `awareness`, §3.22): on/off and pause, what is never noticed, how long history is kept,
/// check-in times, nudges and the kinds the owner muted. Every edit PATCHes the whole `awareness` object (`AppModel.updateAwareness`).
/// App names and bundle ids shown here are display only.
struct AwarenessSection: View {
    @Environment(AppModel.self) private var model
    @State private var newDomain = ""
    @State private var alert: String?
    #if os(macOS)
    @State private var trusted = AwarenessSensor.accessibilityTrusted
    #else
    @State private var newApp = ""
    #endif

    static let collected = "Maeve notes the app in front, its window title and the website you are on. No pictures of your screen, and it all stays on your Mac."

    var body: some View {
        Form {
            if let awareness = model.settings?.awareness {
                Section {
                    Toggle("Notice what I'm doing", isOn: bind(awareness, \.enabled))
                    if awareness.enabled {
                        LabeledContent("Status", value: awareness.pausedUntil.flatMap { awareness.isPaused ? "Paused until \($0.formatted(date: .omitted, time: .shortened))" : nil } ?? "On")
                        HStack(spacing: MaeveSpace.s) {
                            if awareness.isPaused {
                                Button("Resume") { pause(until: nil) }
                            } else {
                                Button("Pause 1 h") { pause(until: .now.addingTimeInterval(3600)) }
                                Button("Until tomorrow") { pause(until: Calendar.current.startOfDay(for: .now.addingTimeInterval(86_400))) }
                            }
                        }
                        .buttonStyle(.capsule())
                    }
                } header: {
                    Text("Awareness")
                } footer: {
                    Text(Self.collected)
                }

                #if os(macOS)
                Section {
                    LabeledContent("Accessibility") {
                        SettingsChip(text: trusted ? "Granted" : "Not granted", color: trusted ? MaeveColor.success : MaeveColor.warning)
                    }
                    Button("Open System Settings") { AwarenessSensor.openAccessibilitySettings() }
                } header: {
                    Text("Window titles")
                } footer: {
                    Text("Window titles need Accessibility for Maeve; without it only the app name is noted. Website addresses come from Safari, Chrome, Arc, Brave and Edge, and macOS asks once for each.")
                }
                #endif

                Section {
                    ForEach(awareness.excludeApps, id: \.self) { bundleId in
                        removableRow(Self.appName(bundleId), detail: bundleId) { edit { $0.excludeApps.removeAll { $0 == bundleId } } }
                    }
                    #if os(macOS)
                    Menu("Add a running app…") {
                        ForEach(Self.runningApps.filter { !awareness.excludeApps.contains($0.bundleId) }, id: \.bundleId) { app in
                            Button(app.name) { edit { $0.excludeApps.append(app.bundleId) } }
                        }
                    }
                    #else
                    HStack {
                        TextField("com.example.app", text: $newApp).settingsCodeField()
                        Button("Add") {
                            let bundleId = newApp.trimmingCharacters(in: .whitespacesAndNewlines)
                            newApp = ""
                            if !awareness.excludeApps.contains(bundleId) { edit { $0.excludeApps.append(bundleId) } }
                        }
                        .disabled(newApp.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                    #endif
                } header: {
                    Text("Apps to leave out")
                } footer: {
                    Text("Nothing is noted while one of these is in front. Password managers are left out from the start.")
                }

                Section {
                    ForEach(awareness.excludeDomains, id: \.self) { host in
                        removableRow(host) { edit { $0.excludeDomains.removeAll { $0 == host } } }
                    }
                    HStack {
                        TextField("example.com", text: $newDomain).settingsCodeField()
                        Button("Add") {
                            guard let host = PermissionsSection.host(from: newDomain) else { return }
                            newDomain = ""
                            if !awareness.excludeDomains.contains(host) { edit { $0.excludeDomains.append(host) } }
                        }
                        .disabled(PermissionsSection.host(from: newDomain) == nil)
                    }
                } header: {
                    Text("Websites to leave out")
                }

                Section {
                    MaeveDropdown("Keep history for", selection: bind(awareness, \.retentionDays),
                                  options: Self.options([7, 30, 90, 365], with: awareness.retentionDays).map { MaeveOption(value: $0, label: "\($0) days") })
                } footer: {
                    Text("Older activity is deleted.")
                }

                Section {
                    // the edit is applied to the settings of the moment it commits, so two quick edits never undo each other
                    HHMMPicker(title: "Morning", value: awareness.beats.morning) { time in edit { $0.beats.morning = time } }
                    HHMMPicker(title: "Midday", value: awareness.beats.midday) { time in edit { $0.beats.midday = time } }
                    HHMMPicker(title: "Evening", value: awareness.beats.evening) { time in edit { $0.beats.evening = time } }
                    Toggle("Weekly look back", isOn: bind(awareness, \.beats.weekly))
                } header: {
                    Text("Check-ins")
                } footer: {
                    Text("When \(model.agentName) checks in about your day. Quiet hours and the proactivity level still apply.")
                }

                Section {
                    Toggle("Drifting during a focus session", isOn: bind(awareness, \.nudges.drift))
                    Toggle("Time for a break", isOn: bind(awareness, \.nudges.breaks))
                    if awareness.nudges.breaks {
                        MaeveDropdown("Suggest a break after", selection: bind(awareness, \.breakMinutes),
                                      options: Self.options([30, 45, 60, 90, 120, 180], with: awareness.breakMinutes).map { MaeveOption(value: $0, label: "\($0) min") })
                    }
                    Toggle("A meeting is about to start", isOn: bind(awareness, \.nudges.meetings))
                    Toggle("Things she could automate", isOn: bind(awareness, \.nudges.automation))
                    Toggle("Loose ends", isOn: bind(awareness, \.nudges.openLoops))
                } header: {
                    Text("Nudges")
                }

                Section {
                    if awareness.mutedKinds.isEmpty {
                        Text("Nothing is muted.").foregroundStyle(MaeveColor.textSecondary)
                    }
                    ForEach(awareness.mutedKinds, id: \.self) { kind in
                        HStack {
                            Text(Self.kindTitle(kind))
                            Spacer()
                            Button("Un-mute") { edit { $0.mutedKinds.removeAll { $0 == kind } } }.buttonStyle(.borderless)
                        }
                    }
                } header: {
                    Text("Muted")
                } footer: {
                    Text("A kind of nudge is muted after you mark it “Not useful” three times.")
                }
            } else if model.settings != nil {
                Section {
                    Text("This Maeve Core is from before awareness. Restart Maeve Core to update it.").foregroundStyle(MaeveColor.textSecondary)
                }
            } else {
                SettingsNotConnected()
            }
        }
        .formStyle(.maeve)
        #if os(macOS)
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            trusted = AwarenessSensor.accessibilityTrusted   // back from System Settings
        }
        #endif
        .settingsErrorAlert($alert)
    }

    private func removableRow(_ title: String, detail: String? = nil, remove: @escaping () -> Void) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).lineLimit(1)
                if let detail, detail != title {
                    Text(detail).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                }
            }
            Spacer()
            Button("Remove", action: remove).buttonStyle(.borderless)
        }
    }

    private func bind<Value>(_ awareness: AwarenessSettings, _ key: WritableKeyPath<AwarenessSettings, Value>) -> Binding<Value> {
        Binding(get: { awareness[keyPath: key] }, set: { value in edit { $0[keyPath: key] = value } })
    }

    private func edit(_ change: @escaping (inout AwarenessSettings) -> Void) {
        SettingsUI.attempt($alert) { try await model.updateAwareness(change) }
    }

    private func pause(until: Date?) {
        SettingsUI.attempt($alert) { try await model.pauseAwareness(until: until) }
    }

    /// The fixed choices plus the stored value when it is not one of them (set from chat or by hand).
    static func options(_ choices: [Int], with current: Int) -> [Int] {
        choices.contains(current) ? choices : (choices + [current]).sorted()
    }

    static func kindTitle(_ kind: String) -> String {
        switch NudgeKind(rawValue: kind) {
        case .morning: "Morning check-in"
        case .midday: "Midday check-in"
        case .evening: "Evening check-in"
        case .weekly: "Weekly look back"
        case .drift: "Drifting during a focus session"
        case .break: "Time for a break"
        case .meeting: "A meeting is about to start"
        case .automation: "Things she could automate"
        case .openLoop: "Loose ends"
        case .unknown, nil: kind
        }
    }

    #if os(macOS)
    /// Apps with a Dock icon, by name.
    static var runningApps: [(name: String, bundleId: String)] {
        NSWorkspace.shared.runningApplications
            .filter { $0.activationPolicy == .regular }
            .compactMap { app in app.bundleIdentifier.map { (name: app.localizedName ?? $0, bundleId: $0) } }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }
    #endif

    /// The installed app's name on the Mac; the bundle id elsewhere or when it is not installed.
    static func appName(_ bundleId: String) -> String {
        #if os(macOS)
        if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) {
            return FileManager.default.displayName(atPath: url.path)
        }
        #endif
        return bundleId
    }
}
