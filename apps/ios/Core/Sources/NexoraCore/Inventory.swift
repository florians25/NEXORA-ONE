import Foundation
import Observation

// ── Gerät ──

/// Stammdaten und Akte eines Geräts, aus zwei Abrufen zusammengesetzt
public struct Device: Sendable, Equatable, Identifiable {
    public struct Named: Decodable, Sendable, Equatable { public var id: ObjectID; public var name: String }
    public struct Person: Decodable, Sendable, Equatable { public var id: ObjectID; public var firstName: String; public var lastName: String }
    public struct Master: Decodable, Sendable, Equatable {
        public var id: ObjectID; public var inventoryNumber: String; public var manufacturer: String; public var model: String; public var room: String; public var ownership: String
        public var ownershipUntil: String?; public var warrantyUntil: String?; public var purchasedOn: String?; public var replaceOn: String?; public var partner: Named?; public var site: Named?; public var contact: Person?
    }
    public struct Step: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var to: String; public var reason: String; public var by: String; public var at: Date }
    public struct Holder: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var name: String; public var since: Date?; public var until: Date? }
    public struct Record: Decodable, Sendable, Equatable {
        public var id: ObjectID; public var version: Int; public var number: String; public var name: String; public var type: String; public var status: String; public var present: Bool; public var serial: String
        public var partnerId: ObjectID?; public var contactId: ObjectID?; public var specs: [String: String]; public var specKeys: [String]; public var lifecycle: [Step]; public var holders: [Holder]
    }
    public var master: Master
    public var record: Record
    public var id: ObjectID { record.id }

    public static let statuses = ["planned", "stock", "active", "in_repair", "lost", "retired", "disposed"]
    /// Außerbetriebnahme verlangt bei Geräten mit Speicher eine Angabe zum Datenträger; der Server prüft das je Art.
    public static func leaves(_ status: String) -> Bool { status == "retired" || status == "disposed" }
    public static func needsReason(from: String, to: String) -> Bool { let gone = ["lost", "retired", "disposed"]; return gone.contains(from) || gone.contains(to) }
}

public struct SiteName: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var name: String }
public struct ContactName: Decodable, Sendable, Equatable, Identifiable, Hashable {
    public var id: ObjectID; public var firstName: String; public var lastName: String
    public var name: String { "\(firstName) \(lastName)".trimmingCharacters(in: .whitespaces) }
}
public struct DeviceRepair: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var number: String; public var status: String; public var createdAt: Date }
public struct HandoverPaper: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var number: String }

// ── Inventur beim Kunden ──

public struct InventoryCountRow: Decodable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var number: String; public var partnerName: String; public var siteName: String; public var status: String; public var total: Int; public var counted: Int; public var deviations: Int; public var createdAt: Date
}

public struct InventoryCount: Decodable, Sendable, Equatable, Identifiable {
    public struct Item: Decodable, Sendable, Equatable, Hashable, Identifiable {
        public var id: ObjectID; public var version: Int; public var ciId: ObjectID?; public var expected: Bool; public var number: String; public var name: String; public var type: String; public var serial: String
        public var site: String; public var room: String; public var result: String; public var foundSite: String; public var foundRoom: String; public var note: String; public var countedBy: String
        public var place: String { [site, room].filter { !$0.isEmpty }.joined(separator: ", ") }
        public var foundPlace: String { [foundSite, foundRoom].filter { !$0.isEmpty }.joined(separator: ", ") }
        public var deviates: Bool { ["misplaced", "missing", "new"].contains(result) }
    }
    public var id: ObjectID; public var version: Int; public var number: String; public var partnerId: ObjectID; public var partner: String; public var siteId: ObjectID?; public var site: String; public var status: String; public var note: String
    public var items: [Item]; public var sites: [SiteName]
    public var isOpen: Bool { status == "open" }
    public var counted: Int { items.filter { $0.result != "open" }.count }
}

/// Auf dem Gerät gesicherter Scan, bis ihn der Server angenommen hat
public struct PendingScan: Codable, Sendable, Equatable, Identifiable {
    public var id = UUID(); public var code: String; public var siteId: ObjectID?; public var room: String
}

public struct ScanMatch: Codable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var number: String; public var name: String; public var serial: String }

/// Antwort auf einen Scan während der Inventur
public struct ScanAnswer: Decodable, Sendable, Equatable {
    public var result: String; public var repeated: Bool?; public var item: InventoryCount.Item?; public var matches: [ScanMatch]?; public var partner: String?; public var number: String?; public var code: String?
}

