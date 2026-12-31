import SwiftUI

/// Bedeutung eines Knopfs oder einer Anzeige. Dieselbe Farbe steht überall für dasselbe:
/// Kräftiges Blau bestätigt und startet, helleres Blau öffnet und erfasst, Cyanblau scannt und sucht, Indigo zeigt Belege, Blaugrau ist Nebensache. Rot löscht und beendet, Orange unterbricht.
enum Tone: Hashable, Sendable {
    case primary, good, bad, wait, scan, paper, neutral

    /// Fläche hinter weißer Schrift, in beiden Darstellungen dunkel genug
    var fill: Color {
        switch self {
        case .primary: Theme.color(0x2A69DE, dark: 0x2E67D6)
        case .good: Theme.color(0x1149B8, dark: 0x1D58CC)
        case .bad: Theme.color(0xB3261E, dark: 0xBF2F27)
        case .wait: Theme.color(0x9A5700, dark: 0x9A5700)
        case .scan: Theme.color(0x0A6B9B, dark: 0x0D6F9F)
        case .paper: Theme.color(0x4452BF, dark: 0x4F5DCB)
        case .neutral: Theme.color(0x456084, dark: 0x456084)
        }
    }
    /// Schrift und Symbole auf hellem beziehungsweise dunklem Grund
    var ink: Color {
        switch self {
        case .primary: Theme.accent
        case .good: Theme.color(0x1149B8, dark: 0x85B2FF)
        case .bad: Theme.bad
        case .wait: Theme.wait
        case .scan: Theme.color(0x0A6B9B, dark: 0x6CC5F2)
        case .paper: Theme.color(0x4452BF, dark: 0xA6B0FF)
        case .neutral: Theme.muted
        }
    }
}

/// Knopf der App: gefüllt für den nächsten Schritt, umrandet für alles daneben
struct ActionStyle: ButtonStyle {
    enum Look { case solid, soft }
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.controlSize) private var size
    var tone = Tone.primary
    @Environment(\.fillsRow) private var fillsRow
    var look = Look.soft
    var isWide = true

    func makeBody(configuration: Configuration) -> some View {
        let tone = configuration.role == .destructive ? .bad : tone, isLarge = size == .large
        configuration.label
            .labelStyle(.compact)
            .font(.nx(isLarge ? .headline : .subheadline, .semibold))
            .multilineTextAlignment(.center)
            .foregroundStyle(!isEnabled ? Theme.muted : look == .solid ? Color.white : tone.ink)
            .padding(.horizontal, 12).padding(.vertical, isLarge ? 12 : 9)
            .frame(maxWidth: isWide ? .infinity : nil, minHeight: isLarge ? 52 : 44, maxHeight: fillsRow ? .infinity : nil)
            .background(!isEnabled ? Theme.strip : look == .solid ? tone.fill : Theme.panel, in: .rect(cornerRadius: Theme.corner))
            .overlay { RoundedRectangle(cornerRadius: Theme.corner).strokeBorder(isEnabled ? Theme.edge : Theme.line, lineWidth: look == .solid && isEnabled ? 0 : 1) }
            .overlay { if configuration.isPressed { RoundedRectangle(cornerRadius: Theme.corner).fill(Color.black.opacity(0.18)) } }
            .contentShape(Rectangle())
    }
}

/// Zeile, die etwas öffnet: ganze Breite, Pfeil am Ende
struct RowStyle: ButtonStyle {
    var showsArrow = true
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 10) {
            configuration.label.frame(maxWidth: .infinity, alignment: .leading)
            if showsArrow { Symbol("chevron.right", size: 16).foregroundStyle(Theme.muted) }
        }
        .foregroundStyle(Theme.ink)
        .frame(minHeight: 28)
        .contentShape(Rectangle())
        .background { if configuration.isPressed { Theme.accent.opacity(0.14).padding(.horizontal, -12).padding(.vertical, -9) } }
    }
}

/// Knopf in der Kopfzeile
struct HeaderButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    var tone: Tone?
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.nx(.subheadline, .semibold))
            .lineLimit(1).minimumScaleFactor(0.8)
            .foregroundStyle(!isEnabled ? Theme.muted : tone == nil ? Theme.title : Color.white)
            .padding(.horizontal, 11)
            .frame(minWidth: 44, minHeight: 40)
            .background(isEnabled ? tone?.fill ?? Theme.marked : Theme.marked.opacity(0.5), in: .rect(cornerRadius: Theme.corner))
            .opacity(configuration.isPressed ? 0.7 : 1)
            .contentShape(Rectangle())
            // Nur mit Symbol hielte VoiceOver den Knopf für ein Bild
            .accessibilityRemoveTraits(.isImage)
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
            .background(Theme.panel)
            .presentationDetents([.height(height + 8)])
            .presentationCornerRadius(Theme.corner * 2)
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
            .background(isEnabled ? tone.ink.opacity(configuration.isPressed ? 0.3 : 0.1) : Theme.strip, in: .rect(cornerRadius: Theme.corner))
            .contentShape(Rectangle())
    }
}
extension View { func iconAct(_ tone: Tone = .primary) -> some View { buttonStyle(IconStyle(tone: tone)) } }

/// Verweis in einer Liste
struct PushLink<Destination: View, Label: View>: View {
    @ViewBuilder let destination: Destination
    @ViewBuilder let label: Label
    var body: some View { NavigationLink { destination } label: { label }.buttonStyle(RowStyle()) }
}
extension PushLink where Label == Text {
    init(_ title: String, @ViewBuilder destination: () -> Destination) { self.init(destination: destination) { Text(title) } }
}
