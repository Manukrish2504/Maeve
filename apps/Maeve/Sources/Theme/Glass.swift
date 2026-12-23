import SwiftUI

// Liquid-glass behaviours: toasts, the action button, the search lens and the sliding lens of tabs.
// Every one falls back to a plain fade or jump with Reduce Motion.

extension Motion {
    /// A spring given the way the reference kit gives them: angular speed and damping ratio.
    static func spring(omega: Double, zeta: Double) -> Animation { .interpolatingSpring(stiffness: omega * omega, damping: 2 * zeta * omega) }
    /// Press and swell (also the lens opening): quick, one small overshoot.
    static let bouncy = spring(omega: 16, zeta: 0.6)
    /// Toast and dialog entry: up from 80%, a little past its size, settled.
    static let toastEnter = spring(omega: 16, zeta: 0.6)
    /// A pulled button let go: swings back like gel.
    static let pullRelease = Animation.spring(response: 0.5, dampingFraction: 0.58)
    /// The droplet melting into its button, and splitting off again.
    static let dropletIn = spring(omega: 13, zeta: 0.7)
    static let dropletOut = spring(omega: 5, zeta: 0.72)
}

// MARK: - The page leaning in

/// The page itself answers what arrives on it. `gather` (a toast): the page is drawn in towards a point for a third of a second,
/// lets go with a swing, and one crest of light runs out from the point. `hold` / `strike` (an action that takes a while): the
/// page leans in while the work runs, is struck further in when it lands, and a band of colour opens from the control.
/// ponytail: the page is scaled towards the point and the crest is drawn as light over it; a true bend of the pixels would
/// need a shader, which SwiftUI cannot run over text fields, web views or system glass.
@MainActor @Observable final class PageMotion {
    static let shared = PageMotion()
    struct Wave: Identifiable { let id = UUID(); let at: CGPoint; let start = Date(); let colors: [Color]; let run: Double }

    private(set) var lean: CGFloat = 0
    private(set) var at: CGPoint = .zero
    private(set) var waves: [Wave] = []
    var size: CGSize = .zero

    private var still: Bool {
        #if os(macOS)
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        #else
        UIAccessibility.isReduceMotionEnabled
        #endif
    }

    func gather(at point: CGPoint) {
        guard !still else { return }
        at = point
        withAnimation(.easeIn(duration: 0.36)) { lean = 1 }
        Task { try? await Task.sleep(for: .seconds(0.36)); release(colors: [], run: 1.1) }
    }

    func hold(at point: CGPoint) {
        guard !still else { return }
        at = point
        withAnimation(.easeOut(duration: 1.5)) { lean = 0.7 }
    }

    func strike(colors: [Color]) {
        guard !still else { return }
        withAnimation(.easeIn(duration: 0.12)) { lean = 1.8 }
        Task { try? await Task.sleep(for: .seconds(0.12)); release(colors: colors, run: 1.7) }
    }

    func letGo() { withAnimation(Motion.pullRelease) { lean = 0 } }

    private func release(colors: [Color], run: Double) {
        withAnimation(.spring(response: 0.55, dampingFraction: 0.42)) { lean = 0 }   // the page swings back, a touch past flat
        let wave = Wave(at: at, colors: colors, run: run)
        waves.append(wave)
        Task { try? await Task.sleep(for: .seconds(run + 0.1)); waves.removeAll { $0.id == wave.id } }
    }
}

extension View {
    /// Put once on the root of a window: the page under it leans and ripples as `PageMotion` says, and glass popups open over it.
    func pageMotion() -> some View { modifier(PageMotionModifier()) }
}

private struct PageMotionModifier: ViewModifier {
    func body(content: Content) -> some View {
        let motion = PageMotion.shared
        let anchor = UnitPoint(x: motion.size.width > 0 ? motion.at.x / motion.size.width : 0.5,
                               y: motion.size.height > 0 ? motion.at.y / motion.size.height : 0.5)
        content
            .scaleEffect(1 - 0.016 * motion.lean, anchor: anchor)
            .background(MaeveColor.surface)
            .overlay {
                if !motion.waves.isEmpty {
                    TimelineView(.animation) { timeline in
                        Canvas { context, size in
                            for wave in motion.waves { draw(wave, at: timeline.date, in: &context, size: size) }
                        }
                    }
                    .allowsHitTesting(false)
                }
            }
            .coordinateSpace(.named("page"))
            .onGeometryChange(for: CGSize.self) { $0.size } action: { motion.size = $0 }
    }

