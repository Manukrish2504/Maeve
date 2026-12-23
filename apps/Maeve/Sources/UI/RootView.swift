import SwiftUI
#if os(macOS)
import AppKit
#endif

/// ARCH §Apps navigation: Chat · Goals · Ideas · Library · Activity · Settings · Meetings · Skills (⌘1–8). Icons follow docs/design/REDESIGN.md.
enum AppTab: String, CaseIterable, Identifiable, Hashable {
    case chat, goals, ideas, library, activity, settings, meetings, skills
    var id: Self { self }
    var title: String { rawValue.capitalized }
    var icon: String {
        switch self {
        case .chat: "bubble.left"
        case .goals: "checkmark.square"
        case .ideas: "lightbulb"
        case .library: "books.vertical"
        case .activity: "square.grid.2x2"
        case .settings: "gearshape"
        case .meetings: "video"
        case .skills: "sparkles"
        }
    }
}

/// Onboarding gate → shell. Mac: 64 pt icon rail · tab content · status panel (right, 320 pt). iPhone: one tab at a time with
/// a floating pill tab bar (Chat, Library, Ideas, Goals, Activity; Settings lives in the chat's ≡ list) and the status panel as a sheet.
struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    #if os(macOS)
    @Environment(\.openWindow) private var openWindow
    #endif

    var body: some View {
        #if DEBUG
        if Credentials.setting("MAEVE_GALLERY") == "1" { DesignGallery() } else { app }   // dev: design-system gallery
        #else
        app
        #endif
    }

    private var app: some View {
        Group {
            if model.hasCredentials && onboardingComplete { shell } else { OnboardingView() }
        }
        .glassPopupHost()
        .pageMotion()
        #if DEBUG
        .task {   // dev: `MAEVE_DEMO=1` plays a toast, then the lean, strike and sweep, so the motion can be captured without a click
            if Credentials.setting("MAEVE_DEMO") == "call" { try? await Task.sleep(for: .seconds(3)); model.isCallPresented = true }
            if Credentials.setting("MAEVE_DEMO") == "search" { try? await Task.sleep(for: .seconds(3)); model.isSearchPresented = true }
            guard Credentials.setting("MAEVE_DEMO") == "1" else { return }
            try? await Task.sleep(for: .seconds(5))
            Toasts.shared.show("Copied", .success)
            try? await Task.sleep(for: .seconds(4))
            let page = PageMotion.shared
            page.hold(at: CGPoint(x: page.size.width * 0.6, y: page.size.height * 0.5))
            try? await Task.sleep(for: .seconds(1.5))
            page.strike(colors: [.blue, .cyan, .mint, .white])
        }
        #endif
        .overlay(alignment: .topTrailing) { ToastStack() }
        .task {
            #if os(macOS)
            model.setForeground(NSApp.isActive)   // launched in the background (login item, `open -g`): not "looking at" anything
            #endif
            model.start()
        }
        .onChange(of: scenePhase) { _, phase in
            #if os(macOS)
            // the window turns .active as it appears even behind other apps (a login launch): that alone made Maeve count as
            // looking at the main chat, and every main notification was dropped until the owner clicked into Maeve and away
            model.setForeground(phase == .active && NSApp.isActive)
            #else
            model.setForeground(phase == .active)
            #endif
        }
        #if os(macOS)
        // a Mac window stays `.active` behind other apps: "foreground" = Maeve is the frontmost app, so a reply that lands while
        // the owner is elsewhere notifies (SPEC §4.13) instead of counting as viewed
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in model.setForeground(true) }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in model.setForeground(false) }
        #endif
        #if os(macOS)
        // Search is summoned over the page as a field of glass, not slid down as a sheet.
        .overlay(alignment: .top) {
            if model.isSearchPresented {
                ZStack(alignment: .top) {
                    Color.black.opacity(0.32).ignoresSafeArea().onTapGesture { model.isSearchPresented = false }
                    SearchView().environment(model).padding(.top, 110)
                }
                .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.15), value: model.isSearchPresented)
        #else
        .maeveSheet(isPresented: Bindable(model).isSearchPresented) { SearchView().environment(model) }
        #endif
        .maeveSheet(isPresented: Bindable(model).isShortcutsPresented) { KeyboardShortcutsView() }
        #if os(iOS)
        .fullScreenCover(isPresented: Bindable(model).isCallPresented) { CallView().environment(model) }
        #else
        .sheet(isPresented: Bindable(model).isCallPresented) { CallView().environment(model) }
        #endif
    }

    /// SPEC §13: the Mac runs onboarding until `settings.onboarding_done`; iOS keeps its own flag (pair → notifications → tour).
    #if os(macOS)
    private var onboardingComplete: Bool { model.settings?.onboardingDone != false }
    #else
    @AppStorage("onboarding.ios_done") private var iosOnboardingDone = false
    private var onboardingComplete: Bool { iosOnboardingDone || Credentials.setting("MAEVE_SERVER_URL") != nil }  // dev shortcut = already paired
    #endif

    private var shell: some View {
        navigation.overlay(alignment: .top) { ConnectionBanner() }
    }

    #if os(macOS)
    @State private var visited: Set<AppTab> = []

    private var navigation: some View {
        HStack(spacing: 0) {
            IconRail(selection: Binding(get: { Optional(model.selectedTab) }, set: { if let tab = $0 { model.select(tab: tab) } }),
                     items: railItems,
                     footer: [RailItem(value: .settings, title: AppTab.settings.title, systemImage: AppTab.settings.icon)])
                .ignoresSafeArea()
            Rectangle().fill(MaeveColor.hairline).frame(width: 1).ignoresSafeArea()
            // Tabs stay alive once opened: switching back is instant and keeps the scroll position, drafts and the Meetings page.
            ZStack {
                ForEach(AppTab.allCases) { tab in
                    if visited.contains(tab) || tab == model.selectedTab {
                        let active = tab == model.selectedTab
                        TabContent(tab: tab)
                            .opacity(active ? 1 : 0)
                            .allowsHitTesting(active)
                            .disabled(!active)   // a hidden tab keeps no focus and answers no shortcuts
                            .accessibilityHidden(!active)
                            .zIndex(active ? 1 : 0)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .animation(Motion.respecting(reduceMotion, .easeOut(duration: 0.12)), value: model.selectedTab)
            .onChange(of: model.selectedTab, initial: true) { _, tab in visited.insert(tab) }
            if model.isStatusPanelOpen {
                HStack(spacing: 0) {
                    Rectangle().fill(MaeveColor.hairline).frame(width: 1)
                    StatusPanel().frame(width: MaeveLayout.statusPanelWidth)
                }
                .ignoresSafeArea()
                .transition(reduceMotion ? .opacity : .move(edge: .trailing).combined(with: .opacity))
            }
        }
        .background { MaeveBackdrop() }
        .animation(reduceMotion ? Motion.gentle : Motion.snappy, value: model.isStatusPanelOpen)
        .toolbar(removing: .title)
        .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
    }

    /// Chat, Search (opens the ⌘K palette), Library, Ideas, Goals, Activity; Settings is the pinned footer.
    private var railItems: [RailItem<AppTab?>] {
        let item = { (tab: AppTab) in RailItem<AppTab?>(value: tab, title: tab.title, systemImage: tab.icon, badge: badge(tab)) }
        return [item(.chat),
                RailItem(value: nil, title: "Search", systemImage: "magnifyingglass") { model.isSearchPresented = true },
                item(.library), item(.ideas), item(.skills), item(.goals), item(.activity), item(.meetings)]
    }
    #else
    @State private var keyboardShown = false
    private static let pillTabs: [AppTab] = [.chat, .library, .ideas, .goals, .activity, .meetings]
    private static let barHeight: CGFloat = 40 + MaeveSpace.s

    /// A TabView keeps each tab's state; its system bar is hidden for the floating `PillTabs`. The tab controller reserves the
    /// bar's height at the bottom (`TabBarHost`) so composers and lists, pushed screens included, end above it; both go away
    /// while the keyboard is up.
    private var navigation: some View {
        TabView(selection: Binding(get: { model.selectedTab }, set: { model.select(tab: $0) })) {
            ForEach(AppTab.allCases) { tab in
                Tab(tab.title, systemImage: tab.icon, value: tab) {
                    TabContent(tab: tab, bottomInset: keyboardShown ? 0 : Self.barHeight)
                        .toolbarVisibility(.hidden, for: .tabBar)
                }
            }
        }
        .overlay(alignment: .bottom) {
            if !keyboardShown {
                PillTabs(selection: Binding(get: { model.selectedTab }, set: { model.select(tab: $0) }),
                         tabs: Self.pillTabs.map { PillTab(value: $0, title: $0.title, systemImage: $0.icon, badge: badge($0)) })
                    .softShadow()
                    .padding(.bottom, MaeveSpace.xs)
                    .transition(.opacity)
            }
        }
        .animation(Motion.gentle, value: keyboardShown)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardShown = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardShown = false }
        .sheet(isPresented: Bindable(model).isStatusPanelOpen) {
            StatusPanel()
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
                .presentationBackground(MaeveColor.surface)
        }
    }
    #endif

    /// Activity: pending approvals + inputs (UI §20.1); Goals: suppressed surfacings (SPEC §4.10).
    private func badge(_ tab: AppTab) -> Int {
        switch tab {
        case .activity: model.pendingApprovals.count + model.pendingInputs.count
        case .goals: model.goals.filter { $0.status == .active }.reduce(0) { $0 + $1.surfacedBlockedCount }
        default: 0
        }
    }
}

private struct TabContent: View {
    let tab: AppTab
    var bottomInset: CGFloat = 0

    var body: some View {
        NavigationStack {
            switch tab {
            case .chat: ChatView()
            case .goals: GoalsView()
            case .ideas: IdeasView()
            case .library: LibraryView()
            case .activity: ActivityView()
            case .settings: SettingsView()
            case .meetings: MeetingsView()
            case .skills: SkillsView()
            }
        }
        #if os(iOS)
        .background(TabBarHost(bottomInset: bottomInset))
        #endif
    }
}

#if os(iOS)
/// UIKit glue for the hidden system tab bar:
/// - iPhone folds the 5th+ tabs into "More", whose navigation bar would stack above the tab's own NavigationStack bar
///   (two back buttons, a blank band); hide that outer bar.
/// - `additionalSafeAreaInsets.bottom` on the tab controller makes room for the floating pill bar in every tab and every
///   pushed screen (a SwiftUI `safeAreaInset` outside the NavigationStack does not reach into it).
private struct TabBarHost: UIViewControllerRepresentable {
    var bottomInset: CGFloat

    final class Controller: UIViewController {
        var bottomInset: CGFloat = 0 { didSet { apply() } }
        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            if let nav = navigationController, nav === tabBarController?.moreNavigationController { nav.setNavigationBarHidden(true, animated: false) }
            apply()
        }
        private func apply() {
            guard let tabs = tabBarController, tabs.additionalSafeAreaInsets.bottom != bottomInset else { return }
            tabs.additionalSafeAreaInsets.bottom = bottomInset
        }
    }
    func makeUIViewController(context: Context) -> Controller { Controller() }
    func updateUIViewController(_ controller: Controller, context: Context) { controller.bottomInset = bottomInset }
}
#endif

