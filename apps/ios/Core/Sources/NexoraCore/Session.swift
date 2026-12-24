import Foundation

public struct SignOutSummary: Sendable, Equatable {
    /// Hat der Server die Trennung bestätigt? Ohne Verbindung bleibt das Gerät dort gelistet und lässt sich im Profil trennen.
    public var revoked: Bool
    public var discarded: Int
}

/// Klammer um Anmeldung, Speicher und Abgleich einer Person.
public actor Session {
    private let transport: any HTTPTransport
    private let store: LocalStore
    private let tokens: TokenManager
    private let oauth: OAuthClient
    private let now: @Sendable () -> Date
    public nonisolated let api: APIClient
    private var engine: SyncEngine?

    public init(transport: any HTTPTransport, credentials: any CredentialStore, store: LocalStore, language: String, now: @escaping @Sendable () -> Date = { Date() }) throws {
        (self.transport, self.store, self.now) = (transport, store, now)
        oauth = OAuthClient(transport: transport, now: now)
        tokens = try TokenManager(store: credentials, client: oauth)
        api = APIClient(transport: transport, tokens: tokens, language: language)
    }

    /// Vorhandene Anmeldung. Auch nach einem Widerruf bleibt das Konto stehen, solange noch Vorgänge vorgemerkt sind.
    public func restore() async throws -> (account: Account, engine: SyncEngine)? {
        guard let account = try store.account() else {
            // Der Schlüsselbund überlebt das Löschen der App; ein Zugang ohne Daten gehört zu einer früheren Installation
            await tokens.forget()
            return nil
        }
        return (account, try open(account))
    }
    private func open(_ account: Account) throws -> SyncEngine {
        if let engine { return engine }
        let new = try SyncEngine(api: api, store: store, account: account, now: now)
        engine = new
        return new
    }

    public func check(_ server: ServerAddress) async throws { try await oauth.discover(server) }

    /// Schließt die Anmeldung ab. Vorgemerktes einer anderen Person bleibt geschützt, bis `discardForeign` es ausdrücklich freigibt.
    public func signIn(_ request: AuthorizationRequest, callback: URL, discardForeign: Bool = false) async throws -> (account: Account, engine: SyncEngine) {
        struct Me: Decodable {
            struct Tenant: Decodable { var id: String; var name: String }
            var id: String; var email: String; var displayName: String; var tenant: Tenant?; var external: Bool
        }
        let new = try await oauth.redeem(request, callback: callback)
        do {
            let response = try await transport.send(HTTPRequest(url: request.server.url("/api/v1/me"), headers: ["authorization": "Bearer \(new.accessToken)", "accept": "application/json"]))
            guard response.status == 200, let me = try? JSONDecoder().decode(Me.self, from: response.body), let tenant = me.tenant, !me.external else { throw SignInError.rejected }
            let account = Account(userId: me.id, userName: me.displayName, email: me.email, tenantId: tenant.id, tenantName: tenant.name, server: request.server.origin)
            let others = try store.others(than: account), pending = others.reduce(0) { $0 + $1.pending }
            if pending > 0, !discardForeign { throw SignInError.foreignOperations(pending) }
            if let engine { await engine.close(); self.engine = nil }
            for other in others { try store.erase(other.folder) }
            try await tokens.install(new)
            try store.save(account)
            return (account, try open(account))
        } catch {
            // Halbfertige Anmeldung nicht auf dem Server stehen lassen
            _ = await oauth.revoke(new)
            throw error
        }
    }

    /// Trennt das Gerät und löscht alle lokalen Daten – auch ohne Verbindung.
    public func signOut() async throws -> SignOutSummary {
        let discarded = await engine?.current().open.count ?? 0
        if let engine { await engine.close() }
        engine = nil
        let revoked = await tokens.signOut()
        try store.eraseAll()
        return SignOutSummary(revoked: revoked, discarded: discarded)
    }

    public func drafts() -> [String: String] { (try? store.account()).flatMap { $0 }.map(store.drafts) ?? [:] }
    public func save(drafts: [String: String]) { if let account = try? store.account() { try? store.save(drafts: drafts, account) } }
}