    /// One crest: it runs out as 1 − (1 − k)^2.4 and fades as (1 − k)^1.2, a shadowed trough behind a line of light.
    /// With colours it is a wide band: deep at the back, pale at the front.
    private func draw(_ wave: PageMotion.Wave, at date: Date, in context: inout GraphicsContext, size: CGSize) {
        let k = min(max(date.timeIntervalSince(wave.start) / wave.run, 0), 1)
        let fade = pow(1 - k, 1.2)
        let reach = [CGPoint.zero, CGPoint(x: size.width, y: 0), CGPoint(x: 0, y: size.height), CGPoint(x: size.width, y: size.height)]
            .map { hypot($0.x - wave.at.x, $0.y - wave.at.y) }.max() ?? 0
        let radius = (0.08 + 0.92 * (1 - pow(1 - k, 2.4))) * (wave.colors.isEmpty ? min(reach, 520) : reach)
        func ring(_ r: CGFloat, _ color: Color, width: CGFloat, blur: CGFloat) {
            guard r > 0 else { return }
            var layer = context
            layer.addFilter(.blur(radius: blur))
            layer.stroke(Path(ellipseIn: CGRect(x: wave.at.x - r, y: wave.at.y - r, width: r * 2, height: r * 2)), with: .color(color), lineWidth: width)
        }
        if wave.colors.isEmpty {
            ring(radius - 30, .black.opacity(0.10 * fade), width: 34, blur: 14)
            ring(radius, .white.opacity(0.75 * fade), width: 10, blur: 5)
            ring(radius + 6, MaeveColor.accent.opacity(0.12 * fade), width: 3, blur: 2)
        } else {
            let band: CGFloat = 46
            for (index, color) in wave.colors.enumerated() {
                let back = CGFloat(wave.colors.count - 1 - index)
                ring(radius - back * band, color.opacity((index == wave.colors.count - 1 ? 0.9 : 0.55) * fade), width: band + 10, blur: 22)
            }
            ring(radius + band / 2, .white.opacity(0.9 * fade), width: 5, blur: 3)
        }
    }
}

// MARK: - Toasts

/// `Toasts.shared.show("Copied", .success)`. Newest on top of a pile; hover opens the pile into a list and pauses the timers;
/// swipe sideways or press the cross to dismiss. Each leaves after 5 s (2.5 s for a success).
@MainActor @Observable final class Toasts {
    static let shared = Toasts()
    enum Kind { case success, info, warning, error }
    struct Item: Identifiable, Equatable { let id = UUID(); let kind: Kind; let text: String }

    private(set) var items: [Item] = []   // newest first
    var paused = false

    func show(_ text: String, _ kind: Kind = .info) {
        guard !items.contains(where: { $0.text == text }) else { return }   // a repeating error shows once
        let item = Item(kind: kind, text: text)
        let page = PageMotion.shared
        page.gather(at: CGPoint(x: max(page.size.width - 186, 0), y: 87))   // where the toast will stand
        Task {
            try? await Task.sleep(for: .seconds(0.23))   // half way through the lean
            withAnimation(Motion.toastEnter) { items.insert(item, at: 0) }
        }
        AccessibilityNotification.Announcement(text).post()
        Task {
            try? await Task.sleep(for: .seconds(kind == .success ? 2.5 : 5))   // a plain confirmation leaves sooner
            while paused { try? await Task.sleep(for: .seconds(0.3)) }
            dismiss(item.id)
        }
    }

    func dismiss(_ id: UUID) {
        withAnimation(.easeOut(duration: 0.15)) { items.removeAll { $0.id == id } }
    }
}

