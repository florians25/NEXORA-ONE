import NexoraCore
import SwiftUI
import UIKit

/// Laden in voller Breite: links finden und handeln, rechts der gewählte Vorgang
struct CounterWorkspace: View {
    @State private var selection: Route?
    /// Jede Wahl links beginnt rechts von vorn.
    @State private var visit = 0

    var body: some View {
        NavigationSplitView(columnVisibility: .constant(.all)) {
            CounterList(selected: selection) { route in
                selection = route
                visit += 1
            }
            .toolbar(removing: .sidebarToggle)
            .navigationSplitViewColumnWidth(min: 320, ideal: 400, max: 480)
        } detail: {
            NavigationStack {
                Group {
                    if let selection { RouteView(route: selection) }
                    else { ContentUnavailableView(L("counter.empty"), systemImage: "storefront", description: Text(L("counter.hint"))) }
                }
                .noticeBanner()
            }
            .id(visit)
        }
        .navigationSplitViewStyle(.balanced)
    }
}

/// Dasselbe einspaltig, auf dem iPhone und in schmalen Fenstern
struct CounterView: View {
    @State private var opened: Route?
    var body: some View {
        CounterList(selected: nil) { opened = $0 }.navigationDestination(item: $opened) { RouteView(route: $0) }.noticeBanner()
    }
}

/// Die Handgriffe am Tresen
enum CounterAction: String, Identifiable, CaseIterable {
    case register, takeIn, handOver, sell, concern
    var id: Self { self }
    var symbol: String {
        switch self {
        case .register: "eurosign.square"
        case .takeIn: "tray.and.arrow.down"
        case .handOver: "tray.and.arrow.up"
        case .sell: "cart"
        case .concern: "text.bubble"
        }
    }
    var permission: String {
        switch self {
        case .register: "cash.sell"
        case .takeIn, .handOver: "repair.write"
        case .sell: "invoice.write"
        case .concern: "ticket.create"
        }
    }
}

private struct CounterActions: View {
    @Environment(AppModel.self) private var model
    @Binding var action: CounterAction?
    var body: some View {
        let may = { (p: String) in model.workspace?.snapshot.may(p) == true }
        Section {
            ForEach(CounterAction.allCases.filter { may($0.permission) }) { item in
                Button { action = item } label: { Label(L("counter.action.\(item.rawValue)"), systemImage: item.symbol).font(.title3).padding(.vertical, 6) }
            }
        } footer: { if !may("invoice.write"), !may("cash.sell") { Text(L("counter.noSale")) } }
    }
}

extension View {
    fileprivate func counterSheets(_ action: Binding<CounterAction?>, customer: Partner? = nil, open: @escaping @MainActor (Route) -> Void) -> some View {
        // Die Kasse hängt an der ganzen Liste: An einer Zeile verschwände sie samt offenem Bon, sobald iOS die Zeile abbaut.
        fullScreenCover(isPresented: Binding { action.wrappedValue == .register } set: { if !$0, action.wrappedValue == .register { action.wrappedValue = nil } }) { RegisterView() }
        .sheet(item: Binding { action.wrappedValue == .register ? nil : action.wrappedValue } set: { new in if action.wrappedValue != .register { action.wrappedValue = new } }) { item in
            Group {
                switch item {
                case .register: EmptyView()
                case .takeIn: RepairIntakeView(customer: customer) { open(.received($0)) }
                case .handOver: CollectView(customer: customer?.id) { open(.repair($0)) }
                case .sell: CounterSaleView(customer: customer) { open(.sold($0)) }
                case .concern: ConcernView(customer: customer) { open(.ticket($0)) }
                }
            }
            .roomySheet()
        }
    }
    /// Auf dem großen iPad braucht ein Formular mit Unterschrift mehr Platz als das übliche Blatt.
    @ViewBuilder fileprivate func roomySheet() -> some View {
        if #available(iOS 18, *) { presentationSizing(.page) } else { self }
    }
}

/// Suchen, scannen oder mit dem Handscanner schreiben. Scanner senden mit der Eingabetaste.
struct ScanSearchField: View {
    @FocusState private var hasFocus: Bool
    @State private var isScanning = false
    let title: String
    @Binding var text: String
    /// Mehrere Scans nacheinander, ohne das Feld neu anzutippen
    var staysReady = false
    let onCode: @MainActor (ScannedCode) -> Void

