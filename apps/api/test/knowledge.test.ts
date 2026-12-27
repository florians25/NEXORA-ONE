import { diffLines, renderMarkdown, validateAnswers, validateForm, type FormField } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, sued: TestClient, mara: TestClient, voss: TestClient, tech: TestClient, books: TestClient;
let bakery: string, office: string;
const K = "/api/v1/knowledge", C = "/api/v1/catalog", any = { "if-match": "*" };
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, mara, voss, tech, books] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example",
    "h.voss@voss-partner.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const { value } = (await nord.get("/odata/v4/BusinessPartners?$select=ID,Name")).body;
  [bakery, office] = ["Bäckerei", "Kanzlei"].map((n) => value.find((p: { Name: string }) => p.Name.startsWith(n)).ID) as [string, string];
});
afterAll(() => sys?.stop());

const create = async (who: TestClient, body: object) => {
  const res = await who.call("POST", `${K}/editorial`, body);
  expect(res.status).toBe(201);
  return res.body.id as string;
};
const act = (who: TestClient, id: string, action: string, note?: string) => who.call("POST", `${K}/editorial/${id}/status`, { action, ...(note ? { note } : {}) }, any);
const publish = async (body: object) => {
  const id = await create(nord, body);
  expect((await act(nord, id, "submit")).status).toBe(204);
  expect((await act(nord, id, "publish")).status).toBe(204);
  return id;
};
const titles = async (who: TestClient, q: string) => (await who.get(`${K}/search?q=${encodeURIComponent(q)}`)).body.value.map((a: { title: string }) => a.title);

describe("Markdown", () => {
  test("XSS-Beispiele bleiben Text; nur sichere Verweise werden zu Links", () => {
    const attacks = [
      "<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "[x](javascript:alert(1))", "[x](JaVaScRiPt:alert(1))", "[x](data:text/html;base64,PHN2Zz4=)",
      "[x](vbscript:msgbox)", "[x](//evil.example)", '[x](https://a.example/"onmouseover="alert(1))', "`<b>`", "```\n</pre><script>1</script>\n```", "# <iframe src=//e>",
      "**<svg onload=alert(1)>**", "> <a href=javascript:1>q</a>", "- <style>*{}</style>",
    ];
    for (const source of attacks) {
      const { html } = renderMarkdown(source);
      const tags = [...html.matchAll(/<\/?([a-z0-9]+)([^>]*)>/g)];
      for (const [, name, attributes] of tags) {
        expect(["p", "h2", "h3", "h4", "ul", "ol", "li", "pre", "code", "strong", "em", "blockquote", "a"]).toContain(name);
        if (attributes) expect(attributes).toMatch(/^ href="(https?:\/\/|mailto:)[^"]*"$/);
      }
    }
    expect(renderMarkdown("[Hilfe](https://example.org/a?b=1&c=2)").html).toBe('<p><a href="https://example.org/a?b=1&amp;c=2">Hilfe</a></p>');
  });
  test("Überschriften, Listen und Zeilenvergleich", () => {
    const { html, headings } = renderMarkdown("# Eins\n## Zwei\n\n1. a\n2. b\n\n- c\nText");
    expect(headings).toEqual([{ level: 2, text: "Eins" }, { level: 3, text: "Zwei" }]);
    expect(html).toContain("<ol><li>a</li><li>b</li></ol>\n<ul><li>c</li></ul>\n<p>Text</p>");
    expect(diffLines("a\nb\nc", "a\nc\nd").map((l) => `${l.kind}:${l.text}`)).toEqual(["same:a", "removed:b", "same:c", "added:d"]);
  });
});

