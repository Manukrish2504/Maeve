import SwiftUI
import UniformTypeIdentifiers

/// SPEC §4.15 — the complete section list in table order.
enum SettingsSection: String, CaseIterable, Identifiable, Hashable {
    case general, connection, permissions, proactivity, awareness, notifications, voice, connectors, channels, memory, credentials, devices, identity, data, about

    var id: Self { self }

    var title: String {
        switch self {
        case .identity: "Identity & Avatar"
        default: rawValue.capitalized
        }
    }

    /// The sidebar's groups, in order. Every section appears exactly once.
    static let groups: [(title: String, sections: [SettingsSection])] = [
        ("Maeve", [.general, .identity, .voice, .memory]),
        ("Behaviour", [.permissions, .proactivity, .awareness, .notifications]),
        ("Connections", [.connectors, .channels, .credentials, .devices, .connection]),
        ("System", [.data, .about]),
    ]

    var icon: String {
        switch self {
        case .general: "gearshape"
        case .connection: "antenna.radiowaves.left.and.right"
        case .permissions: "checkmark.shield"
        case .proactivity: "sparkles"
        case .awareness: "eye"
        case .notifications: "bell"
        case .voice: "waveform"
        case .connectors: "puzzlepiece.extension"
        case .channels: "message"
        case .memory: "brain"
        case .credentials: "key"
        case .devices: "iphone"
        case .identity: "person.crop.circle"
        case .data: "externaldrive"
        case .about: "info.circle"
        }
    }
}

/// Cross-section links ("Read-aloud defaults" → Voice, "Connector modes" → Connectors) and deep links into one memory file.
@MainActor
@Observable
final class SettingsRouter {
    var go: SettingsSection?
    var memoryFile: String?
}

/// Settings root. Mac: sidebar + detail pane (also the content of the `Settings` scene, SPEC §4.19). iOS: list → push.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var router = SettingsRouter()
    // dev shortcut MAEVE_SECTION=<section>: open that section first (screenshots/tests)
    @State private var selection: SettingsSection? = Credentials.setting("MAEVE_SECTION").flatMap(SettingsSection.init) ?? .general
    @State private var pushed: SettingsSection? = Credentials.setting("MAEVE_SECTION").flatMap(SettingsSection.init)

    var body: some View {
        content
            .navigationTitle("Settings")
            .onChange(of: router.go) { _, section in
                guard let section else { return }
                #if os(macOS)
                selection = section
                #else
                pushed = section
                #endif
                router.go = nil
            }
            .onChange(of: model.deepLink, initial: true) { _, link in consume(link) }
    }

    @ViewBuilder
    private var content: some View {
        #if os(macOS)
        HStack(spacing: 0) {
            SettingsSidebar(selection: $selection)
            SettingsSectionView(section: selection ?? .general, router: router)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background { MaeveBackdrop() }
        }
        .frame(minWidth: 760, minHeight: 520)
        #else
        ScrollView {
          VStack(alignment: .leading, spacing: MaeveSpace.l) {
           ForEach(SettingsSection.groups, id: \.title) { group in
            Text(group.title).font(MaeveFont.label).foregroundStyle(MaeveColor.textSecondary).padding(.horizontal, MaeveSpace.xs).padding(.bottom, -MaeveSpace.s)
            VStack(spacing: 0) {
                ForEach(group.sections) { section in
                    if section != group.sections.first {
                        Rectangle().fill(MaeveColor.hairline).frame(height: 1).padding(.leading, 52)
                    }
                    NavigationLink(value: section) {
                        HStack(spacing: MaeveSpace.m) {
                            Image(systemName: section.icon)
                                .font(.system(size: 15))
                                .foregroundStyle(MaeveColor.textPrimary)
                                .frame(width: 28, height: 28)
                                .background(MaeveColor.fillMuted, in: .rect(cornerRadius: 8, style: .continuous))
                            Text(section.title).font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary)
                            Spacer()
                            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(MaeveColor.textTertiary)
                        }
                        .padding(.horizontal, MaeveSpace.m)
                        .padding(.vertical, 10)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.pressable)
                }
            }
            .softCard(padding: 0)
           }
          }
          .padding(MaeveSpace.l)
        }
        .background { MaeveBackdrop() }
        .navigationDestination(for: SettingsSection.self) { SettingsSectionView(section: $0, router: router) }
        .navigationDestination(item: $pushed) { SettingsSectionView(section: $0, router: router) }
        #endif
    }

    /// Settings-bound refs only: `channel` → Channels, `deeplink` "…/<section>" → that section, memory paths → the editor.
    private func consume(_ link: CardRef?) {
        guard let link else { return }
        if link.channel != nil {
            router.go = .channels
        } else if let deeplink = link.deeplink, let last = deeplink.split(separator: "/").last, let section = SettingsSection(rawValue: String(last)) {
            router.go = section
        } else if let path = link.path, let name = SettingsUI.memoryName(path) {
            router.memoryFile = name
            router.go = .memory
        } else {
            return
        }
        model.deepLink = nil
    }
}

