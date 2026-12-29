import Foundation

/// Kostenvoranschlag einer Reparatur, wie der Kunde ihn sieht. Interne Kosten sind nicht dabei.
public struct Estimate: Decodable, Sendable, Equatable, Identifiable {
    public struct Item: Decodable, Sendable, Equatable { public var name: String; public var description: String?; public var quantity: String; public var unit: String; public var net: String
        /// Artikelname mit dem Zusatz der Position
        public var title: String { [name, description ?? ""].filter { !$0.isEmpty }.joined(separator: ": ") }
    }
    public struct Link: Decodable, Sendable, Equatable { public var status: String; public var name: String; public var openedAt: Date?; public var expiresAt: Date }
    public struct Signed: Decodable, Sendable, Equatable { public var name: String; public var channel: String; public var at: Date }
    public struct Signing: Decodable, Sendable, Equatable { public var request: Link?; public var signed: Signed? }
    public var id: ObjectID; public var revision: Int; public var status: String; public var sha256: String; public var validUntil: String
    public var net: String; public var gross: String; public var items: [Item]; public var decidedBy: String?; public var signature: Signing
    public var isOpen: Bool { status == "sent" }
}

/// Alle Voranschläge einer Reparatur mit dem Vorschlag, wer unterschreibt
public struct Estimates: Decodable, Sendable, Equatable {
    public struct Signer: Decodable, Sendable, Equatable { public var name: String; public var email: String? }
    public var estimates: [Estimate]; public var signer: Signer; public var remoteSignature: Bool
    /// Änderungsstand der Reparatur, auf dem ein neuer Voranschlag aufbaut
    public var version: Int; public var status: String
    public var canIssue: Bool { !["registered", "ready", "handed_over", "closed", "cancelled"].contains(status) }
}

public struct SignatureLink: Decodable, Sendable, Equatable { public var url: URL; public var expiresAt: Date }

/// Eine Unterschrift bindet an genau das gezeigte Dokument. Sie geht deshalb sofort an den Server und wird nie vorgemerkt.
extension APIClient {
    public func estimates(of repair: ObjectID) async throws -> Estimates { try await get(Estimates.self, "/api/v1/repairs/\(repair)") }
    public func estimatePaper(_ id: ObjectID, signed: Bool = false) async throws -> Data { try await pdf("/api/v1/repair-estimates/\(id)/\(signed ? "signed.pdf" : "pdf")") }
    public func sign(_ estimate: Estimate, name: String, signature: Data) async throws {
        try await command("POST", "/api/v1/repair-estimates/\(estimate.id)/sign", ["name": .string(name), "signature": .string(try signature.signature()), "sha256": .string(estimate.sha256)])
    }
    /// Persönlicher Link zum Unterschreiben aus der Ferne; ein früherer wird ungültig.
    public func signatureLink(for estimate: Estimate, name: String) async throws -> SignatureLink {
        try await command(SignatureLink.self, "POST", "/api/v1/repair-estimates/\(estimate.id)/signature-request", ["name": .string(name)])
    }
}
