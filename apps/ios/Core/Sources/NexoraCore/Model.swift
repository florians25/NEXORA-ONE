import Foundation

/// Kennung eines Objekts. Auf dem Gerät angelegte Objekte tragen bis zur Übertragung einen Verweis auf ihren Vorgang.
public typealias ObjectID = String

/// Kompakter Arbeitsstand vom Server (`GET /api/v1/mobile/snapshot`).
public struct Snapshot: Codable, Sendable, Equatable {
    public struct Person: Codable, Sendable, Equatable { public var id: ObjectID; public var name: String }
    public struct Truncated: Codable, Sendable, Equatable { public var orders: Bool; public var tickets: Bool; public var repairs: Bool }

    public var today: String
    public var timeZone: String
    public var user: Person
    public var permissions: Set<String>
    public var truncated: Truncated
    public var timer: RunningTimer?
    public var activityTypes: [ActivityType]
    public var appointments: [Appointment]
    public var orders: [Order]
    public var tickets: [Ticket]
    public var partners: [Partner]
    public var locations: [StockLocation]
    public var stock: [StockLine]
    public var repairs: [Repair]
    /// Eigene Belege; fehlt bei älteren Servern
    public var receipts: [Receipt]?
    /// Eigene Arbeitszeit; nur mit dem Recht dazu
    public var worktime: Worktime?

    public func order(_ id: ObjectID?) -> Order? { orders.first { $0.id == id } }
    public func ticket(_ id: ObjectID?) -> Ticket? { tickets.first { $0.id == id } }
    public func partner(_ id: ObjectID?) -> Partner? { partners.first { $0.id == id } }
    public func may(_ permission: String) -> Bool { permissions.contains(permission) }
}

/// Läuft gerade eine Schicht, und seit wann
public struct Worktime: Codable, Sendable, Equatable {
    public enum State: String, Codable, Sendable { case out, working = "in", paused = "break" }
    public enum Stamp: String, Codable, Sendable { case arrive = "in", pause = "break", resume, leave = "out" }
    public var state: State; public var since: Date?; public var breakSince: Date?
    public init(state: State, since: Date? = nil, breakSince: Date? = nil) { (self.state, self.since, self.breakSince) = (state, since, breakSince) }

    /// Was jetzt gestempelt werden kann, das Übliche zuerst
    public var stamps: [Stamp] { switch state { case .out: [.arrive]; case .working: [.pause, .leave]; case .paused: [.resume, .leave] } }
    func applying(_ stamp: Stamp, at: Date) -> Worktime {
        switch stamp {
        case .arrive: Worktime(state: .working, since: at)
        case .pause: Worktime(state: .paused, since: since, breakSince: at)
        case .resume: Worktime(state: .working, since: since)
        case .leave: Worktime(state: .out)
        }
    }
}

/// Eingereichter Beleg mit dem, was der Server darauf gelesen hat
public struct Receipt: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var number: String
    /// open, booked oder discarded
    public var state: String
    /// pending, done, empty oder failed
    public var readState: String
    public var seller: String; public var amount: String?; public var receiptDate: String?
    public var paidWith: String; public var note: String; public var orderId: ObjectID?; public var discardReason: String; public var createdAt: Date
}

public struct ActivityType: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var name: String; public var billable: Bool
}

public struct Appointment: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var version: Int; public var orderId: ObjectID
    public var startsAt: Date; public var endsAt: Date
    public var status: String; public var note: String; public var customerState: String; public var technicians: [String]
}

public struct Site: Codable, Sendable, Equatable {
    public var id: ObjectID; public var name: String; public var street: String; public var postalCode: String; public var city: String; public var phone: String; public var accessNote: String
    public var address: String {
        [street, "\(postalCode) \(city)".trimmingCharacters(in: .whitespaces)].filter { !$0.isEmpty }.joined(separator: ", ")
    }
}

public struct ContactPerson: Codable, Sendable, Equatable { public var name: String; public var phone: String; public var email: String }

public enum OrderStatus: String, Codable, Sendable, CaseIterable {
    case new, scheduled, inProgress = "in_progress", onHold = "on_hold", completed, closed, cancelled
    public var isSettled: Bool { self == .completed || self == .closed || self == .cancelled }
}

public struct Order: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var version: Int; public var number: String; public var title: String; public var type: String
    public var status: OrderStatus; public var priority: Int; public var description: String; public var internalNote: String
    public var dueOn: String?; public var plannedMinutes: Int; public var workSummary: String
    public var partnerId: ObjectID; public var ticketId: ObjectID?; public var ticketNumber: String?
    public var site: Site?; public var contact: ContactPerson?
    public var transitions: [OrderStatus]
    public var items: [ChecklistItem]; public var positions: [Position]; public var assets: [Asset]; public var reports: [Report]
    public var times: [TimeEntry]; public var material: [MaterialMovement]; public var reservations: [Reservation]
    /// Auftrag, aus dem dieser entstand; fehlt bei älteren Servern
    public var originId: ObjectID? = nil; public var originNumber: String? = nil
    /// Was dem Kunden von unterwegs gemeldet wurde, das Neueste zuerst
    public var notices: [RoadNotice]? = nil

    public var openRequiredItems: Int { items.filter { $0.required && $0.state == .open }.count }
    public var doneItems: Int { items.filter { $0.state != .open }.count }
}

