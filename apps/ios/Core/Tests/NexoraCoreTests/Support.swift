import Foundation
@testable import NexoraCore

/// SHA-256 nach FIPS 180-4, nur für Tests unter Linux; die App nimmt CryptoKit.
func sha256(_ data: Data) -> Data {
    func isPrime(_ n: Int) -> Bool { n > 1 && !(2..<n).contains { $0 * $0 <= n && n % $0 == 0 } }
    let primes = (2...311).filter(isPrime)
    // Nachkommabits der Wurzeln, ganzzahlig berechnet
    func root(_ n: Int, cubic: Bool) -> UInt32 {
        var low: UInt64 = 0, high: UInt64 = 1 << 36
        while high - low > 1 {
            let mid = (low + high) / 2
            let left = Decimal(mid) * Decimal(mid) * (cubic ? Decimal(mid) : 1)
            let right = Decimal(n) * Decimal(sign: .plus, exponent: 0, significand: pow(Decimal(2), cubic ? 96 : 64))
            if left <= right { low = mid } else { high = mid }
        }
        return UInt32(truncatingIfNeeded: low)
    }
    let k = primes.prefix(64).map { root($0, cubic: true) }
    var h = primes.prefix(8).map { root($0, cubic: false) }
    var bytes = [UInt8](data)
    let bits = UInt64(bytes.count) * 8
    bytes.append(0x80)
    while bytes.count % 64 != 56 { bytes.append(0) }
    for shift in stride(from: 56, through: 0, by: -8) { bytes.append(UInt8(truncatingIfNeeded: bits >> UInt64(shift))) }
    func rotate(_ x: UInt32, _ n: UInt32) -> UInt32 { x >> n | x << (32 - n) }
    for block in stride(from: 0, to: bytes.count, by: 64) {
        var w = (0..<16).map { i in (0..<4).reduce(UInt32(0)) { $0 << 8 | UInt32(bytes[block + i * 4 + $1]) } }
        for i in 16..<64 {
            let a = w[i - 15], b = w[i - 2]
            w.append(w[i - 16] &+ (rotate(a, 7) ^ rotate(a, 18) ^ a >> 3) &+ w[i - 7] &+ (rotate(b, 17) ^ rotate(b, 19) ^ b >> 10))
        }
        var v = h
        for i in 0..<64 {
            let s1 = rotate(v[4], 6) ^ rotate(v[4], 11) ^ rotate(v[4], 25), choose = (v[4] & v[5]) ^ (~v[4] & v[6])
            let t1 = v[7] &+ s1 &+ choose &+ k[i] &+ w[i]
            let s0 = rotate(v[0], 2) ^ rotate(v[0], 13) ^ rotate(v[0], 22), majority = (v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2])
            v = [t1 &+ s0 &+ majority, v[0], v[1], v[2], v[3] &+ t1, v[4], v[5], v[6]]
        }
        for i in 0..<8 { h[i] = h[i] &+ v[i] }
    }
    return Data(h.flatMap { x in [24, 16, 8, 0].map { UInt8(truncatingIfNeeded: x >> UInt32($0)) } })
}

final class Clock: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Date
    init(_ text: String = "2026-03-02T08:00:00Z") { value = Wire.date(text)! }
    var now: Date { lock.withLock { value } }
    func advance(_ seconds: TimeInterval) { lock.withLock { value += seconds } }
}

final class MemoryCredentials: CredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: Credentials?
    init(_ value: Credentials? = nil) { self.value = value }
    func load() -> Credentials? { lock.withLock { value } }
    func save(_ credentials: Credentials) { lock.withLock { value = credentials } }
    func delete() { lock.withLock { value = nil } }
}

/// Antwortet nach Vorschrift und hält alle Anfragen fest.
actor FakeServer: HTTPTransport {
    typealias Handler = @Sendable (HTTPRequest) async throws -> HTTPResponse
    private(set) var requests: [HTTPRequest] = []
    private var handler: Handler
    /// Bestand zum Nachschlagen; beantwortet jeden Abruf und zählt nicht zu `requests`
    var stock: JSONValue = ["truncated": false, "products": [], "serials": []]
    func setStock(_ value: JSONValue) { stock = value }
    init(_ handler: @escaping Handler) { self.handler = handler }
    func respond(_ handler: @escaping Handler) { self.handler = handler }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        if request.url.path == "/api/v1/mobile/stock" { return ok(stock) }
        requests.append(request)
        return try await handler(request)
    }
    func bodies(_ path: String) -> [JSONValue] { requests.filter { $0.url.path == path }.compactMap(\.json) }
}

extension HTTPRequest {
    var json: JSONValue? { if case .data(let d)? = body { try? Wire.decoder().decode(JSONValue.self, from: d) } else { nil } }
    var form: [String: String] {
        guard case .data(let d)? = body, let text = String(data: d, encoding: .utf8) else { return [:] }
        return Dictionary(uniqueKeysWithValues: text.split(separator: "&").map { let p = $0.split(separator: "=", maxSplits: 1); return (String(p[0]), String(p[1]).removingPercentEncoding!) })
    }
}

func ok(_ value: JSONValue = [:], status: Int = 200, headers: [String: String] = [:]) -> HTTPResponse { HTTPResponse(status: status, headers: headers, body: try! Wire.encoder().encode(value)) }
func failure(_ status: Int, _ code: String) -> HTTPResponse { ok(["error": ["code": .string(code), "message": "Meldung des Servers"]], status: status) }

