import Foundation
import Observation

public struct StockProduct: Codable, Sendable, Equatable, Identifiable {
    public struct Balance: Codable, Sendable, Equatable, Hashable, Identifiable {
        public var id: Self { self }
        public var locationId: ObjectID; public var code: String; public var name: String; public var state: String; public var ownerId: ObjectID?; public var ownerName: String?; public var batch: String?; public var quantity: String
    }
    public struct Reservation: Codable, Sendable, Equatable, Identifiable {
        public var id: ObjectID; public var quantity: String; public var code: String; public var partner: String; public var salesNumber: String?; public var serviceNumber: String?; public var repairNumber: String?
        public var document: String { salesNumber ?? serviceNumber ?? repairNumber ?? "" }
    }
    public var id: ObjectID; public var number: String; public var name: String; public var unit: String; public var tracking: Tracking; public var manufacturer: String; public var manufacturerNumber: String; public var gtin: String?
    public var available: String; public var reserved: String; public var onOrder: String; public var minimumStock: String?; public var shortage: Bool
    public var balances: [Balance]; public var reservations: [Reservation]
}

/// Bestand zum Nachschlagen ohne Verbindung (`GET /api/v1/mobile/stock`), ohne Preise
public struct StockCatalog: Codable, Sendable, Equatable {
    /// Exemplar am Lager
    public struct Serial: Codable, Sendable, Equatable { public var id: ObjectID; public var number: String; public var productId: ObjectID; public var locationId: ObjectID?; public var state: String?; public var ownerId: ObjectID? }
    /// Mehr Artikel, als auf das Gerät passen; der Rest ist nur mit Verbindung zu finden
    public var truncated: Bool
    public var products: [StockProduct]
    public var serials: [Serial]
    public func product(_ id: ObjectID) -> StockProduct? { products.first { $0.id == id } }
    /// Vergleichsform von Nummern: wie auf dem Server ohne Leerraum und Groß-/Kleinschreibung
    static func key(_ number: String) -> String { number.filter { !$0.isWhitespace }.uppercased() }
}

public struct StockSerial: Decodable, Sendable, Equatable, Identifiable {
    public struct Move: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var kind: String; public var from: String?; public var to: String?; public var documentNumber: String?; public var createdAt: Date }
    public var id: ObjectID; public var number: String; public var productId: ObjectID; public var productNumber: String; public var productName: String; public var status: String; public var state: String?
    public var locationId: ObjectID?; public var locationCode: String?; public var locationName: String?; public var partnerName: String?; public var warrantyUntil: String?; public var ciId: ObjectID?; public var ciNumber: String?
    public var movements: [Move]
}

public struct StockCountRow: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var number: String; public var locationCode: String; public var locationName: String; public var countDay: String; public var status: String; public var items: Int; public var counted: Int
}

public struct StockCount: Codable, Sendable, Equatable, Identifiable {
    public struct Item: Codable, Sendable, Equatable, Hashable, Identifiable {
        public var id: ObjectID; public var productId: ObjectID; public var productNumber: String; public var productName: String; public var unit: String; public var tracking: Tracking; public var state: String
        public var ownerName: String?; public var batch: String?; public var serial: String?
        /// Fehlt bei verdeckter Zählung, solange nicht gezählt ist
        public var expected: String?; public var counted: String?; public var reason: String
        public var differs: Bool { counted != nil && expected != nil && Quantity.decimal(counted!) != Quantity.decimal(expected!) }
    }
    public var id: ObjectID; public var number: String; public var locationId: ObjectID; public var code: String; public var locationName: String; public var countDay: String; public var blind: Bool; public var status: String; public var version: Int
    public var items: [Item]
    public var isOpen: Bool { status == "open" }
    public var counted: Int { items.filter { $0.counted != nil }.count }
    /// Jede Abweichung braucht vor dem Buchen einen Grund.
    public var needsReason: Int { items.filter { $0.differs && $0.reason.isEmpty }.count }
}

/// Lagerinventur: Jeder Scan eines Artikels zählt ein Stück, jede Seriennummer einmal. Ohne Verbindung bleiben die Zählungen auf dem Gerät
/// und gehen später in derselben Reihenfolge an den Server, jede unter ihrer eigenen Kennung genau einmal. Gebucht wird erst am Ende, mit Verbindung.
@MainActor @Observable
public final class StockCountModel {
    /// Eine noch nicht übertragene Zählung
    struct Entry: Codable, Sendable, Equatable {
        enum Change: Codable, Sendable, Equatable { case scan, set(quantity: String?, seen: String?, reason: String) }
        var id = PendingOperation.newID(); var itemId: ObjectID?; var productId: ObjectID; var name: String; var serial: String?; var change: Change; var capturedAt: Date
        /// Posten, der nicht auf der Liste stand
        var extra: StockCount.Item?
    }
    private struct Saved: Codable { var count: StockCount?; var entries: [Entry] }
    public typealias Lookup = @MainActor (ScannedCode) async throws -> MaterialHit?

