import Foundation
import Testing
@testable import NexoraCore

private let R = "00000000-0000-4000-8000-0000000000a1"
private func product(_ n: Int, serial: Bool = false) -> CashProduct { CashProduct(id: "p\(n)", number: "P-\(n)", name: "Artikel \(n)", unit: "Stück", gtin: nil, serial: serial, available: "3.000", gross: "9.40") }
private func decode<T: Decodable>(_ type: T.Type, _ text: String) throws -> T { try Wire.decoder().decode(T.self, from: Data(text.utf8)) }
private func item(_ position: Int, _ product: String, _ quantity: String) -> String {
    #"{"position":\#(position),"productId":\#(product),"number":"P-1","gtin":"","name":"Artikel 1","ownName":false,"ownPrice":false,"quantity":"\#(quantity)","unit":"Stück","unitGross":"9.40","gross":"9.40","taxClass":null,"discountPercent":null,"discountGross":null,"serials":[],"serial":false,"available":"3.000","location":"A-1"}"#
}
private func slip(_ items: [String], _ more: String = "") throws -> CashSlip {
    // Spätere Angaben gewinnen: so lässt sich jedes Feld überschreiben
    var fields: [String: JSONValue] = [
        "id": "s1", "number": "KZ-7", "status": "open", "partnerId": nil, "customerName": "Laufkunde", "customerNumber": nil, "pickup": false, "note": "", "discountPercent": nil, "discountGross": nil, "gross": "18.80", "seller": "Alex",
        "createdAt": "2027-01-04T09:00:00.000Z", "version": 2, "receiptId": nil, "receipt": nil, "positions": .int(items.count),
    ]
    fields["items"] = try decode(JSONValue.self, "[" + items.joined(separator: ",") + "]")
    if !more.isEmpty, case .object(let other) = try decode(JSONValue.self, more) { fields.merge(other) { _, new in new } }
    return try Wire.decoder().decode(CashSlip.self, from: try Wire.encoder().encode(JSONValue.object(fields)))
}

@Suite struct CashShopTests {
    /// Dieselben Beispiele wie in packages/domain/test/cash.test.ts
    @Test func moneyIsCountedLikeOnTheServer() {
        #expect(Cash.changePieces("48.10").map { [$0.value, $0.count] } == [[2000, 2], [500, 1], [200, 1], [100, 1], [10, 1]])
        #expect(Cash.suggestions(for: "51.90") == ["51.90", "55.00", "60.00", "100.00", "200.00"])
        #expect(Cash.suggestions(for: "20") == ["20.00", "50.00", "100.00", "200.00"])
        #expect(Cash.counted([5000: 2, 50: 3, 1: 7]) == "101.57")
        #expect(Cash.denominations == [50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1])
        // 500er und 200er gibt kein Laden heraus
        #expect(Cash.changePieces("700").map { [$0.value, $0.count] } == [[10000, 7]] && Cash.changePieces("0").isEmpty && Cash.changePieces("-5").isEmpty && Cash.changePieces("0.99").map(\.count) == [1, 2, 1, 2])
        for cent in stride(from: 1, to: 30000, by: 37) {
            let pieces = Cash.changePieces(Cash.euros(cent))
            #expect(Cash.counted(Dictionary(uniqueKeysWithValues: pieces.map { ($0.value, $0.count) })) == Cash.euros(cent))
        }
    }

    @Test func countFormNeedsWholePieces() {
        var form = CashCountForm()
        #expect(form.total == "0.00")
        form.entries = [5000: "2", 50: " 3 ", 1: "7"]
        #expect(form.pieces == [5000: 2, 50: 3, 1: 7] && form.total == "101.57" && form.worth(of: 50) == "1.50")
        form.entries[200] = "1,5"
        #expect(form.pieces == nil && form.total == nil && form.worth(of: 200) == "0.00")
    }

    @Test func voucherCodesAreReadButNotShown() {
        #expect(Cash.voucherCode("9812 3456-7890 1234") == "9812345678901234" && Cash.voucherCode("9712345678901234") == nil && Cash.voucherCode("981234567890123") == nil && Cash.voucherCode("98٣2345678901234") == nil)
        #expect(Cash.voucherHint("9812345678901234") == "… 1234")
        let plan = Cash.redeem([("a", "20.00"), ("b", "50.00")], due: "51.90")
        #expect(plan.used.map(\.amount) == ["20", "31.9"] && plan.used.map(\.left) == ["0", "18.1"] && Quantity.decimal(plan.due) == 0)
        #expect(Cash.redeem([("a", "20.00")], due: "51.90").due == "31.9")
    }

