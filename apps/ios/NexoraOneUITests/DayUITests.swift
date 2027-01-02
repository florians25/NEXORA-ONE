import XCTest

/// Ein Tag mit Route: Karte auf der Startseite, Auftrag, Material über den Scanner und Abschluss mit Unterschrift.
@MainActor final class DayUITests: AppTestCase {
    func testDayWithRoute() async throws {
        guard let server = environment["NEXORA_SERVER"] else { throw XCTSkip("NEXORA_SERVER fehlt") }
        let office = try await Office(server)
        try await office.stock("NV7K-20417", ofProduct: "412002", at: "FZG-01")
        try await office.planDay([
            ("WLAN im Besprechungsraum", "installation", "Alexanderplatz 1", "10178", "Kanzlei Muster & Partner"),
            ("Kassendrucker tauschen", "onsite", "Potsdamer Platz 1", "10785", "Bäckerei Beispiel"),
            ("Jährliche Wartung, 4 Geräte", "maintenance", "Kurfürstendamm 21", "10719", "Praxis am Beispielweg"),
        ])
        let app = try launch()
        signIn(app)
        XCTAssertTrue(text("WLAN im Besprechungsraum", in: app).waitForExistence(timeout: 30))
        // Ob die Karte kommt, entscheidet der Kartendienst; ohne seine Antwort bleibt der dunkelblaue Kopf.
        let map = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Karte mit der Route'")).firstMatch
        print("Karte sichtbar: \(map.waitForExistence(timeout: 40))")
        pause(6)
        shoot("20-heute")
        app.swipeUp(velocity: .slow)
        pause(1)
        shoot("20a-heute-weiter-unten")
        app.swipeDown(velocity: .fast)

        // Ohne Karte auf der Startseite bleibt alles andere gleich
        open(tab: "Profil", in: app)
        let toggle = app.switches["Karte auf der Startseite"].firstMatch
        reach(toggle, in: app)
        shoot("21-profil")
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        open(tab: "Heute", in: app)
        XCTAssertTrue(map.waitForNonExistence(timeout: 10))
        shoot("21a-heute-ohne-karte")
        open(tab: "Profil", in: app)
        turnOn("Karte auf der Startseite", in: app)
        open(tab: "Heute", in: app)

        text("WLAN im Besprechungsraum", in: app).tap()
        XCTAssertTrue(app.buttons["Timer starten"].waitForExistence(timeout: 20))
        for task in ["Ausleuchtung messen", "Access Point montieren"] { app.buttons.matching(NSPredicate(format: "label == %@", task)).firstMatch.tap() }
        app.buttons["Timer starten"].tap()
        XCTAssertTrue(app.header("Timer starten").waitForExistence(timeout: 45))
        app.headerButtons["Timer starten"].tap()
        XCTAssertTrue(app.buttons["Abschließen"].waitForExistence(timeout: 20))

        // Der Scanner kennt den offenen Auftrag und bucht ein Stück darauf
        openScanner(in: app)
        // Dieses Stück hängt schon beim Kunden: Der Scanner bietet es nicht zum Buchen an
        scan("AX3-70011", in: app)
        XCTAssertTrue(text("liegt nicht mehr im Lager", in: app).waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons["Zum Auftrag buchen"].exists)
        scan("NV7K-20417", in: app)
        XCTAssertTrue(app.buttons["Zum Auftrag buchen"].waitForExistence(timeout: 30))
        pause(3) // Preis und Garantie kommen nach
        shoot("22-scannen")
        app.buttons["Zum Auftrag buchen"].tap()
        XCTAssertTrue(text("auf den Auftrag gebucht", in: app).waitForExistence(timeout: 20))
        app.buttons["Zählen"].tap()
        shoot("22a-zaehlen")
        app.buttons["Schließen"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Abschließen"].waitForExistence(timeout: 20))
        XCTAssertTrue(text("aus dem Fahrzeug", in: app).waitForExistence(timeout: 20))
        shoot("23-auftrag")

        app.buttons["Abschließen"].firstMatch.tap()
        XCTAssertTrue(app.header("Leistung bestätigen").waitForExistence(timeout: 20))
        write("Access Point an der Decke montiert, eingebunden und im ganzen Raum gemessen. Das Netz ist überall stabil erreichbar.", into: "Ausgeführte Arbeiten", in: app)
        app.swipeUp(velocity: .slow)
        write("Helga Muster", into: "Name der bestätigenden Person", in: app)
        app.swipeDown(velocity: .slow)
        sign(in: app, clearing: "Neu zeichnen")
        shoot("24-abschluss")
        app.buttons["Vorschau als PDF"].tap()
        XCTAssertTrue(app.header("Vorschau").waitForExistence(timeout: 20))
        pause(4)
        shoot("24a-vorschau")
        app.headerButtons["Fertig"].firstMatch.tap()
        XCTAssertTrue(app.header("Vorschau").waitForNonExistence(timeout: 15))
        finish(in: app)
        // Die Seite bleibt beim abgeschlossenen Auftrag, auch wenn auf der Startseite schon der nächste steht
        XCTAssertTrue(text("WLAN im Besprechungsraum", in: app).waitForExistence(timeout: 20))
        press("Leistungsnachweis", in: app)
        XCTAssertTrue(text("Bestätigt von Helga Muster", in: app).waitForExistence(timeout: 30))
        shoot("25-bestaetigt")

        // Mit dem Recht auf Artikel stehen auch Preis und Garantie auf der Karte
        try signOut()
        let owner = try launch()
        signIn(owner, as: "inhaber")
        openScanner(in: owner)
        scan("412002", in: owner)
        XCTAssertTrue(text("189,00", in: owner).waitForExistence(timeout: 30))
        shoot("26-scannen-mit-preis")
        owner.buttons["Schließen"].firstMatch.tap()
        try signOut()
    }

    override func tearDown() async throws {
        try await super.tearDown()
        try signOut()
    }
}
