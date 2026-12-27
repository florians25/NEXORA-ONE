import Foundation
import Testing
@testable import NexoraCore

private let operations = "/api/v1/mobile/operations", snapshotPath = "/api/v1/mobile/snapshot", timerPath = "/api/v1/time/operations"

@Suite struct SyncTests {
    @Test func capturedWorkSurvivesRestartAndLostAnswer() async throws {
        let root = temporaryFolder(), clock = Clock()
        let rig = try await Rig.start(root: root, clock: clock)
        await rig.server.respond { r in if r.url.path == operations { throw Lost() }; return Fixture.snapshotResponse() }
        let note = try await rig.engine.capture { [try $0.addNote(order: Fixture.order, "Zugang über den Hof", at: clock.now)] }[0]
        #expect(await rig.workspace().order(Fixture.order)?.internalNote == "Schlüssel beim Empfang\nZugang über den Hof")
        await rig.engine.sync() // angekommen, aber die Antwort ging verloren
        #expect(await rig.engine.current().phase == .offline)

        let restarted = try await Rig.start(root: root, clock: clock, load: false)
        #expect(await restarted.engine.current().open.map(\.id) == [note.id])
        #expect(await restarted.workspace().order(Fixture.order)?.internalNote.hasSuffix("Zugang über den Hof") == true)
        await restarted.server.respond { r in r.url.path == operations ? ok(["replayed": true, "id": .string(Fixture.order), "etag": "W/\"4\""]) : Fixture.snapshotResponse() }
        await restarted.engine.sync()
        let (before, after) = (await rig.server.bodies(operations), await restarted.server.bodies(operations))
        #expect(before.count == 1 && before == after) // dieselbe Vorgangs-UUID, derselbe Inhalt
        #expect(after[0]["id"]?.stringValue == note.id && after[0]["ifMatch"] == "W/\"3\"" && after[0]["capturedAt"] == "2026-03-02T08:00:00.000Z")
        #expect(await restarted.engine.current().operations.isEmpty)
        #expect(try LocalStore(root: root).operations(Fixture.account).readable.isEmpty)
    }

    /// Alles für einen Auftrag, den der Server noch gar nicht kennt
    @Test func offlineChainResolvesIdentifiersAndVersions() async throws {
        let rig = try await Rig.start(), clock = rig.clock
        let order = try await rig.engine.capture { [try $0.newOrder(partner: Fixture.partner, type: "onsite", title: "Notfall", description: "", at: clock.now)] }[0].createdID
        #expect(Reference.isPending(order))
        let item = try await rig.engine.capture { [try $0.addItem(order: order, title: "Strom prüfen", at: clock.now)] }[0].createdID
        try await rig.engine.capture { [try $0.setItem(order: order, item: item, state: .done, result: "ok", at: clock.now)] }
        try await rig.engine.capture { [try $0.setItem(order: order, item: item, state: .done, result: "230 V", at: clock.now)] }
        try await rig.engine.capture { [try $0.startTimer(order: order, activity: Fixture.activity, kind: .work, at: clock.now)] }
        clock.advance(1800)
        try await rig.engine.capture { [try $0.timer(.stop, at: clock.now, description: "fertig")] }
        try await rig.engine.capture { [try $0.setStatus(order: order, to: .completed, workSummary: "Sicherung getauscht", at: clock.now)] }
        let shown = try #require(await rig.workspace().order(order))
        #expect(shown.status == .completed && shown.items[0].result == "230 V" && shown.workSummary == "Sicherung getauscht")

        let (created, createdItem, entry) = ("00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000a2", "00000000-0000-4000-8000-0000000000a3"), version = Counter()
        await rig.server.respond { r in
            guard let body = r.json else { return Fixture.snapshotResponse() }
            if r.url.path == timerPath { return ok(["entryId": .string(entry), "timer": nil]) }
            let n = await version.next()
            return ok(["id": .string(["order.create", "order.status"].contains(body["action"]?.stringValue) ? created : createdItem), "etag": .string("W/\"\(n)\""), "number": "SA-9"])
        }
        await rig.engine.sync()
        let sent = await rig.server.bodies(operations)
        #expect(sent.map { $0["action"]?.stringValue } == ["order.create", "item.create", "item.update", "item.update", "order.status"])
        #expect(sent[1]["data"]?["OrderID"]?.stringValue == created)
        #expect(sent[2]["target"]?.stringValue == createdItem && sent[2]["ifMatch"] == "W/\"2\"" && sent[3]["ifMatch"] == "W/\"3\"")
        #expect(sent[4]["target"]?.stringValue == created && sent[4]["ifMatch"] == "W/\"1\"")
        let times = await rig.server.bodies(timerPath)
        #expect(times[0]["orderId"]?.stringValue == created && times[1]["entryId"]?.stringValue == entry)
        #expect(times.map { $0["occurredAt"]?.stringValue } == ["2026-03-02T08:00:00.000Z", "2026-03-02T08:30:00.000Z"]) // Rohzeit
        // Die geöffnete Ansicht findet ihr Objekt unter der neuen Kennung
        #expect(await rig.engine.current().resolve(order) == created)
        #expect(await rig.engine.current().operations.isEmpty)
    }

