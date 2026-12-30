import Foundation

/// Verweise auf Ergebnisse noch nicht übertragener Vorgänge. So lässt sich ohne Verbindung ein Auftrag anlegen und sofort bearbeiten;
/// vor dem Senden ersetzt die Warteschlange den Verweis durch die echte Kennung oder den echten Änderungsstand.
public enum Reference {
    static func id(_ operation: String) -> String { "@id:\(operation)" }
    static func etag(_ operation: String) -> String { "@etag:\(operation)" }
    public static func isPending(_ text: String) -> Bool { operation(in: text) != nil }
    static func operation(in text: String) -> String? {
        for prefix in ["@id:", "@etag:"] where text.hasPrefix(prefix) {
            let rest = String(text.dropFirst(prefix.count))
            if UUID(uuidString: rest) != nil { return rest }
        }
        return nil
    }
}

public struct OperationResult: Codable, Sendable, Equatable {
    public var id: ObjectID?
    public var etag: String?
    public var number: String?
    public var sha256: String?
    public var reportVersion: Int?
}

/// Befehl an `POST /api/v1/mobile/operations`
public struct Command: Codable, Sendable, Equatable {
    public enum Action: String, Codable, Sendable {
        case createPartner = "partner.create", createTicket = "ticket.create", messageTicket = "ticket.message", ticketStatus = "ticket.status", createAsset = "asset.create"
        case createOrder = "order.create", updateOrder = "order.update", orderStatus = "order.status", createItem = "item.create", updateItem = "item.update", createPosition = "position.create", linkAsset = "order.asset"
        case notifyCustomer = "order.notify", followUp = "order.followup"
        case stamp = "worktime.stamp"
        case createReport = "report.create", confirmReport = "report.confirm"
        case createRepair = "repair.create", updateRepair = "repair.update", repairStatus = "repair.status", addCheck = "repair.checks", recordCheck = "repair.check", addLabor = "repair.labor", planPart = "repair.part", partUnused = "repair.part_unused", handOverRepair = "repair.handover"
        case countScan = "count.scan", countSet = "count.set"
        case pick = "delivery.pick", postDelivery = "delivery.post", handOverDelivery = "delivery.handover"
    }
    public var action: Action
    public var target: ObjectID?
    public var ifMatch: String?
    public var data: [String: JSONValue]
}

public struct ManualTime: Codable, Sendable, Equatable {
    public init(orderId: ObjectID?, taskId: ObjectID?, activityTypeId: ObjectID, description: String, internalNote: String, segments: [TimeSpan]) {
        (self.orderId, self.taskId, self.activityTypeId, self.description, self.internalNote, self.segments) = (orderId, taskId, activityTypeId, description, internalNote, segments)
    }
    public var orderId: ObjectID?
    public var taskId: ObjectID?
    public var activityTypeId: ObjectID
    public var description: String
    public var internalNote: String
    public var segments: [TimeSpan]
}

public struct Withdrawal: Codable, Sendable, Equatable {
    public enum Kind: String, Codable, Sendable, CaseIterable { case service = "issue_service", warranty = "issue_warranty", consumable = "issue_consumable" }
    public var orderId: ObjectID
    public var kind: Kind
    public var productId: ObjectID
    public var quantity: String
    public var locationId: ObjectID
    public var serials: [String]
    public var batch: String?
    public var reason: String
    /// nur zur Anzeige, bis der Server geantwortet hat
    public var productName: String
    public var unit: String
}

public struct MaterialReturn: Codable, Sendable, Equatable {
    public enum Condition: String, Codable, Sendable, CaseIterable { case available, blocked, defective }
    public var orderId: ObjectID
    public var movementId: ObjectID
    public var quantity: String
    public var locationId: ObjectID
    public var state: Condition
    public var reason: String
}

public struct Photo: Codable, Sendable, Equatable {
    public enum Object: String, Codable, Sendable { case order = "service_order", ticket, repair }
    public var object: Object
    public var objectId: ObjectID
    public var title: String
    /// Datei im geschützten Ordner der App
    public var file: String
    /// Reparatur: Abschnitt der Akte. Auftrag: before oder after im Leistungsnachweis
    public var phase: String?
    /// nur Reparatur: Sichtbarkeit für den Kunden
    public var visible: Bool?
}

