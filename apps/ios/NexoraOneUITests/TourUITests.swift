import XCTest

/// Rundgang ohne Änderungen, gedacht für das iPad und die dunkle Darstellung
@MainActor final class TourUITests: AppTestCase {
    func testMainScreens() throws {
        let app = try launch()
        signIn(app)
        XCTAssertTrue(text("Bondrucker in der Filiale", in: app).waitForExistence(timeout: 30))
        shoot("60-mein-tag")
        text("Bondrucker in der Filiale", in: app).tap()
        XCTAssertTrue(app.buttons["Timer starten"].waitForExistence(timeout: 20))
        shoot("61-auftrag")
        open(tab: "Tickets", in: app)
        XCTAssertTrue(app.navigationBars["Tickets"].waitForExistence(timeout: 10))
        shoot("62-tickets")
        open(tab: "Scannen", in: app)
        XCTAssertTrue(app.navigationBars["Scannen"].waitForExistence(timeout: 10))
        shoot("63-scannen")
        press("Reparaturen", in: app)
        let terminal = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Kassenterminal K3'")).firstMatch
        XCTAssertTrue(terminal.waitForExistence(timeout: 20))
        shoot("64-werkstatt")
        terminal.tap()
        XCTAssertTrue(text("Terminal startet nur", in: app).waitForExistence(timeout: 20))
        shoot("65-reparatur")
        XCUIDevice.shared.press(.home)
        pause(2)
        shoot("66-startbildschirm")
        // Neue Apps liegen auf der letzten Seite
        XCUIApplication(bundleIdentifier: "com.apple.springboard").swipeLeft()
        pause(2)
        shoot("67-symbol")
    }
}
