import Foundation

// Ladenalltag rund um die Kasse: Artikelauskunft, Kaufzettel, Kundenbestellung, Warenausgabe und Gutscheine.
// Gerechnet und gebucht wird auf dem Server.

/// Artikelauskunft mit Bestand je Lagerplatz und erwartetem Zulauf
public struct CashProductInfo: Decodable, Sendable, Equatable, Identifiable {
    public struct Location: Decodable, Sendable, Equatable, Identifiable { public var code: String; public var name: String; public var quantity: String; public var id: String { code } }
    public struct Incoming: Decodable, Sendable, Equatable { public var expectedOn: String?; public var quantity: String }
    public struct Component: Decodable, Sendable, Equatable { public var number: String; public var name: String; public var quantity: String; public var unit: String }
    public var id: ObjectID; public var number: String; public var name: String; public var description: String; public var unit: String
    public var manufacturer: String; public var manufacturerNumber: String; public var gtin: String; public var group: String
    /// Kurznummer für die Kasse
    public var plu: String?
    public var stocked: Bool; public var serial: Bool; public var active: Bool
    /// An der Kasse verkäuflich
    public var forShop: Bool
    public var gross: String; public var available: String?; public var reserved: String?; public var onOrder: String?
    /// Aktion: Normalpreis und letzter Tag
    public var regular: String?; public var until: String?
    /// Herstellergarantie laut Artikelstamm
    public var warrantyMonths: Int?
    public struct Alternative: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var number: String; public var name: String; public var unit: String; public var available: String?; public var gross: String }
    /// Ähnliche Artikel, die am Lager sind
    public var alternatives: [Alternative]?
    public var locations: [Location]; public var incoming: [Incoming]; public var components: [Component]
    /// Derselbe Artikel für den Bon
    public var product: CashProduct { CashProduct(id: id, number: number, name: name, unit: unit, gtin: gtin.isEmpty ? nil : gtin, serial: serial, available: available, gross: gross, regular: regular, until: until, plu: plu) }
}
extension CashProductInfo.Alternative {
    public var product: CashProduct { CashProduct(id: id, number: number, name: name, unit: unit, serial: false, available: available, gross: gross) }
}

extension CashProduct {
    /// Für Kaufzettel und Bestellung: Die Seriennummer steht erst fest, wenn die Ware herausgeht.
    public var withoutSerial: CashProduct { var copy = self; copy.serial = false; return copy }
}

/// Preise eines Warenkorbs, auch für Ware, die gerade nicht da ist
public struct CashQuote: Decodable, Sendable, Equatable {
    public struct Stock: Decodable, Sendable, Equatable { public var item: Int; public var available: String; public var enough: Bool }
    public var lines: [CashPreview.Line]; public var gross: String; public var discount: String; public var stock: [Stock]
    public func short(_ item: Int) -> Stock? { stock.first { $0.item == item && !$0.enough } }
    public var preview: CashPreview { CashPreview(gross: gross, tax: "", needsCustomer: false, lines: lines, discount: discount) }
}

/// Kaufzettel vom Verkäuferplatz; bezahlt wird an der Kasse. Die Liste nennt keine Positionen.
public struct CashSlip: Decodable, Sendable, Equatable, Identifiable {
    public enum Status: String, Decodable, Sendable, CaseIterable { case open, paid, cancelled }
    public struct Item: Decodable, Sendable, Equatable, Identifiable {
        public var position: Int; public var productId: ObjectID?; public var number: String; public var gtin: String; public var name: String; public var ownName: Bool; public var ownPrice: Bool
        public var quantity: String; public var unit: String; public var unitGross: String; public var gross: String; public var taxClass: CashCart.TaxClass?
        public var discountPercent: String?; public var discountGross: String?; public var serials: [String]; public var serial: Bool; public var available: String?; public var location: String
        public var id: Int { position }
    }
    public var id: ObjectID; public var number: String; public var status: Status; public var partnerId: ObjectID?; public var customerName: String; public var customerNumber: String?
    public var pickup: Bool; public var note: String; public var discountPercent: String?; public var discountGross: String?; public var gross: String; public var seller: String
    public var createdAt: Date; public var version: Int; public var receiptId: ObjectID?; public var receipt: String?; public var positions: Int
    public var items: [Item]?
}

