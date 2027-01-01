import NexoraCore
import SwiftUI
import UIKit

/// Was links in der Kopfzeile steht
enum Leading {
    /// Zurück, sobald die Seite über einer anderen liegt
    case back
    case none
    /// Blatt schließen, ohne zu sichern
    case cancel
    case close(@MainActor () -> Void)
}

private struct Screen<Actions: View>: ViewModifier {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.isPresented) private var isPresented
    @Environment(\.verticalSizeClass) private var height
    @Environment(AppModel.self) private var model: AppModel?
    let title: String
    let detail: String
    let leading: Leading
    let actions: Actions

    func body(content: Content) -> some View {
        VStack(spacing: 0) {
            header
            Theme.line.frame(height: 1)
            if let notice = model?.notice { NoticeStrip(notice: notice) }
            content.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Theme.page)
        .background(SwipeBack())
        .toolbar(.hidden, for: .navigationBar, .tabBar)
    }

    private var header: some View {
        HStack(spacing: 10) {
            switch leading {
            case .back: if isPresented { Button { dismiss() } label: { Symbol("chevron.left") }.buttonStyle(HeaderButtonStyle()).accessibilityLabel(L("action.back")).accessibilityIdentifier("back") }
            case .none: EmptyView()
            case .cancel: Button(L("action.cancel")) { model?.notice = nil; dismiss() }.buttonStyle(HeaderButtonStyle())
            case .close(let close): Button(L("action.cancel")) { close() }.buttonStyle(HeaderButtonStyle())
            }
            VStack(alignment: .leading, spacing: 0) {
                Text(title).font(.nx(.title3, .semibold)).monospacedDigit().lineLimit(2).minimumScaleFactor(0.8).accessibilityAddTraits(.isHeader)
                if !detail.isEmpty { Text(detail).font(.nx(.caption)).foregroundStyle(Theme.titleMuted).lineLimit(1) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 8) { actions }.labelStyle(HeaderLabelStyle()).buttonStyle(HeaderButtonStyle()).dynamicTypeSize(...DynamicTypeSize.xxxLarge).layoutPriority(1)
        }
        .foregroundStyle(Theme.title)
        .padding(.horizontal, 12).padding(.vertical, height == .compact ? 3 : 5)
        .frame(minHeight: 48)
        .background { Theme.head.ignoresSafeArea(edges: [.top, .horizontal]) }
        .accessibilityElement(children: .contain).accessibilityIdentifier("header.\(title)")
    }
}

/// Meldung unter der Kopfzeile, auch in geöffneten Blättern
struct NoticeStrip: View {
    @Environment(AppModel.self) private var model
    let notice: Notice
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Symbol("exclamationmark.triangle").foregroundStyle(Theme.bad)
            Text(notice.text).font(.nx(.subheadline, .medium)).foregroundStyle(Theme.ink).frame(maxWidth: .infinity, alignment: .leading)
            Button { model.notice = nil } label: { Symbol("xmark", size: 18).foregroundStyle(Theme.ink).padding(8).contentShape(Rectangle()) }.buttonStyle(.plain).accessibilityLabel(L("action.dismiss"))
        }
        .padding(.leading, 14).padding(.trailing, 6).padding(.vertical, 6)
        .background(Theme.alarm).overlay(alignment: .bottom) { Theme.bad.frame(height: 1) }
        .onAppear { UIAccessibility.post(notification: .announcement, argument: notice.text) }
    }
}

extension View {
    /// Eigene Kopfzeile der App. Knöpfe in `actions` erscheinen als Symbol mit vorgelesener Bezeichnung.
    func screen(_ title: String, detail: String = "", leading: Leading = .back, @ViewBuilder actions: () -> some View = { EmptyView() }) -> some View { modifier(Screen(title: title, detail: detail, leading: leading, actions: actions())) }

    /// Suchfeld über einer Liste
    func search(_ text: Binding<String>, prompt: String) -> some View {
        VStack(spacing: 0) {
            SearchField(text: text, prompt: prompt).padding(.horizontal, 12).padding(.vertical, 8).background(Theme.panel).overlay(alignment: .bottom) { Theme.line.frame(height: 1) }
            self
        }
    }

