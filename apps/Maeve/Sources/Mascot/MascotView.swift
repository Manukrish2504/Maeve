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

/// Bundle lookup for the `Mascot/` folder reference (SPEC §10): `<state>.mov` → `<state>.png` → brand glyph.
enum MascotAssets {
    static func url(_ state: MascotState, _ ext: String) -> URL? {
        Bundle.main.url(forResource: state.rawValue, withExtension: ext, subdirectory: "Mascot")
    }

    static func image(_ state: MascotState) -> Image? {
        guard let url = url(state, "png") else { return nil }
        #if canImport(UIKit)
        return UIImage(contentsOfFile: url.path).map { Image(uiImage: $0) }
        #else
        return NSImage(contentsOf: url).map { Image(nsImage: $0) }
        #endif
    }

    /// A still for small avatars: idle ships only as `.mov`, so fall back to the first state that has a `.png`.
    static let avatarStill: Image? = { [MascotState.idle, .working, .needsYou, .celebrate, .thinking].lazy.compactMap { image($0) }.first }()

    /// `manifest.json` (SPEC §10 contract); unknown keys are ignored. `nil` when the pipeline has not run.
    static let manifest: MascotManifest? = {
        guard let url = Bundle.main.url(forResource: "manifest", withExtension: "json", subdirectory: "Mascot"),
              let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(MascotManifest.self, from: data)
    }()
}

nonisolated struct MascotManifest: Decodable, Sendable {
    struct StateInfo: Decodable, Sendable {
        var mov: Bool?
        var webm: Bool?
        var png: Bool?
        var loop: Bool?
        var durationS: Double?

        private enum CodingKeys: String, CodingKey { case mov, webm, png, loop, durationS = "duration_s" }
    }

    var avatar: String?
    var states: [String: StateInfo]?
    var alternates: [String]?
}

/// Two `AVPlayerLayer`s on one transparent view. The incoming HEVC-alpha clip loads on the inactive player and the
/// opacities swap **atomically** once its layer `isReadyForDisplay` — no crossfade (SPEC D3: overlapping transparent
/// frames show two mascots). `AVPlayerLooper` makes loops gapless.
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
            playerLayer.pixelBufferAttributes = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]   // keep alpha
            playerLayer.opacity = index == 0 ? 1 : 0
            #if os(macOS)
            playerLayer.autoresizingMask = [.layerWidthSizable, .layerHeightSizable]   // follow the view: `layout()` is not called on every resize
            #endif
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

    func play(_ url: URL) {
        guard url != currentURL else { return }
        currentURL = url
        let next = 1 - active
        loopers[next]?.disableLooping()
        players[next].removeAllItems()
        loopers[next] = AVPlayerLooper(player: players[next], templateItem: AVPlayerItem(url: url))
        players[next].play()
        readyObservation = playerLayers[next].observe(\.isReadyForDisplay, options: [.initial, .new]) { [weak self] playerLayer, _ in
            guard playerLayer.isReadyForDisplay else { return }
            Task { @MainActor in self?.swap(to: next) }
        }
    }

    private func swap(to next: Int) {
        guard next != active else { return }
        readyObservation = nil
        let previous = active
        active = next
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        playerLayers[next].opacity = 1
        playerLayers[previous].opacity = 0
        CATransaction.commit()
        players[previous].pause()
        loopers[previous]?.disableLooping()
        loopers[previous] = nil
        players[previous].removeAllItems()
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

/// The mascot (SPEC §10, ARCH §Mascot assets). Plays `<state>.mov` when present, else `<state>.png`, else the brand glyph.
/// Stills move by the clock (a slow breath; `working` runs in place), never by an implicit repeating animation: that one
/// also captured the view's position and swept the mascot sideways out of its frame.
/// `celebrate` is a counter: each bump shows the celebrate render once, then returns to `state`. Reduced motion → no movement.
struct MascotView: View {
    var state: MascotState
    var celebrate = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var celebrating = false
    @State private var celebrateTask: Task<Void, Never>?

    private var shown: MascotState { celebrating ? .celebrate : state }
    private var running: Bool { shown == .working }

    var body: some View {
        ZStack {
            if !reduceMotion, let clip = MascotAssets.url(shown, "mov") {
                MascotPlayer(clip: clip)
            } else if let still = MascotAssets.image(shown) {
                // running: a quick hop with a lean, scaled down a little so the hop stays inside the frame
                motion(period: running ? 0.34 : 2.8) { wave in
                    still.resizable().scaledToFit()
                        .scaleEffect(running ? 0.86 : 1)
                        .rotationEffect(.degrees(running ? 7 * wave : 0))
                        .offset(y: running ? 1 - 2.5 * abs(wave) : -1 - wave)
                        .scaleEffect(celebrating ? 1.08 : 1)
                }
            } else {
                motion(period: state != .idle ? 2.8 : nil) { wave in
                    Image("Glyph").resizable().scaledToFit().opacity(state != .idle && !reduceMotion ? 0.8 + 0.2 * wave : 1)
                }
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .animation(.spring(duration: 0.4), value: celebrating)
        .onChange(of: celebrate) { _, _ in playCelebrate() }
        .accessibilityLabel(Text(accessibilityText))
    }

    /// `content(wave)` with wave swinging -1...1 over `period` seconds; the rest pose when there is no period or motion is reduced.
    @ViewBuilder private func motion<V: View>(period: Double?, @ViewBuilder _ content: @escaping (Double) -> V) -> some View {
        if let period, !reduceMotion {
            TimelineView(.animation(minimumInterval: 1.0 / 30)) { context in
                content(sin(context.date.timeIntervalSinceReferenceDate * 2 * .pi / period))
            }
        } else {
            content(running ? 0 : -1)   // the rest pose: no lean, no lift
        }
    }

    private var accessibilityText: String {
        switch shown {
        case .idle: "Maeve is idle"
        case .thinking: "Maeve is thinking"
        case .working: "Maeve is working"
        case .needsYou: "Maeve needs you"
        case .celebrate: "Maeve is celebrating"
        case .unknown: "Maeve"
        }
    }

    private func playCelebrate() {
        guard !reduceMotion, MascotAssets.url(.celebrate, "mov") != nil || MascotAssets.url(.celebrate, "png") != nil else { return }
        celebrateTask?.cancel()
        celebrating = true
        celebrateTask = Task {
            try? await Task.sleep(for: .seconds(1.8))
            if !Task.isCancelled { celebrating = false }
        }
    }
}
