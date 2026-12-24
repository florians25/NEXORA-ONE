import Foundation
import Observation

/// Meldung an die Person: Textschlüssel der App oder bereits übersetzter Text des Servers.
public enum Notice: Sendable, Equatable {
    case key(String)
    case count(String, Int)
    case server(String)

    public init(_ error: any Error) {
        switch error {
        case let e as ServerError: self = e.message.isEmpty ? .key("error.server") : .server(([e.message] + e.details.map(\.message)).joined(separator: " "))
        case ClientError.offline: self = .key("error.offline")
        case ClientError.signedOut: self = .key("error.signedOut")
        case ClientError.invalidResponse: self = .key("error.invalidResponse")
        case SignInError.invalidServer: self = .key("error.invalidServer")
        case SignInError.unknownServer: self = .key("error.unknownServer")
        case SignInError.denied: self = .key("error.denied")
        case SignInError.mismatch: self = .key("error.mismatch")
        case SignInError.rejected: self = .key("error.rejected")
        case SignInError.foreignOperations(let n): self = .count("error.foreignOperations", n)
        case InputError.required: self = .key("error.required")
        case InputError.quantity: self = .key("error.quantity")
        case InputError.serialCount: self = .key("error.serialCount")
        case InputError.serialRepeated: self = .key("error.serialRepeated")
        case InputError.checklistOpen(let n): self = .count("error.checklistOpen", n)
        case InputError.transition: self = .key("error.transition")
        case InputError.noTimer, InputError.timerActive: self = .key("error.noTimer")
        case InputError.timerOrder: self = .key("error.timerOrder")
        case InputError.range: self = .key("error.range")
        case InputError.tooLarge: self = .key("error.tooLarge")
        case InputError.needsSync: self = .key("error.needsSync")
        case InputError.forbidden: self = .key("error.forbidden")
        case InputError.notFound, InputError.notLoaded: self = .key("error.notFound")
        default: self = .key("error.storage")
        }
    }
    /// Alle Schlüssel für die Prüfung der Übersetzungen
    public static let keys = [
        "error.server", "error.offline", "error.signedOut", "error.invalidResponse", "error.invalidServer", "error.unknownServer", "error.denied", "error.mismatch", "error.rejected", "error.foreignOperations", "error.required", "error.quantity",
        "error.serialCount", "error.serialRepeated", "error.checklistOpen", "error.transition", "error.noTimer", "error.timerOrder", "error.range", "error.tooLarge", "error.needsSync", "error.forbidden", "error.notFound", "error.storage",
    ]
}

/// Zustand der Oberfläche. Ansichten lesen hier und rufen Befehle auf; Regeln stehen in `Workspace` und `SyncEngine`.
@MainActor @Observable
public final class AppModel {
    public enum Phase: Equatable { case loading, signedOut, signedIn(Account) }

    public private(set) var phase: Phase = .loading
    public private(set) var state = SyncState() { didSet { workspace = state.workspace } }
    public private(set) var workspace: Workspace?
    public private(set) var drafts: [String: String] = [:]
    public private(set) var isSigningIn = false
    /// Nicht übertragene Vorgänge einer anderen Person verhindern die Anmeldung, bis sie ausdrücklich verworfen werden
    public private(set) var foreignOperations: Int?
    public var notice: Notice?
    /// Ziel einer angetippten Mitteilung
    public var openTicket: ObjectID?

    @ObservationIgnored private let session: Session
    @ObservationIgnored private var engine: SyncEngine?
    @ObservationIgnored private var listener: Task<Void, Never>?
    @ObservationIgnored private var retry: Task<Void, Never>?
    @ObservationIgnored private var draftSaver: Task<Void, Never>?
    @ObservationIgnored private var discardForeign = false
    @ObservationIgnored private let now: @Sendable () -> Date
    public var api: APIClient { session.api }

    public init(session: Session, now: @escaping @Sendable () -> Date = { Date() }) { (self.session, self.now) = (session, now) }

