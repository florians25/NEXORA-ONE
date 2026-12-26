import Foundation
import Observation

/// Auftrag, zu dem Ware zurückgelegt ist
public struct FulfilmentRow: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var number: String; public var title: String; public var partnerName: String; public var deliveryDate: String?; public var openItems: Int
}

public struct DeliveryRow: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var number: String; public var status: String; public var partnerName: String; public var orderNumber: String?; public var salesDocumentId: ObjectID?; public var items: Int
    /// zusammengestellt, noch nicht gebucht
    public var isPicked: Bool { status == "picked" }
}

public struct Delivery: Codable, Sendable, Equatable, Identifiable {
    public struct Serial: Codable, Sendable, Equatable, Hashable { public var number: String }
    public struct Item: Codable, Sendable, Equatable, Hashable, Identifiable {
        public var id: ObjectID; public var productId: ObjectID; public var productNumber: String; public var tracking: Tracking; public var name: String; public var quantity: String; public var unit: String
        public var locationId: ObjectID; public var location: String; public var batch: String?; public var serials: [Serial]
        var planned: Decimal { Quantity.decimal(quantity) ?? 0 }
    }
    public var id: ObjectID; public var number: String; public var kind: String; public var status: String; public var version: Int; public var partnerName: String; public var siteName: String?; public var orderNumber: String?; public var salesDocumentId: ObjectID?
    public var address: String; public var note: String; public var internalNote: String; public var shipping: String; public var carrier: String; public var trackingNumber: String; public var packages: Int?
    public var deliveredOn: String?; public var receiver: String?; public var handedOverAt: Date?; public var signed: Bool
    public var items: [Item]
    public var isOpen: Bool { ["draft", "picked"].contains(status) }
}

/// Was aus einem Fach für eine Position genommen wurde
public struct Pick: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var itemId: ObjectID; public var locationId: ObjectID; public var batch: String?; public var quantity: String; public var serials: [String]
    public var id: String { [itemId, locationId, batch ?? ""].joined(separator: "|") }
    var amount: Decimal { Quantity.decimal(quantity) ?? 0 }
}

/// Stellt die Ware einer Lieferung per Scan zusammen, bestätigt sie, bucht oder übergibt sie. Alles geht ohne Verbindung, sobald die Lieferung einmal geladen war:
/// Scans bleiben auf dem Gerät, die Abschlüsse gehen später in ihrer Reihenfolge hinaus, jeder unter eigener Kennung genau einmal.
/// Lehnt der Server einen Abschluss ab, bleibt er samt Unterschrift liegen, bis jemand entscheidet.
@MainActor @Observable
public final class PickingModel {
    /// Abschluss, den der Server noch nicht hat
    public struct Step: Codable, Sendable, Equatable, Identifiable {
        public var id: String; public var action: Command.Action; public var data: [String: JSONValue]
        /// Stand, auf dem der Schritt beruht; nil bei Schritten, die auf einen eigenen früheren folgen
        var etag: String?; var capturedAt: Date
        /// Ablehnung des Servers
        public var error: String?
    }
    struct Saved: Codable {
        var delivery: Delivery?; var picks: [Pick]; var reasons: [ObjectID: String]; var steps: [Step]; var isReopened: Bool
        /// Die Positionen, zu denen die Scans gehören
        var pickedFor: [Delivery.Item]
    }
    public typealias Lookup = @MainActor (ScannedCode) async throws -> MaterialHit?

    public let id: ObjectID
    public private(set) var picks: [Pick] = []
    public private(set) var reasons: [ObjectID: String] = [:]
    public private(set) var steps: [Step] = []
    public private(set) var lines: [ScanLine] = []
    /// Fach, an dem gerade gesammelt wird; nil: das jeweils geplante
    public private(set) var place: StockLocation?
    /// Mehrere offene Positionen desselben Artikels: hier wählt die Person
    public var choice: [Delivery.Item] = []
    public private(set) var isOffline = false
    /// Die Lieferung wurde im Büro geändert, die bisherigen Scans passten nicht mehr dazu
    public private(set) var wasChanged = false
    private var base: Delivery?
    private var isReopened = false
    private var pickedFor: [Delivery.Item] = []
    @ObservationIgnored private let api: APIClient
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private let lookup: Lookup
    @ObservationIgnored private let locate: @MainActor (ScannedCode) -> StockLocation?
    @ObservationIgnored private let save: @MainActor (String) -> Void
    @ObservationIgnored private var sending: Task<Void, Never>?
    @ObservationIgnored private var queue: [String] = []
    @ObservationIgnored private var isWorking = false

