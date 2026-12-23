import AVFoundation
import Observation

/// Read-aloud for assistant messages. Strip Markdown before speaking (see `plainText`).
@MainActor
@Observable
final class ReadAloud: NSObject, AVSpeechSynthesizerDelegate {
    private(set) var isSpeaking = false
    var voice = AVSpeechSynthesisVoice(language: "en-US")        // nil → system default voice
    var rate: Float = AVSpeechUtteranceDefaultSpeechRate

    private let synthesizer = AVSpeechSynthesizer()

    override init() {
        super.init()
        synthesizer.delegate = self
        #if os(iOS)
        synthesizer.usesApplicationAudioSession = false            // let the synthesizer manage its own audio session
        #endif
    }

    func speak(_ markdown: String) {
        stop()
        let utterance = AVSpeechUtterance(string: Self.plainText(markdown))
        utterance.voice = voice
        utterance.rate = rate
        isSpeaking = true
        synthesizer.speak(utterance)
    }

    func stop() {
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        isSpeaking = false
    }

    /// Drops the Markdown punctuation that would otherwise be read out ("asterisk asterisk").
    nonisolated static func plainText(_ markdown: String) -> String {
        markdown
            .replacing(/```[\s\S]*?```/, with: " code block ")
            .replacing(/[*_`#>]+/, with: "")
            .replacing(/\[([^\]]+)\]\([^)]*\)/) { "\($0.output.1)" }
    }

    // MARK: AVSpeechSynthesizerDelegate (not documented to run on main → hop explicitly)

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.isSpeaking = false }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.isSpeaking = false }
    }
}
