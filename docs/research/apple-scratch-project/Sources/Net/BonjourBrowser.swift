import Foundation
import Network
import Observation

/// Finds Maeve Core on the LAN. The server advertises `_maeve._tcp` (ARCHITECTURE.md: `dns-sd -R Maeve _maeve._tcp . 7777`).
/// iOS shows the Local Network permission alert on the first `start()`; it needs NSLocalNetworkUsageDescription + NSBonjourServices.
@MainActor
@Observable
final class BonjourBrowser {
    struct Service: Identifiable, Hashable {
        var id: String { "\(endpoint)" }
        let name: String
        let endpoint: NWEndpoint
    }

    private(set) var services: [Service] = []
    private(set) var status = "idle"
    private var browser: NWBrowser?

    func start() {
        stop()
        let parameters = NWParameters.tcp
        parameters.includePeerToPeer = true
        let browser = NWBrowser(for: .bonjour(type: "_maeve._tcp", domain: nil), using: parameters)
        browser.stateUpdateHandler = { [weak self] state in
            MainActor.assumeIsolated {           // safe: the browser is started on the main queue below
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
                return Service(name: name, endpoint: result.endpoint)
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

    /// Resolves a Bonjour endpoint to a concrete host:port by opening (and immediately closing) a TCP connection.
    nonisolated static func resolve(_ endpoint: NWEndpoint) async throws -> (host: String, port: UInt16) {
        let connection = NWConnection(to: endpoint, using: .tcp)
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