/// Bezahlte Ware, die die Warenausgabe gegen Abholschein herausgibt
public struct CashPickup: Decodable, Sendable, Equatable, Identifiable {
    public enum Status: String, Decodable, Sendable, CaseIterable { case open, done, cancelled }
    public struct Item: Decodable, Sendable, Equatable, Identifiable {
        public var position: Int; public var number: String; public var gtin: String; public var name: String; public var quantity: String; public var unit: String; public var serials: [String]; public var location: String
        public var id: Int { position }
    }
    public var id: ObjectID; public var number: String; public var status: Status; public var receiptId: ObjectID; public var receipt: String; public var training: Bool
    public var customerName: String; public var note: String; public var collectedBy: String; public var doneAt: Date?; public var doneBy: String; public var createdBy: String; public var createdAt: Date; public var version: Int
    public var items: [Item]?
}

/// Ware, die für einen Kunden bestellt ist
public struct CashShopOrder: Decodable, Sendable, Equatable, Identifiable {
    public struct Item: Decodable, Sendable, Equatable, Identifiable {
        public var id: ObjectID; public var productId: ObjectID?; public var number: String; public var name: String; public var unit: String; public var serial: Bool; public var quantity: String; public var delivered: String
        /// Noch zu liefern; davon jetzt da; noch beim Lieferanten
        public var open: String; public var ready: String; public var onOrder: String; public var expectedOn: String?
    }
    public struct Advance: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var number: String; public var gross: String; public var open: String }
    public var id: ObjectID; public var number: String; public var partnerId: ObjectID; public var partnerName: String; public var phone: String; public var date: String; public var deliveryDate: String?
    public var gross: String
    /// Es ist noch Ware zu liefern; alles davon liegt bereit
    public var goods: Bool; public var ready: Bool
    public var items: [Item]?; public var advances: [Advance]?
}

public struct CashVoucher: Decodable, Sendable, Equatable, Identifiable {
    public enum Status: String, Decodable, Sendable, CaseIterable { case active, empty, expired, blocked }
    public struct Entry: Decodable, Sendable, Equatable { public var receiptId: ObjectID; public var receipt: String; public var kind: String; public var at: Date; public var amount: String; public var `operator`: String }
    public var id: ObjectID; public var hint: String; public var training: Bool; public var origin: String; public var amount: String; public var balance: String; public var expiresOn: String; public var blocked: Bool; public var note: String
    public var version: Int; public var createdAt: Date; public var receipt: String; public var receiptId: ObjectID; public var status: Status
    public var entries: [Entry]?
}

/// Verkaufte Position zu einer Suche ohne Bon: Seriennummer, Artikel, Kunde, Beleg, Datum oder Betrag
public struct CashPurchase: Decodable, Sendable, Equatable, Identifiable {
    public var receiptId: ObjectID; public var receipt: String; public var registerId: ObjectID; public var training: Bool; public var voided: Bool; public var at: Date; public var position: Int
    public var productId: ObjectID?; public var number: String; public var name: String; public var quantity: String
    /// Noch nicht zurückgenommen
    public var left: String
    public var unit: String; public var gross: String; public var serials: [String]; public var customer: String; public var invoice: String?
    /// Letzter Tag der Herstellergarantie
    public var warrantyUntil: String?
    public var id: String { "\(receiptId).\(position)" }
    /// nil ohne Angabe im Artikelstamm
    public func isUnderWarranty(on day: String) -> Bool? { warrantyUntil.map { $0 >= day } }
}

