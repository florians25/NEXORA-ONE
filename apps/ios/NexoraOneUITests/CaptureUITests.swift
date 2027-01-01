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
        app.headerButtons["Sichern"].tap()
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
        openTickets(in: app)
        reach(text("Beamer zeigt kein Bild", in: app), in: app)
        shoot("94-tickets")
        open(tab: "Teile", in: app)
        scan("LW-7001", in: app)
        XCTAssertTrue(app.staticTexts["Beamer Seminarraum"].firstMatch.waitForExistence(timeout: 20))
        XCTAssertTrue(text("Lernwerkstatt Ufer", in: app).waitForExistence(timeout: 20))
        shoot("95-neues-geraet")
    }

    func testReceipt() throws {
        let app = try launch()
        signIn(app)
        capture("Beleg einreichen", titled: "Beleg", in: app)
        pickPhoto(in: app, showing: "Belegseite 1")
        press("Firmenkasse", in: app)
        write("Parken beim Kunden", into: "Wofür?", in: app)
        shoot("89a-beleg")
        confirm("Einreichen", in: app)
        XCTAssertTrue(text("Alles übertragen", in: app).waitForExistence(timeout: 30))
        open(tab: "Profil", in: app)
        press("Meine Belege", in: app)
        XCTAssertTrue(text("Parken beim Kunden", in: app).waitForExistence(timeout: 20))
        XCTAssertTrue(text("330", in: app).waitForExistence(timeout: 20))
        // Der Server liest das Bild; auf dem Beispielfoto steht kein Betrag
        XCTAssertTrue(text("Liegt bei der Buchhaltung", in: app).waitForExistence(timeout: 90))
        shoot("89b-meine-belege")
    }

    func testRepairPhoto() throws {
        let app = try launch()
        signIn(app)
        open(tab: "Teile", in: app)
        scan("KT3-88120", in: app)
        open(section: "Belege", in: app)
        press("Foto hinzufügen", in: app)
        pickPhoto(in: app)
        write("Platine Spannungswandler", into: "Bezeichnung", in: app)
        turnOn("Im Kundenportal zeigen", in: app)
        shoot("96-reparatur-foto")
        confirm("Sichern", in: app)
        // Der Eintrag kommt vom Server, mit Bezeichnung und Freigabe
        let file = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Platine Spannungswandler' AND label CONTAINS 'Kunde sieht es'")).firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 60))
        reach(file, in: app)
        shoot("97-foto-in-der-akte")
        // Doppelt tippen vergrößert, noch einmal zeigt wieder das ganze Foto
        press("Fotos ansehen (1)", in: app)
        let picture = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'foto'")).firstMatch
        XCTAssertTrue(picture.waitForExistence(timeout: 60))
        pause(2)
        shoot("97a-foto")
        picture.doubleTap()
        pause(2)
        shoot("97b-foto-gross")
        XCTAssertEqual(picture.value as? String, "Vergrößert")
        picture.doubleTap()
        pause(2)
        XCTAssertNotEqual(picture.value as? String, "Vergrößert")
    }

    func testIssueDeviceToPerson() throws {
        let app = try launch()
        signIn(app)
        open(tab: "Teile", in: app)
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
        open(tab: "Teile", in: app)
        scan("SF20-55102", in: app)
        XCTAssertTrue(app.staticTexts["Belegscanner DS-20"].firstMatch.waitForExistence(timeout: 20))
        pause(2) // Arbeitsstand sichern lassen
        app.terminate()

        app = try launch(["-unplugged", "YES"])
        XCTAssertTrue(app.header("Heute").waitForExistence(timeout: 45))
        open(tab: "Teile", in: app)
        scan("SF20-55102", in: app)
        press("Annahme bearbeiten", in: app)
        write("Wagen, Kiste 2", into: "Lagerplatz", in: app)
        confirm("Sichern", in: app)
        open(section: "Befund", in: app)
        openSheet("Befund bearbeiten", in: app)
        write("Rolle liegt bei", into: "Interne Notiz", in: app)
        confirm("Sichern", in: app)
        app.terminate()

        let office = try await Office(environment["NEXORA_SERVER"]!), id = try await office.repair("SF20-55102")
        try await office.change(id, ["storagePlace": "Regal C1", "internalNote": "Hersteller ruft Montag an"])

        app = try launch()
        XCTAssertTrue(app.header("Heute").waitForExistence(timeout: 45))
        open(tab: "Profil", in: app)
        try decide("Meine Eingabe übernehmen", theirs: "Regal C1", mine: "Wagen, Kiste 2", shot: "9a-konflikt-lagerplatz", in: app)
        try decide("Stand des Servers behalten", theirs: "Hersteller ruft Montag an", mine: "Rolle liegt bei", shot: "9b-konflikt-notiz", in: app)
        XCTAssertTrue(text("Alles übertragen", in: app).waitForExistence(timeout: 30))
        let result = try await office.read(id)
        XCTAssertEqual(result["storagePlace"] as? String, "Wagen, Kiste 2")
        XCTAssertEqual(result["internalNote"] as? String, "Hersteller ruft Montag an")
    }

    private func decide(_ choice: String, theirs: String, mine: String, shot: String, in app: XCUIApplication) throws {
        // Der Bereich „Profil“ nennt dieselbe Zahl
        let waiting = app.buttons.matching(NSPredicate(format: "label CONTAINS 'braucht Ihre Entscheidung' AND NOT identifier BEGINSWITH 'tab.'")).firstMatch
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
        for _ in 0..<3 where !app.header("Profil").exists { app.buttons["back"].firstMatch.tap(); _ = app.header("Profil").waitForExistence(timeout: 3) }
        XCTAssertTrue(app.header("Profil").exists)
    }

    /// Die Abläufe melden sich mit verschiedenen Personen an.
    override func tearDown() async throws {
        try await super.tearDown()
        try signOut()
    }

    private func capture(_ kind: String, titled title: String? = nil, in app: XCUIApplication) {
        let plus = app.buttons["Schnell erfassen"].firstMatch, item = app.buttons[kind].firstMatch
        XCTAssertTrue(app.header("Heute").waitForExistence(timeout: 20))
        reach(plus, in: app)
        // Gleich nach einem Blatt trifft der Tipper auf das Element nicht immer
        for _ in 0..<3 where !item.exists {
            pause(1)
            plus.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            _ = item.waitForExistence(timeout: 5)
        }
        XCTAssertTrue(item.exists, kind)
        item.tap()
        XCTAssertTrue(app.header(title ?? kind).waitForExistence(timeout: 10), kind)
    }
    private func choosePartner(in app: XCUIApplication) {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Kunde'")).firstMatch.tap()
        let partner = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Lernwerkstatt Ufer'")).firstMatch
        reach(partner, in: app)
        partner.tap()
    }
}
