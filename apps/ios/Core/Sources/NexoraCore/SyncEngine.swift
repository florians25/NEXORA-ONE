import Foundation

public struct SyncState: Sendable, Equatable {
    public enum Phase: Sendable, Equatable { case idle, syncing, offline, signedOut, failed(String) }
    public var phase: Phase = .idle
    public var operations: [PendingOperation] = []
    public var stored: StoredSnapshot?
    /// Lagerbestand zum Nachschlagen; fehlt ohne das Recht dazu
    public var stock: StoredStock?
    public var damaged = 0
    public var nextAttemptAt: Date?
    /// Ergebnisse seit dem Start: Eine offene Ansicht findet ihr Objekt auch nach der Übertragung wieder.
    var results: [String: OperationResult] = [:]

    /// Endgültige Kennung, sobald der Server sie vergeben hat
    public func resolve(_ id: ObjectID) -> ObjectID { Reference.operation(in: id).flatMap { results[$0]?.id } ?? id }
    public var workspace: Workspace? { stored.map { Workspace($0.snapshot, stock: stock?.stock, state: self) } }

    public var open: [PendingOperation] { operations.filter { !$0.isDone } }
    public var decisions: [PendingOperation] { operations.filter(\.needsDecision) }
    /// Vorgänge, die auf eine Entscheidung zu einem anderen warten
    public func isBlocked(_ operation: PendingOperation) -> Bool {
        operation.status == .waiting && operations.contains { other in other.needsDecision && Self.follows(operation, other.id, in: operations) }
    }
    static func follows(_ operation: PendingOperation, _ id: String, in all: [PendingOperation]) -> Bool {
        if operation.depends(on: id) { return true }
        return all.contains { $0.id != operation.id && $0.sequence < operation.sequence && operation.depends(on: $0.id) && follows($0, id, in: all) }
    }
}