    func conflict(_ theirs: JSONValue) async throws -> (Rig, PendingOperation) {
        let rig = try await Rig.start(), clock = rig.clock
        let op = try await rig.engine.capture { [try $0.setItem(order: Fixture.order, item: Fixture.item, state: .done, result: "meins", at: clock.now)] }[0]
        await rig.server.respond { r in
            if r.url.path == operations { return r.json?["ifMatch"] == "W/\"7\"" ? ok(["id": .string(Fixture.item), "etag": "W/\"8\""]) : failure(412, "CONFLICT_VERSION") }
            if r.url.path == "/odata/v4/ServiceOrderItems(\(Fixture.item))" { return ok(theirs) }
            return Fixture.snapshotResponse()
        }
        await rig.engine.sync()
        return (rig, op)
    }

    @Test func foreignChangeElsewhereIsNoConflict() async throws {
        let (rig, op) = try await conflict(["@odata.etag": "W/\"7\"", "State": "open", "Result": "", "Title": "umbenannt"])
        let sent = await rig.server.bodies(operations)
        #expect(sent.map { $0["ifMatch"]?.stringValue } == ["W/\"1\"", "W/\"7\""])
        #expect(Set(sent.map { $0["id"]?.stringValue }) == [op.id])
        #expect(await rig.engine.current().open.isEmpty)
    }

    @Test func realConflictWaitsForAPerson() async throws {
        let (rig, op) = try await conflict(["@odata.etag": "W/\"7\"", "State": "not_applicable", "Result": "fremd"])
        #expect(await rig.server.bodies(operations).count == 1) // nichts überschrieben
        let state = await rig.engine.current()
        guard case .conflict(let found) = state.operations[0].status else { Issue.record("kein Konflikt"); return }
        #expect(found.fields.map(\.name) == ["Result", "State"])
        #expect(found.fields[0] == .init(name: "Result", before: "", mine: "meins", theirs: "fremd"))
        #expect(state.workspace?.order(Fixture.order)?.items[0].state == .open) // eigene Eingabe erst nach der Entscheidung
        await rig.engine.sync()
        #expect(await rig.server.bodies(operations).count == 1)
        try await rig.engine.keepMine(op.id)
        await rig.engine.sync()
        #expect(await rig.server.bodies(operations).last?["ifMatch"] == "W/\"7\"")
        #expect(await rig.engine.current().open.isEmpty)
    }

