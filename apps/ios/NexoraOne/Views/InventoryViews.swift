import NexoraCore
import SwiftUI

/// Inventuren beim Kunden, laufende zuerst
struct CountsView: View {
    @Environment(AppModel.self) private var model
    @State private var isStarting = false
    @State private var opened: Route?

    var body: some View {
        RemoteView { try await model.api.inventoryCounts() } content: { rows, _ in
            let open = rows.filter { $0.status == "open" }, done = rows.filter { $0.status != "open" }
            List {
                if model.workspace?.snapshot.may("ci.write") == true { Section { Button(L("inventory.start"), systemImage: "plus") { isStarting = true } } }
                if rows.isEmpty { ContentUnavailableView(L("inventory.none"), systemImage: "checklist") }
                if !open.isEmpty { Section(L("inventory.open")) { ForEach(open) { row($0) } } }
                if !done.isEmpty { Section(L("inventory.done")) { ForEach(done) { row($0) } } }
            }
        }
        .navigationTitle(L("inventory.counts"))
        .navigationDestination(item: $opened) { RouteView(route: $0) }
        .sheet(isPresented: $isStarting) { StartCountView { opened = .count($0) } }
    }
    private func row(_ count: InventoryCountRow) -> some View {
        NavigationLink(value: Route.count(count.id)) {
            VStack(alignment: .leading, spacing: 4) {
                Text(count.partnerName).font(.headline)
                Text([count.number, count.siteName, count.createdAt.formatted(date: .numeric, time: .omitted)].filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(Color.secondary)
                if count.status == "cancelled" { StatusLabel(L("count.cancelled"), symbol: "xmark.circle", color: .secondary) }
                else {
                    Text(L("count.progress", count.counted, count.total)).font(.caption)
                    if count.deviations > 0 { StatusLabel(L("count.deviations", count.deviations), symbol: "exclamationmark.triangle", color: Theme.wait) }
                }
            }
            .accessibilityElement(children: .combine)
        }
    }
}

private struct StartCountView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var partner: Partner?
    @State private var sites: [SiteName] = []
    @State private var site = ""
    @State private var note = ""
    let onDone: @MainActor (ObjectID) -> Void

    var body: some View {
        Form {
            Section {
                NavigationLink { PartnerPicker(selection: $partner) } label: { LabeledContent(L("capture.choosePartner"), value: partner?.name ?? L("capture.choose")) }
                if !sites.isEmpty { Picker(L("count.site"), selection: $site) { Text(L("count.allSites")).tag(""); ForEach(sites) { Text($0.name).tag($0.id) } } }
                Field(L("report.note"), text: $note, axis: .vertical).lineLimit(1...4)
            } footer: { Text(L("inventory.startHint")) }
        }
        .task(id: partner?.id) {
            site = ""
            guard let partner else { return }
            sites = (try? await model.api.sites(ofPartner: partner.id)) ?? []
        }
        .sheetActions(L("inventory.start"), confirm: L("inventory.begin"), isValid: partner != nil) {
            guard let partner else { return }
            var id: ObjectID?
            if await model.attempt({ id = try await model.api.startInventory(partner: partner.id, site: site.isEmpty ? nil : site, note: note) }), let id {
                dismiss()
                onDone(id)
            }
        }
    }
}

/// Eine Inventur. Der Zählstand liegt in `CountModel`; Scans ohne Verbindung bleiben auf dem Gerät.
struct CountView: View {
    @Environment(AppModel.self) private var model
    @State private var counting: CountModel?
    let id: ObjectID
    var body: some View {
        ZStack { if let counting { CountContent(counting: counting) } else { ProgressView() } }
            .onAppear { if counting == nil { counting = model.countModel(id) } }
    }
}

private struct CountContent: View {
    private enum Filter: Hashable { case open, deviating, all }
    private enum Sheet: Identifiable, Hashable { case scan, close, cancel, item(InventoryCount.Item); var id: Self { self } }
    @Environment(AppModel.self) private var model
    @State private var filter = Filter.open
    @State private var search = ""
    @State private var sheet: Sheet?
    @State private var asksForMissing = false
    @State private var adding: CountModel.Unclear?
    @Bindable var counting: CountModel

