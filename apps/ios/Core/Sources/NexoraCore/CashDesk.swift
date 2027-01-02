import Foundation

// Zusatzfunktionen der Kasse: Bezahlen, Parken, Rückgabe, Bon per E-Mail, Auswertung und Sperre

/// Eingaben am Bezahlfenster: bar, Karte oder beides zusammen
public struct CashTender: Sendable, Equatable {
    public enum Way: String, Sendable, Hashable, CaseIterable { case cash, card, split }
    public var way: Way
    /// Zu zahlen; nil bei einem ungültigen Teilbetrag einer Rechnung
    public var due: String?
    /// Getippt: bar gegeben und Anteil auf der Karte
    public var given: String; public var card: String
    public init(way: Way, due: String?, given: String = "", card: String = "") { (self.way, self.due, self.given, self.card) = (way, due, given, card) }

    /// Anteil auf der Karte bei geteilter Zahlung: über 0 und unter der Summe. Ist nur das Bargeld eingetippt, geht der Rest auf die Karte.
    public var cardPart: String? {
        guard way == .split, let total = due.flatMap(Quantity.decimal) else { return nil }
        if card.isEmpty {
            guard let paid = Cash.amount(given).flatMap(Quantity.decimal), paid < total else { return nil }
            return Quantity.string(total - paid)
        }
        guard let text = Cash.amount(card), let part = Quantity.decimal(text), part < total else { return nil }
        return text
    }
    /// Was in bar zu zahlen ist
    public var cashPart: String? {
        switch way {
        case .cash: return due
        case .card: return nil
        case .split:
            guard let part = cardPart.flatMap(Quantity.decimal), let total = due.flatMap(Quantity.decimal) else { return nil }
            return Quantity.string(total - part)
        }
    }
    /// Ohne Eingabe gilt der Betrag als passend gegeben
    public var change: String? { cashPart.flatMap { given.isEmpty ? "0" : Cash.change(given: given, due: $0) } }
    /// Was zum Betrag noch fehlt
    public var missing: String? {
        guard change == nil, let owed = cashPart.flatMap(Quantity.decimal), let paid = Cash.amount(given, zero: true).flatMap(Quantity.decimal), paid < owed else { return nil }
        return Quantity.string(owed - paid)
    }
    /// Gutscheine decken alles; es gibt nichts zu kassieren
    public var isSettled: Bool { due.flatMap(Quantity.decimal) == 0 }
    public var isReady: Bool { isSettled || (way == .card ? due != nil : change != nil) }
    public var method: CashMethod { way == .card && !isSettled ? .card : .cash }
    /// Für den Server; nil heißt passend bezahlt
    public var tendered: String? { way == .card || given.isEmpty || isSettled ? nil : Cash.amount(given) }
}

/// Freie Position erfassen oder eine Zeile des Bons ändern
public struct CashLineForm: Sendable, Equatable {
    /// nil bei einer neuen freien Position
    public let line: CashCart.Line?
    public var name = ""; public var price = ""; public var quantity = "1"; public var unit = ""
    public var discount = ""; public var discountUnit = CashDiscountForm.Unit.percent
    public var taxClass = CashCart.TaxClass.standard

    public init(unit: String) { (line, self.unit) = (nil, unit) }
    public init(_ line: CashCart.Line) {
        self.line = line
        (name, price, quantity, unit) = (line.title, Cash.typed(line.each), String(line.count), line.product.unit)
        let known = CashDiscountForm(line.reduction)
        (discount, discountUnit) = (known.entry, known.unit)
        taxClass = line.taxClass ?? .standard
    }
    public var isFree: Bool { line?.isFree ?? true }
    /// Die Menge steht fest: durch Seriennummern oder als Teilmenge aus einem Kaufzettel
    public var hasSerials: Bool { line?.product.serial == true || line?.exact != nil }