    @Test func cartCarriesVouchersPickupAndSlip() throws {
        var cart = CashCart()
        cart.voucherSales = ["50"]
        #expect(cart.body == ["voucherSales": ["50"]] && !cart.isEmpty)
        cart.vouchers = ["9812345678901234"]
        cart.add(product(1))
        cart.slip = CashCart.Slip(id: "s1", number: "KZ-7", seller: "Alex", gross: "9.40")
        #expect(cart.body?["slipId"] == "s1" && cart.body?["pickup"] == false && cart.body?["vouchers"] == ["9812345678901234"] && cart.body?["items"] != nil)
        (cart.pickup, cart.pickupNote) = (true, "Rampe")
        #expect(cart.body?["pickup"] == true && cart.body?["pickupNote"] == "Rampe")
        // Mit der letzten Position fällt weg, was zur Ware gehörte; der nächste Kunde erbt keinen Gutschein
        cart.lines = []
        #expect(cart.slip == nil && cart.pickup == nil && cart.vouchers != nil)
        cart.voucherSales = nil
        #expect(cart.vouchers == nil && cart.isEmpty && cart.body == nil)
    }

    @Test func couponLowersGoodsOnly() throws {
        #expect(Cash.couponCode("9712 3456-7890 1234") == "9712345678901234" && Cash.couponCode("sommer10") == "SOMMER10")
        #expect(Cash.couponCode("9812345678901234") == nil && Cash.couponCode("412001") == nil && Cash.couponCode("K1") == nil)
        var cart = CashCart()
        cart.add(product(1))
        cart.coupon = "SOMMER10"
        #expect(cart.body?["coupon"] == "SOMMER10")
        cart.lines = []
        #expect(cart.coupon == nil)
        #expect(CashPaper.coupon("c1").path == "/api/v1/cash/coupon-prints/c1/print")
    }

    @Test func orderAndDepositStandAlone() throws {
        var cart = CashCart()
        cart.partner = Partner(id: "b1", number: "1", name: "Probe")
        cart.deposit = CashCart.Deposit(orderId: "o1", number: "AU-1", partnerName: "Probe", gross: "20")
        #expect(cart.body == ["deposit": ["orderId": "o1", "gross": "20"]] && cart.isLocked && !cart.hasGoods)
        cart = CashCart()
        cart.order = CashCart.Order(id: "o1", number: "AU-1", partnerName: "Probe", items: [.init(salesItemId: "i1", quantity: "1", serials: ["SN-1"]), .init(salesItemId: "i2", quantity: "2")])
        #expect(cart.body == ["order": ["orderId": "o1", "items": [["salesItemId": "i1", "quantity": "1", "serials": ["SN-1"]], ["salesItemId": "i2", "quantity": "2"]]]])
        let stored = try Wire.decoder().decode(CashCart.self, from: try Wire.encoder().encode(cart))
        #expect(stored == cart)
    }

