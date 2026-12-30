import Foundation

// Registrierkasse am iPad. Preise, Steuer, Signatur und Bon entstehen auf dem Server; die App erfasst und zeigt an.

public struct CashRegister: Decodable, Sendable, Equatable, Identifiable {
    public struct Shift: Decodable, Sendable, Equatable { public var id: ObjectID; public var number: Int }
    public var id: ObjectID; public var code: String; public var name: String; public var mode: String; public var active: Bool
    /// nil, solange die Kasse geschlossen ist
    public var shift: Shift?
    /// Kunden laden ihren Bon über einen QR-Code
    public var receiptDownload: Bool?
    public var isTraining: Bool { mode != "live" }
    public var title: String { "\(code) \(name)" }
}

public struct CashProduct: Codable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var number: String; public var name: String; public var unit: String; public var gtin: String?; public var serial: Bool
    /// nil bei Leistungen
    public var available: String?; public var gross: String
    /// Warengruppe für die Artikeltasten
    public var groupId: ObjectID?
    /// Genau dieser Artikel oder der einzige Treffer
    public static func only(_ text: String, in hits: [CashProduct]) -> CashProduct? {
        hits.first { $0.gtin == text || $0.number.caseInsensitiveCompare(text) == .orderedSame } ?? (hits.count == 1 ? hits[0] : nil)
    }
}

public struct CashGroup: Decodable, Sendable, Equatable, Identifiable {
    /// Artikel ohne Warengruppe
    public static let none: ObjectID = "none"
    public var id: ObjectID; public var name: String
}

/// Eingabe am Ziffernblock: erst die Zahl, dann die Taste, die etwas damit macht
public struct CashKeypad: Sendable, Equatable {
    public private(set) var entry: String
    /// Menge für den nächsten Artikel
    public private(set) var times: Int?
    public init(entry: String = "") { self.entry = entry }

    public var isEmpty: Bool { entry.isEmpty && times == nil }
    public var isNumber: Bool { !entry.isEmpty && !entry.contains(",") }
    public var canMultiply: Bool { times == nil && isNumber && (1...9999).contains(Int(entry) ?? 0) }
    /// Rabatt in Prozent; „0“ nimmt ihn zurück
    public var discount: String? {
        let text = (entry.hasSuffix(",") ? String(entry.dropLast()) : entry).replacingOccurrences(of: ",", with: ".")
        guard let value = Quantity.decimal(text), !text.isEmpty, value <= 100 else { return nil }
        return value == 0 ? "" : text
    }
    /// Höchstens sieben Stellen und zwei Nachkommastellen; was nicht passt, bleibt ohne Wirkung
    public mutating func press(_ key: String) {
        let next = key == "," ? (entry.isEmpty ? "0," : entry + ",") : entry.isEmpty || entry == "0" ? (key == "00" ? "0" : key) : entry + key
        let parts = next.split(separator: ",", omittingEmptySubsequences: false)
        guard parts.count <= 2, parts[0].count <= 7, parts.count == 1 || parts[1].count <= 2 else { return }
        entry = next
    }
    public mutating func multiply() { if canMultiply { times = Int(entry); entry = "" } }
    public mutating func clear() { (entry, times) = ("", nil) }
    /// Nimmt die letzte Ziffer zurück
    public mutating func back() { if !entry.isEmpty { entry.removeLast() } }
}

public struct CashInvoice: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var number: String; public var partnerName: String; public var open: String }

public struct CashPreview: Decodable, Sendable, Equatable {
    public struct Line: Decodable, Sendable, Equatable { public var item: Int; public var gross: String; public var discount: String? }
    public var gross: String; public var tax: String; public var needsCustomer: Bool; public var lines: [Line]
    /// Gewährter Rabatt über alle Positionen; in den Beträgen schon abgezogen
    public var discount: String?
    /// Ein Paket hat mehrere Zeilen; auf dem Bon zählt die Summe.
    public func gross(of item: Int) -> String { Quantity.string(lines.filter { $0.item == item }.compactMap { Quantity.decimal($0.gross) }.reduce(0, +)) }
    /// Rabatt einer Position samt ihrem Anteil am Gesamtrabatt; nil ohne Rabatt
    public func discount(of item: Int) -> String? { Cash.granted(Quantity.string(lines.filter { $0.item == item }.compactMap { $0.discount.flatMap(Quantity.decimal) }.reduce(0, +))) }
    /// Wert vor allen Rabatten: einer Position oder des ganzen Bons
    public func worth(of item: Int?) -> String {
        let (net, less) = item.map { (gross(of: $0), discount(of: $0)) } ?? (gross, discount)
        return Quantity.string((Quantity.decimal(net) ?? 0) + (less.flatMap(Quantity.decimal) ?? 0))
    }
}

