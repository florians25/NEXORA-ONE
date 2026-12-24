import NexoraCore
import SwiftUI

extension StatusLabel {
    init(repair status: String) {
        let (symbol, color): (String, Color) = switch status {
        case "registered": ("tray", Theme.accent)
        case "received": ("tray.and.arrow.down", Theme.accent)
        case "waiting_approval", "parts": ("hourglass", Theme.wait)
        case "external": ("shippingbox", Theme.wait)
        case "ready": ("bell", Theme.good)
        case "handed_over", "closed": ("checkmark.seal", Theme.good)
        case "cancelled": ("xmark.circle", .secondary)
        default: ("stethoscope", Theme.accent)
        }
        self.init(L("repair.status.\(status)"), symbol: symbol, color: color)
    }
}

/// Offene Reparaturen je Status, dringende zuerst
struct RepairsView: View {
    @Environment(AppModel.self) private var model
    @State private var isMine = false
    @State private var search = ""

    var body: some View {
        RemoteView { try await model.api.repairBoard(mine: isMine) } content: { board, reload in
            let columns = board.value.map { ($0.status, $0.items.filter(matches)) }.filter { !$0.1.isEmpty }
            List {
                Section { Picker(L("shop.filter"), selection: $isMine) { Text(L("shop.all")).tag(false); Text(L("shop.mine")).tag(true) }.pickerStyle(.segmented) }
                if columns.isEmpty { ContentUnavailableView(L("shop.none"), systemImage: "stethoscope") }
                ForEach(columns, id: \.0) { status, cards in Section("\(L("repair.status.\(status)")) (\(cards.count))") { ForEach(cards) { row($0) } } }
            }
            .searchable(text: $search, prompt: Text(L("shop.search")))
            .onChange(of: isMine) { Task { await reload() } }
        }
        .navigationTitle(L("shop.repairs"))
    }
    private func matches(_ card: RepairBoard.Card) -> Bool { search.isEmpty || [card.number, card.device, card.partnerName, card.storagePlace].contains { $0.localizedStandardContains(search) } }
    private func row(_ card: RepairBoard.Card) -> some View {
        NavigationLink(value: Route.repair(card.id)) {
            VStack(alignment: .leading, spacing: 4) {
                Text(card.device).font(.headline)
                Text("\(card.number) · \(card.partnerName)").font(.subheadline).foregroundStyle(Color.secondary)
                HStack(spacing: 12) {
                    PriorityLabel(priority: card.priority)
                    if !card.storagePlace.isEmpty { Label(card.storagePlace, systemImage: "archivebox").labelStyle(.compact).font(.caption).foregroundStyle(Color.secondary) }
                }
                if card.overdue { StatusLabel(L("repair.overdue"), symbol: "clock.badge.exclamationmark", color: Theme.bad) }
                if card.partsMissing { StatusLabel(L("repair.partsMissing"), symbol: "shippingbox", color: Theme.wait) }
            }
            .accessibilityElement(children: .combine)
        }
    }
}

struct RepairView: View {
    fileprivate enum Sheet: Identifiable, Hashable {
        case intake, findings, check, labor, photo, handover, status(Repair.Step), part(Product?), issue(Repair.Part, String), record(Repair.Check)
        var id: Self { self }
    }
    @Environment(AppModel.self) private var model
    @State private var sheet: Sheet?
    @State private var isScanning = false
    @State private var isWorking = false
    let id: ObjectID

