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

/// Legt die PIN der Kasse wie im Browser fest
private func setPIN(_ pin: String, email: String) async throws {
    let http = URLSessionTransport(), origin = testURL!
    func call(_ method: String, _ path: String, _ headers: [String: String] = [:], _ body: JSONValue? = nil) async throws -> HTTPResponse {
        try await http.send(HTTPRequest(method: method, url: URL(string: origin + path)!, headers: headers.merging(["content-type": "application/json"]) { a, _ in a }, body: try body.map { .data(try Wire.encoder().encode($0)) }))
    }
    let login = try await call("POST", "/api/v1/auth/login", [:], ["email": .string(email), "password": "Demo-Zugang-2026!"])
    let cookie = String(try #require(login.headers["set-cookie"]).split(separator: ";")[0])
    let csrf = try #require(try await call("GET", "/api/v1/me", ["cookie": cookie, "x-csrf-token": "Fetch"]).headers["x-csrf-token"])
    #expect(try await call("PUT", "/api/v1/cash/pin", ["cookie": cookie, "x-csrf-token": csrf], ["pin": .string(pin)]).status == 204)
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

extension Workspace {
    /// Heute im Kalender des Betriebs
    fileprivate static func testDay() -> String {
        let f = DateFormatter()
        (f.locale, f.timeZone, f.dateFormat) = (Locale(identifier: "en_US_POSIX"), TimeZone(identifier: "Europe/Berlin"), "yyyy-MM-dd")
        return f.string(from: Date())
    }
}

@Suite(.serialized, .enabled(if: testURL != nil)) struct IntegrationTests {
    fileprivate func signIn(_ email: String = "technik@nordlicht.example") async throws -> (Session, SyncEngine, Unreliable, MemoryCredentials) {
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
        // Jeder Lauf braucht einen neuen Inhalt: Dieselbe Datei wäre derselbe Beleg
        let slip = try await engine.saveFile(Data([0xff, 0xd8, 0xff, 0xe0, 0, 16]) + Data("JFIF\0\(PendingOperation.newID())".utf8) + Data([0xff, 0xd9]))
        try await engine.capture { [try $0.receipt(paidWith: .own, note: "Parkgebühr", order: order, file: slip, at: at(-4))] }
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
        #expect(state.workspace?.snapshot.receipts?.filter { $0.orderId == done.id }.map(\.note) == ["Parkgebühr"])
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
        // Ohne eingeschalteten Versand lehnt der Server ab, statt etwas vorzutäuschen
        let onServer = try #require(await engine.current().workspace?.order(order)?.id), mails = try await session.api.reportMails(order: onServer)
        do {
            let state = try await session.api.mailReport(report.id, to: "kunde@example.org", message: "", operation: UUID())
            #expect(state != .failed)
            #expect(try await session.api.reportMails(order: onServer).value.count == mails.value.count + 1)
        } catch let error as ServerError { #expect(error.code == "MAIL_OFF") }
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

    /// Zwei Änderungen ohne Netz an derselben Reparatur, im Büro inzwischen beide Angaben geändert: Beide Male entscheidet die Person.
    @Test func everyForeignChangeOfARepairIsShown() async throws {
        let (_, van, _, _) = try await signIn(), (_, desk, _, _) = try await signIn(), now = Date()
        let known = try #require(await van.current().workspace?.snapshot.repairs.first { $0.deviceName == "Belegscanner DS-20" }), id = known.id
        func edit(_ engine: SyncEngine, _ change: @escaping @Sendable (inout RepairForm) -> Void) async throws {
            try await engine.capture { w in
                let r = w.repair(id)!
                var form = RepairForm(r)
                change(&form)
                return [try w.update(r, form, at: now)].compactMap { $0 }
            }
        }
        let run = UUID().uuidString.prefix(6)
        try await edit(van) { $0.storagePlace = "Wagen \(run)" }
        try await edit(van) { $0.internalNote = "vor Ort \(run)" }
        try await edit(desk) { $0.storagePlace = "Büro \(run)"; $0.internalNote = "Büro \(run)" }
        await desk.sync()
        #expect(await desk.current().open.isEmpty)
        await van.sync()
        let first = try #require(await van.current().decisions.first)
        #expect(await van.current().decisions.count == 1)
        try await van.keepMine(first.id)
        await van.sync()
        let second = try #require(await van.current().decisions.first)
        #expect(second.id != first.id)
        try await van.keepTheirs(second.id)
        await van.sync()
        let shown = try #require(await van.current().workspace?.repair(id))
        #expect(shown.storagePlace == "Wagen \(run)" && shown.internalNote == "Büro \(run)")
        #expect(await van.current().open.isEmpty)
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

    /// Kasse: geteilt zahlen, Bon mit Strichcode finden, einzelne Position zurücknehmen, Auswertung, E-Mail und PIN
    @Test func registerSplitReturnAndLock() async throws {
        let (session, _, _, _) = try await signIn("vertrieb@nordlicht.example"), api = session.api
        let found = try #require(try await api.cashRegisters().first { $0.code == "DEMO" }), register = found.shift == nil ? try await api.openCashRegister(found.id) : found
        var cart = CashCart()
        cart.add(try #require(try await api.cashProducts("412003").first), quantity: 3); cart.add(try #require(try await api.cashProducts("412024").first))
        var free = CashLineForm(unit: "Stück")
        (free.name, free.price, free.quantity) = ("Freie Position", "12,50", "2")
        free.save(to: &cart)
        var own = CashLineForm(cart.lines[1])
        (own.name, own.price) = ("Eigener Text", "19,99")
        own.save(to: &cart)
        let full = try await api.cashPreview(try #require(cart.body))
        #expect(Cash.granted(full.discount) == nil && full.lines.count == cart.lines.count)
        cart.lines[0].reduction = .percent("10"); cart.lines[2].reduction = .gross("2.00")
        let preview = try await api.cashPreview(try #require(cart.body))
        #expect(preview.discount(of: 2).flatMap(Quantity.decimal) == 2 && preview.discount(of: 1) == nil)
        // Belege rechnen von netto: Je Rechengang kann ein Cent Rundung bleiben
        let cent = Decimal(string: "0.01")!, (whole, before) = (Quantity.decimal(full.gross)!, Quantity.decimal(preview.gross)!)
        #expect(abs(Quantity.decimal(preview.worth(of: nil))! - whole) <= cent)
        cart.discount = .gross("5.00")
        let due = try await api.cashPreview(try #require(cart.body)).gross
        #expect(abs(before - Quantity.decimal(due)! - 5) <= cent)
        var tooHigh = cart
        tooHigh.discount = .gross("99999.00")
        let refused = tooHigh.body
        await #expect(throws: ServerError.self) { _ = try await api.cashPreview(try #require(refused)) }
        var tender = CashTender(way: .split, due: due, given: "500", card: "1,50")
        let sold = try await api.send(try #require(CashOrder.sale(cart, at: register.id, by: tender.method, given: tender.tendered, card: tender.cardPart)))
        #expect(sold.lines?.contains { $0.name == "Freie Position" } == true && sold.lines?.contains { $0.name.contains("Eigener Text") } == true)
        #expect(sold.discount.flatMap(Quantity.decimal).map { $0 > 7 } == true)
        // Ob die Kasse den Link anbietet, entscheidet ihre Einstellung
        if register.receiptDownload == true {
            let link = try await api.cashReceiptLink(sold.id), again = try await api.cashReceiptLink(sold.id)
            #expect(link == again && URL(string: link.url)?.fragment != nil)
        } else { await #expect(throws: ServerError.self) { _ = try await api.cashReceiptLink(sold.id) } }
        #expect(sold.gross == due && sold.parts.count == 2 && sold.returnable == true && Quantity.decimal(sold.change ?? "") == Quantity.decimal(tender.change ?? ""))
        tender.card = due
        #expect(!tender.isReady)
        #expect(try await api.lastCashReceipt(register.id)?.id == sold.id)
        #expect(try await api.cashReceipt(number: try #require(Cash.receiptNumber(sold.code, register: register.code)), code: register.code, at: register.id)?.method == "split")
        let bon = try await api.cashBon(.receipt(sold.id, copy: false))
        #expect(bon.lines.contains { $0.barcode?.text == sold.code && $0.barcode!.widths.count > 10 } && bon.lines.contains { ($0.cells?.count ?? 0) > 1 })
        for qr in bon.lines.compactMap(\.qr) { #expect(qr.modules.count > 100) }

        var form = CashReturnForm(sold)
        form.step(form.lines[0], by: 1)
        form.reason = "Passt nicht"
        let back = try await api.send(try #require(form.order(at: register.id)))
        #expect(back.kind == "return" && Quantity.decimal(back.gross) == -(Quantity.decimal(form.estimate)!))
        #expect(try await api.cashReceipt(sold.id).lines?.first?.left.flatMap(Quantity.decimal) == 2)

        let today = Workspace.testDay(), report = try await api.cashReport(register.id, from: today, to: today)
        #expect(report.sales >= 1 && !report.products.isEmpty && Quantity.decimal(report.returns)! > 0)
        do { _ = try await api.mailCashReceipt(sold.id, to: "kunde@example.com", operation: UUID()) } catch let error as ServerError { #expect(error.code == "MAIL_OFF") }

        // Die PIN entsteht am Computer; die App prüft sie nur
        try await setPIN("90817", email: "vertrieb@nordlicht.example")
        #expect(try await api.hasCashPIN())
        do { try await api.unlockCash("4711"); Issue.record("Falsche PIN angenommen") } catch let error as ServerError { #expect(error.code == "CASH_PIN_WRONG") }
        try await api.unlockCash("90817")
    }

    /// Unterwegs: melden, Folgeauftrag, Kundenakte, Wissen, eigene Woche
    @Test func fieldServiceExtras() async throws {
        let (session, engine, _, _) = try await signIn()
        let base = try #require(await engine.current().workspace), order = try #require(base.snapshot.orders.first { !$0.status.isSettled })
        try await engine.capture { [try $0.notifyCustomer(order: order.id, .onTheWay, minutes: 25, at: Date())] }
        await engine.sync()
        #expect(await engine.current().open.map(\.status) == [])
        let told = try #require(await engine.current().workspace?.order(order.id)?.notices?.first)
        #expect(told.kind == .onTheWay && told.minutes == 25 && RoadNotice.Outcome(rawValue: told.outcome) != nil)
        var form = FollowUpForm(order)
        form.title = "Folgetermin App"
        try await engine.capture { [form] in [try $0.followUp(order: order.id, form, at: Date())] }
        await engine.sync()
        #expect(await engine.current().open.map(\.status) == [])
        #expect(await engine.current().workspace?.snapshot.orders.first { $0.title == "Folgetermin App" }?.originNumber == order.number)

        let file = try await session.api.customerFile(order.partnerId)
        #expect(file.id == order.partnerId && !file.name.isEmpty && file.orders.contains { $0.title == "Folgetermin App" })
        if let hit = try await session.api.searchKnowledge("Drucker").first { #expect(try await session.api.article(hit.id).blocks.isEmpty == false) }
        let week = try await session.api.workWeek(WorkWeek.dates(around: Workspace.testDay()))
        #expect(week.days.count == 7)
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

/// Werkstatt, Inventur und Lager gegen den echten Server
extension IntegrationTests {
    private static let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")!

    /// Fremdgerät eines neuen Kunden: Akte, Ticket und Verlauf entstehen in einem Schritt, der zweite Besuch wird erkannt.
    @Test func estimateShowsWhatTheCustomerSigns() async throws {
        let (session, _, _, _) = try await signIn(), api = session.api
        let repair = try #require(try await api.findRepairs(code: "KT3-88120").first)
        let data = try await api.estimates(of: repair.id), estimate = try #require(data.estimates.first)
        #expect(data.remoteSignature && !estimate.items.isEmpty && estimate.sha256.count == 64 && Quantity.decimal(estimate.gross) != nil)
        #expect(try await api.estimatePaper(estimate.id).starts(with: Data("%PDF".utf8)))
    }

    /// Voranschlag, Herstellervorgang, Stempel und Gerät am Auftrag mit den echten Antworten des Servers
    /// Kasse im Übungsbetrieb: öffnen, verkaufen, stornieren, abschließen, drucken
    @Test func registerFromOpenToClose() async throws {
        let (session, _, _, _) = try await signIn("vertrieb@nordlicht.example"), api = session.api
        let register = try #require(try await api.cashRegisters().first { $0.code == "DEMO" })
        #expect(register.isTraining)
        let open = register.shift == nil ? try await api.openCashRegister(register.id) : register
        var cart = CashCart()
        cart.add(try #require(try await api.cashProducts("412003").first)); cart.add(try #require(try await api.cashProducts("412024").first))
        try await api.startCashReceipt(cart.receipt, at: register.id)
        let groups = try await api.cashProductGroups(), accessories = try #require(groups.first { $0.name == "Netzwerk und Zubehör" })
        #expect(groups.last?.id == CashGroup.none)
        #expect(try await api.cashProducts("", group: accessories.id).contains { $0.number == "412003" })
        let preview = try await api.cashPreview(try #require(cart.body))
        #expect(preview.lines.count == 2 && !preview.needsCustomer)
        let order = try #require(CashOrder.sale(cart, at: register.id, by: .cash, given: "100")), sold = try await api.send(order)
        #expect(sold.gross == preview.gross && sold.change == Cash.change(given: "100", due: preview.gross) && sold.training && !sold.isUnsigned)
        // Dieselbe Kennung bucht nur einmal
        #expect(try await api.send(order).number == sold.number)
        #expect(try await api.cashBon(.receipt(sold.id, copy: false)).lines.contains { $0.text?.contains("ÜBUNG") == true })
        #expect(try await api.cashBonPDF(.receipt(sold.id, copy: true)).starts(with: Data("%PDF".utf8)))
        #expect(try await api.cashBonRaw(.receipt(sold.id, copy: false), narrow: false, drawer: true).starts(with: Data([0x1B, 0x40])))
        let back = try await api.send(.void(sold.id, reason: "Test", defective: false, at: register.id))
        #expect(back.kind == "void" && back.gross == "-" + sold.gross)
        #expect(try await api.cashReceipts(register.id).first { $0.id == sold.id }?.voided == true)
        _ = try await api.send(.movement(.transitIn, amount: "50", note: "Wechselgeld", at: register.id))
        let shift = try await api.cashShift(try #require(open.shift).id), closed = try await api.closeCashRegister(register.id, counted: shift.expected, note: "")
        #expect(closed.counted == shift.expected && Quantity.decimal(shift.expected)! >= 50)
        #expect(try await api.cashRegister(register.id).shift == nil)
    }

    /// Ladenalltag im Übungsbetrieb: Gutschein, Kaufzettel, Abholschein, Kundenbestellung mit Anzahlung, Rückgabe als Gutschein, Zählprotokoll
    @Test func shopFromSlipToVoucher() async throws {
        let (session, _, _, _) = try await signIn("vertrieb@nordlicht.example"), api = session.api
        let found = try #require(try await api.cashRegisters().first { $0.code == "DEMO" }), register = found.shift == nil ? try await api.openCashRegister(found.id) : found
        let cable = try #require(try await api.cashProducts("412003").first)
        func sell(_ cart: CashCart, given: String? = nil) async throws -> CashReceipt {
            let due = try await api.cashPreview(try #require(cart.body), at: register.id).payable, tender = CashTender(way: .cash, due: due, given: given ?? "")
            #expect(tender.isReady)
            return try await api.send(try #require(CashOrder.sale(cart, at: register.id, by: tender.method, given: tender.tendered, card: tender.cardPart)))
        }
        // Artikelauskunft
        let info = try await api.cashProductInfo(cable.id)
        #expect(info.number == "412003" && info.forShop && info.product.gross == cable.gross && !info.locations.isEmpty)
        #expect(try await api.cashScan("412003") == CashHit(type: .product, id: cable.id))
        await #expect(throws: ServerError.self) { _ = try await api.cashScan("GIBT-ES-NICHT") }

        // Kaufnachweis und Aktion; Preise setzt nur, wer das Recht dazu hat
        _ = try await api.cashPurchases("412003")
        if try await api.cashPrices("412005", status: .active).isEmpty {
            let product = try #require(try await api.cashProducts("412005").first)
            var offer = CashPriceForm(product)
            offer.gross = "1,23"
            let made = try await api.create(offer)
            #expect(made.status == .active && made.gross == "1.23" && made.validTo == Cash.day(Date()))
            let now = try await api.cashProductInfo(product.id)
            #expect(now.gross == "1.23" && now.until == made.validTo && now.regular == product.gross)
            try await api.end(made)
        }
        // Gutschein verkaufen; den Code trägt nur der Ausdruck
        var cart = CashCart()
        cart.voucherSales = ["50"]
        let bought = try await sell(cart, given: "100"), voucher = try #require(bought.soldVouchers.first)
        #expect(bought.gross == "50.00" && bought.change == "50.00" && voucher.balance == "50.00")
        let code = try #require(try await api.cashBon(.voucher(voucher.id)).lines.compactMap(\.barcode?.text).compactMap(Cash.voucherCode).first)
        #expect(try await api.cashScan(code) == CashHit(type: .voucher, id: voucher.id))
        #expect(try await api.findCashVoucher(code).status == .active)
        #expect(try await api.cashVoucher(voucher.id).entries?.count == 1)
        #expect(try await api.cashVouchers(String(code.suffix(4))).contains { $0.id == voucher.id })

        // Kaufzettel schreiben, ändern, scannen, mit Gutschein bezahlen, Ware gegen Abholschein
        var form = CashSlipForm()
        form.cart.add(cable.withoutSerial, quantity: 2); form.cart.discount = .percent("10")
        (form.customerName, form.note, form.hasPickup) = ("Laufkunde", "Rampe", true)
        let quote = try await api.cashQuote(form.cart), draft = try await api.save(form)
        #expect(draft.gross == quote.gross && draft.status == .open && draft.items?.count == 1)
        var change = CashSlipForm(draft, cart: try await api.cashCart(from: draft, isSale: false))
        change.cart.step(cable.id, by: 1)
        let slip = try await api.save(change)
        #expect(slip.id == draft.id && slip.version > draft.version && slip.items?.first?.quantity.hasPrefix("3") == true)
        // Der alte Stand darf nichts mehr überschreiben
        await #expect(throws: ServerError.self) { _ = try await api.save(change) }
        #expect(try await api.cashScan(slip.number) == CashHit(type: .slip, id: slip.id))
        #expect(try await api.cashSlips(slip.number, status: .open).first?.id == slip.id)
        #expect(try await api.cashBon(.slip(slip.id)).lines.contains { $0.barcode?.text == slip.number })
        var paid = try await api.cashCart(from: slip, isSale: true)
        #expect(paid.slip?.gross == slip.gross && paid.pickup == true && paid.pickupNote == "Rampe")
        paid.vouchers = [code]
        let preview = try await api.cashPreview(try #require(paid.body), at: register.id)
        #expect(preview.gross == slip.gross && preview.redeemed?.first?.balance == "50.00")
        let local = Cash.redeem([(code, "50.00")], due: preview.gross)
        #expect(Quantity.decimal(local.due) == Quantity.decimal(preview.payable) && Quantity.decimal(local.used[0].left) == Quantity.decimal(preview.redeemed![0].left))
        let sale = try await sell(paid), pickup = try #require(sale.pickup)
        let proof = try #require(try await api.cashPurchases(sale.code).first)
        #expect(proof.receiptId == sale.id && proof.registerId == register.id && Quantity.decimal(proof.left) == 3)
        #expect(sale.total == slip.gross && sale.usedVouchers.first?.id == voucher.id)
        #expect(try await api.cashBon(.gift(sale.id)).lines.allSatisfy { $0.right == nil || $0.right?.contains("€") != true })
        let waiting = try await api.cashPickup(pickup.id)
        #expect(waiting.status == .open && waiting.items?.first?.quantity.hasPrefix("3") == true && waiting.note == "Rampe")
        #expect(try await api.cashBonPDF(.pickup(pickup.id)).starts(with: Data("%PDF".utf8)))
        let handed = try await api.handOut(waiting, to: "A. Probe", note: "")
        #expect(handed.status == .done && handed.collectedBy == "A. Probe")
        await #expect(throws: ServerError.self) { _ = try await api.handOut(waiting, to: "B. Probe", note: "") }

        // Rückgabe als Gutschein
        var back = CashReturnForm(try await api.cashReceipt(sale.id))
        back.takeAll()
        (back.reason, back.payment) = ("Umtausch", .voucher)
        let returned = try await api.send(try #require(back.order(at: register.id)))
        #expect(returned.kind == "return" && Quantity.decimal(returned.gross) == 0 && returned.soldVouchers.first.map { Quantity.decimal($0.amount) } == Quantity.decimal(slip.gross))

        // Ware bestellen, anzahlen, abholen
        var wish = CashOrderForm()
        wish.cart.add(cable.withoutSerial, quantity: 1)
        (wish.isNewCustomer, wish.walkIn.lastName, wish.walkIn.phone, wish.hasDate) = (true, "Probe", "040 5550\(Int.random(in: 1000...9999))", true)
        #expect(wish.isReady)
        let order = try await api.create(wish)
        #expect(order.partnerName.contains("Probe") && order.deliveryDate == Cash.day(wish.date) && order.items?.first?.open.hasPrefix("1") == true)
        #expect(try await api.cashOrders(order.number).first?.id == order.id)
        #expect(try await api.cashBonPDF(.order(order.id)).starts(with: Data("%PDF".utf8)))
        cart = CashCart()
        cart.deposit = order.deposit("1")
        let advance = try await sell(cart)
        #expect(advance.gross == "1.00" && advance.orderNumber ?? order.number == order.number)
        cart = CashCart()
        cart.order = CashCollectForm(order).cart
        let goods = try await api.cashPreview(try #require(cart.body), at: register.id)
        #expect(!goods.others.isEmpty && goods.gross == goods.payable)
        #expect(try await sell(cart).kind == "sale")

        // Verkäufer und ausstehende Gutscheine in der Auswertung, Abschluss mit Zählprotokoll
        let today = Workspace.testDay(), report = try await api.cashReport(register.id, from: today, to: today)
        #expect(report.vouchers.map { $0.count > 0 } == true && report.sellers != nil)
        let shift = try await api.cashShift(try #require(try await api.cashRegister(register.id).shift).id), pieces = Dictionary(uniqueKeysWithValues: Cash.changePieces(shift.expected).map { ($0.value, $0.count) })
        #expect(Quantity.decimal(Cash.counted(pieces)) == Quantity.decimal(shift.expected))
        await #expect(throws: ServerError.self) { _ = try await api.closeCashRegister(register.id, counted: "1", note: "Test", pieces: pieces) }
        #expect(try await api.closeCashRegister(register.id, counted: Cash.counted(pieces), note: "", pieces: pieces).counted == shift.expected)
    }

    /// Laden: Kunde finden, seine Lage sehen, verkaufen mit verlorener Antwort, Anliegen aufnehmen, Etikett drucken
    @Test func counterFromSearchToSale() async throws {
        let (session, engine, http, _) = try await signIn("inhaber@nordlicht.example"), api = session.api
        let customer = try #require(try await api.counterCustomers("Lindental").first), desk = try await api.customerDesk(customer.id)
        #expect(desk.repairs?.isEmpty == false && desk.partner.name == customer.name)
        #expect(try await api.repairLabel(try #require(desk.repairs?.first?.id)).starts(with: Data("%PDF".utf8)))

        var sale = SaleDraft(partner: customer.partner)
        for text in ["Patchkabel", "Technikerstunde", "Wärmeleitpaste"] { try sale.add(try #require(try await api.searchProducts(text, services: true).first)) }
        sale.items[1].quantity = "0,5"
        let preview = try await api.previewSale(try #require(sale.previewBody))
        #expect(preview.items.count == 3 && !preview.needsCustomer && preview.totals.gross != "0.00")
        let cable = sale.items[0].product.id
        func stock() async throws -> Decimal { try await api.stockProduct(cable).balances.filter { $0.state == "available" }.compactMap { Quantity.decimal($0.quantity) }.reduce(0, +) }
        let before = try await stock(), body = try sale.body(operation: UUID().uuidString.lowercased())
        await http.lose(true)
        await #expect(throws: ClientError.offline) { try await api.command(SaleResult.self, "POST", "/api/v1/mobile/counter-sales", body) }
        await http.lose(false)
        let result = try await api.command(SaleResult.self, "POST", "/api/v1/mobile/counter-sales", body)
        #expect(result.totals.gross == preview.totals.gross && (result.isIssued || result.reason?.message.isEmpty == false))
        #expect(try await stock() == before - 1)
        #expect(try await api.invoicePaper(result.invoiceId).starts(with: Data("%PDF".utf8)))

        var walkIn = WalkIn()
        (walkIn.lastName, walkIn.phone) = ("Probe", "040 \(Int.random(in: 1_000_000...9_999_999))")
        let ticket = try await api.counterTicket(UUID().uuidString.lowercased(), customer: walkIn, type: "request", title: "Frage zum Router", description: "Bitte um Rückruf")
        await engine.sync()
        #expect(await engine.current().workspace?.ticket(ticket.ticketId)?.title == "Frage zum Router")
        #expect(try await api.counterCustomers(walkIn.phone).map(\.id) == [ticket.partnerId])
    }

    @Test func deskUsesTheRealShapes() async throws {
        let (session, engine, _, _) = try await signIn(), api = session.api, now = Date()
        let workspace = try #require(await engine.current().workspace), repair = try #require(try await api.findRepairs(code: "KT3-88120").first)
        let before = try await api.estimates(of: repair.id), draft = try await api.estimateDraft(of: repair.id)
        #expect(before.canIssue && !draft.isEmpty && draft.allSatisfy(\.isComplete))
        let travel = try #require(try await api.searchProducts("Anfahrt", services: true).first), extra = try await api.estimateItem(of: repair.id, product: travel.id)
        try await api.issueEstimate(of: repair.id, version: before.version, items: draft + [extra], note: "Test")
        #expect(try await api.estimates(of: repair.id).estimates.first?.items.last?.name == travel.name)

        let supplier = try #require(try await api.suppliers("").first)
        try await api.openRma(for: repair.id, supplier: supplier.id, draft: try await api.rmaDraft(of: repair.id), reason: "bleibt dunkel")
        let rma = try #require(try await api.desk(of: repair.id).rmas.first)
        var step = RmaStep(rma, to: "shipped")
        step.rmaNumber = "R-\(UUID().uuidString.prefix(6))"
        try await api.advance(rma, step)
        #expect(try await api.desk(of: repair.id).rmas.first { $0.id == rma.id }?.status == "shipped")
        #expect(try await api.rmaPaper(rma.id).starts(with: Data("%PDF".utf8)))
        // Gutschriften gehören zum Einkauf: Technik darf sie nicht lesen, die App bietet das Ergebnis dort nicht an
        #expect(!workspace.snapshot.may("purchase.read"))
        await #expect(throws: ServerError.self) { try await api.creditNotes(of: supplier.id) }
        let office = try await signIn("inhaber@nordlicht.example")
        #expect(await office.1.current().workspace?.snapshot.may("purchase.read") == true)
        _ = try await office.0.api.creditNotes(of: supplier.id)

        var old = OldPartDraft()
        (old.name, old.disposition, old.deposit) = ("Altteil \(UUID().uuidString.prefix(6))", "supplier", "15,50")
        old.returnDueOn = workspace.day(of: now)
        let recorded = old
        try await api.recordOldPart(for: repair.id, recorded)
        let part = try #require(try await api.desk(of: repair.id).oldParts.first { $0.name == recorded.name })
        #expect(part.depositAmount == "15.50" && part.returnDueOn == recorded.returnDueOn && part.settledAt == nil)
        try await api.settle(part, disposition: "dispose", note: "Test")
        let gone = try await api.desk(of: repair.id).oldParts.first { $0.id == part.id }
        #expect(gone?.settledAt != nil && gone?.settledBy.isEmpty == false && gone?.disposition == "dispose")

        let kind = try #require(workspace.snapshot.worktime?.stamps.last)
        try await engine.capture { [try $0.stamp(kind, at: now)] }
        await engine.sync()
        let order = try #require(workspace.snapshot.orders.first { !$0.status.isSettled })
        let name = "Gerät \(UUID().uuidString.prefix(6))"
        try await engine.capture { w in
            let asset = try w.newAsset(partner: order.partnerId, type: "printer", name: name, serialNumber: "", at: now)
            return [asset, try w.linkAsset(order: order.id, asset: asset.createdID, name: name, at: now)]
        }
        await engine.sync()
        let after = await engine.current()
        #expect(after.open.isEmpty && after.workspace?.order(order.id)?.assets.contains { $0.name == name && !$0.number.isEmpty } == true)
        #expect(after.workspace?.snapshot.worktime != workspace.snapshot.worktime)
        _ = try await api.photos(ofOrder: order.id)
    }

    @Test func walkInWithForeignDevice() async throws {
        let (session, engine, _, _) = try await signIn(), api = session.api, now = Date(), tag = String(UUID().uuidString.prefix(8))
        var form = RepairForm(), who = WalkIn()
        (form.deviceName, form.symptom, form.serialNumber, form.condition, form.accessories, form.backupDuty, form.accessDuty) = ("Tablet privat", "Glas gesprungen", "FT-\(tag)", "gut", "keins", "not_needed", "not_needed")
        (who.firstName, who.lastName, who.email) = ("Jule", "Test \(tag)", "jule-\(tag.lowercased())@example.invalid")
        let intake = form, customer = who
        func accept() async throws -> PendingOperation { try #require(try await engine.capture { [try $0.newRepair(walkIn: customer, deviceType: "mobile", ticketing: .yes, form: intake, receive: true, at: now)] }.first) }
        let first = try await accept()
        await engine.sync()
        #expect(await engine.current().open.isEmpty)
        let id = try #require(await engine.current().workspace?.resolve(first.createdID)), r = try await api.repair(id), device = try #require(r.ciId)
        #expect(r.taskNumber != nil && r.partnerName == "Jule Test \(tag)")
        let history = try await api.history(ofDevice: device)
        #expect(!history.managed && Set(history.entries.map(\.kind)).isSuperset(of: ["ticket", "repair"]))
        let found = try await api.intakeLookup("FT-\(tag)")
        #expect(found.devices.first?.open?.id == id && found.devices.first?.repairs == 1)
        #expect(try await api.intakeLookup(customer.email).customers.count == 1)
        // Ohne Bestätigung entsteht derselbe Kunde nicht zweimal
        _ = try await accept()
        await engine.sync()
        guard case .rejected(let code, _)? = await engine.current().open.first?.status else { Issue.record("nicht abgelehnt"); return }
        #expect(code == "CUSTOMER_KNOWN")
    }

    /// Eine ganze Reparatur ohne Netz, mit verlorenen Antworten; der Server rechnet am Ende dasselbe wie die App.
    @Test func repairOfflineFromIntakeToHandover() async throws {
        let (session, engine, http, _) = try await signIn(), api = session.api, now = Date()
        func shop() async throws -> Workspace { try #require(await engine.current().workspace) }
        @Sendable func at(_ minutes: Double) -> Date { now.addingTimeInterval(minutes * 60 - 3600) }
        var w = try await shop()
        #expect(!w.snapshot.repairs.isEmpty && w.stock?.products.isEmpty == false && w.stock?.serials.isEmpty == false)
        // Was der Server zu jeder Reparatur meldet, ergibt sich auf dem Gerät aus denselben Regeln
        for r in w.snapshot.repairs {
            var mine = r
            mine.refresh(w.snapshot.permissions)
            #expect(mine.transitions == r.transitions && mine.progress == r.progress && mine.open == r.open, "\(r.number)")
        }
        let partner = try #require(try await api.searchPartners("Lindental").first)
        var form = RepairForm()
        (form.deviceName, form.symptom, form.serialNumber, form.budgetLimit) = ("Testnotebook", "Lüfter laut", "IT-\(UUID().uuidString.prefix(8))", "250")
        #expect(throws: InputError.self) { try w.newRepair(partner: partner.id, form: form, receive: true, at: now) }
        (form.condition, form.accessories, form.backupDuty, form.accessDuty) = ("gut", "Netzteil", "customer", "not_needed")

        await http.lose(true)
        func capture(_ build: @escaping @Sendable (Workspace) throws -> PendingOperation?) async throws { _ = try await engine.capture { try build($0).map { [$0] } ?? [] } }
        let intake = form
        try await capture { try $0.newRepair(partner: partner.id, partnerName: partner.name, form: intake, receive: true, at: at(0)) }
        let id = try #require(await engine.current().operations.last?.createdID)
        func mine() async throws -> Repair { try #require(try await shop().repair(id)) }
        var r = try await mine()
        #expect(r.status == "received" && r.nextStep == Repair.Step(to: "diagnosis", issues: []) && r.partnerName == partner.name)
        #expect(try await shop().hits(.number(form.serialNumber)).map(\.id) == [id])

        var seen = r
        try await capture { [seen] in try $0.setStatus(seen, to: "diagnosis", at: at(5)) }
        r = try await mine()
        #expect(r.nextStep?.issues == ["diagnosis"])
        seen = r
        form = RepairForm(r)
        (form.diagnosis, form.storagePlace) = ("Lager ausgeschlagen", "Regal B2")
        let found = form
        try await capture { [seen] in try $0.update(seen, found, at: at(10)) }
        try await capture { [seen] in try $0.addLabor(to: seen, kind: seen.laborKind, minutes: 20, description: "Fehlersuche", at: at(11)) }
        try await capture { [seen] in try $0.addCheck(to: seen, title: "Temperatur", phase: "diagnosis", unit: "°C", min: "20", max: "70,5", at: at(12)) }
        r = try await mine()
        #expect(r.open.checks == 1)
        seen = r
        try await capture { [seen] in try $0.record(seen.checks[0], in: seen, result: nil, measured: "65,2", note: "", at: at(13)) }
        r = try await mine()
        #expect(r.checks.first?.result == "passed" && r.labor.first?.minutes == 20 && r.nextStep?.issues == [])
        seen = r
        try await capture { [seen] in try $0.setStatus(seen, to: "in_repair", at: at(15)) }

        w = try await shop()
        let product = try #require(w.products(matching: "wärmeleit").first)
        try await capture { [seen] in try $0.plan(product, quantity: "1", for: seen, at: at(16)) }
        r = try await mine()
        let part = try #require(r.parts.first), source = try #require(try await shop().sources(of: part, in: r).first), before = try #require(try await shop().product(product.id)?.available)
        seen = r
        try await capture { [seen] in try $0.issue(part, in: seen, from: source, quantity: "1", serial: "", at: at(17)) }
        #expect(Quantity.decimal(try await shop().product(product.id)?.available ?? "") == Quantity.decimal(before)! - 1)
        let file = try await engine.saveFile(Data([0xff, 0xd8, 0xff, 0xe0, 0, 16]) + Data("JFIF\0".utf8) + Data(UUID().uuidString.utf8) + Data([0xff, 0xd9]))
        try await capture { [seen] in try $0.photo(of: seen, title: "Lüfter/alt", file: file, visible: false, at: at(18)) }
        r = try await mine()
        #expect(r.nextStep?.to == "quality" && r.nextStep?.issues == ["workSummary"] && r.parts.first?.open == 0)
        seen = r
        form = RepairForm(r)
        form.workSummary = "Lüfter getauscht"
        let done = form
        try await capture { [seen] in try $0.update(seen, done, at: at(20)) }
        try await capture { [seen] in try $0.setStatus(seen, to: "quality", at: at(21)) }
        try await capture { [seen] in try $0.addCheck(to: seen, title: "Dauerlauf", phase: "quality", at: at(22)) }
        r = try await mine()
        seen = r
        try await capture { [seen] in try $0.record(seen.checks[1], in: seen, result: "passed", measured: "", note: "30 Minuten", at: at(23)) }
        try await capture { [seen] in try $0.setStatus(seen, to: "ready", at: at(25)) }
        r = try await mine()
        #expect(r.isSettled && r.nextStep?.to == "handed_over" && r.outcome == "repaired")
        seen = r
        try await capture { [seen] in try $0.handOver(seen, way: "pickup", name: "Mara Lindental", accessories: "Netzteil", note: "", signature: Self.png, at: at(30)) }
        let expected = try await mine()

        // Jede Antwort geht einmal verloren
        for _ in 0..<2 { await engine.sync() }
        await http.lose(false)
        await engine.sync()
        for o in await engine.current().open { Issue.record("offen: \(o.request) \(o.status)") }
        let real = try #require(try await engine.current().resolve(id))
        r = try await api.repair(real)
        #expect(r.status == "handed_over" && r.handover?.signed == true && r.outcome == expected.outcome && r.progress == expected.progress)
        #expect(r.transitions == expected.transitions && r.parts.map(\.issued).compactMap(Quantity.decimal) == [1] && r.labor.map(\.minutes) == [20] && r.checks.map(\.result) == ["passed", "passed"])
        #expect(r.files.contains { $0.fileName == "Lüfteralt.jpg" && $0.phase == "work" })
        #expect(try await api.repairPaper(real, "intake").starts(with: Data("%PDF".utf8)))
        #expect(try await api.repairPaper(real, "report").starts(with: Data("%PDF".utf8)))
        #expect(Quantity.decimal(try await api.stockProduct(product.id).available) == Quantity.decimal(before)! - 1)
    }

    @MainActor @Test func inventoryAtTheCustomer() async throws {
        let (session, engine, _, _) = try await signIn(), api = session.api
        let partner = try #require(try await api.searchPartners("Kanzlei").first), sites = try await api.sites(ofPartner: partner.id)
        for old in try await api.inventoryCounts() where old.status == "open" { try await api.cancel(try await api.inventoryCount(old.id), note: "Testlauf") }
        let id = try await api.startInventory(partner: partner.id, site: nil, note: "Integrationstest")
        #expect(try await api.inventoryCounts().first { $0.id == id }?.status == "open")
        let model = CountModel(id: id, api: api, saved: "") { _ in }
        try await model.load()
        let known = try #require(model.count?.items.first { $0.serial == "NVPL-40112" }), total = try #require(model.count?.items.count)
        let room = "Archiv \(UUID().uuidString.prefix(4))"
        (model.siteId, model.room) = (sites.first?.id, room)
        await model.scan("nvpl-40112")
        await model.scan("https://nexora.example/#/assets/\(known.ciId!)")
        await model.scan("KT3-NEU")
        #expect(model.lines.map(\.outcome) == [.unknown, .repeated, .misplaced] && model.count?.counted == 1)
        try await model.addDevice(name: "Beamer", type: "other", serial: "KT3-NEU", note: "", for: model.unclear.first)
        #expect(model.unclear.isEmpty && model.count?.items.count == total + 1)
        try await model.markRestMissing()
        let missing = try #require(model.count?.items.first { $0.result == "missing" })
        try await model.set(missing, "found", note: "im Schrank")
        #expect(model.count?.counted == total + 1)
        try await model.close(applying: [known.id])
        #expect(model.count?.isOpen == false)
        #expect(try await api.inventoryPDF(id).starts(with: Data("%PDF".utf8)))

        // Gerätekarte: übernommener Raum, Rücknahme und Ausgabe mit Protokoll
        var device = try await api.device(known.ciId!)
        #expect(device.master.room == room && device.master.partner?.id == partner.id && !device.record.specKeys.isEmpty)
        let person = try #require(try await api.contacts(ofPartner: partner.id).first { $0.lastName == "Demir" })
        if device.record.contactId != nil {
            _ = try await api.handOver(device, issue: false, contact: device.record.contactId!, signedName: person.name, condition: "gut", accessories: "", note: "", signature: Self.png, at: Date())
            device = try await api.device(device.id)
        }
        let paper = try await api.handOver(device, issue: true, contact: person.id, signedName: person.name, condition: "gut", accessories: "Netzteil", note: "", signature: Self.png, at: Date())
        #expect(try await api.protocolPDF(paper.id).starts(with: Data("%PDF".utf8)))
        device = try await api.device(device.id)
        #expect(device.record.contactId == person.id && device.master.contact?.lastName == "Demir" && device.record.holders.first?.until == nil)
        try await api.setStatus(of: device, to: "lost", reason: "Test", carrier: nil, proof: "")
        device = try await api.device(device.id)
        #expect(!device.record.present && device.record.lifecycle.first?.to == "lost")
        try await api.setStatus(of: device, to: "active", reason: "wieder da", carrier: nil, proof: "")
        _ = try await (api.repairs(ofDevice: device.id), api.devices(ofPartner: partner.id))
        _ = engine
    }

    @MainActor @Test func countAndTransferStock() async throws {
        let (session, engine, _, _) = try await signIn(), api = session.api, locations = try #require(await engine.current().workspace?.snapshot.locations)
        let van = try #require(locations.first { $0.own }), other = try #require(locations.first { $0.kind == "warehouse" && !$0.own })
        let line = try #require(await engine.current().workspace?.snapshot.stock.first { $0.tracking == .none })
        var product = try #require(await engine.current().workspace?.product(line.productId))
        let from = try #require(product.balances.first { $0.locationId == van.id && $0.state == "available" }), item0 = product
        _ = try await engine.capture { [try $0.transfer(item0, from: from, to: other.id, quantity: "1", reason: "Test", at: Date())] }
        await engine.sync()
        product = try await api.stockProduct(line.productId)
        #expect(Quantity.decimal(product.balances.first { $0.locationId == van.id && $0.state == "available" }?.quantity ?? "0") == Quantity.decimal(from.quantity)! - 1)
        #expect(await engine.current().workspace?.product(line.productId)?.available == product.available)

        let model = StockCountModel(id: try await api.startStockCount(location: van.id, blind: true), api: api)
        try await model.load()
        #expect(model.count?.items.allSatisfy { $0.expected == nil } == true)
        await model.scan(product.number)
        await model.scan(product.number)
        try await model.load()
        let item = try #require(model.count?.items.first { $0.productId == product.id })
        #expect(Quantity.decimal(item.counted ?? "") == 2 && item.expected != nil)
        await model.scan("AX3-70012")
        #expect([.extra, .counted].contains(model.lines.first?.outcome))
        await model.send()
        for row in model.count?.items ?? [] where row.counted == nil || row.differs { try model.set(row, row.counted ?? "0", reason: "Zähltest") }
        await model.send()
        try await model.load()
        for row in model.count?.items ?? [] where row.differs { try model.set(row, row.counted, reason: "Zähltest") }
        await model.send()
        #expect(model.count?.needsReason == 0 && model.waiting == 0, "\(model.lines.filter { $0.outcome == .rejected })")
        try await model.cancel()
        #expect(try await api.stockCounts().contains { $0.id == model.id && $0.status == "cancelled" })
        let serial = try #require(try await api.find(code: "AX3-70012").first)
        #expect(try await api.serial(serial.id).number == "AX3-70012")
    }

    /// Vom vollständigen Auftrag bis zur Unterschrift; jede erste Antwort geht verloren
    @MainActor @Test func pickAndHandOverADelivery() async throws {
        let (session, engine, http, _) = try await signIn(), api = session.api, workspace = try #require(await engine.current().workspace)
        let order = try #require(try await api.readyOrders().first { $0.title == "SSD-Aufrüstung" })
        let id = try await api.startDelivery(order: order.id)
        #expect(try await api.openDeliveries().contains { $0.id == id && $0.salesDocumentId == order.id && $0.status == "draft" })
        let model = PickingModel(id: id, api: api, lookup: { try await api.material($0) }, place: { workspace.stockLocation($0) })
        try await model.load()
        let item = try #require(model.delivery?.items.first)
        #expect(workspace.sources(of: item).first?.locationId == item.locationId)
        await model.scan(item.productNumber)
        await model.scan("DF-S1T")
        #expect(model.lines.allSatisfy { $0.outcome == .counted } && model.complete == 1)
        await http.lose(true)
        try model.confirm()
        await model.send()
        #expect(model.waiting == 1 && model.isOffline)
        let png = try #require(Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="))
        try model.handOver(to: "Hanna Voss", note: "", signature: png)
        await http.lose(false)
        await model.send()
        #expect(model.refused == nil && model.waiting == 0, "\(model.refused?.error ?? "")")
        #expect(model.delivery?.status == "posted" && model.delivery?.receiver == "Hanna Voss" && model.delivery?.signed == true)
        #expect(try await api.deliveryNote(id).starts(with: Data("%PDF".utf8)))
    }
}
