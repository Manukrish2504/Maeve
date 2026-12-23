#if os(macOS)
import AppKit
import SwiftUI

/// Developer shortcut for screenshots (osascript clicks are unavailable to the test harness): `MAEVE_SHOW_PANEL=1` shows the
/// menu bar panel's content, `MAEVE_SEARCH=<query>` the ⌘K palette, `MAEVE_SHOW_SETTINGS=1` the Settings window, each in an ordinary window that capture tools can read
/// (the real `MenuBarExtra` panel needs a click; window captures of a window with an attached sheet fail).
enum DevSnapshot {
    @MainActor private static var windows: [NSWindow] = []

    @MainActor static func scheduleIfRequested(model: AppModel) {
        let panel = Credentials.setting("MAEVE_SHOW_PANEL") != nil
        let search = Credentials.setting("MAEVE_SEARCH") != nil
        let settings = Credentials.setting("MAEVE_SHOW_SETTINGS") != nil   // the Settings scene (MAEVE_SECTION picks the pane) in a capturable window
        guard panel || search || settings else { return }
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1))
            if panel { show(MenuBarPanelView().environment(model).frame(width: 320), title: "Maeve menu bar panel") }
            if search { show(SearchView().environment(model).frame(width: 640, height: 480), title: "Maeve search") }
            if settings { show(SettingsView().environment(model).frame(width: 760, height: 940), title: "Maeve settings") }
        }
    }

    @MainActor private static func show(_ view: some View, title: String) {
        let host = NSHostingView(rootView: view)
        let window = NSPanel(contentRect: NSRect(origin: .zero, size: host.fittingSize), styleMask: [.titled, .nonactivatingPanel], backing: .buffered, defer: false)
        window.title = title
        window.contentView = host
        window.orderFront(nil)
        windows.append(window)
    }
}
#endif