    var body: some View {
        HStack(spacing: 12) {
            TextField(title, text: $text).focused($hasFocus).autocorrectionDisabled().textInputAutocapitalization(.never).submitLabel(.search)
                .onSubmit {
                    if let code = ScannedCode(text) { onCode(code) }
                    if staysReady { Task { hasFocus = true } }
                }
            if !text.isEmpty { Button { text = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Color.secondary) }.accessibilityLabel(L("action.clear")) }
            Button { isScanning = true } label: { Image(systemName: "qrcode.viewfinder").font(.title2) }.accessibilityLabel(L("scan.action"))
        }
        .buttonStyle(.borderless)
        .padding(.vertical, 4)
        .sheet(isPresented: $isScanning) { ScannerView(onCode: onCode) }
    }
}

private struct RepairLine: View {
    let repair: Repair
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(repair.deviceName).font(.headline).foregroundStyle(Color.primary)
            Text([repair.partnerName, repair.number].filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(Color.secondary)
            HStack(spacing: 12) {
                StatusLabel(repair: repair.status)
                if !repair.storagePlace.isEmpty { Label(repair.storagePlace, systemImage: "archivebox").labelStyle(.compact).font(.caption).foregroundStyle(Color.secondary) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

private struct CounterList: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var customers: [CounterCustomer] = []
    @State private var hits: [ScanHit] = []
    /// Wozu die Kundenliste gehört; erst dann gilt „nichts gefunden“
    @State private var searched = ""
    @State private var action: CounterAction?
    @State private var isWorking = false
    let selected: Route?
    let open: @MainActor (Route) -> Void

    private var text: String { search.trimmingCharacters(in: .whitespaces) }

    var body: some View {
        let isSearching = text.count >= 2, repairs = model.workspace?.counterRepairs(search: isSearching ? text : "") ?? CounterRepairs()
        List {
            Section {
                ScanSearchField(title: L("counter.search"), text: $search) { code in Task { await look(up: code) } }
                if isWorking { ProgressView().accessibilityLabel(L("state.loading")) }
            }
            if model.hasUnansweredSale {
                Section { Button(L("sale.resend"), systemImage: "exclamationmark.arrow.triangle.2.circlepath") { action = .sell } } footer: { Text(L("sale.unanswered")) }
            }
            if !hits.isEmpty { Section(L("scan.hits")) { ForEach(hits) { hit in row(hit.route) { hitLine(hit) } } } }
            if isSearching {
                if !customers.isEmpty { Section(L("counter.customers")) { ForEach(customers) { customer in row(.customer(customer)) { customerLine(customer) } } } }
                list(L("counter.openRepairs"), repairs.ready + repairs.today + repairs.others)
                if customers.isEmpty, hits.isEmpty, repairs.isEmpty, searched == text { Section { Text(L("counter.nothing")).foregroundStyle(Color.secondary) } }
            } else {
                CounterActions(action: $action)
                Section(L("counter.ready")) {
                    if repairs.ready.isEmpty { Text(L("counter.noneReady")).foregroundStyle(Color.secondary) }
                    ForEach(repairs.ready) { r in row(.repair(r.id)) { RepairLine(repair: r) } }
                }
                list(L("counter.today"), repairs.today)
                list(L("counter.others"), repairs.others)
                if model.workspace?.snapshot.truncated.repairs == true { Section {} footer: { Text(L("shop.truncated")) } }
            }
        }
        .navigationTitle(L("counter.title"))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.sync() }
        .task { await model.sync() }
        .task(id: text) { await findCustomers() }
        .counterSheets($action, open: open)
    }

    @ViewBuilder private func list(_ title: String, _ repairs: [Repair]) -> some View {
        if !repairs.isEmpty { Section(title) { ForEach(repairs) { r in row(.repair(r.id)) { RepairLine(repair: r) } } } }
    }
    private func row(_ route: Route, @ViewBuilder _ label: () -> some View) -> some View {
        // Sonst verdeckt die Tastatur der Suche die Hälfte der geöffneten Akte
        Button { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil); open(route) } label: { label() }
            .listRowBackground(selected == route ? Theme.accent.opacity(0.14) : nil)
            .accessibilityAddTraits(selected == route ? .isSelected : [])
    }
    private func customerLine(_ customer: CounterCustomer) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(customer.name).font(.headline).foregroundStyle(Color.primary)
            Text([customer.contact, customer.phone, customer.number].filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(Color.secondary)
        }
        .accessibilityElement(children: .combine)
    }
    private func hitLine(_ hit: ScanHit) -> some View {
        Label {
            VStack(alignment: .leading) {
                Text(hit.name.isEmpty ? L("hit.\(hit.kind.rawValue)") : hit.name).foregroundStyle(Color.primary)
                Text([L("hit.\(hit.kind.rawValue)"), hit.number].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(Color.secondary)
            }
        } icon: { Image(systemName: hit.symbol) }
    }

    /// Beim Tippen: Kunden nach Name, Rufnummer, Kundennummer oder E-Mail-Adresse
    private func findCustomers() async {
        hits = []
        guard text.count >= 2 else { customers = []; return }
        guard (try? await Task.sleep(for: .milliseconds(400))) != nil else { return }
        let found = await findAll(text)
        if !Task.isCancelled { (customers, searched) = (found, text) }
    }
    private func findAll(_ text: String) async -> [CounterCustomer] {
        let known = model.workspace?.customers(matching: text) ?? []
        guard model.workspace?.snapshot.may("partner.read") == true else { return known }
        return (try? await model.api.counterCustomers(text)) ?? known
    }
    /// Eingabetaste oder Scan: Ein einzelner Treffer öffnet sich gleich.
    private func look(up code: ScannedCode) async {
        isWorking = true
        defer { isWorking = false }
        let found = await model.hits(code) ?? []
        if found.count == 1 {
            search = ""
            open(found[0].route)
            return
        }
        hits = found
        guard found.isEmpty, case .number(let text) = code else { return }
        // Auch ein Scan steht danach im Suchfeld, damit klar ist, wozu die Liste gehört
        search = text
        (customers, searched) = (await findAll(text), text)
        if customers.count == 1 { open(.customer(customers[0])) }
    }
}

/// Ein Kunde am Tresen: seine offenen Vorgänge und dieselben Handgriffe, ohne ihn erneut zu wählen
struct CounterCustomerView: View {
    @Environment(AppModel.self) private var model
    @State private var loaded: CustomerDesk?
    @State private var action: CounterAction?
    @State private var opened: Route?
    let customer: CounterCustomer

