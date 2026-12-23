import AVFoundation
import Observation
import Speech

/// Push-to-talk with SFSpeechRecognizer: `start()` on press, `stop()` on release; `transcript` updates live.
/// Info.plist: NSMicrophoneUsageDescription + NSSpeechRecognitionUsageDescription (both platforms).
@MainActor
@Observable
final class SpeechRecognizer {
    enum Failure: Error { case denied, unavailable, noInput }

    private(set) var transcript = ""
    private(set) var isListening = false

    private let recognizer = SFSpeechRecognizer()            // device locale; SFSpeechRecognizer(locale:) to pin one
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?

    /// Prompts for Speech Recognition, then Microphone.
    func requestAccess() async -> Bool {
        let speech = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard speech == .authorized else { return false }
        return await AVAudioApplication.requestRecordPermission()
    }

    func start() throws {
        guard !isListening else { return }
        guard let recognizer, recognizer.isAvailable else { throw Failure.unavailable }
        guard SFSpeechRecognizer.authorizationStatus() == .authorized,
              AVAudioApplication.shared.recordPermission == .granted else { throw Failure.denied }

        #if os(iOS)
        let audioSession = AVAudioSession.sharedInstance()
        try audioSession.setCategory(.playAndRecord, mode: .measurement, options: [.duckOthers, .defaultToSpeaker, .allowBluetoothHFP])
        try audioSession.setActive(true, options: .notifyOthersOnDeactivation)
        #endif

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw Failure.noInput }   // simulator without a mic

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition   // private + offline when the locale supports it
        self.request = request
        transcript = ""

        // The tap runs on the audio render thread. `append` is thread-safe; the class just isn't annotated Sendable.
        nonisolated(unsafe) let sink = request
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            sink.append(buffer)
        }
        engine.prepare()
        try engine.start()
        isListening = true

        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            // SFSpeechRecognizer.queue defaults to the main queue, so this handler runs on the main thread.
            MainActor.assumeIsolated {
                guard let self else { return }
                if let result { self.transcript = result.bestTranscription.formattedString }
                if error != nil || result?.isFinal == true { self.finish() }
            }
        }
    }

    /// Mic button released: stop capturing. The final result still arrives through the task handler.
    func stop() {
        guard isListening else { return }
        isListening = false
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        request?.endAudio()
    }

    private func finish() {
        stop()
        task = nil
        request = nil
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
    }
}
