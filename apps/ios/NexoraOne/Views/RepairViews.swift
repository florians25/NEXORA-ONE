import NexoraCore
import SwiftUI

extension StatusLabel {
    init(repair status: String) {
        let (symbol, color): (String, Color) = switch status {
        case "registered": ("circle", Theme.accent)
        case "received": ("tray.and.arrow.down", Theme.accent)
        case "waiting_approval", "parts": ("hourglass", Theme.wait)
        case "external": ("shippingbox", Theme.wait)
        case "ready": ("bell", Theme.good)
        case "handed_over", "closed": ("checkmark.seal", Theme.good)
        case "cancelled": ("xmark.circle", Theme.muted)
        default: ("stethoscope", Theme.accent)
        }
        self.init(L("repair.status.\(status)"), symbol: symbol, color: color)
    }
}

extension Repair {
    /// Abschnitt im Ablauf von der Annahme bis zur Abholung; storniert hat keinen
    var stage: Int? {
        switch status {
        case "registered", "received": 0
        case "diagnosis": 1
        case "waiting_approval": 2
        case "in_repair", "parts", "external": 3
        case "quality": 4
        case "ready": 5
        case "handed_over", "closed": 6
        default: nil
        }
    }
}

/// Offene Reparaturen je Status, dringende zuerst; die Reiter oben grenzen ein und zählen
struct RepairsView: View {
    @Environment(AppModel.self) private var model
    private enum Filter: Hashable, CaseIterable { case all, mine, overdue, parts, ready }
    @State private var filter = Filter.all
    @State private var search = ""

    var body: some View {
        let all = model.workspace?.repairBoard(search: search) ?? [], flat = all.flatMap(\.repairs)
        let board = all.map { (status: $0.status, repairs: $0.repairs.filter { fits($0, filter) }) }.filter { !$0.repairs.isEmpty }
        VStack(spacing: 0) {
            SectionTabs(selection: $filter, tabs: Filter.allCases.map { ($0, title($0)) }, counts: Dictionary(uniqueKeysWithValues: Filter.allCases.map { f in (f, flat.count { fits($0, f) }) }))
            Page {
                if board.isEmpty { EmptyNote(L("shop.none"), icon: "stethoscope") }
                ForEach(board, id: \.status) { column in Card { ForEach(column.repairs) { row($0) } } header: { CountedTitle(L("repair.status.\(column.status)"), column.repairs.count) } }
                if model.workspace?.snapshot.truncated.repairs == true { Card { Text(L("shop.truncated")).font(.nx(.footnote)).foregroundStyle(Theme.muted) } }
            }
            .refreshable { await model.sync() }
        }
        .search($search, prompt: L("shop.search"))
        .task { await model.sync() }
        .screen(L("shop.repairs"))
    }
    private func title(_ filter: Filter) -> String {
        switch filter {
        case .all: L("shop.all")
        case .mine: L("shop.mine")
        case .overdue: L("ticket.overdue")
        case .parts: L("repair.partsMissing")
        case .ready: L("repair.status.ready")
        }
    }
    private func fits(_ r: Repair, _ filter: Filter) -> Bool {
        switch filter {
        case .all: true
        case .mine: r.assigneeId == model.workspace?.snapshot.user.id
        case .overdue: model.workspace?.isOverdue(r) == true
        case .parts: r.missesParts
        case .ready: r.status == "ready"
        }
    }
    private func row(_ r: Repair) -> some View {
        RouteLink(.repair(r.id)) {
            ListLine(number: r.number, title: r.deviceName, detail: [r.partnerName, r.serialNumber, r.storagePlace, r.promisedOn.map { L("order.dueUntil", Format.day(iso: $0)) } ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")) {
                PriorityLabel(priority: r.priority)
            } extra: {
                if model.workspace?.isOverdue(r) == true { StatusLabel(L("repair.overdue"), symbol: "clock.badge.exclamationmark", color: Theme.bad) }
                if r.missesParts { StatusLabel(L("repair.partsMissing"), symbol: "shippingbox", color: Theme.wait) }
                if model.workspace?.operations(for: r.id).isEmpty == false { PendingLabel() }
            }
        }
    }
}

struct RepairView: View {
    fileprivate enum Sheet: Identifiable, Hashable {
        case intake, findings, check, labor, photo, handover, status(Repair.Step), part(Product?), issue(Repair.Part, String), unused(Repair.Part), record(Repair.Check)
        var id: Self { self }
    }
    @Environment(AppModel.self) private var model
    @State private var sheet: Sheet?
    @State private var isScanning = false
    @State private var isWorking = false
    @State private var section = Section.data
    private enum Section: Hashable { case data, checks, parts, papers, history }
    let id: ObjectID

