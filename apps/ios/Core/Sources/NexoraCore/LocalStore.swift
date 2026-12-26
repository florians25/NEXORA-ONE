import Foundation

/// Angemeldete Person in einem Betrieb. Daten verschiedener Anmeldungen liegen nie im selben Ordner.
public struct Account: Codable, Sendable, Equatable {
    public var userId: ObjectID; public var userName: String; public var email: String
    public var tenantId: ObjectID; public var tenantName: String; public var server: String
    var key: String { "\(tenantId)_\(userId)" }
}

/// Letzter bekannter Arbeitsstand mit Zeitpunkt des Abrufs
public struct StoredSnapshot: Codable, Sendable, Equatable {
    public var snapshot: Snapshot
    public var fetchedAt: Date
    var etag: String
    public var clock: ClockCheck?
}

/// Letzter bekannter Lagerbestand
public struct StoredStock: Codable, Sendable, Equatable { public var stock: StockCatalog; var etag: String }

/// Dateien der App. Jede Datei entsteht vollständig oder gar nicht; ein Absturz mitten im Schreiben hinterlässt keinen halben Vorgang.
/// Den Dateischutz des Systems (in der App: nur bei entsperrtem Gerät lesbar) geben die Schreiboptionen vor.
public final class LocalStore: @unchecked Sendable {
    // Alle Zugriffe laufen über den Aktor SyncEngine oder den Hauptthread; der Zustand selbst liegt nur auf der Platte
    let root: URL
    private let options: Data.WritingOptions
    private let prepare: @Sendable (URL) throws -> Void

    /// `prepare` erhält jeden neu angelegten Ordner, zum Beispiel für Dateischutz und den Ausschluss aus der Datensicherung.
    public init(root: URL, options: Data.WritingOptions = [.atomic], prepare: @escaping @Sendable (URL) throws -> Void = { _ in }) {
        (self.root, self.options, self.prepare) = (root, options.union(.atomic), prepare)
    }

    private var files: FileManager { .default }
    private func folder(_ account: Account, _ name: String? = nil) throws -> URL {
        var url = root.appendingPathComponent(account.key, isDirectory: true)
        if let name { url.appendPathComponent(name, isDirectory: true) }
        if !files.fileExists(atPath: url.path) {
            try files.createDirectory(at: url, withIntermediateDirectories: true)
            try prepare(url)
        }
        return url
    }
    private func write(_ value: some Encodable, to url: URL) throws { try Wire.encoder().encode(value).write(to: url, options: options) }
    private func read<T: Decodable>(_ type: T.Type, _ url: URL) throws -> T? {
        guard files.fileExists(atPath: url.path) else { return nil }
        return try Wire.decoder().decode(type, from: Data(contentsOf: url))
    }

    // ── Anmeldung ──
    private var accountFile: URL { root.appendingPathComponent("account.json") }
    func account() throws -> Account? { try read(Account.self, accountFile) }
    func save(_ account: Account) throws {
        if !files.fileExists(atPath: root.path) { try files.createDirectory(at: root, withIntermediateDirectories: true); try prepare(root) }
        try write(account, to: accountFile)
    }

    // ── Arbeitsstand ──
    /// Ein unlesbarer Stand zählt als fehlend: Er lässt sich jederzeit neu laden.
    func snapshot(_ account: Account) -> StoredSnapshot? { (try? folder(account)).flatMap { try? read(StoredSnapshot.self, $0.appendingPathComponent("snapshot.json")) } }
    func save(_ snapshot: StoredSnapshot, _ account: Account) throws { try write(snapshot, to: folder(account).appendingPathComponent("snapshot.json")) }

    func stock(_ account: Account) -> StoredStock? { (try? folder(account)).flatMap { try? read(StoredStock.self, $0.appendingPathComponent("stock.json")) } }
    func save(_ stock: StoredStock?, _ account: Account) throws {
        let url = try folder(account).appendingPathComponent("stock.json")
        if let stock { try write(stock, to: url) } else if files.fileExists(atPath: url.path) { try files.removeItem(at: url) }
    }

    // ── Warteschlange: je Vorgang eine Datei ──
    /// Unlesbare Vorgänge wandern beiseite und werden gemeldet, nie stillschweigend gelöscht.
    func operations(_ account: Account) throws -> (readable: [PendingOperation], damaged: Int) {
        let queue = try folder(account, "queue"), aside = try folder(account, "damaged")
        var found: [PendingOperation] = []
        for url in try files.contentsOfDirectory(at: queue, includingPropertiesForKeys: nil) where url.pathExtension == "json" {
            // Lesefehler (etwa bei gesperrtem Gerät) sind kein Schaden: dann insgesamt abbrechen statt wegräumen
            let data = try Data(contentsOf: url)
            if let operation = try? Wire.decoder().decode(PendingOperation.self, from: data) { found.append(operation) }
            else { try files.moveItem(at: url, to: aside.appendingPathComponent(url.lastPathComponent)) }
        }
        return (found.sorted { $0.sequence < $1.sequence }, try files.contentsOfDirectory(atPath: aside.path).count)
    }
    func save(_ operation: PendingOperation, _ account: Account) throws { try write(operation, to: folder(account, "queue").appendingPathComponent("\(operation.id).json")) }
    func remove(_ operation: PendingOperation, _ account: Account) throws {
        if let file = operation.file { try? files.removeItem(at: fileURL(file, account)) }
        let url = try folder(account, "queue").appendingPathComponent("\(operation.id).json")
        if files.fileExists(atPath: url.path) { try files.removeItem(at: url) }
    }

    // ── Fotos und Belege ──
    func fileURL(_ name: String, _ account: Account) throws -> URL { try folder(account, "files").appendingPathComponent(name) }
    func saveFile(_ data: Data, _ account: Account) throws -> String {
        // Die Endung bestimmt, als was der Server die Datei prüft
        let name = "\(PendingOperation.newID()).\(data.starts(with: Data("%PDF".utf8)) ? "pdf" : "jpg")"
        try data.write(to: fileURL(name, account), options: options)
        return name
    }

    // ── Entwürfe ──
    func drafts(_ account: Account) -> [String: String] { (try? folder(account)).flatMap { try? read([String: String].self, $0.appendingPathComponent("drafts.json")) } ?? [:] }
    func save(drafts: [String: String], _ account: Account) throws { try write(drafts, to: folder(account).appendingPathComponent("drafts.json")) }

    // ── Löschen ──
    /// Anmeldungen außer der genannten, mit der Zahl ihrer nicht übertragenen Vorgänge
    func others(than account: Account) throws -> [(folder: URL, pending: Int)] {
        guard files.fileExists(atPath: root.path) else { return [] }
        return try files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil).filter { $0.hasDirectoryPath && $0.lastPathComponent != account.key }.map { url in
            let queue = (try? files.contentsOfDirectory(at: url.appendingPathComponent("queue"), includingPropertiesForKeys: nil)) ?? []
            let open = queue.filter { file in (try? Wire.decoder().decode(PendingOperation.self, from: Data(contentsOf: file)))?.isDone != true }
            return (url, open.count)
        }
    }
    func erase(_ folder: URL) throws { try files.removeItem(at: folder) }
    /// Löscht alles, was die App auf dem Gerät gespeichert hat.
    func eraseAll() throws { if files.fileExists(atPath: root.path) { try files.removeItem(at: root) } }
}
