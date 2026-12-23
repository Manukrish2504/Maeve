import SwiftUI
import UserNotifications

@main
struct MaeveApp: App {
    @State private var model = AppModel()

    init() {
        // Set before the app finishes launching so taps on notifications are delivered to us.
        UNUserNotificationCenter.current().delegate = NotificationDelegate.shared
    }

    var body: some Scene {
        WindowGroup(id: "main") {
            RootView()
                .environment(model)
        }
        #if os(macOS)
        MenuBarExtra("Maeve", systemImage: "sparkles") {
            MenuBarPanel()
                .environment(model)
        }
        .menuBarExtraStyle(.window)   // a small SwiftUI panel instead of a plain menu

        Settings {
            SettingsView()
                .environment(model)
        }
        #endif
    }
}
