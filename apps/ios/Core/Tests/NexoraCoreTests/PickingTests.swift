import Foundation
import Testing
@testable import NexoraCore

private let id = "0f000000-0000-4000-8000-000000000001", cable = "0f000000-0000-4000-8000-000000000002", access = "0f000000-0000-4000-8000-000000000003", shelf = "0f000000-0000-4000-8000-000000000004", main = "0f000000-0000-4000-8000-000000000005", ap = "0f000000-0000-4000-8000-000000000006"

private func delivery(status: String = "draft", version: Int = 1, cables: String = "3.000", receiver: JSONValue = nil) -> JSONValue {
    let item = { (id: String, product: String, number: String, name: String, tracking: String, quantity: String, serials: [JSONValue]) -> JSONValue in
        ["id": .string(id), "productId": .string(product), "productNumber": .string(number), "tracking": .string(tracking), "name": .string(name), "quantity": .string(quantity), "unit": "Stück", "locationId": .string(main), "location": "HL", "batch": nil, "serials": .array(serials)]
    }
    return ["id": .string(id), "number": "LS-1", "kind": "delivery", "status": .string(status), "version": .int(version), "partnerName": "Bäckerei", "siteName": nil, "orderNumber": "AB-1", "salesDocumentId": nil, "address": "", "note": "", "internalNote": "", "shipping": "own", "carrier": "", "trackingNumber": "", "packages": nil,
            "deliveredOn": nil, "receiver": receiver, "handedOverAt": nil, "signed": false,
            "items": [item(cable, Fixture.product, "K-1", "Kabel", "none", cables, []), item(access, ap, "AP-1", "Access Point", "serial", "2.000", [["number": "AX 1"], ["number": "AX 2"]])]]
}
private let shelfPlace = StockLocation(id: shelf, code: "HL-A1", name: "Regal A", kind: "bin", own: false)
@MainActor private func picking(_ fake: FakeServer, saved: String = "", save: @escaping @MainActor (String) -> Void = { _ in }) throws -> PickingModel {
    let product = { (id: String, tracking: Tracking) in StockProduct(id: id, number: "X", name: "Fremdartikel", unit: "Stück", tracking: tracking, manufacturer: "", manufacturerNumber: "", gtin: nil, available: "1", reserved: "0", onOrder: "0", minimumStock: "0", shortage: false, balances: [], reservations: []) }
    return PickingModel(id: id, api: try client(fake), saved: saved, now: { Date(timeIntervalSince1970: 1_772_000_000) }, lookup: { code in
        switch code {
        case .number("AX 9"): MaterialHit(product: product(ap, .serial), serial: "AX 9", locationId: shelf)
        case .number("X-1"): MaterialHit(product: product(Fixture.partner, .none), serial: nil)
        default: nil
        }
    }, place: { $0 == .number("HL-A1") ? shelfPlace : nil }, save: save)
}

@Suite @MainActor struct PickingTests {
    @Test func scansFillTheLinesAndNameEveryProblem() async throws {
        let fake = FakeServer { _ in ok(delivery()) }, model = try picking(fake)
        try await model.load()
        for code in ["k-1", "HL-A1", "K-1", "ax1", "AX 1", "AP-1", "X-1", "?", "AX 9", "AX 2", "K-1", "K-1"] { await model.scan(code) }
        #expect(model.lines.reversed().map(\.outcome) == [.counted, .place, .counted, .counted, .repeated, .ambiguous, .notListed, .unknown, .counted, .complete, .counted, .complete])
        let items = try #require(model.delivery?.items)
        // Kabel aus zwei Fächern; ein anderes Exemplar kommt von dort, wo es laut Bestand liegt
        #expect(model.picks(for: items[0]).map { [$0.locationId, $0.quantity] } == [[main, "1"], [shelf, "2"]])
        #expect(model.picks(for: items[1]).map { [$0.locationId] + $0.serials } == [[main, "AX 1"], [shelf, "AX 9"]])
        #expect(model.complete == 2 && model.needsReason.isEmpty)
        model.remove("AX 9", of: items[1])
        #expect(model.needsReason.map(\.id) == [access] && model.picks(for: items[1]).count == 1)
        #expect(throws: InputError.required("reason")) { try model.confirm() }
        #expect(throws: InputError.quantity) { try model.set(items[0], quantity: "3", from: PartSource(productId: Fixture.product, locationId: main, location: "HL", serial: nil, batch: nil, quantity: "9", reserved: true)) }
    }

