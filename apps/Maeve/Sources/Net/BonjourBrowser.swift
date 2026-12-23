import Foundation
import Network
import Observation

/// Finds Maeve Core on the LAN (PROTOCOL §2.1): the server advertises `_maeve._tcp` with TXT `v`, `id`, `host`.
/// iOS shows the Local Network prompt on the first `start()` (NSLocalNetworkUsageDescription + NSBonjourServices).
@MainActor
@Observable
final class BonjourBrowser {
    struct Service: Identifiable, Hashable {
        var id: String { "\(endpoint)" }
        let name: String
        let endpoint: NWEndpoint
        /// TXT record (`v`, `id`, `host`) when the browser delivered one.
        let txt: [String: String]
    }

    private(set) var services: [Service] = [] { didSet { onChange?(services) } }
    /// Called on every result change (HostMonitor follows the paired Mac's LAN address through DHCP changes).
    var onChange: (([Service]) -> Void)?
    private(set) var status = "idle"
    private var browser: NWBrowser?

    func start() {
        stop()
        let parameters = NWParameters.tcp
        parameters.includePeerToPeer = true
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: "_maeve._tcp", domain: nil), using: parameters)
        browser.stateUpdateHandler = { [weak self] state in
            MainActor.assumeIsolated {
                switch state {
                case .ready: self?.status = "searching"
                case .waiting(let error): self?.status = "waiting: \(error)"   // typically: Local Network access denied
                case .failed(let error): self?.status = "failed: \(error)"
                case .cancelled: self?.status = "idle"
                default: break
                }
            }
        }
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            let found = results.compactMap { result -> Service? in
                guard case .service(let name, _, _, _) = result.endpoint else { return nil }
                var txt: [String: String] = [:]
                if case .bonjour(let record) = result.metadata { txt = record.dictionary }
                return Service(name: name, endpoint: result.endpoint, txt: txt)
            }
            MainActor.assumeIsolated { self?.services = found.sorted { $0.name < $1.name } }
        }
        browser.start(queue: .main)
        self.browser = browser
    }

    func stop() {
        browser?.cancel()
        browser = nil
        services = []
    }

    /// Resolves a Bonjour endpoint to host:port by opening (and immediately closing) a TCP connection (APPLE §7.2).
    /// `ipv4Only`: an IPv4 address, so a re-resolved LAN host keeps the same shape as the paired one.
    nonisolated static func resolve(_ endpoint: NWEndpoint, ipv4Only: Bool = false) async throws -> (host: String, port: UInt16) {
        let parameters = NWParameters.tcp
        if ipv4Only, let ip = parameters.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options { ip.version = .v4 }
        let connection = NWConnection(to: endpoint, using: parameters)
        defer { connection.cancel() }
        return try await withCheckedThrowingContinuation { continuation in
            connection.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    connection.stateUpdateHandler = nil
                    if case .hostPort(let host, let port)? = connection.currentPath?.remoteEndpoint {
                        continuation.resume(returning: (urlHost(host), port.rawValue))
                    } else {
                        continuation.resume(throwing: NWError.posix(.EADDRNOTAVAIL))
                    }
                case .failed(let error):
                    connection.stateUpdateHandler = nil
                    continuation.resume(throwing: error)
                case .cancelled:
                    connection.stateUpdateHandler = nil
                    continuation.resume(throwing: CancellationError())
                default:
                    break
                }
            }
            connection.start(queue: .global(qos: .userInitiated))
        }
    }

    /// Host text usable inside a URL: IPv6 gets brackets and a percent-encoded interface scope (`[fe80::1%25en0]`).
    nonisolated private static func urlHost(_ host: NWEndpoint.Host) -> String {
        switch host {
        case .ipv4(let address): return "\(address)".split(separator: "%").first.map(String.init) ?? "\(address)"
        case .ipv6(let address): return "[\("\(address)".replacingOccurrences(of: "%", with: "%25"))]"
        case .name(let name, _): return name
        @unknown default: return "\(host)"
        }
    }
}
