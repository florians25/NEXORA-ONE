import NexoraCore
import SwiftUI

/// Leistungsnachweis: Vorschau, Festschreiben und Bestätigung vor Ort. Das Dokument erzeugt allein der Server.
struct ReportView: View {
    @Environment(AppModel.self) private var model
    @State private var pdf: Data?
    @State private var failure: String?
    @State private var isWorking = false
    @State private var confirming: Report?
    let orderID: ObjectID

    var body: some View {
        let order = model.workspace?.order(orderID), report = order?.reports.first
        VStack(spacing: 0) {
            Group {
                if let pdf { PDFPage(data: pdf).accessibilityLabel(L(report == nil ? "report.preview" : "report.title")) }
                else if let failure { ContentUnavailableView(L("report.unavailable"), systemImage: "doc.text", description: Text(failure)) }
                else { ProgressView().accessibilityLabel(L("state.loading")) }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            if let order { bar(order, report) }
        }
        .navigationTitle(report?.number ?? L("report.preview"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: report?.id) { await load(order, report) }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                if let pdf, let report { ShareLink(item: PDFFile(name: report.number, data: pdf), preview: SharePreview(report.number)) }
            }
        }
        .sheet(item: $confirming) { ConfirmView(orderID: orderID, report: $0) }
    }

    @ViewBuilder private func bar(_ order: Order, _ report: Report?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let report, let name = report.confirmedBy {
                StatusLabel(L("report.confirmedBy", name), symbol: "checkmark.seal", color: Theme.good)
            } else if let report, pdf != nil {
                Button { confirming = report } label: { Text(L("report.confirm")).frame(maxWidth: .infinity) }.buttonStyle(.borderedProminent).controlSize(.large)
            }
            if order.status == .completed {
                Button { Task { await create() } } label: { Text(L(report == nil ? "report.create" : "report.createAgain")).frame(maxWidth: .infinity) }.buttonStyle(.bordered).controlSize(.large).disabled(isWorking)
                if report == nil { Text(L("report.createHint")).font(.caption).foregroundStyle(.secondary) }
            } else if report == nil { Text(L("report.needsCompletion")).font(.subheadline).foregroundStyle(.secondary) }
        }
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.regularMaterial)
    }

    private func load(_ order: Order?, _ report: Report?) async {
        (pdf, failure) = (nil, nil)
        guard let order, UUID(uuidString: order.id) != nil else { failure = L("error.needsSync"); return }
        do {
            if let report { pdf = try await model.api.report(report.id) } else { pdf = try await model.api.reportPreview(order: order.id) }
        } catch is CancellationError {
            return
        } catch { failure = Notice(error).text }
    }
    private func create() async {
        isWorking = true
        let id = orderID
        _ = await model.performAndWait { w, now in try w.createReport(order: id, at: now) }
        isWorking = false
    }
}

private struct ConfirmView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var note = ""
    @State private var signature = Signature()
    let orderID: ObjectID
    let report: Report

    var body: some View {
        Form {
            Section { TextField(L("report.name"), text: $name).textContentType(.name) } footer: { Text(L("report.confirmText", report.number)) }
            SignatureSection(signature: $signature, hint: L("report.signatureOptional"))
            Section { TextField(L("report.note"), text: $note, axis: .vertical).lineLimit(1...4) }
        }
        .sheetActions(L("report.signature"), confirm: L("report.confirm"), isValid: !name.trimmingCharacters(in: .whitespaces).isEmpty) {
            let (order, report, name, note) = (orderID, report, name, note)
            let signature = signature.png
            if await model.perform({ w, now in try w.confirm(order: order, report: report, name: name, signature: signature, note: note, at: now) }) != nil { dismiss() }
        }
    }
}
