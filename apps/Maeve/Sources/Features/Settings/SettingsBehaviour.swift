import AVFoundation
import SwiftUI
import UserNotifications

// SPEC §4.15 rows: Proactivity (+ Ideas prompts editor, §4.11) · Notifications · Voice.

struct ProactivitySection: View {
    @Environment(AppModel.self) private var model
    @State private var promptsSheet = false
    @State private var alert: String?

    private let levels: [Proactivity] = [.off, .low, .normal, .high]

    var body: some View {
        Form {
            if let settings = model.settings {
                Section {
                    MaeveSegmented(selection: Binding(get: { settings.proactivity }, set: { patch(SettingsPatch(proactivity: $0)) }),
                                   options: levels.map { MaeveOption(value: $0, label: $0.rawValue.capitalized) })
                    Text(Self.cadence(settings.proactivity))
                        .font(MaeveFont.secondary)
                        .foregroundStyle(MaeveColor.textSecondary)
                } header: {
                    Text("Proactivity")
                } footer: {
                    Text("\(model.agentName) can also change this when you ask her in chat. The level never widens permissions.")
                }
                Section {
                    Toggle("Quiet hours", isOn: Binding(get: { settings.quietHours != nil }, set: { on in
                        SettingsUI.attempt($alert) {
                            if on {
                                try await model.updateSettings(SettingsPatch(quietHours: QuietHours(start: "23:00", end: "07:00")))
                            } else {
                                var full = settings
                                full.quietHours = nil
                                try await model.updateSettings(full)
                            }
                        }
                    }))
                    if let hours = settings.quietHours {
                        // the other end is read when the edit commits, not when this row was drawn (two quick edits never undo each other)
                        HHMMPicker(title: "Start", value: hours.start) { start in patch(SettingsPatch(quietHours: QuietHours(start: start, end: model.settings?.quietHours?.end ?? hours.end))) }
                        HHMMPicker(title: "End", value: hours.end) { end in patch(SettingsPatch(quietHours: QuietHours(start: model.settings?.quietHours?.start ?? hours.start, end: end))) }
                    }
                } header: {
                    Text("Quiet hours")
                } footer: {
                    Text("\(settings.quietHours.map { "Quiet \($0.start)–\($0.end) (\(Self.span($0)) a day). " } ?? "")Notifications arrive silently during quiet hours; proactive messages come as one summary afterwards.")
                }
                Section("Schedule") {
                    HHMMPicker(title: "Ideas time", value: settings.ideasTime) { patch(SettingsPatch(ideasTime: $0)) }
                    HHMMPicker(title: "Reflection time", value: settings.reflectionTime) { patch(SettingsPatch(reflectionTime: $0)) }
                    LabeledContent("Time zone", value: settings.timezone)
                }
                Section {
                    Button("Ideas prompts…") { promptsSheet = true }
                } header: {
                    Text("Ideas")
                } footer: {
                    Text("What \(model.agentName) should look for when she generates ideas (memory/preferences.md → “What to look for”).")
                }
            } else {
                SettingsNotConnected()
            }
        }
        .formStyle(.maeve)
        .maeveSheet(isPresented: $promptsSheet, outsideClickCloses: false) { IdeasPromptsEditor() }
        .settingsErrorAlert($alert)
    }

    /// SPEC §7 table: cadence + daily cap per level.
    static func cadence(_ level: Proactivity) -> String {
        switch level {
        case .off: "Goals run only when you press Run now · no proactive messages (approvals and follow-ups you asked for still deliver) · no ideas."
        case .low: "Goals run at most every 6 hours · up to 2 proactive messages a day · ideas weekly (Monday 08:00)."
        case .normal: "Goals run as scheduled, at least 30 min apart · up to 6 proactive messages a day · ideas daily."
        case .high: "Goals run as scheduled, at least 15 min apart · unlimited proactive messages · ideas at 08:00 and 18:00 · reflection changes surfaced as cards."
        case .unknown: ""
        }
    }

    private func patch(_ patch: SettingsPatch) {
        SettingsUI.attempt($alert) { try await model.updateSettings(patch) }
    }

    /// Length of a quiet window that may wrap midnight: `23:00–07:00` → "8 h", `23:00–17:00` → "18 h".
    static func span(_ hours: QuietHours) -> String {
        func minutes(_ hhmm: String) -> Int { let p = hhmm.split(separator: ":").compactMap { Int($0) }; return p.count == 2 ? p[0] * 60 + p[1] : 0 }
        let total = (minutes(hours.end) - minutes(hours.start) + 1440) % 1440
        return total % 60 == 0 ? "\(total / 60) h" : "\(total / 60) h \(total % 60) min"
    }
}

