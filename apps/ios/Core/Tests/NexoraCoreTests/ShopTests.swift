import Foundation
import Testing
@testable import NexoraCore

private let id = "00000000-0000-4000-8000-0000000000a1", device = "00000000-0000-4000-8000-0000000000a2", partner = Fixture.partner

private func repair(status: String, transitions: JSONValue) throws -> Repair { try Wire.decoder().decode(Repair.self, from: Wire.encoder().encode(repairJSON(status: status, transitions: transitions))) }
private func repairJSON(status: String, transitions: JSONValue, version: Int = 4, diagnosis: String = "", place: String = "") -> JSONValue {
    [
        "id": .string(id), "version": .int(version), "number": "REP-1", "status": .string(status), "outcome": nil, "progress": 40, "partnerId": .string(partner), "partnerName": "Kanzlei", "siteName": nil, "contactName": nil, "assigneeName": nil, "taskNumber": nil, "ciId": nil,
        "deviceName": "Notebook", "manufacturer": "", "model": "", "serialNumber": "S1", "serialMissingReason": "", "symptom": "dunkel", "accessories": "Netzteil", "condition": "gut", "backupDuty": "customer", "accessDuty": nil, "vaultReference": "",
        "priority": 3, "storagePlace": .string(place), "promisedOn": nil, "budgetLimit": "150.00", "diagnosis": .string(diagnosis), "workSummary": "", "internalNote": "", "transitions": transitions,
        "open": ["material": 0, "checks": 1, "rma": 0, "loans": 0, "oldParts": 0, "erasures": 0, "estimate": false], "approval": ["limit": "150.00", "authorised": true, "overBudget": false, "source": "budget", "total": "0"],
        "checks": [], "labor": [], "parts": [], "files": [], "events": [], "handover": nil, "etwasNeues": 1,
    ]
}

@Suite struct ShopTests {
    @Test func ownLabelsNameTheirObject() {
        #expect(ScannedCode("https://nexora.example/#/workshop/repairs/\(id)") == .repair(id))
        #expect(ScannedCode("https://nexora.example/#/assets/\(id)\n") == .asset(id))
        #expect(ScannedCode("https://nexora.example/#/stock/products/\(id)") == .product(id))
        #expect(ScannedCode("https://nexora.example/#/tickets/\(id)") == .number("https://nexora.example/#/tickets/\(id)"))
        #expect(ScannedCode("  ") == nil)
    }

    @Test func numbersAreLookedUpOnlyWherePermitted() async throws {
        let fake = FakeServer { request in
            request.url.path.hasSuffix("repairs/find") ? ok(["value": [["id": .string(id), "number": "REP-1", "deviceName": "Notebook"]]]) : ok(["value": [["type": "asset", "id": .string(device), "number": "CI-1", "name": "Notebook", "detail": "active"]]])
        }
        let api = try client(fake)
        #expect(try await api.resolve(.number("S1"), permissions: ["repair.read", "stock.read"]).map(\.kind) == [.repair, .asset])
        #expect(try await api.resolve(.number("S1"), permissions: ["stock.read"]).map(\.kind) == [.asset])
        let before = await fake.requests.count
        #expect(try await api.resolve(.repair(id), permissions: []) == [ScanHit(kind: .repair, id: id)])
        #expect(await fake.requests.count == before)
    }

    @Test func usualStepAndItsGaps() throws {
        let r = try repair(status: "diagnosis", transitions: [["to": "waiting_approval", "issues": ["REPAIR_ESTIMATE_MISSING"]], ["to": "in_repair", "issues": ["diagnosis"]], ["to": "ready", "issues": []], ["to": "cancelled", "issues": []]])
        #expect(r.nextStep?.to == "in_repair" && r.nextStep?.issues == ["diagnosis"])
        #expect(r.otherSteps.map(\.to) == ["waiting_approval", "ready", "cancelled"])
        #expect(r.needsOutcome("ready") && r.needsNote("cancelled") && !r.needsNote("in_repair") && r.laborKind == "diagnosis")
        #expect(try repair(status: "quality", transitions: []).needsOutcome("ready") == false)
    }

