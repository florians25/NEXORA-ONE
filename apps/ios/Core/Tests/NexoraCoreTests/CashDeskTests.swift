import Foundation
import Testing
@testable import NexoraCore

private let R = "00000000-0000-4000-8000-0000000000a1"
private func product(_ n: Int) -> CashProduct { CashProduct(id: "00000000-0000-4000-8000-0000000000c\(n)", number: "P-\(n)", name: "Artikel \(n)", unit: "Stück", gtin: nil, serial: false, available: "3.000", gross: "9.40") }
private func sale(paid: String = #"[{"method":"cash","amount":"40.00"}]"#) throws -> CashReceipt {
    try Wire.decoder().decode(CashReceipt.self, from: Data(#"""
    {"id":"b1","number":15,"kind":"sale","training":false,"gross":"40.00","change":null,"partnerName":"","invoiceNumber":"RE-1","voidable":true,"returnable":true,"email":"kunde@example.com","registerCode":"K2","tse":{"state":"signed"},
     "lines":[{"position":1,"name":"Kabel","quantity":"3.000","unit":"Stück","gross":"10.00","left":"2.500","serials":[]},{"position":2,"name":"Notebook","quantity":"2.000","unit":"Stück","gross":"30.00","left":"2.000","serials":["SN-1","SN-2"]},{"position":3,"name":"Schon zurück","quantity":"1.000","unit":"Stück","gross":"0.00","left":"0.000","serials":[]}],
     "payments":\#(paid)}
    """#.utf8))
}

@Suite struct CashDeskTests {
    @Test func tenderKnowsChangeMissingAndSplit() {
        var t = CashTender(way: .cash, due: "18.80")
        #expect(t.isReady && t.change == "0" && t.tendered == nil)
        t.given = "15"
        #expect(!t.isReady && t.missing == "3.8")
        t.given = "20"
        #expect(t.isReady && t.change == "1.2" && t.missing == nil && t.tendered == "20" && t.cardPart == nil)
        t.way = .split
        #expect(!t.isReady && t.cashPart == nil)
        // Nur Bargeld eingetippt: Der Rest geht auf die Karte
        t.given = "8,5"
        #expect(t.cardPart == "10.3" && t.cashPart == "8.5" && t.change == "0" && t.isReady)
        (t.given, t.card) = ("20", "10,30")
        #expect(t.cardPart == "10.30" && t.cashPart == "8.5" && t.change == "11.5" && t.method == .cash)
        for wrong in ["18,80", "0", "20", "x"] { t.card = wrong; #expect(t.cardPart == nil && !t.isReady) }
        t.way = .card
        #expect(t.isReady && t.method == .card && t.tendered == nil && t.change == nil)
        t.due = nil
        #expect(!t.isReady)
    }

    @Test func notesAddUpAndEntriesStayReadable() {
        #expect(Cash.adding(note: 50, to: "") == "50" && Cash.adding(note: 10, to: "50") == "60" && Cash.adding(note: 5, to: "2,5") == "7,50" && Cash.typed("1234.50") == "1234,50" && Cash.amount(Cash.typed("1234.50")) == "1234.50" && Cash.typed("9.4") == "9,40" && Cash.typed("20.00") == "20")
        var pad = CashKeypad(entry: "12")
        pad.back(); pad.back(); pad.back()
        #expect(pad.entry.isEmpty)
    }

    @Test func periodsFollowTheLocalCalendar() throws {
        // 1. November 2026, 23:30 Uhr UTC ist in Berlin schon Montag, der 2.
        let now = try #require(ISO8601DateFormatter().date(from: "2026-11-01T23:30:00Z"))
        #expect(CashPeriod.today.days(at: now) == ("2026-11-02", "2026-11-02") && CashPeriod.yesterday.days(at: now) == ("2026-11-01", "2026-11-01") && CashPeriod.week.days(at: now) == ("2026-11-02", "2026-11-02") && CashPeriod.month.days(at: now) == ("2026-11-01", "2026-11-02"))
    }

    @Test func splitPaymentIsCashWithACardPart() {
        var cart = CashCart()
        cart.add(product(1)); cart.add(product(2)); cart.discount = .percent("5")
        #expect(cart.lines.allSatisfy { $0.reduction == nil })
        let body = CashOrder.sale(cart, at: R, by: .cash, given: "10", card: "8.80")?.body
        #expect(body?["discount"] == ["percent": "5"] && body?["payment"] == "cash" && body?["card"] == "8.80" && body?["tendered"] == "10")
        #expect(CashOrder.sale(cart, at: R, by: .card, card: "8.80")?.body["card"] == nil)
        #expect(CashOrder.invoice("i1", amount: "20", at: R, by: .cash, card: "5").body["card"] == "5")
    }

    @Test func freePositionsAndOwnPricesGoToTheServer() {
        var cart = CashCart(), free = CashLineForm(unit: "Stück")
        #expect(!free.isReady && free.isFree)
        (free.name, free.price, free.quantity, free.taxClass) = (" Bastelmaterial ", "2,5", "3", .reduced)
        free.save(to: &cart)
        #expect(cart.body?["items"] == [["name": "Bastelmaterial", "gross": "2.5", "taxClass": "reduced", "unit": "Stück", "quantity": "3"]])
        var again = CashLineForm(cart.lines[0])
        #expect(again.isFree && again.name == "Bastelmaterial" && again.price == "2,50")
        (again.price, again.discount, again.unit) = ("3", "10", "")
        again.save(to: &cart)
        #expect(cart.lines.count == 1 && cart.body?["items"] == [["name": "Bastelmaterial", "gross": "3", "taxClass": "reduced", "quantity": "3", "discountPercent": "10"]])

        cart = CashCart()
        cart.add(product(1))
        var form = CashLineForm(cart.lines[0])
        form.save(to: &cart)
        // Nichts geändert: Text und Preis bleiben Sache des Servers
        #expect(cart.body?["items"] == [["productId": .string(product(1).id), "quantity": "1"]])
        (form.name, form.price) = ("Kabel, Vorführware", "5")
        form.save(to: &cart)
        #expect(cart.body?["items"] == [["productId": .string(product(1).id), "quantity": "1", "name": "Kabel, Vorführware", "gross": "5"]] && cart.lines[0].title == "Kabel, Vorführware" && cart.lines[0].each == "5")
        for wrong in ["", "0", "abc"] { form.price = wrong; #expect(!form.isReady) }
        (form.price, form.quantity) = ("5", "0")
        #expect(!form.isReady)
    }

    @Test func discountIsPercentOrAmountPerPositionAndForTheWholeReceipt() throws {
        var cart = CashCart()
        cart.add(product(1)); cart.add(product(2), quantity: 2)
        cart.discount(product(1).id, .percent("10")); cart.discount(product(2).id, .gross("2.00"))
        cart.discount = .gross("5.00")
        #expect(cart.body == ["items": [["productId": .string(product(1).id), "quantity": "1", "discountPercent": "10"], ["productId": .string(product(2).id), "quantity": "2", "discountGross": "2.00"]], "discount": ["gross": "5.00"]])
        // Nie beides zugleich
        cart.discount(product(2).id, .percent("5"))
        #expect(cart.body?["items"] == [["productId": .string(product(1).id), "quantity": "1", "discountPercent": "10"], ["productId": .string(product(2).id), "quantity": "2", "discountPercent": "5"]])
        cart.discount(product(1).id, nil); cart.discount(product(2).id, nil); cart.discount = nil
        #expect(cart.body == ["items": [["productId": .string(product(1).id), "quantity": "1"], ["productId": .string(product(2).id), "quantity": "2"]]])
        // Der Gesamtrabatt gehört nicht zum nächsten Kunden
        cart.discount = .percent("20"); cart.lines = []
        #expect(cart.discount == nil)

        cart.add(product(1)); cart.discount(product(1).id, .gross("1.50"))
        var form = CashLineForm(cart.lines[0])
        #expect(form.discount == "1,50" && form.discountUnit == .euro)
        form.save(to: &cart)
        #expect(cart.lines[0].reduction == .gross("1.50"))
        form.discount = "9,41"; #expect(!form.isReady)
        form.discount = ""; form.save(to: &cart)
        #expect(cart.lines[0].reduction == nil)
    }

    @Test func discountKeypadSwitchesBetweenPercentAndEuro() {
        var form = CashDiscountForm(nil, worth: "18.80")
        #expect(form.unit == .percent && form.value == nil)
        for key in ["1", "2", ",", "5"] { form.press(key) }
        #expect(form.value == .percent("12.5"))
        form.unit = .euro
        #expect(form.value == .gross("12.5"))
        for wrong in [["1", "8", ",", "8", "1"], ["0"], []] { form.clear(); wrong.forEach { form.press($0) }; #expect(form.value == nil && form.isTooHigh == (wrong.count == 5)) }
        form.unit = .percent; form.clear(); for key in ["1", "0", "1"] { form.press(key) }
        #expect(form.isTooHigh && form.value == nil)
        form.back(); #expect(form.value == .percent("10"))
        // Geltender Rabatt steht da, die erste Ziffer ersetzt ihn; Getipptes geht vor
        var known = CashDiscountForm(.gross("5.00"))
        #expect(known.unit == .euro && known.entry == "5,00" && known.value == .gross("5.00"))
        known.press("7"); #expect(known.entry == "7")
        #expect(CashDiscountForm(.gross("5.00"), typed: "3").value == .percent("3"))
    }

    @Test func parkedSalesOfOlderVersionsStillOpen() throws {
        let old = #"[{"register":"r1","shift":"s1","at":"2026-12-29T10:00:00Z","gross":"8.46","cart":{"receipt":"a1","lines":[{"product":{"id":"c1","number":"P-1","name":"Artikel","unit":"Stück","serial":false,"gross":"9.40"},"quantity":1,"serials":[],"discount":"10"}]}}]"#
        let parked = try Wire.decoder().decode([ParkedCash].self, from: Data(old.utf8))
        #expect(parked[0].cart.discount == nil && parked[0].cart.lines[0].reduction == .percent("10"))
        var cart = parked[0].cart
        cart.discount = .gross("2.00"); cart.lines[0].reduction = .gross("1.00")
        #expect(try Wire.decoder().decode(CashCart.self, from: Wire.encoder().encode(cart)) == cart)
    }

    @Test func customersSeeOnlyWhatConcernsThem() throws {
        var cart = CashCart(), notebook = product(2)
        notebook.serial = true
        cart.add(product(1), quantity: 2); cart.add(notebook, serials: ["SN-77"])
        cart.partner = Partner(id: "p1", number: "K-1", name: "Erika Beispiel")
        let preview = try Wire.decoder().decode(CashPreview.self, from: Data(#"{"gross":"25.00","tax":"3.99","discount":"3.20","needsCustomer":false,"lines":[{"item":0,"gross":"10.00","discount":"1.00"},{"item":0,"gross":"6.80","discount":"2.20"},{"item":1,"gross":"8.20","discount":"0.00"}]}"#.utf8))
        #expect(preview.discount(of: 0) == "3.2" && preview.discount(of: 1) == nil && preview.worth(of: 0) == "20" && preview.worth(of: nil) == "28.2")
        let bon = try #require(CustomerBon(cart, preview))
        #expect(bon.lines.map(\.count) == [2, 1] && bon.lines[0].gross == "16.8" && bon.discount == "3.20" && bon.gross == "25.00")
        let shown = String(describing: bon)
        #expect(!shown.contains("Erika") && !shown.contains("SN-77"))
        #expect(CustomerBon(CashCart(), nil) == nil && CustomerBon(cart, nil)?.gross == nil)

        var receipt = try sale()
        (receipt.change, receipt.discount) = ("10.00", "0.00")
        let paid = try #require(CustomerReceipt(receipt, link: "https://example.com/#x"))
        #expect(paid.change == "10.00" && paid.discount == nil && !paid.isPaidBack && paid.link != nil)
        (receipt.kind, receipt.gross) = ("return", "-40.00")
        #expect(CustomerReceipt(receipt)?.gross == "40.00" && CustomerReceipt(receipt)?.isPaidBack == true)
        // Einlagen und Entnahmen gehen den Kunden nichts an
        receipt.kind = "private_out"
        #expect(CustomerReceipt(receipt) == nil)
    }

    @Test func returnTakesOnlyWhatIsLeft() throws {
        var form = CashReturnForm(try sale())
        #expect(form.lines.map(\.position) == [1, 2] && form.payment == .cash && !form.isReady && form.order(at: R) == nil)
        let cable = form.lines[0], notebook = form.lines[1]
        form.step(cable, by: -1); #expect(form.count(cable) == 0)
        form.step(cable, by: 1); #expect(form.estimate == "3.33")
        form.step(cable, by: 5); #expect(form.count(cable) == Decimal(string: "2.5") && form.isFull(cable))
        form.toggle("SN-2", of: notebook); form.toggle("fremd", of: notebook); form.step(notebook, by: 1)
        #expect(form.count(notebook) == 1 && !form.isReady)
        form.reason = " Falsch bestellt "
        form.isDefective = true
        let order = try #require(form.order(at: R))
        #expect(order.action.rawValue == "return" && order.body["reason"] == "Falsch bestellt" && order.body["goods"] == "defective" && order.body["payment"] == "cash")
        #expect(order.body["items"] == [["position": 1, "quantity": "2.5"], ["position": 2, "quantity": "1", "serials": ["SN-2"]]])
        form.takeAll()
        #expect(form.lines.allSatisfy { form.isFull($0) })
        let byCard = try sale(paid: #"[{"method":"card","amount":"40.00"}]"#), split = try sale(paid: #"[{"method":"cash","amount":"10.00"},{"method":"card","amount":"30.00"}]"#)
        #expect(CashReturnForm(byCard).payment == .card && CashReturnForm(split).payment == .cash && byCard.parts.isEmpty && split.parts.count == 2)
    }

    @Test func receiptCodeBelongsToThisRegister() throws {
        #expect(Cash.receiptNumber("K2-15", register: "K2") == 15 && Cash.receiptNumber("k2-15", register: "K2") == 15 && Cash.receiptNumber("K1-15", register: "K2") == nil && Cash.receiptNumber("K2-", register: "K2") == nil && Cash.receiptNumber("K2-1a", register: "K2") == nil)
        let code = try sale().code
        #expect(code == "K2-15" && Cash.isPIN("4711") && !Cash.isPIN("471") && !Cash.isPIN("47a1") && !Cash.isPIN("123456789"))
    }

    @Test func bonCarriesPicturesAndTables() throws {
        let bon = try Wire.decoder().decode(CashBon.self, from: Data(#"""
        {"title":"Bon","lines":[{"logo":"data:image/png;base64,iVBO"},{"rule":true,"double":true},{"cells":["A 19 %","8,40 €"],"bold":true},{"barcode":{"text":"K2-15","widths":[2,1,1,2]}},{"qr":{"size":3,"path":"M0 0h1v1h-1zM2 1h1v1h-1zM9 9h1v1h-1z"},"caption":"TSE-Prüfcode"}]}
        """#.utf8))
        #expect(bon.lines[0].logoData == Data([0x89, 0x50, 0x4E]) && bon.lines[1].double == true && bon.lines[2].cells?.count == 2 && bon.lines[3].barcode?.widths == [2, 1, 1, 2])
        // Felder außerhalb der Fläche zählen nicht
        #expect(bon.lines[4].qr?.modules == [CashBon.Module(x: 0, y: 0), CashBon.Module(x: 2, y: 1)] && bon.lines[4].caption == "TSE-Prüfcode")
    }

    @Test func reportScalesItsBars() throws {
        #expect(CashReport.share("5", of: ["10", "5"]) == 0.5 && CashReport.share("-5", of: ["10", "-5"]) == 0 && CashReport.share("0", of: ["0"]) == 0)
    }

    @Test func requestsUseTheRightPaths() async throws {
        let fake = FakeServer { request in request.url.path.hasSuffix("/mail") ? ok(["status": "recorded", "recipient": "a@example.com"]) : request.url.path.hasSuffix("/pin") && request.method == "GET" ? ok(["set": true]) : HTTPResponse(status: 204, headers: [:], body: Data()) }
        let api = try client(fake), operation = UUID()
        #expect(try await api.mailCashReceipt("b1", to: " a@example.com ", operation: operation) == .recorded)
        #expect(await fake.bodies("/api/v1/cash/receipts/b1/mail").first?["recipient"] == "a@example.com")
        #expect(try await api.hasCashPIN())
        try await api.unlockCash("4711")
        #expect(await fake.bodies("/api/v1/cash/unlock").first?["pin"] == "4711")
    }
}

@MainActor @Suite struct ParkedCashTests {
    @Test func parkedSalesSurviveARestartAndChangeIdentityWithTheShift() async throws {
        let root = temporaryFolder(), store = MemoryCredentials(), (model, fake) = try await AppModelTests().signedIn(root: root, store: store)
        var cart = CashCart()
        cart.add(product(1), quantity: 2)
        cart.partner = Partner(id: Fixture.partner, number: "GP-1", name: "Bäckerei")
        await model.park(CashCart(), at: R, shift: "s1", gross: nil)
        await model.park(cart, at: R, shift: "s1", gross: "18.80")
        let next = AppModel(session: try Session(transport: fake, credentials: store, store: LocalStore(root: root), language: "de"))
        await next.start()
        let found = next.parkedCash(at: R)
        #expect(found.count == 1 && found[0].cart == cart && next.parkedCash(at: "other").isEmpty)
        #expect(await next.resume(found[0], shift: "s1").receipt == cart.receipt && next.parkedCash(at: R).isEmpty)
        await next.park(cart, at: R, shift: "s1", gross: nil)
        let renewed = await next.resume(next.parkedCash(at: R)[0], shift: "s2")
        #expect(renewed.receipt != cart.receipt && renewed.lines == cart.lines && renewed.partner == cart.partner)
    }
}