/// An `HH:MM` setting. Shown in 24-hour time — the stored format — so there is no AM/PM segment one keystroke away from moving the
/// hour by 12 (the owner's Mac is en_US, 12-hour), and committed once the value settles: every keystroke / wheel tick used to send its
/// own PATCH from its own Task, and those concurrent requests can land out of order, leaving an intermediate value saved.
struct HHMMPicker: View {
    let title: String
    let value: String
    let commit: (String) -> Void
    @State private var draft: String?

    var body: some View {
        DatePicker(title, selection: Binding(get: { SettingsUI.date(hhmm: draft ?? value) }, set: { draft = SettingsUI.hhmm($0) }), displayedComponents: .hourAndMinute)
            .environment(\.locale, Locale(identifier: "en_GB"))
            .task(id: draft) {
                guard let draft, draft != value else { return }
                try? await Task.sleep(for: .milliseconds(800))   // cancelled by the next change: one PATCH per edit
                if !Task.isCancelled { commit(draft) }
            }
            .onChange(of: value) { _, new in if draft == new { draft = nil } }
    }
}

/// Lines under `## What to look for` in memory/preferences.md (SPEC §4.11); saved with `PUT /api/memory/preferences`.
struct IdeasPromptsEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var content: String?
    @State private var lines = ""
    @State private var busy = false
    @State private var alert: String?

    private static let heading = "## What to look for"

    var body: some View {
        NavigationStack {
            Group {
                if content == nil {
                    ProgressView("Loading preferences…")
                } else {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("One prompt per line — things \(model.agentName) should watch for or suggest, e.g. “cheaper flights to Lisbon in spring”.")
                            .font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                        TextEditor(text: $lines)
                            .font(.system(.body, design: .monospaced))
                            .frame(minHeight: 200)
                    }
                    .padding()
                }
            }
            .navigationTitle("Ideas prompts")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { save() }.disabled(content == nil || busy) }
            }
        }
        .frame(minWidth: 480, minHeight: 360)
        .task { await load() }
        .settingsErrorAlert($alert)
    }

    private func load() async {
        do {
            let document = try await model.api.memoryFile("preferences")
            content = document.content
            lines = Self.section(of: document.content).map { $0.hasPrefix("- ") ? String($0.dropFirst(2)) : $0 }.joined(separator: "\n")
        } catch {
            alert = error.localizedDescription
        }
    }

    private func save() {
        guard let content else { return }
        let items = lines.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.map { "- \($0)" }
        busy = true
        SettingsUI.attempt($alert) {
            defer { busy = false }
            try await model.saveMemory("preferences", content: Self.replacingSection(in: content, with: items))
            dismiss()
        }
    }

    /// Lines after the heading up to the next `## `.
    static func section(of content: String) -> [String] {
        let all = content.components(separatedBy: "\n")
        guard let start = all.firstIndex(where: { $0.trimmingCharacters(in: .whitespaces) == heading }) else { return [] }
        var out: [String] = []
        for line in all[(start + 1)...] {
            if line.hasPrefix("## ") { break }
            if !line.trimmingCharacters(in: .whitespaces).isEmpty { out.append(line) }
        }
        return out
    }

    static func replacingSection(in content: String, with items: [String]) -> String {
        var all = content.components(separatedBy: "\n")
        guard let start = all.firstIndex(where: { $0.trimmingCharacters(in: .whitespaces) == heading }) else {
            let tail = content.hasSuffix("\n") || content.isEmpty ? "" : "\n"
            return content + tail + "\n" + heading + "\n\n" + items.joined(separator: "\n") + "\n"
        }
        var end = start + 1
        while end < all.count, !all[end].hasPrefix("## ") { end += 1 }
        all.replaceSubrange((start + 1)..<end, with: [""] + items + [""])
        return all.joined(separator: "\n")
    }
}

