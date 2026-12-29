import Foundation
import NexoraCore
import Network
import UIKit

/// Druckt Bons: roh an einen Bondrucker im Netz (ESC/POS) oder über den Druckdialog des Systems.
enum BonPrinter {
    enum Failure: Error { case address, unreachable }

    /// „192.168.1.50“ oder „192.168.1.50:9100“
    static func endpoint(_ text: String) -> NWEndpoint? {
        let parts = text.trimmingCharacters(in: .whitespaces).split(separator: ":", omittingEmptySubsequences: false)
        guard (1...2).contains(parts.count), let host = parts.first, !host.isEmpty, let port = parts.count == 2 ? NWEndpoint.Port(String(parts[1])) : NWEndpoint.Port(rawValue: 9100) else { return nil }
        return .hostPort(host: NWEndpoint.Host(String(host)), port: port)
    }

    /// Fertig, wenn der Drucker alles angenommen hat; nach acht Sekunden gilt er als nicht erreichbar.
    static func send(_ data: Data, to address: String) async throws {
        guard let endpoint = endpoint(address) else { throw Failure.address }
        let options = NWProtocolTCP.Options()
        options.connectionTimeout = 6
        let connection = NWConnection(to: endpoint, using: NWParameters(tls: nil, tcp: options)), queue = DispatchQueue(label: "nexora.bon")
        let limit = Task {
            try await Task.sleep(for: .seconds(8))
            connection.cancel()
        }
        defer { limit.cancel(); connection.cancel() }
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
            let once = Once(done)
            connection.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    connection.send(content: data, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { error in once.finish(error == nil) })
                // Beim ersten Mal fragt iOS nach dem örtlichen Netz; bis zur Antwort bleibt der Zustand „waiting“
                case .failed, .cancelled: once.finish(false)
                default: break
                }
            }
            connection.start(queue: queue)
        }
    }
    /// Setzt genau einmal fort; alle Meldungen der Verbindung kommen auf derselben Warteschlange.
    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var waiting: CheckedContinuation<Void, any Error>?
        init(_ waiting: CheckedContinuation<Void, any Error>) { self.waiting = waiting }
        func finish(_ ok: Bool) {
            let next = lock.withLock { defer { waiting = nil }; return waiting }
            if ok { next?.resume() } else { next?.resume(throwing: Failure.unreachable) }
        }
    }

    @MainActor static func airPrint(_ pdf: Data, title: String) {
        let controller = UIPrintInteractionController.shared, info = UIPrintInfo.printInfo()
        info.jobName = title
        info.outputType = .grayscale
        controller.printInfo = info
        controller.printingItem = pdf
        controller.present(animated: true)
    }
}
