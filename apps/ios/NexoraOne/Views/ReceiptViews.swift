import NexoraCore
import PDFKit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers
import VisionKit

/// Beleg scannen und einreichen, auch ohne Verbindung. Was darauf steht, liest der Server; gebucht wird im Büro.
struct ReceiptCaptureView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var pages: [UIImage] = []
    @State private var pdf: Data?
    @State private var photo: PhotosPickerItem?
    @State private var paidWith: ReceiptUpload.Payment?
    @State private var note = ""
    @State private var order: ObjectID?
    @State private var isScanning = false
    @State private var isImporting = false

    init(order: ObjectID? = nil) { _order = State(initialValue: order) }

    var body: some View {
        Form {
            Section {
                preview
                if VNDocumentCameraViewController.isSupported { Button(L(pages.isEmpty ? "receipt.scan" : "receipt.scanMore"), systemImage: "doc.viewfinder") { isScanning = true } }
                PhotosPicker(selection: $photo, matching: .images) { Label(L("photo.library"), systemImage: "photo.on.rectangle") }
                Button(L("receipt.pdf"), systemImage: "doc") { isImporting = true }
                if !pages.isEmpty || pdf != nil { Button(L("receipt.clear"), systemImage: "trash", role: .destructive) { pages = []; pdf = nil } }
            } footer: { Text(L("receipt.hint")) }
            Section(L("receipt.paidWith")) {
                Picker(L("receipt.paidWith"), selection: $paidWith) { ForEach(ReceiptUpload.Payment.allCases, id: \.self) { Text(L("receipt.paid.\($0.rawValue)")).tag(Optional($0)) } }
                    .pickerStyle(.inline).labelsHidden()
            }
            Section {
                Field(L("receipt.note"), text: $note, axis: .vertical).lineLimit(1...4)
                Picker(L("receipt.order"), selection: $order) {
                    Text(L("receipt.noOrder")).tag(ObjectID?.none)
                    ForEach(orders) { Text([$0.number, $0.title].filter { !$0.isEmpty }.joined(separator: " · ")).tag(Optional($0.id)) }
                }
            }
        }
        .onChange(of: photo) { _, item in
            guard let item else { return }
            Task {
                if let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) { add([image]) } else { model.notice = .key("photo.unreadable") }
                photo = nil
            }
        }
        .fullScreenCover(isPresented: $isScanning) { DocumentCamera { add($0) }.ignoresSafeArea() }
        .fileImporter(isPresented: $isImporting, allowedContentTypes: [.pdf]) { result in
            if case .success(let url) = result { read(url) }
        }
        .sheetActions(L("capture.receipt"), confirm: L("receipt.submit"), isValid: (pdf != nil || !pages.isEmpty) && paidWith != nil) {
            guard let content = pdf ?? ReceiptFile.data(pages), let paidWith else { model.notice = .key("photo.unreadable"); return }
            if await model.submitReceipt(content, paidWith: paidWith, note: note, order: order) { dismiss() }
        }
    }

    @ViewBuilder private var preview: some View {
        if let pdf { PDFPage(data: pdf).frame(height: 280).accessibilityLabel(L("receipt.preview")) }
        else if !pages.isEmpty {
            ScrollView(.horizontal) {
                HStack(spacing: 12) {
                    ForEach(Array(pages.enumerated()), id: \.offset) { index, page in
                        Image(uiImage: page).resizable().scaledToFit().frame(height: 280).accessibilityLabel(L("receipt.page", index + 1))
                    }
                }
            }
        }
    }
    /// Offene Aufträge; der vorgegebene bleibt wählbar, auch wenn er schon abgeschlossen ist
    private var orders: [Order] { (model.workspace?.snapshot.orders ?? []).filter { !$0.status.isSettled || $0.id == order } }
    private func add(_ images: [UIImage]) { if !images.isEmpty { pdf = nil; pages += images } }
    private func read(_ url: URL) {
        let isScoped = url.startAccessingSecurityScopedResource()
        defer { if isScoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url), PDFDocument(data: data) != nil else { model.notice = .key("photo.unreadable"); return }
        (pages, pdf) = ([], data)
    }
}

