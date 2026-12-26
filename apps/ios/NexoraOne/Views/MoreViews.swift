import NexoraCore
import SwiftUI

struct MoreView: View {
    @Environment(AppModel.self) private var model
    @Environment(AppLock.self) private var lock
    @State private var asksForSignOut = false
    private let push = PushCenter.shared

    var body: some View {
        List {
            Section { SyncRow(); ClockWarning() }
            if case .signedIn(let account) = model.phase {
                Section(L("settings.account")) {
                    LabeledContent(L("settings.name"), value: account.userName)
                    LabeledContent(L("settings.tenant"), value: account.tenantName)
                    LabeledContent(L("signIn.server"), value: account.server)
                }
            }
            if model.workspace?.snapshot.may("receipt.submit") == true {
                Section { NavigationLink(value: Route.receipts) { Label(L("receipt.mine"), systemImage: "doc.text.viewfinder") } }
            }
            Section {
                Toggle(L("settings.lock"), isOn: Binding(get: { lock.isEnabled }, set: { value in Task { await lock.setEnabled(value) } }))
            } footer: { Text(L("settings.lockHint")) }
            Section {
                Toggle(L("settings.push"), isOn: Binding(get: { push.state == .on }, set: { value in Task { if value { await push.enable() } else { await push.disable() } } }))
            } footer: { Text(L(push.state == .denied ? "push.denied" : push.state == .unavailable ? "push.unavailable" : "settings.pushHint")) }
            Section {
                LabeledContent(L("settings.version"), value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
                Button(L("signOut.action"), role: .destructive) { asksForSignOut = true }
            }
        }
        .navigationTitle(L("tab.more"))
        .confirmationDialog(L("signOut.title"), isPresented: $asksForSignOut, titleVisibility: .visible) {
            Button(L("signOut.action"), role: .destructive) { Task { await model.signOut() } }
            Button(L("action.cancel"), role: .cancel) {}
        } message: {
            let waiting = model.state.open.count + model.waitingScans
            Text(waiting == 0 ? L("signOut.text") : L("signOut.pending", waiting))
        }
    }
}

struct SyncView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let waiting = model.state.open.filter { !$0.needsDecision }
        List {
            Section {
                SyncStatus()
                Button(L("sync.now"), systemImage: "arrow.clockwise") { Task { await model.sync() } }.disabled(model.state.phase == .syncing)
                ClockWarning()
                if model.state.damaged > 0 { Label(L("sync.damaged", model.state.damaged), systemImage: "exclamationmark.triangle").foregroundStyle(Theme.bad) }
            }
            if !model.state.decisions.isEmpty {
                Section(L("sync.needsDecision")) { ForEach(model.state.decisions) { o in NavigationLink { DecisionView(id: o.id) } label: { OperationRow(operation: o) } } }
            }
            if !waiting.isEmpty { Section { ForEach(waiting) { OperationRow(operation: $0) } } header: { Text(L("sync.waiting")) } footer: { Text(L("sync.waitingHint")) } }
        }
        .navigationTitle(L("sync.title"))
        .refreshable { await model.sync() }
    }
}

private struct SyncStatus: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        if let date = model.state.stored?.fetchedAt { LabeledContent(L("sync.last"), value: Format.dateTime(date)) }
        switch model.state.phase {
        case .offline: Label(L("sync.offline"), systemImage: "wifi.slash").foregroundStyle(Theme.wait)
        case .signedOut: Text(L("sync.signedOutText")).foregroundStyle(Theme.bad)
        case .failed(let text): Text(text == "STORAGE" ? L("error.storage") : text).foregroundStyle(Theme.bad)
        case .syncing: HStack { ProgressView(); Text(L("sync.running")) }
        case .idle: EmptyView()
        }
        if let next = model.state.nextAttemptAt { LabeledContent(L("sync.next"), value: Format.time(next)) }
    }
}

extension PendingOperation {
    var isPhoto: Bool { if case .photo = request { true } else { false } }
    var title: String {
        switch request {
        case .timer(let c): L("op.timer.\(c.action.rawValue)")
        case .manualTime: L("op.manualTime")
        case .withdraw(let w): L("op.withdraw", w.productName)
        case .giveBack: L("op.giveBack")
        case .photo: L("op.photo")
        case .receipt: L("op.receipt")
        case .command(let c): L("op.\(c.action.rawValue)")
        case .issue(let i): L("op.issue", i.productName)
        case .transfer(let t): L("op.transfer", t.productName)
        }
    }
}

