import NexoraCore
import SwiftUI

/// Abschluss vor Ort: Zusammenfassung, Text, Unterschrift. Mit Unterschrift entsteht gleich der bestätigte Leistungsnachweis.
struct FinishView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// Zeitpunkt des Öffnens; Lesen und Unterschreiben verlängern die Arbeitszeit nicht
    @State private var openedAt = Date()
    @State private var summary: String
    @State private var name: String
    @State private var signature = Signature()
    @State private var isWorking = false
    @State private var showsPreview = false
    @FocusState private var isWriting: Bool
    private let first: Order

    init(order: Order) {
        first = order
        _summary = State(initialValue: order.workSummary)
        _name = State(initialValue: order.contact?.name ?? "")
    }

    var body: some View {
        let order = model.workspace?.order(first.id) ?? first, isDone = order.status.isSettled
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text(L("finish.title")).bigTitle(32).accessibilityAddTraits(.isHeader).padding(.horizontal, 4)
                Text([order.number.isEmpty ? L("order.new") : L("order.numbered", order.number), model.workspace?.partner(order.partnerId)?.name].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", "))
                    .foregroundStyle(Theme.muted).padding(.horizontal, 4).padding(.top, 4).padding(.bottom, 16)
                VStack(spacing: 14) {
                    if order.openRequiredItems > 0 { Card { Label(L("error.checklistOpen", order.openRequiredItems), icon: "exclamationmark.triangle").foregroundStyle(Theme.wait) } }
                    Card { ForEach(Array(facts(order).enumerated()), id: \.offset) { _, fact in LabeledContent(fact.name, value: fact.value) } }
                    Card {
                        if isDone { Text(order.workSummary) }
                        else { TextField(L("finish.summaryHint"), text: $summary, axis: .vertical).textFieldStyle(.plain).lineLimit(3...12).focused($isWriting).accessibilityLabel(L("order.workSummary")) }
                    } header: { Text(L("order.workSummary")) } footer: { Text(L("order.workSummaryHint")) }
                    VStack(alignment: .leading, spacing: 8) {
                        SectionTitle { Text(L("report.signature")) }
                        SignaturePad(strokes: $signature.strokes, size: $signature.size).frame(height: 172)
                            .overlay(alignment: .bottomLeading) { caption }
                            .clipShape(.rect(cornerRadius: Theme.corner, style: .continuous))
                            // Papier bleibt auch in dunkler Darstellung weiß
                            .environment(\.colorScheme, .light)
                        Text(L("finish.withoutSignature")).font(.nx(.footnote)).foregroundStyle(Theme.muted).padding(.horizontal, 4)
                    }
                }
            }
            .frame(maxWidth: 620)
            .padding(.horizontal, Theme.gap).padding(.top, 16).padding(.bottom, 16)
            .frame(maxWidth: .infinity)
            .kitStyles()
        }
        .scrollDismissesKeyboard(.immediately)
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 0) {
                HStack(spacing: 10) {
                    BackButton { model.notice = nil; dismiss() }.disabled(isWorking)
                    Spacer(minLength: 0)
                    if UUID(uuidString: order.id) != nil { Button(L("finish.preview")) { showsPreview = true }.buttonStyle(GlassButtonStyle(ink: Theme.accent)) }
                }
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .padding(.horizontal, Theme.gap).padding(.top, 2).padding(.bottom, 6)
                .accessibilityElement(children: .contain).accessibilityIdentifier("header.\(L("finish.title"))")
                if let notice = model.notice { NoticeStrip(notice: notice) }
            }
            .background { StatusBarShade() }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !isWriting {
                HStack(spacing: 8) {
                    Button(L("finish.redraw")) { signature.strokes = [] }.dockAct(.quiet, height: 50).disabled(!signature.isSet || isWorking)
                    Button(L("finish.action")) { Task { await finish() } }.dockAct(.solid(.primary), height: 50, isWide: true).disabled(!canFinish(order))
                }
                .padding(8).glass(Theme.panelCorner).dynamicTypeSize(...DynamicTypeSize.xxLarge)
                .accessibilityElement(children: .contain).accessibilityIdentifier("dock")
                .frame(maxWidth: 560).padding(.horizontal, Theme.gap).padding(.top, 8)
            }
        }
        .background(Theme.page)
        .interactiveDismissDisabled(isWorking)
        .sheet(isPresented: $showsPreview) { PreviewView(order: order.id) }
        .statusBar(isLight: false)
    }

    /// Wer bestätigt, mit Tag und Uhrzeit; der Name lässt sich hier ändern
    private var caption: some View {
        HStack(spacing: 0) {
            // Das Feld ist so breit wie der Name, damit das Datum direkt dahinter steht
            Text(name.isEmpty ? L("report.name") : name).padding(.trailing, name.isEmpty ? 24 : 2).frame(minHeight: 44).hidden()
                .overlay { TextField(L("report.name"), text: $name).textFieldStyle(.plain).textContentType(.name).focused($isWriting).frame(minHeight: 44).accessibilityLabel(L("report.name")) }
            if !name.isEmpty { Text(", \(Format.dateTime(openedAt))").layoutPriority(1) }
        }
        .lineLimit(1).font(.nx(.footnote)).foregroundStyle(Theme.muted).padding(.horizontal, 24).padding(.bottom, 2)
    }

    private var timer: RunningTimer? { model.workspace?.snapshot.timer.flatMap { $0.orderId == model.workspace?.order(first.id)?.id ? $0 : nil } }
    private func facts(_ order: Order) -> [(name: String, value: String)] {
        var work = order.times.reduce(0) { $0 + $1.workSeconds }, travel = order.times.reduce(0) { $0 + $1.travelSeconds }
        if let timer {
            let seconds = Int(timer.worked(at: openedAt))
            if timer.kind == .travel { travel += seconds } else { work += seconds }
        }
        var out = [(name: L("finish.worktime"), value: L("finish.hours", TimeText.clock(TimeInterval(work))))]
        if travel > 0 { out.append((L("finish.travelTime"), L("finish.hours", TimeText.clock(TimeInterval(travel))))) }
        // Kilometer so, wie sie am Auftrag erfasst sind
        for p in order.positions where p.billable { out.append((p.kind == .mileage ? L("finish.mileage") : p.description, "\(Quantity.display(p.quantity)) \(p.unit)")) }
        for m in order.material where m.returnable > 0 { out.append((m.productName, "\(Quantity.display("\(m.returnable)")) \(m.unit)")) }
        return out
    }
    private func canFinish(_ order: Order) -> Bool {
        if isWorking { return false }
        if order.status.isSettled { return signature.isSet && !name.trimmingCharacters(in: .whitespaces).isEmpty }
        return order.openRequiredItems == 0 && !summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (!signature.isSet || !name.trimmingCharacters(in: .whitespaces).isEmpty)
    }

    /// Zeit beenden, Auftrag abschließen und, wenn unterschrieben ist, den Nachweis festschreiben und bestätigen.
    /// Die Schritte danach brauchen den Server: Die Unterschrift gehört zu genau einer Fassung.
    private func finish() async {
        isWorking = true
        defer { isWorking = false }
        let id = first.id, (at, text, signer, image) = (openedAt, summary, name, signature.png)
        if let timer {
            // Lief die Zeit nach dem Öffnen weiter oder wieder an, zählt der spätere Zeitpunkt
            let end = max(at, timer.segmentStartedAt.addingTimeInterval(1))
            guard await model.perform({ w, _ in try w.timer(.stop, at: end) }) != nil else { return }
        }
        if model.workspace?.order(id)?.status.isSettled != true {
            guard await model.perform({ w, now in try w.setStatus(order: id, to: .completed, workSummary: text, at: now) }) != nil else { return }
        }
        guard let image else { dismiss(); return }
        await model.sync()
        guard let open = model.workspace, open.operations(for: open.resolve(id)).isEmpty else {
            if model.state.decisions.isEmpty { model.notice = .key("finish.offline") } else { model.notice = .key("finish.refused") }
            return
        }
        if model.workspace?.order(id)?.reports.first.map({ $0.confirmedBy == nil }) != true {
            guard await model.performAndWait({ w, now in try w.createReport(order: id, at: now) }) else { return }
        }
        guard let report = model.workspace?.order(id)?.reports.first, report.confirmedBy == nil else { model.notice = .key("finish.offline"); return }
        if await model.performAndWait({ w, now in try w.confirm(order: id, report: report, name: signer, signature: image, at: now) }) { dismiss() }
    }
}

/// Entwurf des Nachweises, wie ihn der Server jetzt schreiben würde
private struct PreviewView: View {
    @Environment(AppModel.self) private var model
    @State private var pdf: Data?
    @State private var failure: String?
    let order: ObjectID
    var body: some View {
        NavigationStack {
            Group {
                if let pdf { PDFPage(data: pdf).accessibilityLabel(L("report.preview")) }
                else if let failure { EmptyNote(L("report.unavailable"), icon: "doc.text", text: failure) }
                else { ProgressView().accessibilityLabel(L("state.loading")) }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .bottomBar { Text(L("finish.previewHint")).font(.nx(.footnote)).foregroundStyle(Theme.muted).padding(Theme.gap).frame(maxWidth: .infinity, alignment: .leading).background(Theme.page) }
            .screen(L("report.preview"), leading: .none) { DoneButton() }
        }
        .environment(\.tabSpace, 0)
        .task {
            do { pdf = try await model.api.reportPreview(order: order) } catch is CancellationError { return } catch { failure = Notice(error).text }
        }
    }
}
