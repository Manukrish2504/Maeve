import SwiftUI

/// # Maeve design system — component API (docs/design/REDESIGN.md)
///
/// Tokens (Tokens.swift): colours are `MaeveColor.*` (surface, surfaceRail, surfaceRaised, fillMuted, ownerBubble, avatarBackdrop,
/// ownerBubbleText, textPrimary/Secondary/Tertiary, hairline, accent, success, warning, danger, shadow, brand);
/// `MaeveFont.*` (body, bodyEmphasized, cardTitle, secondary, label, timestamp, title); `MaeveRadius.*`, `MaeveSpace.*`,
/// `MaeveLayout.*`; `.softShadow()`. Motion (Motion.swift): `Motion.snappy`, `Motion.gentle`, `Motion.appear`,
/// `Motion.appear(reduceMotion:)`, `Motion.respecting(reduceMotion, anim)`. Bubbles: `.ownerBubble()`, `.maeveBubble()`.
///
/// - `ReasoningText`: thinking line with shimmer and per-character phrase cascade; pass the server's activity line to pin it.
///   `ReasoningText(line: model.activity[threadId]?.line)`
/// - `StreamingText`: inline-Markdown text whose newly arrived words fade in. `live: false` for history/replay.
///   `StreamingText(message.text, live: message.status == .streaming)`
/// - `ComposerCapsule`: floating capsule shell; you supply the field and side buttons, it owns the morphing trailing button.
///   `ComposerCapsule(action: running ? .stop : canSend ? .send : .mic, isFocused: focused, onAction: handle) { TextField("Message", text: $text, axis: .vertical).lineLimit(1...6).focused($focused) } leading: { Button("Add", systemImage: "plus") {}.buttonStyle(.icon) }`
/// - `PillTabs`: capsule segmented tabs with sliding active pill and expanding label.
///   `PillTabs(selection: $tab, tabs: [PillTab(value: .chat, title: "Chat", systemImage: "bubble.left")])`
/// - `CapsuleButtonStyle`: `.buttonStyle(.capsule(.primary))`, `.capsule(.secondary)`, `.capsule(.destructive)`, `.capsule(.raised)` (floating chrome: ≡ Chats, Call),
///   `.capsule(.primary, fullWidth: true)` for the checkout row.
/// - `.buttonStyle(.icon)`: round 32 pt icon button (composer +, header ≡ / search). `.buttonStyle(.pressable)`: any custom label, scale 0.97.
/// - `.softCard()` / `.softCard(padding: 0)`: raised card, radius 20, hairline, soft shadow.  `.innerBox()`: muted inset box, radius 12.
/// - `IconRail`: the Mac 64 pt rail. `IconRail(selection: $tab, items: [RailItem(value: .chat, title: "Chat", systemImage: "bubble.left")], footer: [RailItem(value: .settings, title: "Settings", systemImage: "line.3.horizontal")])`
///   `RailItem(…, action: { openPalette() })` runs the action instead of selecting.
/// - `AvatarBadge`: circle avatar (mascot face crop by default). `AvatarBadge(size: 110, status: MaeveColor.success, onEdit: openIdentity)`
/// - `NewMessagesPill`: `NewMessagesPill(count: unseen) { scrollToBottom() }.transition(NewMessagesPill.transition)`
/// - `WaveformBars`: `WaveformBars(active: dictation.isListening).frame(height: 28)`
/// - `HoverActions` (Mac shows on hover, iOS no-op; keep your `.contextMenu`):
///   `.hoverActions(edge: .trailing, onReply: { reply() }, onCopy: { copy() }) { Button("👍 Helpful") {} } more: { Button("Delete", role: .destructive) {} }`
///
/// - Screens (tabs): `ScreenHeader(title: "Goals") { …actions }`, `SectionHeader(title: "Active", systemImage:, subtitle:) { accessory }`,
///   `CapsuleProgress(value: 0.4)`, `FlowLayout { …wrapping buttons/chips }`, `MaeveLayout.gutter` (24 Mac / 16 iOS).
/// - `.formStyle(.maeve)`: Settings-style forms without grouped-list chrome — each Section is a header, a SoftCard of
///   hairline-split rows and a footer; trailing switches, trailing LabeledContent values, capsule buttons, plain fields.
///   Keep a grouped `Form`/`List` where rows need `.onMove` / `.onDelete`.
///
/// All components respect Reduce Motion and use TimelineView or view-scoped `.task` loops (no timers).

// MARK: - ReasoningText

/// "Thinking…" line: a small loader and a shimmering phrase. Without `line` it cycles `Motion.thinkingPhrases` every 1.8 s;
/// with `line` (the server's `activity.line`) it shows that. Phrase changes cascade in per character (0.025 s stagger,
/// snappy spring, rising from +100%); the old phrase exits upward over 0.14 s. Width is reserved for the longest phrase.
/// Reduce Motion: plain cross-fade, no shimmer.
struct ReasoningText: View {
    var line: String? = nil
    var phrases: [String] = Motion.thinkingPhrases
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var index = 0

    private var phrase: String {
        if let line, !line.isEmpty { return line }
        return phrases[index % max(phrases.count, 1)]
    }