    private var count: Int? { Int(quantity.trimmingCharacters(in: .whitespaces)).flatMap { (1...9999).contains($0) ? $0 : nil } }
    private var typed: String { discount.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ".", with: ",") }
    /// Leer oder 0 heißt ohne Rabatt; höher als der Betrag ist nicht möglich
    private var isDiscountValid: Bool { typed.isEmpty || Quantity.decimal(typed.replacingOccurrences(of: ",", with: ".")) == 0 || reduction != nil }
    private var reduction: CashDiscount? {
        let worth = Cash.amount(price).flatMap(Quantity.decimal).map { Quantity.string($0 * (hasSerials ? line.flatMap { Quantity.decimal($0.amount) } ?? 1 : Decimal(count ?? 1))) }
        return CashDiscountForm(unit: discountUnit, entry: typed, worth: worth).value
    }
    private var title: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    public var isReady: Bool { (1...200).contains(title.count) && Cash.amount(price) != nil && (hasSerials || count != nil) && isDiscountValid && unit.count <= 20 }

    /// Setzt nur eigene Angaben, die vom Artikel abweichen; so gilt sonst weiter, was der Server zum Artikel weiß.
    public func save(to cart: inout CashCart) {
        guard isReady, let amount = Cash.amount(price) else { return }
        if var line, let i = cart.lines.firstIndex(where: { $0.id == line.id }) {
            if line.isFree {
                (line.product.name, line.product.gross, line.product.unit, line.taxClass) = (title, amount, unit.trimmingCharacters(in: .whitespaces), taxClass)
            } else {
                line.name = title == line.product.name ? nil : title
                line.price = Cash.typed(amount) == Cash.typed(line.product.gross) ? nil : amount
            }
            if !hasSerials, let count, count != line.quantity { (line.quantity, line.serials) = (count, []) }
            line.reduction = reduction
            cart.lines[i] = line
        } else if line == nil, let count {
            let product = CashProduct(id: UUID().uuidString.lowercased(), number: "", name: title, unit: unit.trimmingCharacters(in: .whitespaces), serial: false, gross: amount)
            var new = CashCart.Line(product: product, quantity: count, taxClass: taxClass)
            new.reduction = reduction
            cart.lines.append(new)
        }
    }
}

/// Rabatt am Ziffernblock: Prozent oder Euro, für eine Position oder den ganzen Bon
public struct CashDiscountForm: Sendable, Equatable {
    public enum Unit: String, Sendable, CaseIterable { case percent, euro }
    public static let quick = ["5", "10", "15", "20"]
    public var unit: Unit
    public private(set) var entry: String
    /// Mehr als dieser Betrag geht nicht ab; nil, solange er unbekannt ist
    public var worth: String?
    /// Die erste Ziffer ersetzt, was schon dasteht
    private var isFresh = true

    public init(unit: Unit, entry: String, worth: String? = nil) { (self.unit, self.entry, self.worth) = (unit, entry, worth) }
    /// Beginnt mit dem Getippten, sonst mit dem geltenden Rabatt
    public init(_ current: CashDiscount?, typed: String = "", worth: String? = nil) {
        if typed.isEmpty, let current {
            self.init(unit: current.gross == nil ? .percent : .euro, entry: (current.percent ?? current.gross ?? "").replacingOccurrences(of: ".", with: ","), worth: worth)
        } else { self.init(unit: .percent, entry: typed, worth: worth) }
    }
    public mutating func press(_ key: String) {
        var pad = CashKeypad(entry: isFresh ? "" : entry)
        pad.press(key)
        (entry, isFresh) = (pad.entry, false)
    }
    public mutating func back() {
        var pad = CashKeypad(entry: entry)
        pad.back()
        (entry, isFresh) = (pad.entry, false)
    }
    public mutating func clear() { (entry, isFresh) = ("", true) }

    public var isTooHigh: Bool {
        guard let value = Quantity.decimal((entry.hasSuffix(",") ? String(entry.dropLast()) : entry).replacingOccurrences(of: ",", with: ".")) else { return false }
        return unit == .percent ? value > 100 : worth.flatMap(Quantity.decimal).map { value > $0 } == true
    }
    /// nil ohne gültigen Rabatt über 0
    public var value: CashDiscount? {
        guard !isTooHigh else { return nil }
        switch unit {
        case .percent: return CashKeypad(entry: entry).discount.flatMap { $0.isEmpty ? nil : .percent($0) }
        case .euro: return Cash.amount(entry.hasSuffix(",") ? String(entry.dropLast()) : entry).map(CashDiscount.gross)
        }
    }
}