/// Beleg für die Buchhaltung; Betrag, Datum und Aussteller liest der Server
public struct ReceiptUpload: Codable, Sendable, Equatable {
    public enum Payment: String, Codable, Sendable, CaseIterable { case company, cash, own = "private" }
    public var paidWith: Payment
    public var note: String
    public var orderId: ObjectID?
    /// Datei im geschützten Ordner der App: ein Bild oder ein PDF
    public var file: String
}

/// Entnahme eines geplanten Teils für eine Reparatur
public struct PartIssue: Codable, Sendable, Equatable {
    public var repairId: ObjectID
    public var partId: ObjectID
    public var productId: ObjectID
    public var quantity: String
    public var locationId: ObjectID
    public var serials: [String]
    public var batch: String?
    /// aus der eigenen Reservierung statt aus freiem Bestand
    public var reserved: Bool
    /// nur zur Anzeige
    public var productName: String
}

/// Umlagerung zwischen zwei Orten; der Zustand bleibt gleich
public struct StockTransfer: Codable, Sendable, Equatable {
    public var productId: ObjectID
    public var quantity: String
    public var fromId: ObjectID
    public var toId: ObjectID
    public var state: String
    public var ownerId: ObjectID?
    public var serials: [String]
    public var batch: String?
    public var reason: String
    /// nur zur Anzeige
    public var productName: String
}

/// Was die Person gesehen hat, als sie änderte. Meldet der Server einen anderen Änderungsstand, vergleicht die App genau diese Felder:
/// Sind sie unverändert, betraf die fremde Änderung etwas anderes und nichts geht verloren. Sonst entscheidet die Person.
public struct Concurrency: Codable, Sendable, Equatable {
    /// OData-Menge oder, mit „/“ beginnend, die Adresse einer REST-Ressource
    public var entitySet: String
    public var id: ObjectID
    public var baseline: [String: JSONValue]
    public var mine: [String: JSONValue]
    /// Text, der angehängt wird: Das geht auch an einen inzwischen geänderten Text, ohne ihn zu überschreiben.
    public var appended: String?
    var path: String { entitySet.hasPrefix("/") ? "\(entitySet)/\(id)" : "/odata/v4/\(entitySet)(\(id))" }
}

public struct Conflict: Codable, Sendable, Equatable {
    public struct Field: Codable, Sendable, Equatable, Identifiable {
        public var name: String; public var before: JSONValue; public var mine: JSONValue; public var theirs: JSONValue
        public var id: String { name }
    }
    public var fields: [Field]
    var etag: String
}

/// Vorgemerkter Vorgang. Die Kennung entsteht einmal auf dem Gerät und bleibt bei jeder Wiederholung gleich.
public struct PendingOperation: Codable, Sendable, Equatable, Identifiable {
    public enum Request: Codable, Sendable, Equatable {
        case timer(TimerCommand)
        case manualTime(ManualTime)
        case withdraw(Withdrawal)
        case giveBack(MaterialReturn)
        case command(Command)
        case photo(Photo)
        case receipt(ReceiptUpload)
        case issue(PartIssue)
        case transfer(StockTransfer)
    }
    public enum Status: Codable, Sendable, Equatable {
        case waiting
        /// Vom Server angenommen; bleibt bis zum nächsten Arbeitsstand stehen, damit die Anzeige nicht zurückspringt
        case done(OperationResult)
        case conflict(Conflict)
        /// Abgelehnt. Wiederholen ohne Änderung hilft nicht; die Person entscheidet.
        case rejected(code: String, message: String)
    }

    public let id: String
    public var sequence: Int
    public var capturedAt: Date
    public var request: Request
    public var dependsOn: Set<String>
    public var concurrency: Concurrency?
    public var status: Status
    public var attempts: Int
    public var nextAttemptAt: Date?
    /// Änderungsstand, auf dem die Person ihre Eingabe machte, sobald der Vorgang auf einen fremden Stand gesetzt wurde.
    /// Folgevorgänge bauen darauf auf und nicht auf dem neuen Stand: Sonst nähme der Server sie an, obwohl niemand die fremde Änderung gesehen hat.
    var seenEtag: String?

    init(id: String = PendingOperation.newID(), capturedAt: Date, request: Request, dependsOn: Set<String> = [], concurrency: Concurrency? = nil) {
        (self.id, self.sequence, self.capturedAt, self.request, self.dependsOn, self.concurrency) = (id, 0, Wire.rounded(capturedAt), request, dependsOn, concurrency)
        (status, attempts, nextAttemptAt) = (.waiting, 0, nil)
    }
    static func newID() -> String { UUID().uuidString.lowercased() }

