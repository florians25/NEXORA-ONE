import AVFoundation
import NexoraCore
import SwiftUI
import UIKit
import VisionKit

/// Scanner über den ganzen Bildschirm: Material für einen Auftrag entnehmen, zurücklegen oder zählen.
/// Codes, die zu etwas anderem gehören, öffnen ihr Objekt.
struct ScanView: View {
    private enum Mode: Hashable, CaseIterable { case take, giveBack, count }
    private enum Found: Equatable {
        case part(MaterialHit, ProductTerms?, warrantyUntil: String?), objects([ScanHit]), nothing(String)
    }
    private enum Sheet: Identifiable, Hashable {
        case details, back(ObjectID)
        var id: Self { self }
    }
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var mode = Mode.take
    @State private var chosen: ObjectID?
    @State private var found: Found?
    @State private var done: String?
    @State private var manual = ""
    @State private var isSearching = false
    @State private var isBooking = false
    @State private var isLit = false
    @State private var sheet: Sheet?
    @State private var count: ObjectID?
    private let onOpen: @MainActor (Route) -> Void

    init(order: ObjectID?, onOpen: @escaping @MainActor (Route) -> Void) {
        _chosen = State(initialValue: order)
        self.onOpen = onOpen
    }

    private var order: Order? { model.workspace?.order(chosen).flatMap { $0.status.isSettled ? nil : $0 } }
    private var mayBook: Bool { model.workspace?.snapshot.may("stock.write") == true }
    private var hasCamera: Bool { DataScannerViewController.isSupported && DataScannerViewController.isAvailable }

