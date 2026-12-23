#if os(macOS)
import AppKit
import SwiftUI

/// Content of the `MenuBarExtra` window-style panel (SPEC §4.19): mascot (28 pt), status line, pending approvals count,
/// Open Maeve, Open Maeve's browser, Quit. The status-item icon flips to `bell.badge` in MaeveApp while approvals wait.
struct MenuBarPanelView: View {
    @Environment(AppModel.self) private var model
    var width: CGFloat = 280
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            HStack(spacing: MaeveSpace.m) {
                MascotView(state: model.mascot, celebrate: model.celebrateCount)
                    .frame(width: 32, height: 32)
                    .background(MaeveColor.avatarBackdrop, in: .circle)
                VStack(alignment: .leading, spacing: 2) {
                    Text(statusLine).font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary).lineLimit(2)
                    if !model.pendingApprovals.isEmpty {
                        Text("^[\(model.pendingApprovals.count) approval](inflect: true) waiting for you")
                            .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.warning)
                    } else if let line = model.activityLine, model.connectionState == .connected {
                        Text(line).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                    }
                }
            }
            VStack(spacing: MaeveSpace.s) {
                Button("Open Maeve") {
                    if !model.pendingApprovals.isEmpty { model.select(tab: .activity) }
                    NSApp.setActivationPolicy(.regular)   // she may be running in the background after ⌘Q
                    NSApp.activate()   // bring the open window forward, else open one
                    if let window = NSApp.windows.first(where: { $0.identifier?.rawValue.hasPrefix("main") == true && ($0.isVisible || $0.isMiniaturized) }) {
                        window.makeKeyAndOrderFront(nil)
                    } else {
                        openWindow(id: "main")
                    }
                }
                .buttonStyle(.capsule(.primary, fullWidth: true))
                Button("Open Maeve's browser") { Task { try? await model.openBrowser() } }
                    .buttonStyle(.capsule(.secondary, fullWidth: true))
                    .disabled(model.connectionState != .connected)
            }
            Rectangle().fill(MaeveColor.hairline).frame(height: 1)
            Button("Quit Maeve") { MacAppDelegate.reallyQuit = true; NSApp.terminate(nil) }
                .buttonStyle(.pressable)
                .font(MaeveFont.secondary)
                .foregroundStyle(MaeveColor.textSecondary)
        }
        .padding(MaeveSpace.l)
        .frame(width: width, alignment: .leading)
        .background(MaeveColor.surfaceRaised)
    }

    private var statusLine: String {
        switch model.connectionState {
        case .connecting: return "Connecting to Maeve Core…"
        case .disconnected: return model.hasCredentials ? "Maeve Core is not running" : "Maeve is not set up yet"
        case .connected: break
        }
        switch model.mascot {
        case .idle: return "\(model.agentName) is idle"
        case .thinking: return "\(model.agentName) is thinking"
        case .working: return "\(model.agentName) is working"
        case .needsYou: return "\(model.agentName) needs you"
        case .celebrate: return "\(model.agentName) finished something"
        case .unknown: return model.agentName
        }
    }
}
#endif
