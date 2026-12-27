import { describe, expect, it } from "vitest";
import {
  allowedChangeTransitions, allowedMajorTransitions, allowedProblemTransitions, applyRules, assessChange, canDecideChange, checkRule, componentState, DEFAULT_PRIORITY_MATRIX, expiryStep,
  isValidPriorityMatrix, olaState, parseAlert, priorityFromMatrix, priorityOf, validateChangeStep, validateProblemChange, type AssignmentRule, type OlaClock, type RuleTicket,
} from "../src/index.ts";

const can = (...permissions: string[]) => ({ permissions: new Set(permissions) });

describe("Prioritätsmatrix", () => {
  it("entspricht im Standard der bisherigen Rechnung", () => {
    for (const i of [1, 2, 3]) for (const u of [1, 2, 3]) expect(priorityFromMatrix(DEFAULT_PRIORITY_MATRIX, i, u)).toBe(priorityOf(i, u));
  });
  it("lehnt widersprüchliche Matrizen ab", () => {
    expect(isValidPriorityMatrix(DEFAULT_PRIORITY_MATRIX)).toBe(true);
    expect(isValidPriorityMatrix([1, 2, 3, 1, 3, 4, 3, 4, 4])).toBe(true);
    expect(isValidPriorityMatrix([2, 1, 3, 2, 3, 4, 3, 4, 4])).toBe(false); // dringender, aber niedriger
    expect(isValidPriorityMatrix([3, 3, 3, 2, 3, 4, 3, 4, 4])).toBe(false);
    expect(isValidPriorityMatrix([1, 2, 3])).toBe(false);
    expect(isValidPriorityMatrix([0, 2, 3, 2, 3, 4, 3, 4, 5])).toBe(false);
  });
});

describe("Problem", () => {
  it("verlangt das Schreibrecht und einen erlaubten Schritt", () => {
    expect(allowedProblemTransitions("new", can("problem.read"))).toEqual([]);
    expect(allowedProblemTransitions("new", can("problem.write"))).toEqual(["analysis", "cancelled"]);
    expect(allowedProblemTransitions("closed", can("problem.write"))).toEqual([]);
  });
  it("verlangt Ursache und Behelf für einen bekannten Fehler", () => {
    expect(validateProblemChange("analysis", { status: "known_error", cause: "Firmware" }).map((i) => i.field)).toEqual(["workaround"]);
    expect(validateProblemChange("known_error", { status: "resolved", cause: "Firmware", solution: "Update" })).toEqual([]);
    expect(validateProblemChange("resolved", { status: "analysis" }).map((i) => i.field)).toEqual(["note"]);
  });
});

describe("Change", () => {
  const draft = { status: "draft", approval: "none" } as const;
  it("führt jede Art auf ihren eigenen Weg", () => {
    const w = can("change.write");
    expect(allowedChangeTransitions({ ...draft, type: "standard" }, w)[0]).toBe("approved");
    expect(allowedChangeTransitions({ ...draft, type: "normal" }, w)[0]).toBe("approval");
    expect(allowedChangeTransitions({ ...draft, type: "emergency" }, w)[0]).toBe("implementing");
    expect(allowedChangeTransitions({ ...draft, type: "normal" }, can("change.read"))).toEqual([]);
  });
  it("genehmigt nur mit change.approve; ein Notfall schließt nicht ohne Entscheidung", () => {
    const pending = { type: "normal", status: "approval", approval: "pending" } as const;
    expect(canDecideChange(pending, can("change.write"))).toBe(false);
    expect(canDecideChange(pending, can("change.approve"))).toBe(true);
    const emergency = { type: "emergency", status: "review", approval: "pending" } as const;
    expect(allowedChangeTransitions(emergency, can("change.write"))).toEqual([]);
    expect(canDecideChange(emergency, can("change.approve"))).toBe(true);
    expect(allowedChangeTransitions({ ...emergency, approval: "approved" }, can("change.write"))).toEqual(["closed"]);
  });
  it("prüft den Plan vor der Genehmigung und das Ergebnis danach", () => {
    expect(validateChangeStep("draft", "approval", { description: "x" }).map((i) => i.field)).toEqual(["implementPlan", "testPlan", "backoutPlan", "plannedStart", "plannedEnd"]);
    expect(validateChangeStep("draft", "implementing", { description: "x", implementPlan: "x", backoutPlan: "x" })).toEqual([]);
    expect(validateChangeStep("implementing", "review", { outcome: "gut" })).toHaveLength(1);
    expect(validateChangeStep("review", "closed", {}).map((i) => i.field)).toEqual(["reviewNote"]);
  });
  it("bewertet nachvollziehbar und wird durch die CMDB nur strenger", () => {
    const safe = { impact: 3, tested: true, reversible: true, routine: true, criticality: null, affected: 0, partners: 0 };
    expect(assessChange(safe)).toEqual({ impact: 3, impactReasons: ["OWN"], likelihood: 3, likelihoodReasons: [], risk: 3 });
    expect(assessChange({ ...safe, criticality: 1 })).toMatchObject({ impact: 1, impactReasons: ["OWN", "CRITICALITY"], risk: 2 });
    expect(assessChange({ ...safe, impact: 1, criticality: 3 })).toMatchObject({ impact: 1, impactReasons: ["OWN"] });
    expect(assessChange({ ...safe, affected: 12, tested: false })).toMatchObject({ impact: 1, likelihood: 2, risk: 1 });
    expect(assessChange({ ...safe, tested: false, reversible: false, routine: false })).toMatchObject({ likelihood: 1, risk: 2 });
    expect(assessChange({ ...safe, partners: 2 }).impactReasons).toEqual(["OWN", "MANY_PARTNERS"]);
  });
});