/// Zeile im Protokoll des Scanners
public struct ScanLine: Sendable, Equatable, Identifiable {
    public enum Outcome: String, Sendable, CaseIterable { case waiting, found, misplaced, repeated, new, unknown, ambiguous, foreign, rejected, counted, extra, place, complete, notListed }
    public var id = UUID(); public var outcome: Outcome; public var title: String; public var detail: String
    public init(_ outcome: Outcome, title: String, detail: String = "") { (self.outcome, self.title, self.detail) = (outcome, title, detail) }
}

/// Zählt fortlaufend. Ohne Verbindung bleiben die Scans auf dem Gerät und gehen später in derselben Reihenfolge an den Server;
/// dort ist ein wiederholter Scan ohne Wirkung.
@MainActor @Observable
public final class CountModel {
    /// Code ohne Gerät oder mit mehreren Treffern; bleibt stehen, bis jemand entscheidet
    public struct Unclear: Codable, Sendable, Equatable, Identifiable {
        public var scan: PendingScan; public var matches: [ScanMatch]
        public var id: UUID { scan.id }
    }
    private struct Saved: Codable { var pending: [PendingScan] = []; var unclear: [Unclear] = [] }

    public let id: ObjectID
    public private(set) var count: InventoryCount?
    public private(set) var pending: [PendingScan] = []
    public private(set) var unclear: [Unclear] = []
    /// Neueste zuerst
    public private(set) var lines: [ScanLine] = []
    public private(set) var isOffline = false
    public var siteId: ObjectID?
    public var room = ""
    @ObservationIgnored private let api: APIClient
    @ObservationIgnored private let save: @MainActor (String) -> Void
    @ObservationIgnored private var isSending = false

    /// `saved` ist der zuletzt an `save` übergebene Text.
    public init(id: ObjectID, api: APIClient, saved: String, save: @escaping @MainActor (String) -> Void) {
        (self.id, self.api, self.save) = (id, api, save)
        if let old = try? Wire.decoder().decode(Saved.self, from: Data(saved.utf8)) { (pending, unclear) = (old.pending, old.unclear) }
    }
    public static func draftKey(_ id: ObjectID) -> String { "count.\(id)" }
    /// Anzahl noch nicht übertragener Scans in einem gesicherten Text
    public static func waiting(in saved: String) -> Int { (try? Wire.decoder().decode(Saved.self, from: Data(saved.utf8))).map { $0.pending.count + $0.unclear.count } ?? 0 }

    private func persist() {
        guard !pending.isEmpty || !unclear.isEmpty else { save(""); return }
        save(String(decoding: (try? Wire.encoder().encode(Saved(pending: pending, unclear: unclear))) ?? Data(), as: UTF8.self))
    }

    public func load() async throws {
        do { count = try await api.inventoryCount(id); isOffline = false } catch ClientError.offline {
            isOffline = true
            throw ClientError.offline
        }
        await send()
    }

    public func scan(_ text: String) async {
        let code = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !code.isEmpty, code.count <= 300 else { return }
        pending.append(PendingScan(code: code, siteId: siteId, room: room.trimmingCharacters(in: .whitespaces)))
        persist()
        await send()
    }

    /// Überträgt der Reihe nach. Ein Verbindungsfehler hält an, eine Ablehnung betrifft nur den einen Scan.
    public func send() async {
        guard !isSending else { return }
        isSending = true
        defer { isSending = false }
        while let scan = pending.first {
            do {
                let answer = try await api.scan(count: id, scan)
                isOffline = false
                pending.removeFirst()
                receive(answer, scan)
            } catch let error as ServerError where (400..<500).contains(error.status) && error.status != 429 {
                pending.removeFirst()
                add(ScanLine(.rejected, title: scan.code, detail: error.message))
            } catch {
                isOffline = (error as? ClientError) == .offline
                if lines.first?.outcome != .waiting || lines.first?.title != scan.code { add(ScanLine(.waiting, title: pending.last?.code ?? scan.code)) }
                break
            }
        }
        persist()
    }

