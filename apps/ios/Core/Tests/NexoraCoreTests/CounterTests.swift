import Foundation
import Testing
@testable import NexoraCore

private let S = "/api/v1/mobile/counter-sales"
private func product(_ n: Int, _ tracking: Tracking = .none) -> Product { Product(id: "00000000-0000-4000-8000-0000000000c\(n)", number: "P-\(n)", name: "Artikel \(n)", unit: "Stück", tracking: tracking) }
private func result(_ status: String = "issued", reason: JSONValue = nil) -> JSONValue {
    ["invoiceId": "00000000-0000-4000-8000-0000000000d1", "number": "RE-1", "status": .string(status), "orderNumber": "AB-1", "reason": reason, "partnerId": .string(Fixture.partner), "partnerName": "Laufkundschaft", "payment": "card", "totals": ["net": "10.00", "tax": "1.90", "gross": "11.90"], "items": []]
}

@Suite struct CounterTests {
    @Test func saleCountsUpAndNamesWhatIsMissing() throws {
        var sale = SaleDraft()
        #expect(sale.gap == .items && sale.previewBody == nil)
        try sale.add(product(1)); try sale.add(product(1))
        #expect(sale.items.count == 1 && sale.items[0].quantity == "2" && sale.gap == nil)
        sale.items[0].quantity = "1,5"
        try sale.add(product(1))
        #expect(sale.items[0].quantity == "2.5")
        sale.items[0].quantity = "zwei"
        #expect(sale.gap == .quantity && sale.previewBody == nil)
        sale.items[0].quantity = "2,5"
        try sale.add(product(2, .serial))
        #expect(sale.gap == .serials)
        try sale.add(product(2, .serial), serial: "SN-1")
        #expect(throws: InputError.serialRepeated) { try sale.add(product(2, .serial), serial: "sn-1 ") }
        #expect(sale.previewBody?["items"] == [["productId": .string(product(1).id), "quantity": "2.5"], ["productId": .string(product(2).id), "quantity": "1", "serials": ["SN-1"]]])
    }

    @Test func buyerAndPaymentFitTogether() throws {
        var sale = SaleDraft()
        try sale.add(product(1))
        sale.payment = .transfer
        #expect(sale.gap == .transfer)
        sale.buyer = .known
        #expect(sale.gap == .customer)
        sale.partner = Partner(id: Fixture.partner, number: "GP-1", name: "Bäckerei")
        #expect(sale.gap == nil && sale.previewBody?["partnerId"]?.stringValue == Fixture.partner)
        sale.buyer = .new
        #expect(sale.gap == .contact)
        sale.walkIn.lastName = "Probe"; sale.walkIn.phone = "040 5550100"
        // Die Vorschau überträgt keine Kundendaten
        #expect(sale.gap == nil && sale.previewBody?["customer"] == nil && sale.previewBody?["partnerId"] == nil)
        #expect(try sale.body(operation: "x")["customer"]?["lastName"]?.stringValue == "Probe")
        // Bar gibt es nicht
        #expect(SaleDraft.Payment.allCases.map(\.rawValue) == ["card", "transfer"])
    }

    @Test func repairsForTheCounter() async throws {
        let event = { (date: String) -> JSONValue in [["id": "00000000-0000-4000-8000-0000000000e1", "kind": "status", "to": "received", "note": "", "createdBy": "Alex", "createdAt": .string(date)]] }
        func with(_ status: String, _ n: Int, _ events: JSONValue = []) -> JSONValue {
            guard case .object(var r) = repairJSON(status: status) else { return nil }
            r["id"] = .string("00000000-0000-4000-8000-0000000000f\(n)"); r["events"] = events
            return .object(r)
        }
        // 23:30 UTC am Vortag ist in Berlin schon heute
        let rig = try await Rig.start(load: false)
        let answer = Fixture.snapshotResponse(Fixture.snapshot(repairs: [with("ready", 1, event("2026-03-02T07:00:00Z")), with("received", 2, event("2026-03-01T23:30:00Z")), with("diagnosis", 3, event("2026-03-01T10:00:00Z")), with("closed", 4)]))
        await rig.server.respond { _ in answer }
        await rig.engine.sync()
        let lists = await rig.workspace().counterRepairs()
        #expect(lists.ready.map { String($0.id.last!) } == ["1"] && lists.today.map { String($0.id.last!) } == ["2"] && lists.others.map { String($0.id.last!) } == ["3"])
        #expect(await rig.workspace().counterRepairs(search: "gibt es nicht").isEmpty)
    }

