import SwiftUI

extension EnvironmentValues {
    /// Breite Seite (iPad)
    @Entry var isInset = false
}

/// Seite aus Karten. In voller Breite (iPad) stehen sie auf Wunsch in zwei Spalten.
struct Page<Content: View>: View {
    @State private var width: CGFloat = 0
    var isWide = false
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            Group {
                if isWide, width >= 820 {
                    Group(subviews: content) { cards in
                        HStack(alignment: .top, spacing: 14) {
                            ForEach(0..<2, id: \.self) { column in
                                VStack(spacing: 14) { ForEach(Array(cards.enumerated()).filter { $0.offset % 2 == column }, id: \.element.id) { $0.element } }.frame(maxWidth: .infinity)
                            }
                        }
                    }
                } else { VStack(spacing: 14) { content }.frame(maxWidth: 900) }
            }
            .environment(\.isInset, width >= 600)
            .padding(.horizontal, Theme.gap).padding(.top, 6).padding(.bottom, 16)
            .frame(maxWidth: .infinity)
        }
        .kitStyles()
        .background(Theme.page)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }
}

extension View {
    /// Aussehen aller Bedienelemente innerhalb einer Seite
    func kitStyles() -> some View {
        font(.nx(.body)).foregroundStyle(Theme.ink)
            .buttonStyle(ActionStyle()).labelStyle(RowLabelStyle()).toggleStyle(KitToggleStyle()).labeledContentStyle(FactStyle())
            .textFieldStyle(KitTextFieldStyle()).progressViewStyle(KitProgressStyle()).disclosureGroupStyle(KitDisclosureStyle())
    }
}

/// Überschrift über einer weißen Karte
struct SectionTitle<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        HStack { content }.font(.nx(.headline, .bold)).foregroundStyle(Theme.ink)
            .frame(maxWidth: .infinity, minHeight: 22, alignment: .leading)
            .padding(.horizontal, 4).padding(.top, 6)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Weiße Karte mit Überschrift darüber: Zeilen durch Linien getrennt, aufeinanderfolgende Knöpfe nebeneinander
struct Card<Content: View, Header: View, Footer: View>: View {
    @ViewBuilder let content: Content
    @ViewBuilder let header: Header
    @ViewBuilder let footer: Footer

    var body: some View {
        Group(subviews: content) { rows in
            if !rows.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Group(subviews: header) { titles in if !titles.isEmpty { SectionTitle { titles } } }
                    CardRows(rows: rows)
                        .background(Theme.panel)
                        .clipShape(.rect(cornerRadius: Theme.corner, style: .continuous))
                    Group(subviews: footer) { notes in
                        if !notes.isEmpty { VStack(alignment: .leading, spacing: 4) { notes }.font(.nx(.footnote)).foregroundStyle(Theme.muted).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4) }
                    }
                }
            }
        }
    }
}

extension Card where Header == EmptyView, Footer == EmptyView {
    init(@ViewBuilder content: () -> Content) { self.init(content: content, header: { EmptyView() }, footer: { EmptyView() }) }
}
extension Card where Header == Text, Footer == EmptyView {
    init(_ title: String, @ViewBuilder content: () -> Content) { self.init(content: content, header: { Text(title) }, footer: { EmptyView() }) }
}
extension Card where Header == EmptyView {
    init(@ViewBuilder content: () -> Content, @ViewBuilder footer: () -> Footer) { self.init(content: content, header: { EmptyView() }, footer: footer) }
}
extension Card where Footer == EmptyView {
    init(@ViewBuilder content: () -> Content, @ViewBuilder header: () -> Header) { self.init(content: content, header: header, footer: { EmptyView() }) }
}

