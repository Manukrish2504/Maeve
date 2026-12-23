import SwiftUI
#if os(macOS)
import AppKit
import Carbon.HIToolbox
#endif

// SPEC §4.23 "Control this Mac": the owner's side of computer use — the Settings switch with its permissions explainer, and (Mac)
// the always-on-top "Maeve is controlling your Mac · Stop" capsule, the glowing screen edge and the ⌘⎋ (or ⌃⌥⌘.) Stop hotkey,
// shown while any thread is using a `mcp__computer__*` tool. Stop ends the task grant and interrupts those threads.

/// `GET /api/computer` (PROTOCOL §3.19).
nonisolated struct ComputerStatus: Decodable, Hashable, Sendable {
    var enabled: Bool
    var helper: Bool
    var accessibility: Bool?
    var screenRecording: Bool?
    var activeThreads: [String]
    var error: String?
}
nonisolated struct ComputerStopResult: Decodable, Hashable, Sendable { var stoppedThreads: [String] }
/// `POST /api/computer/iphone/test` (SPEC §4.24): `image` is a PNG data URL of the iPhone Mirroring window.
nonisolated struct IPhoneTestResult: Decodable, Hashable, Sendable { var state: String; var message: String; var image: String? }

nonisolated extension APIClient {
    func computerStatus() async throws -> ComputerStatus { try await get("/api/computer") }
    func computerStop() async throws -> ComputerStopResult { try await send("POST", "/api/computer/stop") }
    func iphoneTest() async throws -> IPhoneTestResult { try await send("POST", "/api/computer/iphone/test") }
    /// Has macOS show its own Accessibility and Screen Recording prompts for the program that runs Maeve Core.
    func requestComputerPermissions() async throws { let _: ComputerStatus = try await send("POST", "/api/computer/permissions/request") }
}

extension AppModel {
    /// Capsule Stop / ⌘⎋: the server revokes the task grant and interrupts every thread using the Mac. An older server without the
    /// endpoint still gets each thread stopped.
    func stopComputer() async {
        let threads = computerThreads
        computerThreads.removeAll()
        do { _ = try await api.computerStop() } catch {
            for id in threads { _ = try? await stop(threadId: id) }
        }
    }
}

/// Settings → Permissions → Control this Mac.
struct ComputerControlSection: View {
    @Environment(AppModel.self) private var model
    @State private var status: ComputerStatus?
    @State private var alert: String?
    @State private var phone: IPhoneTestResult?
    @State private var testingPhone = false

    static let explainer = "Maeve can look at your screen and use the mouse and keyboard, like someone sitting at your desk. She asks before the first screenshot in a chat and before every click or keystroke, unless you allow her for the task (15 minutes, forgotten when Maeve restarts) or Caution is Autopilot. She never types passwords, codes or card numbers, and never types into password managers, Keychain Access, System Settings security panes or a Terminal running sudo. While she works, a bar at the top of the screen says so: Stop or ⌘⎋ ends it at once. Moving the mouse or typing pauses her."
    static let permissionsCopy = "macOS gives Accessibility and Screen Recording to the program that runs Maeve Core, not to this app. Turn on bun (or the Terminal you start the server from) in both lists, then restart Maeve Core."

