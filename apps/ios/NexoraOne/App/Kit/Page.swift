import SwiftUI

extension EnvironmentValues {
    /// Karten mit Abstand zum Rand; auf dem iPhone reichen sie über die ganze Breite.
    @Entry var isInset = false
    /// Funktionsleiste mit Symbol über dem Text
    @Entry var isStacked = false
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
                        HStack(alignment: .top, spacing: 12) {
                            ForEach(0..<2, id: \.self) { column in
                                VStack(spacing: 12) { ForEach(Array(cards.enumerated()).filter { $0.offset % 2 == column }, id: \.element.id) { $0.element } }.frame(maxWidth: .infinity)
                            }
                        }
                    }
                } else { VStack(spacing: 8) { content }.frame(maxWidth: 900) }
            }
            // Auf dem iPhone reichen die Blöcke bis an den Rand, der Platz gehört den Daten
            .environment(\.isInset, width >= 600)
            .padding(.horizontal, width >= 600 ? 12 : 0).padding(.vertical, width >= 600 ? 12 : 8)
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

/// Karte mit Titelleiste: Zeilen durch Linien getrennt, aufeinanderfolgende Knöpfe nebeneinander
struct Card<Content: View, Header: View, Footer: View>: View {
    @Environment(\.isInset) private var isInset
    @ViewBuilder let content: Content
    @ViewBuilder let header: Header
    @ViewBuilder let footer: Footer

    var body: some View {
        Group(subviews: content) { rows in
            if !rows.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    VStack(spacing: 0) {
                        Group(subviews: header) { titles in
                            if !titles.isEmpty {
                                HStack { titles }
                                    .font(.nx(.headline, .semibold)).foregroundStyle(Theme.ink)
                                    .frame(maxWidth: .infinity, minHeight: 20, alignment: .leading)
                                    .padding(.horizontal, 12).padding(.top, 12).padding(.bottom, 4)
                                    .accessibilityAddTraits(.isHeader)
                            }
                        }
                        CardRows(rows: rows)
                    }
                    .background(Theme.panel)
                    .clipShape(.rect(cornerRadius: isInset ? Theme.corner : 0))
                    .overlay { RoundedRectangle(cornerRadius: isInset ? Theme.corner : 0).strokeBorder(Theme.line, lineWidth: 1).padding(.horizontal, isInset ? 0 : -1).allowsHitTesting(false) }
                    footer.font(.nx(.caption)).foregroundStyle(Theme.muted).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12)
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
            if run.id > 0 { Theme.line.frame(height: 1) }
            if run.isActions {
                VStack(spacing: 8) {
                    ForEach(pairs(run.rows), id: \.first!.id) { pair in HStack(spacing: 8) { ForEach(pair) { $0 } }.fixedSize(horizontal: false, vertical: true) }
                        .environment(\.fillsRow, true)
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
            } else { ForEach(run.rows) { $0.frame(maxWidth: .infinity, minHeight: 28, alignment: .leading).padding(.horizontal, 12).padding(.vertical, 7) } }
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

/// Bezeichnung links, Wert rechts, wie im Belegkopf eines ERP
struct FactStyle: LabeledContentStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            configuration.label.font(.nx(.subheadline)).foregroundStyle(Theme.muted)
            Spacer(minLength: 0)
            configuration.content.font(.nx(.subheadline, .medium)).foregroundStyle(Theme.ink).multilineTextAlignment(.trailing).layoutPriority(1)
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
    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 0) {
                    ForEach(tabs, id: \.value) { tab in
                        let isOn = tab.value == selection
                        Button { selection = tab.value } label: {
                            HStack(spacing: 6) {
                                Text(tab.title).font(.nx(.subheadline, isOn ? .semibold : .medium)).foregroundStyle(isOn ? Theme.ink : Theme.muted).lineLimit(1)
                                if let count = counts[tab.value], count > 0 { CountBadge(count: count) }
                            }
                                .padding(.horizontal, 12).frame(minHeight: 44)
                                .overlay(alignment: .bottom) { if isOn { Theme.accent.frame(height: 2).padding(.horizontal, 12) } }
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityAddTraits(isOn ? .isSelected : []).accessibilityIdentifier("section.\(tab.title)").id(tab.value)
                    }
                }
            }
            .onChange(of: selection) { _, new in withAnimation { proxy.scrollTo(new, anchor: .center) } }
        }
        .background { Theme.panel.overlay(alignment: .bottom) { Theme.line.frame(height: 1) } }
    }
}

/// Funktionsleiste unter der Kopfzeile: die häufigsten Handgriffe einer Seite, aus jedem Bereich erreichbar
struct FunctionBar<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        Group(subviews: content) { keys in
            // Alle Tasten gleich: Symbol neben dem Text, wenn es für jede reicht, sonst darüber
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { ForEach(keys) { $0 } }
                HStack(spacing: 8) { ForEach(keys) { $0 } }.environment(\.isStacked, true)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity)
        .background(Theme.panel)
    }
}
/// Taste der Funktionsleiste: Farbe im Symbol, der nächste Schritt (Grün) ganz ausgefüllt
struct FunctionStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    let tone: Tone
    func makeBody(configuration: Configuration) -> some View {
        let isFilled = tone == .good && isEnabled
        configuration.label.labelStyle(FunctionLabelStyle(icon: !isEnabled ? Theme.muted : isFilled ? .white : tone.ink))
            .foregroundStyle(!isEnabled ? Theme.muted : isFilled ? Color.white : Theme.ink)
            .padding(.horizontal, 6).frame(maxWidth: .infinity, minHeight: 44, maxHeight: .infinity)
            .background(isFilled ? tone.fill : configuration.isPressed ? Theme.strip : Theme.panel, in: .rect(cornerRadius: Theme.corner))
            .overlay { RoundedRectangle(cornerRadius: Theme.corner).strokeBorder(isEnabled ? Theme.edge.opacity(0.6) : Theme.line, lineWidth: isFilled ? 0 : 1) }
            .opacity(configuration.isPressed ? 0.8 : 1)
            .contentShape(Rectangle())
    }
}
private struct FunctionLabelStyle: LabelStyle {
    @Environment(\.isStacked) private var isStacked
    let icon: Color
    func makeBody(configuration: Configuration) -> some View {
        let layout = isStacked ? AnyLayout(VStackLayout(spacing: 2)) : AnyLayout(HStackLayout(spacing: 6))
        layout {
            configuration.icon.foregroundStyle(icon).accessibilityHidden(true)
            configuration.title.font(.nx(.caption, .semibold)).lineLimit(1).minimumScaleFactor(isStacked ? 0.7 : 1).fixedSize(horizontal: !isStacked, vertical: false)
        }
        .environment(\.symbolSize, 18)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }
}