/// Was die Kundenanzeige vom Verkauf zeigt: nur Text, Menge und Beträge, nie Kunde, Seriennummer oder Einkauf
public struct CustomerBon: Sendable, Equatable {
    public struct Line: Sendable, Equatable, Identifiable {
        public var id: Int; public var count: Int; public var title: String; public var gross: String?; public var discount: String?
        /// Neuer Gutschein; den Text dazu kennt die Oberfläche
        public var isVoucher = false
    }
    public var lines: [Line]
    /// nil, solange der Server nicht gerechnet hat
    public var gross: String?
    public var discount: String?
    /// Mit Gutscheinen bezahlt
    public var redeemed: String?
    /// nil ohne Positionen
    public init?(_ cart: CashCart, _ preview: CashPreview?) {
        guard !cart.isEmpty else { return nil }
        lines = cart.lines.enumerated().map { Line(id: $0, count: $1.count, title: $1.title, gross: preview?.gross(of: $0), discount: preview?.discount(of: $0)) }
        // Ware eines Auftrags und Anzahlungen nennt nur der Server
        for line in preview?.others ?? [] { lines.append(Line(id: lines.count, count: 1, title: line.name ?? "", gross: line.gross, discount: Cash.granted(line.discount))) }
        for amount in cart.voucherSales ?? [] { lines.append(Line(id: lines.count, count: 1, title: "", gross: amount, discount: nil, isVoucher: true)) }
        let used = (preview?.redeemed ?? []).compactMap { Quantity.decimal($0.amount) }.reduce(0, +)
        (gross, discount, redeemed) = (preview?.payable, Cash.granted(preview?.discount), used > 0 ? Quantity.string(used) : nil)
    }
}

/// Was der Kunde nach dem Bezahlen sieht
public struct CustomerReceipt: Sendable, Equatable {
    public var gross: String; public var change: String?; public var discount: String?
    /// Der Kunde bekommt Geld zurück, als Gutschein oder bar
    public var isPaidBack: Bool; public var isVoucher: Bool
    /// Öffnet genau diesen Bon ohne Anmeldung
    public var link: String?
    /// nil bei Vorgängen, die keinen Kunden betreffen, etwa einer Entnahme
    public init?(_ receipt: CashReceipt, link: String? = nil) {
        guard ["sale", "invoice_payment", "void", "return"].contains(receipt.kind) else { return nil }
        isPaidBack = receipt.kind == "void" || receipt.kind == "return"
        // Als Gutschein fließt kein Geld; genannt wird dann sein Wert
        let voucher = receipt.kind == "return" ? receipt.soldVouchers.first : nil
        isVoucher = voucher != nil
        gross = voucher?.amount ?? String(receipt.gross.drop { $0 == "-" })
        change = isPaidBack ? nil : Cash.granted(receipt.change)
        discount = isPaidBack ? nil : Cash.granted(receipt.discount)
        self.link = link
    }
}

public struct CashLink: Decodable, Sendable, Equatable { public var url: String; public var expiresOn: String }

/// Zurückgelegter Verkauf; bleibt auf diesem Gerät, bis er fortgesetzt oder verworfen wird
public struct ParkedCash: Codable, Sendable, Equatable, Identifiable {
    public var register: ObjectID; public var shift: ObjectID; public var at: Date; public var cart: CashCart
    /// Summe beim Parken; beim Fortsetzen rechnet der Server neu
    public var gross: String?
    public var id: ObjectID { cart.receipt }
}

/// Wie der Kunde bei einer Rückgabe sein Geld bekommt; der Gutschein ist neu und gilt wie ein gekaufter
public enum CashRefund: String, Sendable, Hashable, CaseIterable { case cash, card, voucher }

