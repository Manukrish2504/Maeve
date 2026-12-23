import UserNotifications
#if os(macOS)
import AppKit
#endif

/// Local notifications on both platforms. No entitlement needed; authorization prompt on first `requestAuthorization()`.
@MainActor
final class NotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationDelegate()
    var onOpen: ((_ threadId: String) -> Void)?

    func requestAuthorization() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    }

    static func post(title: String, body: String, threadId: String, id: String = UUID().uuidString) async {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        content.threadIdentifier = threadId
        content.userInfo = ["thread": threadId]
        let request = UNNotificationRequest(identifier: id, content: content, trigger: nil)   // nil trigger = deliver now
        try? await UNUserNotificationCenter.current().add(request)
    }

    static func setBadge(_ count: Int) async {
        try? await UNUserNotificationCenter.current().setBadgeCount(count)
    }

    // Show banners even while the app is frontmost (default would be silent).
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound, .list]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let threadId = response.notification.request.content.userInfo["thread"] as? String ?? "main"
        #if os(macOS)
        NSApp.activate()
        #endif
        onOpen?(threadId)
    }
}