    var body: some View {
        let real = model.workspace?.resolve(id) ?? id
        LocalView(title: L("hit.repair"), local: model.workspace?.repair(id)) { try await model.api.repair(real) } content: { r in
            let writes = model.workspace?.snapshot.may("repair.write") == true, open = writes && !r.isSettled
            DocumentPage(selection: $section, first: .data, tabs: [(.data, L("section.data")), (.checks, L("section.findings")), (.parts, L("section.parts")), (.papers, L("repair.papers")), (.history, L("repair.history"))], counts: [.parts: r.parts.count]) {
                if let stage = r.stage {
                    StageTrack(names: [L("repair.intake"), L("repair.diagnosis"), L("stage.approval"), L("hit.repair"), L("repair.check"), L("handover.way.pickup")], current: stage, status: L("repair.status.\(r.status)"), isWaiting: ["waiting_approval", "parts", "external"].contains(r.status))
                }
            } keys: {
                if open {
                    Button(L("do.findings"), icon: "square.and.pencil") { sheet = .findings }.function()
                    if model.workspace?.snapshot.may("stock.write") == true { Button(L("do.part"), icon: "shippingbox") { sheet = .part(nil) }.function(.scan) }
                    Button(L("do.time"), icon: "clock") { sheet = .labor }.function(.paper)
                    Button(L("do.photo"), icon: "camera") { sheet = .photo }.function(.neutral)
                }
            } head: { header(r) } dock: { if writes { steps(r) } } content: {
                switch section {
                case .data: if isHandedOver(r) { Card { reportLink(r) } }; intake(r, open)
                case .checks: findings(r, open); checks(r, open)
                case .parts: parts(r, open); labor(r, open)
                case .papers:
                    papers(r, open: open, lends: writes && !["handed_over", "closed", "cancelled"].contains(r.status))
                    photos(r, writes && !["closed", "cancelled"].contains(r.status))
                case .history: history(r)
                }
            }
            .screen(r.number.isEmpty ? L("hit.repair") : r.number, detail: [L("hit.repair"), r.partnerName].filter { !$0.isEmpty }.joined(separator: " · "), look: .document) { if open { Button(L("scan.action"), icon: "qrcode.viewfinder") { isScanning = true } } }
            .sheet(isPresented: $isScanning) { ScannerView { code in Task { await scanned(code, r) } } }
            .sheet(item: $sheet) { sheet in
                switch sheet {
                case .intake: RepairFieldsView(repair: r, group: .intake)
                case .findings: RepairFieldsView(repair: r, group: .findings)
                case .check: NewCheckView(repair: r)
                case .record(let check): RecordCheckView(repair: r, check: check)
                case .labor: LaborView(repair: r)
                case .part(let product): PlanPartView(repair: r, product: product)
                case .issue(let part, let serial): IssuePartView(repair: r, part: part, serial: serial)
                case .unused(let part): UnusedPartView(repair: r, part: part)
                case .handover: RepairHandoverView(repair: r)
                case .status(let step): RepairStepView(repair: r, step: step)
                case .photo: PhotoCaptureView(asksForVisibility: true) { title, jpeg, visible, _ in await model.addPhoto(of: r, title: title, jpeg: jpeg, visible: visible) }
                }
            }
        }
    }

    // Abschnitte
    private func header(_ r: Repair) -> some View {
        Group {
            DocumentHead(title: r.deviceName) {
                StatusLabel(repair: r.status); PriorityLabel(priority: r.priority)
            } facts: {
                LabeledContent(L("capture.choosePartner"), value: r.partnerName)
                if let contact = r.contactName, !contact.isEmpty { LabeledContent(L("repair.contact"), value: contact) }
                LabeledContent(L("asset.serial"), value: [r.serialNumber, r.serialMissingReason].first { !$0.isEmpty } ?? "–")
                let maker = [r.manufacturer, r.model].filter { !$0.isEmpty }.joined(separator: " ")
                if !maker.isEmpty { LabeledContent(L("device.model"), value: maker) }
                if let name = r.assigneeName { LabeledContent(L("repair.assignee"), value: name) }
                if let day = r.promisedOn { LabeledContent(L("repair.promisedOn"), value: Format.day(iso: day)) }
                if !r.storagePlace.isEmpty { LabeledContent(L("repair.storagePlace"), value: r.storagePlace) }
                if let number = r.taskNumber { LabeledContent(L("ticket.title"), value: number) }
            }
            Card(L("repair.symptom")) {
                Text(r.symptom.isEmpty ? "–" : r.symptom).font(.nx(.subheadline)).textSelection(.enabled)
                if let waiting = model.workspace?.operations(for: r.id).count, waiting > 0 { Label(L("order.pending", waiting), icon: "arrow.triangle.2.circlepath").font(.nx(.subheadline)).foregroundStyle(Theme.wait) }
                if !r.isSettled, !["registered", "received"].contains(r.status) {
                    if r.approval.authorised { StatusLabel(L("repair.authorised"), symbol: "checkmark.seal", color: Theme.good) }
                    else { StatusLabel(L(r.approval.overBudget ? "repair.issue.REPAIR_BUDGET" : r.open.estimate ? "repair.estimateOpen" : "repair.notAuthorised"), symbol: "hourglass", color: Theme.wait) }
                }
                if let ci = r.ciId { RouteLink(.device(ci)) { Label(L("repair.device"), icon: "desktopcomputer") } }
            }
        }
    }

    /// Nächster Schritt und was dafür noch fehlt; bleibt in jedem Bereich unten stehen
    @ViewBuilder private func steps(_ r: Repair) -> some View {
        if let step = r.nextStep, !step.issues.isEmpty {
            let missing = L("repair.missing", step.issues.map { L("repair.issue.\($0)") }.joined(separator: ", "))
            if let target = step.issues.lazy.compactMap({ target(of: $0, r) }).first { Button(missing, icon: "exclamationmark.circle") { sheet = target }.buttonStyle(ActionStyle(tone: .wait)) }
            else { Label(missing, icon: "exclamationmark.circle").labelStyle(.compact).font(.nx(.subheadline)).foregroundStyle(Theme.wait).frame(maxWidth: .infinity, alignment: .leading) }
        }
        if !r.transitions.isEmpty {
            HStack(spacing: 8) {
                if let step = r.nextStep { Button(L("repair.step.\(step.to)"), icon: "arrow.right") { go(r, step) }.buttonStyle(ActionStyle(tone: .good, look: .solid)).disabled(!step.issues.isEmpty || isWorking) } else { Spacer(minLength: 0) }
                if !r.otherSteps.isEmpty {
                    MoreSteps(title: L("repair.otherStep")) { ForEach(r.otherSteps) { step in Button(L(r.needsOutcome(step.to) ? "repair.withoutRepair" : "repair.step.\(step.to)"), role: step.to == "cancelled" ? .destructive : nil) { go(r, step) } } }.disabled(isWorking)
                }
            }
        }
    }
    /// Nach der Übergabe steht der Bericht oben: Dann wartet die Kundschaft noch an der Theke darauf.
    private func isHandedOver(_ r: Repair) -> Bool { !Reference.isPending(r.id) && r.status == "handed_over" }
    private func reportLink(_ r: Repair) -> some View {
        PushLink { DocumentView(title: L("repair.reportPaper")) { try await model.api.repairPaper(r.id, "report") } } label: { Label(L("repair.reportPaper"), icon: "doc.text") }
    }
    /// Wo sich eine fehlende Angabe nachtragen lässt; alles andere geschieht im Büro oder beim Kunden.
    private func target(of issue: String, _ r: Repair) -> Sheet? {
        switch issue {
        case "symptom", "serialNumber", "backupDuty", "accessDuty", "REPAIR_NOT_AUTHORISED", "REPAIR_BUDGET": .intake
        case "diagnosis", "workSummary": .findings
        case "REPAIR_CHECKS_FAILED": r.checks.first { $0.result == "failed" }.map { .record($0) }
        case "REPAIR_MATERIAL_OPEN": r.parts.first { $0.open > 0 }.map { .issue($0, "") }
        default: nil
        }
    }
    private func go(_ r: Repair, _ step: Repair.Step) {
        if step.to == "handed_over" { sheet = .handover; return }
        // Fehlt noch eine Angabe, sagt die App welche und öffnet gleich die Stelle dafür
        if let issue = step.issues.first {
            model.notice = .server(L("repair.missing", step.issues.map { L("repair.issue.\($0)") }.joined(separator: ", ")))
            sheet = target(of: issue, r)
            return
        }
        if r.needsNote(step.to) || r.needsOutcome(step.to) { sheet = .status(step); return }
        isWorking = true
        Task {
            await model.submit { w, now in try w.setStatus(r, to: step.to, at: now) }
            isWorking = false
        }
    }

