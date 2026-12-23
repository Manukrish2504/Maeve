import SwiftUI

/// The mascot tap sheet (SPEC §4.14, §3.3; UI §3 status panel): now the redesigned `StatusPanel` in a sheet, kept for callers
/// that present it directly. RootView shows the same panel on the Mac's right edge / as the iOS sheet via `isStatusPanelOpen`.
struct MascotActivitySheet: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        StatusPanel { dismiss() }
            #if os(macOS)
            .frame(minWidth: 380, minHeight: 620)
            #endif
    }
}
