import Foundation

/// Lage einer Reparatur, soweit sie über den nächsten Schritt entscheidet
struct RepairFacts: Codable, Sendable, Equatable {
    struct Checks: Codable, Sendable, Equatable { var diagnosis: Int; var quality: Int }
    var status: String, billing: String
    var condition: String, accessories: String, symptom: String, diagnosis: String, workSummary: String, serialNumber: String, serialMissingReason: String
    var backupDuty: String?, accessDuty: String?
    var authorised: Bool, overBudget: Bool, estimateOpen: Bool
    var openMaterial: Int, issuedMaterial: Int, openChecks: Checks, failedChecks: Int
    var openRma: Int, openLoans: Int, openOldParts: Int, openErasures: Int
}

/// Dieselben Regeln wie `repairSteps` auf dem Server (packages/domain/src/repair.ts), damit die App auch ohne Verbindung sagt, was als Nächstes geht
/// und was dafür fehlt. Beide Seiten prüfen gegen Tests/…/Fixtures/repair-steps.json. Das letzte Wort hat bei der Übertragung der Server.
enum RepairRules {
    static let flow = ["registered", "received", "diagnosis", "waiting_approval", "parts", "in_repair", "quality", "ready", "handed_over", "closed"]
    private static let transitions = [
        "registered": ["received", "cancelled"], "received": ["diagnosis", "cancelled"], "diagnosis": ["waiting_approval", "parts", "in_repair", "external", "ready", "cancelled"],
        "waiting_approval": ["diagnosis", "parts", "in_repair", "external", "ready", "cancelled"], "parts": ["in_repair", "diagnosis", "waiting_approval", "external", "ready", "cancelled"],
        "in_repair": ["quality", "parts", "waiting_approval", "external", "diagnosis", "ready"], "external": ["in_repair", "quality", "diagnosis", "ready"], "quality": ["ready", "in_repair"], "ready": ["handed_over", "in_repair"], "handed_over": ["closed"],
    ]
    static let freeBilling: Set<String> = ["warranty", "contract", "goodwill"]

    static func progress(_ status: String) -> Int {
        guard let at = flow.firstIndex(of: status == "external" ? "in_repair" : status) else { return 0 }
        return Int((Double(at) / Double(flow.count - 1) * 100).rounded())
    }
    /// `releases`: darf die Endprüfung freigeben
    static func steps(_ r: RepairFacts, releases: Bool) -> [Repair.Step] {
        (transitions[r.status] ?? []).filter { !(r.status == "quality" && $0 == "ready") || releases }.map { Repair.Step(to: $0, issues: issues(r, $0)) }
    }

