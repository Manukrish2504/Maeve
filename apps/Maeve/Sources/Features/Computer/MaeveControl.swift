#if os(macOS)
import AppKit
import ApplicationServices
import AVFoundation
import Carbon.HIToolbox
import SwiftUI

// SPEC §4.23b Maeve Control: Maeve over any app.
// Double ⌘ by default (or double ⌥, double ⌃, ⌥Space: ControlTrigger): double-tap to type; double-tap and keep holding to talk
// (sent when you let go, the reply is read aloud). ⌥Space: tap to type, hold to talk. The bar is a non-activating panel at the bottom
// of the main screen, so the app in front keeps focus and stays what Maeve sees. Text selected in that app goes along ("rewrite this").
// "Show Maeve how" records the owner's clicks and shortcuts (Core screenshots each) for her to learn as a skill. ControlPointer rings on
// the real screen where she acts and circles what she points at, and in guide mode it waits for the owner's click.

/// A borderless panel that can take typing without activating Maeve. Its bottom edge stays 72 pt above the Dock and it stays centred:
/// AppKit keeps a window's top edge when SwiftUI resizes it, which would push the bar down behind the Dock as a reply comes in.
private final class KeyPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override func setFrame(_ frameRect: NSRect, display flag: Bool) { super.setFrame(pinned(frameRect), display: flag) }
    override func setFrame(_ frameRect: NSRect, display flag: Bool, animate: Bool) { super.setFrame(pinned(frameRect), display: flag, animate: animate) }

    private func pinned(_ frame: NSRect) -> NSRect {
        guard let screen = NSScreen.screens.first else { return frame }
        var frame = frame
        frame.origin = CGPoint(x: screen.frame.midX - frame.width / 2, y: screen.visibleFrame.minY + 72)
        return frame
    }
}

nonisolated struct RecordingStepBody: Encodable, Sendable {
    var kind: String
    var x: Double?
    var y: Double?
    var keys: String?
    var app: String?
}
nonisolated struct RecordingId: Decodable, Sendable { var id: String }

nonisolated extension APIClient {
    func recordingStart() async throws -> RecordingId { try await send("POST", "/api/computer/recording") }
    func recordingStep(_ id: String, _ step: RecordingStepBody) async throws {
        struct Count: Decodable { var steps: Int }
        let _: Count = try await send("POST", "/api/computer/recording/\(id)/step", body: step)
    }
    func recordingCancel(_ id: String) async throws {
        struct Ok: Decodable { var ok: Bool }
        let _: Ok = try await send("DELETE", "/api/computer/recording/\(id)")
    }
}

/// What opens Maeve Control (Settings → Permissions, onboarding). A double tap of a modifier alone; or ⌥Space.
enum ControlTrigger: String, CaseIterable, Identifiable {
    case doubleCommand, doubleOption, doubleControl, optionSpace
    var id: String { rawValue }
    var modifier: NSEvent.ModifierFlags? {
        switch self {
        case .doubleCommand: .command
        case .doubleOption: .option
        case .doubleControl: .control
        case .optionSpace: nil
        }
    }
    var symbol: String { switch self { case .doubleCommand: "⌘"; case .doubleOption: "⌥"; case .doubleControl: "⌃"; case .optionSpace: "⌥Space" } }
    var label: String { modifier == nil ? symbol : "Double \(symbol)" }
    /// One line on how to use it.
    var howTo: String {
        modifier == nil ? "Tap ⌥Space to type to her over any app; hold it to talk and let go to send."
            : "Double-tap \(symbol) to type to her over any app. Double-tap and keep holding to talk; let go to send."
    }
}

@MainActor
@Observable
final class MaeveControl {
    static let shared = MaeveControl()
    /// This session's own side chat (SPEC §4.23b): main only gets a card that opens it. Every opening of the bar is a new
    /// session: its first message creates the chat, and follow-ups while the bar stays open go to the same one.
    private(set) var threadId: String?
    let listener = CallListener()
    let voice = CallVoice()
    let camera = ControlCamera()
    private(set) var hotKeyLabel = "⌥Space"
    var trigger = ControlTrigger(rawValue: UserDefaults.standard.string(forKey: "control.trigger") ?? "") ?? .doubleCommand {
        didSet { UserDefaults.standard.set(trigger.rawValue, forKey: "control.trigger"); applyTrigger() }
    }
    /// The shortcut as shown: "Double ⌘", or ⌥Space / ⌃⌥Space as registered.
    var shortcutLabel: String { trigger.modifier == nil ? hotKeyLabel : trigger.label }
    /// The shortcut is down (⌥Space, or the second press of a double tap): the mic is open.
    private(set) var holding = false
    var selection: ControlSelection?
    private(set) var recording: (id: String, steps: Int)?
    var error: String?
    private(set) var openedAt = Date.now
    /// Replies to a spoken request are read aloud; the speaker button turns that off.
    var speak = UserDefaults.standard.object(forKey: "control.speak") as? Bool ?? true {
        didSet { UserDefaults.standard.set(speak, forKey: "control.speak"); if !speak { voice.stop() } }
    }

