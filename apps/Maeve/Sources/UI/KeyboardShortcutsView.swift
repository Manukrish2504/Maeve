import SwiftUI

/// Help → Keyboard Shortcuts (SPEC §4.19).
struct KeyboardShortcutsView: View {
    @Environment(\.dismiss) private var dismiss

    private var shortcuts: [(String, String)] { [
        (controlShortcut, "Maeve Control over any app: tap to type, hold to talk (Mac)"), ("⌘N", "New side chat"), ("⌘K", "Search"), ("⌘.", "Stop Maeve"), ("⌘⏎", "Send message"),
        ("⌘1–8", "Chat · Goals · Ideas · Library · Activity · Settings · Meetings · Skills"), ("⌘F", "Search in this thread"),
        ("/", "Commands, in the message box"), ("⇧⇥", "Switch permission mode"),
        ("⇥  ⏎  esc", "When Maeve asks: switch choice · confirm · deny"), ("esc", "Close a pop-up"),
    ] }
    private var controlShortcut: String {
        #if os(macOS)
        MaeveControl.shared.shortcutLabel
        #else
        "Double ⌘"
        #endif
    }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.l) {
            HStack {
                Text("Keyboard Shortcuts").font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Done") { dismiss() }
                    .buttonStyle(.capsule())
                    .keyboardShortcut(.defaultAction)
            }
            VStack(spacing: 0) {
                ForEach(Array(shortcuts.enumerated()), id: \.element.0) { index, item in
                    HStack(spacing: MaeveSpace.m) {
                        Text(item.0)
                            .font(.system(.body, design: .monospaced).weight(.medium))
                            .foregroundStyle(MaeveColor.textPrimary)
                            .padding(.horizontal, MaeveSpace.s).padding(.vertical, 3)
                            .background(MaeveColor.fillMuted, in: .rect(cornerRadius: 6, style: .continuous))
                            .frame(minWidth: 72, alignment: .leading)
                        Text(item.1).font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary)
                        Spacer(minLength: 0)
                    }
                    .padding(.vertical, MaeveSpace.s)
                    .accessibilityElement(children: .combine)
                    if index < shortcuts.count - 1 { Rectangle().fill(MaeveColor.hairline).frame(height: 1) }
                }
            }
            .softCard(padding: MaeveSpace.l)
        }
        .padding(MaeveSpace.xl)
        .frame(minWidth: 420, minHeight: 320, alignment: .top)
        .background { MaeveBackdrop() }
    }
}
