import Foundation

// Voranschlag schreiben, Herstellervorgänge, Altteile und Leihgeräte. Alles hier verlangt eine Verbindung: Preise, Nummern und Bestand vergibt der Server.

/// Position eines neuen Voranschlags. Sie verweist immer auf einen angelegten Artikel; Name, Einheit und Steuer nimmt der Server aus ihm.
public struct EstimateItem: Sendable, Equatable, Identifiable {
    public var id = UUID()
    public var productId: ObjectID?; public var name: String; public var quantity: String; public var unit: String; public var unitPrice: String
    /// Wofür der Vorschlag die Zeile ansetzt, solange noch kein Artikel gewählt ist
    public var label: String
    public init(productId: ObjectID? = nil, name: String = "", quantity: String = "1", unit: String = "", unitPrice: String = "", label: String = "") {
        (self.productId, self.name, self.quantity, self.unit, self.unitPrice, self.label) = (productId, name, quantity, unit, unitPrice, label)
    }
    /// Übernimmt einen anderen Artikel samt Einheit und Preis; die Menge bleibt.
    public mutating func take(_ other: EstimateItem) { (productId, name, unit, unitPrice) = (other.productId, other.name, other.unit, other.unitPrice) }
    /// Kaufmännisch gerundeter Betrag der Zeile; nil, solange etwas fehlt
    public var net: Decimal? {
        guard let quantity = Quantity.normalized(quantity).flatMap(Quantity.decimal), let price = Quantity.price(unitPrice).flatMap(Quantity.decimal) else { return nil }
        var (raw, rounded) = (quantity * price, Decimal())
        NSDecimalRound(&rounded, &raw, 2, .plain)
        return rounded
    }
    public var isComplete: Bool { productId != nil && net != nil }
}

