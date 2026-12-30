import Foundation

// Werkstatt und Lager im Arbeitsstand: nachschlagen, Vorgemerktes einrechnen, Eingaben erfassen

extension Workspace {
    // ── Nachschlagen ──
    public func repair(_ id: ObjectID?) -> Repair? { id.map(resolve).flatMap { id in snapshot.repairs.first { $0.id == id } } }

    /// Offene Reparaturen je Status in der Reihenfolge des Ablaufs, dringende zuerst
    public func repairBoard(mine: Bool = false, search: String = "") -> [(status: String, repairs: [Repair])] {
        let some = snapshot.repairs.filter { r in
            !["handed_over", "closed", "cancelled"].contains(r.status) && (!mine || r.assigneeId == snapshot.user.id)
                && (search.isEmpty || [r.number, r.deviceName, r.partnerName, r.storagePlace, r.serialNumber].contains { $0.localizedStandardContains(search) })
        }
        return ["registered", "received", "diagnosis", "waiting_approval", "parts", "external", "in_repair", "quality", "ready"].compactMap { status in
            let rows = some.filter { $0.status == status }.sorted { ($0.priority, $0.promisedOn ?? "9999", $0.number) < ($1.priority, $1.promisedOn ?? "9999", $1.number) }
            return rows.isEmpty ? nil : (status, rows)
        }
    }
    public func isOverdue(_ r: Repair) -> Bool { !r.isSettled && r.promisedOn.map { $0 < snapshot.today } == true }

    /// Lagerorte, von denen die App entnimmt; Wareneingang und Quarantäne gehören nicht dazu
    private func location(_ id: ObjectID?) -> StockLocation? { snapshot.locations.first { $0.id == id } }

    /// Woher ein Teil genommen werden kann: zuerst das Zurückgelegte, dann freier Bestand
    public func sources(of part: Repair.Part, in repair: Repair) -> [PartSource] {
        let own = (repair.sources ?? []).filter { $0.productId == part.productId && (Quantity.decimal($0.quantity) ?? 0) > 0 }
        if part.tracking == .serial {
            return own + (stock?.serials ?? []).filter { $0.productId == part.productId && $0.state == "available" && $0.ownerId == nil }.compactMap { s in
                location(s.locationId).map { PartSource(productId: part.productId, locationId: $0.id, location: "\($0.code) · \($0.name)", serial: s.number, batch: nil, quantity: "1", reserved: false) }
            }
        }
        return own + (stock?.product(part.productId)?.balances ?? []).filter { $0.state == "available" && $0.ownerId == nil }.compactMap { b in
            location(b.locationId).map { PartSource(productId: part.productId, locationId: $0.id, location: "\($0.code) · \($0.name)", serial: nil, batch: b.batch, quantity: b.quantity, reserved: false) }
        }
    }

    // ── Vorgemerktes einrechnen ──
    mutating func editRepair(_ id: ObjectID?, _ change: (inout Repair) -> Void) {
        guard let i = snapshot.repairs.firstIndex(where: { $0.id == id }) else { return }
        change(&snapshot.repairs[i])
        snapshot.repairs[i].refresh(snapshot.permissions)
    }

