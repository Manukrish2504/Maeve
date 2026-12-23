#if os(macOS)
import AppKit
import ApplicationServices

/// The Mac side of awareness: which app is in front, its focused window's title (Accessibility; app-only without the grant), the
/// front tab's URL in Safari, Chrome, Arc, Brave and Edge (AppleScript), and whether the owner is idle. No screenshots, no OCR.
/// Posts `POST /api/awareness/events` when the context changes, when the owner goes idle or returns, and as a heartbeat every 60 s.
/// Sends nothing while `settings.awareness` is missing (older server), disabled or paused, and never reads an excluded app or Maeve.
@MainActor
final class AwarenessSensor {
    static let shared = AwarenessSensor()
    static let idleAfter: TimeInterval = 120
    static let heartbeat: TimeInterval = 60
    // ponytail: polls every 5 s (plus app activations), so a title or URL change lands up to 5 s late. AXObserver per app if that matters.
    static let tick: TimeInterval = 5
    /// Bundle id → scripts like Chrome (`active tab`, `mode`); Safari has its own dictionary.
    private static let browsers: [String: Bool] = [
        "com.apple.Safari": false, "com.google.Chrome": true, "company.thebrowser.Browser": true,
        "com.brave.Browser": true, "com.microsoft.edgemac": true,
    ]

    struct Context: Equatable {
        var app: String
        var bundleId: String
        var title: String?
        var url: String?
    }

    private weak var model: AppModel?
    private var timer: Timer?
    private var last: Context?
    /// The window title as read (before a private window blanks it) and the browser's last answer: the browser is asked again only when the title changes.
    private var lastRawTitle: String?
    private var lastURL: String?
    private var lastSentAt = Date.distantPast
    private var idle = false
    private var buffer: [AwarenessEvent] = []
    private var sending = false
    private var sampling = false

    /// Window titles need this grant (System Settings → Privacy & Security → Accessibility → Maeve).
    static var accessibilityTrusted: Bool { AXIsProcessTrusted() }
    /// Shows the system dialog that leads to the Accessibility list.
    static func requestAccessibility() {
        _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
    }
    /// The owner pressed Grant / Open System Settings: put Maeve in the Accessibility list (the system asks) and open that list.
    static func openAccessibilitySettings() {
        if !accessibilityTrusted { requestAccessibility() }
        ComputerControlSection.openPrivacy("Privacy_Accessibility")
    }

