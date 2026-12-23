import SwiftUI

/// PROTOCOL §8.3 card catalogue → one view each (SPEC §4.5). Unknown types render the forward-compatibility line.
struct ChatCardView: View {
    @Environment(AppModel.self) private var model
    let card: Card
    let message: Message

    var body: some View {
        switch card {
        case .approval(let approval), .checkout(let approval):
            ChatApprovalCard(approval: approval, message: message)
        case .products(let products):
            ChatProductsCard(card: products, message: message)
        case .artifact(let artifact):
            ChatArtifactCard(artifact: artifact, message: message)
        case .browserTask(let task):
            ChatBrowserTaskCard(card: task, message: message)
        case .goalUpdate(let update):
            ChatGoalUpdateCard(card: update)
        case .notification(let notification):
            ChatNotificationCard(card: notification, message: message)
        case .status(let status):
            ChatStatusCard(card: status, message: message)
        case .options(let options):
            ChatOptionsCard(card: options, message: message)
        case .ideaReply(let idea):
            ChatIdeaReplyCard(card: idea)
        case .needsInput(let input):
            ChatNeedsInputCard(input: input)
        case .unknown:
            Label("\(model.agentName) sent something this version cannot show", systemImage: "questionmark.square.dashed")
                .font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
        }
    }
}

// MARK: Shared card pieces

/// The header row every inline card shares: an icon in a 20 pt slot, a semibold card title, an optional secondary subtitle,
/// and an optional trailing view (state chip, Open button).
struct ChatCardHeader<Icon: View, Trailing: View>: View {
    let title: String
    var subtitle: String? = nil
    @ViewBuilder var icon: Icon
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(alignment: .top, spacing: MaeveSpace.s) {
            icon
                .frame(width: 20, height: 20)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(MaeveFont.cardTitle)
                    .foregroundStyle(MaeveColor.textPrimary)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(2)
                }
            }
            .padding(.top, 1)
            .accessibilityElement(children: .combine)
            Spacer(minLength: 0)
            trailing
        }
    }
}

extension ChatCardHeader where Icon == ChatCardIcon {
    init(_ title: String, subtitle: String? = nil, systemImage: String, tint: Color = MaeveColor.textPrimary,
         @ViewBuilder trailing: () -> Trailing) {
        self.init(title: title, subtitle: subtitle, icon: { ChatCardIcon(systemImage: systemImage, tint: tint) }, trailing: trailing)
    }
}

extension ChatCardHeader where Icon == ChatCardIcon, Trailing == EmptyView {
    init(_ title: String, subtitle: String? = nil, systemImage: String, tint: Color = MaeveColor.textPrimary) {
        self.init(title: title, subtitle: subtitle, icon: { ChatCardIcon(systemImage: systemImage, tint: tint) }, trailing: { EmptyView() })
    }
}

struct ChatCardIcon: View {
    let systemImage: String
    var tint: Color = MaeveColor.textPrimary

    var body: some View {
        Image(systemName: systemImage).font(.system(size: 15, weight: .medium)).foregroundStyle(tint)
    }
}

extension View {
    /// Plain text field on a muted rounded box, for fields inside cards (needs-input, options, draft editors).
    func cardField() -> some View {
        textFieldStyle(.plain)
            .font(MaeveFont.secondary)
            .padding(.horizontal, MaeveSpace.m)
            .padding(.vertical, MaeveSpace.s)
            .background(MaeveColor.fillMuted, in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
    }
}

// MARK: artifact (SPEC §4.9)

struct ChatArtifactCard: View {
    @Environment(AppModel.self) private var model
    let artifact: Artifact
    let message: Message

    private var deleted: Bool { artifact.deletedAt != nil }

