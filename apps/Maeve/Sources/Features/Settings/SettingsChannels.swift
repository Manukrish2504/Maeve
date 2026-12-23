import SwiftUI

/// SPEC §4.15/§4.20 Channels: the WhatsApp card with its status chip states, Link → inline QR, Unlink, mode, allowed
/// numbers, Notify and Reply-in-WhatsApp toggles, Learn more. Telegram/Messenger/iMessage are out of scope (ARCH, §15.2).
struct ChannelsSection: View {
    @Environment(AppModel.self) private var model
    @State private var confirmUnlink = false
    @State private var learnMore = false
    @State private var newNumber = ""
    @State private var alert: String?
    @State private var pickingWatch = Credentials.setting("MAEVE_PICK_WATCH") == "1"   // dev shortcut: open the watched-chat picker for screenshots

    static let caveat = "Maeve connects as a linked device through whatsmeow, an unofficial WhatsApp Web client. Use it for personal, low-volume messaging. WhatsApp may ask you to re-link after about 20 days."

    private var whatsapp: Channel? { model.channels.first { $0.channel == "whatsapp" } }

    var body: some View {
        Form {
            if let channel = whatsapp {
                Section {
                    HStack {
                        Label("WhatsApp", systemImage: "message.fill")
                        Spacer()
                        WhatsAppStatusChip(channel: channel)
                    }
                    switch channel.status {
                    case .unlinked, .unknown:
                        Button("Link") { link() }
                    case .qr:
                        // SPEC §4.20: the QR shows inline, auto-refreshed from `channel.updated`
                        if let qr = channel.qrPng, let image = SettingsUI.image(dataURL: qr) {
                            image.resizable().interpolation(.none).scaledToFit().frame(width: 220, height: 220)
                                .frame(maxWidth: .infinity)
                        } else {
                            ProgressView().frame(maxWidth: .infinity)
                        }
                        Text("Open WhatsApp → Linked devices → Link a device, then scan").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                        Button("Cancel", role: .destructive) { unlink() }
                    case .connecting:
                        ProgressView("Connecting…")
                        Button("Cancel", role: .destructive) { unlink() }
                    case .linked:
                        LabeledContent("Phone", value: channel.phone ?? "—")
                        Toggle("Enabled", isOn: Binding(get: { channel.enabled }, set: { on in patch(PatchChannelBody(enabled: on)) }))
                    case .error:
                        Text(channel.lastError ?? "Something went wrong").foregroundStyle(MaeveColor.danger)
                        Button("Retry") { link() }
                    }
                    Button("Learn more") { learnMore = true }
                } footer: {
                    Text("Chat with \(model.agentName) directly in WhatsApp. She also uses the linked account as a connector — sends always ask first.")
                }

                if channel.status == .linked {
                    Section {
                        MaeveSegmented(selection: Binding(get: { channel.mode }, set: { patch(PatchChannelBody(mode: $0)) }),
                                       options: [MaeveOption(value: ChannelMode.selfMode, label: "Message yourself"), MaeveOption(value: .contact, label: "Dedicated number")])
                        Text(channel.mode == .contact
                             ? "This account is a second number dedicated to \(model.agentName). Only the numbers below may talk to it."
                             : "You talk to \(model.agentName) in WhatsApp's “Message yourself” chat on your own number.")
                            .font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                        if channel.mode == .contact {
                            ForEach(channel.allowedNumbers, id: \.self) { number in
                                HStack {
                                    Text(number)
                                    Spacer()
                                    Button("Remove") { patch(PatchChannelBody(allowedNumbers: channel.allowedNumbers.filter { $0 != number })) }.buttonStyle(.borderless)
                                }
                            }
                            HStack {
                                TextField("+15125550100", text: $newNumber).settingsCodeField()
                                Button("Add") {
                                    guard let number = Self.e164(newNumber), !channel.allowedNumbers.contains(number) else { return }
                                    patch(PatchChannelBody(allowedNumbers: channel.allowedNumbers + [number]))
                                    newNumber = ""
                                }
                                .disabled(Self.e164(newNumber) == nil)
                            }
                        }
                    } header: {
                        Text("Mode")
                    } footer: {
                        if channel.mode == .contact { Text("Numbers in international format (E.164), e.g. +15125550100.") }
                    }

                    Section {
                        Toggle("Notify in WhatsApp", isOn: Binding(get: { channel.notify }, set: { on in patch(PatchChannelBody(notify: on)) }))
                        Toggle("Reply in WhatsApp", isOn: Binding(get: { channel.replyInWhatsapp }, set: { on in patch(PatchChannelBody(replyInWhatsapp: on)) }))
                    } header: {
                        Text("Delivery")
                    } footer: {
                        Text("Notify sends proactive messages and notifications to WhatsApp too (same caps and quiet hours). Reply mirrors answers to messages you send from the app into your own chat.")
                    }

                    watchedSection(channel)

                    Section {
                        Button("Unlink", role: .destructive) { confirmUnlink = true }
                    }
                }
            } else {
                SettingsNotConnected()
            }
        }
        .formStyle(.maeve)
        .confirmationDialog("Unlink WhatsApp?", isPresented: $confirmUnlink, titleVisibility: .visible) {
            Button("Unlink", role: .destructive) { unlink() }
        } message: {
            Text("Unlinks this device and deletes its WhatsApp session data on this Mac")
        }
        .alert("About the WhatsApp channel", isPresented: $learnMore) {
            Button("OK") {}
        } message: {
            Text(Self.caveat)
        }
        .settingsErrorAlert($alert)
    }

