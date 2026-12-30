import NexoraCore
import SwiftUI
import UIKit

// Unterwegs: nächster Einsatz, Meldung an den Kunden, Folgeauftrag, eigene Woche und Fahrzeugbestand

/// Alles für die nächste Fahrt an einer Stelle: wohin, anrufen, melden, losfahren
struct NextVisitSection: View {
    @Environment(AppModel.self) private var model
    @AppStorage("activity") private var activity = ""
    @State private var isNotifying = false
    @State private var isWorking = false
    let workspace: Workspace

    var body: some View {
        if let visit = workspace.visitsAhead(at: Date()).first, let order = workspace.order(visit.orderId) {
            Section(L("visit.next")) {
                RouteLink(.order(order.id)) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(Format.time(visit.startsAt)) – \(Format.time(visit.endsAt))").font(.title2.monospacedDigit().bold()).foregroundStyle(Theme.accent)
                        Text(order.title).font(.headline)
                        Text([workspace.partner(order.partnerId)?.name, order.site?.address].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n")).font(.subheadline).foregroundStyle(.secondary)
                        if let note = order.site?.accessNote, !note.isEmpty { Label(note, systemImage: "key").labelStyle(.compact).font(.subheadline) }
                    }
                    .accessibilityElement(children: .combine)
                }
                VStack(spacing: 10) {
                    HStack(spacing: 10) {
                        if let url = order.site.flatMap({ Links.navigation(to: $0.address) }) { Link(destination: url) { VisitLabel(title: L("visit.route"), icon: "map") } }
                        if let url = Links.phone(phone(of: order)) { Link(destination: url) { VisitLabel(title: L("visit.call"), icon: "phone") } }
                    }
                    HStack(spacing: 10) {
                        if workspace.snapshot.may("order.write") { Button { isNotifying = true } label: { VisitLabel(title: L("visit.notify"), icon: "paperplane") } }
                        if canTravel(order) { Button { travel(order.id) } label: { VisitLabel(title: L("visit.travel"), icon: "car") }.disabled(isWorking) }
                    }
                }
                .buttonStyle(.bordered).controlSize(.large)
                .sheet(isPresented: $isNotifying) { NotifyView(order: order) }
                if let last = order.notices?.max(by: { $0.at < $1.at }) { RoadNoticeRow(notice: last) }
            }
        }
        // Mehrere Halte kennt die Adresse von Apple Karten erst ab iOS 18.4
        if #available(iOS 18.4, *) {
            let stops = workspace.stops(at: Date())
            if stops.count > 1, let url = Links.route(stops) {
                Section { Link(destination: url) { Label(L("visit.dayRoute", stops.count), systemImage: "point.topleft.down.to.point.bottomright.curvepath") } } footer: { Text(L("visit.dayRouteHint")) }
            }
        }
    }
    private func phone(of order: Order) -> String { [order.contact?.phone, order.site?.phone, workspace.partner(order.partnerId)?.phone].compactMap { $0 }.first { !$0.isEmpty } ?? "" }
    private func canTravel(_ order: Order) -> Bool { workspace.snapshot.may("time.track") && workspace.snapshot.timer?.orderId != order.id && !workspace.snapshot.activityTypes.isEmpty }
    private func travel(_ order: ObjectID) {
        let types = workspace.snapshot.activityTypes, chosen = types.first { $0.id == activity }?.id ?? types.first?.id
        guard let chosen else { return }
        isWorking = true
        Task {
            await model.perform { w, now in try w.startTimer(order: order, activity: chosen, kind: .travel, at: now) }
            isWorking = false
        }
    }
}

private struct VisitLabel: View {
    let title: String
    let icon: String
    var body: some View { Label(title, systemImage: icon).labelStyle(.compact).lineLimit(1).minimumScaleFactor(0.8).frame(maxWidth: .infinity) }
}