public struct CashReceipt: Decodable, Sendable, Equatable, Identifiable {
    public struct TSE: Decodable, Sendable, Equatable { public var state: String }
    public var id: ObjectID; public var number: Int; public var kind: String; public var training: Bool; public var gross: String; public var change: String?
    public var partnerName: String; public var invoiceNumber: String; public var voidable: Bool; public var tse: TSE
    public struct Line: Decodable, Sendable, Equatable, Identifiable {
        public var position: Int; public var name: String; public var quantity: String; public var unit: String; public var gross: String
        /// Noch nicht zurückgenommene Menge
        public var left: String?
        public var serials: [String]?
        public var id: Int { position }
    }
    public struct Payment: Decodable, Sendable, Equatable { public var method: String; public var amount: String }
    public var registerCode: String?
    public var discount: String?
    /// Einzelne Positionen lassen sich noch zurücknehmen
    public var returnable: Bool?
    /// Vorschlag für den Versand
    public var email: String?
    public var lines: [Line]?; public var payments: [Payment]?
    public var isUnsigned: Bool { !training && tse.state != "signed" }
    /// Kassenkürzel und Nummer, wie im Strichcode auf dem Bon
    public var code: String { registerCode.map { "\($0)-\(number)" } ?? String(number) }
    /// Bei geteilter Zahlung der Anteil je Zahlart, sonst leer
    public var parts: [Payment] { (payments?.count ?? 0) > 1 ? payments ?? [] : [] }
}

public struct CashReceiptRow: Decodable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var number: Int; public var kind: String; public var status: String; public var finishedAt: Date; public var gross: String; public var partnerName: String; public var method: String?; public var voided: Bool
}

public struct CashShift: Decodable, Sendable, Equatable, Identifiable {
    public struct Summary: Decodable, Sendable, Equatable { public var revenue: String; public var cash: String; public var card: String }
    public var id: ObjectID; public var number: Int; public var expected: String; public var counted: String?; public var summary: Summary
}

/// Zeilen des Bons, wie sie auch gedruckt werden
public struct CashBon: Decodable, Sendable, Equatable {
    /// Strichcode: abwechselnd Strich und Lücke, Breite in Einheiten
    public struct Barcode: Decodable, Sendable, Equatable { public var text: String; public var widths: [Int] }
    public struct Module: Sendable, Hashable { public var x: Int; public var y: Int }
    public struct QR: Decodable, Sendable, Equatable {
        public var size: Int; public var path: String
        /// Dunkle Felder aus dem Pfad des Servers („Mx yh1v1h-1z“)
        public var modules: [Module] {
            path.split(separator: "M").compactMap { part in
                let numbers = part.prefix { $0 != "h" }.split(separator: " ").compactMap { Int($0) }
                guard numbers.count == 2, (0..<size).contains(numbers[0]), (0..<size).contains(numbers[1]) else { return nil }
                return Module(x: numbers[0], y: numbers[1])
            }
        }
    }
    public struct Line: Decodable, Sendable, Equatable {
        public var text: String?; public var right: String?; public var bold: Bool?; public var big: Bool?; public var center: Bool?; public var rule: Bool?; public var space: Bool?
        public var double: Bool?
        /// Bild als „data:image/…;base64,…“
        public var logo: String?
        public var barcode: Barcode?; public var qr: QR?; public var caption: String?
        /// Spalten einer Tabelle; ab der zweiten rechtsbündig
        public var cells: [String]?
        public var logoData: Data? { logo.flatMap { text in text.range(of: ";base64,").flatMap { Data(base64Encoded: String(text[$0.upperBound...])) } } }
    }
    public var title: String; public var lines: [Line]
}

public enum CashMethod: String, Sendable, Hashable, CaseIterable { case cash, card }
public enum CashMovement: String, Sendable, Hashable, CaseIterable { case transitIn = "transit_in", privateIn = "private_in", transitOut = "transit_out", privateOut = "private_out", expense }

/// Rabatt in Prozent oder als Betrag mit Steuer
public enum CashDiscount: Codable, Sendable, Equatable {
    case percent(String), gross(String)
    public var percent: String? { if case .percent(let text) = self { text } else { nil } }
    public var gross: String? { if case .gross(let text) = self { text } else { nil } }
}