    public init(id: ObjectID, api: APIClient, saved: String = "", now: @escaping @Sendable () -> Date = { Date() }, lookup: Lookup? = nil, place: @escaping @MainActor (ScannedCode) -> StockLocation? = { _ in nil }, save: @escaping @MainActor (String) -> Void = { _ in }) {
        (self.id, self.api, self.now, self.save, self.locate, self.lookup) = (id, api, now, save, place, lookup ?? { try await api.material($0) })
        if let old = Self.read(saved) { (base, picks, reasons, steps, isReopened, pickedFor) = (old.delivery, old.picks, old.reasons, old.steps, old.isReopened, old.pickedFor) }
    }
    public static func draftKey(_ id: ObjectID) -> String { "picking.\(id)" }
    private static func read(_ saved: String) -> Saved? { try? Wire.decoder().decode(Saved.self, from: Data(saved.utf8)) }
    public static func waiting(in saved: String) -> Int { read(saved)?.steps.count ?? 0 }
    static func row(in saved: String) -> DeliveryRow? {
        guard let old = read(saved), let d = old.delivery else { return nil }
        let status = status(of: d, old.steps)
        guard ["draft", "picked"].contains(status) || !old.steps.isEmpty else { return nil }
        return DeliveryRow(id: d.id, number: d.number, status: status, partnerName: d.partnerName, orderNumber: d.orderNumber, salesDocumentId: d.salesDocumentId, items: d.items.count)
    }
    private func persist() {
        guard let base, base.isOpen || !steps.isEmpty else { save(""); return }
        save(String(decoding: (try? Wire.encoder().encode(Saved(delivery: base, picks: picks, reasons: reasons, steps: steps, isReopened: isReopened, pickedFor: pickedFor))) ?? Data(), as: UTF8.self))
    }

    // ── Stand ──
    public var delivery: Delivery? { base }
    public var waiting: Int { steps.filter { $0.error == nil }.count }
    public var refused: Step? { steps.first { $0.error != nil } }
    /// Stand einschließlich der eigenen, noch nicht übertragenen Abschlüsse
    public var status: String { base.map { Self.status(of: $0, steps) } ?? "draft" }
    private static func status(of d: Delivery, _ steps: [Step]) -> String { steps.last.map { $0.action == .pick ? "picked" : "posted" } ?? d.status }
    public var isPicking: Bool { status == "draft" || (status == "picked" && isReopened) }
    public func picks(for item: Delivery.Item) -> [Pick] { picks.filter { $0.itemId == item.id } }
    public func picked(_ item: Delivery.Item) -> Decimal { picks(for: item).reduce(0) { $0 + $1.amount } }
    public func isComplete(_ item: Delivery.Item) -> Bool { picked(item) >= item.planned }
    public var complete: Int { base?.items.filter(isComplete).count ?? 0 }
    /// Positionen, denen etwas fehlt und noch kein Grund beiliegt
    public var needsReason: [Delivery.Item] { base?.items.filter { !isComplete($0) && (reasons[$0.id] ?? "").isEmpty } ?? [] }
    /// Wegfolge: nach Fach, innerhalb wie im Auftrag
    public var route: [Delivery.Item] { (base?.items ?? []).enumerated().sorted { ($0.element.location, $0.offset) < ($1.element.location, $1.offset) }.map(\.element) }

    public func load() async throws {
        await send()
        do {
            let fresh = try await api.delivery(id)
            isOffline = false
            if steps.isEmpty { adopt(fresh) } else if refused != nil { base = fresh; persist() }
        } catch ClientError.offline where base != nil { isOffline = true }
    }
    private func adopt(_ fresh: Delivery) {
        // Scans gehören zu genau einem Stand der Positionen. Hat das Büro nur Versand oder Notiz geändert, bleiben sie gültig.
        if !picks.isEmpty, pickedFor != fresh.items || !fresh.isOpen {
            (picks, reasons) = ([], [:])
            wasChanged = fresh.isOpen
        }
        if !fresh.isOpen { isReopened = false }
        base = fresh
        persist()
    }
    /// Der gesehene Stand ist geprüft, der Hinweis kann weg
    public func dismissChange() { wasChanged = false }

    // ── Scannen ──
    public func scan(_ text: String) async {
        queue.append(text)
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        while !queue.isEmpty {
            let code = queue.removeFirst()
            do { add(try await handle(code)) } catch { add(ScanLine(.rejected, title: code, detail: (error as? ServerError)?.message ?? "")) }
        }
    }
    private func add(_ line: ScanLine) { lines = Array(([line] + lines).prefix(50)) }
    public func leavePlace() { place = nil }