    var body: some View {
        RemoteView { try await model.api.repair(id) } content: { r, reload in
            let writes = model.workspace?.snapshot.may("repair.write") == true, open = writes && !r.isSettled
            List {
                header(r)
                if writes { steps(r, reload) }
                findings(r, open)
                checks(r, open)
                parts(r, open)
                labor(r, open)
                photos(r, writes && !["closed", "cancelled"].contains(r.status))
                intake(r, open)
                papers(r)
                history(r)
            }
            .navigationTitle(r.number)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { if open { ToolbarItem(placement: .primaryAction) { Button(L("scan.action"), systemImage: "qrcode.viewfinder") { isScanning = true } } } }
            .sheet(isPresented: $isScanning) { ScannerView { code in Task { await scanned(code, r, reload) } } }
            .sheet(item: $sheet) { sheet in
                switch sheet {
                case .intake: RepairFieldsView(repair: r, group: .intake, reload: reload)
                case .findings: RepairFieldsView(repair: r, group: .findings, reload: reload)
                case .check: NewCheckView(repair: r, reload: reload)
                case .record(let check): RecordCheckView(check: check, reload: reload)
                case .labor: LaborView(repair: r, reload: reload)
                case .part(let product): PlanPartView(repair: r, product: product, reload: reload)
                case .issue(let part, let serial): IssuePartView(part: part, serial: serial, reload: reload)
                case .handover: RepairHandoverView(repair: r, reload: reload)
                case .status(let step): RepairStepView(repair: r, step: step, reload: reload)
                case .photo: PhotoCaptureView(asksForVisibility: true) { title, jpeg, visible in
                    let done = await model.attempt { try await model.api.upload(photo: jpeg, title: title, to: r, visible: visible) }
                    await reload()
                    return done
                }
                }
            }
        }
    }