describe("Formularregeln", () => {
  const f = (key: string, type: FormField["type"], more: Partial<FormField> = {}): FormField => ({ key, label: key, type, required: false, help: "", options: [], showIf: null, ...more });
  test("Definition: doppelte Schlüssel, leere Auswahl und Bedingungen nach vorn werden abgelehnt", () => {
    const bad = [f("a", "text"), f("a", "select"), f("b", "text", { showIf: { field: "c", equals: "x" } }), f("c", "boolean")];
    expect(validateForm(bad).map((i) => i.field)).toEqual(["form/1/key", "form/1/options", "form/2/showIf"]);
  });
  test("Antworten: verborgene Felder entfallen, Pflicht und Typen werden geprüft", () => {
    const form = [f("art", "select", { required: true, options: ["A", "B"] }), f("x", "text", { required: true, showIf: { field: "art", equals: "A" } }), f("n", "number"), f("d", "date")];
    expect(validateAnswers(form, { art: "B", x: "egal", n: "2,5" })).toMatchObject({ issues: [], values: [{ value: "B" }, { value: "2.5" }] });
    expect(validateAnswers(form, { art: "A", n: "zwei", d: "2026-02-30", z: "1" }).issues.map((i) => i.field)).toEqual(["x", "n", "d", "z"]);
  });
});