    var body: some View {
        if let desk = loaded ?? model.workspace?.desk(of: customer) {
            List {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(desk.partner.name).font(.title2.bold())
                        Text(desk.partner.number).foregroundStyle(Color.secondary)
                    }
                    .accessibilityElement(children: .combine)
                    let phone = desk.partner.phone.isEmpty ? customer.phone : desk.partner.phone
                    if !phone.isEmpty { LabeledContent(L("partner.phone"), value: phone).textSelection(.enabled) }
                    if !desk.partner.email.isEmpty { LabeledContent(L("partner.email"), value: desk.partner.email).textSelection(.enabled) }
                }
                if let repairs = desk.repairs {
                    Section(L("counter.openRepairs")) {
                        if repairs.isEmpty { Text(L("counter.none")).foregroundStyle(Color.secondary) }
                        ForEach(repairs) { r in
                            RouteLink(.repair(r.id)) {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(r.deviceName).font(.headline)
                                    Text([r.number, r.promisedOn.map { "\(L("repair.promisedOn")) \(Format.day(iso: $0))" } ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(Color.secondary)
                                    StatusLabel(repair: r.status)
                                }
                                .accessibilityElement(children: .combine)
                            }
                        }
                    }
                }
                Section(L("counter.openTickets")) {
                    if desk.open.isEmpty { Text(L("counter.none")).foregroundStyle(Color.secondary) }
                    ForEach(desk.open) { ticket in
                        RouteLink(.ticket(ticket.id)) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(ticket.title).font(.headline)
                                Text([ticket.number, L("ticket.status.\(ticket.status)")].filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(Color.secondary)
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
                CounterActions(action: $action)
            }
            .navigationTitle(desk.partner.name)
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(item: $opened) { RouteView(route: $0) }
            .refreshable { await load() }
            // Nach einer Übertragung kann ein Vorgang dazugekommen oder erledigt sein
            .task(id: model.state.stored?.fetchedAt) { await load() }
            .counterSheets($action, customer: desk.partner.asPartner(customer)) { opened = $0 }
        }
    }
    /// Ohne Verbindung oder Recht bleibt stehen, was das Gerät kennt.
    private func load() async {
        guard !Reference.isPending(customer.id), let desk = try? await model.api.customerDesk(customer.id) else { return }
        loaded = desk
    }
}
extension CustomerDesk.Customer {
    fileprivate func asPartner(_ found: CounterCustomer) -> Partner { Partner(id: id, number: number, name: name, phone: phone.isEmpty ? found.phone : phone, email: email) }
}

/// Nach der Annahme: Beleg für den Kunden, Etikett für das Gerät
struct ReceivedView: View {
    @Environment(AppModel.self) private var model
    let id: ObjectID
    var body: some View {
        let real = model.workspace?.resolve(id) ?? id
        LocalView(local: model.workspace?.repair(id)) { try await model.api.repair(real) } content: { r in
            List {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        StatusLabel(L("counter.received"), symbol: "checkmark.circle", color: Theme.good)
                        Text(r.deviceName).font(.title2.bold())
                        Text([r.partnerName, r.number].filter { !$0.isEmpty }.joined(separator: " · ")).foregroundStyle(Color.secondary)
                    }
                    .accessibilityElement(children: .combine)
                }
                if Reference.isPending(r.id) { Section { PendingLabel() } footer: { Text(L("counter.papersPending")) } }
                else {
                    Section {
                        NavigationLink { DocumentView(title: L("repair.intakePaper")) { try await model.api.repairPaper(r.id, "intake") } } label: { Label(L("repair.intakePaper"), systemImage: "doc.text") }
                        NavigationLink { DocumentView(title: L("repair.label")) { try await model.api.repairLabel(r.id) } } label: { Label(L("repair.label"), systemImage: "tag") }
                    } header: { Text(L("repair.papers")) } footer: { Text(L("counter.printHint")) }
                }
                Section { RouteLink(.repair(r.id)) { Label(L("counter.toRepair"), systemImage: "stethoscope") } }
            }
        }
        .navigationTitle(L("shop.takeInTitle"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Abholung: Gerät wählen oder scannen, dann unterschreiben lassen
private struct CollectView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""
    @State private var chosen: Repair?
    let customer: ObjectID?
    let onDone: @MainActor (ObjectID) -> Void

    var body: some View {
        if let chosen { RepairHandoverView(repair: chosen) { onDone(chosen.id) } }
        else {
            let ready = (model.workspace?.counterRepairs(search: search).ready ?? []).filter { customer == nil || $0.partnerId == customer }
            NavigationStack {
                List {
                    Section { ScanSearchField(title: L("counter.collectSearch"), text: $search, onCode: scanned) }
                    Section(L("counter.ready")) {
                        if ready.isEmpty { Text(L("counter.noneReady")).foregroundStyle(Color.secondary) }
                        ForEach(ready) { r in Button { choose(r) } label: { RepairLine(repair: r) } }
                    }
                }
                .navigationTitle(L("counter.action.handOver"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("action.cancel")) { dismiss() } } }
                .noticeBanner()
            }
        }
    }
    /// Fehlt noch etwas, etwa die Rückgabe eines Leihgeräts, führt der Weg zur Reparatur, die es nennt.
    private func choose(_ r: Repair) {
        if r.isCollectable { chosen = r } else {
            dismiss()
            onDone(r.id)
        }
    }
    private func scanned(_ code: ScannedCode) {
        let found = model.workspace?.repairs(code) ?? []
        if found.count == 1 { choose(found[0]); return }
        // Mehrere Reparaturen zum selben Gerät oder ein Name: Die Liste zeigt, was passt
        guard case .number(let text) = code else { model.notice = .key("counter.notReady"); return }
        search = text
        if model.workspace?.counterRepairs(search: text).ready.isEmpty != false { model.notice = .key("counter.notReady") }
    }
}

/// Verkaufen: Artikel, Kunde, Zahlweg. Der Server rechnet, bucht das Lager und schreibt die Rechnung.
private struct CounterSaleView: View {
    private struct PreviewKey: Equatable { var body: JSONValue?; var attempt: Int }
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var sale: SaleDraft
    @State private var search = ""
    @State private var found: [Product] = []
    @State private var known: [Partner] = []
    @State private var isWorking = false
    @State private var isSending = false
    @State private var preview: SalePreview?
    /// Zu welchen Eingaben die Vorschau gehört
    @State private var previewed: JSONValue?
    @State private var problem: String?
    @State private var attempt = 0
    private let onDone: @MainActor (SaleResult) -> Void

    init(customer: Partner?, onDone: @escaping @MainActor (SaleResult) -> Void) {
        self.onDone = onDone
        _sale = State(initialValue: SaleDraft(partner: customer))
    }

    var body: some View {
        Form {
            if waits { Section { Text(L("sale.unanswered")) } }
            else {
                articles
                if !sale.items.isEmpty { cart }
                buyer
                payment
                totals
            }
        }
        .task(id: PreviewKey(body: sale.previewBody, attempt: attempt)) { await calculate() }
        .findsKnown(sale.walkIn, isActive: sale.buyer == .new, known: $known)
        .sheetActions(L("counter.action.sell"), confirm: L(waits ? "sale.resend" : "counter.action.sell"), isValid: waits || isReady) { await sell() }
    }

    private var mayCreate: Bool { model.workspace?.snapshot.may("partner.walkin") == true || model.workspace?.snapshot.may("partner.write") == true }
    private var needsCustomer: Bool { sale.buyer == .none && preview?.needsCustomer == true }
    private var isReady: Bool { sale.gap == nil && preview != nil && previewed == sale.previewBody && !needsCustomer && (sale.buyer != .new || known.isEmpty || sale.walkIn.isSeparate) }

    private var waits: Bool { model.hasUnansweredSale && !isSending }
    private var suggestions: [Product] {
        guard !search.isEmpty else { return [] }
        let known = model.workspace?.products(matching: search) ?? []
        return known + found.filter { hit in !known.contains { $0.id == hit.id } }
    }

    private var articles: some View {
        Section {
            ScanSearchField(title: L("sale.search"), text: $search, staysReady: true) { code in Task { await add(code) } }
            if isWorking { ProgressView().accessibilityLabel(L("state.loading")) }
            ForEach(suggestions) { p in
                Button { add(p) } label: {
                    VStack(alignment: .leading, spacing: 2) { Text(p.name).foregroundStyle(Color.primary); Text(p.number).font(.caption).foregroundStyle(Color.secondary) }.accessibilityElement(children: .combine)
                }
            }
        } header: { Text(L("sale.articles")) } footer: { Text(L("sale.searchHint")) }
    }

    private var cart: some View {
        Section(L("sale.cart")) {
            ForEach($sale.items) { $item in
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .firstTextBaseline) {
                        VStack(alignment: .leading, spacing: 2) { Text(item.product.name).font(.headline); Text(item.product.number).font(.caption).foregroundStyle(Color.secondary) }.accessibilityElement(children: .combine)
                        Spacer()
                        Button(role: .destructive) { sale.items.removeAll { $0.id == item.id } } label: { Image(systemName: "trash") }.accessibilityLabel(L("sale.remove", item.product.name))
                    }
                    if item.product.tracking == .serial {
                        if item.serials.isEmpty { Label(L("sale.gap.serials"), systemImage: "barcode").labelStyle(.compact).font(.subheadline).foregroundStyle(Theme.wait) }
                        ForEach(item.serials, id: \.self) { serial in
                            HStack {
                                Text(serial).monospaced()
                                Spacer()
                                Button { item.serials.removeAll { $0 == serial } } label: { Image(systemName: "minus.circle") }.accessibilityLabel(L("sale.remove", serial))
                            }
                        }
                    } else {
                        HStack {
                            TextField(L("material.quantity"), text: $item.quantity).keyboardType(.decimalPad).textFieldStyle(.roundedBorder).frame(maxWidth: 110).accessibilityLabel(L("material.quantity"))
                            Text(item.product.unit).foregroundStyle(Color.secondary)
                            Spacer()
                            Stepper(L("material.quantity"), onIncrement: { sale.step(item.id, by: 1) }, onDecrement: { sale.step(item.id, by: -1) }).labelsHidden()
                        }
                    }
                }
                .buttonStyle(.borderless)
            }
        }
    }