private struct CardRows: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let rows: SubviewsCollection
    private struct Run: Identifiable { let id: Int; let isActions: Bool; var rows: [Subview] }

    var body: some View {
        // Lange Listen entstehen erst beim Blättern
        if rows.count > 40 { LazyVStack(spacing: 0) { runs } } else { VStack(spacing: 0) { runs } }
    }
    private var runs: some View {
        let runs = grouped
        return ForEach(runs) { run in
            if run.id > 0 { HairLine() }
            if run.isActions {
                VStack(spacing: 8) {
                    ForEach(pairs(run.rows), id: \.first!.id) { pair in HStack(spacing: 8) { ForEach(pair) { $0 } }.fixedSize(horizontal: false, vertical: true) }
                        .environment(\.fillsRow, true)
                }
                .padding(.horizontal, 12).padding(.vertical, 12)
            } else { ForEach(run.rows) { $0.frame(maxWidth: .infinity, minHeight: 22, alignment: .leading).padding(.horizontal, 16).padding(.vertical, 11) } }
        }
    }
    private var grouped: [Run] {
        var out: [Run] = []
        for row in rows {
            if row.containerValues.isAction, let last = out.indices.last, out[last].isActions { out[last].rows.append(row) }
            else { out.append(Run(id: out.count, isActions: row.containerValues.isAction, rows: [row])) }
        }
        return out
    }
    private func pairs(_ rows: [Subview]) -> [[Subview]] {
        let width = typeSize.isAccessibilitySize ? 1 : 2
        return stride(from: 0, to: rows.count, by: width).map { Array(rows[$0..<min($0 + width, rows.count)]) }
    }
}

/// Feine Trennlinie
struct HairLine: View { var body: some View { Theme.line.frame(height: 1).accessibilityHidden(true) } }

/// Bezeichnung links, Wert rechts
struct FactStyle: LabeledContentStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            configuration.label.font(.nx(.subheadline)).foregroundStyle(Theme.muted)
            Spacer(minLength: 0)
            configuration.content.font(.nx(.subheadline)).monospacedDigit().foregroundStyle(Theme.ink).multilineTextAlignment(.trailing).layoutPriority(1)
        }
    }
}

struct KitProgressStyle: ProgressViewStyle {
    func makeBody(configuration: Configuration) -> some View {
        if let done = configuration.fractionCompleted {
            VStack(alignment: .leading, spacing: 5) {
                configuration.label.foregroundStyle(Theme.muted)
                GeometryReader { g in
                    ZStack(alignment: .leading) { Theme.line; Tone.primary.fill.frame(width: g.size.width * min(max(done, 0), 1)) }
                }
                .frame(height: 4)
            }
        } else { ProgressView().progressViewStyle(.circular).tint(Theme.accent) }
    }
}

struct KitDisclosureStyle: DisclosureGroupStyle {
    func makeBody(configuration: Configuration) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Button { configuration.isExpanded.toggle() } label: {
                HStack { configuration.label.font(.nx(.subheadline, .semibold)); Spacer(); Symbol(configuration.isExpanded ? "chevron.up" : "chevron.down", size: 16).foregroundStyle(Theme.accent) }.frame(minHeight: 28).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if configuration.isExpanded { VStack(alignment: .leading, spacing: 10) { configuration.content }.frame(maxWidth: .infinity, alignment: .leading) }
        }
    }
}

/// Seite oder Bereich ohne Inhalt
struct EmptyNote<Actions: View>: View {
    let title: String, icon: String, text: String
    let actions: Actions
    init(_ title: String, icon: String, text: String = "", @ViewBuilder actions: () -> Actions = { EmptyView() }) { (self.title, self.icon, self.text, self.actions) = (title, icon, text, actions()) }
    var body: some View {
        VStack(spacing: 12) {
            Symbol(icon, size: 24).foregroundStyle(Theme.muted)
            Text(title).font(.nx(.headline)).multilineTextAlignment(.center)
            if !text.isEmpty { Text(text).font(.nx(.subheadline)).foregroundStyle(Theme.muted).multilineTextAlignment(.center) }
            actions
        }
        .foregroundStyle(Theme.ink)
        .frame(maxWidth: 420).padding(24).frame(maxWidth: .infinity)
    }
}

