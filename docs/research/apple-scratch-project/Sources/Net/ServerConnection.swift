import Foundation
import Observation

/// WebSocket client for Maeve Core. Reconnects with exponential backoff (2s → 30s cap) and decodes one `ServerEvent` per frame.
@MainActor
@Observable
final class ServerConnection {
    enum State: Equatable { case disconnected, connecting, connected }

    private(set) var state: State = .disconnected
    var onEvent: ((ServerEvent) -> Void)?

    private let url: URL
    private let token: String
    private let session = URLSession(configuration: .default)
    private let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }()
    private let encoder = JSONEncoder()
    private var socket: URLSessionWebSocketTask?
    private var loop: Task<Void, Never>?

    init(url: URL, token: String) {
        self.url = url
        self.token = token
    }

    func connect() {
        guard loop == nil else { return }
        loop = Task { await run() }
    }

    func disconnect() {
        loop?.cancel()
        loop = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        state = .disconnected
    }

    func send<T: Encodable>(_ value: T) async throws {
        guard let socket, state == .connected else { throw URLError(.notConnectedToInternet) }
        let data = try encoder.encode(value)
        try await socket.send(.string(String(decoding: data, as: UTF8.self)))
    }

    private func run() async {
        var attempt = 0
        while !Task.isCancelled {
            state = .connecting
            var request = URLRequest(url: url)
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            let socket = session.webSocketTask(with: request)
            self.socket = socket
            socket.resume()
            do {
                try await Self.ping(socket)            // resolves only after the handshake succeeded
                state = .connected
                attempt = 0
                let keepalive = Task {                 // detects half-open sockets (Mac asleep, Wi-Fi roamed)
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(20))
                        guard !Task.isCancelled else { return }
                        do { try await Self.ping(socket) } catch { socket.cancel(with: .abnormalClosure, reason: nil); return }
                    }
                }
                defer { keepalive.cancel() }
                while !Task.isCancelled {
                    let message = try await socket.receive()
                    try handle(message)
                }
            } catch {
                // fall through: close, back off, reconnect
            }
            socket.cancel(with: .abnormalClosure, reason: nil)
            self.socket = nil
            state = .disconnected
            guard !Task.isCancelled else { return }
            attempt += 1
            let delay = min(30.0, pow(2.0, Double(attempt)))   // 2, 4, 8, 16, 30, 30, ...
            try? await Task.sleep(for: .seconds(delay))
        }
    }

    private nonisolated static func ping(_ socket: URLSessionWebSocketTask) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            socket.sendPing { error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
        }
    }

    private func handle(_ message: URLSessionWebSocketTask.Message) throws {
        let data: Data
        switch message {
        case .string(let text): data = Data(text.utf8)
        case .data(let bytes): data = bytes
        @unknown default: return
        }
        onEvent?(try decoder.decode(ServerEvent.self, from: data))
    }
}
