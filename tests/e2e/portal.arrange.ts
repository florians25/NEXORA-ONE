import { type APIRequestContext, expect, request, test } from "@playwright/test";
import { PASSWORD } from "./helpers.ts";

const O = "/odata/v4", R = "/api/v1";
type Row = { ID: string } & Record<string, unknown>;

/** Stellt den Ausgangszustand über dieselben Schnittstellen her, die das Team im Alltag nutzt; geprüft wird danach im Portal. */
export class Desk {
  private api: APIRequestContext;
  private csrf: string;
  private constructor(api: APIRequestContext, csrf: string) { this.api = api; this.csrf = csrf; }

  static async open(baseURL: string, email = "inhaber@nordlicht.example") {
    const api = await request.newContext({ baseURL, extraHTTPHeaders: { origin: new URL(baseURL).origin } });
    // Wie submitLogin: Die Anmeldegrenze des Servers teilen sich alle Tests
    for (let attempt = 0; ; attempt++) {
      const status = (await api.post(`${R}/auth/login`, { data: { email, password: PASSWORD } })).status();
      if (status !== 429 || attempt === 4) { expect(status).toBe(200); break; }
      test.setTimeout(test.info().timeout + 20_000);
      await new Promise((done) => { setTimeout(done, 20_000); });
    }
    return new Desk(api, (await api.get(`${R}/me`, { headers: { "x-csrf-token": "Fetch" } })).headers()["x-csrf-token"]!);
  }
  close() { return this.api.dispose(); }
  async get<T = Row>(url: string) { const res = await this.api.get(url); expect([url, res.status()]).toEqual([url, 200]); return await res.json() as T; }
  async send<T = Row>(method: string, url: string, data?: object): Promise<T> {
    const res = await this.api.fetch(url, { method, ...(data ? { data } : {}), headers: { "x-csrf-token": this.csrf, "if-match": "*" } });
    const text = await res.text();
    expect([url, res.ok(), res.ok() ? "" : text]).toEqual([url, true, ""]);
    return (text ? JSON.parse(text) : undefined) as T;
  }
  private async partner(name: string) { return (await this.get<{ value: Row[] }>(`${O}/BusinessPartners?$filter=startswith(Name,'${name}')&$select=ID`)).value[0]!.ID; }

  private async product(name: string) { return (await this.get<{ value: Row[] }>(`${O}/Products?$filter=Name eq '${name}'&$select=ID`)).value[0]!.ID; }

  /** Ticket eines Kunden im gewünschten Zustand */
  async ticket(title: string, to: "new" | "answer" | "approval" | "confirm" = "new", partner = "Bäckerei") {
    const { ID } = await this.send("POST", `${O}/Tickets`, { Type: to === "approval" ? "request" : "incident", PartnerID: await this.partner(partner), Title: title, Description: "Beschreibung zum Vorgang" });
    const status = (body: object) => this.send("POST", `${R}/tickets/${ID}/status`, body);
    if (to === "approval") await status({ status: "approval" });
    if (to === "answer" || to === "confirm") await status({ status: "in_progress" });
    if (to === "answer") await status({ status: "waiting", waitReason: "customer", note: "Welche Meldung erscheint auf dem Bildschirm?" });
    if (to === "confirm") await status({ status: "resolved", resolution: "Der Treiber wurde erneuert." });
    return ID;
  }
  note(ticketId: string, body: string) { return this.send("POST", `${O}/Tickets(${ticketId})/Messages`, { Body: body, Visibility: "internal" }); }

  /** Versendetes Angebot mit einer festen und zwei optionalen Positionen: 100,00 netto fest, 19,99 und 50,05 zur Wahl */
  async quote(title: string, partner = "Bäckerei", Estimate = false) {
    const { ID } = await this.send("POST", `${O}/SalesDocuments`, { PartnerID: await this.partner(partner), Title: title, Estimate, InternalNote: "GEHEIM-Kalkulation" });
    const productId = Estimate ? await this.product("Werkstattarbeit") : null; // Kostenvoranschläge nehmen nur angelegte Artikel
    const item = (name: string, unitPrice: string, optional = false) => ({ kind: "item", productId, name, quantity: "1", unitPrice, unitCost: "42.42", optional });
    await this.send("PUT", `${R}/sales/documents/${ID}/items`, { items: [item("Einrichtung", "100"), item("Schulung", "19.99", true), item("Ersatzgerät", "50.05", true)] });
    await this.send("POST", `${R}/sales/documents/${ID}/send`, {});
    return ID;
  }

  /** Reparatur, deren Kostenvoranschlag auf den Kunden wartet */
  async estimate(device: string) {
    const { id } = await this.send<{ id: string }>("POST", `${R}/repairs`, { partnerId: await this.partner("Bäckerei"), deviceName: device, serialNumber: device.replace(/\W/g, "-"), symptom: "Startet nicht", condition: "Leichte Kratzer", accessories: "Netzteil", backupDuty: "customer", accessDuty: "customer_present", receive: true });
    await this.send("POST", `${R}/repairs/${id}/status`, { status: "diagnosis" });
    await this.send("PATCH", `${R}/repairs/${id}`, { diagnosis: "Netzteil defekt" });
    await this.send("POST", `${R}/repairs/${id}/estimates`, { items: [{ productId: await this.product("Werkstattarbeit"), description: "Netzteil tauschen", quantity: "1", unitPrice: "100" }] });
    return id;
  }

  /** Auftrag mit Termin in eigenem Zeitraum, auf Wunsch mit Leistungsnachweis */
  async visit(title: string, report = false, partner = "Bäckerei") {
    const { ID } = await this.send("POST", `${O}/ServiceOrders`, { PartnerID: await this.partner(partner), Title: title, Type: "onsite", Description: "Arbeiten vor Ort" });
    const start = new Date();
    start.setUTCDate(start.getUTCDate() + 20 + Math.floor(Math.random() * 20_000));
    start.setUTCHours(9, 0, 0, 0);
    const me = await this.get<{ id: string }>(`${R}/me`);
    await this.send("POST", `${R}/service-orders/${ID}/appointments`, {
      startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 7_200_000).toISOString(), technicianIds: [me.id], note: "Bitte Zugang ermöglichen.", overrideReason: "Vorbereitung"
    });
    if (report) {
      await this.send("POST", `${R}/service-orders/${ID}/status`, { status: "in_progress" });
      await this.send("POST", `${R}/service-orders/${ID}/status`, { status: "completed", workSummary: "Drucker geprüft und eingerichtet." });
      await this.send("POST", `${R}/service-orders/${ID}/reports`);
    }
    return ID;
  }
}
