// swift-tools-version: 6.0
import PackageDescription

// Fachlogik der App ohne Oberfläche und ohne fremde Bibliotheken. Baut und testet auch unter Linux.
let package = Package(
    name: "NexoraCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "NexoraCore", targets: ["NexoraCore"])],
    targets: [
        .target(name: "NexoraCore"),
        .testTarget(name: "NexoraCoreTests", dependencies: ["NexoraCore"]),
    ],
    swiftLanguageModes: [.v6]
)