    private func handle(_ text: String) async throws -> ScanLine {
        guard isPicking, let base, let code = ScannedCode(text) else { return ScanLine(.unknown, title: text) }
        if let found = locate(code) {
            place = found
            return ScanLine(.place, title: found.code, detail: found.name)
        }
        var productId: ObjectID?, serial: String?, there: ObjectID?, name = text
        if case .number(let value) = code {
            let key = StockCatalog.key(value)
            // Vorgesehene Exemplare und Artikelnummern erkennt die Lieferung selbst
            if let item = base.items.first(where: { $0.serials.contains { StockCatalog.key($0.number) == key } }) { (productId, serial, there) = (item.productId, item.serials.first { StockCatalog.key($0.number) == key }?.number, item.locationId) }
            else if let item = base.items.first(where: { StockCatalog.key($0.productNumber) == key }) { productId = item.productId }
        }
        if case .product(let id) = code, base.items.contains(where: { $0.productId == id }) { productId = id }
        if productId == nil, let hit = try await lookup(code) { (productId, serial, there, name) = (hit.product.id, hit.serial, hit.locationId, hit.product.name) }
        guard let productId else { return ScanLine(.unknown, title: text) }
        let items = base.items.filter { $0.productId == productId }
        guard let first = items.first else { return ScanLine(.notListed, title: name, detail: serial ?? "") }

        if first.tracking == .serial {
            guard let serial else { return ScanLine(.ambiguous, title: first.name) }
            if picks.contains(where: { $0.serials.contains { StockCatalog.key($0) == StockCatalog.key(serial) } }) { return ScanLine(.repeated, title: first.name, detail: serial) }
            let planned = items.first { !isComplete($0) && $0.serials.contains { StockCatalog.key($0.number) == StockCatalog.key(serial) } }
            guard let item = planned ?? items.first(where: { !isComplete($0) }) else { return ScanLine(.complete, title: first.name, detail: serial) }
            take(item, 1, serial: serial, from: there)
            return ScanLine(.counted, title: item.name, detail: "\(serial) · \(progress(item))")
        }
        let open = items.filter { !isComplete($0) }
        guard !open.isEmpty else { return ScanLine(.complete, title: first.name, detail: progress(first)) }
        // Verschiedene Chargen oder Fächer: Liegt nur eine Position an diesem Platz, ist sie gemeint
        let here = place.map { p in open.filter { $0.locationId == p.id } } ?? open
        guard open.count == 1 || here.count == 1 else { choice = open; return ScanLine(.ambiguous, title: first.name) }
        return collect(here.count == 1 ? here[0] : open[0])
    }
    private func collect(_ item: Delivery.Item) -> ScanLine {
        guard !isComplete(item) else { return ScanLine(.complete, title: item.name, detail: progress(item)) }
        take(item, min(1, item.planned - picked(item)), serial: nil, from: place?.id)
        return ScanLine(.counted, title: item.name, detail: progress(item))
    }
    /// Von Hand gewählte Position nach einem mehrdeutigen Scan
    public func collect(chosen item: Delivery.Item) { add(collect(item)) }
    private func progress(_ item: Delivery.Item) -> String { "\(Quantity.display(Quantity.string(picked(item)))) / \(Quantity.display(item.quantity)) \(item.unit)" }

    private func take(_ item: Delivery.Item, _ amount: Decimal, serial: String?, from: ObjectID?) {
        let source = from ?? item.locationId
        if let i = picks.firstIndex(where: { $0.itemId == item.id && $0.locationId == source && $0.batch == item.batch }) {
            picks[i].quantity = Quantity.string(picks[i].amount + amount)
            if let serial { picks[i].serials.append(serial) }
        } else { picks.append(Pick(itemId: item.id, locationId: source, batch: item.batch, quantity: Quantity.string(amount), serials: serial.map { [$0] } ?? [])) }
        changed(item)
    }
    private func changed(_ item: Delivery.Item) {
        if isComplete(item) { reasons[item.id] = nil }
        pickedFor = base?.items ?? []
        persist()
    }