/// Dokumentkamera des Systems: findet die Ränder, entzerrt und nimmt mehrere Seiten auf
private struct DocumentCamera: UIViewControllerRepresentable {
    @Environment(\.dismiss) private var dismiss
    let onScan: @MainActor ([UIImage]) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onScan: onScan, dismiss: { dismiss() }) }
    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let camera = VNDocumentCameraViewController()
        camera.delegate = context.coordinator
        return camera
    }
    func updateUIViewController(_ controller: VNDocumentCameraViewController, context: Context) {}

    @MainActor final class Coordinator: NSObject, @preconcurrency VNDocumentCameraViewControllerDelegate {
        private let onScan: @MainActor ([UIImage]) -> Void
        private let dismiss: @MainActor () -> Void
        init(onScan: @escaping @MainActor ([UIImage]) -> Void, dismiss: @escaping @MainActor () -> Void) {
            self.onScan = onScan
            self.dismiss = dismiss
        }
        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
            onScan((0..<scan.pageCount).map { scan.imageOfPage(at: $0) })
            dismiss()
        }
        func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) { dismiss() }
        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: any Error) { dismiss() }
    }
}

/// Eine Seite geht als Bild, mehrere als ein PDF. Neu gezeichnet, also ohne Standort und Aufnahmedaten.
enum ReceiptFile {
    static func data(_ pages: [UIImage]) -> Data? {
        // Kleine Schrift auf langen Bons braucht mehr Auflösung als ein Foto vom Einsatz
        let images = pages.compactMap { PhotoFile.jpeg($0, edge: 2800) }
        guard !images.isEmpty, images.count == pages.count else { return nil }
        if images.count == 1 { return images[0] }
        return UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 595, height: 842)).pdfData { context in
            for image in images.compactMap(UIImage.init(data:)) {
                let page = CGRect(x: 0, y: 0, width: 595, height: 595 * image.size.height / max(image.size.width, 1))
                context.beginPage(withBounds: page, pageInfo: [:])
                image.draw(in: page)
            }
        }
    }
}

/// Eigene Belege und was daraus wurde
struct ReceiptsView: View {
    @Environment(AppModel.self) private var model
    @State private var isCapturing = false

    var body: some View {
        let receipts = model.workspace?.snapshot.receipts ?? []
        List {
            if receipts.isEmpty { ContentUnavailableView(L("receipt.none"), systemImage: "doc.text.viewfinder", description: Text(L("receipt.noneText"))) }
            ForEach(receipts) { ReceiptRow(receipt: $0) }
        }
        .navigationTitle(L("receipt.mine"))
        .refreshable { await model.sync() }
        .toolbar { ToolbarItem(placement: .primaryAction) { Button(L("capture.receipt"), systemImage: "plus") { isCapturing = true } } }
        .sheet(isPresented: $isCapturing) { ReceiptCaptureView() }
        // Der Server liest nach der Übertragung noch einen Moment
        .task(id: receipts.filter(\.isBeingRead).map(\.id)) {
            for _ in 0..<5 where model.workspace?.snapshot.receipts?.contains(where: \.isBeingRead) == true {
                guard (try? await Task.sleep(for: .seconds(3))) != nil else { return }
                await model.sync()
            }
        }
    }
}

private struct ReceiptRow: View {
    @Environment(AppModel.self) private var model
    let receipt: Receipt

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.headline)
                Spacer()
                if let amount = receipt.amount { Text(Format.euro(amount)).monospacedDigit() }
            }
            Text([receipt.number, receipt.receiptDate.map(Format.day(iso:)), L("receipt.paid.\(receipt.paidWith)"), order].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary)
            if !receipt.seller.isEmpty, !receipt.note.isEmpty { Text(receipt.note).font(.subheadline) }
            if Reference.isPending(receipt.id) { PendingLabel() }
            else {
                switch receipt.state {
                case "booked": StatusLabel(L("receipt.state.booked"), symbol: "checkmark.circle", color: Theme.good)
                case "discarded":
                    StatusLabel(L("receipt.state.discarded"), symbol: "xmark.circle", color: Theme.bad)
                    Text(receipt.discardReason).font(.caption)
                default: StatusLabel(L(receipt.isBeingRead ? "receipt.state.reading" : "receipt.state.open"), symbol: "clock", color: Theme.wait)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
    private var title: String { receipt.seller.isEmpty ? receipt.note.isEmpty ? L("capture.receipt") : receipt.note : receipt.seller }
    private var order: String? { model.workspace?.order(receipt.orderId)?.number }
}

private extension Receipt { var isBeingRead: Bool { readState == "pending" && state == "open" && !Reference.isPending(id) } }
