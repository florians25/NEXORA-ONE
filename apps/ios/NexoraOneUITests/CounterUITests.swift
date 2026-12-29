import XCTest

/// Laden auf dem iPad: Kunde suchen, Gerät annehmen und abholen, verkaufen, Anliegen aufnehmen
@MainActor final class CounterUITests: AppTestCase {
    private let person = "Mara Probe"

    override func setUp() async throws { XCUIDevice.shared.orientation = .landscapeLeft }
    /// Die Aufrufe gelten für die Leitung: Nur sie darf in den Beispieldaten Rechnungen schreiben.
    private func openCounter() throws -> XCUIApplication {
        let app = try launch()
        signIn(app, as: "inhaber")
        XCTAssertTrue(app.buttons["Laden"].firstMatch.waitForExistence(timeout: 30), "Der Reiter fehlt in voller Breite")
        open(tab: "Laden", in: app)
        XCTAssertTrue(app.buttons["Gerät annehmen"].waitForExistence(timeout: 20))
        return app
    }
    private func openCustomer(_ app: XCUIApplication) {
        write("Lindental", into: "Name, Telefon oder Nummer", in: app)
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Bäckerei Lindental'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        XCTAssertTrue(text("Offene Tickets", in: app).waitForExistence(timeout: 20))
    }
    private func fragment(_ part: String, in app: XCUIApplication) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch }

    func testTakeInAndCollect() throws {
        let app = try openCounter()
        shoot("90-laden")
        openCustomer(app)
        shoot("91-laden-kunde")
        // Der Kunde ist schon gewählt
        openSheet("Gerät annehmen", in: app)
        write("Bondrucker Tresen", into: "Bezeichnung", in: app)
        write("LADEN-1", into: "Seriennummer", in: app)
        write("Druckt nur halbe Zeilen", into: "Fehlerbeschreibung", in: app)
        write("Gehäuse sauber", into: "Zustand", in: app)
        write("Netzteil", into: "Zubehör", in: app)
        choose("Gerät ohne Daten", for: "Datensicherung", in: app)
        choose("Nicht erforderlich", for: "Zugang zum Gerät", in: app)
        shoot("92-laden-annahme")
        confirm("Anlegen", in: app)
        XCTAssertTrue(text("Angenommen", in: app).waitForExistence(timeout: 20))
        shoot("93-laden-angenommen")
        press("Etikett", in: app)
        XCTAssertTrue(app.navigationBars["Etikett"].waitForExistence(timeout: 20))
        pause(3)
        shoot("94-laden-etikett")
        app.navigationBars["Etikett"].buttons.firstMatch.tap()
        press("Zur Reparatur", in: app)
        press("Diagnose beginnen", in: app)
        // Kurzer Weg zur Abholung: ohne Reparatur zurück
        press("Anderer Schritt", in: app)
        press("Ohne Reparatur zurückgeben", in: app)
        write("Papier war falsch eingelegt", into: "Begründung", in: app)
        confirm("Sichern", in: app)
        XCTAssertTrue(app.buttons["Übergeben"].waitForExistence(timeout: 20))

        if app.buttons["Eingabe löschen"].exists { app.buttons["Eingabe löschen"].firstMatch.tap() }
        openSheet("Gerät abholen", in: app)
        write("LADEN-1\n", into: "Gerät, Kunde oder Nummer", in: app)
        write("\(person)\n", into: "Name der unterschreibenden Person", in: app)
        sign(in: app)
        shoot("95-laden-abholung")
        confirm("Übergeben", in: app)
        XCTAssertTrue(app.buttons["Reparaturbericht"].waitForExistence(timeout: 30))
        shoot("96-laden-uebergeben")
    }

    func testSaleWithoutCash() throws {
        let app = try openCounter()
        openSheet("Verkaufen", in: app)
        write("Patchkabel\n", into: "Artikel, Barcode oder Seriennummer", in: app)
        let cable = fragment("Patchkabel", in: app)
        XCTAssertTrue(cable.waitForExistence(timeout: 20))
        cable.tap()
        // Bar bietet die App nicht an und sagt, wohin es gehört
        reach(text("Barverkäufe gehören in Ihre eigene Kasse", in: app), in: app)
        XCTAssertFalse(app.buttons["Bar"].exists)
        XCTAssertTrue(text("Gesamtbetrag", in: app).waitForExistence(timeout: 20))
        shoot("97-laden-verkauf")
        confirm("Verkaufen", in: app)
        // Ohne Freigabe der Steuerberatung bleibt es in den Beispieldaten ein Entwurf
        XCTAssertTrue(text("Warum noch keine Rechnung?", in: app).waitForExistence(timeout: 30))
        shoot("98a-laden-verkauft")
        press("Entwurf ansehen", in: app)
        pause(4)
        shoot("98b-laden-entwurf")
    }

    func testConcernOfANewCustomer() throws {
        let app = try openCounter()
        openSheet("Anliegen aufnehmen", in: app)
        app.buttons["Neuer Kunde"].firstMatch.tap()
        write("Probe", into: "Nachname", in: app)
        write("040555\(Int.random(in: 10_000...99_999))", into: "Telefon", in: app)
        write("Angebot für einen Router", into: "Worum geht es?", in: app)
        write("Bitte zurückrufen", into: "Beschreibung", in: app)
        shoot("99a-laden-anliegen")
        confirm("Sichern", in: app)
        XCTAssertTrue(text("Angebot für einen Router", in: app).waitForExistence(timeout: 30))
        shoot("99b-laden-ticket")
        // Hochformat: beide Spalten bleiben stehen
        XCUIDevice.shared.orientation = .portrait
        pause(2)
        XCTAssertTrue(app.buttons["Verkaufen"].exists)
        shoot("99c-laden-hochformat")
    }
}