/// Ladenpreis mit Steuer; mit Enddatum eine Aktion
public struct CashPrice: Decodable, Sendable, Equatable, Identifiable {
    public enum Status: String, Decodable, Sendable, CaseIterable { case active, planned, ended }
    public var id: ObjectID; public var productId: ObjectID; public var number: String; public var name: String; public var gross: String; public var regular: String
    public var validFrom: String; public var validTo: String?; public var status: Status; public var note: String; public var createdBy: String; public var version: Int
}

/// Ladenpreis oder Aktion anlegen
public struct CashPriceForm: Sendable, Equatable {
    public var product: CashProduct?
    public var gross = ""; public var note = ""
    public var from = Date(); public var hasEnd = true; public var to = Date()
    public init(_ product: CashProduct? = nil) { self.product = product }
    public var isReady: Bool { product != nil && Cash.amount(gross) != nil && note.count <= 200 && (!hasEnd || Cash.day(to) >= Cash.day(from)) }
    func json(in calendar: Calendar = Cash.calendar) -> JSONValue? {
        guard let product, let amount = Cash.amount(gross) else { return nil }
        var out: [String: JSONValue] = ["productId": .string(product.id), "gross": .string(amount), "validFrom": .string(Cash.day(from, in: calendar)), "note": .string(note.trimmingCharacters(in: .whitespacesAndNewlines))]
        if hasEnd { out["validTo"] = .string(Cash.day(to, in: calendar)) }
        return .object(out)
    }
}

/// Aktion mit Zeitraum und Artikeln; die Liste nennt keine Artikel. Gepflegt wird sie am Rechner.
public struct CashPromotion: Decodable, Sendable, Equatable, Identifiable {
    public enum Status: String, Decodable, Sendable, CaseIterable { case active, planned, draft, ended }
    public struct Item: Decodable, Sendable, Equatable, Identifiable {
        public var id: ObjectID; public var productId: ObjectID; public var number: String; public var plu: String; public var name: String; public var unit: String
        public var gross: String; public var regular: String; public var available: String?
    }
    public var id: ObjectID; public var title: String; public var validFrom: String; public var validTo: String; public var note: String; public var status: Status; public var count: Int
    public var items: [Item]?
}

/// Angebotsbericht einer Aktion. Rückgaben sind abgezogen, Übungen zählen nicht.
public struct CashPromotionReport: Decodable, Sendable, Equatable {
    /// Der Rohertrag fehlt ohne das Recht auf Einkaufspreise.
    public struct Totals: Decodable, Sendable, Equatable { public var quantity: String; public var revenue: String; public var saved: String; public var margin: String? }
    public struct Row: Decodable, Sendable, Equatable, Identifiable {
        public var number: String; public var name: String; public var unit: String; public var quantity: String; public var before: String; public var revenue: String
        public var id: String { number }
    }
    public var beforeFrom: String; public var beforeTo: String; public var receipts: Int; public var totals: Totals; public var rows: [Row]
}

/// Coupon oder Werbetext auf dem Kassenbon; gepflegt wird er am Rechner
public struct CashCoupon: Decodable, Sendable, Equatable, Identifiable {
    public enum Status: String, Decodable, Sendable, CaseIterable { case active, planned, ended, blocked }
    public enum Kind: String, Decodable, Sendable { case advert, coupon }
    public var id: ObjectID; public var kind: Kind; public var title: String; public var text: String; public var percent: String?; public var amount: String?; public var minimum: String; public var group: String; public var excludesReduced: Bool
    public var code: String?; public var validDays: Int?; public var validTo: String?; public var printFrom: String?; public var printTo: String?
    public var status: Status; public var state: Status; public var printed: Int; public var used: Int; public var granted: String; public var revenue: String
}

/// Wozu ein gescannter Code gehört
public struct CashHit: Decodable, Sendable, Equatable {
    public enum Kind: String, Decodable, Sendable { case slip, pickup, voucher, coupon, receipt, order, product }
    public var type: Kind; public var id: ObjectID
}

