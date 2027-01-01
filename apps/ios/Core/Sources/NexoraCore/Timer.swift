import Foundation

public enum TimeKind: String, Codable, Sendable, CaseIterable { case work, travel }

/// Laufender Timer. Die Dauer ergibt sich immer aus Zeitpunkten: Es zählt nichts im Hintergrund mit,
/// deshalb stimmt sie auch nach Neustart, Sperrbildschirm oder Tagen ohne Verbindung.
public struct RunningTimer: Codable, Sendable, Equatable {
    /// Kennung der Buchung, oder Verweis auf den noch nicht übertragenen Start
    public var id: ObjectID
    public var orderId: ObjectID?
    public var taskId: ObjectID?
    public var activityTypeId: ObjectID
    public var kind: TimeKind
    public var paused: Bool
    /// Beginn des laufenden Abschnitts (Arbeit, Fahrt oder Pause)
    public var segmentStartedAt: Date
    /// Summen der abgeschlossenen Abschnitte
    public var workedSeconds: Int
    public var pausedSeconds: Int

    /// Arbeits- und Fahrtzeit bis `now`; nie negativ, auch wenn die Uhr zurückgestellt wurde.
    public func worked(at now: Date) -> TimeInterval { TimeInterval(workedSeconds) + (paused ? 0 : open(at: now)) }
    public func pause(at now: Date) -> TimeInterval { TimeInterval(pausedSeconds) + (paused ? open(at: now) : 0) }
    /// Beginn der ganzen Buchung, vor allen Wechseln und Pausen
    public var startedAt: Date { segmentStartedAt.addingTimeInterval(-TimeInterval(workedSeconds + pausedSeconds)) }
    private func open(at now: Date) -> TimeInterval { max(0, now.timeIntervalSince(segmentStartedAt)) }

    /// Nach zehn Stunden im selben Abschnitt fragt die App nach dem tatsächlichen Ende.
    public func looksForgotten(at now: Date) -> Bool { open(at: now) > 10 * 3600 }

    /// Setzt einen Befehl auf diesen Stand um. Beide Seiten eines Wechsels tragen denselben Zeitpunkt.
    static func applying(_ command: TimerCommand, createdID: ObjectID, to current: RunningTimer?) -> RunningTimer? {
        let at = command.occurredAt
        func fresh() -> RunningTimer? {
            guard let activity = command.activityTypeId else { return current }
            return RunningTimer(id: createdID, orderId: command.orderId, taskId: command.taskId, activityTypeId: activity, kind: command.kind ?? .work, paused: false, segmentStartedAt: at, workedSeconds: 0, pausedSeconds: 0)
        }
        if command.action == .start { return current ?? fresh() }
        guard var next = current else { return nil }
        let open = Int(max(0, at.timeIntervalSince(next.segmentStartedAt)))
        switch command.action {
        case .start: return next
        case .stop: return nil
        case .pause, .resume:
            guard next.paused == (command.action == .resume) else { return next }
            if next.paused { next.pausedSeconds += open } else { next.workedSeconds += open }
            next.paused.toggle()
            next.segmentStartedAt = at
            return next
        case .switch:
            guard command.orderId == next.orderId, command.taskId == next.taskId, command.activityTypeId == next.activityTypeId else { return fresh() }
            // Nur Fahrt ↔ Arbeit: dieselbe Buchung läuft weiter
            if next.paused { next.pausedSeconds += open } else { next.workedSeconds += open }
            (next.kind, next.paused, next.segmentStartedAt) = (command.kind ?? .work, false, at)
            return next
        }
    }
}

public struct TimerCommand: Codable, Sendable, Equatable {
    public enum Action: String, Codable, Sendable { case start, pause, resume, stop, `switch` }
    public var action: Action
    public var occurredAt: Date
    /// Timer, den die Person gesehen hat; ein anderer wird nie angehalten
    public var entryId: ObjectID?
    public var orderId: ObjectID?
    public var taskId: ObjectID?
    public var activityTypeId: ObjectID?
    public var kind: TimeKind?
    public var description: String?
    public var internalNote: String?
}

public struct TimeSpan: Codable, Sendable, Equatable {
    public enum Kind: String, Codable, Sendable { case work, travel, `break` }
    public var kind: Kind; public var startedAt: Date; public var endedAt: Date
    public init(kind: Kind, startedAt: Date, endedAt: Date) { (self.kind, self.startedAt, self.endedAt) = (kind, startedAt, endedAt) }
}

public enum TimeText {
    /// „1:05“ oder mit Sekunden „1:05:09“
    public static func clock(_ seconds: TimeInterval, showsSeconds: Bool = false) -> String {
        let total = max(0, Int(seconds)), two = { (n: Int) in n < 10 ? "0\(n)" : "\(n)" }
        return "\(total / 3600):\(two(total / 60 % 60))" + (showsSeconds ? ":\(two(total % 60))" : "")
    }
}

/// Abweichung der Geräteuhr. Der Server lehnt Zeitpunkte ab, die mehr als zwei Minuten in der Zukunft liegen;
/// die App warnt vorher, verändert den erfassten Zeitpunkt aber nie von selbst.
public struct ClockCheck: Codable, Sendable, Equatable {
    public var offset: TimeInterval
    public init(server: Date, device: Date) { offset = device.timeIntervalSince(server) }
    public var isUnreliable: Bool { abs(offset) > 120 }
}
