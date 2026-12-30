import Foundation

public enum InputError: Error, Sendable, Equatable {
    case notLoaded, notFound, forbidden
    case required(String)
    case quantity, serialCount, serialRepeated
    case checklistOpen(Int)
    case transition
    /// Freigabe des Kunden fehlt oder reicht nicht mehr
    case notAuthorised, overBudget
    case timerActive, noTimer, timerOrder
    case range, tooLarge
    /// Rückgabe oder Nachweis braucht erst die Übertragung
    case needsSync
    /// Jemand anders hat inzwischen weitergezählt
    case countChanged
    /// Kommissionierung: noch nichts zusammengestellt
    case nothingPicked
}

/// Arbeitsstand mit eingerechneten vorgemerkten Vorgängen: So sieht die Person ihre Eingaben sofort, auch ohne Verbindung.
/// Der gespeicherte Serverstand bleibt unverändert; abgelehnte Vorgänge und Konflikte fließen nicht ein.
public struct Workspace: Sendable, Equatable {
    public internal(set) var snapshot: Snapshot
    /// Lagerbestand zum Nachschlagen; nil ohne das Recht dazu
    public internal(set) var stock: StockCatalog?
    private let operations: [PendingOperation]
    private let state: SyncState

    init(_ base: Snapshot, stock: StockCatalog? = nil, state: SyncState) {
        (snapshot, self.stock, operations, self.state) = (base, stock, state.operations, state)
        for operation in operations where !operation.needsDecision && !state.isBlocked(operation) { apply(operation) }
    }

    public func resolve(_ id: ObjectID) -> ObjectID { state.resolve(id) }
    public func order(_ id: ObjectID?) -> Order? { snapshot.order(id.map(resolve)) }
    public func ticket(_ id: ObjectID?) -> Ticket? { snapshot.ticket(id.map(resolve)) }
    public func partner(_ id: ObjectID?) -> Partner? { snapshot.partner(id.map(resolve)) }
    public func operations(for id: ObjectID) -> [PendingOperation] { operations.filter { !$0.isDone && $0.objectID == resolve(id) } }

    // ── Vorgemerktes einrechnen ──
    private mutating func edit(_ id: ObjectID?, _ change: (inout Order) -> Void) {
        if let i = snapshot.orders.firstIndex(where: { $0.id == id }) { change(&snapshot.orders[i]) }
    }
    private static func transitions(_ status: OrderStatus) -> [OrderStatus] {
        switch status {
        case .new, .scheduled: [.inProgress, .onHold, .cancelled]
        case .inProgress: [.onHold, .completed, .cancelled]
        case .onHold: [.inProgress, .cancelled]
        case .completed: [.inProgress, .closed]
        case .closed, .cancelled: []
        }
    }

