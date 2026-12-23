import AVFoundation
import Observation
import Speech

/// Composer dictation (SPEC §4.3: tap to start / Stop / Cancel). `SFSpeechRecognizer` + `AVAudioEngine`, the verified
/// APPLE §7.3 snippet: `start()` begins capturing, `transcript` updates live, `stop()` ends audio and the final result
/// still arrives through the task handler. Info.plist carries the microphone and speech-recognition strings.
@MainActor
@Observable
final class ChatDictation {
    enum Failure: Error { case denied, unavailable, noInput }

    private(set) var transcript = ""
    private(set) var isListening = false

    private let recognizer = SFSpeechRecognizer()            // device locale
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?

    /// Prompts for Speech Recognition, then Microphone.
    func requestAccess() async -> Bool {
        let speech = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { @Sendable status in continuation.resume(returning: status) }   // replies on a TCC queue, not main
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

        guard CallListener.inputAvailable else { throw Failure.noInput }
        let input = engine.inputNode
        let hardware = input.inputFormat(forBus: 0), format = input.outputFormat(forBus: 0)
        guard hardware.sampleRate > 0, hardware.channelCount > 0, format.sampleRate > 0, format.channelCount > 0 else { throw Failure.noInput }   // simulator without a mic

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        request.addsPunctuation = true
        self.request = request
        transcript = ""

        // The tap runs on the audio render thread: the block is built nonisolated (a closure written here would be MainActor-isolated
        // and trap on the render thread). nil format = the bus format: no mismatch exception.
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: nil, block: Self.tap(request))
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

    /// Stop (commit) or Cancel: stop capturing; the final result still arrives through the task handler.
    func stop() {
        guard isListening else { return }
        isListening = false
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        request?.endAudio()
    }

    nonisolated private static func tap(_ request: SFSpeechAudioBufferRecognitionRequest) -> AVAudioNodeTapBlock {
        nonisolated(unsafe) let sink = request   // `append` is thread-safe; the class just isn't annotated Sendable
        return { buffer, _ in sink.append(buffer) }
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