    var body: some View {
        ZStack {
            Theme.camera.ignoresSafeArea()
            if hasCamera { CodeScanner(isContinuous: true, showsGuides: false) { take($0) }.ignoresSafeArea().accessibilityLabel(L("scan.camera")) }
            ScanBrackets().frame(maxWidth: 330).frame(height: 190).padding(.horizontal, 30).offset(y: -56)
            VStack(spacing: 0) {
                top
                if let notice = model.notice { NoticeStrip(notice: notice).padding(.top, 6) }
                Spacer(minLength: 12)
                VStack(spacing: 20) {
                    panel.frame(maxWidth: 520)
                    if mayBook { modes }
                }
                .padding(.horizontal, 12).padding(.bottom, 4)
            }
        }
        .kitStyles()
        .statusBar(isLight: true)
        .onAppear { count = model.savedStockCounts.first { $0.status == "open" }?.id }
        .onDisappear { light(false) }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .details: if let order, case .part(let hit, _, _) = found { MaterialView(order: order, hit: hit) }
            case .back(let id): if let order, let movement = order.material.first(where: { $0.id == id }) { ReturnView(order: order.id, movement: movement) }
            }
        }
    }

    // Kopf
    private var title: String { order.map { L("scanner.for", $0.number.isEmpty ? $0.title : $0.number) } ?? L("tab.scan") }
    private var top: some View {
        HStack(spacing: 10) {
            Button { model.notice = nil; dismiss() } label: { Symbol("xmark") }.buttonStyle(GlassButtonStyle()).accessibilityLabel(L("action.close"))
            Text(title).font(.nx(.headline)).lineLimit(1).minimumScaleFactor(0.7).foregroundStyle(.white).accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 22).frame(minHeight: Theme.button).glass(tone: .dark).frame(maxWidth: .infinity)
            if hasCamera, Torch.exists { Button { light(!isLit) } label: { Symbol("nx.bolt") }.buttonStyle(GlassButtonStyle()).accessibilityLabel(L("scanner.light")).accessibilityAddTraits(isLit ? .isSelected : []) }
            else { Color.clear.frame(width: Theme.button, height: Theme.button).accessibilityHidden(true) }
        }
        .environment(\.glassTone, .dark).dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .padding(.horizontal, Theme.gap).padding(.top, 2)
        .accessibilityElement(children: .contain).accessibilityIdentifier("header.\(title)")
    }
    private func light(_ on: Bool) { isLit = Torch.set(on) }

    // Ergebnis
    @ViewBuilder private var panel: some View {
        VStack(alignment: .leading, spacing: 0) {
            if isSearching { ProgressView().accessibilityLabel(L("state.loading")).frame(maxWidth: .infinity, minHeight: 46) }
            else if mode == .count, mayBook { counting }
            else {
                switch found {
                case .part(let hit, let terms, let until): part(hit, terms, until)
                case .objects(let hits): objects(hits)
                case .nothing(let code): Text(L("scanner.nothing", code)).font(.nx(.subheadline)).padding(.bottom, 12); entry
                case nil:
                    if let done { Label(done, icon: "checkmark.circle").labelStyle(.compact).font(.nx(.subheadline, .semibold)).foregroundStyle(Theme.good).padding(.bottom, 12) }
                    else if !hasCamera { Text(L("scan.unavailableText")).font(.nx(.footnote)).foregroundStyle(Theme.soft).padding(.bottom, 12) }
                    entry
                }
            }
        }
        .foregroundStyle(Theme.ink)
        .padding(.vertical, 18).padding(.horizontal, 20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.color(0xF4F8FC, dark: 0x17212E).opacity(0.5), in: .rect(cornerRadius: Theme.panelCorner, style: .continuous))
        .glass(Theme.panelCorner)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .accessibilityElement(children: .contain).accessibilityIdentifier("scanner.result")
    }
    private var entry: some View { CodeField(text: $manual) { take($0) } }

    private func part(_ hit: MaterialHit, _ terms: ProductTerms?, _ until: String?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(hit.product.name).font(.nx(.title3, .bold)).tracking(-0.4).accessibilityAddTraits(.isHeader).frame(maxWidth: .infinity, alignment: .leading)
                if let price = terms?.salesPrice {
                    VStack(alignment: .trailing, spacing: 0) { Text(Format.euro(price)).font(.nx(.headline, .bold)).monospacedDigit(); Text(L("scanner.net")).font(.nx(.footnote)).foregroundStyle(Theme.soft) }.accessibilityElement(children: .combine)
                }
            }
            Text([hit.product.number, hit.serial.map { L("scanner.serial", $0) }].compactMap { $0 }.joined(separator: ", ")).font(.nx(.subheadline)).foregroundStyle(Theme.soft)
            HStack(alignment: .top, spacing: 12) {
                ForEach(facts(hit, terms, until), id: \.name) { fact in
                    VStack(alignment: .leading, spacing: 0) {
                        Text(fact.name).font(.nx(.footnote)).foregroundStyle(Theme.soft)
                        Text(fact.value).font(.nx(.headline, .semibold)).monospacedDigit().minimumScaleFactor(0.7).lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .combine)
                }
            }
            .padding(.top, 14)
            step(hit).padding(.top, 16)
        }
    }
    private func facts(_ hit: MaterialHit, _ terms: ProductTerms?, _ until: String?) -> [(name: String, value: String)] {
        let places = model.workspace?.snapshot.locations ?? []
        var out: [(name: String, value: String)] = []
        let van = places.filter { $0.own && $0.kind == "vehicle" }, store = places.filter { ["warehouse", "bin"].contains($0.kind) }
        if !van.isEmpty { out.append((L("scanner.van"), stock(hit.product, in: van))) }
        if !store.isEmpty { out.append((L(store.filter { $0.kind == "warehouse" }.count == 1 ? "scanner.mainStore" : "scanner.stores"), stock(hit.product, in: store))) }
        if let until { out.append((L("scanner.warranty"), L("scanner.until", Format.day(iso: until)))) } else if let months = terms?.warrantyMonths { out.append((L("scanner.warranty"), L("scanner.months", months))) }
        return out
    }

    /// Frei verfügbare Menge an diesen Orten
    private func stock(_ product: StockProduct, in places: [StockLocation]) -> String {
        let ids = Set(places.map(\.id))
        var total = Decimal(0)
        for balance in product.balances where balance.state == "available" && balance.ownerId == nil && ids.contains(balance.locationId) { total += Quantity.decimal(balance.quantity) ?? 0 }
        return Quantity.display("\(total)") + " " + product.unit
    }

    @ViewBuilder private func step(_ hit: MaterialHit) -> some View {
        if !mayBook { Button(L("scanner.openPart")) { leave(.product(hit.product.id)) }.act(.primary, .solid).controlSize(.large) }
        else if let order {
            if mode == .take, hit.serial != nil, hit.locationId == nil {
                Text(L("scanner.notInStock")).font(.nx(.subheadline)).foregroundStyle(Theme.soft)
                if !hasCamera { entry.padding(.top, 14) }
            } else if mode == .take {
                Button(L("scanner.take"), icon: "plus") { book(hit, order) }.act(.primary, .solid).controlSize(.large).disabled(isBooking)
            } else if let movement = order.material.first(where: { $0.productId == hit.product.id && (hit.serial == nil || $0.serial == hit.serial) && $0.returnable > 0 && UUID(uuidString: $0.id) != nil }) {
                Button(L("scanner.giveBack"), icon: "shippingbox.and.arrow.backward") { sheet = .back(movement.id) }.act(.primary, .solid).controlSize(.large)
            } else { Text(L("scanner.notTaken", order.number)).font(.nx(.subheadline)).foregroundStyle(Theme.soft) }
        } else {
            let open = model.workspace?.snapshot.orders.filter { !$0.status.isSettled } ?? []
            if open.isEmpty { Text(L("scanner.noOrder")).font(.nx(.subheadline)).foregroundStyle(Theme.soft) }
            else {
                ActionMenu(title: L("scanner.chooseOrder")) { ForEach(open.prefix(12)) { o in Button([o.number, o.title].filter { !$0.isEmpty }.joined(separator: " ")) { chosen = o.id } } } label: { Text(L("scanner.chooseOrder")) }
                    .act(.primary, .solid).controlSize(.large)
            }
        }
    }

    private func objects(_ hits: [ScanHit]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(L(hits.count == 1 ? "scanner.belongs" : "scan.hits")).font(.nx(.headline, .bold)).accessibilityAddTraits(.isHeader)
            HitRows(hits: hits) { leave($0) }
        }
    }

    // Zählen: Jeder Code geht an die offene Zählung auf diesem Gerät
    @ViewBuilder private var counting: some View {
        if let count {
            let counting = model.stockCountModel(count)
            if let now = counting.count {
                Text("\(now.code) \(now.locationName)").font(.nx(.title3, .bold)).accessibilityAddTraits(.isHeader)
                Text(L("count.progress", now.counted, now.items.count)).font(.nx(.subheadline)).foregroundStyle(Theme.soft)
            }
            if let line = counting.lines.first {
                VStack(alignment: .leading, spacing: 2) {
                    StatusLabel(L("scanned.\(line.outcome.rawValue)"), symbol: line.outcome.symbol, color: line.outcome.color)
                    Text([line.title, line.detail].filter { !$0.isEmpty }.joined(separator: ", ")).font(.nx(.subheadline))
                }
                .padding(.top, 12).accessibilityElement(children: .combine).scanFeedback(counting.lines)
            }
            ForEach(counting.choice) { item in Button(item.batch ?? item.productName) { counting.choice = []; counting.add(item) }.buttonStyle(RowStyle()).padding(.top, 10) }
            entry.padding(.top, 14)
            Button(L("scanner.openCount")) { leave(.stockCount(count)) }.act(.primary, .soft).padding(.top, 10)
        } else {
            Text(L("scanner.noCount")).font(.nx(.subheadline)).foregroundStyle(Theme.soft)
            Button(L("stock.counts")) { leave(.stockCounts(model.workspace?.snapshot.locations.first { $0.own }?.id)) }.act(.primary, .solid).controlSize(.large).padding(.top, 14)
        }
    }

    private var modes: some View {
        HStack(spacing: 0) {
            ForEach(Mode.allCases, id: \.self) { item in
                let isOn = mode == item
                Button { mode = item; done = nil } label: {
                    Text(L(item == .take ? "scanner.mode.take" : item == .giveBack ? "scanner.mode.back" : "scanner.mode.count")).font(.nx(fixed: 14, .semibold)).lineLimit(1).minimumScaleFactor(0.8).foregroundStyle(.white)
                        .padding(.horizontal, 6).frame(maxWidth: .infinity, minHeight: 50)
                        .background(isOn ? Color.white.opacity(0.26) : Color.clear, in: .rect(cornerRadius: Theme.corner, style: .continuous)).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityAddTraits(isOn ? .isSelected : [])
            }
        }
        .padding(4).frame(maxWidth: 308).glass(Theme.barCorner, tone: .dark)
    }

    // Ablauf
    private func leave(_ route: Route) { dismiss(); onOpen(route) }
    private func take(_ text: String) {
        guard !isSearching, sheet == nil, let code = ScannedCode(text) else { return }
        (model.notice, done) = (nil, nil)
        if mode == .count, mayBook { if let count { Task { await model.stockCountModel(count).scan(text) } }; return }
        isSearching = true
        Task {
            await look(up: code, text)
            isSearching = false
            var isKnown = true
            if case .nothing = found { isKnown = false }
            UINotificationFeedbackGenerator().notificationOccurred(isKnown ? .success : .warning)
        }
    }
    private func look(up code: ScannedCode, _ text: String) async {
        // Reparaturen, Aufträge und Tickets gehen vor: Eine Seriennummer kann zu beidem gehören
        let hits = await model.hits(code) ?? []
        if let other = hits.first(where: { [.repair, .order, .ticket, .location].contains($0.kind) }), hits.count == 1 { found = .objects([other]); return }
        guard let hit = try? await model.material(code) else { found = hits.isEmpty ? .nothing(text) : .objects(hits); return }
        found = .part(hit, nil, warrantyUntil: nil)
        // Preis und Garantie nur mit Recht und Verbindung; ohne sie fehlen die Angaben
        let terms = model.workspace?.snapshot.may("product.read") == true ? try? await model.api.productTerms(hit.product.id) : nil
        var until: String?
        if hit.serial != nil, let id = hits.first(where: { $0.kind == .serial })?.id { until = try? await model.api.serial(id).warrantyUntil }
        if case .part(let now, _, _) = found, now == hit { found = .part(hit, terms, warrantyUntil: until) }
    }
    /// Ein Stück aus dem eigenen Fahrzeug, sonst vom Ort, an dem es liegt. Was Angaben braucht, öffnet das Formular.
    private func book(_ hit: MaterialHit, _ order: Order) {
        let places = model.workspace?.snapshot.locations ?? [], free = hit.product.balances.filter { $0.state == "available" && $0.ownerId == nil && (Quantity.decimal($0.quantity) ?? 0) >= 1 }
        let own = free.first { b in places.contains { $0.id == b.locationId && $0.own } }, other = free.first { b in places.contains { $0.id == b.locationId } }
        let isClear = hit.product.tracking == .none || hit.product.tracking == .serial && hit.serial != nil
        guard isClear, let place = hit.locationId ?? own?.locationId ?? other?.locationId else { sheet = .details; return }
        isBooking = true
        Task {
            let (id, product, serials) = (order.id, hit.product, hit.serial.map { [$0] } ?? [])
            if await model.perform({ w, now in try w.withdraw(order: id, kind: .service, product: product.id, name: product.name, unit: product.unit, tracking: product.tracking, quantity: "1", location: place, serials: serials, at: now) }) != nil {
                (done, found) = (L("scanner.booked", product.name), nil)
                UIAccessibility.post(notification: .announcement, argument: L("scanner.booked", product.name))
            }
            isBooking = false
        }
    }
}