/// Herstellervorgang zu einer Reparatur
public struct Rma: Decodable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var version: Int; public var supplierName: String; public var rmaNumber: String; public var itemName: String; public var serialNumber: String; public var reason: String
    public var status: String; public var carrier: String; public var trackingNumber: String; public var shippedOn: String?; public var expectedOn: String?; public var reaction: String?; public var replacementSerial: String
    public var costBearer: String?; public var costNote: String; public var transitions: [String]
    public var supplierId: ObjectID; public var creditInvoiceId: ObjectID?; public var creditNumber: String?
}
/// Gutschrift eines Lieferanten zur Auswahl am Herstellervorgang
public struct CreditNote: Sendable, Equatable, Identifiable, Hashable { public var id: ObjectID; public var number: String; public var supplierNumber: String }
public struct RmaDraft: Decodable, Sendable, Equatable {
    public var itemName: String; public var serialNumber: String; public var condition: String; public var articleNumber: String; public var warrantyUntil: String?; public var claim: String?; public var tests: String
}
/// Eingaben zum nächsten Schritt eines Herstellervorgangs
public struct RmaStep: Sendable, Equatable {
    public var status: String
    public var rmaNumber: String, carrier: String, trackingNumber: String, replacementSerial: String, costNote: String, reaction: String, costBearer: String, creditInvoiceID: String
    public init(_ rma: Rma, to status: String) {
        (self.status, rmaNumber, carrier, trackingNumber, replacementSerial, costNote) = (status, rma.rmaNumber, rma.carrier, rma.trackingNumber, rma.replacementSerial, rma.costNote)
        (reaction, costBearer, creditInvoiceID) = (rma.reaction ?? "", rma.costBearer ?? "", rma.creditInvoiceId ?? "")
    }
    public var needsNumber: Bool { status == "approved" || status == "shipped" }
    public var closes: Bool { status == "closed" }
    /// Was der Server für diesen Schritt verlangt
    public var isComplete: Bool {
        let given = { (s: String) in !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        if needsNumber { return given(rmaNumber) }
        if closes { return given(reaction) && given(costBearer) && (reaction != "replaced" || given(replacementSerial)) && (reaction != "credited" || given(creditInvoiceID)) }
        return status != "rejected" || given(costNote)
    }
    var body: JSONValue {
        let text = { (s: String) in JSONValue.string(s.trimmingCharacters(in: .whitespacesAndNewlines)) }
        var body: [String: JSONValue] = ["status": .string(status), "rmaNumber": text(rmaNumber)]
        if status == "shipped" { body["carrier"] = text(carrier); body["trackingNumber"] = text(trackingNumber) }
        if closes { body["reaction"] = .string(reaction); body["costBearer"] = .string(costBearer); body["replacementSerial"] = text(replacementSerial); body["costNote"] = text(costNote) }
        if closes, reaction == "credited" { body["creditInvoiceId"] = .string(creditInvoiceID) }
        if status == "rejected" { body["costNote"] = text(costNote) }
        return .object(body)
    }
}

public struct Loan: Decodable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var serial: String; public var productName: String; public var conditionOut: String; public var accessories: String
    public var issuedOn: String; public var dueOn: String; public var returnedOn: String?; public var conditionIn: String; public var overdue: Bool
}
/// Ausgebautes Altteil und was damit geschieht
public struct OldPart: Decodable, Sendable, Equatable, Identifiable {
    public static let dispositions = ["dispose", "supplier", "customer", "keep"]
    public var id: ObjectID; public var version: Int; public var name: String; public var serialNumber: String; public var condition: String; public var hasData: Bool; public var disposition: String
    public var returnDueOn: String?; public var depositAmount: String?; public var settledAt: Date?; public var settledBy: String; public var settledNote: String
}
/// Eingaben zu einem neuen Altteil; Frist und Pfand gehören nur zur Rückgabe an den Lieferanten
public struct OldPartDraft: Sendable, Equatable {
    public var partID = "", name = "", serialNumber = "", condition = "", hasData = false, disposition = "dispose", returnDueOn: String?, deposit = ""
    public init() {}
    public var goesBack: Bool { disposition == "supplier" }
    /// Pfand in Euro, wie ihn der Server erwartet; darf leer sein
    private var amount: String { deposit.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".") }
    private var hasValidAmount: Bool { amount.isEmpty || amount.wholeMatch(of: /\d{1,12}(\.\d{1,2})?/) != nil }
    public var isComplete: Bool { !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (!goesBack || hasValidAmount) }
    var body: JSONValue {
        let text = { (s: String) in JSONValue.string(s.trimmingCharacters(in: .whitespacesAndNewlines)) }
        var body: [String: JSONValue] = ["name": text(name), "serialNumber": text(serialNumber), "condition": text(condition), "hasData": .bool(hasData), "disposition": .string(disposition)]
        if !partID.isEmpty { body["partId"] = .string(partID) }
        if goesBack {
            if let returnDueOn { body["returnDueOn"] = .string(returnDueOn) }
            if !amount.isEmpty { body["depositAmount"] = .string(amount) }
        }
        return .object(body)
    }
}

/// Herstellervorgänge, Altteile und Leihgeräte einer Reparatur
public struct RepairDesk: Decodable, Sendable, Equatable {
    public struct Part: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var name: String }
    public var status: String; public var parts: [Part]; public var rmas: [Rma]; public var loans: [Loan]; public var oldParts: [OldPart]
    /// Der Verbleib lässt sich auch nach der Fertigmeldung klären, erst mit dem Abschluss nicht mehr
    public var settlesOldParts: Bool { !["closed", "cancelled"].contains(status) }
}

extension Quantity {
    /// Einzelpreis; anders als eine Menge darf er 0 sein
    public static func price(_ input: String) -> String? {
        let text = input.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        return text.firstMatch(of: /^0(\.0{1,4})?$/) != nil ? "0" : text.firstMatch(of: /^\d{1,10}(\.\d{1,4})?$/) != nil ? text : nil
    }
    /// Eingabefeld mit dem Dezimalzeichen der Sprache, ohne überflüssige Nullen
    public static func editable(_ text: String, locale: Locale = .current) -> String {
        guard let value = decimal(text) else { return text }
        return value.formatted(.number.precision(.fractionLength(0...4)).grouping(.never).locale(locale))
    }
}

