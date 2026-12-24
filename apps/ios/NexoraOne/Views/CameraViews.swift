import NexoraCore
import PhotosUI
import SwiftUI
import UIKit
import VisionKit

/// Liest QR- und Strichcodes. Ohne Kamera oder Freigabe bleibt die Eingabe von Hand.
struct ScannerView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var manual = ""
    let onCode: @MainActor (ScannedCode) -> Void

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if DataScannerViewController.isSupported, DataScannerViewController.isAvailable {
                    CodeScanner { finish($0) }.accessibilityLabel(L("scan.camera"))
                } else { ContentUnavailableView(L("scan.unavailable"), systemImage: "camera.fill", description: Text(L("scan.unavailableText"))) }
                HStack {
                    TextField(L("scan.manual"), text: $manual).textFieldStyle(.roundedBorder).textInputAutocapitalization(.characters).autocorrectionDisabled().submitLabel(.done).onSubmit { finish(manual) }
                    Button(L("action.apply")) { finish(manual) }.disabled(manual.isEmpty)
                }
                .padding()
            }
            .navigationTitle(L("scan.action"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("action.cancel")) { dismiss() } } }
        }
    }
    private func finish(_ text: String) {
        guard let code = ScannedCode(text) else { return }
        dismiss()
        onCode(code)
    }
}

private struct CodeScanner: UIViewControllerRepresentable {
    let onText: @MainActor (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onText) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode()], qualityLevel: .balanced, recognizesMultipleItems: false, isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }
    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) { try? scanner.startScanning() }
    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) { scanner.stopScanning() }

    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private let onText: @MainActor (String) -> Void
        private var isDone = false
        init(_ onText: @escaping @MainActor (String) -> Void) { self.onText = onText }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in addedItems {
                guard !isDone, case .barcode(let code) = item, let text = code.payloadStringValue else { continue }
                isDone = true
                onText(text)
            }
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
    let object: Photo.Object
    let id: ObjectID

    var body: some View {
        Form {
            Section {
                if let image { Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 320).frame(maxWidth: .infinity).accessibilityLabel(L("photo.preview")) }
                if UIImagePickerController.isSourceTypeAvailable(.camera) { Button(L("photo.camera"), systemImage: "camera") { showsCamera = true } }
                PhotosPicker(selection: $selection, matching: .images) { Label(L("photo.library"), systemImage: "photo.on.rectangle") }
            } footer: { Text(L("photo.hint")) }
            Section { TextField(L("photo.title"), text: $title) }
        }
        .onChange(of: selection) { _, item in
            guard let item else { return }
            Task { await load(item) }
        }
        .fullScreenCover(isPresented: $showsCamera) { CameraView { image = $0 }.ignoresSafeArea() }
        .sheetActions(L("photo.add"), isValid: image != nil) {
            guard let image, let jpeg = PhotoFile.jpeg(image) else { model.notice = .key("photo.unreadable"); return }
            if await model.addPhoto(object, id: id, title: title, jpeg: jpeg) { dismiss() }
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
