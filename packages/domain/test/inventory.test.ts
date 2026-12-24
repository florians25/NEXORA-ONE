import { describe, expect, test } from "vitest";
import { CI_GONE, CI_SPECS, CI_STATUSES, ciStatusIssues, cleanSpecs, countResult, scannedCode } from "../src/index.ts";

const fields = (issues: { field: string; code: string }[]) => issues.map((i) => `${i.field}:${i.code}`);

describe("Zustandswechsel", () => {
  const change = (from: string, status: string, more: object = {}, type = "workstation") => fields(ciStatusIssues(type, from, { status, reason: "Grund", ...more }));
  test("Begründung bei jedem Weg in und aus dem Abgang, sonst nicht", () => {
    expect(change("active", "stock", { reason: "" })).toEqual([]);
    for (const gone of CI_GONE) {
      expect(change("active", gone, { reason: " ", dataCarrier: gone === "lost" ? null : "none" })).toEqual(["reason:REQUIRED"]);
      expect(change(gone, "active", { reason: "" })).toEqual(["reason:REQUIRED"]);
    }
    expect(change("active", "active")).toEqual(["status:INVALID_VALUE"]);
    expect(change("active", "weg")).toEqual(["status:INVALID_VALUE"]);
  });
  test("Datenträger und Nachweis", () => {
    expect(change("active", "retired")).toEqual(["dataCarrier:REQUIRED"]);
    expect(change("active", "retired", {}, "domain")).toEqual([]);
    expect(change("active", "retired", { dataCarrier: "retained" })).toEqual([]);
    expect(change("active", "disposed", { dataCarrier: "retained" })).toEqual(["dataProof:REQUIRED"]);
    expect(change("active", "disposed", { dataCarrier: "erased", dataProof: "Protokoll 4" })).toEqual([]);
    expect(change("active", "lost", { dataCarrier: "erased", dataProof: "x" })).toEqual(["dataCarrier:INVALID_VALUE"]);
  });
  test("Bestand und Abgang teilen die Zustände auf", () => { expect(CI_STATUSES.filter((s) => !CI_GONE.includes(s))).toEqual(["planned", "stock", "active", "in_repair"]); });
});

test("Technische Daten: nur Erlaubtes, vereinheitlicht, leere entfallen", () => {
  expect(cleanSpecs("network", { mac: "aabb.ccdd.eeff", ip: "2001:db8::1", hostname: "sw-01" })).toEqual({ specs: { hostname: "sw-01", ip: "2001:db8::1", mac: "AA:BB:CC:DD:EE:FF" }, issues: [] });
  for (const ip of ["256.1.1.1", "01.1.1.1", "1.2.3", "::zz"]) expect([ip, fields(cleanSpecs("network", { ip }).issues)]).toEqual([ip, ["specs/ip:INVALID_VALUE"]]);
  expect(fields(cleanSpecs("service", { url: "javascript:alert(1)" }).issues)).toEqual(["specs/url:INVALID_VALUE"]);
  expect(cleanSpecs("domain", { registrar: "  " })).toEqual({ specs: {}, issues: [] });
  expect(fields(cleanSpecs("domain", { constructor: "x" }).issues)).toEqual(["specs/constructor:INVALID_VALUE"]);
  expect(Object.keys(CI_SPECS)).toHaveLength(12);
});

test("Fundort entscheidet über das Ergebnis; Schreibweise des Raums zählt nicht", () => {
  const item = { expected: true, gone: false, siteId: "a", room: "Büro 1" };
  expect(countResult(item, { siteId: "a", room: "" })).toBe("found");
  expect(countResult(item, { siteId: "a", room: " büro 1" })).toBe("found");
  expect(countResult(item, { siteId: "a", room: "Keller" })).toBe("misplaced");
  expect(countResult(item, { siteId: "b", room: "" })).toBe("misplaced");
  expect(countResult(item, { siteId: null, room: "" })).toBe("found");
  expect(countResult({ ...item, gone: true }, { siteId: "a", room: "" })).toBe("new");
});

test("Etikett: QR-Code trägt die Adresse, Strichcode die Nummer", () => {
  const id = "0b2f6c1e-1111-4222-8333-444455556666";
  expect(scannedCode(`https://nexora.example/#/assets/${id.toUpperCase()} `).id).toBe(id);
  expect(scannedCode(" CI-100001 ")).toEqual({ id: null, code: "CI-100001" });
});
