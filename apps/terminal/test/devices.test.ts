import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Person, startSystem } from "./driver.ts";

let s: Awaited<ReturnType<typeof startSystem>>, p: Person, device: Record<string, unknown>;
beforeAll(async () => {
  s = await startSystem(); p = new Person(s.url, 116, 40); await p.signIn("inhaber@nordlicht.example");
  const partner = (await p.app.api.list("BusinessPartners", { filter: "Name eq 'Bäckerei Lindental GmbH'", top: 1 })).rows[0]!;
  device = await p.app.api.create("ConfigurationItems", { PartnerID: partner.ID, Name: "Etikettendrucker Filiale", Type: "printer", Manufacturer: "Norvik", Model: "LP-20", SerialNumber: "SUCH-4711" });
});
afterAll(async () => { p?.desk.stop(); await s?.stop(); });
const go = async (q: string) => { await p.home(); await p.press(q, "ENTER"); };
const latest = async (set: string, expand: string) => (await p.app.api.list(set, { orderby: "CreatedAt desc", top: 1, expand })).rows[0]!;

describe("Gerätesuche beim Anlegen", () => {
  it("füllt die Geräteannahme aus der Seriennummer, ohne dass vorher ein Kunde gewählt ist", async () => {
    await go("ga"); p.see("Geräteannahme", "Gerät suchen");
    await p.press("F5"); expect(p.focus).toContain("Gerät suchen"); await p.press("SUCH-4711", "ENTER");
    p.see("Bäckerei Lindental GmbH", "Norvik", "LP-20", "Drucker");
  });
  it("übernimmt Kunde und Gerät in Ticket und Serviceauftrag", async () => {
    await go("tn"); await p.press("F5", "such-4711", "ENTER"); p.see("Bäckerei Lindental GmbH", "Etikettendrucker Filiale  SUCH-4711");
    for (let i = 0; i < 12 && !p.focus.includes("Titel"); i++) await p.press("ENTER");
    await p.press("Druckt blass", "ENTER", "Seit gestern", "F10"); expect(p.status, p.text).toMatch(/^Ticket \d+ angelegt/);
    expect(((await latest("Tickets", "Items")).Items as { CiID: string }[]).map((x) => x.CiID)).toEqual([device.ID]);
    await go("sn"); p.see("Serviceauftrag erfassen"); await p.press("F5", "SUCH-4711", "ENTER");
    for (let i = 0; i < 12 && !p.focus.includes("Titel"); i++) await p.press("ENTER");
    await p.press("Drucker vor Ort prüfen", "F10"); expect(p.status, p.text).toMatch(/^Serviceauftrag \d+ angelegt/);
    expect(((await latest("ServiceOrders", "Assets")).Assets as { CiID: string }[]).map((x) => x.CiID)).toEqual([device.ID]);
  });
  it("findet Geräte über den Namen des Kunden und nimmt bei anderem Kunden das Gerät wieder heraus", async () => {
    await go("tn"); await p.press("F5", "Lindental", "ENTER"); p.see("Etikettendrucker Filiale"); await p.choose("Etikettendrucker Filiale"); p.see("SUCH-4711");
    await p.press("UP"); for (let i = 0; i < 40; i++) await p.press("\x7f");
    await p.press("Kanzlei Voss", "ENTER"); expect(p.text).not.toContain("SUCH-4711");
  });
});