    var body: some View {
        HStack(spacing: MaeveSpace.m) {
            thumbnail
            VStack(alignment: .leading, spacing: 3) {
                Text(artifact.title).font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary).lineLimit(2)
                if let description = artifact.description, !description.isEmpty {
                    Text(description).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary).lineLimit(2)
                }
                HStack(spacing: 6) {
                    ChatChip(text: deleted ? "Deleted" : artifact.kind.rawValue.uppercased(), tint: MaeveColor.textSecondary)
                    if artifact.kind == .file, let entry = artifact.entry {
                        Text(entry).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary).lineLimit(1)
                    }
                    if let bytes = artifact.entryBytes ?? artifact.bytes {
                        Text(ChatFormat.bytes(bytes)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary)
                    }
                }
            }
            Spacer(minLength: 0)
            if !deleted {
                Button("Open") { model.presentedArtifact = artifact }   // Mac: split panel beside the chat; iOS: push (SPEC §4.9)
                    .buttonStyle(.capsule(.primary))
                    .accessibilityHint("Opens \(artifact.title)")
            }
        }
        .opacity(deleted ? 0.5 : 1)
    }

    @ViewBuilder private var thumbnail: some View {
        if let thumb = artifact.thumbnail, !thumb.isEmpty, !deleted {
            ChatRemoteImage(source: thumb).frame(width: 56, height: 56)
                .clipShape(.rect(cornerRadius: MaeveRadius.inner, style: .continuous))
        } else {
            Image(systemName: icon).font(.system(size: 22)).foregroundStyle(MaeveColor.textSecondary)
                .frame(width: 56, height: 56)
                .background(MaeveColor.fillMuted, in: .rect(cornerRadius: MaeveRadius.inner, style: .continuous))
        }
    }

    private var icon: String {
        switch artifact.kind {
        case .html: "globe"
        case .md: "doc.text"
        case .pdf: "doc.richtext"
        case .file, .unknown: "doc"
        }
    }
}

// MARK: browser_task (SPEC §4.7)

struct ChatBrowserTaskCard: View {
    @Environment(AppModel.self) private var model
    let card: BrowserTaskCard
    let message: Message
    @State private var confirmStop = false
    @State private var failure: String?

    private var driving: Bool { card.ownerDriving == true || card.state == .ownerDriving }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            ChatCardHeader(title: title, subtitle: card.url) { favicon } trailing: {
                if !stateText.isEmpty { ChatChip(text: stateText, tint: stateTint) }
            }
            if card.state == .needsLogin {
                Text("This site needs you to sign in.").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary)
            }
            HStack(spacing: MaeveSpace.s) {
                #if os(macOS)
                if card.state == .needsLogin, !driving {
                    Button("I'll take over") { run { try await model.browserTakeover(driving: true) } }.buttonStyle(.capsule(.primary))
                }
                #endif
                if driving {
                    Button("Done") { run { try await model.browserTakeover(driving: false) } }.buttonStyle(.capsule(.primary))
                }
                #if os(macOS)
                Button("Show browser", systemImage: "macwindow") { run { try await model.openBrowser() } }.buttonStyle(.capsule())
                #else
                if card.state == .needsLogin, !driving {
                    Text("Finish on your Mac").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                }
                #endif
                if card.state == .running || card.state == .needsLogin || driving {
                    Button("Stop", systemImage: "stop.fill", role: .destructive) { confirmStop = true }.buttonStyle(.capsule(.destructive))
                }
            }
            if let cart = card.cart, let merchant = cart.merchant {
                Label("Cart at \(merchant) · ^[\(cart.count ?? 0) item](inflect: true)", systemImage: "cart")
                    .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
            if let failure { Text(failure).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger) }
        }
        .confirmationDialog("Stop browsing?", isPresented: $confirmStop, titleVisibility: .visible) {
            Button("Stop", role: .destructive) { run { try await model.browserStop(threadId: card.threadId ?? message.threadId) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("\(model.agentName) stops what it is doing in the browser.")
        }
    }

    @ViewBuilder private var favicon: some View {
        if let favicon = card.favicon, let url = URL(string: favicon) {
            AsyncImage(url: url) { image in image.resizable().scaledToFit() } placeholder: { ChatCardIcon(systemImage: "globe") }
                .frame(width: 18, height: 18)
                .clipShape(.rect(cornerRadius: 4, style: .continuous))
        } else {
            ChatCardIcon(systemImage: "globe")
        }
    }

    private var title: String {
        if let host = card.host, let pageTitle = card.title, !pageTitle.isEmpty { return "Browsing \(host) — \(pageTitle)" }
        return "Browsing \(card.host ?? "the web")"
    }

    private var stateText: String {
        if driving { return "You're driving" }
        switch card.state {
        case .running: return "Browsing"
        case .needsLogin: return "Needs you"
        case .ownerDriving: return "You're driving"
        case .stopped: return "Stopped"
        case .idle: return "Idle"
        case .unknown: return ""
        }
    }

    private var stateTint: Color {
        switch card.state {
        case .running: MaeveColor.accent
        case .needsLogin, .ownerDriving: MaeveColor.warning
        default: MaeveColor.textSecondary
        }
    }

    private func run(_ action: @escaping @Sendable @MainActor () async throws -> Void) {
        Task { do { try await action(); failure = nil } catch { failure = error.localizedDescription } }
    }
}

