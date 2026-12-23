import AVFoundation
import Foundation
import Observation
import Speech

/// Hands audio from the render thread to whichever recognition request is current. Swapping the request starts a new
/// segment without touching the engine or its tap; `nil` drops audio (the mic stays open while Maeve speaks).
nonisolated final class AudioSink: @unchecked Sendable {
    private let lock = NSLock()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var lastBuffer = Date.distantPast

    func set(_ request: SFSpeechAudioBufferRecognitionRequest?) {
        lock.lock(); self.request = request; lock.unlock()
    }

    /// The tap block, built outside any actor: a closure written inside a @MainActor method inherits MainActor isolation, and the
    /// render thread calling it trips Swift's runtime isolation check (SIGTRAP in `dispatch_assert_queue`).
    func tapBlock() -> AVAudioNodeTapBlock { { [self] buffer, _ in append(buffer) } }

    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock(); let request = self.request; lastBuffer = .now; lock.unlock()
        request?.append(buffer)
    }

    /// When the input last delivered audio (also while held): the input-timeout watchdog reads it.
    var lastBufferAt: Date { lock.lock(); defer { lock.unlock() }; return lastBuffer }
}

nonisolated enum CallFailure: LocalizedError {
    case denied, unavailable, noInput

    var errorDescription: String? {
        switch self {
        case .denied: "Allow the microphone and speech recognition in Settings to talk to Maeve."
        case .unavailable: "Speech recognition is not available right now."
        case .noInput: "Mic unavailable — retrying…"
        }
    }
}

/// Continuous `SFSpeechRecognizer` for call mode (SPEC §4.22; APPLE §7.3 pattern). The engine runs for the whole call;
/// every segment is its own request, so the live transcript resets after each send and no request runs long enough to hit
/// the server-side cap. On-device recognition when the locale supports it.
@MainActor
@Observable
final class CallListener {
    private(set) var transcript = ""
    private(set) var lastResultAt = Date.distantPast
    /// The engine is running (mic open).
    private(set) var isListening = false
    /// Audio is being dropped (Maeve is speaking).
    private(set) var isHeld = false
    /// No audio from the input for `inputTimeout` (simulator, unplugged mic, a device that stalled): the call shows "Mic unavailable" and
    /// restarts the engine instead of giving up.
    private(set) var micUnavailable = false
    static let inputTimeout: TimeInterval = 4
    private var engineStartedAt = Date.distantPast
    private var observers: [NSObjectProtocol] = []

    private let recognizer = SFSpeechRecognizer()
    private let engine = AVAudioEngine()
    private let sink = AudioSink()
    private var current: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    /// Text carried over when a request ended on its own before the pause committed it.
    private var carried = ""

