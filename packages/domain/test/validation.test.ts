import { expect, test } from "vitest";
import { isCountryCode, isEmail, isPlausibleVatId, normalizeVatId, ROLE_TEMPLATES, validateAddress, validatePartner, validatePassword } from "../src/index.ts";

test("USt-IdNr.: Format und deutsche Prüfziffer", () => {
  expect(isPlausibleVatId("DE136695976")).toBe(true);
  expect(isPlausibleVatId("DE136695975")).toBe(false);
  expect(isPlausibleVatId("ATU12345678")).toBe(true);
  expect(isPlausibleVatId("US123456789")).toBe(false);
  expect(isPlausibleVatId("")).toBe(false);
  expect(normalizeVatId(" de 136.695-976 ")).toBe("DE136695976");
});

test("Adresse: PLZ-Regel gilt nur für Deutschland, Bundesland nur dort", () => {
  expect(validateAddress({ Country: "DE", PostalCode: "1010" })).toEqual([{ field: "PostalCode", code: "INVALID_POSTAL_CODE" }]);
  expect(validateAddress({ Country: "AT", PostalCode: "1010" })).toEqual([]);
  expect(validateAddress({ Country: "AT", FederalState: "DE-BY" })).toEqual([{ field: "FederalState", code: "INVALID_VALUE" }]);
  expect(isCountryCode("QX")).toBe(false);
  expect(isCountryCode("CH")).toBe(true);
});

test("Partner braucht Name und mindestens eine Rolle", () => {
  const codes = validatePartner({ Kind: "company", Status: "active" }).map((i) => `${i.field}:${i.code}`);
  expect(codes).toEqual(["Name:REQUIRED", "IsCustomer:ROLE_REQUIRED"]);
  expect(validatePartner({ Kind: "person", Status: "active", LastName: "Yilmaz", IsCustomer: true })).toEqual([]);
  expect(validatePartner({ Kind: "company", Status: "active", Name: "X", IsCustomer: true, Website: "javascript:alert(1)" })).toHaveLength(1);
});

test("Passwortregeln", () => {
  const codes = (pw: string) => validatePassword(pw, "petersen@nordlicht.example").map((i) => i.code);
  expect(codes("kurz")).toEqual(["PASSWORD_TOO_SHORT"]);
  expect(codes("petersen-2026-sommer")).toEqual(["PASSWORD_WEAK"]);
  expect(codes("aaaaaaaaaaaaaaaa")).toEqual(["PASSWORD_WEAK"]);
  expect(codes("vier zufällige wörter hier")).toEqual([]);
});

test("E-Mail-Prüfung", () => {
  for (const ok of ["a@b.de", "first.last+tag@sub.example.org"]) expect(isEmail(ok)).toBe(true);
  for (const no of ["a@b", "a b@c.de", "<a@b.de>", "@b.de", "a@.de"]) expect(isEmail(no)).toBe(false);
});

test("externe Rollen enthalten nie interne Rechte", () => {
  const allowed = ["partner.read", "ticket.read", "ticket.create", "ticket.approve", "ci.read", "knowledge.read", "catalog.read", "catalog.order", "order.read", "order.confirm", "sales.read", "sales.accept", "contract.read", "invoice.read", "repair.read", "repair.accept", "document.read", "project.read", "project.accept"];
  for (const role of ROLE_TEMPLATES.filter((r) => r.external)) expect(role.permissions.filter((p) => !allowed.includes(p))).toEqual([]);
});
