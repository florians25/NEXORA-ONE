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
            Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: .infinity, maxHeight: .infinity).accessibilityLabel(photo.caption)
        }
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
