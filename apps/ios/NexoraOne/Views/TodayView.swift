import NexoraCore
import SwiftUI

struct TodayView: View {
    @Environment(AppModel.self) private var model
    @State private var capture: QuickCapture?

    var body: some View {
        VStack(spacing: 0) {
            if let workspace = model.workspace {
                FunctionBar {
                    FunctionLink(.vanStock, title: L("van.title"), icon: "box.truck", tone: .primary)
                    if workspace.snapshot.may("knowledge.read") { FunctionLink(.knowledge, title: L("knowledge.title"), icon: "book", tone: .paper) }
                    if workspace.snapshot.may("order.internal") { FunctionLink(.week, title: L("week.title"), icon: "chart.bar", tone: .neutral) }
                }
            }
            Page(isWide: true) {
                Card { SyncRow(); ClockWarning() }
                if let workspace = model.workspace {
                    if let worktime = workspace.snapshot.worktime { WorktimeSection(worktime: worktime) }
                    if let timer = workspace.snapshot.timer { Card(L("today.timer")) { TimerCard(timer: timer) } }
                    NextVisitSection(workspace: workspace)
                    let today = workspace.snapshot.appointments.filter { workspace.day(of: $0.startsAt) == workspace.day(of: Date()) }
                    Card {
                        if today.isEmpty { Text(L("today.noAppointments")).foregroundStyle(Theme.muted) }
                        ForEach(today) { AppointmentRow(appointment: $0) }
                    } header: { CountedTitle(L("today.appointments"), today.count) }
                    let open = workspace.snapshot.orders.filter { !$0.status.isSettled }
                    Card {
                        if open.isEmpty { Text(L("today.noOrders")).foregroundStyle(Theme.muted) }
                        ForEach(open.prefix(8)) { OrderRow(order: $0) }
                    } header: { CountedTitle(L("today.orders"), open.count) }
                    let mine = workspace.snapshot.tickets.filter { $0.mine && ($0.priority <= 2 || $0.isOverdue(at: Date()) || $0.unanswered) }
                    Card {
                        if mine.isEmpty { Text(L("today.noTickets")).foregroundStyle(Theme.muted) }
                        ForEach(mine.prefix(8)) { TicketRow(ticket: $0) }
                    } header: { CountedTitle(L("today.tickets"), mine.count) }
                } else { Card { Text(L("state.noData")).foregroundStyle(Theme.muted) } }
            }
            .refreshable { await model.sync() }
        }
        .screen(L("tab.today")) { CaptureMenu(selection: $capture) }
        .sheet(item: $capture) { kind in if kind == .receipt { ReceiptCaptureView() } else { QuickCaptureView(kind: kind) } }
    }
}

/// Kommen, Pause, Gehen: ein Satz zum Stand und die Schaltflächen, die jetzt passen
private struct WorktimeSection: View {
    @Environment(AppModel.self) private var model
    @State private var isWorking = false
    let worktime: Worktime

    var body: some View {
        Card(L("worktime.title")) {
            Label(text, icon: symbol).foregroundStyle(worktime.state == .paused ? Theme.wait : Theme.ink)
            ForEach(worktime.stamps, id: \.self) { kind in
                Button(L("worktime.\(kind.rawValue)")) { stamp(kind) }.act(tone(kind), .solid).controlSize(.large).disabled(isWorking)
            }
        }
    }
    private func tone(_ kind: Worktime.Stamp) -> Tone { switch kind { case .arrive, .resume: .good; case .pause: .wait; case .leave: .bad } }
    private var text: String {
        switch worktime.state {
        case .out: L("worktime.state.out")
        case .working: L("worktime.state.in", since(worktime.since))
        case .paused: L("worktime.state.break", since(worktime.breakSince))
        }
    }
    private var symbol: String { switch worktime.state { case .out: "clock"; case .working: "clock.badge.checkmark"; case .paused: "cup.and.saucer" } }
    /// Eine vergessene Schicht von gestern soll auffallen
    private func since(_ date: Date?) -> String { date.map { Calendar.current.isDateInToday($0) ? Format.time($0) : Format.dateTime($0) } ?? "–" }
    private func stamp(_ kind: Worktime.Stamp) {
        isWorking = true
        Task {
            await model.submit { w, now in try w.stamp(kind, at: now) }
            isWorking = false
        }
    }
}

