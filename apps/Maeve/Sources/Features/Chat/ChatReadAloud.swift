import AVFoundation
import Observation

/// Read-aloud for chat bubbles (SPEC §4.2 "Read aloud", §11 `read_aloud`; APPLE §7.5). Markdown is stripped first so the
/// voice never says "asterisk asterisk". `currentId` is the message being read, for the per-bubble Stop control.
@MainActor
@Observable
final class ChatReadAloud: NSObject, AVSpeechSynthesizerDelegate {
    private(set) var isSpeaking = false
    private(set) var currentId: String?

    private let synthesizer = AVSpeechSynthesizer()

    override init() {
        super.init()
        synthesizer.delegate = self
        #if os(iOS)
        synthesizer.usesApplicationAudioSession = false            // the synthesizer manages its own audio session
        #endif
    }

    /// `voiceIdentifier` = `settings.read_aloud_voice.<platform>` (SPEC §11); `nil` → the system default voice.
    func speak(_ markdown: String, id: String? = nil, voiceIdentifier: String? = nil) {
        stop()
        let text = Self.plainText(markdown).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = voiceIdentifier.flatMap { AVSpeechSynthesisVoice(identifier: $0) }
        currentId = id
        isSpeaking = true
        synthesizer.speak(utterance)
    }

    func stop() {
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        isSpeaking = false
        currentId = nil
    }

    /// Drops the Markdown punctuation that would otherwise be read out.
    nonisolated static func plainText(_ markdown: String) -> String {
        markdown
            .replacing(/```[\s\S]*?```/, with: " code block ")
            .replacing(/!?\[([^\]]+)\]\([^)]*\)/) { "\($0.output.1)" }
            .replacing(/[*_`#>]+/, with: "")
    }

    // MARK: AVSpeechSynthesizerDelegate (not documented to run on main → hop explicitly)

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finished() }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finished() }
    }

    private func finished() {
        isSpeaking = false
        currentId = nil
    }
}
