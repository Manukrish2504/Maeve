import AVFoundation
import SwiftUI
#if canImport(UIKit)
import UIKit
typealias PlatformView = UIView
typealias PlatformViewRepresentable = UIViewRepresentable
#else
import AppKit
typealias PlatformView = NSView
typealias PlatformViewRepresentable = NSViewRepresentable
#endif

enum MascotState: String, CaseIterable, Sendable {
    case idle, thinking, working, celebrate
    case needsYou = "needs_you"
}

/// Two AVPlayerLayers on one transparent view. The incoming clip starts hidden and fades in only once its layer
/// reports `isReadyForDisplay`, so a state change never shows a blank frame. Clips are HEVC-with-alpha `.mov` files.
final class MascotHostView: PlatformView {
    private let playerLayers = [AVPlayerLayer(), AVPlayerLayer()]
    private let players = [AVQueuePlayer(), AVQueuePlayer()]
    private var loopers: [AVPlayerLooper?] = [nil, nil]
    private var active = 0
    private var readyObservation: NSKeyValueObservation?
    private(set) var currentURL: URL?

    override init(frame: CGRect) {
        super.init(frame: frame)
        #if os(macOS)
        wantsLayer = true
        layer?.backgroundColor = .clear
        #else
        backgroundColor = .clear
        isOpaque = false
        #endif
        for (index, playerLayer) in playerLayers.enumerated() {
            playerLayer.player = players[index]
            playerLayer.videoGravity = .resizeAspect
            playerLayer.pixelBufferAttributes = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]  // keep the alpha channel
            playerLayer.opacity = index == 0 ? 1 : 0
            hostLayer.addSublayer(playerLayer)
        }
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    private var hostLayer: CALayer {
        #if os(macOS)
        return layer!
        #else
        return layer
        #endif
    }

    #if os(macOS)
    override func layout() { super.layout(); layoutPlayerLayers() }
    #else
    override func layoutSubviews() { super.layoutSubviews(); layoutPlayerLayers() }
    #endif

    private func layoutPlayerLayers() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for playerLayer in playerLayers { playerLayer.frame = bounds }
        CATransaction.commit()
    }

    func play(_ url: URL, crossfade duration: TimeInterval = 0.35) {
        guard url != currentURL else { return }
        currentURL = url
        let next = 1 - active
        loopers[next]?.disableLooping()
        players[next].removeAllItems()
        loopers[next] = AVPlayerLooper(player: players[next], templateItem: AVPlayerItem(url: url))
        players[next].play()
        readyObservation = playerLayers[next].observe(\.isReadyForDisplay, options: [.initial, .new]) { [weak self] playerLayer, _ in
            guard playerLayer.isReadyForDisplay else { return }
            Task { @MainActor in self?.crossfade(to: next, duration: duration) }
        }
    }

    private func crossfade(to next: Int, duration: TimeInterval) {
        guard next != active else { return }
        readyObservation = nil
        let previous = active
        active = next
        CATransaction.begin()
        CATransaction.setAnimationDuration(duration)
        CATransaction.setCompletionBlock { [weak self] in
            guard let self, self.active == next else { return }
            self.players[previous].pause()
            self.loopers[previous]?.disableLooping()
            self.loopers[previous] = nil
            self.players[previous].removeAllItems()
        }
        playerLayers[next].opacity = 1
        playerLayers[previous].opacity = 0
        CATransaction.commit()
    }
}

struct MascotPlayer: PlatformViewRepresentable {
    let clip: URL

    #if canImport(UIKit)
    func makeUIView(context: Context) -> MascotHostView { MascotHostView(frame: .zero) }
    func updateUIView(_ view: MascotHostView, context: Context) { view.play(clip) }
    #else
    func makeNSView(context: Context) -> MascotHostView { MascotHostView(frame: .zero) }
    func updateNSView(_ view: MascotHostView, context: Context) { view.play(clip) }
    #endif
}

/// Header avatar: plays `Resources/Mascot/<state>.mov` when present, otherwise the brand glyph.
struct MascotAvatar: View {
    let state: MascotState

    var body: some View {
        if let clip = Bundle.main.url(forResource: state.rawValue, withExtension: "mov") {
            MascotPlayer(clip: clip)
        } else {
            Image("Glyph")
                .resizable()
                .scaledToFit()
                .symbolEffect(.pulse, isActive: state != .idle)
        }
    }
}
