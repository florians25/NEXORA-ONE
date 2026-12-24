import Foundation

public enum SignInError: Error, Sendable, Equatable {
    /// keine https-Adresse
    case invalidServer
    /// Adresse antwortet nicht wie Nexora One
    case unknownServer
    case denied
    /// Antwort gehört nicht zu dieser Anfrage
    case mismatch
    case rejected
    /// Auf dem Gerät liegen noch nicht übertragene Vorgänge einer anderen Anmeldung
    case foreignOperations(Int)
}

/// Adresse der eigenen Nexora-One-Installation.
public struct ServerAddress: Codable, Sendable, Equatable {
    public let url: URL

    /// `allowsLocalHTTP` nur für Entwicklung: unverschlüsselt höchstens zum eigenen Rechner.
    public init(_ input: String, allowsLocalHTTP: Bool = false) throws {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.contains("://") { text = "https://" + text }
        guard let c = URLComponents(string: text), let host = c.host, !host.isEmpty, c.user == nil, c.password == nil else { throw SignInError.invalidServer }
        let local = host == "localhost" || host == "127.0.0.1"
        guard c.scheme == "https" || (c.scheme == "http" && allowsLocalHTTP && local) else { throw SignInError.invalidServer }
        var origin = URLComponents()
        (origin.scheme, origin.host, origin.port) = (c.scheme, host.lowercased(), c.port)
        guard let url = origin.url else { throw SignInError.invalidServer }
        self.url = url
    }

    public var origin: String { url.absoluteString }
    func url(_ path: String, _ query: [String: String] = [:]) -> URL {
        var c = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        c.percentEncodedPath = path
        if !query.isEmpty { c.percentEncodedQuery = Form.encode(query) }
        return c.url!
    }
}

enum Form {
    private static let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
    static func encode(_ values: [String: String]) -> String {
        values.sorted { $0.key < $1.key }.map { "\($0)=\($1.addingPercentEncoding(withAllowedCharacters: allowed)!)" }.joined(separator: "&")
    }
}

/// Zugang zum Server. Liegt nur im Schlüsselbund, nie in Dateien oder im Protokoll.
public struct Credentials: Codable, Sendable, Equatable, CustomStringConvertible, CustomDebugStringConvertible {
    public var server: ServerAddress
    public var accessToken: String
    public var refreshToken: String
    public var expiresAt: Date
    public var description: String { "Credentials(\(server.origin))" }
    public var debugDescription: String { description }
}

/// Beginn der Anmeldung im Browserfenster des Systems: Authorization Code mit PKCE (RFC 7636).
public struct AuthorizationRequest: Sendable, Equatable {
    public static let clientID = "nexora-ios"
    public static let redirectURI = "nexoraone://oauth/callback"
    public static let callbackScheme = "nexoraone"

    public let server: ServerAddress
    public let url: URL
    let state: String
    let verifier: String

    /// `sha256` kommt vom System (CryptoKit); eigene Kryptografie enthält die App nicht.
    public init(server: ServerAddress, deviceName: String, sha256: (Data) -> Data) {
        self.server = server
        state = Self.random()
        verifier = Self.random()
        url = server.url("/oauth/authorize", [
            "client_id": Self.clientID, "redirect_uri": Self.redirectURI, "response_type": "code", "state": state, "code_challenge_method": "S256",
            "code_challenge": Self.base64URL(sha256(Data(verifier.utf8))), "device_name": String(deviceName.prefix(100)),
        ])
    }

    /// Prüft Rücksprung, `state` und Aussteller, bevor der Code verwendet wird.
    func code(from callback: URL) throws -> String {
        guard let c = URLComponents(url: callback, resolvingAgainstBaseURL: false), c.scheme == Self.callbackScheme, c.host == "oauth", c.path == "/callback" else { throw SignInError.mismatch }
        let items = c.queryItems ?? []
        func value(_ name: String) -> String? { let found = items.filter { $0.name == name }; return found.count == 1 ? found[0].value : nil }
        guard value("state") == state, value("iss") == server.origin else { throw SignInError.mismatch }
        if let error = value("error") { throw error == "access_denied" ? SignInError.denied : SignInError.rejected }
        guard let code = value("code"), !code.isEmpty else { throw SignInError.mismatch }
        return code
    }

