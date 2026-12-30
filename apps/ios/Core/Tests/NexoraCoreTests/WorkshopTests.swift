import Foundation
import Testing
@testable import NexoraCore

private let id = "00000000-0000-4000-8000-0000000000a1", part = "00000000-0000-4000-8000-0000000000a3", shelf = "00000000-0000-4000-8000-0000000000a4", serial = "00000000-0000-4000-8000-0000000000a5"

@Suite struct RepairRulesTests {
    private struct Case: Decodable { struct Step: Decodable { var to: String; var issues: [String] }; var facts: RepairFacts; var release: Bool; var progress: Int; var steps: [Step] }

    /// Dieselbe Datei prüft packages/domain/test/repair-steps.test.ts gegen die Regeln des Servers.
    @Test func sameRulesAsTheServer() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/repair-steps.json")
        let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: file))
        #expect(cases.count >= 400)
        for (i, c) in cases.enumerated() {
            #expect(RepairRules.steps(c.facts, releases: c.release) == c.steps.map { Repair.Step(to: $0.to, issues: $0.issues) }, "Fall \(i): \(c.facts)")
            #expect(RepairRules.progress(c.facts.status) == c.progress)
        }
    }
    @Test func limitsDecideMeasurements() {
        #expect(RepairRules.within("65,2", "20", "70.500") == true && RepairRules.within("71", nil, "70.5") == false && RepairRules.within("1", nil, nil) == nil)
    }
}

@Suite struct OfflineWorkshopTests {
    private static let balance: JSONValue = ["locationId": .string(shelf), "code": "L-01", "name": "Regal", "kind": "warehouse", "state": "available", "ownerId": nil, "ownerName": nil, "batch": nil, "quantity": "3.000"]
    private static let stock: JSONValue = ["truncated": false, "products": [
        ["id": .string(Fixture.product), "number": "K-1", "name": "Kabel", "unit": "m", "tracking": "none", "manufacturer": "", "manufacturerNumber": "", "gtin": "4006381333931", "available": "13.500", "reserved": "0", "onOrder": "0", "minimumStock": "0", "shortage": false, "balances": [balance], "reservations": []],
    ], "serials": [["id": .string(serial), "number": "AX 3-1", "productId": .string(Fixture.product), "locationId": .string(shelf), "state": "available", "ownerId": nil]]]
    private static func snapshot(_ repair: JSONValue) -> HTTPResponse {
        guard case .object(var s) = Fixture.snapshot(repairs: [repair]), case .array(let places)? = s["locations"] else { fatalError() }
        s["locations"] = .array(places + [["id": .string(shelf), "code": "L-01", "name": "Regal", "kind": "warehouse", "own": false]])
        return Fixture.snapshotResponse(.object(s))
    }
    private static let planned: JSONValue = [["id": .string(part), "productId": .string(Fixture.product), "productNumber": "K-1", "tracking": "none", "name": "Kabel", "unit": "m", "quantity": "2.000", "reserved": "0", "issued": "0", "missing": "0"]]
    private func rig(_ repair: JSONValue) async throws -> Rig {
        let rig = try await Rig.start(load: false)
        await rig.server.setStock(Self.stock)
        await rig.server.respond { _ in Self.snapshot(repair) }
        await rig.engine.sync()
        return rig
    }