// MARK: goal_update (SPEC §4.10)

struct ChatGoalUpdateCard: View {
    @Environment(AppModel.self) private var model
    let card: GoalUpdateCard
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            ChatCardHeader(card.title, subtitle: card.progress, systemImage: "target") {
                if !statusText.isEmpty {
                    ChatChip(text: statusText, tint: card.status == .needsYou ? MaeveColor.warning : card.status == .done ? MaeveColor.success : MaeveColor.textSecondary)
                }
            }
            if let message = card.message, !message.isEmpty {
                Text(message).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary)
            }
            if let steps = card.steps, !steps.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
                        HStack(alignment: .firstTextBaseline, spacing: MaeveSpace.s) {
                            Image(systemName: step.done ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(step.done ? MaeveColor.success : MaeveColor.textTertiary)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(step.title)
                                    .foregroundStyle(step.done ? MaeveColor.textSecondary : MaeveColor.textPrimary)
                                    .strikethrough(step.done, color: MaeveColor.textTertiary)
                                if let note = step.note, !note.isEmpty {
                                    Text(note).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                                }
                            }
                        }
                        .font(MaeveFont.secondary)
                        .accessibilityElement(children: .combine)
                        .accessibilityValue(step.done ? "Done" : "Not done")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .innerBox()
            }
            if let next = card.nextRunAt {
                Label("Next run \(ChatFormat.relative(next))", systemImage: "clock")
                    .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            }
            HStack(spacing: MaeveSpace.s) {
                Button("Open goal") { model.open(CardRef(goalId: card.goalId), threadId: nil) }.buttonStyle(.capsule(.primary))
                Button("Discuss") {
                    Task { do { try await model.createThread(goalId: card.goalId) } catch { failure = error.localizedDescription } }
                }
                .buttonStyle(.capsule())
            }
            if let failure { Text(failure).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger) }
        }
    }

    private var statusText: String {
        switch card.status {
        case .needsYou: "Needs you"
        case .unknown: ""
        default: card.status.rawValue.capitalized
        }
    }
}

// MARK: notification (SPEC §4.13)

struct ChatNotificationCard: View {
    @Environment(AppModel.self) private var model
    let card: NotificationCard
    let message: Message

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            ChatCardHeader(card.title, subtitle: ChatFormat.stamp(card.createdAt ?? message.createdAt), systemImage: icon,
                           tint: card.priority == .high ? MaeveColor.warning : MaeveColor.textPrimary) {
                if let ref = card.ref, ref != CardRef() {   // an empty ref opens nothing: no button
                    Button("Open") { model.open(ref, threadId: message.threadId) }.buttonStyle(.capsule())
                }
            }
            if let body = card.body, !body.isEmpty, card.details?.isEmpty ?? true {   // with details, the body is the banner's line
                Text(body).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary).lineLimit(6)
            }
            if let details = card.details, !details.isEmpty {
                ChatMarkdown(markdown: details, messageId: message.id).font(MaeveFont.secondary)
            }
            if let link = card.link {
                Link(destination: link.url) { Label(link.label, systemImage: "arrow.up.right.square") }
                    .buttonStyle(.capsule(.primary))
                    .help(link.url.absoluteString)
            }
            if let prefill = card.replyPrefill {
                Button("Reply", systemImage: "arrowshape.turn.up.left") {
                    model.select(thread: "main")
                    model.composerPrefill = prefill
                }
                .buttonStyle(.capsule(.primary))
            }
            if let nudgeId = card.nudgeId { NudgeFeedbackRow(nudgeId: nudgeId) }
        }
    }

    private var icon: String {
        switch card.source {
        case .approval: "hand.raised"
        case .input: "key"
        case .goal: "target"
        case .idea: "lightbulb"
        case .browser: "globe"
        case .reflection: "moon.stars"
        case .followup: "clock"
        case .channel: "message"
        default: "bell"
        }
    }
}

/// Useful / Not useful under an awareness nudge (PROTOCOL §3.22: three "not useful" mute that kind).
/// ponytail: the answer lives in view state, so the buttons come back after a relaunch; the server keeps one answer per nudge.
struct NudgeFeedbackRow: View {
    @Environment(AppModel.self) private var model
    let nudgeId: String
    @State private var answer: Bool?

    var body: some View {
        HStack(spacing: MaeveSpace.s) {
            if let answer {
                Text(answer ? "Noted as useful." : "Noted as not useful.").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
            } else {
                Button("Useful", systemImage: "hand.thumbsup") { send(true) }
                Button("Not useful", systemImage: "hand.thumbsdown") { send(false) }
            }
        }
        .buttonStyle(.capsule())
    }