/// Überträgt vorgemerkte Vorgänge der Reihe nach und lädt danach den Arbeitsstand.
/// Jeder Schritt steht vor dem Senden auf der Platte; nach einem Abbruch wiederholt die App dieselbe Vorgangs-UUID.
public actor SyncEngine {
    private let api: APIClient
    private let store: LocalStore
    private let account: Account
    private let now: @Sendable () -> Date
    /// Streuung der Wartezeit, damit nach einer Störung nicht alle Geräte gleichzeitig kommen
    private let jitter: @Sendable () -> Double
    private var state = SyncState()
    private var running: Task<Void, Never>?
    private var closed = false
    private let continuation: AsyncStream<SyncState>.Continuation
    /// Neuester Stand für die Oberfläche; Zwischenstände dürfen entfallen
    public nonisolated let updates: AsyncStream<SyncState>

    init(api: APIClient, store: LocalStore, account: Account, now: @escaping @Sendable () -> Date, jitter: @escaping @Sendable () -> Double = { Double.random(in: 0.8...1.2) }) throws {
        (self.api, self.store, self.account, self.now, self.jitter) = (api, store, account, now, jitter)
        (updates, continuation) = AsyncStream.makeStream(of: SyncState.self, bufferingPolicy: .bufferingNewest(1))
        let loaded = try store.operations(account)
        state.operations = loaded.readable
        state.damaged = loaded.damaged
        state.stored = store.snapshot(account)
        state.stock = store.stock(account)
        for operation in loaded.readable { if let result = operation.result { state.results[operation.id] = result } }
        continuation.yield(state)
    }

    public func current() -> SyncState { state }
    private func publish() { continuation.yield(state) }

    // ── Warteschlange ──
    /// Merkt Vorgänge vor. Erst wenn sie sicher auf der Platte liegen, gelten sie als erfasst.
    /// `build` läuft im Aktor auf dem allerneuesten Stand, nicht auf dem, den die Oberfläche gerade zeigt.
    @discardableResult
    public func capture(_ build: @Sendable (Workspace) throws -> [PendingOperation]) throws -> [PendingOperation] {
        guard let workspace = state.workspace else { throw InputError.notLoaded }
        let new = try build(workspace)
        try enqueue(new)
        return new
    }

    func enqueue(_ new: [PendingOperation]) throws {
        guard !closed else { throw ClientError.signedOut }
        var next = (state.operations.map(\.sequence).max() ?? 0) + 1
        for var operation in new {
            operation.sequence = next
            next += 1
            // Ist die Vorarbeit schon übertragen, gleich das Ergebnis einsetzen
            for (id, result) in state.results where operation.depends(on: id) { operation = operation.resolving(id, with: result) }
            try store.save(operation, account)
            state.operations.append(operation)
        }
        publish()
    }

    func saveFile(_ data: Data) throws -> String { try store.saveFile(data, account) }

    /// Verwirft einen Vorgang und alles, was auf ihm aufbaut. Liefert die Kennungen der verworfenen Vorgänge.
    @discardableResult
    public func discard(_ id: String) throws -> [String] {
        let all = state.operations
        let gone = all.filter { !$0.isDone && ($0.id == id || SyncState.follows($0, id, in: all)) }
        for operation in gone.reversed() { try store.remove(operation, account) }
        state.operations.removeAll { o in gone.contains { $0.id == o.id } }
        publish()
        return gone.map(\.id)
    }
    /// Was `discard` verwerfen würde, für die Rückfrage
    public func followers(of id: String) -> [PendingOperation] { state.operations.filter { !$0.isDone && $0.id != id && SyncState.follows($0, id, in: state.operations) } }

    public func retry(_ id: String) throws {
        try update(id) { $0.status = .waiting; $0.nextAttemptAt = nil }
    }

    /// Entscheidung im Konfliktdialog: eigene Eingabe auf den gezeigten fremden Stand setzen. Ändert ihn inzwischen wieder jemand, fragt die App erneut.
    public func keepMine(_ id: String) throws {
        try update(id) { operation in
            guard case .conflict(let conflict) = operation.status else { return }
            for field in conflict.fields { operation.concurrency?.baseline[field.name] = field.theirs }
            Self.rebase(&operation, etag: conflict.etag)
            operation.status = .waiting
            operation.nextAttemptAt = nil
        }
    }
    /// Fremden Stand übernehmen; nur die eigene Eingabe entfällt. Betrifft ein späterer Vorgang dieselbe Angabe, fragt die App auch dort.
    public func keepTheirs(_ id: String) throws {
        guard let operation = state.operations.first(where: { $0.id == id }), case .conflict = operation.status else { return }
        try finish(operation, OperationResult(id: operation.concurrency?.id, etag: Self.seen(operation)))
    }

    private static func rebase(_ operation: inout PendingOperation, etag: String) {
        guard case .command(var command) = operation.request else { return }
        operation.seenEtag = operation.seenEtag ?? command.ifMatch
        command.ifMatch = etag
        operation.request = .command(command)
    }
    /// Der Server kennt fremde Änderungen, die hier noch niemand gesehen hat: Folgevorgänge behalten den alten Stand und werden selbst verglichen.
    private static func seen(_ operation: PendingOperation) -> String? {
        if case .command(let command) = operation.request { operation.seenEtag ?? command.ifMatch } else { nil }
    }
    private func update(_ id: String, _ change: (inout PendingOperation) -> Void) throws {
        guard let index = state.operations.firstIndex(where: { $0.id == id }) else { return }
        var operation = state.operations[index]
        change(&operation)
        try store.save(operation, account)
        state.operations[index] = operation
        publish()
    }
    /// Reihenfolge zählt: erst die Folgevorgänge, dann der Vermerk. Bricht es dazwischen ab, liefert die Wiederholung dasselbe Ergebnis.
    private func finish(_ operation: PendingOperation, _ received: OperationResult) throws {
        var result = received
        if let seen = operation.seenEtag { result.etag = seen }
        for other in state.operations where other.id != operation.id && other.depends(on: operation.id) {
            let next = other.resolving(operation.id, with: result)
            try update(other.id) { $0 = next }
        }
        state.results[operation.id] = result
        try update(operation.id) { $0.status = .done(result); $0.nextAttemptAt = nil }
    }

    // ── Übertragung ──
    /// Überträgt und lädt neu. Läuft schon ein Abgleich, wartet der Aufruf auf dessen Ende und startet einen weiteren, falls inzwischen etwas hinzukam.
    public func sync() async {
        while let task = running {
            await task.value
            // Der gerade beendete Abgleich hat vielleicht schon alles mitgenommen
            guard !closed, state.phase == .idle, state.operations.contains(where: isReady) else { return }
        }
        guard !closed else { return }
        // Startet erst, wenn dieser Aufruf wartet; `running` ist dann gesetzt
        let task = Task { await self.work(); self.running = nil }
        running = task
        await task.value
    }

    /// Hält an, bevor die Daten gelöscht werden; ein laufender Schritt endet noch.
    func close() async {
        closed = true
        if let running { await running.value }
        continuation.finish()
    }

    private func isReady(_ operation: PendingOperation) -> Bool {
        guard operation.status == .waiting, operation.nextAttemptAt.map({ $0 <= now() }) ?? true, !operation.hasOpenReferences else { return false }
        return !state.operations.contains { !$0.isDone && operation.dependsOn.contains($0.id) }
    }

    private func work() async {
        state.phase = .syncing
        publish()
        do {
            while !closed, let next = state.operations.first(where: isReady) { try await transmit(next) }
            if !closed { try await reload() }
            state.phase = .idle
        } catch ClientError.offline { state.phase = .offline }
        catch ClientError.signedOut { state.phase = .signedOut }
        catch let error as ServerError { state.phase = .failed(error.message.isEmpty ? error.code : error.message) }
        catch { state.phase = .failed("STORAGE") }
        state.nextAttemptAt = state.operations.filter { $0.status == .waiting }.compactMap(\.nextAttemptAt).min()
        publish()
    }

    private func transmit(_ operation: PendingOperation) async throws {
        let call = operation.call
        var headers = ["content-type": "application/json"], body: HTTPRequest.Body?
        if let file = call.file {
            let url = try store.fileURL(file, account)
            guard FileManager.default.fileExists(atPath: url.path) else { try reject(operation, "FILE_MISSING", ""); return }
            headers = ["content-type": "application/octet-stream"]
            body = .file(url)
        } else if let json = call.json { body = .data(try Wire.encoder().encode(json)) }

        let response = try await api.send("POST", call.path, query: call.query, headers: headers, body: body)
        // Während der Übertragung verworfen oder abgemeldet: nichts mehr eintragen
        guard state.operations.contains(where: { $0.id == operation.id }) else { return }
        switch response.status {
        case 200..<300: try finish(operation, (try? operation.result(from: response)) ?? OperationResult())
        case 401: throw ClientError.signedOut
        case 412: try await reconcile(operation, ServerError(response))
        case 408, 425, 429, 500...: try postpone(operation, retryAfter: response.headers["retry-after"].flatMap(TimeInterval.init))
        default:
            let error = ServerError(response)
            try reject(operation, error.code, ([error.message] + error.details.map(\.message)).filter { !$0.isEmpty }.joined(separator: " "))
        }
    }

    private func reject(_ operation: PendingOperation, _ code: String, _ message: String) throws {
        try update(operation.id) { $0.status = .rejected(code: code, message: message); $0.attempts += 1 }
    }
    /// 4 s, 8 s, 16 s … höchstens 15 Minuten, oder was der Server verlangt
    private func postpone(_ operation: PendingOperation, retryAfter: TimeInterval?) throws {
        let wait = max(retryAfter ?? 0, min(4 * pow(2, Double(min(operation.attempts, 10))), 900) * jitter())
        try update(operation.id) { $0.attempts += 1; $0.nextAttemptAt = now().addingTimeInterval(wait) }
    }

    /// Der Server kennt einen neueren Stand. Nur wenn die Felder dieses Vorgangs unverändert sind, geht er mit dem neuen Stand noch einmal hinaus.
    private func reconcile(_ operation: PendingOperation, _ error: ServerError) async throws {
        guard let concurrency = operation.concurrency else { try reject(operation, error.code, error.message); return }
        let response = try await api.checked("GET", concurrency.path)
        guard case .object(let theirs)? = try? Wire.decoder().decode(JSONValue.self, from: response.body), let etag = theirs["@odata.etag"]?.stringValue ?? response.headers["etag"] else { throw ClientError.invalidResponse }
        // Zweimal hintereinander derselbe Stand abgelehnt: nicht endlos kreisen
        if case .command(let command) = operation.request, command.ifMatch == etag { try postpone(operation, retryAfter: nil); return }
        let value = { (name: String) in theirs[name] ?? .null }

        if let text = concurrency.appended, let name = concurrency.mine.keys.first {
            try update(operation.id) { next in
                let joined = JSONValue.string(Self.append(text, to: value(name).stringValue ?? ""))
                next.concurrency?.baseline[name] = value(name)
                next.concurrency?.mine[name] = joined
                if case .command(var command) = next.request { command.data[name] = joined; next.request = .command(command) }
                Self.rebase(&next, etag: etag)
            }
        } else if case .command(let command) = operation.request, command.action == .handOverRepair, value("status") != concurrency.baseline["status"] {
            // Übergeben hat schon jemand anders: Die eigene Unterschrift soll nicht unbemerkt entfallen
            try reject(operation, error.code, error.message)
        } else if !concurrency.mine.isEmpty, concurrency.mine.allSatisfy({ Self.same($0.key, value($0.key), $0.value) }) {
            try finish(operation, OperationResult(id: concurrency.id, etag: Self.seen(operation))) // dort steht bereits genau das
        } else if concurrency.baseline.allSatisfy({ Self.same($0.key, value($0.key), $0.value) }) {
            try update(operation.id) { Self.rebase(&$0, etag: etag) }
        } else if concurrency.mine.isEmpty { try reject(operation, error.code, error.message) }
        else {
            let fields = concurrency.mine.keys.sorted().map { Conflict.Field(name: $0, before: concurrency.baseline[$0] ?? .null, mine: concurrency.mine[$0]!, theirs: value($0)) }
            try update(operation.id) { $0.status = .conflict(Conflict(fields: fields, etag: etag)) }
        }
    }
    /// Zahlen vergleicht die App als Zahl: Der Server schreibt „99.5“ als „99.50“.
    private static func same(_ name: String, _ a: JSONValue, _ b: JSONValue) -> Bool {
        if ["budgetLimit", "measured"].contains(name), let a = a.stringValue.flatMap(Quantity.decimal), let b = b.stringValue.flatMap(Quantity.decimal) { return a == b }
        return a == b
    }
    static func append(_ text: String, to old: String) -> String { old.isEmpty ? text : "\(old)\n\(text)" }

    private func reload() async throws {
        let settled = Set(state.operations.filter(\.isDone).map(\.id)) // was jetzt übertragen ist, enthält der neue Stand
        let (snapshot, clock) = try await fetch(Snapshot.self, "/api/v1/mobile/snapshot", etag: state.stored?.etag)
        guard var stored = snapshot.map({ StoredSnapshot(snapshot: $0.value, fetchedAt: now(), etag: $0.etag, clock: nil) }) ?? state.stored else { throw ClientError.invalidResponse }
        (stored.fetchedAt, stored.clock) = (Wire.rounded(now()), clock)
        // Beide Stände gehören zusammen: Erst wenn auch der Bestand da ist, entfallen die eingerechneten Vorgänge
        var stock = state.stock
        if stored.snapshot.may("stock.read") {
            if let new = try await fetch(StockCatalog.self, "/api/v1/mobile/stock", etag: stock?.etag).new { stock = StoredStock(stock: new.value, etag: new.etag) }
        } else { stock = nil }
        guard !closed else { return }
        if stock != state.stock { try store.save(stock, account) }
        try store.save(stored, account)
        (state.stored, state.stock) = (stored, stock)
        for operation in state.operations where settled.contains(operation.id) { try store.remove(operation, account) }
        state.operations.removeAll { settled.contains($0.id) }
    }
    /// `new` fehlt, wenn sich seit dem genannten Stand nichts geändert hat.
    private func fetch<T: Decodable>(_ type: T.Type, _ path: String, etag: String?) async throws -> (new: (value: T, etag: String)?, clock: ClockCheck?) {
        let response = try await api.send("GET", path, headers: etag.map { ["if-none-match": $0] } ?? [:])
        let clock = response.headers["x-server-time"].flatMap(Wire.date).map { ClockCheck(server: $0, device: now()) }
        switch response.status {
        case 304: return (nil, clock)
        case 200:
            guard let value = try? Wire.decoder().decode(type, from: response.body) else { throw ClientError.invalidResponse }
            return ((value, response.headers["etag"] ?? ""), clock)
        case 401: throw ClientError.signedOut
        case 500..., 429: throw ClientError.offline
        default: throw ServerError(response)
        }
    }
}