    private func findings(_ r: Repair, _ open: Bool) -> some View {
        Card(L("repair.findings")) {
            text(L("repair.diagnosis"), r.diagnosis)
            text(L("field.WorkSummary"), r.workSummary)
            if !r.internalNote.isEmpty { text(L("field.InternalNote"), r.internalNote) }
            if open { Button(L("repair.editFindings"), icon: "square.and.pencil") { sheet = .findings }.act() }
        }
    }
    private func text(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) { Text(title).font(.nx(.caption)).foregroundStyle(Theme.muted); Text(value.isEmpty ? "–" : value).textSelection(.enabled) }.accessibilityElement(children: .combine)
    }

    private func checks(_ r: Repair, _ open: Bool) -> some View {
        Card(L("repair.checks")) {
            if r.checks.isEmpty { Text(L("repair.noChecks")).foregroundStyle(Theme.muted) }
            ForEach(r.checks) { check in
                if open { Button { sheet = .record(check) } label: { CheckRow(check: check) }.buttonStyle(RowStyle()) } else { CheckRow(check: check) }
            }
            if open { Button(L("repair.addCheck"), icon: "plus") { sheet = .check }.act() }
        }
    }

    private func parts(_ r: Repair, _ open: Bool) -> some View {
        Card(L("repair.parts")) {
            if r.parts.isEmpty { Text(L("repair.noParts")).foregroundStyle(Theme.muted) }
            if !r.parts.isEmpty { LineHead() }
            ForEach(Array(r.parts.enumerated()), id: \.element.id) { index, part in
                Line(index + 1, part.name, detail: [part.productNumber, L("repair.partState", Quantity.display(part.issued), Quantity.display(part.quantity), part.unit)].filter { !$0.isEmpty }.joined(separator: " · "), quantity: "\(Quantity.display(part.quantity)) \(part.unit)") {
                    if part.open <= 0, (Quantity.decimal(part.quantity) ?? 0) > 0 { StatusLabel(L("repair.partDone"), symbol: "checkmark.circle", color: Theme.good) }
                    else if (Quantity.decimal(part.missing) ?? 0) > 0 { StatusLabel(L("repair.partsMissing"), symbol: "shippingbox", color: Theme.wait) }
                    if let unused = Quantity.decimal(part.unused ?? ""), unused > 0 { Text(L("repair.partUnused", Quantity.display(part.unused ?? ""), part.unit, part.unusedReason ?? "")).font(.nx(.caption)).foregroundStyle(Theme.muted) }
                    if open, model.workspace?.snapshot.may("stock.write") == true, (Quantity.decimal(part.quantity) ?? 0) > 0 {
                        HStack {
                            if part.open > 0 { Button(L("repair.issuePart"), icon: "checkmark") { use(part, r) }.actInline(.good, .solid).disabled(!r.approval.authorised || isWorking) }
                            Button(L("repair.leaveUnused")) { sheet = .unused(part) }.actInline(.bad).disabled(isWorking)
                        }
                    }
                }
            }
            if open, model.workspace?.snapshot.may("stock.write") == true { Button(L("repair.addPart"), icon: "plus") { sheet = .part(nil) }.act() }
        }
    }

    /// Liegt alles an einem Platz bereit, genügt der Tipp; sonst fragt die Maske nach
    private func use(_ part: Repair.Part, _ r: Repair) {
        guard (try? model.workspace?.use(part, in: r, at: .now)) != nil else { sheet = .issue(part, ""); return }
        isWorking = true
        Task { _ = await model.submit { w, now in try w.use(part, in: r, at: now) }; isWorking = false }
    }

    private func labor(_ r: Repair, _ open: Bool) -> some View {
        Card(L("repair.labor")) {
            ForEach(r.labor) { entry in
                VStack(alignment: .leading, spacing: 2) {
                    LabeledContent(L("repair.kind.\(entry.kind)"), value: L("repair.minutes", entry.minutes))
                    Text([Format.day(iso: entry.workOn), entry.userName, entry.description].filter { !$0.isEmpty }.joined(separator: " · ")).font(.nx(.caption)).foregroundStyle(Theme.muted)
                }
                .accessibilityElement(children: .combine)
            }
            if open { Button(L("repair.addLabor"), icon: "plus") { sheet = .labor }.act(.good) }
        }
    }

    private func photos(_ r: Repair, _ open: Bool) -> some View {
        Card(L("repair.files")) {
            let photos = r.files.compactMap(RemotePhoto.init)
            if !photos.isEmpty { PushLink { PhotoPager(photos: photos) } label: { Label(L("photo.browse", photos.count), icon: "photo.on.rectangle") } }
            ForEach(r.files) { file in
                VStack(alignment: .leading, spacing: 2) {
                    Text(file.fileName)
                    Text([L("repair.filePhase.\(file.phase)"), Format.dateTime(file.createdAt), L(file.customerVisible ? "repair.visible" : "message.internal")].joined(separator: " · ")).font(.nx(.caption)).foregroundStyle(Theme.muted)
                }
                .accessibilityElement(children: .combine)
            }
            ForEach((model.workspace?.operations(for: r.id) ?? []).filter(\.isPhoto)) { _ in PendingLabel() }
            if open { Button(L("photo.add"), icon: "camera") { sheet = .photo }.act(.scan) }
        }
    }

