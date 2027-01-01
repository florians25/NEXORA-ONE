import { addDays, compare, localDay } from "@nexora/domain";
import type { App, Field } from "../app.ts";
import { amount, day, money, str, word } from "../format.ts";
import type { Paper, PaperBlock } from "../forms.ts";
import { openList } from "../list.ts";
import { openFile, printOut } from "../output.ts";
import { notes, openRecord, type Block, type RecordAction, type RecordView } from "../record.ts";
import { S, type Style } from "../screen.ts";
import { ask, ifMatch, short, step } from "./common.ts";
import { map } from "./lookups.ts";
import { priceLabel } from "./stock.ts";

// Aktionen im Laden: pflegen, freigeben, auswerten; dazu die Scanliste für den Tresen. Preise und Prüfungen kommen vom Server.

const C = "/api/v1/cash", P = `${C}/promotions`;
interface Item { id: string; productId: string; number: string; plu: string; name: string; unit: string; gross: string; regular: string; lowest: string; percent: string; planned: string | null; available: string | null; problem: string | null; conflict: string | null }
interface Promotion { id: string; title: string; validFrom: string; validTo: string; note: string; status: string; count: number; releasedBy: string; createdBy: string; version: number; items: Item[] }
interface Figures { quantity: string; revenue: string; saved: string; before: string; margin?: string | null; marginPercent?: string | null }
interface Report { title: string; from: string; to: string; until: string; beforeFrom: string; beforeTo: string; receipts: number; totals: Figures; rows: (Figures & { promotion: string; number: string; plu: string; name: string; unit: string; gross: string; regular: string; planned: string | null; change: string | null; available: string | null })[] }
interface ScanList { title: string; day: string; value: { plu: string; number: string; gtin: string; name: string; unit: string; group: string; gross: string; until: string | null; code: string }[] }
const STATUS: Record<string, string> = { draft: "Entwurf", planned: "Geplant", active: "Läuft", ended: "Beendet" }, TONE: Record<string, Style> = { active: S.good, draft: S.bad };
const PROBLEM: Record<string, string> = { PRODUCT_NOT_SHOP: "nicht im Laden", PROMOTION_OVERLAP: "andere Aktion", PROMOTION_NOT_CHEAPER: "nicht günstiger" };
const ENDING = { "": "Ohne", 99: ",99", 95: ",95", 90: ",90", "00": ",00" };
const today = () => localDay(Date.now(), "Europe/Berlin"), span = (from: string, to: string) => (from === to ? day(from) : `${day(from)} bis ${day(to)}`), dot = (v: unknown) => str(v).replace(",", "."), rise = (v: string | null) => (v === null ? "-" : `${compare(v, "0") > 0 ? "+" : ""}${amount(v)} %`);