    @Test func pickAndHandoverWorkWithoutConnection() async throws {
        let fake = FakeServer { _ in ok(delivery()) }
        var saved = ""
        let first = try picking(fake) { saved = $0 }
        try await first.load()
        await fake.respond { _ in throw Lost() }
        await first.scan("K-1"); await first.scan("AX 1"); await first.scan("AX 2")
        let kabel = try #require(first.delivery?.items[0])
        first.setReason(kabel, " Nur eines da ")
        try first.confirm()
        #expect(first.status == "picked" && !first.isPicking)
        #expect(throws: InputError.required("name")) { try first.handOver(to: " ", note: "", signature: nil) }
        try first.handOver(to: "Mara Demir", note: "", signature: Data([0x89, 0x50]))
        #expect(throws: InputError.transition) { try first.handOver(to: "Mara Demir", note: "", signature: nil) }
        await first.send()
        #expect(first.isOffline && first.waiting == 2 && first.status == "posted")
        // App beendet: Der Abschluss samt Unterschrift liegt auf dem Gerät
        #expect(PickingModel.waiting(in: saved) == 2 && PickingModel.row(in: saved)?.status == "posted")
        let second = try picking(fake, saved: saved) { saved = $0 }
        await fake.respond { r in
            r.method == "GET" ? ok(delivery(status: "posted", version: 4, receiver: "Mara Demir")) : ok(["id": .string(id), "etag": r.json?["action"] == "delivery.pick" ? "W/\"2\"" : "W/\"4\""])
        }
        try await second.load()
        let sent = await fake.bodies("/api/v1/mobile/operations").suffix(2)
        #expect(sent.map { $0["action"] } == ["delivery.pick", "delivery.handover"] && sent.map { $0["ifMatch"] } == ["W/\"1\"", "W/\"2\""])
        #expect(sent.first?["data"]?["items"] == [["id": .string(cable), "quantity": "1", "locationId": .string(main), "reason": "Nur eines da"], ["id": .string(access), "quantity": "2", "locationId": .string(main), "serials": ["AX 1", "AX 2"]]])
        #expect(second.waiting == 0 && second.delivery?.receiver == "Mara Demir" && saved.isEmpty)
    }

    @Test func refusedStepsKeepTheSignatureUntilSomeoneDecides() async throws {
        let fake = FakeServer { _ in ok(delivery(status: "picked", version: 2)) }, model = try picking(fake)
        try await model.load()
        await fake.respond { r in r.method == "POST" ? failure(412, "CONFLICT_VERSION") : ok(delivery(status: "draft", version: 5, cables: "1.000")) }
        try model.handOver(to: "Mara", note: "", signature: Data([1]))
        await model.send()
        #expect(model.refused?.error == "Meldung des Servers" && model.waiting == 0 && model.canRetry)
        // Der neue Stand ist zu sehen, bevor jemand erneut sendet
        #expect(model.delivery?.version == 5 && model.delivery?.items[0].quantity == "1.000")
        await fake.respond { r in r.method == "POST" ? ok(["id": .string(id), "etag": "W/\"7\""]) : ok(delivery(status: "posted", version: 7, receiver: "Mara")) }
        await model.retry()
        let sent = await fake.bodies("/api/v1/mobile/operations")
        #expect(sent.map { $0["ifMatch"] } == ["W/\"2\"", "W/\"5\""] && sent[0]["id"] != sent[1]["id"] && sent[0]["data"] == sent[1]["data"])
        #expect(model.refused == nil && model.status == "posted")
    }

    @Test func changedLinesInvalidateScans() async throws {
        let fake = FakeServer { _ in ok(delivery()) }, model = try picking(fake)
        try await model.load()
        await model.scan("K-1")
        // Nur die Fassung ist neu: Scans bleiben
        await fake.respond { _ in ok(delivery(version: 2)) }
        try await model.load()
        #expect(model.picks.count == 1 && !model.wasChanged)
        for item in model.delivery!.items { model.setReason(item, "fehlt") }
        await fake.respond { r in r.method == "POST" ? failure(412, "CONFLICT_VERSION") : ok(delivery(version: 3, cables: "2.000")) }
        try model.confirm()
        await model.send()
        #expect(model.refused != nil && !model.canRetry)
        await model.discard()
        #expect(model.picks.isEmpty && model.wasChanged && model.isPicking)
        #expect(throws: InputError.nothingPicked) { try model.confirm() }
    }
}