    public func start() async {
        guard phase == .loading else { return }
        notice = nil
        do {
            if let (account, engine) = try await session.restore() { await attach(account, engine) } else { phase = .signedOut }
        } catch {
            // Zum Beispiel vor dem ersten Entsperren: Daten sind da, aber noch nicht lesbar. Der nächste Aufruf versucht es erneut.
            notice = Notice(error)
        }
    }

    private func attach(_ account: Account, _ engine: SyncEngine) async {
        self.engine = engine
        state = await engine.current()
        drafts = await session.drafts()
        phase = .signedIn(account)
        listener?.cancel()
        listener = Task { [weak self] in
            for await state in engine.updates { self?.receive(state) }
        }
    }
    private func receive(_ new: SyncState) {
        state = new
        // Entwürfe wandern mit, sobald ein ohne Verbindung angelegtes Objekt seine endgültige Kennung hat
        for (key, text) in drafts {
            guard let start = key.range(of: "@id:")?.lowerBound else { continue }
            let id = String(key[start...]), resolved = new.resolve(id)
            if resolved != id { drafts[key] = nil; setDraft(key[..<start] + resolved, text) }
        }
        retry?.cancel()
        guard let next = new.nextAttemptAt, new.phase != .syncing else { return }
        let wait = max(1, next.timeIntervalSince(now()))
        retry = Task { [weak self] in
            guard (try? await Task.sleep(for: .seconds(wait))) != nil else { return }
            await self?.sync()
        }
    }

    // ── Anmeldung ──
    /// `authenticate` öffnet das Browserfenster des Systems und liefert den Rücksprung; nil heißt abgebrochen.
    public func signIn(_ request: AuthorizationRequest, authenticate: @MainActor (URL) async throws -> URL?) async {
        guard !isSigningIn else { return }
        isSigningIn = true
        notice = nil
        defer { isSigningIn = false }
        do {
            try await session.check(request.server)
            guard let callback = try await authenticate(request.url) else { return }
            let (account, engine) = try await session.signIn(request, callback: callback, discardForeign: discardForeign)
            (discardForeign, foreignOperations) = (false, nil)
            await attach(account, engine)
            await sync()
        } catch SignInError.foreignOperations(let count) { foreignOperations = count }
        catch { notice = Notice(error) }
    }
    /// Die nächste Anmeldung löscht die Vorgänge der vorigen Person.
    public func allowDiscardingForeign(_ allowed: Bool) { (discardForeign, foreignOperations) = (allowed, nil) }

    public func signOut() async {
        retry?.cancel()
        draftSaver?.cancel()
        do {
            let summary = try await session.signOut()
            if !summary.revoked { notice = .key("signOut.notRevoked") }
        } catch { notice = Notice(error) }
        listener?.cancel()
        (engine, state, drafts, openTicket) = (nil, SyncState(), [:], nil)
        phase = .signedOut
    }

    // ── Abgleich ──
    public func sync() async { await engine?.sync() }

    /// Merkt Vorgänge vor und überträgt sie im Hintergrund. nil und eine Meldung, wenn die Eingabe nicht passt.
    @discardableResult
    public func perform(_ build: @Sendable (Workspace, Date) throws -> [PendingOperation]) async -> [PendingOperation]? {
        guard let engine else { return nil }
        let now = now()
        do {
            let new = try await engine.capture { try build($0, now) }
            state = await engine.current()
            Task { await engine.sync() }
            return new
        } catch { notice = Notice(error); return nil }
    }
    @discardableResult
    public func perform(_ build: @Sendable (Workspace, Date) throws -> PendingOperation) async -> PendingOperation? {
        await perform { w, now in [try build(w, now)] }?.first
    }
    /// Wie `perform`, wartet aber auf die Übertragung. Für Schritte, die eine Antwort des Servers brauchen.
    public func performAndWait(_ build: @Sendable (Workspace, Date) throws -> PendingOperation) async -> Bool {
        guard let new = await perform(build) else { return false }
        await sync()
        if let engine { state = await engine.current() }
        guard let left = state.operations.first(where: { $0.id == new.id }), !left.isDone else { return true }
        switch left.status {
        case .rejected(_, let message): notice = message.isEmpty ? .key("error.server") : .server(message)
        default: notice = .key("error.offline")
        }
        return false
    }