    public let id: ObjectID
    /// Stand des Servers mit eingerechneten eigenen Zählungen
    public var count: StockCount? { base.map { entries.reduce($0, Self.applying) } }
    public private(set) var lines: [ScanLine] = []
    /// Mehrere Posten desselben Artikels, etwa Chargen: hier wählt die Person
    public var choice: [StockCount.Item] = []
    public private(set) var isOffline = false
    public var waiting: Int { entries.count }
    private var base: StockCount?
    private var entries: [Entry] = []
    @ObservationIgnored private let api: APIClient
    @ObservationIgnored private let lookup: Lookup
    @ObservationIgnored private let save: @MainActor (String) -> Void
    @ObservationIgnored private var sending: Task<Void, Never>?
    @ObservationIgnored private var queue: [String] = []
    @ObservationIgnored private var isWorking = false

    /// `lookup` findet Artikel, die nicht auf der Liste stehen; `saved` ist der zuletzt an `save` übergebene Text.
    public init(id: ObjectID, api: APIClient, saved: String = "", lookup: Lookup? = nil, save: @escaping @MainActor (String) -> Void = { _ in }) {
        (self.id, self.api, self.save, self.lookup) = (id, api, save, lookup ?? { try await api.material($0) })
        if let old = Self.read(saved) { (base, entries) = (old.count, old.entries) }
    }
    public static func draftKey(_ id: ObjectID) -> String { "stockcount.\(id)" }
    private static func read(_ saved: String) -> Saved? { try? Wire.decoder().decode(Saved.self, from: Data(saved.utf8)) }
    public static func waiting(in saved: String) -> Int { read(saved)?.entries.count ?? 0 }
    /// Zählliste, die auf dem Gerät liegt
    static func row(in saved: String) -> StockCountRow? {
        guard let old = read(saved), let c = old.count.map({ old.entries.reduce($0, applying) }) else { return nil }
        return StockCountRow(id: c.id, number: c.number, locationCode: c.code, locationName: c.locationName, countDay: c.countDay, status: c.status, items: c.items.count, counted: c.counted)
    }
    private func persist() {
        guard !entries.isEmpty || base?.isOpen == true else { save(""); return }
        save(String(decoding: (try? Wire.encoder().encode(Saved(count: base, entries: entries))) ?? Data(), as: UTF8.self))
    }
    private static func applying(_ count: StockCount, _ e: Entry) -> StockCount {
        var count = count
        let i = count.items.firstIndex { $0.id == e.itemId } ?? count.items.firstIndex { e.itemId == nil && $0.productId == e.productId && $0.serial == e.serial && $0.batch == nil && $0.state == "available" }
        guard let i else {
            if let extra = e.extra { count.items.append(extra) }
            return count
        }
        switch e.change {
        case .scan: count.items[i].counted = count.items[i].serial != nil ? "1" : Quantity.string((Quantity.decimal(count.items[i].counted ?? "0") ?? 0) + 1)
        case .set(let quantity, _, let reason): (count.items[i].counted, count.items[i].reason) = (quantity, reason)
        }
        return count
    }

    /// Ohne Verbindung genügt die Liste, die schon einmal geöffnet war.
    public func load() async throws {
        await send()
        do {
            base = try await api.stockCount(id)
            isOffline = false
            persist()
        } catch ClientError.offline where base != nil { isOffline = true }
    }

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

