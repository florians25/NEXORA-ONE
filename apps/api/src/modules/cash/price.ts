import { multiply, round, taxRateOn, type TaxClass } from "@nexora/domain";
import type { Client } from "../../db.ts";
import { smallBusinessOn } from "../finance/invoices.ts";
import { priceFor } from "../sales/pricing.ts";

/** Ladenpreis mit Steuer für Kunden ohne eigene Preise. Kasse und Preisetikett zeigen denselben Betrag. */
export async function shopPrice(c: Client, r: { id: string; sales_price: string; tax_class: string }, day: string, small?: boolean): Promise<string> {
  const price = await priceFor(c, r, null, "1", day), rate = small ?? (await smallBusinessOn(c, day)) ? "0" : taxRateOn(r.tax_class as TaxClass, day);
  return round(multiply([price.net, `1${rate.length > 1 ? `.${rate}` : `.0${rate}`}`], 4));
}