struct ToastStack: View {
    @State private var expanded = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let toasts = Toasts.shared
        ZStack(alignment: .top) {
            ForEach(Array(toasts.items.enumerated()), id: \.element.id) { index, item in
                ToastView(item: item, showsClose: expanded)
                    .scaleEffect(expanded ? 1 : 1 - 0.05 * CGFloat(index), anchor: .top)
                    .opacity(index > 2 && !expanded ? 0 : 1)
                    .padding(.top, CGFloat(index) * (expanded ? 56 : 10))
                    .zIndex(Double(-index))
                    .transition(reduceMotion ? .opacity : .asymmetric(
                        insertion: .scale(scale: 0.8).combined(with: .opacity),
                        removal: .modifier(active: ToastExit(on: true), identity: ToastExit(on: false))))
            }
        }
        .frame(maxWidth: 340)
        .onHover { expanded = $0; toasts.paused = $0 }
        .animation(reduceMotion ? Motion.gentle : Motion.snappy, value: expanded)
        .padding(.horizontal, 16).padding(.top, 64)   // under the header row, so it never covers Call or Search
    }
}

private struct ToastExit: ViewModifier {
    let on: Bool
    func body(content: Content) -> some View {
        content.blur(radius: on ? 10 : 0).scaleEffect(on ? 1.03 : 1).opacity(on ? 0 : 1)
    }
}

private struct ToastView: View {
    let item: Toasts.Item
    let showsClose: Bool
    @State private var drag: CGFloat = 0

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: symbol).font(.system(size: 16, weight: .semibold)).foregroundStyle(tint)
            Text(item.text).font(MaeveFont.label).foregroundStyle(MaeveColor.textPrimary).lineLimit(2)
            Spacer(minLength: 0)
            if showsClose {
                Button("Dismiss", systemImage: "xmark") { Toasts.shared.dismiss(item.id) }
                    .labelStyle(.iconOnly).buttonStyle(.plain).font(.system(size: 11, weight: .bold))
                    .foregroundStyle(MaeveColor.textSecondary).transition(.opacity)
            }
        }
        .padding(.horizontal, 14)
        .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
        .maeveGlass(.rect(cornerRadius: 22, style: .continuous))
        .offset(x: drag)
        .opacity(1 - min(abs(drag) / 160, 0.7))
        .gesture(DragGesture(minimumDistance: 8)
            .onChanged { drag = $0.translation.width }
            .onEnded { value in
                if abs(value.translation.width) > 80 { Toasts.shared.dismiss(item.id) } else { withAnimation(Motion.bouncy) { drag = 0 } }
            })
    }

    private var symbol: String {
        switch item.kind {
        case .success: "checkmark.circle.fill"
        case .info: "info.circle.fill"
        case .warning: "exclamationmark.triangle.fill"
        case .error: "xmark.octagon.fill"
        }
    }
    private var tint: Color {
        switch item.kind {
        case .success: MaeveColor.success
        case .info: MaeveColor.accent
        case .warning: MaeveColor.warning
        case .error: MaeveColor.danger
        }
    }
}

// MARK: - Action button

/// A button for one piece of work that takes a while. Its icon floats beside it as a droplet of the same glass; pressed, the
/// droplet melts into the body and a spinner turns where it was, the label blurring over to `pendingTitle`. When the work lands
/// a tick takes its place, the glass swells, the page (which leaned in meanwhile) is struck and a band of light opens from the
/// button. A failed run (`failed`) just lets the droplet go again.
struct MaeveActionButton: View {
    var title: String
    var systemImage: String
    var pendingTitle: String
    var isPending: Bool
    var failed = false
    var action: () -> Void
    @State private var succeeded = false
    @State private var pressed = false
    @State private var centre: CGPoint = .zero
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let sweep: [Color] = [Color(light: 0x0B3FB8, dark: 0x0B3FB8), Color(light: 0x0A6CFF, dark: 0x0A6CFF),
                                         Color(light: 0x5AA9FF, dark: 0x5AA9FF), Color(light: 0xD6E9FF, dark: 0xD6E9FF)]

