import Foundation

/// Reparatur mit allem, was in der Werkstatt gebraucht wird (`GET /api/v1/repairs/{id}`). Beträge und Kosten liest die App nicht.
public struct Repair: Decodable, Sendable, Equatable, Identifiable {
    /// Möglicher nächster Status und was dafür noch fehlt: Feldnamen oder Fehlercodes des Servers
    public struct Step: Decodable, Sendable, Equatable, Hashable, Identifiable {
        public var to: String; public var issues: [String]
        public var id: String { to }
    }
    public struct Open: Decodable, Sendable, Equatable { public var material: Int; public var checks: Int; public var rma: Int; public var loans: Int; public var oldParts: Int; public var erasures: Int; public var estimate: Bool }
    public struct Approval: Decodable, Sendable, Equatable { public var limit: String?; public var authorised: Bool; public var overBudget: Bool }
    public struct Check: Decodable, Sendable, Equatable, Hashable, Identifiable {
        public var id: ObjectID; public var version: Int; public var phase: String; public var title: String; public var required: Bool
        public var unit: String; public var minValue: String?; public var maxValue: String?; public var measured: String?; public var result: String; public var note: String; public var doneBy: String
    }
    public struct Labor: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var userName: String; public var kind: String; public var description: String; public var workOn: String; public var minutes: Int }
    public struct Part: Decodable, Sendable, Equatable, Hashable, Identifiable {
        public var id: ObjectID; public var productId: ObjectID; public var productNumber: String; public var tracking: Tracking; public var name: String; public var unit: String
        public var quantity: String; public var reserved: String; public var issued: String; public var missing: String
        public var open: Decimal { max(0, (Quantity.decimal(quantity) ?? 0) - (Quantity.decimal(issued) ?? 0)) }
    }
    public struct File: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var phase: String; public var customerVisible: Bool; public var fileName: String; public var createdBy: String; public var createdAt: Date }
    public struct Event: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var kind: String; public var to: String?; public var note: String; public var createdBy: String; public var createdAt: Date }
    public struct Handover: Decodable, Sendable, Equatable { public var way: String; public var name: String; public var handedOverAt: Date; public var signed: Bool }

    public var id: ObjectID; public var version: Int; public var number: String; public var status: String; public var outcome: String?; public var progress: Int
    public var partnerId: ObjectID; public var partnerName: String; public var siteName: String?; public var contactName: String?; public var assigneeName: String?; public var taskNumber: String?; public var ciId: ObjectID?
    public var deviceName: String; public var manufacturer: String; public var model: String; public var serialNumber: String; public var serialMissingReason: String
    public var symptom: String; public var accessories: String; public var condition: String; public var backupDuty: String?; public var accessDuty: String?; public var vaultReference: String
    public var priority: Int; public var storagePlace: String; public var promisedOn: String?; public var budgetLimit: String?; public var diagnosis: String; public var workSummary: String; public var internalNote: String
    public var transitions: [Step]; public var open: Open; public var approval: Approval
    public var checks: [Check]; public var labor: [Labor]; public var parts: [Part]; public var files: [File]; public var events: [Event]; public var handover: Handover?

    /// Ab „Abholbereit“ ruhen Material, Zeiten und Prüfungen.
    public var isSettled: Bool { ["ready", "handed_over", "closed", "cancelled"].contains(status) }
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

public struct RepairBoard: Decodable, Sendable, Equatable {
    public struct Card: Decodable, Sendable, Equatable, Identifiable {
        public var id: ObjectID; public var number: String; public var device: String; public var partnerName: String; public var status: String; public var priority: Int
        public var promisedOn: String?; public var assigneeName: String?; public var overdue: Bool; public var partsMissing: Bool; public var storagePlace: String
    }
    public struct Column: Decodable, Sendable, Equatable, Identifiable { public var status: String; public var items: [Card]; public var id: String { status } }
    public var value: [Column]; public var overdue: Int
}

