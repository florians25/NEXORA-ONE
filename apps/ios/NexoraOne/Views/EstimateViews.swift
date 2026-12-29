import NexoraCore
import SwiftUI

/// Kostenvoranschläge einer Reparatur: ansehen, vor Ort unterschreiben lassen oder einen Link weitergeben
struct EstimatesView: View {
    @Environment(AppModel.self) private var model
    @State private var signing: Estimate?
    @State private var isWriting = false
    let repairID: ObjectID

    var body: some View {
        RemoteView { try await model.api.estimates(of: repairID) } content: { data, reload in
            List {
                if data.estimates.isEmpty { ContentUnavailableView(L("estimate.none"), systemImage: "doc.text") }
                if data.canIssue, model.workspace?.snapshot.may("repair.write") == true {
                    Section { Button(L("estimate.write"), systemImage: "square.and.pencil") { isWriting = true } } footer: { if data.estimates.contains(where: \.isOpen) { Text(L("estimate.replaces")) } }
                }
                ForEach(data.estimates) { e in EstimateSection(estimate: e, data: data, reload: reload) { signing = e } }
            }
            .sheet(isPresented: $isWriting) {
                WriteEstimateView(repairID: repairID, version: data.version) {
                    await reload()
                    await model.sync()
                }
            }
            .sheet(item: $signing) { e in
                SignEstimateView(estimate: e, name: data.signer.name) {
                    await reload()
                    await model.sync()
                }
            }
        }
        .navigationTitle(L("estimate.title"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct EstimateSection: View {
    @Environment(AppModel.self) private var model
    @State private var link: SignatureLink?
    @State private var isWorking = false
    let estimate: Estimate
    let data: Estimates
    let reload: @MainActor () async -> Void
    let sign: () -> Void

    var body: some View {
        let e = estimate
        Section(L("estimate.revision", e.revision)) {
            state(e)
            ForEach(Array(e.items.enumerated()), id: \.offset) { _, item in LabeledContent(item.title, value: Format.euro(item.net)) }
            LabeledContent(L("estimate.gross"), value: Format.euro(e.gross)).bold()
            NavigationLink { DocumentView(title: L("estimate.title")) { try await model.api.estimatePaper(e.id) } } label: { Label(L("estimate.pdf"), systemImage: "doc.text") }
            if e.signature.signed != nil {
                NavigationLink { DocumentView(title: L("estimate.signedPdf")) { try await model.api.estimatePaper(e.id, signed: true) } } label: { Label(L("estimate.signedPdf"), systemImage: "signature") }
            }
            if e.isOpen, model.workspace?.snapshot.may("repair.write") == true {
                Button(action: sign) { Text(L("estimate.sign")).frame(maxWidth: .infinity) }.prominent().controlSize(.large)
                if data.remoteSignature { remote(e) }
            }
        }
    }
    @ViewBuilder private func state(_ e: Estimate) -> some View {
        if let signed = e.signature.signed { StatusLabel(L("estimate.signedBy", signed.name, Format.dateTime(signed.at)), symbol: "checkmark.seal", color: Theme.good) }
        else if e.isOpen, let request = e.signature.request, request.status == "open" {
            StatusLabel(request.openedAt.map { L("estimate.linkOpened", request.name, Format.dateTime($0)) } ?? L("estimate.linkSent", request.name), symbol: "link", color: Theme.wait)
        } else { StatusLabel(L("estimate.status.\(e.status)"), symbol: e.status == "accepted" ? "checkmark.seal" : e.isOpen ? "hourglass" : "xmark.circle", color: e.status == "accepted" ? Theme.good : e.isOpen ? Theme.wait : .secondary) }
    }
    /// Der Link wird erst auf Wunsch erstellt, denn damit verfällt ein früherer.
    @ViewBuilder private func remote(_ e: Estimate) -> some View {
        if let link { ShareLink(item: link.url) { Label(L("estimate.share"), systemImage: "square.and.arrow.up") } }
        else {
            Button(L("estimate.link"), systemImage: "link") {
                isWorking = true
                Task {
                    do {
                        link = try await model.api.signatureLink(for: e, name: data.signer.name)
                        await reload()
                    } catch { model.notice = Notice(error) }
                    isWorking = false
                }
            }.disabled(isWorking)
        }
    }
}

private struct SignEstimateView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var signature = Signature()
    private let estimate: Estimate
    private let done: @MainActor () async -> Void

    init(estimate: Estimate, name: String, done: @escaping @MainActor () async -> Void) {
        (self.estimate, self.done) = (estimate, done)
        _name = State(initialValue: name)
    }
    var body: some View {
        Form {
            Section { LabeledContent(L("estimate.gross"), value: Format.euro(estimate.gross)).bold() } footer: { Text(L("estimate.meaning")) }
            Section { Field(L("handover.name"), text: $name).textContentType(.name) }
            SignatureSection(signature: $signature, hint: L("estimate.onlineHint"))
        }
        .sheetActions(L("report.signature"), confirm: L("estimate.accept"), isValid: signature.isSet && !name.trimmingCharacters(in: .whitespaces).isEmpty) {
            guard let png = signature.png else { return }
            do {
                try await model.api.sign(estimate, name: name, signature: png)
                dismiss()
                await done()
            } catch { model.notice = Notice(error) }
        }
    }
}