    var body: some View {
        let count = counting.count, writes = model.workspace?.snapshot.may("ci.write") == true && count?.isOpen != false
        List {
            if let count { summary(count) }
            if counting.isOffline { Section { Label(L("count.offline"), systemImage: "wifi.slash").foregroundStyle(Theme.wait) } }
            if writes {
                Section { Button { sheet = .scan } label: { Label(L("count.scan"), systemImage: "qrcode.viewfinder").labelStyle(.compact).frame(maxWidth: .infinity) }.prominent().controlSize(.large) }
                UnclearSection(adding: $adding, counting: counting)
            }
            if !counting.pending.isEmpty { Section { Label(L("count.pending", counting.pending.count), systemImage: "clock.arrow.circlepath"); Button(L("sync.now")) { Task { await reload() } } } }
            if let count { list(count, writes) }
            if let count, writes { finish(count) }
            if let count, count.status == "closed" {
                Section { NavigationLink { DocumentView(title: count.number) { try await model.api.inventoryPDF(count.id) } } label: { Label(L("count.paper"), systemImage: "doc.text") } }
            }
        }
        .searchable(text: $search, prompt: Text(L("count.search")))
        .navigationTitle(count?.number ?? L("inventory.counts"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await reload() }
        .refreshable { await reload() }
        .toolbarBackground(.visible, for: .tabBar)
        .sheet(item: $adding) { NewCountItemView(counting: counting, entry: $0) }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .scan: CountScanView(counting: counting)
            case .close: CloseCountView(counting: counting)
            case .cancel: CancelCountView(counting: counting)
            case .item(let item): CountItemView(counting: counting, item: item)
            }
        }
        .confirmationDialog(L("count.missingTitle"), isPresented: $asksForMissing, titleVisibility: .visible) {
            Button(L("count.markMissing")) { Task { _ = await model.attempt { try await counting.markRestMissing() } } }
            Button(L("action.cancel"), role: .cancel) {}
        } message: { Text(L("count.missingText")) }
    }
    private func reload() async {
        do { try await counting.load() } catch is CancellationError { return } catch { model.notice = Notice(error) }
    }

    private func summary(_ count: InventoryCount) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Text(count.partner).font(.title3.bold())
                Text(count.site.isEmpty ? L("count.allSites") : count.site).foregroundStyle(Color.secondary)
                ProgressView(value: Double(count.counted), total: Double(max(count.items.count, 1))) { Text(L("count.progress", count.counted, count.items.count)).font(.caption) }
            }
            let deviating = count.items.filter(\.deviates).count
            if deviating > 0 { StatusLabel(L("count.deviations", deviating), symbol: "exclamationmark.triangle", color: Theme.wait) }
        }
    }

    private func list(_ count: InventoryCount, _ writes: Bool) -> some View {
        let shown = count.items.filter { item in
            (filter == .all || (filter == .open ? item.result == "open" : item.deviates)) && (search.isEmpty || [item.name, item.number, item.serial, item.place].contains { $0.localizedStandardContains(search) })
        }
        return Section {
            Picker(L("shop.filter"), selection: $filter) { Text(L("count.filter.open")).tag(Filter.open); Text(L("count.filter.deviating")).tag(Filter.deviating); Text(L("shop.all")).tag(Filter.all) }.pickerStyle(.segmented)
            if shown.isEmpty { Text(L("count.nothing")).foregroundStyle(Color.secondary) }
            ForEach(shown) { item in if writes { Button { sheet = .item(item) } label: { CountItemRow(item: item) } } else { CountItemRow(item: item) } }
        }
    }

    private func finish(_ count: InventoryCount) -> some View {
        Section {
            if count.counted < count.items.count { Button(L("count.markMissing"), systemImage: "questionmark.circle") { asksForMissing = true } }
            else { Button(L("count.close"), systemImage: "checkmark.seal") { sheet = .close }.disabled(!counting.pending.isEmpty || !counting.unclear.isEmpty) }
            Button(L("count.cancel"), systemImage: "xmark.circle", role: .destructive) { sheet = .cancel }
        } header: { Text(L("count.finish")) } footer: { Text(L("count.finishHint")) }
    }
}

