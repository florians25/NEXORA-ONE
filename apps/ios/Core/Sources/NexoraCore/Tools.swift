import Foundation

/// Inhalt eines gescannten Codes: eigene Etiketten enthalten die Adresse der Seite, Herstelleretiketten eine Nummer.
public enum ScannedCode: Sendable, Equatable {
    case repair(ObjectID)
    case asset(ObjectID)
    case serial(ObjectID)
    case product(ObjectID)
    case number(String)

    public init?(_ raw: String) {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.count <= 300 else { return nil }
        if let match = text.firstMatch(of: /#\/(workshop\/repairs|stock\/serials|stock\/products|assets)\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/) {
            let id = String(match.2)
            switch match.1 {
            case "workshop/repairs": self = .repair(id)
            case "stock/serials": self = .serial(id)
            case "stock/products": self = .product(id)
            default: self = .asset(id)
            }
        } else { self = .number(text) }
    }
}

/// Objekt zu einem gescannten Code. Mehrere Treffer sind möglich: Eine Seriennummer führt zum Gerät und zu seiner Reparatur.
public struct ScanHit: Sendable, Equatable, Hashable, Identifiable {
    public enum Kind: String, Sendable, CaseIterable { case repair, ticket, order, asset, serial, product, location }
    public var kind: Kind; public var id: ObjectID; public var number: String; public var name: String
    public init(kind: Kind, id: ObjectID, number: String = "", name: String = "") { (self.kind, self.id, self.number, self.name) = (kind, id, number, name) }
}

extension Workspace {
    /// Eigene Tickets und Aufträge auch ohne Verbindung
    public func hits(_ code: ScannedCode) -> [ScanHit] {
        guard case .number(let text) = code else { return [] }
        let same = { (number: String) in !number.isEmpty && number.caseInsensitiveCompare(text) == .orderedSame }
        return snapshot.orders.filter { same($0.number) }.map { ScanHit(kind: .order, id: $0.id, number: $0.number, name: $0.title) }
            + snapshot.tickets.filter { same($0.number) }.map { ScanHit(kind: .ticket, id: $0.id, number: $0.number, name: $0.title) }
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
