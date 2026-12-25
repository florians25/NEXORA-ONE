import XCTest

/// Schnellerfassung, Foto zur Reparatur, Ausgabe eines Geräts und Konflikt mit einer Änderung im Büro
@MainActor final class CaptureUITests: AppTestCase {
    func testQuickCapture() throws {
        let app = try launch()
        signIn(app, as: "inhaber") // neue Kunden legt die Technik in den Beispieldaten nicht an
        capture("Neuer Kunde", in: app)
        write("Lernwerkstatt Ufer", into: "Name des Unternehmens", in: app)
        write("0421 555010", into: "Telefon", in: app)
        write("post@", into: "E-Mail", in: app)
        app.navigationBars.buttons["Sichern"].tap()
        // Der Server lehnt ab: Das Blatt bleibt mit allen Eingaben offen
        XCTAssertTrue(text("gültige E-Mail-Adresse", in: app).waitForExistence(timeout: 20))
        shoot("90-kunde-abgelehnt")
        write("lernwerkstatt.example", into: "E-Mail", in: app)
        shoot("91-kunde")
        confirm("Sichern", in: app)

        capture("Neues Ticket", in: app)
        choosePartner(in: app)
        write("Beamer zeigt kein Bild", into: "Titel", in: app)
        write("Seit heute früh, Kabel schon getauscht.", into: "Beschreibung", in: app)
        shoot("92-ticket")
        confirm("Sichern", in: app)

        capture("Neuer Auftrag", in: app)
        choosePartner(in: app)
        write("Beamer vor Ort prüfen", into: "Titel", in: app)
        confirm("Sichern", in: app)

        capture("Neues Gerät", in: app)
        choosePartner(in: app)
        write("Beamer Seminarraum", into: "Bezeichnung", in: app)
        write("LW-7001", into: "Seriennummer", in: app)
        shoot("93-geraet")
        confirm("Sichern", in: app)

        // Alles ist auf dem Server angekommen und von dort wieder zu sehen
        XCTAssertTrue(text("Alles übertragen", in: app).waitForExistence(timeout: 30))
        reach(text("Beamer vor Ort prüfen", in: app), in: app)
        open(tab: "Tickets", in: app)
        reach(text("Beamer zeigt kein Bild", in: app), in: app)
        shoot("94-tickets")
        open(tab: "Scannen", in: app)
        scan("LW-7001", in: app)
        XCTAssertTrue(app.staticTexts["Beamer Seminarraum"].firstMatch.waitForExistence(timeout: 20))
        XCTAssertTrue(text("Lernwerkstatt Ufer", in: app).exists)
        shoot("95-neues-geraet")
    }

    func testRepairPhoto() throws {
        let app = try launch()
        signIn(app)
        open(tab: "Scannen", in: app)
        scan("KT3-88120", in: app)
        press("Foto hinzufügen", in: app)
        pickPhoto(in: app)
        write("Platine Spannungswandler", into: "Bezeichnung", in: app)
        let visible = app.switches["Im Kundenportal zeigen"].firstMatch
        reach(visible, in: app)
        visible.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        XCTAssertEqual(visible.value as? String, "1")
        shoot("96-reparatur-foto")
        confirm("Sichern", in: app)
        // Der Eintrag kommt vom Server, mit Bezeichnung und Freigabe
        let file = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Platine Spannungswandler' AND label CONTAINS 'Kunde sieht es'")).firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 60))
        reach(file, in: app)
        shoot("97-foto-in-der-akte")
    }

    func testIssueDeviceToPerson() throws {
        let app = try launch()
        signIn(app)
        open(tab: "Scannen", in: app)
        scan("NVPL-40113", in: app)
        XCTAssertTrue(app.staticTexts["Notebook Reserve"].firstMatch.waitForExistence(timeout: 20))
        press("An Person ausgeben", in: app)
        choose("Tarek Demir", for: "Person", in: app)
        write("Neuwertig", into: "Zustand", in: app)
        write("Netzteil, Tasche\n", into: "Zubehör", in: app)
        sign(in: app)
        shoot("98-ausgabe")
        confirm("Bestätigen", in: app)
        XCTAssertTrue(app.buttons["Übergabeprotokoll"].waitForExistence(timeout: 30))
        XCTAssertTrue(text("Tarek Demir", in: app).waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["Zurücknehmen"].firstMatch.exists)
        shoot("99a-ausgegeben")
        press("Übergabeprotokoll", in: app)
        pause(3)
        shoot("99b-uebergabeprotokoll")
    }

