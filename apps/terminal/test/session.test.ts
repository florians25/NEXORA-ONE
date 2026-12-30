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
  it("führt bei abgelaufener Sitzung mit dem Passwort an dieselbe Stelle zurück", async () => {
    const p = new Person(s.url);
    await p.signIn("inhaber@nordlicht.example");
    await p.press("1", "ENTER"); p.see("Tickets"); const open = p.app.stack.length;
    await p.app.api.call("POST", "/api/v1/auth/logout");
    await p.press("F5"); p.see("Anmeldung", "Kim Petersen", "abgelaufen");
    await p.press("falsch-falsch-1", "ENTER"); p.see("Anmeldung"); expect(p.desk.seats).toHaveLength(1);
    await p.press("\x15", PASSWORD, "ENTER"); p.see("Tickets", "Wieder angemeldet"); expect(p.app.stack).toHaveLength(open);
    await p.press("F5"); p.see("Tickets"); expect(p.text).not.toContain("Anmeldung");
    // Auch hinter der Sperre bleibt alles stehen
    await p.press("F11"); await p.until("GESPERRT"); await p.desk.seats[0]!.api.call("POST", "/api/v1/auth/logout");
    await p.press("4711", "ENTER"); p.see("Anmeldung", "Weiterarbeiten"); expect(p.text).not.toContain("Warteschlange");
    await p.press(PASSWORD, "ENTER"); p.see("Tickets");
    // Ohne Passwort endet die Anmeldung
    await p.app.api.call("POST", "/api/v1/auth/logout"); await p.press("F5"); await p.press("ESC"); expect(p.desk.seats).toHaveLength(0);
  });
  it("meldet bei falschem Passwort in einer Bestätigung niemanden ab", async () => {
    const p = new Person(s.url);
    await p.signIn("technik@nordlicht.example");
    await p.press("1", "ENTER");
    await p.app.run(() => p.app.api.call("POST", "/api/v1/me/confirm", { password: "falsch-falsch-1" }));
    p.see("Tickets"); expect(p.app.api.session).not.toBeNull(); expect(p.desk.seats).toHaveLength(1);
  });
  it("sperrt von selbst nur im Hauptmenü, nie während etwas offen ist", async () => {
    const p = new Person(s.url);
    await p.signIn("technik@nordlicht.example");
    await p.press("1", "ENTER"); p.app.touched = Date.now() - 3_600_000; p.app.tick(); p.see("Tickets"); expect(p.text).not.toContain("GESPERRT");
    await p.home(); p.app.touched = Date.now() - 3_600_000; p.app.tick(); await p.until("GESPERRT");
  });
});