    @Test func onlyChangedFieldsTravel() async throws {
        let r = try repair(status: "diagnosis", transitions: []), fake = FakeServer { _ in ok(["version": 5]) }, api = try client(fake)
        var form = RepairForm(r)
        try await api.updateRepair(r, form)
        #expect(await fake.requests.isEmpty)
        form.diagnosis = " Kabel gebrochen "; form.budgetLimit = "99,5"; form.accessDuty = "vault"
        try await api.updateRepair(r, form)
        let request = try #require(await fake.requests.first)
        #expect(request.json == ["diagnosis": "Kabel gebrochen", "budgetLimit": "99.5", "accessDuty": "vault"] && request.headers["if-match"] == "W/\"4\"")
        form.budgetLimit = "1,234"
        #expect(throws: InputError.self) { try form.changes(from: RepairForm(r)) }
        #expect(RepairForm().missingForReceipt.count == 6)
    }

    @Test func parallelEditsMergeUnlessTheyMeet() async throws {
        let r = try repair(status: "diagnosis", transitions: []), fake = FakeServer { request in
            request.method == "PATCH" ? (request.headers["if-match"] == "W/\"7\"" ? ok(["version": 8]) : failure(412, "CONFLICT_VERSION")) : ok(repairJSON(status: "diagnosis", transitions: [], version: 7, diagnosis: "aus dem Büro"))
        }, api = try client(fake)
        var form = RepairForm(r)
        form.storagePlace = "B2"
        try await api.updateRepair(r, form)
        let sent = await fake.requests
        #expect(sent.map(\.method) == ["PATCH", "GET", "PATCH"] && sent.last?.json == ["storagePlace": "B2"])
        form.diagnosis = "von mir"
        await #expect(throws: ServerError.self) { try await api.updateRepair(r, form) }
    }

    @Test func batchTakesOnlyStepsWithoutGaps() async throws {
        let fake = FakeServer { request in
            request.method == "GET" ? ok(repairJSON(status: request.url.path.hasSuffix("a1") ? "received" : "ready", transitions: request.url.path.hasSuffix("a1") ? [["to": "diagnosis", "issues": []]] : [["to": "handed_over", "issues": []]])) : ok(["version": 5])
        }, api = try client(fake)
        #expect(try await api.process(.repair(id), .step) == .done(device: "Notebook", status: "diagnosis"))
        #expect(try await api.process(.repair(device), .step) == .missing(device: "Notebook", issues: []))
        #expect(try await api.process(.asset(device), .step) == .unknown)
        #expect(await fake.requests.filter { $0.method == "POST" }.count == 1)
    }
}

@MainActor @Suite struct CountTests {
    private nonisolated static func item(_ result: String, name: String = "Notebook", version: Int = 1) -> JSONValue {
        ["id": .string(device), "version": .int(version), "ciId": .string(device), "expected": true, "number": "CI-1", "name": .string(name), "type": "workstation", "serial": "S1", "site": "Kanzlei", "room": "Büro", "result": .string(result), "foundSite": "", "foundRoom": "Lager", "note": "", "countedBy": ""]
    }
    private nonisolated static let list: JSONValue = ["id": .string(id), "version": 1, "number": "INV-1", "partnerId": .string(partner), "partner": "Kanzlei", "siteId": nil, "site": "", "status": "open", "note": "", "items": [item("open")], "sites": []]

    @Test func scansSurviveRestartAndArriveInOrder() async throws {
        let fake = FakeServer { _ in throw Lost() }, api = try client(fake)
        var saved = ""
        let first = CountModel(id: id, api: api, saved: "") { saved = $0 }
        first.room = " Lager "
        for code in ["S1", "S2", "S3"] { await first.scan(code) }
        #expect(first.isOffline && first.pending.count == 3 && CountModel.waiting(in: saved) == 3 && first.lines.first?.outcome == .waiting)

        // App beendet und neu gestartet, Verbindung wieder da
        await fake.respond { request in
            guard request.method == "POST" else { return ok(Self.list) }
            switch request.json?["code"]?.stringValue {
            case "S1": return ok(["result": "misplaced", "repeated": false, "item": Self.item("misplaced", version: 2)])
            case "S2": return ok(["result": "unknown", "code": "S2"])
            default: return ok(["result": "foreign", "partner": "Bäckerei", "number": "CI-9"])
            }
        }
        let before = await fake.requests.count
        let second = CountModel(id: id, api: api, saved: saved) { saved = $0 }
        try await second.load()
        #expect(await fake.requests.dropFirst(before).compactMap { $0.json?["code"]?.stringValue } == ["S1", "S2", "S3"])
        #expect(await fake.requests.last?.json?["room"] == "Lager")
        #expect(second.pending.isEmpty && second.count?.items.first?.result == "misplaced" && second.lines.map(\.outcome) == [.foreign, .unknown, .misplaced])
        // Unbekanntes bleibt stehen, bis jemand entscheidet
        #expect(second.unclear.map(\.scan.code) == ["S2"] && CountModel.waiting(in: saved) == 1)
        second.dismiss(second.unclear[0])
        #expect(saved.isEmpty)
    }

