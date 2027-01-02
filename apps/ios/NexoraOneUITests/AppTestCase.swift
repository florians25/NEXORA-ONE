import XCTest

/// Gemeinsames Handwerkszeug für Abläufe gegen einen laufenden Server mit Beispieldaten.
/// Nur mit NEXORA_SERVER; die Tests verändern Daten. Mit NEXORA_SHOTS legen sie Bildschirmfotos in diesem Ordner ab.
@MainActor class AppTestCase: XCTestCase {
    let environment = ProcessInfo.processInfo.environment

    func launch(_ arguments: [String] = []) throws -> XCUIApplication {
        guard let server = environment["NEXORA_SERVER"] else { throw XCTSkip("NEXORA_SERVER fehlt") }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE", "-server", server] + arguments
        app.launchEnvironment["TZ"] = "Europe/Berlin"
        app.launch()
        return app
    }

    func signIn(_ app: XCUIApplication, as person: String = "technik", showing: Bool = false) {
        // Ein früherer Ablauf kann die Anmeldung hinterlassen haben
        if !app.buttons["signIn"].waitForExistence(timeout: 20), app.header("Heute").exists { return }
        if showing { shoot("01-anmeldung") }
        // Auf langsamen Rechnern öffnet sich das Anmeldefenster manchmal nicht oder die Seite bleibt stehen: dann ein zweiter Anlauf
        if !enterCredentials(app, person, showing: showing) {
            print("Anmeldung: zweiter Anlauf nötig")
            let cancel = app.buttons["Abbrechen"].firstMatch
            if cancel.exists && cancel.isHittable { cancel.tap(); pause(2) }
            if !app.buttons["signIn"].waitForExistence(timeout: 10) || !app.buttons["signIn"].isHittable { app.terminate(); app.launch() }
            XCTAssertTrue(app.buttons["signIn"].waitForExistence(timeout: 20))
            XCTAssertTrue(enterCredentials(app, person, showing: showing), "Anmeldung kam auch im zweiten Anlauf nicht zustande")
        }
        XCTAssertTrue(app.header("Heute").waitForExistence(timeout: 120))
    }
    /// Füllt die Anmeldeseite des Servers aus; false, wenn sie nicht erscheint oder nicht weiterführt.
    private func enterCredentials(_ app: XCUIApplication, _ person: String, showing: Bool) -> Bool {
        app.buttons["signIn"].tap()
        let web = app.webViews.firstMatch, mail = web.textFields.firstMatch, allow = web.buttons["Zugriff erlauben"]
        guard web.waitForExistence(timeout: 60) else { return false }
        pause(8) // Solange die Seite noch aufbaut, beantwortet sie auf langsamen Rechnern keine Abfragen
        for _ in 0..<30 where !mail.exists && !allow.exists { pause(2) }
        if !allow.exists {
            guard mail.exists else { return false }
            if showing { shoot("02-anmeldung-server") }
            focus(mail)
            mail.typeText("\(person)@nordlicht.example")
            let password = web.secureTextFields.firstMatch, next = app.toolbars.buttons["Weiter"].firstMatch
            if next.waitForExistence(timeout: 3) { next.tap() } // auf dem iPhone kann die Tastatur das Passwortfeld verdecken
            if !hasFocus(password) { focus(password) }
            password.typeText("Demo-Zugang-2026!\n")
        }
        // Ab iOS 26 fragt das System manchmal vorher, ob es das Passwort sichern soll
        let later = app.alerts.buttons["Später"].firstMatch
        for _ in 0..<20 {
            if later.waitForExistence(timeout: 2) { later.tap(); pause(1); break }
            if allow.exists { break }
        }
        guard allow.waitForExistence(timeout: 60) else { return false }
        if later.exists { later.tap(); pause(1) }
        if showing { shoot("03-app-verbinden") }
        allow.tap()
        return true
    }

    func signOut() throws {
        guard environment["NEXORA_SERVER"] != nil else { return }
        let app = try launch()
        if app.buttons["signIn"].waitForExistence(timeout: 10) { return }
        open(tab: "Profil", in: app)
        press("Abmelden", thenConfirm: "Abmelden", in: app)
        XCTAssertTrue(app.buttons["signIn"].waitForExistence(timeout: 20))
    }