    /// Leiste am unteren Rand; der Inhalt endet darüber.
    func bottomBar(@ViewBuilder _ bar: () -> some View) -> some View { safeAreaInset(edge: .bottom, spacing: 0) { bar() } }

    /// Wichtigster Handgriff einer langen Liste, immer in Reichweite des Daumens
    func floatingAction(_ title: String, icon: String, isShown: Bool, action: @escaping @MainActor () -> Void) -> some View {
        bottomBar {
            if isShown {
                Button(title, icon: icon, action: action).buttonStyle(ActionStyle(tone: .good, look: .solid)).controlSize(.large).accessibilityIdentifier("floatingAction")
                    .padding(.horizontal, 12).padding(.vertical, 8).background(Theme.panel).overlay(alignment: .top) { Theme.line.frame(height: 1) }
            }
        }
    }

    /// Blatt mit Abbrechen und Sichern
    func sheetActions(_ title: String, confirm: String = L("action.save"), tone: Tone = .good, isBusy: Bool = false, isValid: Bool = true, action: @escaping @MainActor () async -> Void) -> some View { modifier(SheetActions(title: title, confirm: confirm, tone: tone, isBusy: isBusy, isValid: isValid, action: action)) }
}

struct SearchField: View {
    @FocusState private var hasFocus: Bool
    @Binding var text: String
    let prompt: String
    var body: some View {
        HStack(spacing: 8) {
            Symbol("magnifyingglass").foregroundStyle(Theme.muted)
            TextField(prompt, text: $text).textFieldStyle(.plain).font(.nx(.body)).foregroundStyle(Theme.ink).focused($hasFocus).autocorrectionDisabled().textInputAutocapitalization(.never).submitLabel(.search)
            if !text.isEmpty { Button { text = "" } label: { Symbol("xmark", size: 18).foregroundStyle(Theme.muted).padding(6).contentShape(Rectangle()) }.buttonStyle(.plain).accessibilityLabel(L("action.clear")) }
        }
        .fieldFrame()
        .onTapGesture { hasFocus = true }
    }
}

private struct SheetActions: ViewModifier {
    @Environment(\.dismiss) private var dismiss
    @Environment(AppModel.self) private var model
    @State private var isRunning = false
    let title: String
    let confirm: String
    let tone: Tone
    let isBusy: Bool
    let isValid: Bool
    let action: @MainActor () async -> Void

    func body(content: Content) -> some View {
        NavigationStack {
            VStack(spacing: 0) {
                HStack(spacing: 12) {
                    Text(title).font(.nx(.headline, .semibold)).lineLimit(2).minimumScaleFactor(0.8).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                    Button(L("action.cancel")) { model.notice = nil; dismiss() }.buttonStyle(HeaderButtonStyle()).layoutPriority(1).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    Button(confirm) {
                        isRunning = true
                        Task { await action(); isRunning = false }
                    }
                    .buttonStyle(HeaderButtonStyle(tone: tone)).disabled(isRunning || isBusy || !isValid).layoutPriority(1).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                }
                .foregroundStyle(Theme.title)
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background { Theme.head.ignoresSafeArea(edges: [.top, .horizontal]) }
                .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                .accessibilityElement(children: .contain).accessibilityIdentifier("header.\(title)")
                Theme.line.frame(height: 1)
                if let notice = model.notice { NoticeStrip(notice: notice) }
                // Lange Formulare: Blättern gibt den Platz der Tastatur frei
                content.scrollDismissesKeyboard(.immediately).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .background(Theme.page)
            .toolbar(.hidden, for: .navigationBar)
        }
        .interactiveDismissDisabled(isRunning)
        .presentationCornerRadius(10)
    }
}

/// Ohne Kopfzeile des Systems schaltet iOS auch das Wischen vom Rand ab. Hier kommt es zurück.
private struct SwipeBack: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> UIViewController { Holder() }
    func updateUIViewController(_ controller: UIViewController, context: Context) {}

    private final class Holder: UIViewController, UIGestureRecognizerDelegate {
        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            guard let gesture = navigationController?.interactivePopGestureRecognizer else { return }
            gesture.delegate = self
            gesture.isEnabled = true
        }
        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool { (navigationController?.viewControllers.count ?? 0) > 1 }
    }
}