    private mutating func apply(_ o: PendingOperation) {
        switch o.request {
        case .timer(let command):
            snapshot.timer = RunningTimer.applying(command, createdID: o.createdID, to: snapshot.timer)
            // Ein gestarteter Timer setzt den Auftrag auf dem Server in Arbeit
            if command.action == .start || command.action == .switch { edit(command.orderId) { if $0.status == .new || $0.status == .scheduled { $0.status = .inProgress; $0.transitions = Self.transitions(.inProgress) } } }
        case .manualTime(let time):
            let sum = { (kind: TimeSpan.Kind) in Int(time.segments.filter { $0.kind == kind }.reduce(0) { $0 + $1.endedAt.timeIntervalSince($1.startedAt) }) }
            let day = day(of: time.segments.first?.startedAt ?? o.capturedAt), activity = snapshot.activityTypes.first { $0.id == time.activityTypeId }?.name ?? "", user = snapshot.user.name
            edit(time.orderId) { $0.times.insert(TimeEntry(id: o.createdID, day: day, userName: user, activity: activity, status: "draft", workSeconds: sum(.work), travelSeconds: sum(.travel), description: time.description), at: 0) }
        case .withdraw(let w):
            let product = snapshot.stock.first { $0.productId == w.productId }, code = snapshot.locations.first { $0.id == w.locationId }?.code
            let row = { (id: String, quantity: String, serial: String?) in MaterialMovement(id: id, kind: w.kind.rawValue, productId: w.productId, productNumber: product?.number ?? "", productName: w.productName, quantity: quantity, unit: w.unit, location: code, locationId: w.locationId, serial: serial, returned: "0") }
            edit(w.orderId) { order in
                if w.serials.isEmpty { order.material.insert(row(o.createdID, w.quantity, nil), at: 0) }
                else { for serial in w.serials { order.material.insert(row("\(o.createdID)|\(serial)", "1", serial), at: 0) } }
            }
            if let taken = Quantity.decimal(w.quantity) { move(w.productId, taken, from: w.locationId, "available", to: nil, batch: w.batch, serials: w.serials) }
        case .giveBack(let r):
            edit(r.orderId) { order in
                guard let i = order.material.firstIndex(where: { $0.id == r.movementId }), let quantity = Quantity.decimal(r.quantity) else { return }
                order.material[i].returned = Quantity.string((Quantity.decimal(order.material[i].returned) ?? 0) + quantity)
            }
        case .photo: break
        case .receipt(let r):
            // Liegt der übertragene Beleg schon im Arbeitsstand, zählt dessen Fassung
            guard !(snapshot.receipts ?? []).contains(where: { $0.id == o.createdID }) else { return }
            snapshot.receipts = [Receipt(id: o.createdID, number: o.result?.number ?? "", state: "open", readState: "pending", seller: "", amount: nil, receiptDate: nil, paidWith: r.paidWith.rawValue, note: r.note, orderId: r.orderId, discardReason: "", createdAt: o.capturedAt)] + (snapshot.receipts ?? [])
        case .issue(let i): applyIssue(i)
        case .transfer(let t):
            if let amount = Quantity.decimal(t.quantity) { move(t.productId, amount, from: t.fromId, t.state, to: t.toId, owner: t.ownerId, batch: t.batch, serials: t.serials) }
        case .command(let c): apply(c, o)
        }
    }

