import SwiftUI

/// Bedeutung eines Knopfs oder einer Anzeige. Dieselbe Farbe steht überall für dasselbe:
/// Blau handelt, Schiefer ist die zweite Möglichkeit daneben, Rot löscht und beendet, Orange unterbricht.
enum Tone: Hashable, Sendable {
    case primary, good, bad, wait, scan, paper, neutral

    /// Fläche hinter weißer Schrift, in beiden Darstellungen dunkel genug
    var fill: Color {
        switch self {
        case .primary, .good: Theme.color(0x1352C4, dark: 0x1F5FD0)
        case .bad: Theme.color(0xB3261E, dark: 0xBF2F27)
        case .wait: Theme.color(0x9A5700, dark: 0x9A5700)
        case .scan, .paper, .neutral: Theme.color(0x3D4B60, dark: 0x475569)
        }
    }
    /// Schrift und Symbole auf hellem beziehungsweise dunklem Grund
    var ink: Color {
        switch self {
        case .primary, .good, .scan, .paper: Theme.accent
        case .bad: Theme.bad
        case .wait: Theme.wait
        case .neutral: Theme.ink
        }
    }
}

/// Knopf der App: gefüllt für den nächsten Schritt, still für alles daneben
struct ActionStyle: ButtonStyle {
    enum Look { case solid, soft }
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.controlSize) private var size
    @Environment(\.colorSchemeContrast) private var contrast
    var tone = Tone.primary
    @Environment(\.fillsRow) private var fillsRow
    var look = Look.soft
    var isWide = true

    func makeBody(configuration: Configuration) -> some View {
        let tone = configuration.role == .destructive ? .bad : tone, isLarge = size == .large, isSolid = look == .solid && isEnabled
        let shape = RoundedRectangle(cornerRadius: Theme.corner, style: .continuous)
        configuration.label
            .labelStyle(.compact)
            .font(.nx(isLarge ? .headline : .subheadline, .semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(!isEnabled ? Theme.muted : look == .solid ? Color.white : tone.ink)
            .padding(.horizontal, 12).padding(.vertical, isLarge ? 12 : 9)
            .frame(maxWidth: isWide ? .infinity : nil, minHeight: isLarge ? 50 : 44, maxHeight: fillsRow ? .infinity : nil)
            // Lichtkante oben wie auf Glas
            .background { ZStack { shape.fill(isSolid ? tone.fill : Theme.quiet.opacity(isEnabled ? 1 : 0.6)); if isSolid { TopLight(corner: Theme.corner) } } }
            .overlay { if contrast == .increased { shape.strokeBorder(isSolid ? Theme.ink : Theme.edge, lineWidth: 1) } }
            .overlay { if configuration.isPressed { shape.fill(Color.black.opacity(0.18)) } }
            .contentShape(Rectangle())
    }
}
/// Heller Strich an der Oberkante eines gefüllten Knopfs
struct TopLight: View {
    let corner: CGFloat
    var body: some View {
        RoundedRectangle(cornerRadius: corner, style: .continuous).strokeBorder(Color.white.opacity(0.45), lineWidth: 1)
            .mask(alignment: .top) { Rectangle().frame(height: corner / 2) }
    }
}

/// Zeile, die etwas öffnet: ganze Breite, Pfeil am Ende
struct RowStyle: ButtonStyle {
    var showsArrow = true
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 10) {
            configuration.label.frame(maxWidth: .infinity, alignment: .leading)
            if showsArrow { Symbol("chevron.right", size: 15).foregroundStyle(Theme.muted) }
        }
        .foregroundStyle(Theme.ink)
        .frame(minHeight: 28)
        // Die ganze Zeile samt Rand nimmt den Tipper an
        .contentShape(Rectangle().inset(by: -11))
        .background { if configuration.isPressed { Theme.accent.opacity(0.1).padding(.horizontal, -16).padding(.vertical, -11) } }
    }
}

/// Knopf im Kopf einer Seite: Glas, oder blau gefüllt, was abschließt
struct HeaderButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    var tone: Tone?
    func makeBody(configuration: Configuration) -> some View {
        if let tone {
            configuration.label
                .font(.nx(.subheadline, .semibold)).lineLimit(1).minimumScaleFactor(0.8)
                .foregroundStyle(Color.white.opacity(isEnabled ? 1 : 0.75))
                .padding(.horizontal, 16).frame(minWidth: Theme.button, minHeight: Theme.button)
                .background { ZStack { RoundedRectangle(cornerRadius: Theme.corner, style: .continuous).fill(isEnabled ? tone.fill : Theme.edge); if isEnabled { TopLight(corner: Theme.corner) } } }
                .opacity(configuration.isPressed ? 0.7 : 1)
                .contentShape(Rectangle())
        } else { GlassFace(label: configuration.label, isPressed: configuration.isPressed, ink: Theme.accent) }
    }
}

