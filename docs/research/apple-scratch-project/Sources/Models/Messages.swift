import Foundation

struct ChatMessage: Identifiable, Codable, Hashable, Sendable {
    enum Role: String, Codable, Sendable { case owner, maeve }
    let id: String
    let role: Role
    var text: String
    var createdAt: Date
    var streaming = false                 // local-only; not in CodingKeys so a missing key is fine

    private enum CodingKeys: String, CodingKey { case id, role, text, createdAt }
}

struct ClientMessage: Encodable, Sendable {
    let type: String
    let thread: String
    let text: String
}

/// Server → app events, one JSON object per WebSocket text frame, discriminated by `type`.
/// Adapt the cases and keys to docs/PROTOCOL.md.
enum ServerEvent: Decodable, Sendable {
    case token(thread: String, text: String)
    case message(ChatMessage)
    case status(String)
    case notification(title: String, body: String)
    case unknown(type: String)

    private enum CodingKeys: String, CodingKey { case type, thread, text, message, status, title, body }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decode(String.self, forKey: .type) {
        case "token":
            self = .token(thread: try c.decode(String.self, forKey: .thread), text: try c.decode(String.self, forKey: .text))
        case "message":
            self = .message(try c.decode(ChatMessage.self, forKey: .message))
        case "status":
            self = .status(try c.decodeIfPresent(String.self, forKey: .status) ?? "")
        case "notification":
            self = .notification(title: try c.decode(String.self, forKey: .title), body: try c.decode(String.self, forKey: .body))
        case let other:
            self = .unknown(type: other)
        }
    }
}