// Geld zählen. Dieselben Regeln wie packages/domain/src/cash.ts; die Tests prüfen dieselben Beispiele.
public struct CashPieces: Sendable, Equatable, Identifiable {
    /// Wert in Cent
    public var value: Int; public var count: Int
    public var id: Int { value }
    public init(value: Int, count: Int) { (self.value, self.count) = (value, count) }
}

extension Cash {
    /// Scheine und Münzen in Cent, absteigend
    public static let denominations = [50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1]
    private static func cents(_ amount: String) -> Int? {
        guard var value = Quantity.decimal(amount).map({ $0 * 100 }), value >= 0, value < 1_000_000_000_000 else { return nil }
        var whole = Decimal()
        NSDecimalRound(&whole, &value, 0, .down)
        return NSDecimalNumber(decimal: whole).intValue
    }
    public static func euros(_ cent: Int) -> String { "\(cent / 100).\(cent % 100 < 10 ? "0" : "")\(cent % 100)" }
    /// Summe eines Zählprotokolls; die Schlüssel sind Centwerte
    public static func counted(_ pieces: [Int: Int]) -> String { euros(pieces.reduce(0) { $0 + $1.key * $1.value }) }
    /// Rückgeld in möglichst wenigen Scheinen und Münzen; 500er und 200er gibt kein Laden heraus
    public static func changePieces(_ amount: String) -> [CashPieces] {
        var rest = cents(amount) ?? 0
        return denominations.filter { $0 <= 10000 }.compactMap { value in
            let count = rest / value
            rest -= count * value
            return count > 0 ? CashPieces(value: value, count: count) : nil
        }
    }
    /// Womit Kunden üblicherweise bezahlen: passend, dann der nächste glatte Betrag und die nächsten Scheine
    public static func suggestions(for due: String) -> [String] {
        guard let cent = cents(due), cent > 0 else { return [] }
        var out = [cent]
        for step in [500, 1000, 2000, 5000, 10000, 20000] {
            let next = (cent + step - 1) / step * step
            if next > cent, !out.contains(next) { out.append(next) }
        }
        return out.prefix(5).map(euros)
    }

    /// Code eines Gutscheins ohne Leerzeichen und Striche; nil, wenn es keiner sein kann
    public static func voucherCode(_ input: String) -> String? {
        let code = input.filter { !$0.isWhitespace && $0 != "-" }
        return code.count == 16 && code.hasPrefix("98") && code.allSatisfy { $0.isASCII && $0.isNumber } ? code : nil
    }
    /// Coupon vom Bon (16 Ziffern ab 97) oder ein gemeinsamer Code wie SOMMER10
    public static func couponCode(_ input: String) -> String? {
        let code = input.filter { !$0.isWhitespace && $0 != "-" }, isPlain = code.allSatisfy { $0.isASCII && ($0.isNumber || $0.isLetter) }
        if code.count == 16, code.hasPrefix("97"), code.allSatisfy({ $0.isASCII && $0.isNumber }) { return code }
        return isPlain && (4...16).contains(code.count) && code.first?.isLetter == true ? code.uppercased() : nil
    }
    /// Auf dem Bildschirm stehen nur die letzten vier Ziffern.
    public static func voucherHint(_ code: String) -> String { "… \(code.suffix(4))" }
    /// Guthaben in der Reihenfolge der Eingabe bis zum offenen Betrag, wie der Server es bucht
    public static func redeem(_ vouchers: [(code: String, balance: String)], due: String) -> (used: [CashPreview.Redeemed], due: String) {
        var rest = Quantity.decimal(due) ?? 0
        let used = vouchers.map { voucher in
            let balance = Quantity.decimal(voucher.balance) ?? 0, amount = min(balance, max(0, rest))
            rest -= amount
            return CashPreview.Redeemed(code: voucher.code, balance: voucher.balance, amount: Quantity.string(amount), left: Quantity.string(balance - amount))
        }
        return (used, Quantity.string(rest))
    }
    /// Gewählter Kalendertag als JJJJ-MM-TT
    public static var calendar: Calendar { Calendar(identifier: .gregorian) }
    public static func day(_ date: Date, in calendar: Calendar = calendar) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date), two = { (n: Int) in n < 10 ? "0\(n)" : "\(n)" }
        return "\(c.year ?? 0)-\(two(c.month ?? 1))-\(two(c.day ?? 1))"
    }
}