    @Test func rejectedScanDoesNotBlockTheNext() async throws {
        let fake = FakeServer { request in request.json?["code"] == "S1" ? failure(409, "REFERENCE_INVALID") : ok(["result": "found", "repeated": true, "item": Self.item("found")]) }
        let model = CountModel(id: id, api: try client(fake), saved: "kaputt") { _ in }
        await model.scan("S1")
        await model.scan("S2")
        #expect(model.pending.isEmpty && model.lines.map(\.outcome) == [.repeated, .rejected] && model.lines[1].detail == "Meldung des Servers")
        // Störung des Servers: aufheben statt verwerfen
        await fake.respond { _ in failure(503, "UNAVAILABLE") }
        await model.scan("S3")
        #expect(model.pending.map(\.code) == ["S3"])
    }

    @Test func ambiguousNumberIsDecidedByLabel() async throws {
        let fake = FakeServer { request in
            request.json?["code"] == "S1" ? ok(["result": "ambiguous", "matches": [["id": .string(device), "number": "CI-1", "name": "Notebook", "serial": "S1"]]]) : ok(["result": "found", "repeated": false, "item": Self.item("found")])
        }
        let model = CountModel(id: id, api: try client(fake), saved: "") { _ in }
        await model.scan("S1")
        let entry = try #require(model.unclear.first)
        await model.choose(entry.matches[0], for: entry)
        #expect(model.unclear.isEmpty && model.lines.first?.outcome == .found)
        #expect(await fake.requests.last?.json?["code"]?.stringValue == "#/assets/\(device)")
    }

    private nonisolated static func stock(counted: JSONValue, version: Int, serial: JSONValue = nil, double: Bool = false) -> JSONValue {
        let item: JSONValue = ["id": .string(device), "productId": .string(Fixture.product), "productNumber": "K-1", "productName": "Kabel", "unit": "Stück", "tracking": serial == nil ? "none" : "serial", "state": "available", "ownerName": nil, "batch": nil, "serial": serial,
                               "expected": counted == nil ? nil : "5.000", "counted": counted, "reason": ""]
        return ["id": .string(id), "number": "ZL-1", "locationId": .string(Fixture.van), "code": "FZG", "locationName": "Fahrzeug", "countDay": "2026-03-02", "blind": true, "status": "open", "version": .int(version), "items": double ? [item, item] : [item]]
    }

    @Test func everyScanCountsOnePieceEvenAfterAConflict() async throws {
        let fake = FakeServer { _ in ok(Self.stock(counted: nil, version: 1)) }
        let model = StockCountModel(id: id, api: try client(fake))
        try await model.load()
        #expect(model.count?.items[0].expected == nil)
        // Inzwischen hat jemand anders zwei gezählt: 412, dann auf dem neuen Stand
        await fake.respond { request in
            if request.method == "PUT" { return request.headers["if-match"] == "W/\"2\"" ? ok(["version": 3]) : failure(412, "CONFLICT_VERSION") }
            return ok(Self.stock(counted: "2.000", version: 2))
        }
        await model.scan("k-1")
        let sent = await fake.requests.filter { $0.method == "PUT" }.compactMap { r -> String? in if case .array(let a)? = r.json?["counted"] { a[0]["quantity"]?.stringValue } else { nil } }
        #expect(sent == ["1", "3"] && model.lines.first?.outcome == .counted && model.count?.needsReason == 1)
    }

    @Test func serialCountsOnceAndBatchesAsk() async throws {
        let fake = FakeServer { _ in ok(Self.stock(counted: "1.000", version: 1, serial: "AX 1")) }
        let model = StockCountModel(id: id, api: try client(fake))
        try await model.load()
        await model.scan("ax1")
        #expect(model.lines.first?.outcome == .repeated)
        await fake.respond { _ in ok(Self.stock(counted: nil, version: 1, double: true)) }
        try await model.load()
        await model.scan("K-1")
        #expect(model.choice.count == 2 && model.lines.first?.outcome == .ambiguous)
        #expect(await fake.requests.allSatisfy { $0.method == "GET" })
        await fake.respond { _ in throw Lost() }
        await model.scan("unbekannt")
        #expect(model.lines.first?.outcome == .rejected)
    }
}