    mutating func applyRepair(_ c: Command, _ o: PendingOperation) {
        let text = { (key: String) in c.data[key]?.stringValue ?? "" }, user = snapshot.user
        func event(_ r: inout Repair, _ to: String, _ note: String) { r.events.insert(Repair.Event(id: o.id, kind: "status", to: to, note: note, createdBy: user.name, createdAt: o.capturedAt), at: 0) }
        switch c.action {
        case .createRepair:
            guard repair(o.createdID) == nil else { return }
            let partner = text("partnerId"), received = c.data["receive"] == true
            var r = Repair(
                id: o.createdID, version: 1, number: o.result?.number ?? "", status: received ? "received" : "registered", outcome: nil, progress: 0, partnerId: partner, partnerName: self.partner(partner)?.name ?? o.label ?? "", siteName: nil, contactName: nil,
                assigneeName: c.data["assigneeId"]?.stringValue == user.id ? user.name : nil, taskNumber: ticket(c.data["taskId"]?.stringValue)?.number, ciId: c.data["ciId"]?.stringValue, assigneeId: c.data["assigneeId"]?.stringValue,
                deviceName: "", manufacturer: "", model: "", serialNumber: "", serialMissingReason: "", symptom: "", accessories: "", condition: "", backupDuty: nil, accessDuty: nil, vaultReference: "", priority: 3, storagePlace: "", promisedOn: nil, budgetLimit: nil,
                diagnosis: "", workSummary: "", internalNote: "", billing: "effort", transitions: [], open: .init(material: 0, checks: 0, rma: 0, loans: 0, oldParts: 0, erasures: 0, estimate: false), approval: .init(limit: nil, source: nil, total: "0", authorised: true, overBudget: false),
                checks: [], labor: [], parts: [], files: [], events: [], handover: nil, sources: [])
            Self.write(c.data, to: &r)
            event(&r, r.status, "")
            r.refresh(snapshot.permissions)
            snapshot.repairs.append(r)
        case .updateRepair: editRepair(c.target) { Self.write(c.data, to: &$0) }
        case .repairStatus:
            editRepair(c.target) {
                $0.status = text("status")
                $0.outcome = $0.status == "ready" ? c.data["outcome"]?.stringValue ?? "repaired" : nil
                if $0.status == "diagnosis", $0.assigneeId == nil { ($0.assigneeId, $0.assigneeName) = (user.id, user.name) }
                event(&$0, $0.status, text("note"))
            }
        case .addCheck:
            guard case .array(let items)? = c.data["items"], let item = items.first else { return }
            editRepair(c.target) {
                $0.checks.append(Repair.Check(
                    id: o.createdID, version: 1, phase: item["phase"]?.stringValue ?? "diagnosis", title: item["title"]?.stringValue ?? "", required: true, unit: item["unit"]?.stringValue ?? "", minValue: item["minValue"]?.stringValue, maxValue: item["maxValue"]?.stringValue,
                    measured: nil, result: "open", note: "", doneBy: ""))
            }
        case .recordCheck:
            editRepair(o.context) {
                guard let i = $0.checks.firstIndex(where: { $0.id == c.target }) else { return }
                let check = $0.checks[i], measured = c.data["measured"]?.stringValue, chosen = c.data["result"]?.stringValue ?? check.result
                let within = chosen == "not_applicable" ? nil : measured.flatMap { RepairRules.within($0, check.minValue, check.maxValue) }
                $0.checks[i].measured = measured
                $0.checks[i].note = text("note")
                $0.checks[i].result = within.map { $0 ? "passed" : "failed" } ?? chosen
                $0.checks[i].doneBy = $0.checks[i].result == "open" ? "" : user.name
            }
        case .addLabor:
            editRepair(c.target) { $0.labor.append(Repair.Labor(id: o.createdID, userName: user.name, kind: text("kind"), description: text("description"), workOn: text("workOn"), minutes: c.data["minutes"]?.intValue ?? 0)) }
        case .planPart:
            let product = stock?.product(text("productId")), quantity = text("quantity")
            editRepair(c.target) {
                $0.parts.append(Repair.Part(id: o.createdID, productId: text("productId"), productNumber: product?.number ?? "", tracking: product?.tracking ?? .none, name: product?.name ?? o.label ?? "", unit: product?.unit ?? "", quantity: quantity, reserved: "0", issued: "0", missing: "0"))
            }
        case .partUnused:
            guard let amount = Quantity.decimal(text("quantity")) else { return }
            editRepair(o.context) { r in
                guard let n = r.parts.firstIndex(where: { $0.id == c.target }) else { return }
                let value = { (s: String?) in Quantity.decimal(s ?? "") ?? 0 }
                let part = r.parts[n], fromOpen = min(amount, part.open)
                r.parts[n].quantity = Quantity.string(value(part.quantity) - amount)
                r.parts[n].issued = Quantity.string(value(part.issued) - (amount - fromOpen))
                r.parts[n].missing = Quantity.string(max(0, value(part.missing) - fromOpen))
                r.parts[n].unused = Quantity.string(value(part.unused) + amount)
                r.parts[n].unusedReason = text("reason")
                // Zuerst entfällt, was noch fehlt, dann das Zurückgelegte
                var rest = max(0, fromOpen - value(part.missing))
                for i in (r.sources ?? []).indices.reversed() where rest > 0 && r.sources![i].productId == part.productId {
                    let there = value(r.sources![i].quantity)
                    r.sources![i].quantity = Quantity.string(max(0, there - rest))
                    rest -= min(there, rest)
                }
            }
        case .handOverRepair:
            editRepair(c.target) {
                $0.status = "handed_over"
                $0.handover = Repair.Handover(way: text("way"), name: text("name"), handedOverAt: Wire.date(text("handedOverAt")) ?? o.capturedAt, signed: c.data["signature"] != nil)
                event(&$0, "handed_over", text("note"))
            }
        default: break
        }
    }
    private static func write(_ data: [String: JSONValue], to r: inout Repair) {
        let fields: [(String, WritableKeyPath<Repair, String>)] = [
            ("deviceName", \.deviceName), ("manufacturer", \.manufacturer), ("model", \.model), ("serialNumber", \.serialNumber), ("serialMissingReason", \.serialMissingReason), ("symptom", \.symptom), ("accessories", \.accessories), ("condition", \.condition),
            ("vaultReference", \.vaultReference), ("storagePlace", \.storagePlace), ("diagnosis", \.diagnosis), ("workSummary", \.workSummary), ("internalNote", \.internalNote),
        ]
        for (name, path) in fields { if let value = data[name]?.stringValue { r[keyPath: path] = value } }
        if let value = data["backupDuty"] { r.backupDuty = value.stringValue }
        if let value = data["accessDuty"] { r.accessDuty = value.stringValue }
        if let value = data["priority"]?.intValue { r.priority = value }
        if let value = data["budgetLimit"] { r.budgetLimit = value.stringValue; r.applyBudget() }
    }

