import Foundation

// Außendienst: Meldungen von unterwegs, Folgeauftrag, nächster Einsatz, Route, Kundenakte, Wissen, eigene Woche.

/// „Wir sind unterwegs“ oder „Wir verspäten uns“ samt dem, was der Server darüber weiß
public struct RoadNotice: Codable, Sendable, Equatable, Identifiable {
    public enum Kind: String, Codable, Sendable, CaseIterable { case onTheWay = "on_the_way", delayed }
    /// Was beim Kunden ankam. Unbekanntes eines neueren Servers gilt als noch offen.
    public enum Outcome: String, Sendable, CaseIterable {
        case queued, sent, recorded, suppressed, failed, portal, off, disabled, optedOut = "opted_out", noAddress = "no_address"
        /// Der Kunde weiß es nicht: besser anrufen
        public var needsCall: Bool { switch self { case .queued, .sent, .portal: false; default: true } }
    }
    public var id: ObjectID; public var kind: Kind; public var minutes: Int?; public var arrivalAt: Date?; public var outcome: String; public var by: String; public var at: Date
    public var result: Outcome { Outcome(rawValue: outcome) ?? .queued }
}

/// Eingaben für einen Folgeauftrag
public struct FollowUpForm: Sendable, Equatable {
    public var title: String; public var description = ""; public var type: String; public var dueOn: String?
    public var mine = true; public var takesAssets = true
    public init(_ origin: Order) { (title, type) = (origin.title, origin.type) }
}

extension Workspace {
    /// Meldet dem Kunden die Anfahrt oder eine Verspätung. Der Server lehnt ab, was er erst nach einer halben Stunde erhält: Dann stimmte es nicht mehr.
    public func notifyCustomer(order id: ObjectID, _ kind: RoadNotice.Kind, minutes: Int?, at now: Date) throws -> PendingOperation {
        try need("order.write")
        guard let order = order(id) else { throw InputError.notFound }
        guard !order.status.isSettled else { throw InputError.transition }
        guard minutes.map({ (1...480).contains($0) }) ?? (kind == .onTheWay) else { throw InputError.quantity }
        var data: [String: JSONValue] = ["kind": .string(kind.rawValue), "at": .string(Wire.string(now))]
        if let minutes { data["minutes"] = .int(minutes) }
        return command(.notifyCustomer, target: order.id, data, at: now)
    }

    /// Neuer Auftrag für denselben Kunden, Ort und Ansprechpartner; auch aus einem fertigen Auftrag
    public func followUp(order id: ObjectID, _ form: FollowUpForm, at now: Date) throws -> PendingOperation {
        try need("order.write")
        guard let order = order(id) else { throw InputError.notFound }
        var data: [String: JSONValue] = ["title": .string(try text(form.title, "title")), "type": .string(form.type), "mine": .bool(form.mine), "assets": .bool(form.takesAssets)]
        if !form.description.isEmpty { data["description"] = .string(form.description) }
        if let due = form.dueOn { data["dueOn"] = .string(due) }
        return command(.followUp, target: order.id, data, at: now)
    }

    /// Heutige Einsätze, die noch bevorstehen oder laufen, der Reihe nach
    public func visitsAhead(at now: Date) -> [Appointment] {
        let today = day(of: now)
        return snapshot.appointments.filter { $0.status == "planned" && day(of: $0.startsAt) == today && $0.endsAt > now && order($0.orderId).map { !$0.status.isSettled } == true }.sorted { ($0.startsAt, $0.id) < ($1.startsAt, $1.id) }
    }
    /// Einsätze für die Startseite: was heute noch bevorsteht. Ist jeder Termin schon vorbei, bleiben die von heute stehen, deren Auftrag noch offen ist.
    public func dayPlan(at now: Date) -> [Appointment] {
        let ahead = visitsAhead(at: now), today = day(of: now)
        guard ahead.isEmpty else { return ahead }
        return snapshot.appointments.filter { $0.status == "planned" && day(of: $0.startsAt) == today && order($0.orderId).map { !$0.status.isSettled } == true }.sorted { ($0.startsAt, $0.id) < ($1.startsAt, $1.id) }
    }
    /// Anschriften der noch ausstehenden Einsätze; zwei Termine am selben Ort sind ein Halt
    public func stops(at now: Date) -> [String] {
        visitsAhead(at: now).compactMap { order($0.orderId)?.site?.address }.filter { !$0.isEmpty }.reduce(into: []) { if $0.last != $1 { $0.append($1) } }
    }