    var body: some View {
        let merged = isPending || succeeded || pressed
        let label = isPending ? pendingTitle : succeeded ? "Done" : title
        let glass = Glass.regular.tint(MaeveColor.accent).interactive()
        Button(action: action) {
            GlassEffectContainer(spacing: 12) {
                HStack(spacing: merged ? -32 : 6) {   // merged: the droplet sits wholly inside the capsule, one shape
                    Text(label).id(label).transition(.blurReplace)
                        .font(MaeveFont.label).lineLimit(1)
                        .padding(.leading, 16).padding(.trailing, merged ? 36 : 14)
                        .frame(height: 32)
                        .glassEffect(glass, in: .capsule)
                    ZStack {
                        if isPending {
                            ProgressView().controlSize(.small).environment(\.colorScheme, .dark).transition(.scale.combined(with: .opacity))
                        } else {
                            Image(systemName: succeeded ? "checkmark" : systemImage).font(.system(size: 13, weight: .bold))
                                .contentTransition(.symbolEffect(.replace)).transition(.scale.combined(with: .opacity))
                        }
                    }
                    .frame(width: 32, height: 32)
                    .glassEffect(merged ? .identity : glass, in: .circle)
                }
                .foregroundStyle(.white)
            }
        }
        .buttonStyle(PressTracking(pressed: $pressed))
        .allowsHitTesting(!isPending && !succeeded)
        .opacity(isEnabled ? 1 : 0.45)
        .scaleEffect(succeeded && !reduceMotion ? 1.08 : 1)
        .animation(reduceMotion ? Motion.gentle : merged ? Motion.dropletIn : Motion.dropletOut, value: merged)
        .animation(Motion.bouncy, value: succeeded)
        .animation(reduceMotion ? Motion.gentle : Motion.snappy, value: isPending)
        .onGeometryChange(for: CGPoint.self) { proxy in
            let frame = proxy.frame(in: .named("page"))
            return CGPoint(x: frame.midX, y: frame.midY)
        } action: { centre = $0 }
        .onChange(of: isPending) { was, now in
            if now { PageMotion.shared.hold(at: centre); return }
            guard was else { return }
            guard !failed else { PageMotion.shared.letGo(); return }
            succeeded = true
            PageMotion.shared.strike(colors: Self.sweep)
            Task { try? await Task.sleep(for: .seconds(1.2)); succeeded = false }
        }
        .accessibilityLabel(label)
    }
}

/// A plain button style that only reports whether it is held.
private struct PressTracking: ButtonStyle {
    @Binding var pressed: Bool
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.contentShape(.capsule)
            .onChange(of: configuration.isPressed) { _, now in pressed = now }
    }
}

// MARK: - Pull

extension View {
    /// Held and dragged, the control comes after the pointer a little way through a rubber band, stretches along the pull and
    /// thins across it, and swings back like gel when let go. `small` controls follow further and stretch more.
    func glassPull(small: Bool = false) -> some View { modifier(GlassPull(small: small)) }
}

private struct GlassPull: ViewModifier {
    let small: Bool
    @State private var drag: CGSize = .zero
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let distance = hypot(drag.width, drag.height)
        let limit: CGFloat = small ? 9 : 10
        let follow = distance > 0 ? limit * (1 - 1 / (distance * 0.55 / limit + 1)) : 0   // the kit's rubber band
        let along = distance > 0 ? CGSize(width: drag.width / distance, height: drag.height / distance) : .zero
        let stretch = min(small ? 0.2 : 0.12, follow / (small ? 36 : 90))
        let kx = stretch * abs(along.width), ky = stretch * abs(along.height)
        content
            .scaleEffect(x: (1 + kx) / sqrt(1 + ky), y: (1 + ky) / sqrt(1 + kx))
            .offset(x: along.width * follow, y: along.height * follow)
            .simultaneousGesture(DragGesture(minimumDistance: 3)
                .onChanged { value in if !reduceMotion { withAnimation(.interactiveSpring(response: 0.18, dampingFraction: 1)) { drag = value.translation } } }
                .onEnded { _ in withAnimation(Motion.pullRelease) { drag = .zero } })
    }
}