#if os(macOS)
/// Mac settings sidebar in the rail look: `surfaceRail`, a filter field, and the sections in four short groups.
private struct SettingsSidebar: View {
    @Binding var selection: SettingsSection?
    @State private var hovered: SettingsSection?
    @State private var query = ""

    private var groups: [(title: String, sections: [SettingsSection])] {
        let text = query.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return SettingsSection.groups }
        return SettingsSection.groups.map { ($0.title, $0.sections.filter { $0.title.localizedCaseInsensitiveContains(text) }) }.filter { !$0.1.isEmpty }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 2) {
                Text("Settings")
                    .font(MaeveFont.title)
                    .foregroundStyle(MaeveColor.textPrimary)
                    .padding(.horizontal, MaeveSpace.m)
                    .padding(.bottom, MaeveSpace.m)
                    .accessibilityAddTraits(.isHeader)
                HStack(spacing: MaeveSpace.s) {
                    Image(systemName: "magnifyingglass").foregroundStyle(MaeveColor.textTertiary)
                    TextField("Search settings", text: $query).textFieldStyle(.plain)
                        .onSubmit { if let first = groups.first?.sections.first { selection = first } }
                }
                .font(MaeveFont.secondary)
                .padding(.horizontal, 10).frame(height: 30)
                .searchLens(.rect(cornerRadius: 9, style: .continuous))
                .padding(.horizontal, MaeveSpace.xs)
                ForEach(groups, id: \.title) { group in
                    Text(group.title)
                        .font(MaeveFont.timestamp.weight(.medium))
                        .foregroundStyle(MaeveColor.textTertiary)
                        .padding(.horizontal, MaeveSpace.m)
                        .padding(.top, MaeveSpace.l).padding(.bottom, MaeveSpace.xs)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(group.sections) { row($0) }
                }
            }
            .padding(.horizontal, MaeveSpace.s)
            .padding(.top, MaeveSpace.xl)
            .padding(.bottom, MaeveSpace.l)
        }
        .scrollIndicators(.never)
        .frame(width: 220)
        .background(MaeveColor.surfaceRail)
        .animation(Motion.gentle, value: hovered)
    }

    private func row(_ section: SettingsSection) -> some View {
        let selected = section == (selection ?? .general)
        return Button { selection = section } label: {
            HStack(spacing: 10) {
                Image(systemName: section.icon).font(.system(size: 13)).frame(width: 18)
                Text(section.title)
            }
            .font(.system(size: 14, weight: selected ? .semibold : .regular))
            .foregroundStyle(selected ? MaeveColor.textPrimary : MaeveColor.textSecondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, MaeveSpace.m)
            .frame(height: 30)
            .background(MaeveColor.fillMuted.opacity(selected ? 1 : hovered == section ? 0.6 : 0), in: .rect(cornerRadius: 9, style: .continuous))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 ? section : (hovered == section ? nil : hovered) }
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
#endif

struct SettingsSectionView: View {
    let section: SettingsSection
    let router: SettingsRouter

    var body: some View {
        Group {
            switch section {
            case .general: GeneralSection()
            case .connection: ConnectionSection()
            case .permissions: PermissionsSection()
            case .proactivity: ProactivitySection()
            case .awareness: AwarenessSection()
            case .notifications: NotificationsSection()
            case .voice: VoiceSection()
            case .connectors: ConnectorsSection()
            case .channels: ChannelsSection()
            case .memory: MemorySection()
            case .credentials: CredentialsSection()
            case .devices: DevicesSection()
            case .identity: IdentitySection()
            case .data: DataSection()
            case .about: AboutSection()
            }
        }
        .environment(router)
        #if os(macOS)
        .safeAreaInset(edge: .top, spacing: 0) {
            // Same column as `.formStyle(.maeve)` so the title lines up with the cards.
            ScreenHeader(title: section.title)
                .padding(.horizontal, MaeveSpace.xl)
                .padding(.top, MaeveSpace.xl)
                .frame(maxWidth: 680, alignment: .leading)
                .frame(maxWidth: .infinity)
                .background { MaeveBackdrop() }
        }
        #endif
        .navigationTitle(section.title)
    }
}

// MARK: - Shared helpers (prefixed to stay clear of other features' names)

enum SettingsUI {
    /// Runs an async action; a failure lands in the alert binding.
    static func attempt(_ alert: Binding<String?>, _ op: @escaping @MainActor () async throws -> Void) {
        Task {
            do { try await op() } catch { alert.wrappedValue = error.localizedDescription }
        }
    }

    /// `"08:00"` ↔ today at 08:00 in the current calendar (settings carry `HH:MM`, SPEC §11).
    static func date(hhmm: String) -> Date {
        let parts = hhmm.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2 else { return .now }
        return Calendar.current.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: .now) ?? .now
    }

    static func hhmm(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }

    /// `memory/preferences.md` → `preferences`, `CLAUDE.md` → `CLAUDE` (PROTOCOL §3.10 names); `nil` for anything else.
    static func memoryName(_ path: String) -> String? {
        let file = path.split(separator: "/").last.map(String.init) ?? path
        guard file.hasSuffix(".md") else { return nil }
        let name = String(file.dropLast(3))
        let known = ["CLAUDE", "profile", "preferences", "people", "routines", "projects"]
        return known.contains(name) ? name : nil
    }

    static func displayName(memory name: String) -> String { name == "CLAUDE" ? "CLAUDE.md" : "memory/\(name).md" }

    /// Usage line for Connection (SPEC §4.14/§4.15) from `GET /api/status.rate_limit`.
    static func usageText(_ limit: RateLimit?) -> String {
        guard let limit else { return "—" }
        let window = limit.type == "seven_day" ? "7-day window" : "5-hour window"
        let resets = limit.resetsAt.map { " · resets \($0.formatted(date: .omitted, time: .shortened))" } ?? ""
        if limit.status == .rejected { return "Limit reached — resets \(limit.resetsAt?.formatted(date: .omitted, time: .shortened) ?? "soon")" }
        guard let utilization = limit.utilization else { return "Within limits\(resets)" }
        return "\(Int((utilization * 100).rounded())) % of the \(window)\(resets)"
    }

    static func copyToClipboard(_ text: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #else
        UIPasteboard.general.string = text
        #endif
    }

    /// `data:image/png;base64,…` → Image (the WhatsApp QR, PROTOCOL §3.14).
    static func image(dataURL: String) -> Image? {
        guard let comma = dataURL.firstIndex(of: ","), let data = Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...])) else { return nil }
        #if os(macOS)
        return NSImage(data: data).map { Image(nsImage: $0) }
        #else
        return UIImage(data: data).map { Image(uiImage: $0) }
        #endif
    }

    static func shortDate(_ date: Date?) -> String { date?.formatted(date: .abbreviated, time: .shortened) ?? "—" }
}