    var body: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.mini)
            TimelineView(.animation(paused: reduceMotion)) { timeline in
                ZStack(alignment: .leading) {
                    ForEach(Array((phrases + [line ?? ""]).enumerated()), id: \.offset) { Text($0.element).hidden() }
                    Text(phrase)
                        .id(phrase)
                        .transition(reduceMotion ? AnyTransition.opacity : AnyTransition(
                            AsymmetricTransition(insertion: CascadeTransition(count: phrase.count),
                                                 removal: MoveTransition(edge: .top).combined(with: .opacity).animation(Motion.exit))))
                }
                .clipped()
                .foregroundStyle(shimmer(at: timeline.date))
            }
        }
        .font(MaeveFont.secondary)
        .lineLimit(1)
        .animation(reduceMotion ? Motion.gentle : Motion.snappy, value: phrase)
        .task(id: line?.isEmpty ?? true) {
            guard line?.isEmpty ?? true else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(Motion.phraseInterval))
                if !Task.isCancelled { index += 1 }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(phrase)
    }

    /// secondary 40% → primary 50% → secondary 60%, swept left to right every 2.2 s.
    private func shimmer(at date: Date) -> AnyShapeStyle {
        guard !reduceMotion else { return AnyShapeStyle(MaeveColor.textSecondary) }
        let progress = date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: Motion.shimmerPeriod) / Motion.shimmerPeriod
        let start = -0.7 + 1.4 * progress
        return AnyShapeStyle(LinearGradient(
            stops: [.init(color: MaeveColor.textSecondary, location: 0.4), .init(color: MaeveColor.textPrimary, location: 0.5),
                    .init(color: MaeveColor.textSecondary, location: 0.6)],
            startPoint: UnitPoint(x: start, y: 0.5), endPoint: UnitPoint(x: start + 1, y: 0.5)))
    }
}

/// Insertion transition: drives `CascadeRenderer.elapsed` from 0 to the cascade's full duration.
nonisolated struct CascadeTransition: Transition {
    var count: Int

    func body(content: Content, phase: TransitionPhase) -> some View {
        let duration = CascadeRenderer.duration(count)
        content.transaction { transaction in
            if !transaction.disablesAnimations { transaction.animation = .linear(duration: duration) }
        } body: { view in
            view.textRenderer(CascadeRenderer(elapsed: phase.isIdentity ? duration : 0))
        }
    }
}

/// Each glyph rises from +100% of its height to 0 on the snappy spring, staggered `Motion.charStagger`.
nonisolated struct CascadeRenderer: TextRenderer, Animatable {
    var elapsed: TimeInterval
    var animatableData: Double {
        get { elapsed }
        set { elapsed = newValue }
    }

    static let spring = Spring(response: 0.32, dampingRatio: 0.86)
    static func duration(_ count: Int) -> TimeInterval { Double(count) * Motion.charStagger + spring.settlingDuration }

    func draw(layout: Text.Layout, in ctx: inout GraphicsContext) {
        var index = 0
        for line in layout {
            for run in line {
                for glyph in run {
                    let time = max(0, elapsed - Double(index) * Motion.charStagger)
                    index += 1
                    let progress = Self.spring.value(target: 1.0, time: time)
                    var copy = ctx
                    copy.opacity = min(1, max(0, progress * 1.4))
                    copy.translateBy(x: 0, y: (1 - progress) * glyph.typographicBounds.rect.height)
                    copy.draw(glyph)
                }
            }
        }
    }
}

// MARK: - StreamingText

/// Text whose newly arrived words fade in (opacity 0→1, 0.15 s easeOut). Words already shown never re-animate; words from
/// the same delta stagger 0.04 s. Renders inline Markdown (bold, italics, code, links); block structure stays with the caller
/// (e.g. one `StreamingText` per paragraph). `live: false` (history, replay) renders plainly with no tracking.
struct StreamingText: View {
    private let content: AttributedString
    private let live: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Characters that are fully shown (rendered, not source, characters).
    @State private var settled = 0
    /// Pending fades for the characters after `settled`, in order.
    @State private var fades: [WordFade] = []
    @State private var seen = false

    init(_ markdown: String, live: Bool = true) {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        content = (try? AttributedString(markdown: markdown, options: options)) ?? AttributedString(markdown)
        self.live = live
    }

    init(attributed: AttributedString, live: Bool = true) {
        content = attributed
        self.live = live
    }

    private var length: Int { content.characters.count }

    var body: some View {
        TimelineView(.animation(paused: fades.isEmpty)) { timeline in
            composed.textRenderer(WordFadeRenderer(now: timeline.date))
        }
        .fixedSize(horizontal: false, vertical: true)   // never truncate while it grows inside HStacks
        .onChange(of: length, initial: true) { _, count in ingest(count) }
        .task(id: fades.last) {
            guard let last = fades.last else { return }
            try? await Task.sleep(for: .seconds(max(0, last.at.timeIntervalSinceNow) + Motion.wordFade + 0.05))
            guard !Task.isCancelled else { return }
            settled = last.end
            fades = []
        }
    }

    private func ingest(_ count: Int) {
        let from = seen ? (fades.last?.end ?? settled) : 0
        seen = true
        guard live, !reduceMotion, count > from else {
            settled = count
            fades = []
            return
        }
        let characters = Array(content.characters)
        let now = Date()
        var start = from, word = 0
        while start < count {
            var end = start
            while end < count, !characters[end].isWhitespace { end += 1 }
            while end < count, characters[end].isWhitespace { end += 1 }
            // ponytail: stagger capped at 12 words so a big replayed delta still lands within ~0.5 s.
            fades.append(WordFade(end: end, at: now.addingTimeInterval(Double(min(word, 12)) * Motion.wordStagger)))
            word += 1
            start = end
        }
    }

