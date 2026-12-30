import Foundation

/// Reparatur mit allem, was in der Werkstatt gebraucht wird (`GET /api/v1/repairs/{id}`). Preise und Kosten liest die App nicht.
public struct Repair: Codable, Sendable, Equatable, Identifiable {
    /// Möglicher nächster Status und was dafür noch fehlt: Feldnamen oder Fehlercodes des Servers
    public struct Step: Codable, Sendable, Equatable, Hashable, Identifiable {
        public var to: String; public var issues: [String]
        public var id: String { to }
    }
    public struct Open: Codable, Sendable, Equatable { public var material: Int; public var checks: Int; public var rma: Int; public var loans: Int; public var oldParts: Int; public var erasures: Int; public var estimate: Bool }
    public struct Approval: Codable, Sendable, Equatable { public var limit: String?; public var source: String?; public var total: String?; public var authorised: Bool; public var overBudget: Bool }
    public struct Check: Codable, Sendable, Equatable, Hashable, Identifiable {
        public var id: ObjectID; public var version: Int; public var phase: String; public var title: String; public var required: Bool
        public var unit: String; public var minValue: String?; public var maxValue: String?; public var measured: String?; public var result: String; public var note: String; public var doneBy: String
    }
    public struct Labor: Codable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var userName: String; public var kind: String; public var description: String; public var workOn: String; public var minutes: Int }
    public struct Part: Codable, Sendable, Equatable, Hashable, Identifiable {
        public var id: ObjectID; public var productId: ObjectID; public var productNumber: String; public var tracking: Tracking; public var name: String; public var unit: String
        public var quantity: String; public var reserved: String; public var issued: String; public var missing: String
        /// Mit Begründung nicht verwendet und im Ersatzteillager
        public var unused: String?; public var unusedReason: String?
        public var open: Decimal { max(0, (Quantity.decimal(quantity) ?? 0) - (Quantity.decimal(issued) ?? 0)) }
    }
    public struct File: Codable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var phase: String; public var customerVisible: Bool; public var fileName: String; public var mimeType: String?; public var scanStatus: String?; public var createdBy: String; public var createdAt: Date }
    public struct Event: Codable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var kind: String; public var to: String?; public var note: String; public var createdBy: String; public var createdAt: Date }
    public struct Handover: Codable, Sendable, Equatable { public var way: String; public var name: String; public var handedOverAt: Date; public var signed: Bool }

    public var id: ObjectID; public var version: Int; public var number: String; public var status: String; public var outcome: String?; public var progress: Int
    public var partnerId: ObjectID; public var partnerName: String; public var siteName: String?; public var contactName: String?; public var assigneeName: String?; public var taskNumber: String?; public var ciId: ObjectID?; public var assigneeId: ObjectID?
    public var deviceName: String; public var manufacturer: String; public var model: String; public var serialNumber: String; public var serialMissingReason: String
    public var symptom: String; public var accessories: String; public var condition: String; public var backupDuty: String?; public var accessDuty: String?; public var vaultReference: String
    public var priority: Int; public var storagePlace: String; public var promisedOn: String?; public var budgetLimit: String?; public var diagnosis: String; public var workSummary: String; public var internalNote: String; public var billing: String
    public var transitions: [Step]; public var open: Open; public var approval: Approval
    public var checks: [Check]; public var labor: [Labor]; public var parts: [Part]; public var files: [File]; public var events: [Event]; public var handover: Handover?
    /// Zurückgelegte Teile mit ihrem Platz; nur im Arbeitsstand der App
    public var sources: [PartSource]?

    /// Ab „Abholbereit“ ruhen Material, Zeiten und Prüfungen.
    public var isSettled: Bool { ["ready", "handed_over", "closed", "cancelled"].contains(status) }
    /// Geplantes Material, das weder zurückgelegt noch am Lager ist
    public var missesParts: Bool { parts.contains { $0.open > 0 && (Quantity.decimal($0.missing) ?? 0) > 0 } }
    /// Der übliche nächste Schritt; was dafür fehlt, steht in `issues`.
    public var nextStep: Step? {
        let usual = ["registered": "received", "received": "diagnosis", "diagnosis": "in_repair", "waiting_approval": "in_repair", "parts": "in_repair", "in_repair": "quality", "external": "in_repair", "quality": "ready", "ready": "handed_over", "handed_over": "closed"]
        return transitions.first { $0.to == usual[status] }
    }
    public var otherSteps: [Step] { transitions.filter { $0.to != nextStep?.to } }
    /// Abholbereit ohne Endprüfung geht nur ohne Reparatur und mit Ergebnis.
    public func needsOutcome(_ to: String) -> Bool { to == "ready" && status != "quality" }
    public func needsNote(_ to: String) -> Bool { to == "cancelled" || needsOutcome(to) || (to == "in_repair" && ["quality", "ready"].contains(status)) }
    /// Abschnitt der Akte, zu dem neue Zeiten, Prüfungen und Fotos gehören
    public var laborKind: String { status == "quality" ? "quality" : ["registered", "received", "diagnosis", "waiting_approval"].contains(status) ? "diagnosis" : "repair" }
    public var photoPhase: String { ["registered", "received"].contains(status) ? "intake" : ["ready", "handed_over"].contains(status) ? "handover" : "work" }
}

public struct RepairHit: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var number: String; public var deviceName: String }

