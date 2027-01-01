import SwiftUI

/// Eingabe, deren Bezeichnung immer darüber steht
struct Field: View {
    let title: String
    @Binding var text: String
    let axis: Axis
    init(_ title: String, text: Binding<String>, axis: Axis = .horizontal) { (self.title, _text, self.axis) = (title, text, axis) }
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            FieldTitle(title)
            TextField(title, text: $text, prompt: Text(verbatim: ""), axis: axis).accessibilityLabel(title)
        }
    }
}

struct FieldTitle: View {
    let title: String
    init(_ title: String) { self.title = title }
    var body: some View { Text(title).font(.nx(.caption, .medium)).foregroundStyle(Theme.muted).accessibilityHidden(true) }
}

private struct FieldFrame: ViewModifier {
    nonisolated init() {}
    func body(content: Content) -> some View {
        content.padding(.horizontal, 11).padding(.vertical, 9).frame(minHeight: 44)
            .background(Theme.field, in: .rect(cornerRadius: Theme.corner, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: Theme.corner, style: .continuous).strokeBorder(Theme.edge, lineWidth: 1) }
            .contentShape(Rectangle())
    }
}
extension View { nonisolated func fieldFrame() -> some View { modifier(FieldFrame()) } }

struct KitTextFieldStyle: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        // Ohne .plain zeichnen verschachtelte Seiten den Rahmen doppelt
        configuration.textFieldStyle(.plain).font(.nx(.body)).foregroundStyle(Theme.ink).fieldFrame()
    }
}

/// Schalter: Bezeichnung links, Schieber rechts
struct KitToggleStyle: ToggleStyle {
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 12) {
            configuration.label.frame(maxWidth: .infinity, alignment: .leading)
            ZStack(alignment: configuration.isOn ? .trailing : .leading) {
                Capsule().fill(configuration.isOn ? Tone.good.fill : Theme.edge)
                Circle().fill(.white).frame(width: 24, height: 24).padding(3)
            }
            .frame(width: 54, height: 30).opacity(isEnabled ? 1 : 0.5)
        }
        .frame(minHeight: 30)
        .contentShape(Rectangle())
        .onTapGesture { if isEnabled { withAnimation(.easeOut(duration: 0.15)) { configuration.isOn.toggle() } } }
        .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.switch) }
    }
}

// MARK: Auswahl

enum ChoiceLook { case menu, tabs, list }
extension EnvironmentValues { @Entry var choiceLook = ChoiceLook.menu }
extension View { func choiceLook(_ look: ChoiceLook) -> some View { environment(\.choiceLook, look) } }

/// Auswahl aus mehreren Werten; die Einträge tragen ihren Wert als `tag`.
struct Choice<Value: Hashable, Content: View>: View {
    @Environment(\.choiceLook) private var look
    @Environment(\.isEnabled) private var isEnabled
    @State private var isOpen = false
    private let title: String
    @Binding private var selection: Value
    private let content: Content

    init(_ title: String, selection: Binding<Value>, @ViewBuilder content: () -> Content) { (self.title, _selection, self.content) = (title, selection, content()) }

    var body: some View {
        switch look {
        case .menu: menu
        case .tabs: tabs
        case .list: list { _ in }
        }
    }

    private var menu: some View {
        Button { isOpen = true } label: {
            VStack(alignment: .leading, spacing: 5) {
                Text(title).font(.nx(.caption, .medium)).foregroundStyle(Theme.muted)
                HStack(spacing: 8) {
                    Group(subviews: content) { options in if let chosen = options.first(where: isChosen) { chosen } else { Text(verbatim: "–") } }
                        .frame(maxWidth: .infinity, alignment: .leading).multilineTextAlignment(.leading)
                    Symbol("chevron.down", size: 16).foregroundStyle(Theme.accent)
                }
                .foregroundStyle(isEnabled ? Theme.ink : Theme.muted)
                .fieldFrame()
            }
        }
        .buttonStyle(.plain)
        .sheet(isPresented: $isOpen) { ChoiceSheet(title: title) { list { _ in isOpen = false } } }
    }

