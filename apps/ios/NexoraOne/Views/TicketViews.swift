import NexoraCore
import SwiftUI

extension StatusLabel {
    init(ticket status: String) {
        let color = switch status {
        case "waiting", "approval": Theme.wait
        case "resolved", "closed": Theme.good
        case "cancelled", "rejected": Theme.muted
        default: Theme.accent
        }
        self.init(L("ticket.status.\(status)"), symbol: Self.ticketSymbol(status), color: color)
    }
    static func ticketSymbol(_ status: String) -> String {
        switch status {
        case "waiting": "pause.circle"
        case "approval": "hourglass"
        case "resolved": "checkmark.circle"
        case "closed": "checkmark.seal"
        case "cancelled", "rejected": "xmark.circle"
        case "in_progress": "wrench.adjustable"
        default: "tray"
        }
    }
    static func ticketTone(_ status: String) -> Tone {
        switch status {
        case "waiting", "approval": .wait
        case "resolved", "closed": .good
        case "cancelled", "rejected": .bad
        default: .primary
        }
    }
}

struct TicketRow: View {
    @Environment(AppModel.self) private var model
    let ticket: Ticket
    var body: some View {
        RouteLink(.ticket(ticket.id)) {
            ListLine(number: ticket.number, title: ticket.title, detail: [model.workspace?.partner(ticket.partnerId)?.name, ticket.dueAt.map(Format.dateTime)].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")) {
                if ticket.priority <= 2 { PriorityLabel(priority: ticket.priority) }
                StatusLabel(ticket: ticket.status)
            } extra: {
                HStack(spacing: 6) {
                    if ticket.isOverdue(at: Date()) { StatusLabel(L("ticket.overdue"), symbol: "clock.badge.exclamationmark", color: Theme.bad) }
                    if ticket.unanswered { StatusLabel(L("ticket.unanswered"), symbol: "bubble.left", color: Theme.wait) }
                    if Reference.isPending(ticket.id) { PendingLabel() }
                }
            }
        }
    }
}

struct TicketsView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""

    var body: some View {
        let tickets = (model.workspace?.snapshot.tickets ?? []).filter(matches)
        let mine = tickets.filter(\.mine), free = tickets.filter { !$0.mine }
        Page {
            if tickets.isEmpty { EmptyNote(L("tickets.none"), icon: "tray") }
            if !mine.isEmpty { Card { ForEach(mine) { TicketRow(ticket: $0) } } header: { CountedTitle(L("tickets.mine"), mine.count) } }
            if !free.isEmpty { Card { ForEach(free) { TicketRow(ticket: $0) } } header: { CountedTitle(L("tickets.free"), free.count) } }
            if model.workspace?.snapshot.truncated.tickets == true { Card { Text(L("state.truncated")).font(.nx(.footnote)).foregroundStyle(Theme.muted) } }
        }
        .search($search, prompt: L("tickets.search"))
        .screen(L("tab.tickets"))
        .refreshable { await model.sync() }
    }
    private func matches(_ ticket: Ticket) -> Bool {
        guard !search.isEmpty else { return true }
        return [ticket.title, ticket.number, model.workspace?.partner(ticket.partnerId)?.name ?? ""].contains { $0.localizedStandardContains(search) }
    }
}

struct TicketView: View {
    private enum Sheet: Identifiable, Hashable {
        case photo, timer, repair, status(String)
        var id: Self { self }
    }
    @Environment(AppModel.self) private var model
    @State private var sheet: Sheet?
    @State private var isPublic = false
    @State private var opened: Route?
    @State private var section = Section.data
    private enum Section: Hashable { case data, messages }
    let id: ObjectID

