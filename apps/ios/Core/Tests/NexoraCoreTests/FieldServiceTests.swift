import Foundation
import Testing
@testable import NexoraCore

@Suite struct FieldServiceTests {
    private static let second = "00000000-0000-4000-8000-000000000020", third = "00000000-0000-4000-8000-000000000021"

    private func visit(_ id: String, _ order: String, _ from: String, _ to: String) -> JSONValue {
        ["id": .string(id), "version": 1, "orderId": .string(order), "startsAt": .string("2026-03-02T\(from):00.000Z"), "endsAt": .string("2026-03-02T\(to):00.000Z"), "status": "planned", "note": "", "customerState": "open", "technicians": []]
    }
    /// Drei Aufträge an zwei Orten, der letzte ist erledigt
    private func day() -> JSONValue {
        guard case .object(var snapshot) = Fixture.snapshot(), case .array(let orders)? = snapshot["orders"], case .object(let order) = orders[0] else { fatalError() }
        let place = { (street: String) -> JSONValue in ["id": .string(Self.third), "name": "", "street": .string(street), "postalCode": "10115", "city": "Berlin", "phone": "", "accessNote": ""] }
        var (first, second, third) = (order, order, order)
        first["site"] = place("Weg 1")
        (second["id"], second["site"]) = (.string(Self.second), place("Allee 2"))
        (third["id"], third["site"], third["status"]) = (.string(Self.third), place("Platz 3"), "completed")
        snapshot["orders"] = .array([.object(first), .object(second), .object(third)])
        snapshot["appointments"] = .array([visit("b", Self.second, "12:00", "13:00"), visit("a", Fixture.order, "09:00", "10:00"), visit("c", Self.third, "14:00", "15:00"), visit("d", Self.second, "06:00", "07:00")])
        return .object(snapshot)
    }
    private func workspace(_ snapshot: JSONValue = Fixture.snapshot(), _ operations: [PendingOperation] = []) throws -> Workspace {
        var state = SyncState()
        state.operations = operations
        return Workspace(try snapshot.as(Snapshot.self), state: state)
    }
    private let now = Wire.date("2026-03-02T08:00:00Z")!

    @Test func meldungGehtMitUhrzeitUndMinuten() async throws {
        let rig = try await Rig.start()
        await rig.server.respond { $0.url.path.hasSuffix("/operations") ? ok(["id": "n1", "replayed": false]) : Fixture.snapshotResponse() }
        let now = rig.clock.now
        try await rig.engine.capture { [try $0.notifyCustomer(order: Fixture.order, .onTheWay, minutes: 20, at: now)] }
        await rig.engine.sync()
        let body = try #require(await rig.server.bodies("/api/v1/mobile/operations").first)
        #expect(body["action"] == "order.notify" && body["target"] == .string(Fixture.order) && body["ifMatch"] == nil)
        #expect(body["data"] == ["kind": "on_the_way", "minutes": 20, "at": .string(Wire.string(now))])
    }
    @Test func verspaetungBrauchtMinuten() throws {
        let w = try workspace()
        #expect(throws: InputError.quantity) { try w.notifyCustomer(order: Fixture.order, .delayed, minutes: nil, at: now) }
        #expect(throws: InputError.quantity) { try w.notifyCustomer(order: Fixture.order, .onTheWay, minutes: 0, at: now) }
        #expect(throws: InputError.transition) { try workspace(Fixture.snapshot(status: "completed")).notifyCustomer(order: Fixture.order, .onTheWay, minutes: nil, at: now) }
    }
    @Test func ausgangSagtObEinAnrufNoetigIst() throws {
        let notice = { (outcome: String) in try (["id": "1", "kind": "delayed", "minutes": 15, "arrivalAt": nil, "outcome": .string(outcome), "by": "Alex", "at": "2026-03-02T08:00:00.000Z"] as JSONValue).as(RoadNotice.self) }
        #expect(try notice("no_address").result.needsCall)
        #expect(try !notice("sent").result.needsCall)
        #expect(try notice("etwas neues").result == .queued)
    }