    @Test func keepingTheirsDropsOnlyMyInput() async throws {
        let (rig, op) = try await conflict(["@odata.etag": "W/\"7\"", "State": "not_applicable", "Result": "fremd"])
        try await rig.engine.keepTheirs(op.id)
        await rig.engine.sync()
        #expect(await rig.server.bodies(operations).count == 1)
        #expect(await rig.engine.current().operations.isEmpty)
    }

    @Test func choosingMineAsksAgainWhenItChangedMeanwhile() async throws {
        let (rig, op) = try await conflict(["@odata.etag": "W/\"7\"", "State": "not_applicable", "Result": "fremd"])
        await rig.server.respond { r in
            if r.url.path == operations { return failure(412, "CONFLICT_VERSION") }
            return r.url.path.hasPrefix("/odata") ? ok(["@odata.etag": "W/\"9\"", "State": "done", "Result": "noch jemand"]) : Fixture.snapshotResponse()
        }
        try await rig.engine.keepMine(op.id)
        await rig.engine.sync()
        guard case .conflict(let again) = await rig.engine.current().operations[0].status else { Issue.record("kein Konflikt"); return }
        #expect(again.fields[0].theirs == "noch jemand")
    }

    @Test func notesAreAppendedToForeignText() async throws {
        let rig = try await Rig.start(), clock = rig.clock
        try await rig.engine.capture { [try $0.addNote(order: Fixture.order, "eigene Notiz", at: clock.now)] }
        await rig.server.respond { r in
            if r.url.path == operations { return r.json?["ifMatch"] == "W/\"9\"" ? ok(["id": .string(Fixture.order), "etag": "W/\"10\""]) : failure(412, "CONFLICT_VERSION") }
            return r.url.path.hasPrefix("/odata") ? ok(["@odata.etag": "W/\"9\"", "InternalNote": "vom Büro geändert"]) : Fixture.snapshotResponse()
        }
        await rig.engine.sync()
        #expect(await rig.server.bodies(operations).last?["data"]?["InternalNote"] == "vom Büro geändert\neigene Notiz")
        #expect(await rig.engine.current().open.isEmpty)
    }

    @Test func disturbancesBackOffAndRejectionsDoNotBlockOthers() async throws {
        let rig = try await Rig.start(), clock = rig.clock
        try await rig.engine.capture { [try $0.addItem(order: Fixture.order, title: "A", at: clock.now), try $0.addItem(order: Fixture.order, title: "B", at: clock.now), try $0.addItem(order: Fixture.order, title: "C", at: clock.now)] }
        await rig.server.respond { r in
            switch r.json?["data"]?["Title"]?.stringValue {
            case "A": failure(503, "X")
            case "B": failure(422, "VALIDATION")
            case "C": ok(["id": .string(Fixture.item), "etag": "W/\"1\""])
            default: Fixture.snapshotResponse()
            }
        }
        var waits: [TimeInterval] = []
        for _ in 0..<10 {
            await rig.engine.sync()
            let next = try #require(await rig.engine.current().nextAttemptAt)
            waits.append(next.timeIntervalSince(clock.now))
            await rig.engine.sync() // zu früh: keine Anfrage
            clock.advance(next.timeIntervalSince(clock.now))
        }
        #expect(waits == [4, 8, 16, 32, 64, 128, 256, 512, 900, 900])
        #expect(await rig.server.bodies(operations).count == 12)
        let state = await rig.engine.current()
        #expect(state.open.count == 2 && state.decisions.count == 1)
        #expect(state.decisions[0].status == .rejected(code: "VALIDATION", message: "Meldung des Servers"))
        #expect(state.workspace?.order(Fixture.order)?.items.map(\.title) == ["Funktion prüfen", "A"])
        await rig.server.respond { r in r.url.path == operations ? ok(["error": [:]], status: 429, headers: ["retry-after": "2000"]) : Fixture.snapshotResponse() }
        await rig.engine.sync()
        #expect(await rig.engine.current().nextAttemptAt == clock.now.addingTimeInterval(2000))
    }