    public var isDone: Bool { if case .done = status { true } else { false } }
    public var needsDecision: Bool { switch status { case .conflict, .rejected: true; default: false } }
    public var result: OperationResult? { if case .done(let r) = status { r } else { nil } }
    /// Kennung des Objekts, das dieser Vorgang anlegt
    public var createdID: ObjectID { result?.id ?? Reference.id(id) }

    /// Datei, die mit dem Vorgang geht und danach verschwindet
    var file: String? { switch request { case .photo(let p): p.file; case .receipt(let r): r.file; default: nil } }

    /// Bewegt Lagerbestand
    public var movesStock: Bool {
        if case .command(let c) = request { return c.action == .partUnused }
        switch request { case .withdraw, .giveBack, .issue, .transfer: return true; default: return false }
    }

    /// Auftrag, Ticket oder Reparatur, zu dem der Vorgang gehört
    public var objectID: ObjectID? {
        switch request {
        case .timer(let c): c.orderId ?? c.taskId
        case .manualTime(let t): t.orderId ?? t.taskId
        case .withdraw(let w): w.orderId
        case .giveBack(let r): r.orderId
        case .photo(let p): p.objectId
        case .receipt(let r): r.orderId
        case .issue(let i): i.repairId
        case .transfer(let t): t.productId
        case .command(let c):
            switch c.action {
            case .createItem, .createPosition, .linkAsset: c.data["OrderID"]?.stringValue
            case .updateItem, .confirmReport, .recordCheck, .partUnused: context
            case .messageTicket: c.data["TicketID"]?.stringValue
            case .createOrder, .followUp, .createTicket, .createPartner, .createAsset, .createRepair: createdID
            default: c.target
            }
        }
    }
    /// Auftrag, wenn das Ziel selbst nur ein Teil davon ist
    public var context: ObjectID?
    /// Name des Kunden oder Artikels, falls der Arbeitsstand ihn nicht kennt; nur zur Anzeige
    public var label: String?

    private var references: Set<String> {
        let all = (try? JSONValue.of(request)) ?? .null, more = concurrency.flatMap { try? JSONValue.of($0) } ?? .null
        var found: Set<String> = []
        for value in [all, more, .string(context ?? "")] { _ = value.containsString { if let id = Reference.operation(in: $0) { found.insert(id) }; return false } }
        return found
    }
    var hasOpenReferences: Bool { !references.isEmpty }
    func depends(on id: String) -> Bool { dependsOn.contains(id) || references.contains(id) }

    /// Setzt das Ergebnis eines übertragenen Vorgangs ein.
    func resolving(_ operation: String, with result: OperationResult) -> PendingOperation {
        var next = self
        next.dependsOn.remove(operation)
        let replace = { (text: String) -> String in
            if text == Reference.id(operation), let id = result.id { return id }
            if text == Reference.etag(operation), let etag = result.etag { return etag }
            return text
        }
        if let value = try? JSONValue.of(request).mapStrings(replace), let request = try? value.as(Request.self) { next.request = request }
        if let old = concurrency, let value = try? JSONValue.of(old).mapStrings(replace), let new = try? value.as(Concurrency.self) { next.concurrency = new }
        next.context = context.map(replace)
        return next
    }
}

extension JSONValue {
    static func of(_ value: some Encodable) throws -> JSONValue { try Wire.decoder().decode(JSONValue.self, from: Wire.encoder().encode(value)) }
    func `as`<T: Decodable>(_ type: T.Type) throws -> T { try Wire.decoder().decode(type, from: Wire.encoder().encode(self)) }
}

/// Anfrage und Antwort je Art von Vorgang.
extension PendingOperation {
    struct Call { var path: String; var query: [String: String] = [:]; var json: [String: JSONValue]?; var file: String? }