/// Was dem Kunden gemeldet wurde und ob es ankam. Kam nichts an, steht hier, dass ein Anruf nötig ist.
struct RoadNoticeRow: View {
    let notice: RoadNotice
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Label([L("road.\(notice.kind.rawValue)"), notice.arrivalAt.map { L("road.arrival", Format.time($0)) } ?? ""].filter { !$0.isEmpty }.joined(separator: ", "), systemImage: notice.kind == .onTheWay ? "car" : "clock.badge.exclamationmark").labelStyle(.compact)
            Text([Format.dateTime(notice.at), notice.by].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
            Label(L("road.outcome.\(notice.result.rawValue)"), systemImage: notice.result.needsCall ? "phone.badge.waveform" : "checkmark.circle").labelStyle(.compact).font(.caption).foregroundStyle(notice.result.needsCall ? Theme.wait : Color.secondary)
        }
        .accessibilityElement(children: .combine)
    }
}

/// „Wir sind unterwegs“ oder „Wir verspäten uns“ per E-Mail an den Kunden
struct NotifyView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var kind = RoadNotice.Kind.onTheWay
    @State private var minutes: Int? = 30
    let order: Order

    var body: some View {
        Form {
            Section {
                Picker(L("visit.notify"), selection: $kind) { ForEach(RoadNotice.Kind.allCases, id: \.self) { Text(L("road.\($0.rawValue)")).tag($0) } }.pickerStyle(.segmented)
                    .onChange(of: kind) { _, new in if new == .delayed, minutes == nil { minutes = 30 } }
            }
            Section(L(kind == .onTheWay ? "road.arrivalIn" : "road.delayBy")) {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 88), spacing: 8)], spacing: 8) {
                    ForEach([10, 15, 20, 30, 45, 60, 90, 120], id: \.self) { n in choice(n, title: L("road.minutes", n)) }
                    if kind == .onTheWay { choice(nil, title: L("road.noTime")) }
                }
                .listRowInsets(EdgeInsets(top: 12, leading: 12, bottom: 12, trailing: 12))
            }
            Section { if let minutes, kind == .onTheWay { LabeledContent(L("road.expected"), value: Format.time(Date().addingTimeInterval(Double(minutes) * 60))) } } footer: { Text(L("road.hint")) }
        }
        .sheetActions(L("visit.notify"), confirm: L("action.send")) {
            let (id, kind, minutes) = (order.id, kind, minutes)
            if await model.submit({ w, now in try w.notifyCustomer(order: id, kind, minutes: minutes, at: now) }) != nil { dismiss() }
        }
    }
    private func choice(_ value: Int?, title: String) -> some View {
        let isChosen = minutes == value
        return Button { minutes = value } label: {
            Text(title).font(.headline).lineLimit(1).minimumScaleFactor(0.7).foregroundStyle(isChosen ? Color.white : Color.primary).frame(maxWidth: .infinity, minHeight: 48)
                .background(isChosen ? Theme.fill : Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 10)).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(isChosen ? .isSelected : [])
    }
}

/// Neuer Auftrag beim selben Kunden, am selben Ort, mit Verweis auf den Ursprung
struct FollowUpView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var form: FollowUpForm
    @State private var hasDue = false
    @State private var due = Date().addingTimeInterval(7 * 86_400)
    let order: Order

    init(order: Order) {
        self.order = order
        _form = State(initialValue: FollowUpForm(order))
    }
    var body: some View {
        Form {
            Section {
                Field(L("followUp.title"), text: $form.title)
                Field(L("followUp.description"), text: $form.description, axis: .vertical).lineLimit(3...8)
                Picker(L("order.type"), selection: $form.type) { ForEach(["onsite", "remote", "installation", "maintenance", "project"], id: \.self) { Text(L("order.type.\($0)")).tag($0) } }
            } footer: { Text(L("followUp.hint", order.number)) }
            Section {
                Toggle(L("followUp.hasDue"), isOn: $hasDue)
                if hasDue { DatePicker(L("followUp.due"), selection: $due, in: Date()..., displayedComponents: .date) }
                Toggle(L("followUp.mine"), isOn: $form.mine)
                if !order.assets.isEmpty { Toggle(L("followUp.assets"), isOn: $form.takesAssets) }
            }
        }
        .sheetActions(L("followUp.action"), isValid: !form.title.trimmingCharacters(in: .whitespaces).isEmpty) {
            var new = form
            new.dueOn = hasDue ? model.workspace?.day(of: due) : nil
            let (id, values) = (order.id, new)
            if await model.submit({ w, now in try w.followUp(order: id, values, at: now) }) != nil { dismiss() }
        }
    }
}