    /// Settled prefix as one run, then one run per pending word tagged with its fade.
    private var composed: Text {
        guard !fades.isEmpty else { return Text(content) }
        let characters = content.characters
        func slice(_ lower: Int, _ upper: Int) -> AttributedString {
            AttributedString(content[characters.index(characters.startIndex, offsetBy: lower)..<characters.index(characters.startIndex, offsetBy: upper)])
        }
        let total = length
        var start = min(settled, total)
        var text = Text(slice(0, start))
        for fade in fades {
            let end = min(fade.end, total)
            guard end > start else { continue }
            text = Text("\(text)\(Text(slice(start, end)).customAttribute(fade))")
            start = end
        }
        if start < total { text = Text("\(text)\(Text(slice(start, total)))") }
        return text
    }
}

nonisolated struct WordFade: TextAttribute {
    var end: Int
    var at: Date
}

nonisolated struct WordFadeRenderer: TextRenderer {
    var now: Date

    func draw(layout: Text.Layout, in ctx: inout GraphicsContext) {
        for line in layout {
            for run in line {
                guard let fade = run[WordFade.self] else { ctx.draw(run); continue }
                let progress = min(1, max(0, now.timeIntervalSince(fade.at) / Motion.wordFade))
                var copy = ctx
                copy.opacity = 1 - (1 - progress) * (1 - progress)   // easeOut
                copy.draw(run)
            }
        }
    }
}

// MARK: - ComposerCapsule

/// The composer's trailing button state: mic when empty, send once there is text, stop while Maeve works.
enum ComposerAction: Hashable {
    case mic, send, stop
}

/// Floating capsule composer (min height 48, grows with the field up to whatever `lineLimit` the field sets).
/// You supply the field (style it plain; the shell sets `.textFieldStyle(.plain)` and the body font), a leading builder
/// (the "+" button/menu) and an optional trailing builder (extra icons before the morphing button). The shell owns the
/// morphing button: `.send` also binds ⌘↩. Focus shows a 3 pt accent ring at 30%.
struct ComposerCapsule<Field: View, Leading: View, Trailing: View>: View {
    var action: ComposerAction
    var isFocused = false
    var onAction: (ComposerAction) -> Void
    @ViewBuilder var field: Field
    @ViewBuilder var leading: Leading
    @ViewBuilder var trailing: Trailing

    private let shape = RoundedRectangle(cornerRadius: MaeveLayout.composerMinHeight / 2, style: .continuous)

    var body: some View {
        HStack(alignment: .bottom, spacing: 4) {
            leading
            field
                .textFieldStyle(.plain)
                .font(MaeveFont.body)
                .foregroundStyle(MaeveColor.textPrimary)
                .padding(.vertical, 6)
                .padding(.horizontal, 4)
                .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
            trailing
            ComposerActionButton(action: action, perform: onAction)
        }
        .padding(8)
        .frame(minHeight: MaeveLayout.composerMinHeight)
        .maeveGlass(shape)
        .overlay(shape.stroke(MaeveColor.accent.opacity(isFocused ? 0.3 : 0), lineWidth: 3).padding(-1.5))
        .animation(Motion.gentle, value: isFocused)
    }
}

extension ComposerCapsule where Trailing == EmptyView {
    init(action: ComposerAction, isFocused: Bool = false, onAction: @escaping (ComposerAction) -> Void,
         @ViewBuilder field: () -> Field, @ViewBuilder leading: () -> Leading) {
        self.init(action: action, isFocused: isFocused, onAction: onAction, field: field, leading: leading, trailing: { EmptyView() })
    }
}

/// One circle that morphs between states (snappy): hollow mic → brand circle with arrow-up → dark circle with stop square.
private struct ComposerActionButton: View {
    let action: ComposerAction
    let perform: (ComposerAction) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Button { perform(action) } label: {
            ZStack {
                Circle()
                    .fill(fill)
                    .scaleEffect(action == .mic ? 0.5 : 1)
                    .opacity(action == .mic ? 0 : 1)
                Image(systemName: symbol)
                    .font(.system(size: action == .mic ? 17 : 13, weight: action == .mic ? .regular : .bold))
                    .foregroundStyle(iconColor)
                    .contentTransition(.symbolEffect(.replace))
            }
            .frame(width: 32, height: 32)
            .contentShape(.circle)
        }
        .buttonStyle(.pressable)
        .keyboardShortcut(action == .send ? KeyboardShortcut(.return, modifiers: .command) : nil)
        .accessibilityLabel(label)
        .animation(reduceMotion ? Motion.gentle : Motion.snappy, value: action)
    }

    private var symbol: String {
        switch action {
        case .mic: "mic"
        case .send: "arrow.up"
        case .stop: "stop.fill"
        }
    }
    private var label: String {
        switch action {
        case .mic: "Dictate"
        case .send: "Send"
        case .stop: "Stop"
        }
    }
    private var fill: Color { action == .send ? MaeveColor.accent : MaeveColor.textPrimary }
    private var iconColor: Color {
        switch action {
        case .mic: MaeveColor.textSecondary
        case .send: .white
        case .stop: MaeveColor.surface
        }
    }
}

// MARK: - Buttons

/// Capsule buttons: `.primary` (accent fill, white), `.secondary` (fillMuted), `.destructive` (danger tint),
/// `.raised` (surfaceRaised + hairline + small soft shadow, for floating header chrome).
/// Press scales to 0.97 (snappy); Mac hover lightens. `fullWidth` stretches and makes it taller (checkout row).
struct CapsuleButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, destructive, raised }
    var kind: Kind = .secondary
    var fullWidth = false

    func makeBody(configuration: Configuration) -> some View {
        CapsuleButtonBody(configuration: configuration, kind: kind, fullWidth: fullWidth)
    }
}

