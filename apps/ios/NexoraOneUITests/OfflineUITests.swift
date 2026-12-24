import XCTest

/// Werkstatt und Lager ohne Netz: anmelden, Verbindung weg, arbeiten, App neu starten, Verbindung wieder da
@MainActor final class OfflineUITests: AppTestCase {
    func testWorkshopAndStockWithoutConnection() throws {
        var app = try launch()
        signIn(app)
        // Die Zählung beginnt mit Verbindung, danach liegt ihre Liste auf dem Gerät
        open(tab: "Scannen", in: app)
        scan("FZG-01", in: app)
        press("Neue Zählung", in: app)
        confirm("Beginnen", in: app)
        XCTAssertTrue(text("Patchkabel", in: app).waitForExistence(timeout: 20))
        RunLoop.current.run(until: Date().addingTimeInterval(2)) // Liste sichern lassen
        app.terminate()

        app = try launch(["-unplugged", "YES"])
        XCTAssertTrue(app.navigationBars["Mein Tag"].waitForExistence(timeout: 20))
        open(tab: "Scannen", in: app)
        scan("NT10-20931", in: app)
        XCTAssertTrue(app.staticTexts["Tablet Backstube"].firstMatch.waitForExistence(timeout: 20))
        press("Diagnose beginnen", in: app)
        XCTAssertTrue(text("In Diagnose", in: app).waitForExistence(timeout: 20))
        press("Befund bearbeiten", in: app)
        write("Akku gewölbt, Anzeige in Ordnung.", into: "Diagnose", in: app)
        confirm("Sichern", in: app)
        press("Teil einplanen", in: app)
        write("Wärmeleitpaste", into: "Artikel suchen", in: app)
        let product = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Wärmeleitpaste'")).firstMatch
        XCTAssertTrue(product.waitForExistence(timeout: 15))
        product.tap()
        confirm("Sichern", in: app)
        // Ohne Freigabe bleibt das Teil im Regal; die telefonisch erteilte trägt die Werkstatt gleich ein
        reach(app.buttons["Teil entnehmen"].firstMatch, in: app)
        XCTAssertFalse(app.buttons["Teil entnehmen"].firstMatch.isEnabled)
        for _ in 0..<4 { app.swipeDown() }
        press("Es fehlt: Freigabe des Kunden", in: app)
        write("150", into: "Vom Kunden freigegeben bis (Euro netto)", in: app)
        confirm("Sichern", in: app)
        press("Teil entnehmen", in: app)
        XCTAssertTrue(text("WLP-2601", in: app).waitForExistence(timeout: 15))
        confirm("Sichern", in: app)
        for _ in 0..<4 { app.swipeDown() }
        XCTAssertTrue(text("Vorgänge noch nicht übertragen", in: app).waitForExistence(timeout: 10))
        shoot("80-ohne-netz-reparatur")
        app.navigationBars.buttons.firstMatch.tap()

        // Neues Gerät annehmen
        press("Gerät zur Reparatur annehmen", in: app)
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Kunde'")).firstMatch.tap()
        let partner = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Lindental'")).firstMatch
        XCTAssertTrue(partner.waitForExistence(timeout: 10))
        partner.tap()
        write("Barcodescanner Theke", into: "Bezeichnung", in: app)
        write("OFF-4711", into: "Seriennummer", in: app)
        write("Liest keine Codes", into: "Fehlerbeschreibung", in: app)
        write("Gehäuse zerkratzt", into: "Zustand", in: app)
        write("Ladeschale", into: "Zubehör", in: app)
        choose("Gerät ohne Daten", for: "Datensicherung", in: app)
        choose("Nicht erforderlich", for: "Zugang zum Gerät", in: app)
        shoot("81-ohne-netz-annahme")
        confirm("Anlegen", in: app)
        XCTAssertTrue(app.buttons["Diagnose beginnen"].waitForExistence(timeout: 20))
        shoot("82-ohne-netz-angenommen")
        app.navigationBars.buttons.firstMatch.tap()

        press("Lagerinventur", in: app)
        app.buttons.matching(NSPredicate(format: "label CONTAINS 'FZG-01'")).firstMatch.tap()
        press("Artikel scannen", in: app)
        scan("AX3-70012", in: app)
        XCTAssertTrue(text("Übernommen", in: app).waitForExistence(timeout: 20))
        app.navigationBars.buttons["Fertig"].tap()
        XCTAssertTrue(text("Keine Verbindung", in: app).waitForExistence(timeout: 10))
        shoot("83-ohne-netz-zaehlung")
        app.terminate()

        // Neustart mit Verbindung: Alles geht an den Server, auch die Zählung
        app = try launch()
        XCTAssertTrue(app.navigationBars["Mein Tag"].waitForExistence(timeout: 20))
        open(tab: "Mehr", in: app)
        XCTAssertTrue(text("Alles übertragen", in: app).waitForExistence(timeout: 90))
        shoot("84-uebertragen")
        open(tab: "Scannen", in: app)
        scan("OFF-4711", in: app)
        XCTAssertTrue(app.navigationBars.matching(NSPredicate(format: "identifier BEGINSWITH 'RA-'")).firstMatch.waitForExistence(timeout: 20))
        shoot("85-neue-reparatur")
        app.navigationBars.buttons.firstMatch.tap()
        press("Lagerinventur", in: app)
        app.buttons.matching(NSPredicate(format: "label CONTAINS 'FZG-01'")).firstMatch.tap()
        XCTAssertTrue(text("Gezählt: 1", in: app).waitForExistence(timeout: 30))
        XCTAssertTrue(text("noch nicht übertragen", in: app).waitForNonExistence(timeout: 30))
    }

    /// Die Anmeldetests danach erwarten ein abgemeldetes Gerät, auch wenn dieser Ablauf scheitert.
    override func tearDown() async throws {
        try await super.tearDown()
        guard environment["NEXORA_SERVER"] != nil else { return }
        let app = try launch()
        if app.buttons["signIn"].waitForExistence(timeout: 10) { return }
        open(tab: "Mehr", in: app)
        press("Abmelden", in: app)
        app.sheets.buttons["Abmelden"].firstMatch.tap()
        XCTAssertTrue(app.buttons["signIn"].waitForExistence(timeout: 20))
    }

    private func choose(_ value: String, for label: String, in app: XCUIApplication) {
        let picker = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
        reach(picker, in: app)
        picker.tap()
        let option = app.buttons[value].firstMatch
        XCTAssertTrue(option.waitForExistence(timeout: 10), value)
        option.tap()
    }
}