    private static func issues(_ r: RepairFacts, _ to: String) -> [String] {
        var found: [String] = []
        func need(_ issue: String, _ ok: Bool) { if !ok, !found.contains(issue) { found.append(issue) } }
        let filled = { (s: String) in !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        func authorised() { need(r.overBudget ? "REPAIR_BUDGET" : "REPAIR_NOT_AUTHORISED", r.authorised) }

        if to == "received" {
            need("symptom", filled(r.symptom)); need("condition", filled(r.condition)); need("accessories", filled(r.accessories))
            need("serialNumber", filled(r.serialNumber) || filled(r.serialMissingReason))
            need("backupDuty", r.backupDuty != nil); need("accessDuty", r.accessDuty != nil)
        }
        if to == "waiting_approval" { need("REPAIR_ESTIMATE_MISSING", r.estimateOpen) }
        if ["parts", "in_repair", "external", "quality"].contains(to) { need("diagnosis", filled(r.diagnosis)) }
        // Zurück aus Endprüfung oder Abholbereit geht immer: Nur dort lässt sich bei Mehrkosten ein neuer Voranschlag stellen
        let putBack = ["quality", "ready"].contains(r.status) && (flow.firstIndex(of: to) ?? flow.count) < (flow.firstIndex(of: r.status) ?? 0)
        if (!putBack && ["parts", "in_repair", "quality"].contains(to)) || (to == "external" && !freeBilling.contains(r.billing)) { authorised() }
        if to == "quality" {
            need("workSummary", filled(r.workSummary)); need("REPAIR_MATERIAL_OPEN", r.openMaterial == 0); need("REPAIR_RMA_OPEN", r.openRma == 0)
        }
        if to == "ready" {
            need("REPAIR_RMA_OPEN", r.openRma == 0); need("REPAIR_ERASURE_OPEN", r.openErasures == 0)
            if r.status == "quality" {
                need("REPAIR_MATERIAL_OPEN", r.openMaterial == 0)
                authorised()
                need("REPAIR_CHECKS_FAILED", r.failedChecks == 0)
            } else {
                // Ohne Reparatur abholbereit; das Ergebnis fragt die App beim Schritt selbst ab
                need("diagnosis", filled(r.diagnosis)); need("REPAIR_MATERIAL_ISSUED", r.issuedMaterial == 0)
            }
        }
        if to == "cancelled" { need("REPAIR_MATERIAL_ISSUED", r.issuedMaterial == 0); need("REPAIR_LOAN_OPEN", r.openLoans == 0); need("REPAIR_RMA_OPEN", r.openRma == 0) }
        if to == "closed" { need("REPAIR_LOAN_OPEN", r.openLoans == 0); need("REPAIR_OLD_PART_OPEN", r.openOldParts == 0); need("REPAIR_ERASURE_OPEN", r.openErasures == 0) }
        return found
    }
    /// Bewertet einen Messwert gegen seine Grenzen; nil, wenn keine gesetzt ist
    static func within(_ value: String, _ min: String?, _ max: String?) -> Bool? {
        guard min != nil || max != nil, let value = Quantity.decimal(value) else { return nil }
        return (min.flatMap(Quantity.decimal).map { value >= $0 } ?? true) && (max.flatMap(Quantity.decimal).map { value <= $0 } ?? true)
    }
}

extension Repair {
    var facts: RepairFacts {
        let required = checks.filter(\.required), count = { (phase: String, result: String) in required.filter { $0.phase == phase && $0.result == result }.count }
        return RepairFacts(
            status: status, billing: billing, condition: condition, accessories: accessories, symptom: symptom, diagnosis: diagnosis, workSummary: workSummary, serialNumber: serialNumber, serialMissingReason: serialMissingReason, backupDuty: backupDuty, accessDuty: accessDuty,
            authorised: approval.authorised, overBudget: approval.overBudget, estimateOpen: open.estimate, openMaterial: parts.filter { $0.open > 0 }.count, issuedMaterial: parts.filter { (Quantity.decimal($0.issued) ?? 0) > 0 }.count,
            openChecks: .init(diagnosis: count("diagnosis", "open"), quality: count("quality", "open")), failedChecks: count("quality", "failed"),
            openRma: open.rma, openLoans: open.loans, openOldParts: open.oldParts, openErasures: open.erasures)
    }
    /// Nach einer vorgemerkten Eingabe: Fortschritt, offene Punkte und mögliche Schritte neu bestimmen.
    mutating func refresh(_ permissions: Set<String>) {
        let facts = facts
        (open.material, open.checks, progress) = (facts.openMaterial, facts.openChecks.diagnosis + facts.openChecks.quality, RepairRules.progress(status))
        transitions = permissions.contains("repair.write") ? RepairRules.steps(facts, releases: permissions.contains("repair.release")) : []
    }
    /// Ein neues Limit wirkt sofort; ein angenommener Voranschlag gilt weiter, wenn er höher liegt.
    mutating func applyBudget() {
        guard !RepairRules.freeBilling.contains(billing), approval.source != "estimate" || (Quantity.decimal(budgetLimit ?? "") ?? 0) > (Quantity.decimal(approval.limit ?? "") ?? 0) else { return }
        let limit = budgetLimit.flatMap(Quantity.decimal), total = Quantity.decimal(approval.total ?? "0") ?? 0
        (approval.limit, approval.source) = (budgetLimit, budgetLimit == nil ? nil : "budget")
        approval.overBudget = limit.map { total > $0 } ?? false
        // Ohne Limit genügt der Auftrag selbst, solange kein Voranschlag auf Antwort wartet; das letzte Wort hat der Server
        approval.authorised = (limit != nil || !open.estimate) && !approval.overBudget
    }
}
