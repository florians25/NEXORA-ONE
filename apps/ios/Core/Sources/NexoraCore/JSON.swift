import Foundation

/// Beliebiger JSON-Wert für Rümpfe von Vorgängen und für den Vergleich einzelner Felder.
public enum JSONValue: Codable, Sendable, Hashable {
    case null
    case bool(Bool)
    case int(Int)
    case double(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: any Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let v = try? c.decode(Bool.self) { self = .bool(v) }
        else if let v = try? c.decode(Int.self) { self = .int(v) }
        else if let v = try? c.decode(Double.self) { self = .double(v) }
        else if let v = try? c.decode(String.self) { self = .string(v) }
        else if let v = try? c.decode([JSONValue].self) { self = .array(v) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let v): try c.encode(v)
        case .int(let v): try c.encode(v)
        case .double(let v): try c.encode(v)
        case .string(let v): try c.encode(v)
        case .array(let v): try c.encode(v)
        case .object(let v): try c.encode(v)
        }
    }

    public var stringValue: String? { if case .string(let v) = self { v } else { nil } }
    public var intValue: Int? { if case .int(let v) = self { v } else { nil } }
    public subscript(key: String) -> JSONValue? { if case .object(let v) = self { v[key] } else { nil } }

    /// Ersetzt jede Zeichenkette, auch verschachtelt.
    func mapStrings(_ transform: (String) -> String) -> JSONValue {
        switch self {
        case .string(let v): .string(transform(v))
        case .array(let v): .array(v.map { $0.mapStrings(transform) })
        case .object(let v): .object(v.mapValues { $0.mapStrings(transform) })
        default: self
        }
    }

    func containsString(where test: (String) -> Bool) -> Bool {
        switch self {
        case .string(let v): test(v)
        case .array(let v): v.contains { $0.containsString(where: test) }
        case .object(let v): v.values.contains { $0.containsString(where: test) }
        default: false
        }
    }
}

extension JSONValue: ExpressibleByStringLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral, ExpressibleByDictionaryLiteral, ExpressibleByArrayLiteral, ExpressibleByNilLiteral {
    public init(stringLiteral value: String) { self = .string(value) }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(integerLiteral value: Int) { self = .int(value) }
    public init(dictionaryLiteral elements: (String, JSONValue)...) { self = .object(Dictionary(elements) { _, last in last }) }
    public init(arrayLiteral elements: JSONValue...) { self = .array(elements) }
    public init(nilLiteral: ()) { self = .null }
}

/// Einheitliches Format aller Zeitpunkte: ISO 8601 in UTC mit Millisekunden.
public enum Wire {
    private static let precise = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let plain = Date.ISO8601FormatStyle()

    /// Aus ganzen Millisekunden zusammengesetzt: Die Formatierung des Systems schneidet ab und verlöre sonst gelegentlich eine.
    public static func string(_ date: Date) -> String {
        let (seconds, milliseconds) = Int64((date.timeIntervalSince1970 * 1000).rounded()).quotientAndRemainder(dividingBy: 1000)
        let whole = milliseconds < 0 ? seconds - 1 : seconds, rest = milliseconds < 0 ? milliseconds + 1000 : milliseconds
        return Date(timeIntervalSince1970: TimeInterval(whole)).formatted(plain).dropLast() + ".\(String(rest + 1000).dropFirst())Z"
    }
    public static func date(_ text: String) -> Date? { (try? precise.parse(text)) ?? (try? plain.parse(text)) }

    /// Auf Millisekunden gerundet, damit ein Zeitpunkt nach Speichern und Laden derselbe bleibt.
    public static func rounded(_ date: Date) -> Date { Date(timeIntervalSince1970: (date.timeIntervalSince1970 * 1000).rounded() / 1000) }

    public static func encoder() -> JSONEncoder {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        e.dateEncodingStrategy = .custom { date, encoder in
            var c = encoder.singleValueContainer()
            try c.encode(string(date))
        }
        return e
    }

    public static func decoder() -> JSONDecoder {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { decoder in
            let c = try decoder.singleValueContainer(), text = try c.decode(String.self)
            guard let value = date(text) else { throw DecodingError.dataCorruptedError(in: c, debugDescription: "Kein Zeitpunkt") }
            return rounded(value)
        }
        return d
    }
}