    @ObservationIgnored private weak var model: AppModel?
    @ObservationIgnored private var panel: NSPanel?
    @ObservationIgnored private var hotKey: EventHotKeyRef?
    @ObservationIgnored private var handler: EventHandlerRef?
    @ObservationIgnored private var pressedAt: Double?   // EventTime of the key going down
    @ObservationIgnored private var hadKeyboard = false
    @ObservationIgnored private var readAloud = false
    @ObservationIgnored private var read: Set<String> = []
    @ObservationIgnored private var monitor: Any?
    @ObservationIgnored private var lastTyping = Date.distantPast
    @ObservationIgnored private var tapMonitors: [Any] = []
    @ObservationIgnored private var tapsTrusted = false
    @ObservationIgnored private var modifierDownAt: Double?
    @ObservationIgnored private var firstTapUpAt: Double?
    @ObservationIgnored private var secondPress = false
    @ObservationIgnored private var spoiled = false
    @ObservationIgnored private var openedByPress = false

    var isOpen: Bool { panel != nil }

    func start(model: AppModel) {
        self.model = model
        applyTrigger()
        // a double tap needs Accessibility; monitors added before it was granted stay deaf, so add them again when it is
        NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                let control = MaeveControl.shared
                if control.trigger.modifier != nil, !control.tapsTrusted, AXIsProcessTrusted() { control.applyTrigger() }
            }
        }
        if let text = Credentials.setting("MAEVE_CONTROL") {   // dev shortcut: open (and send) once launch is done (during it, SwiftUI aborts)
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                MainActor.assumeIsolated {
                    let control = MaeveControl.shared
                    control.show()
                    control.panel?.makeKeyAndOrderFront(nil)
                    if text != "1" { control.send(text, spoken: false) }
                }
            }
        }
    }

    // MARK: press and release (⌥Space, or the second press of a double tap)

    /// Down: note the selection in the app in front (before the bar can take the keyboard), open the bar, start listening.
    func pressed(at time: Double) {
        guard pressedAt == nil else { return }   // auto-repeat while held
        pressedAt = time
        hadKeyboard = panel?.isKeyWindow == true
        if !hadKeyboard { selection = Self.selectedText() }
        openedByPress = panel == nil
        show()
        voice.stop()
        holding = true
        Task { await listen() }
    }

    /// Up: a tap types (or closes the bar that already has the keyboard); a hold sends what was heard. Tap or hold is measured
    /// between the key events themselves, never by when this runs: starting the mic blocks the main thread for a moment, and
    /// a tap measured late would count as a hold and send whatever the mic heard nearby.
    func released(at time: Double) {
        guard let at = pressedAt else { return }
        pressedAt = nil
        holding = false
        if time - at < 0.35 {
            listener.stop()
            if hadKeyboard { hide() } else { panel?.makeKeyAndOrderFront(nil) }
            return
        }
        Task {
            try? await Task.sleep(for: .milliseconds(500))   // the last words are recognised after the key comes up
            guard !holding else { return }
            let said = listener.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
            listener.stop()
            if said.isEmpty { error = "Didn't catch that: keep holding while you speak." } else { send(said, spoken: true) }
        }
    }

    /// The second press of a double tap turned into a shortcut (⌘C…): nothing heard is sent, and a bar it opened goes away.
    private func abandon() {
        guard pressedAt != nil else { return }
        pressedAt = nil
        holding = false
        listener.stop()
        if openedByPress { hide() }
    }

    // MARK: the trigger

    /// The owner deleted this session's chat while the bar is open: the next message starts a new one.
    func threadDeleted(_ id: String) {
        if id == threadId { threadId = nil }
    }

    func applyTrigger() {
        tapMonitors.forEach(NSEvent.removeMonitor)
        tapMonitors = []
        if let hotKey { UnregisterEventHotKey(hotKey); self.hotKey = nil }
        guard trigger.modifier != nil else { registerHotKey(); return }
        tapsTrusted = AXIsProcessTrusted()
        let mask: NSEvent.EventTypeMask = [.flagsChanged, .keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown]
        if let global = NSEvent.addGlobalMonitorForEvents(matching: mask, handler: { event in MainActor.assumeIsolated { MaeveControl.shared.tap(event) } }) {
            tapMonitors.append(global)
        }
        if let local = NSEvent.addLocalMonitorForEvents(matching: mask, handler: { event in MainActor.assumeIsolated { MaeveControl.shared.tap(event) }; return event }) {
            tapMonitors.append(local)
        }
    }

    /// A double tap of the modifier with nothing else: tap it (< 0.3 s, no key or click while down), then press again within 0.4 s.
    /// That second press and its release are what ⌥Space's press and release are, timed by the events themselves.
    private func tap(_ event: NSEvent) {
        guard let modifier = trigger.modifier else { return }
        guard event.type == .flagsChanged else {   // a key or a click: this was a shortcut, not a tap
            spoiled = true
            firstTapUpAt = nil
            if secondPress { secondPress = false; abandon() }
            return
        }
        let flags = event.modifierFlags.intersection([.command, .option, .control, .shift, .function])
        if flags == modifier {
            guard modifierDownAt == nil else { return }
            modifierDownAt = event.timestamp
            spoiled = false
            if let up = firstTapUpAt, event.timestamp - up < 0.4 {
                firstTapUpAt = nil
                secondPress = true
                pressed(at: event.timestamp)
            }
        } else if let down = modifierDownAt, !flags.contains(modifier) {
            modifierDownAt = nil
            if secondPress { secondPress = false; released(at: event.timestamp) }
            else { firstTapUpAt = !spoiled && event.timestamp - down < 0.3 ? event.timestamp : nil }
        } else {   // another modifier joined in (⌘⇧…)
            spoiled = true
            firstTapUpAt = nil
            if secondPress { secondPress = false; abandon() }
        }
    }

    private func listen() async {
        guard await listener.requestAccess() else { error = "Allow Microphone and Speech Recognition for Maeve in System Settings → Privacy & Security."; return }
        guard holding else { return }   // let go while the permission prompt was up
        do { try listener.start(); error = nil } catch { self.error = error.localizedDescription }
    }

    // MARK: messages

    /// "Open the camera" means this bar's camera, never the Camera app: said or typed alone it turns it on (or off) here;
    /// with more ("open the camera and tell me what this is") it turns on first and all of it goes, with the photo.
    nonisolated static let cameraOn = #"^(?:please\s+)?(?:can you\s+)?(?:open|turn on|start|switch on|enable|use|show)\s+(?:up\s+)?(?:the\s+|my\s+|your\s+)?camera\b(?!\s+app)[\s,.!?]*"#
    nonisolated static let cameraOff = #"^(?:please\s+)?(?:close|turn off|stop|switch off|disable|hide)\s+(?:the\s+|my\s+|your\s+)?camera[\s.!?]*$"#

    func send(_ text: String, spoken: Bool) {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.range(of: Self.cameraOff, options: [.regularExpression, .caseInsensitive]) != nil { camera.stop(); return }
        var startCamera = false
        if let command = text.range(of: Self.cameraOn, options: [.regularExpression, .caseInsensitive]) {
            startCamera = !camera.isOn
            if command.upperBound == text.endIndex { if startCamera { toggleCamera() }; return }
        }
        guard let model, !text.isEmpty || recording != nil || camera.isOn || startCamera else { return }
        let selection = self.selection, recording = self.recording?.id
        self.selection = nil
        if recording != nil { stopWatching(); self.recording = nil }
        readAloud = spoken && speak
        error = nil
        Task {
            do {
                if startCamera {
                    if let failed = await camera.start() { error = failed; return }
                    try? await Task.sleep(for: .seconds(1))   // a just-woken camera's first frames are dark
                }
                // the camera: a photo taken now, as they send (the server tells the model it is the camera by this name)
                let photo = camera.isOn ? await camera.photo() : nil
                let attachments = photo.map { [AttachmentUpload(kind: .image, mediaType: "image/jpeg", bytes: $0, name: "camera.jpg")] } ?? []
                let thread: String
                if let current = threadId { thread = current } else { thread = try await model.createThread(select: false).id; threadId = thread }
                try await model.sendMessage(text.isEmpty ? (recording != nil ? "Learn what I just showed you." : "What do you see?") : text, threadId: thread,
                                            attachments: attachments, via: "desktop", selection: selection, recording: recording)
            } catch { self.error = error.localizedDescription }
        }
    }

    /// A finished reply in the main thread after a spoken request: read it once (AppModel+Events).
    func completed(_ message: Message) {
        guard panel != nil, readAloud, message.threadId == threadId, message.role == .maeve, message.status == .complete, !message.text.isEmpty,
              message.createdAt >= openedAt, read.insert(message.id).inserted else { return }
        voice.voiceIdentifier = model?.settings?.readAloudVoice.mac
        voice.speak(message.text)
    }

    /// Her keys must reach the app in front, not this bar: give the keyboard back before she types or presses keys (AppModel+Events).
    func activity(_ event: ActivityEvent) {
        guard event.phase == .start, let panel, panel.isKeyWindow,
              let tool = event.tool, ["mcp__computer__type", "mcp__computer__key", "mcp__computer__paste"].contains(tool) else { return }
        panel.orderOut(nil)
        panel.orderFrontRegardless()
    }

    // MARK: "Show Maeve how"

    func startRecording() {
        guard recording == nil, let model else { return }
        Task {
            do {
                let id = try await model.api.recordingStart().id
                recording = (id, 0)
                // clicks are seen without Accessibility; shortcuts need it (the Mac app has it for the awareness sensor). Typed characters
                // are never recorded, only that typing happened; macOS hides keys typed into password fields from every monitor.
                monitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .keyDown]) { event in
                    MainActor.assumeIsolated { MaeveControl.shared.recorded(event) }
                }
            } catch { self.error = error.localizedDescription }
        }
    }

    func cancelRecording() {
        guard let id = recording?.id else { return }
        stopWatching()
        recording = nil
        Task { try? await model?.api.recordingCancel(id) }
    }

    private func stopWatching() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }

    private func recorded(_ event: NSEvent) {
        guard let rec = recording, let model, rec.steps < 60 else { return }
        var step = RecordingStepBody(kind: "click", app: NSWorkspace.shared.frontmostApplication?.localizedName)
        switch event.type {
        case .leftMouseDown, .rightMouseDown:
            let at = NSEvent.mouseLocation
            step.kind = event.type == .rightMouseDown ? "right_click" : "click"
            step.x = at.x
            step.y = (NSScreen.screens.first?.frame.height ?? 0) - at.y   // AppKit's bottom-left → the main display's top-left
        case .keyDown:
            if let keys = Self.shortcut(event) {
                step.kind = "key"
                step.keys = keys
            } else {
                defer { lastTyping = .now }
                if Date.now.timeIntervalSince(lastTyping) < 5 { return }   // one "typed" step per burst
                step.kind = "type"
            }
        default:
            return
        }
        recording?.steps += 1
        Task { try? await model.api.recordingStep(rec.id, step) }
    }

    /// ⌘/⌃/⌥ combinations and the keys that move or confirm (return, tab, esc, arrows, delete); nil for ordinary typing.
    static func shortcut(_ event: NSEvent) -> String? {
        let named: [UInt16: String] = [36: "return", 48: "tab", 53: "escape", 51: "delete", 123: "left", 124: "right", 125: "down", 126: "up"]
        let flags = event.modifierFlags.intersection([.command, .control, .option, .shift])
        let mods = [(NSEvent.ModifierFlags.command, "cmd"), (.control, "ctrl"), (.option, "alt"), (.shift, "shift")].filter { flags.contains($0.0) }.map(\.1)
        let key = named[event.keyCode] ?? event.charactersIgnoringModifiers?.lowercased() ?? ""
        guard !key.isEmpty, named[event.keyCode] != nil || flags.contains(.command) || flags.contains(.control) || flags.contains(.option) else { return nil }
        return (mods + [key]).joined(separator: "+")
    }

    // MARK: selection

    /// The selected text of the focused element in the app in front (Accessibility). Native apps, Safari and most of Chrome answer;
    /// apps that do not expose it give nil and Maeve looks at the screen instead.
    static func selectedText() -> ControlSelection? {
        guard AXIsProcessTrusted(), let front = NSWorkspace.shared.frontmostApplication, front.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return nil }
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.5)   // a hung app must not hold up the bar
        var focused: CFTypeRef?
        guard AXUIElementCopyAttributeValue(system, kAXFocusedUIElementAttribute as CFString, &focused) == .success,
              let focused, CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        var selected: CFTypeRef?
        guard AXUIElementCopyAttributeValue(focused as! AXUIElement, kAXSelectedTextAttribute as CFString, &selected) == .success,
              let text = selected as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return ControlSelection(app: front.localizedName ?? "the app in front", text: String(text.prefix(20_000)))
    }

    // MARK: panel

    private func show() {
        guard panel == nil, let model, let screen = NSScreen.screens.first else { return }
        openedAt = .now
        threadId = nil   // a new session
        read = []
        let host = NSHostingController(rootView: MaeveControlView(control: self).environment(model).environment(\.openURL, .safeLinks))
        host.sizingOptions = [.preferredContentSize]
        let size = host.view.fittingSize
        let bar = KeyPanel(contentRect: NSRect(x: screen.frame.midX - size.width / 2, y: screen.visibleFrame.minY + 72, width: size.width, height: size.height),
                           styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        ComputerOverlay.configure(bar, title: "Maeve command bar", level: NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 1))
        bar.isFloatingPanel = true
        bar.hidesOnDeactivate = false
        bar.setAccessibilityLabel("Maeve Control")
        bar.contentViewController = host   // grows upwards from its bottom edge as the reply comes in
        // not key: holding to talk leaves the keyboard in the owner's app, and a tap makes it key. When that app is Maeve, the
        // keyboard was in her own chat box, and what they typed next went to the main chat: the bar takes it then.
        if NSApp.isActive { bar.makeKeyAndOrderFront(nil) } else { bar.orderFrontRegardless() }
        panel = bar
    }

    func toggleCamera() {
        if camera.isOn { camera.stop(); return }
        Task { if let failed = await camera.start() { error = failed } }
    }

    func hide() {
        camera.stop()
        cancelRecording()
        listener.stop()
        voice.stop()
        holding = false
        selection = nil
        error = nil
        panel?.orderOut(nil)
        panel?.contentViewController = nil
        panel = nil
    }

    /// ⌥Space, or ⌃⌥Space when another app holds it (id 2; ComputerOverlay's Stop is id 1). Pressed and released both: hold to talk.
    private func registerHotKey() {
        guard hotKey == nil else { return }
        var specs = [EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
                     EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased))]
        if handler == nil { InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
            guard pressedHotKeyID(event) == 2 else { return OSStatus(eventNotHandledErr) }
            let down = GetEventKind(event) == UInt32(kEventHotKeyPressed), time = GetEventTime(event)
            Task { @MainActor in if down { MaeveControl.shared.pressed(at: time) } else { MaeveControl.shared.released(at: time) } }
            return noErr
        }, 2, &specs, nil, &handler) }
        let id = EventHotKeyID(signature: OSType(0x4D41_4556), id: 2)   // 'MAEV'
        for (modifiers, label) in [(optionKey, "⌥Space"), (controlKey | optionKey, "⌃⌥Space")] {
            var ref: EventHotKeyRef?
            if RegisterEventHotKey(UInt32(kVK_Space), UInt32(modifiers), id, GetApplicationEventTarget(), 0, &ref) == noErr, let ref {
                hotKey = ref
                hotKeyLabel = label
                return
            }
        }
        NSLog("MAEVECONTROL no hot key: ⌥Space and ⌃⌥Space are both taken")
    }
}