    private mutating func apply(_ c: Command, _ o: PendingOperation) {
        let text = { (key: String) in c.data[key]?.stringValue ?? "" }
        let number = o.result?.number ?? ""
        switch c.action {
        case .createPartner:
            snapshot.partners.append(Partner(id: o.createdID, number: number, name: text("Name").isEmpty ? [text("FirstName"), text("LastName")].filter { !$0.isEmpty }.joined(separator: " ") : text("Name"), phone: text("Phone"), email: text("Email")))
        case .createOrder:
            guard snapshot.order(o.createdID) == nil else { return }
            snapshot.orders.append(Order(
                id: o.createdID, version: 1, number: number, title: text("Title"), type: text("Type"), status: .new, priority: c.data["Priority"]?.intValue ?? 3, description: text("Description"), internalNote: "", dueOn: nil, plannedMinutes: 60, workSummary: "",
                partnerId: text("PartnerID"), ticketId: c.data["TicketID"]?.stringValue, ticketNumber: snapshot.ticket(c.data["TicketID"]?.stringValue)?.number, site: nil, contact: nil, transitions: Self.transitions(.new),
                items: [], positions: [], assets: [], reports: [], times: [], material: [], reservations: []))
        case .createTicket:
            guard snapshot.ticket(o.createdID) == nil else { return }
            snapshot.tickets.append(Ticket(id: o.createdID, version: 1, number: number, type: text("Type"), title: text("Title"), description: text("Description"), status: "new", waitReason: nil, priority: 3, dueAt: nil, unanswered: false, partnerId: text("PartnerID"), mine: false, createdAt: o.capturedAt, transitions: [], messages: []))
        case .updateOrder: edit(c.target) { if let note = c.data["InternalNote"]?.stringValue { $0.internalNote = note } }
        case .orderStatus:
            edit(c.target) {
                $0.status = OrderStatus(rawValue: text("status")) ?? $0.status
                $0.transitions = Self.transitions($0.status)
                if let summary = c.data["workSummary"]?.stringValue { $0.workSummary = summary }
            }
        case .createItem:
            edit(c.data["OrderID"]?.stringValue) { order in
                order.items.append(ChecklistItem(id: o.createdID, version: 1, position: (order.items.map(\.position).max() ?? 0) + 1, kind: text("Kind"), title: text("Title"), required: false, state: .open, result: "", doneByName: ""))
            }
        case .updateItem:
            let name = snapshot.user.name
            edit(o.context) { order in
                guard let i = order.items.firstIndex(where: { $0.id == c.target }) else { return }
                if let state = c.data["State"]?.stringValue.flatMap(ItemState.init(rawValue:)) { order.items[i].state = state; order.items[i].doneByName = state == .open ? "" : name }
                if let result = c.data["Result"]?.stringValue { order.items[i].result = result }
            }
        case .createPosition:
            edit(c.data["OrderID"]?.stringValue) {
                $0.positions.append(Position(id: o.createdID, version: 1, kind: PositionKind(rawValue: text("Kind")) ?? .expense, description: text("Description"), quantity: text("Quantity"), unit: text("Unit"), billable: true, incurredOn: text("IncurredOn")))
            }
        case .messageTicket:
            let name = snapshot.user.name
            if let i = snapshot.tickets.firstIndex(where: { $0.id == c.data["TicketID"]?.stringValue }) {
                snapshot.tickets[i].messages.append(TicketMessage(id: o.createdID, visibility: text("Visibility"), body: text("Body"), fromCustomer: false, authorName: name, createdAt: o.capturedAt))
            }
        case .ticketStatus:
            if let i = snapshot.tickets.firstIndex(where: { $0.id == c.target }) {
                snapshot.tickets[i].status = text("status")
                snapshot.tickets[i].waitReason = c.data["waitReason"]?.stringValue
                snapshot.tickets[i].transitions = [] // die nächsten Schritte nennt wieder der Server
            }
        case .linkAsset:
            guard let asset = c.data["CiID"]?.stringValue else { return }
            edit(c.data["OrderID"]?.stringValue) { order in
                if !order.assets.contains(where: { $0.id == asset }) { order.assets.append(Asset(id: asset, number: "", name: o.label ?? "", type: "", serialNumber: "")) }
            }
        case .stamp:
            if let kind = Worktime.Stamp(rawValue: text("kind")), let at = c.data["at"]?.stringValue.flatMap(Wire.date) { snapshot.worktime = snapshot.worktime?.applying(kind, at: at) }
        case .followUp:
            guard snapshot.order(o.createdID) == nil, let origin = snapshot.order(c.target) else { return }
            var order = Order(
                id: o.createdID, version: 1, number: number, title: text("title"), type: text("type").isEmpty ? origin.type : text("type"), status: .new, priority: origin.priority, description: text("description"), internalNote: text("internalNote"),
                dueOn: c.data["dueOn"]?.stringValue, plannedMinutes: c.data["plannedMinutes"]?.intValue ?? 60, workSummary: "",
                partnerId: origin.partnerId, ticketId: origin.ticketId, ticketNumber: origin.ticketNumber, site: origin.site, contact: origin.contact, transitions: Self.transitions(.new),
                items: [], positions: [], assets: c.data["assets"] == true ? origin.assets : [], reports: [], times: [], material: [], reservations: [])
            (order.originId, order.originNumber) = (origin.id, origin.number)
            snapshot.orders.append(order)
        case .notifyCustomer, .createAsset, .createReport, .confirmReport, .countScan, .countSet, .pick, .postDelivery, .handOverDelivery: break
        case .createRepair, .updateRepair, .repairStatus, .addCheck, .recordCheck, .addLabor, .planPart, .partUnused, .handOverRepair: applyRepair(c, o)
        }
    }