    /// Prompts for Speech Recognition, then Microphone (APPLE §7.3).
    func requestAccess() async -> Bool {
        let speech = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { @Sendable status in continuation.resume(returning: status) }   // replies on a TCC queue, not main
        }
        guard speech == .authorized else { return false }
        return await AVAudioApplication.requestRecordPermission()
    }

    func start() throws {
        guard !isListening else { return }
        guard let recognizer, recognizer.isAvailable else { throw CallFailure.unavailable }
        guard SFSpeechRecognizer.authorizationStatus() == .authorized, AVAudioApplication.shared.recordPermission == .granted else {
            throw CallFailure.denied
        }
        #if os(iOS)
        let audioSession = AVAudioSession.sharedInstance()
        // voiceChat: echo cancellation, so Maeve's own voice from the speaker is not transcribed
        try audioSession.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP, .duckOthers])
        try audioSession.setActive(true, options: .notifyOthersOnDeactivation)
        #endif
        try startEngine()
        isListening = true
        isHeld = false
        micUnavailable = false
        observe()
        beginSegment()
    }

    /// A microphone exists right now (no input → `noInput`, never an engine exception).
    static var inputAvailable: Bool {
        #if os(iOS)
        AVAudioSession.sharedInstance().isInputAvailable
        #else
        AVCaptureDevice.default(for: .audio) != nil
        #endif
    }

    private func startEngine() throws {
        guard Self.inputAvailable else { throw CallFailure.noInput }
        let input = engine.inputNode
        let hardware = input.inputFormat(forBus: 0), output = input.outputFormat(forBus: 0)
        guard hardware.sampleRate > 0, hardware.channelCount > 0, output.sampleRate > 0, output.channelCount > 0 else { throw CallFailure.noInput }   // simulator without a mic
        input.removeTap(onBus: 0)
        // `format: nil` = the bus's own format, so a format change between query and start cannot raise an engine exception
        input.installTap(onBus: 0, bufferSize: 1024, format: nil, block: sink.tapBlock())   // render thread
        engine.prepare()
        engineStartedAt = .now
        try engine.start()
    }

    /// After an interruption, a route/device change or an input timeout: rebuild the tap and start again. A failure leaves
    /// `micUnavailable` set and the next watchdog tick tries again.
    func restartEngine() {
        guard isListening else { return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        engine.reset()
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(true, options: .notifyOthersOnDeactivation)
        #endif
        do {
            try startEngine()
            if !isHeld { beginSegment() }
        } catch {
            engineStartedAt = .now
            micUnavailable = true
        }
    }

    /// Input-timeout watchdog (called by the call's ticker): audio flowing clears the flag; none for `inputTimeout` sets it and restarts.
    func checkInput(now: Date = .now) {
        guard isListening else { return }
        let sinceAudio = now.timeIntervalSince(sink.lastBufferAt)
        if sinceAudio < 1 { micUnavailable = false; return }
        guard now.timeIntervalSince(engineStartedAt) > Self.inputTimeout, sinceAudio > Self.inputTimeout else { return }
        micUnavailable = true
        restartEngine()
    }

    /// Engine configuration changes (Mac default input switched, AirPods connected) and, on iOS, interruptions (a phone call, Siri)
    /// and media-server resets all stop the engine: restart it.
    private func observe() {
        guard observers.isEmpty else { return }
        let center = NotificationCenter.default
        let restart: @Sendable (Notification) -> Void = { [weak self] _ in Task { @MainActor in self?.restartEngine() } }
        observers.append(center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main, using: restart))
        #if os(iOS)
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            let ended = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.ended.rawValue
            if ended { Task { @MainActor in self?.restartEngine() } }
        })
        observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main, using: restart))
        #endif
    }

    func stop() {
        guard isListening else { return }
        isListening = false
        micUnavailable = false
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers = []
        endSegment()
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        transcript = ""
        carried = ""
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
    }

    /// Maeve is speaking: recognise nothing until `resume()` so her voice is never sent back as a message.
    func hold() {
        guard isListening, !isHeld else { return }
        isHeld = true
        endSegment()
        transcript = ""
        carried = ""
    }

    func resume() {
        guard isListening, isHeld else { return }
        isHeld = false
        beginSegment()
    }

    /// Commits the current segment: returns its text and starts a fresh one.
    func take() -> String {
        let text = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        transcript = ""
        carried = ""
        if isListening, !isHeld { beginSegment() }
        return text
    }

    private func endSegment() {
        sink.set(nil)
        current?.endAudio()
        task?.cancel()
        current = nil
        task = nil
    }

    private func beginSegment() {
        endSegment()
        guard let recognizer else { return }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        request.taskHint = .dictation
        request.addsPunctuation = true
        current = request
        sink.set(request)
        nonisolated(unsafe) let started = request
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            // SFSpeechRecognizer.queue defaults to the main queue (APPLE §7.3).
            MainActor.assumeIsolated {
                guard let self, self.current === started else { return }   // a segment we already replaced
                if let result {
                    let text = result.bestTranscription.formattedString
                    self.transcript = self.carried.isEmpty ? text : self.carried + " " + text
                    self.lastResultAt = .now
                }
                if let error { NSLog("MAEVECALL recognition error: %@", String(describing: error)) }
                if error != nil || result?.isFinal == true {
                    // The request ended on its own (silence, on-device limits): keep the text for the pause check, start a new one.
                    self.carried = self.transcript
                    Task {
                        try? await Task.sleep(for: .milliseconds(300))
                        if self.current === started, self.isListening, !self.isHeld { self.beginSegment() }
                    }
                }
            }
        }
    }
}

/// Read-aloud for the call (APPLE §7.5): utterances queue, so consecutive bubbles play back to back; `onIdle` fires when
/// the queue drains so the listener can resume.
@MainActor
@Observable
final class CallVoice: NSObject, AVSpeechSynthesizerDelegate {
    private(set) var isSpeaking = false
    /// `settings.read_aloud_voice.<platform>` (SPEC §11); `nil` → the system default voice.
    var voiceIdentifier: String?
    var onIdle: (@MainActor () -> Void)?