    private var tabs: some View {
        HStack(spacing: 4) {
            Group(subviews: content) { options in
                ForEach(options) { option in
                    let isOn = isChosen(option)
                    Button { choose(option) } label: {
                        option.font(.nx(.subheadline, isOn ? .semibold : .medium)).foregroundStyle(isOn ? Theme.accent : Theme.ink).multilineTextAlignment(.center)
                            .padding(.horizontal, 6).padding(.vertical, 6).frame(maxWidth: .infinity, minHeight: 44)
                            .background(isOn ? Theme.panel : Color.clear, in: .rect(cornerRadius: Theme.corner - 2, style: .continuous)).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityAddTraits(isOn ? .isSelected : [])
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(3)
        .background(Theme.quiet, in: .rect(cornerRadius: Theme.corner, style: .continuous))
        .accessibilityElement(children: .contain).accessibilityLabel(title)
    }

    private func list(_ done: @escaping @MainActor (Value) -> Void) -> some View {
        VStack(spacing: 0) {
            Group(subviews: content) { options in
                ForEach(options) { option in
                    let isOn = isChosen(option)
                    if option.id != options.first?.id { Theme.line.frame(height: 1) }
                    Button { choose(option); done(selection) } label: {
                        HStack(spacing: 12) {
                            Symbol(isOn ? "circle.inset.filled" : "circle").foregroundStyle(isOn ? Theme.accent : Theme.muted)
                            option.frame(maxWidth: .infinity, alignment: .leading).multilineTextAlignment(.leading)
                        }
                        .foregroundStyle(Theme.ink).padding(.vertical, 8).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityAddTraits(isOn ? .isSelected : [])
                }
            }
        }
    }

    private func isChosen(_ option: Subview) -> Bool { option.containerValues.tag(for: Value.self) == selection }
    private func choose(_ option: Subview) { if let value = option.containerValues.tag(for: Value.self) { selection = value } }
}

/// Blatt mit den Einträgen einer Auswahl
private struct ChoiceSheet<Content: View>: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
    @ViewBuilder let content: Content
    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(title).font(.nx(.title3, .bold)).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                Button { dismiss() } label: { Symbol("xmark") }.buttonStyle(HeaderButtonStyle()).accessibilityLabel(L("action.cancel"))
            }
            .foregroundStyle(Theme.ink).padding(.horizontal, Theme.gap).padding(.top, 14).padding(.bottom, 8)
            ScrollView { content.padding(.horizontal, 16).padding(.vertical, 4).background(Theme.panel, in: .rect(cornerRadius: Theme.corner, style: .continuous)).padding(.horizontal, Theme.gap).padding(.bottom, 16) }
        }
        .kitStyles().background(Theme.page)
        .presentationDetents([.medium, .large])
        .presentationCornerRadius(Theme.panelCorner)
    }
}

// MARK: Datum und Uhrzeit

/// Datum, auf Wunsch mit Uhrzeit; öffnet einen eigenen Kalender.
struct DateField: View {
    @State private var isOpen = false
    let title: String
    @Binding var selection: Date
    var earliest: Date?
    var latest: Date?
    var showsTime = false

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            FieldTitle(title)
            Button { isOpen = true } label: {
                HStack {
                    Text(showsTime ? Format.dateTime(selection) : selection.formatted(date: .long, time: .omitted)).monospacedDigit().frame(maxWidth: .infinity, alignment: .leading)
                    Symbol(showsTime ? "clock" : "calendar").foregroundStyle(Theme.accent)
                }
                .foregroundStyle(Theme.ink).fieldFrame()
            }
            .buttonStyle(.plain).accessibilityLabel(title).accessibilityValue(showsTime ? Format.dateTime(selection) : selection.formatted(date: .long, time: .omitted))
        }
        .sheet(isPresented: $isOpen) { CalendarSheet(title: title, selection: $selection, earliest: earliest, latest: latest, showsTime: showsTime) }
    }
}