    private func intake(_ r: Repair, _ open: Bool) -> some View {
        Card(L("repair.intake")) {
            text(L("repair.condition"), r.condition)
            text(L("repair.accessories"), r.accessories)
            LabeledContent(L("repair.backupDuty"), value: r.backupDuty.map { L("repair.backup.\($0)") } ?? "–")
            LabeledContent(L("repair.accessDuty"), value: r.accessDuty.map { L("repair.access.\($0)") } ?? "–")
            if let limit = r.budgetLimit { LabeledContent(L("repair.budgetLimit"), value: Format.euro(limit)) }
            if open { Button(L("repair.editIntake"), icon: "square.and.pencil") { sheet = .intake }.act() }
        }
    }

    @ViewBuilder private func papers(_ r: Repair, open: Bool, lends: Bool) -> some View {
        if !Reference.isPending(r.id) { Card(L("repair.papers")) {
            PushLink { EstimatesView(repairID: r.id) } label: { Label(L("estimate.title"), icon: "signature") }
            PushLink { RmasView(repairID: r.id, isOpen: open) } label: { Label(r.open.rma > 0 ? L("rma.titleOpen", r.open.rma) : L("rma.title"), icon: "shippingbox.and.arrow.backward") }
            PushLink { OldPartsView(repairID: r.id, isOpen: open) } label: { Label(r.open.oldParts > 0 ? L("oldPart.titleOpen", r.open.oldParts) : L("oldPart.title"), icon: "arrow.3.trianglepath") }
            PushLink { LoansView(repairID: r.id, isOpen: lends) } label: { Label(r.open.loans > 0 ? L("loan.titleOpen", r.open.loans) : L("loan.title"), icon: "laptopcomputer.and.arrow.down") }
            PushLink { DocumentView(title: L("repair.intakePaper")) { try await model.api.repairPaper(r.id, "intake") } } label: { Label(L("repair.intakePaper"), icon: "doc.text") }
            PushLink { DocumentView(title: L("repair.label")) { try await model.api.repairLabel(r.id) } } label: { Label(L("repair.label"), icon: "tag") }
            reportLink(r)
        } }
    }

