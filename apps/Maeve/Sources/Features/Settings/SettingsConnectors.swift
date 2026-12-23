import SwiftUI

/// SPEC §4.15/§4.16/§4.16b Connectors: a filter and "Add connector" on top, then one tidy row per connector (icon, name, one line,
/// a Connect button when it needs sign-in, the switch) grouped as Yours · From your Claude account · Built into Maeve.
/// A row opens the detail (tools + class, mode, Edit, Remove, Try a prompt).
struct ConnectorsSection: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @State private var selected: Connector?
    @State private var adding = false
    @State private var query = ""
    @State private var alert: String?

    private var shown: [Connector] {
        let text = query.trimmingCharacters(in: .whitespaces)
        return model.connectors.filter { text.isEmpty || $0.displayName.localizedCaseInsensitiveContains(text) || ($0.description ?? "").localizedCaseInsensitiveContains(text) }
    }
    private var builtIn: [Connector] { shown.filter { !$0.ownerAdded && !$0.builtByMaeve && $0.source != .claudeai } }
    private var claudeAI: [Connector] { shown.filter { $0.source == .claudeai } }
    private var ownerAdded: [Connector] { shown.filter { $0.ownerAdded || $0.builtByMaeve } }

    var body: some View {
        Form {
            if model.connectors.isEmpty { SettingsNotConnected() }
            group("Yours", ownerAdded)
            group("From your Claude account", claudeAI)
            group("Built into Maeve", builtIn)
            if !model.connectors.isEmpty, shown.isEmpty {
                Section { Text("No connector matches “\(query)”.").foregroundStyle(MaeveColor.textSecondary) }
            }
        }
        .formStyle(.maeve)
        .safeAreaInset(edge: .top, spacing: 0) {
            HStack(spacing: MaeveSpace.s) {
                HStack(spacing: MaeveSpace.s) {
                    Image(systemName: "magnifyingglass").foregroundStyle(MaeveColor.textTertiary)
                    TextField("Search connectors", text: $query).textFieldStyle(.plain)
                }
                .font(MaeveFont.secondary)
                .padding(.horizontal, 10).frame(height: 32)
                .searchLens(.rect(cornerRadius: 9, style: .continuous))
                Button { adding = true } label: { Label("Add connector", systemImage: "plus") }.buttonStyle(.capsule(.primary))
            }
            .padding(.horizontal, MaeveLayout.gutter)
            .padding(.top, MaeveSpace.m)
            .frame(maxWidth: 680)
            .frame(maxWidth: .infinity)
            .background { MaeveBackdrop() }
        }
        .maeveSheet(item: $selected) { ConnectorDetailSheet(name: $0.name) }
        .maeveSheet(isPresented: $adding, outsideClickCloses: false) { ConnectorFormSheet(editing: nil) }
        .settingsErrorAlert($alert)
    }

    @ViewBuilder
    private func group(_ title: String, _ items: [Connector]) -> some View {
        if !items.isEmpty {
            Section(title) {
                ForEach(items) { connector in
                    HStack(spacing: MaeveSpace.m) {
                        Button { selected = connector } label: {
                            ConnectorRowLabel(connector: connector).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        if connector.status == .needsAuth {
                            Button("Connect") { connect(connector) }.buttonStyle(.capsule(.secondary))
                        }
                        Toggle("Enabled", isOn: Binding(get: { connector.enabled }, set: { on in
                            SettingsUI.attempt($alert) { try await model.setConnectorEnabled(connector.name, on) }
                        }))
                        .labelsHidden()
                    }
                }
            }
        }
    }

    /// Opens the sign-in page for a connector that needs it (the same call as the detail's Reconnect).
    private func connect(_ connector: Connector) {
        SettingsUI.attempt($alert) {
            let result = try await model.reconnectConnector(connector.name)
            if let text = result.authUrl ?? connector.authUrl, let url = URL(string: text) { openURL(url) }
        }
    }
}

extension Connector {
    /// `claude.ai Canva` → Canva, `plugin:vercel:vercel` → Vercel, `google-maps` → Google maps.
    var displayName: String {
        var text = name
        if text.hasPrefix("claude.ai ") { text = String(text.dropFirst(10)) }
        if let last = text.split(separator: ":").last, text.contains(":") { text = String(last) }
        text = text.replacingOccurrences(of: "-", with: " ").replacingOccurrences(of: "_", with: " ")
        return text.prefix(1).uppercased() + text.dropFirst()
    }

