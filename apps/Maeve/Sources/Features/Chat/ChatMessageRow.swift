import SwiftUI

/// One list row: the message plus its grouping flags (consecutive bubbles of one author sit tight; groups get air).
struct ChatRow: Identifiable {
    let message: Message
    /// First of a group → group spacing above.
    let first: Bool
    /// Last of a group.
    let last: Bool
    /// Show the centred timestamp above this row (first message, new day, or a long gap).
    let stamp: Bool
    /// Owner message sent while a turn ran and not yet part of it (SPEC §4.2 "queued, never dropped").
    let queued: Bool
    /// A Maeve reply over `splitLines` lines is drawn as several rows: this row's slice of the text (nil: all of it).
    var part = 0
    var parts = 1
    var text: String?
    var id: String { part == 0 ? message.id : "\(message.id)#\(part)" }

    /// One lazy-list row of a 1,500-line reply (~30,000 pt) never got a stable height: the list re-estimated it on every
    /// pass and the chat opened on an empty page past its end. Rows of at most this many lines measure like any other.
    static let splitLines = 100
    private static let partCache: NSCache<NSString, Parts> = { let c = NSCache<NSString, Parts>(); c.countLimit = 32; return c }()
    final class Parts { let value: [String]; init(_ value: [String]) { self.value = value } }

    /// The text cut at line ends every `splitLines` lines; a code block open at a cut is closed there and reopened after.
    static func parts(_ text: String) -> [String] {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        guard lines.count > splitLines else { return [text] }
        if let hit = partCache.object(forKey: text as NSString) { return hit.value }
        var out: [String] = [], part: [Substring] = [], fence: Substring?
        for line in lines {
            if part.count >= splitLines {
                if fence != nil { part.append("```") }
                out.append(part.joined(separator: "\n"))
                part = fence.map { [$0] } ?? []
            }
            part.append(line)
            if line.hasPrefix("```") { fence = fence == nil ? line : nil }
        }
        out.append(part.joined(separator: "\n"))
        partCache.setObject(Parts(out), forKey: text as NSString)
        return out
    }
}

/// SPEC §4.2 bubbles (docs/design/REDESIGN.md): owner right (tinted / solid accent), Maeve left in `fillMuted`, single-line
/// bubbles are capsules, tight grouping, centred timestamps, `system` card messages full-width without chrome, Markdown,
/// streaming word fade, WhatsApp badge, reply quote with jump, attachments + lightbox, sources footer, error state with
/// Retry, aborted ("Stopped"), Mac hover actions (react · reply · copy · more) and the context menu
/// (Copy · Reply · Read aloud · 👍/👎 · Delete with confirm).
struct ChatMessageRow: View {
    @Environment(AppModel.self) private var model
    @Environment(ChatSession.self) private var session
    let row: ChatRow
    @State private var confirmDelete = false
    @State private var showSources = false
    @State private var failure: String?

