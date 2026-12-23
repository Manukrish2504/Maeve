import CryptoKit
import Foundation
import Security

/// Where Maeve Core is and how to talk to it (PROTOCOL §1): `https://<host>:7777`, artifact origin `:7778`, bearer token,
/// and the server's self-signed certificate pinned by its SPKI SHA-256.
nonisolated struct ServerEndpoint: Codable, Hashable, Sendable {
    var scheme = "https"
    /// URL-ready host text (an IPv6 literal keeps its brackets).
    var host: String
    var port: UInt16 = 7777
    var artifactPort: UInt16 = 7778
    var token: String
    var serverId: String?
    var tlsSpkiSha256: String?
    /// SPEC §4.17 away from home: this device's addresses for the Mac (pairing host, Bonjour name, manual entries) and the Tailscale
    /// addresses the server reported (`POST /pair.server.hosts`, refreshed from `GET /api/status.remote_hosts`). `host` is the one in use;
    /// the TLS pin is per server, so any of them is trusted when it presents the pinned key.
    var hosts: [String] = []
    var remoteHosts: [String] = []

    /// Every known address, `host` first within its tier, LAN/Bonjour before remote (HostOrder).
    var candidates: [String] { HostOrder.ordered(hosts + remoteHosts, preferred: host) }

    var baseURL: URL { URL(string: "\(scheme)://\(host):\(port)")! }
    var artifactOrigin: URL { URL(string: "\(scheme)://\(host):\(artifactPort)")! }
    var webSocketURL: URL { URL(string: "\(scheme == "http" ? "ws" : "wss")://\(host):\(port)/ws")! }
    var isLoopback: Bool { ServerTrust.isLoopback(host) }

    /// Used before any credentials exist so `AppModel.api` is never nil; every authenticated call fails with 401.
    static let placeholder = ServerEndpoint(host: "127.0.0.1", token: "")
}

/// `URLSessionDelegate` that trusts the server's self-signed certificate when its SPKI SHA-256 (or whole-certificate
/// fingerprint) matches the pin from `POST /pair` / `config.json`. Without a pin only loopback is accepted (dev shortcut).
nonisolated final class ServerTrust: NSObject, URLSessionDelegate, @unchecked Sendable {
    let pin: String?
    let allowUnpinnedLoopback: Bool
    /// Pairing only: accept the first certificate presented and record its SPKI hash, so the caller can check it against
    /// the `tls_spki_sha256` the server reports and then pin it (trust on first use, PROTOCOL §2.2).
    let trustOnFirstUse: Bool
    private let lock = NSLock()
    private var observed: Data?

    init(pin: String?, allowUnpinnedLoopback: Bool, trustOnFirstUse: Bool = false) {
        self.pin = pin
        self.allowUnpinnedLoopback = allowUnpinnedLoopback
        self.trustOnFirstUse = trustOnFirstUse
    }

    /// SPKI SHA-256 of the certificate seen during a trust-on-first-use connection.
    var observedSpki: Data? { lock.withLock { observed } }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, let trust = space.serverTrust else { return (.performDefaultHandling, nil) }
        if accepts(trust, host: space.host) { return (.useCredential, URLCredential(trust: trust)) }
        // a pinned Core never shows another key, whatever authority signed it: that is someone in between
        return (pin == nil ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
    }

    /// Also usable from WebKit navigation delegates that load the artifact origin.
    func accepts(_ trust: SecTrust, host: String) -> Bool {
        if let pin { return Self.matches(trust, pin: pin) }
        if trustOnFirstUse, let spki = Self.spkiHash(trust) {
            lock.withLock { observed = spki }
            return true
        }
        return allowUnpinnedLoopback && Self.isLoopback(host)
    }

    static func isLoopback(_ host: String) -> Bool {
        let bare = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        return bare == "127.0.0.1" || bare == "localhost" || bare == "::1" || bare.hasPrefix("127.")
    }

    static func matches(_ trust: SecTrust, pin: String) -> Bool {
        guard let wanted = pinBytes(pin), let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first else { return false }
        let der = SecCertificateCopyData(leaf) as Data
        if Data(SHA256.hash(data: der)) == wanted { return true }   // certificate fingerprint
        return spkiHash(trust) == wanted                             // RFC 7469 SPKI hash
    }

    /// RFC 7469 SPKI SHA-256 of the leaf certificate.
    static func spkiHash(_ trust: SecTrust) -> Data? {
        guard let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first, let key = SecCertificateCopyKey(leaf),
              let raw = SecKeyCopyExternalRepresentation(key, nil) as Data?, let header = spkiHeader(for: key) else { return nil }
        return Data(SHA256.hash(data: header + raw))
    }

    /// Accepts base64 (`tls_spki_sha256`) or hex with/without colons (`openssl` output).
    static func pinBytes(_ pin: String) -> Data? {
        let text = pin.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "sha256/", with: "")
        if let data = Data(base64Encoded: text), data.count == 32 { return data }
        let hex = text.replacingOccurrences(of: ":", with: "").lowercased()
        guard hex.count == 64, hex.allSatisfy(\.isHexDigit) else { return nil }
        var bytes = Data(capacity: 32)
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            bytes.append(UInt8(hex[index..<next], radix: 16)!)
            index = next
        }
        return bytes
    }

    /// DER SubjectPublicKeyInfo prefix for the raw key `SecKeyCopyExternalRepresentation` returns (PKCS#1 for RSA, X9.63 for EC).
    private static func spkiHeader(for key: SecKey) -> Data? {
        guard let attrs = SecKeyCopyAttributes(key) as? [CFString: Any], let type = attrs[kSecAttrKeyType] as? String,
              let bits = attrs[kSecAttrKeySizeInBits] as? Int else { return nil }
        let rsa = kSecAttrKeyTypeRSA as String
        let ec = kSecAttrKeyTypeECSECPrimeRandom as String
        switch (type, bits) {
        case (rsa, 2048):
            return Data([0x30, 0x82, 0x01, 0x22, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00, 0x03, 0x82, 0x01, 0x0f, 0x00])
        case (rsa, 3072):
            return Data([0x30, 0x82, 0x01, 0xa2, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00, 0x03, 0x82, 0x01, 0x8f, 0x00])
        case (rsa, 4096):
            return Data([0x30, 0x82, 0x02, 0x22, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00, 0x03, 0x82, 0x02, 0x0f, 0x00])
        case (ec, 256):
            return Data([0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00])
        case (ec, 384):
            return Data([0x30, 0x76, 0x30, 0x10, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x05, 0x2b, 0x81, 0x04, 0x00, 0x22, 0x03, 0x62, 0x00])
        default:
            return nil
        }
    }
}