    /// Kalendertag im Betrieb, unabhängig von der Zeitzone des Geräts
    public func day(of date: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: snapshot.timeZone) ?? .gmt
        let c = calendar.dateComponents([.year, .month, .day], from: date), two = { (n: Int) in n < 10 ? "0\(n)" : "\(n)" }
        return "\(c.year!)-\(two(c.month!))-\(two(c.day!))"
    }

    // ── Vorgänge erfassen ──
    func need(_ permission: String) throws { guard snapshot.may(permission) else { throw InputError.forbidden } }
    private func found(_ id: ObjectID) throws -> Order { guard let order = order(id) else { throw InputError.notFound }; return order }
    func text(_ value: String, _ field: String) throws -> String {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw InputError.required(field) }
        return trimmed
    }
    func command(_ action: Command.Action, target: ObjectID? = nil, ifMatch: String? = nil, _ data: [String: JSONValue], at now: Date, _ concurrency: Concurrency? = nil, context: ObjectID? = nil) -> PendingOperation {
        var operation = PendingOperation(capturedAt: now, request: .command(Command(action: action, target: target, ifMatch: ifMatch, data: data)), concurrency: concurrency)
        operation.context = context
        return operation
    }

    /// Änderungsstand, auf dem die nächste Eingabe aufbaut: der des letzten vorgemerkten Vorgangs am selben Objekt, sonst der des Servers.
    func etag(_ id: ObjectID, version: Int) -> String {
        let last = operations.last { o in
            guard case .command(let c) = o.request else { return false }
            if o.createdID == id, c.target == nil || c.action == .addCheck || c.action == .followUp { return true }
            if case .rejected = o.status { return false }
            return c.target == id && [.updateOrder, .orderStatus, .updateItem, .ticketStatus, .updateRepair, .repairStatus, .recordCheck, .handOverRepair].contains(c.action)
        }
        return last.map { $0.result?.etag ?? Reference.etag($0.id) } ?? "W/\"\(version)\""
    }

    // Zeiten
    /// Kommen, Pause, Weiter oder Gehen mit der Uhrzeit des Geräts; der Server hält zusätzlich fest, wann der Stempel ankam.
    public func stamp(_ kind: Worktime.Stamp, at now: Date) throws -> PendingOperation {
        try need("worktime.own")
        guard let current = snapshot.worktime, current.stamps.contains(kind) else { throw InputError.transition }
        let at = Wire.rounded(now)
        guard [current.since, current.breakSince].allSatisfy({ $0.map { $0 <= at } ?? true }) else { throw InputError.timerOrder }
        var operation = command(.stamp, ["kind": .string(kind.rawValue), "at": .string(Wire.string(at))], at: now)
        // Stempel bauen aufeinander auf und behalten ihre Reihenfolge
        operation.dependsOn = Set(operations.last { o in if case .command(let c) = o.request, c.action == .stamp { !o.isDone && !o.needsDecision && !state.isBlocked(o) } else { false } }.map { [$0.id] } ?? [])
        return operation
    }
    private func timer(_ command: TimerCommand) -> PendingOperation {
        // Timerbefehle bauen aufeinander auf und behalten ihre Reihenfolge
        let previous = operations.last { o in if case .timer = o.request { !o.isDone } else { false } }
        return PendingOperation(capturedAt: command.occurredAt, request: .timer(command), dependsOn: Set([previous?.id].compactMap { $0 }))
    }

    /// Startet den Timer. Läuft schon einer für etwas anderes, wechselt er; beide Seiten tragen denselben Zeitpunkt.
    public func startTimer(order id: ObjectID?, ticket: ObjectID? = nil, activity: ObjectID, kind: TimeKind, at now: Date) throws -> PendingOperation {
        try need("time.track")
        let order = try id.map(found)
        guard order.map({ !$0.status.isSettled }) ?? true else { throw InputError.transition }
        let at = Wire.rounded(now), current = snapshot.timer
        guard current.map({ $0.segmentStartedAt < at }) ?? true else { throw InputError.timerOrder }
        return timer(TimerCommand(action: current == nil ? .start : .switch, occurredAt: at, entryId: current?.id, orderId: order?.id, taskId: ticket.map(resolve), activityTypeId: activity, kind: kind))
    }

    public func timer(_ action: TimerCommand.Action, at now: Date, description: String? = nil, internalNote: String? = nil) throws -> PendingOperation {
        guard let current = snapshot.timer else { throw InputError.noTimer }
        let at = Wire.rounded(now)
        guard at > current.segmentStartedAt else { throw InputError.timerOrder }
        guard action == .stop || (action == .pause && !current.paused) || (action == .resume && current.paused) else { throw InputError.timerOrder }
        let filled = { (s: String?) in s.flatMap { $0.isEmpty ? nil : $0 } }
        return timer(TimerCommand(action: action, occurredAt: at, entryId: current.id, description: filled(description), internalNote: filled(internalNote)))
    }

    public func manualTime(order id: ObjectID?, ticket: ObjectID? = nil, activity: ObjectID, segments: [TimeSpan], description: String, internalNote: String = "", at now: Date) throws -> PendingOperation {
        try need("time.track")
        let sorted = segments.map { TimeSpan(kind: $0.kind, startedAt: Wire.rounded($0.startedAt), endedAt: Wire.rounded($0.endedAt)) }.sorted { $0.startedAt < $1.startedAt }
        guard !sorted.isEmpty, sorted.allSatisfy({ $0.startedAt < $0.endedAt && $0.endedAt <= now.addingTimeInterval(60) }), zip(sorted, sorted.dropFirst()).allSatisfy({ $0.endedAt <= $1.startedAt }) else { throw InputError.range }
        return PendingOperation(capturedAt: now, request: .manualTime(ManualTime(orderId: try id.map(found)?.id, taskId: ticket.map(resolve), activityTypeId: activity, description: description, internalNote: internalNote, segments: sorted)))
    }

    /// Abgelehnter Timerstart samt Folgen als Zeitabschnitte zum Nachtragen; nil, wenn der Beginn schon auf dem Server liegt.
    public func recoverable(_ rejected: PendingOperation, until now: Date) -> ManualTime? {
        guard case .rejected = rejected.status, case .timer(let first) = rejected.request, first.action == .start || first.action == .switch, let activity = first.activityTypeId else { return nil }
        var time = ManualTime(orderId: first.orderId, taskId: first.taskId, activityTypeId: activity, description: "", internalNote: "", segments: [])
        var (kind, since) = (TimeSpan.Kind(rawValue: (first.kind ?? .work).rawValue)!, first.occurredAt), working = kind, ended = false
        for operation in operations where operation.sequence > rejected.sequence && !ended {
            guard case .timer(let c) = operation.request, c.entryId == rejected.createdID else { continue }
            time.segments.append(TimeSpan(kind: kind, startedAt: since, endedAt: c.occurredAt))
            since = c.occurredAt
            switch c.action {
            case .pause: kind = .break
            case .resume: kind = working
            case .stop: time.description = c.description ?? ""; time.internalNote = c.internalNote ?? ""; ended = true
            case .start, .switch:
                if c.orderId == first.orderId, c.taskId == first.taskId, c.activityTypeId == first.activityTypeId { working = TimeSpan.Kind(rawValue: (c.kind ?? .work).rawValue)!; kind = working } else { ended = true }
            }
        }
        if !ended, since < now { time.segments.append(TimeSpan(kind: kind, startedAt: since, endedAt: Wire.rounded(now))) }
        return time
    }

    // Material
    public func withdraw(order id: ObjectID, kind: Withdrawal.Kind, product: ObjectID, name: String, unit: String, tracking: Tracking, quantity: String, location: ObjectID, serials: [String] = [], batch: String? = nil, reason: String = "", at now: Date) throws -> PendingOperation {
        try need("stock.write")
        let order = try found(id)
        guard let amount = Quantity.normalized(quantity), let value = Quantity.decimal(amount) else { throw InputError.quantity }
        let numbers = serials.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if tracking == .serial {
            guard Decimal(numbers.count) == value else { throw InputError.serialCount }
            guard Set(numbers.map { $0.lowercased() }).count == numbers.count else { throw InputError.serialRepeated }
        }
        if tracking == .batch { _ = try text(batch ?? "", "batch") }
        return PendingOperation(capturedAt: now, request: .withdraw(Withdrawal(orderId: order.id, kind: kind, productId: product, quantity: amount, locationId: location, serials: tracking == .serial ? numbers : [], batch: tracking == .batch ? batch : nil, reason: kind == .service ? reason : try text(reason, "reason"), productName: name, unit: unit)))
    }

    public func giveBack(order id: ObjectID, movement: MaterialMovement, quantity: String, location: ObjectID, condition: MaterialReturn.Condition, reason: String, at now: Date) throws -> PendingOperation {
        try need("stock.write")
        guard UUID(uuidString: movement.id) != nil else { throw InputError.needsSync }
        guard let amount = Quantity.normalized(quantity), let value = Quantity.decimal(amount), value <= movement.returnable else { throw InputError.quantity }
        return PendingOperation(capturedAt: now, request: .giveBack(MaterialReturn(orderId: try found(id).id, movementId: movement.id, quantity: amount, locationId: location, state: condition, reason: reason)))
    }

    // Auftrag
    public func setItem(order id: ObjectID, item itemID: ObjectID, state: ItemState, result: String, at now: Date) throws -> PendingOperation {
        try need("order.write")
        let order = try found(id)
        guard let item = order.items.first(where: { $0.id == resolve(itemID) }) else { throw InputError.notFound }
        let mine: [String: JSONValue] = ["State": .string(state.rawValue), "Result": .string(result)]
        return command(.updateItem, target: item.id, ifMatch: etag(item.id, version: item.version), mine, at: now,
                       Concurrency(entitySet: "ServiceOrderItems", id: item.id, baseline: ["State": .string(item.state.rawValue), "Result": .string(item.result)], mine: mine), context: order.id)
    }
    public func addItem(order id: ObjectID, title: String, at now: Date) throws -> PendingOperation {
        try need("order.write")
        return command(.createItem, ["OrderID": .string(try found(id).id), "Title": .string(try text(title, "title")), "Kind": "check"], at: now)
    }
    public func addPosition(order id: ObjectID, kind: PositionKind, description: String, quantity: String, unit: String, at now: Date) throws -> PendingOperation {
        try need("order.write")
        guard let amount = Quantity.normalized(quantity) else { throw InputError.quantity }
        return command(.createPosition, ["OrderID": .string(try found(id).id), "Kind": .string(kind.rawValue), "Description": .string(try text(description, "description")), "Quantity": .string(amount), "Unit": .string(try text(unit, "unit")), "IncurredOn": .string(day(of: now))], at: now)
    }
    /// Verknüpft ein Gerät mit dem Auftrag; es darf auch eben erst ohne Verbindung angelegt sein.
    public func linkAsset(order id: ObjectID, asset: ObjectID, name: String, at now: Date) throws -> PendingOperation {
        try need("order.write")
        let order = try found(id)
        guard !order.status.isSettled else { throw InputError.transition }
        var operation = command(.linkAsset, ["OrderID": .string(order.id), "CiID": .string(resolve(asset))], at: now)
        operation.label = name
        return operation
    }
    /// Hängt eine interne Notiz an. Ein inzwischen geänderter Text bleibt erhalten, die Notiz kommt darunter.
    public func addNote(order id: ObjectID, _ note: String, at now: Date) throws -> PendingOperation {
        try need("order.write")
        let order = try found(id), text = try text(note, "note"), joined = JSONValue.string(SyncEngine.append(text, to: order.internalNote))
        return command(.updateOrder, target: order.id, ifMatch: etag(order.id, version: order.version), ["InternalNote": joined], at: now,
                       Concurrency(entitySet: "ServiceOrders", id: order.id, baseline: ["InternalNote": .string(order.internalNote)], mine: ["InternalNote": joined], appended: text))
    }
    public func setStatus(order id: ObjectID, to status: OrderStatus, note: String = "", workSummary: String = "", at now: Date) throws -> PendingOperation {
        try need("order.write")
        let order = try found(id)
        guard order.transitions.contains(status) else { throw InputError.transition }
        var data: [String: JSONValue] = ["status": .string(status.rawValue)]
        var (baseline, mine): ([String: JSONValue], [String: JSONValue]) = (["Status": .string(order.status.rawValue)], ["Status": .string(status.rawValue)])
        if status == .onHold || status == .cancelled || order.status == .completed && status == .inProgress { _ = try text(note, "note") }
        if !note.isEmpty { data["note"] = .string(note) }
        if status == .completed {
            guard order.openRequiredItems == 0 else { throw InputError.checklistOpen(order.openRequiredItems) }
            let summary = JSONValue.string(try text(workSummary, "workSummary"))
            data["workSummary"] = summary
            baseline["WorkSummary"] = .string(order.workSummary)
            mine["WorkSummary"] = summary
        }
        var operation = command(.orderStatus, target: order.id, ifMatch: etag(order.id, version: order.version), data, at: now, Concurrency(entitySet: "ServiceOrders", id: order.id, baseline: baseline, mine: mine))
        // Abschluss erst nach allem, was zum Auftrag noch aussteht: Danach nimmt er nichts mehr an
        if status.isSettled { operation.dependsOn = Set(operations.filter { !$0.isDone && ($0.objectID == order.id) && !$0.needsDecision }.map(\.id)) }
        return operation
    }

    /// Schreibt den Leistungsnachweis fest. Nur mit vollständig übertragenem Auftrag, sonst fehlten Zeiten oder Material darin.
    public func createReport(order id: ObjectID, at now: Date) throws -> PendingOperation {
        try need("order.write")
        let order = try found(id)
        guard UUID(uuidString: order.id) != nil, operations(for: order.id).isEmpty else { throw InputError.needsSync }
        return command(.createReport, target: order.id, ifMatch: etag(order.id, version: order.version), [:], at: now, Concurrency(entitySet: "ServiceOrders", id: order.id, baseline: ["Status": .string(order.status.rawValue)], mine: [:]))
    }
    /// Bestätigt genau die gezeigte Fassung; die Prüfsumme bindet die Unterschrift an deren Inhalt.
    public func confirm(order id: ObjectID, report: Report, name: String, signature: Data?, note: String = "", at now: Date) throws -> PendingOperation {
        try need("order.write")
        var data: [String: JSONValue] = ["name": .string(try text(name, "name")), "sha256": .string(report.sha256)]
        if let signature {
            data["signature"] = .string(try signature.signature())
        }
        if !note.isEmpty { data["note"] = .string(note) }
        return command(.confirmReport, target: report.id, data, at: now, context: try found(id).id)
    }

    public func photo(_ object: Photo.Object, id: ObjectID, title: String, file: String, phase: String? = nil, at now: Date) throws -> PendingOperation {
        PendingOperation(capturedAt: now, request: .photo(Photo(object: object, objectId: resolve(id), title: String(title.prefix(200)), file: file, phase: phase)))
    }

    public func receipt(paidWith: ReceiptUpload.Payment, note: String, order: ObjectID?, file: String, at now: Date) throws -> PendingOperation {
        try need("receipt.submit")
        return PendingOperation(capturedAt: now, request: .receipt(ReceiptUpload(paidWith: paidWith, note: String(note.trimmingCharacters(in: .whitespacesAndNewlines).prefix(500)), orderId: order.map(resolve), file: file)))
    }

    // Tickets
    public func message(ticket id: ObjectID, _ body: String, isPublic: Bool, at now: Date) throws -> PendingOperation {
        try need("ticket.create")
        return command(.messageTicket, ["TicketID": .string(resolve(id)), "Body": .string(try text(body, "message")), "Visibility": isPublic ? "public" : "internal"], at: now)
    }
    public func setStatus(ticket id: ObjectID, to status: String, waitReason: String? = nil, note: String = "", resolution: String = "", at now: Date) throws -> PendingOperation {
        try need("ticket.write")
        guard let ticket = ticket(id) else { throw InputError.notFound }
        guard ticket.transitions.contains(status) else { throw InputError.transition }
        var data: [String: JSONValue] = ["status": .string(status)]
        if status == "waiting" { data["waitReason"] = .string(try text(waitReason ?? "", "waitReason")) }
        if status == "resolved" { data["resolution"] = .string(try text(resolution, "resolution")) }
        if status == "cancelled" || status == "rejected" { _ = try text(note, "note") }
        if !note.isEmpty { data["note"] = .string(note) }
        return command(.ticketStatus, target: ticket.id, ifMatch: etag(ticket.id, version: ticket.version), data, at: now,
                       Concurrency(entitySet: "Tickets", id: ticket.id, baseline: ["Status": .string(ticket.status)], mine: ["Status": .string(status)]))
    }

    // Schnellerfassung
    public func newPartner(company: Bool, name: String, firstName: String = "", email: String = "", phone: String = "", at now: Date) throws -> PendingOperation {
        try need("partner.write")
        let name = try text(name, "name")
        var data: [String: JSONValue] = company ? ["Kind": "company", "Name": .string(name)] : ["Kind": "person", "LastName": .string(name), "FirstName": .string(firstName)]
        data["IsCustomer"] = true
        if !email.isEmpty { data["Email"] = .string(email) }
        if !phone.isEmpty { data["Phone"] = .string(phone) }
        return command(.createPartner, data, at: now)
    }
    public func newTicket(partner: ObjectID, type: String, title: String, description: String, at now: Date) throws -> PendingOperation {
        try need("ticket.create")
        return command(.createTicket, ["PartnerID": .string(try text(resolve(partner), "partner")), "Type": .string(type), "Title": .string(try text(title, "title")), "Description": .string(try text(description, "description"))], at: now)
    }
    public func newOrder(partner: ObjectID, type: String, title: String, description: String, at now: Date) throws -> PendingOperation {
        try need("order.write")
        // Wer unterwegs erfasst, ist zuständig; sonst fehlte der Auftrag im nächsten Arbeitsstand
        return command(.createOrder, ["LeadID": .string(snapshot.user.id), "PartnerID": .string(try text(resolve(partner), "partner")), "Type": .string(type), "Title": .string(try text(title, "title")), "Description": .string(description)], at: now)
    }
    public func newAsset(partner: ObjectID, type: String, name: String, serialNumber: String, at now: Date) throws -> PendingOperation {
        try need("ci.write")
        return command(.createAsset, ["PartnerID": .string(try text(resolve(partner), "partner")), "Type": .string(type), "Name": .string(try text(name, "name")), "SerialNumber": .string(serialNumber)], at: now)
    }
}
