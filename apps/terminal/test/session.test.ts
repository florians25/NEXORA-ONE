import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Person, PASSWORD, startSystem } from "./driver.ts";

let s: Awaited<ReturnType<typeof startSystem>>;
beforeAll(async () => { s = await startSystem(); });
afterAll(async () => { await s.stop(); });

describe("Anmeldung und Sperre", () => {
  it("weist ein falsches Passwort zurück und meldet dann an", async () => {
    const p = new Person(s.url);
    await p.rest(); await p.press("inhaber@nordlicht.example", "ENTER", "falsch-falsch-1", "ENTER");
    expect(p.app.api.session).toBeNull();
    await p.press("\x15", PASSWORD, "ENTER");
    await p.until("Hauptmenü"); p.see("Kim Petersen");
  });
  it("sperrt, wechselt die Person und entsperrt mit PIN ohne das offene Fenster zu verlieren", async () => {
    const p = new Person(s.url);
    await p.signIn("inhaber@nordlicht.example");
    await p.press("91", "ENTER", "4711", "ENTER", "4711", "ENTER");
    if (p.text.includes("Bitte bestätigen")) await p.press(PASSWORD, "ENTER", "ENTER");
    p.see("PIN festgelegt");
    await p.press("1", "ENTER"); p.see("Tickets");
    await p.press("F11"); await p.until("PIN:"); p.see("GESPERRT"); expect(p.text).not.toContain("Warteschlange");
    await p.press("F2", "technik@nordlicht.example", "ENTER", PASSWORD, "ENTER"); await p.until("Hauptmenü"); p.see("Alex Brandt");
    await p.press("F11"); p.see("Kim Petersen", "Alex Brandt");
    await p.press("1", "0000", "ENTER"); p.see("GESPERRT");
    await p.press("4711", "ENTER"); p.see("Tickets", "Kim Petersen"); expect(p.text).not.toContain("GESPERRT");
  });
  it("beendet die Sitzung nach fünf falschen PIN-Eingaben", async () => {
    const p = new Person(s.url);
    await p.signIn("inhaber@nordlicht.example");
    await p.press("F11"); await p.until("PIN:");
    for (let i = 0; i < 5; i++) await p.press("9999", "ENTER");
    p.see("Anmeldung"); expect(p.desk.seats).toHaveLength(0);
  });
  it("führt bei abgelaufener Sitzung zur Anmeldung zurück", async () => {
    const p = new Person(s.url);
    await p.signIn("technik@nordlicht.example");
    await p.app.api.call("POST", "/api/v1/auth/logout");
    await p.press("1", "ENTER");
    p.see("Anmeldung", "abgelaufen"); expect(p.desk.seats).toHaveLength(0);
  });
});
