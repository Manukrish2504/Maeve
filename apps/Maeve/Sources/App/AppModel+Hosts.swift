import Foundation
import Network
import Observation
#if os(iOS)
import UIKit
#endif

// SPEC §4.17 away from home: a paired iPhone knows several addresses for its Mac (LAN IP, Bonjour name, Tailscale name/IP, manual
// entries). HostMonitor probes them in HostOrder (LAN + Bonjour 2 s, then remote) at launch, on every network change and on
// foreground while disconnected, and switches REST + WebSocket to the winner. Bonjour rediscovery follows the LAN IP through DHCP.

extension AppModel {
    /// REST and the socket use `host` from now on; it is remembered as the last host that worked.
    func switchHost(_ host: String) {
        guard var endpoint, endpoint.host != host else { return }
        endpoint.host = host
        Credentials.saveHosts(endpoint)
        use(endpoint)
    }

    /// `status.remote_hosts` replaces the stored Tailscale addresses (no reconnect). A phone paired before §4.17 learns them here.
    func adoptRemoteHosts() {
        #if os(iOS)
        guard let remote = status?.remoteHosts, var endpoint, endpoint.remoteHosts != remote else { return }
        endpoint.remoteHosts = remote
        self.endpoint = endpoint
        Credentials.saveHosts(endpoint)
        #endif
    }

    /// Manual "Add address" (e.g. a Tailscale name) or Bonjour's current LAN IP / name. Returns false for unusable input.
    @discardableResult
    func addHost(_ input: String) -> Bool {
        guard let host = HostOrder.normalize(input), var endpoint else { return false }
        guard !endpoint.candidates.contains(where: { $0.caseInsensitiveCompare(host) == .orderedSame }) else { return true }
        endpoint.hosts.append(host)
        self.endpoint = endpoint
        Credentials.saveHosts(endpoint)
        return true
    }

    func removeHost(_ host: String) {
        guard var endpoint, endpoint.host != host else { return }
        endpoint.hosts.removeAll { $0 == host }
        self.endpoint = endpoint
        Credentials.saveHosts(endpoint)
    }

    /// Bonjour found the paired Mac at `lan`: it replaces the stored LAN IP (DHCP moved it); `name` adds `<name>.local`.
    func updateLocalHosts(lan: String?, bonjourName: String?) {
        guard var endpoint else { return }
        var hosts = endpoint.hosts
        if let lan, !hosts.contains(lan) {
            if let old = hosts.firstIndex(where: { HostKind($0) == .lan && !ServerTrust.isLoopback($0) }) { hosts[old] = lan } else { hosts.insert(lan, at: 0) }
        }
        if let name = bonjourName, !name.isEmpty, !name.contains("."), !hosts.contains(where: { $0.caseInsensitiveCompare("\(name).local") == .orderedSame }) {
            hosts.append("\(name).local")
        }
        guard hosts != endpoint.hosts else { return }
        let staleInUse = !hosts.contains(endpoint.host) && !endpoint.remoteHosts.contains(endpoint.host)   // we were on the old LAN IP
        endpoint.hosts = hosts
        if staleInUse, let lan { endpoint.host = lan }
        Credentials.saveHosts(endpoint)
        if staleInUse { use(endpoint) } else { self.endpoint = endpoint }
    }
}

#if os(iOS)
@MainActor
@Observable
final class HostMonitor {
    static let shared = HostMonitor()

    /// Last probe result per address (true answered, false did not); a missing key is "not tried yet".
    private(set) var reachable: [String: Bool] = [:]
    private(set) var probing = false
    private weak var model: AppModel?
    private let path = NWPathMonitor()
    private let bonjour = BonjourBrowser()
    private var selection: Task<Void, Never>?

    func start(model: AppModel) {
        guard self.model == nil else { return }
        self.model = model
        // fires once right away (the launch probe) and again on every interface change (Wi-Fi ⇄ cellular, Tailscale up/down)
        path.pathUpdateHandler = { [weak self] update in
            guard update.status == .satisfied else { return }
            MainActor.assumeIsolated { self?.reselect() }
        }
        path.start(queue: .main)
        bonjour.onChange = { [weak self] services in self?.follow(services) }
        if model.endpoint?.serverId != nil, Credentials.setting("MAEVE_SERVER_URL") == nil { bonjour.start() }
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { if self?.model?.connectionState != .connected { self?.reselect() } }
        }
    }

    /// Probe in SPEC order and switch to the winner (a newer call cancels an older one).
    func reselect() {
        selection?.cancel()
        selection = Task { await select() }
    }

    private func select() async {
        guard let model, let endpoint = model.endpoint, endpoint.candidates.count > 1, !endpoint.token.isEmpty else { return }
        let session = model.api.session
        probing = true
        defer { probing = false }
        let hit = await HostOrder.select(endpoint.hosts + endpoint.remoteHosts, preferred: endpoint.host) { host, timeout in
            let ok = await Self.probe(host, endpoint: endpoint, session: session, timeout: timeout)
            if !Task.isCancelled { await MainActor.run { self.reachable[host] = ok } }   // a cancelled probe proves nothing
            return ok
        }
        guard !Task.isCancelled, let hit else { return }
        model.switchHost(hit)
    }

    /// Settings → Connection "Test": probe every address (for the status dots), then select.
    func testAll() async {
        guard let model, let endpoint = model.endpoint else { return }
        let session = model.api.session
        probing = true
        await withTaskGroup(of: (String, Bool).self) { group in
            for host in endpoint.candidates {
                group.addTask { (host, await Self.probe(host, endpoint: endpoint, session: session, timeout: HostKind(host).isLocal ? .seconds(2) : .seconds(6))) }
            }
            for await (host, ok) in group { reachable[host] = ok }
        }
        probing = false
        if reachable[endpoint.host] != true { reselect() } else if model.connectionState != .connected { model.reconnect() }
    }

    /// `GET /health` on `host` through the pinned session: the same certificate key (whatever the name) and the same server id.
    nonisolated static func probe(_ host: String, endpoint: ServerEndpoint, session: URLSession, timeout: Duration) async -> Bool {
        var target = endpoint
        target.host = host
        var request = URLRequest(url: target.baseURL.appendingPathComponent("health"))
        request.timeoutInterval = Double(timeout.components.seconds)
        guard let (data, response) = try? await session.data(for: request), (response as? HTTPURLResponse)?.statusCode == 200,
              let health = try? Wire.decode(ServerHealth.self, from: data) else { return false }
        return endpoint.serverId == nil || health.serverId == endpoint.serverId
    }

    /// Bonjour sees the paired Mac (TXT `id` = server id): resolve its current IPv4 and adopt it as the LAN host.
    private func follow(_ services: [BonjourBrowser.Service]) {
        guard let id = model?.endpoint?.serverId, let service = services.first(where: { $0.txt["id"] == id }) else { return }
        Task {
            let resolved = try? await BonjourBrowser.resolve(service.endpoint, ipv4Only: true)
            // a link-local 169.254.x (peer-to-peer / bridge interface) only works on-link; the `.local` name covers that case
            let lan = resolved.map(\.host).flatMap { $0.hasPrefix("169.254.") ? nil : $0 }
            model?.updateLocalHosts(lan: lan, bonjourName: service.txt["host"])
            if model?.connectionState != .connected { reselect() }
        }
    }
}
#endif