    var body: some View {
        if let ticket = model.workspace?.ticket(id) {
            VStack(spacing: 0) {
                bar(ticket)
                SectionTabs(selection: $section, tabs: [(.data, L("section.data")), (.messages, L("ticket.messages"))], counts: [.messages: ticket.messages.count])
                Page(isWide: true) {
                    switch section {
                    case .data:
                        header(ticket)
                        if let timer = model.workspace?.snapshot.timer, timer.taskId == ticket.id { Card(L("order.times")) { TimerCard(timer: timer) } }
                        work(ticket)
                        actions(ticket)
                    case .messages: composer(ticket); messages(ticket)
                    }
                }
                .id(section)
                .refreshable { await model.sync() }
            }
            .screen(ticket.number.isEmpty ? L("ticket.new") : ticket.number, detail: [L("ticket.title"), model.workspace?.partner(ticket.partnerId)?.name ?? ""].filter { !$0.isEmpty }.joined(separator: " · "))
            .navigationDestination(item: $opened) { RouteView(route: $0) }
            .sheet(item: $sheet) { sheet in
                switch sheet {
                case .photo: PhotoCaptureView { title, jpeg, _, _ in await model.addPhoto(.ticket, id: ticket.id, title: title, jpeg: jpeg) }
                case .timer: StartTimerView(ticket: ticket.id)
                case .repair: RepairIntakeView(ticket: ticket) { opened = .repair($0) }
                case .status(let status): TicketStatusView(ticket: ticket.id, status: status, open: ticket.openWork ?? [])
                }
            }
        } else {
            EmptyNote(L("ticket.unknown"), icon: "tray", text: L("ticket.unknownText"))
        }
    }

    @ViewBuilder private func header(_ ticket: Ticket) -> some View {
        DocumentHead(title: ticket.title) {
            StatusLabel(ticket: ticket.status); PriorityLabel(priority: ticket.priority)
            if ticket.isOverdue(at: Date()) { StatusLabel(L("ticket.overdue"), symbol: "clock.badge.exclamationmark", color: Theme.bad) }
        } facts: {
            if ["incident", "request"].contains(ticket.type) { LabeledContent(L("ticket.type"), value: L("ticket.type.\(ticket.type)")) }
            if let due = ticket.dueAt { LabeledContent(L("ticket.due"), value: Format.dateTime(due)) }
            LabeledContent(L("ticket.createdAt"), value: Format.dateTime(ticket.createdAt))
            if ticket.status == "waiting", let reason = ticket.waitReason, ["customer", "supplier", "appointment"].contains(reason) { LabeledContent(L("ticket.waitReason"), value: L("wait.\(reason)")) }
        }
        Card(L("capture.choosePartner")) {
            CustomerLink(id: ticket.partnerId)
            if let partner = model.workspace?.partner(ticket.partnerId) {
                if let url = Links.phone(partner.phone) { Link(destination: url) { Label(L("visit.call"), icon: "phone") }.act(.good, .solid).accessibilityLabel(L("order.call", partner.name)) }
                if let url = Links.mail(partner.email) { Link(destination: url) { Label(L("partner.email"), icon: "envelope") }.act() }
            }
        }
        if !ticket.description.isEmpty { Card(L("capture.description")) { Text(ticket.description).font(.nx(.subheadline)).textSelection(.enabled) } }
    }

    private func bar(_ ticket: Ticket) -> some View {
        FunctionBar {
            Button(L("do.reply"), icon: "bubble.left") { section = .messages }.function()
            if model.workspace?.snapshot.timer?.taskId != ticket.id { Button(L("do.timer"), icon: "play.fill") { sheet = .timer }.function(.good) }
            Button(L("do.photo"), icon: "camera") { sheet = .photo }.function(.scan)
            if model.workspace?.snapshot.may("repair.write") == true, !Reference.isPending(ticket.id) { Button(L("ticket.work.repair"), icon: "stethoscope") { sheet = .repair }.function(.paper) }
        }
    }

    /// Aufträge und Reparaturen, die noch laufen
    private func work(_ ticket: Ticket) -> some View {
        Card(L("ticket.openWork")) {
            ForEach(ticket.openWork ?? [], id: \.number) { work in
                let repair = work.kind == "repair", route = repair ? model.workspace?.snapshot.repairs.first { $0.number == work.number }.map { Route.repair($0.id) } : model.workspace?.snapshot.orders.first { $0.number == work.number }.map { Route.order($0.id) }
                let label = Label("\(L(repair ? "ticket.work.repair" : "ticket.work.order")) \(work.number)", icon: repair ? "stethoscope" : "wrench.adjustable")
                if let route { RouteLink(route) { label } } else { label }
            }
        }
    }