struct CountResultLabel: View {
    let result: String
    var body: some View {
        switch result {
        case "found": StatusLabel(L("count.result.found"), symbol: "checkmark.circle.fill", color: Theme.good)
        case "misplaced": StatusLabel(L("count.result.misplaced"), symbol: "arrow.left.arrow.right.circle", color: Theme.wait)
        case "missing": StatusLabel(L("count.result.missing"), symbol: "questionmark.circle", color: Theme.bad)
        case "new": StatusLabel(L("count.result.new"), symbol: "plus.circle", color: Theme.wait)
        default: StatusLabel(L("count.result.open"), symbol: "circle", color: .secondary)
        }
    }
}

private struct CountItemRow: View {
    let item: InventoryCount.Item
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(item.name).foregroundStyle(Color.primary)
            Text([item.number, item.serial].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(Color.secondary)
            if !item.place.isEmpty { Text(L("count.expectedAt", item.place)).font(.caption).foregroundStyle(Color.secondary) }
            CountResultLabel(result: item.result)
            if item.result == "misplaced", !item.foundPlace.isEmpty { Text(L("count.foundAt", item.foundPlace)).font(.caption).foregroundStyle(Color.secondary) }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Codes ohne eindeutiges Gerät warten hier auf eine Entscheidung.
private struct UnclearSection: View {
    @Binding var adding: CountModel.Unclear?
    let counting: CountModel
    var body: some View {
        if !counting.unclear.isEmpty {
            Section(L("count.unclear")) {
                ForEach(counting.unclear) { entry in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(entry.scan.code).font(.headline)
                        if entry.matches.isEmpty { Button(L("count.addDevice"), systemImage: "plus") { adding = entry }.buttonStyle(.bordered) }
                        ForEach(entry.matches) { match in Button("\(match.number) \(match.name)") { Task { await counting.choose(match, for: entry) } }.buttonStyle(.bordered) }
                        Button(L("count.dismissCode"), role: .destructive) { counting.dismiss(entry) }.buttonStyle(.borderless).font(.subheadline)
                    }
                }
            }
        }
    }
}

/// Zählen mit offener Kamera: Ort oben, darunter die Rückmeldung zu jedem Scan
private struct CountScanView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var isAdding = false
    @State private var adding: CountModel.Unclear?
    @Bindable var counting: CountModel

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScannerPanel(isContinuous: true) { text in Task { await counting.scan(text) } }
                List {
                    Section {
                        if let sites = counting.count?.sites, sites.count > 1 { Picker(L("count.site"), selection: $counting.siteId) { Text(counting.count?.site.isEmpty == false ? counting.count!.site : L("count.noSite")).tag(ObjectID?.none); ForEach(sites) { Text($0.name).tag(ObjectID?.some($0.id)) } } }
                        Field(L("count.room"), text: $counting.room)
                    } footer: { Text(L("count.placeHint")) }
                    UnclearSection(adding: $adding, counting: counting)
                    if counting.isOffline { Section { Label(L("count.offline"), systemImage: "wifi.slash").foregroundStyle(Theme.wait) } }
                    if !counting.lines.isEmpty { Section(L("scan.log")) { ScanLines(lines: counting.lines) } }
                    Section { Button(L("count.withoutCode"), systemImage: "plus") { isAdding = true } }
                }
            }
            .navigationTitle(counting.count.map { L("count.progress", $0.counted, $0.items.count) } ?? L("count.scan"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("action.done")) { dismiss() } } }
            .noticeBanner()
            .scanFeedback(counting.lines)
            .sheet(item: $adding) { NewCountItemView(counting: counting, entry: $0) }
        }
        .sheet(isPresented: $isAdding) { NewCountItemView(counting: counting, entry: nil) }
    }
}