    private func handle(_ text: String) async throws -> ScanLine {
        guard let code = ScannedCode(text), let count else { return ScanLine(.unknown, title: text) }
        var productId: ObjectID?, number: String?, known: StockProduct?
        if case .number(let value) = code {
            let key = StockCatalog.key(value), serials = count.items.filter { $0.serial.map(StockCatalog.key) == key }
            if serials.count == 1 { (productId, number) = (serials[0].productId, serials[0].serial) }
            else if let item = count.items.first(where: { StockCatalog.key($0.productNumber) == key }) { productId = item.productId }
        }
        if case .product(let id) = code, count.items.contains(where: { $0.productId == id }) { productId = id }
        if productId == nil, let hit = try await lookup(code) { (productId, number, known) = (hit.product.id, hit.serial, hit.product) }
        guard let productId else { return ScanLine(.unknown, title: text) }

        if let number {
            guard let item = count.items.first(where: { $0.productId == productId && $0.serial.map(StockCatalog.key) == StockCatalog.key(number) }) else { return extra(known, serial: number, text) }
            if Quantity.decimal(item.counted ?? "") == 1 { return ScanLine(.repeated, title: item.productName, detail: number) }
            record(item, .scan)
            return ScanLine(.counted, title: item.productName, detail: number)
        }
        let items = count.items.filter { $0.productId == productId && $0.tracking != .serial }
        if items.count > 1 { choice = items; return ScanLine(.ambiguous, title: items[0].productName) }
        if let item = items.first { return counted(item) }
        // Ohne Seriennummer lässt sich so ein Artikel nicht zählen
        if let item = count.items.first(where: { $0.productId == productId }) { return ScanLine(.ambiguous, title: item.productName) }
        return extra(known, serial: nil, text)
    }
    /// Liegt hier, stand aber nicht auf der Liste
    private func extra(_ product: StockProduct?, serial: String?, _ text: String) -> ScanLine {
        guard let p = product, p.tracking != .batch else { return ScanLine(.unknown, title: product?.name ?? text) }
        if p.tracking == .serial, serial == nil { return ScanLine(.ambiguous, title: p.name) }
        var entry = Entry(itemId: nil, productId: p.id, name: p.name, serial: serial, change: .scan, capturedAt: Date())
        entry.extra = StockCount.Item(id: Reference.id(entry.id), productId: p.id, productNumber: p.number, productName: p.name, unit: p.unit, tracking: p.tracking, state: "available", ownerName: nil, batch: nil, serial: serial, expected: "0", counted: "1", reason: "")
        enqueue(entry)
        return ScanLine(.extra, title: p.name, detail: serial ?? "1 \(p.unit)")
    }
    private func counted(_ item: StockCount.Item) -> ScanLine {
        record(item, .scan)
        let sum = count?.items.first { $0.id == item.id }?.counted ?? "1"
        return ScanLine(.counted, title: item.productName, detail: "\(Quantity.display(sum)) \(item.unit)")
    }
    /// Von Hand gewählter Posten nach einem mehrdeutigen Scan
    public func add(_ item: StockCount.Item) { add(counted(item)) }
    /// nil nimmt das Ergebnis zurück. `item` ist der Stand, den die Person vor sich hatte.
    public func set(_ item: StockCount.Item, _ quantity: String?, reason: String) throws {
        guard !Reference.isPending(item.id) else { throw InputError.needsSync }
        var value: String?
        if let quantity {
            guard let text = Quantity.decimal(quantity.replacingOccurrences(of: ",", with: ".")) == 0 ? "0" : Quantity.normalized(quantity) else { throw InputError.quantity }
            value = text
        }
        record(item, .set(quantity: value, seen: item.counted, reason: reason))
    }
    private func record(_ item: StockCount.Item, _ change: Entry.Change) {
        let isNew = Reference.isPending(item.id)
        enqueue(Entry(itemId: isNew ? nil : item.id, productId: item.productId, name: item.productName, serial: item.serial, change: change, capturedAt: Date()))
    }
    private func enqueue(_ entry: Entry) {
        entries.append(entry)
        persist()
        // Der nächste Scan wartet nicht auf die Übertragung
        if sending == nil { sending = Task { await transmit(); sending = nil } }
    }

    /// Überträgt alles Ausstehende und wartet darauf.
    public func send() async {
        await sending?.value
        guard !entries.isEmpty else { return }
        let task = Task { await transmit() }
        sending = task
        await task.value
        sending = nil
    }
    /// Der Reihe nach. Ein Verbindungsfehler hält an, eine Ablehnung betrifft nur die eine Zählung.
    private func transmit() async {
        var isHalted = false
        repeat {
            var isStale = false
            while let entry = entries.first {
                do {
                    let result = try await api.perform(entry.id, entry.command(for: id), at: entry.capturedAt)
                    isOffline = false
                    if let old = base {
                        // Bei blinder Zählung nennt der Server die Sollmenge erst nach dem Zählen
                        isStale = isStale || entry.itemId == nil || old.items.first { $0.id == entry.itemId }?.expected == nil
                        var new = Self.applying(old, entry)
                        // Der ergänzte Posten hat jetzt seine endgültige Kennung
                        if let real = result.id, let i = new.items.firstIndex(where: { $0.id == Reference.id(entry.id) }) { new.items[i].id = real }
                        base = new
                    }
                    entries.removeFirst()
                } catch let error as ServerError where (400..<500).contains(error.status) && ![408, 425, 429].contains(error.status) {
                    entries.removeFirst()
                    isStale = true // jemand anders war schneller oder die Liste ist abgeschlossen: der neue Stand ist gleich zu sehen
                    add(ScanLine(.rejected, title: entry.name, detail: error.message))
                } catch {
                    isOffline = (error as? ClientError) == .offline
                    isHalted = true
                    break
                }
                persist()
            }
            if isStale, let fresh = try? await api.stockCount(id) { base = fresh; persist() }
            // Während des Nachladens kann weitergezählt worden sein
        } while !entries.isEmpty && !isHalted
    }

