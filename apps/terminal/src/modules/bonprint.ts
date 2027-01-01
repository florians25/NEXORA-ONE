import type { App } from "../app.ts";
import { ServerError } from "../api.ts";
import { bonDrawing, drawerOf, pulse, slipsOf, type Bon, type Drawer } from "../bon.ts";
import { loadConfig, saveConfig } from "../config.ts";
import { drawsBon, printBon, printers, printRaw } from "../direct.ts";
import { str } from "../format.ts";
import { printerAddress, sendToPrinter } from "../print.ts";

// Bondrucker: einrichten, Bons drucken, Schublade öffnen

const C = "/api/v1/cash";
const NONE = "Es ist kein Bondrucker eingerichtet (Kasse, F12, Bondrucker).";
export const bonTarget = () => { const c = loadConfig(); return c.bonPrinter ?? c.printer ?? ""; };
/** Ein Drucker am Rechner (USB) geht vor, sonst der im Netz */
async function send(data: Uint8Array): Promise<void> {
  const { bonPrinter, printer } = loadConfig();
  if (!bonPrinter) return sendToPrinter(printer!, data);
  if ((await printRaw(bonPrinter, data)) !== "ok") throw new Error("PRINTER");
}
/** Die Schublade ist Beiwerk: Klemmt sie, ist der Bon trotzdem gedruckt */
export const openDrawer = () => { const c = loadConfig(), kind = c.bonPrinter ? c.drawer ?? drawerOf(c.bonPrinter) : "epson"; return kind === "none" ? Promise.resolve() : send(pulse(kind)); };
export async function printReceipt(app: App, id: string, copy = false, drawer = false, base = `${C}/receipts`, gift = false): Promise<void> {
  const { bonPrinter, bonWidth: width = 80 } = loadConfig(), url = `${base}/${id}/print?${copy ? "copy=1&" : ""}${gift ? "gift=1&" : ""}`;
  if (!bonTarget()) { app.say(NONE, "bad"); return; }
  await app.run(async () => {
    if (bonPrinter && drawsBon) {
      const bon = await app.api.get<Bon>(url);
      if (drawer) await openDrawer().catch(() => undefined);
      for (const slip of slipsOf(bon)) {
        const done = await printBon(bonDrawing(slip, width), slip.title, bonPrinter);
        if (done !== "ok") throw new ServerError(0, "PRINTER", done === "fehlt" ? `Den Drucker „${bonPrinter}“ gibt es an diesem Rechner nicht mehr. Der Beleg ist gespeichert.` : "Der Bondrucker druckt nicht. Der Beleg ist gespeichert und lässt sich erneut drucken.");
      }
      return;
    }
    const data = await app.api.file(`${url}format=escpos&width=${bonPrinter ? width : 80}${drawer && (!bonPrinter || (loadConfig().drawer ?? drawerOf(bonPrinter)) === "epson") ? "&drawer=1" : ""}`);
    try { await send(data); } catch { throw new ServerError(0, "PRINTER", "Der Bondrucker antwortet nicht. Der Beleg ist gespeichert und lässt sich erneut drucken."); }
  }, "Bon gedruckt.");
}
const TEST: Bon = { title: "Probedruck", lines: [{ text: "Probedruck", bold: true, big: true, center: true }, { text: "Nexora One", center: true }, { rule: true }, { text: "Umlaute: ÄÖÜ äöü ß €", right: "1,00" }, { text: "Rand links", right: "Rand rechts" }, { rule: true, double: true }, { text: "Summe EUR", right: "1,00", bold: true, big: true }, { rule: true, double: true }, { text: "Kein Beleg", center: true }] };
const NET = Symbol("Bondrucker im Netz");
/** Bondrucker wählen: jeder am Rechner eingerichtete (USB), dazu einer im Netz; danach ein Probedruck */
export async function setupBonPrinter(app: App) {
  const found = await app.run(() => printers()), c = loadConfig();
  if (!found) return;
  const to = await app.choose<string | typeof NET>("Bondrucker", [...found.names.map((name) => ({ label: name, value: name })), { label: "Bondrucker im Netz (ESC/POS)", hint: c.printer ?? "", value: NET }], `Jetzt: ${bonTarget() || "nicht eingerichtet"}`);
  if (to === undefined) return;
  if (typeof to !== "string") {
    const r = await app.form("Bondrucker im Netz", [{ key: "printer", label: "Adresse im Netz", value: c.printer ?? "", max: 200, help: "Etwa 192.168.0.50 – Bondrucker mit ESC/POS und Netzwerkanschluss" }], async (v) => { if (v.printer && !printerAddress(str(v.printer))) throw new ServerError(0, "PRINTER", "Diese Adresse passt nicht."); saveConfig({ printer: str(v.printer), bonPrinter: undefined }); return true; });
    if (r) app.say("Gespeichert.", "good");
    return;
  }
  const r = await app.form(to.slice(0, 50), [
    { key: "width", label: "Papier", kind: "select", required: true, value: String(c.bonWidth ?? 80), options: [{ id: "80", name: "80 mm" }, { id: "58", name: "58 mm" }] },
    { key: "drawer", label: "Schublade", kind: "select", required: true, value: (c.bonPrinter === to && c.drawer) || drawerOf(to), options: [{ id: "epson", name: "Am Epson-Drucker (ESC/POS)" }, { id: "star", name: "Am Star-Drucker" }, { id: "none", name: "Keine oder über den Druckertreiber" }] },
  ], async (v) => { saveConfig({ bonPrinter: to, bonWidth: v.width === "58" ? 58 : 80, drawer: v.drawer as Drawer }); return true; });
  if (!r) return;
  if (!drawsBon || !(await app.confirm("Gespeichert. Probedruck?", "Drucken"))) return app.say("Gespeichert.", "good");
  await app.run(async () => { if ((await printBon(bonDrawing(TEST, loadConfig().bonWidth ?? 80), TEST.title, to)) !== "ok") throw new ServerError(0, "PRINTER", "Der Drucker nimmt den Probedruck nicht an. Ist er eingeschaltet und verbunden?"); }, "Probedruck gesendet.");
}
