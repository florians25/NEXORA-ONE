import XCTest

/// Ein Einsatz von der Anmeldung bis zur Unterschrift, gegen einen laufenden Server mit Beispieldaten.
/// Nur mit NEXORA_SERVER; der Test verändert Daten. Mit NEXORA_SHOTS legt er Bildschirmfotos in diesem Ordner ab.
@MainActor final class JourneyUITests: AppTestCase {
    func testJobFromSignInToSignature() async throws {
        let app = try launch()
        signIn(app, showing: true)

        let row = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Bondrucker in der Filiale'")).firstMatch
        XCTAssertTrue(app.header("Heute").waitForExistence(timeout: 30))
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        shoot("04-mein-tag")
        open(tab: "Auftrag", in: app)
        XCTAssertTrue(app.header("Auftrag").waitForExistence(timeout: 45))
        shoot("05-einsaetze")
        openTickets(in: app)
        XCTAssertTrue(app.header("Tickets").waitForExistence(timeout: 45))
        shoot("06-tickets")
        open(tab: "Heute", in: app)

        row.tap()
        XCTAssertTrue(app.buttons["Timer starten"].waitForExistence(timeout: 30))
        shoot("07-auftrag")
        app.buttons["Timer starten"].tap()
        XCTAssertTrue(app.header("Timer starten").waitForExistence(timeout: 45))
        shoot("08-timer-starten")
        app.headerButtons["Timer starten"].tap()
        XCTAssertTrue(app.buttons["Abschließen"].waitForExistence(timeout: 20))
        pause(1)
        shoot("09-timer-laeuft")
        // In den anderen Bereichen läuft der Timer in einer eigenen Leiste mit
        openTickets(in: app)
        XCTAssertTrue(app.buttons["Beenden"].waitForExistence(timeout: 10))
        shoot("09b-timer-leiste")
        // Ein Tipper auf die Zeit führt zurück zum Auftrag
        app.otherElements["dock"].buttons.matching(NSPredicate(format: "label CONTAINS 'Bondrucker'")).firstMatch.tap()
        XCTAssertTrue(app.buttons["Abschließen"].waitForExistence(timeout: 20))
        reach(app.buttons["Beenden"], in: app)
        app.buttons["Beenden"].tap()
        write("Bondrucker geprüft, Kabel getauscht.", into: "Beschreibung", in: app)
        app.headerButtons["Beenden"].tap()

        reach(app.buttons["Zeit nachtragen"], in: app)
        app.buttons["Zeit nachtragen"].tap()
        XCTAssertTrue(app.header("Zeit nachtragen").waitForExistence(timeout: 45))
        shoot("10-zeit-nachtragen")
        app.headerButtons["Abbrechen"].tap()

        for title in ["Fehlerbild vor Ort nachstellen", "Testbon drucken"] {
            let item = app.buttons.matching(NSPredicate(format: "label == %@", title)).firstMatch
            reach(item, in: app)
            item.tap()
        }
        shoot("11-checkliste")

        reach(app.buttons["Material entnehmen"], in: app)
        app.buttons["Material entnehmen"].tap()
        XCTAssertTrue(app.header("Material entnehmen").waitForExistence(timeout: 45))
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Patchkabel'")).firstMatch.tap()
        shoot("12-material")
        confirm("Sichern", in: app)
        reach(text("Patchkabel", in: app), in: app)

        shoot("12a-auftrag-material")
        reach(app.buttons["Foto hinzufügen"], in: app)
        app.buttons["Foto hinzufügen"].tap()
        pickPhoto(in: app)
        shoot("12b-foto")
        confirm("Sichern", in: app)

        // Der erste Timer hat den Auftrag bereits in Arbeit genommen
        // Ohne Unterschrift schließt das Blatt nur den Auftrag ab
        app.buttons["Abschließen"].firstMatch.tap()
        XCTAssertTrue(app.header("Leistung bestätigen").waitForExistence(timeout: 20))
        write("Bondrucker geprüft, Netzwerkkabel getauscht, Testbon in Ordnung.", into: "Ausgeführte Arbeiten", in: app)
        shoot("13-abschluss")
        finish(in: app)

        XCTAssertTrue(app.buttons["Leistungsnachweis"].firstMatch.waitForExistence(timeout: 30))
        press("Leistungsnachweis", in: app)
        XCTAssertTrue(app.buttons["Festschreiben"].waitForExistence(timeout: 30))
        app.buttons["Festschreiben"].tap()
        // Während die Vorschau zeichnet, geht auf langsamen Rechnern ein Tipper verloren
        if !app.buttons["Bestätigen lassen"].waitForExistence(timeout: 30), app.buttons["Festschreiben"].exists, app.buttons["Festschreiben"].isEnabled { app.buttons["Festschreiben"].tap() }
        XCTAssertTrue(app.buttons["Bestätigen lassen"].waitForExistence(timeout: 30))
        shoot("14-leistungsnachweis")
        app.buttons["Bestätigen lassen"].tap()
        write("Mara Lindental", into: "Name der bestätigenden Person", in: app)
        sign(in: app)
        shoot("15-unterschrift")
        app.headerButtons["Bestätigen lassen"].tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Bestätigt von Mara Lindental'")).firstMatch.waitForExistence(timeout: 30))
        shoot("16-bestaetigt")

        // Der Nachweis geht als PDF an den Kunden; der Testserver zeichnet nur auf
        try await Office(environment["NEXORA_SERVER"]!).recordMails()
        app.buttons["Per E-Mail senden"].tap()
        XCTAssertTrue(app.header("E-Mail").waitForExistence(timeout: 45))
        write("Vielen Dank für Ihren Auftrag.", into: "Nachricht (freiwillig)", in: app)
        shoot("16b-per-e-mail")
        app.headerButtons["Senden"].tap()
        XCTAssertTrue(text("nur aufgezeichnet", in: app).waitForExistence(timeout: 30))
        shoot("16c-gesendet")

        open(tab: "Profil", in: app)
        XCTAssertTrue(app.header("Profil").waitForExistence(timeout: 45))
        shoot("17-mehr")
        press("Abmelden", thenConfirm: "Abmelden", in: app)
        XCTAssertTrue(app.buttons["signIn"].waitForExistence(timeout: 20))
    }
}
