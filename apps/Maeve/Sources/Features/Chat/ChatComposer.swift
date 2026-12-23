import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// One pending attachment in the composer (SPEC §4.3: ≤ 4 per message).
struct ChatComposerAttachment: Identifiable {
    let id = UUID()
    var name: String
    var kind: AttachmentKind
    var mediaType: String
    var data: Data
    var preview: Image?

    var upload: AttachmentUpload { AttachmentUpload(kind: kind, mediaType: mediaType, bytes: data, name: name) }
}

/// SPEC §4.3 composer as the floating `ComposerCapsule` (docs/design/REDESIGN.md): "+" menu (photo / file), the multi-line
/// field (1–6 lines, grows smoothly), the morphing trailing button (mic → send → stop; ⌘⏎ sends), dictation with the
/// waveform (Stop keeps the text, Cancel restores it), drag-and-drop and (Mac) paste, attachment chips with remove,
/// the reply quote chip, the effort chip, and the "Queued" pill while Maeve works (sending then queues).
struct ChatComposer: View {
    @Environment(AppModel.self) private var model
    @Environment(ChatSession.self) private var session
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let threadId: String
    @State private var text = Credentials.setting("MAEVE_DRAFT") ?? ""   // dev shortcut: prefilled draft for screenshots
    @State private var attachments: [ChatComposerAttachment] = []
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var showPhotos = false
    @State private var showFiles = false
    @State private var dictation = ChatDictation()
    @State private var textBeforeDictation = ""
    @State private var failure: String?
    @State private var commandIndex = 0
    @FocusState private var focused: Bool
    #if os(macOS)
    @State private var pasteMonitor: Any?
    #endif

    private static let maxAttachments = 10
    private static let maxFileBytes = 10_000_000
    private static let maxImageBytes = 5_000_000

