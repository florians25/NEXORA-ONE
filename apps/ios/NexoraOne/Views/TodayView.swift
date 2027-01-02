import NexoraCore
import SwiftUI
import UIKit

/// Startseite: oben die Route des Tages, darauf der nächste Einsatz, darunter was danach kommt und was sonst offen ist
struct TodayView: View {
    /// Geöffnete Seite. Ein Verweis auf „den nächsten Einsatz“ wechselte nach dem Abschließen mitten auf der Seite zum folgenden Auftrag.
    @Binding var opened: Route?
    @Environment(AppModel.self) private var model
    @Environment(\.tabSpace) private var tabSpace
    @Environment(\.openURL) private var openURL
    @AppStorage("map.today") private var showsMap = true
    @Environment(Shell.self) private var shell
    @State private var showsHere = false
    @State private var isLocating = false
    @State private var capture: QuickCapture?
    @State private var isScrolled = false

    private var route: DayRoute { shell.route }

    var body: some View {
        let workspace = model.workspace, visits = workspace?.dayPlan(at: Date()) ?? [], hasMap = showsMap && !route.places.isEmpty && !visits.isEmpty
        ZStack(alignment: .top) {
            ScrollView {
                VStack(spacing: 0) {
                    Group {
                        if let workspace { NextVisitCard(workspace: workspace, visit: visits.first, minutes: hasMap ? route.minutesToFirst : nil) { opened = .order($0) } } else { Color.clear.frame(height: 60) }
                    }
                    .frame(maxWidth: 900).padding(.horizontal, 12).padding(.top, hasMap ? 330 : 190).frame(maxWidth: .infinity)
                    // Karte oder Ringe enden hinter der Glasplatte
                    .background {
                        Group {
                            if hasMap { RouteMap(route: route, showsHere: showsHere, covered: EdgeInsets(top: 130, leading: 44, bottom: 156, trailing: 44)) } else { Rings(right: 60, top: 70) }
                        }
                        .padding(.bottom, 28)
                    }
                    VStack(spacing: 0) {
                        if let workspace {
                            if visits.count > 1 { later(Array(visits.dropFirst()), workspace, hasMap) }
                            rest(workspace, visits)
                        } else { Card { Text(L("state.noData")).foregroundStyle(Theme.muted) }.padding(.horizontal, Theme.gap) }
                    }
                    .frame(maxWidth: 900)
                }
                .background(Theme.bright)
                .kitStyles()
            }
            // Beim Ziehen nach unten setzt sich der Kopf fort
            .background { VStack(spacing: 0) { hasMap ? Theme.bright : Theme.head; Theme.bright }.ignoresSafeArea() }
            .ignoresSafeArea(edges: .top)
            .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > (hasMap ? 400 : 210) } action: { _, new in withAnimation(.easeOut(duration: 0.15)) { isScrolled = new } }
            .safeAreaInset(edge: .bottom, spacing: 0) { Color.clear.frame(height: tabSpace).accessibilityHidden(true) }
            .refreshable { await model.sync() }
            VStack(spacing: 6) {
                header(visits.count, hasMap, hasMap || isScrolled)
                if let notice = model.notice { NoticeStrip(notice: notice) }
            }
            .padding(.bottom, 6).background { if isScrolled { StatusBarShade() } }
        }
        .toolbar(.hidden, for: .navigationBar, .tabBar)
        .statusBar(isLight: !hasMap && !isScrolled)
        .task(id: Plan(showsMap: showsMap, stops: stops(workspace, visits))) { await route.load(showsMap ? stops(workspace, visits) : []) }
        .sheet(item: $capture) { kind in if kind == .receipt { ReceiptCaptureView() } else { QuickCaptureView(kind: kind) } }
    }

    private struct Plan: Hashable { let showsMap: Bool; let stops: [DayRoute.Stop] }
    private func stops(_ workspace: Workspace?, _ visits: [Appointment]) -> [DayRoute.Stop] {
        visits.compactMap { v in
            guard let order = workspace?.order(v.orderId), order.type != "remote", let site = order.site, !site.street.isEmpty else { return nil }
            return DayRoute.Stop(id: v.id, address: site.address)
        }
    }

    private func header(_ count: Int, _ hasMap: Bool, _ isLight: Bool) -> some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 0) {
                Text(Format.day(Date())).font(.nx(.title3, .bold)).tracking(-0.4).foregroundStyle(isLight ? Theme.ink : .white).accessibilityAddTraits(.isHeader)
                Text(summary(count, hasMap)).font(.nx(.footnote)).monospacedDigit().foregroundStyle(isLight ? Theme.soft : Theme.titleMuted)
            }
            .padding(.horizontal, 18).padding(.top, 9).padding(.bottom, 10)
            .glass(14, tone: isLight ? .light : .dark)
            Spacer(minLength: 0)
            if hasMap {
                Button { locate() } label: { Symbol("mappin.circle") }.buttonStyle(GlassButtonStyle(ink: showsHere ? Theme.accent : nil)).disabled(isLocating)
                    .accessibilityLabel(L(showsHere ? "map.showRoute" : "map.showHere"))
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, Theme.gap).padding(.top, 2)
        .accessibilityElement(children: .contain).accessibilityIdentifier("header.\(L("tab.today"))")
    }
    /// Kilometer nur, wenn der Kartendienst jede Strecke berechnet hat
    private func summary(_ count: Int, _ hasMap: Bool) -> String {
        let visits = L("today.visits", count)
        guard hasMap, let km = route.kilometers, km > 0 else { return visits }
        return route.here == nil ? L("today.between", visits, km) : L("today.total", visits, km)
    }
    private func locate() {
        if showsHere { showsHere = false; return }
        isLocating = true
        Task {
            if await route.locate() { showsHere = route.here != nil } else { model.notice = .key("map.noLocation") }
            isLocating = false
        }
    }

    private func later(_ visits: [Appointment], _ workspace: Workspace, _ hasMap: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(L("today.later")).font(.nx(.headline, .bold)).accessibilityAddTraits(.isHeader).padding(.bottom, 2)
            ForEach(visits) { visit in
                LaterRow(visit: visit, order: workspace.order(visit.orderId), customer: workspace.partner(workspace.order(visit.orderId)?.partnerId)?.name, meters: hasMap ? route.legs[visit.id]?.meters : nil)
                if visit.id != visits.last?.id { Theme.color(0xD5DCE5, dark: 0x2A3646).frame(height: 1).accessibilityHidden(true) }
            }
        }
        .padding(.horizontal, 28).padding(.top, 30)
    }

    /// Alles, was nicht zur Fahrt gehört
    @ViewBuilder private func rest(_ workspace: Workspace, _ visits: [Appointment]) -> some View {
        let planned = Set(visits.map(\.orderId)), open = workspace.snapshot.orders.filter { !$0.status.isSettled && !planned.contains($0.id) }
        let tickets = workspace.snapshot.tickets.filter { $0.mine && ($0.priority <= 2 || $0.isOverdue(at: Date()) || $0.unanswered) }
        VStack(spacing: 14) {
            if model.state.stored?.clock?.isUnreliable == true || !model.state.decisions.isEmpty { Card { if !model.state.decisions.isEmpty { SyncRow() }; ClockWarning() } }
            if !open.isEmpty { Card { ForEach(open.prefix(8)) { OrderRow(order: $0) } } header: { CountedTitle(L("today.orders"), open.count) } }
            Card {
                ForEach(tickets.prefix(8)) { TicketRow(ticket: $0) }
                PushLink { TicketsView() } label: { Label(L("today.allTickets", workspace.snapshot.tickets.count), icon: "tray.full") }
            } header: { Text(L(tickets.isEmpty ? "tab.tickets" : "today.tickets")) }
            if let worktime = workspace.snapshot.worktime { WorktimeSection(worktime: worktime) }
            Card(L("today.more")) {
                if #available(iOS 18.4, *) {
                    let stops = workspace.stops(at: Date())
                    if stops.count > 1, let url = Links.route(stops) { Button { openURL(url) } label: { Label(L("visit.dayRoute", stops.count), icon: "point.topleft.down.to.point.bottomright.curvepath") }.buttonStyle(RowStyle()) }
                }
                CaptureMenu(selection: $capture)
                RouteLink(.vanStock) { Label(L("van.title"), icon: "box.truck") }
                if workspace.snapshot.may("knowledge.read") { RouteLink(.knowledge) { Label(L("knowledge.title"), icon: "book") } }
                if workspace.snapshot.may("order.internal") { RouteLink(.week) { Label(L("week.title"), icon: "chart.bar") } }
            }
            if model.state.decisions.isEmpty { Card { SyncRow() } }
        }
        .padding(.horizontal, Theme.gap).padding(.top, 26).padding(.bottom, 20)
    }
}