extension View {
    func settingsErrorAlert(_ alert: Binding<String?>) -> some View {
        self.alert("Something went wrong", isPresented: Binding(get: { alert.wrappedValue != nil }, set: { if !$0 { alert.wrappedValue = nil } })) {
            Button("OK") {}
        } message: {
            Text(alert.wrappedValue ?? "")
        }
    }

    /// Plain-text field for identifiers, hosts, codes: no autocorrection, no capitalisation.
    @ViewBuilder
    func settingsCodeField() -> some View {
        #if os(iOS)
        self.textInputAutocapitalization(.never).autocorrectionDisabled()
        #else
        self.autocorrectionDisabled()
        #endif
    }
}

/// Small coloured status pill.
struct SettingsChip: View {
    let text: String
    var color: Color = MaeveColor.textSecondary

    var body: some View {
        Text(text)
            .font(MaeveFont.timestamp.weight(.semibold))
            .lineLimit(1)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(color.opacity(0.14), in: .capsule)
            .foregroundStyle(color)
    }
}

/// Write-only value entry with a visibility toggle.
struct SettingsSecretField: View {
    let title: String
    @Binding var value: String
    @State private var revealed = false

    var body: some View {
        HStack {
            if revealed { TextField(title, text: $value).settingsCodeField() } else { SecureField(title, text: $value) }
            Button { revealed.toggle() } label: { Image(systemName: revealed ? "eye.slash" : "eye") }
                .buttonStyle(.borderless)
                .accessibilityLabel(revealed ? "Hide" : "Show")
        }
    }
}

/// Placeholder for sections that need the server's settings object.
struct SettingsNotConnected: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Section {
            Label(model.hasCredentials ? "Waiting for Maeve Core…" : "Connect to Maeve Core to change these settings.", systemImage: "antenna.radiowaves.left.and.right.slash")
                .foregroundStyle(MaeveColor.textSecondary)
        }
    }
}

/// Zip bytes from `POST /api/data/export` / `GET /api/diagnostics` handed to `fileExporter`.
nonisolated struct SettingsZipDocument: FileDocument {
    static let readableContentTypes: [UTType] = [.zip]
    var data: Data

    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}