struct NotificationsSection: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @State private var permission: UNAuthorizationStatus?
    @State private var testing = false
    @State private var testResult: NotificationTestResult?
    @State private var alert: String?

    private var whatsapp: Channel? { model.channels.first { $0.channel == "whatsapp" } }
    private var push: PushStatus? { model.status?.push }

    var body: some View {
        Form {
            if let settings = model.settings {
                Section {
                    Toggle("Notifications", isOn: Binding(get: { settings.notifications }, set: { on in
                        SettingsUI.attempt($alert) { try await model.updateSettings(SettingsPatch(notifications: on)) }
                    }))
                } footer: {
                    Text("\(model.agentName)'s replies notify you when you're not looking at that chat, along with approvals, goal updates and ideas. Approvals always notify, even when this is off. During quiet hours notifications arrive silently. The app badge shows how many approvals are waiting.")
                }
            } else {
                SettingsNotConnected()
            }

            Section {
                LabeledContent("Permission") { SettingsChip(text: permissionLabel) }
                if permission == .denied {
                    Button("Open System Settings") { openURL(NotificationDelegate.systemSettingsURL) }
                } else if permission == .notDetermined {
                    Button("Allow notifications") { Task { _ = await NotificationDelegate.shared.requestAuthorization(); await refreshPermission() } }
                }
            } header: {
                Text("This \(deviceWord)")
            } footer: {
                Text(permission == .denied
                     ? "Notifications are turned off for Maeve in \(settingsAppName). Turn on Allow Notifications there, with banners, to see them."
                     : "Banners need permission from \(settingsAppName) → Notifications → Maeve.")
            }

            Section {
                LabeledContent("APNs key", value: keyLabel)
                LabeledContent("iPhones registered", value: push.map { "\($0.devices)" } ?? "–")
                #if os(iOS)
                LabeledContent("This iPhone", value: model.pushTokenRegistered ? "Registered" : "Not registered yet")
                #endif
            } header: {
                Text("iPhone push")
            } footer: {
                if push?.key == true {
                    Text("Your Mac sends notifications to your iPhone through Apple Push Notifications, so they arrive even when iOS has closed the app.")
                } else {
                    Text(Self.keyInstructions)
                }
            }

            Section {
                Button(testing ? "Sending…" : "Send test notification") { test() }.disabled(testing || model.settings == nil)
                if let result = testResult {
                    LabeledContent("Mac banner", value: macLine(result))
                    LabeledContent("iPhone push", value: pushLine(result))
                    ForEach(result.push.devices) { device in
                        if let error = device.error { LabeledContent(device.name, value: error) }
                    }
                }
            } footer: {
                Text("Sends one notification to every connected Maeve app and, through APNs, to every registered iPhone.")
            }

            if let whatsapp, whatsapp.status == .linked {
                Section {
                    Toggle("Also notify in WhatsApp", isOn: Binding(get: { whatsapp.notify }, set: { on in
                        SettingsUI.attempt($alert) { try await model.patchWhatsApp(PatchChannelBody(notify: on)) }
                    }))
                } header: {
                    Text("WhatsApp")
                } footer: {
                    Text("Same messages, same caps and quiet hours (replies are already mirrored there). Mirrors Settings → Channels.")
                }
            }
        }
        .formStyle(.maeve)
        .task { await refreshPermission(); await model.loadStatus() }
        .onChange(of: model.isForeground) { _, active in if active { Task { await refreshPermission() } } }   // back from System Settings
        .settingsErrorAlert($alert)
    }

    /// How to create the APNs key (developer.apple.com) and where the server looks for it. The key never goes into chat.
    static let keyInstructions = """
    To reach your iPhone while the app is closed, your Mac needs an Apple Push Notifications key (once):
    1. On developer.apple.com open Certificates, IDs & Profiles → Keys → +.
    2. Name it (e.g. Maeve Push), tick Apple Push Notifications service (APNs), then Continue → Register.
    3. Download the .p8 file (Apple offers it only once) and note its Key ID.
    4. Move the file, unrenamed (AuthKey_<KEYID>.p8), into ~/Maeve/keys on this Mac, and put your Apple Team ID (developer.apple.com → Membership) in ~/Maeve/keys/team-id.txt. Maeve never reads that folder; only Maeve Core uses the key to sign pushes.
    Or store it in Settings → Credentials → Stored keys instead: APNS_KEY_P8 = the file's contents, APNS_KEY_ID = the Key ID, APNS_TEAM_ID = your Team ID; turn off "Allow Maeve to use" for them.
    Then open Maeve on your iPhone once and press Send test notification.
    """

    private var keyLabel: String {
        guard let push else { return "–" }
        guard push.key, let name = push.keyName else { return "Not set up" }
        return push.source == "file" ? "\(name) (from ~/Maeve/keys)" : "\(name) (Keychain)"
    }

    private var permissionLabel: String {
        switch permission {
        case .authorized: "Allowed"
        case .provisional: "Delivered quietly"
        case .ephemeral: "Allowed for now"
        case .denied: "Off"
        case .notDetermined: "Not asked yet"
        default: "Checking…"
        }
    }

    private func refreshPermission() async {
        permission = await NotificationDelegate.authorizationStatus()
    }

    private func test() {
        testing = true
        testResult = nil
        SettingsUI.attempt($alert) {
            defer { testing = false }
            await refreshPermission()
            testResult = try await model.api.testNotification()
        }
    }

    private func macLine(_ result: NotificationTestResult) -> String {
        guard result.app.mac > 0 else { return "Not connected (the Mac app isn't running)" }
        #if os(macOS)
        if permission == .denied { return "Error: notifications are off for Maeve in System Settings" }
        if permission == .notDetermined { return "Not shown: allow notifications first" }
        #endif
        return "Sent"
    }

    private func pushLine(_ result: NotificationTestResult) -> String {
        switch result.push.status {
        case "sent":
            let names = result.push.devices.filter { $0.status == "sent" }.map(\.name)
            return "Sent to \(names.joined(separator: ", "))"
        case "not_configured": return "Not configured (no APNs key)"
        case "no_devices": return "Not configured (no iPhone has registered yet; open Maeve on it)"
        default: return "Error: \(result.push.devices.compactMap(\.error).first ?? "APNs refused it")"
        }
    }

    private var deviceWord: String {
        #if os(macOS)
        "Mac"
        #else
        "iPhone"
        #endif
    }

    private var settingsAppName: String {
        #if os(macOS)
        "System Settings"
        #else
        "Settings"
        #endif
    }
}

