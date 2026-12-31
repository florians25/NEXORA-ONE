import XCTest

/// Rundgang ohne Änderungen, gedacht für das iPad und die dunkle Darstellung
@MainActor final class TourUITests: AppTestCase {
    func testMainScreens() throws {
        let app = try launch()
        signIn(app)
        XCTAssertTrue(text("Bondrucker in der Filiale", in: app).waitForExistence(timeout: 30))
        shoot("60-mein-tag")
        text("Bondrucker in der Filiale", in: app).tap()
        XCTAssertTrue(app.buttons["section.Daten"].waitForExistence(timeout: 20))
        shoot("61-auftrag")
        for (index, section) in ["Arbeit", "Material", "Fotos", "Abschluss"].enumerated() {
            open(section: section, in: app)
            shoot("61\(["a", "b", "c", "d"][index])-auftrag-\(section.lowercased())")
        }
        open(tab: "Tickets", in: app)
        XCTAssertTrue(app.header("Tickets").waitForExistence(timeout: 45))
        shoot("62-tickets")
        open(tab: "Scannen", in: app)
        XCTAssertTrue(app.header("Scannen").waitForExistence(timeout: 45))
        shoot("63-scannen")
        press("Reparaturen", in: app)
        let terminal = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Kassenterminal K3'")).firstMatch
        XCTAssertTrue(terminal.waitForExistence(timeout: 20))
        shoot("64-werkstatt")
        terminal.tap()
        XCTAssertTrue(text("Terminal startet nur", in: app).waitForExistence(timeout: 20))
        shoot("65-reparatur")
        for (index, section) in ["Befund", "Teile", "Belege", "Verlauf"].enumerated() {
            open(section: section, in: app)
            shoot("65\(["a", "b", "c", "d"][index])-reparatur-\(section.lowercased())")
        }
        XCUIDevice.shared.press(.home)
        pause(2)
        shoot("66-startbildschirm")
    }
}
