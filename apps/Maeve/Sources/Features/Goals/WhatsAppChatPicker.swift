import SwiftUI

/// Picks one WhatsApp chat (`GET /api/channels/whatsapp/chats?q=`) with its resolved name and phone — LID and phone chats
/// alike. Used by goal triggers ("Make this instant", "When <name> messages") and Settings → Channels → Watched chats.
struct WhatsAppChatPicker: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var title = "Choose a WhatsApp chat"
    var initialQuery = ""
    var onPick: (WhatsappChat) -> Void

    @State private var query = ""
    @State private var chats: [WhatsappChat] = []
    @State private var failure: String?
    @State private var loading = true

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: MaeveSpace.m) {
                field
                if let failure {
                    Text(failure).font(MaeveFont.secondary).foregroundStyle(MaeveColor.danger)
                } else if chats.isEmpty && !loading {
                    Text(query.isEmpty ? "No chats yet." : "No chat matches “\(query)”.").font(MaeveFont.secondary).foregroundStyle(MaeveColor.textSecondary)
                }
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        ForEach(chats) { chat in
                            Button { onPick(chat); dismiss() } label: { row(chat) }.buttonStyle(.pressable)
                        }
                    }
                }
            }
            .padding(MaeveSpace.l)
            .background { MaeveBackdrop() }
            .navigationTitle(title)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .onAppear { if query.isEmpty { query = initialQuery } }
        .task(id: query) {
            try? await Task.sleep(for: .milliseconds(250))   // debounce typing
            await load()
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 480)
        #endif
    }

    private var field: some View {
        HStack(spacing: MaeveSpace.s) {
            Image(systemName: "magnifyingglass").foregroundStyle(MaeveColor.textSecondary)
            TextField("Name or phone number", text: $query)
                .textFieldStyle(.plain)
                .font(MaeveFont.body)
                .foregroundStyle(MaeveColor.textPrimary)
                .accessibilityLabel("Search WhatsApp chats")
        }
        .padding(.horizontal, 14)
        .frame(height: 40)
        .searchLens()
    }

    private func row(_ chat: WhatsappChat) -> some View {
        HStack(spacing: MaeveSpace.m) {
            Image(systemName: chat.isGroup ? "person.3.fill" : "person.crop.circle.fill")
                .font(.system(size: 22)).foregroundStyle(MaeveColor.textTertiary)
            VStack(alignment: .leading, spacing: 2) {
                Text(chat.name).font(MaeveFont.cardTitle).foregroundStyle(MaeveColor.textPrimary).lineLimit(1)
                Text(chat.isGroup ? "Group" : (chat.phone ?? chat.jid)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textSecondary).lineLimit(1)
            }
            Spacer()
            if let last = chat.lastMessageAt {
                Text(ScheduleTime.relative(last)).font(MaeveFont.timestamp).foregroundStyle(MaeveColor.textTertiary)
            }
        }
        .padding(.vertical, MaeveSpace.s).padding(.horizontal, MaeveSpace.s)
        .contentShape(.rect)
    }

    private func load() async {
        do {
            chats = try await model.api.whatsappChats(query: query.trimmingCharacters(in: .whitespaces))
            failure = nil
        } catch is CancellationError {
            return
        } catch {
            failure = error.localizedDescription
        }
        loading = false
    }
}

nonisolated extension Goal {
    /// "Make this instant" is offered when a goal without a trigger clearly talks about WhatsApp.
    var mentionsWhatsApp: Bool {
        ([title] + steps.map(\.title)).contains { $0.localizedCaseInsensitiveContains("whatsapp") }
    }

    /// A first guess for the picker: the words after "with " / "to " in the title ("…going with Leelauuu 🐼" → "Leelauuu").
    var guessedContactName: String {
        for marker in [" with ", " to "] {
            if let range = title.range(of: marker, options: [.caseInsensitive, .backwards]) {
                let rest = title[range.upperBound...].split(separator: " ").first.map(String.init) ?? ""
                let name = rest.filter { $0.isLetter || $0.isNumber }
                if !name.isEmpty { return name }
            }
        }
        return ""
    }
}

nonisolated extension GoalTrigger {
    static func whatsapp(_ chat: WhatsappChat) -> GoalTrigger { GoalTrigger(chats: [chat.jid], contactsLabel: chat.name, dailyReplyCap: 20) }
    var summary: String { "When \(contactsLabel.isEmpty ? "this chat" : contactsLabel) messages on WhatsApp" }
}
