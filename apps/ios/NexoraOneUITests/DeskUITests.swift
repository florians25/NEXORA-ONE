import XCTest

/// Arbeitszeit, Voranschlag, RMA, Altteil, Leihgerät, Fotos und Geräte am Auftrag
@MainActor final class DeskUITests: AppTestCase {
    func testWorkingTime() throws {
        let app = try launch()
        signIn(app)
        // Beispieldaten oder ein früherer Lauf können eine offene Schicht hinterlassen haben
        if app.buttons["Gehen"].waitForExistence(timeout: 20) { app.buttons["Gehen"].tap() }
        XCTAssertTrue(app.buttons["Kommen"].waitForExistence(timeout: 60))
        app.buttons["Kommen"].tap()
        XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 20))
        shoot("70-eingestempelt")
        app.buttons["Pause"].tap()
        XCTAssertTrue(app.buttons["Weiter"].waitForExistence(timeout: 20))
        XCTAssertTrue(text("Pause seit", in: app).exists)
        app.buttons["Gehen"].tap()
        XCTAssertTrue(app.buttons["Kommen"].waitForExistence(timeout: 60))
    }

    func testEstimateReturnAndLoan() throws {
        let app = try launch()
        signIn(app)
        open(tab: "Scannen", in: app)
        scan("KT3-88120", in: app)
        XCTAssertTrue(app.staticTexts["Kassenterminal K3"].firstMatch.waitForExistence(timeout: 20))
        open(section: "Belege", in: app)
        press("Kostenvoranschlag", in: app)
        openSheet("Voranschlag schreiben", in: app)
        XCTAssertTrue(app.staticTexts["Summe netto"].waitForExistence(timeout: 20) || app.buttons["Zeile hinzufügen"].exists)
        shoot("71-voranschlag-schreiben")
        app.headerButtons["Abbrechen"].tap()
        app.buttons["back"].firstMatch.tap()
        press("RMA-Vorgänge", in: app)
        XCTAssertTrue(app.header("RMA-Vorgänge").waitForExistence(timeout: 45))
        openSheet("RMA-Vorgang anlegen", in: app)
        // Die Zeile liest sich samt Auswahl vor: „Lieferant oder Hersteller, Auswählen“
        let supplier = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Lieferant oder Hersteller'")).firstMatch
        reach(supplier, in: app)
        supplier.tap()
        let first = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Alpen Distribution'")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 20))
        pause(1)
        first.tap()
        write("Anzeige bleibt dunkel", into: "Fehler", in: app)
        shoot("72-rma-anlegen")
        confirm("Sichern", in: app)
        XCTAssertTrue(text("Angefragt", in: app).waitForExistence(timeout: 20))
        shoot("73-rma")
        app.buttons["back"].firstMatch.tap()
        press("Altteile", in: app)
        XCTAssertTrue(app.header("Altteile").waitForExistence(timeout: 45))
        openSheet("Altteil erfassen", in: app)
        write("Altes Anzeigemodul", into: "Bezeichnung des Altteils", in: app)
        choose("Zurück an den Lieferanten", for: "Verbleib", in: app)
        replace("15,50", into: "Pfand", in: app)
        shoot("73a-altteil-erfassen")
        confirm("Sichern", in: app)
        XCTAssertTrue(text("Altes Anzeigemodul", in: app).waitForExistence(timeout: 20))
        XCTAssertTrue(text("Verbleib offen", in: app).exists)
        openSheet("Verbleib abschließen", in: app)
        confirm("Sichern", in: app)
        XCTAssertTrue(text("Erledigt am", in: app).waitForExistence(timeout: 20))
        shoot("73b-altteile")
        app.buttons["back"].firstMatch.tap()
        press("Leihgeräte", in: app)
        openSheet("Leihgerät ausgeben", in: app)
        shoot("74-leihgeraet")
        app.headerButtons["Abbrechen"].tap()
    }

    func testNewDeviceOnOrder() throws {
        let app = try launch()
        signIn(app)
        XCTAssertTrue(text("Bondrucker in der Filiale", in: app).waitForExistence(timeout: 30))
        text("Bondrucker in der Filiale", in: app).tap()
        openSheet("Gerät hinzufügen", in: app)
        app.buttons["Neues"].tap()
        write("Drucker Lager", into: "Bezeichnung", in: app)
        shoot("75-geraet-am-auftrag")
        confirm("Sichern", in: app)
        // Die neue Zeile steht direkt über der Schaltfläche; ihr Name allein ist nicht antippbar
        reach(app.buttons["Gerät hinzufügen"].firstMatch, in: app)
        XCTAssertTrue(text("Drucker Lager", in: app).waitForExistence(timeout: 20))
        open(section: "Fotos", in: app)
        press("Fotos ansehen", in: app)
        XCTAssertTrue(app.header("Fotos").waitForExistence(timeout: 45))
        pause(2)
        shoot("76-fotos")
    }

    /// Kasse auf dem iPhone: Artikel und Bon sind zwei Bereiche, Summe und Bezahlen bleiben unten
    func testRegisterOnPhone() throws {
        try signOut()
        let app = try launch()
        signIn(app, as: "inhaber")
        open(tab: "Scannen", in: app)
        press("Laden", in: app)
        press("Kasse", in: app)
        if app.buttons["Kasse öffnen"].waitForExistence(timeout: 15) { app.buttons["Kasse öffnen"].firstMatch.tap() }
        write("412003\n", into: "Artikel, Barcode oder Seriennummer", in: app)
        XCTAssertTrue(text("Summe, 1 Stück", in: app).waitForExistence(timeout: 20))
        shoot("75-kasse-iphone")
        open(section: "Bon", in: app)
        XCTAssertTrue(text("Patchkabel", in: app).waitForExistence(timeout: 20))
        shoot("76-kasse-iphone-bon")
        let cash = app.buttons["Bar"].firstMatch
        XCTAssertTrue(cash.waitForExistence(timeout: 10))
        cash.tap()
        XCTAssertTrue(app.header("Bezahlen").waitForExistence(timeout: 45))
        reach(app.buttons["note.20"], in: app)
        app.buttons["note.20"].tap()
        shoot("77-kasse-iphone-bezahlen")
        reach(app.buttons["pay.confirm"], in: app)
        app.buttons["pay.confirm"].tap()
        XCTAssertTrue(text("Übungsbon", in: app).waitForExistence(timeout: 30))
        shoot("78-kasse-iphone-rueckgeld")
        press("done.next", in: app)
        XCTAssertTrue(app.buttons["section.Artikel"].waitForExistence(timeout: 20))
        press("Schließen", in: app)
        try signOut()
    }
}