private struct OperationRow: View {
    @Environment(AppModel.self) private var model
    let operation: PendingOperation
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(operation.title).font(.headline)
            if let subject { Text(subject).font(.subheadline) }
            Text(Format.dateTime(operation.capturedAt)).font(.caption).foregroundStyle(.secondary)
            switch operation.status {
            case .conflict: StatusLabel(L("sync.conflict"), symbol: "arrow.triangle.branch", color: Theme.bad)
            case .rejected: StatusLabel(L("sync.rejected"), symbol: "xmark.octagon", color: Theme.bad)
            default: if model.state.isBlocked(operation) { StatusLabel(L("sync.blocked"), symbol: "link", color: Theme.wait) }
            }
        }
        .accessibilityElement(children: .combine)
    }
    private var subject: String? {
        guard let id = operation.objectID, let workspace = model.workspace else { return nil }
        return workspace.order(id)?.title ?? workspace.ticket(id)?.title ?? workspace.repair(id)?.deviceName
    }
}

/// Konflikt oder Ablehnung: Nichts geschieht ohne ausdrückliche Wahl.
private struct DecisionView: View {
    private struct Recovery: Identifiable {
        let operation: PendingOperation
        let time: ManualTime
        var id: String { operation.id }
    }
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var asksForDiscard = false
    @State private var recovery: Recovery?
    let id: String

    var body: some View {
        if let operation = model.state.operations.first(where: { $0.id == id }), operation.needsDecision {
            List {
                Section { OperationRow(operation: operation) }
                switch operation.status {
                case .conflict(let conflict): conflictSections(operation, conflict)
                case .rejected(_, let message): rejectionSections(operation, message)
                default: EmptyView()
                }
                Section { Button(L("sync.discard"), role: .destructive) { asksForDiscard = true } }
            }
            .navigationTitle(L("sync.needsDecision"))
            .navigationBarTitleDisplayMode(.inline)
            .sheet(item: $recovery) { ManualTimeView(recovering: $0.operation, time: $0.time) }
            .confirmationDialog(L("sync.discard"), isPresented: $asksForDiscard, titleVisibility: .visible) {
                Button(L("sync.discard"), role: .destructive) { Task { await model.discard(operation); dismiss() } }
                Button(L("action.cancel"), role: .cancel) {}
            } message: { Text(L("sync.discardText", model.followers(of: operation))) }
        } else { ContentUnavailableView(L("sync.decided"), systemImage: "checkmark.circle") }
    }

    @ViewBuilder private func rejectionSections(_ operation: PendingOperation, _ message: String) -> some View {
        Section(L("sync.reason")) { Text(message.isEmpty ? L("error.server") : message) }
        if let time = model.workspace?.recoverable(operation, until: Date()) {
            Section { Button(L("time.recover")) { recovery = Recovery(operation: operation, time: time) } } footer: { Text(L("time.recoverText")) }
        }
        Section { Button(L("action.retry")) { Task { await model.retry(operation) } } }
    }

    @ViewBuilder private func conflictSections(_ operation: PendingOperation, _ conflict: Conflict) -> some View {
        Section { Text(L("conflict.text")) }
        ForEach(conflict.fields) { field in
            Section(L("field.\(field.name)")) {
                LabeledContent(L("conflict.before"), value: text(operation, field.name, field.before))
                LabeledContent(L("conflict.theirs"), value: text(operation, field.name, field.theirs))
                LabeledContent(L("conflict.mine"), value: text(operation, field.name, field.mine))
            }
        }
        Section {
            Button(L("conflict.keepTheirs")) { Task { await model.keepTheirs(operation) } }
            Button(L("conflict.keepMine")) { Task { await model.keepMine(operation) } }
        } footer: { Text(L("conflict.hint")) }
    }
    private func text(_ operation: PendingOperation, _ field: String, _ value: JSONValue) -> String {
        if let number = value.intValue { return field == "priority" ? L("priority.\(number)") : "\(number)" }
        guard let raw = value.stringValue, !raw.isEmpty else { return L("conflict.empty") }
        guard case .command(let command) = operation.request else { return raw }
        switch (command.action, field) {
        case (.updateItem, "State"): return L("item.\(raw)")
        case (.orderStatus, "Status"): return L("order.status.\(raw)")
        case (.ticketStatus, "Status"): return L("ticket.status.\(raw)")
        case (.repairStatus, "status"), (.handOverRepair, "status"): return L("repair.status.\(raw)")
        case (.recordCheck, "result"): return L("check.\(raw)")
        case (.updateRepair, "backupDuty"): return L("repair.backup.\(raw)")
        case (.updateRepair, "accessDuty"): return L("repair.access.\(raw)")
        case (.updateRepair, "budgetLimit"): return Format.euro(raw)
        default: return raw
        }
    }
}
