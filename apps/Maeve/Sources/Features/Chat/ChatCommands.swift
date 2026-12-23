import SwiftUI

/// One row of the composer's "/" menu. `run` does it now; `children` opens a second level ("/model " → the models);
/// `insert` leaves "/name " in the field so the owner can add words and send it (skills).
struct SlashCommand: Identifiable {
    let name: String
    let detail: String
    let icon: String
    var children: [SlashCommand] = []
    var insert = false
    /// Second-level rows ("/mode " → autopilot) show without the slash.
    var bare = false
    var run: @MainActor () -> Void = {}
    var id: String { name }
}

@MainActor
enum ChatCommands {
    static let cautionOrder: [Caution] = [.autopilot, .standard, .cautious, .relaxed]

    static func title(_ caution: Caution) -> String {
        switch caution {
        case .autopilot: "Autopilot"
        case .relaxed: "Relaxed"
        case .standard: "Ask first"
        case .cautious: "Ask for everything"
        case .unknown: "Ask first"
        }
    }

    static func icon(_ caution: Caution) -> String {
        switch caution {
        case .autopilot: "forward.fill"
        case .relaxed: "play.fill"
        case .cautious: "hand.raised.fill"
        default: "checkmark.shield"
        }
    }

    /// Shift-Tab in the composer: the next permission mode (Autopilot → Ask first → Ask for everything → Relaxed).
    static func cycleCaution(_ model: AppModel) {
        guard let current = model.settings?.caution else { return }
        let index = cautionOrder.firstIndex(of: current) ?? -1
        let next = cautionOrder[(index + 1) % cautionOrder.count]
        Task { do { try await model.updateSettings(SettingsPatch(caution: next)) } catch { model.report(error) } }
    }

    static func all(_ model: AppModel) -> [SlashCommand] {
        func go(_ tab: AppTab) -> @MainActor () -> Void { { model.select(tab: tab) } }
        func settings(_ section: String) -> @MainActor () -> Void {
            { model.deepLink = CardRef(deeplink: "maeve://settings/\(section)"); model.select(tab: .settings) }
        }
        func patch(_ body: SettingsPatch) -> @MainActor () -> Void {
            { Task { do { try await model.updateSettings(body) } catch { model.report(error) } } }
        }
        var commands: [SlashCommand] = [
            SlashCommand(name: "new", detail: "Start a new side chat", icon: "plus.bubble") { Task { do { try await model.createThread() } catch { model.report(error) } } },
            SlashCommand(name: "main", detail: "Back to the main chat", icon: "bubble.left") { model.select(thread: "main") },
            SlashCommand(name: "stop", detail: "Stop what \(model.agentName) is doing", icon: "stop.circle") { Task { _ = try? await model.stop() } },
            SlashCommand(name: "call", detail: "Talk to \(model.agentName) out loud", icon: "phone") { model.isCallPresented = true },
            SlashCommand(name: "search", detail: "Search every chat", icon: "magnifyingglass") { model.isSearchPresented = true },
            SlashCommand(name: "mode", detail: "How often \(model.agentName) asks before acting", icon: "checkmark.shield",
                         children: cautionOrder.map { caution in
                             SlashCommand(name: caution.rawValue, detail: title(caution), icon: icon(caution), run: patch(SettingsPatch(caution: caution)))
                         }),
            SlashCommand(name: "model", detail: "Switch the model", icon: "cpu",
                         children: model.models.map { option in
                             SlashCommand(name: option.label.lowercased().replacingOccurrences(of: " ", with: "-"), detail: option.description, icon: "cpu") {
                                 guard var full = model.settings else { return }
                                 full.model = option.isDefault ? nil : option.id
                                 Task { do { try await model.updateSettings(full) } catch { model.report(error) } }
                             }
                         }),
            SlashCommand(name: "effort", detail: "How hard \(model.agentName) thinks", icon: "gauge.with.dots.needle.50percent",
                         children: Effort.allCases.filter { $0 != .unknown }.map { effort in
                             SlashCommand(name: effort.rawValue, detail: "Effort \(effort.rawValue)", icon: "gauge.with.dots.needle.50percent", run: patch(SettingsPatch(effort: effort)))
                         }),
            SlashCommand(name: "connectors", detail: "Add or manage connectors", icon: "puzzlepiece.extension", run: settings("connectors")),
            SlashCommand(name: "permissions", detail: "Rules, sites and autopilot limits", icon: "lock.shield", run: settings("permissions")),
            SlashCommand(name: "memory", detail: "What \(model.agentName) remembers", icon: "brain", run: settings("memory")),
            SlashCommand(name: "settings", detail: "Open Settings", icon: "gearshape", run: go(.settings)),
            SlashCommand(name: "goals", detail: "Open Goals", icon: AppTab.goals.icon, run: go(.goals)),
            SlashCommand(name: "library", detail: "Open Library", icon: AppTab.library.icon, run: go(.library)),
            SlashCommand(name: "ideas", detail: "Open Ideas", icon: AppTab.ideas.icon, run: go(.ideas)),
            SlashCommand(name: "activity", detail: "Open Activity", icon: AppTab.activity.icon, run: go(.activity)),
            SlashCommand(name: "skills", detail: "Add, write or import skills", icon: AppTab.skills.icon, run: go(.skills)),
            SlashCommand(name: "meetings", detail: "Open Meetings", icon: AppTab.meetings.icon, run: go(.meetings)),
            SlashCommand(name: "shortcuts", detail: "Keyboard shortcuts", icon: "keyboard") { model.isShortcutsPresented = true },
        ]
        let taken = Set(commands.map(\.name))
        commands += model.skills.filter { !taken.contains($0.name) }.map {
            SlashCommand(name: $0.name, detail: $0.description ?? "Skill", icon: "sparkles", insert: true)
        }
        return commands
    }

