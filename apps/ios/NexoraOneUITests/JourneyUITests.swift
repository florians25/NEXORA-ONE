import XCTest

/// Ein Einsatz von der Anmeldung bis zur Unterschrift, gegen einen laufenden Server mit Beispieldaten.
/// Nur mit NEXORA_SERVER; der Test verändert Daten. Mit NEXORA_SHOTS legt er Bildschirmfotos in diesem Ordner ab.
@MainActor final class JourneyUITests: AppTestCase {
    func testJobFromSignInToSignature() throws {
        let app = try launch()
        signIn(app, showing: true)

        let row = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Bondrucker in der Filiale'")).firstMatch
        XCTAssertTrue(app.navigationBars["Mein Tag"].waitForExistence(timeout: 30))
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        shoot("04-mein-tag")
        app.tabBars.buttons["Einsätze"].tap()
        XCTAssertTrue(app.navigationBars["Einsätze"].waitForExistence(timeout: 10))
        shoot("05-einsaetze")
        app.tabBars.buttons["Tickets"].tap()
        XCTAssertTrue(app.navigationBars["Tickets"].waitForExistence(timeout: 10))
        shoot("06-tickets")
        app.tabBars.buttons["Mein Tag"].tap()

        row.tap()
        reach(app.buttons["Timer starten"], in: app)
        shoot("07-auftrag")
        app.buttons["Timer starten"].tap()
        XCTAssertTrue(app.navigationBars["Timer starten"].waitForExistence(timeout: 10))
        shoot("08-timer-starten")
        app.navigationBars.buttons["Timer starten"].tap()
        reach(app.buttons["Beenden"], in: app)
        shoot("09-timer-laeuft")
        app.buttons["Beenden"].tap()
        write("Bondrucker geprüft, Kabel getauscht.", into: "Beschreibung", in: app)
        app.navigationBars.buttons["Beenden"].tap()

        reach(app.buttons["Zeit nachtragen"], in: app)
        app.buttons["Zeit nachtragen"].tap()
        XCTAssertTrue(app.navigationBars["Zeit nachtragen"].waitForExistence(timeout: 10))
        shoot("10-zeit-nachtragen")
        app.navigationBars.buttons["Abbrechen"].tap()

        for title in ["Fehlerbild vor Ort nachstellen", "Testbon drucken"] {
            let item = app.buttons.matching(NSPredicate(format: "label == %@", title)).firstMatch
            reach(item, in: app)
            item.tap()
        }
        shoot("11-checkliste")

        reach(app.buttons["Material entnehmen"], in: app)
        app.buttons["Material entnehmen"].tap()
        XCTAssertTrue(app.navigationBars["Material entnehmen"].waitForExistence(timeout: 10))
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Patchkabel'")).firstMatch.tap()
        shoot("12-material")
        app.navigationBars.buttons["Sichern"].tap()
        reach(text("Patchkabel", in: app), in: app)

        reach(app.buttons["Foto hinzufügen"], in: app)
        app.buttons["Foto hinzufügen"].tap()
        app.buttons["Aus Fotos wählen"].firstMatch.tap()
        let photo = app.images.matching(NSPredicate(format: "identifier BEGINSWITH 'PXGGridLayout'")).firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 30))
        photo.tap()
        XCTAssertTrue(app.images["Ausgewähltes Foto"].firstMatch.waitForExistence(timeout: 30))
        shoot("12b-foto")
        app.navigationBars.buttons["Sichern"].tap()

        if !app.buttons["Arbeiten abschließen"].exists {
            reach(app.buttons["In Arbeit nehmen"], in: app)
            app.buttons["In Arbeit nehmen"].tap()
            app.navigationBars.buttons["Sichern"].tap()
        }
        reach(app.buttons["Arbeiten abschließen"], in: app)
        app.buttons["Arbeiten abschließen"].tap()
        write("Bondrucker geprüft, Netzwerkkabel getauscht, Testbon in Ordnung.", into: "Ausgeführte Arbeiten", in: app)
        shoot("13-abschluss")
        app.navigationBars.buttons["Sichern"].tap()

        reach(app.buttons["Leistungsnachweis"], in: app)
        app.buttons["Leistungsnachweis"].tap()
        XCTAssertTrue(app.buttons["Festschreiben"].waitForExistence(timeout: 30))
        app.buttons["Festschreiben"].tap()
        XCTAssertTrue(app.buttons["Bestätigen lassen"].waitForExistence(timeout: 30))
        shoot("14-leistungsnachweis")
        app.buttons["Bestätigen lassen"].tap()
        write("Mara Lindental", into: "Name der bestätigenden Person", in: app)
        sign(in: app)
        shoot("15-unterschrift")
        app.navigationBars.buttons["Bestätigen lassen"].tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Bestätigt von Mara Lindental'")).firstMatch.waitForExistence(timeout: 30))
        shoot("16-bestaetigt")

        app.tabBars.buttons["Mehr"].tap()
        XCTAssertTrue(app.navigationBars["Mehr"].waitForExistence(timeout: 10))
        shoot("17-mehr")
        reach(app.buttons["Abmelden"], in: app)
        app.buttons["Abmelden"].tap()
        app.sheets.buttons["Abmelden"].firstMatch.tap()
        XCTAssertTrue(app.buttons["signIn"].waitForExistence(timeout: 20))
    }
}