extension ButtonStyle where Self == CapsuleButtonStyle {
    static func capsule(_ kind: CapsuleButtonStyle.Kind = .secondary, fullWidth: Bool = false) -> CapsuleButtonStyle {
        CapsuleButtonStyle(kind: kind, fullWidth: fullWidth)
    }
}

private struct CapsuleButtonBody: View {
    let configuration: ButtonStyleConfiguration
    let kind: CapsuleButtonStyle.Kind
    let fullWidth: Bool
    @Environment(\.isEnabled) private var isEnabled
    @State private var hovering = false

    var body: some View {
        configuration.label
            .font(MaeveFont.label)
            .lineLimit(1)
            .padding(.horizontal, 16)
            .padding(.vertical, fullWidth ? 12 : 7)
            .frame(maxWidth: fullWidth ? .infinity : nil)
            .foregroundStyle(foreground)
            .maeveGlass(.capsule, tint: tint, interactive: isEnabled)
            .overlay(Capsule().fill(.white.opacity(hovering && isEnabled ? 0.14 : 0)))
            .contentShape(.capsule)
            .scaleEffect(configuration.isPressed ? 1.06 : hovering && isEnabled ? 1.03 : 1)   // swells under the pointer, more when pressed
            .glassPull()
            .opacity(isEnabled ? 1 : 0.45)
            .animation(Motion.bouncy, value: configuration.isPressed)
            .animation(Motion.gentle, value: hovering)
            .onHover { hovering = $0 }
    }

    private var foreground: Color {
        switch kind {
        case .primary: .white
        case .secondary, .raised: MaeveColor.textPrimary
        case .destructive: MaeveColor.danger
        }
    }
    private var tint: Color? {
        switch kind {
        case .primary: MaeveColor.accent
        case .secondary, .raised: nil
        case .destructive: MaeveColor.danger.opacity(0.18)
        }
    }
}

/// Scale-on-press for custom labels.
struct PressableButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? Motion.pressScale : 1)
            .animation(Motion.snappy, value: configuration.isPressed)
    }
}

extension ButtonStyle where Self == PressableButtonStyle {
    static var pressable: PressableButtonStyle { PressableButtonStyle() }
}

/// Round icon button (32 pt, or `size`): secondary icon, muted fill on hover, scale on press. Pass `filled: true` for the
/// iPhone top-bar circles (≡, search) that sit on a raised fill with the soft shadow.
struct IconButtonStyle: ButtonStyle {
    var size: CGFloat = 32
    var filled = false

    func makeBody(configuration: Configuration) -> some View {
        IconButtonBody(configuration: configuration, size: size, filled: filled)
    }
}

extension ButtonStyle where Self == IconButtonStyle {
    static var icon: IconButtonStyle { IconButtonStyle() }
    static func icon(size: CGFloat = 32, filled: Bool = false) -> IconButtonStyle { IconButtonStyle(size: size, filled: filled) }
}

private struct IconButtonBody: View {
    let configuration: ButtonStyleConfiguration
    let size: CGFloat
    let filled: Bool
    @State private var hovering = false

    var body: some View {
        configuration.label
            .labelStyle(.iconOnly)
            .font(.system(size: size * 0.53))
            .foregroundStyle(filled ? MaeveColor.textPrimary : MaeveColor.textSecondary)
            .frame(width: size, height: size)
            .background {
                if filled {
                    Color.clear.maeveGlass(.circle, interactive: true)
                } else {
                    Circle().fill(MaeveColor.fillMuted.opacity(hovering ? 1 : 0))
                }
            }
            .contentShape(.circle)
            .scaleEffect(configuration.isPressed ? 1.12 : hovering ? 1.06 : 1)
            .glassPull(small: true)
            .animation(Motion.bouncy, value: configuration.isPressed)
            .animation(Motion.bouncy, value: hovering)
            .onHover { hovering = $0 }
    }
}

// MARK: - Cards

/// Raised card: `surfaceRaised`, radius 20, hairline, soft shadow.
struct SoftCard: ViewModifier {
    var padding: CGFloat = MaeveSpace.l

    func body(content: Content) -> some View {
        content
            .padding(padding)
            .maeveGlass(.rect(cornerRadius: MaeveRadius.card, style: .continuous))
    }
}

/// Muted inset box inside a card ("Task summary", payment row): `fillMuted`, radius 12.
struct InnerBox: ViewModifier {
    var padding: CGFloat = MaeveSpace.m

