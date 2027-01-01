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

/// Teile, Lager, Werkstatt und Laden; dazu die Eingabe einer Nummer von Hand oder mit dem Handscanner
struct PartsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.horizontalSizeClass) private var width
    @State private var manual = ""
    @State private var isWorking = false
    @State private var isTakingIn = false
    @State private var hits: [ScanHit] = []
    @State private var recent: [ScanHit] = []
    @Binding var opened: Route?

    var body: some View {
        let may = { (p: String) in model.workspace?.snapshot.may(p) == true }
        Page(isWide: true) {
            Card {
                CodeField(text: $manual) { text in if let code = ScannedCode(text) { Task { await open(code) } } }
                if isWorking { ProgressView().accessibilityLabel(L("state.loading")) }
            } footer: { Text(L("scan.hint")) }
            if hits.count > 1 { Card(L("scan.hits")) { HitRows(hits: hits) } }
            if may("stock.read") {
                Card(L("stock.title")) {
                    RouteLink(.vanStock) { Label(L("van.title"), icon: "box.truck") }
                    RouteLink(.stock) { Label(L("stock.search"), icon: "shippingbox") }
                    if may("stock.write") { RouteLink(.pickings) { Label(L("pick.title"), icon: "cart") } }
                    RouteLink(.stockCounts(nil)) { Label(L("stock.counts"), icon: "list.number") }
                }
            }
            if may("repair.read") {
                Card(L("shop.title")) {
                    RouteLink(.repairs) { Label(L("shop.repairs"), icon: "stethoscope") }
                    if may("repair.write") {
                        RouteLink(.batch) { Label(L("shop.batch"), icon: "barcode.viewfinder") }
                        Button(L("shop.takeIn"), icon: "tray.and.arrow.down") { isTakingIn = true }.act(.primary, .solid).controlSize(.large)
                    }
                }
                // In voller Breite hat der Laden einen eigenen Bereich
                if width != .regular { Card { RouteLink(.counter) { Label(L("counter.title"), icon: "storefront") } } footer: { Text(L("counter.hint")) } }
            }
            if may("ci.internal") { Card(L("inventory.title")) { RouteLink(.counts) { Label(L("inventory.counts"), icon: "checklist") } } }
            if !recent.isEmpty { Card(L("scan.recent")) { HitRows(hits: recent) } }
        }
        .screen(L("tab.parts"))
        .sheet(isPresented: $isTakingIn) { RepairIntakeView { opened = .repair($0) } }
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

/// Treffer zu einem Code; ohne `open` führt jede Zeile selbst weiter
struct HitRows: View {
    let hits: [ScanHit]
    var open: (@MainActor (Route) -> Void)?
    var body: some View {
        ForEach(hits) { hit in
            if let open { Button { open(hit.route) } label: { label(hit) }.buttonStyle(RowStyle()) } else { RouteLink(hit.route) { label(hit) } }
        }
    }
    private func label(_ hit: ScanHit) -> some View {
        Label { VStack(alignment: .leading) { Text(hit.name.isEmpty ? L("hit.\(hit.kind.rawValue)") : hit.name); Text([L("hit.\(hit.kind.rawValue)"), hit.number].filter { !$0.isEmpty }.joined(separator: " · ")).font(.nx(.footnote)).foregroundStyle(Theme.muted) } } icon: { Symbol(hit.symbol) }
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
            Page {
                Card {
                    Choice(L("batch.mode"), selection: $mode) { Text(L("batch.place")).tag(Mode.place); Text(L("batch.step")).tag(Mode.step) }.choiceLook(.tabs)
                    if mode == .place { Field(L("repair.storagePlace"), text: $place) }
                } footer: { Text(L(mode == .place ? "batch.placeHint" : "batch.stepHint")) }
                if !lines.isEmpty { Card(L("scan.log")) { ScanLines(lines: lines) } }
            }
        }
        .scanFeedback(lines)
        .screen(L("shop.batch"))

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