    @Test func rejectedTimerStopsItsChainAndCanBeRecordedManually() async throws {
        let rig = try await Rig.start(), clock = rig.clock
        let start = try await rig.engine.capture { [try $0.startTimer(order: Fixture.order, activity: Fixture.activity, kind: .travel, at: clock.now)] }[0]
        clock.advance(600)
        try await rig.engine.capture { [try $0.startTimer(order: Fixture.order, activity: Fixture.activity, kind: .work, at: clock.now)] }
        clock.advance(600)
        try await rig.engine.capture { [try $0.timer(.pause, at: clock.now)] }
        clock.advance(300)
        try await rig.engine.capture { [try $0.timer(.resume, at: clock.now)] }
        clock.advance(900)
        try await rig.engine.capture { [try $0.timer(.stop, at: clock.now, description: "Austausch")] }
        await rig.server.respond { r in r.url.path == timerPath ? failure(409, "TIME_OVERLAP") : Fixture.snapshotResponse() }
        await rig.engine.sync()
        #expect(await rig.server.bodies(timerPath).count == 1)
        let state = await rig.engine.current()
        #expect(state.operations.filter(state.isBlocked).count == 4)
        #expect(state.workspace?.snapshot.timer == nil)
        let time = try #require(state.workspace?.recoverable(state.decisions[0], until: clock.now))
        #expect(time.segments.map(\.kind) == [.travel, .work, .break, .work] && time.description == "Austausch")
        #expect(time.segments.last?.endedAt == clock.now)
        #expect(try await rig.engine.discard(start.id).count == 5)
        #expect(await rig.engine.current().operations.isEmpty)
    }

    @Test func sameSyncIsNeverRunTwiceAtOnce() async throws {
        let rig = try await Rig.start(), clock = rig.clock
        try await rig.engine.capture { [try $0.addItem(order: Fixture.order, title: "A", at: clock.now)] }
        await rig.server.respond { r in
            try await Task.sleep(for: .milliseconds(20))
            return r.url.path == operations ? ok(["id": .string(Fixture.item), "etag": "W/\"1\""]) : Fixture.snapshotResponse()
        }
        await withTaskGroup(of: Void.self) { group in for _ in 0..<8 { group.addTask { await rig.engine.sync() } } }
        #expect(await rig.server.bodies(operations).count == 1)
        // Während der Übertragung Erfasstes geht im selben oder nächsten Lauf mit
        async let running: Void = rig.engine.sync()
        try await rig.engine.capture { [try $0.addItem(order: Fixture.order, title: "B", at: clock.now)] }
        await rig.engine.sync()
        await running
        #expect(await rig.server.bodies(operations).count == 2)
        #expect(await rig.engine.current().open.isEmpty)
    }

    @Test func unchangedSnapshotAndClockDifference() async throws {
        let rig = try await Rig.start(), clock = rig.clock
        clock.advance(600)
        await rig.server.respond { r in
            #expect(r.headers["if-none-match"] == "\"s1\"")
            return HTTPResponse(status: 304, headers: ["x-server-time": "2026-03-02T08:00:00.000Z"])
        }
        await rig.engine.sync()
        let stored = try #require(await rig.engine.current().stored)
        #expect(stored.fetchedAt == clock.now && stored.clock?.isUnreliable == true && stored.snapshot.orders.count == 1)
    }

    @Test func damagedFilesAreReportedNotLost() async throws {
        let root = temporaryFolder()
        _ = try await Rig.start(root: root)
        let folder = root.appendingPathComponent(Fixture.account.key)
        try Data("{".utf8).write(to: folder.appendingPathComponent("queue/x.json"))
        try Data("{".utf8).write(to: folder.appendingPathComponent("snapshot.json"))
        let rig = try await Rig.start(root: root, load: false), state = await rig.engine.current()
        #expect(state.damaged == 1 && state.operations.isEmpty && state.stored == nil)
        #expect(FileManager.default.fileExists(atPath: folder.appendingPathComponent("damaged/x.json").path))
    }

