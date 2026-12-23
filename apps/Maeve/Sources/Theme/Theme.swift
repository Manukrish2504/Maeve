import SwiftUI

/// App-local theme (SPEC §11): `system | light | dark`, stored in `@AppStorage("theme")`.
enum AppTheme: String, CaseIterable, Identifiable {
    case system, light, dark
    var id: Self { self }
    var title: String { rawValue.capitalized }
    var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
}

extension Color {
    /// Brand blue #006BFD (ARCH L14); also the asset-catalog AccentColor.
    static let brand = Color(red: 0, green: 0x6B / 255, blue: 0xFD / 255)
}

/// Owner bubbles: `ownerBubble` token (tinted brand in light, solid brand in dark), right-aligned. Maeve bubbles: `fillMuted`, left.
/// Radius 20 turns single-line bubbles into full capsules. Bubbles carry no shadow (docs/design/REDESIGN.md).
struct OwnerBubble: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(MaeveFont.body)
            .padding(.horizontal, 14).padding(.vertical, 10)
            .foregroundStyle(MaeveColor.ownerBubbleText)
            .tint(MaeveColor.ownerBubbleText)
            .maeveGlass(.rect(cornerRadius: MaeveRadius.bubble, style: .continuous), tint: MaeveColor.ownerBubble)
    }
}

struct MaeveBubble: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(MaeveFont.body)
            .padding(.horizontal, 14).padding(.vertical, 10)
            .foregroundStyle(MaeveColor.textPrimary)
            .maeveGlass(.rect(cornerRadius: MaeveRadius.bubble, style: .continuous))
    }
}

extension View {
    func ownerBubble() -> some View { modifier(OwnerBubble()) }
    func maeveBubble() -> some View { modifier(MaeveBubble()) }
    /// Legacy name for `softCard()`; existing cards pick up the new chrome through it.
    func cardChrome() -> some View { softCard() }
}

// MARK: - Liquid Glass

extension View {
    /// Apple's Liquid Glass (macOS 26 / iOS 26 and later): the surface bends and blurs what is behind it and catches a rim of light.
    /// `interactive` makes it swell and shimmer under a press. The system flattens it when Reduce Transparency is on.
    func maeveGlass(_ shape: some Shape = .capsule, tint: Color? = nil, interactive: Bool = false) -> some View {
        var glass = Glass.regular
        if let tint { glass = glass.tint(tint) }
        if interactive { glass = glass.interactive() }
        return glassEffect(glass, in: shape)
    }
}

/// The app's backdrop, the same on every page: the surface colour under slow-moving shades of blue, so glass has something to
/// bend. Every instance paints the same window-anchored picture at the same moment, so nested pages line up with no seam.
struct MaeveBackdrop: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        GeometryReader { proxy in
            let frame = proxy.frame(in: .global)
            let page = PageMotion.shared.size
            let size = CGSize(width: max(page.width, frame.maxX, 1), height: max(page.height, frame.maxY, 1))
            // Still on purpose: animating a window-sized mesh cost about a fifth of a core at idle.
            mesh(at: 0)
                .frame(width: size.width, height: size.height)
                .offset(x: -frame.minX, y: -frame.minY)
        }
        .clipped()
        .allowsHitTesting(false)
    }

    /// A 3×3 mesh whose middle points drift on slow sines (a full turn takes about half a minute).
    private func mesh(at time: TimeInterval) -> some View {
        let t = Float(time)
        func drift(_ speed: Float, _ phase: Float) -> Float { 0.12 * sin(t * speed + phase) }
        let dark = scheme == .dark
        let base = dark ? Color(red: 0.086, green: 0.086, blue: 0.094) : .white
        let deep = dark ? Color(red: 0.04, green: 0.16, blue: 0.40) : Color(red: 0.74, green: 0.85, blue: 1.0)
        let mid = dark ? Color(red: 0.06, green: 0.12, blue: 0.28) : Color(red: 0.86, green: 0.92, blue: 1.0)
        let pale = dark ? Color(red: 0.07, green: 0.09, blue: 0.16) : Color(red: 0.94, green: 0.97, blue: 1.0)
        return MeshGradient(width: 3, height: 3, points: [
            [0, 0], [0.5 + drift(0.21, 0), 0], [1, 0],
            [0, 0.5 + drift(0.17, 1)], [0.5 + drift(0.19, 2), 0.5 + drift(0.23, 3)], [1, 0.5 + drift(0.15, 4)],
            [0, 1], [0.5 + drift(0.2, 5), 1], [1, 1],
        ], colors: [
            deep, mid, pale,
            mid, base, mid,
            pale, mid, deep,
        ])
    }
}