    private func history(_ r: Repair) -> some View {
        Card(L("repair.history")) {
            ForEach(r.events.reversed()) { event in
                VStack(alignment: .leading, spacing: 2) {
                    Text([event.to.map { L("repair.status.\($0)") } ?? "", event.note].filter { !$0.isEmpty }.joined(separator: ": ")).font(.nx(.subheadline))
                    Text("\(Format.dateTime(event.createdAt)) · \(event.createdBy)").font(.nx(.caption)).foregroundStyle(Theme.muted)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    /// In der offenen Akte: ein Teil wird entnommen oder geplant, ein Lagerort wird zum Lagerplatz.
    private func scanned(_ code: ScannedCode, _ r: Repair) async {
        var place = model.workspace?.stockLocation(code)?.code, hit: MaterialHit?
        guard await model.attempt({
            guard place == nil else { return }
            hit = try await model.material(code)
            if hit == nil, case .number(let text) = code { place = try await model.api.find(code: text).first { $0.type == .location }?.number }
        }) else { return }
        if let place {
            var form = RepairForm(r)
            form.storagePlace = place
            let new = form
            await model.submit { w, now in try w.update(r, new, at: now) }
        } else if let hit {
            if let part = r.parts.first(where: { $0.productId == hit.product.id && $0.open > 0 }) { sheet = .issue(part, hit.serial ?? "") } else { sheet = .part(Product(hit.product)) }
        } else { model.notice = .key("repair.scanUnknown") }
    }
}

private struct CheckRow: View {
    let check: Repair.Check
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(check.title).foregroundStyle(Theme.ink)
            HStack(spacing: 12) {
                CheckLabel(result: check.result)
                Text(L("repair.phase.\(check.phase)")).font(.nx(.caption)).foregroundStyle(Theme.muted)
                if let value = check.measured { Text("\(Quantity.display(value)) \(check.unit)").font(.nx(.caption)).foregroundStyle(Theme.muted) }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct CheckLabel: View {
    let result: String
    var body: some View {
        switch result {
        case "passed": StatusLabel(L("check.passed"), symbol: "checkmark.circle.fill", color: Theme.good)
        case "failed": StatusLabel(L("check.failed"), symbol: "xmark.circle.fill", color: Theme.bad)
        case "not_applicable": StatusLabel(L("check.not_applicable"), symbol: "minus.circle", color: Theme.muted)
        default: StatusLabel(L("check.open"), symbol: "circle", color: Theme.accent)
        }
    }
}

// ── Eingaben ──

private struct IntakeFields: View {
    @Binding var form: RepairForm
    var body: some View {
        Card(L("repair.intake")) {
            Field(L("repair.symptom"), text: $form.symptom, axis: .vertical).lineLimit(2...8)
            Field(L("repair.condition"), text: $form.condition, axis: .vertical).lineLimit(1...5)
            Field(L("repair.accessories"), text: $form.accessories, axis: .vertical).lineLimit(1...4)
            Choice(L("repair.backupDuty"), selection: $form.backupDuty) { choices(["customer", "provider", "not_needed"], "backup") }
            Choice(L("repair.accessDuty"), selection: $form.accessDuty) { choices(["not_needed", "customer_present", "on_request", "vault"], "access") }
            if form.accessDuty == "vault" { Field(L("repair.vaultReference"), text: $form.vaultReference) }
        }
        Card {
            Field(L("repair.storagePlace"), text: $form.storagePlace)
            Choice(L("repair.priority"), selection: $form.priority) { ForEach(1...4, id: \.self) { Text(L("priority.\($0)")).tag($0) } }
            Field(L("repair.budgetLimit"), text: $form.budgetLimit).keyboardType(.decimalPad)
        } footer: { Text(L("repair.budgetHint")) }
    }
    private func choices(_ values: [String], _ prefix: String) -> some View {
        Group { Text(L("capture.choose")).tag(""); ForEach(values, id: \.self) { Text(L("repair.\(prefix).\($0)")).tag($0) } }
    }
}

private struct SerialFields: View {
    @Environment(AppModel.self) private var model
    @State private var isScanning = false
    @Binding var form: RepairForm
    var body: some View {
        Field(L("asset.serial"), text: $form.serialNumber).textInputAutocapitalization(.characters).autocorrectionDisabled()
        Button(L("repair.scanSerial"), icon: "barcode.viewfinder") { isScanning = true }.act(.scan)
            .sheet(isPresented: $isScanning) { ScannerView { if case .number(let number) = $0 { form.serialNumber = number } else { model.notice = .key("scan.ownLabel") } } }
        if form.serialNumber.isEmpty { Field(L("repair.serialMissingReason"), text: $form.serialMissingReason) }
    }
}

private struct RepairFieldsView: View {
    enum Group { case intake, findings }
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// Stand beim Öffnen: Nur was hier geändert wird, geht an den Server.
    @State private var original: Repair
    @State private var form: RepairForm
    private let group: Group

    init(repair: Repair, group: Group) {
        self.group = group
        _original = State(initialValue: repair)
        _form = State(initialValue: RepairForm(repair))
    }

    var body: some View {
        Page {
            switch group {
            case .intake:
                Card(L("repair.device")) { Field(L("asset.name"), text: $form.deviceName); SerialFields(form: $form) }
                IntakeFields(form: $form)
            case .findings:
                Card { Field(L("repair.diagnosis"), text: $form.diagnosis, axis: .vertical).lineLimit(3...12) } footer: { Text(L("repair.secretHint")) }
                Card { Field(L("field.WorkSummary"), text: $form.workSummary, axis: .vertical).lineLimit(3...12) } footer: { Text(L("repair.workHint")) }
                Card { Field(L("field.InternalNote"), text: $form.internalNote, axis: .vertical).lineLimit(2...8) }
            }
        }
        .sheetActions(L(group == .intake ? "repair.intake" : "repair.findings")) { await save() }
    }
    private func save() async {
        let (original, form) = (original, form)
        do { if try form.changes(from: RepairForm(original)).isEmpty { dismiss(); return } } catch { model.notice = Notice(error); return }
        if await model.submit({ w, now in try w.update(original, form, at: now) }) != nil { dismiss() }
    }
}

/// Gerät annehmen: aus einem Ticket, zu einem bekannten Gerät oder am Tresen
struct RepairIntakeView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var partner: Partner?
    @State private var asset = ""
    @State private var assets: [Asset] = []
    @State private var form = RepairForm()
    @State private var receives = true
    @State private var isNew = false
    @State private var walkIn = WalkIn()
    @State private var known: [Partner] = []
    @State private var keepsRecord = true
    @State private var deviceType = "workstation"
    @State private var ticketing = IntakeTicket.auto
    var ticket: Ticket?
    var device: Device?
    /// Schon ausgewählter Kunde
    var customer: Partner?
    let onDone: @MainActor (ObjectID) -> Void

    var body: some View {
        Page {
            Card {
                if let device { LabeledContent(L("capture.choosePartner"), value: device.master.partner?.name ?? "") }
                else if ticket != nil { LabeledContent(L("capture.choosePartner"), value: partner?.name ?? "") }
                else {
                    if mayCreate { Choice(L("intake.who"), selection: $isNew) { Text(L("intake.known")).tag(false); Text(L("intake.new")).tag(true) }.choiceLook(.tabs) }
                    if !isNew { PushLink { PartnerPicker(selection: $partner) } label: { LabeledContent(L("capture.choosePartner"), value: partner?.name ?? L("capture.choose")) } }
                }
                if let ticket { LabeledContent(L("ticket.title"), value: ticket.number) }
            }
            if isWalkIn { WalkInFields(walkIn: $walkIn, known: known) { partner = $0; isNew = false } }
            Card(L("repair.device")) {
                if device == nil, !isWalkIn, !assets.isEmpty {
                    Choice(L("repair.knownDevice"), selection: $asset) { Text(L("repair.otherDevice")).tag(""); ForEach(assets) { Text([$0.name, $0.serialNumber].filter { !$0.isEmpty }.joined(separator: " · ")).tag($0.id) } }
                }
                Field(L("asset.name"), text: $form.deviceName)
                SerialFields(form: $form)
                if canRecord {
                    Toggle(L("intake.record"), isOn: $keepsRecord)
                    if keepsRecord { Choice(L("asset.type"), selection: $deviceType) { ForEach(Workspace.foreignTypes, id: \.self) { Text(L("asset.type.\($0)")).tag($0) } } }
                }
            }
            IntakeFields(form: $form)
            if ticket == nil, may("ticket.create") { Card { Choice(L("intake.openTicket"), selection: $ticketing) { ForEach(IntakeTicket.allCases, id: \.self) { Text(L("intake.ticket.\($0.rawValue)")).tag($0) } } } footer: { Text(L("intake.ticketHint")) } }
            Card { Toggle(L("repair.receiveNow"), isOn: $receives) } footer: {
                Text(receives && !form.missingForReceipt.isEmpty ? L("repair.missing", form.missingForReceipt.map { L("repair.issue.\($0)") }.joined(separator: ", ")) : L("repair.receiveHint"))
            }
        }
        .onAppear(perform: prepare)
        .task(id: partner?.id) {
            guard device == nil, let partner else { return }
            assets = (try? await model.api.devices(ofPartner: partner.id)) ?? []
        }
        .findsKnown(walkIn, isActive: isWalkIn, known: $known)
        .onChange(of: asset) { _, id in
            guard let chosen = assets.first(where: { $0.id == id }) else { return }
            (form.deviceName, form.serialNumber) = (chosen.name, chosen.serialNumber)
        }
        .sheetActions(L("shop.takeInTitle"), confirm: L("repair.takeIn"), isValid: (isWalkIn ? walkIn.missing.isEmpty && (known.isEmpty || walkIn.isSeparate) : partner != nil || device != nil) && !form.deviceName.trimmingCharacters(in: .whitespaces).isEmpty && (!receives || form.missingForReceipt.isEmpty)) {
            await save()
        }
    }
    private func may(_ permission: String) -> Bool { model.workspace?.snapshot.may(permission) == true }
    private var mayCreate: Bool { may("partner.walkin") || may("partner.write") }
    private var isWalkIn: Bool { isNew && ticket == nil && device == nil }
    private var canRecord: Bool { device == nil && (isWalkIn || asset.isEmpty) && may("ci.write") }
    private func save() async {
        let type = canRecord && keepsRecord ? deviceType : nil, ticketing = ticketing
        if isWalkIn {
            let (customer, form, receives) = (walkIn, form, receives)
            await finish(await model.submit({ w, now in try w.newRepair(walkIn: customer, deviceType: type, ticketing: ticketing, form: form, receive: receives, at: now) }))
            return
        }
        guard let owner = device?.record.partnerId ?? partner?.id else { return }
        let ci = device?.id ?? (asset.isEmpty ? nil : asset), name = device?.master.partner?.name ?? partner?.name ?? ""
        let (ticket, form, receives) = (ticket?.id, form, receives)
        await finish(await model.submit({ w, now in try w.newRepair(partner: owner, partnerName: name, asset: ci, ticket: ticket, deviceType: type, ticketing: ticketing, form: form, receive: receives, at: now) }))
    }
    private func finish(_ made: PendingOperation?) async {
        guard let made else { return }
        dismiss()
        onDone(model.workspace?.resolve(made.createdID) ?? made.createdID)
    }
    private func prepare() {
        guard partner == nil, form == RepairForm() else { return }
        partner = customer
        if let ticket {
            partner = model.workspace?.partner(ticket.partnerId)
            (form.symptom, form.priority) = (ticket.description.isEmpty ? ticket.title : ticket.description, min(max(ticket.priority, 1), 4))
        }
        if let device { (form.deviceName, form.serialNumber) = (device.record.name, device.record.serial) }
    }
}

extension View {
    /// Fragt nach einer Tipppause, ob es einen Kunden mit dieser Rufnummer oder E-Mail-Adresse schon gibt. Ohne Verbindung prüft der Server bei der Übertragung.
    func findsKnown(_ walkIn: WalkIn, isActive: Bool, known: Binding<[Partner]>) -> some View { modifier(KnownCustomers(walkIn: walkIn, isActive: isActive, known: known)) }
}
private struct KnownCustomers: ViewModifier {
    @Environment(AppModel.self) private var model
    let walkIn: WalkIn
    let isActive: Bool
    @Binding var known: [Partner]
    func body(content: Content) -> some View {
        content.task(id: walkIn.searchKeys) {
            guard isActive, (try? await Task.sleep(for: .milliseconds(600))) != nil else { return }
            var found: [Partner] = []
            for key in walkIn.searchKeys where key.count >= 6 { found += ((try? await model.api.intakeLookup(key))?.customers ?? []).map(\.partner).filter { hit in !found.contains { $0.id == hit.id } } }
            if !Task.isCancelled { known = found }
        }
    }
}

struct WalkInFields: View {
    @Binding var walkIn: WalkIn
    let known: [Partner]
    let choose: @MainActor (Partner) -> Void
    var body: some View {
        Card {
            Toggle(L("intake.company"), isOn: $walkIn.isCompany)
            if walkIn.isCompany { Field(L("intake.companyName"), text: $walkIn.name).textContentType(.organizationName) }
            Field(L("intake.firstName"), text: $walkIn.firstName).textContentType(.givenName)
            Field(L("intake.lastName"), text: $walkIn.lastName).textContentType(.familyName)
            Field(L("intake.phone"), text: $walkIn.phone).keyboardType(.phonePad).textContentType(.telephoneNumber)
            Field(L("intake.email"), text: $walkIn.email).keyboardType(.emailAddress).textContentType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
        } header: { Text(L("intake.new")) } footer: { Text(L("intake.contactHint")) }
        if !known.isEmpty {
            Card {
                ForEach(known) { partner in Button { choose(partner) } label: { VStack(alignment: .leading) { Text(partner.name); Text(partner.number).font(.nx(.caption)).foregroundStyle(Theme.muted) } }.buttonStyle(RowStyle()) }
                Toggle(L("intake.separate"), isOn: $walkIn.isSeparate)
            } header: { Text(L("intake.alreadyKnown")) } footer: { Text(L("intake.separateHint")) }
        }
        Card(L("intake.address")) {
            Field(L("intake.street"), text: $walkIn.street).textContentType(.streetAddressLine1)
            Field(L("intake.postalCode"), text: $walkIn.postalCode).keyboardType(.numberPad).textContentType(.postalCode)
            Field(L("intake.city"), text: $walkIn.city).textContentType(.addressCity)
        }
    }
}

private struct RepairStepView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""
    @State private var outcome = "no_fault"
    let repair: Repair
    let step: Repair.Step

    var body: some View {
        Page {
            if repair.needsOutcome(step.to) {
                Card { Choice(L("repair.outcome"), selection: $outcome) { ForEach(["no_fault", "not_repairable", "declined"], id: \.self) { Text(L("repair.outcome.\($0)")).tag($0) } } } footer: { Text(L("repair.outcomeHint")) }
            }
            Card { Field(L("ticket.note"), text: $note, axis: .vertical).lineLimit(2...8) }
        }
        .sheetActions(L(repair.needsOutcome(step.to) ? "repair.withoutRepair" : "repair.step.\(step.to)"), isValid: !note.trimmingCharacters(in: .whitespaces).isEmpty) {
            let (r, to, result, note) = (repair, step.to, repair.needsOutcome(step.to) ? outcome : nil, note)
            if await model.submit({ w, now in try w.setStatus(r, to: to, outcome: result, note: note, at: now) }) != nil { dismiss() }
        }
    }
}

private struct NewCheckView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var phase: String
    @State private var isMeasured = false
    @State private var unit = ""
    @State private var low = ""
    @State private var high = ""
    private let repair: Repair

    init(repair: Repair) {
        self.repair = repair
        _phase = State(initialValue: repair.status == "quality" ? "quality" : "diagnosis")
    }
    var body: some View {
        Page {
            Card {
                Field(L("check.title"), text: $title)
                Choice(L("repair.phase"), selection: $phase) { Text(L("repair.phase.diagnosis")).tag("diagnosis"); Text(L("repair.phase.quality")).tag("quality") }
            }
            Card {
                Toggle(L("check.measured"), isOn: $isMeasured)
                if isMeasured {
                    Field(L("check.unit"), text: $unit)
                    Field(L("check.min"), text: $low).keyboardType(.numbersAndPunctuation)
                    Field(L("check.max"), text: $high).keyboardType(.numbersAndPunctuation)
                }
            } footer: { Text(L("check.measuredHint")) }
        }
        .sheetActions(L("repair.addCheck"), isValid: !title.trimmingCharacters(in: .whitespaces).isEmpty) {
            let (r, title, phase) = (repair, title, phase), (unit, low, high) = isMeasured ? (unit, low, high) : ("", "", "")
            if await model.submit({ w, now in try w.addCheck(to: r, title: title, phase: phase, unit: unit, min: low, max: high, at: now) }) != nil { dismiss() }
        }
    }
}

private struct RecordCheckView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var result: String
    @State private var measured: String
    @State private var note: String
    private let repair: Repair
    private let check: Repair.Check

    init(repair: Repair, check: Repair.Check) {
        (self.repair, self.check) = (repair, check)
        _result = State(initialValue: check.result == "open" ? "passed" : check.result)
        _measured = State(initialValue: check.measured ?? "")
        _note = State(initialValue: check.note)
    }
    private var hasLimits: Bool { check.minValue != nil || check.maxValue != nil }

    var body: some View {
        Page {
            Card { Text(check.title).font(.nx(.headline)) }
            if hasLimits || !check.unit.isEmpty {
                Card { Field("\(L("check.value")) \(check.unit)".trimmingCharacters(in: .whitespaces), text: $measured).keyboardType(.numbersAndPunctuation) } footer: {
                    if hasLimits { Text(L("check.range", check.minValue.map { Quantity.display($0) } ?? "–", check.maxValue.map { Quantity.display($0) } ?? "–", check.unit)) }
                }
            }
            // Ein Messwert mit Grenzen entscheidet selbst
            if !hasLimits || measured.isEmpty { Card { Choice(L("check.result"), selection: $result) { ForEach(["passed", "failed", "not_applicable", "open"], id: \.self) { Text(L("check.\($0)")).tag($0) } }.choiceLook(.list) } }
            Card { Field(L("report.note"), text: $note, axis: .vertical).lineLimit(1...5) }
        }
        .sheetActions(L("repair.check")) {
            let (r, check, chosen) = (repair, check, hasLimits && !measured.isEmpty ? nil : result), (measured, note) = (measured, note)
            if await model.submit({ w, now in try w.record(check, in: r, result: chosen, measured: measured, note: note, at: now) }) != nil { dismiss() }
        }
    }
}

private struct LaborView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var kind: String
    @State private var minutes = 15
    @State private var text = ""
    private let repair: Repair

    init(repair: Repair) {
        self.repair = repair
        _kind = State(initialValue: repair.laborKind)
    }
    var body: some View {
        Page {
            Card {
            Choice(L("repair.kind"), selection: $kind) { ForEach(["diagnosis", "repair", "quality"], id: \.self) { Text(L("repair.kind.\($0)")).tag($0) } }
            VStack(alignment: .leading, spacing: 5) {
                FieldTitle(L("repair.labor"))
                Nudge(title: L("repair.labor"), value: L("repair.minutes", minutes)) { minutes = max(5, minutes - 5) } onPlus: { minutes = min(600, minutes + 5) }
            }
            Field(L("capture.description"), text: $text, axis: .vertical).lineLimit(1...6)
            }
        }
        .sheetActions(L("repair.addLabor")) {
            let (r, kind, minutes, text) = (repair, kind, minutes, text)
            if await model.submit({ w, now in try w.addLabor(to: r, kind: kind, minutes: minutes, description: text, at: now) }) != nil { dismiss() }
        }
    }
}

/// Artikel wählen: scannen oder suchen
struct ProductPicker: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var found: [Product] = []
    @State private var isSearching = false
    @State private var isScanning = false
    /// Auch Dienstleistungen und Pauschalen finden, nicht nur Lagerware
    var services = false
    let onPick: @MainActor (Product) -> Void