    private var running: Bool { model.thread(threadId)?.state == .running || model.turns[threadId] != nil }
    private var canSend: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty }
    /// The "/" menu's rows for what is typed; `nil` when the text is not a command.
    private var commands: [SlashCommand]? { ChatCommands.matches(for: text, in: ChatCommands.all(model)) }
    /// The approval card the keyboard answers: the oldest one waiting in this chat.
    private var pendingApproval: Approval? { model.pendingApprovals.first { ($0.cardThreadId ?? $0.threadId) == threadId } }
    private var answering: Approval? { text.isEmpty && attachments.isEmpty ? pendingApproval : nil }
    private var action: ComposerAction {
        if dictation.isListening { return .stop }
        if canSend { return .send }
        return running ? .stop : .mic
    }

    var body: some View {
        VStack(alignment: .leading, spacing: MaeveSpace.s) {
            if let reply = session.replyTo { replyChip(reply).transition(.opacity.combined(with: .move(edge: .bottom))) }
            if !attachments.isEmpty { attachmentChips }
            if let failure {
                Label(failure, systemImage: "exclamationmark.triangle").font(MaeveFont.timestamp).foregroundStyle(MaeveColor.danger)
                    .padding(.horizontal, MaeveSpace.m)
            }
            if running, canSend { queuedPill.frame(maxWidth: .infinity).transition(.opacity) }
            if let commands {
                SlashCommandMenu(commands: commands, selected: min(commandIndex, commands.count - 1), pick: pick)
                    .transition(.opacity.combined(with: .offset(y: 6)))
            }
            capsule
            footer
        }
        .animation(Motion.respecting(reduceMotion, Motion.gentle), value: commands != nil)
        .onChange(of: text) { _, _ in commandIndex = 0 }
        .onChange(of: model.skillDraft, initial: true) { _, draft in if let draft { text = draft; model.skillDraft = nil; focused = true } }   // Skills → "Use in chat"
        #if os(macOS)
        // The keyboard goes to the composer without a click: on launch, on a new chat, and when coming back to the Chat tab.
        .task { try? await Task.sleep(for: .milliseconds(300)); focused = true }   // after the window's own first-field focus (the sidebar search)
        .onChange(of: threadId) { _, _ in focused = true }
        .onChange(of: model.selectedTab) { _, tab in if tab == .chat { focused = true } }
        #endif
        .onChange(of: pendingApproval?.id) { _, id in
            session.approvalChoice = 0
            if id != nil { focused = true }   // the keys below answer the card straight away
        }
        .background {
            // ⌘Return pays: a checkout never goes through on a bare Return.
            if let approval = answering, approval.isCheckout {
                Button("Allow purchase") { confirm(approval) }.keyboardShortcut(.return, modifiers: .command).opacity(0).accessibilityHidden(true)
            }
        }
        .onChange(of: model.composerPrefill, initial: true) { _, prefill in
            guard let prefill else { return }
            text = prefill
            focused = true
            model.composerPrefill = nil
        }
        .animation(Motion.respecting(reduceMotion, Motion.gentle), value: running && canSend)
        .animation(Motion.respecting(reduceMotion, Motion.gentle), value: session.replyTo?.id)
        .onChange(of: photoItems) { _, items in
            guard !items.isEmpty else { return }
            Task { await addPhotos(items) }
        }
        .onChange(of: dictation.transcript) { _, transcript in
            guard dictation.isListening, !transcript.isEmpty else { return }
            text = textBeforeDictation.isEmpty ? transcript : textBeforeDictation + " " + transcript
        }
        .photosPicker(isPresented: $showPhotos, selection: $photoItems, maxSelectionCount: Self.maxAttachments, matching: .images)
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            for url in (try? result.get()) ?? [] { add(url: url) }
        }
        .onChange(of: session.dropped) { _, urls in
            guard !urls.isEmpty else { return }
            for url in urls { add(url: url) }
            session.dropped = []
        }
        #if os(macOS)
        // ⌘V with a file or an image on the clipboard attaches it. A key monitor, because the focused text field takes ⌘V
        // itself and pastes nothing for a picture.
        .onAppear {
            guard pasteMonitor == nil else { return }
            pasteMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
                guard event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command, event.charactersIgnoringModifiers == "v",
                      model.selectedTab == .chat else { return event }
                return pasteAttachments() ? nil : event
            }
        }
        .onDisappear { if let pasteMonitor { NSEvent.removeMonitor(pasteMonitor) }; pasteMonitor = nil }
        #endif
    }

    // MARK: Capsule

    private var capsule: some View {
        ComposerCapsule(action: action, isFocused: focused, onAction: perform) {
            TextField("Message", text: $text, axis: .vertical)
                .lineLimit(1...6)
                .scrollIndicators(.never)   // past 6 lines it scrolls, without a bar
                .focused($focused)
                .onKeyPress(keys: [.return, .tab, Self.backtab, .upArrow, .downArrow, .escape], phases: .down, action: handleKey)
                .accessibilityLabel("Message")
                #if os(macOS)
                .onChange(of: text) { old, new in adoptDroppedPaths(old, new) }
                #endif
                .accessibilityHint("Return sends; Shift Return adds a new line")
        } leading: {
            addMenu
        } trailing: {
            HStack(spacing: MaeveSpace.xs) {
                if dictation.isListening {
                    WaveformBars(active: true, barCount: 20, color: MaeveColor.accent)
                        .frame(width: 56, height: 18)
                        .accessibilityLabel("Listening")
                    Button("Cancel dictation", systemImage: "xmark") { dictation.stop(); text = textBeforeDictation }
                        .buttonStyle(.icon)
                } else {
                    if let effort = model.settings?.effort, effort != .unknown, text.isEmpty { effortChip(effort) }
                    if running, canSend {   // the main button sends (queues); stopping stays one tap away
                        Button("Stop", systemImage: "stop.circle") { stopTurn() }
                            .buttonStyle(.icon)
                            .accessibilityHint("Stops \(model.agentName) (Command Period)")
                    }
                }
            }
            .frame(height: 32)
        }
        .animation(Motion.respecting(reduceMotion), value: dictation.isListening)
        .animation(Motion.respecting(reduceMotion, Motion.gentle), value: text)   // the capsule grows smoothly with new lines
    }

    // MARK: Keys

    /// Shift-Tab arrives as its own character on the Mac.
    private static let backtab = KeyEquivalent("\u{19}")

    /// Command menu open: ↑ ↓ move, Tab / Return pick, Esc closes. An approval waiting and nothing typed: Tab / Shift-Tab move
    /// between its choices, Return confirms, Esc denies. Otherwise Shift-Tab changes the permission mode and Return sends
    /// (Shift- or Option-Return adds a line).
    private func handleKey(_ press: KeyPress) -> KeyPress.Result {
        let back = press.key == Self.backtab || (press.key == .tab && press.modifiers.contains(.shift))
        let tab = press.key == .tab || press.key == Self.backtab
        let newline = press.key == .return && (press.modifiers.contains(.shift) || press.modifiers.contains(.option))
        if let commands {
            let count = commands.count, index = min(commandIndex, count - 1)
            switch press.key {
            case .upArrow: commandIndex = (index - 1 + count) % count
            case .downArrow: commandIndex = (index + 1) % count
            case .escape: text = ""
            case _ where tab || (press.key == .return && !newline): pick(commands[index])
            default: return .ignored
            }
            return .handled
        }
        if let approval = answering {
            let count = approval.keyChoices.count
            switch press.key {
            case _ where tab: session.approvalChoice = (session.approvalChoice + (back ? count - 1 : 1)) % count
            case .return where !newline: if !approval.isCheckout { confirm(approval) }
            case .escape: session.keyDecision = ApprovalKeyDecision(approvalId: approval.id, kind: .deny, scope: nil)
            default: return .ignored
            }
            return .handled
        }
        if back { ChatCommands.cycleCaution(model); return .handled }
        guard press.key == .return, !newline else { return .ignored }
        if canSend { send() }
        return .handled
    }

    private func confirm(_ approval: Approval) {
        let choices = approval.keyChoices, choice = choices[min(session.approvalChoice, choices.count - 1)]
        session.keyDecision = ApprovalKeyDecision(approvalId: approval.id, kind: choice.kind, scope: choice.scope)
    }

    private func pick(_ command: SlashCommand) {
        if command.insert || !command.children.isEmpty { text = "/\(command.name) "; return }
        text = ""
        command.run()
    }

    /// Under the capsule: the permission mode (click or Shift-Tab changes it) and the key hints.
    @ViewBuilder private var footer: some View {
        if let caution = model.settings?.caution {
            HStack(spacing: MaeveSpace.s) {
                Button { ChatCommands.cycleCaution(model) } label: {
                    Label(ChatCommands.title(caution), systemImage: ChatCommands.icon(caution))
                        .font(MaeveFont.timestamp.weight(.medium))
                        .foregroundStyle(caution == .autopilot ? MaeveColor.accent : MaeveColor.textSecondary)
                        .contentTransition(.opacity)
                }
                .buttonStyle(.pressable)
                .help("Permission mode — Shift-Tab changes it")
                .accessibilityLabel("Permission mode: \(ChatCommands.title(caution)). Changes on tap")
                #if os(macOS)
                Text(answering != nil ? (answering?.isCheckout == true ? "⇥ switch · ⌘⏎ pay · esc deny" : "⇥ switch · ⏎ confirm · esc deny") : "⇧⇥ mode · / commands")
                    .font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary)
                #endif
                Spacer(minLength: 0)
            }
            .padding(.horizontal, MaeveSpace.l)
            .animation(Motion.gentle, value: caution)
        }
    }

    private func perform(_ action: ComposerAction) {
        switch action {
        case .send: send()
        case .mic: startDictation()
        case .stop: if dictation.isListening { dictation.stop() } else { stopTurn() }
        }
    }

    private var addMenu: some View {
        Menu {
            Button("Photo", systemImage: "photo") { showPhotos = true }
            Button("File", systemImage: "doc") { showFiles = true }
        } label: {
            Image(systemName: "plus").font(.system(size: 17)).foregroundStyle(MaeveColor.textSecondary)
                .frame(width: 32, height: 32).contentShape(.circle)
        }
        .menuIndicator(.hidden)
        #if os(macOS)
        .menuStyle(.button)
        .buttonStyle(.icon)
        #endif
        .fixedSize()
        .disabled(attachments.count >= 4)
        .accessibilityLabel("Attach photo or file")
    }

    private var queuedPill: some View {
        Label("\(model.agentName) is working — this will be queued", systemImage: "clock")
            .font(MaeveFont.timestamp)
            .foregroundStyle(MaeveColor.textSecondary)
            .padding(.horizontal, MaeveSpace.m).padding(.vertical, 5)
            .background(MaeveColor.fillMuted, in: .capsule)
    }

    private func effortChip(_ effort: Effort) -> some View {
        Button(effort.rawValue.capitalized) { model.select(tab: .settings) }
            .font(MaeveFont.timestamp.weight(.semibold))
            .foregroundStyle(MaeveColor.textSecondary)
            .padding(.horizontal, 10).frame(height: 26)
            .background(MaeveColor.fillMuted, in: .capsule)
            .buttonStyle(.pressable)
            .accessibilityLabel("Effort \(effort.rawValue). Opens Settings")
    }

    private func replyChip(_ reply: Message) -> some View {
        HStack(spacing: MaeveSpace.s) {
            Capsule().fill(MaeveColor.accent).frame(width: 3, height: 28)
            VStack(alignment: .leading, spacing: 1) {
                Text(reply.role == .owner ? "Replying to you" : "Replying to \(model.agentName)").font(MaeveFont.timestamp.weight(.semibold))
                    .foregroundStyle(MaeveColor.textPrimary)
                Text(reply.text.isEmpty ? "(card)" : reply.text).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
            }
            Spacer(minLength: 0)
            Button("Dismiss quote", systemImage: "xmark") { session.replyTo = nil }.buttonStyle(.icon(size: 26))
        }
        .padding(.leading, MaeveSpace.m).padding(.trailing, 6).padding(.vertical, 6)
        .background(MaeveColor.surfaceRaised, in: .rect(cornerRadius: MaeveRadius.tile, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: MaeveRadius.tile, style: .continuous).strokeBorder(MaeveColor.hairline))
        .softShadow(small: true)
    }

    private var attachmentChips: some View {
        ScrollView(.horizontal) {
            HStack(spacing: MaeveSpace.s) {
                ForEach(attachments) { attachment in
                    HStack(spacing: 6) {
                        if let preview = attachment.preview {
                            preview.resizable().scaledToFill().frame(width: 28, height: 28).clipShape(.circle)
                        } else {
                            Image(systemName: "doc.fill").foregroundStyle(MaeveColor.textSecondary).frame(width: 28, height: 28)
                                .background(MaeveColor.fillMuted, in: .circle)
                        }
                        Text(attachment.name).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                        Button("Remove \(attachment.name)", systemImage: "xmark.circle.fill") { attachments.removeAll { $0.id == attachment.id } }
                            .labelStyle(.iconOnly).buttonStyle(.pressable).foregroundStyle(MaeveColor.textTertiary)
                    }
                    .padding(.leading, 4).padding(.trailing, 8).padding(.vertical, 4)
                    .background(MaeveColor.surfaceRaised, in: .capsule)
                    .overlay(Capsule().strokeBorder(MaeveColor.hairline))
                    .softShadow(small: true)
                }
            }
            .padding(MaeveSpace.xs)
        }
        .scrollIndicators(.hidden)
    }

    // MARK: Actions

    private func send() {
        guard canSend else { return }
        if dictation.isListening { dictation.stop() }
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let uploads = attachments.map(\.upload)
        let reply = session.replyTo
        text = ""
        attachments = []
        session.replyTo = nil
        failure = nil
        Task {
            do {
                try await model.sendMessage(body, threadId: threadId, attachments: uploads, replyTo: reply)
            } catch {
                failure = error.localizedDescription
                text = body   // nothing is lost
            }
        }
    }

    private func stopTurn() {
        Task { _ = try? await model.stop(threadId: threadId) }
    }

    private func startDictation() {
        textBeforeDictation = text
        Task {
            guard await dictation.requestAccess() else {
                failure = "Allow the microphone and speech recognition in Settings to dictate."
                return
            }
            do { try dictation.start(); failure = nil } catch { failure = "No microphone is available." }
        }
    }

    private func addPhotos(_ items: [PhotosPickerItem]) async {
        for (index, item) in items.enumerated() where attachments.count < Self.maxAttachments {
            guard let data = try? await item.loadTransferable(type: Data.self) else { continue }
            addImage(data, name: "photo-\(attachments.count + index + 1)")
        }
        photoItems = []
    }

    /// Downscales to ≤ 1600 px / ≤ 5 MB (SPEC §4.3) and keeps a thumbnail for the chip.
    private func addImage(_ data: Data, name: String) {
        guard attachments.count < Self.maxAttachments else { failure = "Up to \(Self.maxAttachments) attachments per message."; return }
        guard let prepared = ChatImageData.prepareUpload(data, maxBytes: Self.maxImageBytes) else { failure = "That image could not be read."; return }
        guard prepared.data.count <= Self.maxImageBytes else { failure = "Images must be under 5 MB."; return }
        let preview = ChatImageData.decode(prepared.data).map { Image(decorative: $0, scale: 1) }
        let ext = prepared.mediaType == "image/jpeg" ? "jpg" : (UTType(mimeType: prepared.mediaType)?.preferredFilenameExtension ?? "img")
        let base = (name as NSString).deletingPathExtension
        attachments.append(ChatComposerAttachment(name: "\(base).\(ext)", kind: .image, mediaType: prepared.mediaType, data: prepared.data, preview: preview))
        failure = nil
    }

    #if os(macOS)
    /// A file dropped on the message box itself arrives as its path inserted into the text (the field takes the drop, not the chat):
    /// attach the file and take the path back out.
    /// ponytail: a pasted path to an existing file is attached too; a path typed by hand is not (it arrives one character at a time).
    private func adoptDroppedPaths(_ old: String, _ new: String) {
        guard new.count > old.count + 1 else { return }
        let head = old.commonPrefix(with: new)
        let tail = String(old.dropFirst(head.count))
        guard new.hasSuffix(tail) else { return }
        let lines = new.dropFirst(head.count).dropLast(tail.count).split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let urls = lines.compactMap { line -> URL? in
            guard let url = line.hasPrefix("file://") ? URL(string: line) : line.hasPrefix("/") ? URL(fileURLWithPath: line) : nil else { return nil }
            var isFolder: ObjCBool = false
            return FileManager.default.fileExists(atPath: url.path, isDirectory: &isFolder) && !isFolder.boolValue ? url : nil
        }
        guard !urls.isEmpty, urls.count == lines.count else { return }
        text = head + tail
        for url in urls { add(url: url) }
    }
    #endif

    private func add(url: URL) {
        guard attachments.count < Self.maxAttachments else { failure = "Up to \(Self.maxAttachments) attachments per message."; return }
        guard url.isFileURL else { failure = "That is a link, not a file. Save it first, then drop the file."; return }   // never fetch a dropped web address
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else { failure = "Couldn't read \(url.lastPathComponent)."; return }
        let type = UTType(filenameExtension: url.pathExtension)
        // a picture the model can be shown goes as an image; anything else (any type) is saved for the agent to open
        if type?.conforms(to: .image) == true, ChatImageData.prepareUpload(data, maxBytes: Self.maxImageBytes) != nil { addImage(data, name: url.lastPathComponent); return }
        guard data.count <= Self.maxFileBytes else { failure = "\(url.lastPathComponent) is over 10 MB."; return }
        let mediaType = url.pathExtension.lowercased() == "md" ? "text/markdown" : (type?.preferredMIMEType ?? "application/octet-stream")
        attachments.append(ChatComposerAttachment(name: url.lastPathComponent, kind: .file, mediaType: mediaType, data: data, preview: nil))
        failure = nil
    }

    #if os(macOS)
    /// ⌘V: files copied in Finder, or a picture (a screenshot, an image copied from a page). False = nothing to attach, so the
    /// key goes on to the text field as an ordinary paste.
    private func pasteAttachments() -> Bool {
        let board = NSPasteboard.general
        if let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty {
            for url in urls { add(url: url) }
            return true
        }
        guard board.string(forType: .string) == nil else { return false }   // text wins: copied text often carries a picture of itself
        guard let data = board.data(forType: .png) ?? board.data(forType: .tiff) else { return false }
        addImage(data, name: "pasted.png")
        return true
    }
    #endif
}