/// Zählprotokoll beim Abschluss: Stück je Schein und Münze
public struct CashCountForm: Sendable, Equatable {
    /// Getippt, je Centwert
    public var entries: [Int: String] = [:]
    public init() {}
    private func count(_ value: Int) -> Int? {
        let text = (entries[value] ?? "").trimmingCharacters(in: .whitespaces)
        return text.isEmpty ? 0 : text.count <= 5 && text.allSatisfy { $0.isASCII && $0.isNumber } ? Int(text) : nil
    }
    /// nil, solange eine Eingabe keine Stückzahl ist
    public var pieces: [Int: Int]? {
        var out: [Int: Int] = [:]
        for value in Cash.denominations {
            guard let count = count(value) else { return nil }
            if count > 0 { out[value] = count }
        }
        return out
    }
    public var total: String? { pieces.map(Cash.counted) }
    public func worth(of value: Int) -> String { Cash.euros(value * (count(value) ?? 0)) }
}

/// Kaufzettel schreiben oder ändern
public struct CashSlipForm: Sendable, Equatable {
    public var cart = CashCart()
    public var customerName = ""; public var note = ""; public var hasPickup = false
    /// Geänderter Kaufzettel mit dem gesehenen Stand
    public private(set) var known: (id: ObjectID, version: Int)?
    public init() {}
    public init(_ slip: CashSlip, cart: CashCart) {
        (self.cart, customerName, note, hasPickup, known) = (cart, slip.partnerId == nil ? slip.customerName : "", slip.note, slip.pickup, (slip.id, slip.version))
    }
    public var isReady: Bool { !cart.lines.isEmpty && customerName.count <= 200 && note.count <= 500 }
    var json: JSONValue {
        var out = cart.goods
        let name = customerName.trimmingCharacters(in: .whitespacesAndNewlines)
        if cart.partner == nil, !name.isEmpty { out["customerName"] = .string(name) }
        out["pickup"] = .bool(hasPickup)
        out["note"] = .string(note.trimmingCharacters(in: .whitespacesAndNewlines))
        return .object(out)
    }
    public static func == (a: CashSlipForm, b: CashSlipForm) -> Bool {
        a.cart == b.cart && a.customerName == b.customerName && a.note == b.note && a.hasPickup == b.hasPickup && a.known?.id == b.known?.id && a.known?.version == b.known?.version
    }
}

/// Ware für einen Kunden bestellen
public struct CashOrderForm: Sendable, Equatable {
    public var cart = CashCart()
    public var isNewCustomer = false
    public var walkIn = WalkIn()
    public var hasDate = false
    public var date = Date()
    public var note = ""
    public init() {}
    /// Ohne Namen weiß später niemand, für wen die Ware ist.
    public var isReady: Bool { !cart.lines.isEmpty && note.count <= 500 && (isNewCustomer ? walkIn.missing.isEmpty : cart.partner != nil) }
    func json(in calendar: Calendar = Cash.calendar) -> JSONValue {
        var out = cart.goods
        if isNewCustomer { out["partnerId"] = nil; out["customer"] = walkIn.json }
        if hasDate { out["deliveryDate"] = .string(Cash.day(date, in: calendar)) }
        out["note"] = .string(note.trimmingCharacters(in: .whitespacesAndNewlines))
        return .object(out)
    }
}

