import XCTest

final class SignInUITests: XCTestCase {
    @MainActor func testUnencryptedServerIsRefused() throws {
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE", "-server", "http://nexora.example"]
        app.launch()
        let button = app.buttons["signIn"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        button.tap()
        XCTAssertTrue(app.staticTexts["Bitte geben Sie eine vollständige https-Adresse ein."].waitForExistence(timeout: 5))
    }

    @MainActor func testSignInScreenIsAccessible() throws {
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.textFields["server"].waitForExistence(timeout: 10))
        try app.performAccessibilityAudit(for: [.dynamicType, .sufficientElementDescription, .hitRegion])
    }
}
