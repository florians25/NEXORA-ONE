import Foundation

// Laden: Kunden finden, abholbereite Geräte, Verkauf. Preise, Steuer und Bestand rechnet nur der Server.

/// Kunde, der zu Name, Rufnummer, Kundennummer oder E-Mail-Adresse passt
public struct CounterCustomer: Sendable, Equatable, Hashable, Identifiable {
    public var id: ObjectID; public var number: String; public var name: String; public var phone: String; public var contact: String
    public init(id: ObjectID, number: String, name: String, phone: String = "", contact: String = "") { (self.id, self.number, self.name, self.phone, self.contact) = (id, number, name, phone, contact) }
    public var partner: Partner { Partner(id: id, number: number, name: name, phone: phone) }
}

/// Offene Vorgänge eines Kunden auf einen Blick
public struct CustomerDesk: Decodable, Sendable, Equatable {
    public struct Customer: Decodable, Sendable, Equatable { public var id: ObjectID; public var number: String; public var name: String; public var phone: String; public var email: String }
    public struct OpenTicket: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var number: String; public var title: String; public var status: String }
    public struct OpenRepair: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var number: String; public var deviceName: String; public var status: String; public var promisedOn: String? }
    public var partner: Customer; public var open: [OpenTicket]
    /// nil ohne Leserecht für die Werkstatt
    public var repairs: [OpenRepair]?
}

public struct CounterRepairs: Sendable, Equatable {
    public var ready: [Repair] = [], today: [Repair] = [], others: [Repair] = []
    public var isEmpty: Bool { ready.isEmpty && today.isEmpty && others.isEmpty }
    public init() {}
}

extension Workspace {
    /// Reparaturen für den Laden: abholbereit, heute angenommen, übrige offene. Jede steht genau einmal da.
    public func counterRepairs(search: String = "") -> CounterRepairs {
        var out = CounterRepairs()
        for r in repairBoard(search: search.trimmingCharacters(in: .whitespaces)).flatMap(\.repairs) {
            if r.status == "ready" { out.ready.append(r) }
            else if let first = r.events.map(\.createdAt).min(), day(of: first) == snapshot.today { out.today.append(r) }
            else { out.others.append(r) }
        }
        return out
    }
}

extension Workspace {
    /// Offene Vorgänge des Kunden, soweit das Gerät sie kennt; reicht, bis der Server antwortet
    public func desk(of customer: CounterCustomer) -> CustomerDesk {
        let id = resolve(customer.id), known = partner(id)
        return CustomerDesk(
            partner: .init(id: id, number: customer.number, name: customer.name, phone: customer.phone, email: known?.email ?? ""),
            open: snapshot.tickets.filter { $0.partnerId == id }.map { .init(id: $0.id, number: $0.number, title: $0.title, status: $0.status) },
            repairs: repairBoard().flatMap(\.repairs).filter { $0.partnerId == id }.map { .init(id: $0.id, number: $0.number, deviceName: $0.deviceName, status: $0.status, promisedOn: $0.promisedOn) })
    }
    /// Kunden auf dem Gerät, wenn der Server nicht antwortet
    public func customers(matching search: String) -> [CounterCustomer] {
        snapshot.partners.filter { p in !p.blocked && [p.name, p.number, p.phone].contains { $0.localizedStandardContains(search) } }.map { CounterCustomer(id: $0.id, number: $0.number, name: $0.name, phone: $0.phone) }
    }
}

extension Repair {
    /// Lässt sich jetzt übergeben: abholbereit, und nichts steht mehr aus
    public var isCollectable: Bool { transitions.contains { $0.to == "handed_over" && $0.issues.isEmpty } }
}

// ── Verkauf ──

/// Eingaben eines Verkaufs. Bar fehlt mit Absicht: Dafür bräuchte das System eine Sicherheitseinrichtung (§ 146a AO).
public struct SaleDraft: Sendable, Equatable {
    public struct Item: Sendable, Equatable, Identifiable {
        public var product: Product; public var quantity = "1"; public var serials: [String] = []
        public var id: ObjectID { product.id }
        fileprivate var amount: String? { product.tracking == .serial ? (serials.isEmpty ? nil : String(serials.count)) : Quantity.normalized(quantity) }
        fileprivate var json: JSONValue? {
            amount.map { .object(["productId": .string(product.id), "quantity": .string($0)].merging(product.tracking == .serial ? ["serials": .array(serials.map(JSONValue.string))] : [:]) { a, _ in a }) }
        }
    }
    public enum Buyer: Sendable, Hashable { case none, known, new }
    public enum Payment: String, Sendable, Hashable, CaseIterable { case card, transfer }
    /// Was vor dem Verkaufen noch fehlt, das Erste zuerst
    public enum Gap: String, Sendable, CaseIterable { case items, serials, quantity, customer, contact, transfer }

