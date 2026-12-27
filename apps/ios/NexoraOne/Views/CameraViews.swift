import NexoraCore
import PhotosUI
import SwiftUI
import UIKit
import VisionKit

/// Liest einen Code und schließt sich wieder.
struct ScannerView: View {
    @Environment(\.dismiss) private var dismiss
    let onCode: @MainActor (ScannedCode) -> Void

    var body: some View {
        NavigationStack {
            ScannerPanel { text in
                guard let code = ScannedCode(text) else { return }
                dismiss()
                onCode(code)
            }
            .navigationTitle(L("scan.action"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("action.cancel")) { dismiss() } } }
        }
    }
}

/// Kamera für QR- und Strichcodes. Ohne Kamera oder Freigabe bleibt die Eingabe von Hand.
struct ScannerPanel: View {
    @State private var manual = ""
    /// Fortlaufend: derselbe Code zählt erst nach einer Pause erneut
    var isContinuous = false
    let onText: @MainActor (String) -> Void

    var body: some View {
        VStack(spacing: 0) {
            if DataScannerViewController.isSupported, DataScannerViewController.isAvailable {
                CodeScanner(isContinuous: isContinuous, onText: onText).accessibilityLabel(L("scan.camera"))
            } else if !isContinuous { ContentUnavailableView(L("scan.unavailable"), systemImage: "camera.fill", description: Text(L("scan.unavailableText"))) }
            CodeField(text: $manual, onText: onText).padding()
        }
        // Gleicher Grund wie die Liste darunter, sonst steht das Feld auf einem weißen Streifen
        .background(Color(.systemGroupedBackground))
    }
}

/// Eingabe von Hand; Handscanner mit Bluetooth tippen hier hinein und senden mit der Eingabetaste.
struct CodeField: View {
    @Binding var text: String
    let onText: @MainActor (String) -> Void
    var body: some View {
        HStack {
            TextField(L("scan.manual"), text: $text).textFieldStyle(.roundedBorder).textInputAutocapitalization(.characters).autocorrectionDisabled().submitLabel(.done).onSubmit(finish)
            Button(action: finish) { Image(systemName: "arrow.right.circle.fill").font(.title2) }.buttonStyle(.borderless).accessibilityLabel(L("action.apply")).disabled(text.isEmpty)
        }
    }
    private func finish() {
        let code = text
        guard !code.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        text = ""
        onText(code)
    }
}

private struct CodeScanner: UIViewControllerRepresentable {
    let isContinuous: Bool
    let onText: @MainActor (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(isContinuous, onText) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode()], qualityLevel: .balanced, recognizesMultipleItems: false, isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }
    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) { try? scanner.startScanning() }
    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) { scanner.stopScanning() }

    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private let isContinuous: Bool
        private let onText: @MainActor (String) -> Void
        private var isDone = false
        private var last = (text: "", at: Date.distantPast)
        init(_ isContinuous: Bool, _ onText: @escaping @MainActor (String) -> Void) { (self.isContinuous, self.onText) = (isContinuous, onText) }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in addedItems {
                guard !isDone, case .barcode(let code) = item, let text = code.payloadStringValue else { continue }
                if isContinuous, last.text == text, Date().timeIntervalSince(last.at) < 3 { continue }
                last = (text, Date())
                isDone = !isContinuous
                onText(text)
            }
        }
    }
}

/// Rückmeldung je Scan mit Zeichen und Text, neueste zuerst
struct ScanLines: View {
    let lines: [ScanLine]
    var body: some View {
        ForEach(lines.prefix(8)) { line in
            VStack(alignment: .leading, spacing: 2) {
                StatusLabel(L("scanned.\(line.outcome.rawValue)"), symbol: line.outcome.symbol, color: line.outcome.color)
                Text(line.title)
                if !line.detail.isEmpty { Text(line.detail).font(.caption).foregroundStyle(.secondary) }
            }
            .accessibilityElement(children: .combine)
        }
    }
}