    /// 32 Zufallsbytes des Betriebssystems
    static func random() -> String {
        var generator = SystemRandomNumberGenerator()
        return base64URL(Data((0..<32).map { _ in UInt8.random(in: .min ... .max, using: &generator) }))
    }
    static func base64URL(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

/// Endpunkte `/oauth/*`
struct OAuthClient: Sendable {
    let transport: any HTTPTransport
    let now: @Sendable () -> Date

    /// Erst prüfen, dann anmelden: Die Adresse muss sich selbst als Aussteller nennen.
    func discover(_ server: ServerAddress) async throws {
        struct Metadata: Decodable { var issuer: String }
        let response: HTTPResponse
        do { response = try await transport.send(HTTPRequest(url: server.url("/.well-known/oauth-authorization-server"), headers: ["accept": "application/json"])) } catch { throw ClientError.offline }
        guard response.status == 200, let found = try? JSONDecoder().decode(Metadata.self, from: response.body), found.issuer == server.origin else { throw SignInError.unknownServer }
    }

    func redeem(_ request: AuthorizationRequest, callback: URL) async throws -> Credentials {
        let code = try request.code(from: callback)
        return try await token(request.server, ["grant_type": "authorization_code", "code": code, "code_verifier": request.verifier, "redirect_uri": AuthorizationRequest.redirectURI]) { SignInError.rejected }
    }

    func refresh(_ old: Credentials) async throws -> Credentials {
        try await token(old.server, ["grant_type": "refresh_token", "refresh_token": old.refreshToken]) { ClientError.signedOut }
    }

    func revoke(_ credentials: Credentials) async -> Bool {
        (try? await post(credentials.server, "/oauth/revoke", ["token": credentials.refreshToken]))?.status == 200
    }

    private func post(_ server: ServerAddress, _ path: String, _ values: [String: String]) async throws -> HTTPResponse {
        let body = Form.encode(values.merging(["client_id": AuthorizationRequest.clientID]) { a, _ in a })
        return try await transport.send(HTTPRequest(method: "POST", url: server.url(path), headers: ["content-type": "application/x-www-form-urlencoded", "accept": "application/json"], body: .data(Data(body.utf8))))
    }

    private func token(_ server: ServerAddress, _ values: [String: String], rejected: () -> any Error) async throws -> Credentials {
        struct Answer: Decodable { var access_token: String; var refresh_token: String; var expires_in: Int; var token_type: String }
        let response: HTTPResponse
        do { response = try await post(server, "/oauth/token", values) } catch { throw ClientError.offline }
        // Nur eine eindeutige Ablehnung beendet die Anmeldung; Störungen und Begrenzungen gehen vorüber
        if response.status == 400 || response.status == 401 { throw rejected() }
        guard response.status == 200 else { throw ClientError.offline }
        guard let answer = try? JSONDecoder().decode(Answer.self, from: response.body), answer.token_type.lowercased() == "bearer" else { throw ClientError.invalidResponse }
        return Credentials(server: server, accessToken: answer.access_token, refreshToken: answer.refresh_token, expiresAt: now().addingTimeInterval(TimeInterval(answer.expires_in)))
    }
}

/// Sicherer Ort für den Zugang; in der App der Schlüsselbund.
public protocol CredentialStore: Sendable {
    func load() throws -> Credentials?
    func save(_ credentials: Credentials) throws
    func delete() throws
}

/// Hält das Zugriffstoken gültig. Ein Erneuerungstoken gilt genau einmal, und eine zweite Vorlage trennt das Gerät.
/// Deshalb läuft höchstens eine Erneuerung; alle anderen Anfragen warten auf ihr Ergebnis.
public actor TokenManager {
    private let store: any CredentialStore
    private let client: OAuthClient
    private var credentials: Credentials?
    private var renewal: Task<Credentials, any Error>?

    init(store: any CredentialStore, client: OAuthClient) throws {
        self.store = store
        self.client = client
        credentials = try store.load()
    }

    public var isSignedIn: Bool { credentials != nil }
    var server: ServerAddress? { credentials?.server }

    func install(_ new: Credentials) throws {
        try store.save(new)
        credentials = new
    }

    /// Gültiges Token. `rejected` ist das Token, das der Server gerade abgelehnt hat.
    func current(rejected: String? = nil) async throws -> Credentials {
        if let renewal { return try await renewal.value }
        guard let now = credentials else { throw ClientError.signedOut }
        // Hat inzwischen jemand anderes erneuert, genügt das neue Token
        if now.accessToken != rejected, now.expiresAt.timeIntervalSince(client.now()) > 30 { return now }
        // Eigene Aufgabe: Bricht die auslösende Ansicht ab, darf die Erneuerung nicht mittendrin enden
        let task = Task { try await self.renew(now) }
        renewal = task
        defer { renewal = nil }
        return try await task.value
    }

    private func renew(_ old: Credentials) async throws -> Credentials {
        do {
            let new = try await client.refresh(old)
            // Während der Erneuerung abgemeldet: nichts mehr speichern, das neue Token gleich zurückgeben
            guard credentials == old else { _ = await client.revoke(new); throw ClientError.signedOut }
            credentials = new // zuerst im Speicher: Schlägt der Schlüsselbund fehl, bleibt die laufende Sitzung benutzbar
            try? store.save(new)
            return new
        } catch ClientError.signedOut {
            if credentials == old { credentials = nil; try? store.delete() }
            throw ClientError.signedOut
        }
    }

    func forget() {
        credentials = nil
        try? store.delete()
    }

    /// Meldet das Gerät beim Server ab und löscht den Zugang in jedem Fall. Liefert, ob der Server es bestätigt hat.
    func signOut() async -> Bool {
        if let renewal { _ = try? await renewal.value }
        let old = credentials
        credentials = nil
        try? store.delete()
        guard let old else { return true }
        return await client.revoke(old)
    }
}