    @ViewBuilder private func messages(_ ticket: Ticket) -> some View {
        Card(L("ticket.messages")) {
            if ticket.messages.isEmpty { Text(L("ticket.noMessages")).foregroundStyle(Theme.muted) }
            ForEach(ticket.messages) { message in
                let visible = message.visibility == "public"
                VStack(alignment: .leading, spacing: 4) {
                    HStack { Text(message.authorName).font(.nx(.subheadline, .bold)); Spacer(); Text(Format.dateTime(message.createdAt)).font(.nx(.caption)).foregroundStyle(Theme.muted) }
                    Label(L(visible ? "message.public" : "message.internal"), icon: visible ? "person.2" : "lock").font(.nx(.caption)).foregroundStyle(visible ? Theme.wait : Theme.muted)
                    Text(message.body).textSelection(.enabled)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    @ViewBuilder private func composer(_ ticket: Ticket) -> some View {
        let key = "ticket.\(ticket.id)"
        Card {
            TextField(L("message.new"), text: Binding(get: { model.draft(key) }, set: { model.setDraft(key, $0) }), axis: .vertical).lineLimit(2...8)
            Toggle(L("message.toCustomer"), isOn: $isPublic)
            Button(L(isPublic ? "message.sendPublic" : "message.sendInternal"), icon: isPublic ? "paperplane" : "lock") { send(ticket.id, key) }.act(isPublic ? .good : .primary, .solid).disabled(model.draft(key).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } footer: { if isPublic { Text(L("message.publicHint")) } }
    }

    @ViewBuilder private func actions(_ ticket: Ticket) -> some View {
        Card(L("ticket.actions")) {
            if model.workspace?.snapshot.timer?.taskId != ticket.id { Button(L("timer.start"), icon: "play.fill") { sheet = .timer }.act(.good, .solid) }
            Button(L("photo.add"), icon: "camera") { sheet = .photo }.act(.scan)
            if model.workspace?.snapshot.may("repair.write") == true, !Reference.isPending(ticket.id) { Button(L("shop.takeIn"), icon: "stethoscope") { sheet = .repair }.act() }
            ForEach(ticket.transitions, id: \.self) { status in Button(L("ticket.action.\(status)"), icon: StatusLabel.ticketSymbol(status), role: status == "cancelled" ? .destructive : nil) { sheet = .status(status) }.act(StatusLabel.ticketTone(status)) }
        }
    }

    private func send(_ id: ObjectID, _ key: String) {
        let text = model.draft(key), visible = isPublic
        Task {
            guard await model.perform({ w, now in try w.message(ticket: id, text, isPublic: visible, at: now) }) != nil else { return }
            model.setDraft(key, "")
            isPublic = false
        }
    }
}

private struct TicketStatusView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var waitReason = "customer"
    @State private var note = ""
    @State private var resolution = ""
    let ticket: ObjectID
    let status: String
    let open: [Ticket.OpenWork]

    var body: some View {
        Page {
            if status == "resolved", !open.isEmpty {
                Card { ForEach(open, id: \.number) { work in Label("\(work.kind == "repair" ? L("ticket.work.repair") : L("ticket.work.order")) \(work.number)", icon: "exclamationmark.triangle") } } header: { Text(L("ticket.openWork")) }
            }
            if status == "waiting" { Card { Choice(L("ticket.waitReason"), selection: $waitReason) { ForEach(["customer", "supplier", "appointment"], id: \.self) { Text(L("wait.\($0)")).tag($0) } }.choiceLook(.list) } header: { Text(L("ticket.waitReason")) } }
            if status == "resolved" { Card { Field(L("ticket.resolution"), text: $resolution, axis: .vertical).lineLimit(3...10) } footer: { Text(L("ticket.resolutionHint")) } }
            Card { Field(L("ticket.note"), text: $note, axis: .vertical).lineLimit(2...6) } footer: { Text(L("ticket.noteHint")) }
        }
        .sheetActions(L("ticket.action.\(status)")) {
            let (id, status, reason, note, resolution) = (ticket, status, waitReason, note, resolution)
            if await model.perform({ w, now in try w.setStatus(ticket: id, to: status, waitReason: reason, note: note, resolution: resolution, at: now) }) != nil { dismiss() }
        }
    }
}