    private let synthesizer = AVSpeechSynthesizer()
    /// Utterances queued and not yet finished: the mic stays held until the last one ends (the synthesizer reports
    /// `isSpeaking == false` for a moment between queued utterances, which used to reopen the mic mid-reading).
    private var queued = 0

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func speak(_ markdown: String) {
        let text = Self.plainText(markdown).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        #if os(macOS)
        if Kokoro.available, voiceIdentifier == nil {   // a voice picked in Settings → Voice still wins
            isSpeaking = true
            kokoroQueue.append(text)
            if kokoro == nil { nextKokoro() }
            return
        }
        #endif
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = voiceIdentifier.flatMap { AVSpeechSynthesisVoice(identifier: $0) }
        isSpeaking = true
        queued += 1
        synthesizer.speak(utterance)
    }

    #if os(macOS)
    private var kokoro: Process?
    private var kokoroQueue: [String] = []

    /// One Kokoro process per bubble, one at a time; when the queue drains the mic reopens (`finished`).
    private func nextKokoro() {
        guard !kokoroQueue.isEmpty else { kokoro = nil; queued = 0; isSpeaking = false; onIdle?(); return }
        let text = kokoroQueue.removeFirst()
        let process = Process(), input = Pipe()
        process.executableURL = Kokoro.python
        process.arguments = ["-c", Kokoro.script, Kokoro.data.path]
        process.standardInput = input
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { [weak self] done in
            Task { @MainActor in if let self, self.kokoro === done { self.nextKokoro() } }
        }
        do { try process.run() } catch { NSLog("MAEVECALL kokoro failed: %@", String(describing: error)); kokoro = nil; nextKokoro(); return }
        kokoro = process
        input.fileHandleForWriting.write(Data(text.utf8))
        try? input.fileHandleForWriting.close()
    }
    #endif

    func stop() {
        #if os(macOS)
        kokoroQueue = []
        let running = kokoro
        kokoro = nil   // so its termination handler does not start the next one
        running?.terminate()
        #endif
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        queued = 0
        isSpeaking = false
    }

