import XCTest

/// Kommissionierung: vom vollständigen Auftrag bis zur Unterschrift und eine Teillieferung ohne Netz
@MainActor final class PickingUITests: AppTestCase {
    func testPickAndHandOver() throws {
        let app = try launch()
        signIn(app)
        open(tab: "Scannen", in: app)
        press("Kommissionierung", in: app)
        let order = app.buttons.matching(NSPredicate(format: "label CONTAINS 'SSD-Aufrüstung'")).firstMatch
        reach(order, in: app)
        shoot("a0-kommissionierung")
        order.tap()
        press("Ware scannen", in: app)
        scan("HL", in: app)
        XCTAssertTrue(text("Fach gewählt", in: app).waitForExistence(timeout: 20))
        scan("DF-S1T", in: app)
        XCTAssertTrue(text("1 / 2", in: app).waitForExistence(timeout: 20))
        scan("NV-AX300", in: app)
        XCTAssertTrue(text("Gehört nicht zu dieser Lieferung", in: app).waitForExistence(timeout: 20))
        shoot("a1-scannen")
        app.navigationBars.buttons["Fertig"].tap()

        // Den Rest von Hand
        let line = app.buttons.matching(NSPredicate(format: "label CONTAINS 'SSD 1 TB'")).firstMatch
        reach(line, in: app)
        line.tap()
        let field = app.textFields["Menge"].firstMatch
        reach(field, in: app)
        focus(field)
        field.typeText(XCUIKeyboardKey.delete.rawValue + "2")
        shoot("a2-menge")
        confirm("Sichern", in: app)
        press("Zusammengestellt melden", in: app)
        app.sheets.buttons["Zusammengestellt melden"].firstMatch.tap()
        XCTAssertTrue(app.buttons["An Kunden übergeben"].waitForExistence(timeout: 30))
        shoot("a3-steht-bereit")
        press("An Kunden übergeben", in: app)
        write("Hanna Voss\n", into: "Name", in: app)
        sign(in: app)
        shoot("a4-uebergabe")
        confirm("Übergeben", in: app)
        XCTAssertTrue(text("Geliefert", in: app).waitForExistence(timeout: 30))
        reach(text("Hanna Voss", in: app), in: app)
        shoot("a5-geliefert")
        press("Lieferschein", in: app)
        pause(3)
        shoot("a6-lieferschein")
    }

    func testPickWithoutConnection() async throws {
        guard let server = environment["NEXORA_SERVER"] else { throw XCTSkip("NEXORA_SERVER fehlt") }
        let office = try await Office(server), id = try await office.delivery(ofOrder: "Notebooks für die Verwaltung")
        var app = try launch()
        signIn(app)
        openDelivery(in: app)
        XCTAssertTrue(text("Notebook ProLine 14", in: app).waitForExistence(timeout: 20))
        pause(2) // Lieferung sichern lassen
        app.terminate()

        app = try launch(["-unplugged", "YES"])
        XCTAssertTrue(app.navigationBars["Mein Tag"].waitForExistence(timeout: 20))
        openDelivery(in: app)
        press("Ware scannen", in: app)
        scan("NVPL-40023", in: app)
        XCTAssertTrue(text("Übernommen", in: app).waitForExistence(timeout: 20))
        app.navigationBars.buttons["Fertig"].tap()
        press("Zusammengestellt melden", in: app)
        app.sheets.buttons["Zusammengestellt melden"].firstMatch.tap()
        XCTAssertTrue(text("1 Vorgang noch nicht übertragen", in: app).waitForExistence(timeout: 20))
        shoot("a7-ohne-netz")
        app.terminate()

        app = try launch()
        XCTAssertTrue(app.navigationBars["Mein Tag"].waitForExistence(timeout: 20))
        for _ in 0..<20 where try await office.deliveryStatus(id) != "picked" { pause(2) }
        let status = try await office.deliveryStatus(id)
        XCTAssertEqual(status, "picked")
    }

    private func openDelivery(in app: XCUIApplication) {
        open(tab: "Scannen", in: app)
        press("Kommissionierung", in: app)
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Bäckerei' AND label CONTAINS 'LS-'")).firstMatch
        reach(row, in: app)
        row.tap()
    }
}