/// Mehrere Geräte nacheinander scannen und jeweils dasselbe tun
public enum BatchAction: Sendable, Equatable { case place(String), step }
public enum BatchResult: Sendable, Equatable {
    case done(device: String, status: String)
    /// Der nächste Schritt braucht noch Angaben, oder er lässt sich nur am Gerät selbst erledigen
    case missing(device: String, issues: [String])
    case unknown
}

/// Woher ein geplantes Teil genommen werden kann
public struct PartSource: Decodable, Sendable, Equatable, Hashable, Identifiable {
    public var locationId: ObjectID; public var location: String; public var serial: String?; public var batch: String?; public var quantity: String; public var reserved: Bool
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

/// Werkstatt. Alle Schritte brauchen eine Verbindung: Freigaben, Material und Pflichtangaben prüft der Server.
extension APIClient {
    public func findRepairs(code: String) async throws -> [RepairHit] {
        struct List: Decodable { var value: [RepairHit] }
        return try await get(List.self, "/api/v1/repairs/find", query: ["code": code]).value
    }
    public func repairBoard(mine: Bool) async throws -> RepairBoard { try await get(RepairBoard.self, "/api/v1/repairs/board", query: mine ? ["mine": "true"] : [:]) }
    public func repair(_ id: ObjectID) async throws -> Repair { try await get(Repair.self, "/api/v1/repairs/\(id)") }