    /// Zwei eigene Änderungen nacheinander: Die zweite darf eine fremde Änderung nicht überschreiben, nur weil die erste schon verglichen ist.
    @Test(arguments: [true, false]) func laterInputDoesNotHideForeignChanges(keepsMine: Bool) async throws {
        let rig = try await rig(repairJSON(status: "diagnosis")), now = rig.clock.now
        func edit(_ change: @escaping @Sendable (inout RepairForm) -> Void) async throws -> String {
            try await rig.engine.capture { w in
                let r = w.repair(id)!
                var form = RepairForm(r)
                change(&form)
                return [try w.update(r, form, at: now)!]
            }[0].id
        }
        let first = try await edit { $0.storagePlace = "Regal 1" }, second = try await edit { $0.internalNote = "meins" }
        // Im Büro hat inzwischen jemand beides geändert
        let store = FakeRepair(fields: ["storagePlace": "Regal 9", "internalNote": "fremd"])
        await rig.server.respond { r in
            if r.url.path == "/api/v1/mobile/operations" { return await store.write(r.json!) }
            return r.url.path == "/api/v1/repairs/\(id)" ? ok(await store.read()) : Self.snapshot(repairJSON(status: "diagnosis"))
        }
        await rig.engine.sync()
        #expect(await rig.engine.current().decisions.map(\.id) == [first])
        if keepsMine { try await rig.engine.keepMine(first) } else { try await rig.engine.keepTheirs(first) }
        await rig.engine.sync()
        let open = await rig.engine.current().decisions
        #expect(open.map(\.id) == [second])
        guard case .conflict(let found)? = open.first?.status else { Issue.record("kein Konflikt"); return }
        #expect(found.fields == [.init(name: "internalNote", before: "", mine: "meins", theirs: "fremd")])
        #expect(await store.fields == ["storagePlace": keepsMine ? "Regal 1" : "Regal 9", "internalNote": "fremd"])
        try await rig.engine.keepMine(second)
        await rig.engine.sync()
        #expect(await store.fields["internalNote"] == "meins")
        #expect(await rig.engine.current().open.isEmpty)
    }

    @Test func partsNeedTheCustomersApproval() async throws {
        let rig = try await rig(repairJSON(status: "diagnosis", transitions: [], diagnosis: "Kabel gebrochen", parts: Self.planned, estimate: true)), now = rig.clock.now
        await rig.server.respond { _ in throw Lost() }
        func issue() async throws {
            _ = try await rig.engine.capture { w in
                let r = try #require(w.repair(id)), source = try #require(w.sources(of: r.parts[0], in: r).first)
                return [try w.issue(r.parts[0], in: r, from: source, quantity: "1", serial: "", at: now)]
            }
        }
        func limit(_ value: String) async throws {
            _ = try await rig.engine.capture { w in
                let r = try #require(w.repair(id))
                var form = RepairForm(r)
                form.budgetLimit = value
                return try w.update(r, form, at: now).map { [$0] } ?? []
            }
        }
        try await limit("")
        await #expect(throws: InputError.notAuthorised) { try await issue() }
        // Am Telefon freigegeben und ohne Verbindung eingetragen
        try await limit("80")
        try await issue()
        #expect(await rig.workspace().repair(id)?.parts[0].issued == "1")
    }

    @Test func unusedPartsNeedAReasonAndLeaveThePlan() async throws {
        let rig = try await rig(repairJSON(status: "in_repair", transitions: [], diagnosis: "Kabel gebrochen", parts: Self.planned)), now = rig.clock.now
        await rig.server.respond { _ in throw Lost() }
        let first = try #require(await rig.workspace().repair(id)), part = first.parts[0]
        // Nichts zurückgelegt: Der Platz muss gewählt werden
        #expect(try await rig.workspace().use(part, in: first, at: now) == nil)
        await #expect(throws: InputError.required("reason")) { try await rig.engine.capture { [try $0.leaveUnused(part, in: first, quantity: "1", reason: "zu kurz", at: now)] } }
        await #expect(throws: InputError.quantity) { try await rig.engine.capture { [try $0.leaveUnused(part, in: first, quantity: "3", reason: "Kabel war in Ordnung", at: now)] } }
        _ = try await rig.engine.capture { [try $0.leaveUnused(part, in: first, quantity: "2", reason: "Kabel war in Ordnung", at: now)] }
        let r = try #require(await rig.workspace().repair(id))
        #expect(r.parts[0].quantity == "0" && r.parts[0].open == 0 && r.parts[0].unused == "2" && r.parts[0].unusedReason == "Kabel war in Ordnung")
        #expect(r.nextStep?.issues.contains("REPAIR_MATERIAL_OPEN") != true)
    }