/// SPEC §12: "Reconnecting to Maeve Core…" with Retry after 5 s disconnected; a revoked token says so instead.
private struct ConnectionBanner: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var visible = false

    var body: some View {
        Group {
            if visible {
                HStack(spacing: MaeveSpace.s) {
                    if model.tokenRevoked {
                        Image(systemName: "exclamationmark.triangle").foregroundStyle(MaeveColor.danger)
                        Text("This device was removed from Maeve. Pair it again in Settings → Devices.")
                    } else {
                        Circle().fill(MaeveColor.warning).frame(width: 8, height: 8)
                        Text("Reconnecting to Maeve Core…")
                        Button("Retry") { model.reconnect() }.buttonStyle(.capsule())
                    }
                }
                .font(MaeveFont.secondary)
                .foregroundStyle(MaeveColor.textPrimary)
                .padding(.leading, MaeveSpace.l).padding(.trailing, model.tokenRevoked ? MaeveSpace.l : MaeveSpace.xs)
                .padding(.vertical, MaeveSpace.xs)
                .frame(minHeight: 40)
                .background(MaeveColor.surfaceRaised, in: .capsule)
                .overlay(Capsule().strokeBorder(MaeveColor.hairline))
                .softShadow()
                .padding(.top, MaeveSpace.s)
                .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(reduceMotion ? Motion.gentle : Motion.snappy, value: visible)
        .task(id: model.connectionState) {
            visible = false
            guard model.connectionState != .connected else { return }
            try? await Task.sleep(for: .seconds(5))
            if !Task.isCancelled { visible = true }
        }
    }
}