private struct ScanFeedback: ViewModifier {
    let line: ScanLine?
    func body(content: Content) -> some View {
        content.onChange(of: line?.id) {
            guard let line else { return }
            UINotificationFeedbackGenerator().notificationOccurred(line.outcome.isGood ? .success : [.rejected, .notListed, .foreign].contains(line.outcome) ? .error : .warning)
            UIAccessibility.post(notification: .announcement, argument: "\(L("scanned.\(line.outcome.rawValue)")): \(line.title)")
        }
    }
}
extension View {
    /// Vibration und Ansage zu jedem Scan, damit niemand auf den Bildschirm schauen muss
    func scanFeedback(_ lines: [ScanLine]) -> some View { modifier(ScanFeedback(line: lines.first)) }
}

extension ScanLine.Outcome {
    var isGood: Bool { [.found, .counted, .repeated, .waiting, .place].contains(self) }
    var symbol: String {
        switch self {
        case .found, .counted: "checkmark.circle.fill"
        case .repeated: "checkmark.circle"
        case .place: "mappin.circle"
        case .complete: "exclamationmark.circle"
        case .waiting: "clock.arrow.circlepath"
        case .misplaced: "arrow.left.arrow.right.circle"
        case .new, .extra: "plus.circle"
        case .unknown, .ambiguous: "questionmark.circle"
        case .foreign, .notListed, .rejected: "xmark.circle"
        }
    }
    var color: Color {
        switch self {
        case .found, .counted, .repeated, .place: Theme.good
        case .waiting, .misplaced, .new, .extra, .unknown, .ambiguous, .complete: Theme.wait
        case .foreign, .notListed, .rejected: Theme.bad
        }
    }
}

struct PhotoCaptureView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var image: UIImage?
    @State private var selection: PhotosPickerItem?
    @State private var title = ""
    @State private var showsCamera = false
    @State private var isVisible = false
    @State private var phase = "none"
    /// Bietet an, das Foto im Kundenportal zu zeigen
    var asksForVisibility = false
    /// Bietet an, das Foto als Vorher oder Nachher in den Leistungsnachweis zu nehmen
    var asksForPhase = false
    let save: @MainActor (_ title: String, _ jpeg: Data, _ isVisible: Bool, _ phase: String?) async -> Bool

    var body: some View {
        Form {
            Section {
                if let image { Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 320).frame(maxWidth: .infinity).accessibilityLabel(L("photo.preview")) }
                if UIImagePickerController.isSourceTypeAvailable(.camera) { Button(L("photo.camera"), systemImage: "camera") { showsCamera = true } }
                PhotosPicker(selection: $selection, matching: .images) { Label(L("photo.library"), systemImage: "photo.on.rectangle") }
            } footer: { Text(L(asksForVisibility ? "photo.hintVisible" : "photo.hint")) }
            Section {
                Field(L("photo.title"), text: $title)
                if asksForPhase { Picker(L("photo.phase"), selection: $phase) { ForEach(["none", "before", "after"], id: \.self) { key in Text(L("photo.phase.\(key)")).tag(key) } } }
                if asksForVisibility { Toggle(L("photo.visible"), isOn: $isVisible) }
            }
        }
        .onChange(of: selection) { _, item in
            guard let item else { return }
            Task { await load(item) }
        }
        .fullScreenCover(isPresented: $showsCamera) { CameraView { image = $0 }.ignoresSafeArea() }
        .sheetActions(L("photo.add"), isValid: image != nil) {
            guard let image, let jpeg = PhotoFile.jpeg(image) else { model.notice = .key("photo.unreadable"); return }
            if await save(title, jpeg, isVisible, phase == "none" ? nil : phase) { dismiss() }
        }
    }
    private func load(_ item: PhotosPickerItem) async {
        if let data = try? await item.loadTransferable(type: Data.self), let loaded = UIImage(data: data) { image = loaded } else { model.notice = .key("photo.unreadable") }
    }
}

private struct CameraView: UIViewControllerRepresentable {
    @Environment(\.dismiss) private var dismiss
    let onImage: @MainActor (UIImage) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onImage: onImage, dismiss: { dismiss() }) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    @MainActor final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        private let onImage: @MainActor (UIImage) -> Void
        private let dismiss: @MainActor () -> Void
        init(onImage: @escaping @MainActor (UIImage) -> Void, dismiss: @escaping @MainActor () -> Void) {
            self.onImage = onImage
            self.dismiss = dismiss
        }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let image = info[.originalImage] as? UIImage { onImage(image) }
            dismiss()
        }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { dismiss() }
    }
}