/// Vier weiße Ecken um den Code
private struct ScanBrackets: View {
    var body: some View { Corners().stroke(.white, style: StrokeStyle(lineWidth: 5, lineCap: .round, lineJoin: .round)).accessibilityHidden(true).allowsHitTesting(false) }
    private struct Corners: Shape {
        func path(in rect: CGRect) -> Path {
            let box = rect.insetBy(dx: 2.5, dy: 2.5), r: CGFloat = 20, arm: CGFloat = 16
            var path = Path()
            for (x, y, dx, dy) in [(box.minX, box.minY, 1, 1), (box.maxX, box.minY, -1, 1), (box.maxX, box.maxY, -1, -1), (box.minX, box.maxY, 1, -1)] as [(CGFloat, CGFloat, CGFloat, CGFloat)] {
                path.move(to: CGPoint(x: x, y: y + dy * (r + arm)))
                path.addLine(to: CGPoint(x: x, y: y + dy * r))
                path.addQuadCurve(to: CGPoint(x: x + dx * r, y: y), control: CGPoint(x: x, y: y))
                path.addLine(to: CGPoint(x: x + dx * (r + arm), y: y))
            }
            return path
        }
    }
}

/// Leuchte der rückseitigen Kamera
@MainActor private enum Torch {
    private static var device: AVCaptureDevice? { AVCaptureDevice.default(for: .video) }
    static var exists: Bool { device?.hasTorch == true }
    /// Ob sie danach leuchtet
    static func set(_ on: Bool) -> Bool {
        guard let device, device.hasTorch, (try? device.lockForConfiguration()) != nil else { return false }
        defer { device.unlockForConfiguration() }
        device.torchMode = on && device.isTorchModeSupported(.on) ? .on : .off
        return device.torchMode == .on
    }
}
