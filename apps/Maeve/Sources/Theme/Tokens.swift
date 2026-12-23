import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// Design tokens (docs/design/REDESIGN.md). Feature files use these, never raw colours or magic numbers.
///
/// Colours live in the `MaeveColor` namespace: `.background(MaeveColor.surface)`, `.foregroundStyle(MaeveColor.textSecondary)`.
/// Each one is a dynamic platform colour, so it follows the window appearance, `.preferredColorScheme` and
/// `.environment(\.colorScheme, …)` without extra code.
nonisolated enum MaeveColor {
    /// Window / chat background.
    static let surface = Color(light: 0xFFFFFF, dark: 0x161618)
    /// Icon rail and chats sidebar.
    static let surfaceRail = Color(light: 0xF6F6F7, dark: 0x1C1C1E)
    /// Cards, composer, panels, the active pill segment.
    static let surfaceRaised = Color(light: 0xFFFFFF, dark: 0x232325)
    /// Maeve bubble, inner summary boxes, secondary buttons, selected rail/sidebar item, pill track.
    static let fillMuted = Color(light: 0xEFEFF1, dark: 0x2C2C2F)
    /// Owner bubble: brand at 14% over surface (light), solid brand (dark).
    static let ownerBubble = Color(light: 0xDCE9FF, dark: 0x006BFD)
    /// Not in the brief's table: the pale backdrop behind the white mascot in `AvatarBadge`.
    static let avatarBackdrop = Color(light: 0xDCE9FF, dark: 0x22406E)
    static let ownerBubbleText = Color(light: 0x0B1F3A, dark: 0xFFFFFF)
    static let textPrimary = Color(light: 0x111113, dark: 0xF2F2F4)
    static let textSecondary = Color(light: 0x6B6B70, dark: 0xA1A1A6)
    static let textTertiary = Color(light: 0x9A9AA0, dark: 0x6E6E73)
    /// 1 pt borders and separators.
    static let hairline = Color(light: 0x000000, lightAlpha: 0.06, dark: 0xFFFFFF, darkAlpha: 0.08)
    /// Interactive accent: primary buttons, send button, focus ring, links, new-messages pill.
    static let accent = Color(light: 0x006BFD, dark: 0x3D8BFF)
    /// Connected dot, success checks.
    static let success = Color(light: 0x22A845, dark: 0x30D158)
    /// Not in the brief's table: the "Reconnecting…" dot.
    static let warning = Color(light: 0xE08600, dark: 0xFFB340)
    /// Error text, destructive buttons.
    static let danger = Color(light: 0xC2334D, dark: 0xFF6B81)
    /// `softShadow()` colour: black 8% (light) / 40% (dark).
    static let shadow = Color(light: 0x000000, lightAlpha: 0.08, dark: 0x000000, darkAlpha: 0.40)
    /// Brand blue #006BFD, the same in both modes (logo, mascot backdrops).
    static let brand = Color(red: 0, green: 0x6B / 255, blue: 0xFD / 255)
}

/// Corner radii.
nonisolated enum MaeveRadius {
    /// Bubbles; a single-line bubble is ≤ 40 pt tall, so radius 20 makes it a full capsule automatically.
    static let bubble: CGFloat = 20
    static let card: CGFloat = 20
    /// Product tiles, image grids.
    static let tile: CGFloat = 16
    /// `innerBox()`, selected sidebar rows.
    static let inner: CGFloat = 12
}

/// The 4 / 8 / 12 / 16 / 24 spacing grid.
nonisolated enum MaeveSpace {
    static let xs: CGFloat = 4
    static let s: CGFloat = 8
    static let m: CGFloat = 12
    static let l: CGFloat = 16
    static let xl: CGFloat = 24
}

/// Fixed layout sizes from the brief.
nonisolated enum MaeveLayout {
    static let railWidth: CGFloat = 64
    static let railItem: CGFloat = 40
    static let sidebarWidth: CGFloat = 260
    static let statusPanelWidth: CGFloat = 320
    /// Mac message column, centred.
    static let messageColumn: CGFloat = 720
    static let composerMinHeight: CGFloat = 48
    static let headerAvatar: CGFloat = 36
    static let panelAvatar: CGFloat = 110
}

/// Typography: SF Pro. Mac uses fixed sizes from the brief; iOS uses text styles so Dynamic Type keeps working.
nonisolated enum MaeveFont {
    #if os(macOS)
    /// Message text: 15 pt Mac / 17 pt iOS.
    static let body = Font.system(size: 15)
    static let bodyEmphasized = Font.system(size: 15, weight: .semibold)
    /// Card titles: 14 pt Mac / 15 pt iOS, semibold.
    static let cardTitle = Font.system(size: 14, weight: .semibold)
    /// Subtitles, row details, reasoning text.
    static let secondary = Font.system(size: 13)
    /// Buttons, pill tabs, name labels.
    static let label = Font.system(size: 13, weight: .semibold)
    /// Centred timestamps, row times: 12 pt.
    static let timestamp = Font.system(size: 12)
    /// Panel / screen titles (the agent name under the big avatar).
    static let title = Font.system(size: 22, weight: .semibold)
    #else
    static let body = Font.body
    static let bodyEmphasized = Font.body.weight(.semibold)
    static let cardTitle = Font.subheadline.weight(.semibold)
    static let secondary = Font.subheadline
    static let label = Font.subheadline.weight(.semibold)
    static let timestamp = Font.caption
    static let title = Font.title2.weight(.semibold)
    #endif
}

extension Color {
    /// A light/dark pair from sRGB hex values, resolved by the platform appearance.
    nonisolated init(light: UInt32, lightAlpha: Double = 1, dark: UInt32, darkAlpha: Double = 1) {
        #if canImport(UIKit)
        self.init(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark ? UIColor(hex: dark, alpha: darkAlpha) : UIColor(hex: light, alpha: lightAlpha)
        })
        #else
        self.init(nsColor: NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? NSColor(hex: dark, alpha: darkAlpha) : NSColor(hex: light, alpha: lightAlpha)
        })
        #endif
    }
}

#if canImport(UIKit)
private extension UIColor {
    nonisolated convenience init(hex: UInt32, alpha: Double) {
        self.init(red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
    }
}
#else
private extension NSColor {
    nonisolated convenience init(hex: UInt32, alpha: Double) {
        self.init(srgbRed: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
    }
}
#endif

extension View {
    /// The soft shadow for cards, the composer and floating chrome (not bubbles). `small` is for elements inside a track.
    func softShadow(small: Bool = false) -> some View {
        shadow(color: MaeveColor.shadow, radius: small ? 4 : 18, x: 0, y: small ? 1 : 6)
    }
}
