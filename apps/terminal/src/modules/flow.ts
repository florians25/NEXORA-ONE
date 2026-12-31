import { quiet, type App, type View } from "../app.ts";
import { ServerError } from "../api.ts";
import { CHANGE, CI, CLAIM, CONTRACT, day, DELIVERY, DOC, INBOUND, INVOICE, money, ORDER, PROJECT, PURCHASE, RECEIVED, REPAIR, SERIAL, TICKET } from "../format.ts";
import type { Key } from "../keys.ts";
import { fit, S, type Screen, type Style } from "../screen.ts";
import type { Block, Tab } from "../record.ts";
import { canOpen, open } from "./open.ts";

// Belegfluss: was vor einem Vorgang war und was daraus wurde, als Baum. Enter springt hin.

interface Node { key: string; type: string; variant: string | null; id: string | null; depth: number; number: string; title: string; status: string; date: string | null; amount: string | null; readable: boolean }
export interface Flow { nodes: Node[]; edges: { from: string; to: string }[]; truncated?: boolean }
/** Belegart des Servers: Name, Statuswörter und die Maske hier, falls es eine gibt */
const KIND: Record<string, { name: string; words?: Record<string, string>; opens?: string }> = {
  ticket: { name: "Ticket", words: TICKET, opens: "ticket" }, repair: { name: "Reparatur", words: REPAIR, opens: "repair" }, service_order: { name: "Serviceauftrag", words: ORDER, opens: "order" }, quote: { name: "Angebot", words: DOC, opens: "quote" }, order: { name: "Kundenauftrag", words: DOC, opens: "salesOrder" },
  delivery: { name: "Lieferung", words: DELIVERY, opens: "delivery" }, invoice: { name: "Rechnung", words: INVOICE, opens: "invoice" }, purchase_order: { name: "Bestellung", words: PURCHASE, opens: "purchaseOrder" }, goods_receipt: { name: "Wareneingang", opens: "goodsReceipt" }, inbound_delivery: { name: "Anlieferung", words: INBOUND, opens: "inboundDelivery" },
  supplier_invoice: { name: "Eingangsrechnung", words: RECEIVED, opens: "supplierInvoice" }, supplier_inquiry: { name: "Lieferantenanfrage", words: { draft: "Entwurf", open: "Angefragt", ordered: "Bestellt", cancelled: "Verworfen" }, opens: "supplierInquiry" }, purchase_agreement: { name: "Rahmenvertrag", words: { draft: "Entwurf", active: "Läuft", closed: "Beendet" }, opens: "purchaseAgreement" },
  claim: { name: "Reklamation", words: CLAIM, opens: "claim" }, contract: { name: "Vertrag", words: CONTRACT, opens: "contract" }, project: { name: "Projekt", words: PROJECT, opens: "project" }, change: { name: "Änderung", words: CHANGE, opens: "change" }, asset: { name: "Gerät", words: CI, opens: "asset" }, serial: { name: "Seriennummer", words: SERIAL, opens: "stockSerial" }, product: { name: "Artikel", opens: "product" },
  dunning: { name: "Mahnung", words: { proposed: "Vorschlag", released: "Freigegeben", discarded: "Verworfen" } }, payment: { name: "Zahlung" }, billing_run: { name: "Abrechnungslauf" }, lead: { name: "Anfrage" }, opportunity: { name: "Verkaufschance" }, problem: { name: "Problem" }, major: { name: "Großstörung" }, einvoice_inbound: { name: "E-Rechnung" }, fixed_asset: { name: "Anlage" },
};
const VARIANT: Record<string, string> = { estimate: "Kostenvoranschlag", claim_supplier: "Reklamation beim Lieferanten", delivery_return: "Rücknahme vom Kunden", supplier_return: "Rücksendung an Lieferanten", receipt_reversal: "Storno Wareneingang", cancellation: "Stornorechnung", correction: "Rechnungskorrektur", advance: "Abschlagsrechnung", partial: "Teilrechnung", final: "Schlussrechnung" };
/** Unbekannte Stände bleiben leer statt als englisches Wort zu erscheinen */
const state = (n: Node) => { const words = KIND[n.type]?.words; return words ? words[n.status] ?? "" : ""; };
export interface Branch { node: Node; lead: string }
/** Baum aus den Verbindungen: jeder Beleg einmal, Vorgänger oben */
export function tree(f: Flow): Branch[] {
  const at = new Map(f.nodes.map((n) => [n.key, n])), seen = new Set<string>(), out: Branch[] = [], sorted = [...f.nodes].sort((a, b) => a.depth - b.depth || a.number.localeCompare(b.number)), targets = new Set(f.edges.filter((e) => e.from !== e.to && at.has(e.from)).map((e) => e.to));
  // Erst zuordnen, dann zeichnen: Ein Beleg mit zwei Vorgängern steht nur unter einem, und beim anderen darf keine Linie ins Leere laufen
  const below = new Map<string, Node[]>(), roots: Node[] = [];
  const place = (n: Node) => { seen.add(n.key); const mine: Node[] = []; below.set(n.key, mine); for (const e of f.edges) { const c = e.from === n.key ? at.get(e.to) : undefined; if (c && !seen.has(c.key)) { mine.push(c); place(c); } } };
  for (const n of [...sorted.filter((x) => !targets.has(x.key)), ...sorted]) if (!seen.has(n.key)) { roots.push(n); place(n); }
  const draw = (n: Node, lead: string, last: boolean, root: boolean) => { out.push({ node: n, lead: root ? "" : `${lead}${last ? "└─" : "├─"} ` }); below.get(n.key)!.forEach((c, i, all) => { draw(c, root ? "" : `${lead}${last ? "   " : "│  "}`, i === all.length - 1, false); }); };
  for (const n of roots) draw(n, "", true, true);
  return out;
}