    func body(content: Content) -> some View {
        content
            .padding(padding)
            .background(MaeveColor.fillMuted.opacity(0.55), in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
    }
}

extension View {
    func softCard(padding: CGFloat = MaeveSpace.l) -> some View { modifier(SoftCard(padding: padding)) }
    func innerBox(padding: CGFloat = MaeveSpace.m) -> some View { modifier(InnerBox(padding: padding)) }
}

// MARK: - PillTabs

struct PillTab<T: Hashable>: Identifiable {
    var value: T
    var title: String
    var systemImage: String
    var badge = 0
    var id: T { value }
}

/// Capsule track (`fillMuted`) with an active `surfaceRaised` pill that slides between items (matched geometry, snappy).
/// The active item's label expands from width 0 (0.2 s easeInOut); inactive items are icon-only.
struct PillTabs<T: Hashable>: View {
    @Binding var selection: T
    var tabs: [PillTab<T>]
    @Namespace private var namespace
    @State private var sliding = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 2) {
            ForEach(tabs) { tab in
                let selected = tab.value == selection
                Button {
                    if !selected { slideLens($sliding, reduceMotion: reduceMotion) { selection = tab.value } }
                } label: {
                    HStack(spacing: 0) {
                        Image(systemName: tab.systemImage)
                            .font(.system(size: 16, weight: selected ? .semibold : .regular))
                            .overlay(alignment: .topTrailing) {
                                if tab.badge > 0 { Circle().fill(MaeveColor.danger).frame(width: 7, height: 7).offset(x: 4, y: -2) }
                            }
                        Text(tab.title)
                            .font(MaeveFont.label)
                            .fixedSize()
                            .padding(.leading, 6)
                            .frame(width: selected ? nil : 0, alignment: .leading)
                            .clipped()
                            .opacity(selected ? 1 : 0)
                            .animation(Motion.label, value: selected)
                    }
                    .padding(.horizontal, 14)
                    .frame(height: 34)
                    .foregroundStyle(selected ? MaeveColor.textPrimary : MaeveColor.textSecondary)
                    .background {
                        if selected {
                            GlassLens(shape: Capsule(), sliding: sliding).matchedGeometryEffect(id: "active", in: namespace)
                        }
                    }
                    .contentShape(.capsule)
                }
                .buttonStyle(.pressable)
                .accessibilityLabel(tab.badge > 0 ? "\(tab.title), \(tab.badge) new" : tab.title)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(3)
        .maeveGlass(.capsule)
    }
}

// MARK: - IconRail

struct RailItem<T: Hashable>: Identifiable {
    var value: T
    var title: String
    var systemImage: String
    var badge = 0
    /// When set, tapping runs this instead of changing the selection (e.g. Search opens the ⌘K palette).
    var action: (() -> Void)? = nil
    var id: T { value }
}

/// The Mac's 64 pt icon rail on `surfaceRail`: 22 pt symbols, the selected one on a 40 pt `fillMuted` circle, hover tooltips,
/// `items` centred vertically and `footer` (Settings) pinned at the bottom.
struct IconRail<T: Hashable>: View {
    @Binding var selection: T
    var items: [RailItem<T>]
    var footer: [RailItem<T>] = []
    @Namespace private var namespace
    @State private var sliding = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: MaeveSpace.s) {
            Spacer(minLength: 52)   // clears the traffic lights
            ForEach(items) { button($0) }
            Spacer()
            ForEach(footer) { button($0) }
        }
        .padding(.bottom, MaeveSpace.l)
        .frame(width: MaeveLayout.railWidth)
        .frame(maxHeight: .infinity)
        .background(MaeveColor.surfaceRail.opacity(0.55))
        .background(.ultraThinMaterial)
    }

    private func button(_ item: RailItem<T>) -> some View {
        RailButton(item: item, selected: item.action == nil && item.value == selection, sliding: sliding, namespace: namespace) {
            if let action = item.action { action() } else if item.value != selection {
                slideLens($sliding, reduceMotion: reduceMotion) { selection = item.value }
            }
        }
    }
}

private struct RailButton<T: Hashable>: View {
    let item: RailItem<T>
    let selected: Bool
    let sliding: Bool
    let namespace: Namespace.ID
    let tap: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: tap) {
            Image(systemName: item.systemImage)
                .font(.system(size: 19))
                .foregroundStyle(selected ? MaeveColor.textPrimary : MaeveColor.textSecondary)
                .frame(width: MaeveLayout.railItem, height: MaeveLayout.railItem)
                .background {
                    // One lens for the whole rail: it glides from the old tab to the new one.
                    if selected { GlassLens(shape: Circle(), sliding: sliding).matchedGeometryEffect(id: "lens", in: namespace) }
                    else { Circle().fill(MaeveColor.fillMuted.opacity(hovering ? 0.6 : 0)) }
                }
                .overlay(alignment: .topTrailing) {
                    if item.badge > 0 {
                        Text("\(item.badge)")
                            .font(.system(size: 10, weight: .bold)).monospacedDigit()
                            .foregroundStyle(.white)
                            .padding(.horizontal, 4).frame(minWidth: 16, minHeight: 16)
                            .background(MaeveColor.accent, in: .capsule)
                            .offset(x: 2, y: -2)
                    }
                }
                .contentShape(.circle)
        }
        .buttonStyle(.pressable)
        .onHover { hovering = $0 }
        .animation(Motion.gentle, value: hovering)
        .help(item.title)
        .accessibilityLabel(item.badge > 0 ? "\(item.title), \(item.badge)" : item.title)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

// MARK: - AvatarBadge

/// Circle avatar. With no `image` it shows Maeve's mascot still cropped to the face on the brand-tint backdrop.
/// `status` adds a presence dot (bottom-trailing; top-trailing when there is also an edit badge). `onEdit` adds the pencil badge.
struct AvatarBadge: View {
    var size: CGFloat = MaeveLayout.headerAvatar
    var image: Image? = nil
    var status: Color? = nil
    var onEdit: (() -> Void)? = nil

