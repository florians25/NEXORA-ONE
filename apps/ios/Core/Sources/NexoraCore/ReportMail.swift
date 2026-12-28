import Foundation

/// Bereits versandte Leistungsnachweise eines Auftrags und die vorgeschlagene Adresse
public struct ReportMails: Decodable, Sendable, Equatable {
    public struct Entry: Decodable, Sendable, Equatable, Identifiable {
        public var id: ObjectID; public var reportId: ObjectID; public var recipient: String; public var status: String; public var createdAt: Date
        /// Meldung des Empfängerservers, falls die Nachricht zurückkam
        public var bounce: String?
        public var state: State {
            if bounce == "failed" { return .returned }
            return State(rawValue: status) ?? .queued
        }
    }
    public enum State: String, Sendable { case queued, sent, recorded, failed, suppressed, returned }
    public var recipient: String; public var value: [Entry]
}

/// Den Versand übernimmt der Server: mit seiner Vorlage, seinem Absender und genau der festgeschriebenen Fassung. Er braucht deshalb eine Verbindung und wird nie vorgemerkt.
extension APIClient {
    public func reportMails(order: ObjectID) async throws -> ReportMails { try await get(ReportMails.self, "/api/v1/service-orders/\(order)/report-mails") }
    /// `operation` bleibt bei einer Wiederholung gleich; der Server sendet je Vorgang nur einmal.
    public func mailReport(_ report: ObjectID, to recipient: String, message: String, operation: UUID, evenIfUndeliverable: Bool = false) async throws -> ReportMails.State {
        struct Answer: Decodable { var status: String }
        var body: [String: JSONValue] = ["operationId": .string(operation.uuidString.lowercased()), "recipient": .string(recipient.trimmingCharacters(in: .whitespacesAndNewlines)), "message": .string(message)]
        if evenIfUndeliverable { body["confirmUndeliverable"] = .bool(true) }
        return ReportMails.State(rawValue: try await command(Answer.self, "POST", "/api/v1/service-reports/\(report)/mail", .object(body)).status) ?? .queued
    }
}

extension ServerError {
    /// An diese Adresse kam zuletzt eine Nachricht zurück; senden nur nach Rückfrage.
    public var isUndeliverableAddress: Bool { code == "MAIL_UNDELIVERABLE" }
}