private struct NewCountItemView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var type = "workstation"
    @State private var serial: String
    @State private var note = ""
    private let counting: CountModel
    private let entry: CountModel.Unclear?

    init(counting: CountModel, entry: CountModel.Unclear?) {
        (self.counting, self.entry) = (counting, entry)
        _serial = State(initialValue: entry?.scan.code ?? "")
    }
    var body: some View {
        Form {
            Section {
                Field(L("asset.name"), text: $name)
                Picker(L("asset.type"), selection: $type) { ForEach(["workstation", "server", "network", "printer", "mobile", "other"], id: \.self) { Text(L("asset.type.\($0)")).tag($0) } }
                Field(L("asset.serial"), text: $serial).textInputAutocapitalization(.characters).autocorrectionDisabled()
                Field(L("report.note"), text: $note, axis: .vertical).lineLimit(1...4)
            } footer: { Text(L("count.newHint")) }
        }
        .sheetActions(L("count.addDevice"), isValid: !name.trimmingCharacters(in: .whitespaces).isEmpty) {
            if await model.attempt({ try await counting.addDevice(name: name, type: type, serial: serial, note: note, for: entry) }) { dismiss() }
        }
    }
}

private struct CountItemView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var result: String
    @State private var note: String
    private let counting: CountModel
    private let item: InventoryCount.Item

    init(counting: CountModel, item: InventoryCount.Item) {
        (self.counting, self.item) = (counting, item)
        _result = State(initialValue: item.result == "missing" ? "missing" : item.ciId == nil ? "open" : "found")
        _note = State(initialValue: item.note)
    }
    /// Was nicht erwartet war, kann nicht fehlen; ein aufgenommenes Gerät ohne Akte lässt sich nicht finden.
    private var choices: [String] { (item.ciId == nil ? [] : ["found"]) + (item.expected ? ["missing", "open"] : []) }

    var body: some View {
        Form {
            Section { CountItemRow(item: item) }
            if choices.isEmpty { Section { Text(L("count.fixed")).foregroundStyle(Color.secondary) } } else {
                Section { Picker(L("check.result"), selection: $result) { ForEach(choices, id: \.self) { Text(L("count.set.\($0)")).tag($0) } }.pickerStyle(.inline) } footer: {
                    let site = counting.count?.sites.first { $0.id == counting.siteId }?.name ?? counting.count?.site ?? ""
                    Text(L("count.here", [site, counting.room].filter { !$0.isEmpty }.joined(separator: ", ").nonEmpty ?? L("count.noPlace")))
                }
                Section { Field(L("report.note"), text: $note, axis: .vertical).lineLimit(1...4) }
            }
        }
        .sheetActions(L("count.itemTitle"), isValid: !choices.isEmpty) {
            if await model.attempt({ try await counting.set(item, result, note: note) }) { dismiss() }
        }
    }
}

/// Abschluss: Nur ausgewählte Abweichungen ändern das Inventar.
private struct CloseCountView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var chosen: Set<ObjectID> = []
    let counting: CountModel

    var body: some View {
        let deviating = counting.count?.items.filter(\.deviates) ?? []
        Form {
            if deviating.isEmpty { Section { Text(L("count.noDeviations")) } } else {
                Section {
                    ForEach(deviating) { item in Toggle(isOn: Binding(get: { chosen.contains(item.id) }, set: { if $0 { chosen.insert(item.id) } else { chosen.remove(item.id) } })) { CountItemRow(item: item) } }
                } header: { Text(L("count.apply")) } footer: { Text(L("count.applyHint")) }
            }
        }
        .onAppear { chosen = Set(deviating.filter { $0.result != "missing" }.map(\.id)) }
        .sheetActions(L("count.finish"), confirm: L("count.closeAction")) {
            if await model.attempt({ try await counting.close(applying: chosen) }) { dismiss() }
        }
    }
}

private struct CancelCountView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""
    let counting: CountModel
    var body: some View {
        Form { Section { Field(L("ticket.note"), text: $note, axis: .vertical).lineLimit(2...6) } footer: { Text(L("count.cancelHint")) } }
            .sheetActions(L("count.cancel"), confirm: L("count.cancelAction"), isValid: !note.trimmingCharacters(in: .whitespaces).isEmpty) {
                if await model.attempt({ try await counting.cancel(note: note) }) { dismiss() }
            }
    }
}

extension String { var nonEmpty: String? { isEmpty ? nil : self } }