    /// Bereich der App, auf dem iPhone unten, auf dem iPad links
    func open(tab name: String, in app: XCUIApplication) {
        let button = app.buttons["tab.\(name)"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10), name)
        button.tap()
        // Direkt nach der Anmeldung verschluckt iOS den Tipper gelegentlich
        for _ in 0..<3 where name != "Scannen" && !button.isSelected { pause(1); if !button.isSelected, button.isHittable { button.tap() } }
    }
    /// Tickets haben nur auf dem iPad einen eigenen Bereich; auf dem iPhone führt „Heute“ zu ihnen.
    func openTickets(in app: XCUIApplication) {
        if app.buttons["tab.Tickets"].exists { return open(tab: "Tickets", in: app) }
        open(tab: "Heute", in: app)
        let all = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Alle Tickets'")).firstMatch
        // Lag über der Startseite noch eine andere, führt der zweite Tipper zu ihr zurück
        if !app.header("Heute").waitForExistence(timeout: 3) { open(tab: "Heute", in: app) }
        reach(all, in: app)
        all.tap()
        if !app.header("Tickets").waitForExistence(timeout: 10) { print("Alle Tickets: zweiter Tipper nötig"); reach(all, in: app); all.tap() }
        XCTAssertTrue(app.header("Tickets").waitForExistence(timeout: 20))
    }
    /// Bereich eines Belegs
    func open(section name: String, in app: XCUIApplication) {
        let tab = app.buttons["section.\(name)"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20), name)
        for _ in 0..<3 where !tab.isSelected { tab.tap(); pause(0.6) }
        XCTAssertTrue(tab.isSelected, "Bereich blieb geschlossen: \(name)")
    }
    func text(_ part: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
    }
    func press(_ label: String, in app: XCUIApplication) {
        let button = app.buttons[label].firstMatch
        reach(button, in: app)
        button.tap()
    }
    /// Öffnet ein Blatt. Direkt nach dem Schließen des vorigen verschluckt iOS gelegentlich den Tipper; dann zählt der zweite.
    func openSheet(_ label: String, in app: XCUIApplication) {
        openSheet(tapping: app.buttons[label].firstMatch, in: app)
    }
    /// Langsame Simulatoren verschlucken den Tipper manchmal: Erst „Abbrechen“ zeigt, dass das Blatt offen ist.
    func openSheet(tapping element: XCUIElement, in app: XCUIApplication) {
        reach(element, in: app)
        element.tap()
        let cancel = app.headerButtons["Abbrechen"].firstMatch
        for _ in 0..<2 {
            if cancel.waitForExistence(timeout: 8) { return }
            guard element.exists && element.isHittable else { return }
            print("Blatt: weiterer Tipper nötig")
            element.tap()
        }
        _ = cancel.waitForExistence(timeout: 8)
    }
    func confirm(_ label: String, in app: XCUIApplication) {
        let button = app.headerButtons[label].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10), label)
        XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: button)], timeout: 45), .completed, "Gesperrt: \(label)")
        button.tap()
        // Nimmt das Blatt den Tipper an, sperrt es den Knopf. Ist er danach noch frei, hat ihn der Simulator verschluckt.
        if !button.waitForNonExistence(timeout: 15), button.exists, button.isEnabled, button.isHittable {
            print("Blatt: weiterer Tipper auf „\(label)“ nötig")
            button.tap()
        }
        let isClosed = button.waitForNonExistence(timeout: 30)
        if !isClosed { shoot("98-blatt-offen-" + name.filter { $0.isLetter || $0.isNumber }) }
        XCTAssertTrue(isClosed, "Blatt blieb offen: \(label)")
        pause(1) // Solange das Blatt noch wegfährt, verschluckt iOS das Öffnen des nächsten
    }
    /// Schließt ein Scan-Blatt. Verschluckte Tipper werden wiederholt.
    func finishScan(in app: XCUIApplication) {
        let button = app.headerButtons["Fertig"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        for _ in 0..<4 {
            if button.exists && button.isHittable { button.tap() }
            if button.waitForNonExistence(timeout: 6) { break }
        }
        XCTAssertFalse(button.exists, "Scan-Blatt blieb offen")
        pause(1)
    }
    /// Beantwortet eine Rückfrage, die nach einem Knopf erscheint
    func press(_ label: String, thenConfirm answer: String, in app: XCUIApplication) {
        press(label, in: app)
        let button = app.descendants(matching: .any)["ask"].buttons[answer].firstMatch
        if !button.waitForExistence(timeout: 5) { print("\(label): zweiter Tipper nötig"); press(label, in: app) }
        XCTAssertTrue(button.waitForExistence(timeout: 10), "Rückfrage fehlt: \(answer)")
        button.tap()
    }
    /// Wählt aus einem Menü. Blättern wie in `press` würde es wieder schließen.
    func pick(_ entry: String, from menu: String, in app: XCUIApplication) {
        let item = app.buttons[entry].firstMatch
        for attempt in 0..<3 where !item.exists {
            // Der zweite Anlauf tippt auf die Beschriftung statt in die Mitte der Zeile
            if attempt == 1 {
                let label = app.staticTexts[menu].firstMatch
                reach(label, in: app)
                label.tap()
            } else { press(menu, in: app) }
            _ = item.waitForExistence(timeout: 30)
        }
        XCTAssertTrue(item.exists, "Im Menü fehlt: \(entry)")
        pause(1.5) // Das Menü klappt noch auf
        item.tap()
    }
    func choose(_ value: String, for label: String, in app: XCUIApplication) {
        let picker = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
        reach(picker, in: app)
        picker.tap()
        let option = app.buttons[value].firstMatch
        XCTAssertTrue(option.waitForExistence(timeout: 10), value)
        option.tap()
    }
    func pickPhoto(in app: XCUIApplication, showing preview: String = "Ausgewähltes Foto") {
        app.buttons["Aus Fotos wählen"].firstMatch.tap()
        let photo = app.images.matching(NSPredicate(format: "identifier BEGINSWITH 'PXGGridLayout'")).firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 120))
        pause(2) // Die Auswahl fährt noch ein
        photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        // Auch die Auswahl des Systems verschluckt auf langsamen Simulatoren den ersten Tipper; dann steht sie noch offen
        if !app.images[preview].firstMatch.waitForExistence(timeout: 20), photo.exists {
            print("Fotoauswahl: zweiter Tipper nötig")
            photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
        XCTAssertTrue(app.images[preview].firstMatch.waitForExistence(timeout: 30))
    }
    /// Öffnet den Scanner über die Leiste. Direkt nach einem Seitenwechsel geht der erste Tipper manchmal verloren.
    func openScanner(in app: XCUIApplication) {
        let button = app.buttons["tab.Scannen"].firstMatch, mode = app.buttons["Entnehmen"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        for _ in 0..<3 where !mode.exists {
            if button.isHittable { button.tap() }
            _ = mode.waitForExistence(timeout: 10)
        }
        XCTAssertTrue(mode.exists, "Scanner blieb zu")
    }
    /// Öffnet ein Scan-Blatt. Erst „Fertig“ zeigt, dass es offen ist; verschluckte Tipper werden wiederholt.
    func openScan(_ label: String, in app: XCUIApplication) {
        let done = app.headerButtons["Fertig"].firstMatch
        for _ in 0..<3 where !done.exists {
            press(label, in: app)
            _ = done.waitForExistence(timeout: 10)
        }
        XCTAssertTrue(done.exists, "Scan-Blatt blieb zu: \(label)")
    }
    /// Die Kamera gibt es im Simulator nicht: Der Code wird wie von einem Handscanner eingetippt.
    func scan(_ code: String, in app: XCUIApplication) { write(code + "\n", into: "Nummer eingeben", in: app) }

    func sign(in app: XCUIApplication, clearing clear: String = "Unterschrift löschen") {
        let pad = app.descendants(matching: .any)["signature"].firstMatch
        if app.keyboards.firstMatch.exists { app.swipeUp(velocity: .slow) }
        reach(pad, in: app)
        let path = [(0.15, 0.6), (0.3, 0.25), (0.4, 0.7), (0.55, 0.3), (0.65, 0.65), (0.85, 0.4)].map { pad.coordinate(withNormalizedOffset: CGVector(dx: $0.0, dy: $0.1)) }
        for (from, to) in zip(path, path.dropFirst()) { from.press(forDuration: 0.05, thenDragTo: to) }
        XCTAssertTrue(app.buttons[clear].waitForExistence(timeout: 5) && app.buttons[clear].isEnabled, "Es wurde nichts gezeichnet")
    }

    /// Schließt den Auftrag auf dem Blatt „Leistung bestätigen“ ab und wartet, bis es zu ist
    func finish(in app: XCUIApplication) {
        // Beim Schreiben weicht die Leiste der Tastatur; Blättern schließt sie
        if app.keyboards.firstMatch.exists { app.swipeUp(velocity: .slow) }
        let button = app.otherElements["dock"].buttons["Abschließen"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10) && button.isEnabled, "Abschließen ist gesperrt")
        button.tap()
        XCTAssertTrue(app.header("Leistung bestätigen").waitForNonExistence(timeout: 60), "Abschluss blieb offen")
        pause(1)
    }

    /// Bei einem Fehlschlag zeigen Bild und Elementbaum, woran es lag.
    override func tearDown() async throws {
        guard let folder = environment["NEXORA_SHOTS"], (testRun?.failureCount ?? 0) > 0 else { return }
        let title = "99-fehler-" + name.filter { $0.isLetter || $0.isNumber }
        shoot(title)
        try? XCUIApplication().debugDescription.write(toFile: folder + "/\(title).txt", atomically: true, encoding: .utf8)
    }

    func hasFocus(_ field: XCUIElement) -> Bool {
        XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "hasKeyboardFocus == true"), object: field)], timeout: 5) == .completed
    }
    func focus(_ field: XCUIElement) {
        field.tap()
        if !hasFocus(field) { field.tap() }
        // Auf langsamen Simulatoren meldet XCTest den Fokus verspätet; Tastatur und Einfügemarke stehen dann schon
        XCTAssertTrue(hasFocus(field) || XCUIApplication().keyboards.firstMatch.waitForExistence(timeout: 30), "Kein Tastaturfokus: \(field)")
    }

    /// Blättert, bis das Element antippbar ist: erst nach unten, dann nach oben.
    func reach(_ element: XCUIElement, in app: XCUIApplication) {
        _ = element.waitForExistence(timeout: 5)
        for step in 0..<16 where !(element.exists && element.isHittable && !isBehindTabs(element, in: app) && !isBehindFloatingAction(element, in: app) && !isBehindHeader(element, in: app) && !isBehindKeyboard(element, in: app)) {
            let isAbove = element.exists && element.isHittable && isBehindHeader(element, in: app)
            step < 8 && !isAbove ? app.swipeUp(velocity: .slow) : app.swipeDown(velocity: .slow)
            pause(0.6) // Ein Tipper in die auslaufende Bewegung hält sie nur an
        }
        // Die Reiterleiste klappt beim Blättern ein und wieder aus: erst danach steht fest, was unter ihr liegt
        pause(0.4)
        if element.exists, isBehindTabs(element, in: app) { app.swipeUp(velocity: .slow); pause(0.6) }
        let isFree = element.exists && element.isHittable && !isBehindTabs(element, in: app) && !isBehindFloatingAction(element, in: app)
        // Asynchrone Tests laufen nach einem Fehlschlag weiter; das Bild vom Ende zeigt dann schon etwas anderes
        if !isFree { shoot("98-nicht-erreichbar-" + name.filter { $0.isLetter || $0.isNumber }) }
        XCTAssertTrue(isFree, "Nicht erreichbar: \(element), vorhanden \(element.exists), antippbar \(element.exists && element.isHittable), unter einer Leiste \(element.exists && isBehindTabs(element, in: app))")
    }
    /// Gleiches gilt für den schwebenden Scan-Knopf: Der Tipper würde das Scan-Blatt öffnen statt die Zeile darunter.
    private func isBehindFloatingAction(_ element: XCUIElement, in app: XCUIApplication) -> Bool {
        let action = app.buttons["floatingAction"].firstMatch
        return action.exists && action.isHittable && element.identifier != "floatingAction" && action.frame.insetBy(dx: 0, dy: -8).contains(CGPoint(x: element.frame.midX, y: element.frame.midY))
    }

    /// Die Vorschlagsleiste über der Tastatur zählt nicht zu deren Rahmen. Blättern blendet beide aus.
    private func isBehindKeyboard(_ element: XCUIElement, in app: XCUIApplication) -> Bool {
        let keyboard = app.keyboards.firstMatch
        return keyboard.exists && keyboard.frame.height > 0 && element.frame.midY > keyboard.frame.minY - 60 && element.frame.midY < keyboard.frame.maxY
    }

    /// Blättert ein Element gerade hinter die Leiste der Bereiche, trifft der Tipper sie statt das Element.
    private func isBehindTabs(_ element: XCUIElement, in app: XCUIApplication) -> Bool {
        // Die Leiste mit der Zeit schwebt ebenso über dem Inhalt
        !element.identifier.hasPrefix("tab.") && ["tabs", "dock"].contains { covers(app.otherElements[$0].firstMatch, element) }
    }
    /// Auch der Kopf schwebt über dem Inhalt und verschluckt dort den Tipper.
    private func isBehindHeader(_ element: XCUIElement, in app: XCUIApplication) -> Bool {
        app.otherElements.matching(NSPredicate(format: "identifier BEGINSWITH 'header.'")).allElementsBoundByIndex.contains { covers($0, element) }
    }
    /// Liegt die Mitte des Elements unter der Leiste, ohne selbst zu ihr zu gehören?
    private func covers(_ bar: XCUIElement, _ element: XCUIElement) -> Bool {
        // Unter einem bildschirmfüllenden Blatt stehen die Leisten noch im Baum, verdecken aber nichts
        guard bar.exists, bar.buttons.firstMatch.exists, bar.buttons.firstMatch.isHittable, bar.frame.insetBy(dx: 0, dy: -4).contains(CGPoint(x: element.frame.midX, y: element.frame.midY)) else { return false }
        return !bar.descendants(matching: element.elementType).matching(NSPredicate(format: "label == %@", element.label)).firstMatch.exists
    }

    func write(_ text: String, into label: String, in app: XCUIApplication) {
        // Die Suche nach Elementart ist viel billiger als die über den ganzen Baum, die auf langsamen Simulatoren abläuft
        let named = NSPredicate(format: "label == %@ OR placeholderValue == %@ OR label BEGINSWITH %@", label, label, label + " (")
        let typed = [app.textFields, app.textViews].map { $0.matching(named).firstMatch }.first { $0.exists }
        let field = typed ?? app.descendants(matching: .any).matching(NSPredicate(format: "(elementType == %d OR elementType == %d) AND (label == %@ OR placeholderValue == %@ OR label BEGINSWITH %@)", XCUIElement.ElementType.textField.rawValue, XCUIElement.ElementType.textView.rawValue, label, label, label + " (")).firstMatch
        // Steht die Einfügemarke schon dort, wäre Blättern schädlich: Es schließt Tastatur oder Blatt
        if !(field.waitForExistence(timeout: 2) && NSPredicate(format: "hasKeyboardFocus == true").evaluate(with: field)) {
            reach(field, in: app) // Felder unterhalb des Bildschirms entstehen erst beim Blättern
            focus(field)
        }
        field.typeText(text)
    }

    /// Ersetzt den Inhalt eines rechtsbündigen Zahlenfelds. Der Tipper ans Ende setzt die Einfügemarke hinter die letzte Ziffer.
    func replace(_ text: String, into label: String, in app: XCUIApplication) {
        let field = app.textFields.matching(NSPredicate(format: "label == %@ OR label BEGINSWITH %@", label, label + " (")).firstMatch
        reach(field, in: app)
        focus(field)
        for _ in 0..<3 where field.value as? String != text {
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.5)).tap()
            pause(0.5)
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6) + text)
        }
        XCTAssertEqual(field.value as? String, text, label)
    }
    /// Schalter in einer Listenzeile: Nur der Schieber am Rand reagiert, und sein neuer Wert kommt verzögert.
    func turnOn(_ label: String, in app: XCUIApplication) {
        let element = app.switches[label].firstMatch, isOn = NSPredicate(format: "value == '1'")
        reach(element, in: app)
        for _ in 0..<3 where element.value as? String != "1" {
            element.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
            _ = XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: isOn, object: element)], timeout: 5)
        }
        XCTAssertEqual(element.value as? String, "1", label)
    }

    func pause(_ seconds: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }

    func shoot(_ name: String) {
        pause(0.8) // Übergänge auslaufen lassen
        let data = XCUIScreen.main.screenshot().pngRepresentation
        if let folder = environment["NEXORA_SHOTS"] { XCTAssertNoThrow(try data.write(to: URL(fileURLWithPath: folder).appendingPathComponent(name + ".png"))) }
    }
}