// MARK: - Search lens

extension View {
    /// The glass of a search field: put it on the row holding the magnifier and the text field. Focus lights a thin accent rim.
    func searchLens(_ shape: some InsettableShape = .capsule) -> some View { modifier(SearchLens(shape: shape)) }

}

extension Motion {
    /// The lens gliding between tabs: unhurried, no overshoot.
    static let lens = spring(omega: 14, zeta: 0.75)
}

/// The selection of a tab track or the side rail: frosted at rest, and while it travels (`sliding`) it clears into a lens of
/// glass that swells past the track, then settles on the new tab. Give it a `matchedGeometryEffect` so it glides.
struct GlassLens<S: Shape>: View {
    let shape: S
    let sliding: Bool
    var body: some View {
        shape.fill(MaeveColor.surfaceRaised.opacity(sliding ? 0.12 : 0.75))
            .glassEffect(.clear.interactive(), in: shape)
            .scaleEffect(x: sliding ? 1.12 : 1, y: sliding ? 1.3 : 1)
    }
}

/// Moves a lens: `slide($sliding, reduceMotion) { selection = x }`.
@MainActor func slideLens(_ sliding: Binding<Bool>, reduceMotion: Bool, change: () -> Void) {
    withAnimation(reduceMotion ? Motion.gentle : Motion.lens) { change(); sliding.wrappedValue = !reduceMotion }
    Task { try? await Task.sleep(for: .seconds(0.24)); withAnimation(Motion.bouncy) { sliding.wrappedValue = false } }
}

private struct SearchLens<S: InsettableShape>: ViewModifier {
    let shape: S
    @FocusState private var focused: Bool

    func body(content: Content) -> some View {
        content
            .focused($focused)
            .maeveGlass(shape)
            .overlay(shape.strokeBorder(MaeveColor.accent.opacity(focused ? 0.45 : 0), lineWidth: 1))
            .animation(Motion.gentle, value: focused)
    }
}

// MARK: - Popup that unfolds from its control

extension EnvironmentValues {
    /// Set by `glassPopupHost()`: the surface a dropdown inside it may unfold over. `nil` means use the system menu.
    @Entry var glassPopupHost: UUID?
}

extension View {
    /// Put on the root of a window or sheet: dropdowns inside unfold out of their own button as one body of glass.
    func glassPopupHost() -> some View {
        #if os(macOS)
        modifier(GlassPopupHost())
        #else
        self   // iOS: the system menu already grows out of its button
        #endif
    }
}

#if os(macOS)
/// The one popup that can be open. The button lets go of its label and its glass grows, right where it is, into the list: the
/// tall side lands first, the other follows on a slower spring and overshoots, the corners and the content come last, and the
/// options arrive one after another. Closing folds it back into the button.
@MainActor @Observable final class GlassPopup {
    static let shared = GlassPopup()
    struct Row: Identifiable { let id: Int; let label: String; let detail: String?; let selected: Bool; let pick: () -> Void }

    private(set) var rows: [Row] = []
    private(set) var anchor: CGRect = .zero
    private(set) var host: UUID?
    private(set) var shown = false
    private(set) var tall = false
    private(set) var wide = false
    private(set) var calm = false

    func open(_ rows: [Row], from anchor: CGRect, in host: UUID, still: Bool) {
        self.rows = rows; self.anchor = anchor; self.host = host
        shown = true
        Task { @MainActor in   // one turn later, so the list starts as the button's own box
            withAnimation(still ? Motion.gentle : Motion.spring(omega: 30, zeta: 1)) { tall = true }
            withAnimation(still ? Motion.gentle : Motion.spring(omega: 16, zeta: 0.58)) { wide = true }
            withAnimation(still ? Motion.gentle : Motion.spring(omega: 12, zeta: 1)) { calm = true }
        }
    }

