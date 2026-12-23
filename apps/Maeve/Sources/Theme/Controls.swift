import SwiftUI
#if os(macOS)
import AppKit
#endif

/// # Input controls (the modern set every screen shares)
///
/// - `MaeveSwitchToggleStyle` (Components.swift) draws `MaeveSwitch`, so every Toggle in a `.formStyle(.maeve)` form is this switch.
/// - `MaeveDropdown("Model", selection: $id, options: [MaeveOption(value: "a", label: "A")])`: a row with a soft capsule menu.
///   `MaeveDropdown(selection:options:)` (no title) is the bare capsule for toolbars.
/// - `MaeveSegmented(selection: $mode, options: […])`: the sliding-pill switcher (replaces `.pickerStyle(.segmented)`).
/// - `.textFieldStyle(.maeve)`: filled rounded field with an accent focus ring (the form style applies it).
/// - `.maeveSheet(isPresented:) { … }` / `.maeveSheet(item:) { … }`: a sheet that closes with Esc and, on the Mac, a click outside it.
/// - `HoverDeleteButton { delete() }`: trash icon that asks "Delete?" in place; the second click deletes.

// MARK: - Switch

/// 38×22 capsule switch: accent when on, muted track when off, white knob on the snappy spring. Keeps its colour in inactive windows.
struct MaeveSwitch: View {
    @Binding var isOn: Bool
    @State private var crossing = false
    @State private var dragX: CGFloat?
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Capsule()
            .fill(isOn ? MaeveColor.accent : MaeveColor.textTertiary.opacity(0.35))
            .frame(width: 38, height: 22)
            .overlay(alignment: .leading) {
                // The knob turns to clear glass and swells past the track while it crosses or is held, then settles with a bounce.
                Circle().fill(.white.opacity(crossing ? 0.3 : 1)).glassEffect(.clear, in: .circle)
                    .shadow(color: .black.opacity(0.18), radius: 1.5, y: 1).padding(2)
                    .scaleEffect(crossing ? 1.55 : 1)
                    .offset(x: dragX ?? (isOn ? 16 : 0))
            }
            .opacity(isEnabled ? 1 : 0.45)
            .contentShape(.capsule)
            .onTapGesture {
                withAnimation(Motion.spring(omega: 15, zeta: 0.7)) { isOn.toggle(); crossing = !reduceMotion }
                Task { try? await Task.sleep(for: .seconds(0.18)); withAnimation(Motion.bouncy) { crossing = false } }
            }
            // Hold the knob and drag it across; a flick decides by its direction, a slow drag by the side it is let go on.
            .gesture(DragGesture(minimumDistance: 3)
                .onChanged { value in
                    if !reduceMotion, !crossing { withAnimation(Motion.bouncy) { crossing = true } }
                    dragX = min(max((isOn ? 16 : 0) + value.translation.width, 0), 16)
                }
                .onEnded { value in
                    let on = abs(value.velocity.width) > 110 ? value.velocity.width > 0 : (dragX ?? 0) > 8
                    withAnimation(Motion.spring(omega: 15, zeta: 0.7)) { isOn = on; dragX = nil }
                    withAnimation(Motion.bouncy) { crossing = false }
                })
            .animation(Motion.spring(omega: 15, zeta: 0.7), value: isOn)
            .accessibilityRepresentation { Toggle("", isOn: $isOn).labelsHidden() }
    }
}

// MARK: - Dropdown and segmented

struct MaeveOption<T: Hashable>: Identifiable {
    var value: T
    var label: String
    var detail: String? = nil
    var id: T { value }
}

/// Menu-backed picker: the current label and a chevron on a soft rounded fill. With a `title` it is a form row (title leading).
struct MaeveDropdown<T: Hashable>: View {
    var title: String? = nil
    @Binding var selection: T
    var options: [MaeveOption<T>]

    init(_ title: String? = nil, selection: Binding<T>, options: [MaeveOption<T>]) {
        self.title = title
        _selection = selection
        self.options = options
    }

    var body: some View {
        if let title {
            HStack(spacing: MaeveSpace.m) {
                Text(title)
                Spacer(minLength: MaeveSpace.s)
                menu
            }
        } else {
            menu
        }
    }

    #if os(macOS)
    @Environment(\.glassPopupHost) private var popupHost
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var frame: CGRect = .zero
    #endif