/// Der nächste Einsatz auf einer Glasplatte über der Karte
private struct NextVisitCard: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @AppStorage("activity") private var activity = ""
    @State private var isWorking = false
    let workspace: Workspace
    let visit: Appointment?
    let minutes: Int?
    let open: (ObjectID) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let visit, let order = workspace.order(visit.orderId) {
                Button { open(order.id) } label: {
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(L("visit.nextAt", Format.time(visit.startsAt))).font(.nx(.footnote, .semibold))
                            Spacer(minLength: 8)
                            if let minutes { Text(L("visit.drive", minutes)).font(.nx(.footnote)) }
                        }
                        .monospacedDigit().foregroundStyle(Theme.soft)
                        Text(order.title).font(.nx(.title2, .bold)).tracking(-0.48).multilineTextAlignment(.leading).lineLimit(3).padding(.top, 5)
                        Text([workspace.partner(order.partnerId)?.name, order.site?.street].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")).font(.nx(.subheadline)).foregroundStyle(Theme.soft).multilineTextAlignment(.leading).padding(.top, 1)
                    }
                    .foregroundStyle(Theme.ink).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                    .accessibilityElement(children: .combine)
                }
                .buttonStyle(.plain)
                HStack(spacing: 10) {
                    step(order)
                    if let url = Links.phone(workspace.phone(for: order)) { Link(destination: url) { Symbol("phone", size: 22) }.buttonStyle(RaisedIconStyle()).accessibilityLabel(L("visit.call")) }
                }
                .padding(.top, 14)
            } else {
                Text(L("visit.none")).font(.nx(.title2, .bold)).tracking(-0.48).foregroundStyle(Theme.ink)
                Text(L("visit.noneText")).font(.nx(.subheadline)).foregroundStyle(Theme.soft).padding(.top, 2)
            }
        }
        .padding(.horizontal, 18).padding(.top, 16).padding(.bottom, 18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glass(Theme.panelCorner)
    }

    /// Ein Knopf für das, was jetzt dran ist: losfahren, ankommen oder weiterarbeiten
    @ViewBuilder private func step(_ order: Order) -> some View {
        let timer = workspace.snapshot.timer.flatMap { $0.orderId == order.id ? $0 : nil }, url = order.site.flatMap { Links.navigation(to: $0.address) }
        let canTrack = workspace.snapshot.may("time.track") && !workspace.snapshot.activityTypes.isEmpty
        if let timer, timer.kind == .travel, canTrack {
            Button(L("timer.arrived"), icon: "mappin.circle") { start(order.id, .work, timer.activityTypeId) }.act(.primary, .solid).controlSize(.large).disabled(isWorking)
        } else if timer != nil || (!canTrack && url == nil) {
            Button(L("visit.open"), icon: "nx.order") { open(order.id) }.act(.primary, .solid).controlSize(.large)
        } else {
            Button(L(canTrack ? "visit.travel" : "visit.route"), icon: "nx.go") {
                if canTrack { start(order.id, .travel, nil) }
                if let url { openURL(url) }
            }
            .act(.primary, .solid).controlSize(.large).disabled(isWorking)
        }
    }
    private func start(_ order: ObjectID, _ kind: TimeKind, _ known: ObjectID?) {
        let types = workspace.snapshot.activityTypes
        guard let chosen = known ?? types.first(where: { $0.id == activity })?.id ?? types.first?.id else { return }
        isWorking = true
        Task {
            await model.perform { w, now in try w.startTimer(order: order, activity: chosen, kind: kind, at: now) }
            isWorking = false
        }
    }
}

