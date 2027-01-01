import type { App } from "../app.ts";
import type { Paper, PaperBlock } from "../forms.ts";
import { printOut } from "../output.ts";

// Vordrucke zum Ausfüllen von Hand. Aus einem Vorgang heraus steht schon darin, was bekannt ist; leer gedruckt liegen sie an der Theke oder im Fahrzeug.

const SHORT: Record<string, string> = { effort: "Aufwand", flat: "Festpreis", warranty: "Garantie", contract: "Vertrag", goodwill: "Kulanz" };
const GAP = "_".repeat(24);
/** Was feststeht, als Text; sonst Platz zum Schreiben */
const said = (text: string | undefined, write: number): PaperBlock => (text?.trim() ? { text } : { write });
export interface ServiceFacts { number?: string; ticket?: string; address?: string[]; contact?: string; phone?: string; device?: string; serial?: string; technician?: string; appointment?: string; customerOrder?: string; billing?: string; task?: string; points?: string[] }

/** Serviceschein: ein Blatt für Arbeit, Zeit, Material und Unterschrift vor Ort */
export function serviceForm(f: ServiceFacts = {}): Paper {
  const [name, ...home] = f.address ?? [], field = (v: string | undefined) => v?.trim() || GAP;
  return {
    title: "Serviceschein", ...(f.number ? { code: f.number } : {}), refs: [],
    blocks: [
      { pairs: [["Kunde", field(name)], ["Straße", field(home.at(-2))], ["PLZ, Ort", field(home.at(-1))], ["Kontakt", field(f.contact)], ["Telefon", field(f.phone)], ["Gerät", field(f.device)], ["Auftrag", field(f.number)], ["Ticket", field(f.ticket)], ["Termin", field(f.appointment)], ["Techniker", field(f.technician)], ["Ihre Nummer", field(f.customerOrder)], ["Serien-Nr.", field(f.serial)]], lines: true },
      { blank: 1 }, { checks: "Abrechnung", options: Object.entries(SHORT).map(([id, name]) => [name, f.billing === id]) },
      { head: "Auftrag, Störung" }, said(f.task, 2), ...(f.points ?? []).map((p): PaperBlock => ({ text: `[ ] ${p}` })),
      { head: "Ausgeführte Arbeiten" }, { write: 3 },
      { blank: 1 }, { form: [["Datum", 9], ["Beginn", 7], ["Ende", 7], ["Pause", 7], ["Fahrt", 8], ["km", 6], ["Techniker", 16]], rows: 2 },
      { form: [["Menge", 6], ["Art-Nr", 9], ["Material", 32], ["Serien-Nr.", 16]], rows: 3 },
      { checks: "Ergebnis", options: [["Erledigt"], ["Folgetermin"], ["Teil fehlt"], ["Angebot"]] },
      { signatures: ["Datum, Techniker", "Datum, Unterschrift Kunde"] },
    ],
  };
}
/** Annahmeschein ohne Vorgang, etwa wenn der Rechner nicht erreichbar ist; erfasst wird später über GA */
export const intakeForm = (): Paper => ({
  title: "Annahmeschein", refs: [], blocks: [
    { pairs: [["Kunde", GAP], ["Straße", GAP], ["PLZ, Ort", GAP], ["Telefon", GAP], ["E-Mail", GAP], ["Datum", GAP], ["Kunden-Nr.", GAP], ["Reparatur", GAP], ["Angenommen", GAP], ["Zugesagt", GAP]], lines: true },
    { head: "Gerät" }, { pairs: [["Art", GAP], ["Hersteller", GAP], ["Modell", GAP], ["Serien-Nr.", GAP]], lines: true }, { blank: 1 },
    { checks: "Zubehör", options: [["Netzteil"], ["Kabel"], ["Tasche"], ["Datenträger"], ["Akku"], ["Dockingstation"], ["Sonstiges: ____________________"]] }, { blank: 1 },
    { checks: "Zustand", options: [["Ohne Mängel"], ["Gebrauchsspuren"], ["Kratzer"], ["Displayschaden"], ["Feuchtigkeit"], ["Sturz"]] },
    { head: "Gemeldeter Fehler" }, { write: 4 }, { blank: 1 },
    { checks: "Datensicherung", options: [["Nicht nötig"], ["Kunde sichert selbst"], ["Wir sichern"]] },
    { checks: "Abrechnung", options: Object.values(SHORT).map((name) => [name]) },
    { checks: "Freigabe", options: [["Kostenvoranschlag gewünscht"], ["bis __________ EUR netto"]] },
    { blank: 1 }, { text: "Kennwörter und PINs bitte nicht eintragen." },
    { signatures: ["Datum, Unterschrift Kunde", "Angenommen durch"] },
  ],
});
/** VD: leere Vordrucke */
export const blanks = (app: App) => printOut(app, [{ name: "Serviceschein zum Ausfüllen", paper: () => Promise.resolve(serviceForm()) }, { name: "Annahmeschein zum Ausfüllen", paper: () => Promise.resolve(intakeForm()) }]);