extension EnvironmentValues {
    /// Nebeneinander stehende Knöpfe sind gleich hoch.
    @Entry var fillsRow = false
}

extension ContainerValues {
    /// Knöpfe einer Karte stehen beieinander statt durch Linien getrennt.
    @Entry var isAction = false
}

extension View {
    func act(_ tone: Tone = .primary, _ look: ActionStyle.Look = .soft) -> some View { buttonStyle(ActionStyle(tone: tone, look: look)).containerValue(\.isAction, true) }
    /// Kleiner Knopf neben Text
    func actInline(_ tone: Tone = .primary, _ look: ActionStyle.Look = .soft) -> some View { buttonStyle(ActionStyle(tone: tone, look: look, isWide: false)) }
    /// Der nächste Schritt
    func prominent(_ tone: Tone = .good) -> some View { act(tone, .solid) }
}

extension Button where Label == SwiftUI.Label<Text, Symbol> {
    init(_ title: String, icon: String, role: ButtonRole? = nil, action: @escaping @MainActor () -> Void) {
        self.init(role: role, action: action) { SwiftUI.Label(title, icon: icon) }
    }
}

// MARK: Rückfragen und Aktionslisten

private struct AskStyle: PrimitiveButtonStyle {
    let choose: (@escaping @MainActor () -> Void) -> Void
    func makeBody(configuration: Configuration) -> some View {
        Button { choose { configuration.trigger() } } label: { configuration.label }
            .buttonStyle(ActionStyle(tone: configuration.role == .destructive ? .bad : configuration.role == .cancel ? .neutral : .primary, look: configuration.role == .cancel ? .soft : .solid))
            .controlSize(.large)
    }
}

private struct Ask<Actions: View, Message: View>: ViewModifier {
    @State private var pending: (@MainActor () -> Void)?
    @State private var height: CGFloat = 260
    let title: String
    @Binding var isPresented: Bool
    let actions: Actions
    let message: Message

    func body(content: Content) -> some View {
        // Erst schließen, dann handeln: So kann die Wahl selbst ein Blatt öffnen
        content.sheet(isPresented: $isPresented, onDismiss: { let run = pending; pending = nil; run?() }) {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(title).font(.nx(.title3, .semibold)).accessibilityAddTraits(.isHeader)
                    message.font(.nx(.subheadline)).foregroundStyle(Theme.muted)
                    VStack(spacing: 10) { actions }.buttonStyle(AskStyle { run in pending = run; isPresented = false }).padding(.top, 4)
                }
                .foregroundStyle(Theme.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
                .accessibilityElement(children: .contain).accessibilityIdentifier("ask")
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .background(Theme.page)
            .presentationDetents([.height(height + 8)])
            .presentationCornerRadius(Theme.panelCorner)
        }
    }
}

extension View {
    /// Rückfrage am unteren Rand. Jede Schaltfläche schließt sie; danach läuft ihre Aktion.
    func ask(_ title: String, isPresented: Binding<Bool>, @ViewBuilder actions: () -> some View, @ViewBuilder message: () -> some View = { EmptyView() }) -> some View {
        modifier(Ask(title: title, isPresented: isPresented, actions: actions(), message: message()))
    }
}

/// Knopf, hinter dem mehrere Möglichkeiten liegen
struct ActionMenu<Actions: View, Label: View>: View {
    @State private var isOpen = false
    let title: String
    @ViewBuilder let actions: Actions
    @ViewBuilder let label: Label
    var body: some View {
        Button { isOpen = true } label: { label }.ask(title, isPresented: $isOpen) { actions; Button(L("action.cancel"), role: .cancel) {} }
    }
}

/// Quadratischer Knopf nur mit Symbol
struct IconStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    let tone: Tone
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(isEnabled ? tone.ink : Theme.muted.opacity(0.6))
            .frame(minWidth: 44, minHeight: 44)
            .background(configuration.isPressed ? Theme.marked : Theme.quiet.opacity(isEnabled ? 1 : 0.5), in: .rect(cornerRadius: Theme.corner, style: .continuous))
            .contentShape(Rectangle())
    }
}
extension View { func iconAct(_ tone: Tone = .primary) -> some View { buttonStyle(IconStyle(tone: tone)) } }

/// Quadratischer weißer Knopf mit blauem Symbol auf einer Glasplatte
struct RaisedIconStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.foregroundStyle(Theme.accent).frame(width: 50, height: 50).raised().opacity(configuration.isPressed ? 0.7 : 1).contentShape(Rectangle())
    }
}

/// Verweis in einer Liste
struct PushLink<Destination: View, Label: View>: View {
    @ViewBuilder let destination: Destination
    @ViewBuilder let label: Label
    var body: some View { NavigationLink { destination } label: { label }.buttonStyle(RowStyle()) }
}
extension PushLink where Label == Text {
    init(_ title: String, @ViewBuilder destination: () -> Destination) { self.init(destination: destination) { Text(title) } }
}