public enum Cash {
    /// nil, wenn kein Rabatt gewährt ist
    public static func granted(_ discount: String?) -> String? { discount.flatMap(Quantity.decimal).map { $0 > 0 } == true ? discount : nil }
    /// Betrag mit zwei Stellen für den Server; „0“ ist beim Zählen erlaubt
    public static func amount(_ input: String, zero: Bool = false) -> String? {
        if zero, let value = Quantity.decimal(input.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")), value == 0, !input.contains("-") { return "0.00" }
        return Quantity.amount(input)
    }
    /// Rückgeld; nil, wenn das Gegebene nicht reicht oder kein Betrag ist
    public static func change(given: String, due: String) -> String? {
        guard let given = amount(given).flatMap(Quantity.decimal), let due = Quantity.decimal(due), given >= due else { return nil }
        return Quantity.string(given - due)
    }
    /// Übliche Scheine über dem Betrag, höchstens drei
    public static func suggestions(for due: String) -> [String] {
        guard let due = Quantity.decimal(due), due > 0 else { return [] }
        var out: [Decimal] = []
        for note in [5, 10, 20, 50, 100, 200] as [Decimal] {
            var quotient = due / note, up = Decimal()
            NSDecimalRound(&up, &quotient, 0, .up)
            let value = up * note
            if value > due, !out.contains(value) { out.append(value) }
        }
        return out.sorted().prefix(3).map(Quantity.string)
    }
    /// Abweichung beim Zählen
    public static func difference(counted: String, expected: String) -> String? {
        guard let counted = amount(counted, zero: true).flatMap(Quantity.decimal), let expected = Quantity.decimal(expected) else { return nil }
        return Quantity.string(counted - expected)
    }
}

/// Bon in Arbeit
public struct CashCart: Codable, Sendable, Equatable {
    /// Steuersatz einer freien Position
    public enum TaxClass: String, Codable, Sendable, CaseIterable { case standard, reduced }
    public struct Line: Codable, Sendable, Equatable, Identifiable {
        public var product: CashProduct; public var quantity = 1; public var serials: [String] = []
        /// Rabatt in Prozent; leer ohne Rabatt
        public var discount = ""
        /// Rabatt als Betrag mit Steuer auf die ganze Position, statt in Prozent
        public var discountGross: String?
        public var reduction: CashDiscount? {
            get { discountGross.map(CashDiscount.gross) ?? (discount.isEmpty ? nil : .percent(discount)) }
            set { (discount, discountGross) = (newValue?.percent ?? "", newValue?.gross) }
        }
        public var id: ObjectID { product.id }
        public var count: Int { product.serial ? serials.count : quantity }
        /// Eigener Text und eigener Preis je Einheit mit Steuer statt der Angaben am Artikel
        public var name: String?; public var price: String?
        /// Nur bei freien Positionen; sie stehen für keinen Artikel
        public var taxClass: TaxClass?
        public var isFree: Bool { taxClass != nil }
        public var title: String { name ?? product.name }
        public var each: String { price ?? product.gross }
        fileprivate var json: JSONValue {
            var out: [String: JSONValue] = ["quantity": .string(String(count))]
            if let taxClass {
                out["taxClass"] = .string(taxClass.rawValue)
                if !product.unit.isEmpty { out["unit"] = .string(product.unit) }
            } else { out["productId"] = .string(product.id) }
            if isFree || name != nil { out["name"] = .string(title) }
            if isFree || price != nil { out["gross"] = .string(each) }
            if product.serial { out["serials"] = .array(serials.map(JSONValue.string)) }
            switch reduction {
            case .percent(let text): out["discountPercent"] = .string(text)
            case .gross(let text): out["discountGross"] = .string(text)
            case nil: break
            }
            return .object(out)
        }
    }
    /// Kennung des Vorgangs; mit ihr bucht der Server genau einmal
    public private(set) var receipt = UUID().uuidString.lowercased()
    /// Mit der letzten Position fällt auch der Gesamtrabatt weg; er gehört nie zum nächsten Kunden.
    public var lines: [Line] = [] { didSet { if lines.isEmpty { discount = nil } } }
    public var partner: Partner?
    /// Rabatt auf den ganzen Bon, zusätzlich zu den Rabatten der Positionen
    public var discount: CashDiscount?
    public init() {}