describe("Wissensdatenbank", () => {
  test("Freigabeablauf: Kunden sehen erst die freigegebene Fassung; Änderungen bleiben bis zur neuen Freigabe unsichtbar", async () => {
    const id = await create(tech, { title: "Zeiterfassung Quittenmodus", body: "Alte Anleitung", visibility: "customers", tags: ["Zeit"] });
    expect(await titles(mara, "Quittenmodus")).toEqual([]);
    expect((await mara.get(`${K}/articles/${id}`)).status).toBe(404);
    expect((await act(tech, id, "publish")).status).toBe(403);
    expect((await act(nord, id, "publish")).body.error.code).toBe("STATE_INVALID");
    expect((await act(tech, id, "submit")).status).toBe(204);
    expect((await act(nord, id, "reject")).status).toBe(422);
    expect((await act(nord, id, "reject", "Bitte Schritte ergänzen")).status).toBe(204);
    await act(tech, id, "submit");
    await act(nord, id, "publish");
    expect(await titles(mara, "Quittenmodus")).toEqual(["Zeiterfassung Quittenmodus"]);

    const before = await nord.get(`${K}/editorial/${id}`);
    expect(before.body).toMatchObject({ status: "published", latestNo: 1, publishedNo: 1 });
    expect((await tech.call("PUT", `${K}/editorial/${id}`, { title: "Neu" })).status).toBe(428);
    expect((await tech.call("PUT", `${K}/editorial/${id}`, { title: "Zeiterfassung Quittenmodus", body: "Neue Anleitung" }, { "if-match": String(before.headers.etag) })).status).toBe(204);
    expect((await tech.call("PUT", `${K}/editorial/${id}`, { title: "x" }, { "if-match": String(before.headers.etag) })).status).toBe(412);
    expect((await mara.get(`${K}/articles/${id}`)).body.html).toBe("<p>Alte Anleitung</p>");
    expect((await nord.get(`${K}/editorial/${id}`)).body).toMatchObject({ status: "draft", latestNo: 2, publishedNo: 1 });

    const diff = (await nord.get(`${K}/editorial/${id}/diff?from=1&to=2`)).body.value;
    expect(diff.filter((l: { kind: string }) => l.kind === "added").map((l: { text: string }) => l.text)).toContain("Neue Anleitung");
    expect(diff.filter((l: { kind: string }) => l.kind === "removed").map((l: { text: string }) => l.text)).toContain("Alte Anleitung");
    expect((await tech.call("POST", `${K}/editorial/${id}/restore`, { no: 1 }, any)).status).toBe(204);
    expect((await nord.get(`${K}/editorial/${id}`)).body).toMatchObject({ latestNo: 3, body: "Alte Anleitung" });
    await expect(sys.owner.query("UPDATE kb_version SET body = 'x'")).rejects.toThrow(/append-only/);

    expect((await act(nord, id, "archive")).status).toBe(204);
    expect((await mara.get(`${K}/articles/${id}`)).status).toBe(404);
  });

  test("Sichtbarkeit: interne, fremde und Entwurfsartikel sind für Kunden in Suche, Zählung, Kategorien und Abruf nicht vorhanden", async () => {
    const category = (await nord.call("POST", `${K}/categories`, { name: "Geheimfach" })).status;
    expect(category).toBe(204);
    const categoryId = (await nord.get(`${K}/categories`)).body.value.find((c: { name: string }) => c.name === "Geheimfach").id;
    const internal = await publish({ title: "Zwetschgenkern intern", body: "Kennwortablage", categoryId, visibility: "internal" });
    const own = await publish({ title: "Zwetschgenkern Kanzlei", visibility: "selected", partnerIds: [office], categoryId });
    await create(nord, { title: "Zwetschgenkern Entwurf", visibility: "customers" });
    expect((await titles(nord, "Zwetschgenkern")).sort()).toEqual(["Zwetschgenkern Kanzlei", "Zwetschgenkern intern"]);
    expect(await titles(mara, "Zwetschgenkern")).toEqual([]);
    expect(await titles(voss, "Zwetschgenkern")).toEqual(["Zwetschgenkern Kanzlei"]);
    expect(await titles(sued, "Zwetschgenkern")).toEqual([]);
    for (const id of [internal, own]) {
      const res = await mara.get(`${K}/articles/${id}`);
      expect([res.status, res.body.error.code]).toEqual([404, "NOT_FOUND"]);
      expect((await mara.call("POST", `${K}/articles/${id}/feedback`, { helpful: true })).status).toBe(404);
      expect((await sued.get(`${K}/editorial/${id}`)).status).toBe(404);
    }
    const home = (await mara.get(`${K}/home`)).body;
    expect(home.editorial).toBeNull();
    expect(JSON.stringify(home)).not.toMatch(/Zwetschge|Geheimfach|Intern|Warenwirtschaft|VPN/);
    expect(home.total).toBe((await mara.get(`${K}/search`)).body.value.length);
    expect((await voss.get(`${K}/home`)).body.categories.find((c: { name: string }) => c.name === "Geheimfach").count).toBe(1);
    for (const url of [`${K}/editorial`, `${K}/categories`, `${K}/editorial/${internal}/diff?from=1&to=1`]) expect((await mara.get(url)).status).toBe(403);
    // Auch direkt an der Datenbank
    const row = (await sys.owner.query("SELECT tenant_id, user_id, partner_id FROM membership WHERE partner_id = $1", [bakery])).rows[0];
    await sys.db.asPrincipal({ tenantId: row.tenant_id, userId: row.user_id, partnerId: row.partner_id, membershipId: "", permissions: new Set() }, async (c) => {
      for (const table of ["kb_article", "kb_version", "fulfillment_task"]) expect((await c.query(`SELECT 1 FROM ${table}`)).rowCount).toBe(0);
      expect((await c.query("SELECT 1 FROM kb_publication WHERE title LIKE 'Zwetschgen%'")).rowCount).toBe(0);
    });
    // Veröffentlichtes freizugeben braucht das Freigaberecht
    expect((await tech.call("PUT", `${K}/editorial/${internal}`, { title: "Zwetschgenkern intern", body: "Kennwortablage", visibility: "customers" }, any)).status).toBe(403);
  });

  test("Suche: deutsche Wortformen, Rangfolge, Hervorhebung ohne fremdes HTML", async () => {
    await publish({ title: "Allgemeines", body: "Hier steht etwas über Holunderblüten <script>alert(1)</script>.", visibility: "customers" });
    await publish({ title: "Holunderblüte pflegen", body: "Text", visibility: "customers" });
    const res = (await mara.get(`${K}/search?q=Holunderblüte`)).body.value;
    expect(res.map((a: { title: string }) => a.title)).toEqual(["Holunderblüte pflegen", "Allgemeines"]);
    expect(res[1].headline).toContain("<strong>");
    expect(res[1].headline).not.toContain("<script");
    expect(await titles(mara, "Holunder")).toEqual(["Holunderblüte pflegen", "Allgemeines"]); // Titel zuerst, danach Wortteile im Text
    for (const q of ["'", "a & | !", "%", "\\", "((("]) expect((await mara.get(`${K}/search?q=${encodeURIComponent(q)}`)).status).toBe(200);
    expect((await mara.get(`${K}/suggest?q=${encodeURIComponent("Meine Holunderblüte ist kaputt")}`)).body.value[0].title).toBe("Holunderblüte pflegen");
  });

  test("Rückmeldung, Artikel aus Ticket und Verknüpfung", async () => {
    const id = await publish({ title: "Bondrucker prüfen", visibility: "customers" });
    for (const helpful of [true, false]) expect((await mara.call("POST", `${K}/articles/${id}/feedback`, { helpful })).status).toBe(204);
    expect((await nord.get(`${K}/articles/${id}`)).body.votes).toEqual({ yes: 0, no: 1 });
    expect((await mara.get(`${K}/articles/${id}`)).body).toMatchObject({ votes: null, feedback: { helpful: false } });

    const ticket = (await mara.call("POST", "/odata/v4/Tickets", { Type: "incident", Title: "Bon fehlt", Description: "Kein Ausdruck" })).body;
    await tech.call("POST", `/odata/v4/Tickets(${ticket.ID})/Messages`, { Body: "Geheime Randnotiz", Visibility: "internal" });
    const draft = async (includeInternalNotes: boolean) => {
      const res = await tech.call("POST", `${K}/from-ticket`, { ticketId: ticket.ID, includeInternalNotes });
      return (await tech.get(`${K}/editorial/${res.body.id}`)).body;
    };
    const plain = await draft(false);
    expect(plain).toMatchObject({ status: "draft", visibility: "internal", title: "Bon fehlt" });
    expect(plain.body).toContain("Kein Ausdruck");
    expect(plain.body).not.toContain("Randnotiz");
    expect((await draft(true)).body).toContain("Randnotiz");
    expect((await mara.call("POST", `${K}/from-ticket`, { ticketId: ticket.ID })).status).toBe(403);

    expect((await tech.call("POST", `/api/v1/tickets/${ticket.ID}/articles`, { articleId: id })).status).toBe(204);
    expect((await tech.get(`/api/v1/tickets/${ticket.ID}/catalog`)).body.articles).toHaveLength(3);
    // Interne Entwürfe erscheinen beim Kunden nicht
    expect((await mara.get(`/api/v1/tickets/${ticket.ID}/catalog`)).body.articles.map((a: { id: string }) => a.id)).toEqual([id]);
    expect((await voss.get(`/api/v1/tickets/${ticket.ID}/catalog`)).status).toBe(404);
    expect((await sued.call("POST", `/api/v1/tickets/${ticket.ID}/articles`, { articleId: id })).status).toBe(404);
    expect((await tech.call("DELETE", `/api/v1/tickets/${ticket.ID}/articles/${id}`)).status).toBe(204);
  });
});