    /// Hat sich der Bestand seit dem Zählen bewegt, meldet der Server das und verlangt eine neue Zählung der betroffenen Posten.
    public func post() async throws {
        await send()
        guard entries.isEmpty else { throw InputError.needsSync }
        // Buchen gilt genau für den Stand, den der Server hat und die Person sieht
        let seen = count, fresh = try await api.stockCount(id)
        base = fresh
        let amounts = { (c: StockCount?) in Set((c?.items ?? []).map { "\($0.id)|\($0.counted.flatMap(Quantity.decimal).map(Quantity.string) ?? "-")" }) }
        guard amounts(seen) == amounts(fresh) else { throw InputError.countChanged }
        do { try await api.post(fresh) } catch {
            if error is ServerError { base = try? await api.stockCount(id) }
            throw error
        }
        base = try await api.stockCount(id)
        persist()
    }
    public func cancel() async throws {
        let fresh = try await api.stockCount(id)
        try await api.cancel(fresh)
        entries = []
        base = try await api.stockCount(id)
        persist()
    }
}
extension StockCountModel.Entry {
    func command(for count: ObjectID) -> Command {
        switch change {
        case .scan:
            var data: [String: JSONValue] = ["productId": .string(productId)]
            if let itemId { data["itemId"] = .string(itemId) }
            if let serial { data["serial"] = .string(serial) }
            return Command(action: .countScan, target: count, ifMatch: nil, data: data)
        case .set(let quantity, let seen, let reason):
            let text = { (s: String?) in s.map { JSONValue.string($0) } ?? .null }
            return Command(action: .countSet, target: count, ifMatch: nil, data: ["itemId": .string(itemId ?? ""), "quantity": text(quantity), "seen": text(seen), "reason": .string(reason)])
        }
    }
}

/// Artikel zu einem Code, bei einem Exemplar mit seiner Seriennummer
public struct MaterialHit: Sendable, Equatable {
    public var product: StockProduct; public var serial: String?
    /// Wo das Exemplar laut Bestand liegt; nil, wenn es nicht am Lager ist
    public var locationId: ObjectID?
}

extension APIClient {
    public func material(_ code: ScannedCode) async throws -> MaterialHit? {
        switch code {
        case .repair, .asset: return nil
        case .product(let id): return MaterialHit(product: try await stockProduct(id), serial: nil)
        case .serial(let id):
            let serial = try await serial(id)
            return MaterialHit(product: try await stockProduct(serial.productId), serial: serial.number, locationId: serial.locationId)
        case .number(let text):
            guard let hit = try await find(code: text).first(where: { $0.type == .serial || $0.type == .product }) else { return nil }
            return try await material(hit.type == .serial ? .serial(hit.id) : .product(hit.id))
        }
    }
    public func stockProduct(_ id: ObjectID) async throws -> StockProduct { try await get(StockProduct.self, "/api/v1/stock/products/\(id)") }
    public func serial(_ id: ObjectID) async throws -> StockSerial { try await get(StockSerial.self, "/api/v1/stock/serials/\(id)") }
    /// Ein einzelner Vorgang genau einmal, außerhalb der allgemeinen Warteschlange
    func perform(_ id: String, _ command: Command, at: Date) async throws -> OperationResult {
        let call = PendingOperation(id: id, capturedAt: at, request: .command(command)).call
        return try await self.command(OperationResult.self, "POST", call.path, .object(call.json ?? [:]))
    }

    public func stockCounts() async throws -> [StockCountRow] { try await list(StockCountRow.self, "StockCounts", ["$select": "ID,Number,LocationCode,LocationName,CountDay,Status,Items,Counted", "$orderby": "CreatedAt desc", "$top": "50"]) }
    public func stockCount(_ id: ObjectID) async throws -> StockCount { try await get(StockCount.self, "/api/v1/stock/counts/\(id)") }
    public func startStockCount(location: ObjectID, blind: Bool) async throws -> ObjectID {
        struct Made: Decodable { var id: ObjectID }
        return try await command(Made.self, "POST", "/api/v1/stock/counts", ["locationId": .string(location), "blind": .bool(blind)]).id
    }
    func post(_ count: StockCount) async throws { try await command("POST", "/api/v1/stock/counts/\(count.id)/post", version: count.version) }
    func cancel(_ count: StockCount) async throws { try await command("POST", "/api/v1/stock/counts/\(count.id)/cancel", version: count.version) }
}