    func close() {
        withAnimation(.easeOut(duration: 0.12)) { calm = false }
        withAnimation(Motion.spring(omega: 14, zeta: 1)) { tall = false; wide = false }
        Task { try? await Task.sleep(for: .seconds(0.4)); if !tall { shown = false; host = nil } }
    }
}

private struct GlassPopupHost: ViewModifier {
    @State private var id = UUID()
    func body(content: Content) -> some View {
        content
            .environment(\.glassPopupHost, id)
            .coordinateSpace(.named("popup"))
            .overlay { if GlassPopup.shared.shown, GlassPopup.shared.host == id { GlassPopupSurface() } }
    }
}

private struct GlassPopupSurface: View {
    @State private var marked: Int?
    @FocusState private var focused: Bool
    private let rowHeight: CGFloat = 30

    var body: some View {
        let popup = GlassPopup.shared
        GeometryReader { proxy in
            let anchor = popup.anchor
            let width = max(anchor.width, 220)
            let height = CGFloat(popup.rows.count) * rowHeight + 12
            let x = min(max(anchor.maxX - width, 8), max(proxy.size.width - width - 8, 8))
            let y = min(max(anchor.midY - height / 2, 8), max(proxy.size.height - height - 8, 8))   // settles around its button
            ZStack(alignment: .topLeading) {
                Color.black.opacity(0.001).onTapGesture { popup.close() }
                VStack(spacing: 0) {
                    ForEach(Array(popup.rows.enumerated()), id: \.element.id) { index, row in
                        Button { row.pick(); popup.close() } label: {
                            HStack(spacing: 8) {
                                Text(row.label).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                                if let detail = row.detail { Text(detail).foregroundStyle(MaeveColor.textTertiary).lineLimit(1) }
                                Spacer(minLength: 8)
                                if row.selected { Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(MaeveColor.accent) }
                            }
                            .font(MaeveFont.secondary.weight(.medium))
                            .padding(.horizontal, 10).frame(height: rowHeight)
                            .background(MaeveColor.fillMuted.opacity(marked == row.id ? 1 : 0), in: .rect(cornerRadius: 9, style: .continuous))
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .onHover { if $0 { marked = row.id } }
                        .accessibilityAddTraits(row.selected ? .isSelected : [])
                        // The options arrive one after another, rising 6 pt.
                        .opacity(popup.calm ? 1 : 0).offset(y: popup.calm ? 0 : 6)
                        .animation(.easeOut(duration: 0.22).delay(popup.calm ? 0.06 * Double(index) : 0), value: popup.calm)
                    }
                }
                .padding(6)
                .frame(width: width, height: height, alignment: .top)
                .blur(radius: popup.calm ? 0 : 5.5)
                .frame(width: popup.wide ? width : anchor.width, height: popup.tall ? height : anchor.height, alignment: .top)
                .clipped()
                .maeveGlass(.rect(cornerRadius: popup.calm ? 18 : 9, style: .continuous), interactive: true)
                .offset(x: popup.wide ? x : anchor.minX, y: popup.tall ? y : anchor.minY)
            }
        }
        .focusable(true, interactions: .edit).focused($focused).focusEffectDisabled()   // .edit: takes the keys without Full Keyboard Access
        .onAppear { focused = true; marked = popup.rows.first { $0.selected }?.id }
        .onKeyPress(.escape) { popup.close(); return .handled }
        .onKeyPress(.downArrow) { step(1); return .handled }
        .onKeyPress(.upArrow) { step(-1); return .handled }
        .onKeyPress(.return) {
            if let row = popup.rows.first(where: { $0.id == marked }) { row.pick() }
            popup.close(); return .handled
        }
        .accessibilityAddTraits(.isModal)
    }

    private func step(_ by: Int) {
        let count = GlassPopup.shared.rows.count
        guard count > 0 else { return }
        marked = min(max((marked ?? -1) + by, 0), count - 1)
    }
}
#endif

// MARK: - Hover lift

extension View {
    /// Rises a little under the pointer (Mac) with a soft shadow: for tiles you open.
    func hoverLift() -> some View { modifier(HoverLift()) }
}

private struct HoverLift: ViewModifier {
    @State private var hovering = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .scaleEffect(hovering && !reduceMotion ? 1.03 : 1)
            .shadow(color: .black.opacity(hovering ? 0.16 : 0), radius: 14, y: 6)
            .onHover { hovering = $0 }
            .animation(Motion.bouncy, value: hovering)
    }
}