    /// A symbol for the ones we know; `nil` → the name's first letter.
    var symbol: String? {
        let key = displayName.lowercased()
        let known: [(String, String)] = [("browser", "globe"), ("whatsapp", "message.fill"), ("maeve", "sparkles"), ("apple", "apple.logo"),
                                         ("computer", "desktopcomputer"), ("mail", "envelope.fill"), ("calendar", "calendar"), ("drive", "folder.fill"),
                                         ("docs", "doc.text.fill"), ("canva", "paintbrush.fill"), ("filesystem", "folder.fill"), ("maps", "map.fill"),
                                         ("github", "chevron.left.forwardslash.chevron.right"), ("slack", "number"), ("notion", "note.text"), ("stripe", "creditcard.fill")]
        return known.first { key.contains($0.0) }?.1
    }
}

struct ConnectorRowLabel: View {
    let connector: Connector

    private var dot: Color {
        switch connector.status {
        case .connected: MaeveColor.success
        case .pending, .needsAuth: MaeveColor.warning
        case .failed: MaeveColor.danger
        case .disabled, .unknown: MaeveColor.textTertiary
        }
    }

    private var line: String {
        if let error = connector.lastError, !error.isEmpty, connector.status == .failed { return error }
        switch connector.status {
        case .needsAuth: return "Needs sign-in"
        case .pending: return "Starting…"
        case .failed: return "Couldn't connect"
        default: break
        }
        let tools = connector.toolCount ?? connector.tools.count
        let base = (connector.description?.isEmpty == false ? connector.description! : "\(tools) tool\(tools == 1 ? "" : "s")")
        return connector.appliesAtNextSession == true ? base + " · applies to new chats" : base
    }

