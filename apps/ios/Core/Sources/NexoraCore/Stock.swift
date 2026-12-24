import Foundation
import Observation

public struct StockProduct: Decodable, Sendable, Equatable, Identifiable {
    public struct Balance: Decodable, Sendable, Equatable, Hashable, Identifiable {
        public var id: Self { self }
        public var locationId: ObjectID; public var code: String; public var name: String; public var state: String; public var ownerId: ObjectID?; public var ownerName: String?; public var batch: String?; public var quantity: String
    }
    public struct Reservation: Decodable, Sendable, Equatable, Identifiable {
        public var id: ObjectID; public var quantity: String; public var code: String; public var partner: String; public var salesNumber: String?; public var serviceNumber: String?; public var repairNumber: String?
        public var document: String { salesNumber ?? serviceNumber ?? repairNumber ?? "" }
    }
    public var id: ObjectID; public var number: String; public var name: String; public var unit: String; public var tracking: Tracking; public var manufacturer: String; public var manufacturerNumber: String; public var gtin: String?
    public var available: String; public var reserved: String; public var onOrder: String; public var minimumStock: String?; public var shortage: Bool
    public var balances: [Balance]; public var reservations: [Reservation]
}

public struct StockSerial: Decodable, Sendable, Equatable, Identifiable {
    public struct Move: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var kind: String; public var from: String?; public var to: String?; public var documentNumber: String?; public var createdAt: Date }
    public var id: ObjectID; public var number: String; public var productId: ObjectID; public var productNumber: String; public var productName: String; public var status: String; public var state: String?
    public var locationId: ObjectID?; public var locationCode: String?; public var locationName: String?; public var partnerName: String?; public var warrantyUntil: String?; public var ciId: ObjectID?; public var ciNumber: String?
    public var movements: [Move]
}

public struct StockCountRow: Decodable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var number: String; public var locationCode: String; public var locationName: String; public var countDay: String; public var status: String; public var items: Int; public var counted: Int
}

public struct StockCount: Decodable, Sendable, Equatable, Identifiable {
    public struct Item: Decodable, Sendable, Equatable, Hashable, Identifiable {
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

/// Lagerinventur: Jeder Scan eines Artikels zählt ein Stück, jede Seriennummer einmal. Gebucht wird erst am Ende.
@MainActor @Observable
public final class StockCountModel {
    public let id: ObjectID
    public private(set) var count: StockCount?
    public private(set) var lines: [ScanLine] = []
    /// Mehrere Posten desselben Artikels, etwa Chargen: hier wählt die Person
    public var choice: [StockCount.Item] = []
    @ObservationIgnored private let api: APIClient
    @ObservationIgnored private var queue: [String] = []
    @ObservationIgnored private var isWorking = false

    public init(id: ObjectID, api: APIClient) { (self.id, self.api) = (id, api) }
    public func load() async throws { count = try await api.stockCount(id) }

    public func scan(_ text: String) async {
        queue.append(text)
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        while !queue.isEmpty {
            let code = queue.removeFirst()
            do { add(try await handle(code)) } catch {
                // Nichts wird vorgemerkt: Die Person sieht, dass dieser Scan nicht zählt, und wiederholt ihn
                add(ScanLine(.rejected, title: code, detail: (error as? ServerError)?.message ?? ""))
            }
        }
    }
    private func add(_ line: ScanLine) { lines = Array(([line] + lines).prefix(50)) }

    private func handle(_ text: String) async throws -> ScanLine {
        guard let code = ScannedCode(text), let count else { return ScanLine(.unknown, title: text) }
        var productId: ObjectID?, number: String?
        switch code {
        case .product(let id): productId = id
        case .serial(let id):
            let serial = try await api.serial(id)
            (productId, number) = (serial.productId, serial.number)
        case .number(let value):
            let same = { (s: String) in s.filter { !$0.isWhitespace }.caseInsensitiveCompare(value.filter { !$0.isWhitespace }) == .orderedSame }
            if let item = count.items.first(where: { $0.serial.map(same) ?? false }) { (productId, number) = (item.productId, item.serial) }
            else if let item = count.items.first(where: { same($0.productNumber) }) { productId = item.productId }
            else if let hit = try await api.material(code) { (productId, number) = (hit.product.id, hit.serial) }
        case .repair, .asset: break
        }
        guard let productId else { return ScanLine(.unknown, title: text) }

        if let number {
            guard let item = count.items.first(where: { $0.serial == number }) else { return try await extra(productId, serial: number) }
            if item.counted == "1" || Quantity.decimal(item.counted ?? "") == 1 { return ScanLine(.repeated, title: item.productName, detail: number) }
            try await set(item, "1", reason: item.reason)
            return ScanLine(.counted, title: item.productName, detail: number)
        }
        let items = count.items.filter { $0.productId == productId && $0.tracking != .serial }
        if items.count > 1 { choice = items; return ScanLine(.ambiguous, title: items[0].productName) }
        if let item = items.first {
            let sum = try await increase(item)
            return ScanLine(.counted, title: item.productName, detail: "\(Quantity.display(sum)) \(item.unit)")
        }
        return try await extra(productId, serial: nil)
    }