    var body: some View {
        avatar
            .frame(width: size, height: size)
            .background(MaeveColor.avatarBackdrop)
            .clipShape(.circle)
            .overlay(Circle().strokeBorder(MaeveColor.hairline))
            .overlay(alignment: onEdit == nil ? .bottomTrailing : .topTrailing) {
                if let status {
                    let dot = max(8, size * 0.22)
                    Circle().fill(status)
                        .frame(width: dot, height: dot)
                        .overlay(Circle().stroke(MaeveColor.surface, lineWidth: max(1.5, size * 0.04)))
                        .offset(x: -size * 0.04, y: onEdit == nil ? -size * 0.04 : size * 0.04)
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if let onEdit {
                    let badge = max(20, size * 0.28)
                    Button(action: onEdit) {
                        Image(systemName: "pencil")
                            .font(.system(size: badge * 0.45, weight: .semibold))
                            .foregroundStyle(MaeveColor.textPrimary)
                            .frame(width: badge, height: badge)
                            .background(MaeveColor.surfaceRaised, in: .circle)
                            .overlay(Circle().strokeBorder(MaeveColor.hairline))
                            .softShadow(small: true)
                    }
                    .buttonStyle(.pressable)
                    .offset(x: size * 0.02, y: size * 0.02)
                    .accessibilityLabel("Edit identity and avatar")
                }
            }
    }

    @ViewBuilder private var avatar: some View {
        if let image {
            image.resizable().scaledToFill()
        } else if let still = MascotAssets.avatarStill {
            // The stills are full-body 1:1 renders with the head centred near (0.48, 0.28): scale ×1.9 and shift down to frame the face.
            still.resizable().scaledToFit()
                .frame(width: size * 1.9, height: size * 1.9)
                .offset(x: size * 0.04, y: size * 0.42)
                .frame(width: size, height: size)
                .accessibilityHidden(true)
        } else {
            Image("Glyph").resizable().scaledToFit().padding(size * 0.18)
        }
    }
}

// MARK: - NewMessagesPill

/// Brand capsule "N messages ⌄" that slides up from behind the composer. Show it when the owner has scrolled up and rows arrive.
struct NewMessagesPill: View {
    var count: Int
    var action: () -> Void

    static var transition: AnyTransition { .move(edge: .bottom).combined(with: .opacity) }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Text(count == 1 ? "1 message" : "\(count) messages")
                Image(systemName: "chevron.down").font(.system(size: 11, weight: .bold))
            }
            .font(MaeveFont.label)
            .foregroundStyle(.white)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .maeveGlass(.capsule, tint: MaeveColor.accent, interactive: true)
        }
        .buttonStyle(.pressable)
        .accessibilityLabel("\(count) new \(count == 1 ? "message" : "messages"). Scroll to bottom")
    }
}

// MARK: - WaveformBars

/// ~64 thin rounded bars. Active: each bar's height scale oscillates 0.55 ↔ 1 over 1.1 s easeInOut, 0.015 s later than the
/// previous bar. Idle: bars rest at 0.3. Reduce Motion: a still 0.7 while active. Drawn in one Canvas on a TimelineView
/// that pauses when idle.
struct WaveformBars: View {
    var active: Bool
    var barCount = 64
    var color: Color = MaeveColor.textPrimary
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var start = Date()

    var body: some View {
        TimelineView(.animation(paused: !active || reduceMotion)) { timeline in
            Canvas { context, size in
                let step = size.width / CGFloat(barCount)
                let width = max(1.5, step * 0.5)
                let elapsed = timeline.date.timeIntervalSince(start)
                for bar in 0..<barCount {
                    let height = max(width, size.height * scale(bar: bar, elapsed: elapsed))
                    let rect = CGRect(x: CGFloat(bar) * step + (step - width) / 2, y: (size.height - height) / 2, width: width, height: height)
                    context.fill(Capsule().path(in: rect), with: .color(color))
                }
            }
        }
        .onChange(of: active) { _, isActive in if isActive { start = .now } }
        .accessibilityHidden(true)
    }

    private func scale(bar: Int, elapsed: TimeInterval) -> CGFloat {
        guard active else { return 0.3 }
        guard !reduceMotion else { return 0.7 }
        let local = elapsed - Double(bar) * Motion.waveBarDelay
        guard local > 0 else { return 0.55 }
        let cycle = local.truncatingRemainder(dividingBy: Motion.waveHalfPeriod * 2) / Motion.waveHalfPeriod   // 0…2
        let x = cycle <= 1 ? cycle : 2 - cycle                                                                  // 0…1…0
        let eased = x * x * (3 - 2 * x)                                                                         // easeInOut
        return 0.55 + 0.45 * eased
    }
}

// MARK: - HoverActions

/// The Mac row of message actions: react (menu), reply, copy, more (menu). Normally used through `.hoverActions(…)`.
struct HoverActions<React: View, More: View>: View {
    var onReply: (() -> Void)? = nil
    var onCopy: (() -> Void)? = nil
    @ViewBuilder var react: React
    @ViewBuilder var more: More

    var body: some View {
        HStack(spacing: 2) {
            if React.self != EmptyView.self {   // pass `{ EmptyView() }` for messages that take no reaction (owner bubbles)
                Menu { react } label: { Image(systemName: "face.smiling") }
                    .menuIndicator(.hidden).menuStyle(.button).buttonStyle(.icon(size: 28))
                    .fixedSize().accessibilityLabel("React")
            }
            if let onReply { Button("Reply", systemImage: "arrowshape.turn.up.left", action: onReply).buttonStyle(.icon(size: 28)) }
            if let onCopy { Button("Copy", systemImage: "doc.on.doc", action: onCopy).buttonStyle(.icon(size: 28)) }
            Menu { more } label: { Image(systemName: "ellipsis") }
                .menuIndicator(.hidden).menuStyle(.button).buttonStyle(.icon(size: 28))
                .fixedSize().accessibilityLabel("More actions")
        }
        .font(.system(size: 14))
    }
}