/// Rücknahme einzelner Positionen eines Verkaufs
public struct CashReturnForm: Sendable, Equatable {
    public let receipt: ObjectID
    public let lines: [CashReceipt.Line]
    public private(set) var picked: [Int: Decimal] = [:]
    public private(set) var serials: [Int: [String]] = [:]
    public var reason = ""
    public var isDefective = false
    public var payment: CashRefund

    public init(_ receipt: CashReceipt) {
        self.receipt = receipt.id
        lines = (receipt.lines ?? []).filter { ($0.left.flatMap(Quantity.decimal) ?? 0) > 0 }
        // Mit Karte bezahlt geht auf die Karte zurück
        let paid = receipt.payments ?? []
        // Wer nur mit Gutschein bezahlt hat, bekommt wieder einen
        payment = paid.isEmpty && !receipt.usedVouchers.isEmpty ? .voucher : !paid.isEmpty && paid.allSatisfy { $0.method == CashMethod.card.rawValue } ? .card : .cash
    }
    private func left(_ line: CashReceipt.Line) -> Decimal { line.left.flatMap(Quantity.decimal) ?? 0 }
    public func count(_ line: CashReceipt.Line) -> Decimal { hasSerials(line) ? Decimal(serials[line.position]?.count ?? 0) : picked[line.position] ?? 0 }
    public func hasSerials(_ line: CashReceipt.Line) -> Bool { line.serials?.isEmpty == false }
    public func isFull(_ line: CashReceipt.Line) -> Bool { count(line) >= left(line) }

    public mutating func step(_ line: CashReceipt.Line, by change: Int) {
        guard !hasSerials(line) else { return }
        picked[line.position] = min(left(line), max(0, count(line) + Decimal(change)))
    }
    public mutating func toggle(_ serial: String, of line: CashReceipt.Line) {
        guard line.serials?.contains(serial) == true else { return }
        var chosen = serials[line.position] ?? []
        if let i = chosen.firstIndex(of: serial) { chosen.remove(at: i) } else { chosen.append(serial) }
        serials[line.position] = chosen
    }
    public mutating func takeAll() { for line in lines { if hasSerials(line) { serials[line.position] = line.serials } else { picked[line.position] = left(line) } } }

    /// Überschlag zur Anzeige; den Betrag legt der Server fest
    public var estimate: String {
        var sum: Decimal = 0
        for line in lines {
            guard count(line) > 0, let gross = Quantity.decimal(line.gross), let sold = Quantity.decimal(line.quantity), sold > 0 else { continue }
            var exact = gross * count(line) / sold, rounded = Decimal()
            NSDecimalRound(&rounded, &exact, 2, .plain)
            sum += rounded
        }
        return Quantity.string(sum)
    }
    public var isReady: Bool { !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && lines.contains { count($0) > 0 } }
    public func order(at register: ObjectID) -> CashOrder? {
        guard isReady else { return nil }
        let items: [JSONValue] = lines.filter { count($0) > 0 }.map { line in
            var item: [String: JSONValue] = ["position": .int(line.position), "quantity": .string(Quantity.string(count(line)))]
            if let chosen = serials[line.position], hasSerials(line) { item["serials"] = .array(chosen.map(JSONValue.string)) }
            return .object(item)
        }
        let body: [String: JSONValue] = [
            "receiptId": .string(receipt), "reason": .string(reason.trimmingCharacters(in: .whitespacesAndNewlines)), "goods": .string(isDefective ? "defective" : "available"), "payment": .string(payment.rawValue), "items": .array(items),
        ]
        return CashOrder(register: register, receipt: UUID().uuidString.lowercased(), action: .giveBack, body: .object(body))
    }
}