    // ── Von Hand ──
    /// Menge aus einem Fach festlegen; 0 legt zurück. Mehr als bestellt geht nicht hinaus.
    public func set(_ item: Delivery.Item, quantity: String, from source: PartSource) throws {
        guard isPicking, item.tracking != .serial else { throw InputError.transition }
        let text = quantity.trimmingCharacters(in: .whitespaces)
        guard let value = Quantity.decimal(text.replacingOccurrences(of: ",", with: ".")) == 0 ? 0 : Quantity.normalized(text).flatMap(Quantity.decimal) else { throw InputError.quantity }
        let same = { (p: Pick) in p.itemId == item.id && p.locationId == source.locationId && p.batch == source.batch }
        guard value + picks(for: item).filter({ !same($0) }).reduce(0, { $0 + $1.amount }) <= item.planned else { throw InputError.quantity }
        picks.removeAll(where: same)
        if value > 0 { picks.append(Pick(itemId: item.id, locationId: source.locationId, batch: source.batch, quantity: Quantity.string(value), serials: [])) }
        changed(item)
    }
    public func remove(_ serial: String, of item: Delivery.Item) {
        for i in picks.indices where picks[i].itemId == item.id && picks[i].serials.contains(serial) {
            picks[i].serials.removeAll { $0 == serial }
            picks[i].quantity = "\(picks[i].serials.count)"
        }
        picks.removeAll { $0.amount == 0 }
        changed(item)
    }
    public func setReason(_ item: Delivery.Item, _ reason: String) {
        reasons[item.id] = String(reason.trimmingCharacters(in: .whitespacesAndNewlines).prefix(500))
        persist()
    }
    /// Zusammengestellte Lieferung noch einmal von vorn
    public func reopen() {
        guard status == "picked", steps.isEmpty else { return }
        (isReopened, picks, reasons, lines) = (true, [], [:], [])
        persist()
    }

    // ── Abschließen ──
    /// Fehlt etwas, bleibt es am Auftrag offen; dafür braucht jede solche Position einen Grund.
    public func confirm() throws {
        guard isPicking, let base else { throw InputError.transition }
        guard !picks.isEmpty else { throw InputError.nothingPicked }
        guard needsReason.isEmpty else { throw InputError.required("reason") }
        let entries = base.items.flatMap { item -> [JSONValue] in
            let own = picks(for: item), reason: [String: JSONValue] = isComplete(item) ? [:] : ["reason": .string(reasons[item.id] ?? "")]
            if own.isEmpty { return [.object(reason.merging(["id": .string(item.id), "quantity": "0"]) { a, _ in a })] }
            return own.map { p in
                var entry: [String: JSONValue] = ["id": .string(item.id), "quantity": .string(p.quantity), "locationId": .string(p.locationId)]
                if item.tracking == .serial { entry["serials"] = .array(p.serials.map { .string($0) }) }
                if let batch = p.batch { entry["batch"] = .string(batch) }
                return .object(entry.merging(reason) { a, _ in a })
            }
        }
        enqueue(.pick, ["items": .array(entries)])
    }
    /// Bucht ohne Übergabenachweis, etwa für den Paketdienst
    public func post(shipping: String, carrier: String = "", trackingNumber: String = "", packages: String = "") throws {
        guard status == "picked", !isPicking else { throw InputError.transition }
        let text = packages.trimmingCharacters(in: .whitespaces)
        if !text.isEmpty { guard let n = Int(text), (1...9999).contains(n) else { throw InputError.quantity } }
        let ship = shipping == "carrier"
        enqueue(.postDelivery, ["shipping": .string(shipping), "carrier": .string(ship ? carrier : ""), "trackingNumber": .string(ship ? trackingNumber : ""), "packages": Int(text).map { .int($0) } ?? .null])
    }
    /// Übergabe beim Kunden; bucht die Lieferung mit. Unterschrift ist freiwillig, der Name nicht.
    public func handOver(to name: String, note: String, signature: Data?) throws {
        guard ["picked", "posted"].contains(status), !isPicking, base?.receiver == nil, !steps.contains(where: { $0.action == .handOverDelivery }) else { throw InputError.transition }
        let receiver = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !receiver.isEmpty else { throw InputError.required("name") }
        var data: [String: JSONValue] = ["name": .string(String(receiver.prefix(200))), "handedOverAt": .string(Wire.string(now())), "note": .string(String(note.prefix(2000)))]
        if let signature { data["signature"] = .string(try signature.signature()) }
        enqueue(.handOverDelivery, data)
    }
    private func enqueue(_ action: Command.Action, _ data: [String: JSONValue]) {
        steps.append(Step(id: PendingOperation.newID(), action: action, data: data, etag: steps.isEmpty ? base.map { "W/\"\($0.version)\"" } : nil, capturedAt: now()))
        persist()
        if sending == nil { sending = Task { await transmit(); sending = nil } }
    }