    public mutating func add(_ product: CashProduct, serials: [String] = [], quantity: Int = 1) {
        if let i = lines.firstIndex(where: { $0.id == product.id }) {
            if product.serial { lines[i].serials = serials } else { lines[i].quantity += quantity }
        } else { lines.append(Line(product: product, quantity: quantity, serials: serials)) }
        lines.removeAll { $0.count == 0 }
    }
    public mutating func step(_ id: ObjectID, by change: Int) {
        guard let i = lines.firstIndex(where: { $0.id == id }), !lines[i].product.serial else { return }
        lines[i].quantity = max(1, lines[i].quantity + change)
    }
    public mutating func discount(_ id: ObjectID, _ new: CashDiscount?) { if let i = lines.firstIndex(where: { $0.id == id }) { lines[i].reduction = new } }
    /// Neuer Vorgang mit demselben Inhalt; nötig, wenn der alte Kassentag abgeschlossen ist
    public mutating func renew() { receipt = UUID().uuidString.lowercased() }
    public var body: JSONValue? {
        guard !lines.isEmpty else { return nil }
        var body: [String: JSONValue] = ["items": .array(lines.map(\.json))]
        if let partner { body["partnerId"] = .string(partner.id) }
        switch discount {
        case .percent(let text): body["discount"] = ["percent": .string(text)]
        case .gross(let text): body["discount"] = ["gross": .string(text)]
        case nil: break
        }
        return .object(body)
    }
}

/// Ein Auftrag an die Kasse, der genau einmal wirken darf
public struct CashOrder: Codable, Sendable, Equatable {
    public enum Action: String, Codable, Sendable { case sale, invoice, movement, void, giveBack = "return" }
    public var register: ObjectID; public var receipt: ObjectID; public var action: Action; public var body: JSONValue