    mutating func applyIssue(_ i: PartIssue) {
        guard let amount = Quantity.decimal(i.quantity) else { return }
        editRepair(i.repairId) { r in
            if let n = r.parts.firstIndex(where: { $0.id == i.partId }) { r.parts[n].issued = Quantity.string((Quantity.decimal(r.parts[n].issued) ?? 0) + amount) }
            // Das Zurückgelegte an diesem Platz ist verbraucht, bei Exemplaren genau diese
            var rest = amount
            for n in (r.sources ?? []).indices where rest > 0 {
                let s = r.sources![n]
                guard s.productId == i.productId, s.locationId == i.locationId, s.batch == i.batch, s.serial.map(i.serials.contains) ?? true, let there = Quantity.decimal(s.quantity) else { continue }
                r.sources![n].quantity = Quantity.string(max(0, there - rest))
                rest -= min(there, rest)
            }
        }
        move(i.productId, amount, from: i.locationId, i.reserved ? "reserved" : "available", to: nil, batch: i.batch, serials: i.serials)
    }

    /// Verschiebt eine Menge im gemerkten Bestand. Die eigene Fahrzeugliste zieht mit.
    mutating func move(_ product: ObjectID, _ amount: Decimal, from: ObjectID?, _ state: String, to: ObjectID?, owner: ObjectID? = nil, batch: String? = nil, serials: [String] = []) {
        func shifted(_ text: String, _ by: Decimal) -> String { Quantity.string(max(0, (Quantity.decimal(text) ?? 0) + by)) }
        if owner == nil, state == "available" {
            if let i = snapshot.stock.firstIndex(where: { $0.productId == product && $0.locationId == from }) { snapshot.stock[i].quantity = shifted(snapshot.stock[i].quantity, -amount) }
            if let i = snapshot.stock.firstIndex(where: { $0.productId == product && $0.locationId == to }) { snapshot.stock[i].quantity = shifted(snapshot.stock[i].quantity, amount) }
            else if let target = location(to), target.own, let p = stock?.product(product) { snapshot.stock.append(StockLine(productId: product, number: p.number, name: p.name, unit: p.unit, tracking: p.tracking, locationId: target.id, quantity: Quantity.string(amount))) }
        }
        guard let n = stock?.products.firstIndex(where: { $0.id == product }) else { return }
        let same = { (b: StockProduct.Balance, place: ObjectID?) in b.locationId == place && b.state == state && b.ownerId == owner && b.batch == batch }
        let old = stock!.products[n].balances.first { same($0, from) }
        if let i = stock!.products[n].balances.firstIndex(where: { same($0, from) }) { stock!.products[n].balances[i].quantity = shifted(stock!.products[n].balances[i].quantity, -amount) }
        if let i = stock!.products[n].balances.firstIndex(where: { same($0, to) }) { stock!.products[n].balances[i].quantity = shifted(stock!.products[n].balances[i].quantity, amount) }
        else if let target = location(to) {
            stock!.products[n].balances.append(StockProduct.Balance(locationId: target.id, code: target.code, name: target.name, state: state, ownerId: owner, ownerName: old?.ownerName, batch: batch, quantity: Quantity.string(amount)))
        }
        stock!.products[n].balances.removeAll { Quantity.decimal($0.quantity) == 0 }
        if owner == nil, from == nil || to == nil {
            let by = to == nil ? -amount : amount
            if state == "available" { stock!.products[n].available = shifted(stock!.products[n].available, by) } else if state == "reserved" { stock!.products[n].reserved = shifted(stock!.products[n].reserved, by) }
        }
        let keys = Set(serials.map(StockCatalog.key))
        guard !keys.isEmpty else { return }
        for i in stock!.serials.indices where stock!.serials[i].productId == product && keys.contains(StockCatalog.key(stock!.serials[i].number)) { stock!.serials[i].locationId = to }
        stock!.serials.removeAll { $0.locationId == nil }
    }

