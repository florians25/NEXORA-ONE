import { dialog, FormView, Line, type App, type Values, type View } from "./app.ts";
import { Api, ServerError } from "./api.ts";
import { zoom } from "./console.ts";
import { loadConfig, saveConfig } from "./config.ts";
import { publish, unpublish, type Shown } from "./display.ts";
import type { Key } from "./keys.ts";
import { HELP, hotkey, MenuView } from "./menu.ts";
import { openCash, SaleView } from "./modules/cash.ts";
import { Pulse } from "./pulse.ts";
import { fit, S, type Screen } from "./screen.ts";

// Mehrere Personen können an einem Rechner angemeldet sein. Jede hat ihre eigene Sitzung am Server und ihre eigenen offenen Fenster.
// Gewechselt wird mit Nummer und PIN: Die PIN prüft der Server, nach fünf falschen Eingaben beendet er die Sitzung.

/** Schriftzug der Anmeldung, sieben mal fünf Zeichen je Buchstabe; auf sehr großen Fenstern doppelt so groß */
const LETTERS: Record<string, string[]> = {
  N: ["██   ██", "███  ██", "██ █ ██", "██  ███", "██   ██"], E: ["███████", "██     ", "█████  ", "██     ", "███████"], X: ["██   ██", " ██ ██ ", "  ███  ", " ██ ██ ", "██   ██"],
  O: [" █████ ", "██   ██", "██   ██", "██   ██", " █████ "], R: ["██████ ", "██   ██", "██████ ", "██  ██ ", "██   ██"], A: [" █████ ", "██   ██", "███████", "██   ██", "██   ██"], " ": ["  ", "  ", "  ", "  ", "  "],
};
export function banner(width: number, height: number): string[] {
  const n = width >= 160 && height >= 40 ? 2 : 1;
  return [0, 1, 2, 3, 4].flatMap((row) => { const line = [..."NEXORA ONE"].map((c) => LETTERS[c]![row]).join(" "), wide = [...line].map((c) => c.repeat(n)).join(""); return Array.from({ length: n }, () => wide); });
}
interface Seat { api: Api; stack: View[]; pin: boolean; name: string }
export class Desk {
  app: App;
  seats: Seat[] = [];
  now: Seat | null = null;
  /** Mit `--kasse` gestartet: nach der Anmeldung gleich in den Barverkauf */
  direct = false;
  /** Schreibt die Kundenanzeige, sobald hier einmal die Kasse offen war */
  private pulse = new Pulse();
  private shows = false; private company = "";
  constructor(app: App) { this.app = app; app.onLock = () => this.lock(); app.onExpired = () => this.expired(); app.onShow = () => this.show(); app.lockAfter = loadConfig().lockAfter ?? 10; app.help = HELP; app.onZoom = (by) => { zoom(app, by); }; app.onInfo = () => (this.now ? this.pulse.line(app) : { left: "", right: "" }); app.onTick = () => { if (this.now) this.pulse.tick(app, app.touched); }; }

  /** Zahlen der Statuszeile neu holen */
  refresh() { return this.pulse.refresh(this.app); }
  private show() {
    const sale = this.now ? this.app.stack.find((v): v is SaleView => v instanceof SaleView) : undefined;
    if (sale) { this.shows = true; this.company = this.app.api.session?.tenant.name ?? this.company; }
    const shown: Shown = sale?.customerView ?? { state: "closed" };
    if (this.shows) publish({ ...shown, company: this.company });
  }
  stop() { if (this.shows) unpublish(); }

