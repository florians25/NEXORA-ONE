import XCTest

/// Ein Einsatz von der Anmeldung bis zur Unterschrift, gegen einen laufenden Server mit Beispieldaten.
/// Nur mit NEXORA_SERVER; der Test verändert Daten. Mit NEXORA_SHOTS legt er Bildschirmfotos in diesem Ordner ab.
@MainActor final class JourneyUITests: XCTestCase {
    private let environment = ProcessInfo.processInfo.environment

    func testJobFromSignInToSignature() throws {
        guard let server = environment["NEXORA_SERVER"] else { throw XCTSkip("NEXORA_SERVER fehlt") }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE", "-server", server]
        app.launchEnvironment["TZ"] = "Europe/Berlin"
        app.launch()

        XCTAssertTrue(app.buttons["signIn"].waitForExistence(timeout: 20))
        shoot("01-anmeldung")
        app.buttons["signIn"].tap()
        let web = app.webViews.firstMatch, mail = web.textFields.firstMatch
        XCTAssertTrue(mail.waitForExistence(timeout: 60))
        shoot("02-anmeldung-server")
        focus(mail)
        mail.typeText("technik@nordlicht.example")
        let password = web.secureTextFields.firstMatch
        app.toolbars.buttons["Weiter"].firstMatch.tap() // die Tastatur verdeckt das Passwortfeld
        XCTAssertTrue(hasFocus(password))
        password.typeText("Demo-Zugang-2026!\n")
        let allow = web.buttons["Zugriff erlauben"]
        XCTAssertTrue(allow.waitForExistence(timeout: 60))
        shoot("03-app-verbinden")
        allow.tap()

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
        shoot("12-material")
        app.navigationBars.buttons["Abbrechen"].tap()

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
        let pad = app.descendants(matching: .any)["signature"].firstMatch
        XCTAssertTrue(pad.waitForExistence(timeout: 10))
        let path = [(0.15, 0.6), (0.3, 0.25), (0.4, 0.7), (0.55, 0.3), (0.65, 0.65), (0.85, 0.4)].map { pad.coordinate(withNormalizedOffset: CGVector(dx: $0.0, dy: $0.1)) }
        for (from, to) in zip(path, path.dropFirst()) { from.press(forDuration: 0.05, thenDragTo: to) }
        XCTAssertTrue(app.buttons["Unterschrift löschen"].waitForExistence(timeout: 5), "Es wurde nichts gezeichnet")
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

    /// Bei einem Fehlschlag zeigen Bild und Elementbaum, woran es lag.
    override func tearDown() async throws {
        guard let folder = environment["NEXORA_SHOTS"], (testRun?.failureCount ?? 0) > 0 else { return }
        shoot("99-fehler")
        try? XCUIApplication().debugDescription.write(toFile: folder + "/99-fehler.txt", atomically: true, encoding: .utf8)
    }

    private func hasFocus(_ field: XCUIElement) -> Bool {
        XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "hasKeyboardFocus == true"), object: field)], timeout: 5) == .completed
    }
    private func focus(_ field: XCUIElement) {
        field.tap()
        if !hasFocus(field) { field.tap() }
        XCTAssertTrue(hasFocus(field), "Kein Tastaturfokus: \(field)")
    }

    /// Blättert, bis das Element antippbar ist: erst nach unten, dann nach oben.
    private func reach(_ element: XCUIElement, in app: XCUIApplication) {
        _ = element.waitForExistence(timeout: 5)
        for step in 0..<16 where !(element.exists && element.isHittable) { step < 8 ? app.swipeUp(velocity: .slow) : app.swipeDown(velocity: .slow) }
        XCTAssertTrue(element.exists && element.isHittable, "Nicht erreichbar: \(element)")
    }

    private func write(_ text: String, into label: String, in app: XCUIApplication) {
        let field = app.descendants(matching: .any).matching(NSPredicate(format: "(elementType == %d OR elementType == %d) AND (label == %@ OR placeholderValue == %@)", XCUIElement.ElementType.textField.rawValue, XCUIElement.ElementType.textView.rawValue, label, label)).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), label)
        field.tap()
        field.typeText(text)
    }

    private func shoot(_ name: String) {
        RunLoop.current.run(until: Date().addingTimeInterval(0.8)) // Übergänge auslaufen lassen
        let data = XCUIScreen.main.screenshot().pngRepresentation
        if let folder = environment["NEXORA_SHOTS"] { XCTAssertNoThrow(try data.write(to: URL(fileURLWithPath: folder).appendingPathComponent(name + ".png"))) }
    }
}
