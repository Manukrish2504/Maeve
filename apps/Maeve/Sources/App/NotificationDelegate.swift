import UserNotifications
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// Local notifications on both platforms (SPEC §4.13, §12) plus APNs registration on iOS (the Push Notifications entitlement;
/// the token goes to `POST /api/devices/push-token`). The prompt appears on `requestAuthorization()`.
@MainActor
final class NotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationDelegate()
    /// A tapped notification: the card ref it carried and the thread it belongs to.
    var onOpen: ((CardRef, String?) -> Void)?
    /// iOS: APNs handed us a device token (hex).
    var onPushToken: ((String) -> Void)?
    /// Useful / Not useful pressed on an awareness nudge's notification: nudge id, useful.
    var onNudgeFeedback: ((String, Bool) async -> Void)?
    /// Category of awareness nudges; its two actions answer without opening Maeve.
    static let nudgeCategory = "nudge"
    private static let nudgeActions = ["nudge.useful": true, "nudge.not_useful": false]

    override init() {
        super.init()
        let actions = [UNNotificationAction(identifier: "nudge.useful", title: "Useful"), UNNotificationAction(identifier: "nudge.not_useful", title: "Not useful")]
        UNUserNotificationCenter.current().setNotificationCategories([UNNotificationCategory(identifier: Self.nudgeCategory, actions: actions, intentIdentifiers: [])])
    }

    func requestAuthorization() async -> Bool {
        let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        #if os(iOS)
        if granted { UIApplication.shared.registerForRemoteNotifications() }   // every launch: the token can change
        #endif
        return granted
    }

    static func authorizationStatus() async -> UNAuthorizationStatus {
        await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    /// System Settings → Notifications → Maeve (Mac) / Settings → Maeve → Notifications (iPhone).
    static var systemSettingsURL: URL {
        #if os(macOS)
        URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(Bundle.main.bundleIdentifier ?? "com.manushresth.maeve.mac")")!
        #else
        URL(string: UIApplication.openNotificationSettingsURLString)!
        #endif
    }

    #if os(iOS)
    /// `aps-environment` of the provisioning profile this build was signed with: development (Xcode / ad-hoc dev profiles) or
    /// production (TestFlight, App Store — those carry no embedded profile or a distribution one).
    static var apnsEnvironment: String {
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let text = try? String(contentsOf: url, encoding: .isoLatin1),
              let match = text.firstMatch(of: /aps-environment<\/key>\s*<string>(\w+)<\/string>/) else { return "production" }
        return String(match.1)
    }
    #endif

    static func post(_ notification: MaeveNotification) async {
        let content = UNMutableNotificationContent()
        content.title = notification.title
        content.body = notification.body ?? ""
        content.sound = notification.quiet == true ? nil : .default   // quiet hours → deliver silently (SPEC §7 rule 3)
        content.threadIdentifier = notification.threadId ?? "main"
        var info: [String: String] = ["thread_id": notification.threadId ?? "main"]
        if let ref = notification.ref {
            let pairs: [(String, String?)] = [("approval_id", ref.approvalId), ("input_id", ref.inputId), ("goal_id", ref.goalId), ("idea_id", ref.ideaId),
                                              ("artifact_id", ref.artifactId), ("message_id", ref.messageId), ("channel", ref.channel)]
            for (key, value) in pairs { if let value { info[key] = value } }
        }
        if let nudgeId = notification.nudgeId {
            info["nudge_id"] = nudgeId
            content.categoryIdentifier = nudgeCategory
        }
        content.userInfo = info
        // replies collapse per thread (a burst shows the latest), like the APNs collapse id
        let identifier = notification.source == .reply ? "reply-\(notification.threadId ?? "main")" : notification.id
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
    }

    /// Badge = pending approvals (SPEC §4.13).
    static func setBadge(_ count: Int) async {
        try? await UNUserNotificationCenter.current().setBadgeCount(count)
    }

    // Banners even while frontmost (Mac shows them always, ARCH L86).
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound, .list]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo   // local and APNs payloads carry the same flat keys
        func value(_ key: String) -> String? { info[key] as? String }
        if let useful = Self.nudgeActions[response.actionIdentifier] {
            if let id = value("nudge_id") { await onNudgeFeedback?(id, useful) }
            return
        }
        #if os(macOS)
        NSApp.activate()
        #endif
        onOpen?(CardRef(approvalId: value("approval_id"), inputId: value("input_id"), goalId: value("goal_id"), ideaId: value("idea_id"),
                        artifactId: value("artifact_id"), messageId: value("message_id"), channel: value("channel")), value("thread_id"))
    }
}

#if os(iOS)
/// UIKit hooks SwiftUI has no equivalent for: the APNs device token.
final class PushAppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationDelegate.shared.onPushToken?(deviceToken.map { String(format: "%02x", $0) }.joined())
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        NSLog("Maeve: APNs registration failed: %@", error.localizedDescription)
    }
}
#endif