extension Workspace {
    /// Wer vor Ort abnimmt: Ansprechpartner, sonst Standort, sonst Kunde
    func phone(for order: Order) -> String { [order.contact?.phone, order.site?.phone, partner(order.partnerId)?.phone].compactMap { $0 }.first { !$0.isEmpty } ?? "" }
}

/// Zeile unter „Danach“
private struct LaterRow: View {
    let visit: Appointment
    let order: Order?
    let customer: String?
    /// Strecke vom vorigen Halt, sofern berechnet
    let meters: Double?
    var body: some View {
        NavigationLink { RouteView(route: .order(visit.orderId)) } label: {
            HStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(Format.time(visit.startsAt)).font(.nx(.subheadline, .semibold))
                    Text(Format.time(visit.endsAt)).font(.nx(.footnote)).foregroundStyle(Theme.muted)
                }
                .monospacedDigit().frame(minWidth: 46, alignment: .leading)
                VStack(alignment: .leading, spacing: 0) {
                    Text(customer ?? order?.title ?? L("order.unknown")).font(.nx(.subheadline, .semibold)).lineLimit(1)
                    if customer != nil, let order { Text(order.title).font(.nx(.footnote)).foregroundStyle(Theme.muted).lineLimit(1) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if let meters, meters >= 500 { Text(L("today.km", Int((meters / 1000).rounded()))).font(.nx(.footnote)).monospacedDigit().foregroundStyle(Theme.muted) }
            }
            .foregroundStyle(Theme.ink).padding(.vertical, 12).contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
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