    /// `card` ist der Teil, der am Kartengerät bezahlt wird; der Rest ist bar.
    static func pay(_ body: JSONValue, _ method: CashMethod, given: String?, card: String?) -> JSONValue {
        guard case .object(var out) = body else { return body }
        out["payment"] = .string(method.rawValue)
        if method == .cash, let given { out["tendered"] = .string(given) }
        if method == .cash, let card { out["card"] = .string(card) }
        return .object(out)
    }
    public static func sale(_ cart: CashCart, at register: ObjectID, by method: CashMethod, given: String? = nil, card: String? = nil) -> CashOrder? {
        cart.body.map { CashOrder(register: register, receipt: cart.receipt, action: .sale, body: pay($0, method, given: given, card: card)) }
    }
    public static func invoice(_ id: ObjectID, amount: String, at register: ObjectID, by method: CashMethod, given: String? = nil, card: String? = nil) -> CashOrder {
        CashOrder(register: register, receipt: UUID().uuidString.lowercased(), action: .invoice, body: pay(["invoiceId": .string(id), "amount": .string(amount)], method, given: given, card: card))
    }
    public static func movement(_ type: CashMovement, amount: String, note: String, at register: ObjectID) -> CashOrder {
        CashOrder(register: register, receipt: UUID().uuidString.lowercased(), action: .movement, body: ["type": .string(type.rawValue), "amount": .string(amount), "note": .string(note)])
    }
    public static func void(_ id: ObjectID, reason: String, defective: Bool, at register: ObjectID) -> CashOrder {
        CashOrder(register: register, receipt: UUID().uuidString.lowercased(), action: .void, body: ["receiptId": .string(id), "reason": .string(reason), "goods": .string(defective ? "defective" : "available")])
    }
}

private let C = "/api/v1/cash"
private struct List<T: Decodable>: Decodable { var value: [T] }

extension APIClient {
    public func cashRegisters() async throws -> [CashRegister] { try await get(List<CashRegister>.self, "\(C)/registers").value.filter(\.active) }
    public func cashRegister(_ id: ObjectID) async throws -> CashRegister { try await get(CashRegister.self, "\(C)/registers/\(id)") }
    public func openCashRegister(_ id: ObjectID) async throws -> CashRegister { try await command(CashRegister.self, "POST", "\(C)/registers/\(id)/open") }
    public func closeCashRegister(_ id: ObjectID, counted: String, note: String) async throws -> CashShift { try await command(CashShift.self, "POST", "\(C)/registers/\(id)/close", ["counted": .string(counted), "note": .string(note)]) }
    public func cashShift(_ id: ObjectID) async throws -> CashShift { try await get(CashShift.self, "\(C)/shifts/\(id)") }
    /// Ohne Suchtext die meistverkauften
    public func cashProducts(_ text: String, group: ObjectID? = nil) async throws -> [CashProduct] {
        try await get(List<CashProduct>.self, "\(C)/products", query: group.map { ["q": text, "groupId": $0] } ?? ["q": text]).value
    }
    /// Warengruppen mit verkäuflichen Artikeln; „none“ steht für Artikel ohne Gruppe
    public func cashProductGroups() async throws -> [CashGroup] {
        struct Groups: Decodable { var value: [CashGroup]; var ungrouped: Bool }
        let found = try await get(Groups.self, "\(C)/product-groups")
        return found.value + (found.ungrouped && !found.value.isEmpty ? [CashGroup(id: CashGroup.none, name: "")] : [])
    }
    public func cashSerials(_ product: ObjectID) async throws -> [String] {
        struct Serial: Decodable { var number: String }
        return try await get(List<Serial>.self, "\(C)/products/\(product)/serials").value.map(\.number)
    }
    public func cashInvoices(_ text: String) async throws -> [CashInvoice] { try await get(List<CashInvoice>.self, "\(C)/invoices", query: ["q": text]).value }
    public func cashPreview(_ body: JSONValue) async throws -> CashPreview { try await command(CashPreview.self, "POST", "\(C)/preview", body) }
    /// Meldet der TSE den Beginn; ohne Rückmeldung läuft der Verkauf trotzdem weiter.
    public func startCashReceipt(_ receipt: ObjectID, at register: ObjectID) async throws { _ = try await command("POST", "\(C)/registers/\(register)/receipts/\(receipt)/start") as HTTPResponse }
    public func abortCashReceipt(_ receipt: ObjectID, at register: ObjectID) async throws { _ = try await command("POST", "\(C)/registers/\(register)/receipts/\(receipt)/abort") as HTTPResponse }
    public func cashReceipts(_ register: ObjectID, search: String = "") async throws -> [CashReceiptRow] { try await get(List<CashReceiptRow>.self, "\(C)/registers/\(register)/receipts", query: ["q": search]).value }
    public func cashReceipt(_ id: ObjectID) async throws -> CashReceipt { try await get(CashReceipt.self, "\(C)/receipts/\(id)") }
    func send(_ order: CashOrder) async throws -> CashReceipt { try await command(CashReceipt.self, "PUT", "\(C)/registers/\(order.register)/receipts/\(order.receipt)/\(order.action.rawValue)", order.body) }
    public func cashBon(_ paper: CashPaper) async throws -> CashBon { try await get(CashBon.self, paper.path, query: paper.query) }
    public func cashBonPDF(_ paper: CashPaper) async throws -> Data { try await pdf(paper.path, query: paper.query.merging(["format": "pdf"]) { a, _ in a }) }
    /// Rohdaten für den Bondrucker im Netz
    public func cashBonRaw(_ paper: CashPaper, narrow: Bool, drawer: Bool) async throws -> Data {
        try await checked("GET", paper.path, query: paper.query.merging(["format": "escpos", "width": narrow ? "58" : "80", "drawer": drawer ? "1" : "0"]) { a, _ in a }).body
    }
}

/// Was gedruckt wird: Bon, Zweitschrift oder Kassenabschluss
public enum CashPaper: Sendable, Hashable, Identifiable {
    case receipt(ObjectID, copy: Bool), shift(ObjectID)
    public var id: Self { self }
    var path: String { switch self { case .receipt(let id, _): "\(C)/receipts/\(id)/print"; case .shift(let id): "\(C)/shifts/\(id)/print" } }
    var query: [String: String] { if case .receipt(_, copy: true) = self { ["copy": "1"] } else { [:] } }
}

extension AppModel {
    private static let cashKey = "cash.order"
    /// Ein Auftrag ging hinaus, die Antwort fehlt. Er darf nur unverändert wiederholt werden.
    public var hasUnansweredCash: Bool { !draft(Self.cashKey).isEmpty }

    /// Bucht genau einmal, auch nach Verbindungsabbruch oder Neustart.
    public func book(_ order: CashOrder) async -> CashReceipt? {
        do {
            guard !hasUnansweredCash else { throw InputError.required("answer") }
            setDraft(Self.cashKey, String(decoding: try Wire.encoder().encode(order), as: UTF8.self))
            await flushDrafts()
        } catch { notice = Notice(error); return nil }
        return await repeatCash()
    }
    public func repeatCash() async -> CashReceipt? {
        do {
            let result = try await api.send(try Wire.decoder().decode(CashOrder.self, from: Data(draft(Self.cashKey).utf8)))
            await forgetCash()
            notice = nil
            return result
        } catch let error as ServerError where (400..<500).contains(error.status) && ![408, 425, 429].contains(error.status) {
            await forgetCash()
            notice = Notice(error)
        } catch { notice = Notice(error) }
        return nil
    }
    private func forgetCash() async { setDraft(Self.cashKey, ""); await flushDrafts() }
}