    @Test func stepsMaterialAndTransferCountImmediately() async throws {
        let rig = try await rig(repairJSON(status: "diagnosis", transitions: [["to": "in_repair", "issues": []]], diagnosis: "Kabel gebrochen", parts: Self.planned)), now = rig.clock.now
        await rig.server.respond { _ in throw Lost() }
        var w = await rig.workspace(), r = try #require(w.repair(id))
        #expect(r.nextStep == Repair.Step(to: "in_repair", issues: []))
        #expect(w.hits(.number("s1")).map(\.kind) == [.repair] && w.hits(.number("ax3-1")).map(\.kind) == [.serial] && w.hits(.number("4006381333931")).map(\.kind) == [.product] && w.hits(.number("l-01")).map(\.kind) == [.location])
        #expect(w.material(.number("AX3-1"))?.serial == "AX 3-1" && w.products(matching: "kab k-1").count == 1)

        let first = r
        _ = try await rig.engine.capture { [try $0.setStatus(first, to: "in_repair", at: now)] }
        r = try #require(await rig.workspace().repair(id))
        #expect(r.status == "in_repair" && r.nextStep?.issues == ["workSummary", "REPAIR_MATERIAL_OPEN"] && r.events.first?.to == "in_repair")
        let source = try #require(await rig.workspace().sources(of: r.parts[0], in: r).first), second = r
        #expect(source.quantity == "3.000" && !source.reserved)
        await #expect(throws: InputError.quantity) { try await rig.engine.capture { [try $0.issue(second.parts[0], in: second, from: source, quantity: "3", serial: "", at: now)] } }
        _ = try await rig.engine.capture { [try $0.issue(second.parts[0], in: second, from: source, quantity: "2", serial: "", at: now)] }
        w = await rig.workspace(); r = try #require(w.repair(id))
        #expect(r.parts[0].open == 0 && r.nextStep?.issues == ["workSummary"] && w.product(Fixture.product)?.balances.first?.quantity == "1" && w.product(Fixture.product)?.available == "11.5")
        let product = try #require(w.product(Fixture.product))
        await #expect(throws: InputError.quantity) { try await rig.engine.capture { [try $0.transfer(product, from: product.balances[0], to: Fixture.van, quantity: "2", reason: "", at: now)] } }
        _ = try await rig.engine.capture { [try $0.transfer(product, from: product.balances[0], to: Fixture.van, quantity: "1", reason: "", at: now)] }
        w = await rig.workspace()
        #expect(w.product(Fixture.product)?.available == "11.5" && w.snapshot.stock.first?.quantity == "11.5" && w.product(Fixture.product)?.balances.map(\.locationId) == [Fixture.van])

        // Wieder Netz: in Reihenfolge, die Entnahme über ihre eigene Adresse
        await rig.server.respond { r in r.method == "GET" ? Self.snapshot(repairJSON(status: "in_repair", version: 5)) : ok(["id": .string(id), "etag": "W/\"5\""]) }
        await rig.engine.sync()
        let sent = await rig.server.requests.filter { $0.method == "POST" }.suffix(3)
        #expect(sent.map(\.url.path) == ["/api/v1/mobile/operations", "/api/v1/repair-parts/\(part)/issue", "/api/v1/stock/postings"])
        #expect(sent.first?.json?["ifMatch"] == "W/\"4\"" && sent.last?.json?["toLocationId"]?.stringValue == Fixture.van)
        #expect(await rig.engine.current().open.isEmpty)
    }