/// The shortcut choice, with how to use it and the Accessibility a double tap needs. Settings → Permissions and onboarding.
struct ControlShortcutPicker: View {
    @State private var trusted = AXIsProcessTrusted()

    var body: some View {
        @Bindable var control = MaeveControl.shared
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            MaeveSegmented(selection: $control.trigger, options: ControlTrigger.allCases.map { MaeveOption(value: $0, label: $0.label) })
            Text(control.trigger.howTo).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary).fixedSize(horizontal: false, vertical: true)
            if control.trigger.modifier != nil, !trusted {
                HStack(spacing: MaeveSpace.s) {
                    Image(systemName: "exclamationmark.triangle").foregroundStyle(MaeveColor.warning)
                    Text("A double tap needs Accessibility for Maeve.").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary)
                    Spacer(minLength: 0)
                    Button("Turn on") { AwarenessSensor.openAccessibilitySettings() }.buttonStyle(.capsule(.secondary))
                }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in trusted = AXIsProcessTrusted() }
    }
}

/// Settings → Permissions → Maeve Control.
struct MaeveControlSection: View {
    var body: some View {
        Section {
            ControlShortcutPicker()
        } header: {
            Text("Maeve Control")
        } footer: {
            Text("Maeve over any app: select text and say “rewrite this”, ask “show me how…” for step-by-step circles, turn on the camera, or show her a task once.")
        }
    }
}