    @ViewBuilder private var buyer: some View {
        Section(L("intake.who")) {
            Picker(L("intake.who"), selection: $sale.buyer) {
                Text(L("sale.anonymous")).tag(SaleDraft.Buyer.none)
                Text(L("intake.known")).tag(SaleDraft.Buyer.known)
                if mayCreate { Text(L("intake.new")).tag(SaleDraft.Buyer.new) }
            }
            .pickerStyle(.segmented)
            if sale.buyer == .known { NavigationLink { PartnerPicker(selection: $sale.partner) } label: { LabeledContent(L("capture.choosePartner"), value: sale.partner?.name ?? L("capture.choose")) } }
            if needsCustomer { Label(L("sale.needsCustomer"), systemImage: "person.crop.circle.badge.exclamationmark").labelStyle(.compact).foregroundStyle(Theme.wait) }
        }
        if sale.buyer == .new { WalkInFields(walkIn: $sale.walkIn, known: known) { (sale.partner, sale.buyer) = ($0, .known) } }
    }

    private var payment: some View {
        Section {
            Picker(L("sale.payment"), selection: $sale.payment) { ForEach(SaleDraft.Payment.allCases, id: \.self) { Text(L("sale.payment.\($0.rawValue)")).tag($0) } }.pickerStyle(.inline).labelsHidden()
        } header: { Text(L("sale.payment")) } footer: {
            VStack(alignment: .leading, spacing: 6) {
                if sale.payment == .card { Text(L("sale.cardHint")) }
                Text(L("sale.cashHint"))
            }
        }
    }

