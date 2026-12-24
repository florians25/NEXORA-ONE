import Foundation
import Testing
@testable import NexoraCore

@Suite struct AuthTests {
    func request() -> AuthorizationRequest { AuthorizationRequest(server: server, deviceName: "iPhone & mehr", sha256: sha256) }
    func callback(_ r: AuthorizationRequest, _ items: [String: String]) -> URL {
        let all = ["state": r.state, "iss": server.origin].merging(items) { _, new in new }.filter { !$0.value.isEmpty }
        return URL(string: "nexoraone://oauth/callback?\(Form.encode(all))")!
    }
    func tokens(_ n: Int) -> HTTPResponse { ok(["access_token": .string("access-\(n)"), "refresh_token": .string("refresh-\(n)"), "expires_in": 900, "token_type": "Bearer"]) }

    @Test func pkceMatchesRFC7636() {
        #expect(sha256(Data("abc".utf8)).map { String(format: "%02x", $0) }.joined() == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        #expect(AuthorizationRequest.base64URL(sha256(Data("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk".utf8))) == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
        let r = request(), items = URLComponents(url: r.url, resolvingAgainstBaseURL: false)!.queryItems!
        #expect(items.first { $0.name == "code_challenge" }?.value == AuthorizationRequest.base64URL(sha256(Data(r.verifier.utf8))))
        #expect(items.first { $0.name == "device_name" }?.value == "iPhone & mehr")
        #expect(r.verifier.count == 43 && r.verifier != request().verifier && r.state != request().state)
        #expect(!r.url.absoluteString.contains(r.verifier))
    }

    @Test func callbackIsVerifiedBeforeUse() throws {
        let r = request()
        #expect(try r.code(from: callback(r, ["code": "c1"])) == "c1")
        #expect(throws: SignInError.mismatch) { try r.code(from: callback(r, ["code": "c1", "state": "anderer-zustand"])) }
        #expect(throws: SignInError.mismatch) { try r.code(from: callback(r, ["code": "c1", "iss": "https://boese.example"])) }
        #expect(throws: SignInError.mismatch) { try r.code(from: callback(r, ["code": "c1", "iss": ""])) }
        #expect(throws: SignInError.mismatch) { try r.code(from: URL(string: callback(r, ["code": "c1"]).absoluteString + "&code=c2")!) }
        #expect(throws: SignInError.mismatch) { try r.code(from: URL(string: "andereapp://oauth/callback?code=c1&state=\(r.state)")!) }
        #expect(throws: SignInError.denied) { try r.code(from: callback(r, ["error": "access_denied"])) }
    }

    @Test func parallelRequestsRenewOnce() async throws {
        let clock = Clock(), counter = Counter()
        let fake = FakeServer { _ in
            try await Task.sleep(for: .milliseconds(30))
            return ok(["access_token": .string("access-\(await counter.next())"), "refresh_token": "neu", "expires_in": 900, "token_type": "Bearer"])
        }
        let store = MemoryCredentials(Credentials(server: server, accessToken: "alt", refreshToken: "refresh-0", expiresAt: clock.now))
        let manager = try TokenManager(store: store, client: OAuthClient(transport: fake, now: { clock.now }))
        let all = try await withThrowingTaskGroup(of: String.self) { group in
            for _ in 0..<20 { group.addTask { try await manager.current().accessToken } }
            return try await group.reduce(into: Set<String>()) { $0.insert($1) }
        }
        #expect(all == ["access-1"])
        #expect(await fake.requests.count == 1)
        #expect(store.load()?.refreshToken == "neu")
        // Späte Ablehnung des alten Tokens löst keine zweite Erneuerung aus
        #expect(try await manager.current(rejected: "alt").accessToken == "access-1")
        #expect(await fake.requests.count == 1)
        // Wer die Erneuerung auslöst und abbricht, unterbricht sie nicht
        let task = Task { try await manager.current(rejected: "access-1") }
        task.cancel()
        _ = try? await task.value
        #expect(try await manager.current().accessToken == "access-2")
    }

    @Test func onlyAClearRejectionSignsOut() async throws {
        let clock = Clock(), old = Credentials(server: server, accessToken: "alt", refreshToken: "refresh-0", expiresAt: clock.now)
        let fake = FakeServer { _ in throw Lost() }, store = MemoryCredentials(old)
        let manager = try TokenManager(store: store, client: OAuthClient(transport: fake, now: { clock.now }))
        await #expect(throws: ClientError.offline) { try await manager.current() }
        await fake.respond { _ in failure(503, "X") }
        await #expect(throws: ClientError.offline) { try await manager.current() }
        #expect(store.load() == old)
        await fake.respond { _ in ok(["error": "invalid_grant"], status: 400) }
        await #expect(throws: ClientError.signedOut) { try await manager.current() }
        #expect(store.load() == nil)
        #expect(await manager.isSignedIn == false)
    }