    public func send() async {
        await sending?.value
        guard waiting > 0, refused == nil else { return }
        let task = Task { await transmit() }
        sending = task
        await task.value
        sending = nil
    }
    private func transmit() async {
        while let step = steps.first, step.error == nil {
            do {
                let command = Command(action: step.action, target: id, ifMatch: step.etag, data: step.data)
                let result = try await api.perform(step.id, command, at: step.capturedAt)
                isOffline = false
                steps.removeFirst()
                if step.action == .pick { (picks, reasons, isReopened) = ([], [:], false) }
                // Der nächste eigene Schritt beruht auf dem Ergebnis dieses Schritts
                if !steps.isEmpty { steps[0].etag = result.etag }
                base?.status = step.action == .pick ? "picked" : "posted"
                if let version = result.etag.flatMap({ $0.firstMatch(of: /[0-9]+/) }).flatMap({ Int($0.output) }) { base?.version = version }
                persist()
            } catch let error as ServerError where (400..<500).contains(error.status) && ![401, 408, 425, 429].contains(error.status) {
                steps[0].error = error.message
                persist()
                // Wer entscheidet, soll den Stand vor sich haben, an dem der Schritt gescheitert ist
                if let fresh = try? await api.delivery(id) { base = fresh; persist() }
                return
            } catch {
                isOffline = (error as? ClientError) == .offline
                return
            }
        }
        if steps.isEmpty, let fresh = try? await api.delivery(id) { adopt(fresh) }
    }

    // ── Abgelehnte Abschlüsse ──
    /// Hat das Büro die Positionen geändert, passen die Scans nicht mehr: Dann bleibt nur verwerfen und neu zusammenstellen.
    public var canRetry: Bool { refused.map { $0.action != .pick || pickedFor == base?.items } ?? false }
    /// Sendet erneut, jetzt auf dem Stand, den die Person vor sich hat
    public func retry() async {
        guard canRetry, let base else { return }
        (steps[0].id, steps[0].etag, steps[0].error) = (PendingOperation.newID(), "W/\"\(base.version)\"", nil)
        persist()
        await send()
    }
    /// Verwirft den abgelehnten Schritt und alle, die darauf folgen. Scans bleiben und lassen sich berichtigen.
    public func discard() async {
        steps = []
        persist()
        if let fresh = try? await api.delivery(id) { adopt(fresh) }
    }
    public func cancel() async throws {
        await send()
        guard steps.isEmpty else { throw InputError.needsSync }
        guard let base else { throw InputError.notLoaded }
        try await api.cancel(base)
        (picks, reasons) = ([], [:])
        adopt(try await api.delivery(id))
    }
}

extension Workspace {
    /// Fächer, aus denen eine Position genommen werden kann: zuerst das geplante, dann freier Bestand
    public func sources(of item: Delivery.Item) -> [PartSource] {
        let planned = PartSource(productId: item.productId, locationId: item.locationId, location: item.location, serial: nil, batch: item.batch, quantity: item.quantity, reserved: true)
        return [planned] + (product(item.productId)?.balances ?? []).filter { $0.state == "available" && $0.ownerId == nil && !($0.locationId == item.locationId && $0.batch == item.batch) }.compactMap { b in
            snapshot.locations.contains { $0.id == b.locationId } ? PartSource(productId: item.productId, locationId: b.locationId, location: b.code, serial: nil, batch: b.batch, quantity: b.quantity, reserved: false) : nil
        }
    }
}

extension APIClient {
    public func delivery(_ id: ObjectID) async throws -> Delivery { try await get(Delivery.self, "/api/v1/deliveries/\(id)") }
    public func openDeliveries() async throws -> [DeliveryRow] {
        try await list(DeliveryRow.self, "Deliveries", ["$select": "ID,Number,Status,PartnerName,OrderNumber,SalesDocumentID,Items", "$filter": "Kind eq 'delivery' and (Status eq 'draft' or Status eq 'picked')", "$orderby": "CreatedAt", "$top": "100"])
    }
    /// Aufträge, deren offene Ware vollständig zurückliegt
    public func readyOrders() async throws -> [FulfilmentRow] {
        try await list(FulfilmentRow.self, "Fulfilments", ["$select": "ID,Number,Title,PartnerName,DeliveryDate,OpenItems", "$filter": "Status eq 'open' and Ready eq true and OpenDeliveries eq 0", "$orderby": "DeliveryDate", "$top": "100"])
    }
    public func startDelivery(order: ObjectID) async throws -> ObjectID {
        struct Made: Decodable { var id: ObjectID }
        return try await command(Made.self, "POST", "/api/v1/deliveries", ["salesDocumentId": .string(order)]).id
    }
    func cancel(_ delivery: Delivery) async throws { try await command("POST", "/api/v1/deliveries/\(delivery.id)/cancel", version: delivery.version) }
    public func deliveryNote(_ id: ObjectID) async throws -> Data { try await pdf("/api/v1/deliveries/\(id)/pdf") }
}