extension APIClient {
    private struct ProposedItem: Decodable {
        var productId: ObjectID?; var name: String; var label: String; var quantity: String; var unit: String; var unitPrice: String
        var item: EstimateItem { EstimateItem(productId: productId, name: name, quantity: Quantity.editable(quantity), unit: unit, unitPrice: Quantity.editable(unitPrice), label: label) }
    }
    public func estimateDraft(of repair: ObjectID) async throws -> [EstimateItem] {
        struct Draft: Decodable { var items: [ProposedItem] }
        return try await get(Draft.self, "/api/v1/repairs/\(repair)/estimate-draft").items.map(\.item)
    }
    /// Artikel als Position, mit Einheit und dem Preis des Kunden dieser Reparatur
    public func estimateItem(of repair: ObjectID, product: ObjectID) async throws -> EstimateItem {
        try await get(ProposedItem.self, "/api/v1/repairs/\(repair)/estimate-products/\(product)").item
    }
    /// Stellt eine unveränderliche Fassung aus; eine offene frühere wird ersetzt.
    public func issueEstimate(of repair: ObjectID, version: Int, items: [EstimateItem], note: String) async throws {
        let rows = try items.map { item -> JSONValue in
            guard let product = item.productId else { throw InputError.required("productId") }
            guard let quantity = Quantity.normalized(item.quantity), let price = Quantity.price(item.unitPrice) else { throw InputError.quantity }
            return ["productId": .string(product), "quantity": .string(quantity), "unitPrice": .string(price)]
        }
        var body: [String: JSONValue] = ["items": .array(rows)]
        if !note.isEmpty { body["note"] = .string(note) }
        try await command("POST", "/api/v1/repairs/\(repair)/estimates", version: version, .object(body))
    }

    public func desk(of repair: ObjectID) async throws -> RepairDesk { try await get(RepairDesk.self, "/api/v1/repairs/\(repair)") }
    public func rmaDraft(of repair: ObjectID) async throws -> RmaDraft { try await get(RmaDraft.self, "/api/v1/repairs/\(repair)/rma-draft") }
    public func suppliers(_ search: String) async throws -> [Partner] {
        struct Row: Decodable { var id: ObjectID; var number: String; var name: String }
        var query = ["$filter": "IsSupplier eq true and Status eq 'active'", "$select": "ID,Number,Name", "$orderby": "Name", "$top": "50"]
        if !search.isEmpty { query["$search"] = search }
        return try await list(Row.self, "BusinessPartners", query).map { Partner(id: $0.id, number: $0.number, name: $0.name) }
    }
    public func openRma(for repair: ObjectID, supplier: ObjectID, draft: RmaDraft, reason: String) async throws {
        let text = { (s: String) in JSONValue.string(s.trimmingCharacters(in: .whitespacesAndNewlines)) }
        var body: [String: JSONValue] = ["supplierId": .string(supplier), "itemName": text(draft.itemName), "serialNumber": text(draft.serialNumber), "reason": text(reason), "condition": text(draft.condition), "articleNumber": .string(draft.articleNumber), "tests": text(draft.tests)]
        if let day = draft.warrantyUntil { body["warrantyUntil"] = .string(day) }
        if let claim = draft.claim { body["claim"] = .string(claim) }
        try await command("POST", "/api/v1/repairs/\(repair)/rmas", .object(body))
    }
    public func advance(_ rma: Rma, _ step: RmaStep) async throws { try await command("PATCH", "/api/v1/repair-rmas/\(rma.id)", version: rma.version, step.body) }
    /// Gutschriften eines Lieferanten, neueste zuerst; verlangt das Recht auf den Einkauf
    public func creditNotes(of supplier: ObjectID) async throws -> [CreditNote] {
        struct Row: Decodable { var id: ObjectID; var number: String; var supplierNumber: String }
        let query = ["$filter": "SupplierID eq \(supplier) and Kind eq 'credit_note' and Status ne 'rejected' and Status ne 'cancelled'", "$select": "ID,Number,SupplierNumber", "$orderby": "CreatedAt desc", "$top": "100"]
        return try await list(Row.self, "SupplierInvoices", query).map { CreditNote(id: $0.id, number: $0.number, supplierNumber: $0.supplierNumber) }
    }
    public func recordOldPart(for repair: ObjectID, _ draft: OldPartDraft) async throws { try await command("POST", "/api/v1/repairs/\(repair)/old-parts", draft.body) }
    /// Verbleib abschließen. Enthält das Teil Daten, verlangt der Server vorher die durchgeführte Löschung.
    public func settle(_ part: OldPart, disposition: String, note: String) async throws {
        try await command("POST", "/api/v1/repair-old-parts/\(part.id)/settle", version: part.version, ["disposition": .string(disposition), "note": .string(note.trimmingCharacters(in: .whitespacesAndNewlines))])
    }
    public func rmaPaper(_ id: ObjectID) async throws -> Data { try await pdf("/api/v1/repair-rmas/\(id)/pdf") }