    @Test func rejectedAccessTokenIsRenewedAndRepeatedOnce() async throws {
        let clock = Clock(), store = MemoryCredentials(Credentials(server: server, accessToken: "alt", refreshToken: "refresh-0", expiresAt: clock.now.addingTimeInterval(600)))
        let fake = FakeServer { r in
            if r.url.path == "/oauth/token" { return ok(["access_token": "neu", "refresh_token": "refresh-1", "expires_in": 900, "token_type": "Bearer"]) }
            return r.headers["authorization"] == "Bearer neu" ? ok(["value": []]) : failure(401, "UNAUTHENTICATED")
        }
        let api = APIClient(transport: fake, tokens: try TokenManager(store: store, client: OAuthClient(transport: fake, now: { clock.now })), language: "de")
        #expect(try await api.find(code: "AX 3/7") == [])
        #expect(await fake.requests.map(\.url.path) == ["/api/v1/stock/find", "/oauth/token", "/api/v1/stock/find"])
        #expect(await fake.requests.last?.url.query == "code=AX%203%2F7")
    }

    func sessionServer(external: Bool = false, user: String = Fixture.user) -> FakeServer.Handler {
        { r in
            switch r.url.path {
            case "/oauth/token": ok(["access_token": "a", "refresh_token": "r", "expires_in": 900, "token_type": "Bearer"])
            case "/oauth/revoke": ok()
            case "/api/v1/me": ok(["id": .string(user), "email": "a@example.com", "displayName": "Alex", "tenant": ["id": .string(Fixture.tenant), "name": "Nordlicht"], "external": .bool(external)])
            case "/api/v1/mobile/snapshot": Fixture.snapshotResponse()
            default: failure(500, "X")
            }
        }
    }

    @Test func discoveryRequiresTheServerToNameItself() async throws {
        let fake = FakeServer { _ in ok(["issuer": "https://nexora.example"]) }
        let session = try Session(transport: fake, credentials: MemoryCredentials(), store: LocalStore(root: temporaryFolder()), language: "de")
        try await session.check(server)
        await #expect(throws: SignInError.unknownServer) { try await session.check(ServerAddress("https://andere.example")) }
        await fake.respond { _ in throw Lost() }
        await #expect(throws: ClientError.offline) { try await session.check(server) }
    }

    @Test func signOutRemovesEverythingEvenOffline() async throws {
        let root = temporaryFolder(), store = MemoryCredentials(), fake = FakeServer(sessionServer()), r = request()
        let session = try Session(transport: fake, credentials: store, store: LocalStore(root: root), language: "de")
        let (account, engine) = try await session.signIn(r, callback: callback(r, ["code": "c"]))
        #expect(account.tenantName == "Nordlicht")
        #expect(await fake.requests.first?.form["code_verifier"] == r.verifier)
        await engine.sync()
        let file = try await engine.saveFile(Data("bild".utf8))
        try await engine.capture { [try $0.photo(.order, id: Fixture.order, title: "", file: file, at: Date())] }
        await session.save(drafts: ["note": "Entwurf"])
        #expect(await session.drafts() == ["note": "Entwurf"])
        // Kein Token in den Dateien
        for text in try contents(of: root) { #expect(!text.contains("refresh")) }
        await fake.respond { _ in throw Lost() }
        #expect(try await session.signOut() == SignOutSummary(revoked: false, discarded: 1))
        #expect(!FileManager.default.fileExists(atPath: root.path))
        #expect(store.load() == nil)
        #expect(try await session.restore() == nil)
        await #expect(throws: ClientError.signedOut) { try await engine.capture { [try $0.addNote(order: Fixture.order, "zu spät", at: Date())] } }
        #expect(!FileManager.default.fileExists(atPath: root.path))
    }

    @Test func anotherPersonNeverInheritsPendingWork() async throws {
        let root = temporaryFolder(), store = MemoryCredentials(), fake = FakeServer(sessionServer()), r = request()
        let session = try Session(transport: fake, credentials: store, store: LocalStore(root: root), language: "de")
        let first = try await session.signIn(r, callback: callback(r, ["code": "c"])).engine
        await first.sync()
        try await first.capture { [try $0.addNote(order: Fixture.order, "privat", at: Date())] }
        await fake.respond(sessionServer(user: Fixture.partner))
        let other = request()
        await #expect(throws: SignInError.foreignOperations(1)) { try await session.signIn(other, callback: callback(other, ["code": "c"])) }
        #expect(await fake.requests.last?.url.path == "/oauth/revoke")
        #expect(await first.current().open.count == 1)
        let third = request()
        let second = try await session.signIn(third, callback: callback(third, ["code": "c"]), discardForeign: true)
        #expect(await second.engine.current().operations.isEmpty)
        #expect(await second.engine.current().stored == nil)
        #expect(second.account.userId == Fixture.partner)
    }

    @Test func portalUsersAreRefused() async throws {
        let fake = FakeServer(sessionServer(external: true)), r = request(), store = MemoryCredentials()
        let session = try Session(transport: fake, credentials: store, store: LocalStore(root: temporaryFolder()), language: "de")
        await #expect(throws: SignInError.rejected) { try await session.signIn(r, callback: callback(r, ["code": "c"])) }
        #expect(store.load() == nil)
    }
}

actor Counter { private var value = 0; func next() -> Int { value += 1; return value } }

/// Alle Dateien eines Ordners als Text. Eigene Funktion, weil der Aufzähler in asynchronem Code gesperrt ist.
private func contents(of folder: URL) throws -> [String] {
    var found: [String] = []
    for case let url as URL in FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)! where !url.hasDirectoryPath { found.append(String(decoding: try Data(contentsOf: url), as: UTF8.self)) }
    return found
}