struct MaeveControlView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let control: MaeveControl
    @State private var text = ""
    @FocusState private var focused: Bool
    private var threadId: String { control.threadId ?? "" }   // "": no session yet, so no reply, approval or activity to show

    private var reply: Message? {
        model.messages(in: threadId).last { $0.role == .maeve && !$0.text.isEmpty && $0.createdAt >= control.openedAt }
    }
    private var approval: Approval? { model.pendingApprovals.first { ($0.cardThreadId ?? $0.threadId) == threadId } }
    private var working: Bool { model.turns[threadId] != nil || model.activity[threadId]?.line != nil }
    private var queued: [Message] { model.queuedMessages(in: threadId) }
    private var placeholder: String {
        if control.holding { return "Listening…" }
        if control.recording != nil { return "Do it, then say or type what it was" }
        if working { return "\(model.agentName) is working · type to queue, ⌘. to stop" }
        return control.trigger.modifier == nil ? "Maeve Control · type, or hold \(control.hotKeyLabel) to talk"
            : "Maeve Control · type, or double-tap \(control.trigger.symbol) and hold to talk"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            if let approval { CallApprovalCard(approval: approval).transition(Motion.appear(reduceMotion: reduceMotion)) }
            if let reply, control.recording == nil {
                ScrollView { ChatMarkdown(markdown: reply.text, live: reply.status == .streaming).frame(maxWidth: .infinity, alignment: .leading) }
                    .scrollIndicators(.never)
                    .frame(maxHeight: 240)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if working { ReasoningText(line: model.activity[threadId]?.line).frame(height: 18) }
            ForEach(queued) { message in
                HStack(spacing: MaeveSpace.s) {
                    Image(systemName: "clock")
                    Text("Queued: “\(message.text.replacingOccurrences(of: "\n", with: " "))”").lineLimit(1).truncationMode(.tail)
                    Spacer(minLength: 0)
                    Button("Send now") { Task { try? await model.sendNow(threadId: threadId) } }
                        .buttonStyle(.capsule(.secondary))
                        .help("Stop the reply in progress and send this now")
                }
                .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
            if let error = control.error { Text(error).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger) }
            if let rec = control.recording {
                HStack(spacing: MaeveSpace.s) {
                    Image(systemName: "record.circle").foregroundStyle(MaeveColor.danger).symbolEffect(.pulse, isActive: !reduceMotion)
                    Text("Showing \(model.agentName) how · ^[\(rec.steps) step](inflect: true)").font(MaeveFont.label).foregroundStyle(MaeveColor.textPrimary)
                    Spacer()
                    Button("Cancel") { control.cancelRecording() }.buttonStyle(.capsule(.secondary))
                    Button("Done") { control.send(text, spoken: false); text = "" }.buttonStyle(.capsule(.primary))
                }
            }
            if control.camera.isOn {
                HStack(alignment: .bottom, spacing: MaeveSpace.m) {
                    CameraPreview(session: control.camera.session)
                        .frame(width: 192, height: 108)
                        .clipShape(.rect(cornerRadius: MaeveRadius.card / 2, style: .continuous))
                        .accessibilityLabel("Camera preview")
                    Text("\(model.agentName) sees this when you send").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                    Spacer(minLength: 0)
                }
            }
            if let selection = control.selection {
                HStack(spacing: MaeveSpace.xs) {
                    Image(systemName: "text.cursor").foregroundStyle(MaeveColor.accent)
                    Text("Selected in \(selection.app): “\(selection.text.replacingOccurrences(of: "\n", with: " "))”").lineLimit(1).truncationMode(.tail)
                    Spacer(minLength: 0)
                    Button { control.selection = nil } label: { Image(systemName: "xmark.circle.fill") }.buttonStyle(.plain).help("Leave the selection out")
                }
                .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
            if !control.listener.transcript.isEmpty {   // what the mic hears, all of it (a one-line placeholder cut it off)
                ScrollView {
                    Text(control.listener.transcript).font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .defaultScrollAnchor(.bottom)
                .scrollIndicators(.never)
                .frame(maxHeight: 120)
                .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: MaeveSpace.m) {
                MascotView(state: model.mascot, celebrate: model.celebrateCount)
                    .frame(width: 28, height: 28)
                    .background(MaeveColor.avatarBackdrop, in: .circle)
                    .accessibilityHidden(true)
                TextField(placeholder, text: $text)
                    .textFieldStyle(.plain)
                    .font(MaeveFont.body)
                    .focused($focused)
                    .onSubmit { control.send(text, spoken: false); text = "" }
                if control.holding {
                    Image(systemName: "mic.fill").foregroundStyle(MaeveColor.accent).symbolEffect(.pulse, isActive: !reduceMotion)
                }
                if working {
                    Button { Task { try? await model.stop(threadId: threadId) } } label: { Image(systemName: "stop.circle.fill") }
                        .buttonStyle(.plain).foregroundStyle(MaeveColor.accent)
                        .keyboardShortcut(".", modifiers: .command)
                        .help("Stop \(model.agentName) (⌘.)")
                        .accessibilityLabel("Stop")
                }
                Button { control.toggleCamera() } label: { Image(systemName: control.camera.isOn ? "camera.fill" : "camera") }
                    .buttonStyle(.plain).foregroundStyle(control.camera.isOn ? MaeveColor.accent : MaeveColor.textSecondary)
                    .help(control.camera.isOn ? "Camera on: each message carries a photo. Click to turn it off" : "Camera: let \(model.agentName) see what you hold up")
                if control.recording == nil {
                    Button { control.startRecording() } label: { Image(systemName: "record.circle") }
                        .buttonStyle(.plain).foregroundStyle(MaeveColor.textSecondary)
                        .help("Show \(model.agentName) how: do the task while she watches your clicks, then say what it was")
                }
                Button { control.speak.toggle() } label: { Image(systemName: control.speak ? "speaker.wave.2.fill" : "speaker.slash.fill") }
                    .buttonStyle(.plain).foregroundStyle(MaeveColor.textSecondary)
                    .help(control.speak ? "Spoken replies on (after you talk)" : "Spoken replies off")
                Button { control.hide() } label: { Text("esc").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary) }
                    .buttonStyle(.plain)
                    .help("Close (esc)")
            }
        }
        .padding(MaeveSpace.l)
        .frame(width: 620)
        .background(MaeveColor.surfaceRaised, in: .rect(cornerRadius: MaeveRadius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: MaeveRadius.card, style: .continuous).strokeBorder((control.recording != nil ? MaeveColor.danger : MaeveColor.accent).opacity(0.35)))
        .shadow(color: MaeveColor.shadow, radius: MaeveSpace.l, y: MaeveSpace.xs)
        .padding(MaeveSpace.xl)   // room for the shadow inside the borderless panel
        .animation(Motion.respecting(reduceMotion, Motion.gentle), value: approval?.id)
        .onExitCommand { control.hide() }
        .onAppear { focused = true }
    }
}

