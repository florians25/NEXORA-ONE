import NexoraCore
import SwiftUI
import UIKit

/// Kundenakte für unterwegs: anrufen, hinfahren, sehen, was offen und was da ist. Kommt vom Server und braucht Netz.
struct CustomerFileView: View {
    @Environment(AppModel.self) private var model
    let id: ObjectID
    var body: some View {
        RemoteView(load: { try await model.api.customerFile(id) }) { file, _ in CustomerFilePage(file: file) }
    }
}

private struct CustomerFilePage: View {
    @State private var search = ""
    let file: CustomerFile

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text(file.name).font(.title3.bold())
                    Text(file.number).font(.subheadline).foregroundStyle(.secondary)
                    if file.blocked { Label(L("customer.blocked"), systemImage: "hand.raised").labelStyle(.compact).foregroundStyle(Theme.bad) }
                }
                reach(phone: file.phone, email: file.email)
                if let finance = file.finance, (Quantity.decimal(finance.open) ?? 0) > 0 {
                    LabeledContent(L("customer.open"), value: Format.euro(finance.open))
                    if (Quantity.decimal(finance.overdue) ?? 0) > 0 { LabeledContent(L("customer.overdue")) { Text(Format.euro(finance.overdue)).foregroundStyle(Theme.bad) } }
                }
            }
            if let accounts = file.accounts, !accounts.isEmpty {
                Section(L("customer.accounts")) {
                    ForEach(accounts) { q in
                        LabeledContent {
                            Text(q.isTime ? L("customer.hours", q.hours) : Format.euro(q.free)).monospacedDigit().foregroundStyle(q.isUsedUp ? Theme.bad : Color.primary)
                        } label: { Text(q.name); Text(q.contract) }
                    }
                }
            }
            if !file.contacts.isEmpty {
                Section(L("customer.contacts")) {
                    ForEach(file.contacts) { c in
                        VStack(alignment: .leading, spacing: 8) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(c.name).font(.headline)
                                let details = [c.jobTitle, c.site ?? "", c.isPrimary ? L("customer.primary") : ""].filter { !$0.isEmpty }.joined(separator: " · ")
                                if !details.isEmpty { Text(details).font(.caption).foregroundStyle(.secondary) }
                            }
                            ForEach(c.numbers, id: \.self) { n in if let url = Links.phone(n) { Link(destination: url) { Label(n, systemImage: "phone").labelStyle(.compact) } } }
                            if let url = Links.mail(c.email) { Link(destination: url) { Label(c.email, systemImage: "envelope").labelStyle(.compact) } }
                        }
                        .buttonStyle(.borderless)
                    }
                }
            }
            if !file.sites.isEmpty {
                Section(L("customer.sites")) {
                    ForEach(file.sites) { s in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(s.name).font(.headline)
                            if let url = Links.navigation(to: s.address) { Link(destination: url) { Label(s.address, systemImage: "map").labelStyle(.compact) } }
                            if !s.accessNote.isEmpty { Label(s.accessNote, systemImage: "key").labelStyle(.compact).font(.subheadline) }
                            CopyButton(text: s.address, title: L("order.copyAddress"))
                        }
                        .buttonStyle(.borderless)
                    }
                }
            }
            visits(L("customer.orders"), file.orders)
            if let tickets = file.tickets, !tickets.isEmpty {
                Section(L("customer.tickets")) {
                    ForEach(tickets) { t in
                        RouteLink(.ticket(t.id)) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(t.title).font(.headline)
                                HStack(spacing: 12) { Text([t.number, L("ticket.status.\(t.status)")].joined(separator: " · ")).font(.caption).foregroundStyle(.secondary); PriorityLabel(priority: t.priority) }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
            }
            visits(L("customer.visits"), file.visits)
            if let contracts = file.contracts, !contracts.isEmpty {
                Section(L("customer.contracts")) { ForEach(contracts) { c in LabeledContent { Text(c.endsOn.map { L("customer.until", Format.day(iso: $0)) } ?? "") } label: { Text(c.title); Text(c.number) } } }
            }
            if let all = file.devices, !all.isEmpty {
                let found = file.devices(matching: search)
                Section(L("customer.devices", all.count)) {
                    if all.count > 5 { TextField(L("customer.searchDevice"), text: $search).autocorrectionDisabled().textInputAutocapitalization(.never) }
                    ForEach(found) { d in
                        RouteLink(.device(d.id)) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(d.name)
                                Text([d.serialNumber, d.number, d.site ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
                                if let until = d.warrantyUntil { Text(L("customer.warranty", Format.day(iso: until))).font(.caption).foregroundStyle(.secondary) }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                    if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(.secondary) }
                }
            }
        }
        .navigationTitle(L("customer.title"))
        .navigationBarTitleDisplayMode(.inline)
    }
    @ViewBuilder private func reach(phone: String, email: String) -> some View {
        if let url = Links.phone(phone) { Link(destination: url) { Label(phone, systemImage: "phone") } }
        if let url = Links.mail(email) { Link(destination: url) { Label(email, systemImage: "envelope") } }
    }
    @ViewBuilder private func visits(_ title: String, _ list: [CustomerFile.Visit]) -> some View {
        if !list.isEmpty {
            Section(title) {
                ForEach(list) { v in
                    RouteLink(.order(v.id)) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(v.title).font(.headline)
                            Text([v.number, v.completedAt.map(Format.dateTime) ?? v.nextAt.map(Format.dateTime) ?? "", v.leadName ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
                            if let summary = v.workSummary, !summary.isEmpty { Text(summary).font(.subheadline).lineLimit(4) } else { StatusLabel(order: v.status) }
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        }
    }
}

/// Kopiert in die Zwischenablage und sagt, dass es geklappt hat
struct CopyButton: View {
    @State private var isCopied = false
    let text: String
    let title: String
    var body: some View {
        Button(isCopied ? L("action.copied") : title, systemImage: isCopied ? "checkmark" : "doc.on.doc") {
            UIPasteboard.general.string = text
            isCopied = true
            Task { try? await Task.sleep(for: .seconds(2)); isCopied = false }
        }
        .labelStyle(.compact)
    }
}

/// Wissensartikel suchen
struct KnowledgeView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var found: [ArticleHit]?
    @State private var failure: String?
    var body: some View {
        List {
            if let failure { Label(failure, systemImage: "wifi.exclamationmark").foregroundStyle(.secondary) }
            else if let found {
                ForEach(found) { hit in
                    NavigationLink { ArticleView(id: hit.id) } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(hit.title).font(.headline)
                            if !hit.summary.isEmpty { Text(hit.summary).font(.subheadline).foregroundStyle(.secondary).lineLimit(3) }
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(.secondary) }
            } else { Text(L("knowledge.hint")).foregroundStyle(.secondary) }
        }
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: Text(L("knowledge.search")))
        .task(id: search) {
            let text = search.trimmingCharacters(in: .whitespaces)
            guard text.count >= 2 else { (found, failure) = (nil, nil); return }
            guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
            do {
                let new = try await model.api.searchKnowledge(text)
                if !Task.isCancelled { (found, failure) = (new, nil) }
            } catch { if !Task.isCancelled { (found, failure) = (nil, Notice(error).text) } }
        }
        .navigationTitle(L("knowledge.title"))
    }
}

struct ArticleView: View {
    @Environment(AppModel.self) private var model
    let id: ObjectID
    var body: some View {
        RemoteView(load: { try await model.api.article(id) }) { article, _ in
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(article.title).font(.title.bold()).accessibilityAddTraits(.isHeader)
                    Text([article.number, article.category ?? "", Format.dateTime(article.publishedAt)].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
                    ForEach(Array(article.blocks.enumerated()), id: \.offset) { _, block in BlockView(block: block) }
                    ForEach(article.files.filter { $0.isPDF }) { file in
                        NavigationLink { DocumentView(title: file.fileName) { try await model.api.articleFile(file.url) } } label: { Label(file.fileName, systemImage: "doc.richtext") }
                    }
                }
                .frame(maxWidth: 720, alignment: .leading).padding().frame(maxWidth: .infinity)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct BlockView: View {
    let block: ArticleBlock
    var body: some View {
        switch block {
        case .heading(let level, let runs): styled(runs).font(level == 2 ? .title2.bold() : .headline).padding(.top, 6).accessibilityAddTraits(.isHeader)
        case .paragraph(let runs): styled(runs).textSelection(.enabled)
        case .quote(let runs): styled(runs).foregroundStyle(.secondary).padding(.leading, 12).overlay(alignment: .leading) { Rectangle().fill(Theme.accent).frame(width: 3) }
        case .code(let text): ScrollView(.horizontal) { Text(text).font(.footnote.monospaced()).textSelection(.enabled).padding(12) }.background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 8))
        case .list(let isOrdered, let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { index, runs in
                    HStack(alignment: .firstTextBaseline, spacing: 8) { Text(isOrdered ? "\(index + 1)." : "•").monospacedDigit(); styled(runs) }
                }
            }
        case .table(let header, let rows):
            ScrollView(.horizontal) {
                Grid(alignment: .topLeading, horizontalSpacing: 16, verticalSpacing: 8) {
                    GridRow { ForEach(Array(header.enumerated()), id: \.offset) { _, cell in styled(cell).bold() } }
                    Divider()
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in GridRow { ForEach(Array(row.enumerated()), id: \.offset) { _, cell in styled(cell) } } }
                }
                .font(.subheadline)
            }
        case .image(let path, let label): ArticlePicture(path: path, label: label)
        }
    }
    private func styled(_ runs: [ArticleRun]) -> Text {
        var out = AttributedString()
        for run in runs {
            var part = AttributedString(run.text)
            var intent: InlinePresentationIntent = []
            if run.bold { intent.insert(.stronglyEmphasized) }
            if run.italic { intent.insert(.emphasized) }
            if run.code { intent.insert(.code) }
            if !intent.isEmpty { part.inlinePresentationIntent = intent }
            // Nur echte Webadressen; Verweise innerhalb der Anwendung führen in der App nirgendwohin
            if let link = run.link, let url = URL(string: link), ["http", "https", "mailto"].contains(url.scheme ?? "") { part.link = url }
            out += part
        }
        return Text(out)
    }
}

private struct ArticlePicture: View {
    @Environment(AppModel.self) private var model
    @State private var image: UIImage?
    @State private var isMissing = false
    let path: String
    let label: String
    var body: some View {
        Group {
            if let image { Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 420).clipShape(RoundedRectangle(cornerRadius: 8)).accessibilityLabel(label) }
            else if isMissing { Label(label.isEmpty ? L("state.notLoaded") : label, systemImage: "photo").foregroundStyle(.secondary) }
            else { ProgressView().accessibilityLabel(L("state.loading")).frame(maxWidth: .infinity, minHeight: 120) }
        }
        .task {
            if let data = try? await model.api.articleFile(path), let loaded = UIImage(data: data) { image = loaded } else if !Task.isCancelled { isMissing = true }
        }
    }
}

/// Name des Kunden; mit den nötigen Rechten führt er zur Akte
struct CustomerLink: View {
    @Environment(AppModel.self) private var model
    let id: ObjectID?
    var body: some View {
        if let id, let name = model.workspace?.partner(id)?.name {
            if !Reference.isPending(id), ["order.internal", "partner.read"].allSatisfy({ model.workspace?.snapshot.may($0) == true }) {
                RouteLink(.customerFile(id)) { Label(name, systemImage: "person.text.rectangle") }
            } else { Label(name, systemImage: "person") }
        }
    }
}