/// Eigene Stunden je Tag
struct WeekView: View {
    @Environment(AppModel.self) private var model
    @State private var weeks = 0
    var body: some View {
        let today = model.workspace?.day(of: Date()) ?? "", days = WorkWeek.dates(around: today, weeks: weeks)
        VStack(spacing: 0) {
            HStack {
                Button { weeks -= 1 } label: { Image(systemName: "chevron.left").frame(width: 44, height: 44) }.accessibilityLabel(L("week.previous"))
                Spacer()
                if let first = days.first, let last = days.last { Text("\(Format.day(iso: first)) – \(Format.day(iso: last))").font(.headline).monospacedDigit() }
                Spacer()
                Button { weeks += 1 } label: { Image(systemName: "chevron.right").frame(width: 44, height: 44) }.disabled(weeks >= 0).accessibilityLabel(L("week.next"))
            }
            .padding(.horizontal)
            RemoteView(load: { try await model.api.workWeek(days) }) { week, _ in WeekPage(week: week, today: today) }.id(weeks)
        }
        .navigationTitle(L("week.title"))
    }
}

private struct WeekPage: View {
    let week: WorkWeek
    let today: String
    var body: some View {
        List {
            Section {
                LabeledContent(L("timer.work"), value: TimeText.clock(TimeInterval(week.work)))
                LabeledContent(L("timer.travel"), value: TimeText.clock(TimeInterval(week.travel)))
                LabeledContent(L("week.total"), value: TimeText.clock(TimeInterval(week.work + week.travel))).font(.headline)
            }
            .monospacedDigit()
            Section {
                ForEach(week.days) { day in
                    let total = day.work + day.travel
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(Self.name(day.day)).font(day.day == today ? .body.bold() : .body)
                            Spacer()
                            Text(total == 0 ? "–" : TimeText.clock(TimeInterval(total))).monospacedDigit()
                        }
                        GeometryReader { space in
                            HStack(spacing: 2) {
                                Rectangle().fill(Theme.accent).frame(width: length(day.work, in: space.size.width))
                                Rectangle().fill(Theme.wait).frame(width: length(day.travel, in: space.size.width))
                            }
                        }
                        .frame(height: 6).accessibilityHidden(true)
                        if day.travel > 0 { Text(L("week.split", TimeText.clock(TimeInterval(day.work)), TimeText.clock(TimeInterval(day.travel)))).font(.caption).foregroundStyle(.secondary).monospacedDigit() }
                    }
                    .accessibilityElement(children: .combine)
                }
            } footer: { Text(L("week.hint")) }
        }
    }
    private func length(_ seconds: Int, in width: CGFloat) -> CGFloat { week.peak == 0 ? 0 : max(0, width - 2) * CGFloat(seconds) / CGFloat(week.peak) }
    /// „Mo., 28.12.“ ohne Umrechnung in eine Zeitzone
    private static func name(_ iso: String) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let p = iso.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3, let date = calendar.date(from: DateComponents(year: p[0], month: p[1], day: p[2])) else { return iso }
        var style = Date.FormatStyle().weekday(.abbreviated).day().month(.twoDigits)
        style.timeZone = .gmt
        return date.formatted(style)
    }
}

/// Bestand im eigenen Fahrzeug; steht auch ohne Netz bereit
struct VanStockView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    var body: some View {
        let lines = model.workspace?.vanStock(search: search) ?? []
        List {
            if model.workspace?.snapshot.stock.isEmpty != false {
                ContentUnavailableView(L("van.empty"), systemImage: "box.truck", description: Text(L("van.emptyText")))
            } else {
                Section {
                    ForEach(lines) { line in
                        RouteLink(.product(line.productId)) {
                            LabeledContent { Text("\(Quantity.display(line.quantity)) \(line.unit)").monospacedDigit() } label: { Text(line.name); Text(line.number) }
                        }
                    }
                    if lines.isEmpty { Text(L("counter.nothing")).foregroundStyle(.secondary) }
                } footer: { if let date = model.state.stored?.fetchedAt { Text(L("sync.asOf", Format.dateTime(date))) } }
            }
        }
        .searchable(text: $search, prompt: Text(L("van.search")))
        .refreshable { await model.sync() }
        .navigationTitle(L("van.title"))
    }
}