/// The Mac's camera for Maeve Control: on only while the owner has it on and the bar is open. A photo is taken when they send.
@MainActor
@Observable
final class ControlCamera: NSObject, AVCapturePhotoCaptureDelegate {
    @ObservationIgnored let session = AVCaptureSession()
    private(set) var isOn = false
    @ObservationIgnored private let output = AVCapturePhotoOutput()
    @ObservationIgnored private var pending: CheckedContinuation<Data?, Never>?

    /// nil when it is on, otherwise why not.
    func start() async -> String? {
        guard await AVCaptureDevice.requestAccess(for: .video) else { return "Allow Camera for Maeve in System Settings → Privacy & Security." }
        guard let device = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: device) else { return "No camera found." }
        session.beginConfiguration()
        session.sessionPreset = .high
        session.inputs.forEach(session.removeInput)
        if session.canAddInput(input) { session.addInput(input) }
        if !session.outputs.contains(output), session.canAddOutput(output) { session.addOutput(output) }
        session.commitConfiguration()
        nonisolated(unsafe) let running = session
        await Task.detached { running.startRunning() }.value   // blocks while the camera wakes
        isOn = true
        return nil
    }

    func stop() {
        guard isOn else { return }
        isOn = false
        session.stopRunning()
        pending?.resume(returning: nil)
        pending = nil
    }

    /// A JPEG of what the camera sees now (nil if it is off or fails).
    func photo() async -> Data? {
        guard isOn, pending == nil else { return nil }
        return await withCheckedContinuation { continuation in
            pending = continuation
            output.capturePhoto(with: AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.jpeg]), delegate: self)
        }
    }

    nonisolated func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
        let data = photo.fileDataRepresentation()
        Task { @MainActor in
            self.pending?.resume(returning: data)
            self.pending = nil
        }
    }
}

