import NexoraCore
import SwiftUI

/// Ablauf eines Vorgangs: erledigte Abschnitte gefüllt, der laufende hervorgehoben
struct StageTrack: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let names: [String]
    /// Laufender Abschnitt; gleich der Anzahl, wenn alles erledigt ist
    let current: Int
    /// Genauer Status für die Sprachausgabe
    let status: String
    /// Es geht gerade nicht weiter, zum Beispiel wegen fehlender Teile
    var isWaiting = false

    var body: some View {
        HStack(alignment: .top, spacing: 2) {
            ForEach(names.indices, id: \.self) { index in
                let isNow = index == current
                VStack(alignment: .leading, spacing: 4) {
                    Rectangle().fill(index < current ? Tone.neutral.fill : isNow ? (isWaiting ? Theme.wait : Theme.accent) : Theme.line).frame(height: 3)
                    if !typeSize.isAccessibilitySize {
                        Text(names[index]).font(.nx(fixed: 11, isNow ? .semibold : .regular)).foregroundStyle(isNow ? Theme.ink : Theme.muted).lineLimit(1).minimumScaleFactor(0.75)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.horizontal, 12).padding(.top, 10).padding(.bottom, 6)
        .background(Theme.panel)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L("stage.of", min(current + 1, names.count), names.count, status))
    }
}

/// Seite eines Vorgangs. iPhone: Kopf im ersten Bereich. iPad: Kopf steht fest links, die Bereiche wechseln rechts.
/// Der nächste Schritt bleibt in beiden Fällen unten stehen, egal welcher Bereich offen ist.
struct DocumentPage<Value: Hashable, Track: View, Keys: View, Head: View, Dock: View, Content: View>: View {
    @State private var width: CGFloat = 0
    @State private var isTyping = false
    @Binding var selection: Value
    let first: Value
    let tabs: [(value: Value, title: String)]
    var counts: [Value: Int] = [:]
    @ViewBuilder let track: Track
    @ViewBuilder let keys: Keys
    @ViewBuilder let head: Head
    @ViewBuilder let dock: Dock
    @ViewBuilder let content: Content

    private var isSplit: Bool { width >= 840 }

    var body: some View {
        VStack(spacing: 0) {
            track
            Group(subviews: keys) { list in if !list.isEmpty { FunctionBar { ForEach(list) { $0 } } } }
            if isSplit {
                Theme.line.frame(height: 1)
                HStack(spacing: 0) {
                    VStack(spacing: 0) { Page { head }; actions }.frame(width: 350)
                    Theme.line.frame(width: 1)
                    VStack(spacing: 0) { sections; Page { content }.id(selection) }
                }
            } else {
                sections
                Page {
                    if selection == first { head }
                    content
                }
                .id(selection)
                actions
            }
        }
        .background(Theme.panel)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        // Beim Schreiben gehört der Platz dem Text
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in isTyping = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in isTyping = false }
    }
    private var sections: some View { SectionTabs(selection: $selection, tabs: tabs, counts: counts) }
    @ViewBuilder private var actions: some View {
        if !isTyping {
            Group(subviews: dock) { rows in
                if !rows.isEmpty {
                    VStack(spacing: 8) { ForEach(rows) { $0 } }
                        .kitStyles()
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .frame(maxWidth: .infinity)
                        .background(Theme.panel)
                        .overlay(alignment: .top) { Theme.line.frame(height: 1) }
                }
            }
        }
    }
}

/// Weitere Schritte hinter einem quadratischen Knopf neben dem nächsten Schritt
struct MoreSteps<Actions: View>: View {
    let title: String
    @ViewBuilder let actions: Actions
    var body: some View {
        ActionMenu(title: title) { actions } label: { Label(title, icon: "ellipsis.circle").labelStyle(HeaderLabelStyle()) }.buttonStyle(IconStyle(tone: .primary))
    }
}

/// Taste für die Zeit am Vorgang: startet sie oder zeigt, wie lange sie schon läuft
struct TimerKey: View {
    let timer: RunningTimer?
    let isNext: Bool
    let start: @MainActor () -> Void
    var body: some View {
        if let timer {
            HStack(spacing: 6) {
                Symbol(timer.paused ? "pause.fill" : "timer", size: 18)
                TimelineView(.periodic(from: .now, by: 1)) { context in Text(TimeText.clock(timer.worked(at: context.date), showsSeconds: true)).font(.nx(.subheadline, .semibold)).monospacedDigit() }
            }
            .foregroundStyle(timer.paused ? Theme.wait : Theme.good)
            .padding(.horizontal, 8).frame(minHeight: 44)
            .accessibilityElement(children: .combine)
        } else {
            Button(L("do.timer"), icon: "play.fill", action: start).buttonStyle(ActionStyle(tone: .good, look: isNext ? .solid : .soft, isWide: false))
        }
    }
}