    private var message: Message { row.message }
    private var isCardMessage: Bool { !message.cards.isEmpty }
    /// Card messages can carry whitespace-only text; that must not draw an empty bubble.
    private var hasText: Bool { !message.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var voiceIdentifier: String? {
        #if os(macOS)
        model.settings?.readAloudVoice.mac
        #else
        model.settings?.readAloudVoice.ios
        #endif
    }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.xs) {
            if row.stamp { stamp }
            if let failure { Text(failure).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger) }
            switch message.role {
            case .owner:
                ownerRow
            case .system where isCardMessage:
                cards
            case .system:
                Text(message.text).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                    .frame(maxWidth: .infinity).multilineTextAlignment(.center)
            default:
                maeveRow
            }
        }
        .padding(.top, row.first ? MaeveSpace.m : 0)
        .confirmationDialog("Delete this message?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                Task { do { try await model.deleteMessage(message) } catch { failure = error.localizedDescription } }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Removes it from your history, not from \(model.agentName)'s memory of this conversation")
        }
        .maeveSheet(isPresented: $showSources) { ChatSourcesSheet(sources: message.sources) }
    }

    // MARK: Owner

    private var ownerRow: some View {
        HStack(alignment: .bottom) {
            Spacer(minLength: MaeveLayout.bubbleActionsGap)
            VStack(alignment: .trailing, spacing: MaeveSpace.xs) {
                if let reply = message.replyTo { quote(reply) }
                if !message.attachments.isEmpty { ChatAttachments(attachments: message.attachments) }
                if hasText {
                    ChatMarkdown(markdown: message.text, messageId: message.id, highlight: session.search)
                        .ownerBubble()
                        .help(ChatFormat.stamp(message.createdAt))
                        .contextMenu { menu }
                        .hoverActions(edge: .leading, onReply: reply, onCopy: copy) { EmptyView() } more: { moreMenu }
                        .accessibilityLabel("You said")
                        .accessibilityValue(message.text)
                }
                if row.queued || message.via != .app { ownerMeta }
            }
        }
    }

    private var ownerMeta: some View {
        HStack(spacing: 6) {
            if row.queued {
                ChatChip(text: "Queued")
                Button("Send now") { Task { try? await model.sendNow(threadId: message.threadId) } }
                    .font(.system(size: 11, weight: .semibold)).foregroundStyle(MaeveColor.accent)
                    .buttonStyle(.pressable)
                    .help("Stop the reply in progress and send this now")
            }
            viaBadge
        }
    }

    /// SPEC §4.1: `whatsapp` → glyph; `whatsapp-contact` → glyph + sender; `idea`, `card`, `undo` → nothing.
    @ViewBuilder private var viaBadge: some View {
        switch message.via {
        case .whatsapp:
            Image(systemName: "message.fill").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.success).accessibilityLabel("Sent from WhatsApp")
        case .whatsappContact:
            Label("WhatsApp contact", systemImage: "message.fill").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.success)
        case .whatsappForward:
            Label("Forwarded on WhatsApp", systemImage: "arrowshape.turn.up.right.fill").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.success)
        case .followup:
            Label("Follow-up", systemImage: "clock").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
        default:
            EmptyView()
        }
    }

    // MARK: Maeve

    private var maeveRow: some View {
        HStack(alignment: .bottom, spacing: 0) {
            VStack(alignment: .leading, spacing: MaeveSpace.xs) {
                if row.part == 0, let reply = message.replyTo { quote(reply) }
                if isCardMessage { cards }
                if hasText || message.status == .streaming { bubble }
                if row.part == row.parts - 1 { maeveFooter }
            }
            Spacer(minLength: isCardMessage ? 0 : MaeveLayout.bubbleActionsGap)
        }
    }

    /// Under the reply (under its last row when it is split).
    @ViewBuilder private var maeveFooter: some View {
        if !message.attachments.isEmpty { ChatAttachments(attachments: message.attachments) }
        if message.status == .error, let error = message.error { errorView(error) }
        if message.status == .aborted { Text("Stopped").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary) }
        if !message.sources.isEmpty {
            Button("Sources (\(message.sources.count))") { showSources = true }
                .buttonStyle(.pressable).font(MaeveFont.timestamp.weight(.semibold)).foregroundStyle(MaeveColor.accent)
                .padding(.leading, MaeveSpace.xs)
        }
        if message.reaction.map({ $0 != .unknown }) == true || session.readAloud.currentId == message.id { maeveMeta }
    }

    private var bubble: some View {
        Group {
            if !hasText {
                ChatTypingDots()
            } else {
                ChatMarkdown(markdown: row.text ?? message.text, messageId: message.id, highlight: session.search, live: message.status == .streaming)
            }
        }
        .maeveBubble()
        .help(ChatFormat.stamp(message.createdAt))
        .contextMenu { menu }
        .hoverActions(edge: .trailing, onReply: reply, onCopy: copy) { reactMenu } more: { moreMenu }
        .accessibilityLabel("\(model.agentName) said")
        .accessibilityValue(row.text ?? message.text)
    }

    private var maeveMeta: some View {
        HStack(spacing: 6) {
            if let reaction = message.reaction, reaction != .unknown {
                Text(reaction == .up ? "👍" : "👎").font(MaeveFont.timestamp)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(MaeveColor.surfaceRaised, in: .capsule)
                    .overlay(Capsule().strokeBorder(MaeveColor.hairline))
                    .accessibilityLabel(reaction == .up ? "Marked helpful" : "Marked unhelpful")
            }
            if session.readAloud.currentId == message.id {
                Button("Stop reading", systemImage: "stop.fill") { session.readAloud.stop() }
                    .buttonStyle(.icon(size: 24))
            }
        }
        .padding(.leading, MaeveSpace.xs)
    }

    private func errorView(_ error: WireError) -> some View {
        HStack(spacing: MaeveSpace.s) {
            Label(errorText(error), systemImage: "exclamationmark.triangle.fill").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger)
            Button("Retry") { retry() }.buttonStyle(.capsule(.secondary))
        }
        .padding(.leading, MaeveSpace.xs)
    }

    /// Rate-limit errors show the reset time (SPEC §4.2).
    private func errorText(_ error: WireError) -> String {
        if error.code == "rate_limit", let resets = model.status?.rateLimit?.resetsAt {
            return "Usage limit reached — resets at \(ChatFormat.time(resets))"
        }
        return error.message
    }

    /// Re-sends the last owner message before this bubble (SPEC §4.2 Retry).
    private func retry() {
        let list = model.messages(in: message.threadId)
        guard let index = list.firstIndex(where: { $0.id == message.id }),
              let owner = list[..<index].last(where: { $0.role == .owner && !$0.text.isEmpty }) else { return }
        Task { do { try await model.sendMessage(owner.text, threadId: message.threadId) } catch { failure = error.localizedDescription } }
    }

    // MARK: Shared

    private var cards: some View {
        ForEach(Array(message.cards.enumerated()), id: \.offset) { _, card in
            // One container so the chrome wraps the card once even when a card view's body yields several siblings.
            VStack(alignment: .leading, spacing: 0) { ChatCardView(card: card, message: message) }.cardChrome()
        }
    }

    private func quote(_ reply: ReplyTo) -> some View {
        Button { session.scrollTarget = reply.id } label: {
            HStack(spacing: MaeveSpace.s) {
                Capsule().fill(MaeveColor.accent).frame(width: 3, height: 26)
                Text(reply.preview).font(MaeveFont.timestamp).lineLimit(2).foregroundStyle(MaeveColor.textSecondary)
            }
            .padding(.vertical, 6).padding(.leading, MaeveSpace.s).padding(.trailing, MaeveSpace.m)
            .background(MaeveColor.fillMuted.opacity(0.6), in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
        }
        .buttonStyle(.pressable)
        .accessibilityLabel("Quoted: \(reply.preview)")
        .accessibilityHint("Jumps to the quoted message")
    }

    /// Centred timestamp between groups ("9:41 AM", "Yesterday at 18:02").
    private var stamp: some View {
        Text(ChatFormat.centred(message.createdAt)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            .frame(maxWidth: .infinity).padding(.top, MaeveSpace.l).padding(.bottom, MaeveSpace.xs)
            .accessibilityAddTraits(.isHeader)
    }

    private func reply() { session.replyTo = message }
    private func copy() { ChatClipboard.copy(message.text) }

    @ViewBuilder private var menu: some View {
        Button("Copy", systemImage: "doc.on.doc") { copy() }
        Button("Reply", systemImage: "arrowshape.turn.up.left") { reply() }
        if message.role == .maeve {
            Button("Read aloud", systemImage: "speaker.wave.2") { readAloud() }
            reactMenu
        }
        Divider()
        deleteButton
    }

    @ViewBuilder private var reactMenu: some View {
        Button(message.reaction == .up ? "Remove 👍" : "👍 Helpful") { react(.up) }
        Button(message.reaction == .down ? "Remove 👎" : "👎 Not helpful") { react(.down) }
    }

    /// The hover "more" menu: what the context menu has beyond react / reply / copy.
    @ViewBuilder private var moreMenu: some View {
        if message.role == .maeve {
            Button("Read aloud", systemImage: "speaker.wave.2") { readAloud() }
            Divider()
        }
        deleteButton
    }

    private var deleteButton: some View {
        Button("Delete", systemImage: "trash", role: .destructive) { confirmDelete = true }.disabled(!deletable)
    }

    private func readAloud() { session.readAloud.speak(message.text, id: message.id, voiceIdentifier: voiceIdentifier) }

    /// `DELETE /api/messages/:id` is 409 while streaming or while an approval / input card is still pending (PROTOCOL §3.3).
    private var deletable: Bool {
        guard message.status != .streaming else { return false }
        return !message.cards.contains { card in
            switch card {
            case .approval(let approval), .checkout(let approval): approval.status == .pending
            case .needsInput(let input): input.status == .pending
            default: false
            }
        }
    }

    private func react(_ reaction: Reaction) {
        Task { do { try await model.react(message, message.reaction == reaction ? nil : reaction) } catch { failure = error.localizedDescription } }
    }
}

/// Three pulsing dots while a bubble streams with no text yet. Reduce Motion: still dots.
struct ChatTypingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var on = false

    var body: some View {
        HStack(spacing: MaeveSpace.xs) {
            ForEach(0..<3, id: \.self) { index in
                Circle().fill(MaeveColor.textSecondary).frame(width: 6, height: 6)
                    .opacity(on || reduceMotion ? 1 : 0.3)
                    .scaleEffect(on && !reduceMotion ? 1 : 0.8)
                    .animation(reduceMotion ? nil : .easeInOut(duration: 0.6).repeatForever().delay(Double(index) * 0.2), value: on)
            }
        }
        .frame(height: 20)
        .onAppear { on = true }
        .accessibilityLabel("\u{2026}")
    }
}

