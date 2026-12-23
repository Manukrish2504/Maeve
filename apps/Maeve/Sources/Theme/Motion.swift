import SwiftUI

/// Motion tokens (docs/design/REDESIGN.md → Motion). Every animated component also checks
/// `@Environment(\.accessibilityReduceMotion)`; use `Motion.respecting(reduceMotion, …)` for your own.
nonisolated enum Motion {
    /// Sends, presses, toggles, the pill-tab slide, the composer button morph.
    static let snappy = Animation.spring(response: 0.32, dampingFraction: 0.86)
    /// Appear and disappear.
    static let gentle = Animation.easeOut(duration: 0.2)
    /// Pill-tab label expansion.
    static let label = Animation.easeInOut(duration: 0.2)
    /// The outgoing reasoning phrase exits upward.
    static let exit = Animation.easeOut(duration: 0.14)

    /// New message rows: fade in and rise 8 pt over 0.2 s easeOut. Only for rows that arrive live, never history/replay.
    static var appear: AnyTransition {
        .asymmetric(insertion: .opacity.combined(with: .offset(y: 8)), removal: .opacity).animation(gentle)
    }
    /// Reduce Motion stand-in for `appear`.
    static var fade: AnyTransition { .opacity.animation(gentle) }
    static func appear(reduceMotion: Bool) -> AnyTransition { reduceMotion ? fade : appear }

    /// `nil` when Reduce Motion is on, so position/scale changes snap while colour changes still happen.
    static func respecting(_ reduceMotion: Bool, _ animation: Animation = snappy) -> Animation? { reduceMotion ? nil : animation }

    // MARK: Timings the components share

    static let pressScale: CGFloat = 0.97
    /// ReasoningText: phrase cycle, per-character stagger, shimmer sweep period.
    static let phraseInterval: TimeInterval = 1.8
    static let charStagger: TimeInterval = 0.025
    static let shimmerPeriod: TimeInterval = 2.2
    static let thinkingPhrases = ["Thinking", "Reading the context", "Connecting the details", "Forming a response"]
    /// StreamingText: per-word fade and the stagger between words of the same delta.
    static let wordFade: TimeInterval = 0.15
    static let wordStagger: TimeInterval = 0.04
    /// WaveformBars: one half-cycle (0.55 → 1) and the per-bar delay.
    static let waveHalfPeriod: TimeInterval = 1.1
    static let waveBarDelay: TimeInterval = 0.015
}
