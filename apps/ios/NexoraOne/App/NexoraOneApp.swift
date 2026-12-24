import NexoraCore
import SwiftUI

@main
struct NexoraOneApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var services = Services()

    var body: some Scene {
        WindowGroup {
            Group {
                if let model = services.model {
                    MainView().environment(model).environment(services.lock)
                } else {
                    ContentUnavailableView(L("start.failed"), systemImage: "exclamationmark.triangle", description: Text(L("start.failedText")))
                }
            }
            .tint(Theme.accent)
        }
    }
}

/// Setzt Kern und Plattform zusammen. Einzige Stelle, an der beide sich kennen.
@MainActor
final class Services {
    let lock = AppLock()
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
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ZStack {
            content
                // Gesperrt: auch für VoiceOver und Tastatur unerreichbar
                .accessibilityHidden(isCovered)
                .disabled(lock.isLocked && isSignedIn)
            if isCovered { CoverView(showsUnlock: lock.isLocked && isSignedIn && scenePhase == .active) }
        }
        .task { await model.start() }
        .onChange(of: scenePhase) { _, new in
            switch new {
            case .active:
                Task {
                    await model.start()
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
            if case .signedIn = old, new == .signedOut { lock.reset() }
            if case .signedIn = new { PushCenter.shared.refresh() }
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
                Button(L("start.reset"), role: .destructive) { asksForReset = true }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .padding()
        .confirmationDialog(L("start.reset"), isPresented: $asksForReset, titleVisibility: .visible) {
            Button(L("start.reset"), role: .destructive) { Task { await model.signOut() } }
            Button(L("action.cancel"), role: .cancel) {}
        } message: { Text(L("start.resetText")) }
    }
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
