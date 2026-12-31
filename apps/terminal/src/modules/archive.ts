import type { App } from "../app.ts";
import { day, money, stamp, str, word } from "../format.ts";
import { openList } from "../list.ts";
import { openFile } from "../output.ts";
import { openRecord } from "../record.ts";
import { S } from "../screen.ts";
import { open } from "./open.ts";

// Ablage und Mahnläufe: ansehen und als PDF öffnen

interface File { source: string; id: string; fileId: string; partnerId: string | null; partnerName: string | null; number: string; title: string; className: string; documentDate: string | null; fileName: string; mimeType: string; size: number; scanStatus: string; refType: string | null; refId: string | null; refNumber: string | null }
export async function documentList(app: App, search = "") {
  await openList<File>(app, {
    title: "Dokumente", search, empty: "Keine Dokumente.", load: async (q, skip) => { const r = await app.api.get<{ count: number; value: File[] }>(`/api/v1/documents?q=${encodeURIComponent(q)}&skip=${skip}`); return { rows: r.value, count: r.count }; },
    columns: [{ title: "Vom", width: 10, get: (f) => day(f.documentDate) }, { title: "Nummer", width: 13, get: (f) => str(f.number) }, { title: "Titel", width: 3, grow: true, get: (f) => f.title || f.fileName }, { title: "Partner", width: 2, grow: true, get: (f) => str(f.partnerName) }, { title: "Art", width: 16, get: (f) => str(f.className) }, { title: "KB", width: 7, right: true, minor: true, get: (f) => String(Math.max(1, Math.round(f.size / 1024))) }],
    open: async (f) => {
      if (["infected", "pending"].includes(f.scanStatus)) return app.say(f.scanStatus === "infected" ? "Die Virenprüfung hat diese Datei gesperrt." : "Die Virenprüfung läuft noch.", "bad");
      // Nur PDF: anderes könnte beim Öffnen Programme starten
      if (f.mimeType !== "application/pdf") return app.say(`${f.fileName} ist kein PDF. Bitte in der Weboberfläche öffnen.`, "bad");
      await openFile(app, `${f.number} ${f.title}`.trim(), `/api/v1/documents/files/${encodeURIComponent(f.source)}/${f.fileId}/content`);
    },
    actions: [{ key: "f8", label: "Partner", run: (f) => (f.partnerId ? open(app, "partner", f.partnerId) : app.say("Dieses Dokument gehört zu keinem Partner.")) }],
  });
}

const RUN: Record<string, string> = { proposed: "Vorschlag", released: "Freigegeben", discarded: "Verworfen" }, D = "/api/v1/finance";
interface Run { id: string; number: string; day: string; status: string; createdBy: string; releasedBy: string | null; notices: number; total: string }
interface Notice { id: string; partnerId: string; partnerName: string; level: number; levelName: string | null; selected: boolean; openTotal: string; interestTotal: string; payUntil: string; hints: string[]; sentTo: string | null; items: { invoiceId: string | null; number: string; dueOn: string; open: string; daysOverdue: number }[] | null }
export async function dunningList(app: App) {
  await openList<Run>(app, {
    title: "Mahnläufe", searchable: false, empty: "Noch kein Mahnlauf. Vorgeschlagen und freigegeben wird in der Weboberfläche.", load: async () => { const r = await app.api.get<{ value: Run[] }>(`${D}/dunning-runs`); return { rows: r.value, count: r.value.length }; },
    columns: [{ title: "Nummer", width: 10, get: (r) => r.number }, { title: "Tag", width: 10, get: (r) => day(r.day) }, { title: "Status", width: 13, get: (r) => word(RUN, r.status), tone: (r) => (r.status === "proposed" ? S.strong : undefined) }, { title: "Schreiben", width: 9, right: true, get: (r) => String(r.notices) }, { title: "Von", width: 1, grow: true, get: (r) => r.releasedBy || r.createdBy }, { title: "Offen EUR", width: 12, right: true, get: (r) => money(r.total) }],
    open: (r) => dunning(app, r.id),
  });
}
async function dunning(app: App, id: string) {
  await openRecord(app, async () => {
    const r = await app.api.get<Run & { releasedAt: string | null; notices: Notice[] }>(`${D}/dunning-runs/${id}`);
    return {
      title: `Mahnlauf ${r.number}`, status: { text: word(RUN, r.status) },
      tabs: [{ name: "Schreiben", blocks: [{ panels: [
        { title: "Mahnlauf", facts: [["Stichtag", day(r.day)], ["Erstellt von", r.createdBy], ["Freigabe", str(r.releasedBy)], ["Freigegeben am", stamp(r.releasedAt)]] },
        { title: "Umfang", facts: [["Schreiben", String(r.notices.filter((n) => n.selected).length)], ["Ausgenommen", String(r.notices.filter((n) => !n.selected).length)], ["Rechnungen", String(r.notices.reduce((n, x) => n + (x.items?.length ?? 0), 0))]] },
      ] }, { head: "Schreiben" },
        { table: [{ title: "Kunde", width: 1, grow: true }, { title: "Stufe", width: 20 }, { title: "Rechn.", width: 6, right: true }, { title: "Offen EUR", width: 11, right: true }, { title: "Zinsen", width: 9, right: true }, { title: "Zahlbar bis", width: 11 }], rows: r.notices.map((n) => [`${n.partnerName}${n.selected ? "" : " (ausgenommen)"}`, n.levelName ?? `Stufe ${n.level}`, String(n.items?.length ?? 0), money(n.openTotal), money(n.interestTotal), day(n.payUntil)]), empty: "Keine Schreiben.", open: (n) => openFile(app, `Mahnung ${r.number} ${r.notices[n]!.partnerName}`, `${D}/dunning-notices/${r.notices[n]!.id}/pdf`) }, { text: "Enter öffnet das Schreiben als PDF.", tone: S.dim }] },
      { name: "Rechnungen", blocks: [{ table: [{ title: "Rechnung", width: 10 }, { title: "Kunde", width: 1, grow: true }, { title: "Fällig", width: 10 }, { title: "Tage", width: 5, right: true }, { title: "Offen EUR", width: 12, right: true }], rows: r.notices.flatMap((n) => (n.items ?? []).map((i) => [i.number, n.partnerName, day(i.dueOn), String(i.daysOverdue), money(i.open)])), open: (n) => { const i = r.notices.flatMap((x) => x.items ?? [])[n]!; return i.invoiceId ? open(app, "invoice", i.invoiceId) : undefined; } }] }],
      actions: [],
    };
  });
}
