import Foundation
import Testing
@testable import NexoraCore

private let id = "00000000-0000-4000-8000-0000000000a1"

@Suite struct DeskTests {
    private func working(_ worktime: JSONValue) throws -> HTTPResponse {
        guard case .object(var value) = Fixture.snapshot(), case .array(let permissions)? = value["permissions"] else { throw Lost() }
        value["permissions"] = .array(permissions + ["worktime.own"])
        value["worktime"] = worktime
        return Fixture.snapshotResponse(.object(value))
    }

    /// Ein ganzer Tag ohne Netz: Jeder Stempel trägt seine eigene Uhrzeit und geht erst nach dem vorigen hinaus.
    @Test func stampsWithoutConnection() async throws {
        let rig = try await Rig.start(load: false), answer = try working(["state": "out", "since": nil, "breakSince": nil])
        await rig.server.respond { _ in answer }
        await rig.engine.sync()
        #expect(await rig.workspace().snapshot.worktime?.stamps == [.arrive])
        await rig.server.respond { _ in throw Lost() }
        for (kind, minutes) in [(Worktime.Stamp.arrive, 240.0), (.pause, 30), (.resume, 200), (.leave, 0)] {
            let now = rig.clock.now
            try await rig.engine.capture { [try $0.stamp(kind, at: now)] }
            if kind == .pause { #expect(await rig.workspace().snapshot.worktime == Worktime(state: .paused, since: Wire.date("2026-03-02T08:00:00Z"), breakSince: now)) }
            rig.clock.advance(minutes * 60)
        }
        #expect(await rig.workspace().snapshot.worktime?.state == .out)
        let now = rig.clock.now
        await #expect(throws: InputError.transition) { try await rig.engine.capture { [try $0.stamp(.leave, at: now)] } }
        await rig.server.respond { r in r.method == "POST" ? ok(["id": .string(UUID().uuidString.lowercased())]) : answer }
        rig.clock.advance(3600)
        await rig.engine.sync()
        let sent = await rig.server.bodies("/api/v1/mobile/operations").suffix(4).compactMap { $0["data"] }
        #expect(sent.map { $0["kind"] } == ["in", "break", "resume", "out"])
        #expect(sent.map { $0["at"] } == ["2026-03-02T08:00:00.000Z", "2026-03-02T12:00:00.000Z", "2026-03-02T12:30:00.000Z", "2026-03-02T15:50:00.000Z"])
        #expect(await rig.engine.current().open.isEmpty)
    }

    /// Ein abgelehnter Stempel zählt nicht und hält den nächsten nicht auf.
    @Test func rejectedStampLeavesTheServerInCharge() async throws {
        let rig = try await Rig.start(load: false), answer = try working(["state": "in", "since": "2026-03-02T06:00:00.000Z", "breakSince": nil])
        await rig.server.respond { r in r.method == "POST" ? failure(409, "WORKTIME_STATE") : answer }
        await rig.engine.sync()
        let now = rig.clock.now
        try await rig.engine.capture { [try $0.stamp(.pause, at: now)] }
        await rig.engine.sync()
        #expect(await rig.workspace().snapshot.worktime?.state == .working)
        let next = try await rig.engine.capture { [try $0.stamp(.leave, at: now)] }[0]
        #expect(next.dependsOn.isEmpty)
        // Ohne das Recht dazu nennt der Server keine Arbeitszeit
        let other = try await Rig.start()
        await #expect(throws: InputError.forbidden) { try await other.engine.capture { [try $0.stamp(.arrive, at: now)] } }
    }

    /// Gerät und Verknüpfung entstehen ohne Netz; beim Senden steht die echte Kennung im zweiten Vorgang.
    @Test func newDeviceTravelsWithItsOrder() async throws {
        let rig = try await Rig.start(), now = rig.clock.now
        await rig.server.respond { _ in throw Lost() }
        let made = try await rig.engine.capture { w in
            let asset = try w.newAsset(partner: Fixture.partner, type: "printer", name: "Drucker Lager", serialNumber: "D1", at: now)
            return [asset, try w.linkAsset(order: Fixture.order, asset: asset.createdID, name: "Drucker Lager", at: now)]
        }
        #expect(await rig.workspace().order(Fixture.order)?.assets.map(\.name) == ["Drucker Lager"])
        #expect(await rig.workspace().operations(for: Fixture.order).map(\.id) == [made[1].id])
        await rig.server.respond { r in r.method == "POST" ? ok(["id": .string(id), "number": "CI-9"]) : Fixture.snapshotResponse() }
        rig.clock.advance(3600)
        await rig.engine.sync()
        let bodies = await rig.server.bodies("/api/v1/mobile/operations").suffix(2)
        #expect(bodies.map { $0["action"] } == ["asset.create", "order.asset"])
        #expect(bodies.last?["data"] == ["OrderID": .string(Fixture.order), "CiID": .string(id)])
    }

    @Test func estimateCountsInCents() async throws {
        #expect(EstimateItem(name: "Arbeit", quantity: "1,5", unitPrice: "89,99").net == Decimal(string: "134.99"))
        #expect(EstimateItem(name: "Kulanz", unitPrice: "0").net == 0 && EstimateItem(name: "offen").net == nil && !EstimateItem(unitPrice: "1").isComplete)
        #expect(Quantity.price("-1") == nil && Quantity.price("1.2.3") == nil && Quantity.price("0,00") == "0" && Quantity.editable("12.5000", locale: Locale(identifier: "de_DE")) == "12,5")
        let fake = FakeServer { r in
            r.method == "GET" ? ok(["items": [["kind": "labor", "name": "Werkstattarbeit", "quantity": "1", "unit": "Std.", "unitPrice": "95.0000", "taxClass": "standard"]], "net": "95.00", "hourlyRate": "95.0000"]) : ok(["id": .string(id)], status: 201)
        }
        let api = try client(fake), items = try await api.estimateDraft(of: id)
        #expect(items.map(\.name) == ["Werkstattarbeit"] && items[0].net == 95)
        try await api.issueEstimate(of: id, version: 7, items: items + [EstimateItem(name: " Gehäuse ", quantity: "2", unitPrice: "12,50")], note: "")
        let sent = try #require(await fake.requests.last)
        #expect(sent.headers["if-match"] == "W/\"7\"" && sent.json?["note"] == nil)
        #expect(sent.json?["items"] == [["kind": "labor", "name": "Werkstattarbeit", "quantity": "1", "unit": "Std.", "unitPrice": "95", "taxClass": "standard"], ["kind": "flat", "name": "Gehäuse", "quantity": "2", "unit": "Stk", "unitPrice": "12.50", "taxClass": "standard"]])
        await #expect(throws: InputError.quantity) { try await api.issueEstimate(of: id, version: 7, items: [EstimateItem(name: "leer")], note: "") }
    }

    @Test func rmaAsksForWhatTheStepNeeds() async throws {
        let fake = FakeServer { r in
            r.method == "PATCH" ? ok(["version": 3]) : ok(["loans": [], "rmas": [["id": .string(id), "version": 2, "supplierName": "Großhandel", "rmaNumber": "", "itemName": "Netzteil", "serialNumber": "", "reason": "defekt", "status": "requested", "carrier": "", "trackingNumber": "", "shippedOn": nil, "expectedOn": nil, "reaction": nil, "replacementSerial": "", "costBearer": nil, "costNote": "", "transitions": ["approved", "shipped", "rejected", "cancelled"]]]])
        }
        let api = try client(fake), rma = try #require(try await api.desk(of: id).rmas.first)
        var step = RmaStep(rma, to: "shipped")
        #expect(!step.isComplete)
        (step.rmaNumber, step.trackingNumber) = (" R-77 ", "1Z")
        #expect(step.isComplete)
        try await api.advance(rma, step)
        let sent = try #require(await fake.requests.last)
        #expect(sent.url.path == "/api/v1/repair-rmas/\(id)" && sent.headers["if-match"] == "W/\"2\"")
        #expect(sent.json == ["status": "shipped", "rmaNumber": "R-77", "carrier": "", "trackingNumber": "1Z"])
        var close = RmaStep(rma, to: "closed")
        (close.reaction, close.costBearer) = ("replaced", "supplier")
        #expect(!close.isComplete)
        close.replacementSerial = "N2"
        #expect(close.isComplete && !RmaStep(rma, to: "rejected").isComplete && RmaStep(rma, to: "received").isComplete)
    }

    @Test func onlyCleanPicturesAreShown() throws {
        let file = { (mime: JSONValue, scan: String) throws -> RemotePhoto? in
            let json: JSONValue = ["id": .string(id), "phase": "intake", "customerVisible": false, "fileName": "vorn.jpg", "createdBy": "Alex", "createdAt": "2026-03-02T08:00:00.000Z", "mimeType": mime, "scanStatus": .string(scan)]
            return RemotePhoto(try Wire.decoder().decode(Repair.File.self, from: Wire.encoder().encode(json)))
        }
        #expect(try file("image/jpeg", "clean")?.path == "/api/v1/repair-files/\(id)/content")
        #expect(try file("image/jpeg", "infected") == nil && file("application/pdf", "clean") == nil && file(nil, "clean") == nil)
    }
}