/// Welche Ware eines Kundenauftrags jetzt herausgeht
public struct CashCollectForm: Sendable, Equatable {
    public let order: CashShopOrder
    public private(set) var picked: [ObjectID: Decimal] = [:]
    public private(set) var serials: [ObjectID: [String]] = [:]
    /// Alles, was da ist; Seriennummern wählt immer eine Person.
    public init(_ order: CashShopOrder) {
        self.order = order
        for item in order.items ?? [] where !item.serial { picked[item.id] = ready(item) }
    }
    public var items: [CashShopOrder.Item] { (order.items ?? []).filter { ready($0) > 0 } }
    public func ready(_ item: CashShopOrder.Item) -> Decimal { Quantity.decimal(item.ready) ?? 0 }
    public func count(_ item: CashShopOrder.Item) -> Decimal { item.serial ? Decimal(serials[item.id]?.count ?? 0) : picked[item.id] ?? 0 }
    public func isFull(_ item: CashShopOrder.Item) -> Bool { count(item) >= ready(item) }
    public mutating func step(_ item: CashShopOrder.Item, by change: Int) { if !item.serial { picked[item.id] = min(ready(item), max(0, count(item) + Decimal(change))) } }
    public mutating func toggle(_ serial: String, of item: CashShopOrder.Item) {
        var chosen = serials[item.id] ?? []
        if let i = chosen.firstIndex(of: serial) { chosen.remove(at: i) } else if !isFull(item) { chosen.append(serial) }
        serials[item.id] = chosen
    }
    /// Auch ohne Ware buchbar: Ein Auftrag kann nur noch Leistungen enthalten, etwa die Einrichtung.
    public var isReady: Bool { items.isEmpty || items.contains { count($0) > 0 } }
    public var cart: CashCart.Order {
        CashCart.Order(id: order.id, number: order.number, partnerName: order.partnerName, items: items.filter { count($0) > 0 }.map {
            CashCart.Order.Item(salesItemId: $0.id, quantity: Quantity.string(count($0)), serials: $0.serial ? serials[$0.id] : nil)
        })
    }
}

extension CashShopOrder {
    /// Mehr Anzahlung als der Auftrag wert ist, lehnt der Server ab.
    public var depositLimit: String {
        let paid = (advances ?? []).compactMap { Quantity.decimal($0.gross) }.reduce(0, +)
        return Quantity.string(max(0, (Quantity.decimal(gross) ?? 0) - paid))
    }
    public func deposit(_ typed: String) -> CashCart.Deposit? {
        guard let amount = Cash.amount(typed), let value = Quantity.decimal(amount), let limit = Quantity.decimal(depositLimit), value <= limit else { return nil }
        return CashCart.Deposit(orderId: id, number: number, partnerName: partnerName, gross: amount)
    }
}

private let C = "/api/v1/cash"
private struct Paged<T: Decodable>: Decodable { var value: [T] }

extension APIClient {
    public func cashScan(_ code: String) async throws -> CashHit { try await get(CashHit.self, "\(C)/scan", query: ["code": code]) }
    public func cashProductInfo(_ id: ObjectID) async throws -> CashProductInfo { try await get(CashProductInfo.self, "\(C)/products/\(id)") }
    public func cashQuote(_ cart: CashCart) async throws -> CashQuote { try await command(CashQuote.self, "POST", "\(C)/quote", .object(cart.goods)) }