    @Test func vouchersCanSettleTheWholeSale() throws {
        let preview = try decode(CashPreview.self, #"{"net":"0","tax":"3.00","gross":"18.80","discount":"0.00","needsCustomer":false,"lines":[{"item":null,"productId":null,"name":"Router","quantity":"1","unit":"Stück","gross":"18.80","discount":"0.00","taxRate":"19"}],"voucherSales":"0.00","redeemed":[{"id":"v","code":"9812345678901234","balance":"20.00","amount":"18.80","left":"1.20"}],"due":"0.00"}"#)
        #expect(preview.payable == "0.00" && preview.others.count == 1 && preview.redeemed?.first?.hint == "… 1234")
        for way in CashTender.Way.allCases {
            let tender = CashTender(way: way, due: preview.payable, given: "50")
            #expect(tender.isSettled && tender.isReady && tender.method == .cash && tender.tendered == nil && tender.cardPart == nil)
        }
        var cart = CashCart()
        cart.order = CashCart.Order(id: "o1", number: "AU-1", partnerName: "Probe", items: [])
        cart.voucherSales = ["10"]
        let bon = try #require(CustomerBon(cart, preview))
        #expect(bon.lines.map(\.title) == ["Router", ""] && bon.lines.map(\.isVoucher) == [false, true] && Set(bon.lines.map(\.id)).count == 2 && bon.gross == "0.00" && bon.redeemed == "18.8")
        #expect(CashOrder.invoice("i1", amount: "20", at: R, by: .cash, vouchers: ["98"]).body == ["invoiceId": "i1", "amount": "20", "payment": "cash", "vouchers": ["98"]])
    }

    @Test func slipBecomesASale() async throws {
        let (model, fake) = try await AppModelTests().signedIn()
        await fake.respond { request in
            request.url.path == "/api/v1/cash/products/p1"
                ? ok(["id": "p1", "number": "P-1", "name": "Patchkabel", "description": "", "unit": "Stück", "kind": "goods", "manufacturer": "", "manufacturerNumber": "", "gtin": "", "group": "", "stocked": true, "serial": false, "active": true, "forShop": true, "gross": "12.00", "available": "3.000", "reserved": "0", "onOrder": "0", "locations": [["code": "A-1", "name": "Regal", "quantity": "3.000"]], "incoming": [["expectedOn": nil, "quantity": "5"]], "components": []])
                : ok()
        }
        var own = try slip([item(1, "\"p1\"", "2.000"), item(2, "\"p1\"", "1.500"), item(3, "\"p2\"", "2.000"), item(4, "null", "1.000")], #"{"pickup":true,"note":"Rampe","discountPercent":"5.0000","partnerId":"b1","customerNumber":"10001","customerName":"Probe"}"#)
        (own.items![0].ownName, own.items![0].name) = (true, "Kabel nach Maß")
        (own.items![1].ownPrice, own.items![1].unitGross) = (true, "8.00")
        (own.items![2].serial, own.items![2].serials, own.items![2].discountPercent) = (true, ["SN-1"], "10.0000")
        own.items![3].taxClass = .reduced
        let cart = try await model.api.cashCart(from: own, isSale: true)
        #expect(cart.lines.count == 4 && Set(cart.lines.map(\.id)).count == 4)
        #expect(cart.lines[0].product.name == "Patchkabel" && cart.lines[0].title == "Kabel nach Maß" && cart.lines[0].price == nil && cart.lines[0].quantity == 2)
        #expect(cart.lines[1].amount == "1.5" && cart.lines[1].price == "8.00" && cart.lines[1].name == nil && cart.lines[1].product.gross == "12.00")
        #expect(cart.lines[2].amount == "2" && cart.needsSerials?.id == "p2" && cart.lines[2].discount == "10")
        #expect(cart.lines[3].isFree && cart.lines[3].taxClass == .reduced && cart.lines[3].price == nil)
        #expect(cart.discount == .percent("5") && cart.partner?.name == "Probe" && cart.slip?.number == "KZ-7" && cart.pickup == true && cart.pickupNote == "Rampe")
        var ready = cart
        ready.setSerials(["SN-1", "SN-2"], of: "p2")
        #expect(ready.needsSerials == nil && ready.lines[2].count == 2)
        // Zum Ändern bleibt der Zettel ein Zettel: keine Pflicht zu Seriennummern
        let edit = try await model.api.cashCart(from: own, isSale: false)
        #expect(edit.needsSerials == nil && edit.slip == nil)
    }

    @Test func slipIsSavedAgainstTheSeenVersion() async throws {
        let (model, fake) = try await AppModelTests().signedIn(), known = try slip([item(1, "\"p1\"", "2.000")])
        await fake.respond { _ in failure(412, "VERSION_CONFLICT") }
        var form = CashSlipForm(known, cart: try await model.api.cashCart(from: known, isSale: false))
        form.hasPickup = true
        let ready = form
        #expect(ready.isReady && ready.customerName == "Laufkunde")
        await #expect(throws: ServerError.self) { _ = try await model.api.save(ready) }
        let sent = try #require(await fake.requests.last)
        #expect(sent.method == "PUT" && sent.url.path == "/api/v1/cash/slips/s1" && sent.headers["if-match"] == "W/\"2\"")
        #expect(sent.json?["pickup"] == true && sent.json?["customerName"] == "Laufkunde" && sent.json?["items"] == [["productId": "p1", "quantity": "2"]])
    }

    @Test func orderIsCollectedWithSerials() throws {
        let order = try decode(CashShopOrder.self, #"{"id":"o1","number":"AU-1","partnerId":"b1","partnerName":"Probe","phone":"","date":"2027-01-04","deliveryDate":null,"gross":"238.00","goods":true,"ready":false,"items":[{"id":"i1","productId":"p1","number":"P-1","name":"Router","unit":"Stück","serial":true,"quantity":"2.000","delivered":"0","open":"2.000","ready":"2.000","onOrder":"0","expectedOn":null},{"id":"i2","productId":"p2","number":"P-2","name":"Kabel","unit":"m","serial":false,"quantity":"3.000","delivered":"0","open":"3.000","ready":"2.500","onOrder":"0.5","expectedOn":"2027-01-10"},{"id":"i3","productId":null,"number":"","name":"Einrichtung","unit":"Std","serial":false,"quantity":"1","delivered":"0","open":"0","ready":"0","onOrder":"0","expectedOn":null}],"advances":[{"id":"a1","number":"RE-1","gross":"100.00","open":"0.00"}]}"#)
        var form = CashCollectForm(order)
        let router = form.items[0], cable = form.items[1]
        #expect(form.items.count == 2 && form.count(router) == 0 && form.isFull(cable) && form.isReady)
        form.toggle("SN-1", of: router); form.toggle("SN-2", of: router); form.toggle("SN-3", of: router)
        #expect(form.serials["i1"] == ["SN-1", "SN-2"])
        form.toggle("SN-1", of: router); form.step(cable, by: -1); form.step(cable, by: 5)
        #expect(form.cart.items == [.init(salesItemId: "i1", quantity: "1", serials: ["SN-2"]), .init(salesItemId: "i2", quantity: "2.5")])
        #expect(order.depositLimit == "138" && order.deposit("138,00")?.gross == "138.00" && order.deposit("138,01") == nil && order.deposit("0") == nil)
    }

    @Test func orderNeedsAName() throws {
        var form = CashOrderForm()
        form.cart.add(product(1, serial: true).withoutSerial, quantity: 2)
        #expect(!form.isReady)
        form.cart.partner = Partner(id: "b1", number: "1", name: "Probe")
        #expect(form.isReady && form.json()["partnerId"] == "b1" && form.json()["deliveryDate"] == nil && form.json()["items"] == [["productId": "p1", "quantity": "2"]])
        (form.isNewCustomer, form.hasDate, form.date) = (true, true, Wire.date("2027-01-04T12:00:00Z")!)
        #expect(!form.isReady)
        (form.walkIn.lastName, form.walkIn.phone) = ("Probe", "0405550000")
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let body = form.json(in: calendar)
        #expect(form.isReady && body["partnerId"] == nil && body["customer"]?["lastName"] == "Probe" && body["deliveryDate"] == "2027-01-04")
    }

    @Test func voucherPaymentsComeBackAsVoucher() throws {
        let base = #""id":"r1","number":4,"kind":"sale","training":false,"partnerName":"","invoiceNumber":"","voidable":true,"tse":{"state":"signed"},"lines":[{"position":1,"name":"Kabel","quantity":"1","unit":"Stück","gross":"10.00","left":"1","serials":[]}]"#
        let used = #""vouchers":[{"id":"v1","position":2,"sold":false,"hint":"… 1234","amount":"10.00","balance":"40.00","expiresOn":"2030-12-31"}]"#
        let receipt = try decode(CashReceipt.self, "{\(base),\(used),\"gross\":\"0.00\",\"total\":\"10.00\",\"payments\":[],\"pickup\":{\"id\":\"a1\",\"number\":\"AB-1\",\"status\":\"open\"},\"slip\":null,\"orderNumber\":null}")
        var form = CashReturnForm(receipt)
        #expect(form.payment == .voucher && receipt.usedVouchers.count == 1 && receipt.soldVouchers.isEmpty && receipt.pickup?.number == "AB-1")
        form.takeAll(); form.reason = "Umtausch"
        #expect(form.order(at: R)?.body["payment"] == "voucher")
        let card = try decode(CashReceipt.self, "{\(base),\"gross\":\"10.00\",\"payments\":[{\"method\":\"card\",\"amount\":\"10.00\"}]}")
        #expect(CashReturnForm(card).payment == .card)
    }

    @Test func offerAndPurchaseAreRead() async throws {
        let offer = try decode(CashProduct.self, #"{"id":"p1","number":"P-1","name":"Kabel","unit":"Stück","gtin":null,"serial":false,"available":"3.000","gross":"5.95","regular":"7.95","until":"2027-01-31"}"#)
        #expect(offer.regular == "7.95" && offer.until == "2027-01-31")
        let bought = try decode(CashPurchase.self, #"{"receiptId":"r1","receipt":"K1-7","registerId":"k1","training":false,"voided":false,"at":"2026-12-31T10:00:00.000Z","position":2,"productId":"p1","number":"P-1","name":"Router","quantity":"1","left":"1","unit":"Stück","gross":"99.00","serials":["SN-1"],"customer":"","invoice":"RE-1","warrantyUntil":"2028-12-31"}"#)
        #expect(bought.id == "r1.2" && bought.isUnderWarranty(on: "2028-12-31") == true && bought.isUnderWarranty(on: "2029-01-01") == false)
        let (model, fake) = try await AppModelTests().signedIn(), before = await fake.requests.count
        // Der Server verlangt zwei Zeichen; vorher fragt die App nicht
        #expect(try await model.api.cashPurchases(" a ").isEmpty)
        #expect(await fake.requests.count == before)
    }

    @Test func priceFormAndEndKeepToTheServer() async throws {
        let (model, fake) = try await AppModelTests().signedIn()
        var form = CashPriceForm()
        (form.gross, form.from, form.to) = ("5,95", Wire.date("2027-01-04T12:00:00Z")!, Wire.date("2027-01-10T12:00:00Z")!)
        #expect(!form.isReady)
        form.product = product(1)
        var calendar = Cash.calendar
        calendar.timeZone = .gmt
        #expect(form.isReady && form.json(in: calendar) == ["productId": "p1", "gross": "5.95", "validFrom": "2027-01-04", "validTo": "2027-01-10", "note": ""])
        form.to = Wire.date("2027-01-01T12:00:00Z")!
        #expect(!form.isReady)
        form.hasEnd = false
        #expect(form.isReady && form.json(in: calendar)?["validTo"] == nil)
        let price = try decode(CashPrice.self, #"{"id":"x1","productId":"p1","number":"P-1","name":"Kabel","gross":"5.95","regular":"7.95","validFrom":"2027-01-04","validTo":null,"status":"active","note":"","createdBy":"Alex","version":3}"#)
        await fake.respond { _ in ok() }
        try await model.api.end(price)
        let sent = try #require(await fake.requests.last)
        #expect(sent.method == "POST" && sent.url.path == "/api/v1/cash/prices/x1/end" && sent.headers["if-match"] == "W/\"3\"")
    }

    @Test func showsPromotionsWithReportAndScanList() async throws {
        let (model, fake) = try await AppModelTests().signedIn()
        let promotion = try decode(CashPromotion.self, #"{"id":"a1","title":"Angebote","validFrom":"2027-01-04","validTo":"2027-01-10","note":"","status":"active","count":1,"version":2,"items":[{"id":"i1","productId":"p1","number":"P-1","plu":"101","name":"Kabel","unit":"Stk","gross":"5.95","regular":"7.95","available":"3.000"}]}"#)
        #expect(promotion.status == .active && promotion.items?.first?.plu == "101")
        // Ohne das Recht auf Einkaufspreise fehlt der Rohertrag
        let report = try decode(CashPromotionReport.self, #"{"beforeFrom":"2026-12-28","beforeTo":"2027-01-03","receipts":2,"totals":{"quantity":"3.000","revenue":"17.85","saved":"6.00","before":"1.000"},"rows":[{"number":"P-1","name":"Kabel","unit":"Stk","quantity":"3.000","before":"1.000","revenue":"17.85"}]}"#)
        #expect(report.totals.margin == nil && report.rows.count == 1)
        await fake.respond { _ in HTTPResponse(status: 200, headers: [:], body: Data("%PDF-1".utf8)) }
        _ = try await model.api.cashScanList(promotion: "a1")
        let sent = try #require(await fake.requests.last)
        #expect(sent.url.path == "/api/v1/cash/scan-list" && sent.url.query?.contains("promotionId=a1") == true && sent.url.query?.contains("format=pdf") == true)
        // Die Kurznummer geht vor: 101 kann auch eine Artikelnummer sein
        var (a, b) = (product(1), product(2))
        (a.number, b.plu) = ("101", "101")
        #expect(CashProduct.only("101", in: [a, b])?.id == b.id)
    }

    @Test func papersAskForTheRightPrint() {
        #expect(CashPaper.gift("r1").path == "/api/v1/cash/receipts/r1/print" && CashPaper.gift("r1").query == ["gift": "1"])
        #expect(CashPaper.slip("s1").path == "/api/v1/cash/slips/s1/print" && CashPaper.pickup("a1").path.contains("/pickups/") && CashPaper.order("o1").path.contains("/orders/") && CashPaper.voucher("v1").path.contains("/vouchers/") && CashPaper.voucher("v1").query.isEmpty)
    }
}
