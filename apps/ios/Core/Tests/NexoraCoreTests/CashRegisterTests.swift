import Foundation
import Testing
@testable import NexoraCore

private let R = "00000000-0000-4000-8000-0000000000a1"
private func product(_ n: Int, serial: Bool = false) -> CashProduct { CashProduct(id: "00000000-0000-4000-8000-0000000000c\(n)", number: "P-\(n)", name: "Artikel \(n)", unit: "Stück", gtin: nil, serial: serial, available: "3.000", gross: "9.40") }
private let receipt: JSONValue = ["id": "00000000-0000-4000-8000-0000000000d1", "number": 3, "kind": "sale", "training": false, "gross": "18.80", "change": "1.20", "partnerName": "", "invoiceNumber": "RE-1", "voidable": true, "tse": ["state": "failed"]]

@Suite struct CashRegisterTests {
    @Test func moneyIsReadAndCountedExactly() {
        #expect(Cash.amount("20,5") == "20.5" && Cash.amount("0") == nil && Cash.amount("0", zero: true) == "0.00" && Cash.amount("-1", zero: true) == nil && Cash.amount("1,234") == nil)
        #expect(Cash.change(given: "20", due: "18.80") == "1.2" && Cash.change(given: "18,80", due: "18.80") == "0" && Cash.change(given: "18,79", due: "18.80") == nil && Cash.change(given: "zwanzig", due: "1") == nil)
        #expect(Cash.suggestions(for: "18.80") == ["18.80", "20.00", "50.00", "100.00", "200.00"] && Cash.suggestions(for: "65.21") == ["65.21", "70.00", "80.00", "100.00", "200.00"] && Cash.suggestions(for: "0").isEmpty)
        #expect(Cash.difference(counted: "19,5", expected: "20.50") == "-1" && Cash.difference(counted: "", expected: "1") == nil)
    }

    @Test func cartKeepsOneLinePerProductAndOneIdentity() {
        var cart = CashCart()
        #expect(cart.body == nil && CashOrder.sale(cart, at: R, by: .cash) == nil)
        cart.add(product(1)); cart.add(product(1)); cart.add(product(2, serial: true), serials: ["SN-1", "SN-2"])
        cart.step(product(1).id, by: -5); cart.step(product(1).id, by: 2)
        #expect(cart.lines.map(\.count) == [3, 2])
        #expect(cart.body?["items"] == [["productId": .string(product(1).id), "quantity": "3"], ["productId": .string(product(2).id), "quantity": "2", "serials": ["SN-1", "SN-2"]]])
        cart.partner = Partner(id: Fixture.partner, number: "GP-1", name: "Bäckerei")
        let order = CashOrder.sale(cart, at: R, by: .cash, given: "50.00")
        #expect(order?.receipt == cart.receipt && order?.body["tendered"] == "50.00" && order?.body["partnerId"]?.stringValue == Fixture.partner)
        // Bei Karte gibt es kein Rückgeld
        #expect(CashOrder.sale(cart, at: R, by: .card, given: "50.00")?.body["tendered"] == nil)
        // Ohne Exemplar verschwindet die Zeile
        cart.add(product(2, serial: true), serials: [])
        #expect(cart.lines.count == 1)
    }

    @Test func keypadAcceptsOnlyWhatMakesSense() {
        func typed(_ keys: String...) -> CashKeypad { var pad = CashKeypad(); keys.forEach { pad.press($0) }; return pad }
        #expect(typed("0", "0", "5").entry == "5" && typed("00").entry == "0" && typed(",", "5").entry == "0,5" && typed("1", ",", "2", "3", "4", ",").entry == "1,23" && typed("1", ",", "5", "00").entry == "1,5")
        #expect(typed("1", "2", "3", "4", "5", "6", "7", "8").entry == "1234567")
        #expect(typed("1", "0").discount == "10" && typed("2", ",").discount == "2" && typed("2", ",", "5").discount == "2.5" && typed("0").discount == "" && typed("1", "0", "1").discount == nil && typed().discount == nil)
        var pad = typed("3")
        pad.multiply()
        #expect(pad.times == 3 && pad.entry.isEmpty && !pad.canMultiply && !typed("0").canMultiply && !typed("1", ",").canMultiply)
        pad.clear()
        #expect(pad.isEmpty)
    }