/// Mehrere Geräte nacheinander scannen und jeweils dasselbe tun
public enum BatchAction: Sendable, Equatable { case place(String), step }
public enum BatchResult: Sendable, Equatable {
    case done(device: String, status: String)
    /// Der nächste Schritt braucht noch Angaben, oder er lässt sich nur am Gerät selbst erledigen
    case missing(device: String, issues: [String])
    case ambiguous(device: String)
    case rejected(device: String, Notice)
    case unknown
}

/// Woher ein geplantes Teil genommen werden kann
public struct PartSource: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var productId: ObjectID; public var locationId: ObjectID; public var location: String; public var serial: String?; public var batch: String?; public var quantity: String; public var reserved: Bool
    public var id: String { [locationId, serial ?? "", batch ?? "", "\(reserved)"].joined(separator: "|") }
}

/// Eingaben zu Annahme und Bearbeitung. `changes` nennt nur, was sich gegenüber dem geladenen Stand unterscheidet.
public struct RepairForm: Sendable, Equatable {
    public var deviceName = "", manufacturer = "", model = "", serialNumber = "", serialMissingReason = "", symptom = "", accessories = "", condition = "", vaultReference = "", storagePlace = "", budgetLimit = ""
    public var diagnosis = "", workSummary = "", internalNote = "", backupDuty = "", accessDuty = "", priority = 3
    public init() {}
    public init(_ r: Repair) {
        (deviceName, manufacturer, model, serialNumber, serialMissingReason) = (r.deviceName, r.manufacturer, r.model, r.serialNumber, r.serialMissingReason)
        (symptom, accessories, condition, vaultReference, storagePlace, budgetLimit) = (r.symptom, r.accessories, r.condition, r.vaultReference, r.storagePlace, r.budgetLimit ?? "")
        (diagnosis, workSummary, internalNote, backupDuty, accessDuty, priority) = (r.diagnosis, r.workSummary, r.internalNote, r.backupDuty ?? "", r.accessDuty ?? "", r.priority)
    }

    private func values() throws -> [String: JSONValue] {
        let text = { (s: String) in JSONValue.string(s.trimmingCharacters(in: .whitespacesAndNewlines)) }, choice = { (s: String) in s.isEmpty ? JSONValue.null : .string(s) }
        var limit = JSONValue.null
        if !budgetLimit.trimmingCharacters(in: .whitespaces).isEmpty {
            guard let amount = Quantity.amount(budgetLimit) else { throw InputError.quantity }
            limit = .string(amount)
        }
        return [
            "deviceName": text(deviceName), "manufacturer": text(manufacturer), "model": text(model), "serialNumber": text(serialNumber), "serialMissingReason": text(serialMissingReason), "symptom": text(symptom), "accessories": text(accessories),
            "condition": text(condition), "vaultReference": text(vaultReference), "storagePlace": text(storagePlace), "budgetLimit": limit, "diagnosis": text(diagnosis), "workSummary": text(workSummary), "internalNote": text(internalNote),
            "backupDuty": choice(backupDuty), "accessDuty": choice(accessDuty), "priority": .int(priority),
        ]
    }
    public func changes(from original: RepairForm) throws -> [String: JSONValue] {
        // Die unveränderten Angaben kommen vom Server und sind gültig
        let before = try original.values()
        return try values().filter { before[$0.key] != $0.value }
    }
    /// Was die Annahme verlangt; der Server prüft dasselbe noch einmal.
    public var missingForReceipt: [String] {
        let blank = { (s: String) in s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        return [("symptom", blank(symptom)), ("condition", blank(condition)), ("accessories", blank(accessories)), ("serialNumber", blank(serialNumber) && blank(serialMissingReason)), ("backupDuty", backupDuty.isEmpty), ("accessDuty", accessDuty.isEmpty)].filter(\.1).map(\.0)
    }
}

/// Nur-Lese-Abrufe der Werkstatt. Alle Eingaben laufen über die Warteschlange (`Workspace`), mit und ohne Verbindung.
extension APIClient {
    public func findRepairs(code: String) async throws -> [RepairHit] {
        struct List: Decodable { var value: [RepairHit] }
        return try await get(List.self, "/api/v1/repairs/find", query: ["code": code]).value
    }
    public func repair(_ id: ObjectID) async throws -> Repair { try await get(Repair.self, "/api/v1/repairs/\(id)") }
    /// Woher ein geplantes Teil kommen kann; für Reparaturen, die nicht im Arbeitsstand liegen
    public func sources(of part: Repair.Part) async throws -> [PartSource] {
        struct Source: Decodable { var locationId: ObjectID; var location: String; var serial: String?; var batch: String?; var quantity: String; var reserved: Bool }
        struct List: Decodable { var value: [Source] }
        return try await get(List.self, "/api/v1/repair-parts/\(part.id)/sources").value.map { PartSource(productId: part.productId, locationId: $0.locationId, location: $0.location, serial: $0.serial, batch: $0.batch, quantity: $0.quantity, reserved: $0.reserved) }
    }
    /// `intake` oder `report`; vor Annahme und Übergabe jeweils als Entwurf
    public func repairPaper(_ id: ObjectID, _ kind: String) async throws -> Data { try await pdf("/api/v1/repairs/\(id)/\(kind).pdf") }
}

extension Data {
    /// Unterschrift als Base64; der Server nimmt höchstens 400 000 Zeichen an.
    func signature() throws -> String {
        let text = base64EncodedString()
        guard text.count <= 400_000 else { throw InputError.tooLarge }
        return text
    }
}
