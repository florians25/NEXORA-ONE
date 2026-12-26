import NexoraCore
import SwiftUI

enum QuickCapture: String, Identifiable, CaseIterable {
    case receipt, ticket, order, partner, asset
    var id: Self { self }
    var symbol: String {
        switch self {
        case .receipt: "doc.text.viewfinder"
        case .ticket: "tray.full"
        case .order: "wrench.adjustable"
        case .partner: "person.badge.plus"
        case .asset: "desktopcomputer"
        }
    }
    var permission: String {
        switch self {
        case .receipt: "receipt.submit"
        case .ticket: "ticket.create"
        case .order: "order.write"
        case .partner: "partner.write"
        case .asset: "ci.write"
        }
    }
}

struct CaptureMenu: View {
    @Environment(AppModel.self) private var model
    @Binding var selection: QuickCapture?
    var body: some View {
        Menu {
            ForEach(QuickCapture.allCases.filter { model.workspace?.snapshot.may($0.permission) == true }) { kind in Button(L("capture.\(kind.rawValue)"), systemImage: kind.symbol) { selection = kind } }
        } label: { Image(systemName: "plus") }
        .accessibilityLabel(L("capture.title"))
        .disabled(model.workspace == nil)
    }
}

struct QuickCaptureView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var partner: Partner?
    @State private var title = ""
    @State private var text = ""
    @State private var type: String
    @State private var isCompany = true
    @State private var firstName = ""
    @State private var email = ""
    @State private var phone = ""
    @State private var serial = ""
    @State private var isScanning = false
    private let kind: QuickCapture

    init(kind: QuickCapture) {
        self.kind = kind
        _type = State(initialValue: kind == .ticket ? "incident" : kind == .order ? "onsite" : "workstation")
    }

    var body: some View {
        Form {
            if kind != .partner {
                Section { NavigationLink { PartnerPicker(selection: $partner) } label: { LabeledContent(L("capture.choosePartner"), value: partner?.name ?? L("capture.choose")) } }
            }
            Section { fields }
        }
        .sheet(isPresented: $isScanning) { ScannerView { if case .number(let number) = $0 { serial = number } else { model.notice = .key("scan.ownLabel") } } }
        .sheetActions(L("capture.\(kind.rawValue)"), isValid: !title.trimmingCharacters(in: .whitespaces).isEmpty && (kind == .partner || partner != nil)) { await save() }
    }

    @ViewBuilder private var fields: some View {
        switch kind {
        case .receipt: EmptyView() // eigenes Blatt: ReceiptCaptureView
        case .partner:
            Picker(L("partner.kind"), selection: $isCompany) { Text(L("partner.company")).tag(true); Text(L("partner.person")).tag(false) }.pickerStyle(.segmented)
            if !isCompany { Field(L("partner.firstName"), text: $firstName).textContentType(.givenName) }
            Field(L(isCompany ? "partner.companyName" : "partner.lastName"), text: $title)
            Field(L("partner.phone"), text: $phone).keyboardType(.phonePad)
            Field(L("partner.email"), text: $email).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
        case .asset:
            Picker(L("asset.type"), selection: $type) { ForEach(["workstation", "server", "network", "printer", "mobile", "other"], id: \.self) { Text(L("asset.type.\($0)")).tag($0) } }
            Field(L("asset.name"), text: $title)
            Field(L("asset.serial"), text: $serial).textInputAutocapitalization(.characters).autocorrectionDisabled()
            Button(L("scan.action"), systemImage: "qrcode.viewfinder") { isScanning = true }
        case .ticket:
            Picker(L("ticket.type"), selection: $type) { Text(L("ticket.type.incident")).tag("incident"); Text(L("ticket.type.request")).tag("request") }
            Field(L("capture.titleField"), text: $title)
            Field(L("capture.description"), text: $text, axis: .vertical).lineLimit(3...10)
        case .order:
            Picker(L("order.type"), selection: $type) { ForEach(["onsite", "remote", "installation", "maintenance"], id: \.self) { Text(L("order.type.\($0)")).tag($0) } }
            Field(L("capture.titleField"), text: $title)
            Field(L("capture.description"), text: $text, axis: .vertical).lineLimit(2...10)
        }
    }

    private func save() async {
        let (kind, partner, title, text, type) = (kind, partner?.id ?? "", title, text, type)
        let (isCompany, firstName, email, phone, serial) = (isCompany, firstName, email, phone, serial)
        // Lehnt der Server etwas ab, bleibt das Blatt mit allen Eingaben offen
        let saved = await model.submit { (w: Workspace, now: Date) throws -> PendingOperation? in
            switch kind {
            case .receipt: return nil
            case .partner: return try w.newPartner(company: isCompany, name: title, firstName: firstName, email: email, phone: phone, at: now)
            case .asset: return try w.newAsset(partner: partner, type: type, name: title, serialNumber: serial, at: now)
            case .ticket: return try w.newTicket(partner: partner, type: type, title: title, description: text, at: now)
            case .order: return try w.newOrder(partner: partner, type: type, title: title, description: text, at: now)
            }
        }
        if saved != nil { dismiss() }
    }
}

/// Kunden aus dem Arbeitsstand ohne Verbindung, alle weiteren über die Suche des Servers
struct PartnerPicker: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Binding var selection: Partner?
    @State private var search = ""
    @State private var found: [Partner] = []

    var body: some View {
        let known = (model.workspace?.snapshot.partners ?? []).filter { !$0.blocked && (search.isEmpty || $0.name.localizedStandardContains(search)) }
        let others = found.filter { hit in !known.contains { $0.id == hit.id } }
        List {
            Section(L("partner.known")) { ForEach(known) { row($0) } }
            if !others.isEmpty { Section(L("partner.found")) { ForEach(others) { row($0) } } }
        }
        .searchable(text: $search, prompt: Text(L("partner.search")))
        .onSubmit(of: .search) {
            guard search.count >= 2 else { return }
            Task { do { found = try await model.api.searchPartners(search) } catch { model.notice = Notice(error) } }
        }
        .navigationTitle(L("capture.choosePartner"))
        .noticeBanner()
    }
    private func row(_ partner: Partner) -> some View {
        Button {
            selection = partner
            dismiss()
        } label: { VStack(alignment: .leading) { Text(partner.name); Text(partner.number).font(.caption).foregroundStyle(.secondary) } }
    }
}