    var body: some View {
        let known = model.workspace?.products(matching: search) ?? [], others = found.filter { hit in !known.contains { $0.id == hit.id } }
        Card {
            Button(L("scan.action"), icon: "qrcode.viewfinder") { isScanning = true }.act(.scan)
                .sheet(isPresented: $isScanning) { ScannerView { code in Task { await scanned(code) } } }
            TextField(L("material.search"), text: $search).submitLabel(.search).onSubmit(find)
            if isSearching { ProgressView().accessibilityLabel(L("state.loading")) }
            ForEach(known + others) { p in Button { onPick(p) } label: { VStack(alignment: .leading) { Text(p.name); Text(p.number).font(.nx(.caption)).foregroundStyle(Theme.muted) } }.buttonStyle(RowStyle()) }
        } header: { Text(L("material.search")) } footer: { Text(L("material.searchHint")) }
    }
    private func find() {
        guard search.count >= 2 else { return }
        isSearching = true
        Task {
            do { found = try await model.api.searchProducts(search, services: services) } catch { if model.workspace?.products(matching: search).isEmpty != false { model.notice = Notice(error) } }
            isSearching = false
        }
    }
    private func scanned(_ code: ScannedCode) async {
        _ = await model.attempt {
            guard let hit = try await model.material(code) else { throw InputError.notFound }
            onPick(Product(hit.product))
        }
    }
}

