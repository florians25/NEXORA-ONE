import type { App } from "../app.ts";

/** Wer einen Vorgang öffnet, muss sein Modul nicht kennen: so verweisen die Akten aufeinander, ohne sich gegenseitig zu importieren. */
type Opener = (app: App, id: string) => Promise<void>;
const openers = new Map<string, Opener>();
export const register = (type: string, open: Opener) => { openers.set(type, open); };
export const canOpen = (type: string) => openers.has(type);
export async function open(app: App, type: string, id: unknown): Promise<void> {
  const o = openers.get(type);
  if (!o || typeof id !== "string" || !id) { app.say("Dafür gibt es hier noch keine Maske. Bitte in der Weboberfläche öffnen.", "bad"); return; }
  await o(app, id);
}
