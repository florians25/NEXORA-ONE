import NexoraCore
import SwiftUI

extension StatusLabel {
    init(device status: String) {
        let (symbol, color): (String, Color) = switch status {
        case "active": ("checkmark.circle", Theme.good)
        case "in_repair": ("stethoscope", Theme.wait)
        case "lost": ("questionmark.circle", Theme.bad)
        case "retired", "disposed": ("archivebox", .secondary)
        default: ("shippingbox", Theme.accent)
        }
        self.init(L("device.status.\(status)"), symbol: symbol, color: color)
    }
}

/// Alle Vorgänge des Geräts; Reparaturen und Tickets lassen sich öffnen
private struct HistorySections: View {
    @Environment(AppModel.self) private var model
    let history: DeviceHistory
    var body: some View {
        Section(L("device.history")) {
            if history.entries.isEmpty { Text(L("device.noHistory")).foregroundStyle(Color.secondary) }
            ForEach(history.entries.prefix(50)) { entry in
                switch entry.kind {
                case "repair": NavigationLink(value: Route.repair(entry.id)) { row(entry) }
                // Fremde und geschlossene Tickets liegen nicht im Arbeitsstand
                case "ticket" where model.workspace?.ticket(entry.id) != nil: NavigationLink(value: Route.ticket(entry.id)) { row(entry) }
                default: row(entry)
                }
            }
        }
        if !history.elsewhere.isEmpty {
            Section {
                ForEach(history.elsewhere) { other in
                    if let route = other.ciId.map(Route.device) ?? other.repairId.map(Route.repair) {
                        NavigationLink(value: route) { VStack(alignment: .leading) { Text(other.name); Text("\(other.partnerName) · \(other.number)").font(.caption).foregroundStyle(Color.secondary) } }
                    }
                }
            } header: { Text(L("device.elsewhere")) }
        }
    }
    private func row(_ e: DeviceHistory.Entry) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text([L("device.kind.\(e.kind)"), e.number, Format.dateTime(e.at)].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(Color.secondary)
            if !e.title.isEmpty { Text(e.title).lineLimit(2) }
            if e.kind == "repair" { StatusLabel(repair: e.status) } else if e.kind == "status" { StatusLabel(device: e.status) }
            if !e.note.isEmpty { Text(e.note).font(.footnote).lineLimit(3) }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Gerätekarte: wer es hat, wo es steht, was damit war – und die Handgriffe dazu
struct DeviceView: View {
    fileprivate enum Sheet: Identifiable, Hashable { case repair, handover, status; var id: Self { self } }
    private struct Content: Sendable { let device: Device; let history: DeviceHistory }
    @Environment(AppModel.self) private var model
    @State private var sheet: Sheet?
    @State private var opened: Route?
    @State private var paper: HandoverPaper?
    let id: ObjectID

    var body: some View {
        let may = { (p: String) in model.workspace?.snapshot.may(p) == true }
        RemoteView {
            async let history = model.api.history(ofDevice: id)
            return try await Content(device: model.api.device(id), history: history)
        } content: { content, reload in
            let d = content.device, r = d.record
            List {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(r.name).font(.title3.bold())
                        StatusLabel(device: r.status)
                        if let partner = d.master.partner { Text(partner.name) }
                        if !content.history.managed { Label(L("device.foreign"), systemImage: "person.fill.questionmark").font(.subheadline).foregroundStyle(Color.secondary) }
                    }
                    row(L("device.holder"), d.master.contact.map { "\($0.firstName) \($0.lastName)".trimmingCharacters(in: .whitespaces) })
                    row(L("device.place"), [d.master.site?.name ?? "", d.master.room].filter { !$0.isEmpty }.joined(separator: ", "))
                }
                if may("ci.write") || may("repair.write") {
                    Section(L("ticket.actions")) {
                        if may("repair.write"), r.partnerId != nil, r.present || (!content.history.managed && !["lost", "retired", "disposed"].contains(r.status)) { Button(L("shop.takeIn"), systemImage: "stethoscope") { sheet = .repair } }
                        if may("ci.write") {
                            if r.partnerId != nil, r.contactId != nil || (r.present && r.status != "in_repair") { Button(L(r.contactId == nil ? "device.issue" : "device.return"), systemImage: "person.crop.rectangle") { sheet = .handover } }
                            Button(L("device.setStatus"), systemImage: "arrow.triangle.2.circlepath") { sheet = .status }
                        }
                        if let paper { NavigationLink { DocumentView(title: paper.number) { try await model.api.protocolPDF(paper.id) } } label: { Label(L("device.paper"), systemImage: "doc.text") } }
                    }
                }
                Section(L("device.details")) {
                    row(L("asset.type"), L("asset.type.\(["workstation", "server", "network", "printer", "mobile"].contains(r.type) ? r.type : "other")"))
                    row(L("device.model"), "\(d.master.manufacturer) \(d.master.model)".trimmingCharacters(in: .whitespaces))
                    row(L("asset.serial"), r.serial)
                    row(L("device.inventoryNumber"), d.master.inventoryNumber)
                    row(L("device.warranty"), d.master.warrantyUntil.map { Format.day(iso: $0) })
                    row(L("device.purchased"), d.master.purchasedOn.map { Format.day(iso: $0) })
                    row(L("device.replace"), d.master.replaceOn.map { Format.day(iso: $0) })
                    ForEach(r.specKeys, id: \.self) { key in row(L("device.spec.\(key)"), r.specs[key]) }
                }
                HistorySections(history: content.history)
                Section {
                    if !r.holders.isEmpty {
                        DisclosureGroup(L("device.holders")) {
                            ForEach(r.holders) { h in LabeledContent(h.name, value: [h.since, h.until].map { $0.map { $0.formatted(date: .numeric, time: .omitted) } ?? "…" }.joined(separator: " – ")) }
                        }
                    }
                    DisclosureGroup(L("repair.history")) {
                        ForEach(r.lifecycle) { step in
                            VStack(alignment: .leading, spacing: 2) {
                                Text([L("device.status.\(step.to)"), step.reason].filter { !$0.isEmpty }.joined(separator: ": "))
                                Text("\(Format.dateTime(step.at)) · \(step.by)").font(.caption).foregroundStyle(Color.secondary)
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
            }
            .navigationTitle(r.number)
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(item: $opened) { RouteView(route: $0) }
            .sheet(item: $sheet) { sheet in
                switch sheet {
                case .repair: RepairIntakeView(device: d) { opened = .repair($0) }
                case .handover: DeviceHandoverView(device: d) { paper = $0; await reload() }
                case .status: DeviceStatusView(device: d, reload: reload)
                }
            }
        }
    }
    @ViewBuilder private func row(_ title: String, _ value: String?) -> some View { if let value, !value.isEmpty { LabeledContent(title, value: value) } }
}

private struct DeviceStatusView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var status = ""
    @State private var reason = ""
    @State private var carrier = "erased"
    @State private var proof = ""
    let device: Device
    let reload: @MainActor () async -> Void

    var body: some View {
        Form {
            Section { Picker(L("field.Status"), selection: $status) { Text(L("capture.choose")).tag(""); ForEach(Device.statuses.filter { $0 != device.record.status }, id: \.self) { Text(L("device.status.\($0)")).tag($0) } } }
            if Device.leaves(status) {
                Section {
                    Picker(L("device.carrier"), selection: $carrier) { ForEach(["erased", "destroyed", "retained", "none"], id: \.self) { Text(L("device.carrier.\($0)")).tag($0) } }
                    if carrier != "none" { Field(L("device.proof"), text: $proof) }
                } footer: { Text(L("device.carrierHint")) }
            }
            Section { Field(L("ticket.note"), text: $reason, axis: .vertical).lineLimit(2...6) }
        }
        .sheetActions(L("device.setStatus"), isValid: !status.isEmpty && (!Device.needsReason(from: device.record.status, to: status) || !reason.trimmingCharacters(in: .whitespaces).isEmpty)) {
            let done = await model.attempt { try await model.api.setStatus(of: device, to: status, reason: reason, carrier: carrier, proof: proof) }
            await reload()
            if done { dismiss() }
        }
    }
}

private struct DeviceHandoverView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var contacts: [ContactName]?
    @State private var contact = ""
    @State private var name = ""
    @State private var condition = ""
    @State private var accessories = ""
    @State private var note = ""
    @State private var signature = Signature()
    let device: Device
    let onDone: @MainActor (HandoverPaper) async -> Void

    var body: some View {
        let isIssue = device.record.contactId == nil
        Form {
            Section {
                if isIssue { Picker(L("device.person"), selection: $contact) { Text(L("capture.choose")).tag(""); ForEach(contacts ?? []) { Text($0.name).tag($0.id) } } }
                if contacts?.isEmpty == true { Label(L("device.noPersons"), systemImage: "person.crop.circle.badge.questionmark").foregroundStyle(Theme.wait) }
                Field(L("handover.name"), text: $name).textContentType(.name)
            } footer: { Text(L(isIssue ? "device.issueHint" : "device.returnHint")) }
            Section {
                Field(L("repair.condition"), text: $condition)
                Field(L("repair.accessories"), text: $accessories)
            }
            SignatureSection(signature: $signature, hint: L("handover.signatureHint"))
            Section { Field(L("report.note"), text: $note, axis: .vertical).lineLimit(1...4) }
        }
        .task {
            if isIssue, let partner = device.record.partnerId { _ = await model.attempt { contacts = try await model.api.contacts(ofPartner: partner) } }
            else if name.isEmpty, let c = device.master.contact { name = "\(c.firstName) \(c.lastName)".trimmingCharacters(in: .whitespaces) }
        }
        .onChange(of: contact) { _, id in name = contacts?.first { $0.id == id }?.name ?? name }
        .sheetActions(L(isIssue ? "device.issue" : "device.return"), confirm: L("device.confirm"), isValid: (!isIssue || !contact.isEmpty) && !name.trimmingCharacters(in: .whitespaces).isEmpty && (signature.isSet || !note.trimmingCharacters(in: .whitespaces).isEmpty)) {
            var paper: HandoverPaper?
            let person = device.record.contactId ?? contact
            _ = await model.attempt { paper = try await model.api.handOver(device, issue: isIssue, contact: person, signedName: name, condition: condition, accessories: accessories, note: note, signature: signature.png, at: Date()) }
            guard let paper else { return }
            dismiss()
            await onDone(paper)
        }
    }
}
