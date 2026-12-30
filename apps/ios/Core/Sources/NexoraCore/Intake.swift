import Foundation

/// Laufkundschaft am Tresen: Der Server legt Kunde, Ansprechpartner und Anschrift zusammen mit der Reparatur an.
public struct WalkIn: Sendable, Equatable {
    public var isCompany = false, name = "", firstName = "", lastName = "", phone = "", email = "", street = "", postalCode = "", city = ""
    /// Bestätigt, dass ein Kunde mit gleicher Telefonnummer oder E-Mail-Adresse nicht gemeint ist
    public var isSeparate = false
    public init() {}

    public var title: String { isCompany ? trim(name) : [trim(firstName), trim(lastName)].filter { !$0.isEmpty }.joined(separator: " ") }
    /// Womit sich ein bekannter Kunde sicher finden lässt
    public var searchKeys: [String] { [trim(phone), trim(email)].filter { !$0.isEmpty } }
    public var missing: [String] { (trim(isCompany ? name : lastName).isEmpty ? ["name"] : []) + (searchKeys.isEmpty ? ["contact"] : []) }

    var json: JSONValue {
        var data: [String: JSONValue] = ["kind": .string(isCompany ? "company" : "person")]
        for (key, value) in [("name", isCompany ? name : ""), ("firstName", firstName), ("lastName", lastName), ("phone", phone), ("email", email), ("street", street), ("postalCode", postalCode), ("city", city)] where !trim(value).isEmpty { data[key] = .string(trim(value)) }
        if isSeparate { data["separate"] = true }
        return .object(data)
    }
    private func trim(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }
}

/// Was zu einer Seriennummer, einem Namen oder einer Telefonnummer schon bekannt ist
public struct IntakeLookup: Decodable, Sendable, Equatable {
    public struct KnownDevice: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var number: String; public var name: String; public var serial: String; public var managed: Bool; public var partnerId: ObjectID; public var partnerName: String; public var repairs: Int; public var open: OpenRepair? }
    public struct OpenRepair: Decodable, Sendable, Equatable { public var id: ObjectID; public var number: String }
    public struct Customer: Decodable, Sendable, Equatable, Identifiable {
        public var id: ObjectID; public var number: String; public var name: String; public var email: String; public var phone: String
        public var partner: Partner { Partner(id: id, number: number, name: name, phone: phone, email: email) }
    }
    public var devices: [KnownDevice]; public var customers: [Customer]
}

/// Alles, was mit einem Gerät war, neueste zuerst
public struct DeviceHistory: Decodable, Sendable, Equatable {
    public struct Entry: Decodable, Sendable, Equatable, Identifiable { public var kind: String; public var id: ObjectID; public var number: String; public var title: String; public var status: String; public var note: String; public var at: Date }
    /// Gleiche Seriennummer bei einem anderen Kunden oder in einer früheren Reparatur
    public struct Elsewhere: Decodable, Sendable, Equatable, Identifiable {
        public var ciId: ObjectID?; public var repairId: ObjectID?; public var number: String; public var name: String; public var partnerName: String
        public var id: ObjectID { ciId ?? repairId ?? number }
    }
    public var managed: Bool; public var entries: [Entry]; public var truncated: Bool; public var elsewhere: [Elsewhere]
}

extension APIClient {
    public func intakeLookup(_ text: String) async throws -> IntakeLookup { try await get(IntakeLookup.self, "/api/v1/repair-intake/lookup", query: ["q": text]) }
    public func history(ofDevice id: ObjectID) async throws -> DeviceHistory { try await get(DeviceHistory.self, "/api/v1/configuration-items/\(id)/history") }
}

/// Ticket zur Annahme: `auto` entscheidet der Server nach der Einstellung der Werkstatt, zunächst nur bei Firmenkunden
public enum IntakeTicket: String, CaseIterable, Sendable {
    case auto, yes, no
    var json: JSONValue { self == .auto ? "auto" : .bool(self == .yes) }
}

extension Workspace {
    public static let foreignTypes = ["workstation", "mobile", "printer", "network", "server", "other"]
    /// Gerät von jemandem, den noch niemand kennt; mit `deviceType` entsteht eine Akte als Fremdgerät.
    public func newRepair(walkIn: WalkIn, deviceType: String?, ticketing: IntakeTicket, form: RepairForm, receive: Bool, at now: Date) throws -> PendingOperation {
        guard snapshot.may("partner.walkin") || snapshot.may("partner.write") else { throw InputError.forbidden }
        if let missing = walkIn.missing.first { throw InputError.required(missing) }
        return try repair(["customer": walkIn.json], name: walkIn.title, deviceType: deviceType, ticketing: ticketing, form: form, receive: receive, at: now)
    }
}
