import { Api } from "./api.ts";
import { App } from "./app.ts";
import { address, loadConfig, saveConfig } from "./config.ts";
import { runDisplay } from "./display.ts";
import { Desk } from "./start.ts";
import { attach } from "./tty.ts";
import { attachWindow } from "./window.ts";

// Aufruf: nexora [--kasse | --anzeige] [--fenster] [nexora.meine-firma.de] – die Adresse merkt sich das Programm, Passwörter und PIN nie
async function main() {
  const list = process.argv.slice(2).filter((a) => a !== "--"), flags = list.filter((a) => a.startsWith("-")), given = list.find((a) => !a.startsWith("-")), wrong = flags.find((f) => !["--kasse", "--anzeige", "--fenster"].includes(f));
  if (wrong) { console.error(`Unbekannte Angabe ${wrong}. Möglich sind --kasse, --anzeige und --fenster.`); process.exit(2); }
  const app = new App(new Api("https://nexora.invalid")), display = flags.includes("--anzeige");
  let detach: () => unknown = () => undefined, end: () => void = () => undefined;
  // Unter Windows immer im eigenen Fenster, sonst im Terminal oder auf Wunsch
  const start = async (title: string, customer = false) => { try { detach = process.platform === "win32" || flags.includes("--fenster") ? await attachWindow(app, title, customer) : attach(app, title); } catch (e) { console.error((e as Error).message); process.exit(1); } };
  if (display) { app.onQuit = () => { end(); void Promise.resolve(detach()).finally(() => process.exit(0)); }; await start("Nexora One - Kundenanzeige", true); end = runDisplay(app); return; }
  const desk = new Desk(app);
  desk.direct = flags.includes("--kasse");
  app.onQuit = () => { desk.stop(); void Promise.allSettled([...new Set([app.api, ...desk.seats.map((s) => s.api)])].filter((a) => a.session).map((a) => a.logout())).then(() => detach()).finally(() => process.exit(0)); };
  await start(desk.direct ? "Nexora One - Kasse" : "Nexora One");
  let server = address(given ?? loadConfig().server ?? "");
  while (!server) {
    const done = await app.form("Einrichtung", [{ key: "server", label: "Adresse von Nexora", required: true, max: 200, help: "Dieselbe Adresse wie im Browser, etwa nexora.meine-firma.de" }], async (v) => { server = address(String(v.server)); return true; }, "Weiter");
    if (!done) return app.onQuit();
    if (!server) await app.message("Einrichtung", "Die Adresse muss mit https:// erreichbar sein.");
  }
  app.api.base = server; saveConfig({ server });
  await desk.run();
}
void main();
