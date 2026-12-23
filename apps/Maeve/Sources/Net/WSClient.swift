import Foundation
import Observation

nonisolated enum WSError: Error, LocalizedError, Sendable {
    case notConnected
    case rejected(WireError?)
    case timeout

    var errorDescription: String? {
        switch self {
        case .notConnected: "Not connected to Maeve Core"
        case .rejected(let error): error?.message ?? "Maeve Core rejected the request"
        case .timeout: "Maeve Core did not answer"
        }
    }
}

/// PROTOCOL §5: `wss://<host>:7777/ws?since=<seq>` with the bearer header; `hello` → replay → `replay.done` → live.
/// Every client frame carries a UUID and is answered by exactly one `ack`; a JSON `ping` every 20 s keeps the server's
/// 60 s idle timer happy; reconnects back off 2, 4, 8, 16, 30, 30 … s; `(epoch, seq)` of the last processed event
/// is persisted so a reconnect replays only what was missed.
@MainActor
@Observable
final class WSClient {
    enum State: Equatable { case disconnected, connecting, connected }

    private(set) var state: State = .disconnected
    private(set) var disconnectedSince: Date? = .now
    /// Server close code of the last drop: 4000 idle, 4001 token revoked, 4002 protocol mismatch.
    private(set) var closeCode: Int?
    var onFrame: ((ServerFrame) -> Void)?

    private let endpoint: ServerEndpoint
    private let session: URLSession
    private let cursorKey: String
    private var socket: URLSessionWebSocketTask?
    private var loop: Task<Void, Never>?
    private var heartbeat: Task<Void, Never>?
    private var pending: [String: CheckedContinuation<Ack, any Error>] = [:]
    private var attempt = 0
    private var lastFrameAt = Date.now
    private var epoch: String?
    private var seq: Int64 = 0

    init(endpoint: ServerEndpoint, session: URLSession) {
        self.endpoint = endpoint
        self.session = session
        cursorKey = "ws.cursor.\(endpoint.serverId ?? endpoint.host):\(endpoint.port)"   // per server, not per address (§4.17 host switching)
        if let saved = UserDefaults.standard.dictionary(forKey: cursorKey), let epoch = saved["epoch"] as? String, let seq = saved["seq"] as? Int {
            self.epoch = epoch
            self.seq = Int64(seq)
        }
    }

    func connect() {
        guard loop == nil else { return }
        loop = Task { await run() }
    }

    func disconnect() {
        loop?.cancel()
        loop = nil
        heartbeat?.cancel()
        heartbeat = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        failPending(WSError.notConnected)
        if state != .disconnected { disconnectedSince = .now }
        state = .disconnected
    }

    /// Skip the backoff and reconnect now (Retry button, iOS `scenePhase == .active`).
    func reconnectNow() {
        guard state != .connected else { return }
        disconnect()
        attempt = 0
        connect()
    }

    /// Sends one client frame (§6) and waits for its `ack`.
    func send<D: Encodable & Sendable>(_ type: String, _ data: D) async throws -> Ack {
        guard let socket, state == .connected else { throw WSError.notConnected }
        let id = UUID().uuidString.lowercased()
        let text = String(decoding: try Wire.encode(ClientFrame(id: id, type: type, data: data)), as: UTF8.self)
        let ack: Ack = try await withCheckedThrowingContinuation { continuation in
            pending[id] = continuation
            Task {
                do { try await socket.send(.string(text)) } catch { pending.removeValue(forKey: id)?.resume(throwing: error) }
                try? await Task.sleep(for: .seconds(15))
                pending.removeValue(forKey: id)?.resume(throwing: WSError.timeout)
            }
        }
        guard ack.ok else { throw WSError.rejected(ack.error) }
        return ack
    }

    /// Fire-and-forget frame (`ping` is answered by `pong`, not an `ack`).
    private func fire<D: Encodable & Sendable>(_ type: String, _ data: D) async {
        guard let socket, state == .connected, let frame = try? Wire.encode(ClientFrame(id: UUID().uuidString.lowercased(), type: type, data: data)) else { return }
        try? await socket.send(.string(String(decoding: frame, as: UTF8.self)))
    }

    private func run() async {
        while !Task.isCancelled {
            state = .connecting
            var url = endpoint.webSocketURL
            if epoch != nil, seq > 0 { url.append(queryItems: [URLQueryItem(name: "since", value: String(seq))]) }
            var request = URLRequest(url: url)
            request.setValue("Bearer \(endpoint.token)", forHTTPHeaderField: "Authorization")
            let socket = session.webSocketTask(with: request)
            self.socket = socket
            lastFrameAt = .now
            socket.resume()
            do {
                while !Task.isCancelled {
                    handle(try await socket.receive())
                }
            } catch {
                // fall through: close, back off, reconnect
            }
            heartbeat?.cancel()
            heartbeat = nil
            let code = socket.closeCode.rawValue
            closeCode = code == 0 ? nil : code
            socket.cancel(with: .abnormalClosure, reason: nil)
            self.socket = nil
            failPending(WSError.notConnected)
            if state == .connected { disconnectedSince = .now }
            state = .disconnected
            guard !Task.isCancelled else { return }
            if code == 4001 || code == 4002 { loop = nil; return }   // revoked token / protocol mismatch: retrying cannot help
            attempt += 1
            try? await Task.sleep(for: .seconds(min(30, pow(2, Double(attempt)))))
        }
    }

    private func handle(_ message: URLSessionWebSocketTask.Message) {
        let data: Data
        switch message {
        case .string(let text): data = Data(text.utf8)
        case .data(let bytes): data = bytes
        @unknown default: return
        }
        lastFrameAt = .now
        let frame: ServerFrame
        do { frame = try Wire.decode(ServerFrame.self, from: data) } catch {
            NSLog("Maeve WS: dropped undecodable frame: %@", String(describing: error))
            return
        }
        switch frame.event {
        case .hello(let hello):
            state = .connected
            attempt = 0
            closeCode = nil
            epoch = hello.epoch
            seq = hello.seq
            persistCursor()
            startHeartbeat()
        case .ack(let ack):
            pending.removeValue(forKey: ack.id)?.resume(returning: ack)
        default:
            break
        }
        if frame.seq > 0 {
            seq = frame.seq
            persistCursor()
        }
        onFrame?(frame)
    }

    private func startHeartbeat() {
        heartbeat?.cancel()
        heartbeat = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(20))
                guard !Task.isCancelled else { return }
                if Date.now.timeIntervalSince(lastFrameAt) > 55 {   // no pong for two rounds: the socket is dead, reconnect
                    socket?.cancel(with: .abnormalClosure, reason: nil)
                    return
                }
                await fire("ping", PingBody(t: .now))
            }
        }
    }

    private func persistCursor() {
        guard let epoch else { return }
        UserDefaults.standard.set(["epoch": epoch, "seq": Int(seq)], forKey: cursorKey)
    }

    private func failPending(_ error: any Error) {
        let waiting = pending
        pending = [:]
        for continuation in waiting.values { continuation.resume(throwing: error) }
    }
}