    /// Liegt hier, stand aber nicht auf der Liste
    private func extra(_ product: ObjectID, serial: String?) async throws -> ScanLine {
        let known = try await api.stockProduct(product)
        // Ohne Seriennummer oder Charge lässt sich so ein Artikel nicht eindeutig zählen
        if known.tracking == .serial, serial == nil { return ScanLine(.ambiguous, title: known.name) }
        if known.tracking == .batch { return ScanLine(.unknown, title: known.name) }
        try await save { ["found": ["productId": .string(product), "quantity": "1", "serial": .string(serial ?? "")]] }
        return ScanLine(.extra, title: known.name, detail: serial ?? "1 \(known.unit)")
    }
    public func increase(_ item: StockCount.Item) async throws -> String {
        var sum = ""
        try await save { [self] in
            let now = count?.items.first { $0.id == item.id } ?? item
            sum = "\((Quantity.decimal(now.counted ?? "0") ?? 0) + 1)"
            return ["counted": [["id": .string(item.id), "quantity": .string(sum), "reason": .string(now.reason)]]]
        }
        return sum
    }
    /// Von Hand gewählter Posten nach einem mehrdeutigen Scan
    public func add(_ item: StockCount.Item) async {
        do { add(ScanLine(.counted, title: item.productName, detail: "\(Quantity.display(try await increase(item))) \(item.unit)")) } catch { add(ScanLine(.rejected, title: item.productName, detail: (error as? ServerError)?.message ?? "")) }
    }
    /// nil nimmt das Ergebnis zurück
    public func set(_ item: StockCount.Item, _ quantity: String?, reason: String) async throws {
        var value = JSONValue.null
        if let quantity {
            guard let text = Quantity.decimal(quantity.replacingOccurrences(of: ",", with: ".")) == 0 ? "0" : Quantity.normalized(quantity) else { throw InputError.quantity }
            value = .string(text)
        }
        try await save { ["counted": [["id": .string(item.id), "quantity": value, "reason": .string(reason)]]] }
    }
    /// Zählt jemand gleichzeitig, wird einmal auf dem neuen Stand wiederholt.
    private func save(_ body: () -> JSONValue) async throws {
        guard let count else { throw InputError.notLoaded }
        do { try await api.save(count: id, version: count.version, body()) } catch let error as ServerError where error.status == 412 {
            let fresh = try await api.stockCount(id)
            self.count = fresh
            try await api.save(count: id, version: fresh.version, body())
        }
        self.count = try await api.stockCount(id)
    }
    /// Hat sich der Bestand seit dem Zählen bewegt, meldet der Server das und verlangt eine neue Zählung der betroffenen Posten.
    public func post() async throws {
        guard let count else { return }
        do { try await api.post(count) } catch {
            if error is ServerError { self.count = try? await api.stockCount(id) }
            throw error
        }
        self.count = try await api.stockCount(id)
    }
}

/// Artikel zu einem Code, bei einem Exemplar mit seiner Seriennummer
public struct MaterialHit: Sendable, Equatable { public var product: StockProduct; public var serial: String? }

extension APIClient {
    public func material(_ code: ScannedCode) async throws -> MaterialHit? {
        switch code {
        case .repair, .asset: return nil
        case .product(let id): return MaterialHit(product: try await stockProduct(id), serial: nil)
        case .serial(let id):
            let serial = try await serial(id)
            return MaterialHit(product: try await stockProduct(serial.productId), serial: serial.number)
        case .number(let text):
            guard let hit = try await find(code: text).first(where: { $0.type == .serial || $0.type == .product }) else { return nil }
            return try await material(hit.type == .serial ? .serial(hit.id) : .product(hit.id))
        }
    }
    public func stockProduct(_ id: ObjectID) async throws -> StockProduct { try await get(StockProduct.self, "/api/v1/stock/products/\(id)") }
    public func serial(_ id: ObjectID) async throws -> StockSerial { try await get(StockSerial.self, "/api/v1/stock/serials/\(id)") }
    /// `operation` bleibt bei Wiederholungen gleich, damit nichts doppelt umgelagert wird.
    public func transfer(product: ObjectID, operation: UUID, from: StockProduct.Balance, to: ObjectID, quantity: String, serials: [String], reason: String) async throws {
        guard let quantity = Quantity.normalized(quantity) else { throw InputError.quantity }
        var body: [String: JSONValue] = [
            "operationId": .string(operation.uuidString.lowercased()), "kind": "transfer", "productId": .string(product), "quantity": .string(quantity), "fromLocationId": .string(from.locationId), "toLocationId": .string(to),
            "fromState": .string(from.state), "toState": .string(from.state), "ownerId": from.ownerId.map { .string($0) } ?? .null, "reason": .string(reason),
        ]
        if !serials.isEmpty { body["serials"] = .array(serials.map { .string($0) }) }
        if let batch = from.batch { body["batch"] = ["number": .string(batch)] }
        try await command("POST", "/api/v1/stock/postings", .object(body))
    }

    public func stockCounts() async throws -> [StockCountRow] { try await list(StockCountRow.self, "StockCounts", ["$select": "ID,Number,LocationCode,LocationName,CountDay,Status,Items,Counted", "$orderby": "CreatedAt desc", "$top": "50"]) }
    public func stockCount(_ id: ObjectID) async throws -> StockCount { try await get(StockCount.self, "/api/v1/stock/counts/\(id)") }
    public func startStockCount(location: ObjectID, blind: Bool) async throws -> ObjectID {
        struct Made: Decodable { var id: ObjectID }
        return try await command(Made.self, "POST", "/api/v1/stock/counts", ["locationId": .string(location), "blind": .bool(blind)]).id
    }
    func save(count: ObjectID, version: Int, _ body: JSONValue) async throws { try await command("PUT", "/api/v1/stock/counts/\(count)/items", version: version, body) }
    func post(_ count: StockCount) async throws { try await command("POST", "/api/v1/stock/counts/\(count.id)/post", version: count.version) }
    public func cancel(_ count: StockCount) async throws { try await command("POST", "/api/v1/stock/counts/\(count.id)/cancel", version: count.version) }
}