struct Lost: Error {}
let server = try! ServerAddress("https://nexora.example")
func temporaryFolder() -> URL { FileManager.default.temporaryDirectory.appendingPathComponent("nexora-\(UUID().uuidString)", isDirectory: true) }

enum Fixture {
    static let user = "00000000-0000-4000-8000-000000000001", tenant = "00000000-0000-4000-8000-000000000002", partner = "00000000-0000-4000-8000-000000000003"
    static let order = "00000000-0000-4000-8000-000000000010", item = "00000000-0000-4000-8000-000000000011", activity = "00000000-0000-4000-8000-000000000012"
    static let ticket = "00000000-0000-4000-8000-000000000013", product = "00000000-0000-4000-8000-000000000014", van = "00000000-0000-4000-8000-000000000015"
    static let account = Account(userId: user, userName: "Alex Brandt", email: "alex@example.com", tenantId: tenant, tenantName: "Nordlicht", server: server.origin)

    static func snapshot(itemState: String = "open", timer: JSONValue = nil, status: String = "scheduled", repairs: [JSONValue] = []) -> JSONValue {
        [
            "today": "2026-03-02", "timeZone": "Europe/Berlin", "user": ["id": .string(user), "name": "Alex Brandt"],
            "permissions": ["order.write", "order.internal", "time.track", "stock.write", "stock.read", "ticket.create", "ticket.write", "ticket.internal", "partner.write", "partner.walkin", "ci.write", "repair.read", "repair.write", "repair.release", "receipt.submit"],
            "truncated": ["orders": false, "tickets": false, "repairs": false], "repairs": .array(repairs), "timer": timer, "activityTypes": [["id": .string(activity), "name": "Service vor Ort", "billable": true]],
            "appointments": [],
            "orders": [[
                "id": .string(order), "version": 3, "number": "SA-1", "title": "Access Point tauschen", "type": "onsite", "status": .string(status), "priority": 2, "description": "", "internalNote": "Schlüssel beim Empfang", "dueOn": nil, "plannedMinutes": 90,
                "workSummary": "", "partnerId": .string(partner), "ticketId": nil, "ticketNumber": nil, "site": nil, "contact": nil, "transitions": ["in_progress", "on_hold", "cancelled"],
                "items": [["id": .string(item), "version": 1, "position": 1, "kind": "check", "title": "Funktion prüfen", "required": true, "state": .string(itemState), "result": "", "doneByName": ""]],
                "positions": [], "assets": [], "reports": [], "times": [], "material": [], "reservations": [],
            ]],
            "tickets": [["id": .string(ticket), "version": 5, "number": "INC-1", "type": "incident", "title": "WLAN", "description": "", "status": "in_progress", "waitReason": nil, "priority": 2, "dueAt": nil, "unanswered": false, "partnerId": .string(partner), "mine": true, "createdAt": "2026-03-01T08:00:00.000Z", "transitions": ["waiting", "resolved"], "messages": []]],
            "partners": [["id": .string(partner), "number": "GP-1", "name": "Bäckerei", "phone": "", "email": "", "blocked": false]],
            "locations": [["id": .string(van), "code": "FZG-01", "name": "Fahrzeug", "kind": "vehicle", "own": true]],
            "stock": [["productId": .string(product), "number": "K-1", "name": "Kabel", "unit": "m", "tracking": "none", "locationId": .string(van), "quantity": "10.500"]],
        ]
    }
    static func snapshotResponse(_ value: JSONValue = snapshot()) -> HTTPResponse { ok(value, headers: ["etag": "\"s1\"", "x-server-time": "2026-03-02T08:00:00.000Z"]) }
}

/// Angemeldete Anfragen gegen einen Testserver
func client(_ fake: FakeServer) throws -> APIClient {
    let store = MemoryCredentials(Credentials(server: server, accessToken: "a", refreshToken: "r", expiresAt: Date().addingTimeInterval(86_400)))
    return APIClient(transport: fake, tokens: try TokenManager(store: store, client: OAuthClient(transport: fake, now: { Date() })), language: "de")
}

/// Angemeldeter Abgleich gegen einen Testserver mit geladenem Arbeitsstand
struct Rig {
    let server: FakeServer, engine: SyncEngine, clock: Clock, root: URL, tokens: TokenManager
    static func start(root: URL = temporaryFolder(), clock: Clock = Clock(), load: Bool = true) async throws -> Rig {
        let fake = FakeServer { _ in Fixture.snapshotResponse() }
        let credentials = MemoryCredentials(Credentials(server: NexoraCoreTests.server, accessToken: "a", refreshToken: "r", expiresAt: clock.now.addingTimeInterval(86_400 * 30)))
        let tokens = try TokenManager(store: credentials, client: OAuthClient(transport: fake, now: { clock.now }))
        let engine = try SyncEngine(api: APIClient(transport: fake, tokens: tokens, language: "de"), store: LocalStore(root: root), account: Fixture.account, now: { clock.now }, jitter: { 1 })
        if load { await engine.sync() }
        return Rig(server: fake, engine: engine, clock: clock, root: root, tokens: tokens)
    }
    func workspace() async -> Workspace { await engine.current().workspace! }
}