    var body: some View {
        Section {
            Toggle("Control this Mac", isOn: Binding(get: { model.settings?.computerControl == true }, set: { on in
                var patch = SettingsPatch()
                patch.computerControl = on
                SettingsUI.attempt($alert) {
                    try await model.updateSettings(patch)
                    await refresh()
                }
            }))
            Text(Self.explainer).font(MaeveFont.secondary)
            HStack(spacing: MaeveSpace.s) {
                Text("Also controls your iPhone through iPhone Mirroring (iPhone must be nearby and locked).").font(MaeveFont.secondary)
                Spacer(minLength: 0)
                Button(testingPhone ? "Testing…" : "Test iPhone") { Task { await testPhone() } }
                    .buttonStyle(.capsule())
                    .disabled(testingPhone)
            }
            if let phone {
                HStack(alignment: .top, spacing: MaeveSpace.s) {
                    if let image = phone.image.flatMap(SettingsUI.image(dataURL:)) {
                        image.resizable().scaledToFit().frame(height: 120)
                            .clipShape(.rect(cornerRadius: MaeveRadius.inner, style: .continuous))
                            .accessibilityLabel("Your iPhone screen")
                    }
                    Text(phone.message).font(MaeveFont.secondary).foregroundStyle(phone.state == "connected" ? MaeveColor.textSecondary : MaeveColor.warning)
                }
            }
            if let status {
                LabeledContent("Accessibility", value: Self.state(status.accessibility))
                LabeledContent("Screen Recording", value: Self.state(status.screenRecording))
                if !status.helper {
                    Label("The maeve-computer helper is not installed. Run scripts/install.sh.", systemImage: "exclamationmark.triangle.fill")
                        .font(MaeveFont.secondary).foregroundStyle(MaeveColor.warning)
                }
            }
            #if os(macOS)
            HStack(spacing: MaeveSpace.s) {
                if status?.accessibility != true || status?.screenRecording != true {
                    Button("Ask macOS") { SettingsUI.attempt($alert) { try await model.api.requestComputerPermissions(); await refresh() } }
                }
                Button("Open Accessibility") { Self.openPrivacy("Privacy_Accessibility") }
                Button("Open Screen Recording") { Self.openPrivacy("Privacy_ScreenCapture") }
                Button("Check again") { Task { await refresh() } }
            }
            .buttonStyle(.capsule())
            #else
            Text("Grant Accessibility and Screen Recording on the Mac that runs Maeve Core.").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
            #endif
        } header: {
            Text("Control this Mac")
        } footer: {
            Text(Self.permissionsCopy)
        }
        .task { await refresh() }
        .settingsErrorAlert($alert)
    }

    private func refresh() async { status = try? await model.api.computerStatus() }

    private func testPhone() async {
        testingPhone = true
        defer { testingPhone = false }
        do { phone = try await model.api.iphoneTest() } catch { alert = error.localizedDescription }
    }

    private static func state(_ granted: Bool?) -> String {
        switch granted {
        case true?: "Granted to Maeve Core"
        case false?: "Not granted"
        case nil: "Unknown"
        }
    }

    #if os(macOS)
    static func openPrivacy(_ pane: String) {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)") { NSWorkspace.shared.open(url) }
    }
    #endif
}

#if os(macOS)
/// The owner's controls while Maeve drives the Mac: floating capsule (top centre of the main screen), glowing edge, global Stop hotkey.
@MainActor
final class ComputerOverlay {
    static let shared = ComputerOverlay()
    private weak var model: AppModel?
    private var capsule: NSPanel?
    private var glow: NSWindow?
    private var hotKey: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private var hotKeyLabel = "⌘⎋"

    func start(model: AppModel) {
        self.model = model
        track()
        if Credentials.setting("MAEVE_COMPUTER_OVERLAY") == "1" { show() }   // dev shortcut: the overlay for screenshots
    }

    /// Re-arms itself on every change of `computerThreads` (Observation).
    private func track() {
        guard let model else { return }
        let active = withObservationTracking { !model.computerThreads.isEmpty } onChange: { Task { @MainActor in ComputerOverlay.shared.track() } }
        if active { show() } else if Credentials.setting("MAEVE_COMPUTER_OVERLAY") != "1" { hide() }
    }

    private func show() {
        guard capsule == nil, let screen = NSScreen.main else { return }
        registerHotKey()
        // The window titles are filtered out of Maeve's own screenshots by the maeve-computer helper.
        let edge = NSPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)   // a plain window stays off another app's full-screen Space
        Self.configure(edge, title: "Maeve control glow", level: .statusBar)
        edge.ignoresMouseEvents = true
        edge.contentView = NSHostingView(rootView: ComputerGlowView())
        edge.setFrame(screen.frame, display: true)
        edge.orderFrontRegardless()
        glow = edge

