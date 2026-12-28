import NexoraCore
import SwiftUI
import UIKit

/// Fotos am Auftrag, vom Server geladen
struct OrderPhotosView: View {
    @Environment(AppModel.self) private var model
    let orderID: ObjectID
    var body: some View {
        RemoteView { try await model.api.photos(ofOrder: orderID) } content: { photos, _ in
            if photos.isEmpty { ContentUnavailableView(L("photo.none"), systemImage: "photo") } else { PhotoPager(photos: photos) }
        }
        .navigationTitle(L("order.photos"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Ein Foto je Seite, zum Blättern mit dem Finger. Geladen wird erst, was erscheint.
struct PhotoPager: View {
    @State private var shown: ObjectID?
    let photos: [RemotePhoto]

    var body: some View {
        let current = photos.firstIndex { $0.id == shown } ?? 0, photo = photos[current]
        VStack(spacing: 8) {
            TabView(selection: Binding(get: { photo.id }, set: { shown = $0 })) {
                ForEach(photos) { PhotoPage(photo: $0).tag($0.id) }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            HStack {
                step(L("photo.previous"), "chevron.left", current - 1)
                VStack(spacing: 2) {
                    Text(photo.caption).font(.subheadline).lineLimit(2)
                    Text("\(L("photo.position", current + 1, photos.count)) · \(photo.detail)").font(.caption).foregroundStyle(.secondary)
                }
                .multilineTextAlignment(.center).frame(maxWidth: .infinity).accessibilityElement(children: .combine)
                step(L("photo.next"), "chevron.right", current + 1)
            }
            .padding(.horizontal).padding(.bottom, 8)
        }
        .navigationTitle(L("order.photos"))
        .navigationBarTitleDisplayMode(.inline)
    }
    private func step(_ title: String, _ symbol: String, _ index: Int) -> some View {
        Button { withAnimation { shown = photos[index].id } } label: { Image(systemName: symbol).frame(width: 44, height: 44).contentShape(Rectangle()) }
            .disabled(!photos.indices.contains(index)).accessibilityLabel(title)
    }
}

private struct PhotoPage: View {
    @Environment(AppModel.self) private var model
    let photo: RemotePhoto
    var body: some View {
        RemoteView {
            let data = try await model.api.image(photo)
            // Verkleinert auf Bildschirmgröße: Mehrere volle Aufnahmen passen sonst nicht in den Speicher
            guard let image = UIImage(data: data) else { throw ClientError.invalidResponse }
            let scale = min(1, 2000 / max(image.size.width, image.size.height, 1))
            return await image.byPreparingThumbnail(ofSize: CGSize(width: image.size.width * scale, height: image.size.height * scale)) ?? image
        } content: { (image: UIImage, _) in
            ZoomableImage(image: image, label: photo.caption)
        }
    }
}

/// Foto zum Vergrößern: mit zwei Fingern oder doppelt tippen. Verkleinert blättert der Finger weiter, vergrößert verschiebt er das Bild.
private struct ZoomableImage: UIViewRepresentable {
    let image: UIImage
    let label: String
    func makeUIView(context: Context) -> ZoomView { ZoomView(image: image, label: label) }
    func updateUIView(_ view: ZoomView, context: Context) {}
}

final class ZoomView: UIScrollView, UIScrollViewDelegate {
    private let picture: UIImageView
    private var fitted = CGSize.zero

    init(image: UIImage, label: String) {
        picture = UIImageView(image: image)
        super.init(frame: .zero)
        delegate = self
        maximumZoomScale = 5
        showsHorizontalScrollIndicator = false
        showsVerticalScrollIndicator = false
        contentInsetAdjustmentBehavior = .never
        addSubview(picture)
        let twice = UITapGestureRecognizer(target: self, action: #selector(tappedTwice))
        twice.numberOfTapsRequired = 2
        addGestureRecognizer(twice)
        isAccessibilityElement = true
        accessibilityLabel = label
        accessibilityIdentifier = "foto"
        accessibilityTraits = .image
        describe()
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("nicht aus Dateien") }

    override func layoutSubviews() {
        super.layoutSubviews()
        // Nur bei neuer Größe einpassen, etwa nach dem Drehen; sonst ginge die Vergrößerung verloren
        if bounds.size != fitted, let size = picture.image?.size, size.width > 0, size.height > 0, bounds.width > 0, bounds.height > 0 {
            fitted = bounds.size
            zoomScale = 1
            let scale = min(bounds.width / size.width, bounds.height / size.height)
            picture.frame = CGRect(x: 0, y: 0, width: size.width * scale, height: size.height * scale)
            contentSize = picture.frame.size
            describe()
        }
        center()
    }
    /// Hält das Bild in der Mitte, solange es kleiner als die Fläche ist
    private func center() {
        let x = max(0, (bounds.width - picture.frame.width) / 2), y = max(0, (bounds.height - picture.frame.height) / 2)
        if picture.frame.origin != CGPoint(x: x, y: y) { picture.frame.origin = CGPoint(x: x, y: y) }
    }
    func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }
    func scrollViewDidZoom(_ scrollView: UIScrollView) { center() }
    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) { describe() }

    @objc private func tappedTwice(_ tap: UITapGestureRecognizer) { toggle(at: tap.location(in: picture)) }
    private func toggle(at point: CGPoint) {
        let isAnimated = !UIAccessibility.isReduceMotionEnabled
        if zoomScale > 1 { setZoomScale(1, animated: isAnimated) } else {
            let size = CGSize(width: bounds.width / 2.5, height: bounds.height / 2.5)
            zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: isAnimated)
        }
        if !isAnimated { describe() }
    }
    /// VoiceOver: Stand als Wert, Umschalten als Aktion
    private func describe() {
        let isLarge = zoomScale > 1.01
        accessibilityValue = isLarge ? L("photo.zoomed") : nil
        accessibilityCustomActions = [UIAccessibilityCustomAction(name: L(isLarge ? "photo.fit" : "photo.zoom")) { [weak self] _ in
            guard let self else { return false }
            toggle(at: CGPoint(x: picture.bounds.midX, y: picture.bounds.midY))
            return true
        }]
    }
}

/// Gerät des Kunden zum Auftrag: eines aus der Liste oder ein neues, auch ohne Verbindung
struct LinkAssetView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var known: [Asset] = []
    @State private var isNew = false
    @State private var chosen: ObjectID?
    @State private var type = "workstation"
    @State private var name = ""
    @State private var serial = ""
    @State private var isScanning = false
    let order: Order

    var body: some View {
        let linked = Set(order.assets.map(\.id)), free = known.filter { !linked.contains($0.id) }, canCreate = model.workspace?.snapshot.may("ci.write") == true
        Form {
            if canCreate {
                Section { Picker(L("order.addAsset"), selection: $isNew) { Text(L("order.assetKnown")).tag(false); Text(L("order.assetNew")).tag(true) }.pickerStyle(.segmented) }
            }
            if isNew {
                Section {
                    Picker(L("asset.type"), selection: $type) { ForEach(["workstation", "server", "network", "printer", "mobile", "other"], id: \.self) { Text(L("asset.type.\($0)")).tag($0) } }
                    Field(L("asset.name"), text: $name)
                    Field(L("asset.serial"), text: $serial).textInputAutocapitalization(.characters).autocorrectionDisabled()
                    Button(L("scan.action"), systemImage: "qrcode.viewfinder") { isScanning = true }
                }
            } else {
                Section {
                    if free.isEmpty { Text(L("order.noAssets")).foregroundStyle(.secondary) }
                    ForEach(free) { a in
                        Button { chosen = a.id } label: {
                            HStack {
                                VStack(alignment: .leading) { Text(a.name); Text([a.number, a.serialNumber].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary) }
                                Spacer()
                                if chosen == a.id { Image(systemName: "checkmark").foregroundStyle(Theme.accent) }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityAddTraits(chosen == a.id ? .isSelected : [])
                    }
                }
            }
        }
        .task {
            guard !Reference.isPending(order.partnerId) else { isNew = canCreate; return }
            _ = await model.attempt { known = try await model.api.devices(ofPartner: order.partnerId) }
        }
        .sheet(isPresented: $isScanning) { ScannerView { if case .number(let number) = $0 { serial = number } else { model.notice = .key("scan.ownLabel") } } }
        .sheetActions(L("order.addAsset"), isValid: isNew ? !name.trimmingCharacters(in: .whitespaces).isEmpty : chosen != nil) {
            let (order, isNew, type, name, serial) = (order, isNew, type, name.trimmingCharacters(in: .whitespaces), serial), existing = known.first { $0.id == chosen }
            let done = await model.perform { (w: Workspace, now: Date) throws -> [PendingOperation] in
                if isNew {
                    let asset = try w.newAsset(partner: order.partnerId, type: type, name: name, serialNumber: serial, at: now)
                    return [asset, try w.linkAsset(order: order.id, asset: asset.createdID, name: name, at: now)]
                }
                return try existing.map { [try w.linkAsset(order: order.id, asset: $0.id, name: $0.name, at: now)] } ?? []
            }
            if done != nil { dismiss() }
        }
    }
}
