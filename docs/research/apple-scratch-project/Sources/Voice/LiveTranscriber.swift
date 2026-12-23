import AVFoundation
import Observation
import Speech

/// Modern alternative to SFSpeechRecognizer on iOS 26 / macOS 26: on-device SpeechAnalyzer + SpeechTranscriber.
/// Models are downloaded once per locale via AssetInventory. Still needs the microphone permission.
@MainActor
@Observable
final class LiveTranscriber {
    private(set) var volatileText = ""     // latest in-progress hypothesis
    private(set) var finalText = ""        // committed text
    private(set) var isListening = false

    private let engine = AVAudioEngine()
    private var analyzer: SpeechAnalyzer?
    private var input: AsyncStream<AnalyzerInput>.Continuation?
    private var resultsTask: Task<Void, Never>?

    func start(locale: Locale = .current) async throws {
        guard !isListening else { return }
        guard await AVAudioApplication.requestRecordPermission() else { return }

        let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try await request.downloadAndInstall()
        }
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        guard let analyzerFormat = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { return }

        let inputNode = engine.inputNode
        let micFormat = inputNode.outputFormat(forBus: 0)
        guard micFormat.sampleRate > 0, let converter = AVAudioConverter(from: micFormat, to: analyzerFormat) else { return }
        let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
        let ratio = analyzerFormat.sampleRate / micFormat.sampleRate

        // Audio render thread → convert to the analyzer's format → feed the stream.
        inputNode.installTap(onBus: 0, bufferSize: 2048, format: micFormat) { buffer, _ in
            let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 1
            guard let converted = AVAudioPCMBuffer(pcmFormat: analyzerFormat, frameCapacity: capacity) else { return }
            var consumed = false
            var error: NSError?
            converter.convert(to: converted, error: &error) { _, status in
                if consumed { status.pointee = .noDataNow; return nil }
                consumed = true
                status.pointee = .haveData
                return buffer
            }
            if error == nil { continuation.yield(AnalyzerInput(buffer: converted)) }
        }
        engine.prepare()
        try engine.start()
        try await analyzer.start(inputSequence: stream)

        resultsTask = Task { [weak self] in
            do {
                for try await result in transcriber.results {
                    let text = String(result.text.characters)
                    if result.isFinal {
                        self?.finalText += text
                        self?.volatileText = ""
                    } else {
                        self?.volatileText = text
                    }
                }
            } catch {}
        }
        self.analyzer = analyzer
        self.input = continuation
        isListening = true
    }

    func stop() async {
        guard isListening else { return }
        isListening = false
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        input?.finish()
        try? await analyzer?.finalizeAndFinishThroughEndOfInput()
        resultsTask = nil
        analyzer = nil
        input = nil
    }
}
