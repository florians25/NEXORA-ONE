@testable import NexoraCore
import Testing
import ImageIO
import UIKit
@testable import NexoraOne

@MainActor @Suite struct PlatformTests {
    @Test func keychainKeepsAndDeletesTheSession() throws {
        let store = KeychainStore(service: "de.nexora.one.test.\(UUID().uuidString)")
        #expect(try store.load() == nil)
        for token in ["eins", "zwei"] {
            let value = Credentials(server: try ServerAddress("https://nexora.example"), accessToken: token, refreshToken: "r", expiresAt: Date(timeIntervalSince1970: 1_800_000_000))
            try store.save(value)
            #expect(try store.load() == value)
        }
        try store.delete()
        try store.delete()
        #expect(try store.load() == nil)
    }

    @Test func challengeUsesSHA256() {
        #expect(systemSHA256(Data("abc".utf8)).map { String(format: "%02x", $0) }.joined() == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    }

    @Test func photosShrinkAndLoseMetadata() throws {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let large = UIGraphicsImageRenderer(size: CGSize(width: 4000, height: 1000), format: format).image { $0.fill(CGRect(x: 0, y: 0, width: 4000, height: 1000)) }
        let data = try #require(PhotoFile.jpeg(large)), image = try #require(UIImage(data: data))
        #expect(data.starts(with: [0xFF, 0xD8, 0xFF]))
        #expect(image.size == CGSize(width: 2000, height: 500))
        let source = try #require(CGImageSourceCreateWithData(data as CFData, nil)), info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        #expect(info?[kCGImagePropertyGPSDictionary] == nil)
    }

    @Test func signatureIsAPNG() throws {
        let png = try #require(SignatureImage.png([[CGPoint(x: 10, y: 10), CGPoint(x: 90, y: 40)], [CGPoint(x: 50, y: 50)]], size: CGSize(width: 300, height: 100)))
        #expect(png.starts(with: [0x89, 0x50, 0x4E, 0x47]))
        #expect(SignatureImage.png([], size: .zero) == nil)
    }

    @Test(arguments: ["de", "en"]) func everyNoticeIsTranslated(language: String) throws {
        let path = try #require(Bundle.main.path(forResource: language, ofType: "lproj")), bundle = try #require(Bundle(path: path))
        for key in Notice.keys { #expect(bundle.localizedString(forKey: key, value: "fehlt", table: nil) != "fehlt", "\(key)") }
    }
}
