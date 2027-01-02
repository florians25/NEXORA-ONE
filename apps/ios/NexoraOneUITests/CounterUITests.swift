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
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Bäckerei Lindental'")).firstMatch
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
        XCTAssertTrue(app.header("Etikett").waitForExistence(timeout: 45))
        pause(3)
        shoot("94-laden-etikett")
        app.buttons["back"].firstMatch.tap()
        press("Zur Reparatur", in: app)
        press("Diagnose beginnen", in: app)
        // Kurzer Weg zur Abholung: ohne Reparatur zurück
        // Ohne Befund fragt die App zuerst danach
        pick("Ohne Reparatur zurückgeben", from: "Anderer Schritt", in: app)
        XCTAssertTrue(app.header("Befund und Arbeit").waitForExistence(timeout: 45))
        write("Papier war falsch eingelegt", into: "Diagnose", in: app)
        confirm("Sichern", in: app)
        pick("Ohne Reparatur zurückgeben", from: "Anderer Schritt", in: app)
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
        open(section: "Belege", in: app)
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
        // Das Blatt rückt noch, während die Tastatur wegfährt
        if !text("Gesamtbetrag", in: app).waitForExistence(timeout: 10), cable.exists, cable.isHittable { print("Artikel: zweiter Tipper nötig"); cable.tap() }
        // Bar gibt es hier nicht; dafür ist die Kasse da
        reach(text("Barverkäufe gehören in die Kasse", in: app), in: app)
        XCTAssertFalse(app.buttons["Bar"].exists)
        XCTAssertTrue(text("Gesamtbetrag", in: app).waitForExistence(timeout: 20))
        shoot("97-laden-verkauf")
        confirm("Verkaufen", in: app)
        XCTAssertTrue(text("Rechnung ausgestellt", in: app).waitForExistence(timeout: 30))
        shoot("98a-laden-verkauft")
        press("Rechnung öffnen", in: app)
        pause(4)
        shoot("98b-laden-rechnung")
    }

    /// Registrierkasse im Übungsbetrieb: öffnen, bar verkaufen, Bon, Abschluss
    func testRegister() throws {
        let app = try openCounter()
        press("Kasse", in: app)
        XCTAssertTrue(app.headerButtons["Mehr"].waitForExistence(timeout: 20))
        if app.buttons["Kasse öffnen"].waitForExistence(timeout: 5) { app.buttons["Kasse öffnen"].firstMatch.tap() }
        write("412003\n", into: "Artikel, Barcode oder Seriennummer", in: app)
        XCTAssertTrue(app.buttons["line.412003"].waitForExistence(timeout: 20))
        // Der Rest geht nur mit Tasten: Warengruppe, Menge, Artikelnummer, Rabatt
        app.buttons["group.Werkstatt"].tap()
        XCTAssertTrue(app.buttons["tile.412024"].waitForExistence(timeout: 20))
        app.buttons["key.2"].tap()
        app.buttons["key.times"].tap()
        app.buttons["tile.412024"].tap()
        XCTAssertTrue(app.buttons["line.412024"].waitForExistence(timeout: 20))
        app.buttons["key.less"].tap()
        for key in ["4", "1", "2", "00", "5", "number"] { app.buttons["key.\(key)"].tap() }
        XCTAssertTrue(app.buttons["line.412005"].waitForExistence(timeout: 20))
        for key in ["1", "0", "discount"] { app.buttons["key.\(key)"].tap() }
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier == 'line.412005' AND label CONTAINS '10 % Rabatt'")).firstMatch.waitForExistence(timeout: 20))
        app.buttons["Gesamtrabatt"].firstMatch.tap()
        XCTAssertTrue(app.buttons["discount.quick.5"].waitForExistence(timeout: 20))
        pause(1)
        shoot("69-kasse-rabatt")
        app.buttons["discount.quick.5"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["discount.sum"].firstMatch.waitForExistence(timeout: 20))
        app.buttons["group.Häufig verkauft"].tap()
        pause(2)
        shoot("70-kasse-verkauf")
        let cash = app.buttons["Bar"].firstMatch
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: cash)], timeout: 20), .completed, "Bezahlen gesperrt")
        cash.tap()
        XCTAssertTrue(app.header("Bezahlen").waitForExistence(timeout: 45))
        for key in ["1", "00"] { app.buttons["pay.\(key)"].tap() }
        shoot("71-kasse-bar")
        app.buttons["pay.confirm"].tap()
        XCTAssertTrue(text("Übungsbon", in: app).waitForExistence(timeout: 30))
        pause(2)
        shoot("72-kasse-bon")
        app.buttons["done.customer"].tap()
        XCTAssertTrue(app.buttons["customer.close"].waitForExistence(timeout: 20))
        pause(1)
        shoot("72b-kasse-kunde")
        app.buttons["customer.close"].tap()
        app.buttons["done.next"].tap()
        XCTAssertTrue(text("Noch nichts auf dem Bon", in: app).waitForExistence(timeout: 20))
        app.buttons["Kasse abschließen"].firstMatch.tap()
        XCTAssertTrue(app.header("Kasse abschließen").waitForExistence(timeout: 45))
        write("60", into: "Gezähltes Bargeld", in: app)
        write("Test", into: "Erklärung der Differenz", in: app)
        shoot("73-kasse-abschluss")
        confirm("Endgültig abschließen", in: app)
        XCTAssertTrue(app.header("Kassenabschluss").waitForExistence(timeout: 30))
        pause(2)
        shoot("74-kasse-z-bon")
        confirm("Fertig", in: app)
        XCTAssertTrue(app.buttons["Kasse öffnen"].waitForExistence(timeout: 20))
    }

    /// Ladenalltag im Übungsbetrieb: Auskunft, Gutschein verkaufen, Kaufzettel schreiben, kassieren und mit dem Gutschein bezahlen
    func testShopFromSlipToVoucher() async throws {
        let app = try openCounter()
        press("Kasse", in: app)
        XCTAssertTrue(app.headerButtons["Mehr"].waitForExistence(timeout: 20))
        if app.buttons["Kasse öffnen"].waitForExistence(timeout: 5) { app.buttons["Kasse öffnen"].firstMatch.tap() }

        // Artikelauskunft: Preis und Lagerplatz, der Bon bleibt leer
        press("Artikelauskunft", in: app)
        XCTAssertTrue(app.header("Artikelauskunft").waitForExistence(timeout: 20))
        write("412003\n", into: "Artikel, Barcode oder Seriennummer", in: app)
        XCTAssertTrue(app.descendants(matching: .any)["article.price"].firstMatch.waitForExistence(timeout: 20))
        XCTAssertTrue(text("Bestand je Lagerplatz", in: app).waitForExistence(timeout: 10))
        shoot("79a-laden-auskunft")
        for _ in 0..<2 { app.buttons["back"].firstMatch.tap(); pause(1) }

        // Gutschein verkaufen, mit Rückgeld in Scheinen
        press("Gutscheine", in: app)
        openSheet(tapping: app.buttons["voucher.sell"].firstMatch, in: app)
        app.buttons["voucher.50"].firstMatch.tap()
        confirm("Übernehmen", in: app)
        pay(app)
        XCTAssertTrue(app.buttons["give.100.00"].waitForExistence(timeout: 20))
        app.buttons["give.100.00"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["change.pieces"].firstMatch.waitForExistence(timeout: 10))
        shoot("79b-laden-rueckgeld")
        app.buttons["pay.confirm"].tap()
        XCTAssertTrue(app.buttons["print.voucher"].waitForExistence(timeout: 30))
        shoot("79c-laden-gutschein")
        reach(app.buttons["done.next"], in: app)
        app.buttons["done.next"].tap()

        // Kaufzettel schreiben und gleich kassieren
        press("Kaufzettel", in: app)
        openSheet(tapping: app.buttons["floatingAction"].firstMatch, in: app)
        write("412003\n", into: "Artikel, Barcode oder Seriennummer", in: app)
        XCTAssertTrue(app.descendants(matching: .any)["basket.sum"].firstMatch.waitForExistence(timeout: 20))
        shoot("79d-laden-kaufzettel")
        confirm("Sichern", in: app)
        XCTAssertTrue(app.buttons["Kaufzettel drucken"].waitForExistence(timeout: 30))
        confirm("Fertig", in: app)
        let take = app.buttons["slip.pay"].firstMatch
        XCTAssertTrue(take.waitForExistence(timeout: 20))
        take.tap()
        XCTAssertTrue(app.buttons["line.412003"].waitForExistence(timeout: 20))

        // Der Gutschein deckt alles; es bleibt nichts zu zahlen
        let code = try await Office(environment["NEXORA_SERVER"]!).lastVoucherCode()
        pay(app)
        openSheet(tapping: app.buttons["pay.voucher"].firstMatch, in: app)
        write(code, into: "Code", in: app)
        confirm("Einlösen", in: app)
        XCTAssertTrue(text("Es ist nichts mehr zu zahlen", in: app).waitForExistence(timeout: 20))
        shoot("79e-laden-eingeloest")
        app.buttons["pay.confirm"].tap()
        XCTAssertTrue(app.buttons["print.gift"].waitForExistence(timeout: 30))
        shoot("79f-laden-bon")
        reach(app.buttons["done.next"], in: app)
        app.buttons["done.next"].tap()
        XCTAssertTrue(text("Noch nichts auf dem Bon", in: app).waitForExistence(timeout: 20))

        // Der Kunde kommt ohne Bon wieder: über den Artikel zum Beleg
        press("Belege", in: app)
        let purchases = app.buttons["receipts.purchases"].firstMatch
        reach(purchases, in: app)
        purchases.tap()
        XCTAssertTrue(app.header("Kaufnachweis suchen").waitForExistence(timeout: 20))
        write("Patchkabel\n", into: "Seriennummer, Artikel, Kunde, Datum oder Betrag", in: app)
        let bought = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Patchkabel' AND label CONTAINS 'DEMO-'")).firstMatch
        XCTAssertTrue(bought.waitForExistence(timeout: 20))
        shoot("79g-laden-kaufnachweis")
        bought.tap()
        // Während die Tastatur wegfährt, geht ein Tipper manchmal verloren
        if !app.header("Kaufnachweis suchen").waitForNonExistence(timeout: 10), bought.exists, bought.isHittable { print("Kaufnachweis: zweiter Tipper nötig"); bought.tap() }
        XCTAssertTrue(app.header("Kaufnachweis suchen").waitForNonExistence(timeout: 20))
        shoot("79h-laden-beleg")
    }
    private func pay(_ app: XCUIApplication) {
        let cash = app.buttons["Bar"].firstMatch
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: cash)], timeout: 20), .completed, "Bezahlen gesperrt")
        cash.tap()
        XCTAssertTrue(app.header("Bezahlen").waitForExistence(timeout: 45))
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
