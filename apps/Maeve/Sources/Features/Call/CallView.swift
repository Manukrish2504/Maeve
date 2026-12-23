import SwiftUI

/// SPEC §4.22 voice call mode.
/// App-only: segments go out as ordinary `user_message`s and completed Maeve bubbles are read aloud; the server knows nothing new.
struct CallView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var session = CallSession()
    @AppStorage("call.captions") private var captions = true
    @AppStorage("call.tipShown") private var tipShown = false
    @State private var showTip = false

    private var messages: [Message] { model.messages(in: session.threadId) }
    /// Maeve bubbles completed during this call, in order — the read-aloud queue.
    private var completedIds: [String] {
        messages.filter { $0.role == .maeve && $0.status == .complete && !$0.text.isEmpty && session.isNew($0) }.map(\.id)
    }
    private var latestMaeveText: String? {
        messages.last { $0.role == .maeve && !$0.text.isEmpty && session.isNew($0) }?.text
    }
    private var pendingApproval: Approval? {
        model.pendingApprovals.first { ($0.cardThreadId ?? $0.threadId) == session.threadId }
    }
    private var voiceIdentifier: String? {
        #if os(macOS)
        model.settings?.readAloudVoice.mac
        #else
        model.settings?.readAloudVoice.ios
        #endif
    }
    private var statusLine: String {
        if let line = model.activity[session.threadId]?.line { return line }
        if model.turns[session.threadId] != nil { return "Thinking…" }
        if session.voice.isSpeaking { return "Speaking" }
        if session.muted { return "Muted" }
        return "Listening"
    }
    private var thinking: Bool { model.turns[session.threadId] != nil || model.activity[session.threadId]?.line != nil }
    /// The waveform moves while the mic is open (and not held for Maeve's voice) or while Maeve speaks.
    private var waveActive: Bool {
        session.voice.isSpeaking || (session.listener.isListening && !session.listener.isHeld && !session.muted)
    }

    var body: some View {
        ZStack {
            VStack(spacing: MaeveSpace.xl) {
                header
                Spacer(minLength: 0)
                MascotView(state: model.mascot, celebrate: model.celebrateCount)
                    .frame(maxWidth: 300, maxHeight: 300)
                    .accessibilityHidden(true)
                WaveformBars(active: waveActive, barCount: 48, color: session.voice.isSpeaking ? MaeveColor.textPrimary : MaeveColor.accent)
                    .frame(maxWidth: 260).frame(height: 40)
                    .padding(.horizontal, MaeveSpace.xl).padding(.vertical, MaeveSpace.m)
                    .maeveGlass()
                    .animation(Motion.gentle, value: session.voice.isSpeaking)
                Spacer(minLength: 0)
                if let approval = pendingApproval { CallApprovalCard(approval: approval).transition(Motion.appear(reduceMotion: reduceMotion)) }
                if captions { captionsView.transition(.opacity) }
                controls
            }
            .frame(maxWidth: 520)
            .padding(MaeveSpace.xl)
            .animation(Motion.respecting(reduceMotion, Motion.gentle), value: captions)
            .animation(Motion.respecting(reduceMotion, Motion.gentle), value: pendingApproval?.id)
        }
        .background { MaeveBackdrop() }
        .interactiveDismissDisabled()
        .task { await begin() }
        .onDisappear { session.end() }
        .onChange(of: completedIds) { _, ids in
            for id in ids { if let message = messages.first(where: { $0.id == id }) { session.read(message) } }
        }
        .onChange(of: pendingApproval?.id) { _, id in if id != nil { session.voice.stop() } }   // approval cards pause reading
        .maeveSheet(isPresented: $showTip) {
            CallTipSheet(name: model.agentName) { tipShown = true; showTip = false }
        }
        #if os(macOS)
        .frame(minWidth: 520, minHeight: 680)
        #endif
    }

    private var header: some View {
        VStack(spacing: MaeveSpace.xs) {
            Text(model.agentName).font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
            Group {
                if thinking {
                    ReasoningText(line: model.activity[session.threadId]?.line)
                } else {
                    Text(statusLine).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                }
            }
            .frame(height: 18)
            if let error = session.error {
                Text(error).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger).multilineTextAlignment(.center)
            }
        }
        .padding(.top, MaeveSpace.l)
    }

    /// Live transcript plus Maeve's latest text (`voice_captions_impression`).
    private var captionsView: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            if let text = latestMaeveText {
                Text(CallVoice.plainText(text)).foregroundStyle(MaeveColor.textPrimary).lineLimit(4)
            }
            if !session.listener.transcript.isEmpty {
                Text(session.listener.transcript).foregroundStyle(MaeveColor.textSecondary).lineLimit(3)
            } else if latestMaeveText == nil {
                Text(session.muted ? "Muted" : "Say something — it is sent when you pause.").foregroundStyle(MaeveColor.textTertiary)
            }
        }
        .font(MaeveFont.body)
        .frame(maxWidth: .infinity, alignment: .leading)
        .softCard()
        .accessibilityLabel("Captions")
    }

    private var controls: some View {
        VStack(spacing: MaeveSpace.l) {
        // One container: the discs are drops of the same glass and lean into each other when pressed.
        GlassEffectContainer(spacing: MaeveSpace.xl) { HStack(spacing: MaeveSpace.xl) {
            CallButton(title: session.muted ? "Unmute" : "Mute", icon: session.muted ? "mic.slash.fill" : "mic.fill", active: session.muted) {
                session.setMuted(!session.muted)
            }
            CallButton(title: "Speaker", icon: session.speakerMuted ? "speaker.slash.fill" : "speaker.wave.2.fill", active: session.speakerMuted) {
                session.setSpeakerMuted(!session.speakerMuted)
            }
            CallButton(title: "Captions", icon: "captions.bubble.fill", active: captions) { captions.toggle() }
        } }
        SlideToConfirm(title: "Slide to end call", systemImage: "phone.down.fill", tint: MaeveColor.danger) { endCall() }
            .frame(maxWidth: 280)
        }
    }

    private func begin() async {
        session.threadId = model.selectedThreadId
        session.baseline = Set(messages.map(\.id))
        let threadId = session.threadId
        let session = session
        session.onSegment = { [model] text in
            if Credentials.setting("MAEVE_CALL_DRYRUN") == "1" { session.error = "heard: \(text)"; session.read(session.summary(messageCount: 0).with(text: "I heard you.")); return }   // dev: test mic → text → voice without sending
            Task {
                do { try await model.sendMessage(text, threadId: threadId) } catch { session.error = error.localizedDescription }
            }
        }
        if !tipShown { showTip = true }
        await session.start(voiceIdentifier: voiceIdentifier)
    }

    /// End call → app-local "Call · 4 min · 3 messages" status card in the thread (never sent to the server).
    private func endCall() {
        let count = messages.filter { !session.baseline.contains($0.id) && ($0.role == .owner || $0.role == .maeve) && !$0.text.isEmpty }.count
        session.end()
        model.insert(message: session.summary(messageCount: count))
        model.isCallPresented = false
        dismiss()
    }
}