  /** Startbild: ohne Anmeldungen die Anmeldemaske, sonst die Auswahl mit PIN */
  async run(): Promise<void> {
    for (;;) {
      const app = this.app;
      this.now = null; app.stack = []; app.api = new Api(app.api.base);
      const pick = this.seats.length ? await app.open(new LockView(this.seats)) : ("new" as const);
      if (pick === undefined) continue;
      if (pick === "new") { if (!(await this.signIn()) && !this.seats.length) return app.onQuit(); continue; }
      if (pick === "gone") { this.seats = this.seats.filter((s) => s.api.session); continue; }
      await this.sit(pick);
    }
  }
  private async signIn(): Promise<boolean> {
    const app = this.app, api = new Api(app.api.base);
    let code = false;
    const email = this.seats.length ? "" : loadConfig().email ?? "";
    const view = new FormView<string>("Anmeldung", [{ key: "email", label: "E-Mail", required: true, value: email, max: 254 }, { key: "password", label: "Passwort", kind: "secret", required: true }, { key: "code", label: "Sicherheitscode", max: 20, help: "Code aus der Authenticator-App", when: () => code }], async (v: Values) => {
      try { await api.login(String(v.email), String(v.password), v.code ? String(v.code) : undefined); } catch (e) { if (e instanceof ServerError && e.code.startsWith("MFA")) code = true; throw e; }
      if (api.session?.external) { await api.logout(); throw new ServerError(403, "PORTAL", "Dieser Zugang gehört zum Kundenportal."); }
      return String(v.email);
    }, "Anmelden");
    view.logo = banner;
    // Die gemerkte Adresse steht schon da: gleich ins Passwort, Pfeil hoch ändert sie
    if (email) view.at = 1;
    const who = await app.open(view);
    if (!who || !api.session) return false;
    saveConfig({ email: who });
    const old = this.seats.find((s) => s.name === api.session!.displayName && s.api.session?.tenant.id === api.session!.tenant.id);
    if (old) { await old.api.logout(); old.api = api; this.seats = [...this.seats]; } else this.seats.push({ api, stack: [], pin: false, name: api.session.displayName });
    const seat = old ?? this.seats[this.seats.length - 1]!;
    seat.pin = await hasPin(api);
    await this.sit(seat);
    return true;
  }
  /** Bleibt hier, bis jemand sperrt oder sich abmeldet */
  private sit(seat: Seat): Promise<void> {
    const app = this.app;
    app.api = seat.api; app.stack = seat.stack; this.now = seat; app.onHotkey = (name) => hotkey(app, name);
    void this.pulse.refresh(app);
    return new Promise((resolve) => {
      this.leave = resolve;
      if (!seat.stack.length) {
        const menu = new MenuView();
        void app.open(menu).then(async () => { this.seats = this.seats.filter((s) => s !== seat); await seat.api.logout(); this.back("Abgemeldet."); });
        void menu.start(app);
        if (this.direct && seat.api.may("cash.sell")) void openCash(app);
      } else app.draw();
    });
  }
  private leave: () => void = () => undefined;
  private back(text = "") { this.now = null; this.app.onHotkey = null; const go = this.leave; this.leave = () => undefined; go(); if (text) setImmediate(() => this.app.say(text)); }
  lock() {
    if (!this.now) return;
    const seat = this.now;
    seat.stack = this.app.stack;
    void hasPin(seat.api).then((pin) => { seat.pin = pin; this.app.draw(); });
    this.back();
  }
  private expired() { if (!this.now) return; this.seats = this.seats.filter((s) => s !== this.now); this.back(); }
}
const hasPin = async (api: Api): Promise<boolean> => (api.may("cash.sell") ? (await api.get<{ set: boolean }>("/api/v1/cash/pin").catch(() => ({ set: false }))).set : false);

