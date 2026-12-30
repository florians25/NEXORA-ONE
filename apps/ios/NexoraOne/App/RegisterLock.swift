import LocalAuthentication
import NexoraCore
import Observation
import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// Schnelle Sperre der Kasse. Sie meldet niemanden ab: Der angefangene Bon bleibt stehen, bis jemand mit PIN oder Face ID entsperrt.
@MainActor @Observable
final class RegisterLock {
    private static let key = "cash.locked", minutesKey = "cash.lockAfter", biometryKey = "cash.lockBiometry", pinKey = "cash.lockPIN"
    static let choices = [0, 1, 2, 5, 10, 15]
    private(set) var isLocked: Bool
    /// Ob am Server eine PIN hinterlegt ist; gemerkt, damit das Sperren auch ohne Netz geht
    private(set) var hasPIN: Bool
    /// 0 sperrt nie von selbst
    var minutes: Int { didSet { UserDefaults.standard.set(minutes, forKey: Self.minutesKey) } }
    var usesBiometry: Bool { didSet { UserDefaults.standard.set(usesBiometry, forKey: Self.biometryKey) } }
    @ObservationIgnored weak var model: AppModel?
    @ObservationIgnored private var lastUse = Date()
    @ObservationIgnored private var watch: Task<Void, Never>?
    @ObservationIgnored private var window: UIWindow?
    @ObservationIgnored private var isAsking = false

    init() {
        let store = UserDefaults.standard
        isLocked = store.bool(forKey: Self.key)
        hasPIN = store.bool(forKey: Self.pinKey)
        minutes = store.integer(forKey: Self.minutesKey)
        usesBiometry = store.object(forKey: Self.biometryKey) as? Bool ?? true
    }

    /// nil, wenn das Gerät weder Face ID noch Touch ID eingerichtet hat
    var biometry: LABiometryType? {
        let context = LAContext()
        return context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) ? context.biometryType : nil
    }
    var offersBiometry: Bool { usesBiometry && biometry != nil }
    /// Ohne einen Weg zurück wird nicht gesperrt
    var canLock: Bool { hasPIN || offersBiometry }

    func refresh() async {
        guard let model, let known = try? await model.api.hasCashPIN() else { return }
        hasPIN = known
        UserDefaults.standard.set(known, forKey: Self.pinKey)
    }

    func lock() {
        guard canLock, !isLocked else { return }
        isLocked = true
        UserDefaults.standard.set(true, forKey: Self.key)
        show()
    }
    /// Wirft bei falscher PIN oder ohne Verbindung
    func unlock(pin: String) async throws {
        guard let model else { return }
        try await model.api.unlockCash(pin)
        open()
    }
    func unlockWithBiometry() async {
        guard isLocked, offersBiometry, !isAsking else { return }
        isAsking = true
        defer { isAsking = false }
        let reason = L("cash.lock.reason")
        let isOwner = await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            LAContext().evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { success, _ in continuation.resume(returning: success) }
        }
        if isOwner { open() }
    }
    /// Nach dem Abmelden bleibt nichts zu schützen
    func reset() {
        open()
        (hasPIN, minutes) = (false, 0)
        UserDefaults.standard.removeObject(forKey: Self.pinKey)
    }
    private func open() {
        isLocked = false
        UserDefaults.standard.set(false, forKey: Self.key)
        lastUse = Date()
        window?.isHidden = true
        window = nil
    }

    /// Eigenes Fenster über allem, auch über offenen Blättern; steht nach einem Neustart sofort wieder da.
    func show() {
        guard isLocked, window == nil, let model, let scene = UIApplication.shared.deviceScene else { return }
        let cover = UIWindow(windowScene: scene)
        cover.rootViewController = UIHostingController(rootView: RegisterLockView().environment(model).environment(self).tint(Theme.accent))
        cover.windowLevel = UIWindow.Level(rawValue: UIWindow.Level.alert.rawValue + 1)
        cover.makeKeyAndVisible()
        window = cover
    }

    // Untätigkeit
    func used() { lastUse = Date() }
    func startWatching() {
        used()
        watch?.cancel()
        watch = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                if !Task.isCancelled { self?.lockIfIdle() }
            }
        }
    }
    func stopWatching() { watch?.cancel(); watch = nil }
    func lockIfIdle() { if watch != nil, minutes > 0, Date().timeIntervalSince(lastUse) >= Double(minutes) * 60 { lock() } }
}

/// Bemerkt jede Berührung im Fenster, auch in Blättern über der Kasse, ohne sie abzufangen.
struct UseWatcher: UIViewRepresentable {
    let lock: RegisterLock
    func makeUIView(context: Context) -> Probe {
        lock.startWatching()
        return Probe(lock: lock)
    }
    func updateUIView(_ view: Probe, context: Context) {}
    static func dismantleUIView(_ view: Probe, coordinator: ()) { view.stop() }

    final class Probe: UIView {
        private let lock: RegisterLock
        private let recognizer: TouchRecognizer
        init(lock: RegisterLock) {
            self.lock = lock
            recognizer = TouchRecognizer { lock.used() }
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }
        @available(*, unavailable) required init?(coder: NSCoder) { fatalError("nicht vorgesehen") }
        /// Ein bildschirmfüllendes Fenster nimmt die Kasse kurz aus der Ansicht; das Zählen geht dann weiter.
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard let window, recognizer.view !== window else { return }
            recognizer.view?.removeGestureRecognizer(recognizer)
            window.addGestureRecognizer(recognizer)
        }
        func stop() {
            recognizer.view?.removeGestureRecognizer(recognizer)
            lock.stopWatching()
        }
    }
}

final class TouchRecognizer: UIGestureRecognizer {
    private let onTouch: @MainActor () -> Void
    init(onTouch: @escaping @MainActor () -> Void) {
        self.onTouch = onTouch
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesEnded = false
    }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        onTouch()
        state = .failed
    }
}
