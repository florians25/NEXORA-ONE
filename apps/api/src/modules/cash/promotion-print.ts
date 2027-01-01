import { germanNumber, localDay } from "@nexora/domain";
import { code128 } from "../code128.ts";
import { createForm, germanDate, INK, MUTED, RULE, type Column } from "../form.ts";
import type { PaperTenant } from "../letterhead.ts";
import type { PromotionReport, scanList } from "./promotions.ts";

// Angebotsbericht und Scanliste im Satz der übrigen Belege

const MM = 72 / 25.4, euro = (v: string) => `${germanNumber(v, 2)} €`;
const made = (tenant: PaperTenant, by: string, at: Date) => `Erstellt am ${new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: tenant.timeZone }).format(at)} von ${by}. Nur für den internen Gebrauch.`;

export function reportPdf(r: PromotionReport, tenant: PaperTenant, by: string): Promise<Buffer> {
  const created = new Date(), form = createForm({ title: "Angebotsbericht", issuer: tenant.issuer, style: tenant.style, created }), internal = r.withoutCost !== undefined, t = r.totals;
  form.reportHead([["Datum", germanDate(localDay(created.getTime(), tenant.timeZone))], ["Zeitraum", `${germanDate(r.from)} bis ${germanDate(r.to)}`], ["Ausgewertet bis", germanDate(r.until)], ["Vergleich", `${germanDate(r.beforeFrom)} bis ${germanDate(r.beforeTo)}`], ["Kaufvorgänge", String(r.receipts)]], r.title || "Alle Aktionen im Zeitraum");
  const signed = (v: string | null) => (v === null ? "–" : `${v.startsWith("-") ? "" : "+"}${germanNumber(v)} %`);
  form.section("Ergebnis");
  form.pairs([
    ["Umsatz mit Steuer", euro(t.revenue)], ["Umsatz davor", euro(t.revenueBefore)], ["Verkaufte Menge", germanNumber(t.quantity)], ["Menge davor", `${germanNumber(t.before)} (${signed(t.change)})`], ["Nachlass zum Normalpreis", euro(t.saved)],
    ...(internal ? [["Rohertrag ohne Steuer", `${euro(t.margin!)}${t.marginPercent ? ` (${germanNumber(t.marginPercent)} %)` : ""}`] as [string, string]] : []),
  ]);
  const all = !r.title, columns: Column[] = [
    { title: "PLU", width: 0.07 }, { title: "Bezeichnung", width: internal ? 0.28 : 0.35, stack: true }, { title: "Preis", width: 0.1, align: "right" }, { title: "Normal", width: 0.1, align: "right" }, { title: "Verkauft", width: 0.09, align: "right" }, { title: "Davor", width: 0.08, align: "right" }, { title: "Umsatz", width: 0.11, align: "right" }, { title: "Bestand", width: internal ? 0.08 : 0.1, align: "right" },
    ...(internal ? [{ title: "Rohertrag", width: 0.09, align: "right" } as Column] : []),
  ];
  form.section("Artikel");
  if (r.rows.length) form.table(columns, r.rows.map((x) => ({ cells: [
    x.plu || "–", [x.name, [`Art. ${x.number}`, all && x.promotion, x.planned && `geplant ${germanNumber(x.planned)} ${x.unit}`].filter(Boolean).join(" · ")].join("\n"), germanNumber(x.gross, 2), germanNumber(x.regular, 2), germanNumber(x.quantity), germanNumber(x.before), germanNumber(x.revenue, 2), x.available === null ? "–" : germanNumber(x.available),
    ...(internal ? [x.margin === null || x.margin === undefined ? "–" : germanNumber(x.margin, 2)] : []),
  ] })));
  else form.paragraph("In diesem Zeitraum gab es keine freigegebene Aktion.");
  form.gap(6);
  form.paragraph("Beträge in Euro mit Umsatzsteuer, Rohertrag ohne. Rückgaben und Stornos sind abgezogen, Übungen zählen nicht.", { size: 8, color: MUTED });
  if (r.withoutCost) form.paragraph(`Bei ${r.withoutCost} Artikeln fehlt der Einkaufspreis; ihr Umsatz ist im Rohertrag nicht enthalten.`, { size: 8, color: MUTED });
  return form.finish(null, made(tenant, by, created));
}

