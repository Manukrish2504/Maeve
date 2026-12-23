import SwiftUI
import UserNotifications
#if os(macOS)
import ServiceManagement
#endif

@main
struct MaeveApp: App {
    @State private var model = AppModel()
    @AppStorage("theme") private var theme = AppTheme.system.rawValue
    #if os(iOS)
    @UIApplicationDelegateAdaptor(PushAppDelegate.self) private var pushDelegate   // APNs device token (SPEC §4.13)
    #else
    @NSApplicationDelegateAdaptor(MacAppDelegate.self) private var macDelegate
    #endif

    init() {
        // Set before launch finishes so notification taps are delivered to us (APPLE §7.8).
        UNUserNotificationCenter.current().delegate = NotificationDelegate.shared
    }

    var body: some Scene {
        WindowGroup(id: "main") {
            RootView()
                .environment(model)
                .environment(\.openURL, .safeLinks)
                .preferredColorScheme(AppTheme(rawValue: theme)?.colorScheme)
        }
        .commands { AppCommands(model: model) }
        #if os(macOS)
        MenuBarExtra {
            MenuBarPanelView().environment(model).environment(\.openURL, .safeLinks)
        } label: {
            Image(systemName: model.pendingApprovals.isEmpty ? "sparkles" : "bell.badge")   // SPEC §4.19
        }
        .menuBarExtraStyle(.window)

        Settings {
            SettingsView().environment(model).environment(\.openURL, .safeLinks).glassPopupHost()
        }
        #endif
    }
}

/// SPEC §4.19 keyboard shortcuts: ⌘N side chat, ⌘K search, ⌘. Stop, ⌘1–6 tabs; Help → Keyboard Shortcuts.
struct AppCommands: Commands {
    let model: AppModel

    var body: some Commands {
        CommandGroup(after: .newItem) {
            Button("New Side Chat") { Task { try? await model.createThread() } }
                .keyboardShortcut("n")
            Button("Search") { model.isSearchPresented = true }
                .keyboardShortcut("k")
            Button("Stop") { Task { _ = try? await model.stop() } }
                .keyboardShortcut(".")
        }
        CommandMenu("Go") {
            ForEach(Array(AppTab.allCases.enumerated()), id: \.element) { index, tab in
                Button(tab.title) { model.select(tab: tab) }
                    .keyboardShortcut(KeyEquivalent(Character(String(index + 1))), modifiers: .command)
            }
        }
        CommandGroup(after: .help) {
            Button("Keyboard Shortcuts") { model.isShortcutsPresented = true }
                .keyboardShortcut("/", modifiers: .command)
        }
    }
}

#if os(macOS)
/// Maeve notices what the owner is doing, so quitting leaves that running: ⌘Q and the Dock's Quit close her windows and take her
/// out of the Dock and the app switcher (to the owner she has quit), while the menu bar icon and the sensor stay. Opening Maeve again
/// brings the Dock icon and a window back. "Quit Maeve" (menu bar panel) and logout, restart or shutdown stop her completely.
/// She opens at login unless the owner turns that off.
final class MacAppDelegate: NSObject, NSApplicationDelegate {
    @MainActor static var reallyQuit = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard !UserDefaults.standard.bool(forKey: "loginItem.defaulted") else { return }
        UserDefaults.standard.set(true, forKey: "loginItem.defaulted")   // once: after that Settings → General → Open at login decides
        try? SMAppService.mainApp.register()
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        // 'why?' (kAEQuitReason) is only on the quit event the system sends for logout, restart and shutdown
        let systemQuit = NSAppleEventManager.shared().currentAppleEvent?.attributeDescriptor(forKeyword: 0x7768_793F) != nil
        if Self.reallyQuit || systemQuit { return .terminateNow }
        for window in sender.windows where window.canBecomeMain { window.close() }
        sender.setActivationPolicy(.accessory)
        return .terminateCancel
    }

    /// Opened again (Dock, Spotlight, Finder) while running in the background: back to a normal app; SwiftUI opens the window.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        sender.setActivationPolicy(.regular)
        return true
    }
}
#endif

extension OpenURLAction {
    /// Links in chats, cards and pages open on the web or in Mail only (and System Settings, from Maeve's own button): never a
    /// Finder share, a local file or another app's scheme, whatever the link's text shows.
    static var safeLinks: OpenURLAction {
        OpenURLAction { url in
            ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") || url == NotificationDelegate.systemSettingsURL ? .systemAction : .discarded
        }
    }
}
