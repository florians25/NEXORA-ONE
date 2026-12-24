import Foundation

/// Inhalt eines gescannten Codes: eigene Etiketten enthalten die Adresse der Seite, Herstelleretiketten eine Nummer.
public enum ScannedCode: Sendable, Equatable {
    case asset(ObjectID)
    case serial(ObjectID)
    case number(String)

    public init?(_ raw: String) {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.count <= 300 else { return nil }
        if let match = text.firstMatch(of: /#\/(stock\/serials|assets)\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/) {
            self = match.1 == "assets" ? .asset(String(match.2)) : .serial(String(match.2))
        } else { self = .number(text) }
    }
}

/// Treffer aus `GET /api/v1/stock/find`
public struct FoundObject: Codable, Sendable, Equatable, Identifiable {
    public enum Kind: String, Codable, Sendable { case serial, product, location, asset }
    public var type: Kind; public var id: ObjectID; public var number: String; public var name: String; public var detail: String?
}

public enum Links {
    /// Öffnet die Karten-App mit dem Ziel. Die App selbst liest den Standort nicht.
    public static func navigation(to address: String) -> URL? {
        guard !address.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        var c = URLComponents(string: "https://maps.apple.com/")!
        c.queryItems = [URLQueryItem(name: "daddr", value: address), URLQueryItem(name: "dirflg", value: "d")]
        return c.url
    }

    public static func phone(_ number: String) -> URL? {
        let digits = number.filter { $0.isASCII && ($0.isNumber || $0 == "+") }
        return digits.count >= 3 ? URL(string: "tel:\(digits)") : nil
    }
}