    /// What the menu shows for the field's text; `nil` = no menu (not a command, or a command with its own words after it).
    static func matches(for text: String, in commands: [SlashCommand]) -> [SlashCommand]? {
        guard text.hasPrefix("/"), !text.contains("\n") else { return nil }
        let body = text.dropFirst()
        guard let space = body.firstIndex(of: " ") else {
            let query = body.lowercased()
            let hits = commands.filter { query.isEmpty || $0.name.lowercased().hasPrefix(query) }
                + commands.filter { !query.isEmpty && !$0.name.lowercased().hasPrefix(query) && $0.name.lowercased().contains(query) }
            return hits.isEmpty ? nil : hits
        }
        guard let parent = commands.first(where: { $0.name == body[..<space] }), !parent.children.isEmpty else { return nil }
        let query = body[body.index(after: space)...].lowercased()
        let hits = parent.children.filter { query.isEmpty || $0.name.lowercased().contains(query) || $0.detail.lowercased().contains(query) }
        return hits.isEmpty ? nil : hits.map { var row = $0; row.bare = true; return row }
    }
}

/// The floating list above the composer. The composer owns the keys (↑ ↓ move, Tab or Return picks, Esc closes).
struct SlashCommandMenu: View {
    let commands: [SlashCommand]
    let selected: Int
    let pick: (SlashCommand) -> Void

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 1) {
                    ForEach(Array(commands.enumerated()), id: \.element.id) { index, command in
                        Button { pick(command) } label: {
                            HStack(spacing: MaeveSpace.m) {
                                Image(systemName: command.icon).font(.system(size: 13)).foregroundStyle(MaeveColor.textSecondary).frame(width: 20)
                                Text(command.bare ? command.name : "/\(command.name)").font(MaeveFont.label).foregroundStyle(MaeveColor.textPrimary)
                                Text(command.detail).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                                Spacer(minLength: 0)
                                if !command.children.isEmpty { Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(MaeveColor.textTertiary) }
                                if index == selected { Text("⇥").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary) }
                            }
                            .padding(.horizontal, MaeveSpace.m).frame(height: 34)
                            .background(MaeveColor.fillMuted.opacity(index == selected ? 1 : 0), in: .rect(cornerRadius: 9, style: .continuous))
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .id(index)
                    }
                }
                .padding(6)
            }
            .frame(maxHeight: min(CGFloat(commands.count) * 35 + 12, 292))
            .scrollIndicators(.never)
            .onChange(of: selected) { _, index in proxy.scrollTo(index) }
        }
        .background(MaeveColor.surfaceRaised, in: .rect(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(MaeveColor.hairline))
        .softShadow()
        .accessibilityLabel("Commands")
    }
}

/// A decision made from the keyboard; the approval's own card carries it out (so an edited draft still goes along).
struct ApprovalKeyDecision: Equatable {
    let approvalId: String
    let kind: DecisionKind
    let scope: Scope?
}

extension Approval {
    /// The card's choices in keyboard order: Allow, each longer offer ("Always allow …"), Deny.
    var keyChoices: [(label: String, kind: DecisionKind, scope: Scope?)] {
        [("Allow", .allowOnce, nil)]
            + offer.filter { $0.scope != .once && $0.scope != .unknown }.map { ($0.label, .allowScope, $0.scope) }
            + [("Deny", .deny, nil)]
    }
}