private struct CallButton: View {
    let title: String
    let icon: String
    var active = false
    var destructive = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(spacing: 6) {
                Image(systemName: icon)
                    .font(.system(size: 22))
                    .contentTransition(.symbolEffect(.replace))
                    .frame(width: 60, height: 60)
                    .maeveGlass(.circle, tint: destructive ? MaeveColor.danger : active ? MaeveColor.accent : nil, interactive: true)
                    .foregroundStyle(destructive || active ? Color.white : MaeveColor.textPrimary)
                    .glassPull(small: true)
                    .animation(Motion.snappy, value: active)
                Text(title).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(title)
    }
}

/// Inline approval during a call (SPEC §4.22 "Approval cards during a call pause reading and show inline"): the compact
/// decision surface — Allow · Allow ▾ (offer labels) · Deny. ponytail: the full card with details/draft/note lives in Chat.
struct CallApprovalCard: View {
    @Environment(AppModel.self) private var model
    let approval: Approval
    @State private var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            Label(approval.title, systemImage: "hand.raised.fill").font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary)
            if let summary = approval.summary {
                Text(summary).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .innerBox()
            }
            if approval.isCheckout, let total = approval.details.total {
                HStack {
                    Text("Estimated total").foregroundStyle(MaeveColor.textSecondary)
                    Spacer()
                    Text("\(total) \(approval.details.currency ?? "")").font(MaeveFont.bodyEmphasized).foregroundStyle(MaeveColor.textPrimary)
                }
                .font(MaeveFont.secondary)
            }
            HStack(spacing: MaeveSpace.s) {
                Button("Allow") { decide(.allowOnce) }.buttonStyle(.capsule(.primary))
                let scopes = approval.offer.filter { $0.scope != .once }
                if !scopes.isEmpty {
                    Menu {
                        ForEach(scopes, id: \.scope) { offer in Button(offer.label) { decide(.allowScope, scope: offer.scope) } }
                    } label: {
                        Text("Allow ▾")
                    }
                    .menuIndicator(.hidden)
                    #if os(macOS)
                    .menuStyle(.button)
                    #endif
                    .buttonStyle(.capsule(.secondary))
                    .fixedSize()
                }
                Button("Deny", role: .destructive) { decide(.deny) }.buttonStyle(.capsule(.secondary))
            }
            .disabled(busy)
        }
        .cardChrome()
    }

    private func decide(_ kind: DecisionKind, scope: Scope? = nil) {
        busy = true
        Task {
            defer { busy = false }
            do { try await model.decide(approval.id, kind, scope: scope) } catch { model.report(error) }
        }
    }
}

/// First-use tips (`voice_nux`, `voice_nux_continue_click`).
private struct CallTipSheet: View {
    let name: String
    let done: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.l) {
            Text("Talking with \(name)").font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary)
            Group {
                Label("Just talk. What you say is sent when you pause for a moment.", systemImage: "waveform")
                Label("\(name) reads her replies aloud. Speaker mutes her; Mute stops listening.", systemImage: "speaker.wave.2")
                Label("Captions show what you both said. Anything that needs your approval appears as a card and pauses reading.", systemImage: "captions.bubble")
            }
            .font(MaeveFont.body).foregroundStyle(MaeveColor.textPrimary)
            Button("Continue", action: done).buttonStyle(.capsule(.primary, fullWidth: true))
        }
        .padding(MaeveSpace.xl)
        .background { MaeveBackdrop() }
        #if os(iOS)
        .presentationDetents([.medium])
        #else
        .frame(width: 440)
        #endif
    }
}

private extension Message {
    func with(text: String) -> Message { var copy = self; copy.text = text; return copy }
}
