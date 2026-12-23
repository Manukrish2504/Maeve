import Foundation

/// Where the app's server credentials come from, in order (ARCH L88, SPEC §4.17, task notes):
/// 1. `MAEVE_SERVER_URL` + `MAEVE_TOKEN` (env or UserDefaults) — developer shortcut used by the integration tests
///    (optional `MAEVE_TLS_SPKI`, `MAEVE_ARTIFACT_PORT`);
/// 2. macOS: `$MAEVE_HOME/config.json` (`MAEVE_HOME` env/UserDefaults, default `~/Maeve`) → `pairingToken`, `tlsSpkiHash`;
/// 3. iOS: the pairing token in the Keychain plus host/port/server id/pin in UserDefaults.
nonisolated enum Credentials {
    private static var defaults: UserDefaults { .standard }

    static func load() -> ServerEndpoint? {
        if let shortcut = developerShortcut() { return shortcut }
        #if os(macOS)
        if let config = macConfig() { return config }
        #endif
        return paired()
    }

    static func setting(_ key: String) -> String? {
        let value = ProcessInfo.processInfo.environment[key] ?? defaults.string(forKey: key)
        return value?.isEmpty == false ? value : nil
    }

    static var maeveHome: URL {
        URL(fileURLWithPath: setting("MAEVE_HOME") ?? NSHomeDirectory() + "/Maeve", isDirectory: true)
    }

    private static func developerShortcut() -> ServerEndpoint? {
        guard let text = setting("MAEVE_SERVER_URL"), let token = setting("MAEVE_TOKEN"),
              let components = URLComponents(string: text), var host = components.host else { return nil }
        if host.contains(":"), !host.hasPrefix("[") { host = "[\(host)]" }
        let scheme = components.scheme ?? "https"
        return ServerEndpoint(scheme: scheme, host: host, port: UInt16(components.port ?? (scheme == "http" ? 80 : 7777)),
                              artifactPort: setting("MAEVE_ARTIFACT_PORT").flatMap { UInt16($0) } ?? 7778,
                              token: token, serverId: nil, tlsSpkiSha256: setting("MAEVE_TLS_SPKI"),
                              hosts: setting("MAEVE_HOSTS")?.split(separator: ",").map(String.init) ?? [])   // dev: extra addresses to probe
    }

    #if os(macOS)
    /// DATA §5 `config.json`: `{ serverId, port, artifactPort, pairingToken, tlsSpkiHash, … }`.
    private struct MacConfig: Decodable {
        var serverId: String?
        var port: Int?
        var artifactPort: Int?
        var pairingToken: String
        var tlsSpkiHash: String?
    }

    private static func macConfig() -> ServerEndpoint? {
        let url = maeveHome.appendingPathComponent("config.json")
        guard let data = try? Data(contentsOf: url), let config = try? JSONDecoder().decode(MacConfig.self, from: data) else { return nil }
        return ServerEndpoint(host: "127.0.0.1", port: UInt16(config.port ?? 7777), artifactPort: UInt16(config.artifactPort ?? 7778),
                              token: config.pairingToken, serverId: config.serverId, tlsSpkiSha256: config.tlsSpkiHash)
    }
    #endif

    private static func paired() -> ServerEndpoint? {
        guard let token = Keychain.load(account: "token"), let host = defaults.string(forKey: "server.host") else { return nil }
        let port = defaults.integer(forKey: "server.port")
        let artifactPort = defaults.integer(forKey: "server.artifact_port")
        return ServerEndpoint(host: host, port: port > 0 ? UInt16(port) : 7777, artifactPort: artifactPort > 0 ? UInt16(artifactPort) : 7778,
                              token: token, serverId: defaults.string(forKey: "server.id"), tlsSpkiSha256: Keychain.load(account: "spki"),
                              hosts: defaults.stringArray(forKey: "server.hosts") ?? [host],   // pairings before §4.17 stored one host
                              remoteHosts: defaults.stringArray(forKey: "server.remote_hosts") ?? [])
    }

    /// Persist a pairing result (PROTOCOL §10.8): token + pin in the Keychain, the rest in UserDefaults.
    static func save(_ endpoint: ServerEndpoint) throws {
        try Keychain.save(endpoint.token, account: "token")
        if let pin = endpoint.tlsSpkiSha256 { try Keychain.save(pin, account: "spki") } else { Keychain.delete(account: "spki") }
        saveHosts(endpoint)
        defaults.set(Int(endpoint.port), forKey: "server.port")
        defaults.set(Int(endpoint.artifactPort), forKey: "server.artifact_port")
        defaults.set(endpoint.serverId, forKey: "server.id")
    }

    /// The address list and the host in use (the last that worked); no Keychain write, so host switches stay cheap.
    static func saveHosts(_ endpoint: ServerEndpoint) {
        defaults.set(endpoint.host, forKey: "server.host")
        defaults.set(endpoint.hosts, forKey: "server.hosts")
        defaults.set(endpoint.remoteHosts, forKey: "server.remote_hosts")
    }

    /// "Forget this Mac": wipe the paired identity (the device row is revoked by the caller first, best effort).
    static func forget() {
        Keychain.delete(account: "token")
        Keychain.delete(account: "spki")
        for key in ["server.host", "server.hosts", "server.remote_hosts", "server.port", "server.artifact_port", "server.id"] { defaults.removeObject(forKey: key) }
    }
}