    @Test func revokedDeviceKeepsPendingWork() async throws {
        let rig = try await Rig.start(), clock = rig.clock
        try await rig.engine.capture { [try $0.addItem(order: Fixture.order, title: "A", at: clock.now)] }
        await rig.server.respond { r in r.url.path == "/oauth/token" ? ok(["error": "invalid_grant"], status: 400) : failure(401, "UNAUTHENTICATED") }
        await rig.engine.sync()
        #expect(await rig.engine.current().phase == .signedOut)
        #expect(await rig.engine.current().open.count == 1)
    }

    @Test func photosTravelAsFilesAndDisappearAfterwards() async throws {
        let rig = try await Rig.start(), clock = rig.clock
        let file = try await rig.engine.saveFile(Data("bild".utf8)), path = rig.root.appendingPathComponent("\(Fixture.account.key)/files/\(file)").path
        let photo = try await rig.engine.capture { [try $0.photo(.order, id: Fixture.order, title: "Vorher & nachher", file: file, phase: "before", at: clock.now)] }[0]
        await rig.server.respond { r in r.url.path == "/api/v1/mobile/photos" ? ok(["id": .string(Fixture.item), "replayed": false], status: 201) : Fixture.snapshotResponse() }
        await rig.engine.sync()
        let request = try #require(await rig.server.requests.first { $0.url.path == "/api/v1/mobile/photos" })
        let query = Dictionary(uniqueKeysWithValues: URLComponents(url: request.url, resolvingAgainstBaseURL: false)!.queryItems!.map { ($0.name, $0.value!) })
        #expect(query["operationId"] == photo.id && query["title"] == "Vorher & nachher" && query["object"] == "service_order" && query["phase"] == "before")
        #expect(!FileManager.default.fileExists(atPath: path))
    }

    @Test func receiptsWaitVisiblyAndTravelOnce() async throws {
        let rig = try await Rig.start(), clock = rig.clock
        let file = try await rig.engine.saveFile(Data("%PDF-1.7 zwei Seiten".utf8)), path = rig.root.appendingPathComponent("\(Fixture.account.key)/files/\(file)").path
        #expect(file.hasSuffix(".pdf"))
        let sent = try await rig.engine.capture { [try $0.receipt(paidWith: .own, note: " Parken & Laden ", order: Fixture.order, file: file, at: clock.now)] }[0]
        // Ohne Verbindung steht der Beleg schon in der Liste
        let waiting = try #require(await rig.workspace().snapshot.receipts?.first)
        #expect(waiting.id == sent.createdID && Reference.isPending(waiting.id) && waiting.note == "Parken & Laden" && waiting.paidWith == "private" && waiting.orderId == Fixture.order)
        await rig.server.respond { r in r.url.path == "/api/v1/mobile/receipts" ? ok(["id": .string(Fixture.item), "number": "BL-1", "replayed": false], status: 201) : Fixture.snapshotResponse() }
        await rig.engine.sync()
        let request = try #require(await rig.server.requests.first { $0.url.path == "/api/v1/mobile/receipts" })
        let query = Dictionary(uniqueKeysWithValues: URLComponents(url: request.url, resolvingAgainstBaseURL: false)!.queryItems!.map { ($0.name, $0.value!) })
        #expect(query["operationId"] == sent.id && query["note"] == "Parken & Laden" && query["paidWith"] == "private" && query["orderId"] == Fixture.order && query["fileName"]?.hasSuffix(".pdf") == true)
        #expect(!FileManager.default.fileExists(atPath: path))
    }