private struct CalendarSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var month: Date
    let title: String
    @Binding var selection: Date
    let earliest: Date?
    let latest: Date?
    let showsTime: Bool
    private let calendar = Calendar.current

    init(title: String, selection: Binding<Date>, earliest: Date?, latest: Date?, showsTime: Bool) {
        (self.title, _selection, self.earliest, self.latest, self.showsTime) = (title, selection, earliest, latest, showsTime)
        _month = State(initialValue: selection.wrappedValue)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(title).font(.nx(.title3, .bold)).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                Button(L("action.apply")) { dismiss() }.buttonStyle(HeaderButtonStyle(tone: .good))
            }
            .foregroundStyle(Theme.ink).padding(.horizontal, Theme.gap).padding(.top, 14).padding(.bottom, 8)
            ScrollView {
                VStack(spacing: 14) {
                    HStack {
                        arrow("chevron.left", L("date.previousMonth"), -1)
                        Text(month.formatted(.dateTime.month(.wide).year())).font(.nx(.headline)).frame(maxWidth: .infinity)
                        arrow("chevron.right", L("date.nextMonth"), 1)
                    }
                    grid
                    if showsTime {
                        HStack(spacing: 12) {
                            part(L("date.hour"), .hour, 1)
                            part(L("date.minute"), .minute, 5)
                        }
                    }
                }
                .padding(16)
            }
        }
        .kitStyles().background(Theme.page)
        .presentationDetents(showsTime ? [.large] : [.height(480), .large])
        .presentationCornerRadius(Theme.panelCorner)
    }

    private func arrow(_ icon: String, _ name: String, _ step: Int) -> some View {
        Button { month = calendar.date(byAdding: .month, value: step, to: month) ?? month } label: { Symbol(icon) }.actInline().accessibilityLabel(name)
    }

    private var grid: some View {
        let first = calendar.dateInterval(of: .month, for: month)?.start ?? month
        let count = calendar.range(of: .day, in: .month, for: month)?.count ?? 30
        let lead = (calendar.component(.weekday, from: first) - calendar.firstWeekday + 7) % 7
        let names = calendar.shortStandaloneWeekdaySymbols, order = (0..<7).map { ($0 + calendar.firstWeekday - 1) % 7 }
        let cells: [Date?] = Array(repeating: nil, count: lead) + (0..<count).map { calendar.date(byAdding: .day, value: $0, to: first) }
        return Grid(horizontalSpacing: 4, verticalSpacing: 4) {
            GridRow { ForEach(order, id: \.self) { Text(names[$0]).font(.nx(.caption, .medium)).foregroundStyle(Theme.muted).frame(maxWidth: .infinity) } }
            ForEach(Array(stride(from: 0, to: cells.count, by: 7)), id: \.self) { start in
                GridRow { ForEach(start..<start + 7, id: \.self) { i in if i < cells.count, let day = cells[i] { cell(day) } else { Color.clear.frame(height: 1) } } }
            }
        }
    }
    private func cell(_ day: Date) -> some View {
        let isOn = calendar.isDate(day, inSameDayAs: selection), isOff = isOutside(day)
        return Button { pick(day) } label: {
            Text(day.formatted(.dateTime.day())).monospacedDigit().font(.nx(.body, isOn || calendar.isDateInToday(day) ? .semibold : .regular))
                .foregroundStyle(isOn ? Color.white : isOff ? Theme.muted.opacity(0.6) : calendar.isDateInToday(day) ? Theme.accent : Theme.ink)
                .frame(maxWidth: .infinity, minHeight: 44).background(isOn ? Tone.primary.fill : Theme.field, in: .rect(cornerRadius: Theme.corner, style: .continuous)).contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(isOff).accessibilityLabel(day.formatted(date: .complete, time: .omitted)).accessibilityAddTraits(isOn ? .isSelected : [])
    }
    private func isOutside(_ day: Date) -> Bool {
        if let earliest, day < calendar.startOfDay(for: earliest) { return true }
        if let latest, day > latest { return true }
        return false
    }
    private func pick(_ day: Date) {
        let time = calendar.dateComponents([.hour, .minute], from: selection)
        set(calendar.date(bySettingHour: time.hour ?? 0, minute: time.minute ?? 0, second: 0, of: day) ?? day)
    }
    private func set(_ date: Date) { selection = min(max(date, earliest ?? date), latest ?? date) }

    private func part(_ name: String, _ unit: Calendar.Component, _ step: Int) -> some View {
        VStack(spacing: 5) {
            FieldTitle(name)
            Nudge(title: name, value: String(format: "%02d", calendar.component(unit, from: selection))) { set(calendar.date(byAdding: unit, value: -step, to: selection) ?? selection) } onPlus: { set(calendar.date(byAdding: unit, value: step, to: selection) ?? selection) }
        }
    }
}

/// Weniger und mehr, mit dem Wert dazwischen
struct Nudge: View {
    let title: String
    var value: String?
    let onMinus: @MainActor () -> Void
    let onPlus: @MainActor () -> Void
    var body: some View {
        HStack(spacing: 8) {
            Button(action: onMinus) { Symbol("minus") }.actInline(.neutral, .solid).accessibilityLabel(L("cash.less", title))
            if let value { Text(value).font(.nx(.headline)).monospacedDigit().frame(minWidth: 44, maxWidth: .infinity) }
            Button(action: onPlus) { Symbol("plus") }.actInline(.primary, .solid).accessibilityLabel(L("cash.more", title))
        }
    }
}
