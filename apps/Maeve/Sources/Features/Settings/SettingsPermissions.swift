import SwiftUI

/// SPEC §4.15 Permissions: caution level with the exact copy, always-allow rules, People Maeve may message, Websites
/// (`site_modes`) + Blocked sites (`browser_blocked_origins`), Connector modes link, Reset all rules.
struct PermissionsSection: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsRouter.self) private var router
    @State private var newSite = ""
    @State private var newSiteMode: SiteMode = .alwaysAsk
    @State private var newBlocked = ""
    @State private var confirmReset = false
    @State private var alert: String?

    static let cautionCopy = "What always asks: spending money, sending email/messages/invites/posts, permanent deletes, commands outside the allowlist, first runs of new tools. What never asks: reading, browsing, searching the web, writing inside Maeve's workspace. Relaxed also lets reversible deletes (trash/archive) through; cautious asks for every form submit and every write."
    static let undoCopy = "Maeve cannot undo a sent email or a purchase. Trash and label changes offer a 60-second Undo."

    private var peopleRules: [Rule] { model.rules.filter { $0.kind == .send && $0.pattern != nil } }
    private var otherRules: [Rule] { model.rules.filter { !($0.kind == .send && $0.pattern != nil) } }

    var body: some View {
        Form {
            if let settings = model.settings {
                Section {
                    MaeveSegmented(selection: Binding(get: { settings.caution }, set: { patch(SettingsPatch(caution: $0)) }),
                                   options: [Caution.relaxed, .standard, .cautious, .autopilot].map { MaeveOption(value: $0, label: $0.rawValue.capitalized) })
                    if settings.caution == .autopilot {
                        AutopilotDetails(settings: settings, alert: $alert)
                    } else {
                        Text(Self.cautionCopy).font(MaeveFont.secondary)
                    }
                    Text(Self.undoCopy).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                } header: {
                    Text("Caution level")
                }

                ComputerControlSection()
                #if os(macOS)
                MaeveControlSection()
                #endif

                if let browser = settings.webBrowser {
                    Section {
                        MaeveSegmented(selection: Binding(get: { browser }, set: { var p = SettingsPatch(); p.webBrowser = $0; patch(p) }),
                                       options: [MaeveOption(value: "safari", label: "Safari"), MaeveOption(value: "maeve", label: "\(model.agentName)'s browser")])
                    } header: {
                        Text("Web browser")
                    } footer: {
                        Text(browser == "safari"
                             ? "\(model.agentName) browses in a Safari window of her own, signed in wherever you are. Safari needs one setting: Settings → Advanced → Show features for web developers, then Develop → Allow JavaScript from Apple Events."
                             : "\(model.agentName) browses in her own Chrome for Testing window, apart from your sign-ins.")
                    }
                }

                Section {
                    if otherRules.isEmpty {
                        Text("No rules yet. Choosing “Always…” on an approval card adds one.").foregroundStyle(MaeveColor.textSecondary)
                    }
                    ForEach(otherRules) { rule in RuleRow(rule: rule) { revoke(rule) } }
                } header: {
                    Text("Always-allow rules")
                }

                Section {
                    if peopleRules.isEmpty {
                        Text("Nobody yet. Allow a send “Always” to add a person.").foregroundStyle(MaeveColor.textSecondary)
                    }
                    ForEach(peopleRules) { rule in RuleRow(rule: rule) { revoke(rule) } }
                } header: {
                    Text("People Maeve may message")
                } footer: {
                    Text("Recipients Maeve may email or message without asking each time.")
                }

                Section {
                    ForEach(settings.siteModes.keys.sorted(), id: \.self) { host in
                        HStack {
                            Text(host).lineLimit(1)
                            Spacer()
                            MaeveDropdown(selection: Binding(get: { settings.siteModes[host] ?? .default }, set: { setSite(host, $0, settings) }),
                                          options: Self.siteModes.map { MaeveOption(value: $0, label: Self.title($0)) })
                            Button("Revoke") { setSite(host, nil, settings) }.buttonStyle(.borderless)
                        }
                    }
                    HStack {
                        TextField("example.com", text: $newSite).settingsCodeField()
                        MaeveDropdown(selection: $newSiteMode, options: Self.siteModes.filter { $0 != .default }.map { MaeveOption(value: $0, label: Self.title($0)) })
                        Button("Add") {
                            guard let host = Self.host(from: newSite) else { return }
                            setSite(host, newSiteMode, settings)
                            newSite = ""
                        }
                        .disabled(Self.host(from: newSite) == nil)
                    }
                } header: {
                    Text("Websites")
                } footer: {
                    Text("Always ask asks before typing or clicking on the site; Blocked denies opening it. Revoke returns a site to the default policy.")
                }

                Section {
                    ForEach(settings.browserBlockedOrigins, id: \.self) { origin in
                        HStack {
                            Text(origin).lineLimit(1)
                            Spacer()
                            Button("Remove") { patch(SettingsPatch(browserBlockedOrigins: settings.browserBlockedOrigins.filter { $0 != origin })) }.buttonStyle(.borderless)
                        }
                    }
                    HStack {
                        TextField("https://example.com", text: $newBlocked).settingsCodeField()
                        Button("Add") {
                            let origin = newBlocked.trimmingCharacters(in: .whitespacesAndNewlines)
                            guard !origin.isEmpty, !settings.browserBlockedOrigins.contains(origin) else { return }
                            patch(SettingsPatch(browserBlockedOrigins: settings.browserBlockedOrigins + [origin]))
                            newBlocked = ""
                        }
                        .disabled(newBlocked.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                } header: {
                    Text("Blocked sites")
                } footer: {
                    Text("Passed to Maeve's browser as --blocked-origins. Not a security boundary — set a website to Blocked above to have the gate deny it.")
                }

                Section {
                    Button("Connector modes…") { router.go = .connectors }
                } footer: {
                    Text("Per-connector modes (default / read-only / always ask) live on each connector.")
                }

                Section {
                    Button("Reset all rules", role: .destructive) { confirmReset = true }.disabled(model.rules.isEmpty)
                }
            } else {
                SettingsNotConnected()
            }
        }
        .formStyle(.maeve)
        .confirmationDialog("Reset all rules?", isPresented: $confirmReset, titleVisibility: .visible) {
            Button("Reset all rules", role: .destructive) { SettingsUI.attempt($alert) { try await model.deleteAllRules() } }
        } message: {
            Text("Every always-allow rule is revoked. Maeve asks again the next time.")
        }
        .settingsErrorAlert($alert)
    }

    private static let siteModes: [SiteMode] = [.default, .alwaysAsk, .blocked]

    private static func title(_ mode: SiteMode) -> String {
        switch mode {
        case .default: "Default"
        case .alwaysAsk: "Always ask"
        case .blocked: "Blocked"
        case .unknown: "?"
        }
    }

    /// Accepts a bare host or a URL; returns the lowercase host.
    static func host(from text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !trimmed.isEmpty else { return nil }
        if let url = URL(string: trimmed.contains("://") ? trimmed : "https://\(trimmed)"), let host = url.host(), host.contains(".") { return host }
        return nil
    }

    private func setSite(_ host: String, _ mode: SiteMode?, _ settings: MaeveSettings) {
        var modes = settings.siteModes
        if let mode, mode != .default { modes[host] = mode } else { modes.removeValue(forKey: host) }
        patch(SettingsPatch(siteModes: modes))
    }

    private func patch(_ patch: SettingsPatch) {
        SettingsUI.attempt($alert) { try await model.updateSettings(patch) }
    }

    private func revoke(_ rule: Rule) {
        SettingsUI.attempt($alert) { try await model.deleteRule(rule.id) }
    }
}

/// SPEC §6.3 autopilot: what it does, the guardrails it keeps (one line each), and the per-purchase limit.
struct AutopilotDetails: View {
    @Environment(AppModel.self) private var model
    let settings: MaeveSettings
    @Binding var alert: String?
    @State private var limitText = ""

    static let copy = "Maeve just does it. She sends emails and messages, posts, books, fills in forms, tidies and deletes your things, runs programs and uses your Mac without asking, in chat and in background goals, then tells you what she did."
    static let guardrails: [(icon: String, text: String)] = [
        ("cart", "Purchases over your limit. Anything at or under it just goes through."),
        ("exclamationmark.shield", "Anything right after a page, email or message tried to give her instructions, so nobody else can steer her."),
        ("trash.slash", "Deleting files for good outside your Maeve folder, or emptying a trash."),
        ("lock", "Never, at any level: your passwords, keys and private folders, admin (sudo) commands, security settings, or typing a password for you."),
    ]

    var body: some View {
        Text(Self.copy).font(MaeveFont.secondary)
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            Text("She still stops for").font(MaeveFont.label)
            ForEach(Self.guardrails, id: \.text) { g in
                Label { Text(g.text).font(MaeveFont.secondary) } icon: { Image(systemName: g.icon).foregroundStyle(MaeveColor.accent) }
            }
        }
        Toggle("No spending limit", isOn: Binding(get: { settings.autopilotSpendLimit == nil }, set: { none in
            setLimit(none ? .some(nil) : .some(200))
        }))
        if let limit = settings.autopilotSpendLimit {
            LabeledContent("Ask for purchases over") {
                TextField("200", text: $limitText)
                    .multilineTextAlignment(.trailing)
                    .frame(maxWidth: 120)
                    .onSubmit { if let v = Double(limitText.filter { $0.isNumber || $0 == "." }), v >= 0 { setLimit(.some(v)) } else { limitText = Self.format(limit) } }
                    .onAppear { limitText = Self.format(limit) }
                    .onChange(of: limit) { _, v in limitText = Self.format(v) }
                    .accessibilityLabel("Per-purchase limit")
            }
        }
    }

    static func format(_ v: Double) -> String { v.rounded() == v ? String(Int(v)) : String(format: "%.2f", v) }

    private func setLimit(_ value: Double??) {
        var p = SettingsPatch()
        p.autopilotSpendLimit = value
        SettingsUI.attempt($alert) { try await model.updateSettings(p) }
    }
}

/// tool · site · scope · created · used count, with Revoke.
struct RuleRow: View {
    let rule: Rule
    let revoke: () -> Void

    var body: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 2) {
                Text(rule.label)
                Text([rule.tool, rule.site].compactMap { $0 }.joined(separator: " · "))
                    .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                Text("\(scopeText) · added \(rule.createdAt.formatted(date: .abbreviated, time: .omitted)) · used \(rule.useCount)×")
                    .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
            Spacer()
            Button("Revoke", role: .destructive, action: revoke).buttonStyle(.borderless)
        }
    }

    private var scopeText: String {
        switch rule.scope {
        case .always: "Always"
        case .hour: rule.expiresAt.map { "Until \($0.formatted(date: .omitted, time: .shortened))" } ?? "For 1 hour"
        case .task: rule.goalId != nil ? "For this goal" : "For this task"
        case .once, .unknown: rule.scope.rawValue
        }
    }
}