// ── Druck ──
const reportPaper = (r: Report, many = false): Paper => {
  const inside = r.totals.margin !== undefined;
  return {
    title: "Angebotsbericht", refs: [["Aktion", many ? "Alle im Zeitraum" : r.title], ["Zeitraum", span(r.from, r.to)], ["Ausgewertet bis", day(r.until)], ["Vergleich mit", span(r.beforeFrom, r.beforeTo)], ["Kaufvorgänge", String(r.receipts)]],
    blocks: [{ table: [{ title: "PLU", width: 5 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Preis", width: 9, right: true }, { title: "Menge", width: 7, right: true }, { title: "Davor", width: 7, right: true }, { title: "Umsatz", width: 10, right: true }, ...(inside ? [{ title: "Ertrag", width: 9, right: true }] : [])], empty: "Keine Artikel aus Aktionen",
      rows: r.rows.map((x) => ({ cells: [x.plu, x.name, money(x.gross), amount(x.quantity), amount(x.before), money(x.revenue), ...(inside ? [x.margin ? money(x.margin) : "-"] : [])], more: [`Art. ${x.number}, statt ${money(x.regular)}`, many ? x.promotion : "", x.planned ? `geplant ${amount(x.planned)} ${short(x.unit)}` : "", x.change === null ? "" : `Veränderung ${rise(x.change)}`].filter(Boolean).join("\n") })) },
    { sums: [{ label: "Umsatz mit MwSt.", value: money(r.totals.revenue), strong: true }, { label: "Nachlass zum Normalpreis", value: money(r.totals.saved) }, ...(inside ? [{ label: "Rohertrag ohne MwSt.", value: money(r.totals.margin) }] : [])] },
    { text: "Rückgaben und Stornos sind abgezogen, Übungen zählen nicht." }],
  };
};
const listPaper = (l: ScanList): Paper => {
  const groups = [...new Set(l.value.map((x) => x.group))];
  return {
    title: "Scanliste", refs: [["Umfang", l.title], ["Preise gültig am", day(l.day)], ["Artikel", String(l.value.length)]],
    blocks: groups.flatMap((g): PaperBlock[] => [{ head: g || "Ohne Warengruppe" }, { table: [{ title: "PLU", width: 5 }, { title: "Art-Nr", width: 10 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Einh.", width: 6 }, { title: "Preis", width: 10, right: true }], rows: l.value.filter((x) => x.group === g).map((x) => ({ cells: [x.plu || "-", x.number, x.name, short(x.unit), money(x.gross)], code: [x.code, x.number], more: [x.gtin && `EAN ${x.gtin}`, x.until && `Angebot bis ${day(x.until)}`].filter(Boolean).join(", ") })) }]),
  };
};
const report = (app: App, scope: string) => app.api.get<Report>(`${P}/${scope}`);
const list = (app: App, filter: Record<string, string>) => app.api.get<ScanList>(`${C}/scan-list?${new URLSearchParams(filter).toString()}`);
interface Group { id: string; name: string; children?: Group[] }
/** Untergruppen stehen als „Warengruppe / Untergruppe“ in der Auswahl */
const groupsOf = async (app: App) => { const g = await app.api.get<{ value: Group[]; ungrouped: boolean }>(`${C}/product-groups`); return { ...g, value: g.value.flatMap((x) => [{ id: x.id, name: x.name }, ...(x.children ?? []).map((u) => ({ id: u.id, name: `${x.name} / ${u.name}` }))]) }; };

/** Scanliste: alle Ladenartikel, eine Warengruppe oder nur Ware ohne Strichcode */
export async function scanList(app: App): Promise<void> {
  const g = await app.run(() => groupsOf(app));
  if (!g) return;
  const v = await app.form("Scanliste", [{ key: "group", label: "Warengruppe", kind: "select", options: [{ id: "", name: "Alle Ladenartikel" }, ...g.value, ...(g.ungrouped ? [{ id: "none", name: "Ohne Warengruppe" }] : [])] }, { key: "bare", label: "Nur ohne EAN", kind: "check", value: false, help: "Ware, die der Scanner nicht von der Packung lesen kann" }], async (x) => x, "Erstellen");
  if (!v) return;
  const filter = { ...(v.group ? { groupId: str(v.group) } : {}), ...(v.bare ? { withoutGtin: "true" } : {}) };
  const l = await app.run(() => list(app, filter));
  if (!l) return;
  if (!l.value.length) return app.say("Keine Artikel in dieser Auswahl.", "bad");
  await printOut(app, [{ name: "Scanliste", paper: () => listPaper(l) }], [{ name: "Scanliste", path: `${C}/scan-list?${new URLSearchParams({ ...filter, format: "pdf" }).toString()}` }]);
}

// ── Bericht ──
const reportBlocks = (r: Report, many = false): Block[] => {
  const inside = r.totals.margin !== undefined;
  return [
    { panels: [{ title: "Verkauf", facts: [["Zeitraum", span(r.from, r.until)], ["Kaufvorgänge", String(r.receipts)], ["Menge", amount(r.totals.quantity)], ["Umsatz EUR", money(r.totals.revenue), S.strong]] }, { title: "Vergleich", facts: [["Davor", span(r.beforeFrom, r.beforeTo)], ["Menge davor", amount(r.totals.before)], ["Nachlass EUR", money(r.totals.saved)], ...(inside ? [["Rohertrag EUR", money(r.totals.margin), S.strong] as [string, string, typeof S.strong]] : [])] }] },
    { text: "" }, { table: [{ title: "PLU", width: 5 }, { title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 3, grow: true }, ...(many ? [{ title: "Aktion", width: 16 }] : []), { title: "Preis", width: 9, right: true }, { title: "Menge", width: 7, right: true }, { title: "Davor", width: 7, right: true }, { title: "Umsatz", width: 10, right: true }, ...(inside ? [{ title: "Ertrag", width: 9, right: true }] : []), ...(many ? [] : [{ title: "Bestand", width: 8, right: true }])], empty: "Keine Artikel aus Aktionen in diesem Zeitraum.",
      rows: r.rows.map((x) => [x.plu, x.number, x.name, ...(many ? [x.promotion] : []), money(x.gross), amount(x.quantity), amount(x.before), money(x.revenue), ...(inside ? [x.margin ? money(x.margin) : "-"] : []), ...(many ? [] : [x.available === null ? "" : amount(x.available)])]) },
  ];
};
/** Angebotsbericht über alle Aktionen eines Zeitraums */
async function periodReport(app: App): Promise<void> {
  const v = await app.form("Angebotsbericht", [{ key: "from", label: "Von", kind: "date", required: true, value: `${today().slice(0, 8)}01` }, { key: "to", label: "Bis", kind: "date", required: true, value: today() }], async (x) => ({ scope: `report?from=${str(x.from)}&to=${str(x.to)}`, first: await report(app, `report?from=${str(x.from)}&to=${str(x.to)}`) }), "Anzeigen");
  if (!v) return;
  await openRecord(app, async () => {
    const r = await report(app, v.scope);
    return { title: "Angebotsbericht", status: { text: span(r.from, r.to) }, tabs: [{ name: "Bericht", blocks: reportBlocks(r, true) }], forms: [{ name: "Angebotsbericht", paper: () => reportPaper(r, true) }], originals: [{ name: "Angebotsbericht", path: `${P}/${v.scope}&format=pdf` }], actions: [{ key: "f2", label: "CSV-Datei", run: () => openFile(app, "Angebotsbericht.csv", `${P}/${v.scope}&format=csv`) }] };
  });
}

// ── Pflege ──
const head = (a?: Partial<Promotion>, fixed = false): Field[] => [{ key: "title", label: "Bezeichnung", required: true, max: 100, value: a?.title }, ...(fixed ? [] : [{ key: "validFrom", label: "Gültig von", kind: "date" as const, required: true, value: a?.validFrom ?? today() }, { key: "validTo", label: "Gültig bis", kind: "date" as const, required: true, value: a?.validTo ?? addDays(today(), 6) }]), { key: "note", label: "Notiz", kind: "long", max: 1000, value: a?.note }];
const pricing: Field[] = [{ key: "kind", label: "Angebot als", kind: "select", required: true, value: "percent", options: [{ id: "percent", name: "Nachlass in Prozent" }, { id: "gross", name: "Angebotspreis" }] }, { key: "percent", label: "Nachlass %", kind: "number", required: true, value: "10", when: (v) => v.kind === "percent" }, { key: "ending", label: "Preisendung", kind: "select", value: "99", options: map(ENDING), when: (v) => v.kind === "percent" }, { key: "gross", label: "Angebotspreis", kind: "number", required: true, when: (v) => v.kind === "gross" }];
const priced = (v: Record<string, unknown>) => (v.kind === "gross" ? { gross: dot(v.gross) } : { percent: dot(v.percent), ...(v.ending ? { ending: str(v.ending) } : {}) });
/** Artikel nacheinander scannen; Nachlass und Endung bleiben stehen, bis Esc die Maske schließt */
async function addItems(app: App, v: RecordView, id: string) {
  let last: Record<string, unknown> = { kind: "percent", percent: "10", ending: "99" };
  for (;;) {
    const done = await app.form("Artikel in die Aktion", [{ key: "code", label: "Artikel", required: true, max: 60, help: "PLU, Nummer, Strichcode oder eindeutiger Name" }, ...pricing.map((f) => (f.key in last ? { ...f, value: last[f.key] } : f))], async (x) => {
      const now = await app.api.get<Promotion>(`${P}/${id}`);
      const code = str(x.code).trim(), hits = (await app.api.get<{ value: { id: string; number: string; name: string; plu?: string; gtin?: string; manufacturerNumber?: string }[] }>(`${C}/products?q=${encodeURIComponent(code)}`)).value, hit = hits.find((p) => [p.plu, p.gtin, p.number].includes(code)) ?? hits.find((p) => p.manufacturerNumber === code) ?? (hits.length === 1 ? hits[0] : undefined);
      await app.api.call("POST", `${P}/${id}/items`, { ...(hit ? { productIds: [hit.id] } : { code }), ...priced(x) }, ifMatch(now.version));
      return { x, name: hit?.name ?? code };
    }, "Aufnehmen");
    if (!done) return;
    last = done.x; await v.refresh(app); app.say(`${done.name} aufgenommen. Nächster Artikel oder Esc.`, "good");
  }
}
const problems = (a: Promotion) => a.items.filter((i) => i.problem).length;
async function card(app: App, id: string): Promise<void> {
  await openRecord(app, async () => {
    const a = await app.api.get<Promotion>(`${P}/${id}`), manage = app.api.may("cash.manage"), draft = a.status === "draft", edit = draft && manage, run = a.status === "active" || a.status === "ended", r = run ? await report(app, `${id}/report`) : undefined, bad = problems(a), at = ifMatch(a.version);
    const change = async (own: App, i: Item) => {
      if (!edit) return own.say("Nach der Freigabe stehen die Preise fest.");
      const what = await own.choose(`${i.number}  ${i.name}`, [{ label: "Preis und Menge ändern", value: "change" }, { label: "Aus der Aktion nehmen", value: "drop" }]);
      const view = own.stack.at(-1) as RecordView;
      if (what === "drop") await step(own, view, "Artikel entfernt.", () => own.api.call("DELETE", `${P}/${id}/items/${i.id}`, undefined, at));
      if (what === "change") await ask(own, view, i.name.slice(0, 60), [{ key: "gross", label: "Angebotspreis", kind: "number", required: true, value: i.gross.replace(".", ","), help: `Normal ${money(i.regular)}, tiefster der 30 Tage davor ${money(i.lowest)}` }, { key: "planned", label: "Geplante Menge", kind: "number", value: i.planned ? amount(i.planned) : "" }], "Gespeichert.", (x) => own.api.call("PATCH", `${P}/${id}/items/${i.id}`, { gross: dot(x.gross), planned: x.planned ? dot(x.planned) : null }, at));
    };
    const actions: RecordAction[] = [
      ...(edit ? [{ key: "f2", label: "Artikel", run: (v: RecordView) => addItems(app, v, id) }, { key: "f3", label: "Warengruppe", run: async (v: RecordView) => {
        const g = await app.run(() => groupsOf(app));
        if (g) await ask(app, v, "Ganze Warengruppe aufnehmen", [{ key: "groupId", label: "Warengruppe", kind: "select", required: true, options: g.value }, ...pricing], "Warengruppe aufgenommen.", (x) => app.api.call("POST", `${P}/${id}/items`, { groupId: x.groupId, ...priced(x) }, at), "Aufnehmen");
      } }, { key: "f10", label: "Freigeben", run: async (v: RecordView) => {
        if (!a.items.length) return app.say("Die Aktion hat noch keine Artikel.", "bad");
        if (await app.confirm(`${a.items.length} Artikel freigeben? Die Preise gelten an allen Kassen vom ${span(a.validFrom, a.validTo)} und stehen danach fest.`, "Freigeben")) await step(app, v, "Aktion freigegeben.", () => app.api.call("POST", `${P}/${id}/release`, undefined, at));
      } }] : []),
      ...(manage ? [{ key: "f6", label: "Bearbeiten", run: (v: RecordView) => ask(app, v, "Aktion bearbeiten", head(a, !draft), "Gespeichert.", (x) => app.api.call("PATCH", `${P}/${id}`, { title: x.title, note: str(x.note), ...(draft ? { validFrom: x.validFrom, validTo: x.validTo } : {}) }, at)) }] : []),
      ...(manage && a.status !== "ended" ? [{ key: "f8", label: draft ? "Löschen" : a.status === "planned" ? "Zurücknehmen" : "Beenden", run: async (v: RecordView) => {
        if (draft) { if (await app.confirm(`Den Entwurf „${a.title}“ löschen?`, "Löschen") && await step(app, null, "Entwurf gelöscht.", () => app.api.call("DELETE", `${P}/${id}`, undefined, at))) app.close(v); return; }
        if (await app.confirm(a.status === "planned" ? "Freigabe zurücknehmen? Die Aktion ist danach wieder ein Entwurf." : "Aktion mit dem heutigen Tag beenden? Ab morgen gelten wieder die normalen Preise.", a.status === "planned" ? "Zurücknehmen" : "Beenden")) await step(app, v, a.status === "planned" ? "Die Aktion ist wieder ein Entwurf." : "Aktion endet heute.", () => app.api.call("POST", `${P}/${id}/end`, undefined, at));
      } }] : []),
    ];
    return {
      title: `Aktion ${a.title}`.slice(0, 60), status: { text: word(STATUS, a.status), ...(TONE[a.status] ? { tone: TONE[a.status]! } : {}) },
      tabs: [{ name: "Aktion", blocks: [
        { panels: [{ title: "Zeitraum", facts: [["Von", day(a.validFrom)], ["Bis", day(a.validTo)], ["Artikel", String(a.items.length)]] }, { title: "Freigabe", facts: [["Angelegt von", a.createdBy], ["Freigabe", a.releasedBy], ...(bad ? [["Zu klären", `${bad} Artikel`, S.bad] as [string, string, typeof S.bad]] : [])] }] },
        ...notes(["Notiz", a.note]),
        { text: "" }, { table: [{ title: "PLU", width: 5 }, { title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 3, grow: true }, { title: "Angebot", width: 9, right: true }, { title: "Normal", width: 9, right: true }, { title: "%", width: 5, right: true }, { title: "Tief 30 T.", width: 10, right: true }, ...(bad ? [{ title: "Hinweis", width: 16 }] : [{ title: "Bestand", width: 8, right: true }])], empty: edit ? "Noch keine Artikel. F2 nimmt sie auf, F3 eine ganze Warengruppe." : "Keine Artikel.",
          rows: a.items.map((i) => [i.plu, i.number, i.name, money(i.gross), money(i.regular), amount(i.percent), money(i.lowest), bad ? word(PROBLEM, i.problem ?? "") : i.available === null ? "" : amount(i.available)]), ...(edit ? { open: (n: number, own: App) => change(own, a.items[n]!) } : {}) }] },
        ...(r ? [{ name: "Bericht", blocks: reportBlocks(r) }] : [])],
      actions, more: [
        ...(a.items.length ? [{ label: "Scanliste", run: () => printOut(app, [{ name: "Scanliste", paper: async () => listPaper(await list(app, { promotionId: id })) }], [{ name: "Scanliste", path: `${C}/scan-list?promotionId=${id}&format=pdf` }]) }] : []),
        ...(a.status === "active" && a.items.length ? [{ label: "Preisetiketten", run: () => priceLabel(app, a.items.map((i) => i.productId)) }] : []),
        ...(r ? [{ label: "Bericht als CSV-Datei", run: () => openFile(app, "Angebotsbericht.csv", `${P}/${id}/report?format=csv`) }] : []),
        ...(manage ? [{ label: "Als Vorlage nutzen", run: async () => { const made = await app.form("Neue Aktion nach Vorlage", head({ title: a.title, note: a.note }), (x) => app.api.call<Promotion>("POST", P, { title: x.title, validFrom: x.validFrom, validTo: x.validTo, note: str(x.note), copyOf: id }), "Anlegen"); if (made) await card(app, made.id); } }] : []),
      ],
      ...(r ? { forms: [{ name: "Angebotsbericht", paper: () => reportPaper(r) }], originals: [{ name: "Angebotsbericht", path: `${P}/${id}/report?format=pdf` }] } : {}),
    };
  });
}
export async function promotions(app: App, q = ""): Promise<void> {
  await openList<Promotion>(app, {
    title: "Aktionen", search: q, filters: [{ id: "", name: "Alle" }, { id: "active", name: "Läuft" }, { id: "planned", name: "Geplant" }, { id: "draft", name: "Entwurf" }, { id: "ended", name: "Beendet" }], filter: "", empty: "Keine Aktionen.", open: (r) => card(app, r.id),
    load: async (text, skip, status) => { const r = await app.api.get<{ value: Promotion[]; more: boolean }>(`${P}?${new URLSearchParams({ ...(text ? { q: text } : {}), ...(status ? { status } : {}), skip: String(skip) }).toString()}`); return { rows: r.value, count: skip + r.value.length + (r.more ? 1 : 0) }; },
    columns: [{ title: "Aktion", width: 3, grow: true, get: (r) => r.title }, { title: "Von", width: 10, get: (r) => day(r.validFrom) }, { title: "Bis", width: 10, get: (r) => day(r.validTo) }, { title: "Artikel", width: 7, right: true, get: (r) => String(r.count) }, { title: "Status", width: 8, get: (r) => word(STATUS, r.status), tone: (r) => TONE[r.status] ?? S.dim }, { title: "Freigegeben von", width: 18, minor: true, get: (r) => r.releasedBy }],
    actions: [...(app.api.may("cash.manage") ? [{ key: "f2", label: "Neue Aktion", free: true, run: async (_r: Promotion, view: { load: (a: App, k: boolean) => Promise<void> }) => { const made = await app.form("Neue Aktion", head(), (x) => app.api.call<Promotion>("POST", P, { title: x.title, validFrom: x.validFrom, validTo: x.validTo, note: str(x.note) }), "Anlegen"); if (made) { await card(app, made.id); await view.load(app, true); } } }] : []),
      { key: "f6", label: "Bericht", free: true, run: () => periodReport(app) }, { key: "f8", label: "Scanliste", free: true, run: () => scanList(app) }],
  });
}