extension XCUIApplication {
    /// Kopfzeile einer Seite oder eines Blatts
    func header(_ title: String) -> XCUIElement { otherElements["header.\(title)"].firstMatch }
    var headerButtons: XCUIElementQuery { otherElements.matching(NSPredicate(format: "identifier BEGINSWITH 'header.'")).buttons }
}

/// Eine zweite Person an der Weboberfläche: dieselben Anfragen mit Anmeldung, CSRF-Token und If-Match
@MainActor final class Office {
    private struct Refused: Error { let status: Int; let body: String }
    private let server: String, session = URLSession(configuration: .ephemeral)
    private var token = ""

    init(_ server: String) async throws {
        self.server = server
        _ = try await call("POST", "/api/v1/auth/login", ["email": "inhaber@nordlicht.example", "password": "Demo-Zugang-2026!"])
        token = "fetch"
        token = try await call("GET", "/api/v1/me").response.value(forHTTPHeaderField: "x-csrf-token") ?? ""
    }
    func repair(_ code: String) async throws -> String {
        let hits = try await call("GET", "/api/v1/repairs/find?code=\(code)").json["value"] as? [[String: Any]]
        return try XCTUnwrap(hits?.first?["id"] as? String)
    }
    /// Legt ein Stück mit eigener Seriennummer ins Fahrzeug, damit andere Abläufe ihre Ware behalten
    func stock(_ serial: String, ofProduct number: String, at place: String) async throws {
        let product = try await found(number, "product"), location = try await found(place, "location")
        _ = try await call("POST", "/api/v1/stock/postings", ["operationId": UUID().uuidString.lowercased(), "kind": "opening", "productId": product, "toLocationId": location, "quantity": "1", "serials": [serial], "reason": "Testlauf"])
    }
    private func found(_ code: String, _ type: String) async throws -> String {
        let hits = try await call("GET", "/api/v1/stock/find?code=\(code)").json["value"] as? [[String: Any]]
        return try XCTUnwrap(hits?.first { $0["type"] as? String == type }?["id"] as? String)
    }
    /// Lieferung aus der zurückgelegten Ware eines Auftrags
    func delivery(ofOrder title: String) async throws -> String {
        let query = "$filter=Title eq '\(title)'".addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!
        let order = try await (call("GET", "/odata/v4/Fulfilments?\(query)").json["value"] as? [[String: Any]])?.first?["ID"] as? String
        let id = try XCTUnwrap(order), made = try await call("POST", "/api/v1/deliveries", ["salesDocumentId": id]).json["id"] as? String
        return try XCTUnwrap(made)
    }
    func deliveryStatus(_ id: String) async throws -> String? { try await call("GET", "/api/v1/deliveries/\(id)").json["status"] as? String }
    /// Code des zuletzt verkauften Gutscheins; am Bildschirm steht er nie ganz, nur auf dem Ausdruck
    func lastVoucherCode() async throws -> String {
        let id = try await (call("GET", "/api/v1/cash/vouchers").json["value"] as? [[String: Any]])?.first?["id"] as? String
        let lines = try await call("GET", "/api/v1/cash/vouchers/\(try XCTUnwrap(id))/print").json["lines"] as? [[String: Any]]
        return try XCTUnwrap(lines?.compactMap { ($0["barcode"] as? [String: Any])?["text"] as? String }.first)
    }
    /// Aufträge mit Terminen ab dem nächsten halben Stundentakt für die Technik. Die Anschriften sind bekannte Plätze, damit der Kartendienst sie findet.
    func planDay(_ visits: [(title: String, type: String, street: String, postalCode: String, place: String)]) async throws {
        let people = try await call("GET", "/api/v1/users").json["value"] as? [[String: Any]]
        let technician = try XCTUnwrap(people?.first { ($0["email"] as? String)?.hasPrefix("technik@") == true }?["userId"] as? String)
        let iso = ISO8601DateFormatter()
        // Gegen Mitternacht rücken die Termine zusammen, damit alle noch in den Tag passen
        let now = Date(), end = Calendar.current.startOfDay(for: now).addingTimeInterval(86_400), step = min(7200, end.timeIntervalSince(now) / Double(visits.count + 1))
        for (index, visit) in visits.enumerated() {
            let partner = try await call("POST", "/odata/v4/BusinessPartners", ["Name": visit.place, "IsCustomer": true, "Phone": "+49 30 5550\(190 + index)", "Kind": "company"]).json["ID"] as? String
            let site = try await call("POST", "/odata/v4/Sites", ["PartnerID": try XCTUnwrap(partner), "Name": "2. Obergeschoss", "Street": visit.street, "PostalCode": visit.postalCode, "City": "Berlin", "Country": "DE"]).json["ID"] as? String
            let order = try await call("POST", "/odata/v4/ServiceOrders", ["PartnerID": try XCTUnwrap(partner), "SiteID": try XCTUnwrap(site), "Type": visit.type, "Title": visit.title, "PlannedMinutes": 90]).json["ID"] as? String
            let id = try XCTUnwrap(order)
            if index == 0 { for task in ["Ausleuchtung messen", "Access Point montieren", "In die Verwaltung einbinden", "Abnahme mit dem Kunden"] { _ = try await call("POST", "/odata/v4/ServiceOrderItems", ["OrderID": id, "Title": task, "Required": false]) } }
            let start = now.addingTimeInterval(step * (Double(index) + 0.25))
            _ = try await call("POST", "/api/v1/service-orders/\(id)/appointments", ["startsAt": iso.string(from: start), "endsAt": iso.string(from: start.addingTimeInterval(min(5400, step * 0.6))), "technicianIds": [technician], "overrideReason": "Testlauf"])
        }
    }
    func read(_ id: String) async throws -> [String: Any] { try await call("GET", "/api/v1/repairs/\(id)").json }
    func change(_ id: String, _ fields: [String: String]) async throws {
        let seen = try await call("GET", "/api/v1/repairs/\(id)").response
        let etag = try XCTUnwrap(seen.value(forHTTPHeaderField: "etag"))
        _ = try await call("PATCH", "/api/v1/repairs/\(id)", fields, ["if-match": etag])
    }
    /// Versand einschalten, aber nur aufzeichnen: Aus dem Test geht keine Nachricht hinaus.
    func recordMails() async throws {
        let path = "/api/v1/communication/settings", seen = try await call("GET", path).json
        var settings = seen.filter { !["version", "smtpPasswordSet", "imapPasswordSet", "suspended", "fetch"].contains($0.key) }
        settings["mode"] = "record"
        settings["fromAddress"] = "service@nordlicht.example"
        _ = try await call("PUT", path, settings, ["if-match": "W/\"\(seen["version"] ?? 0)\""])
    }
    private func call(_ method: String, _ path: String, _ body: [String: Any]? = nil, _ headers: [String: String] = [:]) async throws -> (json: [String: Any], response: HTTPURLResponse) {
        var request = URLRequest(url: URL(string: server + path)!)
        request.httpMethod = method
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if !token.isEmpty { request.setValue(token, forHTTPHeaderField: "x-csrf-token") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "content-type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, answer) = try await session.data(for: request), response = answer as! HTTPURLResponse
        guard response.statusCode < 300 else { throw Refused(status: response.statusCode, body: String(decoding: data, as: UTF8.self)) }
        return (try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:], response)
    }
}

/// Kein Prüfschritt: Weckt vor den Tests App, Bedienungshilfen und Anmeldefenster im frisch gestarteten Simulator. Meldet niemanden an.
@MainActor final class WarmUpUITests: AppTestCase {
    func testWarmUp() throws {
        guard environment["NEXORA_WARMUP"] != nil else { throw XCTSkip("Nur zum Vorwärmen") }
        let app = try launch()
        guard app.buttons["signIn"].waitForExistence(timeout: 60) else { return }
        app.buttons["signIn"].tap()
        let mail = app.webViews.firstMatch.textFields.firstMatch
        print("Anmeldeseite geladen: \(mail.waitForExistence(timeout: 90))")
        app.terminate()
    }
}