    private func receive(_ answer: ScanAnswer, _ scan: PendingScan) {
        if let item = answer.item { put(item) }
        let name = answer.item?.name ?? scan.code, place = answer.item.map { $0.result == "misplaced" ? "\($0.place) → \($0.foundPlace)" : $0.foundPlace } ?? ""
        switch answer.result {
        case "found", "misplaced", "new": add(ScanLine(answer.repeated == true ? .repeated : ScanLine.Outcome(rawValue: answer.result)!, title: name, detail: place))
        case "ambiguous":
            unclear.append(Unclear(scan: scan, matches: answer.matches ?? []))
            add(ScanLine(.ambiguous, title: scan.code))
        case "foreign": add(ScanLine(.foreign, title: answer.number ?? scan.code, detail: answer.partner ?? ""))
        default:
            if !unclear.contains(where: { $0.scan.code == scan.code }) { unclear.append(Unclear(scan: scan, matches: [])) }
            add(ScanLine(.unknown, title: scan.code))
        }
    }
    private func add(_ line: ScanLine) { lines = Array(([line] + lines).prefix(50)) }
    private func put(_ item: InventoryCount.Item) {
        if let i = count?.items.firstIndex(where: { $0.id == item.id }) { count?.items[i] = item } else { count?.items.append(item) }
    }

    public func choose(_ match: ScanMatch, for entry: Unclear) async {
        unclear.removeAll { $0.id == entry.id }
        // Die Adresse eines Etiketts ist eindeutig, auch wenn die Seriennummer es nicht ist
        pending.append(PendingScan(code: "#/assets/\(match.id)", siteId: entry.scan.siteId, room: entry.scan.room))
        persist()
        await send()
    }
    public func dismiss(_ entry: Unclear) {
        unclear.removeAll { $0.id == entry.id }
        persist()
    }
    /// Unbekanntes Gerät aufnehmen; angelegt wird es erst beim Abschluss.
    public func addDevice(name: String, type: String, serial: String, note: String, for entry: Unclear?) async throws {
        try await api.addDevice(toCount: id, name: name, type: type, serial: serial, note: note, siteId: entry?.scan.siteId ?? siteId, room: entry?.scan.room ?? room)
        if let entry { dismiss(entry) }
        add(ScanLine(.new, title: name, detail: serial))
        count = try await api.inventoryCount(id)
    }
    public func set(_ item: InventoryCount.Item, _ result: String, note: String) async throws {
        do { put(try await api.setResult(item, result, note: note, siteId: siteId, room: room)) } catch let error as ServerError where error.status == 412 {
            count = try await api.inventoryCount(id) // jemand anders war schneller; der neue Stand ist zu sehen, bevor erneut entschieden wird
            throw error
        }
    }
    public func markRestMissing() async throws {
        try await api.markMissing(count: id)
        count = try await api.inventoryCount(id)
    }
    public func close(applying items: Set<ObjectID>) async throws {
        guard let count else { return }
        try await api.close(count, applying: count.items.filter { items.contains($0.id) })
        self.count = try await api.inventoryCount(id)
    }
    public func cancel(note: String) async throws {
        guard let count else { return }
        try await api.cancel(count, note: note)
        self.count = try await api.inventoryCount(id)
    }
}

extension APIClient {
    public func device(_ id: ObjectID) async throws -> Device {
        async let master = entity(Device.Master.self, "ConfigurationItems", id, [
            "$select": "ID,InventoryNumber,Manufacturer,Model,Room,Ownership,OwnershipUntil,WarrantyUntil,PurchasedOn,ReplaceOn", "$expand": "Partner($select=ID,Name),Site($select=ID,Name),Contact($select=ID,FirstName,LastName)",
        ])
        async let record = get(Device.Record.self, "/api/v1/inventory/items/\(id)")
        return try await Device(master: master, record: record)
    }
    public func repairs(ofDevice id: ObjectID) async throws -> [DeviceRepair] { try await list(DeviceRepair.self, "Repairs", ["$filter": "CiID eq \(id)", "$select": "ID,Number,Status,CreatedAt", "$orderby": "CreatedAt desc", "$top": "10"]) }
    public func devices(ofPartner id: ObjectID) async throws -> [Asset] { try await list(Asset.self, "ConfigurationItems", ["$filter": "PartnerID eq \(id) and (Present eq true or Managed eq false)", "$select": "ID,Number,Name,Type,SerialNumber", "$orderby": "Name", "$top": "200"]) }
    public func sites(ofPartner id: ObjectID) async throws -> [SiteName] { try await list(SiteName.self, "Sites", ["$filter": "PartnerID eq \(id)", "$select": "ID,Name", "$orderby": "Name", "$top": "200"]) }
    public func contacts(ofPartner id: ObjectID) async throws -> [ContactName] { try await list(ContactName.self, "Contacts", ["$filter": "PartnerID eq \(id)", "$select": "ID,FirstName,LastName", "$orderby": "LastName,FirstName", "$top": "200"]) }