/// "Sources (n)" sheet: title + host + URL, opens in the system browser (SPEC §4.2).
struct ChatSourcesSheet: View {
    @Environment(\.dismiss) private var dismiss
    let sources: [Source]

    var body: some View {
        #if os(macOS)
        // One quiet panel, like search: no title bar or Done bar. Esc or a click outside closes it.
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            Text("Sources").font(MaeveFont.title).foregroundStyle(MaeveColor.textPrimary).padding(.horizontal, MaeveSpace.s)
            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(sources.enumerated()), id: \.offset) { index, source in
                        SourceRow(index: index + 1, source: source)
                    }
                }
            }
            .frame(maxHeight: 420)
        }
        .padding(MaeveSpace.l)
        .frame(width: 480)
        .fixedSize(horizontal: false, vertical: true)
        .presentationBackground(.thickMaterial)
        #else
        list
        #endif
    }

    #if os(macOS)
    private struct SourceRow: View {
        let index: Int
        let source: Source
        @Environment(\.openURL) private var openURL
        @State private var hovering = false

        var body: some View {
            Button { if let url = URL(string: source.url) { openURL(url) } } label: {
                HStack(spacing: MaeveSpace.m) {
                    Text("\(index)").font(MaeveFont.timestamp.weight(.semibold)).foregroundStyle(MaeveColor.accent)
                        .frame(width: 26, height: 26).background(MaeveColor.accent.opacity(0.12), in: .circle)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(source.title ?? source.host ?? source.url).font(MaeveFont.label).foregroundStyle(MaeveColor.textPrimary)
                            .lineLimit(1).truncationMode(.tail)
                        Text(source.host ?? source.url).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                    }
                    Spacer(minLength: MaeveSpace.s)
                    Image(systemName: "arrow.up.right").font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(MaeveColor.textTertiary).opacity(hovering ? 1 : 0)
                }
                .padding(.horizontal, MaeveSpace.s).padding(.vertical, 7)
                .background(MaeveColor.fillMuted.opacity(hovering ? 0.8 : 0), in: .rect(cornerRadius: 12, style: .continuous))
                .contentShape(.rect)
            }
            .buttonStyle(.pressable)
            .onHover { hovering = $0 }
            .animation(Motion.gentle, value: hovering)
            .help(source.url)
        }
    }
    #endif

    private var list: some View {
        NavigationStack {
            List(Array(sources.enumerated()), id: \.offset) { _, source in
                if let url = URL(string: source.url) {
                    Link(destination: url) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(source.title ?? source.host ?? source.url).lineLimit(2)
                            Text(source.host ?? source.url).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
                        }
                    }
                } else {
                    Text(source.title ?? source.url)
                }
            }
            .navigationTitle("Sources")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}