    private func shopList<T: Decodable>(_ type: T.Type, _ path: String, _ text: String, _ status: String?) async throws -> [T] {
        var query = ["q": text.trimmingCharacters(in: .whitespaces)]
        query["status"] = status
        return try await get(Paged<T>.self, "\(C)/\(path)", query: query).value
    }
    // Kaufzettel
    public func cashSlips(_ text: String, status: CashSlip.Status?) async throws -> [CashSlip] { try await shopList(CashSlip.self, "slips", text, status?.rawValue) }
    public func cashSlip(_ id: ObjectID) async throws -> CashSlip { try await get(CashSlip.self, "\(C)/slips/\(id)") }
    public func save(_ form: CashSlipForm) async throws -> CashSlip {
        guard let known = form.known else { return try await command(CashSlip.self, "POST", "\(C)/slips", form.json) }
        return try await command(CashSlip.self, "PUT", "\(C)/slips/\(known.id)", version: known.version, form.json)
    }
    public func cancel(_ slip: CashSlip) async throws -> CashSlip { try await command(CashSlip.self, "POST", "\(C)/slips/\(slip.id)/cancel", version: slip.version) }
    /// Kaufzettel als Bon. Gerechnet wird neu; der Betrag des Zettels dient nur dem Vergleich. `isSale` verlangt fehlende Seriennummern.
    public func cashCart(from slip: CashSlip, isSale: Bool) async throws -> CashCart {
        var cart = CashCart()
        for item in slip.items ?? [] {
            var product = CashProduct(id: item.productId ?? UUID().uuidString.lowercased(), number: item.number, name: item.name, unit: item.unit, gtin: item.gtin.isEmpty ? nil : item.gtin, serial: item.serial && isSale, available: item.available, gross: item.unitGross)
            // Text und Preis des Artikels selbst: Nur daran ist zu erkennen, was allein für diesen Verkauf gilt
            if let id = item.productId, item.ownName || item.ownPrice {
                let info = try await cashProductInfo(id)
                (product.name, product.gross) = (info.name, info.gross)
            }
            let amount = Quantity.decimal(item.quantity) ?? 1, count = Int(NSDecimalNumber(decimal: amount).doubleValue)
            var line = CashCart.Line(product: product, quantity: max(1, count), serials: item.serials, discount: item.discountPercent.map(Self.plain) ?? "", discountGross: item.discountGross)
            if Decimal(count) != amount { line.exact = Self.plain(item.quantity) }
            if product.serial, item.serials.count != count { line.wanted = count }
            if item.ownName { line.name = item.name }
            if item.ownPrice { line.price = item.unitGross }
            if item.productId == nil { line.taxClass = item.taxClass ?? .standard }
            line.key = cart.freeKey(product.id)
            cart.lines.append(line)
        }
        if let id = slip.partnerId { cart.partner = Partner(id: id, number: slip.customerNumber ?? "", name: slip.customerName) }
        cart.discount = slip.discountPercent.map { .percent(Self.plain($0)) } ?? slip.discountGross.map(CashDiscount.gross)
        guard isSale else { return cart }
        cart.slip = CashCart.Slip(id: slip.id, number: slip.number, seller: slip.seller, gross: slip.gross)
        if slip.pickup { (cart.pickup, cart.pickupNote) = (true, slip.note) }
        return cart
    }
    /// „10.0000“ wird „10“
    private static func plain(_ text: String) -> String { Quantity.decimal(text).map(Quantity.string) ?? text }

    // Warenausgabe
    public func cashPickups(_ text: String, status: CashPickup.Status?) async throws -> [CashPickup] { try await shopList(CashPickup.self, "pickups", text, status?.rawValue) }
    public func cashPickup(_ id: ObjectID) async throws -> CashPickup { try await get(CashPickup.self, "\(C)/pickups/\(id)") }
    public func handOut(_ pickup: CashPickup, to person: String, note: String) async throws -> CashPickup {
        var body: [String: JSONValue] = ["collectedBy": .string(person.trimmingCharacters(in: .whitespacesAndNewlines))]
        let note = note.trimmingCharacters(in: .whitespacesAndNewlines)
        if !note.isEmpty { body["note"] = .string(note) }
        return try await command(CashPickup.self, "POST", "\(C)/pickups/\(pickup.id)/hand-out", version: pickup.version, .object(body))
    }

