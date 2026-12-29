import { add, germanNumber, isZero, percentOf, TAX_NOTES, taxRateOn, type SalesTotals, type TaxClass } from "@nexora/domain";
import { createForm, germanDate, PRICED, UNTAXED, type Row } from "../form.ts";
import type { PaperTenant } from "../letterhead.ts";

/** Inhalt des Belegs für den Kunden. Kosten, Marge, Notizen und Preisherkunft haben hier keinen Platz. */
export interface SalesPdf {
  kind: "quote" | "order"; estimate: boolean; number: string; draft: boolean; createdAt: Date; title: string; intro: string; closing: string; customerReference: string; documentDate: string; validUntil: string | null; deliveryDate: string | null;
  paymentTerm: string; owner: string; discountPercent: string; smallBusiness: boolean; totals: Omit<SalesTotals, "cost" | "margin" | "marginPercent" | "withoutCost">;
  tenant: PaperTenant;
  partner: { name: string; addition: string; contact: string; customerNumber: string | null; address: string[]; site: string };
  items: { kind: "item" | "text"; number: string; name: string; description: string; quantity: string; unit: string; unitPrice: string; discountPercent: string; net: string; taxClass: TaxClass; optional: boolean; selected: boolean; bundle: string }[];
}

/** Kostenanschlag ohne Gewähr nach § 649 BGB: keine Festpreiszusage, aber Anzeige einer wesentlichen Überschreitung. */
export const ESTIMATE_NOTE = "Dieser Kostenvoranschlag nennt die voraussichtlichen Kosten nach heutigem Kenntnisstand. Er ist kein Festpreis; eine Gewähr für seine Richtigkeit übernehmen wir nicht. Ist eine wesentliche Überschreitung zu erwarten, zeigen wir Ihnen das unverzüglich an (§ 649 BGB).";

const printed = (at: Date, timeZone: string) => `Erstellt am ${new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone }).format(at)}`;
const plain = (value: string) => germanNumber(value, 2), money = (value: string) => `${plain(value)} €`;

/** Angebot, Kostenvoranschlag oder Auftragsbestätigung als Geschäftsbrief. */
export function renderSalesDocument(d: SalesPdf): Promise<Buffer> {
  const name = d.estimate ? "Kostenvoranschlag" : d.kind === "quote" ? "Angebot" : "Auftragsbestätigung";
  const form = createForm({ title: d.draft ? `${name} – Entwurf` : name, number: d.number, issuer: d.tenant.issuer, style: d.tenant.style, created: d.createdAt });
  form.letterhead({
    recipient: [d.partner.name, d.partner.addition, d.partner.contact, ...d.partner.address].filter(Boolean).join("\n"), subject: d.title, side: [d.kind === "order" ? "Lieferanschrift:" : "Leistungsort:", d.partner.site.split(", ").join("\n")],
    facts: [["Datum", germanDate(d.documentDate)], ["Gültig bis", d.kind === "quote" ? germanDate(d.validUntil) : ""], ["Liefertermin", germanDate(d.deliveryDate)], ["Kunden-Nummer", d.partner.customerNumber ?? ""], ["Zahlungsziel", d.paymentTerm], ["Bestellt durch", d.kind === "order" ? d.partner.contact : ""], ["Bearbeiter", d.owner]],
  });
  if (d.intro) { form.paragraph(d.intro); form.gap(10); }

  let position = 0, bundle = "";
  const rows = d.items.map((i): Row => {
    const group = i.bundle && i.bundle !== bundle ? i.bundle : "", item = i.kind === "item", rate = taxRateOn(i.taxClass, d.documentDate), gross = item ? add(i.net, percentOf(i.net, rate)) : "0", counted = item && !(i.optional && !i.selected);
    bundle = i.bundle;
    return {
      cells: item ? [String(++position), i.number, i.name, `${germanNumber(i.quantity)} ${i.unit}`, plain(i.unitPrice), counted ? plain(i.net) : `(${plain(i.net)})`, ...(d.smallBusiness ? [] : [`${germanNumber(rate)} %`, counted ? plain(gross) : `(${plain(gross)})`])] : ["", "", i.name, "", "", "", ...(d.smallBusiness ? [] : ["", ""])],
      sub: [item && !isZero(i.discountPercent) && `Rabatt: ${germanNumber(i.discountPercent, 2)} %`, i.description, i.optional ? (i.selected ? "Optional, gewählt" : "Optional, nicht in der Summe enthalten") : ""].filter(Boolean).join("\n"),
      ...(counted ? d.smallBusiness ? { carry: i.net } : { carry: gross, net: i.net } : {}), ...(group ? { group } : {}),
    };
  });
  form.table(d.smallBusiness ? UNTAXED : PRICED, rows);

  const t = d.totals;
  form.totals([
    ...(isZero(t.discount) ? [] : [["Summe der Positionen (Netto)", money(t.subtotal)], [`Rabatt ${germanNumber(d.discountPercent)} %`, `-${money(t.discount)}`]] as [string, string][]),
    ...(d.smallBusiness ? [] : [["Gesamtpreis Netto", money(t.net)]] as [string, string][]), ...t.taxes.map((x): [string, string] => [x.taxClass === "exempt" ? "ohne Umsatzsteuer" : `MwSt. ${x.rate} % auf ${money(x.net)}`, money(x.tax)]), [d.estimate ? "Voraussichtlich gesamt" : d.smallBusiness ? "Gesamtpreis" : "Gesamtpreis Brutto", money(t.gross)],
  ]);
  if (d.closing) { form.room(30); form.paragraph(d.closing); form.gap(6); }
  const valid = d.validUntil && !d.draft ? germanDate(d.validUntil) : "", tax = "maßgeblich ist die steuerliche Behandlung zum Zeitpunkt der Leistung.";
  const sign = d.kind === "quote" && !d.draft && d.tenant.style.signatureFields;
  form.terms([
    ["Ihr Zeichen", d.customerReference],
    ["Entwurf", d.draft ? "Nicht verbindlich und nicht zur Annahme bestimmt." : ""],
    ["Zahlung", d.paymentTerm], ["Liefertermin", germanDate(d.deliveryDate)], ["Leistungsort", d.partner.site],
    ["Optionen", isZero(t.optional) ? "" : `Optionale Positionen im Wert von ${money(t.optional)} netto sind nicht enthalten.`],
    ["Gültigkeit", d.kind === "quote" && valid ? `${d.estimate ? "Dieser Kostenvoranschlag" : "Dieses Angebot"} ist bis zum ${valid} gültig.` : ""],
    ["Kostenschätzung", d.estimate && !d.draft ? ESTIMATE_NOTE : ""],
    ["Umsatzsteuer", d.smallBusiness ? TAX_NOTES.small_business : d.draft ? "" : d.kind === "quote" ? `Ausgewiesen nach den Regelsätzen; ${tax}` : `Diese Auftragsbestätigung ist keine Rechnung; ${tax}`],
  ], sign ? 84 : 0);
  if (sign)
    form.signatures(`${d.estimate ? "Wir beauftragen Sie auf Grundlage des Kostenvoranschlags" : "Wir nehmen das Angebot"} ${d.number}${d.estimate ? "." : " an."}`, ["Ort, Datum", "Name in Druckbuchstaben", "Unterschrift, Firmenstempel"]);
  return form.finish(d.draft ? "ENTWURF – nicht verbindlich" : null, printed(d.createdAt, d.tenant.timeZone));
}