/** Gesperrter Bildschirm: Nummer, dann PIN – oder das Passwort, solange keine PIN festgelegt ist */
class LockView implements View<Seat | "new" | "gone"> {
  title = "Gesperrt"; seats: Seat[]; who: Seat | null; line = new Line(); done?: (r: Seat | "new" | "gone" | undefined) => void;
  constructor(seats: Seat[]) { this.seats = seats; this.who = seats.length === 1 ? seats[0]! : null; }
  keys() { return this.who ? [{ key: "enter", label: "Entsperren" }, ...(this.seats.length > 1 ? [{ key: "esc", label: "Andere Person" }] : []), { key: "f2", label: "Neu anmelden" }] : [{ key: "1-9", label: "Person" }, { key: "f2", label: "Neu anmelden" }]; }
  draw(s: Screen) {
    const d = dialog(s, "GESPERRT", 54, this.seats.length + 9);
    s.put(d.x, d.y + 1, "Wer arbeitet hier?", S.dialogStrong);
    this.seats.forEach((p, i) => { const focus = p === this.who; if (focus) s.fill(d.x - 1, d.y + 3 + i, d.width + 2, 1, S.dialogSelect); s.put(d.x, d.y + 3 + i, String(i + 1), focus ? S.dialogSelect : S.dialogStrong); s.put(d.x + 4, d.y + 3 + i, fit(p.name, d.width - 5), focus ? S.dialogSelect : S.dialog); });
    if (this.who) { const y = d.y + 4 + this.seats.length, label = this.who.pin ? "PIN:" : "Passwort:"; s.put(d.x, y + 1, label, S.dialogStrong); this.line.draw(s, d.x + 11, y + 1, 24, S.dialogSelect, true, true); }
  }
  async key(k: Key, app: App) {
    if (k.name === "f2") return app.close(this, "new" as const);
    if (!this.who) { if (/^[1-9]$/.test(k.name)) this.who = this.seats[Number(k.name) - 1] ?? null; return; }
    if (k.name === "esc") { this.line.set(""); if (this.seats.length > 1) this.who = null; return; }
    if (k.name !== "enter") { this.line.key(k, this.who.pin ? /^\d$/ : undefined); return; }
    const seat = this.who, secret = this.line.value;
    if (!secret) return;
    this.line.set("");
    let gone = false;
    const ok = await app.run(async () => {
      try { await (seat.pin ? seat.api.call("POST", "/api/v1/cash/unlock", { pin: secret }) : seat.api.call("POST", "/api/v1/me/confirm", { password: secret })); return true; } catch (e) {
        if (e instanceof ServerError && e.status === 401 && ["AUTH_REQUIRED", "CASH_PIN_BLOCKED"].includes(e.code)) { gone = true; seat.api.session = null; throw new ServerError(401, "GONE", "Die Anmeldung ist beendet. Bitte neu anmelden."); }
        throw e;
      }
    });
    if (gone) return app.close(this, "gone" as const);
    if (ok) app.close(this, seat);
  }
}

/** Manches verlangt eine frische Bestätigung mit dem Passwort */
export async function confirmed<T>(app: App, work: () => Promise<T>): Promise<T | undefined> {
  const wants = async (): Promise<T | "again"> => { try { return await work(); } catch (e) { if (e instanceof ServerError && e.code === "STEP_UP_REQUIRED") return "again"; throw e; } };
  const first = await app.run(wants);
  if (first !== "again") return first as T | undefined;
  const sure = await app.form("Bitte bestätigen", [{ key: "password", label: "Passwort", kind: "secret", required: true }, { key: "code", label: "Sicherheitscode", max: 20, help: "Nur bei eingerichtetem zweitem Faktor" }], async (v) => { await app.api.call("POST", "/api/v1/me/confirm", { password: v.password, ...(v.code ? { code: v.code } : {}) }); return true; }, "Bestätigen");
  return sure ? app.run(work) : undefined;
}
export async function choosePin(app: App) {
  const pin = await app.form("PIN zum Entsperren", [{ key: "pin", label: "Neue PIN", kind: "secret", required: true, max: 8, help: "4 bis 8 Ziffern. Sie gilt auch an der Kasse im Browser und am iPad." }, { key: "again", label: "Wiederholen", kind: "secret", required: true, max: 8 }], async (v) => { if (v.pin !== v.again) throw new ServerError(0, "PIN", "Die beiden Eingaben sind verschieden."); return String(v.pin); }, "Festlegen");
  if (pin && (await confirmed(app, async () => { await app.api.call("PUT", "/api/v1/cash/pin", { pin }); return true; }))) app.say("PIN festgelegt. F11 sperrt, Nummer und PIN entsperren.", "good");
}
