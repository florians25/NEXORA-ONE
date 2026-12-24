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

    func get<T: Decodable>(_ type: T.Type, _ path: String, query: [String: String] = [:]) async throws -> T {
        let response = try await checked("GET", path, query: query)
        guard let value = try? Wire.decoder().decode(type, from: response.body) else { throw ClientError.invalidResponse }
        return value
    }

    /// Nur-Lese-Abrufe, die eine Verbindung brauchen
    public func find(code: String) async throws -> [FoundObject] {
        struct List: Decodable { var value: [FoundObject] }
        return try await get(List.self, "/api/v1/stock/find", query: ["code": code]).value
    }

    public func searchPartners(_ text: String) async throws -> [Partner] {
        struct Hit: Decodable { var type: String; var partnerId: String; var title: String; var subtitle: String }
        struct List: Decodable { var value: [Hit] }
        return try await get(List.self, "/api/v1/search", query: ["q": text]).value.filter { $0.type == "partner" }.map { Partner(id: $0.partnerId, number: $0.subtitle, name: $0.title) }
    }

    public func searchProducts(_ text: String) async throws -> [Product] {
        struct List: Decodable { var value: [Product] }
        return try await get(List.self, "/odata/v4/Products", query: ["$search": text, "$filter": "Active eq true and Stocked eq true", "$select": "ID,Number,Name,Unit,Tracking", "$top": "25"]).value
    }

    /// Entwurf des Leistungsnachweises, solange nichts festgeschrieben ist
    public func reportPreview(order: ObjectID) async throws -> Data { try await pdf("/api/v1/service-orders/\(order)/report-preview") }
    public func report(_ id: ObjectID) async throws -> Data { try await pdf("/api/v1/service-reports/\(id)/pdf") }
    private func pdf(_ path: String) async throws -> Data {
        let response = try await checked("GET", path, headers: ["accept": "application/pdf"])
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

public struct Product: Decodable, Sendable, Equatable, Identifiable {
    public var id: ObjectID; public var number: String; public var name: String; public var unit: String; public var tracking: Tracking
    enum CodingKeys: String, CodingKey { case id = "ID", number = "Number", name = "Name", unit = "Unit", tracking = "Tracking" }
}