it("Major Incident: abgeschlossen ist endgültig, gelöst lässt sich wieder öffnen", () => {
  expect(allowedMajorTransitions("resolved", can("ticket.write"))).toEqual(["investigating", "closed"]);
  expect(allowedMajorTransitions("closed", can("ticket.write"))).toEqual([]);
  expect(allowedMajorTransitions("investigating", can("ticket.read"))).toEqual([]);
});

it("Statusseite: schlechtester laufender Zustand gewinnt, geplante Wartung zählt noch nicht", () => {
  const e = (kind: string, state: string, severity: string) => ({ kind, state, severity });
  expect(componentState([])).toBe("operational");
  expect(componentState([e("maintenance", "scheduled", "maintenance"), e("incident", "resolved", "major")])).toBe("operational");
  expect(componentState([e("maintenance", "in_progress", "maintenance"), e("incident", "identified", "partial")])).toBe("partial");
});

describe("Zuordnungsregeln", () => {
  const rule = (r: Partial<AssignmentRule>): AssignmentRule =>
    ({ id: "r", name: "R", stop: false, categoryId: null, partnerId: null, sender: "", keywords: "", setQueueId: null, setAssigneeId: null, setPriority: null, setTagId: null, ...r });
  const t: RuleTicket = { categoryId: "netz", partnerId: "p1", senders: ["mara@lindental.example"], title: "VPN bricht ab", description: "Seit dem Firewall-Update keine Verbindung." };
  it("verlangt alle gesetzten Bedingungen", () => {
    expect(checkRule(rule({ categoryId: "netz", keywords: "VPN" }), t).matches).toBe(true);
    expect(checkRule(rule({ categoryId: "druck", keywords: "vpn" }), t)).toEqual({ matches: false, met: ["keywords"], failed: ["category"] });
    expect(checkRule(rule({}), t).matches).toBe(false);
  });
  it("vergleicht Wörter, Wortfolgen und Wortanfänge", () => {
    const hit = (keywords: string) => checkRule(rule({ keywords }), t).matches;
    expect([hit("fire"), hit("fire*"), hit("firewall-update"), hit("drucker, vpn"), hit("vpn bricht"), hit("***")]).toEqual([false, true, true, true, true, false]);
  });
  it("vergleicht Absender als Adresse oder Domain", () => {
    const hit = (sender: string) => checkRule(rule({ sender }), t).matches;
    expect([hit("mara@lindental.example"), hit("@lindental.example"), hit("lindental.example"), hit("tal.example"), hit("ara@lindental.example")]).toEqual([true, true, true, false, false]);
  });
  it("je Feld gewinnt die erste Regel, Tags sammeln sich, stop beendet", () => {
    const rules = [
      rule({ id: "1", keywords: "vpn", setQueueId: "netz", setTagId: "a" }), rule({ id: "2", partnerId: "p1", setQueueId: "andere", setPriority: 1, setTagId: "b", stop: true }),
      rule({ id: "3", keywords: "vpn", setAssigneeId: "x" })];
    const { result, applied } = applyRules(rules, t);
    expect(result).toEqual({ queueId: "netz", assigneeId: null, priority: 1, tagIds: ["a", "b"] });
    expect(applied.map((a) => [a.rule.id, a.actions])).toEqual([["1", { queueId: "netz", tagIds: ["a"] }], ["2", { priority: 1, tagIds: ["b"] }]]);
  });
});

