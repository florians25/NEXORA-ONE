import NexoraCore
import SwiftUI

/// Leistungsnachweis: Vorschau, Festschreiben und Bestätigung vor Ort. Das Dokument erzeugt allein der Server.
struct ReportView: View {
    @Environment(AppModel.self) private var model
    @State private var pdf: Data?
    @State private var failure: String?
    @State private var isWorking = false
    @State private var confirming: Report?
    @State private var mailing: Report?
    @State private var mails: ReportMails?
    let orderID: ObjectID

    var body: some View {
        let order = model.workspace?.order(orderID), report = order?.reports.first
        Group {
            if let pdf { PDFPage(data: pdf).underBars().accessibilityLabel(L(report == nil ? "report.preview" : "report.title")) }
            else if let failure { ContentUnavailableView(L("report.unavailable"), systemImage: "doc.text", description: Text(failure)) }
            else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .bottomBar { if let order { bar(order, report) } }
        .navigationTitle(report?.number ?? L("report.preview"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: report?.id) { await load(order, report) }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                if let pdf, let report { ShareLink(item: PDFFile(name: report.number, data: pdf), preview: SharePreview(report.number)) }
            }
        }
        .sheet(item: $confirming) { ConfirmView(orderID: orderID, report: $0) }
        .sheet(item: $mailing) { ReportMailView(report: $0, suggested: mails?.recipient ?? "") { await loadMails() } }
    }

    @ViewBuilder private func bar(_ order: Order, _ report: Report?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let report, let name = report.confirmedBy {
                StatusLabel(L("report.confirmedBy", name), symbol: "checkmark.seal", color: Theme.good)
            } else if let report, pdf != nil {
                Button { confirming = report } label: { Text(L("report.confirm")).frame(maxWidth: .infinity) }.prominent().controlSize(.large)
            }
            if let report, pdf != nil, model.workspace?.snapshot.may("order.write") == true {
                Button { mailing = report } label: { Label(L("report.mail"), systemImage: "envelope").frame(maxWidth: .infinity) }.buttonStyle(.bordered).controlSize(.large)
                if let last = mails?.value.first(where: { $0.reportId == report.id }) {
                    StatusLabel(L("report.mail.\(last.state.rawValue)", last.recipient, Format.dateTime(last.createdAt)), symbol: last.state.symbol, color: last.state.color)
                }
            }
            if order.status == .completed {
                Button { Task { await create() } } label: { Text(L(report == nil ? "report.create" : "report.createAgain")).frame(maxWidth: .infinity) }.buttonStyle(.bordered).controlSize(.large).disabled(isWorking)
                if report == nil { Text(L("report.createHint")).font(.caption).foregroundStyle(.secondary) }
            } else if report == nil { Text(L("report.needsCompletion")).font(.subheadline).foregroundStyle(.secondary) }
        }
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassPanel()
    }

    private func load(_ order: Order?, _ report: Report?) async {
        (pdf, failure) = (nil, nil)
        guard let order, UUID(uuidString: order.id) != nil else { failure = L("error.needsSync"); return }
        do {
            if let report { pdf = try await model.api.report(report.id); await loadMails() } else { pdf = try await model.api.reportPreview(order: order.id) }
        } catch is CancellationError {
            return
        } catch { failure = Notice(error).text }
    }
    /// Nur eine Auskunft: Ein Fehler dabei stört die Ansicht des Nachweises nicht.
    private func loadMails() async {
        // Ein unterwegs angelegter Auftrag hat hier noch seine vorläufige Kennung
        guard let id = model.workspace?.order(orderID)?.id, let found = try? await model.api.reportMails(order: id) else { return }
        mails = found
    }
    private func create() async {
        isWorking = true
        let id = orderID
        _ = await model.performAndWait { w, now in try w.createReport(order: id, at: now) }
        isWorking = false
    }
}

private extension ReportMails.State {
    var symbol: String {
        switch self {
        case .queued: "clock"
        case .sent, .recorded: "checkmark.circle"
        case .failed, .suppressed, .returned: "exclamationmark.triangle"
        }
    }
    var color: Color {
        switch self {
        case .queued, .recorded: .secondary
        case .sent: Theme.good
        case .failed, .suppressed, .returned: Theme.bad
        }
    }
}

/// Leistungsnachweis als PDF an den Kunden senden
private struct ReportMailView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var recipient: String
    @State private var message = ""
    @State private var asksAnyway = false
    /// Bleibt über Wiederholungen gleich, damit die Nachricht nach einem Abbruch nicht zweimal hinausgeht
    @State private var operation = UUID()
    let report: Report
    let sent: @MainActor () async -> Void

    init(report: Report, suggested: String, sent: @escaping @MainActor () async -> Void) {
        (self.report, self.sent) = (report, sent)
        _recipient = State(initialValue: suggested)
    }
    var body: some View {
        Form {
            Section { Field(L("report.mailTo"), text: $recipient).keyboardType(.emailAddress).textContentType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled() } footer: { Text(L("report.mailText", report.number)) }
            Section { Field(L("report.mailMessage"), text: $message, axis: .vertical).lineLimit(3...8) }
        }
        .sheetActions(L("partner.email"), confirm: L("action.send"), isValid: recipient.contains("@")) { await send() }
        .confirmationDialog(L("report.mailReturned"), isPresented: $asksAnyway, titleVisibility: .visible) {
            Button(L("report.mailAnyway")) { Task { await send(anyway: true) } }
        }
    }
    private func send(anyway: Bool = false) async {
        var isSent = false
        _ = await model.attempt {
            do {
                _ = try await model.api.mailReport(report.id, to: recipient, message: message, operation: operation, evenIfUndeliverable: anyway)
                isSent = true
            } catch let error as ServerError where error.isUndeliverableAddress { asksAnyway = true }
        }
        if isSent { await sent(); dismiss() }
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
            Section { Field(L("report.name"), text: $name).textContentType(.name) } footer: { Text(L("report.confirmText", report.number)) }
            SignatureSection(signature: $signature, hint: L("report.signatureOptional"))
            Section { Field(L("report.note"), text: $note, axis: .vertical).lineLimit(1...4) }
        }
        .sheetActions(L("report.signature"), confirm: L("report.confirm"), isValid: !name.trimmingCharacters(in: .whitespaces).isEmpty) {
            let (order, report, name, note) = (orderID, report, name, note)
            let signature = signature.png
            if await model.perform({ w, now in try w.confirm(order: order, report: report, name: name, signature: signature, note: note, at: now) }) != nil { dismiss() }
        }
    }
}