private struct PlanPartView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var product: Product?
    @State private var quantity = "1"
    private let repair: Repair

    init(repair: Repair, product: Product?) {
        self.repair = repair
        _product = State(initialValue: product)
    }
    var body: some View {
        Page {
            if let product {
                Card {
                    LabeledContent(L("material.product"), value: product.name)
                    Button(L("material.other")) { self.product = nil }.act()
                }
                Card { Field("\(L("material.quantity")) (\(product.unit))", text: $quantity).keyboardType(.decimalPad) } footer: { Text(L("repair.planHint")) }
            } else { ProductPicker { product = $0 } }
        }
        .sheetActions(L("repair.addPart"), isValid: product != nil) {
            guard let product else { return }
            let (r, quantity) = (repair, quantity)
            if await model.submit({ w, now in try w.plan(product, quantity: quantity, for: r, at: now) }) != nil { dismiss() }
        }
    }
}

/// Nicht gebrauchtes Teil: Menge und ausführliche Begründung
private struct UnusedPartView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var quantity: String
    @State private var reason = ""
    @State private var serials = ""
    private let repair: Repair
    private let part: Repair.Part

    init(repair: Repair, part: Repair.Part) {
        (self.repair, self.part) = (repair, part)
        _quantity = State(initialValue: part.open > 0 ? "\(part.open)" : Quantity.editable(part.issued))
    }
    private var asksSerials: Bool { part.tracking == .serial && (Quantity.decimal(part.issued) ?? 0) > 1 }
    var body: some View {
        Page {
            Card {
                LabeledContent(L("material.product"), value: part.name)
                Field(L("repair.unusedReason"), text: $reason, axis: .vertical).lineLimit(3...8)
            } footer: { Text(L("repair.unusedHint")) }
            Card {
                if (Quantity.decimal(part.quantity) ?? 0) > 1 { Field("\(L("material.quantity")) (\(part.unit))", text: $quantity).keyboardType(.decimalPad) }
                if asksSerials { Field(L("repair.unusedSerials"), text: $serials).textInputAutocapitalization(.characters).autocorrectionDisabled() }
            }
        }
        .sheetActions(L("repair.leaveUnused"), isValid: reason.trimmingCharacters(in: .whitespacesAndNewlines).count >= Workspace.reasonLength) {
            let (r, part, quantity, reason) = (repair, part, quantity, reason), list = asksSerials ? serials.split(whereSeparator: { " ,;\n".contains($0) }).map(String.init) : []
            if await model.submit({ w, now in try w.leaveUnused(part, in: r, quantity: quantity, reason: reason, serials: list, at: now) }) != nil { dismiss() }
        }
    }
}