    public func createRepair(partner: ObjectID, asset: ObjectID?, ticket: ObjectID?, assignee: ObjectID?, form: RepairForm, receive: Bool) async throws -> ObjectID {
        struct Made: Decodable { var id: ObjectID }
        var body = try form.changes(from: RepairForm())
        body["partnerId"] = .string(partner)
        body["deviceName"] = .string(form.deviceName.trimmingCharacters(in: .whitespaces))
        body["receive"] = .bool(receive)
        if let asset { body["ciId"] = .string(asset) }
        if let ticket { body["taskId"] = .string(ticket) }
        if let assignee { body["assigneeId"] = .string(assignee) }
        return try await command(Made.self, "POST", "/api/v1/repairs", .object(body)).id
    }
    /// Sendet nur die eigenen Änderungen. Hat inzwischen jemand andere Felder geändert, bleiben beide erhalten; bei demselben Feld entscheidet die Person.
    public func updateRepair(_ repair: Repair, _ form: RepairForm) async throws {
        let original = RepairForm(repair), mine = try form.changes(from: original), path = "/api/v1/repairs/\(repair.id)"
        guard !mine.isEmpty else { return }
        do { try await command("PATCH", path, version: repair.version, .object(mine)) } catch let error as ServerError where error.status == 412 {
            let fresh = try await self.repair(repair.id), theirs = try RepairForm(fresh).changes(from: original)
            guard theirs.allSatisfy({ mine[$0.key] == nil || mine[$0.key] == $0.value }) else { throw error }
            try await command("PATCH", path, version: fresh.version, .object(mine))
        }
    }
    public func setStatus(of repair: Repair, to status: String, outcome: String? = nil, note: String = "") async throws {
        var body: [String: JSONValue] = ["status": .string(status), "note": .string(note)]
        if let outcome { body["outcome"] = .string(outcome) }
        try await command("POST", "/api/v1/repairs/\(repair.id)/status", version: repair.version, .object(body))
    }
    public func addCheck(to repair: Repair, title: String, phase: String, unit: String = "", min: String = "", max: String = "") async throws {
        let limit = { (s: String) in s.isEmpty ? JSONValue.null : .string(s.replacingOccurrences(of: ",", with: ".")) }
        try await command("POST", "/api/v1/repairs/\(repair.id)/checks", ["items": [["title": .string(title), "phase": .string(phase), "unit": .string(unit), "minValue": limit(min), "maxValue": limit(max)]]])
    }
    /// Ein Messwert mit Grenzen entscheidet auf dem Server selbst über bestanden; dann bleibt `result` leer.
    public func record(_ check: Repair.Check, result: String?, measured: String, note: String) async throws {
        var body: [String: JSONValue] = ["measured": measured.isEmpty ? nil : .string(measured.replacingOccurrences(of: ",", with: ".")), "note": .string(note)]
        if let result { body["result"] = .string(result) }
        try await command("PATCH", "/api/v1/repair-checks/\(check.id)", version: check.version, .object(body))
    }
    public func addLabor(to repair: ObjectID, kind: String, minutes: Int, description: String) async throws {
        try await command("POST", "/api/v1/repairs/\(repair)/labor", ["kind": .string(kind), "minutes": .int(minutes), "description": .string(description)])
    }
    public func planPart(for repair: ObjectID, product: ObjectID, quantity: String) async throws {
        guard let quantity = Quantity.normalized(quantity) else { throw InputError.quantity }
        try await command("POST", "/api/v1/repairs/\(repair)/parts", ["productId": .string(product), "quantity": .string(quantity)])
    }
    public func sources(of part: ObjectID) async throws -> [PartSource] {
        struct List: Decodable { var value: [PartSource] }
        return try await get(List.self, "/api/v1/repair-parts/\(part)/sources").value
    }
    /// `operation` bleibt bei Wiederholungen gleich, damit nichts doppelt gebucht wird.
    public func issue(_ part: Repair.Part, operation: UUID, quantity: String, location: ObjectID, serials: [String], batch: String?) async throws {
        guard let quantity = Quantity.normalized(quantity) else { throw InputError.quantity }
        var body: [String: JSONValue] = ["operationId": .string(operation.uuidString.lowercased()), "quantity": .string(quantity), "locationId": .string(location)]
        if !serials.isEmpty { body["serials"] = .array(serials.map { .string($0) }) }
        if let batch, !batch.isEmpty { body["batch"] = ["number": .string(batch)] }
        try await command("POST", "/api/v1/repair-parts/\(part.id)/issue", .object(body))
    }
    public func upload(photo: Data, title: String, to repair: Repair, visible: Bool) async throws {
        let name = title.replacing(/[^\p{L}\p{N} _.-]/, with: "").trimmingCharacters(in: .whitespaces)
        let query = ["fileName": (name.isEmpty ? "Foto" : name) + ".jpg", "phase": repair.photoPhase, "customerVisible": "\(visible)"]
        _ = try await checked("POST", "/api/v1/repairs/\(repair.id)/files", query: query, headers: ["content-type": "application/octet-stream"], body: .data(photo))
    }
    public func handOver(_ repair: Repair, way: String, name: String, accessories: String, tracking: String, note: String, signature: Data?, at: Date) async throws {
        var body: [String: JSONValue] = ["way": .string(way), "name": .string(name), "handedOverAt": .string(Wire.string(at)), "accessories": .string(accessories), "trackingNumber": .string(tracking), "note": .string(note)]
        if let signature { body["signature"] = .string(try signature.signature()) }
        try await command("POST", "/api/v1/repairs/\(repair.id)/handover", version: repair.version, .object(body))
    }
    public func process(_ code: ScannedCode, _ action: BatchAction) async throws -> BatchResult {
        guard let hit = try await resolve(code, permissions: ["repair.read"]).first(where: { $0.kind == .repair }) else { return .unknown }
        let r = try await repair(hit.id)
        switch action {
        case .place(let place):
            var form = RepairForm(r)
            form.storagePlace = place
            try await updateRepair(r, form)
            return .done(device: r.deviceName, status: r.status)
        case .step:
            // Übergabe braucht eine Person, der Abschluss eine Entscheidung
            guard let step = r.nextStep, step.issues.isEmpty, !["handed_over", "closed"].contains(step.to) else { return .missing(device: r.deviceName, issues: r.nextStep?.issues ?? []) }
            try await setStatus(of: r, to: step.to)
            return .done(device: r.deviceName, status: step.to)
        }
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