    public func setStatus(of device: Device, to status: String, reason: String, carrier: String?, proof: String) async throws {
        var body: [String: JSONValue] = ["status": .string(status), "reason": .string(reason)]
        if Device.leaves(status), let carrier { (body["dataCarrier"], body["dataProof"]) = (.string(carrier), .string(proof)) }
        try await command("POST", "/api/v1/inventory/items/\(device.id)/status", version: device.record.version, .object(body))
    }
    /// Ausgabe an eine Person oder Rücknahme von ihr; liefert das Übergabeprotokoll. Ohne Unterschrift verlangt der Server eine Anmerkung.
    public func handOver(_ device: Device, issue: Bool, contact: ObjectID, signedName: String, condition: String, accessories: String, note: String, signature: Data?, at: Date) async throws -> HandoverPaper {
        var body: [String: JSONValue] = [
            "kind": .string(issue ? "issue" : "return"), "partnerId": .string(device.record.partnerId ?? ""), "contactId": .string(contact), "handedOverAt": .string(Wire.string(at)), "signedName": .string(signedName), "note": .string(note),
            "items": [["ciId": .string(device.id), "version": .int(device.record.version), "condition": .string(condition), "accessories": .string(accessories)]],
        ]
        if let signature { body["signature"] = .string(try signature.signature()) }
        return try await command(HandoverPaper.self, "POST", "/api/v1/inventory/handovers", .object(body))
    }
    public func protocolPDF(_ id: ObjectID) async throws -> Data { try await pdf("/api/v1/inventory/protocols/\(id)/pdf") }

    public func inventoryCounts() async throws -> [InventoryCountRow] {
        try await list(InventoryCountRow.self, "InventoryCounts", ["$select": "ID,Number,PartnerName,SiteName,Status,Total,Counted,Deviations,CreatedAt", "$orderby": "CreatedAt desc", "$top": "50"])
    }
    public func inventoryCount(_ id: ObjectID) async throws -> InventoryCount { try await get(InventoryCount.self, "/api/v1/inventory/counts/\(id)") }
    public func startInventory(partner: ObjectID, site: ObjectID?, note: String) async throws -> ObjectID {
        struct Made: Decodable { var id: ObjectID }
        return try await command(Made.self, "POST", "/api/v1/inventory/counts", ["partnerId": .string(partner), "siteId": place(site), "note": .string(note)]).id
    }
    private func place(_ site: ObjectID?) -> JSONValue { site.map { .string($0) } ?? .null }
    func scan(count: ObjectID, _ scan: PendingScan) async throws -> ScanAnswer {
        try await command(ScanAnswer.self, "POST", "/api/v1/inventory/counts/\(count)/scan", ["code": .string(scan.code), "siteId": place(scan.siteId), "room": .string(scan.room)])
    }
    func addDevice(toCount id: ObjectID, name: String, type: String, serial: String, note: String, siteId: ObjectID?, room: String) async throws {
        try await command("POST", "/api/v1/inventory/counts/\(id)/items", ["name": .string(name), "type": .string(type), "serialNumber": .string(serial), "note": .string(note), "siteId": place(siteId), "room": .string(room)])
    }
    func setResult(_ item: InventoryCount.Item, _ result: String, note: String, siteId: ObjectID?, room: String) async throws -> InventoryCount.Item {
        try await command(InventoryCount.Item.self, "POST", "/api/v1/inventory/count-items/\(item.id)/result", version: item.version, ["result": .string(result), "note": .string(note), "siteId": place(siteId), "room": .string(room)])
    }
    func markMissing(count: ObjectID) async throws { try await command("POST", "/api/v1/inventory/counts/\(count)/missing") }
    func close(_ count: InventoryCount, applying items: [InventoryCount.Item]) async throws {
        try await command("POST", "/api/v1/inventory/counts/\(count.id)/close", version: count.version, ["apply": .array(items.map { ["itemId": .string($0.id), "version": .int($0.version)] })])
    }
    func cancel(_ count: InventoryCount, note: String) async throws { try await command("POST", "/api/v1/inventory/counts/\(count.id)/cancel", version: count.version, ["note": .string(note)]) }
    public func inventoryPDF(_ id: ObjectID) async throws -> Data { try await pdf("/api/v1/inventory/counts/\(id)/pdf") }
}