    private var current: some View {
        HStack(spacing: 6) {
            Text(options.first { $0.value == selection }?.label ?? "—").lineLimit(1)
            Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .bold)).foregroundStyle(MaeveColor.textTertiary)
        }
    }

    @ViewBuilder private var menu: some View {
        #if os(macOS)
        if let popupHost {
            // The button itself unfolds into the list (GlassPopup), and is the list while it is out.
            let popup = GlassPopup.shared
            Button {
                let rows = options.enumerated().map { index, option in
                    GlassPopup.Row(id: index, label: option.label, detail: option.detail, selected: option.value == selection) { selection = option.value }
                }
                popup.open(rows, from: frame, in: popupHost, still: reduceMotion)
            } label: { current }
            .buttonStyle(DropdownButtonStyle())
            .fixedSize()
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("popup")) } action: { frame = $0 }
            .opacity(popup.shown && popup.anchor == frame ? 0 : 1)
            .accessibilityLabel(title ?? "Choose")
            .accessibilityValue(options.first { $0.value == selection }?.label ?? "")
        } else { systemMenu }
        #else
        systemMenu
        #endif
    }

    private var systemMenu: some View {
        Menu {
            ForEach(options) { option in
                Button { selection = option.value } label: {
                    if option.value == selection { Label(option.label, systemImage: "checkmark") } else { Text(option.label) }
                    if let detail = option.detail { Text(detail) }
                }
            }
        } label: { current }
        .menuIndicator(.hidden)
        #if os(macOS)
        .menuStyle(.button)
        #endif
        .buttonStyle(DropdownButtonStyle())
        .fixedSize()
        .accessibilityLabel(title ?? "Choose")
        .accessibilityValue(options.first { $0.value == selection }?.label ?? "")
    }
}

private struct DropdownButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { DropdownBody(configuration: configuration) }

    private struct DropdownBody: View {
        let configuration: ButtonStyleConfiguration
        @State private var hovering = false

        var body: some View {
            configuration.label
                .font(MaeveFont.secondary.weight(.medium))
                .foregroundStyle(MaeveColor.textPrimary)
                .padding(.horizontal, 10).frame(height: 30)
                .maeveGlass(.rect(cornerRadius: 9, style: .continuous), interactive: true)
                .contentShape(.rect)
                .scaleEffect(configuration.isPressed ? 1.06 : hovering ? 1.03 : 1)
                .onHover { hovering = $0 }
                .animation(Motion.bouncy, value: hovering)
                .animation(Motion.bouncy, value: configuration.isPressed)
        }
    }
}

/// Text-only switcher: a muted track and a raised pill that slides to the selection.
struct MaeveSegmented<T: Hashable>: View {
    @Binding var selection: T
    var options: [MaeveOption<T>]
    @Namespace private var namespace
    @State private var sliding = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        HStack(spacing: 2) {
            ForEach(options) { option in
                let selected = option.value == selection
                Button {
                    if !selected { slideLens($sliding, reduceMotion: reduceMotion) { selection = option.value } }
                } label: {
                    Text(option.label)
                        .font(selected ? MaeveFont.label : MaeveFont.secondary)
                        .foregroundStyle(selected ? MaeveColor.textPrimary : MaeveColor.textSecondary)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity).frame(height: 28)
                        .background {
                            if selected {
                                GlassLens(shape: RoundedRectangle(cornerRadius: 8, style: .continuous), sliding: sliding)
                                    .matchedGeometryEffect(id: "pill", in: namespace)
                            }
                        }
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(3)
        .maeveGlass(.rect(cornerRadius: 11, style: .continuous))
        .opacity(isEnabled ? 1 : 0.5)
    }
}

// MARK: - Text field

/// Filled rounded field; the border turns accent while it has focus.
struct MaeveFieldStyle: TextFieldStyle {
    // swiftlint:disable:next identifier_name
    func _body(configuration: TextField<Self._Label>) -> some View { MaeveFieldBody(field: configuration, boxed: boxed) }
    /// `false` inside a form row: no box, just the text on the row; a soft fill shows only under the pointer or while typing.
    var boxed = true

    private struct MaeveFieldBody<Field: View>: View {
        let field: Field
        let boxed: Bool
        @FocusState private var focused: Bool
        @State private var hovering = false

        var body: some View {
            field
                .textFieldStyle(.plain)
                .focused($focused)
                .padding(.horizontal, 10).padding(.vertical, 7)
                .multilineTextAlignment(boxed ? .leading : .trailing)
                .background {
                    if boxed { Color.clear.maeveGlass(.rect(cornerRadius: 9, style: .continuous)) }
                    else { RoundedRectangle(cornerRadius: 9, style: .continuous).fill(MaeveColor.fillMuted.opacity(focused ? 0.7 : hovering ? 0.4 : 0)) }
                }
                .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(MaeveColor.accent.opacity(focused ? 0.6 : 0), lineWidth: 1))
                .onHover { hovering = $0 }
                .animation(Motion.gentle, value: focused)
                .animation(Motion.gentle, value: hovering)
        }
    }
}

extension TextFieldStyle where Self == MaeveFieldStyle {
    static var maeve: MaeveFieldStyle { MaeveFieldStyle() }
}

// MARK: - Sheets that close the normal way