    // Abschnitte
    private func header(_ r: Repair) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Text(r.deviceName).font(.title3.bold())
                HStack(spacing: 12) { StatusLabel(repair: r.status); PriorityLabel(priority: r.priority) }
                Text(r.partnerName)
                Text(r.symptom).font(.subheadline).textSelection(.enabled)
                ProgressView(value: Double(r.progress), total: 100).accessibilityLabel(L("repair.progress"))
            }
            if !r.storagePlace.isEmpty { LabeledContent(L("repair.storagePlace"), value: r.storagePlace) }
            if let day = r.promisedOn { LabeledContent(L("repair.promisedOn"), value: Format.day(iso: day)) }
            if let number = r.taskNumber { LabeledContent(L("ticket.title"), value: number) }
            if let ci = r.ciId { NavigationLink(value: Route.device(ci)) { Label(L("repair.device"), systemImage: "desktopcomputer") } }
            if !r.isSettled, !["registered", "received"].contains(r.status) {
                if r.approval.authorised { StatusLabel(L("repair.authorised"), symbol: "checkmark.seal", color: Theme.good) }
                else { StatusLabel(L(r.approval.overBudget ? "repair.issue.REPAIR_BUDGET" : r.open.estimate ? "repair.estimateOpen" : "repair.notAuthorised"), symbol: "hourglass", color: Theme.wait) }
            }
        }
    }

    @ViewBuilder private func steps(_ r: Repair, _ reload: @escaping @MainActor () async -> Void) -> some View {
        if !r.transitions.isEmpty {
            Section(L("repair.next")) {
                if let step = r.nextStep {
                    Button { go(r, step, reload) } label: { Text(L("repair.step.\(step.to)")).frame(maxWidth: .infinity) }.prominent().controlSize(.large).disabled(!step.issues.isEmpty || isWorking)
                    ForEach(step.issues, id: \.self) { issue in
                        if let target = target(of: issue, r) { Button(L("repair.missing", L("repair.issue.\(issue)")), systemImage: "exclamationmark.circle") { sheet = target } }
                        else { Label(L("repair.missing", L("repair.issue.\(issue)")), systemImage: "exclamationmark.circle").foregroundStyle(Color.secondary) }
                    }
                }
                if !r.otherSteps.isEmpty {
                    Menu(L("repair.otherStep")) { ForEach(r.otherSteps) { step in Button(L(r.needsOutcome(step.to) ? "repair.withoutRepair" : "repair.step.\(step.to)")) { go(r, step, reload) } } }.disabled(isWorking)
                }
            }
        }
    }
    /// Wo sich eine fehlende Angabe nachtragen lässt; alles andere geschieht im Büro oder beim Kunden.
    private func target(of issue: String, _ r: Repair) -> Sheet? {
        switch issue {
        case "symptom", "condition", "accessories", "serialNumber", "backupDuty", "accessDuty", "REPAIR_NOT_AUTHORISED", "REPAIR_BUDGET": .intake
        case "diagnosis", "workSummary": .findings
        case "REPAIR_QUALITY_MISSING": .check
        case "REPAIR_CHECKS_OPEN": r.checks.first { $0.result == "open" && $0.required }.map { .record($0) }
        case "REPAIR_CHECKS_FAILED": r.checks.first { $0.result == "failed" }.map { .record($0) }
        case "REPAIR_MATERIAL_OPEN": r.parts.first { $0.open > 0 }.map { .issue($0, "") }
        default: nil
        }
    }
    private func go(_ r: Repair, _ step: Repair.Step, _ reload: @escaping @MainActor () async -> Void) {
        if step.to == "handed_over" { sheet = .handover; return }
        if r.needsNote(step.to) || r.needsOutcome(step.to) { sheet = .status(step); return }
        isWorking = true
        Task {
            _ = await model.attempt { try await model.api.setStatus(of: r, to: step.to) }
            await reload()
            isWorking = false
        }
    }

    private func findings(_ r: Repair, _ open: Bool) -> some View {
        Section(L("repair.findings")) {
            text(L("repair.diagnosis"), r.diagnosis)
            text(L("field.WorkSummary"), r.workSummary)
            if !r.internalNote.isEmpty { text(L("field.InternalNote"), r.internalNote) }
            if open { Button(L("repair.editFindings"), systemImage: "square.and.pencil") { sheet = .findings } }
        }
    }
    private func text(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) { Text(title).font(.caption).foregroundStyle(Color.secondary); Text(value.isEmpty ? "–" : value).textSelection(.enabled) }.accessibilityElement(children: .combine)
    }

    private func checks(_ r: Repair, _ open: Bool) -> some View {
        Section(L("repair.checks")) {
            if r.checks.isEmpty { Text(L("repair.noChecks")).foregroundStyle(Color.secondary) }
            ForEach(r.checks) { check in
                if open { Button { sheet = .record(check) } label: { CheckRow(check: check) } } else { CheckRow(check: check) }
            }
            if open { Button(L("repair.addCheck"), systemImage: "plus") { sheet = .check } }
        }
    }

    private func parts(_ r: Repair, _ open: Bool) -> some View {
        Section(L("repair.parts")) {
            if r.parts.isEmpty { Text(L("repair.noParts")).foregroundStyle(Color.secondary) }
            ForEach(r.parts) { part in
                VStack(alignment: .leading, spacing: 4) {
                    Text(part.name)
                    Text(L("repair.partState", Quantity.display(part.issued), Quantity.display(part.quantity), part.unit)).font(.caption).foregroundStyle(Color.secondary)
                    if part.open <= 0 { StatusLabel(L("repair.partDone"), symbol: "checkmark.circle", color: Theme.good) }
                    else if (Quantity.decimal(part.missing) ?? 0) > 0 { StatusLabel(L("repair.partsMissing"), symbol: "shippingbox", color: Theme.wait) }
                    if open, part.open > 0 { Button(L("repair.issuePart")) { sheet = .issue(part, "") }.buttonStyle(.bordered) }
                }
            }
            if open, model.workspace?.snapshot.may("stock.write") == true { Button(L("repair.addPart"), systemImage: "plus") { sheet = .part(nil) } }
        }
    }

    private func labor(_ r: Repair, _ open: Bool) -> some View {
        Section(L("repair.labor")) {
            ForEach(r.labor) { entry in
                VStack(alignment: .leading, spacing: 2) {
                    LabeledContent(L("repair.kind.\(entry.kind)"), value: L("repair.minutes", entry.minutes))
                    Text([Format.day(iso: entry.workOn), entry.userName, entry.description].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(Color.secondary)
                }
                .accessibilityElement(children: .combine)
            }
            if open { Button(L("repair.addLabor"), systemImage: "plus") { sheet = .labor } }
        }
    }

    private func photos(_ r: Repair, _ open: Bool) -> some View {
        Section(L("repair.files")) {
            ForEach(r.files) { file in
                VStack(alignment: .leading, spacing: 2) {
                    Text(file.fileName)
                    Text([L("repair.filePhase.\(file.phase)"), Format.dateTime(file.createdAt), L(file.customerVisible ? "repair.visible" : "message.internal")].joined(separator: " · ")).font(.caption).foregroundStyle(Color.secondary)
                }
                .accessibilityElement(children: .combine)
            }
            if open { Button(L("photo.add"), systemImage: "camera") { sheet = .photo } }
        }
    }

    private func intake(_ r: Repair, _ open: Bool) -> some View {
        Section(L("repair.intake")) {
            text(L("repair.symptom"), r.symptom)
            text(L("repair.condition"), r.condition)
            text(L("repair.accessories"), r.accessories)
            LabeledContent(L("asset.serial"), value: r.serialNumber.isEmpty ? r.serialMissingReason : r.serialNumber)
            LabeledContent(L("repair.backupDuty"), value: r.backupDuty.map { L("repair.backup.\($0)") } ?? "–")
            LabeledContent(L("repair.accessDuty"), value: r.accessDuty.map { L("repair.access.\($0)") } ?? "–")
            if let limit = r.budgetLimit { LabeledContent(L("repair.budgetLimit"), value: Format.euro(limit)) }
            if open { Button(L("repair.editIntake"), systemImage: "square.and.pencil") { sheet = .intake } }
        }
    }

    private func papers(_ r: Repair) -> some View {
        Section(L("repair.papers")) {
            NavigationLink { DocumentView(title: L("repair.intakePaper")) { try await model.api.repairPaper(r.id, "intake") } } label: { Label(L("repair.intakePaper"), systemImage: "doc.text") }
            NavigationLink { DocumentView(title: L("repair.reportPaper")) { try await model.api.repairPaper(r.id, "report") } } label: { Label(L("repair.reportPaper"), systemImage: "doc.text") }
        }
    }

    private func history(_ r: Repair) -> some View {
        Section {
            DisclosureGroup(L("repair.history")) {
                ForEach(r.events) { event in
                    VStack(alignment: .leading, spacing: 2) {
                        Text([event.to.map { L("repair.status.\($0)") } ?? "", event.note].filter { !$0.isEmpty }.joined(separator: ": "))
                        Text("\(Format.dateTime(event.createdAt)) · \(event.createdBy)").font(.caption).foregroundStyle(Color.secondary)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    /// In der offenen Akte: ein Teil wird entnommen oder geplant, ein Lagerort wird zum Lagerplatz.
    private func scanned(_ code: ScannedCode, _ r: Repair, _ reload: @escaping @MainActor () async -> Void) async {
        var next: Sheet?
        let done = await model.attempt {
            if let hit = try await model.api.material(code) {
                if let part = r.parts.first(where: { $0.productId == hit.product.id && $0.open > 0 }) { next = .issue(part, hit.serial ?? "") }
                else { next = .part(Product(hit.product)) }
            } else if case .number(let text) = code, let place = try await model.api.find(code: text).first(where: { $0.type == .location }) {
                var form = RepairForm(r)
                form.storagePlace = place.number
                try await model.api.updateRepair(r, form)
                await reload()
            } else { model.notice = .key("repair.scanUnknown") }
        }
        if done { sheet = next }
    }
}

private struct CheckRow: View {
    let check: Repair.Check
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(check.title).foregroundStyle(Color.primary)
            HStack(spacing: 12) {
                CheckLabel(result: check.result)
                Text(L("repair.phase.\(check.phase)")).font(.caption).foregroundStyle(Color.secondary)
                if let value = check.measured { Text("\(Quantity.display(value)) \(check.unit)").font(.caption).foregroundStyle(Color.secondary) }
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
        case "not_applicable": StatusLabel(L("check.not_applicable"), symbol: "minus.circle", color: .secondary)
        default: StatusLabel(L("check.open"), symbol: "circle", color: Theme.accent)
        }
    }
}

// ── Eingaben ──

private struct IntakeFields: View {
    @Binding var form: RepairForm
    var body: some View {
        Section(L("repair.intake")) {
            Field(L("repair.symptom"), text: $form.symptom, axis: .vertical).lineLimit(2...8)
            Field(L("repair.condition"), text: $form.condition, axis: .vertical).lineLimit(1...5)
            Field(L("repair.accessories"), text: $form.accessories, axis: .vertical).lineLimit(1...4)
            Picker(L("repair.backupDuty"), selection: $form.backupDuty) { choices(["customer", "provider", "not_needed"], "backup") }
            Picker(L("repair.accessDuty"), selection: $form.accessDuty) { choices(["not_needed", "customer_present", "on_request", "vault"], "access") }
            if form.accessDuty == "vault" { Field(L("repair.vaultReference"), text: $form.vaultReference) }
        }
        Section {
            Field(L("repair.storagePlace"), text: $form.storagePlace)
            Picker(L("repair.priority"), selection: $form.priority) { ForEach(1...4, id: \.self) { Text(L("priority.\($0)")).tag($0) } }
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
        Button(L("repair.scanSerial"), systemImage: "barcode.viewfinder") { isScanning = true }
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
    private let reload: @MainActor () async -> Void

    init(repair: Repair, group: Group, reload: @escaping @MainActor () async -> Void) {
        (self.group, self.reload) = (group, reload)
        _original = State(initialValue: repair)
        _form = State(initialValue: RepairForm(repair))
    }

    var body: some View {
        Form {
            switch group {
            case .intake:
                Section(L("repair.device")) { Field(L("asset.name"), text: $form.deviceName); SerialFields(form: $form) }
                IntakeFields(form: $form)
            case .findings:
                Section { Field(L("repair.diagnosis"), text: $form.diagnosis, axis: .vertical).lineLimit(3...12) } footer: { Text(L("repair.secretHint")) }
                Section { Field(L("field.WorkSummary"), text: $form.workSummary, axis: .vertical).lineLimit(3...12) } footer: { Text(L("repair.workHint")) }
                Section { Field(L("field.InternalNote"), text: $form.internalNote, axis: .vertical).lineLimit(2...8) }
            }
        }
        .sheetActions(L(group == .intake ? "repair.intake" : "repair.findings")) {
            let done = await model.attempt { try await model.api.updateRepair(original, form) }
            await reload()
            if done { dismiss() }
        }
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
    var ticket: Ticket?
    var device: Device?
    let onDone: @MainActor (ObjectID) -> Void

    var body: some View {
        Form {
            Section {
                if let device { LabeledContent(L("capture.choosePartner"), value: device.master.partner?.name ?? "") }
                else if ticket != nil { LabeledContent(L("capture.choosePartner"), value: partner?.name ?? "") }
                else { NavigationLink { PartnerPicker(selection: $partner) } label: { LabeledContent(L("capture.choosePartner"), value: partner?.name ?? L("capture.choose")) } }
                if let ticket { LabeledContent(L("ticket.title"), value: ticket.number) }
            }
            Section(L("repair.device")) {
                if device == nil, !assets.isEmpty {
                    Picker(L("repair.knownDevice"), selection: $asset) { Text(L("repair.otherDevice")).tag(""); ForEach(assets) { Text([$0.name, $0.serialNumber].filter { !$0.isEmpty }.joined(separator: " · ")).tag($0.id) } }
                }
                Field(L("asset.name"), text: $form.deviceName)
                SerialFields(form: $form)
            }
            IntakeFields(form: $form)
            Section { Toggle(L("repair.receiveNow"), isOn: $receives) } footer: {
                Text(receives && !form.missingForReceipt.isEmpty ? L("repair.missing", form.missingForReceipt.map { L("repair.issue.\($0)") }.joined(separator: ", ")) : L("repair.receiveHint"))
            }
        }
        .onAppear(perform: prepare)
        .task(id: partner?.id) {
            guard device == nil, let partner else { return }
            assets = (try? await model.api.devices(ofPartner: partner.id)) ?? []
        }
        .onChange(of: asset) { _, id in
            guard let chosen = assets.first(where: { $0.id == id }) else { return }
            (form.deviceName, form.serialNumber) = (chosen.name, chosen.serialNumber)
        }
        .sheetActions(L("shop.takeInTitle"), confirm: L("repair.takeIn"), isValid: (partner != nil || device != nil) && !form.deviceName.trimmingCharacters(in: .whitespaces).isEmpty && (!receives || form.missingForReceipt.isEmpty)) {
            guard let partner = device?.record.partnerId ?? partner?.id else { return }
            var made: ObjectID?
            let ci = device?.id ?? (asset.isEmpty ? nil : asset)
            if await model.attempt({ made = try await model.api.createRepair(partner: partner, asset: ci, ticket: ticket?.id, assignee: model.workspace?.snapshot.user.id, form: form, receive: receives) }), let made {
                dismiss()
                onDone(made)
            }
        }
    }
    private func prepare() {
        guard partner == nil, form == RepairForm() else { return }
        if let ticket {
            partner = model.workspace?.partner(ticket.partnerId)
            (form.symptom, form.priority) = (ticket.description.isEmpty ? ticket.title : ticket.description, min(max(ticket.priority, 1), 4))
        }
        if let device { (form.deviceName, form.serialNumber) = (device.record.name, device.record.serial) }
    }
}

private struct RepairStepView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""
    @State private var outcome = "no_fault"
    let repair: Repair
    let step: Repair.Step
    let reload: @MainActor () async -> Void

    var body: some View {
        Form {
            if repair.needsOutcome(step.to) {
                Section { Picker(L("repair.outcome"), selection: $outcome) { ForEach(["no_fault", "not_repairable", "declined"], id: \.self) { Text(L("repair.outcome.\($0)")).tag($0) } } } footer: { Text(L("repair.outcomeHint")) }
            }
            Section { Field(L("ticket.note"), text: $note, axis: .vertical).lineLimit(2...8) }
        }
        .sheetActions(L(repair.needsOutcome(step.to) ? "repair.withoutRepair" : "repair.step.\(step.to)"), isValid: !note.trimmingCharacters(in: .whitespaces).isEmpty) {
            let done = await model.attempt { try await model.api.setStatus(of: repair, to: step.to, outcome: repair.needsOutcome(step.to) ? outcome : nil, note: note) }
            await reload()
            if done { dismiss() }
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
    private let reload: @MainActor () async -> Void

    init(repair: Repair, reload: @escaping @MainActor () async -> Void) {
        (self.repair, self.reload) = (repair, reload)
        _phase = State(initialValue: repair.status == "quality" ? "quality" : "diagnosis")
    }
    var body: some View {
        Form {
            Section {
                Field(L("check.title"), text: $title)
                Picker(L("repair.phase"), selection: $phase) { Text(L("repair.phase.diagnosis")).tag("diagnosis"); Text(L("repair.phase.quality")).tag("quality") }
            }
            Section {
                Toggle(L("check.measured"), isOn: $isMeasured)
                if isMeasured {
                    Field(L("check.unit"), text: $unit)
                    Field(L("check.min"), text: $low).keyboardType(.numbersAndPunctuation)
                    Field(L("check.max"), text: $high).keyboardType(.numbersAndPunctuation)
                }
            } footer: { Text(L("check.measuredHint")) }
        }
        .sheetActions(L("repair.addCheck"), isValid: !title.trimmingCharacters(in: .whitespaces).isEmpty) {
            let done = await model.attempt { try await model.api.addCheck(to: repair, title: title, phase: phase, unit: isMeasured ? unit : "", min: isMeasured ? low : "", max: isMeasured ? high : "") }
            await reload()
            if done { dismiss() }
        }
    }
}

private struct RecordCheckView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var result: String
    @State private var measured: String
    @State private var note: String
    private let check: Repair.Check
    private let reload: @MainActor () async -> Void

    init(check: Repair.Check, reload: @escaping @MainActor () async -> Void) {
        (self.check, self.reload) = (check, reload)
        _result = State(initialValue: check.result == "open" ? "passed" : check.result)
        _measured = State(initialValue: check.measured ?? "")
        _note = State(initialValue: check.note)
    }
    private var hasLimits: Bool { check.minValue != nil || check.maxValue != nil }

    var body: some View {
        Form {
            Section { Text(check.title).font(.headline) }
            if hasLimits || !check.unit.isEmpty {
                Section { Field("\(L("check.value")) \(check.unit)".trimmingCharacters(in: .whitespaces), text: $measured).keyboardType(.numbersAndPunctuation) } footer: {
                    if hasLimits { Text(L("check.range", check.minValue.map { Quantity.display($0) } ?? "–", check.maxValue.map { Quantity.display($0) } ?? "–", check.unit)) }
                }
            }
            // Ein Messwert mit Grenzen entscheidet selbst
            if !hasLimits || measured.isEmpty { Section { Picker(L("check.result"), selection: $result) { ForEach(["passed", "failed", "not_applicable", "open"], id: \.self) { Text(L("check.\($0)")).tag($0) } }.pickerStyle(.inline) } }
            Section { Field(L("report.note"), text: $note, axis: .vertical).lineLimit(1...5) }
        }
        .sheetActions(L("repair.check")) {
            let done = await model.attempt { try await model.api.record(check, result: hasLimits && !measured.isEmpty ? nil : result, measured: measured, note: note) }
            await reload()
            if done { dismiss() }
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
    private let reload: @MainActor () async -> Void

    init(repair: Repair, reload: @escaping @MainActor () async -> Void) {
        (self.repair, self.reload) = (repair, reload)
        _kind = State(initialValue: repair.laborKind)
    }
    var body: some View {
        Form {
            Picker(L("repair.kind"), selection: $kind) { ForEach(["diagnosis", "repair", "quality"], id: \.self) { Text(L("repair.kind.\($0)")).tag($0) } }
            Stepper(L("repair.minutes", minutes), value: $minutes, in: 5...600, step: 5)
            Field(L("capture.description"), text: $text, axis: .vertical).lineLimit(1...6)
        }
        .sheetActions(L("repair.addLabor")) {
            let done = await model.attempt { try await model.api.addLabor(to: repair.id, kind: kind, minutes: minutes, description: text) }
            await reload()
            if done { dismiss() }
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
    let onPick: @MainActor (Product) -> Void

    var body: some View {
        Section {
            Button(L("scan.action"), systemImage: "qrcode.viewfinder") { isScanning = true }
                .sheet(isPresented: $isScanning) { ScannerView { code in Task { await scanned(code) } } }
            TextField(L("material.search"), text: $search).submitLabel(.search).onSubmit(find)
            if isSearching { ProgressView().accessibilityLabel(L("state.loading")) }
            ForEach(found) { p in Button { onPick(p) } label: { VStack(alignment: .leading) { Text(p.name); Text(p.number).font(.caption).foregroundStyle(Color.secondary) } } }
        } header: { Text(L("material.search")) } footer: { Text(L("state.needsConnection")) }
    }
    private func find() {
        guard search.count >= 2 else { return }
        isSearching = true
        Task {
            _ = await model.attempt { found = try await model.api.searchProducts(search) }
            isSearching = false
        }
    }
    private func scanned(_ code: ScannedCode) async {
        _ = await model.attempt {
            guard let hit = try await model.api.material(code) else { throw InputError.notFound }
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
    private let reload: @MainActor () async -> Void

    init(repair: Repair, product: Product?, reload: @escaping @MainActor () async -> Void) {
        (self.repair, self.reload) = (repair, reload)
        _product = State(initialValue: product)
    }
    var body: some View {
        Form {
            if let product {
                Section {
                    LabeledContent(L("material.product"), value: product.name)
                    Button(L("material.other")) { self.product = nil }
                }
                Section { HStack { Text("\(L("material.quantity")) (\(product.unit))"); TextField(L("material.quantity"), text: $quantity).keyboardType(.decimalPad).multilineTextAlignment(.trailing) } } footer: { Text(L("repair.planHint")) }
            } else { ProductPicker { product = $0 } }
        }
        .sheetActions(L("repair.addPart"), isValid: product != nil) {
            guard let product else { return }
            let done = await model.attempt { try await model.api.planPart(for: repair.id, product: product.id, quantity: quantity) }
            await reload()
            if done { dismiss() }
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
    /// Bleibt bei einem zweiten Versuch gleich; der Server bucht dann nur einmal.
    @State private var operation = UUID()
    private let part: Repair.Part
    private let reload: @MainActor () async -> Void

    init(part: Repair.Part, serial: String, reload: @escaping @MainActor () async -> Void) {
        (self.part, self.reload) = (part, reload)
        _serial = State(initialValue: serial)
        _quantity = State(initialValue: part.tracking == .serial ? "1" : "\(part.open)")
    }
    private func describe(_ s: PartSource) -> String {
        var words = [s.location, s.serial ?? s.batch ?? "", "\(Quantity.display(s.quantity)) \(part.unit)"]
        if s.reserved { words.append(L("stock.state.reserved")) }
        return words.filter { !$0.isEmpty }.joined(separator: " · ")
    }
    var body: some View {
        Form {
            LabeledContent(L("material.product"), value: part.name)
            if let sources {
                if sources.isEmpty { Text(L("repair.noSource")).foregroundStyle(Color.secondary) } else {
                    Picker(L("material.location"), selection: $source) {
                        ForEach(sources) { s in Text(describe(s)).tag(PartSource?.some(s)) }
                    }
                    .pickerStyle(.inline)
                }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
            if part.tracking == .serial {
                Field(L("material.serial"), text: $serial).textInputAutocapitalization(.characters).autocorrectionDisabled()
                Button(L("repair.scanSerial"), systemImage: "barcode.viewfinder") { isScanning = true }
            } else { HStack { Text("\(L("material.quantity")) (\(part.unit))"); TextField(L("material.quantity"), text: $quantity).keyboardType(.decimalPad).multilineTextAlignment(.trailing) } }
        }
        .task {
            _ = await model.attempt { sources = try await model.api.sources(of: part.id) }
            source = sources?.first { !serial.isEmpty && $0.serial == serial } ?? sources?.first
            if serial.isEmpty { serial = source?.serial ?? "" }
        }
        .onChange(of: source) { _, new in if let number = new?.serial { serial = number } }
        .sheet(isPresented: $isScanning) { ScannerView { code in Task { _ = await model.attempt { serial = try await model.api.material(code)?.serial ?? serial } } } }
        .sheetActions(L("repair.issuePart"), isValid: source != nil && (part.tracking != .serial || !serial.isEmpty)) {
            guard let source else { return }
            let done = await model.attempt { try await model.api.issue(part, operation: operation, quantity: quantity, location: source.locationId, serials: part.tracking == .serial ? [serial] : [], batch: source.batch) }
            await reload()
            if done { dismiss() }
        }
        // Andere Angaben sind ein anderer Vorgang
        .onChange(of: [quantity, serial, source?.id ?? ""]) { operation = UUID() }
    }
}

private struct RepairHandoverView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var way = "pickup"
    @State private var name = ""
    @State private var accessories: String
    @State private var tracking = ""
    @State private var note = ""
    @State private var signature = Signature()
    private let repair: Repair
    private let reload: @MainActor () async -> Void

    init(repair: Repair, reload: @escaping @MainActor () async -> Void) {
        (self.repair, self.reload) = (repair, reload)
        _accessories = State(initialValue: repair.accessories)
    }
    var body: some View {
        Form {
            Section {
                Picker(L("handover.way"), selection: $way) { ForEach(["pickup", "delivery", "shipping", "disposed"], id: \.self) { Text(L("handover.way.\($0)")).tag($0) } }
                Field(L("handover.name"), text: $name).textContentType(.name)
                Field(L("repair.accessories"), text: $accessories, axis: .vertical).lineLimit(1...4)
                if way == "shipping" { Field(L("handover.tracking"), text: $tracking).textInputAutocapitalization(.characters).autocorrectionDisabled() }
            } footer: { Text(L("handover.repairHint")) }
            SignatureSection(signature: $signature, hint: L("handover.signatureHint"))
            Section { Field(L("report.note"), text: $note, axis: .vertical).lineLimit(1...4) }
        }
        .sheetActions(L("handover.title"), confirm: L("handover.confirm"), isValid: !name.trimmingCharacters(in: .whitespaces).isEmpty && (!["pickup", "delivery"].contains(way) || signature.isSet || !note.trimmingCharacters(in: .whitespaces).isEmpty)) {
            let done = await model.attempt { try await model.api.handOver(repair, way: way, name: name, accessories: accessories, tracking: way == "shipping" ? tracking : "", note: note, signature: signature.png, at: Date()) }
            await reload()
            if done { dismiss() }
        }
    }
}