    public var items: [Item] = []
    public var buyer = Buyer.none
    public var partner: Partner?
    public var walkIn = WalkIn()
    public var payment = Payment.card
    public init(partner: Partner? = nil) { (self.partner, buyer) = (partner, partner == nil ? .none : .known) }

    /// Derselbe Artikel zählt hoch, statt doppelt dazustehen; jedes Exemplar gibt es nur einmal.
    public mutating func add(_ product: Product, serial: String? = nil) throws {
        let serial = serial?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "", key = StockCatalog.key(serial)
        guard let i = items.firstIndex(where: { $0.id == product.id }) else {
            items.append(Item(product: product, serials: product.tracking == .serial && !serial.isEmpty ? [serial] : []))
            return
        }
        if product.tracking == .serial {
            guard !serial.isEmpty else { return }
            guard !items[i].serials.contains(where: { StockCatalog.key($0) == key }) else { throw InputError.serialRepeated }
            items[i].serials.append(serial)
        } else if let known = Quantity.normalized(items[i].quantity).flatMap(Quantity.decimal) { items[i].quantity = "\(known + 1)" }
    }

    /// Ein Stück mehr oder weniger, nie unter eins
    public mutating func step(_ id: ObjectID, by change: Int) {
        guard let i = items.firstIndex(where: { $0.id == id }) else { return }
        let next = (Quantity.normalized(items[i].quantity).flatMap(Quantity.decimal) ?? 0) + Decimal(change)
        items[i].quantity = "\(max(1, next))"
    }

    public var gap: Gap? {
        if items.isEmpty { return .items }
        if items.contains(where: { $0.product.tracking == .serial && $0.serials.isEmpty }) { return .serials }
        if items.contains(where: { $0.amount == nil }) { return .quantity }
        switch buyer {
        case .none: return payment == .transfer ? .transfer : nil
        case .known: return partner == nil ? .customer : nil
        case .new: return walkIn.missing.isEmpty ? nil : .contact
        }
    }

    /// Für die Vorschau genügen Artikel, Mengen und ein bekannter Kunde mit seinen Preisen; nil, solange nichts zu rechnen ist.
    public var previewBody: JSONValue? {
        let list = items.compactMap(\.json)
        guard !list.isEmpty, list.count == items.count else { return nil }
        var body: [String: JSONValue] = ["items": .array(list), "payment": .string(payment.rawValue)]
        if buyer == .known, let partner { body["partnerId"] = .string(partner.id) }
        return .object(body)
    }
    func body(operation: String) throws -> JSONValue {
        guard gap == nil, case .object(var body)? = previewBody else { throw InputError.required(gap?.rawValue ?? "items") }
        body["operationId"] = .string(operation)
        if buyer == .new { body["customer"] = walkIn.json }
        return .object(body)
    }
}

/// Vom Server gerechnet; die App zeigt nur an.
public struct SalePreview: Decodable, Sendable, Equatable {
    public struct Totals: Decodable, Sendable, Equatable, Hashable { public var net: String; public var tax: String; public var gross: String }
    public struct Item: Decodable, Sendable, Equatable { public var productId: ObjectID?; public var name: String; public var quantity: String; public var unit: String; public var unitPrice: String; public var netAmount: String; public var taxRate: String }
    public var totals: Totals; public var items: [Item]
    /// Über 250 Euro oder bei Überweisung verlangt die Rechnung einen Kunden
    public var needsCustomer: Bool
}

public struct SaleResult: Decodable, Sendable, Equatable, Hashable {
    public struct Reason: Decodable, Sendable, Equatable, Hashable { public var code: String; public var message: String; public var details: [String] }
    public var invoiceId: ObjectID; public var number: String?; public var status: String; public var partnerName: String; public var totals: SalePreview.Totals
    /// Warum die Rechnung ein Entwurf blieb
    public var reason: Reason?
    public var isIssued: Bool { status == "issued" }
}

public struct CounterTicket: Decodable, Sendable, Equatable { public var ticketId: ObjectID; public var number: String; public var partnerId: ObjectID }