private struct CameraPreview: NSViewRepresentable {
    let session: AVCaptureSession

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        view.layer = layer
        view.wantsLayer = true
        return view
    }

    func updateNSView(_ view: NSView, context: Context) {}
}

/// Click-through rings on the main screen where Maeve acts (while it waits for approval and as she clicks), and circles from `point`
/// (6 s, or in guide mode until the owner clicks).
@MainActor
@Observable
final class ControlPointer {
    static let shared = ControlPointer()
    struct Ring: Identifiable, Equatable {
        let id: String
        let threadId: String
        let at: CGPoint
        let label: String?
        let pointing: Bool
        let since: Date
    }
    private(set) var rings: [Ring] = []
    @ObservationIgnored private var window: NSWindow?

    func apply(_ event: ActivityEvent) {
        guard let id = event.toolUseId else { return }
        if event.phase == .start, let point = event.point {
            rings.removeAll { $0.id == id }
            rings.append(Ring(id: id, threadId: event.threadId, at: Self.onScreen(point), label: point.label, pointing: event.tool?.hasSuffix("__point") == true, since: .now))
            show()
        } else if event.phase == .end, let ring = rings.first(where: { $0.id == id }) {
            remove(id, after: ring.pointing ? max(0, 6 - Date.now.timeIntervalSince(ring.since)) : 0.8)
        }
    }

