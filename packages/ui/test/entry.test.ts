import { expect, test } from "vitest";
import { portalAddress } from "../src/nexora/ui/service/entry.ts";

const id = "0b6b2f0e-5c1d-4a57-9f0e-2f4f3b1f6a10";

// Kunden mit alten Links auf die interne Anwendung landen bei derselben Sache im Portal
test.each([
  ["", "/portal/"], ["#/", "/portal/"], ["#/tickets", "/portal/#/tickets"], ["#/tickets?mode=board", "/portal/#/tickets"], [`#/tickets/${id}`, `/portal/#/tickets/${id}`],
  [`#/assets/${id}`, `/portal/#/devices/${id}`], [`#/orders/${id}`, `/portal/#/visits/${id}`], [`#/knowledge/article/${id}`, `/portal/#/knowledge/${id}`],
  [`#/catalog/service/${id}`, `/portal/#/catalog/${id}`], ["#/catalog/orders", "/portal/#/catalog"], ["#/profile", "/portal/#/account"],
])("%s führt zu %s", (from, to) => { expect(portalAddress(from)).toBe(to); });

test.each(["#/users", "#/knowledge/editorial", "#//example.org", "#/https://example.org", "#/tickets/../../x"])("%s führt höchstens zur Startseite des Portals", (from) => {
  expect(portalAddress(from)).toBe("/portal/");
});