class FlowView implements View {
  title = "Belegfluss"; rows: Branch[]; at: number; cut: boolean; done?: (r: unknown) => void;
  constructor(f: Flow) { this.rows = tree(f); this.at = Math.max(0, this.rows.findIndex((r) => r.node.depth === 0)); this.cut = Boolean(f.truncated); }
  keys() { return [{ key: "enter", label: "Öffnen" }, { key: "esc", label: "Zurück" }]; }
  draw(s: Screen) {
    const h = s.height - 3, room = h - 5, from = Math.max(0, Math.min(this.at - Math.floor(room / 2), this.rows.length - room)), wide = s.width >= 100;
    s.box(0, 1, s.width, h, S.frame, "Belegfluss");
    const cols = [Math.min(46, Math.floor(s.width * 0.46)), 0, 16, 11, wide ? 13 : 0]; cols[1] = s.width - 4 - cols.reduce((a, b) => a + (b ? b + 1 : 0), 0);
    const line = (y: number, t: string[], style: Style) => { let x = 2; t.forEach((v, i) => { if (!cols[i]) return; s.put(x, y, fit(v, cols[i]!, i === 4 ? "right" : "left"), style); x += cols[i]! + 1; }); };
    line(2, ["Beleg", "Titel", "Status", "Datum", "Betrag EUR"], S.head); s.rule(0, 3, s.width, S.frame);
    this.rows.slice(from, from + room).forEach(({ node: n, lead }, i) => {
      const focus = from + i === this.at, style = focus ? S.select : n.depth === 0 ? S.strong : n.readable ? S.text : S.dim;
      if (focus) s.fill(1, 4 + i, s.width - 2, 1, S.select);
      line(4 + i, [`${lead}${VARIANT[n.variant ?? ""] ?? KIND[n.type]?.name ?? "Beleg"} ${n.number || (n.readable && n.status === "draft" ? "(noch ohne Nummer)" : "")}`, n.readable ? n.title : "ohne Leserecht", state(n), day(n.date), money(n.amount)], style);
      if (!focus && lead) s.put(2, 4 + i, lead, S.frame);
    });
    const note = this.rows.length === 1 ? "Zu diesem Beleg gehört noch kein anderer." : `${this.rows.length} Belege${this.cut ? ", es gibt noch weitere" : ""}. Gelb ist der, von dem Sie kommen.`;
    s.rule(0, h - 2, s.width, S.frame); s.put(2, h - 1, fit(note, s.width - 4), S.dim);
  }
  async key(k: Key, app: App) {
    const n = this.rows.length;
    if (k.name === "esc") return app.close(this);
    if (k.name === "down") { this.at = Math.min(n - 1, this.at + 1); return; }
    if (k.name === "up") { this.at = Math.max(0, this.at - 1); return; }
    if (k.name === "home" || k.name === "end") { this.at = k.name === "home" ? 0 : n - 1; return; }
    if (k.name !== "enter") return;
    const node = this.rows[this.at]?.node, to = node && KIND[node.type]?.opens;
    if (!node) return;
    if (!node.id || !node.readable) return app.say("Diesen Beleg dürfen Sie nicht ansehen.", "bad");
    // Zurück zum Ausgangsbeleg heißt schließen, nicht noch einmal öffnen
    if (node.depth === 0) return app.close(this);
    if (!to || !canOpen(to)) return app.say(`${KIND[node.type]?.name ?? "Diesen Beleg"} gibt es hier nicht als Maske. Bitte in der Weboberfläche öffnen.`, "bad");
    await open(app, to, node.id);
  }
}
/** Der Belegfluss für eine Maske: nicht in der Listenvorschau, und ohne Leserecht nichts */
export async function flowOf(app: App, type: string, id: string): Promise<Flow | null> {
  if (quiet.getStore()) return null;
  try { return await app.api.get<Flow>(`/api/v1/document-flow/${type}/${id}`); } catch (e) { if (e instanceof ServerError && [403, 404].includes(e.status)) return null; throw e; }
}
/** Reiter „Vorgänge“ mit allen verbundenen Belegen */
export const related = async (app: App, type: string, id: string): Promise<Tab[]> => { const f = await flowOf(app, type, id); return f ? [{ name: "Vorgänge", blocks: [flowTable(f, app)] }] : []; };
/** Belegfluss als Tabelle für einen Reiter; ohne den Beleg selbst */
export function flowTable(f: Flow, app: App): Block {
  const rows = tree(f).filter((r) => r.node.depth !== 0).map((r) => r.node);
  return { table: [{ title: "Beleg", width: 30 }, { title: "Titel", width: 1, grow: true }, { title: "Status", width: 16 }, { title: "Datum", width: 10 }, { title: "Betrag EUR", width: 12, right: true }],
    rows: rows.map((n) => [`${VARIANT[n.variant ?? ""] ?? KIND[n.type]?.name ?? "Beleg"} ${n.number}`, n.readable ? n.title : "ohne Leserecht", state(n), day(n.date), money(n.amount)]), empty: "Noch kein weiterer Vorgang.",
    open: (i) => { const n = rows[i], to = n && KIND[n.type]?.opens; if (!n) return; return to && canOpen(to) && n.id && n.readable ? open(app, to, n.id) : app.say("Diesen Beleg gibt es hier nicht als Maske.", "bad"); } };
}
export async function openFlow(app: App, type: string, id: string): Promise<void> {
  const f = await app.run(() => app.api.get<Flow>(`/api/v1/document-flow/${type}/${id}`));
  if (f) await app.open(new FlowView(f));
}