struct AppointmentRow: View {
    @Environment(AppModel.self) private var model
    let appointment: Appointment

    var body: some View {
        let order = model.workspace?.order(appointment.orderId)
        RouteLink(.order(appointment.orderId)) {
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(Format.time(appointment.startsAt)).font(.nx(.headline)).foregroundStyle(Theme.accent)
                    Text(Format.time(appointment.endsAt)).font(.nx(.caption)).foregroundStyle(Theme.muted)
                }
                .monospacedDigit().frame(minWidth: 48, alignment: .leading)
                VStack(alignment: .leading, spacing: 3) {
                    Text(order?.title ?? L("order.unknown")).font(.nx(.subheadline, .semibold))
                    Text([order?.number, model.workspace?.partner(order?.partnerId)?.name, order?.site?.address].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")).font(.nx(.caption)).foregroundStyle(Theme.muted)
                    if appointment.customerState == "confirmed" { StatusLabel(L("appointment.confirmed"), symbol: "checkmark.circle", color: Theme.good) }
                    if !appointment.note.isEmpty { Text(appointment.note).font(.nx(.caption)) }
                }
            }
            .accessibilityElement(children: .combine)
        }
    }
}

struct OrderRow: View {
    @Environment(AppModel.self) private var model
    let order: Order
    var body: some View {
        RouteLink(.order(order.id)) {
            ListLine(number: order.number, title: order.title, detail: [model.workspace?.partner(order.partnerId)?.name, order.site?.city, order.dueOn.map { L("order.dueUntil", Format.day(iso: $0)) }].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")) {
                if order.priority <= 2 { PriorityLabel(priority: order.priority) }
                StatusLabel(order: order.status)
            } extra: { if Reference.isPending(order.id) { PendingLabel() } }
        }
    }
}

struct PendingLabel: View {
    var body: some View { Label(L("state.pending"), icon: "clock.arrow.circlepath").font(.nx(.caption)).foregroundStyle(Theme.muted) }
}

struct AppointmentsView: View {
    @Environment(AppModel.self) private var model
    @State private var showsOrders = false

    var body: some View {
        Page {
            Card {
                Choice(L("orders.view"), selection: $showsOrders) {
                    Text(L("orders.calendar")).tag(false)
                    Text(L("orders.all")).tag(true)
                }
                .choiceLook(.tabs)
            }
            if let workspace = model.workspace {
                if showsOrders {
                    Card { ForEach(workspace.snapshot.orders) { OrderRow(order: $0) } } footer: { if workspace.snapshot.truncated.orders { Text(L("state.truncated")) } }
                } else if workspace.snapshot.appointments.isEmpty {
                    EmptyNote(L("orders.noAppointments"), icon: "calendar", text: L("orders.noAppointmentsText"))
                } else {
                    ForEach(days(workspace), id: \.day) { group in
                        Card(Format.day(group.appointments[0].startsAt)) { ForEach(group.appointments) { AppointmentRow(appointment: $0) } }
                    }
                }
            }
        }
        .screen(L("tab.orders"))
        .refreshable { await model.sync() }
    }

    private struct Day { let day: String; let appointments: [Appointment] }
    private func days(_ workspace: Workspace) -> [Day] {
        Dictionary(grouping: workspace.snapshot.appointments) { workspace.day(of: $0.startsAt) }
            .map { Day(day: $0.key, appointments: $0.value.sorted { $0.startsAt < $1.startsAt }) }.sorted { $0.day < $1.day }
    }
}