extension View {
    /// Mac: shows `HoverActions` beside the view (outside `edge`) while the pointer is over the view or the actions.
    /// iOS: returns the view unchanged; keep the existing `.contextMenu`.
    @ViewBuilder
    func hoverActions<React: View, More: View>(edge: HorizontalEdge = .trailing, onReply: (() -> Void)? = nil, onCopy: (() -> Void)? = nil,
                                              @ViewBuilder react: () -> React, @ViewBuilder more: () -> More) -> some View {
        #if os(macOS)
        modifier(HoverActionsModifier(edge: edge, actions: HoverActions(onReply: onReply, onCopy: onCopy, react: react, more: more)))
        #else
        self
        #endif
    }
}

#if os(macOS)
private struct HoverActionsModifier<React: View, More: View>: ViewModifier {
    let edge: HorizontalEdge
    let actions: HoverActions<React, More>
    @State private var visible = false
    @State private var hovering = false

    func body(content: Content) -> some View {
        let trailing = edge == .trailing   // a plain Bool for the Sendable alignment closure
        return content
            .onHover { hovering = $0 }
            // A zero-size anchor on the bubble's outer edge; the actions hang off it, so they sit beside the bubble and never over its text.
            .overlay(alignment: trailing ? .trailing : .leading) {
                Color.clear.frame(width: 0, height: 0)
                    .overlay(alignment: trailing ? .leading : .trailing) {
                        if visible {
                            actions
                                .fixedSize()
                                .padding(.horizontal, 6)
                                .onHover { hovering = $0 }
                                .transition(.opacity.combined(with: .scale(scale: 0.9, anchor: trailing ? .leading : .trailing)))
                        }
                    }
            }
            .animation(Motion.gentle, value: visible)
            .task(id: hovering) {
                // Hiding waits 0.2 s so the pointer can cross the gap between the bubble and the actions.
                guard !hovering else { visible = true; return }
                try? await Task.sleep(for: .seconds(0.2))
                if !Task.isCancelled { visible = false }
            }
    }
}
#endif

// MARK: - Screens, section headers, forms (Goals, Ideas, Library, Settings, Onboarding)

/// Screen title row for the Mac tabs: large title, optional subtitle, trailing actions (capsule / icon buttons).
/// `ScreenHeader(title: "Goals") { Button("New goal", systemImage: "plus") {}.buttonStyle(.capsule(.primary)) }`
struct ScreenHeader<Actions: View>: View {
    var title: String
    var subtitle: String? = nil
    @ViewBuilder var actions: Actions

    var body: some View {
        HStack(alignment: .center, spacing: MaeveSpace.m) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
                if let subtitle { Text(subtitle).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary) }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            Spacer(minLength: MaeveSpace.m)
            HStack(spacing: MaeveSpace.s) { actions }
        }
    }
}

extension ScreenHeader where Actions == EmptyView {
    init(title: String, subtitle: String? = nil) { self.init(title: title, subtitle: subtitle) { EmptyView() } }
}

/// Section title above cards ("Active", "Today"): semibold primary, optional icon, subtitle and trailing accessory.
/// `SectionHeader(title: "Suggested", systemImage: "sparkles") { Button("See all") {} }`
struct SectionHeader<Accessory: View>: View {
    var title: String
    var systemImage: String? = nil
    var subtitle: String? = nil
    @ViewBuilder var accessory: Accessory

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: MaeveSpace.s) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    if let systemImage { Image(systemName: systemImage).foregroundStyle(MaeveColor.textSecondary) }
                    Text(title).foregroundStyle(MaeveColor.textPrimary)
                }
                .font(MaeveFont.bodyEmphasized)
                if let subtitle { Text(subtitle).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary) }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            accessory.font(MaeveFont.secondary)
        }
        .padding(.horizontal, MaeveSpace.xs)
    }
}

extension SectionHeader where Accessory == EmptyView {
    init(title: String, systemImage: String? = nil, subtitle: String? = nil) {
        self.init(title: title, systemImage: systemImage, subtitle: subtitle) { EmptyView() }
    }
}

/// Thin capsule progress bar (goal rows): `fillMuted` track, `tint` fill, eased with `Motion.gentle`.
struct CapsuleProgress: View {
    var value: Double
    var tint: Color = MaeveColor.accent

    var body: some View {
        Capsule().fill(MaeveColor.fillMuted)
            .overlay(alignment: .leading) {
                GeometryReader { proxy in
                    Capsule().fill(tint).frame(width: max(value > 0 ? 6 : 0, proxy.size.width * min(max(value, 0), 1)))
                }
            }
            .frame(height: 6)
            .animation(Motion.gentle, value: value)
            .accessibilityElement()
            .accessibilityValue(Text(value, format: .percent.precision(.fractionLength(0))))
    }
}

/// `.formStyle(.maeve)`: no grouped-list chrome. Each `Section` becomes a header, a `SoftCard` of rows split by hairlines,
/// and a footer, on `surface`, in a readable column. Toggles become trailing switches and `LabeledContent` puts its value
/// trailing in secondary text. Rows with `.onDelete` lose swipe-to-delete here; keep those in a `List`.
struct MaeveFormStyle: FormStyle {
    var maxWidth: CGFloat = 680