    /// Bestand im eigenen Fahrzeug nach Name oder Nummer
    public func vanStock(search: String = "") -> [StockLine] {
        let words = search.lowercased().split(whereSeparator: \.isWhitespace)
        return snapshot.stock.filter { line in words.allSatisfy { line.name.lowercased().contains($0) || line.number.lowercased().contains($0) } }
    }
}

extension Links {
    /// Fahrt über mehrere Halte in Apple Karten, vom aktuellen Standort aus. Die einheitlichen Adressen gibt es ab iOS 18.4.
    public static func route(_ stops: [String]) -> URL? {
        guard let last = stops.last else { return nil }
        var c = URLComponents(string: "https://maps.apple.com/directions")!
        c.queryItems = stops.dropLast().map { URLQueryItem(name: "waypoint", value: $0) } + [URLQueryItem(name: "destination", value: last), URLQueryItem(name: "mode", value: "driving")]
        return c.url
    }
    public static func mail(_ address: String) -> URL? {
        guard address.contains("@"), let path = address.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else { return nil }
        return URL(string: "mailto:\(path)")
    }
}

// ── Kundenakte ──
/// `GET /api/v1/mobile/customers/{id}`: Abschnitte ohne Leserecht fehlen
public struct CustomerFile: Decodable, Sendable, Equatable {
    public struct Contact: Decodable, Sendable, Equatable, Identifiable {
        public var id: ObjectID; public var name: String; public var jobTitle: String; public var phone: String; public var mobile: String; public var email: String; public var isPrimary: Bool; public var site: String?
        /// Unterwegs zuerst mobil, jede Nummer nur einmal
        public var numbers: [String] { [mobile, phone].filter { !$0.isEmpty }.reduce(into: []) { if !$0.contains($1) { $0.append($1) } } }
    }
    public struct Place: Decodable, Sendable, Equatable, Identifiable {
        public var id: ObjectID; public var name: String; public var street: String; public var postalCode: String; public var city: String; public var phone: String; public var accessNote: String
        public var address: String { Site(id: id, name: name, street: street, postalCode: postalCode, city: city, phone: phone, accessNote: accessNote).address }
    }
    public struct Visit: Decodable, Sendable, Equatable, Identifiable {
        public var id: ObjectID; public var number: String; public var title: String; public var status: OrderStatus; public var workSummary: String?; public var completedAt: Date?; public var leadName: String?
        public var dueOn: String?; public var nextAt: Date?
    }
    public struct OpenTicket: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var number: String; public var title: String; public var status: String; public var priority: Int; public var dueAt: Date?; public var assigneeName: String? }
    public struct OwnedDevice: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var number: String; public var name: String; public var type: String; public var serialNumber: String; public var warrantyUntil: String?; public var site: String? }
    public struct Agreement: Decodable, Sendable, Equatable, Identifiable { public var id: ObjectID; public var number: String; public var title: String; public var endsOn: String? }
    /// Kontingent: Zeit in Minuten oder Geld in Euro netto
    public struct Quota: Decodable, Sendable, Equatable, Identifiable {
        public var id: ObjectID; public var contract: String; public var name: String; public var unit: String; public var free: String; public var frame: String?
        public var isTime: Bool { unit == "time" }
        public var isUsedUp: Bool { (Quantity.decimal(free) ?? 0) <= 0 }
        /// Freie Zeit als „3:30“, auch überzogen als „−0:45“
        public var hours: String {
            let minutes = NSDecimalNumber(decimal: Quantity.decimal(free) ?? 0).intValue, rest = abs(minutes) % 60
            return "\(minutes < 0 ? "−" : "")\(abs(minutes) / 60):\(rest < 10 ? "0" : "")\(rest)"
        }
    }
    public struct Balance: Decodable, Sendable, Equatable { public var open: String; public var overdue: String }

    public var id: ObjectID; public var number: String; public var name: String; public var phone: String; public var email: String; public var blocked: Bool
    public var contacts: [Contact]; public var sites: [Place]; public var visits: [Visit]; public var orders: [Visit]
    public var tickets: [OpenTicket]?; public var devices: [OwnedDevice]?; public var contracts: [Agreement]?; public var accounts: [Quota]?; public var finance: Balance?

    /// Geräte nach Name, Nummer oder Seriennummer
    public func devices(matching search: String) -> [OwnedDevice] {
        let words = search.lowercased().split(whereSeparator: \.isWhitespace)
        return (devices ?? []).filter { d in words.allSatisfy { w in [d.name, d.number, d.serialNumber].contains { $0.lowercased().contains(w) } } }
    }
}