    @Test func quantityAndDiscountGoToTheServer() {
        var cart = CashCart()
        cart.add(product(1), quantity: 3); cart.add(product(1), quantity: 2); cart.discount(product(1).id, .percent("10"))
        #expect(cart.body?["items"] == [["productId": .string(product(1).id), "quantity": "5", "discountPercent": "10"]])
        cart.discount(product(1).id, nil)
        #expect(cart.body?["items"] == [["productId": .string(product(1).id), "quantity": "5"]])
        #expect(CashProduct.only("p-2", in: [product(1), product(2)])?.id == product(2).id && CashProduct.only("P", in: [product(1), product(2)]) == nil && CashProduct.only("x", in: [product(1)]) != nil)
    }

    @Test func productsWithoutGroupComeLast() async throws {
        let fake = FakeServer { _ in HTTPResponse(status: 200, headers: [:], body: Data(#"{"value":[{"id":"g1","name":"Zubehör"}],"ungrouped":true}"#.utf8)) }
        #expect(try await client(fake).cashProductGroups().map(\.id) == ["g1", CashGroup.none])
    }

    @Test func aPackageShowsOneSum() throws {
        let preview = try Wire.decoder().decode(CashPreview.self, from: Data(#"{"net":"25.00","tax":"4.75","gross":"29.75","needsCustomer":false,"lines":[{"item":0,"gross":"10.25"},{"item":1,"gross":"9.50"},{"item":1,"gross":"10.00"}]}"#.utf8))
        #expect(preview.gross(of: 0) == "10.25" && Quantity.decimal(preview.gross(of: 1)) == Decimal(string: "19.5"))
    }

    @Test func paperKnowsItsFormat() async throws {
        let fake = FakeServer { _ in HTTPResponse(status: 200, headers: [:], body: Data("%PDF-1".utf8)) }, api = try client(fake)
        _ = try await api.cashBonRaw(.receipt("b1", copy: true), narrow: true, drawer: true)
        let raw = await fake.requests.last?.url
        #expect(raw?.path == "/api/v1/cash/receipts/b1/print")
        for part in ["format=escpos", "width=58", "drawer=1", "copy=1"] { #expect(raw?.query()?.contains(part) == true) }
        _ = try await api.cashBonPDF(.shift("s1"))
        #expect(await fake.requests.last?.url.path == "/api/v1/cash/shifts/s1/print")
    }
}

@MainActor @Suite struct CashOrderTests {
    @Test func lostAnswerIsRepeatedWithTheSameReceipt() async throws {
        let root = temporaryFolder(), store = MemoryCredentials(), (model, fake) = try await AppModelTests().signedIn(root: root, store: store)
        var cart = CashCart()
        cart.add(product(1))
        let order = try #require(CashOrder.sale(cart, at: R, by: .cash, given: "20")), path = "/api/v1/cash/registers/\(R)/receipts/\(cart.receipt)/sale"
        await fake.respond { _ in throw Lost() }
        #expect(await model.book(order) == nil && model.hasUnansweredCash)
        // Kein zweiter Auftrag, solange der erste ungeklärt ist
        #expect(await model.book(.movement(.expense, amount: "5", note: "", at: R)) == nil)
        let next = AppModel(session: try Session(transport: fake, credentials: store, store: LocalStore(root: root), language: "de"))
        await next.start()
        #expect(next.hasUnansweredCash)
        await fake.respond { request in request.url.path == path ? ok(receipt) : ok() }
        let done = await next.repeatCash()
        #expect(done?.number == 3 && done?.change == "1.20" && done?.isUnsigned == true && !next.hasUnansweredCash)
        let sent = await fake.bodies(path)
        #expect(sent.count == 2 && sent[0] == sent[1])
    }

    @Test func refusalFreesTheRegisterButOverloadDoesNot() async throws {
        let (model, fake) = try await AppModelTests().signedIn(), order = CashOrder.void("b1", reason: "Vertippt", defective: false, at: R)
        await fake.respond { request in request.url.path.hasSuffix("/void") ? failure(429, "TOO_MANY") : ok() }
        #expect(await model.book(order) == nil && model.hasUnansweredCash)
        await fake.respond { request in request.url.path.hasSuffix("/void") ? failure(409, "CASH_SHIFT_CLOSED") : ok() }
        #expect(await model.repeatCash() == nil && !model.hasUnansweredCash && model.notice == .server("Meldung des Servers"))
    }
}