        let host = NSHostingView(rootView: ComputerCapsuleView(agentName: model?.agentName ?? "Maeve", hotKey: hotKeyLabel, model: model) { ComputerOverlay.shared.stop() })
        let size = host.fittingSize
        let panel = NSPanel(contentRect: NSRect(x: screen.frame.midX - size.width / 2, y: screen.visibleFrame.maxY - size.height, width: size.width, height: size.height),
                            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        Self.configure(panel, title: "Maeve control capsule", level: NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 1))
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.contentView = host
        panel.orderFrontRegardless()
        capsule = panel
    }

    private func hide() {
        capsule?.orderOut(nil)
        glow?.orderOut(nil)
        capsule = nil
        glow = nil
        if let hotKey { UnregisterEventHotKey(hotKey) }
        hotKey = nil
    }

    func stop() {
        hide()
        Task { await model?.stopComputer() }
    }

    /// Transparent, on every Space, over full-screen apps.
    static func configure(_ window: NSWindow, title: String, level: NSWindow.Level) {
        window.title = title
        window.level = level
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = false
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    }

    /// ⌘⎋, or ⌃⌥⌘. when another app holds ⌘⎋ (RegisterEventHotKey fails with eventHotKeyExistsErr). Registered only while visible.
    private func registerHotKey() {
        guard hotKey == nil else { return }
        if handler == nil {
            var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
                guard pressedHotKeyID(event) == 1 else { return OSStatus(eventNotHandledErr) }
                Task { @MainActor in ComputerOverlay.shared.stop() }
                return noErr
            }, 1, &spec, nil, &handler)
        }
        let id = EventHotKeyID(signature: OSType(0x4D41_4556), id: 1)   // 'MAEV'
        for (code, modifiers, label) in [(kVK_Escape, cmdKey, "⌘⎋"), (kVK_ANSI_Period, controlKey | optionKey | cmdKey, "⌃⌥⌘.")] {
            var ref: EventHotKeyRef?
            if RegisterEventHotKey(UInt32(code), UInt32(modifiers), id, GetApplicationEventTarget(), 0, &ref) == noErr, let ref {
                hotKey = ref
                hotKeyLabel = label
                return
            }
        }
    }
}

struct ComputerCapsuleView: View {
    let agentName: String
    let hotKey: String
    /// read for `computerOnIPhone` (Observation keeps the label current while the capsule shows)
    var model: AppModel? = nil
    let stop: () -> Void
    @State private var pulse = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: MaeveSpace.s) {
            Circle().fill(MaeveColor.accent).frame(width: MaeveSpace.s, height: MaeveSpace.s).opacity(pulse ? 0.35 : 1)
            Text(model?.computerOnIPhone == true ? "\(agentName) is using your iPhone" : "\(agentName) is controlling your Mac").font(MaeveFont.label).foregroundStyle(MaeveColor.textPrimary)
            Button(action: stop) {
                HStack(spacing: MaeveSpace.xs) {
                    Text("Stop")
                    Text(hotKey).foregroundStyle(MaeveColor.danger.opacity(0.7))
                }
            }
            .buttonStyle(.capsule(.destructive))
            .help("Stop \(agentName) (\(hotKey))")
        }
        .padding(.leading, MaeveSpace.l)
        .padding(.trailing, MaeveSpace.xs)
        .padding(.vertical, MaeveSpace.xs)
        .background(MaeveColor.surfaceRaised, in: Capsule())
        .overlay(Capsule().strokeBorder(MaeveColor.accent.opacity(0.5)))
        .shadow(color: MaeveColor.shadow, radius: MaeveSpace.m, y: MaeveSpace.xs)
        .padding(MaeveSpace.l)   // room for the shadow inside the borderless panel
        .onAppear { withAnimation(Motion.respecting(reduceMotion, .easeInOut(duration: Motion.waveHalfPeriod).repeatForever())) { pulse = true } }
    }
}

/// The glowing edge round the main screen (click-through).
struct ComputerGlowView: View {
    @State private var bright = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        RoundedRectangle(cornerRadius: MaeveRadius.inner, style: .continuous)
            .strokeBorder(MaeveColor.accent.opacity(bright ? 0.9 : 0.55), lineWidth: MaeveSpace.xs)
            .shadow(color: MaeveColor.accent, radius: bright ? MaeveSpace.l : MaeveSpace.s)
            .ignoresSafeArea()
            .onAppear { withAnimation(Motion.respecting(reduceMotion, .easeInOut(duration: Motion.waveHalfPeriod).repeatForever())) { bright = true } }
    }
}

/// The id of the Carbon hot key that fired (1 = Stop computer control).
nonisolated func pressedHotKeyID(_ event: EventRef?) -> UInt32 {
    var id = EventHotKeyID()
    GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
    return id.id
}
#endif