/// Zeitraum der Auswertung im Kalender des Betriebs
public enum CashPeriod: String, Sendable, CaseIterable {
    case today, yesterday, week, month
    /// Erster und letzter Tag als JJJJ-MM-TT; Woche und Monat enden heute
    public func days(at now: Date) -> (from: String, to: String) {
        var calendar = Calendar(identifier: .iso8601)
        calendar.timeZone = TimeZone(identifier: "Europe/Berlin") ?? .gmt
        func text(_ date: Date) -> String {
            let c = calendar.dateComponents([.year, .month, .day], from: date), two = { (n: Int) in n < 10 ? "0\(n)" : "\(n)" }
            return "\(c.year!)-\(two(c.month!))-\(two(c.day!))"
        }
        switch self {
        case .today: return (text(now), text(now))
        case .yesterday:
            let day = text(calendar.date(byAdding: .day, value: -1, to: now) ?? now)
            return (day, day)
        case .week: return (text(calendar.dateInterval(of: .weekOfYear, for: now)?.start ?? now), text(now))
        case .month: return (text(calendar.dateInterval(of: .month, for: now)?.start ?? now), text(now))
        }
    }
}

public struct CashReport: Decodable, Sendable, Equatable {
    public struct Hour: Decodable, Sendable, Equatable, Identifiable { public var hour: Int; public var gross: String; public var sales: Int; public var id: Int { hour } }
    public struct Day: Decodable, Sendable, Equatable, Identifiable { public var day: String; public var gross: String; public var sales: Int; public var id: String { day } }
    public struct Group: Decodable, Sendable, Equatable, Identifiable { public var name: String; public var gross: String; public var id: String { name } }
    public struct Seller: Decodable, Sendable, Equatable, Identifiable { public var name: String; public var gross: String; public var sales: Int; public var id: String { name } }
    public struct Product: Decodable, Sendable, Equatable, Identifiable { public var number: String; public var name: String; public var quantity: String; public var unit: String; public var gross: String; public var id: String { "\(number)|\(name)|\(unit)" } }
    public var revenue: String; public var net: String; public var sales: Int; public var average: String; public var cash: String; public var card: String; public var returns: String
    public var hours: [Hour]; public var days: [Day]; public var groups: [Group]; public var operators: [Seller]; public var products: [Product]
    /// Verkäufer, deren Kaufzettel bezahlt wurden
    public var sellers: [Seller]?
    /// Ausstehende Gutscheine
    public struct OpenVouchers: Decodable, Sendable, Equatable { public var count: Int; public var balance: String }
    public var vouchers: OpenVouchers?

    /// Länge eines Balkens zwischen 0 und 1, gemessen am größten Wert
    public static func share(_ value: String, of values: [String]) -> Double {
        let top = values.compactMap(Quantity.decimal).max() ?? 0, own = Quantity.decimal(value) ?? 0
        return top > 0 && own > 0 ? NSDecimalNumber(decimal: own / top).doubleValue : 0
    }
}

extension Cash {
    /// Betrag als Eingabe am Ziffernblock: Komma, keine Tausenderpunkte, glatte Beträge ohne Nachkommastellen, sonst immer zwei
    public static func typed(_ amount: String) -> String {
        guard var value = Quantity.decimal(amount) else { return "" }
        var rounded = Decimal()
        NSDecimalRound(&rounded, &value, 2, .plain)
        let parts = Quantity.string(rounded).split(separator: ".")
        return parts.count < 2 ? String(parts[0]) : "\(parts[0]),\(parts[1])" + (parts[1].count == 1 ? "0" : "")
    }
    /// Legt einen Schein zum schon Eingetippten
    public static func adding(note: Int, to entry: String) -> String {
        typed(Quantity.string((amount(entry).flatMap(Quantity.decimal) ?? 0) + Decimal(note)))
    }
    /// Nummer aus dem Strichcode eines Bons dieser Kasse („K2-15“)
    public static func receiptNumber(_ text: String, register code: String) -> Int? {
        let start = "\(code)-"
        guard text.count > start.count, text.prefix(start.count).caseInsensitiveCompare(start) == .orderedSame else { return nil }
        let digits = text.dropFirst(start.count)
        return digits.allSatisfy { $0.isASCII && $0.isNumber } ? Int(digits) : nil
    }
    /// Vier bis acht Ziffern; ob die PIN zu einfach ist, entscheidet der Server
    public static func isPIN(_ text: String) -> Bool { (4...8).contains(text.count) && text.allSatisfy { $0.isASCII && $0.isNumber } }
}

