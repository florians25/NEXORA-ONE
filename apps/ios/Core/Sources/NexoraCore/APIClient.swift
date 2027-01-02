import Foundation

/// Angemeldete Anfragen an REST und OData.
public struct APIClient: Sendable {
    let transport: any HTTPTransport
    let tokens: TokenManager
    /// Sprache der Fehlermeldungen
    let language: String

    func send(_ method: String, _ path: String, query: [String: String] = [:], headers: [String: String] = [:], body: HTTPRequest.Body? = nil) async throws -> HTTPResponse {
        var credentials = try await tokens.current()
        for attempt in 0...1 {
            var all = headers
            all["authorization"] = "Bearer \(credentials.accessToken)"
            all["accept-language"] = language
            all["accept"] = all["accept"] ?? "application/json"
            let response: HTTPResponse
            do { response = try await transport.send(HTTPRequest(method: method, url: credentials.server.url(path, query), headers: all, body: body)) } catch {
                if Task.isCancelled { throw CancellationError() }
                throw ClientError.offline
            }
            if response.status == 401, attempt == 0 { credentials = try await tokens.current(rejected: credentials.accessToken); continue }
            return response
        }
        throw ClientError.signedOut
    }

    /// Wie `send`, wirft aber bei jeder Fehlerantwort.
    func checked(_ method: String, _ path: String, query: [String: String] = [:], headers: [String: String] = [:], body: HTTPRequest.Body? = nil) async throws -> HTTPResponse {
        let response = try await send(method, path, query: query, headers: headers, body: body)
        guard (200..<300).contains(response.status) else { throw response.status == 401 ? ClientError.signedOut : ServerError(response) }
        return response
    }

    func get<T: Decodable>(_ type: T.Type, _ path: String, query: [String: String] = [:]) async throws -> T { try decoded(try await checked("GET", path, query: query)) }
    private func decoded<T: Decodable>(_ response: HTTPResponse, _ decoder: JSONDecoder = Wire.decoder()) throws -> T {
        guard let value = try? decoder.decode(T.self, from: response.body) else { throw ClientError.invalidResponse }
        return value
    }

    /// Befehl mit JSON-Rumpf. `version` ist der gesehene Stand; weicht er ab, lehnt der Server mit 412 ab.
    @discardableResult
    func command(_ method: String, _ path: String, version: Int? = nil, _ body: JSONValue? = nil) async throws -> HTTPResponse {
        var headers: [String: String] = [:]
        if let version { headers["if-match"] = "W/\"\(version)\"" }
        if body != nil { headers["content-type"] = "application/json" }
        return try await checked(method, path, headers: headers, body: try body.map { .data(try Wire.encoder().encode($0)) })
    }
    func command<T: Decodable>(_ type: T.Type, _ method: String, _ path: String, version: Int? = nil, _ body: JSONValue? = nil) async throws -> T { try decoded(try await command(method, path, version: version, body)) }

    /// Eigenschaften der OData-Dienste beginnen groß, Verweise enden auf ID; in der App heißen sie wie überall `partnerId`.
    private static func odataDecoder() -> JSONDecoder {
        let d = Wire.decoder()
        d.keyDecodingStrategy = .custom { path in
            let name = path.last!.stringValue
            guard path.last!.intValue == nil else { return path.last! }
            return ODataKey(stringValue: name == "ID" ? "id" : name.prefix(1).lowercased() + (name.hasSuffix("ID") ? name.dropFirst().dropLast(2) + "Id" : name.dropFirst()))
        }
        return d
    }
    private struct ODataKey: CodingKey {
        var stringValue: String
        var intValue: Int? { nil }
        init(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }
    func list<T: Decodable>(_ type: T.Type, _ set: String, _ query: [String: String]) async throws -> [T] {
        let list: ODataList<T> = try decoded(try await checked("GET", "/odata/v4/\(set)", query: query), Self.odataDecoder())
        return list.value
    }
    func entity<T: Decodable>(_ type: T.Type, _ set: String, _ id: ObjectID, _ query: [String: String] = [:]) async throws -> T { try decoded(try await checked("GET", "/odata/v4/\(set)(\(id))", query: query), Self.odataDecoder()) }

    /// Nur-Lese-Abrufe, die eine Verbindung brauchen
    public func find(code: String) async throws -> [FoundObject] {
        struct List: Decodable { var value: [FoundObject] }
        return try await get(List.self, "/api/v1/stock/find", query: ["code": code]).value
    }

