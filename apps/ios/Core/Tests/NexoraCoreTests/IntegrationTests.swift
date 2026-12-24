import Foundation
import Testing
@testable import NexoraCore
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Gegen ein laufendes API mit Beispieldaten. Nur mit NEXORA_TEST_URL; eine Datenbank zum Wegwerfen verwenden.
private let testURL = ProcessInfo.processInfo.environment["NEXORA_TEST_URL"]

/// Übernimmt die Rolle des Browserfensters: meldet eine Person an und gibt die App frei.
private func approve(_ request: AuthorizationRequest, email: String) async throws -> URL {
    let http = URLSessionTransport(), origin = request.server.origin
    func call(_ method: String, _ path: String, _ headers: [String: String] = [:], _ body: JSONValue? = nil) async throws -> HTTPResponse {
        try await http.send(HTTPRequest(method: method, url: URL(string: origin + path)!, headers: headers.merging(["content-type": "application/json"]) { a, _ in a }, body: try body.map { .data(try Wire.encoder().encode($0)) }))
    }
    let start = try await http.send(HTTPRequest(url: request.url))
    #expect(start.status == 302)
    let target = try #require(start.headers["location"]), id = target.split(separator: "/").last!
    let login = try await call("POST", "/api/v1/auth/login", [:], ["email": .string(email), "password": "Demo-Zugang-2026!"])
    #expect(login.status == 200)
    let session = try #require(login.headers["set-cookie"]), cookie = String(session.split(separator: ";")[0])
    let csrf = try #require(try await call("GET", "/api/v1/me", ["cookie": cookie, "x-csrf-token": "Fetch"]).headers["x-csrf-token"])
    let approved = try await call("POST", "/api/v1/oauth/requests/\(id)/approve", ["cookie": cookie, "x-csrf-token": csrf], [:])
    let answer = try Wire.decoder().decode(JSONValue.self, from: approved.body), location = try #require(answer["location"]?.stringValue)
    return try #require(URL(string: location))
}

/// Schneidet Antworten ab, nachdem der Server sie verarbeitet hat: der schwierigste Fall für Wiederholungen.
private actor Unreliable: HTTPTransport {
    let inner = URLSessionTransport()
    var losing = false
    private(set) var renewals = 0
    func lose(_ value: Bool) { losing = value }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        if request.url.path == "/oauth/token" { renewals += 1 }
        let response = try await inner.send(request)
        if losing, request.method == "POST" { throw Lost() }
        return response
    }
}