public enum ItemState: String, Codable, Sendable { case open, done, notApplicable = "not_applicable" }

public struct ChecklistItem: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var version: Int; public var position: Int; public var kind: String; public var title: String
    public var required: Bool; public var state: ItemState; public var result: String; public var doneByName: String
}

public enum PositionKind: String, Codable, Sendable, CaseIterable { case mileage, expense, external, material }

public struct Position: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var version: Int; public var kind: PositionKind; public var description: String
    public var quantity: String; public var unit: String; public var billable: Bool; public var incurredOn: String
}

public struct Asset: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var number: String; public var name: String; public var type: String; public var serialNumber: String
}

public struct Report: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var number: String; public var reportVersion: Int; public var sha256: String; public var createdAt: Date
    public var confirmedBy: String?; public var confirmedAt: Date?
}

public struct TimeEntry: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var day: String; public var userName: String; public var activity: String; public var status: String
    public var workSeconds: Int; public var travelSeconds: Int; public var description: String
}

public struct MaterialMovement: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var kind: String; public var productId: ObjectID; public var productNumber: String; public var productName: String
    public var quantity: String; public var unit: String; public var location: String?; public var locationId: ObjectID?; public var serial: String?; public var returned: String

    /// Noch zurückgebbare Menge; nur Entnahmen lassen sich zurückgeben.
    public var returnable: Decimal {
        guard ["issue_service", "issue_warranty", "issue_consumable"].contains(kind) else { return 0 }
        return max(0, (Quantity.decimal(quantity) ?? 0) - (Quantity.decimal(returned) ?? 0))
    }
}

public struct Reservation: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var productId: ObjectID; public var productNumber: String; public var productName: String; public var tracking: Tracking
    public var quantity: String; public var unit: String; public var locationId: ObjectID; public var location: String; public var serial: String?
}

public enum Tracking: String, Codable, Sendable { case none, serial, batch }

public struct StockLocation: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var code: String; public var name: String; public var kind: String; public var own: Bool
}

public struct StockLine: Codable, Sendable, Equatable, Identifiable {
    public var productId: ObjectID; public var number: String; public var name: String; public var unit: String; public var tracking: Tracking; public var locationId: ObjectID; public var quantity: String
    public var id: String { "\(productId)|\(locationId)" }
}

public struct Partner: Codable, Sendable, Equatable, Identifiable, Hashable {
    public var id: ObjectID; public var number: String; public var name: String; public var phone: String; public var email: String; public var blocked: Bool
    public init(id: ObjectID, number: String, name: String, phone: String = "", email: String = "", blocked: Bool = false) {
        (self.id, self.number, self.name, self.phone, self.email, self.blocked) = (id, number, name, phone, email, blocked)
    }
}

public struct Ticket: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var version: Int; public var number: String; public var type: String; public var title: String; public var description: String
    public var status: String; public var waitReason: String?; public var priority: Int; public var dueAt: Date?; public var unanswered: Bool
    public var partnerId: ObjectID; public var mine: Bool; public var createdAt: Date
    public var transitions: [String]; public var messages: [TicketMessage]
    /// Reparaturen und Serviceaufträge, die noch nicht fertig sind; ältere Server nennen sie nicht
    public var openWork: [OpenWork]? = nil

    public struct OpenWork: Codable, Sendable, Equatable { public var kind: String; public var number: String }
    public func isOverdue(at now: Date) -> Bool { dueAt.map { $0 < now } ?? false }
}

public struct TicketMessage: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var visibility: String; public var body: String; public var fromCustomer: Bool; public var authorName: String; public var createdAt: Date
}

/// Mengen reisen als Zeichenkette; gerechnet wird mit `Decimal`, nie mit Gleitkommazahlen.
public enum Quantity {
    /// Liest „1,5“ wie „1.5“ und liefert die Form der Schnittstelle, höchstens drei Nachkommastellen und größer null.
    public static func normalized(_ input: String) -> String? {
        let text = input.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        let digits = { (s: Substring) in !s.isEmpty && s.allSatisfy { $0.isASCII && $0.isNumber } }
        guard (1...2).contains(parts.count), digits(parts[0]), parts[0].count <= 11, parts.count == 1 || (digits(parts[1]) && parts[1].count <= 3) else { return nil }
        guard let value = decimal(text), value > 0 else { return nil }
        return text
    }

    /// Geldbetrag mit höchstens zwei Nachkommastellen
    public static func amount(_ input: String) -> String? {
        guard let text = normalized(input), (text.split(separator: ".").dropFirst().first?.count ?? 0) <= 2 else { return nil }
        return text
    }

    public static func decimal(_ text: String) -> Decimal? { Decimal(string: text, locale: Locale(identifier: "en_US_POSIX")) }

    /// Anzeige ohne überflüssige Nullen im Zahlenformat der Sprache.
    public static func display(_ text: String, locale: Locale = .current) -> String {
        guard let value = decimal(text) else { return text }
        return value.formatted(.number.precision(.fractionLength(0...3)).locale(locale))
    }

    static func string(_ value: Decimal) -> String { "\(value)" }
}