    /// Ohne Netz zwei Angaben geändert, im Büro inzwischen dieselben: Die Person entscheidet jede einzeln, nichts wird still überschrieben.
    func testConflictWithTheOffice() async throws {
        var app = try launch()
        signIn(app)
        open(tab: "Scannen", in: app)
        scan("SF20-55102", in: app)
        XCTAssertTrue(app.staticTexts["Belegscanner DS-20"].firstMatch.waitForExistence(timeout: 20))
        pause(2) // Arbeitsstand sichern lassen
        app.terminate()

        app = try launch(["-unplugged", "YES"])
        XCTAssertTrue(app.navigationBars["Mein Tag"].waitForExistence(timeout: 20))
        open(tab: "Scannen", in: app)
        scan("SF20-55102", in: app)
        press("Annahme bearbeiten", in: app)
        write("Wagen, Kiste 2", into: "Lagerplatz", in: app)
        confirm("Sichern", in: app)
        press("Befund bearbeiten", in: app)
        write("Rolle liegt bei", into: "Interne Notiz", in: app)
        confirm("Sichern", in: app)
        app.terminate()

        let office = try await Office(environment["NEXORA_SERVER"]!), id = try await office.repair("SF20-55102")
        try await office.change(id, ["storagePlace": "Regal C1", "internalNote": "Hersteller ruft Montag an"])

        app = try launch()
        XCTAssertTrue(app.navigationBars["Mein Tag"].waitForExistence(timeout: 20))
        open(tab: "Mehr", in: app)
        try decide("Meine Eingabe übernehmen", theirs: "Regal C1", mine: "Wagen, Kiste 2", shot: "9a-konflikt-lagerplatz", in: app)
        try decide("Stand des Servers behalten", theirs: "Hersteller ruft Montag an", mine: "Rolle liegt bei", shot: "9b-konflikt-notiz", in: app)
        XCTAssertTrue(text("Alles übertragen", in: app).waitForExistence(timeout: 30))
        let result = try await office.read(id)
        XCTAssertEqual(result["storagePlace"] as? String, "Wagen, Kiste 2")
        XCTAssertEqual(result["internalNote"] as? String, "Hersteller ruft Montag an")
    }

    private func decide(_ choice: String, theirs: String, mine: String, shot: String, in app: XCUIApplication) throws {
        let waiting = app.buttons.matching(NSPredicate(format: "label CONTAINS 'braucht Ihre Entscheidung'")).firstMatch
        XCTAssertTrue(waiting.waitForExistence(timeout: 60))
        waiting.tap()
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Konflikt'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        XCTAssertTrue(text(theirs, in: app).waitForExistence(timeout: 20))
        XCTAssertTrue(text(mine, in: app).exists)
        shoot(shot)
        press(choice, in: app)
        XCTAssertTrue(text("Erledigt", in: app).waitForExistence(timeout: 20))
        while !app.navigationBars["Mehr"].exists { app.navigationBars.buttons.firstMatch.tap(); _ = app.navigationBars["Mehr"].waitForExistence(timeout: 2) }
    }

    /// Die Abläufe melden sich mit verschiedenen Personen an.
    override func tearDown() async throws {
        try await super.tearDown()
        try signOut()
    }

    private func capture(_ kind: String, in app: XCUIApplication) {
        let plus = app.buttons["Schnell erfassen"].firstMatch, item = app.buttons[kind].firstMatch
        XCTAssertTrue(plus.waitForExistence(timeout: 10))
        // Menüs in der Leiste lassen sich gleich nach einem Blatt nicht immer über das Element antippen
        for _ in 0..<3 where !item.exists {
            pause(1)
            plus.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            _ = item.waitForExistence(timeout: 5)
        }
        XCTAssertTrue(item.exists, kind)
        item.tap()
        XCTAssertTrue(app.navigationBars[kind].waitForExistence(timeout: 10), kind)
    }
    private func choosePartner(in app: XCUIApplication) {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Kunde'")).firstMatch.tap()
        let partner = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Lernwerkstatt Ufer'")).firstMatch
        reach(partner, in: app)
        partner.tap()
    }
}

/// Eine zweite Person an der Weboberfläche: dieselben Anfragen mit Anmeldung, CSRF-Token und If-Match
@MainActor private final class Office {
    private struct Refused: Error { let status: Int; let body: String }
    private let server: String, session = URLSession(configuration: .ephemeral)
    private var token = ""

    init(_ server: String) async throws {
        self.server = server
        _ = try await call("POST", "/api/v1/auth/login", ["email": "inhaber@nordlicht.example", "password": "Demo-Zugang-2026!"])
        token = "fetch"
        token = try await call("GET", "/api/v1/me").response.value(forHTTPHeaderField: "x-csrf-token") ?? ""
    }
    func repair(_ code: String) async throws -> String {
        let hits = try await call("GET", "/api/v1/repairs/find?code=\(code)").json["value"] as? [[String: Any]]
        return try XCTUnwrap(hits?.first?["id"] as? String)
    }
    func read(_ id: String) async throws -> [String: Any] { try await call("GET", "/api/v1/repairs/\(id)").json }
    func change(_ id: String, _ fields: [String: String]) async throws {
        let seen = try await call("GET", "/api/v1/repairs/\(id)").response
        let etag = try XCTUnwrap(seen.value(forHTTPHeaderField: "etag"))
        _ = try await call("PATCH", "/api/v1/repairs/\(id)", fields, ["if-match": etag])
    }
    private func call(_ method: String, _ path: String, _ body: [String: String]? = nil, _ headers: [String: String] = [:]) async throws -> (json: [String: Any], response: HTTPURLResponse) {
        var request = URLRequest(url: URL(string: server + path)!)
        request.httpMethod = method
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if !token.isEmpty { request.setValue(token, forHTTPHeaderField: "x-csrf-token") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "content-type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, answer) = try await session.data(for: request), response = answer as! HTTPURLResponse
        guard response.statusCode < 300 else { throw Refused(status: response.statusCode, body: String(decoding: data, as: UTF8.self)) }
        return (try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:], response)
    }
}