    /// Drops the Markdown punctuation that would otherwise be read out ("asterisk asterisk").
    nonisolated static func plainText(_ markdown: String) -> String {
        markdown
            .replacing(/```[\s\S]*?```/, with: " code block ")
            .replacing(/[*_`#>]+/, with: "")
            .replacing(/!?\[([^\]]+)\]\([^)]*\)/) { "\($0.output.1)" }
    }

    // MARK: AVSpeechSynthesizerDelegate (not documented to run on main → hop explicitly)

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finished() }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finished() }
    }

    private func finished() {
        queued = max(0, queued - 1)
        guard queued == 0 else { return }   // more utterances queued
        isSpeaking = false
        onIdle?()
    }
}

/// One voice call (SPEC §4.22): listens continuously, sends a segment once the owner pauses > 1.2 s, holds the mic while
/// Maeve speaks, reads her completed bubbles, and builds the app-local summary card at the end.
@MainActor
@Observable
final class CallSession {
    static let pause: TimeInterval = 1.2

    let listener = CallListener()
    let voice = CallVoice()
    let startedAt = Date.now
    var threadId = "main"
    /// Message ids present when the call began: only later messages are read aloud and counted.
    var baseline: Set<String> = []
    private(set) var muted = false
    private(set) var speakerMuted = false
    var error: String?
    /// The mic could not start (no input, engine error): retried every few seconds instead of ending the call. Denied is final.
    private var retryListening = false
    private var lastListenAttempt = Date.distantPast
    private static let micMessage = CallFailure.noInput.localizedDescription
    var onSegment: (@MainActor (String) -> Void)?
    private var spoken: Set<String> = []

    /// Said during this call: not in the baseline AND created after the call began, so history that loads late (the thread was
    /// not fetched yet when the call opened) is never read aloud — and then heard by the mic and sent back as the owner's words.
    func isNew(_ message: Message) -> Bool {
        !baseline.contains(message.id) && message.createdAt >= startedAt.addingTimeInterval(-2)
    }
    private var ticker: Task<Void, Never>?

    func start(voiceIdentifier: String?) async {
        voice.voiceIdentifier = voiceIdentifier
        voice.onIdle = { [weak self] in
            guard let self, !self.muted else { return }
            self.listener.resume()
        }
        guard await listener.requestAccess() else { error = CallFailure.denied.localizedDescription; return }
        listen()
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(200))
                self?.tick()
            }
        }
    }

    private func listen() {
        lastListenAttempt = .now
        do {
            try listener.start()
            error = nil
            retryListening = false
        } catch CallFailure.denied {
            self.error = CallFailure.denied.localizedDescription
            retryListening = false
        } catch {
            self.error = Self.micMessage   // no abort on a missing or timed-out input: say so and retry
            retryListening = true
        }
    }

    /// The pause check: text, no result for > 1.2 s, and Maeve not talking → send. Also the mic watchdog and start retries.
    private func tick() {
        if !muted {
            if retryListening, !listener.isListening, Date.now.timeIntervalSince(lastListenAttempt) > 3 { listen() }
            listener.checkInput()
            if listener.micUnavailable { error = Self.micMessage } else if error == Self.micMessage, listener.isListening { error = nil }
        }
        guard !listener.transcript.isEmpty, !voice.isSpeaking, Date.now.timeIntervalSince(listener.lastResultAt) > Self.pause else { return }
        let text = listener.take()
        if !text.isEmpty { onSegment?(text) }
    }

    /// Mute stops listening (mic off); unmute starts again (`voice_toggle_mute`).
    func setMuted(_ on: Bool) {
        muted = on
        if on, error == Self.micMessage { error = nil }
        if on { listener.stop() } else if !voice.isSpeaking { listen() } else { listen(); listener.hold() }
    }

    /// Speaker mute stops playback and skips reading until it is turned back on (`voice_toggle_speaker_mute`).
    func setSpeakerMuted(_ on: Bool) {
        speakerMuted = on
        if on { voice.stop() }
    }

    /// A completed Maeve bubble from this call: read it once, holding the mic while she speaks.
    func read(_ message: Message) {
        guard spoken.insert(message.id).inserted, !speakerMuted else { return }
        listener.hold()
        voice.speak(message.text)
    }

    func end() {
        ticker?.cancel()
        ticker = nil
        voice.stop()
        listener.stop()
    }

    /// "Call · 4 min · 3 messages" — a `status` card that lives only in this app (never sent to the server).
    func summary(messageCount: Int) -> Message {
        let seconds = Int(Date.now.timeIntervalSince(startedAt))
        let duration = seconds < 60 ? "\(seconds) s" : "\(seconds / 60) min"
        let count = messageCount == 1 ? "1 message" : "\(messageCount) messages"
        let card = StatusCard(level: .info, title: "Call · \(duration) · \(count)", body: nil, ref: nil, actions: [])
        return Message(id: "local-call-\(UUID().uuidString.lowercased())", threadId: threadId, role: .system, via: .app, text: "", cards: [.status(card)],
                       attachments: [], replyTo: nil, reaction: nil, sources: [], status: .complete, error: nil, turnId: nil, clientId: nil, intent: nil,
                       createdAt: .now, completedAt: .now)
    }
}

#if os(macOS)
/// The Kokoro neural voice the Ava plugin already downloaded (~/.cache/ava: venv + model). Missing → the system voice.
/// ponytail: borrows Ava's install and starts Python per reply (~1 s before the first word); bundle the model and keep one
/// warm process if that delay matters, or to have it on iPhone.
nonisolated enum Kokoro {
    static let data = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".cache/ava")
    static let python = data.appending(path: "venv/bin/python")
    static var available: Bool {
        ["ready", "venv/bin/python", "kokoro-v1.0.onnx", "voices-v1.0.bin"].allSatisfy { FileManager.default.fileExists(atPath: data.appending(path: $0).path) }
    }
    /// Sentence by sentence: the next one is synthesized while the current one plays. SIGTERM (stop, end call) cuts the audio too.
    static let script = """
    import re, signal, subprocess, sys, tempfile, wave
    import numpy as np
    from kokoro_onnx import Kokoro
    data = sys.argv[1]
    player = None
    def quit(*_):
        if player: player.kill()
        sys.exit(0)
    signal.signal(signal.SIGTERM, quit)
    kokoro = Kokoro(f"{data}/kokoro-v1.0.onnx", f"{data}/voices-v1.0.bin")
    out = tempfile.mkdtemp()
    for i, sentence in enumerate(s for s in re.split(r"(?<=[a-z0-9][.!?])\\s+", sys.stdin.read().strip()) if s):
        samples, rate = kokoro.create(sentence, voice="af_heart", speed=1.0, lang="en-us")
        path = f"{out}/{i % 2}.wav"
        with wave.open(path, "wb") as f:
            f.setnchannels(1); f.setsampwidth(2); f.setframerate(rate)
            f.writeframes((np.clip(samples, -1, 1) * 32767).astype(np.int16).tobytes())
        if player: player.wait()
        player = subprocess.Popen(["afplay", path])
    if player: player.wait()
    """
}
#endif
