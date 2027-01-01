import Foundation
import Testing
@testable import NexoraCore

@Suite struct ToolTests {
    @Test func quantities() {
        #expect(Quantity.normalized(" 1,5 ") == "1.5")
        #expect(Quantity.normalized("12.125") == "12.125")
        for bad in ["", "0", "0,000", "-1", "1,2345", "1e5", "1.2.3", "abc", ",5", "1 000", "٣"] { #expect(Quantity.normalized(bad) == nil, "\(bad)") }
        #expect(Quantity.display("2.500", locale: Locale(identifier: "de_DE")) == "2,5")
        #expect(Quantity.display("3.000", locale: Locale(identifier: "en_US")) == "3")
    }

    @Test func durationAndClock() {
        #expect(TimeText.clock(3909) == "1:05")
        #expect(TimeText.clock(3909, showsSeconds: true) == "1:05:09")
        #expect(TimeText.clock(-5) == "0:00")
        let now = Date()
        #expect(!ClockCheck(server: now, device: now.addingTimeInterval(100)).isUnreliable)
        #expect(ClockCheck(server: now, device: now.addingTimeInterval(-300)).isUnreliable)
    }

    @Test func timestampsSurviveARoundTrip() throws {
        for _ in 0..<200 {
            let date = Wire.rounded(Date(timeIntervalSince1970: Double.random(in: 1.6e9...2.2e9)))
            #expect(try Wire.decoder().decode([Date].self, from: Wire.encoder().encode([date])) == [date])
        }
        #expect(Wire.string(Date(timeIntervalSince1970: 0)) == "1970-01-01T00:00:00.000Z")
        #expect(Wire.date("2026-03-02T09:00:00+01:00") == Wire.date("2026-03-02T08:00:00.000Z"))
        #expect(Wire.date("gestern") == nil)
    }

    @Test func scannedCodes() {
        let id = Fixture.item
        #expect(ScannedCode("https://nexora.example/#/stock/serials/\(id)") == .serial(id))
        #expect(ScannedCode("https://nexora.example/#/assets/\(id)") == .asset(id))
        #expect(ScannedCode(" AX3-70012\n") == .number("AX3-70012"))
        #expect(ScannedCode("https://nexora.example/#/assets/../../x") == .number("https://nexora.example/#/assets/../../x"))
        #expect(ScannedCode("  ") == nil)
        #expect(ScannedCode(String(repeating: "x", count: 301)) == nil)
    }

    @Test func links() {
        #expect(Links.navigation(to: "Hauptstr. 1 & 2, 10115 Berlin")?.absoluteString.contains("daddr=Hauptstr.%201%20%26%202") == true)
        #expect(Links.navigation(to: " ") == nil)
        #expect(Links.phone("+49 (30) 123-45")?.absoluteString == "tel:+493012345")
        #expect(Links.phone("k. A.") == nil)
    }

    @Test func serverAddress() throws {
        #expect(try ServerAddress(" Nexora.Example/ ").origin == "https://nexora.example")
        #expect(try ServerAddress("https://nexora.example:8443/app?x=1").origin == "https://nexora.example:8443")
        #expect(try ServerAddress("http://localhost:3123", allowsLocalHTTP: true).origin == "http://localhost:3123")
        for bad in ["http://nexora.example", "ftp://nexora.example", "", "https://user:pw@nexora.example"] { #expect(throws: SignInError.invalidServer) { try ServerAddress(bad, allowsLocalHTTP: true) } }
        #expect(throws: SignInError.invalidServer) { try ServerAddress("http://localhost:3123") }
    }
}

@Suite struct ReportMailTests {
    @Test func mailsStateInWordsAndRepeatsTheSameOperation() async throws {
        let entry: JSONValue = ["id": .string(Fixture.item), "reportId": .string(Fixture.order), "recipient": "a@b.example", "status": "sent", "bounce": "", "sentAt": nil, "createdAt": "2026-03-02T09:00:00.000Z", "createdBy": "Jonas"]
        let returned: JSONValue = ["id": .string(Fixture.activity), "reportId": .string(Fixture.order), "recipient": "c@b.example", "status": "sent", "bounce": "failed", "sentAt": nil, "createdAt": "2026-03-02T09:00:00.000Z", "createdBy": "Jonas"]
        let fake = FakeServer { request in
            if request.method == "GET" { return ok(["recipient": "a@b.example", "value": [entry, returned]]) }
            if request.json?["confirmUndeliverable"] == nil { return HTTPResponse(status: 409, headers: [:], body: Data(#"{"error":{"code":"MAIL_UNDELIVERABLE","message":"Zurück"}}"#.utf8)) }
            return ok(["status": "recorded", "recipient": "a@b.example"])
        }
        let api = try client(fake), operation = UUID()
        let mails = try await api.reportMails(order: Fixture.order)
        #expect(mails.recipient == "a@b.example" && mails.value.map(\.state) == [.sent, .returned])
        do { _ = try await api.mailReport(Fixture.order, to: " a@b.example ", message: "Hallo", operation: operation); Issue.record("abgelehnt erwartet") } catch let error as ServerError { #expect(error.isUndeliverableAddress) }
        #expect(try await api.mailReport(Fixture.order, to: "a@b.example", message: "Hallo", operation: operation, evenIfUndeliverable: true) == .recorded)
        let sent = await fake.requests.suffix(2)
        #expect(Set(sent.compactMap { $0.json?["operationId"]?.stringValue }) == [operation.uuidString.lowercased()])
        #expect(sent.allSatisfy { $0.json?["recipient"] == "a@b.example" && $0.url.path == "/api/v1/service-reports/\(Fixture.order)/mail" })
    }
}

@Suite struct TimerTests {
    let start = Wire.date("2026-03-02T08:00:00Z")!
    func command(_ action: TimerCommand.Action, _ minutes: Double, _ kind: TimeKind? = nil, order: String? = Fixture.order) -> TimerCommand {
        TimerCommand(action: action, occurredAt: start.addingTimeInterval(minutes * 60), entryId: nil, orderId: order, taskId: nil, activityTypeId: Fixture.activity, kind: kind)
    }

    @Test func derivesEverythingFromInstants() throws {
        var timer = RunningTimer.applying(command(.start, 0, .travel), createdID: "t", to: nil)
        timer = RunningTimer.applying(command(.switch, 20, .work), createdID: "x", to: timer)
        #expect(timer?.id == "t" && timer?.kind == .work)
        timer = RunningTimer.applying(command(.pause, 50), createdID: "x", to: timer)
        #expect(timer?.paused == true)
        #expect(timer?.worked(at: start.addingTimeInterval(3600)) == 3000)
        #expect(timer?.pause(at: start.addingTimeInterval(3600)) == 600)
        timer = RunningTimer.applying(command(.resume, 65), createdID: "x", to: timer)
        // Neustart der App ändert nichts: gespeichert sind nur Zeitpunkte und Summen
        let copy = try Wire.decoder().decode(RunningTimer.self, from: Wire.encoder().encode(#require(timer)))
        #expect(copy == timer)
        #expect(copy.worked(at: start.addingTimeInterval(75 * 60)) == 3600)
        #expect(copy.pausedSeconds == 900)
        // Zurückgestellte Uhr: keine negative Zeit
        #expect(copy.worked(at: start) == 3000)
        #expect(copy.startedAt == copy.segmentStartedAt.addingTimeInterval(-TimeInterval(copy.workedSeconds + copy.pausedSeconds)))
        #expect(!copy.looksForgotten(at: start.addingTimeInterval(9 * 3600)))
        #expect(copy.looksForgotten(at: start.addingTimeInterval(12 * 3600)))
        #expect(RunningTimer.applying(command(.stop, 80), createdID: "x", to: timer) == nil)
    }

    @Test func switchToAnotherOrderBeginsANewEntry() {
        let first = RunningTimer.applying(command(.start, 0, .work), createdID: "t", to: nil)
        let second = RunningTimer.applying(command(.switch, 30, .work, order: Fixture.ticket), createdID: "u", to: first)
        #expect(second?.id == "u" && second?.workedSeconds == 0 && second?.segmentStartedAt == start.addingTimeInterval(1800))
        #expect(RunningTimer.applying(command(.pause, 5), createdID: "x", to: nil) == nil)
    }
}