    /// A denied or interrupted action may never send `end`: its ring goes with the turn. Circles keep their 6 s.
    func turnEnded(_ threadId: String) {
        for ring in rings where ring.threadId == threadId {
            remove(ring.id, after: ring.pointing ? max(0, 6 - Date.now.timeIntervalSince(ring.since)) : 0.8)
        }
    }

    private func remove(_ id: String, after seconds: Double) {
        Task {
            try? await Task.sleep(for: .seconds(seconds))
            rings.removeAll { $0.id == id }
            if rings.isEmpty { window?.orderOut(nil); window = nil }
        }
    }

    private func show() {
        guard window == nil, let screen = NSScreen.screens.first else { return }
        // only a non-activating panel shows over another app's full-screen Space
        let overlay = NSPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        ComputerOverlay.configure(overlay, title: "Maeve pointer", level: .statusBar)
        overlay.ignoresMouseEvents = true
        overlay.contentView = NSHostingView(rootView: ControlPointerView(pointer: self))
        overlay.setFrame(screen.frame, display: true)
        overlay.orderFrontRegardless()
        window = overlay
    }

    /// Screenshot pixels → points from the main display's top-left: the maeve-computer helper's mapping (longest side ≤ 1456 px).
    static func onScreen(_ p: ScreenPoint) -> CGPoint {
        let size = CGDisplayBounds(CGMainDisplayID()).size
        let factor = min(1, 1456 / max(size.width, size.height))
        return CGPoint(x: p.x / factor, y: p.y / factor)
    }
}