@Suite(.serialized, .enabled(if: testURL != nil)) struct IntegrationTests {
    private func signIn(_ email: String = "technik@nordlicht.example") async throws -> (Session, SyncEngine, Unreliable, MemoryCredentials) {
        let http = Unreliable(), store = MemoryCredentials(), address = try ServerAddress(testURL!, allowsLocalHTTP: true)
        let session = try Session(transport: http, credentials: store, store: LocalStore(root: temporaryFolder()), language: "de")
        try await session.check(address)
        let request = AuthorizationRequest(server: address, deviceName: "Integrationstest", sha256: sha256)
        let (account, engine) = try await session.signIn(request, callback: try await approve(request, email: email))
        #expect(account.tenantName.contains("Nordlicht"))
        await engine.sync()
        #expect(await engine.current().phase == .idle)
        return (session, engine, http, store)
    }

    /// Ein Einsatz ohne Netz, mit verlorenen Antworten, bis zur Unterschrift
    @Test func wholeJobOfflineThenSigned() async throws {
        let (session, engine, http, _) = try await signIn()
        let base = try #require(await engine.current().workspace), now = Date()
        let partner = try #require(base.snapshot.partners.first { !$0.blocked }), activity = try #require(base.snapshot.activityTypes.first)
        // Laufenden Timer aus einem früheren Lauf beenden
        if base.snapshot.timer != nil { try await engine.capture { [try $0.timer(.stop, at: now)] }; await engine.sync() }

        let at = { @Sendable (minutes: Double) in now.addingTimeInterval(minutes * 60) }
        let order = try await engine.capture { [try $0.newOrder(partner: partner.id, type: "onsite", title: "Integrationstest", description: "Offline angelegt", at: at(-10))] }[0].createdID
        let item = try await engine.capture { [try $0.addItem(order: order, title: "Funktion prüfen", at: at(-9))] }[0].createdID
        try await engine.capture { [try $0.startTimer(order: order, activity: activity.id, kind: .travel, at: at(-8))] }
        try await engine.capture { [try $0.startTimer(order: order, activity: activity.id, kind: .work, at: at(-6))] }
        try await engine.capture { [try $0.setItem(order: order, item: item, state: .done, result: "ok", at: at(-5))] }
        try await engine.capture { [try $0.addNote(order: order, "Notiz vom Einsatz", at: at(-5))] }
        try await engine.capture { [try $0.addPosition(order: order, kind: .mileage, description: "Anfahrt", quantity: "12,5", unit: "km", at: at(-5))] }
        let file = try await engine.saveFile(Data([0xff, 0xd8, 0xff, 0xe0, 0, 16]) + Data("JFIF\0".utf8) + Data(repeating: 7, count: 300) + Data([0xff, 0xd9]))
        try await engine.capture { [try $0.photo(.order, id: order, title: "Schaltschrank", file: file, at: at(-4))] }
        if let stock = base.snapshot.stock.first(where: { $0.tracking == .none }) {
            try await engine.capture { [try $0.withdraw(order: order, kind: .service, product: stock.productId, name: stock.name, unit: stock.unit, tracking: .none, quantity: "1", location: stock.locationId, at: at(-3))] }
        }
        try await engine.capture { [try $0.timer(.stop, at: at(-2), description: "Austausch")] }
        try await engine.capture { [try $0.setStatus(order: order, to: .completed, workSummary: "Gerät ausgetauscht", at: at(-1))] }

        // Jede Antwort geht einmal verloren; danach wird jeder Vorgang unter seiner UUID wiederholt
        let total = await engine.current().open.count
        for _ in 0..<(total * 2 + 2) where await !engine.current().open.isEmpty {
            await http.lose(true)
            await engine.sync()
            #expect(await engine.current().phase == .offline)
            await http.lose(false)
            let before = await engine.current().open.count
            await engine.sync()
            #expect(await engine.current().open.count < before)
        }
        let state = await engine.current()
        #expect(state.operations.isEmpty, "\(state.operations.map(\.status))")
        let done = try #require(state.workspace?.order(order))
        #expect(done.status == .completed && done.workSummary == "Gerät ausgetauscht" && done.internalNote.contains("Notiz vom Einsatz"))
        #expect(done.items.count == 1 && done.items[0].state == .done && done.positions.map(\.quantity) == ["12.500"])
        #expect(done.times.count == 1 && done.times[0].travelSeconds == 120 && done.times[0].workSeconds == 240)
        #expect(state.workspace?.snapshot.timer == nil)

        try await engine.capture { [try $0.createReport(order: order, at: Date())] }
        await engine.sync()
        let report = try #require(await engine.current().workspace?.order(order)?.reports.first)
        #expect(try await session.api.report(report.id).starts(with: Data("%PDF".utf8)))
        let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")!
        try await engine.capture { [try $0.confirm(order: order, report: report, name: "Jonas Kern", signature: png, at: Date())] }
        await engine.sync()
        #expect(await engine.current().workspace?.order(order)?.reports.first?.confirmedBy == "Jonas Kern")
        #expect(await engine.current().open.isEmpty)
        #expect(try await session.signOut().revoked)
    }

    @Test func realConflictBetweenTwoDevices() async throws {
        let (_, van, _, _) = try await signIn(), (_, desk, _, _) = try await signIn(), now = Date()
        let partner = try #require(await van.current().workspace?.snapshot.partners.first { !$0.blocked })
        let order = try await van.capture { [try $0.newOrder(partner: partner.id, type: "remote", title: "Konflikt", description: "", at: now)] }[0].createdID
        let item = try await van.capture { [try $0.addItem(order: order, title: "Punkt", at: now)] }[0].createdID
        await van.sync(); await desk.sync()
        let (orderID, itemID) = (await van.current().resolve(order), await van.current().resolve(item))
        try await desk.capture { [try $0.setItem(order: orderID, item: itemID, state: .done, result: "Büro", at: now), try $0.addNote(order: orderID, "Büro", at: now)] }
        await desk.sync()
        #expect(await desk.current().open.isEmpty)
        try await van.capture { [try $0.setItem(order: orderID, item: itemID, state: .done, result: "vor Ort", at: now), try $0.addNote(order: orderID, "vor Ort", at: now)] }
        await van.sync()
        let decisions = await van.current().decisions
        #expect(decisions.count == 1)
        let decision = try #require(decisions.first)
        try await van.keepMine(decision.id)
        await van.sync()
        let shown = try #require(await van.current().workspace?.order(orderID))
        #expect(shown.items[0].result == "vor Ort" && shown.internalNote == "Büro\nvor Ort")
    }

    @Test func parallelRenewalKeepsTheDeviceConnected() async throws {
        let (session, engine, http, store) = try await signIn()
        for _ in 0..<3 {
            // Der Server löscht das alte Token beim Erneuern; ein ungültiges löst die Erneuerung aus
            var broken = try #require(store.load())
            broken.accessToken = "ungueltig"
            store.save(broken)
            let again = try Session(transport: http, credentials: store, store: LocalStore(root: temporaryFolder()), language: "de")
            let before = await http.renewals
            try await withThrowingTaskGroup(of: Void.self) { group in
                for _ in 0..<12 { group.addTask { _ = try await again.api.find(code: "AX3-70012") } }
                try await group.waitForAll()
            }
            #expect(await http.renewals == before + 1)
        }
        _ = (session, engine)
    }

    @Test func lookupsUseTheRealShapes() async throws {
        let (session, engine, _, _) = try await signIn()
        #expect(try await session.api.find(code: "ax3-70012").first?.type == .serial)
        #expect(try await session.api.searchPartners("Lindental").isEmpty == false)
        #expect(try await session.api.searchProducts("Access").first?.tracking == .serial)
        await #expect(throws: ServerError.self) { try await session.api.report(Fixture.order) }
        #expect(try await session.api.registerPush(token: Data(repeating: 1, count: 32), sandbox: true) == false) // hier ohne APNs-Schlüssel
        // Alle Eingabearten der Schnellerfassung
        let partner = try #require(await engine.current().workspace?.snapshot.partners.first { !$0.blocked }), now = Date()
        try await engine.capture { w in
            var new = [try w.newTicket(partner: partner.id, type: "incident", title: "App-Ticket", description: "Test", at: now)]
            if w.snapshot.may("ci.write") { new.append(try w.newAsset(partner: partner.id, type: "network", name: "Switch", serialNumber: "S-1", at: now)) }
            return new
        }
        let ticket = try #require(await engine.current().open.first).createdID
        try await engine.capture { [try $0.message(ticket: ticket, "interne Notiz", isPublic: false, at: now)] }
        await engine.sync()
        #expect(await engine.current().open.map(\.status) == [])
        try await engine.capture { [try $0.setStatus(ticket: ticket, to: "in_progress", at: now)] }
        await engine.sync()
        #expect(await engine.current().open.map(\.status) == [])
        let shown = await engine.current().workspace?.ticket(ticket)
        #expect(shown?.messages.map(\.body) == ["interne Notiz"])
    }
}
