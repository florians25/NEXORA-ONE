import NexoraCore
import SwiftUI
import UIKit

@main
struct NexoraOneApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var services = Services()

    var body: some Scene {
        WindowGroup {
            Group {
                if let model = services.model {
                    MainView().environment(model).environment(services.lock).environment(services.registerLock)
                } else {
                    EmptyNote(L("start.failed"), icon: "exclamationmark.triangle", text: L("start.failedText"))
                }
            }
            .kitStyles().tint(Theme.accent)
        }
    }
}

/// Setzt Kern und Plattform zusammen. Einzige Stelle, an der beide sich kennen.
@MainActor
final class Services {
    let lock = AppLock()
    let registerLock = RegisterLock()
    let model: AppModel?

    init() {
        let folder = URL.applicationSupportDirectory.appending(path: "Nexora", directoryHint: .isDirectory)
        let store = LocalStore(root: folder, options: [.atomic, .completeFileProtection], prepare: { url in
            try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            var target = url
            try target.setResourceValues(values)
        })
        var transport: any HTTPTransport = URLSessionTransport()
        #if DEBUG
        // Abläufe ohne Netz im Simulator: Start mit „-unplugged YES“
        if UserDefaults.standard.bool(forKey: "unplugged") { transport = Unplugged() }
        #endif
        let session = try? Session(transport: transport, credentials: KeychainStore(), store: store, language: L("language.code"))
        model = session.map { AppModel(session: $0) }
        PushCenter.shared.model = model
        registerLock.model = model
        let display = CustomerDisplay.shared
        (display.model, display.registerLock, display.appLock) = (model, registerLock, lock)
    }
}

#if DEBUG
private struct Unplugged: HTTPTransport {
    func send(_ request: HTTPRequest) async throws -> HTTPResponse { throw URLError(.notConnectedToInternet) }
}
#endif

private struct MainView: View {
    @Environment(AppModel.self) private var model
    @Environment(AppLock.self) private var lock
    @Environment(RegisterLock.self) private var registerLock
    @Environment(\.scenePhase) private var scenePhase
    @State private var cover = CoverWindow()

    var body: some View {
        ZStack {
            content
                // Gesperrt: auch für VoiceOver und Tastatur unerreichbar
                .accessibilityHidden(isCovered)
                .disabled(lock.isLocked && isSignedIn)
            if isCovered { CoverView(showsUnlock: false) }
        }
        .onChange(of: isCovered, initial: true) { updateCover() }
        .onChange(of: showsUnlock) { updateCover() }
        .task { await model.start() }
        .onChange(of: scenePhase) { _, new in
            switch new {
            case .active:
                Task {
                    await model.start()
                    if isSignedIn { registerLock.lockIfIdle(); registerLock.show() }
                    if isSignedIn, lock.isLocked { await lock.unlock() }
                    await model.sync()
                }
            case .background:
                lock.engage()
                Task { await model.flushDrafts() }
            default: break
            }
        }
        .onChange(of: model.phase) { old, new in
            if case .signedIn = old, new == .signedOut { lock.reset(); registerLock.reset(); CustomerDisplay.shared.close() }
            if case .signedIn = new { registerLock.show(); PushCenter.shared.refresh() }
        }
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading: LoadingView()
        case .signedOut: SignInView()
        case .signedIn: RootView()
        }
    }
    private var isSignedIn: Bool { if case .signedIn = model.phase { true } else { false } }
    private var showsUnlock: Bool { lock.isLocked && isSignedIn && scenePhase == .active }
    private func updateCover() { cover.update(isCovered: isCovered, showsUnlock: showsUnlock, lock: lock) }
    /// Verdeckt auch die Vorschau in der App-Übersicht
    private var isCovered: Bool { isSignedIn && (lock.isLocked || scenePhase != .active) }
}

private struct LoadingView: View {
    @Environment(AppModel.self) private var model
    @State private var asksForReset = false

    var body: some View {
        VStack(spacing: 20) {
            LogoView(size: 72)
            if let notice = model.notice {
                Text(notice.text).multilineTextAlignment(.center)
                Button(L("action.retry")) { Task { await model.start() } }.prominent()
                Button(L("start.reset"), role: .destructive) { asksForReset = true }.act(.bad)
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .padding()
        .ask(L("start.reset"), isPresented: $asksForReset) {
            Button(L("start.reset"), role: .destructive) { Task { await model.signOut() } }
            Button(L("action.cancel"), role: .cancel) {}
        } message: { Text(L("start.resetText")) }
    }
}

/// Eigenes Fenster, damit die Sperre auch offene Blätter und bildschirmfüllende Fenster verdeckt.
@MainActor
private final class CoverWindow {
    private var window: UIWindow?
    /// Nimmt nach dem Entsperren wieder die Tastatur an, etwa das Bezahlfenster oder die Sperre der Kasse
    private weak var previous: UIWindow?

    func update(isCovered: Bool, showsUnlock: Bool, lock: AppLock) {
        guard isCovered else {
            window?.isHidden = true
            window = nil
            previous?.makeKey()
            previous = nil
            return
        }
        if window == nil, let scene = UIApplication.shared.deviceScene {
            let cover = UIWindow(windowScene: scene)
            // Über der Sperre der Kasse
            cover.windowLevel = UIWindow.Level(rawValue: UIWindow.Level.alert.rawValue + 2)
            window = cover
        }
        let host = LightHost(rootView: CoverView(showsUnlock: showsUnlock).kitStyles().environment(lock).tint(Theme.accent))
        host.view.backgroundColor = .clear
        host.view.accessibilityViewIsModal = true
        window?.rootViewController = host
        window?.isHidden = false
        // Gesperrt darf auch eine angeschlossene Tastatur nichts mehr unter der Sperre bedienen
        if lock.isLocked, let window, !window.isKeyWindow {
            previous = window.windowScene?.keyWindow
            previous?.endEditing(true)
            window.makeKey()
        }
    }
}

/// Weiße Uhrzeit über dem dunkelblauen Fenster
private final class LightHost<Content: View>: UIHostingController<Content> {
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
}

private struct CoverView: View {
    @Environment(AppLock.self) private var lock
    let showsUnlock: Bool

    var body: some View {
        ZStack {
            Rectangle().fill(Theme.cover).ignoresSafeArea()
            VStack(spacing: 24) {
                LogoView(size: 88)
                if showsUnlock {
                    Button(L("lock.unlock")) { Task { await lock.unlock() } }.prominent().controlSize(.large)
                }
            }
        }
    }
}
