import NexoraCore
import SwiftUI

/// Laufender Timer. Die Anzeige rechnet jede Sekunde aus den gespeicherten Zeitpunkten.
struct TimerCard: View {
    @Environment(AppModel.self) private var model
    @State private var isStopping = false
    let timer: RunningTimer

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            TimelineView(.periodic(from: .now, by: 1)) { context in reading(at: context.date) }
            if let title = model.workspace?.order(timer.orderId)?.title ?? model.workspace?.ticket(timer.taskId)?.title { Text(title).font(.subheadline) }
            HStack {
                Button { act(timer.paused ? .resume : .pause) } label: { Label(L(timer.paused ? "timer.resume" : "timer.doPause"), systemImage: timer.paused ? "play.fill" : "pause.fill").frame(maxWidth: .infinity) }.buttonStyle(.bordered)
                Button { isStopping = true } label: { Label(L("timer.stop"), systemImage: "stop.fill").frame(maxWidth: .infinity) }.prominent()
            }
            .labelStyle(.compact)
            .controlSize(.large)
        }
        .padding(.vertical, 4)
        .sheet(isPresented: $isStopping) { StopTimerView(timerID: timer.id) }
    }

    private func reading(at now: Date) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(TimeText.clock(timer.worked(at: now), showsSeconds: true)).font(.largeTitle.monospacedDigit().weight(.semibold))
                Spacer()
                if timer.paused { Label(L("timer.paused"), systemImage: "pause.fill") }
                else if timer.kind == .travel { Label(L("timer.travel"), systemImage: "car") }
                else { Label(L("timer.work"), systemImage: "wrench.adjustable") }
            }
            if timer.paused { Text(L("timer.pause", TimeText.clock(timer.pause(at: now)))).font(.subheadline).foregroundStyle(.secondary) }
            if timer.looksForgotten(at: now) { Label(L("timer.forgotten"), systemImage: "exclamationmark.triangle").font(.subheadline).foregroundStyle(Theme.wait) }
        }
        .accessibilityElement(children: .combine)
    }

    private func act(_ action: TimerCommand.Action) { Task { await model.perform { w, now in try w.timer(action, at: now) } } }
}

/// Schwebende Kurzfassung des Timers auf allen anderen Reitern (ab iOS 26.1)
@available(iOS 26.0, *)
struct TimerBar: View {
    @Environment(AppModel.self) private var model
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement
    let timer: RunningTimer
    let onOpen: @MainActor () -> Void
    let onStop: @MainActor () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Button(action: onOpen) {
                HStack(spacing: 10) {
                    Image(systemName: timer.paused ? "pause.circle" : timer.kind == .travel ? "car" : "wrench.adjustable").foregroundStyle(timer.paused ? Theme.wait : Theme.accent).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 0) {
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            Text(TimeText.clock(timer.worked(at: context.date), showsSeconds: true)).font(.subheadline.monospacedDigit().weight(.semibold))
                        }
                        if placement != .inline, let title { Text(title).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .accessibilityElement(children: .combine)
            .accessibilityHint(L("tab.today"))
            Button { Task { await model.perform { w, now in try w.timer(timer.paused ? .resume : .pause, at: now) } } } label: { Image(systemName: timer.paused ? "play.fill" : "pause.fill").frame(width: 44, height: 44) }
                .accessibilityLabel(L(timer.paused ? "timer.resume" : "timer.doPause"))
            if placement != .inline {
                Button(action: onStop) { Image(systemName: "stop.fill").frame(width: 44, height: 44) }.accessibilityLabel(L("timer.stop"))
            }
        }
        .buttonStyle(.plain)
        .padding(.leading, 16).padding(.trailing, 6)
    }
    private var title: String? { model.workspace?.order(timer.orderId)?.title ?? model.workspace?.ticket(timer.taskId)?.title }
}

struct StopTimerView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// Zeitpunkt des Antippens; das Ausfüllen verlängert die Arbeitszeit nicht
    @State private var stoppedAt = Date()
    @State private var description = ""
    @State private var note = ""
    let timerID: ObjectID

    var body: some View {
        Form {
            Section { LabeledContent(L("timer.stoppedAt"), value: Format.time(stoppedAt)) }
            Section { Field(L("time.description"), text: $description, axis: .vertical).lineLimit(3...8) } footer: { Text(L("time.descriptionHint")) }
            Section { Field(L("time.internalNote"), text: $note, axis: .vertical).lineLimit(2...6) }
        }
        .sheetActions(L("timer.stop"), confirm: L("timer.stop")) {
            let (at, text, internalNote) = (stoppedAt, description, note)
            if await model.perform({ w, _ in try w.timer(.stop, at: at, description: text, internalNote: internalNote) }) != nil { dismiss() }
        }
    }
}