    @Test func receiptsNeedTheirPermission() async throws {
        let rig = try await Rig.start(), now = rig.clock.now
        var snapshot = await rig.workspace().snapshot
        snapshot.permissions.remove("receipt.submit")
        #expect(throws: InputError.forbidden) { try Workspace(snapshot, state: SyncState()).receipt(paidWith: .cash, note: "", order: nil, file: "a.jpg", at: now) }
    }
}

@Suite struct WorkspaceTests {
    @Test func inputIsCheckedBeforeItIsCaptured() async throws {
        let rig = try await Rig.start(), w = await rig.workspace(), now = rig.clock.now, order = Fixture.order
        let withdraw = { (quantity: String, serials: [String], tracking: Tracking) in try w.withdraw(order: order, kind: .service, product: Fixture.product, name: "Kabel", unit: "m", tracking: tracking, quantity: quantity, location: Fixture.van, serials: serials, at: now) }
        #expect(throws: InputError.quantity) { try withdraw("0", [], .none) }
        #expect(throws: InputError.serialCount) { try withdraw("2", ["A"], .serial) }
        #expect(throws: InputError.serialRepeated) { try withdraw("2", ["A", "a"], .serial) }
        #expect(throws: InputError.required("batch")) { try withdraw("2", [], .batch) }
        #expect(throws: InputError.transition) { try w.setStatus(order: order, to: .completed, workSummary: "x", at: now) }
        #expect(throws: InputError.required("note")) { try w.setStatus(order: order, to: .onHold, at: now) }
        #expect(throws: InputError.noTimer) { try w.timer(.pause, at: now) }
        #expect(throws: InputError.range) { try w.manualTime(order: order, activity: Fixture.activity, segments: [TimeSpan(kind: .work, startedAt: now, endedAt: now)], description: "", at: now) }
        #expect(throws: InputError.range) { try w.manualTime(order: order, activity: Fixture.activity, segments: [TimeSpan(kind: .work, startedAt: now, endedAt: now.addingTimeInterval(600))], description: "", at: now) }
        #expect(throws: InputError.required("resolution")) { try w.setStatus(ticket: Fixture.ticket, to: "resolved", at: now) }
        #expect(throws: InputError.notFound) { try w.addNote(order: Fixture.item, "x", at: now) }
    }

    @Test func pendingWorkIsVisibleAtOnce() async throws {
        let rig = try await Rig.start(), clock = rig.clock
        try await rig.engine.capture { w in [
            try w.withdraw(order: Fixture.order, kind: .service, product: Fixture.product, name: "Kabel", unit: "m", tracking: .none, quantity: "2,5", location: Fixture.van, at: clock.now),
            try w.message(ticket: Fixture.ticket, "Bin unterwegs", isPublic: true, at: clock.now),
            try w.startTimer(order: Fixture.order, activity: Fixture.activity, kind: .travel, at: clock.now),
        ] }
        let w = await rig.workspace(), order = try #require(w.order(Fixture.order))
        #expect(order.material[0].quantity == "2.5" && w.snapshot.stock[0].quantity == "8" && w.ticket(Fixture.ticket)?.messages.map(\.body) == ["Bin unterwegs"])
        #expect(w.snapshot.timer?.kind == .travel && order.status == .inProgress && w.operations(for: Fixture.order).count == 2)
        #expect(throws: InputError.checklistOpen(1)) { try w.setStatus(order: Fixture.order, to: .completed, workSummary: "x", at: clock.now) }
        #expect(throws: InputError.needsSync) { try w.createReport(order: Fixture.order, at: clock.now) }
        #expect(throws: InputError.needsSync) { try w.giveBack(order: Fixture.order, movement: order.material[0], quantity: "1", location: Fixture.van, condition: .available, reason: "", at: clock.now) }
        #expect(throws: InputError.timerOrder) { try w.timer(.pause, at: clock.now) } // gleicher Zeitpunkt wie der Start
        #expect(w.day(of: Wire.date("2026-03-02T23:30:00Z")!) == "2026-03-03")
    }
}
