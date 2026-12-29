import NexoraCore
import SwiftUI

extension ScanHit {
    var route: Route {
        switch kind {
        case .repair: .repair(id)
        case .ticket: .ticket(id)
        case .order: .order(id)
        case .asset: .device(id)
        case .serial: .serial(id)
        case .product: .product(id)
        case .location: .stockCounts(id)
        }
    }
    var symbol: String {
        switch kind {
        case .repair: "stethoscope"
        case .ticket: "tray.full"
        case .order: "wrench.adjustable"
        case .asset: "desktopcomputer"
        case .serial: "barcode"
        case .product: "shippingbox"
        case .location: "square.stack.3d.up"
        }
    }
}

/// Ausgangspunkt für alles mit einem Code: scannen, das Objekt öffnen, dort weiterarbeiten.
struct ScanHubView: View {
    @Environment(AppModel.self) private var model
    @State private var manual = ""
    @State private var isScanning = false
    @State private var isWorking = false
    @State private var isTakingIn = false
    @Environment(\.horizontalSizeClass) private var width
    @State private var hits: [ScanHit] = []
    @State private var recent: [ScanHit] = []
    @Binding var opened: Route?

    var body: some View {
        let may = { (p: String) in model.workspace?.snapshot.may(p) == true }
        List {
            Section {
                Button { isScanning = true } label: { Label(L("scan.action"), systemImage: "qrcode.viewfinder").labelStyle(.compact).frame(maxWidth: .infinity) }
                    .prominent().controlSize(.large).listRowSeparator(.hidden)
                CodeField(text: $manual) { text in if let code = ScannedCode(text) { Task { await open(code) } } }
                if isWorking { ProgressView().accessibilityLabel(L("state.loading")) }
            } footer: { Text(L("scan.hint")) }
            if hits.count > 1 { Section(L("scan.hits")) { rows(hits) } }
            if may("repair.read") {
                // In voller Breite hat der Laden einen eigenen Reiter
                if width != .regular { Section { NavigationLink(value: Route.counter) { Label(L("counter.title"), systemImage: "storefront") } } footer: { Text(L("counter.hint")) } }
                Section(L("shop.title")) {
                    NavigationLink(value: Route.repairs) { Label(L("shop.repairs"), systemImage: "stethoscope") }
                    if may("repair.write") {
                        Button(L("shop.takeIn"), systemImage: "tray.and.arrow.down") { isTakingIn = true }
                        NavigationLink(value: Route.batch) { Label(L("shop.batch"), systemImage: "barcode.viewfinder") }
                    }
                }
            }
            if may("ci.internal") { Section(L("inventory.title")) { NavigationLink(value: Route.counts) { Label(L("inventory.counts"), systemImage: "checklist") } } }
            if may("stock.read") {
                Section(L("stock.title")) {
                    NavigationLink(value: Route.stock) { Label(L("stock.search"), systemImage: "shippingbox") }
                    if may("stock.write") { NavigationLink(value: Route.pickings) { Label(L("pick.title"), systemImage: "cart") } }
                    NavigationLink(value: Route.stockCounts(nil)) { Label(L("stock.counts"), systemImage: "list.number") }
                }
            }
            if !recent.isEmpty { Section(L("scan.recent")) { rows(recent) } }
        }
        .navigationTitle(L("tab.scan"))
        .navigationDestination(item: $opened) { RouteView(route: $0) }
        .sheet(isPresented: $isScanning) { ScannerView { code in Task { await open(code) } } }
        .sheet(isPresented: $isTakingIn) { RepairIntakeView { opened = .repair($0) } }
    }

    private func rows(_ hits: [ScanHit]) -> some View {
        ForEach(hits) { hit in
            NavigationLink(value: hit.route) {
                Label { VStack(alignment: .leading) { Text(hit.name.isEmpty ? L("hit.\(hit.kind.rawValue)") : hit.name); Text([L("hit.\(hit.kind.rawValue)"), hit.number].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary) } } icon: { Image(systemName: hit.symbol) }
            }
        }
    }
    private func open(_ code: ScannedCode) async {
        isWorking = true
        defer { isWorking = false }
        let found = await model.hits(code)
        hits = found ?? []
        if hits.count == 1 {
            opened = hits[0].route
            if !hits[0].number.isEmpty { recent = Array((hits + recent.filter { $0.id != hits[0].id }).prefix(8)) }
        } else if found?.isEmpty == true { model.notice = .key("scan.nothing") }
    }
}

/// Ein Handgriff für viele Geräte: Lagerplatz setzen oder den nächsten Schritt auslösen, ein Scan je Gerät.
struct BatchView: View {
    private enum Mode: Hashable { case place, step }
    @Environment(AppModel.self) private var model
    @State private var mode = Mode.place
    @State private var place = ""
    @State private var lines: [ScanLine] = []
    @State private var queue: [String] = []
    @State private var isWorking = false

    var body: some View {
        VStack(spacing: 0) {
            ScannerPanel(isContinuous: true) { text in
                queue.append(text)
                Task { await work() }
            }
            List {
                Section {
                    Picker(L("batch.mode"), selection: $mode) { Text(L("batch.place")).tag(Mode.place); Text(L("batch.step")).tag(Mode.step) }.pickerStyle(.segmented)
                    if mode == .place { Field(L("repair.storagePlace"), text: $place) }
                } footer: { Text(L(mode == .place ? "batch.placeHint" : "batch.stepHint")) }
                if !lines.isEmpty { Section(L("scan.log")) { ScanLines(lines: lines) } }
            }
        }
        .scanFeedback(lines)
        .navigationTitle(L("shop.batch"))
        .navigationBarTitleDisplayMode(.inline)
    }
    private func work() async {
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        while !queue.isEmpty {
            let text = queue.removeFirst(), place = place.trimmingCharacters(in: .whitespaces)
            guard let code = ScannedCode(text) else { continue }
            if mode == .place, place.isEmpty { model.notice = .key("batch.needsPlace"); continue }
            let line: ScanLine
            do {
                switch try await model.process(code, mode == .place ? .place(place) : .step) {
                case .done(let device, let status): line = ScanLine(.counted, title: device, detail: mode == .place ? place : L("repair.status.\(status)"))
                case .missing(let device, let issues): line = ScanLine(.rejected, title: device, detail: issues.isEmpty ? L("batch.byHand") : L("repair.missing", issues.map { L("repair.issue.\($0)") }.joined(separator: ", ")))
                case .ambiguous(let device): line = ScanLine(.ambiguous, title: text, detail: device)
                case .rejected(let device, let notice): line = ScanLine(.rejected, title: device, detail: notice.text)
                case .unknown: line = ScanLine(.unknown, title: text)
                }
            } catch { line = ScanLine(.rejected, title: text, detail: Notice(error).text) }
            lines.insert(line, at: 0)
        }
    }
}
