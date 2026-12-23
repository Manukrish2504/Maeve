import SwiftUI

/// The status panel (docs/design/REDESIGN.md → Status panel; SPEC §4.14, UI §3): the large avatar with the edit badge, the agent
/// name, the connection line, and pill tabs for Activity (usage, taint warnings, the timeline by day), Approvals (the Needs-you
/// deck), Upcoming (goal runs + follow-ups) and Identity (always-allow rules, CLAUDE.md + memory files, edit identity).
/// Mac: the 320 pt right column in RootView. iOS: a sheet. Both open and close through `model.isStatusPanelOpen`.
struct StatusPanel: View {
    enum Page: String, Hashable { case activity, approvals, upcoming, identity }

    /// Set when presented somewhere other than RootView (MascotActivitySheet); otherwise closing clears `isStatusPanelOpen`.
    var onClose: (() -> Void)? = nil
    @Environment(AppModel.self) private var model
    // dev shortcut MAEVE_PANEL_TAB=<page>: open that tab first (screenshots)
    @State private var page = Credentials.setting("MAEVE_PANEL_TAB").flatMap(Page.init) ?? .activity
    @State private var focus: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MaeveSpace.l) {
                header
                PillTabs(selection: $page, tabs: [
                    PillTab(value: .activity, title: "Activity", systemImage: "list.bullet"),
                    PillTab(value: .approvals, title: "Approvals", systemImage: "checkmark.shield",
                            badge: model.pendingApprovals.count + model.pendingInputs.count),
                    PillTab(value: .upcoming, title: "Upcoming", systemImage: "clock"),
                    PillTab(value: .identity, title: "Identity", systemImage: "touchid"),
                ])
                .frame(maxWidth: .infinity)
                content
                    .id(page)
                    .transition(.opacity)
            }
            .padding(.horizontal, MaeveSpace.l)
            .padding(.bottom, MaeveSpace.xl)
            .animation(Motion.gentle, value: page)
        }
        .scrollIndicators(.never)
        .background { MaeveBackdrop() }
        .overlay(alignment: .topTrailing) {
            Button("Close", systemImage: "xmark") { close() }
                .buttonStyle(.icon)
                .keyboardShortcut(.cancelAction)
                .padding(MaeveSpace.m)
                .accessibilityLabel("Close status panel")
        }
        .task { await model.loadApprovals(status: "all") }
    }

    private var header: some View {
        VStack(spacing: MaeveSpace.s) {
            AvatarBadge(size: MaeveLayout.panelAvatar) { go(CardRef(deeplink: "settings/identity")) }
            Text(model.agentName)
                .font(MaeveFont.title)
                .foregroundStyle(MaeveColor.textPrimary)
                .padding(.top, MaeveSpace.xs)
            HStack(spacing: 6) {
                Circle().fill(connection.color).frame(width: 8, height: 8)
                Text(connection.text).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
            }
            .accessibilityElement(children: .combine)
            if model.mascot == .thinking || model.mascot == .working {
                ReasoningText(line: model.activityLine)
            } else if model.mascot == .needsYou {
                Text("Needs you").font(MaeveFont.secondary).foregroundStyle(MaeveColor.warning)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 44)
    }

    private var connection: (text: String, color: Color) {
        switch model.connectionState {
        case .connected: ("Connected", MaeveColor.success)
        case .connecting: ("Reconnecting…", MaeveColor.warning)
        case .disconnected: ("Offline", MaeveColor.textTertiary)
        }
    }

    @ViewBuilder private var content: some View {
        switch page {
        case .activity:
            VStack(alignment: .leading, spacing: MaeveSpace.m) {
                UsageHeader()
                TaintBanners()
                TimelineSection(byDay: true)
            }
        case .approvals:
            VStack(alignment: .leading, spacing: MaeveSpace.m) {
                NeedsYouSection(todayOnly: true, focus: $focus)
            }
        case .upcoming:
            UpcomingSection(limit: 10)
        case .identity:
            identity
        }
    }

    // MARK: Identity

    private var identity: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.xl) {
            VStack(alignment: .leading, spacing: MaeveSpace.m) {
                ActivityHeader(title: "Edit identity")
                LazyVGrid(columns: [GridItem(.flexible(), spacing: MaeveSpace.s), GridItem(.flexible())], spacing: MaeveSpace.s) {
                    Button("Name") { go(CardRef(deeplink: "settings/identity")) }
                    Button("Voice") { go(CardRef(deeplink: "settings/voice")) }
                    Button("Style") { go(CardRef(deeplink: "settings/identity")) }
                    Button("Avatar") { go(CardRef(deeplink: "settings/identity")) }
                }
                .buttonStyle(.capsule(fullWidth: true))
            }
            VStack(alignment: .leading, spacing: MaeveSpace.m) {
                ActivityHeader(title: "Permissions")
                if model.rules.isEmpty { ActivityEmpty(text: "No always-allow rules yet.") }
                ForEach(model.rules.prefix(10)) { rule in
                    ActivityRow(icon: "lock.shield", title: rule.label, subtitle: "\(scopeText(rule.scope)) · used \(rule.useCount)×")
                }
                Button("Manage in Settings", systemImage: "lock.shield") { go(CardRef(deeplink: "settings/permissions")) }
                    .buttonStyle(.capsule())
                    .accessibilityLabel("Manage in Settings → Permissions")
            }
            VStack(alignment: .leading, spacing: MaeveSpace.m) {
                ActivityHeader(title: "Identity")
                Button { go(CardRef(deeplink: "settings/general")) } label: {
                    ActivityRow(icon: "cpu", title: "Model", subtitle: model.activeModelLabel ?? "—")
                }
                .buttonStyle(.pressable)
                .accessibilityLabel("Model \(model.activeModelLabel ?? "unknown"). Opens Settings → General")
                ForEach(identityFiles) { file in
                    Button { go(CardRef(path: file.path)) } label: {
                        ActivityRow(icon: "doc.text", title: file.name == "CLAUDE" ? "CLAUDE.md" : file.name,
                                    time: file.updatedAt?.formatted(.relative(presentation: .named)))
                    }
                    .buttonStyle(.pressable)
                }
                if model.memoryFiles.isEmpty { ActivityEmpty(text: "Memory files appear here once the workspace is set up.") }
            }
        }
    }

    /// CLAUDE.md first, then the five memory files (SPEC §4.14 Identity row; UI §3.5 identity / soul / memory files).
    private var identityFiles: [MemoryFile] {
        model.memoryFiles.sorted { ($0.name == "CLAUDE" ? 0 : 1, $0.name) < ($1.name == "CLAUDE" ? 0 : 1, $1.name) }
    }

    private func scopeText(_ scope: Scope) -> String {
        switch scope {
        case .always: "Always"
        case .hour: "For 1 hour"
        case .task: "For this task"
        case .once, .unknown: scope.rawValue
        }
    }

    /// Settings deep links: `deeplink` = `settings/permissions | settings/identity | settings/voice`; `path` = a memory file
    /// (PROTOCOL §8.3 status card `ref.path`: "memory/CLAUDE paths open the Memory editor"). Settings consumes `model.deepLink`.
    /// Sheets close so Settings is visible; the Mac side panel stays beside it.
    private func go(_ ref: CardRef) {
        model.deepLink = ref
        model.select(tab: .settings)
        #if os(iOS)
        close()
        #else
        onClose?()
        #endif
    }

    private func close() {
        if let onClose { onClose() } else { model.isStatusPanelOpen = false }
    }
}
