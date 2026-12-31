import SwiftUI

/// Kopf eines Belegs: Bezeichnung, Status und die wichtigsten Angaben auf einen Blick
struct DocumentHead<Chips: View, Facts: View>: View {
    let title: String
    @ViewBuilder let chips: Chips
    @ViewBuilder let facts: Facts
    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.nx(.headline, .semibold)).fixedSize(horizontal: false, vertical: true)
                HStack(alignment: .firstTextBaseline, spacing: 16) { chips }
            }
            FactGrid { facts }
        }
    }
}

/// Kopfdaten: Bezeichnung links, Wert daneben, Zeile für Zeile; auf breiten Bildschirmen in mehreren Spalten
struct FactGrid<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        Group(subviews: content) { facts in
            if !facts.isEmpty { LazyVGrid(columns: [GridItem(.adaptive(minimum: 270), spacing: 20, alignment: .topLeading)], alignment: .leading, spacing: 5) { ForEach(facts) { $0 } } }
        }
        .labeledContentStyle(HeadFactStyle())
    }
}
private struct HeadFactStyle: LabeledContentStyle {
    @Environment(\.dynamicTypeSize) private var typeSize
    func makeBody(configuration: Configuration) -> some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 1)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 10))
        layout {
            configuration.label.font(.nx(.footnote)).foregroundStyle(Theme.muted).frame(width: typeSize.isAccessibilitySize ? nil : 118, alignment: .leading)
            configuration.content.font(.nx(.footnote, .medium)).foregroundStyle(Theme.ink).frame(maxWidth: .infinity, alignment: .leading)
        }
        .multilineTextAlignment(.leading)
        .accessibilityElement(children: .combine)
    }
}

/// Spaltenköpfe über Positionen
struct LineHead: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        if !typeSize.isAccessibilitySize {
            HStack(spacing: 10) {
                Text(L("line.position")).frame(width: 28, alignment: .leading)
                Text(L("line.name")).frame(maxWidth: .infinity, alignment: .leading)
                Text(L("material.quantity")).frame(width: 86, alignment: .trailing)
            }
            .font(.nx(.caption, .semibold)).foregroundStyle(Theme.muted).accessibilityHidden(true)
        }
    }
}

/// Eine Position: Nummer, Bezeichnung mit Einzelheiten darunter, Menge rechts
struct Line<Extra: View>: View {
    let number: Int
    let name: String
    let detail: String
    let quantity: String
    let extra: Extra
    init(_ number: Int, _ name: String, detail: String = "", quantity: String, @ViewBuilder extra: () -> Extra = { EmptyView() }) { (self.number, self.name, self.detail, self.quantity, self.extra) = (number, name, detail, quantity, extra()) }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) { row; Group(subviews: extra) { parts in if !parts.isEmpty { VStack(alignment: .leading, spacing: 6) { parts }.padding(.leading, 38) } } }
    }
    private var row: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("\(number)").font(.nx(.subheadline)).monospacedDigit().foregroundStyle(Theme.muted).frame(minWidth: 28, alignment: .leading).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(.nx(.subheadline, .medium))
                if !detail.isEmpty { Text(detail).font(.nx(.caption)).foregroundStyle(Theme.muted) }
            }
            .accessibilityElement(children: .combine)
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(quantity).font(.nx(.subheadline, .medium)).monospacedDigit().multilineTextAlignment(.trailing).frame(minWidth: 70, alignment: .trailing)
        }
    }
}

/// Zeile einer Liste: Nummer und Status oben, darunter Bezeichnung und Einzelheiten
struct ListLine<Status: View, Extra: View>: View {
    let number: String
    let title: String
    let detail: String
    let status: Status
    let extra: Extra
    init(number: String, title: String, detail: String = "", @ViewBuilder status: () -> Status, @ViewBuilder extra: () -> Extra = { EmptyView() }) { (self.number, self.title, self.detail, self.status, self.extra) = (number, title, detail, status(), extra()) }
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 14) {
                Text(number).font(.nx(.caption, .semibold)).monospacedDigit().foregroundStyle(Theme.accent)
                Spacer(minLength: 0)
                status
            }
            Text(title).font(.nx(.subheadline, .semibold)).lineLimit(2)
            if !detail.isEmpty { Text(detail).font(.nx(.caption)).foregroundStyle(Theme.muted).lineLimit(2) }
            extra
        }
        .accessibilityElement(children: .combine)
    }
}

extension View {
    /// Knopf der Funktionsleiste
    func function(_ tone: Tone = .primary) -> some View { buttonStyle(FunctionStyle(tone: tone)) }
}

/// Grüner Abschluss in der Kopfzeile
struct DoneButton: View {
    @Environment(\.dismiss) private var dismiss
    var body: some View { Button(L("action.done")) { dismiss() }.buttonStyle(HeaderButtonStyle(tone: .good)) }
}

/// Anzahl neben einer Überschrift
struct CountBadge: View {
    let count: Int
    var body: some View { Text("\(count)").font(.nx(.caption, .semibold)).monospacedDigit().foregroundStyle(Theme.muted).padding(.horizontal, 6).frame(minHeight: 18).background(Theme.page, in: .rect(cornerRadius: Theme.corner)) }
}

/// Kartentitel mit Anzahl
struct CountedTitle: View {
    let title: String
    let count: Int
    init(_ title: String, _ count: Int) { (self.title, self.count) = (title, count) }
    var body: some View { HStack(spacing: 8) { Text(title); if count > 0 { CountBadge(count: count) }; Spacer(minLength: 0) } }
}

/// Knopf der Funktionsleiste, der eine Seite öffnet
struct FunctionLink: View {
    let route: Route, title: String, icon: String, tone: Tone
    init(_ route: Route, title: String, icon: String, tone: Tone) { (self.route, self.title, self.icon, self.tone) = (route, title, icon, tone) }
    var body: some View { NavigationLink { RouteView(route: route) } label: { Label(title, icon: icon) }.function(tone) }
}
