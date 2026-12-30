import NexoraCore
import SwiftUI

struct TodayView: View {
    @Environment(AppModel.self) private var model
    @State private var capture: QuickCapture?

    var body: some View {
        List {
            Section { SyncRow(); ClockWarning() }
            if let workspace = model.workspace {
                if let worktime = workspace.snapshot.worktime { WorktimeSection(worktime: worktime) }
                if let timer = workspace.snapshot.timer { Section(L("today.timer")) { TimerCard(timer: timer) } }
                NextVisitSection(workspace: workspace)
                Section(L("today.appointments")) {
                    let today = workspace.snapshot.appointments.filter { workspace.day(of: $0.startsAt) == workspace.day(of: Date()) }
                    if today.isEmpty { Text(L("today.noAppointments")).foregroundStyle(.secondary) }
                    ForEach(today) { AppointmentRow(appointment: $0) }
                }
                Section(L("today.orders")) {
                    let open = workspace.snapshot.orders.filter { !$0.status.isSettled }
                    if open.isEmpty { Text(L("today.noOrders")).foregroundStyle(.secondary) }
                    ForEach(open.prefix(8)) { OrderRow(order: $0) }
                }
                Section(L("today.tools")) {
                    RouteLink(.vanStock) { Label(L("van.title"), systemImage: "box.truck") }
                    if workspace.snapshot.may("knowledge.read") { RouteLink(.knowledge) { Label(L("knowledge.title"), systemImage: "book") } }
                    if workspace.snapshot.may("order.internal") { RouteLink(.week) { Label(L("week.title"), systemImage: "chart.bar") } }
                }
                Section(L("today.tickets")) {
                    let mine = workspace.snapshot.tickets.filter { $0.mine && ($0.priority <= 2 || $0.isOverdue(at: Date()) || $0.unanswered) }
                    if mine.isEmpty { Text(L("today.noTickets")).foregroundStyle(.secondary) }
                    ForEach(mine.prefix(8)) { TicketRow(ticket: $0) }
                }
            } else { Text(L("state.noData")).foregroundStyle(.secondary) }
        }
        .navigationTitle(L("tab.today"))
        .refreshable { await model.sync() }
        .toolbar { ToolbarItem(placement: .primaryAction) { CaptureMenu(selection: $capture) } }
        .sheet(item: $capture) { kind in if kind == .receipt { ReceiptCaptureView() } else { QuickCaptureView(kind: kind) } }
    }
}

/// Kommen, Pause, Gehen: ein Satz zum Stand und die Schaltflächen, die jetzt passen
private struct WorktimeSection: View {
    @Environment(AppModel.self) private var model
    @State private var isWorking = false
    let worktime: Worktime

    var body: some View {
        Section(L("worktime.title")) {
            Label(text, systemImage: symbol).foregroundStyle(worktime.state == .paused ? Theme.wait : .primary)
            HStack(spacing: 12) {
                ForEach(worktime.stamps, id: \.self) { kind in
                    Button { stamp(kind) } label: { Text(L("worktime.\(kind.rawValue)")).frame(maxWidth: .infinity) }.buttonStyle(.bordered).controlSize(.large)
                }
            }
            .disabled(isWorking)
        }
    }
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
            VStack(alignment: .leading, spacing: 4) {
                Text("\(Format.time(appointment.startsAt)) – \(Format.time(appointment.endsAt))").font(.subheadline.monospacedDigit().weight(.semibold)).foregroundStyle(Theme.accent)
                Text(order?.title ?? L("order.unknown")).font(.headline)
                Text([model.workspace?.partner(order?.partnerId)?.name, order?.site?.address].compactMap { $0 }.joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary)
                if appointment.customerState == "confirmed" { StatusLabel(L("appointment.confirmed"), symbol: "checkmark.circle", color: Theme.good) }
                if !appointment.note.isEmpty { Text(appointment.note).font(.caption) }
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
            VStack(alignment: .leading, spacing: 4) {
                Text(order.title).font(.headline)
                Text([order.number, model.workspace?.partner(order.partnerId)?.name].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary)
                HStack(spacing: 12) { StatusLabel(order: order.status); PriorityLabel(priority: order.priority) }
                if Reference.isPending(order.id) { PendingLabel() }
            }
            .accessibilityElement(children: .combine)
        }
    }
}

struct PendingLabel: View {
    var body: some View { Label(L("state.pending"), systemImage: "clock.arrow.circlepath").font(.caption).foregroundStyle(.secondary) }
}

struct AppointmentsView: View {
    @Environment(AppModel.self) private var model
    @State private var showsOrders = false

    var body: some View {
        List {
            Section {
                Picker(L("orders.view"), selection: $showsOrders) {
                    Text(L("orders.calendar")).tag(false)
                    Text(L("orders.all")).tag(true)
                }
                .pickerStyle(.segmented)
            }
            if let workspace = model.workspace {
                if showsOrders {
                    Section { ForEach(workspace.snapshot.orders) { OrderRow(order: $0) } } footer: { if workspace.snapshot.truncated.orders { Text(L("state.truncated")) } }
                } else if workspace.snapshot.appointments.isEmpty {
                    ContentUnavailableView(L("orders.noAppointments"), systemImage: "calendar", description: Text(L("orders.noAppointmentsText")))
                } else {
                    ForEach(days(workspace), id: \.day) { group in
                        Section(Format.day(group.appointments[0].startsAt)) { ForEach(group.appointments) { AppointmentRow(appointment: $0) } }
                    }
                }
            }
        }
        .navigationTitle(L("tab.orders"))
        .refreshable { await model.sync() }
    }

    private struct Day { let day: String; let appointments: [Appointment] }
    private func days(_ workspace: Workspace) -> [Day] {
        Dictionary(grouping: workspace.snapshot.appointments) { workspace.day(of: $0.startsAt) }
            .map { Day(day: $0.key, appointments: $0.value.sorted { $0.startsAt < $1.startsAt }) }.sorted { $0.day < $1.day }
    }
}