    func start(model: AppModel) {
        guard timer == nil else { return }
        self.model = model
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in await AwarenessSensor.shared.sample() }
        }
        let timer = Timer.scheduledTimer(withTimeInterval: Self.tick, repeats: true) { _ in
            Task { @MainActor in await AwarenessSensor.shared.sample() }
        }
        timer.tolerance = 1
        self.timer = timer
    }

    /// `settings.awareness` while it is on and not paused; `nil` otherwise (and from a server without awareness).
    private var active: AwarenessSettings? {
        guard let settings = model?.settings?.awareness, settings.enabled, !settings.isPaused else { return nil }
        return settings
    }

    /// One reading. The window title (Accessibility) and the URL (osascript) are read off the main thread, so a hung app or a
    /// pending Automation prompt never blocks Maeve; a sample that arrives while one is running is dropped (the next tick has it).
    private func sample() async {
        guard !sampling else { return }
        sampling = true
        defer { sampling = false }
        guard let settings = active else {
            buffer.removeAll(); last = nil; idle = false
            return
        }
        // Accessibility is never asked for from here: Settings → Awareness offers a Grant button (no unasked dialog).
        let now = Date.now
        // `~0` = any input event type (kCGAnyInputEventType)
        if CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!) >= Self.idleAfter {
            if !idle, let last { emit(last, idle: true, at: now) }
            idle = true
            flush()
            return
        }
        guard let app = NSWorkspace.shared.frontmostApplication, let bundleId = app.bundleIdentifier,
              bundleId != Bundle.main.bundleIdentifier, !settings.excludeApps.contains(bundleId) else {
            last = nil; idle = false   // excluded: read nothing, send nothing; the server closes the span at the last event
            flush()
            return
        }
        let rawTitle = await Self.windowTitle(pid: app.processIdentifier)
        var context = Context(app: app.localizedName ?? bundleId, bundleId: bundleId, title: rawTitle, url: nil)
        if let chromium = Self.browsers[bundleId], Credentials.setting("MAEVE_NO_PROMPTS") == nil {
            // Ask the browser only when something may have changed: no title to compare, a new title, or the heartbeat.
            // ponytail: without the Accessibility grant there is no title, so a browser in front costs one osascript per tick.
            if rawTitle == nil || rawTitle != lastRawTitle || bundleId != last?.bundleId || now.timeIntervalSince(lastSentAt) >= Self.heartbeat {
                lastURL = await Self.browserURL(bundleId, chromium: chromium)
            }
            if lastURL == Self.privateWindow { context.title = nil } else { context.url = lastURL }
        }
        guard active != nil else {   // turned off or paused while reading
            buffer.removeAll(); last = nil; idle = false
            return
        }
        lastRawTitle = rawTitle
        if context != last || idle || now.timeIntervalSince(lastSentAt) >= Self.heartbeat { emit(context, idle: false, at: now) }
        idle = false
        last = context
        flush()
    }

    private func emit(_ context: Context, idle: Bool, at: Date) {
        if buffer.count >= Self.maxBatch { buffer.removeFirst() }   // server away for a long time: keep the newest
        buffer.append(AwarenessEvent(at: at, app: context.app, bundleId: context.bundleId, title: context.title, url: context.url, idle: idle))
        lastSentAt = at
    }

    /// The server takes at most this many events in one POST (contracts.ts `AwarenessEventsBody`); the buffer never holds more.
    private static let maxBatch = 500

    private func flush() {
        guard !sending, let through = buffer.last?.at, let model, model.connectionState == .connected else { return }
        let batch = buffer
        let api = model.api
        sending = true
        Task {
            defer { sending = false }
            do {
                try await api.postAwarenessEvents(batch)
                buffer.removeAll { $0.at <= through }   // by time: the buffer may have dropped or gained events meanwhile
            } catch let error as APIError where (400..<500).contains(error.status ?? 0) {
                buffer.removeAll()   // 404 = a server without awareness; any 4xx = it will never take these
            } catch {}               // unreachable: keep them for the next tick
        }
    }

    /// Title of the front app's focused window; `nil` without the Accessibility grant or when the app has no window.
    /// Off the main thread: each call waits up to 0.25 s on an app that does not answer.
    @concurrent private nonisolated static func windowTitle(pid: pid_t) async -> String? {
        guard AXIsProcessTrusted() else { return nil }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.25)
        var window: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &window) == .success,
              let window, CFGetTypeID(window) == AXUIElementGetTypeID() else { return nil }
        var title: CFTypeRef?
        guard AXUIElementCopyAttributeValue(window as! AXUIElement, kAXTitleAttribute as CFString, &title) == .success,
              let text = title as? String, !text.isEmpty else { return nil }
        return String(text.prefix(300))
    }

    private static let privateWindow = "private"

    /// The front tab's http(s) URL, `privateWindow` for an incognito window, `nil` otherwise. The first call per browser shows the
    /// macOS Automation prompt. Safari's dictionary does not say whether a window is private, so Safari private windows are NOT skipped.
    /// Runs `osascript` as a child process (NSAppleScript is main-thread only and would freeze Maeve on a hung browser or while
    /// the prompt is up); it is killed after 4 s.
    private static func browserURL(_ bundleId: String, chromium: Bool) async -> String? {
        let body = chromium
            ? "if (count of windows) is 0 then return \"\"\ntry\nif mode of front window is \"incognito\" then return \"\(privateWindow)\"\nend try\nreturn URL of active tab of front window"
            : "if (count of documents) is 0 then return \"\"\nreturn URL of front document"
        let script = "with timeout of 2 seconds\ntell application id \"\(bundleId)\"\n\(body)\nend tell\nend timeout"
        let result = await OnboardingShell.run("/usr/bin/osascript", ["-e", script], timeout: .seconds(4))
        guard result.status == 0 else { return nil }
        let text = result.output.trimmingCharacters(in: .whitespacesAndNewlines)
        if text == privateWindow { return text }
        return text.hasPrefix("http") ? String(text.prefix(2000)) : nil
    }
}
#endif