    @Test func customersAndTheirOpenWork() async throws {
        let fake = FakeServer { request in
            if request.url.path == "/api/v1/desk/callers" {
                return ok(["value": [
                    ["partnerId": .string(Fixture.partner), "number": "GP-1", "name": "Bäckerei", "phone": "", "walkIn": false, "status": "active", "contact": ["id": "k", "name": "Test Person", "phone": "", "mobile": "0170 5550100", "email": ""], "by": "name"],
                    ["partnerId": .string(Fixture.partner), "number": "GP-1", "name": "Bäckerei", "phone": "", "walkIn": false, "status": "active", "contact": nil, "by": "name"],
                ]])
            }
            if request.url.path.hasSuffix("/labels/repairs") { return HTTPResponse(status: 200, headers: [:], body: Data("%PDF-1".utf8)) }
            return ok(["partner": ["id": .string(Fixture.partner), "number": "GP-1", "name": "Bäckerei", "phone": "", "email": ""], "open": [["id": .string(Fixture.ticket), "number": "INC-1", "title": "WLAN", "status": "new"]], "repairs": nil])
        }
        let api = try client(fake), found = try await api.counterCustomers("bäck")
        #expect(found == [CounterCustomer(id: Fixture.partner, number: "GP-1", name: "Bäckerei", phone: "0170 5550100", contact: "Test Person")])
        let desk = try await api.customerDesk(Fixture.partner)
        #expect(desk.open.map(\.number) == ["INC-1"] && desk.repairs == nil)
        _ = try await api.repairLabel("r1")
        let query = await fake.requests.last?.url.query() ?? ""
        #expect(query.contains("ids=r1") && query.contains("format=62x29"))
    }
}

@MainActor @Suite struct CounterSaleTests {
    @Test func lostAnswerIsRepeatedUnchangedAlsoAfterRestart() async throws {
        let root = temporaryFolder(), store = MemoryCredentials(), (model, fake) = try await AppModelTests().signedIn(root: root, store: store)
        var sale = SaleDraft()
        try sale.add(product(1))
        await fake.respond { _ in throw Lost() }
        #expect(await model.sell(sale) == nil)
        #expect(model.hasUnansweredSale && model.waitingScans == 1 && model.notice == .key("error.offline"))
        // Ein zweiter Verkauf wartet, bis der erste geklärt ist
        #expect(await model.sell(sale) == nil)
        let next = AppModel(session: try Session(transport: fake, credentials: store, store: LocalStore(root: root), language: "de"))
        await next.start()
        #expect(next.hasUnansweredSale)
        await fake.respond { request in request.url.path == S ? ok(result("draft", reason: ["code": "TAX_PERIOD_MISSING", "message": "Gesperrt", "details": []]), status: 201) : ok() }
        let done = await next.repeatSale()
        #expect(done?.isIssued == false && done?.reason?.code == "TAX_PERIOD_MISSING" && !next.hasUnansweredSale)
        let sent = await fake.bodies(S)
        #expect(sent.count == 2 && sent[0] == sent[1] && sent[0]["operationId"]?.stringValue?.count == 36 && sent[0]["payment"] == "card")
    }

    @Test func clearRefusalAllowsANewAttempt() async throws {
        let (model, fake) = try await AppModelTests().signedIn()
        var sale = SaleDraft()
        try sale.add(product(1))
        await fake.respond { request in request.url.path == S ? failure(422, "VALIDATION") : ok() }
        #expect(await model.sell(sale) == nil)
        #expect(!model.hasUnansweredSale && model.notice == .server("Meldung des Servers"))
        await fake.respond { request in request.url.path == S ? failure(502, "BAD") : ok() }
        #expect(await model.sell(sale) == nil)
        #expect(model.hasUnansweredSale)
        await fake.respond { request in request.url.path == S ? ok(result(), status: 201) : ok() }
        #expect(await model.repeatSale()?.isIssued == true)
        let ids = await fake.bodies(S).compactMap { $0["operationId"]?.stringValue }
        #expect(ids.count == 3 && ids[0] != ids[1] && ids[1] == ids[2])
    }
}