    /// Schritt, der eine Verbindung braucht. false und eine Meldung, wenn er scheitert.
    public func attempt(_ work: @MainActor () async throws -> Void) async -> Bool {
        do {
            try await work()
            notice = nil
            return true
        } catch is CancellationError { return false } catch { notice = Notice(error); return false }
    }

    public func addPhoto(_ object: Photo.Object, id: ObjectID, title: String, jpeg: Data) async -> Bool {
        guard let engine else { return false }
        do {
            let file = try await engine.saveFile(jpeg)
            return await perform { w, now in try w.photo(object, id: id, title: title, file: file, at: now) } != nil
        } catch { notice = Notice(error); return false }
    }

    // ── Entscheidungen ──
    private func decide(_ action: (SyncEngine) async throws -> Void) async {
        guard let engine else { return }
        do { try await action(engine) } catch { notice = Notice(error) }
        state = await engine.current()
        await engine.sync()
    }
    public func keepMine(_ operation: PendingOperation) async { await decide { try await $0.keepMine(operation.id) } }
    public func keepTheirs(_ operation: PendingOperation) async { await decide { try await $0.keepTheirs(operation.id) } }
    public func retry(_ operation: PendingOperation) async { await decide { try await $0.retry(operation.id) } }
    public func discard(_ operation: PendingOperation) async { await decide { _ = try await $0.discard(operation.id) } }
    public func followers(of operation: PendingOperation) -> Int { state.operations.filter { !$0.isDone && $0.id != operation.id && SyncState.follows($0, operation.id, in: state.operations) }.count }
    /// Trägt einen abgelehnten Timer als manuelle Zeit nach. Erst wenn die neue Zeit gesichert ist, verschwindet der alte Vorgang.
    public func recover(_ operation: PendingOperation, as time: ManualTime) async -> Bool {
        guard await perform({ w, now in try w.manualTime(order: time.orderId, ticket: time.taskId, activity: time.activityTypeId, segments: time.segments, description: time.description, internalNote: time.internalNote, at: now) }) != nil else { return false }
        await discard(operation)
        return true
    }

    // ── Entwürfe ──
    public func draft(_ key: String) -> String { drafts[key] ?? "" }
    /// Sichert Eingaben kurz nach dem Tippen, damit weder Absturz noch Sperre sie kosten.
    public func setDraft(_ key: String, _ text: String) {
        drafts[key] = text.isEmpty ? nil : text
        draftSaver?.cancel()
        let copy = drafts
        draftSaver = Task { [session] in
            guard (try? await Task.sleep(for: .milliseconds(400))) != nil else { return }
            await session.save(drafts: copy)
        }
    }
    /// Zählt für die Inventur; Scans ohne Verbindung liegen bei den Entwürfen und überstehen einen Neustart.
    public func countModel(_ id: ObjectID) -> CountModel {
        let key = CountModel.draftKey(id)
        return CountModel(id: id, api: api, saved: draft(key)) { [weak self] in self?.setDraft(key, $0) }
    }
    /// Inventur-Scans, die der Server noch nicht hat oder über die noch zu entscheiden ist
    public var waitingScans: Int { drafts.filter { $0.key.hasPrefix(CountModel.draftKey("")) }.reduce(0) { $0 + CountModel.waiting(in: $1.value) } }
    /// Sofort sichern, bevor die App in den Hintergrund geht
    public func flushDrafts() async {
        draftSaver?.cancel()
        if case .signedIn = phase { await session.save(drafts: drafts) }
    }
}