private let C = "/api/v1/cash"

extension APIClient {
    /// `operation` bleibt bei einer Wiederholung gleich; der Server sendet je Vorgang nur einmal.
    public func mailCashReceipt(_ id: ObjectID, to recipient: String, operation: UUID, evenIfUndeliverable: Bool = false) async throws -> ReportMails.State {
        struct Answer: Decodable { var status: String }
        var body: [String: JSONValue] = ["operationId": .string(operation.uuidString.lowercased()), "recipient": .string(recipient.trimmingCharacters(in: .whitespacesAndNewlines))]
        if evenIfUndeliverable { body["confirmUndeliverable"] = .bool(true) }
        return ReportMails.State(rawValue: try await command(Answer.self, "POST", "\(C)/receipts/\(id)/mail", .object(body)).status) ?? .queued
    }
    /// Adresse, unter der der Kunde seinen Bon ohne Anmeldung lädt; bei Wiederholung dieselbe
    public func cashReceiptLink(_ id: ObjectID) async throws -> CashLink { try await command(CashLink.self, "POST", "\(C)/receipts/\(id)/link") }
    /// Kalendertage JJJJ-MM-TT, beide eingeschlossen
    public func cashReport(_ register: ObjectID, from: String, to: String) async throws -> CashReport { try await get(CashReport.self, "\(C)/registers/\(register)/report", query: ["from": from, "to": to]) }
    public func cashReceipt(number: Int, code: String, at register: ObjectID) async throws -> CashReceiptRow? { try await cashReceipts(register, search: "\(code)-\(number)").first { $0.number == number && $0.status == "finished" } }
    public func lastCashReceipt(_ register: ObjectID) async throws -> CashReceiptRow? { try await cashReceipts(register).first { $0.status == "finished" } }

    /// Festgelegt wird die PIN in der Kasse am Computer: Der Server verlangt dafür eine gerade bestätigte Anmeldung, die es in der App nicht gibt.
    public func hasCashPIN() async throws -> Bool {
        struct Answer: Decodable { var set: Bool }
        return try await get(Answer.self, "\(C)/pin").set
    }
    /// Wirft bei falscher PIN; nach fünf falschen Eingaben endet die Anmeldung dieses Geräts.
    public func unlockCash(_ pin: String) async throws { _ = try await command("POST", "\(C)/unlock", ["pin": .string(pin)]) as HTTPResponse }
}

extension AppModel {
    private static let parkedKey = "cash.parked"
    private var allParked: [ParkedCash] {
        get { (try? Wire.decoder().decode([ParkedCash].self, from: Data(draft(Self.parkedKey).utf8))) ?? [] }
        set { setDraft(Self.parkedKey, newValue.isEmpty ? "" : (try? Wire.encoder().encode(newValue)).map { String(decoding: $0, as: UTF8.self) } ?? "") }
    }
    /// Älteste zuerst
    public func parkedCash(at register: ObjectID) -> [ParkedCash] { allParked.filter { $0.register == register }.sorted { $0.at < $1.at } }
    public func park(_ cart: CashCart, at register: ObjectID, shift: ObjectID, gross: String?, now: Date = Date()) async {
        guard !cart.isEmpty else { return }
        allParked = allParked.filter { $0.id != cart.receipt } + [ParkedCash(register: register, shift: shift, at: now, cart: cart, gross: gross)]
        await flushDrafts()
    }
    /// Der Vorgang behält seine Kennung nur im selben Kassentag: Beim Abschluss bricht der Server offene Belege ab.
    public func resume(_ parked: ParkedCash, shift: ObjectID) async -> CashCart {
        await dropParked(parked)
        var cart = parked.cart
        if parked.shift != shift { cart.renew() }
        return cart
    }
    public func dropParked(_ parked: ParkedCash) async { allParked = allParked.filter { $0.id != parked.id }; await flushDrafts() }
}
