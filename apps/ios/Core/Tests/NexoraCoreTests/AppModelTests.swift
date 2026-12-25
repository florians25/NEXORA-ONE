import Foundation
import Testing
@testable import NexoraCore

@MainActor @Suite struct AppModelTests {
    func handler(offline: Bool = false) -> FakeServer.Handler {
        { r in
            if offline { throw Lost() }
            return switch r.url.path {
            case "/.well-known/oauth-authorization-server": ok(["issuer": .string(server.origin)])
            case "/oauth/token": ok(["access_token": "a", "refresh_token": "r", "expires_in": 900, "token_type": "Bearer"])
            case "/api/v1/me": ok(["id": .string(Fixture.user), "email": "a@example.com", "displayName": "Alex", "tenant": ["id": .string(Fixture.tenant), "name": "Nordlicht"], "external": false])
            case "/api/v1/mobile/snapshot": Fixture.snapshotResponse()
            case "/api/v1/mobile/operations": ok(["id": .string(Fixture.item), "etag": "W/\"2\""])
            default: ok()
            }
        }
    }
    func signedIn(root: URL = temporaryFolder(), store: MemoryCredentials = MemoryCredentials()) async throws -> (AppModel, FakeServer) {
        let fake = FakeServer(handler())
        let model = AppModel(session: try Session(transport: fake, credentials: store, store: LocalStore(root: root), language: "de"))
        await model.start()
        #expect(model.phase == .signedOut)
        let request = AuthorizationRequest(server: server, deviceName: "Test", sha256: sha256)
        await model.signIn(request) { _ in URL(string: "nexoraone://oauth/callback?\(Form.encode(["code": "c", "state": request.state, "iss": server.origin]))") }
        #expect(model.phase == .signedIn(Account(userId: Fixture.user, userName: "Alex", email: "a@example.com", tenantId: Fixture.tenant, tenantName: "Nordlicht", server: server.origin)))
        return (model, fake)
    }

    @Test func cancelledAndUnknownServer() async throws {
        let fake = FakeServer(handler())
        let model = AppModel(session: try Session(transport: fake, credentials: MemoryCredentials(), store: LocalStore(root: temporaryFolder()), language: "de"))
        await model.signIn(AuthorizationRequest(server: server, deviceName: "T", sha256: sha256)) { _ in nil }
        #expect(model.notice == nil && !model.isSigningIn)
        await fake.respond { _ in ok(["issuer": "https://boese.example"]) }
        await model.signIn(AuthorizationRequest(server: server, deviceName: "T", sha256: sha256)) { _ in Issue.record("Anmeldefenster trotz unbekanntem Server"); return nil }
        #expect(model.notice == .key("error.unknownServer"))
    }

    @Test func worksOfflineAndExplainsInvalidInput() async throws {
        let (root, store) = (temporaryFolder(), MemoryCredentials()), (model, fake) = try await signedIn(root: root, store: store)
        await fake.respond(handler(offline: true))
        #expect(await model.perform { w, now in try w.addNote(order: Fixture.order, "unterwegs", at: now) } != nil)
        #expect(model.workspace?.order(Fixture.order)?.internalNote.hasSuffix("unterwegs") == true)
        #expect(await model.perform { w, now in try w.addNote(order: Fixture.order, " ", at: now) } == nil)
        #expect(model.notice == .key("error.required"))
        #expect(await model.performAndWait { w, now in try w.addItem(order: Fixture.order, title: "x", at: now) } == false)
        #expect(model.notice == .key("error.offline"))
        model.setDraft("note", "halb")
        await model.flushDrafts()
        // Neustart ohne Netz: Arbeitsstand, Vorgänge und Entwurf sind da
        let next = AppModel(session: try Session(transport: fake, credentials: store, store: LocalStore(root: root), language: "de"))
        await next.start()
        #expect(next.workspace?.snapshot.orders.count == 1 && next.state.open.count == 2 && next.draft("note") == "halb")
        await fake.respond(handler())
        await next.sync()
        await next.signOut()
        #expect(next.phase == .signedOut && next.workspace == nil && next.drafts.isEmpty && store.load() == nil)
        #expect(!FileManager.default.fileExists(atPath: root.path))
    }

    /// Beim Öffnen rufen Ansicht und Szenenwechsel `start` gleichzeitig auf. Danach muss die Oberfläche trotzdem jeden neuen Stand erhalten.
    @Test func startingTwiceKeepsTheUpdates() async throws {
        let (root, store) = (temporaryFolder(), MemoryCredentials()), (_, fake) = try await signedIn(root: root, store: store)
        for _ in 0..<5 {
            let next = AppModel(session: try Session(transport: fake, credentials: store, store: LocalStore(root: root), language: "de"))
            async let first: Void = next.start()
            async let second: Void = next.start()
            _ = await (first, second)
            #expect(next.phase != .loading)
            await next.sync()
            #expect(await next.perform { w, now in try w.addItem(order: Fixture.order, title: "x", at: now) } != nil)
            for _ in 0..<100 where !next.state.open.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
            #expect(next.state.open.isEmpty)
        }
    }

    @Test func everyErrorHasAText() {
        let errors: [any Error] = [ServerError(status: 500, code: "X"), ClientError.offline, ClientError.signedOut, ClientError.invalidResponse, SignInError.invalidServer, SignInError.foreignOperations(2), InputError.checklistOpen(1), InputError.required("x"), Lost()]
        for error in errors {
            switch Notice(error) {
            case .key(let key), .count(let key, _): #expect(Notice.keys.contains(key))
            case .server: Issue.record("kein Schlüssel")
            }
        }
        #expect(Notice(ServerError(status: 422, code: "X", message: "Text")) == .server("Text"))
    }
}