    // ── Werkstatt: Eingaben ──
    // Die Befehle nehmen die Akte selbst: So geht auch eine, die nur mit Verbindung geladen wurde. Kennt der Arbeitsstand sie, gilt dessen Stand.
    private func current(_ repair: Repair) -> Repair { self.repair(repair.id) ?? repair }
    private static let resource = "/api/v1/repairs"
    private func open(_ id: ObjectID) -> [PendingOperation] { operations(for: id).filter { !$0.needsDecision } }

    /// Nimmt ein Gerät an. `partner` darf auch gerade erst ohne Verbindung angelegt sein.
    public func newRepair(partner: ObjectID, partnerName: String = "", asset: ObjectID? = nil, ticket: ObjectID? = nil, deviceType: String? = nil, ticketing: IntakeTicket = .no, form: RepairForm, receive: Bool, at now: Date) throws -> PendingOperation {
        var start: [String: JSONValue] = ["partnerId": .string(try text(resolve(partner), "partner"))]
        if let asset { start["ciId"] = .string(asset) }
        if let ticket { start["taskId"] = .string(resolve(ticket)) }
        return try repair(start, name: partnerName, deviceType: asset == nil ? deviceType : nil, ticketing: ticket == nil ? ticketing : .no, form: form, receive: receive, at: now)
    }
    func repair(_ start: [String: JSONValue], name: String, deviceType: String?, ticketing: IntakeTicket, form: RepairForm, receive: Bool, at now: Date) throws -> PendingOperation {
        try need("repair.write")
        var data = try form.changes(from: RepairForm()).merging(start) { _, given in given }
        data["deviceName"] = .string(try text(form.deviceName, "deviceName"))
        if receive, let missing = form.missingForReceipt.first { throw InputError.required(missing) }
        data["receive"] = .bool(receive)
        data["assigneeId"] = .string(snapshot.user.id)
        if let deviceType, snapshot.may("ci.write") { data["device"] = ["type": .string(deviceType)] }
        if ticketing != .no, snapshot.may("ticket.create") { data["openTicket"] = ticketing.json }
        var operation = command(.createRepair, data, at: now)
        operation.label = name.isEmpty ? nil : name
        return operation
    }
    /// Nur die eigenen Änderungen gegenüber dem Stand beim Öffnen; nil, wenn sich nichts geändert hat.
    public func update(_ original: Repair, _ form: RepairForm, at now: Date) throws -> PendingOperation? {
        try need("repair.write")
        let before = RepairForm(original), mine = try form.changes(from: before)
        guard !mine.isEmpty else { return nil }
        let baseline = try before.changes(from: form), r = current(original)
        return command(.updateRepair, target: r.id, ifMatch: etag(r.id, version: original.version), mine, at: now, Concurrency(entitySet: Self.resource, id: r.id, baseline: baseline, mine: mine))
    }
    public func setStatus(_ repair: Repair, to status: String, outcome: String? = nil, note: String = "", at now: Date) throws -> PendingOperation {
        try need("repair.write")
        let r = current(repair)
        guard let step = r.transitions.first(where: { $0.to == status }), step.issues.isEmpty, status != "handed_over" else { throw InputError.transition }
        var data: [String: JSONValue] = ["status": .string(status)]
        if r.needsOutcome(status) { data["outcome"] = .string(try text(outcome ?? "", "outcome")) }
        if r.needsNote(status) { _ = try text(note, "note") }
        if !note.isEmpty { data["note"] = .string(note) }
        return advance(r, .repairStatus, data, to: status, at: now)
    }
    /// Rückgabe mit Unterschrift. Der Server schreibt danach den Bericht fest, deshalb erst nach allem anderen.
    public func handOver(_ repair: Repair, way: String, name: String, accessories: String, tracking: String = "", note: String, signature: Data?, at now: Date) throws -> PendingOperation {
        try need("repair.write")
        let r = current(repair)
        guard r.transitions.contains(where: { $0.to == "handed_over" && $0.issues.isEmpty }) else { throw InputError.transition }
        var data: [String: JSONValue] = ["way": .string(way), "name": .string(try text(name, "name")), "handedOverAt": .string(Wire.string(now)), "accessories": .string(accessories), "trackingNumber": .string(tracking), "note": .string(note)]
        if let signature { data["signature"] = .string(try signature.signature()) } else if ["pickup", "delivery"].contains(way) { _ = try text(note, "note") }
        return advance(r, .handOverRepair, data, to: "handed_over", at: now)
    }
    /// Ein Schritt folgt auf alles, was zur Reparatur noch aussteht: Der Server prüft dafür Angaben, Material und Prüfungen.
    private func advance(_ r: Repair, _ action: Command.Action, _ data: [String: JSONValue], to status: String, at now: Date) -> PendingOperation {
        var operation = command(action, target: r.id, ifMatch: etag(r.id, version: r.version), data, at: now, Concurrency(entitySet: Self.resource, id: r.id, baseline: ["status": .string(r.status)], mine: ["status": .string(status)]))
        operation.dependsOn = Set(open(r.id).map(\.id))
        return operation
    }
    public func addCheck(to repair: Repair, title: String, phase: String, unit: String = "", min: String = "", max: String = "", at now: Date) throws -> PendingOperation {
        try need("repair.write")
        let limit = { (s: String) throws -> JSONValue in s.trimmingCharacters(in: .whitespaces).isEmpty ? .null : .string(try Self.measurement(s)) }
        return command(.addCheck, target: current(repair).id, ["items": [["title": .string(try text(title, "title")), "phase": .string(phase), "unit": .string(unit), "minValue": try limit(min), "maxValue": try limit(max)]]], at: now)
    }
    /// Ein Messwert mit Grenzen entscheidet selbst über bestanden; dann bleibt `result` leer.
    public func record(_ check: Repair.Check, in repair: Repair, result: String?, measured: String, note: String, at now: Date) throws -> PendingOperation {
        try need("repair.write")
        let r = current(repair), id = resolve(check.id), value: JSONValue = measured.trimmingCharacters(in: .whitespaces).isEmpty ? .null : .string(try Self.measurement(measured))
        if result == "not_applicable" { _ = try text(note, "note") }
        if result == "passed", value == .null, check.minValue != nil || check.maxValue != nil { throw InputError.required("measured") }
        var mine: [String: JSONValue] = ["measured": value, "note": .string(note.trimmingCharacters(in: .whitespacesAndNewlines))]
        if let result { mine["result"] = .string(result) }
        let baseline: [String: JSONValue] = ["measured": check.measured.map { .string($0) } ?? .null, "note": .string(check.note), "result": .string(check.result)]
        return command(.recordCheck, target: id, ifMatch: etag(id, version: check.version), mine, at: now, Concurrency(entitySet: "/api/v1/repair-checks", id: id, baseline: baseline.filter { mine[$0.key] != nil }, mine: mine), context: r.id)
    }
    private static func measurement(_ input: String) throws -> String {
        let text = input.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        guard text.wholeMatch(of: /-?[0-9]{1,11}(\.[0-9]{1,3})?/) != nil else { throw InputError.quantity }
        return text
    }
    public func addLabor(to repair: Repair, kind: String, minutes: Int, description: String, at now: Date) throws -> PendingOperation {
        try need("repair.write")
        return command(.addLabor, target: current(repair).id, ["kind": .string(kind), "minutes": .int(minutes), "description": .string(description), "workOn": .string(day(of: now))], at: now)
    }
    public func plan(_ product: Product, quantity: String, for repair: Repair, at now: Date) throws -> PendingOperation {
        try need("repair.write"); try need("stock.write")
        guard let amount = Quantity.normalized(quantity) else { throw InputError.quantity }
        var operation = command(.planPart, target: current(repair).id, ["productId": .string(product.id), "quantity": .string(amount)], at: now)
        operation.label = product.name
        return operation
    }
    public func issue(_ part: Repair.Part, in repair: Repair, from source: PartSource, quantity: String, serial: String, at now: Date) throws -> PendingOperation {
        try need("repair.write"); try need("stock.write")
        let r = current(repair)
        guard ["diagnosis", "parts", "in_repair"].contains(r.status) else { throw InputError.transition }
        // Wie auf dem Server: Ohne gültige Freigabe des Kunden bleibt das Teil im Regal
        guard r.approval.authorised else { throw r.approval.overBudget ? InputError.overBudget : InputError.notAuthorised }
        guard let amount = Quantity.normalized(quantity), let value = Quantity.decimal(amount), value <= (r.parts.first { $0.id == resolve(part.id) } ?? part).open else { throw InputError.quantity }
        let serials = part.tracking == .serial ? [try text(serial, "serial")] : []
        if part.tracking == .serial, value != 1 { throw InputError.serialCount }
        var operation = PendingOperation(capturedAt: now, request: .issue(PartIssue(repairId: r.id, partId: resolve(part.id), productId: part.productId, quantity: amount, locationId: source.locationId, serials: serials, batch: source.batch, reserved: source.reserved, productName: part.name)))
        // Erst Status und Freigabe, dann das Teil
        operation.dependsOn = Set(open(r.id).filter { if case .command(let c) = $0.request { [.repairStatus, .updateRepair].contains(c.action) } else { false } }.map(\.id))
        return operation
    }
    /// Ein Tipp genügt, wenn die ganze offene Menge an einem Platz zurückgelegt ist. Sonst nil: Dann entscheidet die Person über Platz oder Exemplar.
    public func use(_ part: Repair.Part, in repair: Repair, at now: Date) throws -> PendingOperation? {
        guard part.tracking == .none, let source = sources(of: part, in: current(repair)).first(where: { $0.reserved }), (Quantity.decimal(source.quantity) ?? 0) >= part.open else { return nil }
        return try issue(part, in: repair, from: source, quantity: Quantity.string(part.open), serial: "", at: now)
    }
    /// Setzt ein Teil auf „nicht verwendet“: Es geht ins Ersatzteillager und wird nicht berechnet.
    public func leaveUnused(_ part: Repair.Part, in repair: Repair, quantity: String, reason: String, serials: [String] = [], at now: Date) throws -> PendingOperation {
        try need("repair.write"); try need("stock.write")
        let r = current(repair), id = resolve(part.id), seen = r.parts.first { $0.id == id } ?? part
        guard !r.isSettled else { throw InputError.transition }
        let why = try text(reason, "reason")
        guard why.count >= Self.reasonLength else { throw InputError.required("reason") }
        guard let amount = Quantity.normalized(quantity), let value = Quantity.decimal(amount), value <= (Quantity.decimal(seen.quantity) ?? 0) else { throw InputError.quantity }
        var data: [String: JSONValue] = ["reason": .string(why), "quantity": .string(amount)]
        if !serials.isEmpty { data["serials"] = .array(serials.map { .string($0) }) }
        var operation = command(.partUnused, target: id, data, at: now, context: r.id)
        operation.label = part.name
        // Erst die Entnahme, dann die Rückgabe
        operation.dependsOn.formUnion(open(r.id).filter { if case .issue(let i) = $0.request { i.partId == id } else { false } }.map(\.id))
        return operation
    }
    /// So viele Zeichen verlangt der Server für die Begründung
    public static let reasonLength = 10
    public func photo(of repair: Repair, title: String, file: String, visible: Bool, at now: Date) throws -> PendingOperation {
        try need("repair.write")
        let r = current(repair)
        return PendingOperation(capturedAt: now, request: .photo(Photo(object: .repair, objectId: r.id, title: String(title.prefix(200)), file: file, phase: r.photoPhase, visible: visible)))
    }

