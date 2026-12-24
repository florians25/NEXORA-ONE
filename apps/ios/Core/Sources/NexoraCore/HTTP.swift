import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct HTTPRequest: Sendable {
    public enum Body: Sendable { case data(Data), file(URL) }
    public var method: String
    public var url: URL
    public var headers: [String: String]
    public var body: Body?
    public init(method: String = "GET", url: URL, headers: [String: String] = [:], body: Body? = nil) {
        (self.method, self.url, self.headers, self.body) = (method, url, headers, body)
    }
}

public struct HTTPResponse: Sendable {
    public var status: Int
    /// Namen in Kleinschreibung
    public var headers: [String: String]
    public var body: Data
    public init(status: Int, headers: [String: String] = [:], body: Data = Data()) {
        (self.status, self.headers, self.body) = (status, headers, body)
    }
}

/// Verbindung zum Server; Tests setzen einen eigenen ein.
public protocol HTTPTransport: Sendable {
    func send(_ request: HTTPRequest) async throws -> HTTPResponse
}

/// Verbindung ohne Cookies und Zwischenspeicher. Weiterleitungen folgt sie nicht: Ein Token soll nie zu einer anderen Adresse gelangen.
public final class URLSessionTransport: HTTPTransport {
    private let session: URLSession
    public init(timeout: TimeInterval = 30) {
        let c = URLSessionConfiguration.ephemeral
        c.httpShouldSetCookies = false
        c.httpCookieAcceptPolicy = .never
        c.httpCookieStorage = nil
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.timeoutIntervalForRequest = timeout
        session = URLSession(configuration: c, delegate: NoRedirects(), delegateQueue: nil)
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    public func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        var r = URLRequest(url: request.url)
        r.httpMethod = request.method
        for (name, value) in request.headers { r.setValue(value, forHTTPHeaderField: name) }
        let (data, response): (Data, URLResponse)
        switch request.body {
        case .data(let body):
            r.httpBody = body
            (data, response) = try await session.data(for: r)
        case .file(let url):
            (data, response) = try await session.upload(for: r, fromFile: url)
        case nil:
            (data, response) = try await session.data(for: r)
        }
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        var headers: [String: String] = [:]
        for (name, value) in http.allHeaderFields { headers["\(name)".lowercased()] = "\(value)" }
        return HTTPResponse(status: http.statusCode, headers: headers, body: data)
    }
}

/// Fehlerantwort des Servers mit übersetzter Meldung.
public struct ServerError: Error, Codable, Sendable, Equatable {
    public struct Detail: Codable, Sendable, Equatable { public var code: String; public var message: String; public var target: String? }
    public var status: Int
    public var code: String
    public var message: String
    public var details: [Detail]

    init(_ response: HTTPResponse) {
        struct Envelope: Decodable {
            struct Body: Decodable { var code: String?; var message: String?; var details: [Detail]? }
            var error: Body
        }
        let body = try? JSONDecoder().decode(Envelope.self, from: response.body).error
        status = response.status
        code = body?.code ?? "HTTP_\(response.status)"
        message = body?.message ?? ""
        details = body?.details ?? []
    }

    public init(status: Int, code: String, message: String = "") { (self.status, self.code, self.message, details) = (status, code, message, []) }
}

public enum ClientError: Error, Sendable, Equatable {
    /// keine Verbindung oder Zeitüberschreitung; der Vorgang bleibt vorgemerkt
    case offline
    /// Gerät getrennt oder Zugang gesperrt; eine neue Anmeldung ist nötig
    case signedOut
    case invalidResponse
}