/// SPEC §4.15 Voice: read-aloud switch, `AVSpeechSynthesisVoice` picker with search and Preview, per-device identifier.
struct VoiceSection: View {
    @Environment(AppModel.self) private var model
    @AppStorage("voice.identifier") private var voiceIdentifier = ""
    @AppStorage("voice.auto_read") private var autoRead = false
    @State private var search = ""
    @State private var synthesizer = AVSpeechSynthesizer()
    @State private var alert: String?

    private var voices: [AVSpeechSynthesisVoice] {
        AVSpeechSynthesisVoice.speechVoices()
            .filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) || languageName($0).localizedCaseInsensitiveContains(search) }
            .sorted { ($0.language, $0.name) < ($1.language, $1.name) }
    }

    var body: some View {
        Form {
            Section {
                if let settings = model.settings {
                    Toggle("Read aloud", isOn: Binding(get: { settings.readAloud }, set: { on in
                        SettingsUI.attempt($alert) { try await model.updateSettings(SettingsPatch(readAloud: on)) }
                    }))
                    Toggle("Auto-read new replies", isOn: $autoRead).disabled(!settings.readAloud)
                } else {
                    SettingsNotConnected()
                }
            } footer: {
                Text("Read aloud adds a speaker button to \(model.agentName)'s replies; auto-read speaks each completed reply in the thread you're viewing.")
            }
            Section {
                TextField("Search voices", text: $search).settingsCodeField()
                ForEach(voices, id: \.identifier) { voice in
                    HStack {
                        Button {
                            select(voice)
                        } label: {
                            HStack {
                                VStack(alignment: .leading) {
                                    Text(voice.name)
                                    Text("\(languageName(voice)) · \(quality(voice))").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                                }
                                Spacer()
                                if voice.identifier == voiceIdentifier { Image(systemName: "checkmark").foregroundStyle(MaeveColor.accent) }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        Button("Preview") { preview(voice) }.buttonStyle(.borderless)
                    }
                }
            } header: {
                Text("Voice")
            } footer: {
                Text("Voices are per device: this \(deviceWord) keeps its own choice (server key read_aloud_voice.\(platformKey)).")
            }
        }
        .formStyle(.maeve)
        .onAppear {
            #if os(iOS)
            synthesizer.usesApplicationAudioSession = false
            #endif
        }
        .onDisappear { synthesizer.stopSpeaking(at: .immediate) }
        .settingsErrorAlert($alert)
    }

    private func select(_ voice: AVSpeechSynthesisVoice) {
        voiceIdentifier = voice.identifier
        guard var value = model.settings?.readAloudVoice else { return }
        #if os(macOS)
        value.mac = voice.identifier
        #else
        value.ios = voice.identifier
        #endif
        SettingsUI.attempt($alert) { try await model.updateSettings(SettingsPatch(readAloudVoice: value)) }
    }

    private func preview(_ voice: AVSpeechSynthesisVoice) {
        synthesizer.stopSpeaking(at: .immediate)
        let utterance = AVSpeechUtterance(string: "Hi, I'm \(model.agentName). This is how I sound when I read aloud.")
        utterance.voice = voice
        synthesizer.speak(utterance)
    }

    private func languageName(_ voice: AVSpeechSynthesisVoice) -> String {
        Locale.current.localizedString(forIdentifier: voice.language) ?? voice.language
    }

    private func quality(_ voice: AVSpeechSynthesisVoice) -> String {
        switch voice.quality {
        case .premium: "Premium"
        case .enhanced: "Enhanced"
        default: "Standard"
        }
    }

    private var deviceWord: String {
        #if os(macOS)
        "Mac"
        #else
        "iPhone"
        #endif
    }

    private var platformKey: String {
        #if os(macOS)
        "mac"
        #else
        "ios"
        #endif
    }
}
