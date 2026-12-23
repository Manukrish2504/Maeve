#if os(macOS)
import AppKit
import SwiftUI

/// Content of the `MenuBarExtra` window-style panel.
struct MenuBarPanel: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                MascotAvatar(state: model.mascot).frame(width: 28, height: 28)
                Text(model.statusLine.isEmpty ? "Maeve is idle" : model.statusLine).lineLimit(2)
            }
            Divider()
            Button("Open Maeve") {
                NSApp.activate()
                openWindow(id: "main")
            }
            Button("Open Maeve's browser") {
                Task { try? await model.server.send(ClientMessage(type: "open_browser", thread: "main", text: "")) }
            }
            Divider()
            Button("Quit Maeve") { NSApp.terminate(nil) }
        }
        .padding(12)
        .frame(width: 260)
    }
}
#endif