extension View {
    /// `.sheet` that also closes with Esc and (Mac) a click anywhere outside it. Pass `outsideClickCloses: false` for editors
    /// where a stray click must not throw typed text away.
    func maeveSheet<Content: View>(isPresented: Binding<Bool>, outsideClickCloses: Bool = true, onDismiss: (() -> Void)? = nil,
                                   @ViewBuilder content: @escaping () -> Content) -> some View {
        sheet(isPresented: isPresented, onDismiss: onDismiss) {
            content().modifier(SheetDismissal(outsideClickCloses: outsideClickCloses) { isPresented.wrappedValue = false })
        }
    }

    func maeveSheet<Item: Identifiable, Content: View>(item: Binding<Item?>, outsideClickCloses: Bool = true, onDismiss: (() -> Void)? = nil,
                                                       @ViewBuilder content: @escaping (Item) -> Content) -> some View {
        sheet(item: item, onDismiss: onDismiss) { value in
            content(value).modifier(SheetDismissal(outsideClickCloses: outsideClickCloses) { item.wrappedValue = nil })
        }
    }
}

private struct SheetDismissal: ViewModifier {
    let outsideClickCloses: Bool
    let close: () -> Void

    func body(content: Content) -> some View {
        #if os(macOS)
        content.background(SheetDismissMonitor(outsideClickCloses: outsideClickCloses, close: close)).glassPopupHost()
        #else
        content
        #endif
    }
}

#if os(macOS)
/// Watches this sheet's window: Esc while it is the key window, or a mouse-down in the window it is attached to, closes it.
/// (A sheet opened from this sheet becomes the key window, so only the top one reacts.)
private struct SheetDismissMonitor: NSViewRepresentable {
    let outsideClickCloses: Bool
    let close: () -> Void

    final class Probe: NSView {
        var outsideClickCloses = true
        var close: () -> Void = {}
        private var monitor: Any?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let monitor { NSEvent.removeMonitor(monitor); self.monitor = nil }
            guard window != nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .leftMouseDown]) { [weak self] event in
                guard let self, let sheet = self.window, sheet.attachedSheet == nil else { return event }
                if event.type == .keyDown {
                    guard event.keyCode == 53, event.window === sheet, !(sheet.firstResponder is NSTextView && (sheet.firstResponder as? NSTextView)?.hasMarkedText() == true) else { return event }
                    self.close()
                    return nil
                }
                if self.outsideClickCloses, let parent = sheet.sheetParent, event.window === parent { self.close(); return nil }
                return event
            }
        }
    }

    func makeNSView(context: Context) -> Probe { Probe() }
    func updateNSView(_ view: Probe, context: Context) {
        view.outsideClickCloses = outsideClickCloses
        view.close = close
    }
}
#endif

// MARK: - Hover delete

/// Trash icon for hover rows. First click arms it ("Delete?" in danger red), the second deletes; moving the pointer away disarms.
struct HoverDeleteButton: View {
    var label = "Delete"
    let action: () -> Void
    @State private var armed = false

    var body: some View {
        Button {
            if armed { action() } else { withAnimation(Motion.snappy) { armed = true } }
        } label: {
            // Icon only: the first click turns it into a red disc (armed), the second deletes.
            Image(systemName: armed ? "trash.fill" : "trash")
                .font(.system(size: 12))
                .foregroundStyle(armed ? Color.white : MaeveColor.textSecondary)
                .frame(width: 24, height: 24)
                .background(armed ? MaeveColor.danger : MaeveColor.fillMuted.opacity(0.001), in: .circle)
                .scaleEffect(armed ? 1.12 : 1)
                .contentShape(.circle)
        }
        .buttonStyle(.pressable)
        .onHover { if !$0 { withAnimation(Motion.gentle) { armed = false } } }
        .help(armed ? "Click again to delete" : label)
        .accessibilityLabel(armed ? "Confirm \(label.lowercased())" : label)
    }
}

extension View {
    /// Mac: a `HoverDeleteButton` on the trailing edge while the pointer is over the view (iOS keeps its context menu).
    @ViewBuilder
    func hoverDelete(alignment: Alignment = .trailing, enabled: Bool = true, action: @escaping () -> Void) -> some View {
        #if os(macOS)
        modifier(HoverDeleteModifier(alignment: alignment, enabled: enabled, action: action))
        #else
        self
        #endif
    }
}

#if os(macOS)
private struct HoverDeleteModifier: ViewModifier {
    let alignment: Alignment
    let enabled: Bool
    let action: () -> Void
    @State private var hovering = false

    func body(content: Content) -> some View {
        content
            .overlay(alignment: alignment) {
                if hovering, enabled {
                    HoverDeleteButton(action: action)
                        .padding(3)
                        .background(MaeveColor.surfaceRaised, in: .capsule)
                        .overlay(Capsule().strokeBorder(MaeveColor.hairline))
                        .softShadow(small: true)
                        .padding(MaeveSpace.s)
                        .transition(.opacity)
                }
            }
            .onHover { hovering = $0 }
            .animation(Motion.gentle, value: hovering)
    }
}
#endif