struct StartTimerView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @AppStorage("activity") private var activity = ""
    @State private var kind = TimeKind.work
    var order: ObjectID?
    var ticket: ObjectID?

    var body: some View {
        let types = model.workspace?.snapshot.activityTypes ?? []
        Form {
            Section {
                Picker(L("time.kind"), selection: $kind) { Text(L("timer.work")).tag(TimeKind.work); Text(L("timer.travel")).tag(TimeKind.travel) }.pickerStyle(.segmented)
                Picker(L("time.activity"), selection: $activity) { ForEach(types) { Text($0.name).tag($0.id) } }
            } footer: { if model.workspace?.snapshot.timer != nil { Text(L("timer.switches")) } }
            Section { ClockWarning() }
        }
        .onAppear { if !types.contains(where: { $0.id == activity }) { activity = types.first?.id ?? "" } }
        .sheetActions(L("timer.start"), confirm: L("timer.start"), isValid: !activity.isEmpty) {
            let (order, ticket, activity, kind) = (order, ticket, activity, kind)
            if await model.perform({ w, now in try w.startTimer(order: order, ticket: ticket, activity: activity, kind: kind, at: now) }) != nil { dismiss() }
        }
    }
}

/// Zeit nachtragen, auch aus einem abgelehnten Timer
struct ManualTimeView: View {
    private struct Row: Identifiable { let id = UUID(); var kind: TimeSpan.Kind; var start: Date; var end: Date }
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var rows: [Row]
    @State private var activity: ObjectID
    @State private var description: String
    @State private var note: String
    private let order: ObjectID?
    private let ticket: ObjectID?
    private let recovering: PendingOperation?

    init(order: ObjectID?) {
        self.order = order
        (ticket, recovering) = (nil, nil)
        let end = Date()
        _rows = State(initialValue: [Row(kind: .work, start: end.addingTimeInterval(-3600), end: end)])
        _activity = State(initialValue: "")
        _description = State(initialValue: "")
        _note = State(initialValue: "")
    }
    init(recovering operation: PendingOperation, time: ManualTime) {
        (order, ticket, recovering) = (time.orderId, time.taskId, operation)
        _rows = State(initialValue: time.segments.map { Row(kind: $0.kind, start: $0.startedAt, end: $0.endedAt) })
        _activity = State(initialValue: time.activityTypeId)
        _description = State(initialValue: time.description)
        _note = State(initialValue: time.internalNote)
    }

    var body: some View {
        let types = model.workspace?.snapshot.activityTypes ?? []
        Form {
            if recovering != nil { Section { Text(L("time.recoverText")).font(.subheadline) } }
            Section { Picker(L("time.activity"), selection: $activity) { ForEach(types) { Text($0.name).tag($0.id) } } }
            ForEach($rows) { $row in
                Section {
                    Picker(L("time.kind"), selection: $row.kind) { Text(L("timer.work")).tag(TimeSpan.Kind.work); Text(L("timer.travel")).tag(TimeSpan.Kind.travel); Text(L("time.break")).tag(TimeSpan.Kind.break) }
                    DatePicker(L("time.start"), selection: $row.start, in: ...Date())
                    DatePicker(L("time.end"), selection: $row.end, in: ...Date())
                    if rows.count > 1 { Button(L("time.removeSegment"), role: .destructive) { rows.removeAll { $0.id == row.id } } }
                }
            }
            Section { Button(L("time.addSegment"), systemImage: "plus") { let end = rows.map(\.end).max() ?? Date(); rows.append(Row(kind: .work, start: end, end: min(Date(), end.addingTimeInterval(900)))) } }
            Section { Field(L("time.description"), text: $description, axis: .vertical).lineLimit(2...6); Field(L("time.internalNote"), text: $note, axis: .vertical).lineLimit(2...6) } footer: { Text(L("time.descriptionHint")) }
        }
        .onAppear { if activity.isEmpty { activity = types.first?.id ?? "" } }
        .sheetActions(L("time.manual"), isValid: !activity.isEmpty) {
            let time = ManualTime(orderId: order, taskId: ticket, activityTypeId: activity, description: description, internalNote: note, segments: rows.map { TimeSpan(kind: $0.kind, startedAt: $0.start, endedAt: $0.end) })
            if let recovering {
                if await model.recover(recovering, as: time) { dismiss() }
            } else if await model.perform({ w, now in try w.manualTime(order: time.orderId, activity: time.activityTypeId, segments: time.segments, description: time.description, internalNote: time.internalNote, at: now) }) != nil { dismiss() }
        }
    }
}
