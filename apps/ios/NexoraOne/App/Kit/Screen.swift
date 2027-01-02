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

/// Aussehen des Seitenkopfs
enum ScreenLook {
    /// Glas über dem Inhalt
    case glass
    /// Dunkelblau mit Ringen, für Belege
    case document
}

private struct Screen<Actions: View>: ViewModifier {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.isPresented) private var isPresented
    @Environment(\.verticalSizeClass) private var height
    @Environment(\.tabSpace) private var tabSpace
    @Environment(AppModel.self) private var model: AppModel?
    let title: String
    let detail: String
    let leading: Leading
    let look: ScreenLook
    var titleLines = 2
    let actions: Actions

    func body(content: Content) -> some View {
        content.frame(maxWidth: .infinity, maxHeight: .infinity)
            // Platz für die schwebende Leiste der Bereiche
            .safeAreaInset(edge: .bottom, spacing: 0) { Color.clear.frame(height: tabSpace).accessibilityHidden(true) }
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                    header
                    if let notice = model?.notice { NoticeStrip(notice: notice) }
                }
            }
            .background(Theme.page)
            .background(SwipeBack())
            .toolbar(.hidden, for: .navigationBar, .tabBar)
            .statusBar(isLight: look == .document)
    }

    private var header: some View {
        HStack(spacing: 10) {
            Group {
                switch leading {
                case .back: if isPresented { BackButton { dismiss() } }
                case .none: EmptyView()
                case .cancel: Button(L("action.cancel")) { model?.notice = nil; dismiss() }.buttonStyle(HeaderButtonStyle())
                case .close(let close): Button(L("action.cancel")) { close() }.buttonStyle(HeaderButtonStyle())
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            HeaderTitle(title: title, detail: detail, lines: titleLines, isPlain: look == .document)
            HStack(spacing: 10) { actions }.labelStyle(HeaderLabelStyle()).buttonStyle(GlassButtonStyle()).dynamicTypeSize(...DynamicTypeSize.xxxLarge).layoutPriority(1)
        }
        .environment(\.glassTone, look == .document ? .dark : .light)
        .padding(.horizontal, Theme.gap).padding(.top, height == .compact ? 4 : 2).padding(.bottom, look == .document ? 12 : 8)
        .background {
            if look == .document { Rings(right: 60, top: 64).ignoresSafeArea(edges: [.top, .horizontal]) }
            else { StatusBarShade() }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("header.\(title)")
    }
}

/// Zurück, als Glasknopf
struct BackButton: View {
    let action: @MainActor () -> Void
    var body: some View { Button(action: action) { Symbol("chevron.left") }.buttonStyle(GlassButtonStyle()).accessibilityLabel(L("action.back")).accessibilityIdentifier("back") }
}

/// Titel mit Zusatz auf einer Glasplatte; im dunkelblauen Kopf steht er frei.
private struct HeaderTitle: View {
    let title: String, detail: String
    var lines = 2
    var isPlain = false
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title).font(.nx(.title3, .bold)).tracking(-0.4).monospacedDigit().lineLimit(lines).minimumScaleFactor(0.75).foregroundStyle(isPlain ? Theme.title : Theme.ink).accessibilityAddTraits(.isHeader)
            if !detail.isEmpty { Text(detail).font(.nx(.footnote)).foregroundStyle(isPlain ? Theme.titleMuted : Theme.soft).lineLimit(1) }
        }
        .padding(.horizontal, isPlain ? 4 : 16).padding(.vertical, 5).frame(minHeight: Theme.button)
        .modifier(OptionalGlass(isOn: !isPlain))
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    private struct OptionalGlass: ViewModifier {
        let isOn: Bool
        func body(content: Content) -> some View { if isOn { content.glass(14) } else { content } }
    }
}

/// Hält Uhrzeit und Empfang lesbar, wenn Inhalte darunter durchlaufen
struct StatusBarShade: View {
    var body: some View { VStack(spacing: 0) { Color.clear.frame(height: 0).background(Theme.page.opacity(0.96), ignoresSafeAreaEdges: .top); Spacer(minLength: 0) } }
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
        .background(Theme.alarm, in: .rect(cornerRadius: Theme.corner, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: Theme.corner, style: .continuous).strokeBorder(Theme.bad, lineWidth: 1).allowsHitTesting(false) }
        .padding(.horizontal, Theme.gap).padding(.vertical, 6)
        .onAppear { UIAccessibility.post(notification: .announcement, argument: notice.text) }
    }
}

extension View {
    /// Eigene Kopfzeile der App. Knöpfe in `actions` erscheinen als Symbol mit vorgelesener Bezeichnung.
    func screen(_ title: String, detail: String = "", leading: Leading = .back, look: ScreenLook = .glass, titleLines: Int = 2, @ViewBuilder actions: () -> some View = { EmptyView() }) -> some View { modifier(Screen(title: title, detail: detail, leading: leading, look: look, titleLines: titleLines, actions: actions())) }

    /// Suchfeld über einer Liste
    func search(_ text: Binding<String>, prompt: String) -> some View {
        VStack(spacing: 0) {
            SearchField(text: text, prompt: prompt).padding(.horizontal, Theme.gap).padding(.vertical, 6)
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
                    .shadow(color: .black.opacity(0.18), radius: 12, y: 6)
                    .padding(.horizontal, Theme.gap).padding(.vertical, 8)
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
            // Lange Formulare: Blättern gibt den Platz der Tastatur frei
            content.scrollDismissesKeyboard(.immediately).frame(maxWidth: .infinity, maxHeight: .infinity)
                .safeAreaInset(edge: .top, spacing: 0) {
                    VStack(spacing: 0) {
                        HStack(spacing: 10) {
                            Text(title).font(.nx(.title3, .bold)).tracking(-0.4).lineLimit(2).minimumScaleFactor(0.7).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                            Button(L("action.cancel")) { model.notice = nil; dismiss() }.buttonStyle(HeaderButtonStyle()).layoutPriority(1).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                            Button(confirm) {
                                isRunning = true
                                Task { await action(); isRunning = false }
                            }
                            .buttonStyle(HeaderButtonStyle(tone: tone)).disabled(isRunning || isBusy || !isValid).layoutPriority(1).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        }
                        .foregroundStyle(Theme.ink)
                        .padding(.horizontal, Theme.gap).padding(.top, 14).padding(.bottom, 8)
                        .background { Theme.page.opacity(0.94).ignoresSafeArea(edges: [.top, .horizontal]) }
                        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                        .accessibilityElement(children: .contain).accessibilityIdentifier("header.\(title)")
                        if let notice = model.notice { NoticeStrip(notice: notice) }
                    }
                }
                .background(Theme.page)
                .toolbar(.hidden, for: .navigationBar)
        }
        .environment(\.tabSpace, 0)
        .interactiveDismissDisabled(isRunning)
        .presentationCornerRadius(Theme.panelCorner)
    }
}

/// Ohne Kopfzeile des Systems schaltet iOS auch das Wischen vom Rand ab. Hier kommt es zurück.
struct SwipeBack: UIViewControllerRepresentable {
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