    /// `operation` bleibt bei einer Wiederholung gleich: Das Gerät geht nur einmal hinaus.
    public func lend(for repair: ObjectID, operation: String, serial: String, dueOn: String, condition: String, accessories: String) async throws {
        try await command("POST", "/api/v1/repairs/\(repair)/loans", ["operationId": .string(operation), "serial": .string(serial.trimmingCharacters(in: .whitespaces)), "dueOn": .string(dueOn), "conditionOut": .string(condition), "accessories": .string(accessories)])
    }
    public func takeBack(_ loan: Loan, operation: String, location: ObjectID, state: String, condition: String) async throws {
        try await command("POST", "/api/v1/repair-loans/\(loan.id)/return", ["operationId": .string(operation), "locationId": .string(location), "state": .string(state), "conditionIn": .string(condition)])
    }
    public func loanPaper(_ id: ObjectID) async throws -> Data { try await pdf("/api/v1/repair-loans/\(id)/pdf") }
}

/// Foto vom Server mit Beschriftung
public struct RemotePhoto: Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var caption: String; public var detail: String
    var path: String
    /// Dateien der Reparatur, die sich als Bild zeigen lassen
    public init?(_ file: Repair.File) {
        guard file.mimeType?.hasPrefix("image/") == true, file.scanStatus != "infected" else { return nil }
        (id, caption, detail, path) = (file.id, file.fileName, file.createdBy, "/api/v1/repair-files/\(file.id)/content")
    }
    init(id: ObjectID, caption: String, detail: String, path: String) { (self.id, self.caption, self.detail, self.path) = (id, caption, detail, path) }
}
extension APIClient {
    /// Fotos am Auftrag; verlangt das Recht auf Dokumente
    public func photos(ofOrder id: ObjectID) async throws -> [RemotePhoto] {
        struct Row: Decodable { var fileId: ObjectID; var title: String; var caption: String; var createdBy: String; var scanStatus: String }
        struct List: Decodable { var value: [Row] }
        return try await get(List.self, "/api/v1/service-orders/\(id)/photos").value.filter { $0.scanStatus != "infected" }
            .map { RemotePhoto(id: $0.fileId, caption: $0.caption.isEmpty ? $0.title : $0.caption, detail: $0.createdBy, path: "/api/v1/documents/files/document/\($0.fileId)/content") }
    }
    public func image(_ photo: RemotePhoto) async throws -> Data { try await checked("GET", photo.path, headers: ["accept": "image/*"]).body }
}