describe("Servicekatalog", () => {
  const byName = async (who: TestClient, name: string) => (await who.get(C)).body.services.find((s: { name: string }) => s.name === name);
  const detail = async (who: TestClient, name: string) => (await who.get(`${C}/services/${(await byName(who, name)).id}`)).body;
  const answers = { person: "Lea Kern", start: "2027-01-04", kind: "Notebook", docking: "true" };

  test("Sichtbarkeit je Kunde und Preise nur, wenn freigegeben", async () => {
    const names = async (who: TestClient) => (await who.get(C)).body.services.map((s: { name: string }) => s.name).sort();
    expect(await names(mara)).toEqual(["Firewall-Regel ändern", "Neuer Arbeitsplatz", "Zugang zu einem Netzlaufwerk"]);
    expect(await names(voss)).toEqual(["Neuer Arbeitsplatz", "Zugang zu einem Netzlaufwerk"]);
    expect(await names(sued)).toEqual([]);
    expect(await byName(mara, "Firewall-Regel ändern")).toMatchObject({ price: null, priceNote: "" });
    expect(await byName(nord, "Firewall-Regel ändern")).toMatchObject({ price: "90.00" });
    expect(await byName(mara, "Neuer Arbeitsplatz")).toMatchObject({ price: "149.00" });
    const hidden = (await byName(nord, "Firewall-Regel ändern")).id;
    expect((await voss.get(`${C}/services/${hidden}`)).status).toBe(404);
    expect((await voss.call("POST", `${C}/services/${hidden}/orders`, { formVersion: 1, answers: { target: "x" } })).status).toBe(404);
    expect((await mara.get(`${C}/manage/services`)).status).toBe(403);
    expect((await tech.get(`${C}/manage/services`)).status).toBe(403);
    expect((await books.call("POST", `${C}/services/${hidden}/orders`, { formVersion: 1, answers: {} })).status).toBe(403);
  });

  test("Bestellung erzeugt Ticket mit Nummer, Fristen, unveränderlichen Eingaben, Aufgaben und Kundengenehmigung", async () => {
    const s = await detail(mara, "Neuer Arbeitsplatz");
    const url = `${C}/services/${s.id}/orders`;
    const bad = await mara.call("POST", url, { formVersion: s.formVersion, answers: { kind: "Tablet" } });
    expect(bad.status).toBe(422);
    expect(bad.body.error.details.map((d: { target: string }) => d.target).sort()).toEqual(["kind", "person", "start"]);
    expect((await mara.call("POST", url, { formVersion: 99, answers })).body.error.code).toBe("FORM_CHANGED");
    const foreign = (await nord.get(`/odata/v4/Sites?$filter=PartnerID eq ${office}`)).body.value[0].ID;
    expect((await mara.call("POST", url, { formVersion: s.formVersion, answers: { ...answers, site: foreign } })).status).toBe(422);
    const count = async () => (await sys.owner.query("SELECT count(*)::int AS n FROM task")).rows[0].n;
    const before = await count();

    const res = await mara.call("POST", url, { formVersion: s.formVersion, answers });
    expect(res.status).toBe(201);
    expect(res.body.number).toMatch(/^REQ-\d{6}$/);
    expect(await count()).toBe(before + 1);
    const id = res.body.ticketId;
    const ticket = (await nord.get(`/odata/v4/Tickets(${id})?$expand=Request,SlaClocks`)).body;
    expect(ticket).toMatchObject({ Type: "request", Status: "approval", Source: "portal", Request: { Approval: "pending" } });
    expect(ticket.SlaClocks).toHaveLength(2);
    const view = (await nord.get(`/api/v1/tickets/${id}/catalog`)).body;
    expect(view.order.answers.find((a: { key: string }) => a.key === "docking")).toMatchObject({ display: "Ja" });
    expect(view.tasks.map((t: { title: string }) => t.title)).toEqual(["Hardware bestellen", "Betriebssystem und Programme einrichten", "Benutzerkonto anlegen", "Übergabe und Einweisung"]);
    const external = (await mara.get(`/api/v1/tickets/${id}/catalog`)).body;
    expect(external.tasks).toEqual([]);
    expect(external.order).not.toHaveProperty("steps");
    await expect(sys.owner.query("UPDATE catalog_order SET answers = '[]'")).rejects.toThrow(/immutable/);

    const task = view.tasks[0];
    const done = (who: TestClient, match = `W/"${task.version}"`) => who.call("PATCH", `${C}/fulfillment/${task.id}`, { done: true }, { "if-match": match });
    expect((await done(tech)).body.error.code).toBe("APPROVAL_PENDING");
    expect((await mara.call("POST", `/api/v1/tickets/${id}/status`, { status: "in_progress" }, any)).status).toBe(204);
    expect((await done(mara)).status).toBe(403);
    expect((await done(tech)).status).toBe(204);
    expect((await done(tech)).status).toBe(412);
    expect((await nord.get(`${C}/orders`)).body.value[0]).toMatchObject({ done: 1, steps: 4, customerApproval: "approved" });
    expect((await voss.get(`${C}/orders`)).body.value).toEqual([]);
    expect((await sued.get(`${C}/orders`)).body.value).toEqual([]);
    expect((await sued.call("PATCH", `${C}/fulfillment/${task.id}`, { done: false }, any)).status).toBe(404);
  });

  test("Interne Genehmigung sperrt die Bearbeitung; Ablehnung schließt den Vorgang", async () => {
    const s = await detail(mara, "Zugang zu einem Netzlaufwerk");
    const place = async () => (await mara.call("POST", `${C}/services/${s.id}/orders`, { formVersion: s.formVersion, answers: { person: "A", folder: "B", right: "Lesen" } })).body.ticketId;
    const [first, second] = [await place(), await place()];
    const order = async (ticketId: string) => (await nord.get(`/api/v1/tickets/${ticketId}/catalog`)).body.order;
    expect(await order(first)).toMatchObject({ status: "new", internalApproval: "pending" });
    expect((await tech.call("POST", `/api/v1/tickets/${first}/status`, { status: "in_progress" }, any)).body.error.code).toBe("APPROVAL_PENDING");
    const decide = async (who: TestClient, ticketId: string, body: object) => who.call("POST", `${C}/orders/${(await order(ticketId)).id}/approval`, body, any);
    expect((await decide(tech, first, { approve: true })).status).toBe(403);
    expect((await mara.call("POST", `${C}/orders/${(await order(first)).id}/approval`, { approve: true }, any)).status).toBe(403);
    expect((await decide(nord, first, { approve: true })).status).toBe(204);
    expect((await decide(nord, first, { approve: true })).body.error.code).toBe("STATE_INVALID");
    expect((await tech.call("POST", `/api/v1/tickets/${first}/status`, { status: "in_progress" }, any)).status).toBe(204);
    expect((await decide(nord, second, { approve: false })).status).toBe(422);
    expect((await decide(nord, second, { approve: false, note: "Kein Zugriff vorgesehen" })).status).toBe(204);
    expect(await order(second)).toMatchObject({ status: "rejected", internalApproval: "rejected", customerApproval: "rejected" });
  });

  test("Pflege: Formularänderung erzeugt neue Fassung, alte Bestellungen behalten ihre Eingaben", async () => {
    const field = { key: "a", label: "A", type: "text" };
    const res = await nord.call("POST", `${C}/manage/services`, { name: "Testleistung", active: true, visibility: "customers", form: [field], price: "1.5" });
    expect(res.status).toBe(201);
    const url = `${C}/manage/services/${res.body.id}`;
    const get = async () => (await mara.get(`${C}/services/${res.body.id}`)).body;
    expect(await get()).toMatchObject({ formVersion: 1, price: null });
    expect((await nord.call("PUT", url, { name: "Testleistung", active: true, visibility: "customers", form: [field] })).status).toBe(428);
    await nord.call("PUT", url, { name: "Testleistung", active: true, visibility: "customers", form: [field] }, any);
    expect((await get()).formVersion).toBe(1);
    await nord.call("PUT", url, { name: "Testleistung", active: true, visibility: "customers", form: [{ ...field, label: "B" }] }, any);
    expect((await get()).formVersion).toBe(2);
    expect((await nord.call("POST", `${C}/manage/services`, { name: "X", price: 1.5 })).status).toBe(400);
    expect((await nord.call("POST", `${C}/manage/services`, { name: "X", form: [{ key: "a", label: "", type: "select" }] })).status).toBe(422);
    await nord.call("PUT", url, { name: "Testleistung", active: false, visibility: "customers" }, any);
    expect((await mara.get(`${C}/services/${res.body.id}`)).status).toBe(404);
  });
});