    private func send(_ useful: Bool) {
        answer = useful
        Task {
            do { _ = try await model.api.nudgeFeedback(nudgeId, useful: useful) } catch {
                answer = nil
                model.report(error)
            }
        }
    }
}

// MARK: status (PROTOCOL §8.3)

struct ChatStatusCard: View {
    @Environment(AppModel.self) private var model
    let card: StatusCard
    let message: Message
    @State private var fileText: String?
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            ChatCardHeader(card.title, systemImage: icon, tint: tint)
            if let body = card.body, !body.isEmpty {
                Text(body).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textPrimary)
            }
            if let ref = card.ref { refView(ref) }
            if let actions = card.actions, !actions.isEmpty {
                HStack(spacing: MaeveSpace.s) {
                    ForEach(actions) { action in
                        Button(action.label) { run(action) }.buttonStyle(.capsule())
                    }
                }
                .padding(.top, MaeveSpace.xs)
            }
            if let failure { Text(failure).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger) }
        }
        .maeveSheet(isPresented: Binding(get: { fileText != nil }, set: { if !$0 { fileText = nil } })) {
            ChatTextSheet(title: card.ref?.path.map { ($0 as NSString).lastPathComponent } ?? "File", text: fileText ?? "")
        }
    }

    @ViewBuilder private func refView(_ ref: CardRef) -> some View {
        if let path = ref.path {
            Button(Self.refLabel(path), systemImage: "doc.text") { openPath(path) }
                .buttonStyle(.plain).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.accent)
        } else if ref.threadId != nil || ref.approvalId != nil || ref.goalId != nil || ref.artifactId != nil || ref.ideaId != nil {
            Button("Open") { model.open(ref, threadId: message.threadId) }.buttonStyle(.capsule())
        }
    }

    /// The ref button never shows the path itself.
    static func refLabel(_ path: String) -> String {
        if path.hasPrefix("memory/") { return "Open memory" }
        if path == "CLAUDE.md" || path.hasPrefix(".claude/") { return "Open instructions" }
        return "Open file"
    }

    /// Memory and CLAUDE.md paths open the Memory editor (Settings); other paths open read-only via `GET /api/files/raw`.
    private func openPath(_ path: String) {
        if path.hasPrefix("memory/") || path == "CLAUDE.md" { model.select(tab: .settings); return }
        Task {
            do { fileText = String(decoding: try await model.api.fileRaw(path: path), as: UTF8.self) } catch { failure = error.localizedDescription }
        }
    }

    private func run(_ action: StatusAction) {
        Task { do { try await model.cardAction(message, action.id) } catch { failure = error.localizedDescription } }
    }

    private var icon: String {
        switch card.level {
        case .success: "checkmark.circle"
        case .warning: "exclamationmark.triangle"
        case .error: "xmark.octagon"
        default: "info.circle"
        }
    }

    private var tint: Color {
        switch card.level {
        case .success: MaeveColor.success
        case .warning: MaeveColor.warning
        case .error: MaeveColor.danger
        default: MaeveColor.textPrimary
        }
    }
}

// MARK: options / proposal (SPEC §3.1, §4.9)

struct ChatOptionsCard: View {
    @Environment(AppModel.self) private var model
    let card: OptionsCard
    let message: Message
    @State private var custom = ""
    @State private var failure: String?

    private var answered: Bool { card.selected != nil }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            ChatCardHeader(card.prompt, systemImage: card.variant == "proposal" ? "hammer" : "questionmark.circle")
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: MaeveSpace.s)], alignment: .leading, spacing: MaeveSpace.s) {
                ForEach(card.choices) { choice in choiceButton(choice) }
            }
            if card.allowCustom == true, !answered {
                HStack(spacing: MaeveSpace.s) {
                    TextField("Something else…", text: $custom).cardField().onSubmit(sendCustom)
                    Button("Send") { sendCustom() }
                        .buttonStyle(.capsule(.primary))
                        .disabled(custom.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            if let failure { Text(failure).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger) }
        }
    }

    @ViewBuilder private func choiceButton(_ choice: OptionChoice) -> some View {
        if card.selected == choice.id {
            Button {} label: { choiceLabel(choice, selected: true) }
                .buttonStyle(.capsule(.primary, fullWidth: true)).allowsHitTesting(false).accessibilityValue("Selected")
        } else {
            Button { choose(choice) } label: { choiceLabel(choice, selected: false) }
                .buttonStyle(.capsule(.secondary, fullWidth: true)).disabled(answered)
        }
    }

    /// Long choices wrap to two lines instead of truncating inside the capsule.
    private func choiceLabel(_ choice: OptionChoice, selected: Bool) -> some View {
        HStack(spacing: 6) {
            if selected { Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)) }
            Text(choice.label).lineLimit(2).multilineTextAlignment(.center)
        }
    }

    private func choose(_ choice: OptionChoice) {
        send(choice.text ?? choice.label, choiceId: choice.id)
    }

    private func sendCustom() {
        let text = custom.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        custom = ""
        send(text, choiceId: nil)
    }

    private func send(_ text: String, choiceId: String?) {
        let intent = Intent(type: .option, cardId: card.id, choiceId: choiceId)
        Task { do { try await model.sendMessage(text, threadId: message.threadId, intent: intent) } catch { failure = error.localizedDescription } }
    }
}

