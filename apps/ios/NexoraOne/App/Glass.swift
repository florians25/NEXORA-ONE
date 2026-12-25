import SwiftUI

/// Liquid Glass ab iOS 26; darunter das bisherige Aussehen. Glas bekommt nur, was über dem Inhalt schwebt
/// (Leisten, Meldungen, Scan-Knopf, Timer). Listen, Formulare und Knöpfe darin bleiben ohne Glas.
extension View {
    /// Vor iOS 26 bleibt die Reiterleiste neben der Suche sonst durchsichtig. Ab iOS 26 würde die Fläche das Glas verdecken.
    @ViewBuilder func solidTabBar() -> some View {
        if #available(iOS 26, *) { self } else { toolbarBackground(.visible, for: .tabBar) }
    }

    /// Bestätigen in der Kopfzeile: ab iOS 26 gefüllt mit weißer Schrift, in beiden Darstellungen gleich gut lesbar
    @ViewBuilder func confirmStyle() -> some View {
        if #available(iOS 26, *) { buttonStyle(.glassProminent).tint(Theme.fill) } else { self }
    }

    /// Seiten eines PDF laufen unter den Leisten durch; PDFKit hält Anfang und Ende selbst frei.
    @ViewBuilder func underBars() -> some View {
        if #available(iOS 26, *) { ignoresSafeArea(.container, edges: .bottom) } else { self }
    }

    /// Schwebende Tafel mit eigenem Inhalt
    @ViewBuilder func glassPanel() -> some View {
        if #available(iOS 26, *) { glassEffect(.regular, in: .rect(cornerRadius: 26)).padding(.horizontal, 12).padding(.vertical, 6) } else { background(.regularMaterial) }
    }

    /// Leiste am unteren Rand. Ab iOS 26 blendet das System den Inhalt darunter weich aus.
    @ViewBuilder func bottomBar(@ViewBuilder _ bar: () -> some View) -> some View {
        if #available(iOS 26, *) { safeAreaBar(edge: .bottom, spacing: 0) { bar() } } else { safeAreaInset(edge: .bottom, spacing: 0) { bar() } }
    }

    /// Wichtigster Handgriff einer langen Liste, immer in Reichweite des Daumens
    func floatingAction(_ title: String, systemImage: String, isShown: Bool, action: @escaping @MainActor () -> Void) -> some View {
        bottomBar {
            if isShown {
                Button(action: action) { Label(title, systemImage: systemImage).labelStyle(.compact).frame(maxWidth: .infinity) }
                    .modifier(FloatingButton())
                    .accessibilityIdentifier("floatingAction")
            }
        }
    }

    /// Laufender Timer über den Reitern; die Reiterleiste macht beim Lesen Platz.
    @ViewBuilder func timerAccessory(isShown: Bool, @ViewBuilder _ content: () -> some View) -> some View {
        if #available(iOS 26.1, *) { tabBarMinimizeBehavior(.onScrollDown).tabViewBottomAccessory(isEnabled: isShown) { content() } }
        else if #available(iOS 26, *) { tabBarMinimizeBehavior(.onScrollDown) }
        else { self }
    }
}

private struct FloatingButton: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.buttonStyle(.glassProminent).tint(Theme.fill).controlSize(.large).padding(.horizontal, 20).padding(.vertical, 8)
        } else {
            content.prominent().controlSize(.large).padding(.horizontal).padding(.vertical, 10).background(.bar)
        }
    }
}