// ── Eigene Woche ──
public struct WorkDay: Decodable, Sendable, Equatable, Identifiable {
    /// JJJJ-MM-TT im Kalender des Betriebs
    public var day: String
    /// Sekunden
    public var work: Int; public var travel: Int; public var `break`: Int
    public var id: String { day }
}
public struct WorkWeek: Sendable, Equatable {
    public var days: [WorkDay]
    public var work: Int { days.reduce(0) { $0 + $1.work } }
    public var travel: Int { days.reduce(0) { $0 + $1.travel } }
    /// Längster Tag; Maß für die Balken
    public var peak: Int { days.map { $0.work + $0.travel }.max() ?? 0 }

    private static var calendar: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = .gmt; return c }
    private static func date(_ day: String) -> Date? {
        let p = day.split(separator: "-").compactMap { Int($0) }
        return p.count == 3 ? calendar.date(from: DateComponents(year: p[0], month: p[1], day: p[2])) : nil
    }
    private static func text(_ date: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date), two = { (n: Int) in n < 10 ? "0\(n)" : "\(n)" }
        return "\(c.year!)-\(two(c.month!))-\(two(c.day!))"
    }
    /// Montag bis Sonntag der Woche, in der `day` liegt, um `weeks` verschoben
    public static func dates(around day: String, weeks: Int = 0) -> [String] {
        guard let date = date(day) else { return [] }
        let back = (calendar.component(.weekday, from: date) + 5) % 7
        return (0..<7).compactMap { calendar.date(byAdding: .day, value: $0 - back + weeks * 7, to: date).map(text) }
    }
}

// ── Wissen ──
public struct ArticleHit: Decodable, Sendable, Equatable, Hashable, Identifiable {
    public var id: ObjectID; public var number: String?; public var title: String; public var summary: String
}
public struct Article: Decodable, Sendable, Equatable {
    public struct File: Decodable, Sendable, Equatable, Identifiable {
        public var id: ObjectID; public var fileName: String; public var mimeType: String; public var url: String
        public var isImage: Bool { mimeType.hasPrefix("image/") }
        public var isPDF: Bool { mimeType == "application/pdf" }
    }
    public var id: ObjectID; public var number: String; public var title: String; public var summary: String; public var html: String; public var category: String?; public var publishedAt: Date; public var files: [File]
    public var blocks: [ArticleBlock] { ArticleBlock.parse(html) }
}
public struct ArticleRun: Sendable, Equatable {
    public var text: String; public var bold = false; public var italic = false; public var code = false; public var link: String?
}
/// Abschnitt eines Artikels. Der Server erzeugt nur wenige, ausgewogene Elemente; die App zeichnet sie selbst statt in einer Webansicht.
public enum ArticleBlock: Sendable, Equatable {
    case heading(Int, [ArticleRun]), paragraph([ArticleRun]), quote([ArticleRun]), code(String)
    case list(ordered: Bool, [[ArticleRun]]), table(header: [[ArticleRun]], rows: [[[ArticleRun]]]), image(path: String, label: String)

