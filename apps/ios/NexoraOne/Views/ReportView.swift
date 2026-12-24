import NexoraCore
import PDFKit
import SwiftUI
import UIKit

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

private struct PDFPage: UIViewRepresentable {
    let data: Data
    final class Coordinator { var shown: Data? }
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        return view
    }
    func updateUIView(_ view: PDFView, context: Context) {
        guard context.coordinator.shown != data else { return }
        context.coordinator.shown = data
        view.document = PDFDocument(data: data)
    }
}

private struct PDFFile: Transferable {
    let name: String
    let data: Data
    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation<PDFFile>(exportedContentType: .pdf) { file in file.data }.suggestedFileName { file in "\(file.name).pdf" }
    }
}

private struct ConfirmView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var note = ""
    @State private var strokes: [[CGPoint]] = []
    @State private var size = CGSize.zero
    let orderID: ObjectID
    let report: Report

    var body: some View {
        Form {
            Section { TextField(L("report.name"), text: $name).textContentType(.name) } footer: { Text(L("report.confirmText", report.number)) }
            Section {
                SignaturePad(strokes: $strokes, size: $size).frame(height: 180)
                if !strokes.isEmpty { Button(L("report.clear")) { strokes = [] } }
            } header: { Text(L("report.signature")) } footer: { Text(L("report.signatureOptional")) }
            Section { TextField(L("report.note"), text: $note, axis: .vertical).lineLimit(1...4) }
        }
        .sheetActions(L("report.signature"), confirm: L("report.confirm"), isValid: !name.trimmingCharacters(in: .whitespaces).isEmpty) {
            let (order, report, name, note) = (orderID, report, name, note)
            let signature = strokes.isEmpty ? nil : SignatureImage.png(strokes, size: size)
            if await model.perform({ w, now in try w.confirm(order: order, report: report, name: name, signature: signature, note: note, at: now) }) != nil { dismiss() }
        }
    }
}

private struct SignaturePad: View {
    @Binding var strokes: [[CGPoint]]
    @Binding var size: CGSize
    @State private var isDrawing = false

    var body: some View {
        GeometryReader { geometry in
            Canvas { context, _ in context.stroke(SignatureImage.path(strokes), with: .color(.black), style: StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round)) }
                .background(Color.white)
                .overlay(alignment: .bottom) { Rectangle().fill(Color.gray.opacity(0.5)).frame(height: 1).padding(24).allowsHitTesting(false) }
                .contentShape(Rectangle())
                .highPriorityGesture(drawing)
                .onAppear { size = geometry.size }
                .onChange(of: geometry.size) { _, new in
                    size = new
                    strokes = []
                }
        }
        .accessibilityElement()
        .accessibilityIdentifier("signature")
        .accessibilityLabel(L("report.signature"))
        .accessibilityHint(L("report.signatureOptional"))
        .accessibilityAddTraits(.allowsDirectInteraction)
    }
    private var drawing: some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { value in
                if !isDrawing { strokes.append([]); isDrawing = true }
                if !strokes.isEmpty { strokes[strokes.count - 1].append(value.location) }
            }
            .onEnded { _ in isDrawing = false }
    }
}

enum SignatureImage {
    static func path(_ strokes: [[CGPoint]]) -> Path {
        var path = Path()
        for stroke in strokes {
            guard let first = stroke.first else { continue }
            path.move(to: first)
            if stroke.count == 1 { path.addLine(to: CGPoint(x: first.x + 0.5, y: first.y)) }
            for point in stroke.dropFirst() { path.addLine(to: point) }
        }
        return path
    }
    static func png(_ strokes: [[CGPoint]], size: CGSize) -> Data? {
        guard size.width >= 1, size.height >= 1 else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).pngData { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            UIColor.black.setStroke()
            let line = UIBezierPath(cgPath: path(strokes).cgPath)
            line.lineWidth = 2.5
            line.lineCapStyle = .round
            line.lineJoinStyle = .round
            line.stroke()
        }
    }
}
