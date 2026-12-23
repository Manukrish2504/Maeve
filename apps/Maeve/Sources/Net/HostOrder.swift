import Foundation

/// How an address of the paired Mac is reached (SPEC §4.17 away from home). Private, loopback and link-local IPs are the home LAN,
/// `*.local` is Bonjour, 100.64.0.0/10, `fd7a:115c:a1e0::/48` and `*.ts.net` are Tailscale, anything else is "other".
nonisolated enum HostKind: Sendable {
    case lan, bonjour, tailscale, other

    init(_ host: String) {
        let bare = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased()
        let name = bare.hasSuffix(".") ? String(bare.dropLast()) : bare
        if name.hasSuffix(".local") { self = .bonjour; return }
        if name.hasSuffix(".ts.net") || name.hasPrefix("fd7a:115c:a1e0:") { self = .tailscale; return }
        let parts = name.split(separator: ".", omittingEmptySubsequences: false)
        let octets = parts.compactMap { UInt8($0) }
        if parts.count == 4, octets.count == 4 {
            switch (octets[0], octets[1]) {
            case (100, 64...127): self = .tailscale
            case (10, _), (127, _), (192, 168), (172, 16...31), (169, 254): self = .lan
            default: self = .other
            }
            return
        }
        if name == "::1" || name.hasPrefix("fe80:") || (name.contains(":") && (name.hasPrefix("fc") || name.hasPrefix("fd"))) { self = .lan; return }
        self = .other
    }

    /// LAN and Bonjour are tried first with a short timeout.
    var isLocal: Bool { self == .lan || self == .bonjour }

    /// "How it connected" in Settings → Connection.
    var label: String {
        switch self {
        case .lan, .bonjour: "Home Wi-Fi"
        case .tailscale: "Tailscale"
        case .other: "Other"
        }
    }
}

/// Order and probe the paired Mac's addresses: local tier (LAN + Bonjour, ~2 s) first, then remote (Tailscale, other).
nonisolated enum HostOrder {
    /// De-duplicated (case-insensitive), `preferred` (the last host that worked) first, then local before remote, otherwise stable.
    static func ordered(_ hosts: [String], preferred: String? = nil) -> [String] {
        var seen = Set<String>()
        let unique = ([preferred].compactMap { $0 } + hosts).filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }
        return unique.filter { HostKind($0).isLocal } + unique.filter { !HostKind($0).isLocal }
    }

    /// The host to use: the first answering host of the local tier, else of the remote tier, else nil.
    static func select(_ hosts: [String], preferred: String? = nil, localTimeout: Duration = .seconds(2), remoteTimeout: Duration = .seconds(6),
                       probe: @escaping @Sendable (String, Duration) async -> Bool) async -> String? {
        let all = ordered(hosts, preferred: preferred)
        if let hit = await firstAnswering(all.filter { HostKind($0).isLocal }, timeout: localTimeout, probe: probe) { return hit }
        guard !Task.isCancelled else { return nil }   // superseded (newer network change): don't fall through to the remote tier
        return await firstAnswering(all.filter { !HostKind($0).isLocal }, timeout: remoteTimeout, probe: probe)
    }

    /// Probes a tier concurrently and returns the earliest-listed host that answered, as soon as every host before it has failed.
    static func firstAnswering(_ hosts: [String], timeout: Duration, probe: @escaping @Sendable (String, Duration) async -> Bool) async -> String? {
        guard !hosts.isEmpty else { return nil }
        return await withTaskGroup(of: (Int, Bool).self) { group in
            for (index, host) in hosts.enumerated() { group.addTask { (index, await probe(host, timeout)) } }
            var results = [Bool?](repeating: nil, count: hosts.count)
            for await (index, ok) in group {
                results[index] = ok
                if let first = results.firstIndex(where: { $0 != false }), results[first] == true {
                    group.cancelAll()
                    return hosts[first]
                }
            }
            return nil
        }
    }

    /// Manual entry → URL-ready host text: drops a scheme, path and `:port`, brackets an IPv6 literal; nil when unusable.
    static func normalize(_ input: String) -> String? {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if let range = text.range(of: "://") { text = String(text[range.upperBound...]) }
        text = String(text.prefix { $0 != "/" })
        if text.hasPrefix("[") {
            text = String(text.prefix { $0 != "]" }) + "]"
        } else if text.filter({ $0 == ":" }).count > 1 {
            text = "[\(text)]"
        } else if let colon = text.firstIndex(of: ":") {
            text = String(text[..<colon])
        }
        guard !text.isEmpty, !text.contains(" "), URL(string: "https://\(text):7777") != nil else { return nil }
        return text
    }
}
