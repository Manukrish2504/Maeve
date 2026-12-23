import Foundation

/// JSON conventions of docs/PROTOCOL.md §1: `snake_case` keys everywhere, ISO-8601 UTC timestamps with
/// milliseconds, lowercase `snake_case` enum values. Swift properties are camelCase; the key strategies below
/// convert both ways, except under the parents whose dictionary keys are owner data (secret names, hosts,
/// connector names) and must pass through untouched.
nonisolated enum Wire {
    private static let passthroughParents: Set<String> = [
        "values", "headers", "env", "secrets", "connector_modes", "connectorModes", "site_modes", "siteModes", "by_kind", "byKind",
    ]
    private static let fractional = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let whole = Date.ISO8601FormatStyle()

    static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .custom { path in
            let key = path[path.count - 1]
            if path.count >= 2, passthroughParents.contains(path[path.count - 2].stringValue) { return key }
            return AnyKey(stringValue: camelCase(key.stringValue))
        }
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            guard let date = parseDate(text) else {
                throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Not an ISO-8601 timestamp: \(text)"))
            }
            return date
        }
        return decoder
    }

    static func encoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .custom { path in
            let key = path[path.count - 1]
            if path.count >= 2, passthroughParents.contains(path[path.count - 2].stringValue) { return key }
            return AnyKey(stringValue: snakeCase(key.stringValue))
        }
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(format(date))
        }
        return encoder
    }

    static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T { try decoder().decode(type, from: data) }
    static func encode(_ value: some Encodable) throws -> Data { try encoder().encode(value) }

    static func parseDate(_ text: String) -> Date? { (try? fractional.parse(text)) ?? (try? whole.parse(text)) }
    static func format(_ date: Date) -> String { fractional.format(date) }

    static func snakeCase(_ name: String) -> String {
        var out = ""
        for character in name {
            if character.isUppercase { out.append("_"); out.append(contentsOf: character.lowercased()) } else { out.append(character) }
        }
        return out
    }

    static func camelCase(_ name: String) -> String {
        let parts = name.split(separator: "_", omittingEmptySubsequences: false)
        guard parts.count > 1 else { return name }
        return parts[0] + parts.dropFirst().map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined()
    }
}

nonisolated struct AnyKey: CodingKey, Sendable {
    var stringValue: String
    var intValue: Int?
    init(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { self.intValue = intValue; stringValue = String(intValue) }
}

/// String enums that never fail to decode: an unknown wire value becomes `.unknown`
/// (PROTOCOL §1 "clients must ignore unknown event types and unknown fields"; new enum values never crash the app).
nonisolated protocol WireEnum: RawRepresentable, Codable, Hashable, Sendable where RawValue == String {
    static var unknown: Self { get }
}

nonisolated extension WireEnum {
    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: raw) ?? .unknown
    }
}

/// Any JSON value, for the few fields whose shape the protocol leaves to the tool input (approval details).
nonisolated indirect enum JSONValue: Codable, Hashable, Sendable, CustomStringConvertible {
    case string(String), number(Double), bool(Bool), null, array([JSONValue]), object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let value = try? container.decode(Bool.self) { self = .bool(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode(String.self) { self = .string(value) }
        else if let value = try? container.decode([JSONValue].self) { self = .array(value) }
        else { self = .object(try container.decode([String: JSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .bool(let value): try container.encode(value)
        case .null: try container.encodeNil()
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    var description: String {
        switch self {
        case .string(let value): value
        case .number(let value): value == value.rounded() ? String(Int(value)) : String(value)
        case .bool(let value): value ? "yes" : "no"
        case .null: ""
        case .array(let value): value.map(\.description).joined(separator: ", ")
        case .object(let value): value.keys.sorted().map { "\($0): \(value[$0]!.description)" }.joined(separator: ", ")
        }
    }
}