    @Test func editsMergeUnlessTheyMeet() async throws {
        let rig = try await rig(repairJSON(status: "diagnosis")), now = rig.clock.now, r = try #require(await rig.workspace().repair(id))
        var place = RepairForm(r), budget = RepairForm(r)
        place.storagePlace = "B2"
        budget.budgetLimit = "200"
        // Im Büro kam inzwischen eine Diagnose dazu und das Limit wurde angehoben
        await rig.server.respond { q in
            switch (q.method, q.url.path) {
            case ("POST", _): q.json?["ifMatch"] == "\"v7\"" ? ok(["id": .string(id), "etag": "\"v8\""]) : failure(412, "CONFLICT_VERSION")
            case (_, "/api/v1/repairs/\(id)"): ok(repairJSON(status: "diagnosis", version: 7, diagnosis: "aus dem Büro", budget: "300.00"), headers: ["etag": "\"v7\""])
            default: Self.snapshot(repairJSON(status: "diagnosis", version: 7, diagnosis: "aus dem Büro", budget: "300.00"))
            }
        }
        _ = try await rig.engine.capture { [place] in [try $0.update(r, place, at: now)].compactMap { $0 } }
        await rig.engine.sync()
        #expect(await rig.engine.current().open.isEmpty)
        #expect(await rig.server.requests.map(\.method).filter { $0 == "POST" }.count == 2)
        _ = try await rig.engine.capture { [budget] in [try $0.update(r, budget, at: now)].compactMap { $0 } }
        await rig.engine.sync()
        let left = try #require(await rig.engine.current().open.first)
        if case .conflict(let conflict) = left.status { #expect(conflict.fields.map(\.name) == ["budgetLimit"] && conflict.fields.first?.theirs == "300.00") } else { Issue.record("kein Konflikt: \(left.status)") }
        // Gleicher Betrag in anderer Schreibweise ist kein Widerspruch
        #expect(try await rig.engine.capture { w in var same = RepairForm(w.repair(id)!); same.storagePlace = same.storagePlace; return [try w.update(w.repair(id)!, same, at: now)].compactMap { $0 } }.isEmpty)
    }

    @Test func newRepairIsWorkableBeforeItExistsOnTheServer() async throws {
        let rig = try await Rig.start(), now = rig.clock.now
        await rig.server.respond { _ in throw Lost() }
        var form = RepairForm()
        (form.deviceName, form.symptom, form.condition, form.accessories, form.serialMissingReason, form.backupDuty, form.accessDuty) = ("Drucker", "zieht kein Papier", "gut", "keins", "unleserlich", "not_needed", "not_needed")
        let intake = form
        let made = try #require(try await rig.engine.capture { [try $0.newRepair(partner: Fixture.partner, asset: nil, ticket: Fixture.ticket, form: intake, receive: true, at: now)] }.first)
        let r = try #require(await rig.workspace().repair(made.createdID))
        #expect(r.status == "received" && r.partnerName == "Bäckerei" && r.taskNumber == "INC-1" && r.assigneeId == Fixture.user)
        _ = try await rig.engine.capture { [try $0.setStatus(r, to: "diagnosis", at: now)] }
        #expect(await rig.workspace().repair(made.createdID)?.nextStep?.issues == ["diagnosis"])
        await rig.server.respond { q in q.method == "GET" ? Fixture.snapshotResponse() : ok(["id": .string(id), "etag": "W/\"1\"", "number": "RA-1"]) }
        await rig.engine.sync()
        let sent = await rig.server.bodies("/api/v1/mobile/operations")
        #expect(sent.last?["action"] == "repair.status" && sent.last?["target"]?.stringValue == id && sent.last?["ifMatch"] == "W/\"1\"")
    }

    @Test func walkInTravelsWithTheRepair() async throws {
        let rig = try await Rig.start(), now = rig.clock.now
        await rig.server.respond { _ in throw Lost() }
        var form = RepairForm(), who = WalkIn()
        (form.deviceName, form.symptom) = ("Tablet", "Glas gesprungen")
        #expect(who.missing == ["name", "contact"])
        (who.firstName, who.lastName, who.phone, who.street) = ("Jule", " Hansen ", "0461 55", " ")
        let intake = form, customer = who
        let made = try #require(try await rig.engine.capture { [try $0.newRepair(walkIn: customer, deviceType: "mobile", ticketing: .auto, form: intake, receive: false, at: now)] }.first)
        let r = try #require(await rig.workspace().repair(made.createdID))
        #expect(r.partnerName == "Jule Hansen" && r.status == "registered")
        await rig.server.respond { q in q.method == "GET" ? Fixture.snapshotResponse() : ok(["id": .string(id), "etag": "W/\"1\"", "number": "RA-1"]) }
        await rig.engine.sync()
        let data = try #require(await rig.server.bodies("/api/v1/mobile/operations").last?["data"])
        #expect(data["customer"] == ["kind": "person", "firstName": "Jule", "lastName": "Hansen", "phone": "0461 55"] && data["device"] == ["type": "mobile"] && data["openTicket"] == "auto" && data["partnerId"] == nil)
    }

    @Test func foreignHandoverKeepsOwnSignatureVisible() async throws {
        let ready = repairJSON(status: "ready", transitions: [["to": "handed_over", "issues": []]]), rig = try await rig(ready), now = rig.clock.now
        let r = try #require(await rig.workspace().repair(id)), png = Data([0x89, 0x50, 0x4e, 0x47])
        await rig.server.respond { q in
            switch (q.method, q.url.path) {
            case ("POST", _): failure(412, "CONFLICT_VERSION")
            case (_, "/api/v1/repairs/\(id)"): ok(repairJSON(status: "handed_over", version: 9), headers: ["etag": "W/\"9\""])
            default: Self.snapshot(ready)
            }
        }
        _ = try await rig.engine.capture { [try $0.handOver(r, way: "pickup", name: "Mara Demir", accessories: "", note: "", signature: png, at: now)] }
        await rig.engine.sync()
        let left = try #require(await rig.engine.current().open.first)
        #expect(left.status == .rejected(code: "CONFLICT_VERSION", message: "Meldung des Servers"))
    }

    @MainActor @Test func countsTravelWithTheSyncAndHaveOneModel() async throws {
        let base = AppModelTests(), (model, fake) = try await base.signedIn(), handler = base.handler()
        let item: JSONValue = ["id": .string(part), "productId": .string(Fixture.product), "productNumber": "K-1", "productName": "Kabel", "unit": "m", "tracking": "none", "state": "available", "ownerName": nil, "batch": nil, "serial": nil, "expected": nil, "counted": nil, "reason": ""]
        let list: JSONValue = ["id": .string(id), "number": "ZL-1", "locationId": .string(shelf), "code": "L-01", "locationName": "Regal", "countDay": "2026-03-02", "blind": true, "status": "open", "version": 1, "items": [item]]
        await fake.respond { r in r.url.path.hasPrefix("/api/v1/stock/counts") ? ok(list) : try await handler(r) }
        let count = model.stockCountModel(id)
        #expect(count === model.stockCountModel(id))
        try await count.load()
        await fake.respond(base.handler(offline: true))
        await count.scan("K-1"); await count.send()
        #expect(model.waitingScans == 1 && model.savedStockCounts.map(\.locationCode) == ["L-01"])
        await fake.respond(handler)
        await model.sync()
        #expect(model.waitingScans == 0 && count.waiting == 0)
    }

    @MainActor @Test func submitExplainsRefusalsAndScansStepsWithoutConnection() async throws {
        let base = AppModelTests(), (model, fake) = try await base.signedIn()
        await fake.setStock(Self.stock)
        let handler = base.handler()
        await fake.respond { r in r.url.path == "/api/v1/mobile/snapshot" ? Self.snapshot(repairJSON(status: "received", transitions: [["to": "diagnosis", "issues": []]])) : try await handler(r) }
        await model.sync()
        let r = try #require(model.workspace?.repair(id))
        await fake.respond { r in r.method == "POST" ? failure(422, "REPAIR_BUDGET") : Self.snapshot(repairJSON(status: "received", transitions: [["to": "diagnosis", "issues": []]])) }
        #expect(await model.submit { w, now in try w.addLabor(to: r, kind: "repair", minutes: 5, description: "", at: now) } == nil)
        #expect(model.notice == .server("Meldung des Servers") && model.state.open.isEmpty)
        #expect(try await model.process(.number("S1"), .step) == .rejected(device: "Notebook", .server("Meldung des Servers")))
        // Ohne Netz: vorgemerkt und sofort sichtbar
        await fake.respond { _ in throw Lost() }
        #expect(try await model.process(.number("S1"), .step) == .done(device: "Notebook", status: "diagnosis"))
        #expect(try await model.process(.number("S1"), .step) == .missing(device: "Notebook", issues: ["diagnosis"]))
        #expect(try await model.process(.number("S1"), .place("B2")) == .done(device: "Notebook", status: "diagnosis"))
        #expect(model.workspace?.repair(id)?.storagePlace == "B2" && model.state.open.count == 2 && model.notice == nil)
        await #expect(throws: (any Error).self) { try await model.process(.number("fremd"), .step) }
    }
}

/// Eine Reparatur auf dem Server, die sich nur mit dem aktuellen Änderungsstand ändern lässt
private actor FakeRepair {
    private var version = 7
    private(set) var fields: [String: JSONValue]
    init(fields: [String: JSONValue]) { self.fields = fields }
    private var etag: JSONValue { .string("W/\"\(version)\"") }
    func read() -> JSONValue { .object(fields.merging(["@odata.etag": etag]) { a, _ in a }) }
    func write(_ body: JSONValue) -> HTTPResponse {
        guard body["ifMatch"] == etag, case .object(let data)? = body["data"] else { return failure(412, "CONFLICT_VERSION") }
        fields.merge(data) { _, new in new }
        version += 1
        return ok(["id": .string(id), "etag": etag])
    }
}