private struct ControlPointerView: View {
    let pointer: ControlPointer

    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.clear
            ForEach(pointer.rings) { ring in
                RingMark(label: ring.label, big: ring.pointing).position(ring.at)
            }
        }
        .ignoresSafeArea()
    }
}

private struct RingMark: View {
    let label: String?
    let big: Bool
    @State private var pulse = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let size: CGFloat = big ? 64 : 40
        ZStack {
            Circle().fill(MaeveColor.accent.opacity(0.12))
            Circle().strokeBorder(MaeveColor.accent, lineWidth: 3)
                .scaleEffect(pulse ? 1.15 : 0.9)
                .shadow(color: MaeveColor.accent, radius: MaeveSpace.s)
        }
        .frame(width: size, height: size)
        .overlay(alignment: .top) {
            if let label, !label.isEmpty {
                Text(label)
                    .font(MaeveFont.label)
                    .foregroundStyle(Color.white)
                    .padding(.horizontal, MaeveSpace.s).padding(.vertical, 3)
                    .background(MaeveColor.accent, in: Capsule())
                    .fixedSize()
                    .offset(y: size + MaeveSpace.xs)
            }
        }
        .onAppear { withAnimation(Motion.respecting(reduceMotion, .easeInOut(duration: 0.6).repeatForever())) { pulse = true } }
    }
}
#endif