    var body: some View {
        HStack(spacing: MaeveSpace.m) {
            Group {
                if let symbol = connector.symbol { Image(systemName: symbol).font(.system(size: 14)) } else { Text(connector.displayName.prefix(1)).font(.system(size: 14, weight: .semibold)) }
            }
            .foregroundStyle(MaeveColor.textPrimary)
            .frame(width: 34, height: 34)
            .background(MaeveColor.fillMuted, in: .rect(cornerRadius: 10, style: .continuous))
            .overlay(alignment: .bottomTrailing) {
                Circle().fill(dot).frame(width: 9, height: 9).overlay(Circle().stroke(MaeveColor.surfaceRaised, lineWidth: 2)).offset(x: 2, y: 2)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(connector.displayName).font(MaeveFont.body.weight(.medium)).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                Text(verbatim: line).font(MaeveFont.timestamp)
                    .foregroundStyle(connector.status == .failed ? MaeveColor.danger : MaeveColor.textSecondary).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }
}

struct ConnectorStatusChip: View {
    let status: ConnectorStatus

    var body: some View {
        switch status {
        case .connected: SettingsChip(text: "Connected", color: MaeveColor.success)
        case .pending: SettingsChip(text: "Starting…", color: MaeveColor.warning)
        case .needsAuth: SettingsChip(text: "Needs sign-in", color: MaeveColor.warning)
        case .failed: SettingsChip(text: "Failed", color: MaeveColor.danger)
        case .disabled: SettingsChip(text: "Disabled")
        case .unknown: SettingsChip(text: status.rawValue)
        }
    }
}

struct ToolClassChip: View {
    let toolClass: ToolClass

    var body: some View {
        switch toolClass {
        case .read, .ui: SettingsChip(text: toolClass.rawValue, color: MaeveColor.success)
        case .money, .send, .delete: SettingsChip(text: toolClass.rawValue, color: MaeveColor.danger)
        case .ask: SettingsChip(text: "asks", color: MaeveColor.warning)
        default: SettingsChip(text: toolClass.rawValue.replacingOccurrences(of: "_", with: " "), color: MaeveColor.warning)
        }
    }
}

/// Live view of one connector (looked up by name so toggles and status updates show immediately).
struct ConnectorDetailSheet: View {
    let name: String
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var editing = false
    @State private var confirmRemove = false
    @State private var testResult: String?
    @State private var busy = false
    @State private var alert: String?

    private var connector: Connector? { model.connectors.first { $0.name == name } }

    var body: some View {
        NavigationStack {
            Group {
                if let connector { form(connector) } else { ContentUnavailableView("Connector removed", systemImage: "puzzlepiece.extension") }
            }
            .navigationTitle(connector?.displayName ?? name)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .frame(minWidth: 520, minHeight: 520)
        .maeveSheet(isPresented: $editing, outsideClickCloses: false) { if let connector { ConnectorFormSheet(editing: connector) } }
        .confirmationDialog("Remove \(name)?", isPresented: $confirmRemove, titleVisibility: .visible) {
            Button("Remove", role: .destructive) {
                SettingsUI.attempt($alert) {
                    try await model.deleteConnector(name)
                    dismiss()
                }
            }
        } message: {
            Text("Removes the connector and its stored keys")
        }
        .settingsErrorAlert($alert)
    }

    private func form(_ connector: Connector) -> some View {
        Form {
            Section {
                LabeledContent("Status") { ConnectorStatusChip(status: connector.status) }
                if let description = connector.description, !description.isEmpty { LabeledContent("About", value: description) }
                LabeledContent("Source", value: sourceText(connector))
                if let error = connector.lastError, !error.isEmpty { Text(error).foregroundStyle(MaeveColor.danger) }
                if connector.status == .needsAuth {
                    Button("Reconnect") { reconnect(connector) }.disabled(busy)
                }
                if connector.appliesAtNextSession == true {
                    Label("Changes apply to new chats", systemImage: "clock").foregroundStyle(MaeveColor.textSecondary)
                }
            }
            Section {
                Toggle("Enabled", isOn: Binding(get: { connector.enabled }, set: { on in
                    SettingsUI.attempt($alert) { try await model.setConnectorEnabled(name, on) }
                }))
                if let settings = model.settings {
                    MaeveDropdown("Mode", selection: Binding(get: { settings.connectorModes[name] ?? .default }, set: { mode in
                        var modes = settings.connectorModes
                        if mode == .default { modes.removeValue(forKey: name) } else { modes[name] = mode }
                        SettingsUI.attempt($alert) { try await model.updateSettings(SettingsPatch(connectorModes: modes)) }
                    }), options: [MaeveOption(value: ConnectorMode.default, label: "Default"), MaeveOption(value: .readOnly, label: "Read-only"), MaeveOption(value: .alwaysAsk, label: "Always ask")])
                }
            } header: {
                Text("Access")
            } footer: {
                Text("Disabling applies live to every running chat. Read-only denies every tool that isn't a read; Always ask asks before every action. Modes never widen permissions.")
            }
            Section("Tools (\(connector.tools.count))") {
                if connector.tools.isEmpty { Text("No tools reported yet.").foregroundStyle(MaeveColor.textSecondary) }
                ForEach(connector.tools, id: \.name) { tool in
                    HStack {
                        Text(tool.name).font(.system(.body, design: .monospaced)).lineLimit(1)
                        Spacer()
                        ToolClassChip(toolClass: tool.toolClass)
                    }
                }
            }
            if let starter = connector.starterPrompt, !starter.isEmpty {
                Section {
                    Button("Try a prompt") {
                        SettingsUI.attempt($alert) {
                            try await model.sendMessage(starter, threadId: "main", intent: Intent(type: .starter))
                            model.select(thread: "main")
                            dismiss()
                        }
                    }
                } footer: {
                    Text("“\(starter)”")
                }
            }
            if connector.ownerAdded || connector.builtByMaeve {
                Section {
                    if let command = connector.command { LabeledContent("Command", value: ([command] + (connector.args ?? [])).joined(separator: " ")) }
                    if let url = connector.url { LabeledContent("URL", value: url) }
                    if let keys = connector.secretNames, !keys.isEmpty { LabeledContent("Stored keys", value: keys.joined(separator: ", ")) }
                    if let headers = connector.headerKeys, !headers.isEmpty { LabeledContent("Headers", value: headers.joined(separator: ", ")) }
                    if let env = connector.envKeys, !env.isEmpty { LabeledContent("Environment", value: env.joined(separator: ", ")) }
                    if let testResult { Text(testResult).font(MaeveFont.secondary) }
                    Button("Test connection") { test() }.disabled(busy)
                    Button("Edit…") { editing = true }
                    Button("Remove…", role: .destructive) { confirmRemove = true }
                } header: {
                    Text("Configuration")
                } footer: {
                    Text("Header and environment values are never shown; keys live in the Keychain.")
                }
            }
        }
        .formStyle(.maeve)
    }

    private func sourceText(_ connector: Connector) -> String {
        switch connector.source {
        case .claudeai: "claude.ai connector (via your Claude account)"
        case .sdk: "Built into Maeve Core"
        case .http, .sse, .stdio: connector.ownerAdded || connector.builtByMaeve ? "\(connector.source.rawValue.uppercased()) MCP server" : "Built into Maeve Core (\(connector.source.rawValue))"
        case .unknown: "—"
        }
    }

    private func reconnect(_ connector: Connector) {
        busy = true
        SettingsUI.attempt($alert) {
            defer { busy = false }
            let result = try await model.reconnectConnector(name)
            if let text = result.authUrl ?? connector.authUrl, let url = URL(string: text) { openURL(url) }
        }
    }

    private func test() {
        busy = true
        testResult = nil
        SettingsUI.attempt($alert) {
            defer { busy = false }
            let result = try await model.testConnector(name)
            testResult = result.ok ? "OK — \(result.tools?.count ?? 0) tools: \((result.tools ?? []).prefix(8).joined(separator: ", "))" : "Failed: \(result.error ?? "unknown error")"
        }
    }
}

// MARK: - Add / Edit connector (SPEC §4.16b, PROTOCOL §3.12, §10.10)

/// `Resources/connector-presets.json`: `{ id, name, type, url|command, args, headers, secret_names, docs_url, env_template }`;
/// `headers` names a web connector's header after the secret that fills it (`Authorization` ← `GITHUB_PERSONAL_ACCESS_TOKEN`).
nonisolated struct ConnectorPreset: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let type: ConnectorType
    let url: String?
    let command: String?
    let args: [String]?
    let headers: [String: String]?
    let secretNames: [String]
    let docsUrl: String?
    let envTemplate: [String: String]?

    private enum CodingKeys: String, CodingKey {
        case id, name, type, url, command, args, headers, secretNames = "secret_names", docsUrl = "docs_url", envTemplate = "env_template"
    }

    static let all: [ConnectorPreset] = {
        guard let url = Bundle.main.url(forResource: "connector-presets", withExtension: "json"), let data = try? Data(contentsOf: url) else { return [] }
        return (try? JSONDecoder().decode([ConnectorPreset].self, from: data)) ?? []
    }()
}

/// One header or environment row; a Secret row stores its value in the Keychain under `secretName`.
struct ConnectorKVRow: Identifiable {
    let id = UUID()
    var key = ""
    var value = ""
    var isSecret = false
    var secretName = ""

    /// `Authorization` → `AUTHORIZATION`; must match `^[A-Z][A-Z0-9_]{1,40}$`.
    static func secretName(from key: String) -> String {
        var name = key.uppercased().map { $0.isLetter || $0.isNumber ? String($0) : "_" }.joined()
        if let first = name.first, !first.isLetter { name = "K_" + name }
        return String(name.prefix(41))
    }
}

struct ConnectorFormSheet: View {
    let editing: Connector?
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var choosingPreset: Bool
    @State private var preset: ConnectorPreset?
    @State private var name = ""
    @State private var type: ConnectorType = .stdio
    @State private var url = ""
    @State private var command = ""
    @State private var argsText = ""
    @State private var headers: [ConnectorKVRow] = []
    @State private var env: [ConnectorKVRow] = []
    @State private var testResult: String?
    @State private var busy = false
    @State private var alert: String?
    /// Quick add: one pasted line (a URL or a command) and an optional key.
    @State private var quick = ""
    @State private var quickKey = ""
    @FocusState private var quickFocused: Bool

    private static let namePattern = /^[a-z0-9-]{2,32}$/
    private static let secretPattern = /^[A-Z][A-Z0-9_]{1,40}$/

    init(editing: Connector?) {
        self.editing = editing
        _choosingPreset = State(initialValue: editing == nil)
    }

    var body: some View {
        NavigationStack {
            Group {
                if choosingPreset { quickAdd } else { form }
            }
            .navigationTitle(editing == nil ? "Add connector" : "Edit \(editing?.name ?? "")")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                if choosingPreset {
                    ToolbarItem(placement: .confirmationAction) { Button("Add") { quickSave() }.disabled(Self.parse(quick) == nil || busy) }
                } else {
                    ToolbarItem(placement: .confirmationAction) { Button("Save") { save() }.disabled(!valid || busy) }
                }
            }
        }
        .frame(minWidth: 560, minHeight: 540)
        .onAppear { if let editing { fill(from: editing) } }
        .settingsErrorAlert($alert)
    }

    /// The first page: paste a server's URL (or the command that starts it), press Return. Popular services are one click;
    /// "More options" opens the full form for headers, environment variables and several keys.
    private var quickAdd: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MaeveSpace.l) {
                VStack(alignment: .leading, spacing: MaeveSpace.s) {
                    Text("Server URL or command").font(MaeveFont.label).foregroundStyle(MaeveColor.textSecondary)
                    TextField("URL or command", text: $quick, prompt: Text("https://mcp.example.com/mcp   or   npx -y some-mcp-server"))
                        .settingsCodeField().textFieldStyle(.maeve).focused($quickFocused).onSubmit(quickSave)
                    if let parsed = Self.parse(quick) {
                        Text(parsed.type == .stdio ? "Runs on this Mac as “\(parsed.name)”." : "Connects as “\(parsed.name)”. If it needs you to sign in, a Connect button appears next to it.")
                            .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                    }
                }
                if Self.parse(quick)?.type != .stdio {
                    VStack(alignment: .leading, spacing: MaeveSpace.s) {
                        Text("API key (only if the service gave you one)").font(MaeveFont.label).foregroundStyle(MaeveColor.textSecondary)
                        SecureField("API key", text: $quickKey, prompt: Text("Optional")).textFieldStyle(.maeve).onSubmit(quickSave)
                        Text("Kept in your Mac's Keychain and sent as a Bearer token.").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                    }
                }
                VStack(alignment: .leading, spacing: MaeveSpace.s) {
                    Text("Popular").font(MaeveFont.label).foregroundStyle(MaeveColor.textSecondary)
                    FlowLayout {
                        ForEach(ConnectorPreset.all) { preset in Button(preset.name) { apply(preset) }.buttonStyle(.capsule(.secondary)) }
                    }
                }
                Button("More options…") { prefill(); choosingPreset = false }.buttonStyle(.capsule(.secondary))
            }
            .padding(MaeveSpace.xl)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background { MaeveBackdrop() }
        .onAppear { quickFocused = true }
    }

    /// One pasted line → what to create. A URL is an http server (sse when the path ends in /sse); anything else is a command.
    /// The name comes from the host (`mcp.linear.app` → linear) or the package (`@notionhq/notion-mcp-server` → notion).
    static func parse(_ line: String) -> (name: String, type: ConnectorType, url: String?, command: String?, args: [String])? {
        let text = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        func tidy(_ raw: String) -> String? {
            let noise: Set<String> = ["mcp", "server", "www", "api", "app", "com", "io", "ai", "dev", "net", "org", "latest", "modelcontextprotocol"]
            let words = raw.lowercased().split { !($0.isLetter || $0.isNumber) }.map(String.init).filter { !noise.contains($0) }
            let name = String(words.joined(separator: "-").prefix(32))
            return name.count >= 2 ? name : nil
        }
        if text.lowercased().hasPrefix("http://") || text.lowercased().hasPrefix("https://") {
            guard let url = URL(string: text), let host = url.host() else { return nil }
            return (tidy(host) ?? "connector", url.path().hasSuffix("/sse") ? .sse : .http, text, nil, [])
        }
        let parts = text.split(separator: " ").map(String.init)
        guard let command = parts.first else { return nil }
        let package = parts.dropFirst().last { !$0.hasPrefix("-") } ?? command
        let base = package.split(separator: "/").last.map(String.init) ?? package
        return (tidy(base) ?? tidy(package) ?? "connector", .stdio, nil, command, Array(parts.dropFirst()))
    }

    /// Carries the pasted line into the full form.
    private func prefill() {
        guard let parsed = Self.parse(quick) else { return }
        name = parsed.name; type = parsed.type; url = parsed.url ?? ""; command = parsed.command ?? ""; argsText = parsed.args.joined(separator: " ")
    }

    private func quickSave() {
        guard let parsed = Self.parse(quick), !busy else { return }
        busy = true
        let key = quickKey.trimmingCharacters(in: .whitespaces)
        let secret = String(ConnectorKVRow.secretName(from: parsed.name + "_AUTH").prefix(41))
        SettingsUI.attempt($alert) {
            defer { busy = false }
            let remote = parsed.type != .stdio
            _ = try await model.createConnector(CreateConnectorBody(
                name: parsed.name, type: parsed.type, url: parsed.url,
                headers: remote && !key.isEmpty ? ["Authorization": .secret(secret)] : nil,
                command: parsed.command, args: remote ? nil : parsed.args, env: nil,
                secrets: remote && !key.isEmpty ? [secret: key.lowercased().hasPrefix("bearer ") ? key : "Bearer \(key)"] : nil, presetId: nil))
            dismiss()
        }
    }

    private var form: some View {
        Form {
            Section {
                TextField("Name (a–z, 0–9, -)", text: $name).settingsCodeField().disabled(editing != nil)
                MaeveSegmented(selection: $type, options: [MaeveOption(value: ConnectorType.http, label: "http"), MaeveOption(value: .sse, label: "sse"), MaeveOption(value: .stdio, label: "stdio (command)")])
                    .disabled(editing != nil)
            } header: {
                Text("Connector")
            } footer: {
                if let preset { Text("Preset: \(preset.name)\(preset.docsUrl.map { " · \($0)" } ?? "")") }
            }
            if type == .stdio {
                Section {
                    TextField("Command (e.g. npx)", text: $command).settingsCodeField()
                    TextField("Arguments (space-separated)", text: $argsText).settingsCodeField().disabled(preset?.id == "filesystem")
                    if preset?.id == "filesystem" { Text("The Filesystem roots are fixed to ~/Maeve/artifacts and ~/Maeve/tools.").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary) }
                } header: {
                    Text("Command")
                }
                rows($env, title: "Environment", keyPrompt: "VARIABLE", addLabel: "Add variable")
            } else {
                Section("Endpoint") {
                    TextField("URL", text: $url).settingsCodeField()
                }
                rows($headers, title: "Headers", keyPrompt: "Header", addLabel: "Add header")
            }
            Section {
                if let testResult { Text(testResult).font(MaeveFont.secondary) }
                Button("Test connection") { test() }.disabled(busy || !Self.namePattern.wholeMatchExists(name))
            } footer: {
                Text(editing == nil
                     ? "Secret values are stored in your Mac's Keychain (ai.maeve.connector.<NAME>) and never shown again. Test connection works once the connector is saved. Changes apply to new chats."
                     : "Values are write-only: saving replaces the header/environment list, so re-enter literal values; leave a secret empty to keep the stored one. Changes apply to new chats.")
            }
        }
        .formStyle(.maeve)
    }

    @ViewBuilder
    private func rows(_ list: Binding<[ConnectorKVRow]>, title: String, keyPrompt: String, addLabel: String) -> some View {
        Section {
            ForEach(list) { $row in
                ConnectorKVRowEditor(row: $row, keyPrompt: keyPrompt) {
                    list.wrappedValue.removeAll { $0.id == row.id }
                }
            }
            Button(addLabel) { list.wrappedValue.append(ConnectorKVRow()) }
        } header: {
            Text(title)
        }
    }

    private var valid: Bool {
        guard Self.namePattern.wholeMatchExists(name) else { return false }
        let rows = type == .stdio ? env : headers
        guard rows.allSatisfy({ $0.key.isEmpty || !$0.isSecret || Self.secretPattern.wholeMatchExists($0.secretName) }) else { return false }
        return type == .stdio ? !command.trimmingCharacters(in: .whitespaces).isEmpty : URL(string: url)?.host() != nil
    }

    private func apply(_ preset: ConnectorPreset) {
        self.preset = preset
        name = preset.id
        type = preset.type
        url = preset.url ?? ""
        command = preset.command ?? ""
        argsText = (preset.args ?? []).map(Self.expandHome).joined(separator: " ")
        var rows = (preset.envTemplate ?? [:]).sorted { $0.key < $1.key }.map { ConnectorKVRow(key: $0.key, value: $0.value) }
        let named = preset.headers ?? [:]
        rows += named.sorted { $0.key < $1.key }.map { ConnectorKVRow(key: $0.key, isSecret: true, secretName: $0.value) }
        rows += preset.secretNames.filter { !named.values.contains($0) }.map { ConnectorKVRow(key: $0, isSecret: true, secretName: $0) }
        if preset.type == .stdio { env = rows; headers = [] } else { headers = rows; env = [] }
        choosingPreset = false
    }

    /// `~/Maeve/…` → the real workspace on the Mac (`MAEVE_HOME`; the server spawns children without a shell); iOS keeps the literal.
    private static func expandHome(_ arg: String) -> String {
        #if os(macOS)
        arg.hasPrefix("~/Maeve") ? Credentials.maeveHome.path + arg.dropFirst(7) : (arg.hasPrefix("~/") ? NSHomeDirectory() + arg.dropFirst(1) : arg)
        #else
        arg
        #endif
    }

    private func fill(from connector: Connector) {
        name = connector.name
        type = connector.type ?? .stdio
        url = connector.url ?? ""
        command = connector.command ?? ""
        argsText = (connector.args ?? []).joined(separator: " ")
        let secrets = Set(connector.secretNames ?? [])
        headers = (connector.headerKeys ?? []).map { key in ConnectorKVRow(key: key, isSecret: secrets.contains(key), secretName: secrets.contains(key) ? key : "") }
        env = (connector.envKeys ?? []).map { key in ConnectorKVRow(key: key, isSecret: secrets.contains(key), secretName: secrets.contains(key) ? key : "") }
        if let presetId = connector.presetId { preset = ConnectorPreset.all.first { $0.id == presetId } }
    }

    private func build(_ rows: [ConnectorKVRow]) -> (map: [String: ConnectorValue], secrets: [String: String]) {
        var map: [String: ConnectorValue] = [:]
        var secrets: [String: String] = [:]
        for row in rows where !row.key.trimmingCharacters(in: .whitespaces).isEmpty {
            let key = row.key.trimmingCharacters(in: .whitespaces)
            if row.isSecret {
                map[key] = .secret(row.secretName)
                if !row.value.isEmpty { secrets[row.secretName] = row.value }
            } else {
                map[key] = .literal(row.value)
            }
        }
        return (map, secrets)
    }

    private var args: [String] { argsText.split(separator: " ").map(String.init) }

    private func save() {
        busy = true
        let built = build(type == .stdio ? env : headers)
        SettingsUI.attempt($alert) {
            defer { busy = false }
            if editing == nil {
                _ = try await model.createConnector(CreateConnectorBody(
                    name: name, type: type, url: type == .stdio ? nil : url, headers: type == .stdio ? nil : built.map,
                    command: type == .stdio ? command : nil, args: type == .stdio ? args : nil, env: type == .stdio ? built.map : nil,
                    secrets: built.secrets.isEmpty ? nil : built.secrets, presetId: preset?.id))
            } else {
                _ = try await model.patchConnector(name, PatchConnectorBody(
                    url: type == .stdio ? nil : url, headers: type == .stdio ? nil : built.map,
                    command: type == .stdio ? command : nil, args: type == .stdio ? args : nil, env: type == .stdio ? built.map : nil,
                    secrets: built.secrets.isEmpty ? nil : built.secrets))
            }
            dismiss()
        }
    }

    private func test() {
        busy = true
        testResult = nil
        SettingsUI.attempt($alert) {
            defer { busy = false }
            do {
                let result = try await model.testConnector(name)
                testResult = result.ok ? "OK — \(result.tools?.count ?? 0) tools: \((result.tools ?? []).prefix(8).joined(separator: ", "))" : "Failed: \(result.error ?? "unknown error")"
            } catch let error as APIError where error.status == 404 {
                testResult = "Save the connector first, then test it."
            }
        }
    }
}

struct ConnectorKVRowEditor: View {
    @Binding var row: ConnectorKVRow
    let keyPrompt: String
    let remove: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                TextField(keyPrompt, text: $row.key).settingsCodeField()
                Toggle("Secret", isOn: $row.isSecret)
                    .toggleStyle(.switch)
                    .onChange(of: row.isSecret) { _, secret in
                        if secret, row.secretName.isEmpty { row.secretName = ConnectorKVRow.secretName(from: row.key) }
                    }
                Button(role: .destructive, action: remove) { Image(systemName: "minus.circle") }.buttonStyle(.borderless)
            }
            if row.isSecret {
                TextField("Keychain name (e.g. LINEAR_API_KEY)", text: $row.secretName).settingsCodeField()
                SettingsSecretField(title: "Value", value: $row.value)
            } else {
                TextField("Value", text: $row.value).settingsCodeField()
            }
        }
    }
}

private extension Regex where Output == Substring {
    func wholeMatchExists(_ text: String) -> Bool { (try? wholeMatch(in: text)) != nil }
}