    // Kundenbestellung
    public func cashOrders(_ text: String) async throws -> [CashShopOrder] { try await shopList(CashShopOrder.self, "orders", text, nil) }
    public func cashOrder(_ id: ObjectID) async throws -> CashShopOrder { try await get(CashShopOrder.self, "\(C)/orders/\(id)") }
    public func create(_ form: CashOrderForm) async throws -> CashShopOrder { try await command(CashShopOrder.self, "POST", "\(C)/orders", form.json()) }

    // Kaufnachweis und Ladenpreise
    /// Erst ab zwei Zeichen; der Server lehnt kürzere Suchen ab
    public func cashPurchases(_ text: String) async throws -> [CashPurchase] {
        let text = text.trimmingCharacters(in: .whitespaces)
        return text.count < 2 ? [] : try await shopList(CashPurchase.self, "purchases", text, nil)
    }
    public func cashPrices(_ text: String, status: CashPrice.Status) async throws -> [CashPrice] { try await shopList(CashPrice.self, "prices", text, status.rawValue) }
    public func create(_ form: CashPriceForm) async throws -> CashPrice { try await command(CashPrice.self, "POST", "\(C)/prices", form.json()) }
    /// Ein laufender Preis gilt noch heute, ein geplanter entfällt
    public func end(_ price: CashPrice) async throws { _ = try await command("POST", "\(C)/prices/\(price.id)/end", version: price.version) }

    // Coupons und Werbetexte
    public func cashCoupons(_ text: String, status: CashCoupon.Status) async throws -> [CashCoupon] { try await shopList(CashCoupon.self, "coupons", text, status.rawValue) }
    public func cashCoupon(_ id: ObjectID) async throws -> CashCoupon { try await get(CashCoupon.self, "\(C)/coupons/\(id)") }
    /// Gibt einen Coupon ohne Einkauf aus und nennt den Zettel zum Drucken
    public func handOut(_ coupon: CashCoupon) async throws -> CashPaper {
        struct Made: Decodable { var id: ObjectID }
        return .coupon(try await command(Made.self, "POST", "\(C)/coupons/\(coupon.id)/hand-out").id)
    }

    // Aktionen
    public func cashPromotions(_ text: String, status: CashPromotion.Status) async throws -> [CashPromotion] { try await shopList(CashPromotion.self, "promotions", text, status.rawValue) }
    public func cashPromotion(_ id: ObjectID) async throws -> CashPromotion { try await get(CashPromotion.self, "\(C)/promotions/\(id)") }
    public func cashPromotionReport(_ id: ObjectID) async throws -> CashPromotionReport { try await get(CashPromotionReport.self, "\(C)/promotions/\(id)/report") }
    public func cashPromotionPaper(_ id: ObjectID) async throws -> Data { try await pdf("\(C)/promotions/\(id)/report", query: ["format": "pdf"]) }
    /// PLU, Preis und Strichcode zum Ausdrucken; ohne Aktion alle Kassenartikel
    public func cashScanList(promotion: ObjectID? = nil) async throws -> Data {
        var query = ["format": "pdf"]
        query["promotionId"] = promotion
        return try await pdf("\(C)/scan-list", query: query)
    }

    // Gutscheine
    public func cashVouchers(_ text: String) async throws -> [CashVoucher] { try await shopList(CashVoucher.self, "vouchers", text, nil) }
    public func cashVoucher(_ id: ObjectID) async throws -> CashVoucher { try await get(CashVoucher.self, "\(C)/vouchers/\(id)") }
    public func findCashVoucher(_ code: String) async throws -> CashVoucher { try await command(CashVoucher.self, "POST", "\(C)/vouchers/lookup", ["code": .string(code)]) }
    public func setBlocked(_ voucher: CashVoucher, _ isBlocked: Bool, note: String) async throws -> CashVoucher {
        try await command(CashVoucher.self, "PATCH", "\(C)/vouchers/\(voucher.id)", version: voucher.version, ["blocked": .bool(isBlocked), "note": .string(note.trimmingCharacters(in: .whitespacesAndNewlines))])
    }
}