private struct IssuePartView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var sources: [PartSource]?
    @State private var source: PartSource?
    @State private var quantity: String
    @State private var serial: String
    @State private var isScanning = false
    private let repair: Repair
    private let part: Repair.Part

    init(repair: Repair, part: Repair.Part, serial: String) {
        (self.repair, self.part) = (repair, part)
        _serial = State(initialValue: serial)
        _quantity = State(initialValue: part.tracking == .serial ? "1" : "\(part.open)")
    }
    private func describe(_ s: PartSource) -> String {
        var words = [s.location, s.serial ?? s.batch ?? "", "\(Quantity.display(s.quantity)) \(part.unit)"]
        if s.reserved { words.append(L("stock.state.reserved")) }
        return words.filter { !$0.isEmpty }.joined(separator: " · ")
    }
    var body: some View {
        Page {
            Card {
            LabeledContent(L("material.product"), value: part.name)
            if let sources {
                if sources.isEmpty { Text(L("repair.noSource")).foregroundStyle(Theme.muted) } else {
                    Choice(L("material.location"), selection: $source) {
                        ForEach(sources) { s in Text(describe(s)).tag(PartSource?.some(s)) }
                    }
                    .choiceLook(.list)
                }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
            if part.tracking == .serial {
                Field(L("material.serial"), text: $serial).textInputAutocapitalization(.characters).autocorrectionDisabled()
                Button(L("repair.scanSerial"), icon: "barcode.viewfinder") { isScanning = true }.act(.scan)
            } else { Field("\(L("material.quantity")) (\(part.unit))", text: $quantity).keyboardType(.decimalPad) }
            }
        }
        .task {
            if repair.sources != nil { sources = model.workspace?.sources(of: part, in: repair) ?? [] } else { _ = await model.attempt { sources = try await model.api.sources(of: part) } }
            source = sources?.first { !serial.isEmpty && $0.serial == serial } ?? sources?.first
            if serial.isEmpty { serial = source?.serial ?? "" }
        }
        .onChange(of: source) { _, new in if let number = new?.serial { serial = number } }
        .sheet(isPresented: $isScanning) { ScannerView { code in Task { _ = await model.attempt { serial = try await model.material(code)?.serial ?? serial } } } }
        .sheetActions(L("repair.issuePart"), isValid: source != nil && (part.tracking != .serial || !serial.isEmpty)) {
            guard let source else { return }
            let (r, part, quantity, serial) = (repair, part, quantity, serial)
            if await model.submit({ w, now in try w.issue(part, in: r, from: source, quantity: quantity, serial: serial, at: now) }) != nil { dismiss() }
        }
    }
}

struct RepairHandoverView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var way = "pickup"
    @State private var name = ""
    @State private var accessories: String
    @State private var tracking = ""
    @State private var note = ""
    @State private var signature = Signature()
    private let repair: Repair
    private let onDone: @MainActor () -> Void

    init(repair: Repair, onDone: @escaping @MainActor () -> Void = {}) {
        (self.repair, self.onDone) = (repair, onDone)
        _accessories = State(initialValue: repair.accessories)
    }
    var body: some View {
        Page {
            Card {
                Choice(L("handover.way"), selection: $way) { ForEach(["pickup", "delivery", "shipping", "disposed"], id: \.self) { Text(L("handover.way.\($0)")).tag($0) } }
                Field(L("handover.name"), text: $name).textContentType(.name)
                Field(L("repair.accessories"), text: $accessories, axis: .vertical).lineLimit(1...4)
                if way == "shipping" { Field(L("handover.tracking"), text: $tracking).textInputAutocapitalization(.characters).autocorrectionDisabled() }
            } footer: { Text(L("handover.repairHint")) }
            SignatureSection(signature: $signature, hint: L("handover.signatureHint"))
            Card { Field(L("report.note"), text: $note, axis: .vertical).lineLimit(1...4) }
        }
        .sheetActions(L("handover.title"), confirm: L("handover.confirm"), isValid: !name.trimmingCharacters(in: .whitespaces).isEmpty && (!["pickup", "delivery"].contains(way) || signature.isSet || !note.trimmingCharacters(in: .whitespaces).isEmpty)) {
            let (r, way, name, accessories) = (repair, way, name, accessories), (note, png) = (note, signature.png), number = way == "shipping" ? tracking : ""
            if await model.submit({ w, now in try w.handOver(r, way: way, name: name, accessories: accessories, tracking: number, note: note, signature: png, at: now) }) != nil {
                dismiss()
                onDone()
            }
        }
    }
}