describe("Bilder, Dateien und Teilwörter", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
  const etag = async (id: string) => String((await nord.get(`${K}/editorial/${id}`)).headers.etag);
  const upload = async (who: TestClient, id: string, name: string, content: Buffer, match?: string) => {
    const res = await who.raw("POST", `${K}/editorial/${id}/files?fileName=${encodeURIComponent(name)}`, { payload: content, headers: { "content-type": "application/octet-stream", "if-match": match ?? await etag(id) } });
    return { status: res.statusCode, body: res.json() };
  };
  const status = async (who: TestClient, url: string) => (await who.raw("GET", url)).statusCode;

  test("Tabellen; Bilder und Verweise nur auf Dateien des Artikels", () => {
    const { html } = renderMarkdown("| Gerät | Port |\n|---|:--:|\n| **Drucker** | 9100 |\n| <b>x</b> |\n\nText | ohne Tabelle", () => undefined);
    expect(html).toBe("<table><thead><tr><th>Gerät</th><th>Port</th></tr></thead><tbody><tr><td><strong>Drucker</strong></td><td>9100</td></tr><tr><td>&lt;b&gt;x&lt;/b&gt;</td><td></td></tr></tbody></table>\n<p>Text | ohne Tabelle</p>");
    const find = (name: string) => (name === "plan 1.png" ? "/api/x" : undefined);
    expect(renderMarkdown('![Der "Plan"](plan 1.png) [Plan](plan 1.png)', find).html).toBe('<p><img src="/api/x" alt="Der &quot;Plan&quot;"> <a href="/api/x">Plan</a></p>');
    expect(renderMarkdown("![x](https://evil.example/a.png)", find).html).toBe("<p>![x](https://evil.example/a.png)</p>");
  });

  test("Kunden sehen Dateien erst mit der Freigabe und verlieren sie erst mit der nächsten", async () => {
    const id = await create(tech, { title: "Quarktasche einrichten", body: "So geht es:\n\n![Plan](Plan _1_.png)", visibility: "customers" });
    expect((await upload(tech, id, "x.png", png, 'W/"99"')).status).toBe(412);
    expect((await upload(books, id, "x.png", png)).status).toBe(403);
    const image = await upload(tech, id, "Plan (1).png", png), doc = await upload(tech, id, "Handbuch.pdf", pdf);
    expect([image.status, image.body.file.fileName, doc.status]).toEqual([201, "Plan _1_.png", 201]);
    expect((await upload(tech, id, "handbuch.PDF", pdf)).body.error.code).toBe("DUPLICATE");
    expect((await upload(tech, id, "skript.html", Buffer.from("<script>1</script>"))).status).toBe(415);
    const url = image.body.file.url as string, docUrl = doc.body.file.url as string;
    expect((await tech.call("POST", `${K}/preview`, { body: "![Plan](plan _1_.PNG)", articleId: id })).body.html).toBe(`<p><img src="${url}" alt="Plan"></p>`);
    expect([await status(tech, url), await status(mara, url), await status(books, url), await status(sued, url)]).toEqual([200, 404, 404, 404]);
    await act(tech, id, "submit"); await act(nord, id, "publish");
    expect([await status(mara, url), await status(books, url), await status(sued, url)]).toEqual([200, 200, 404]);
    const article = (await mara.get(`${K}/articles/${id}`)).body;
    expect(article.html).toContain(`<img src="${url}" alt="Plan">`);
    expect(article.files.map((f: { fileName: string }) => f.fileName)).toEqual(["Handbuch.pdf"]);
    // Entfernt aus der Arbeitsfassung: für Leser bleibt die Datei bis zur nächsten Freigabe
    const removed = await tech.call("DELETE", `${K}/editorial/${id}/files/${doc.body.file.id}`, undefined, { "if-match": await etag(id) });
    expect(removed.status).toBe(200);
    expect((await nord.get(`${K}/editorial/${id}`)).body).toMatchObject({ status: "draft", version: removed.body.version, files: [{ fileName: "Plan _1_.png" }] });
    expect(await status(mara, docUrl)).toBe(200);
    await act(tech, id, "submit"); await act(nord, id, "publish");
    expect([await status(mara, docUrl), await status(tech, docUrl)]).toEqual([404, 404]);
    expect((await sys.owner.query("SELECT count(*)::int AS n FROM job WHERE kind = 'file.remove' AND payload->>'key' = (SELECT storage_key FROM kb_file WHERE id = $1)", [doc.body.file.id])).rows[0].n).toBe(1);
    await act(nord, id, "archive");
    expect(await status(mara, url)).toBe(404);
  });

  test("Suche findet Wortteile, auch mehrere, und beachtet Ausschlüsse", async () => {
    await publish({ title: "Etagenquittendrucker", body: "Der Netzwerkquittendrucker steht im Flur.", visibility: "customers" });
    await publish({ title: "Papierstau beheben", body: "Klappe des Netzwerkquittendruckers öffnen.", visibility: "customers" });
    expect((await titles(mara, "quittendrucker")).sort()).toEqual(["Etagenquittendrucker", "Papierstau beheben"]);
    expect(await titles(mara, "quittendruck klappe")).toEqual(["Papierstau beheben"]);
    expect(await titles(mara, '"quittendruck"')).toEqual([]);
    expect(await titles(mara, "quittendruck %_")).toContain("Papierstau beheben");
    const hit = (await mara.get(`${K}/search?q=quittendruck%20klappe`)).body.value[0];
    expect(hit.headline).toContain("Netzwerk<strong>quittendruck</strong>ers");
    expect(hit).not.toHaveProperty("plain");
  });
});