extension APIClient {
    /// Ein Kunde steht einmal da, auch wenn mehrere Ansprechpartner passen.
    public func counterCustomers(_ text: String) async throws -> [CounterCustomer] {
        struct Hit: Decodable { struct Contact: Decodable { var name: String; var phone: String; var mobile: String }; var partnerId: ObjectID; var number: String; var name: String; var phone: String; var contact: Contact? }
        struct List: Decodable { var value: [Hit] }
        var out: [CounterCustomer] = []
        for hit in try await get(List.self, "/api/v1/desk/callers", query: ["q": text]).value where !out.contains(where: { $0.id == hit.partnerId }) {
            let phone = [hit.phone, hit.contact?.phone ?? "", hit.contact?.mobile ?? ""].first { !$0.isEmpty } ?? "", contact = hit.contact?.name ?? ""
            out.append(CounterCustomer(id: hit.partnerId, number: hit.number, name: hit.name, phone: phone, contact: contact == hit.name ? "" : contact))
        }
        return out
    }
    public func customerDesk(_ id: ObjectID) async throws -> CustomerDesk { try await get(CustomerDesk.self, "/api/v1/desk/partners/\(id)") }
    /// Etikett 62 × 29 mm für den Etikettendrucker
    public func repairLabel(_ id: ObjectID) async throws -> Data { try await pdf("/api/v1/labels/repairs", query: ["ids": id, "format": "62x29"]) }
    /// Entwürfe tragen den Vermerk „keine Rechnung“.
    public func invoicePaper(_ id: ObjectID) async throws -> Data { try await pdf("/api/v1/invoices/\(id)/pdf") }
    public func previewSale(_ body: JSONValue) async throws -> SalePreview { try await command(SalePreview.self, "POST", "/api/v1/mobile/counter-sales/preview", body) }
    /// Neuer Kunde und sein Anliegen in einem Schritt; dieselbe Kennung wirkt nur einmal.
    public func counterTicket(_ operation: String, customer: WalkIn, type: String, title: String, description: String) async throws -> CounterTicket {
        try await command(CounterTicket.self, "POST", "/api/v1/mobile/counter-tickets", ["operationId": .string(operation), "customer": customer.json, "type": .string(type), "title": .string(title), "description": .string(description)])
    }
}

extension AppModel {
    /// Alles zu einem Code: Was das Gerät kennt, steht sofort da; der Server ergänzt den Rest. nil, wenn nichts da ist und die Anfrage scheiterte.
    public func hits(_ code: ScannedCode) async -> [ScanHit]? {
        guard let workspace else { return nil }
        var found = workspace.hits(code)
        let done = await attempt { found += try await api.resolve(code, permissions: workspace.snapshot.permissions).filter { hit in !found.contains { $0.id == hit.id } } }
        if !found.isEmpty, !done { notice = nil }
        return found.isEmpty && !done ? nil : found
    }

    private static let saleKey = "counter.sale"
    /// Ein Verkauf ging hinaus, die Antwort fehlt. Er kann schon gebucht sein, deshalb darf er nur unverändert wiederholt werden.
    public var hasUnansweredSale: Bool { !draft(Self.saleKey).isEmpty }

    /// Bucht genau einmal. Der Auftrag liegt vor dem Senden auf dem Gerät und übersteht einen Neustart.
    public func sell(_ sale: SaleDraft) async -> SaleResult? {
        do {
            guard !hasUnansweredSale else { throw InputError.required("answer") }
            let body = try sale.body(operation: UUID().uuidString.lowercased())
            setDraft(Self.saleKey, String(decoding: try Wire.encoder().encode(body), as: UTF8.self))
            await flushDrafts()
        } catch { notice = Notice(error); return nil }
        return await repeatSale()
    }

    public func repeatSale() async -> SaleResult? {
        do {
            let body = try Wire.decoder().decode(JSONValue.self, from: Data(draft(Self.saleKey).utf8))
            let result = try await api.command(SaleResult.self, "POST", "/api/v1/mobile/counter-sales", body)
            await forgetSale()
            notice = nil
            return result
        } catch let error as ServerError where (400..<500).contains(error.status) {
            // Eine klare Ablehnung hinterlässt nichts; der nächste Versuch ist ein neuer Verkauf
            await forgetSale()
            notice = Notice(error)
        } catch { notice = Notice(error) }
        return nil
    }
    private func forgetSale() async { setDraft(Self.saleKey, ""); await flushDrafts() }
}