    static func parse(_ html: String) -> [ArticleBlock] {
        var out: [ArticleBlock] = [], runs: [ArticleRun] = [], style = ArticleRun(text: "")
        var items: [[ArticleRun]] = [], head: [[ArticleRun]] = [], cells: [[ArticleRun]] = [], rows: [[[ArticleRun]]] = [], images: [ArticleBlock] = []
        func add(_ raw: Substring) {
            guard !raw.isEmpty else { return }
            var run = style
            run.text = unescaped(raw)
            runs.append(run)
        }
        func take() -> [ArticleRun] { defer { runs = [] }; return runs }
        /// Bilder stehen unter dem Absatz, in dem sie vorkommen
        func finish(_ block: ArticleBlock?) { if let block { out.append(block) }; out += images; images = [] }
        var rest = Substring(html), inCode = false
        while let open = rest.firstIndex(of: "<") {
            let before = rest[..<open]
            guard let close = rest[open...].firstIndex(of: ">") else { break }
            // Zeilenumbrüche zwischen den Elementen gehören nicht zum Text
            if inCode || before.contains(where: { !$0.isWhitespace }) || !runs.isEmpty { add(before) }
            let tag = rest[rest.index(after: open)..<close], name = tag.prefix { !$0.isWhitespace }
            rest = rest[rest.index(after: close)...]
            switch name {
            case "p", "li", "h2", "h3", "h4", "blockquote", "td", "th": runs = []
            case "pre": (runs, inCode) = ([], true)
            case "/pre": inCode = false; finish(.code(take().map(\.text).joined()))
            case "/p": let r = take(); finish(r.isEmpty ? nil : .paragraph(r))
            case "/h2", "/h3", "/h4": finish(.heading(Int(String(name.last!)) ?? 2, take()))
            case "/blockquote": finish(.quote(take()))
            case "ul", "ol": items = []
            case "/li": items.append(take())
            case "/ul", "/ol": finish(.list(ordered: name == "/ol", items))
            case "table": (head, rows) = ([], [])
            case "tr": cells = []
            case "/td", "/th": cells.append(take())
            case "/tr": if head.isEmpty && rows.isEmpty { head = cells } else { rows.append(cells) }
            case "/table": finish(.table(header: head, rows: rows))
            case "strong": style.bold = true
            case "/strong": style.bold = false
            case "em": style.italic = true
            case "/em": style.italic = false
            case "code": style.code = true
            case "/code": style.code = false
            case "a": style.link = attribute("href", tag)
            case "/a": style.link = nil
            case "img": if let path = attribute("src", tag) { images.append(.image(path: path, label: attribute("alt", tag) ?? "")) }
            default: break
            }
        }
        return out
    }
    private static func attribute(_ name: String, _ tag: Substring) -> String? {
        guard let start = tag.range(of: " \(name)=\"")?.upperBound, let end = tag[start...].firstIndex(of: "\"") else { return nil }
        return unescaped(tag[start..<end])
    }
    /// Genau die fünf Zeichen, die der Server maskiert; `&amp;` zuletzt, damit nichts doppelt entsteht
    private static func unescaped(_ text: Substring) -> String {
        guard text.contains("&") else { return String(text) }
        return [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&amp;", "&")].reduce(String(text)) { $0.replacing($1.0, with: $1.1) }
    }
}

extension APIClient {
    public func customerFile(_ id: ObjectID) async throws -> CustomerFile { try await get(CustomerFile.self, "/api/v1/mobile/customers/\(id)") }

    public func searchKnowledge(_ text: String) async throws -> [ArticleHit] {
        struct List: Decodable { var value: [ArticleHit] }
        return try await get(List.self, "/api/v1/knowledge/search", query: ["q": text]).value
    }
    public func article(_ id: ObjectID) async throws -> Article { try await get(Article.self, "/api/v1/knowledge/articles/\(id)") }
    /// Bild oder PDF eines Artikels; andere Adressen fragt die App nicht an
    public func articleFile(_ path: String) async throws -> Data {
        guard path.wholeMatch(of: /\/api\/v1\/knowledge\/files\/[0-9a-f-]{36}\/content/) != nil else { throw ClientError.invalidResponse }
        return try await checked("GET", path, headers: ["accept": "*/*"]).body
    }

    /// Eigene Arbeits- und Fahrzeit je Tag; Tage ohne Eintrag stehen mit null da
    public func workWeek(_ days: [String]) async throws -> WorkWeek {
        struct List: Decodable { var value: [WorkDay] }
        guard let first = days.first else { return WorkWeek(days: []) }
        let known = try await get(List.self, "/api/v1/time/days", query: ["from": first, "days": "\(days.count)"]).value
        return WorkWeek(days: days.map { day in known.first { $0.day == day } ?? WorkDay(day: day, work: 0, travel: 0, break: 0) })
    }
}
