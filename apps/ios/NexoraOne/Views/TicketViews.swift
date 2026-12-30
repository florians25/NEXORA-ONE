import NexoraCore
import SwiftUI

struct TicketRow: View {
    @Environment(AppModel.self) private var model
    let ticket: Ticket
    var body: some View {
        RouteLink(.ticket(ticket.id)) {
            VStack(alignment: .leading, spacing: 4) {
                Text(ticket.title).font(.headline)
                Text([ticket.number, model.workspace?.partner(ticket.partnerId)?.name].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary)
                HStack(spacing: 12) { Text(L("ticket.status.\(ticket.status)")).font(.caption.weight(.semibold)); PriorityLabel(priority: ticket.priority) }
                if ticket.isOverdue(at: Date()) { StatusLabel(L("ticket.overdue"), symbol: "clock.badge.exclamationmark", color: Theme.bad) }
                if ticket.unanswered { StatusLabel(L("ticket.unanswered"), symbol: "bubble.left", color: Theme.wait) }
                if Reference.isPending(ticket.id) { PendingLabel() }
            }
            .accessibilityElement(children: .combine)
        }
    }
}

struct TicketsView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""

    var body: some View {
        let tickets = (model.workspace?.snapshot.tickets ?? []).filter(matches)
        let mine = tickets.filter(\.mine), free = tickets.filter { !$0.mine }
        List {
            if tickets.isEmpty { ContentUnavailableView(L("tickets.none"), systemImage: "tray") }
            if !mine.isEmpty { Section(L("tickets.mine")) { ForEach(mine) { TicketRow(ticket: $0) } } }
            if !free.isEmpty { Section(L("tickets.free")) { ForEach(free) { TicketRow(ticket: $0) } } }
            if model.workspace?.snapshot.truncated.tickets == true { Section { Text(L("state.truncated")).font(.footnote).foregroundStyle(.secondary) } }
        }
        .searchable(text: $search, prompt: Text(L("tickets.search")))
        .navigationTitle(L("tab.tickets"))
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
    let id: ObjectID

    var body: some View {
        if let ticket = model.workspace?.ticket(id) {
            List {
                header(ticket)
                if let timer = model.workspace?.snapshot.timer, timer.taskId == ticket.id { Section(L("order.times")) { TimerCard(timer: timer) } }
                messages(ticket)
                composer(ticket)
                actions(ticket)
            }
            .navigationTitle(ticket.number.isEmpty ? L("ticket.new") : ticket.number)
            .navigationDestination(item: $opened) { RouteView(route: $0) }
            .navigationBarTitleDisplayMode(.inline)
            .refreshable { await model.sync() }
            .sheet(item: $sheet) { sheet in
                switch sheet {
                case .photo: PhotoCaptureView { title, jpeg, _, _ in await model.addPhoto(.ticket, id: ticket.id, title: title, jpeg: jpeg) }
                case .timer: StartTimerView(ticket: ticket.id)
                case .repair: RepairIntakeView(ticket: ticket) { opened = .repair($0) }
                case .status(let status): TicketStatusView(ticket: ticket.id, status: status, open: ticket.openWork ?? [])
                }
            }
        } else {
            ContentUnavailableView(L("ticket.unknown"), systemImage: "tray", description: Text(L("ticket.unknownText")))
        }
    }

    @ViewBuilder private func header(_ ticket: Ticket) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Text(ticket.title).font(.title3.bold())
                HStack(spacing: 12) { Text(L("ticket.status.\(ticket.status)")).font(.caption.weight(.semibold)); PriorityLabel(priority: ticket.priority) }
                if !ticket.description.isEmpty { Text(ticket.description).font(.subheadline).textSelection(.enabled) }
            }
            CustomerLink(id: ticket.partnerId)
            if let due = ticket.dueAt { LabeledContent(L("ticket.due"), value: Format.dateTime(due)) }
        }
    }

    @ViewBuilder private func messages(_ ticket: Ticket) -> some View {
        Section(L("ticket.messages")) {
            if ticket.messages.isEmpty { Text(L("ticket.noMessages")).foregroundStyle(.secondary) }
            ForEach(ticket.messages) { message in
                let visible = message.visibility == "public"
                VStack(alignment: .leading, spacing: 4) {
                    HStack { Text(message.authorName).font(.subheadline.bold()); Spacer(); Text(Format.dateTime(message.createdAt)).font(.caption).foregroundStyle(.secondary) }
                    Label(L(visible ? "message.public" : "message.internal"), systemImage: visible ? "person.2" : "lock").font(.caption).foregroundStyle(visible ? Theme.wait : .secondary)
                    Text(message.body).textSelection(.enabled)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    @ViewBuilder private func composer(_ ticket: Ticket) -> some View {
        let key = "ticket.\(ticket.id)"
        Section {
            TextField(L("message.new"), text: Binding(get: { model.draft(key) }, set: { model.setDraft(key, $0) }), axis: .vertical).lineLimit(2...8)
            Toggle(L("message.toCustomer"), isOn: $isPublic)
            Button(L(isPublic ? "message.sendPublic" : "message.sendInternal")) { send(ticket.id, key) }.disabled(model.draft(key).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } footer: { if isPublic { Text(L("message.publicHint")) } }
    }

    @ViewBuilder private func actions(_ ticket: Ticket) -> some View {
        Section(L("ticket.actions")) {
            if model.workspace?.snapshot.timer?.taskId != ticket.id { Button(L("timer.start"), systemImage: "play.fill") { sheet = .timer } }
            Button(L("photo.add"), systemImage: "camera") { sheet = .photo }
            if model.workspace?.snapshot.may("repair.write") == true, !Reference.isPending(ticket.id) { Button(L("shop.takeIn"), systemImage: "stethoscope") { sheet = .repair } }
            ForEach(ticket.transitions, id: \.self) { status in Button(L("ticket.action.\(status)"), role: status == "cancelled" ? .destructive : nil) { sheet = .status(status) } }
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
        Form {
            if status == "resolved", !open.isEmpty {
                Section { ForEach(open, id: \.number) { work in Label("\(work.kind == "repair" ? L("ticket.work.repair") : L("ticket.work.order")) \(work.number)", systemImage: "exclamationmark.triangle") } } header: { Text(L("ticket.openWork")) }
            }
            if status == "waiting" { Picker(L("ticket.waitReason"), selection: $waitReason) { ForEach(["customer", "supplier", "appointment"], id: \.self) { Text(L("wait.\($0)")).tag($0) } } }
            if status == "resolved" { Section { Field(L("ticket.resolution"), text: $resolution, axis: .vertical).lineLimit(3...10) } footer: { Text(L("ticket.resolutionHint")) } }
            Section { Field(L("ticket.note"), text: $note, axis: .vertical).lineLimit(2...6) } footer: { Text(L("ticket.noteHint")) }
        }
        .sheetActions(L("ticket.action.\(status)")) {
            let (id, status, reason, note, resolution) = (ticket, status, waitReason, note, resolution)
            if await model.perform({ w, now in try w.setStatus(ticket: id, to: status, waitReason: reason, note: note, resolution: resolution, at: now) }) != nil { dismiss() }
        }
    }
}