/** Zum Abscannen an der Kasse oder beim Auszeichnen: je Artikel eine Zeile mit einem Strichcode, der auch gedruckt zuverlässig lesbar ist */
export function scanListPdf(l: Awaited<ReturnType<typeof scanList>>, group: string, tenant: PaperTenant, by: string): Promise<Buffer> {
  const created = new Date(), form = createForm({ title: "Scanliste", issuer: tenant.issuer, style: tenant.style, created }), { doc, left, width } = form, a = l.promotion;
  form.reportHead([["Datum", germanDate(localDay(created.getTime(), tenant.timeZone))], ["Preise gültig am", germanDate(l.day)], ...(a ? [["Zeitraum", `${germanDate(a.validFrom)} bis ${germanDate(a.validTo)}`] as [string, string]] : []), ["Artikel", String(l.rows.length)]], a ? a.title : group || "Artikel für die Kasse");
  const PLU = left, NAME = left + 48, PRICE = left + 262, CODE = left + 340, ROW = 37, BAR = width - (CODE - left);
  let page = 0;
  const put = (text: string, x: number, y: number, size: number, o: { bold?: boolean; wide: number; right?: boolean; color?: string }) => doc.font(/^[\x20-\xff€–]*$/.test(text) ? (o.bold ? "bold" : "regular") : o.bold ? "boldWide" : "regularWide").fontSize(size).fillColor(o.color ?? INK).text(text, x, y, { width: o.wide, height: size * 1.35, ellipsis: true, align: o.right ? "right" : "left" });
  const rule = (y: number, weight: number, color: string) => doc.moveTo(left, y).lineTo(left + width, y).lineWidth(weight).strokeColor(color).stroke();
  const titles = () => {
    const y = doc.y;
    for (const [text, x, wide, right] of [["PLU", PLU, 44, false], ["Artikel", NAME, 205, false], ["Preis", PRICE, 62, true], ["Strichcode", CODE, BAR, false]] as const) put(text, x, y, 8, { bold: true, wide, right });
    rule(y + 11.5, 0.85, INK);
    doc.y = y + 15; page = doc.bufferedPageRange().count;
  };
  for (const [name, rows] of Map.groupBy(l.rows, (r) => r.group)) {
    form.room(ROW + 42);
    if (doc.bufferedPageRange().count !== page) titles();
    const top = doc.y + 3;
    put(name || "Ohne Warengruppe", left, top, 9.5, { bold: true, wide: width });
    doc.y = top + 15;
    for (const r of rows) {
      form.room(ROW);
      if (doc.bufferedPageRange().count !== page) titles();
      const y = doc.y, bars = code128(r.code);
      put(r.plu || "–", PLU, y + 5, 15, { bold: true, wide: 46 });
      put(r.name, NAME, y + 3, 9.5, { bold: true, wide: 210 });
      put([`Art. ${r.number}`, r.unit !== "Stück" && `je ${r.unit}`].filter(Boolean).join(" · "), NAME, y + 16, 8, { wide: 210, color: MUTED });
      put(euro(r.gross), PRICE, y + 3, 10.5, { bold: true, wide: 64, right: true });
      if (r.until) put(`bis ${germanDate(r.until).slice(0, 6)}`, PRICE, y + 17, 7.5, { wide: 64, right: true, color: MUTED });
      if (bars) {
        const modules = bars.reduce((x, n) => x + n, 0), unit = Math.min(0.33 * MM, BAR / modules);
        // Feiner als 0,19 mm je Modul liest kein üblicher Scanner sicher; dann bleibt die Nummer zum Eintippen
        if (unit >= 0.19 * MM) { let x = CODE; for (const [i, n] of bars.entries()) { if (i % 2 === 0) doc.rect(x, y + 2, n * unit, 21); x += n * unit; } doc.fill(INK); }
      }
      put(r.code, CODE, y + 24, 7.5, { wide: BAR });
      rule(y + ROW - 2, 0.4, RULE);
      doc.y = y + ROW;
    }
  }
  if (!l.rows.length) form.paragraph("Zu dieser Auswahl gibt es keine Artikel.");
  return form.finish(null, made(tenant, by, created));
}