    /// "Notify me when <name> messages": a notification plus a card in Main with the preview and a Reply action.
    private func watchedSection(_ channel: Channel) -> some View {
        let watched = channel.watchedChats ?? []
        return Section {
            if watched.isEmpty {
                Text("No watched chats.").foregroundStyle(MaeveColor.textSecondary)
            }
            ForEach(watched) { chat in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(chat.name)
                        if let phone = chat.phone { Text(phone).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary) }
                    }
                    Spacer()
                    Button("Remove") { setWatched(watched.filter { $0.jid != chat.jid }) }
                        .buttonStyle(.borderless)
                    Toggle("Notify me when \(chat.name) messages", isOn: Binding(get: { chat.muted != true }, set: { on in
                        setWatched(watched.map { var c = $0; if c.jid == chat.jid { c.muted = !on }; return c })
                    }))
                    .labelsHidden()
                }
            }
            Button("Add chat", systemImage: "plus") { pickingWatch = true }
        } header: {
            Text("Watched chats")
        } footer: {
            Text("\(model.agentName) tells you right away when one of these people messages, with a Reply button. Switch a chat off to silence it: its messages still appear in Main, without a notification. Quiet hours deliver silently.")
        }
        .maeveSheet(isPresented: $pickingWatch) {
            WhatsAppChatPicker(title: "Notify me when…") { chat in
                guard !watched.contains(where: { $0.jid == chat.jid }) else { return }
                setWatched(watched + [WatchedChat(jid: chat.jid, name: chat.name)])
            }
            .environment(model)
        }
    }

    private func setWatched(_ chats: [WatchedChat]) {
        patch(PatchChannelBody(watchedChats: chats.map { WatchedChatBody(jid: $0.jid, name: $0.name, muted: $0.muted ?? false) }))
    }

    private func link() {
        SettingsUI.attempt($alert) {
            try await model.linkWhatsApp()
        }
    }

    private func unlink() {
        SettingsUI.attempt($alert) { try await model.unlinkWhatsApp() }
    }

    private func patch(_ body: PatchChannelBody) {
        SettingsUI.attempt($alert) { try await model.patchWhatsApp(body) }
    }

    static func e164(_ text: String) -> String? {
        let digits = text.filter(\.isNumber)
        guard text.trimmingCharacters(in: .whitespaces).hasPrefix("+"), (7...15).contains(digits.count) else { return nil }
        return "+\(digits)"
    }
}

struct WhatsAppStatusChip: View {
    let channel: Channel

    var body: some View {
        switch channel.status {
        case .unlinked, .unknown: SettingsChip(text: "Not linked")
        case .qr: SettingsChip(text: "Scan QR", color: MaeveColor.warning)
        case .connecting: SettingsChip(text: "Connecting…", color: MaeveColor.warning)
        case .linked: SettingsChip(text: "Linked\(channel.phone.map { " · \($0)" } ?? "")", color: MaeveColor.success)
        case .error: SettingsChip(text: "Needs attention", color: MaeveColor.danger)
        }
    }
}

/// QR sheet fed by `channel.updated.qr_png` (PROTOCOL §10.9); Cancel unlinks. Also used by Mac onboarding.
struct WhatsAppLinkSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var alert: String?

    private var channel: Channel? { model.channels.first { $0.channel == "whatsapp" } }

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                switch channel?.status {
                case .qr:
                    if let qr = channel?.qrPng, let image = SettingsUI.image(dataURL: qr) {
                        image.resizable().interpolation(.none).scaledToFit().frame(width: 260, height: 260)
                    } else {
                        ProgressView()
                    }
                    Text("Open WhatsApp → Linked devices → Link a device, then scan").multilineTextAlignment(.center)
                case .linked:
                    Image(systemName: "checkmark.circle.fill").font(.system(size: 48)).foregroundStyle(MaeveColor.success)
                    Text("Linked\(channel?.phone.map { " as \($0)" } ?? "")")
                    Button("Done") { dismiss() }.buttonStyle(.capsule(.primary))
                case .error:
                    Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 40)).foregroundStyle(MaeveColor.warning)
                    Text(channel?.lastError ?? "Linking failed").multilineTextAlignment(.center)
                    Button("Retry") { SettingsUI.attempt($alert) { try await model.linkWhatsApp() } }
                default:
                    ProgressView("Connecting…")
                }
            }
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .navigationTitle("Link WhatsApp")
            .toolbar {
                if channel?.status != .linked {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") {
                            SettingsUI.attempt($alert) { try await model.unlinkWhatsApp() }
                            dismiss()
                        }
                    }
                }
            }
        }
        .frame(minWidth: 360, minHeight: 420)
        .settingsErrorAlert($alert)
    }
}