// MARK: idea_reply (SPEC §4.11)

struct ChatIdeaReplyCard: View {
    let card: IdeaReplyCard

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            ChatCardHeader(card.title, subtitle: "From your ideas", systemImage: "lightbulb", tint: MaeveColor.warning)
            if let why = card.whyNow, !why.isEmpty {
                Text(why).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
            }
        }
    }
}

// MARK: needs_input (SPEC §4.5, PROTOCOL §3.16)

struct ChatNeedsInputCard: View {
    @Environment(AppModel.self) private var model
    let input: InputRequest
    @State private var values: [String: String] = [:]
    @State private var revealed: Set<String> = []
    @State private var busy = false
    @State private var failure: String?

    private var complete: Bool { input.fields.allSatisfy { !(values[$0.name] ?? "").isEmpty } }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.m) {
            ChatCardHeader(input.title, systemImage: "key")
            if let body = input.body, !body.isEmpty {
                Text(body).font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
            }
            switch input.status {
            case .pending:
                fields
                HStack(spacing: MaeveSpace.s) {
                    Button("Save") { save() }.buttonStyle(.capsule(.primary)).disabled(!complete || busy)
                    Button("Cancel", role: .cancel) { cancel() }.buttonStyle(.capsule()).disabled(busy)
                }
            case .done:
                Label(doneText, systemImage: "checkmark.seal.fill").foregroundStyle(MaeveColor.success).font(MaeveFont.secondary)
            case .cancelled:
                Label("Cancelled", systemImage: "xmark.circle").foregroundStyle(MaeveColor.textSecondary).font(MaeveFont.secondary)
            case .unknown:
                EmptyView()
            }
            if let failure { Text(failure).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger) }
        }
    }

    private var doneText: String {
        let secrets = input.fields.filter { $0.kind == .secret }.map { "$\($0.name)" }
        return secrets.isEmpty ? "Saved" : "Stored as \(secrets.joined(separator: ", ")) in your Keychain"
    }

    /// Secret fields: `SecureField`, visibility toggle, never prefilled, no autocorrection (SPEC §4.5).
    private var fields: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            ForEach(Array(input.fields.enumerated()), id: \.offset) { _, field in
                VStack(alignment: .leading, spacing: MaeveSpace.xs) {
                    Text(field.label ?? field.name).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary)
                    HStack {
                        if field.kind == .secret, !revealed.contains(field.name) {
                            SecureField(field.hint ?? "", text: binding(field.name))
                        } else {
                            TextField(field.hint ?? "", text: binding(field.name))
                        }
                        if field.kind == .secret {
                            Button(revealed.contains(field.name) ? "Hide" : "Show", systemImage: revealed.contains(field.name) ? "eye.slash" : "eye") {
                                if revealed.contains(field.name) { revealed.remove(field.name) } else { revealed.insert(field.name) }
                            }
                            .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(MaeveColor.textSecondary)
                        }
                    }
                    .cardField()
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                }
            }
        }
    }

    private func binding(_ name: String) -> Binding<String> {
        Binding(get: { values[name] ?? "" }, set: { values[name] = $0 })
    }

    /// Values are sent once and cleared from memory (SPEC §4.5).
    private func save() {
        busy = true
        let payload = values
        values = [:]
        Task {
            do { try await model.submitInput(input.id, values: payload); failure = nil } catch { failure = error.localizedDescription; values = payload }
            busy = false
        }
    }

    private func cancel() {
        busy = true
        Task {
            do { try await model.cancelInput(input.id); failure = nil } catch { failure = error.localizedDescription }
            busy = false
        }
    }
}