    // ── Lager: Eingaben ──
    public func transfer(_ product: StockProduct, from: StockProduct.Balance, to: ObjectID, quantity: String, serials: [String] = [], reason: String, at now: Date) throws -> PendingOperation {
        try need("stock.write")
        let numbers = serials.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        guard let amount = product.tracking == .serial ? "\(numbers.count)" : Quantity.normalized(quantity), let value = Quantity.decimal(amount), value > 0, value <= (Quantity.decimal(from.quantity) ?? 0) else { throw product.tracking == .serial && numbers.isEmpty ? InputError.serialCount : InputError.quantity }
        guard Set(numbers.map(StockCatalog.key)).count == numbers.count else { throw InputError.serialRepeated }
        return PendingOperation(capturedAt: now, request: .transfer(StockTransfer(productId: product.id, quantity: amount, fromId: from.locationId, toId: try text(to, "location"), state: from.state, ownerId: from.ownerId, serials: numbers, batch: from.batch, reason: reason, productName: product.name)))
    }
}

extension Workspace {
    // ── Codes ohne Verbindung ──
    /// Reparaturen zu einem Etikett, einer Auftrags-, Ticket- oder Seriennummer
    public func repairs(_ code: ScannedCode) -> [Repair] {
        switch code {
        case .repair(let id): return repair(id).map { [$0] } ?? []
        case .number(let text):
            let wanted = text.replacingOccurrences(of: "ß", with: "-")
            return snapshot.repairs.filter { r in [r.number, r.taskNumber ?? "", r.serialNumber].contains { !$0.isEmpty && $0.caseInsensitiveCompare(wanted) == .orderedSame } }
        default: return []
        }
    }
    /// Artikel zu einem Code, soweit der gemerkte Bestand ihn kennt
    public func material(_ code: ScannedCode) -> MaterialHit? {
        guard let stock else { return nil }
        switch code {
        case .product(let id): return stock.product(id).map { MaterialHit(product: $0, serial: nil) }
        case .serial(let id): return stock.serials.first { $0.id == id }.flatMap { s in stock.product(s.productId).map { MaterialHit(product: $0, serial: s.number, locationId: s.locationId) } }
        case .number(let text):
            let key = StockCatalog.key(text), serials = stock.serials.filter { StockCatalog.key($0.number) == key }
            // Dieselbe Nummer bei zwei Artikeln entscheidet nur eine Person
            if serials.count == 1, let product = stock.product(serials[0].productId) { return MaterialHit(product: product, serial: serials[0].number, locationId: serials[0].locationId) }
            let products = serials.isEmpty ? stock.products.filter { p in [p.number, p.gtin ?? "", p.manufacturerNumber].contains { !$0.isEmpty && StockCatalog.key($0) == key } } : []
            return products.count == 1 ? MaterialHit(product: products[0], serial: nil) : nil
        default: return nil
        }
    }
    public func stockLocation(_ code: ScannedCode) -> StockLocation? {
        guard case .number(let text) = code else { return nil }
        return snapshot.locations.first { $0.code.caseInsensitiveCompare(text) == .orderedSame }
    }
    public func products(matching search: String) -> [Product] {
        let words = search.split(separator: " ").map(String.init)
        guard !words.isEmpty else { return [] }
        return Array((stock?.products ?? []).lazy.filter { p in words.allSatisfy { word in [p.name, p.number, p.manufacturer, p.manufacturerNumber, p.gtin ?? ""].contains { $0.localizedStandardContains(word) } } }.prefix(25)).map(Product.init)
    }
    public func product(_ id: ObjectID) -> StockProduct? { stock?.product(id) }
    /// Exemplar am Lager, ohne Lebenslauf
    public func serial(_ id: ObjectID) -> StockSerial? {
        guard let s = stock?.serials.first(where: { $0.id == id }), let p = stock?.product(s.productId) else { return nil }
        let place = snapshot.locations.first { $0.id == s.locationId }
        return StockSerial(id: s.id, number: s.number, productId: p.id, productNumber: p.number, productName: p.name, status: "in_stock", state: s.state, locationId: s.locationId, locationCode: place?.code, locationName: place?.name, partnerName: nil, warrantyUntil: nil, ciId: nil, ciNumber: nil, movements: [])
    }
    /// Alles, was die App ohne Verbindung zu einem Code kennt
    public func hits(_ code: ScannedCode) -> [ScanHit] {
        var found = repairs(code).map { ScanHit(kind: .repair, id: $0.id, number: $0.number, name: $0.deviceName) }
        if case .number(let text) = code {
            let same = { (number: String) in !number.isEmpty && number.caseInsensitiveCompare(text) == .orderedSame }
            found += snapshot.orders.filter { same($0.number) }.map { ScanHit(kind: .order, id: $0.id, number: $0.number, name: $0.title) }
            found += snapshot.tickets.filter { same($0.number) }.map { ScanHit(kind: .ticket, id: $0.id, number: $0.number, name: $0.title) }
            let key = StockCatalog.key(text)
            found += (stock?.serials ?? []).filter { StockCatalog.key($0.number) == key }.map { s in ScanHit(kind: .serial, id: s.id, number: s.number, name: stock?.product(s.productId)?.name ?? "") }
            found += (stock?.products ?? []).filter { p in [p.number, p.gtin ?? "", p.manufacturerNumber].contains { !$0.isEmpty && StockCatalog.key($0) == key } }.map { ScanHit(kind: .product, id: $0.id, number: $0.number, name: $0.name) }
        }
        if let place = stockLocation(code) { found.append(ScanHit(kind: .location, id: place.id, number: place.code, name: place.name)) }
        return found
    }
}