    @Test func folgeauftragIstSofortDaUndBearbeitbar() throws {
        let w = try workspace()
        var form = FollowUpForm(try #require(w.order(Fixture.order)))
        #expect(form.title == "Access Point tauschen" && form.type == "onsite")
        form.title = "Netzteil einbauen"
        form.dueOn = "2026-03-09"
        let made = try w.followUp(order: Fixture.order, form, at: now)
        let next = try workspace(Fixture.snapshot(), [made]), order = try #require(next.order(made.createdID))
        #expect(order.title == "Netzteil einbauen" && order.partnerId == Fixture.partner && order.originNumber == "SA-1" && order.dueOn == "2026-03-09" && order.status == .new)
        // Die nächste Eingabe baut auf dem noch unbekannten Stand auf
        guard case .command(let note) = try next.addNote(order: order.id, "Teil liegt bereit", at: now).request else { Issue.record("kein Befehl"); return }
        #expect(note.ifMatch == Reference.etag(made.id) && note.target == Reference.id(made.id))
        form.title = " "
        #expect(throws: InputError.required("title")) { try w.followUp(order: Fixture.order, form, at: now) }
        #expect(throws: Never.self) { try workspace(Fixture.snapshot(status: "completed")).followUp(order: Fixture.order, FollowUpForm(order), at: now) }
    }

    @Test func tagesroute() throws {
        let w = try workspace(day())
        #expect(w.visitsAhead(at: now).map(\.id) == ["a", "b"])
        #expect(w.stops(at: now) == ["Weg 1, 10115 Berlin", "Allee 2, 10115 Berlin"])
        #expect(w.stops(at: now.addingTimeInterval(3 * 3600)) == ["Allee 2, 10115 Berlin"])
        #expect(w.dayPlan(at: now).map(\.id) == ["a", "b"])
        // Am Abend stehen die versäumten Termine noch da, der erledigte nicht
        #expect(w.dayPlan(at: now.addingTimeInterval(8 * 3600)).map(\.id) == ["d", "a", "b"])
        let url = try #require(Links.route(w.stops(at: now)))
        #expect(url.absoluteString == "https://maps.apple.com/directions?waypoint=Weg%201,%2010115%20Berlin&destination=Allee%202,%2010115%20Berlin&mode=driving")
        #expect(Links.route([]) == nil)
        #expect(Links.mail("a@example.com")?.absoluteString == "mailto:a@example.com" && Links.mail("") == nil)
    }
    @Test func fahrzeugbestand() throws {
        let w = try workspace()
        #expect(w.vanStock(search: "kab k-1").count == 1 && w.vanStock().count == 1 && w.vanStock(search: "switch").isEmpty)
    }

    @Test func preisUndGarantie() async throws {
        let fake = FakeServer { _ in ok(["SalesPrice": "189.0000", "WarrantyMonths": 24]) }
        #expect(try await client(fake).productTerms("p") == ProductTerms(salesPrice: "189.0000", warrantyMonths: 24))
        #expect(await fake.requests[0].url.path == "/odata/v4/Products(p)")
        #expect(await fake.requests[0].headers["accept"]?.contains("IEEE754Compatible=true") == true)
    }

    @Test func kundenakte() async throws {
        let fake = FakeServer { _ in ok([
            "id": "p", "number": "1", "customerNumber": "", "name": "Bäckerei", "phone": "", "email": "", "blocked": false,
            "contacts": [["id": "k", "name": "Mara", "jobTitle": "", "phone": "030 1", "mobile": "0151 1", "email": "", "isPrimary": true, "site": nil]],
            "sites": [["id": "s", "name": "Filiale", "street": "Weg 1", "postalCode": "10115", "city": "Berlin", "phone": "", "accessNote": ""]],
            "visits": [["id": "v", "number": "2", "title": "Kasse", "type": "onsite", "status": "completed", "workSummary": "Getauscht", "completedAt": "2026-03-01T08:00:00.000Z", "leadName": "Alex"]],
            "orders": [["id": "o", "number": "3", "title": "WLAN", "type": "onsite", "status": "new", "dueOn": nil, "nextAt": nil]],
            "devices": [["id": "d", "number": "5", "name": "Kasse 1", "type": "other", "serialNumber": "SN-77", "warrantyUntil": nil, "site": nil]],
            "accounts": [["id": "a", "contractId": "c", "contract": "Wartung", "name": "Stunden", "unit": "time", "free": "-45.00", "frame": "600.00"], ["id": "b", "contract": "Wartung", "name": "Budget", "unit": "money", "free": "120.50", "frame": nil]],
            "contracts": [],
        ]) }
        let file = try await client(fake).customerFile("p")
        #expect(file.contacts[0].numbers == ["0151 1", "030 1"] && file.sites[0].address == "Weg 1, 10115 Berlin")
        #expect(file.accounts?.map(\.isUsedUp) == [true, false] && file.accounts?[0].hours == "−0:45")
        #expect(file.devices(matching: "sn-77 kasse").count == 1 && file.devices(matching: "drucker").isEmpty)
        #expect(file.tickets == nil && file.finance == nil && file.visits[0].workSummary == "Getauscht")
        #expect(await fake.requests[0].url.path == "/api/v1/mobile/customers/p")
    }

    @Test func woche() async throws {
        let days = WorkWeek.dates(around: "2026-03-01") // Sonntag
        #expect(days == ["2026-02-23", "2026-02-24", "2026-02-25", "2026-02-26", "2026-02-27", "2026-02-28", "2026-03-01"])
        #expect(WorkWeek.dates(around: "2026-03-02", weeks: -1) == days)
        let fake = FakeServer { _ in ok(["value": [["day": "2026-02-24", "work": 7200, "travel": 1800, "break": 900]]]) }
        let week = try await client(fake).workWeek(days)
        #expect(week.days.count == 7 && week.work == 7200 && week.travel == 1800 && week.peak == 9000)
        #expect(await fake.requests[0].url.query()?.contains("from=2026-02-23") == true)
    }

    @Test func artikelOhneWebansicht() async throws {
        let html = """
        <h2>Kasse &amp; Drucker</h2>
        <p>Erst <strong>Strom</strong> prüfen, dann <a href="https://example.com/?a=1&amp;b=2">Anleitung</a> &lt;lesen&gt;.</p>
        <ol><li>Aus</li><li>An mit <code>F2</code></li></ol>
        <pre>a &lt; b
          c</pre>
        <table><thead><tr><th>Code</th><th>Text</th></tr></thead><tbody><tr><td>1</td><td></td></tr></tbody></table>
        <p><img src="/api/v1/knowledge/files/00000000-0000-4000-8000-000000000001/content" alt="Rückseite"></p>
        <blockquote>Achtung</blockquote>
        """
        let run = { (text: String) in ArticleRun(text: text) }
        let blocks = ArticleBlock.parse(html)
        #expect(blocks == [
            .heading(2, [run("Kasse & Drucker")]),
            .paragraph([run("Erst "), ArticleRun(text: "Strom", bold: true), run(" prüfen, dann "), ArticleRun(text: "Anleitung", link: "https://example.com/?a=1&b=2"), run(" <lesen>.")]),
            .list(ordered: true, [[run("Aus")], [run("An mit "), ArticleRun(text: "F2", code: true)]]),
            .code("a < b\n  c"),
            .table(header: [[run("Code")], [run("Text")]], rows: [[[run("1")], []]]),
            .image(path: "/api/v1/knowledge/files/00000000-0000-4000-8000-000000000001/content", label: "Rückseite"),
            .quote([run("Achtung")]),
        ])
        #expect(ArticleBlock.parse("<p>offen <strong").isEmpty)
        let fake = FakeServer { _ in HTTPResponse(status: 200, headers: [:], body: Data([1])) }, api = try client(fake)
        #expect(try await api.articleFile("/api/v1/knowledge/files/00000000-0000-4000-8000-000000000001/content") == Data([1]))
        await #expect(throws: ClientError.invalidResponse) { try await api.articleFile("https://example.com/bild.png") }
    }
}