    func makeBody(configuration: Configuration) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MaeveSpace.xl) {
                ForEach(sections: configuration.content) { section in
                    VStack(alignment: .leading, spacing: MaeveSpace.s) {
                        if !section.header.isEmpty {
                            section.header
                                .font(MaeveFont.label)
                                .foregroundStyle(MaeveColor.textSecondary)
                                .textCase(nil)
                                .padding(.horizontal, MaeveSpace.xs)
                        }
                        if !section.content.isEmpty {
                            MaeveFormRows(rows: section.content)
                        }
                        if !section.footer.isEmpty {
                            section.footer
                                .font(MaeveFont.secondary)
                                .foregroundStyle(MaeveColor.textSecondary)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(.horizontal, MaeveSpace.xs)
                        }
                    }
                }
            }
            .padding(.horizontal, MaeveLayout.gutter)
            .padding(.vertical, MaeveSpace.xl)
            .frame(maxWidth: maxWidth, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .scrollContentBackground(.hidden)
        .background { MaeveBackdrop() }
        .toggleStyle(MaeveSwitchToggleStyle())
        .labeledContentStyle(MaeveRowLabeledContentStyle())
        .buttonStyle(MaeveFormButtonStyle())
        .textFieldStyle(MaeveFieldStyle(boxed: false))
        .font(MaeveFont.body)
        .foregroundStyle(MaeveColor.textPrimary)
    }
}

private struct MaeveFormRows: View {
    let rows: SubviewsCollection

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(rows) { row in
                if row.id != rows.first?.id {
                    Rectangle().fill(MaeveColor.hairline).frame(height: 1).padding(.leading, MaeveSpace.l)
                }
                row
                    .padding(.horizontal, MaeveSpace.l)
                    .padding(.vertical, MaeveSpace.m)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .softCard(padding: 0)
    }
}

extension FormStyle where Self == MaeveFormStyle {
    static var maeve: MaeveFormStyle { MaeveFormStyle() }
}

/// Default button inside `.formStyle(.maeve)`: a secondary capsule, or a destructive one for `role: .destructive`.
/// Buttons that set their own style (row buttons use `.pressable`) keep it.
struct MaeveFormButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        CapsuleButtonBody(configuration: configuration, kind: configuration.role == .destructive ? .destructive : .secondary, fullWidth: false)
    }
}

/// Label leading, small switch trailing (the form rows' toggle).
/// Respects `.labelsHidden()` (switch only).
struct MaeveSwitchToggleStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        MaeveSwitchRow(configuration: configuration)
    }
}

private struct MaeveSwitchRow: View {
    let configuration: ToggleStyleConfiguration
    @Environment(\.labelsVisibility) private var labelsVisibility

    var body: some View {
        HStack(spacing: MaeveSpace.m) {
            if labelsVisibility != .hidden {
                configuration.label
                Spacer(minLength: MaeveSpace.s)
                MaeveSwitch(isOn: configuration.$isOn)
            } else {
                MaeveSwitch(isOn: configuration.$isOn)   // the label is hidden on screen, still read by VoiceOver
                    .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.switch).labelsVisibility(.visible) }
            }
        }
    }
}

/// Label leading, value trailing in secondary text.
struct MaeveRowLabeledContentStyle: LabeledContentStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: MaeveSpace.m) {
            configuration.label
            Spacer(minLength: MaeveSpace.s)
            configuration.content
                .foregroundStyle(MaeveColor.textSecondary)
                .multilineTextAlignment(.trailing)
        }
    }
}

/// Wrapping row (capsule button rows, chips): items left to right, wrapping to a new line when the width runs out.
/// `FlowLayout(spacing: 8) { Button("Run now") {}.buttonStyle(.capsule()) … }`
struct FlowLayout: Layout {
    var spacing: CGFloat = MaeveSpace.s
    var lineSpacing: CGFloat = MaeveSpace.s

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(width: proposal.width ?? .infinity, subviews: subviews)
        let width = rows.map { $0.last.map { $0.x + $0.size.width } ?? 0 }.max() ?? 0
        let height = rows.last.map { row in (row.first?.y ?? 0) + (row.map(\.size.height).max() ?? 0) } ?? 0
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var index = 0
        for row in arrange(width: bounds.width, subviews: subviews) {
            for item in row {
                subviews[index].place(at: CGPoint(x: bounds.minX + item.x, y: bounds.minY + item.y), proposal: ProposedViewSize(item.size))
                index += 1
            }
        }
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> [[(x: CGFloat, y: CGFloat, size: CGSize)]] {
        var rows: [[(x: CGFloat, y: CGFloat, size: CGSize)]] = [[]]
        var x: CGFloat = 0, y: CGFloat = 0, lineHeight: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if x > 0, x + size.width > width {
                y += lineHeight + lineSpacing
                x = 0; lineHeight = 0
                rows.append([])
            }
            rows[rows.count - 1].append((x, y, size))
            x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
        return rows
    }
}

extension MaeveLayout {
    /// Side gutter of the tab screens (Goals, Ideas, Library, Settings forms): 24 pt on Mac, 16 pt on iPhone.
    #if os(macOS)
    static let gutter: CGFloat = MaeveSpace.xl
    /// Room kept beside a chat bubble for its hover actions (react, reply, copy, more), so they never cover the text.
    static let bubbleActionsGap: CGFloat = 136
    #else
    static let gutter: CGFloat = MaeveSpace.l
    static let bubbleActionsGap: CGFloat = 64
    #endif
}
