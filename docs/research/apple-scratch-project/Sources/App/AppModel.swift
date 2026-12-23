import Foundation
import Observation

@MainActor
@Observable
final class AppModel {
    private(set) var server = ServerConnection(url: URL(string: "ws://127.0.0.1:7777/ws")!, token: "")
    let bonjour = BonjourBrowser()
    let speech = SpeechRecognizer()
    let readAloud = ReadAloud()

    var messages: [ChatMessage] = []
    var statusLine = ""
    var mascot: MascotState = .idle
    var isForeground = true

    init() {
        server.onEvent = { [weak self] event in self?.handle(event) }
    }

    func connect(host: String, port: UInt16, token: String) {
        server.disconnect()
        server = ServerConnection(url: URL(string: "ws://\(host):\(port)/ws")!, token: token)
        server.onEvent = { [weak self] event in self?.handle(event) }
        server.connect()
    }

    func send(_ text: String) {
        messages.append(ChatMessage(id: UUID().uuidString, role: .owner, text: text, createdAt: .now))
        Task { try? await server.send(ClientMessage(type: "user_message", thread: "main", text: text)) }
    }

    private func handle(_ event: ServerEvent) {
        switch event {
        case .token(_, let text):
            if let last = messages.indices.last, messages[last].role == .maeve, messages[last].streaming {
                messages[last].text += text
            } else {
                messages.append(ChatMessage(id: UUID().uuidString, role: .maeve, text: text, createdAt: .now, streaming: true))
            }
            mascot = .thinking
        case .message(let message):
            if let i = messages.firstIndex(where: { $0.id == message.id }) { messages[i] = message } else { messages.append(message) }
            mascot = .idle
        case .status(let line):
            statusLine = line
            mascot = line.isEmpty ? .idle : .working
        case .notification(let title, let body):
            mascot = .needsYou
            // iOS: only notify when backgrounded (the chat already shows it in the foreground). Mac: always.
            #if os(iOS)
            guard !isForeground else { return }
            #endif
            Task { await NotificationDelegate.post(title: title, body: body, threadId: "main") }
        case .unknown:
            break
        }
    }
}
