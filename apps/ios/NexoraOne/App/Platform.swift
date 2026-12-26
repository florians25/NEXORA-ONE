import CryptoKit
import Foundation
import LocalAuthentication
import NexoraCore
import Observation
import Security
import UIKit
import UserNotifications

/// Text aus dem String Catalog
func L(_ key: String) -> String { Bundle.main.localizedString(forKey: key, value: nil, table: nil) }
func L(_ key: String, _ arguments: any CVarArg...) -> String { String(format: L(key), locale: .current, arguments: arguments) }

func systemSHA256(_ data: Data) -> Data { Data(SHA256.hash(data: data)) }

/// Zugang im Schlüsselbund: nur bei entsperrtem Gerät lesbar und nie in einer Sicherung auf andere Geräte.
struct KeychainStore: CredentialStore {
    struct Failure: Error { let status: OSStatus }
    var service = "de.nexora.one.credentials"

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "session", kSecUseDataProtectionKeychain as String: true]
    }

    func load() throws -> Credentials? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else { throw Failure(status: status) }
        return try JSONDecoder().decode(Credentials.self, from: data)
    }

    func save(_ credentials: Credentials) throws {
        let data = try JSONEncoder().encode(credentials)
        let values: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound { status = SecItemAdd(query.merging(values) { _, new in new } as CFDictionary, nil) }
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    func delete() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
    }
}

/// Sperre der App per Face ID, Touch ID oder Gerätecode.
@MainActor @Observable
final class AppLock {
    private static let key = "appLock"
    private(set) var isEnabled: Bool
    private(set) var isLocked: Bool
    @ObservationIgnored private var isAsking = false

    init() {
        let enabled = UserDefaults.standard.bool(forKey: Self.key)
        isEnabled = enabled
        isLocked = enabled
    }

    func engage() { if isEnabled { isLocked = true } }
    func unlock() async {
        guard isLocked, !isAsking else { return }
        if await confirm() { isLocked = false }
    }
    /// Ein- und Ausschalten verlangt dieselbe Bestätigung wie das Entsperren.
    func setEnabled(_ enabled: Bool) async {
        guard enabled != isEnabled, await confirm() else { return }
        isEnabled = enabled
        UserDefaults.standard.set(enabled, forKey: Self.key)
    }
    func reset() {
        (isEnabled, isLocked) = (false, false)
        UserDefaults.standard.removeObject(forKey: Self.key)
    }

    private func confirm() async -> Bool {
        isAsking = true
        defer { isAsking = false }
        let reason = L("lock.reason")
        return await withCheckedContinuation { continuation in
            LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, _ in continuation.resume(returning: success) }
        }
    }
}

/// Mitteilungen über Apple. Der Server schickt nur die Art des Ereignisses; Inhalte lädt die App nach dem Öffnen.
@MainActor @Observable
final class PushCenter {
    enum State { case unknown, off, denied, on, unavailable }
    static let shared = PushCenter()
    private static let key = "push"
    private(set) var state = State.unknown
    @ObservationIgnored weak var model: AppModel?

    /// Meldet das Gerät nach dem Start erneut an: Die Adresse kann sich ändern.
    func refresh() {
        guard UserDefaults.standard.bool(forKey: Self.key) else { state = .off; return }
        Task { await enable() }
    }

    func enable() async {
        let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound])) ?? false
        guard granted else { state = .denied; return }
        UserDefaults.standard.set(true, forKey: Self.key)
        UIApplication.shared.registerForRemoteNotifications()
    }

    func disable() async {
        do {
            try await model?.api.unregisterPush()
            UserDefaults.standard.set(false, forKey: Self.key)
            UIApplication.shared.unregisterForRemoteNotifications()
            state = .off
        } catch { model?.notice = Notice(error) }
    }

    func received(_ token: Data) async {
        #if DEBUG
        let sandbox = true
        #else
        let sandbox = false
        #endif
        do {
            guard let model else { return }
            state = try await model.api.registerPush(token: token, sandbox: sandbox) ? .on : .unavailable
        } catch { state = .unknown }
    }
    func failed() { state = .unavailable }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { await PushCenter.shared.received(deviceToken) }
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) { PushCenter.shared.failed() }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .badge])
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        let content = response.notification.request.content.userInfo["nexora"] as? [String: Any]
        let ticket = content?["ticketId"] as? String
        Task { @MainActor in PushCenter.shared.model?.openTicket = ticket }
        completionHandler()
    }
}

/// Verkleinert Fotos und zeichnet sie neu; Standort und andere Metadaten der Aufnahme bleiben zurück.
enum PhotoFile {
    static let maximumEdge: CGFloat = 2000

    static func jpeg(_ image: UIImage, edge: CGFloat = maximumEdge) -> Data? {
        let scale = min(1, edge / max(image.size.width, image.size.height, 1))
        let size = CGSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded())
        guard size.width >= 1, size.height >= 1 else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.8) { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
    }
}
