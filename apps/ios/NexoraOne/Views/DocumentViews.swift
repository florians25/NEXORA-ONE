import NexoraCore
import PDFKit
import SwiftUI
import UIKit

/// PDF vom Server zum Lesen, Teilen und Drucken
struct DocumentView: View {
    @State private var shown: Data?
    let title: String
    let load: @MainActor () async throws -> Data

    var body: some View {
        RemoteView(load: load) { pdf, _ in PDFPage(data: pdf).accessibilityLabel(title).onChange(of: pdf, initial: true) { _, new in shown = new } }
            .screen(title) { if let shown { ShareButton(name: title, data: shown) } }
    }
}

/// Weitergeben, drucken oder sichern über das Teilen-Blatt des Geräts
struct ShareButton: View {
    let name: String
    let data: Data
    var body: some View { ShareLink(item: PDFFile(name: name, data: data), preview: SharePreview(name)) { Label(L("action.share"), icon: "square.and.arrow.up") } }
}

/// Lädt beim Erscheinen und auf Zug nach unten. Bei einem Fehler bleibt der letzte Stand sichtbar.
struct RemoteView<Value: Sendable, Content: View>: View {
    @Environment(AppModel.self) private var model
    @State private var value: Value?
    @State private var failure: String?
    /// Kopfzeile, solange der Inhalt mit seiner eigenen noch fehlt: ohne sie gäbe es keinen Weg zurück
    var title = ""
    let load: @MainActor () async throws -> Value
    @ViewBuilder let content: (Value, _ reload: @escaping @MainActor () async -> Void) -> Content

    var body: some View {
        ZStack {
            if let value { content(value, reload) }
            else if let failure {
                EmptyNote(L("state.notLoaded"), icon: "wifi.exclamationmark", text: failure) { Button(L("action.retry")) { Task { await reload() } }.act() }.titled(title)
            } else { ProgressView().accessibilityLabel(L("state.loading")).frame(maxWidth: .infinity, maxHeight: .infinity).titled(title) }
        }
        .task { await reload() }
        .refreshable { await reload() }
    }
    private func reload() async {
        do {
            value = try await load()
            failure = nil
        } catch is CancellationError {
            return
        } catch {
            failure = Notice(error).text
            if value != nil { model.notice = Notice(error) }
        }
    }
}

/// Zeigt den Stand auf dem Gerät mit allem Vorgemerkten. Was dort fehlt, etwa ein abgeschlossener Vorgang, kommt vom Server.
struct LocalView<Value: Sendable & Equatable, Content: View>: View {
    @Environment(AppModel.self) private var model
    @State private var remote: Value?
    @State private var failure: String?
    /// Kopfzeile, solange der Inhalt mit seiner eigenen noch fehlt: ohne sie gäbe es keinen Weg zurück
    var title = ""
    let local: Value?
    /// Vollständigere Angaben vom Server vorziehen, sobald sie da sind
    var prefersServer = false
    let load: @MainActor () async throws -> Value
    @ViewBuilder let content: (Value) -> Content

    var body: some View {
        let shown = prefersServer ? remote ?? local : local ?? remote
        ZStack {
            if let shown { content(shown) }
            else if let failure {
                EmptyNote(L("state.notLoaded"), icon: "wifi.exclamationmark", text: failure) { Button(L("action.retry")) { Task { await fetch() } }.act() }.titled(title)
            } else { ProgressView().accessibilityLabel(L("state.loading")).frame(maxWidth: .infinity, maxHeight: .infinity).titled(title) }
        }
        // Verlässt der Vorgang den Arbeitsstand, bleibt der letzte Stand bis zur Antwort sichtbar
        .onChange(of: local, initial: true) { _, new in if !prefersServer, let new { remote = new } }
        .task(id: Trigger(isMissing: local == nil, loaded: model.state.stored?.fetchedAt)) { if local == nil || prefersServer { await fetch() } }
        .refreshable {
            await model.sync()
            if local == nil || prefersServer { await fetch() }
        }
    }
    private struct Trigger: Equatable { var isMissing: Bool; var loaded: Date? }
    private func fetch() async {
        do {
            remote = try await load()
            failure = nil
        } catch is CancellationError { return } catch { failure = Notice(error).text }
    }
}

private extension View {
    @ViewBuilder func titled(_ title: String) -> some View { if title.isEmpty { self } else { screen(title) } }
}

struct PDFPage: UIViewRepresentable {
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

struct PDFFile: Transferable {
    let name: String
    let data: Data
    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation<PDFFile>(exportedContentType: .pdf) { file in file.data }.suggestedFileName { file in "\(file.name).pdf" }
    }
}

struct Signature: Equatable {
    var strokes: [[CGPoint]] = []
    var size = CGSize.zero
    var isSet: Bool { !strokes.isEmpty }
    var png: Data? { strokes.isEmpty ? nil : SignatureImage.png(strokes, size: size) }
}

struct SignatureSection: View {
    @Binding var signature: Signature
    let hint: String
    var body: some View {
        Card {
            SignaturePad(strokes: $signature.strokes, size: $signature.size).frame(height: 172)
            if !signature.strokes.isEmpty { Button(L("report.clear")) { signature.strokes = [] }.act(.bad) }
        } header: { Text(L("report.signature")) } footer: { Text(hint) }
    }
}

struct SignaturePad: View {
    @Binding var strokes: [[CGPoint]]
    @Binding var size: CGSize
    @State private var isDrawing = false
    @State private var isTyping = false

    var body: some View {
        GeometryReader { geometry in
            Canvas { context, _ in context.stroke(SignatureImage.path(strokes), with: .color(Color(uiColor: SignatureImage.ink)), style: StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round)) }
                .background(Color.white)
                .overlay(alignment: .bottom) { Rectangle().fill(Color(red: 130 / 255, green: 147 / 255, blue: 166 / 255)).frame(height: 1).padding(.horizontal, 24).padding(.bottom, 44).allowsHitTesting(false) }
                .contentShape(Rectangle())
                .highPriorityGesture(drawing)
                .onAppear { size = geometry.size }
                .onChange(of: geometry.size) { _, new in
                    size = new
                    strokes = []
                }
        }
        // Bei offener Tastatur schließt die Berührung sie und lässt die Seite blättern, statt versehentlich zu zeichnen
        .allowsHitTesting(!isTyping)
        .overlay { if isTyping { Color.clear.contentShape(Rectangle()).onTapGesture { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) } } }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in isTyping = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in isTyping = false }
        .accessibilityElement()
        .accessibilityIdentifier("signature")
        .accessibilityLabel(L("report.signature"))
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
    /// Tinte, auf dem Bildschirm wie im Nachweis
    static let ink = UIColor(red: 11 / 255, green: 45 / 255, blue: 94 / 255, alpha: 1)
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
            ink.setStroke()
            let line = UIBezierPath(cgPath: path(strokes).cgPath)
            line.lineWidth = 3
            line.lineCapStyle = .round
            line.lineJoinStyle = .round
            line.stroke()
        }
    }
}