// MARK: - Slide to confirm

/// A track whose glass thumb you drag to the end to run one deliberate action; let go early and it springs back.
/// The fill trails the thumb; the thumb turns to clear glass while it is held. VoiceOver and the keyboard get a plain action.
struct SlideToConfirm: View {
    var title: String
    var systemImage: String
    var tint: Color
    var action: () -> Void
    @State private var offset: CGFloat = 0
    @State private var held = false
    @State private var done = false
    @State private var shimmer = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let height: CGFloat = 56
    private let inset: CGFloat = 4

    /// Released at or past this share of the way, the action runs (the library's default threshold).
    static func confirms(_ way: CGFloat) -> Bool { way >= 0.9 }

    var body: some View {
        GeometryReader { proxy in
            let thumb = height - inset * 2
            let travel = max(proxy.size.width - thumb - inset * 2, 1)
            let way = min(max(offset / travel, 0), 1)
            ZStack(alignment: .leading) {
                Capsule().fill(tint.opacity(0.9)).frame(width: offset + thumb + inset * 2).opacity(way > 0 ? 1 : 0)
                Text(done ? "Ending…" : title)
                    .font(MaeveFont.label).foregroundStyle(MaeveColor.textSecondary)
                    .overlay {   // a band of light keeps crossing the label
                        LinearGradient(colors: [.clear, .white.opacity(0.9), .clear], startPoint: .leading, endPoint: .trailing)
                            .frame(width: 60).offset(x: shimmer ? 110 : -110).blendMode(.plusLighter)
                            .mask(Text(title).font(MaeveFont.label))
                            .opacity(reduceMotion || done ? 0 : 1)
                    }
                    .frame(maxWidth: .infinity).padding(.leading, thumb)
                    .opacity(1 - Double(way) * 1.4)
                Image(systemName: done ? "checkmark" : systemImage)
                    .font(.system(size: 18, weight: .semibold)).contentTransition(.symbolEffect(.replace))
                    .foregroundStyle(held || done ? Color.white : tint)
                    .frame(width: thumb, height: thumb)
                    .glassEffect(held ? Glass.clear.interactive() : Glass.regular.interactive(), in: .circle)
                    .scaleEffect(x: held && !reduceMotion ? 1.18 : 1, y: held && !reduceMotion ? 1.1 : 1)
                    .offset(x: inset + offset)
                    .gesture(DragGesture(minimumDistance: 0)
                        .onChanged { value in
                            guard !done else { return }
                            held = true
                            let x = value.translation.width
                            offset = x < 0 ? -6 * (1 - 1 / (-x / 40 + 1)) : min(x, travel)   // the start wall gives a little
                            if offset >= travel { confirm() }                               // the end confirms, finger still down
                        }
                        .onEnded { _ in
                            held = false
                            guard !done else { return }
                            if Self.confirms(offset / travel) { withAnimation(Motion.bouncy) { offset = travel }; confirm() }
                            else { withAnimation(Motion.pullRelease) { offset = 0 } }
                        })
            }
            .animation(Motion.bouncy, value: held)
        }
        .frame(height: height)
        .maeveGlass()
        .onAppear {
            #if DEBUG
            Self.selfCheck()
            #endif
            withAnimation(.linear(duration: 2.4).repeatForever(autoreverses: false)) { shimmer = true }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { confirm() }
    }

    private func confirm() {
        guard !done else { return }
        done = true
        Task { try? await Task.sleep(for: .seconds(0.35)); action() }
    }
}

#if DEBUG
/// The one rule with a branch: where a release confirms. Checked each time a slider appears in a debug build.
extension SlideToConfirm {
    static func selfCheck() { assert(!confirms(0.5) && !confirms(0.89) && confirms(0.9) && confirms(1)) }
}
#endif