/// Umschalter zwischen den Bereichen eines Belegs
struct SectionTabs<Value: Hashable>: View {
    @Binding var selection: Value
    let tabs: [(value: Value, title: String)]
    var counts: [Value: Int] = [:]
    /// Rechts stehen noch Bereiche, die nicht ins Bild passen
    @State private var hasMore = false
    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 4) {
                    ForEach(tabs, id: \.value) { tab in
                        let isOn = tab.value == selection
                        Button { selection = tab.value } label: {
                            HStack(spacing: 6) {
                                Text(tab.title).font(.nx(.subheadline, .semibold)).foregroundStyle(isOn ? Theme.accent : Theme.ink).lineLimit(1)
                                if let count = counts[tab.value], count > 0 { CountBadge(count: count) }
                            }
                                .padding(.horizontal, 14).frame(minHeight: 44)
                                .background(isOn ? Theme.chosen : Color.clear, in: .rect(cornerRadius: Theme.corner, style: .continuous))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityAddTraits(isOn ? .isSelected : []).accessibilityIdentifier("section.\(tab.title)").id(tab.value)
                    }
                }
                .padding(4)
            }
            .onChange(of: selection) { _, new in withAnimation { proxy.scrollTo(new, anchor: .center) } }
            .onScrollGeometryChange(for: Bool.self) { $0.contentSize.width - $0.visibleRect.maxX > 8 } action: { _, new in hasMore = new }
            .overlay(alignment: .trailing) {
                if hasMore {
                    Button { if let last = tabs.last { withAnimation { proxy.scrollTo(last.value, anchor: .trailing) } } } label: {
                        Symbol("chevron.right", size: 18).foregroundStyle(Theme.accent).frame(width: 40).frame(maxHeight: .infinity)
                            .background(Theme.panel).overlay(alignment: .leading) { Theme.line.frame(width: 1) }.contentShape(Rectangle())
                    }
                    // Vorlesen blättert von selbst; der Knopf wäre dort nur ein Umweg
                    .buttonStyle(.plain).accessibilityHidden(true)
                }
            }
        }
        .background(Theme.panel, in: .rect(cornerRadius: Theme.barCorner, style: .continuous))
        .clipShape(.rect(cornerRadius: Theme.barCorner, style: .continuous))
        .padding(.horizontal, Theme.gap).padding(.vertical, 6)
    }
}

/// Funktionsleiste unter der Kopfzeile: die häufigsten Handgriffe einer Seite, aus jedem Bereich erreichbar.
/// Eine durchgehende weiße Karte mit Trennlinien, keine einzelnen Kacheln.
struct FunctionBar<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        Group(subviews: content) { keys in
            HStack(spacing: 0) {
                ForEach(keys) { key in
                    if key.id != keys.first?.id { Theme.line.frame(width: 1).padding(.vertical, 8) }
                    key
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity)
        .background(Theme.panel)
        .clipShape(.rect(cornerRadius: Theme.corner, style: .continuous))
        .padding(.horizontal, Theme.gap).padding(.vertical, 6)
    }
}
/// Taste der Funktionsleiste: Symbol in Blau, Text darunter
struct FunctionStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    let tone: Tone
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.labelStyle(FunctionLabelStyle(icon: !isEnabled ? Theme.muted : tone == .neutral ? Theme.accent : tone.ink))
            .foregroundStyle(isEnabled ? Theme.ink : Theme.muted)
            .padding(.horizontal, 4).padding(.vertical, 7).frame(maxWidth: .infinity, minHeight: 52, maxHeight: .infinity)
            .background(configuration.isPressed ? Theme.marked : Color.clear)
            .contentShape(Rectangle())
    }
}
private struct FunctionLabelStyle: LabelStyle {
    let icon: Color
    func makeBody(configuration: Configuration) -> some View {
        VStack(spacing: 3) {
            configuration.icon.foregroundStyle(icon).accessibilityHidden(true)
            configuration.title.font(.nx(.footnote, .medium)).lineLimit(1).minimumScaleFactor(0.7)
        }
        .environment(\.symbolSize, 21)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }
}