    var call: Call {
        func set(_ values: [(String, String?)]) -> [String: JSONValue] {
            Dictionary(uniqueKeysWithValues: values.compactMap { name, value in value.map { (name, .string($0)) } })
        }
        switch request {
        case .timer(let c):
            return Call(path: "/api/v1/time/operations", json: set([
                ("id", id), ("action", c.action.rawValue), ("occurredAt", Wire.string(c.occurredAt)), ("entryId", c.entryId), ("orderId", c.orderId), ("taskId", c.taskId), ("activityTypeId", c.activityTypeId),
                ("kind", c.kind?.rawValue), ("description", c.description), ("internalNote", c.internalNote),
            ]))
        case .manualTime(let t):
            var body = set([("id", id), ("orderId", t.orderId), ("taskId", t.taskId), ("activityTypeId", t.activityTypeId), ("description", t.description), ("internalNote", t.internalNote)])
            body["segments"] = .array(t.segments.map { .object(set([("kind", $0.kind.rawValue), ("startedAt", Wire.string($0.startedAt)), ("endedAt", Wire.string($0.endedAt))])) })
            return Call(path: "/api/v1/time-entries", json: body)
        case .withdraw(let w):
            var body = set([("operationId", id), ("kind", w.kind.rawValue), ("productId", w.productId), ("quantity", w.quantity), ("locationId", w.locationId), ("reason", w.reason.isEmpty ? nil : w.reason)])
            if !w.serials.isEmpty { body["serials"] = .array(w.serials.map { .string($0) }) }
            if let batch = w.batch { body["batch"] = ["number": .string(batch)] }
            return Call(path: "/api/v1/service-orders/\(w.orderId)/material", json: body)
        case .giveBack(let r):
            return Call(path: "/api/v1/service-orders/\(r.orderId)/material/return", json: set([("operationId", id), ("movementId", r.movementId), ("quantity", r.quantity), ("locationId", r.locationId), ("state", r.state.rawValue), ("reason", r.reason.isEmpty ? nil : r.reason)]))
        case .command(let c):
            var body = set([("id", id), ("action", c.action.rawValue), ("capturedAt", Wire.string(capturedAt)), ("target", c.target), ("ifMatch", c.ifMatch)])
            body["data"] = .object(c.data)
            return Call(path: "/api/v1/mobile/operations", json: body)
        case .photo(let p):
            var query = ["operationId": id, "object": p.object.rawValue, "id": p.objectId, "fileName": "foto-\(id.prefix(8)).jpg", "capturedAt": Wire.string(capturedAt)]
            if !p.title.isEmpty { query["title"] = p.title }
            if let phase = p.phase { query["phase"] = phase }
            if let visible = p.visible { query["visibility"] = visible ? "public" : "internal" }
            // An der Reparatur ist der Dateiname die Beschriftung
            if p.object == .repair, !p.title.isEmpty { query["title"] = nil; query["fileName"] = p.title.replacing(/[^\p{L}\p{N} _.-]/, with: "") + ".jpg" }
            return Call(path: "/api/v1/mobile/photos", query: query, file: p.file)
        case .receipt(let r):
            var query = ["operationId": id, "fileName": "beleg-\(id.prefix(8)).\(r.file.hasSuffix(".pdf") ? "pdf" : "jpg")", "paidWith": r.paidWith.rawValue, "capturedAt": Wire.string(capturedAt)]
            if !r.note.isEmpty { query["note"] = r.note }
            if let order = r.orderId { query["orderId"] = order }
            return Call(path: "/api/v1/mobile/receipts", query: query, file: r.file)
        case .issue(let i):
            var body = set([("operationId", id), ("quantity", i.quantity), ("locationId", i.locationId)])
            if !i.serials.isEmpty { body["serials"] = .array(i.serials.map { .string($0) }) }
            if let batch = i.batch { body["batch"] = ["number": .string(batch)] }
            return Call(path: "/api/v1/repair-parts/\(i.partId)/issue", json: body)
        case .transfer(let t):
            var body = set([("operationId", id), ("kind", "transfer"), ("productId", t.productId), ("quantity", t.quantity), ("fromLocationId", t.fromId), ("toLocationId", t.toId), ("fromState", t.state), ("toState", t.state), ("ownerId", t.ownerId), ("reason", t.reason)])
            if !t.serials.isEmpty { body["serials"] = .array(t.serials.map { .string($0) }) }
            if let batch = t.batch { body["batch"] = ["number": .string(batch)] }
            return Call(path: "/api/v1/stock/postings", json: body)
        }
    }

    func result(from response: HTTPResponse) throws -> OperationResult {
        switch request {
        case .timer:
            struct Answer: Decodable { var entryId: String? }
            return OperationResult(id: try JSONDecoder().decode(Answer.self, from: response.body).entryId)
        case .withdraw, .giveBack, .issue, .transfer: return OperationResult()
        case .manualTime, .command, .photo, .receipt: return try JSONDecoder().decode(OperationResult.self, from: response.body)
        }
    }
}