it("Ablaufwarnung meldet die engste erreichte Stufe", () => {
  const steps = [60, 30, 14, 7, 1];
  expect([90, 60, 31, 30, 8, 0, -1].map((d) => expiryStep(d, steps))).toEqual([null, 60, 60, 30, 14, 1, -1]);
});

describe("Meldungen", () => {
  it("übernimmt gültige Meldungen und benennt Fehler je Feld", () => {
    expect(parseAlert({ key: "disk:srv1", severity: "critical", title: "Platte voll", device: "srv1" }).alert).toEqual(
      { key: "disk:srv1", status: "firing", severity: 1, title: "Platte voll", description: "", device: "srv1", customer: "" });
    expect(parseAlert({ key: "disk:srv1", status: "resolved" }).alert?.status).toBe("resolved");
    expect(parseAlert({ severity: "egal", title: 5, status: "?" }).issues.map((i) => i.field).sort()).toEqual(["key", "severity", "status", "title"]);
    expect(parseAlert([]).alert).toBeNull();
    expect(parseAlert({ key: "a\u0000b", title: "x".repeat(201) }).issues).toEqual([{ field: "title", code: "TOO_LONG" }]);
  });
});

describe("Interne Fristen", () => {
  const at = (t: string) => Date.parse(`2026-03-${t}:00+01:00`);
  const days = Object.fromEntries([1, 2, 3, 4, 5].map((d) => [d, [["08:00", "17:00"]]])) as unknown as OlaClock["calendar"]["hours"];
  // Freitag, 6. März 2026, 16 Uhr; zwei Stunden bis zur Übernahme, neun bis zum Abschluss
  const clock: OlaClock = { takeoverMinutes: 120, completionMinutes: 540, calendar: { hours: days, timeZone: "Europe/Berlin", state: null, observeHolidays: true, closedDays: [] }, startedAt: at("06T16:00"), takenAt: null, endedAt: null, pausedAt: null, pauses: [] };
  it("rechnen nach Geschäftszeit über das Wochenende", () => {
    expect(olaState(clock, "takeover", at("09T08:30"))).toEqual({ state: "open", dueAt: at("09T09:00"), doneAt: null });
    expect(olaState(clock, "takeover", at("09T09:01"))?.state).toBe("late");
    expect(olaState({ ...clock, takenAt: at("09T09:00") }, "takeover", at("12T09:00"))?.state).toBe("met");
    expect(olaState({ ...clock, takenAt: at("09T09:01") }, "takeover", at("12T09:00"))?.state).toBe("missed");
    expect(olaState({ ...clock, takeoverMinutes: null }, "takeover", at("09T09:00"))).toBeNull();
  });
  it("Pausen verlängern die Frist, eine laufende Pause hält sie an, auch wenn sie schon überschritten ist, bleibt sie es", () => {
    const paused = { ...clock, pauses: [[at("09T08:00"), at("09T10:00")]] as const };
    expect(olaState(paused, "completion", at("09T12:00"))?.dueAt).toBe(at("10T09:00"));
    expect(olaState({ ...clock, pausedAt: at("09T08:30") }, "takeover", at("12T09:00"))?.state).toBe("paused");
    expect(olaState({ ...clock, pausedAt: at("09T10:30") }, "takeover", at("12T09:00"))?.state).toBe("late");
  });
  it("wer weitergibt oder löst, hat auch übernommen; eine Pause nach der Übernahme zählt für sie nicht", () => {
    expect(olaState({ ...clock, endedAt: at("09T08:30") }, "takeover", at("12T09:00"))).toMatchObject({ state: "met", doneAt: at("09T08:30") });
    expect(olaState({ ...clock, takenAt: at("09T09:30"), pauses: [[at("09T10:00"), at("09T12:00")]] }, "takeover", at("12T09:00"))?.state).toBe("missed");
  });
});