    private var totals: some View {
        Section(L("sale.total")) {
            if let preview, previewed == sale.previewBody {
                ForEach(Array(preview.items.enumerated()), id: \.offset) { _, item in
                    LabeledContent { Text(Format.euro(item.netAmount)).monospacedDigit() } label: { Text(item.name); Text("\(Quantity.display(item.quantity)) \(item.unit) × \(Format.euro(item.unitPrice))") }
                }
                LabeledContent(L("sale.net"), value: Format.euro(preview.totals.net))
                LabeledContent(L("sale.tax"), value: Format.euro(preview.totals.tax))
                LabeledContent(L("sale.gross"), value: Format.euro(preview.totals.gross)).font(.title2.bold())
            } else if let problem {
                Label(problem, systemImage: "exclamationmark.circle").labelStyle(.compact).foregroundStyle(Theme.bad)
                Button(L("action.retry")) { attempt += 1 }
            } else if sale.previewBody != nil { ProgressView().accessibilityLabel(L("state.loading")) }
            if let gap = sale.gap { Text(L("sale.gap.\(gap.rawValue)")).foregroundStyle(Color.secondary) }
        }
    }

    // Ablauf
    private func add(_ product: Product, serial: String? = nil) {
        do {
            try sale.add(product, serial: serial)
            (search, found) = ("", [])
        } catch { model.notice = Notice(error) }
    }
    /// Zuerst genau dieser Code: Seriennummer, Artikelnummer, Barcode oder Nummer des Herstellers. Sonst eine Suche nach dem Text.
    private func add(_ code: ScannedCode) async {
        isWorking = true
        defer { isWorking = false }
        var exact: MaterialHit?, others: [Product] = []
        let finds = model.workspace?.snapshot.may("stock.read") == true
        guard await model.attempt({
            if finds { exact = try await model.material(code) }
            if exact == nil, case .number(let text) = code { others = try await model.api.searchProducts(text, services: true) }
        }) else { return }
        if let exact { add(Product(exact.product), serial: exact.serial); return }
        if others.count == 1, case .number(let text) = code, others[0].number.caseInsensitiveCompare(text) == .orderedSame { add(others[0]); return }
        found = others
        if others.isEmpty { model.notice = .key("scan.unknown") }
    }
    private func calculate() async {
        guard let body = sale.previewBody, !model.hasUnansweredSale else { (preview, previewed, problem) = (nil, nil, nil); return }
        guard (try? await Task.sleep(for: .milliseconds(400))) != nil else { return }
        problem = nil
        do {
            let new = try await model.api.previewSale(body)
            if !Task.isCancelled { (preview, previewed) = (new, body) }
        } catch { if !Task.isCancelled { (preview, previewed, problem) = (nil, nil, Notice(error).text) } }
    }
    private func sell() async {
        isSending = true
        defer { isSending = false }
        guard let result = model.hasUnansweredSale ? await model.repeatSale() : await model.sell(sale) else { return }
        dismiss()
        onDone(result)
        // Der Bestand auf dem Gerät hat sich geändert
        Task { await model.sync() }
    }
}

struct SoldView: View {
    @Environment(AppModel.self) private var model
    let result: SaleResult
    var body: some View {
        let title = result.number ?? L("sale.draft")
        List {
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    StatusLabel(L(result.isIssued ? "sale.issued" : "sale.draft"), symbol: result.isIssued ? "checkmark.circle" : "doc.badge.ellipsis", color: result.isIssued ? Theme.good : Theme.wait)
                    Text(Format.euro(result.totals.gross)).font(.title.bold())
                    Text([result.partnerName, result.number ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).foregroundStyle(Color.secondary)
                }
                .accessibilityElement(children: .combine)
            }
            if !result.isIssued {
                Section(L("sale.draftTitle")) {
                    if let reason = result.reason { Text(([reason.message] + reason.details).joined(separator: " ")) }
                    Text(L("sale.draftHint")).foregroundStyle(Color.secondary)
                }
            }
            Section {
                NavigationLink { DocumentView(title: title) { try await model.api.invoicePaper(result.invoiceId) } } label: { Label(L(result.isIssued ? "sale.showInvoice" : "sale.showDraft"), systemImage: "doc.text") }
            } footer: { if result.isIssued { Text(L("counter.printHint")) } }
        }
        .navigationTitle(L("sale.done"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Anliegen ohne Gerät: ein Ticket für einen bekannten oder neuen Kunden
private struct ConcernView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var partner: Partner?
    @State private var isNew = false
    @State private var walkIn = WalkIn()
    @State private var known: [Partner] = []
    @State private var type = "request"
    @State private var title = ""
    @State private var text = ""
    @State private var operation = UUID().uuidString.lowercased()
    private let onDone: @MainActor (ObjectID) -> Void

    init(customer: Partner?, onDone: @escaping @MainActor (ObjectID) -> Void) {
        self.onDone = onDone
        _partner = State(initialValue: customer)
    }

    var body: some View {
        let mayCreate = model.workspace?.snapshot.may("partner.walkin") == true || model.workspace?.snapshot.may("partner.write") == true
        let isFilled = { (s: String) in !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        Form {
            Section {
                if mayCreate { Picker(L("intake.who"), selection: $isNew) { Text(L("intake.known")).tag(false); Text(L("intake.new")).tag(true) }.pickerStyle(.segmented) }
                if !isNew { NavigationLink { PartnerPicker(selection: $partner) } label: { LabeledContent(L("capture.choosePartner"), value: partner?.name ?? L("capture.choose")) } }
            }
            if isNew { WalkInFields(walkIn: $walkIn, known: known) { partner = $0; isNew = false } }
            Section {
                Picker(L("ticket.type"), selection: $type) { Text(L("ticket.type.request")).tag("request"); Text(L("ticket.type.incident")).tag("incident") }
                Field(L("counter.concernTitle"), text: $title)
                Field(L("capture.description"), text: $text, axis: .vertical).lineLimit(3...10)
            }
        }
        .findsKnown(walkIn, isActive: isNew, known: $known)
        .sheetActions(L("counter.action.concern"), isValid: isFilled(title) && isFilled(text) && (isNew ? walkIn.missing.isEmpty && (known.isEmpty || walkIn.isSeparate) : partner != nil)) { await save() }
    }
    private func save() async {
        let (type, title, text) = (type, title, text)
        if isNew {
            do {
                let made = try await model.api.counterTicket(operation, customer: walkIn, type: type, title: title.trimmingCharacters(in: .whitespacesAndNewlines), description: text.trimmingCharacters(in: .whitespacesAndNewlines))
                model.notice = nil
                await model.sync()
                finish(made.ticketId)
            } catch {
                // Eine klare Antwort beendet den Versuch; ohne Antwort wiederholt dieselbe Kennung ihn, statt doppelt anzulegen
                if error is ServerError { operation = UUID().uuidString.lowercased() }
                model.notice = Notice(error)
            }
        } else if let partner = partner?.id, let made = await model.submit({ w, now in try w.newTicket(partner: partner, type: type, title: title, description: text, at: now) }) {
            finish(model.workspace?.resolve(made.createdID) ?? made.createdID)
        }
    }
    private func finish(_ ticket: ObjectID) {
        dismiss()
        onDone(ticket)
    }
}