    /// Alles, was zu einem Code gehört und was die Person sehen darf. Eigene Etiketten nennen ihr Objekt selbst.
    public func resolve(_ code: ScannedCode, permissions: Set<String>) async throws -> [ScanHit] {
        let text: String
        switch code {
        case .repair(let id): return [ScanHit(kind: .repair, id: id)]
        case .asset(let id): return [ScanHit(kind: .asset, id: id)]
        case .serial(let id): return [ScanHit(kind: .serial, id: id)]
        case .product(let id): return [ScanHit(kind: .product, id: id)]
        case .number(let number): text = number
        }
        async let repairs = permissions.contains("repair.read") ? findRepairs(code: text) : []
        async let others = permissions.contains("stock.read") ? find(code: text) : []
        return try await repairs.map { ScanHit(kind: .repair, id: $0.id, number: $0.number, name: $0.deviceName) }
            + others.compactMap { hit in ScanHit.Kind(rawValue: hit.type.rawValue).map { ScanHit(kind: $0, id: hit.id, number: hit.number, name: hit.name) } }
    }

    public func searchPartners(_ text: String) async throws -> [Partner] {
        struct Hit: Decodable { var type: String; var partnerId: String; var title: String; var subtitle: String }
        struct List: Decodable { var value: [Hit] }
        return try await get(List.self, "/api/v1/search", query: ["q": text]).value.filter { $0.type == "partner" }.map { Partner(id: $0.partnerId, number: $0.subtitle, name: $0.title) }
    }

    /// Lagerware; mit `services` alle aktiven Artikel, also auch Dienstleistungen und Pauschalen
    public func searchProducts(_ text: String, services: Bool = false) async throws -> [Product] {
        try await list(Product.self, "Products", ["$search": text, "$filter": services ? "Active eq true" : "Active eq true and Stocked eq true", "$select": "ID,Number,Name,Unit,Tracking", "$top": "25"])
    }

    /// Verkaufspreis ohne Steuer und Garantie laut Artikelstamm; verlangt `product.read`
    public func productTerms(_ id: ObjectID) async throws -> ProductTerms {
        // Ohne diese Angabe schickt OData Beträge als Gleitkommazahl
        let response = try await checked("GET", "/odata/v4/Products(\(id))", query: ["$select": "SalesPrice,WarrantyMonths"], headers: ["accept": "application/json;IEEE754Compatible=true"])
        return try decoded(response, Self.odataDecoder())
    }

    /// Entwurf des Leistungsnachweises, solange nichts festgeschrieben ist
    public func reportPreview(order: ObjectID) async throws -> Data { try await pdf("/api/v1/service-orders/\(order)/report-preview") }
    public func report(_ id: ObjectID) async throws -> Data { try await pdf("/api/v1/service-reports/\(id)/pdf") }
    func pdf(_ path: String, query: [String: String] = [:]) async throws -> Data {
        let response = try await checked("GET", path, query: query, headers: ["accept": "application/pdf"])
        guard response.body.starts(with: Data("%PDF".utf8)) else { throw ClientError.invalidResponse }
        return response.body
    }

    /// Meldet das Gerät für Mitteilungen an; false, wenn der Server keinen Versand eingerichtet hat.
    public func registerPush(token: Data, sandbox: Bool) async throws -> Bool {
        struct Answer: Decodable { var enabled: Bool }
        let hex = token.map { ($0 < 16 ? "0" : "") + String($0, radix: 16) }.joined()
        let body = try Wire.encoder().encode(["token": hex, "environment": sandbox ? "sandbox" : "production"])
        let response = try await checked("PUT", "/api/v1/mobile/push-device", headers: ["content-type": "application/json"], body: .data(body))
        return (try? JSONDecoder().decode(Answer.self, from: response.body).enabled) ?? false
    }

    public func unregisterPush() async throws { _ = try await checked("DELETE", "/api/v1/mobile/push-device") }
}

private struct ODataList<T: Decodable>: Decodable { var value: [T] }

public struct ProductTerms: Decodable, Sendable, Equatable { public var salesPrice: String?; public var warrantyMonths: Int? }

public struct Product: Decodable, Sendable, Equatable, Hashable, Identifiable {
    public var id: ObjectID; public var number: String; public var name: String; public var unit: String; public var tracking: Tracking
    public init(id: ObjectID, number: String, name: String, unit: String, tracking: Tracking) { (self.id, self.number, self.name, self.unit, self.tracking) = (id, number, name, unit, tracking) }
    public init(_ p: StockProduct) { self.init(id: p.id, number: p.number, name: p.name, unit: p.unit, tracking: p.tracking) }
}
