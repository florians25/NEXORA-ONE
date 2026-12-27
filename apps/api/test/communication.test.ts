import { readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import type { AddressInfo, Server } from "node:net";
import net from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MAIL_TEMPLATES } from "@nexora/domain";
import { ticketToken } from "../src/modules/communication/mail.ts";
import { startTestSystem, TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, sued: TestClient, mara: TestClient, voss: TestClient, tech: TestClient, books: TestClient;
let bakery: string, office: string, tenantId: string;
const O = "/odata/v4", C = "/api/v1/communication";

// ── Lokaler SMTP-Server ──
interface Sent { from: string; to: string[]; raw: string }
const sent: Sent[] = [];
let refuse: { code: number; message: string } | null = null;
const smtp = new SMTPServer({
  authOptional: false, allowInsecureAuth: true, disabledCommands: ["STARTTLS"],
  onAuth: (auth, _s, done) => done(auth.username === "mailer" && auth.password === "smtp-geheim" ? null : new Error("535 falsch"), { user: "mailer" }),
  onData(stream, session, done) {
    const parts: Buffer[] = [];
    stream.on("data", (d: Buffer) => parts.push(d)).on("end", () => {
      if (refuse) return done(Object.assign(new Error(refuse.message), { responseCode: refuse.code }));
      const raw = Buffer.concat(parts).toString("utf8");
      sent.push({ from: (session.envelope.mailFrom as { address: string }).address, to: session.envelope.rcptTo.map((r) => r.address), raw });
      return done();
    });
  },
});
const port = (server: { address(): unknown }) => (server.address() as AddressInfo).port;
const subjectOf = (raw: string) => unfold(/^Subject: (.*(?:\r\n[ \t].*)*)/m.exec(raw)![1]!);
const unfold = (v: string) => v.replace(/\r\n[ \t]+/g, " ").replace(/\?=\s+=\?/g, "?==?").replace(/=\?UTF-8\?([QB])\?([^?]*)\?=/gi, (_m, kind: string, text: string) =>
  (kind.toUpperCase() === "B" ? Buffer.from(text, "base64") : Buffer.from(text.replaceAll("_", " ").replace(/=([\dA-F]{2})/gi, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1")).toString("utf8"));
const bodyOf = (raw: string) => Buffer.from(raw.replace(/=\r\n/g, "").replace(/=([\dA-F]{2})/g, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
const headerOf = (raw: string, name: string) => unfold(new RegExp(`^${name}:(.*(?:\\r\\n[ \\t].*)*)`, "mi").exec(raw.split("\r\n\r\n")[0]!)?.[1] ?? "").trim();

beforeAll(async () => {
  await new Promise<void>((done) => { smtp.listen(0, "127.0.0.1", done); });
  sys = await startTestSystem();
  [nord, sued, mara, voss, tech, books] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example",
    "h.voss@voss-partner.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const { value } = (await nord.get(`${O}/BusinessPartners?$select=ID,Name`)).body;
  [bakery, office] = ["Bäckerei", "Kanzlei"].map((n) => value.find((p: { Name: string }) => p.Name.startsWith(n)).ID) as [string, string];
  tenantId = (await nord.get("/api/v1/me")).body.tenant.id;
  await sys.worker.drain();
});
afterAll(async () => { await sys?.stop(); await new Promise<void>((done) => { smtp.close(done); }); });

const report = async (who: TestClient, more: object = {}) => {
  const res = await who.call("POST", `${O}/Tickets`, { Type: "incident", Title: "Drucker streikt", Description: "Papierstau", ...(who === mara || who === voss ? {} : { PartnerID: bakery }), ...more });
  expect(res.status).toBe(201);
  return res.body as { ID: string; Number: string; Title: string };
};
const say = async (who: TestClient, id: string, Body: string, Visibility = "public") => (await who.call("POST", `${O}/Tickets(${id})/Messages`, { Body, Visibility })).body as { ID: string };
const move = (who: TestClient, id: string, body: object) => who.call("POST", `/api/v1/tickets/${id}/status`, body, { "if-match": "*" });
const notes = async (who: TestClient, ticket?: string) => ((await who.get("/api/v1/notifications?limit=200")).body.value as { id: string; event: string; ticketId: string; data: Record<string, string>; readAt: string | null }[]).filter((n) => !ticket || n.ticketId === ticket);
const settings = async (change: object, who = nord) => {
  const { version, smtpPasswordSet: _a, imapPasswordSet: _b, suspended: _c, fetch: _d, ...current } = (await who.get(`${C}/settings`)).body;
  return who.call("PUT", `${C}/settings`, { ...current, ...change }, { "if-match": `W/"${version}"` });
};
const smtpOn = (more: object = {}) => settings({
  mode: "live", fromName: "Nordlicht Service", fromAddress: "service@nordlicht.example", smtpHost: "127.0.0.1", smtpPort: port(smtp.server), smtpSecurity: "none", smtpUser: "mailer", smtpPassword: "smtp-geheim", allowedDomains: [], ...more });
const outbound = async (ticket: string) => (await sys.owner.query("SELECT * FROM mail_outbound WHERE task_id = $1 ORDER BY created_at, recipient", [ticket])).rows;
const to = (address: string, since = 0) => sent.slice(since).filter((m) => m.to.includes(address));
const jobRow = async (where: string, values: unknown[] = []) => (await sys.owner.query(`SELECT * FROM job WHERE ${where}`, values)).rows[0];

describe("Hintergrundaufgaben", () => {
  test("Ereignisse entstehen in der Transaktion der Änderung und verschwinden mit ihr", async () => {
    const count = async () => (await sys.owner.query("SELECT count(*)::int AS n FROM job")).rows[0].n;
    const before = await count();
    expect((await nord.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, Title: "x", Description: "x", SiteID: office })).status).toBe(409);
    expect(await count()).toBe(before);
    const t = await report(mara);
    expect(await jobRow("key = $1", [`ticket.created:${t.ID}`])).toMatchObject({ status: "queued", kind: "ticket.created", payload: { external: true } });
  });

  test("Zwei Dienste gleichzeitig verarbeiten jede Aufgabe genau einmal", async () => {
    const t = await report(nord);
    for (let i = 0; i < 12; i++) await say(mara, t.ID, `Nachricht ${i}`);
    await Promise.all([sys.worker.drain(), sys.worker.drain(), sys.worker.drain()]);
    expect((await notes(tech, t.ID)).filter((n) => n.event === "ticket_reply")).toHaveLength(12);
    expect((await sys.owner.query("SELECT max(attempts) AS n FROM job WHERE ref_id = $1", [t.ID])).rows[0].n).toBe(1);
  });

  test("Abgebrochene Aufgabe wird nach Ablauf der Sperre wieder aufgenommen, ohne doppelte Wirkung", async () => {
    const t = await report(mara);
    // Absturz nachstellen: übernommen, aber nie abgeschlossen
    await sys.owner.query("UPDATE job SET status = 'running', attempts = 1, lock_token = gen_random_uuid(), locked_until = now() + interval '1 minute' WHERE ref_id = $1", [t.ID]);
    await sys.worker.drain();
    expect(await notes(tech, t.ID)).toHaveLength(0);
    await sys.owner.query("UPDATE job SET locked_until = now() - interval '1 second' WHERE ref_id = $1", [t.ID]);
    await sys.worker.drain();
    expect(await jobRow("ref_id = $1", [t.ID])).toMatchObject({ status: "done", attempts: 2 });
    // Selbst ein erzwungener zweiter Lauf meldet nichts doppelt
    await sys.owner.query("UPDATE job SET status = 'queued' WHERE ref_id = $1", [t.ID]);
    await sys.worker.drain();
    expect((await notes(tech, t.ID)).filter((n) => n.event === "ticket_created")).toHaveLength(1);
  });

  test("Fehler: Wiederholung mit Abstand, dann Fehlerablage; Administratoren versuchen erneut oder verwerfen", async () => {
    const insert = (key: string, attempts: number) => sys.owner.query("INSERT INTO job (tenant_id, kind, key, attempts, payload) VALUES ($1,'file.remove',$2,$3,$4)", [tenantId, key, attempts, JSON.stringify({ storage: "s3", key: "x" })]);
    await insert("test:retry", 0);
    await insert("test:last", 7);
    await sys.worker.drain();
    const retry = await jobRow("key = 'test:retry'");
    expect(retry).toMatchObject({ status: "queued", attempts: 1 });
    expect(retry.run_at.getTime() - Date.now()).toBeGreaterThan(20_000);
    expect(retry.last_error).toContain("nicht eingerichtet");
    const failed = await jobRow("key = 'test:last'");
    expect(failed.status).toBe("failed");

    const list = (await nord.get("/api/v1/jobs?status=failed")).body;
    expect(list.counts.failed).toBe(1);
    expect(list.value[0]).toMatchObject({ id: failed.id, kind: "file.remove", attempts: 8 });
    expect(list.value[0]).not.toHaveProperty("payload");
    for (const who of [tech, mara, books]) expect((await who.get("/api/v1/jobs")).status).toBe(403);
    expect((await sued.call("POST", `/api/v1/jobs/${failed.id}/retry`)).status).toBe(404);
    expect((await nord.call("POST", `/api/v1/jobs/${failed.id}/retry`)).status).toBe(204);
    expect((await nord.call("POST", `/api/v1/jobs/${failed.id}/retry`)).status).toBe(404); // steht schon wieder an
    expect(await jobRow("key = 'test:last'")).toMatchObject({ status: "queued", attempts: 0 });
    await sys.owner.query("UPDATE job SET status = 'failed' WHERE key = 'test:last'");
    expect((await nord.call("POST", `/api/v1/jobs/${failed.id}/discard`)).status).toBe(204);
    const audit = (await nord.get(`${O}/AuditEvents?$filter=Entity eq 'job'`)).body.value;
    expect(audit).toHaveLength(2);
    await sys.owner.query("DELETE FROM job WHERE key LIKE 'test:%'");
  });

  test("Dauerbetrieb: läuft selbst an und beendet sich geordnet", async () => {
    const t = await report(mara);
    sys.worker.start(20);
    await expect.poll(async () => (await notes(tech, t.ID)).length).toBeGreaterThan(0);
    await sys.worker.stop();
    const next = await report(mara);
    await new Promise((done) => { setTimeout(done, 100); });
    expect(await jobRow("ref_id = $1", [next.ID])).toMatchObject({ status: "queued" });
    await sys.worker.drain();
  });
});

describe("Benachrichtigungen", () => {
  test("Empfänger je Ereignis; Handelnde selbst werden nicht benachrichtigt", async () => {
    const t = await report(mara, { Title: "Kasse hängt" });
    await sys.worker.drain();
    expect((await notes(nord, t.ID)).map((n) => n.event)).toEqual(["ticket_created"]);
    expect((await notes(tech, t.ID))[0]!.data).toMatchObject({ number: t.Number, title: "Kasse hängt", actor: "Mara Lindental", partner: "Bäckerei Lindental GmbH" });
    for (const who of [books, mara, voss, sued]) expect(await notes(who, t.ID)).toEqual([]);

    const techId = (await tech.get("/api/v1/me")).body.id;
    await nord.call("PATCH", `${O}/Tickets(${t.ID})`, { AssigneeID: techId }, { "if-match": "*" });
    await say(mara, t.ID, "Noch da?");
    await say(nord, t.ID, "Rückruf 14 Uhr", "internal");
    await say(tech, t.ID, "Bin dran");
    await sys.worker.drain();
    expect((await notes(tech, t.ID)).map((n) => n.event).sort()).toEqual(["ticket_assigned", "ticket_created", "ticket_note", "ticket_reply"]);
    expect((await notes(nord, t.ID)).map((n) => n.event)).toEqual(["ticket_created"]); // zuständig ist jetzt die Technik
    expect((await notes(mara, t.ID)).map((n) => n.event)).toEqual(["ticket_reply"]);
    expect(JSON.stringify(await notes(mara))).not.toContain("Rückruf");
  });

  test("Zähler, gelesen, alle gelesen; fremde Benachrichtigungen sind unerreichbar", async () => {
    const { unread } = (await tech.get("/api/v1/notifications/unread")).body;
    expect(unread).toBeGreaterThan(1);
    const [first] = await notes(tech);
    expect((await nord.call("POST", "/api/v1/notifications/read", { ids: [first!.id] })).status).toBe(200);
    expect((await tech.get("/api/v1/notifications/unread")).body.unread).toBe(unread); // fremde ID bewirkt nichts
    expect((await tech.call("POST", "/api/v1/notifications/read", { ids: [first!.id] })).body.unread).toBe(unread - 1);
    expect((await tech.call("POST", "/api/v1/notifications/read", { ids: [first!.id], read: false })).body.unread).toBe(unread);
    expect((await tech.call("POST", "/api/v1/notifications/read", {})).body.unread).toBe(0);
    expect((await nord.get("/api/v1/notifications/unread")).body.unread).toBeGreaterThan(0);
  });

  test("Einstellungen je Benutzer und Ereignis; Kunden sehen nur ihre Ereignisse", async () => {
    expect((await tech.call("PUT", "/api/v1/me/notification-preferences/ticket_created", { app: false, email: false })).status).toBe(204);
    const t = await report(mara);
    await sys.worker.drain();
    expect(await notes(tech, t.ID)).toEqual([]);
    expect(await notes(nord, t.ID)).toHaveLength(1);
    await tech.call("PUT", "/api/v1/me/notification-preferences/ticket_created", { app: true, email: true });
    expect((await mara.get("/api/v1/me/notification-preferences")).body.value.map((e: { event: string }) => e.event)).toEqual(["ticket_created", "ticket_reply", "ticket_status", "ticket_file", "itsm_status", "visit", "repair_update"]);
    expect((await mara.call("PUT", "/api/v1/me/notification-preferences/sla_escalation", { app: true, email: true })).status).toBe(404);
  });

  test("Abfrage des Zählers hält eine Sitzung nicht am Leben", async () => {
    const stale = async (url: string) => {
      await sys.owner.query("UPDATE app_session SET last_seen_at = now() - interval '2 hours' WHERE user_id = (SELECT id FROM app_user WHERE email = 'buchhaltung@nordlicht.example')");
      await books.get(url);
      return (await sys.owner.query("SELECT last_seen_at < now() - interval '1 hour' AS old FROM app_session WHERE user_id = (SELECT id FROM app_user WHERE email = 'buchhaltung@nordlicht.example')")).rows[0].old;
    };
    expect(await stale("/api/v1/notifications/unread")).toBe(true);
    expect(await stale("/api/v1/notifications")).toBe(false);
  });
});

describe("E-Mail-Ausgang", () => {
  test("Standard: kein Versand, nichts wird für später aufgehoben", async () => {
    expect((await nord.get(`${C}/settings`)).body).toMatchObject({ mode: "off", smtpPasswordSet: false, inboundEnabled: false });
    expect(sent).toHaveLength(0);
    expect((await sys.owner.query("SELECT 1 FROM mail_outbound")).rowCount).toBe(0);
  });

  test("Einstellungen: Pflichtangaben, Versionsschutz, Rechte; Kennwort ist nirgends auslesbar", async () => {
    const { body } = await settings({ mode: "live" });
    expect(body.error.details.map((d: { target: string }) => d.target)).toEqual(["fromAddress", "smtpHost"]);
    expect((await settings({ allowedDomains: ["@kunde.de"] })).body.error.details[0].code).toBe("INVALID_DOMAIN");
    for (const who of [tech, mara]) expect((await who.get(`${C}/settings`)).status).toBe(403);
    const saved = await smtpOn({ mode: "record" });
    expect(saved.status).toBe(200);
    expect(saved.body.smtpPasswordSet).toBe(true);
    const row = (await sys.owner.query("SELECT * FROM mail_settings WHERE tenant_id = $1", [tenantId])).rows[0];
    expect(row.smtp_password).toMatch(/^v1\./);
    const everything = JSON.stringify([saved.body, (await nord.get(`${C}/settings`)).body, (await nord.get(`${O}/AuditEvents?$filter=Entity eq 'mail_settings'`)).body, row]);
    expect(everything).not.toContain("smtp-geheim");
    expect((await sys.owner.query("SELECT 1 FROM audit_event WHERE changes::text LIKE '%' || $1 || '%'", [row.smtp_password])).rowCount).toBe(0);
    // Ein neuer Server bekommt das gespeicherte Kennwort nicht
    expect((await settings({ smtpHost: "mail.angreifer.example" })).body.error.details).toMatchObject([{ target: "smtpPassword", code: "MAIL_PASSWORD_AGAIN" }]);
    expect((await sued.get(`${C}/settings`)).body).toMatchObject({ mode: "off", smtpHost: "", smtpPasswordSet: false });
  });

  test("Verbindung testen: Erfolg, falsches Kennwort, gesperrtes Netz", async () => {
    expect((await nord.call("POST", `${C}/test-smtp`, { send: true })).body).toEqual({ ok: true, detail: "" });
    expect(sent.at(-1)!.to).toEqual(["inhaber@nordlicht.example"]);
    await smtpOn({ mode: "record", smtpPassword: "falsch" });
    const wrong = (await nord.call("POST", `${C}/test-smtp`, {})).body;
    expect(wrong.ok).toBe(false);
    expect(wrong.detail).not.toContain("falsch\"");
    await smtpOn({ mode: "record" });
    sys.config.mailPrivateHosts = false;
    expect((await nord.call("POST", `${C}/test-smtp`, {})).body).toMatchObject({ ok: false, detail: "Unverschlüsselte Verbindungen sind gesperrt" });
    await smtpOn({ mode: "record", smtpSecurity: "tls", smtpPort: 465 });
    expect((await nord.call("POST", `${C}/test-smtp`, {})).body.detail).toContain("gesperrten Netz");
    await smtpOn({ mode: "record", smtpSecurity: "tls", smtpPort: 5432 });
    expect((await nord.call("POST", `${C}/test-smtp`, {})).body.detail).toContain("Port 5432");
    sys.config.mailPrivateHosts = true;
  });

  test("Aufzeichnen und Umleiten erreichen nie den echten Empfänger", async () => {
    const start = sent.length;
    await smtpOn({ mode: "record" });
    const a = await report(mara);
    await sys.worker.drain();
    expect(sent.length).toBe(start);
    expect((await outbound(a.ID)).map((m) => [m.recipient, m.status])).toContainEqual(["mara@lindental.example", "recorded"]);

    expect((await smtpOn({ mode: "redirect" })).body.error.details[0]).toMatchObject({ target: "redirectTo" });
    await smtpOn({ mode: "redirect", redirectTo: "test@nordlicht.example" });
    await report(mara, { Title: "Umleitung" });
    await sys.worker.drain();
    expect(sent.length).toBeGreaterThan(start);
    for (const m of sent.slice(start)) {
      expect(m.to).toEqual(["test@nordlicht.example"]);
      expect(subjectOf(m.raw)).toMatch(/^\[Test\]/);
    }
    expect(bodyOf(sent.at(-1)!.raw)).toMatch(/eigentlich an \S+@/);
  });

  test("Echter Versand: Bestätigung, Antwort, Lösung in der Sprache des Empfängers – und nie eine interne Notiz", async () => {
    await smtpOn();
    await voss.call("PATCH", "/api/v1/me", { language: "en" });
    const start = sent.length;
    const t = await report(voss, { Title: "Zugriff {{ticket.url}}\r\nBcc: x@y.example", Description: "Bitte <b>helfen</b>" });
    await tech.call("POST", `/api/v1/tickets/${t.ID}/status`, { status: "in_progress" }, { "if-match": "*" });
    await say(tech, t.ID, "GEHEIME-NOTIZ Kunde zahlt nie", "internal");
    await say(tech, t.ID, "Wir prüfen das.");
    await sys.worker.drain();
    await move(tech, t.ID, { status: "waiting", waitReason: "customer", note: "Bitte Uhrzeit nennen" });
    await sys.worker.drain();
    await move(tech, t.ID, { status: "resolved", resolution: "Rechte ergänzt", cause: "GEHEIME-URSACHE" });
    await sys.worker.drain();
    const mails = to("h.voss@voss-partner.example", start);
    expect(mails.map((m) => subjectOf(m.raw).split(":")[0])).toEqual(expect.arrayContaining([`${t.Number} received`, t.Number, `Reply to ${t.Number}`, "Resolved"]));
    expect(mails).toHaveLength(5); // eingegangen, in Bearbeitung, Antwort, Rückfrage (Status und Begründung in einer), gelöst
    expect(headerOf(mails[0]!.raw, "Bcc")).toBe("");
    const text = mails.map((m) => bodyOf(m.raw)).join("\n");
    expect(text).toContain("Bitte Uhrzeit nennen");
    expect(text).toContain("Rechte ergänzt");
    expect(text).toContain("Zugriff {{ticket.url}}"); // eingesetzte Werte werden nicht ausgewertet
    expect(text).toContain("Bitte &#60;b&#62;helfen");
    expect(JSON.stringify(sent.map((m) => bodyOf(m.raw)))).not.toMatch(/GEHEIME/); // auch nicht an die Technik
    expect(headerOf(mails[0]!.raw, "Auto-Submitted")).toBe("auto-generated");
    expect(sent.slice(start).flatMap((m) => m.to)).not.toContain("mara@lindental.example");
    expect((await outbound(t.ID)).filter((m) => m.audience === "customer").every((m) => m.status === "sent")).toBe(true);
    await voss.call("PATCH", "/api/v1/me", { language: "de" });
  });

  test("Die Datenbank verhindert, dass eine interne Notiz an Kunden geht", async () => {
    const t = await report(mara);
    const note = await say(tech, t.ID, "intern", "internal");
    const insert = (audience: string) => sys.owner.query(
      `INSERT INTO mail_outbound (tenant_id, partner_id, task_id, message_id, template, audience, event_key, recipient, subject, body, message_ref, status) VALUES ($1,$2,$3,$4,'customer_reply',$5,$6,'x@y.example','s','b','<x>','recorded')`,
      [tenantId, bakery, t.ID, note.ID, audience, `test:${audience}`]);
    await expect(insert("customer")).rejects.toThrow(/internal message/);
    await insert("staff");
    await expect(sys.owner.query("UPDATE mail_outbound SET audience = 'customer' WHERE event_key = 'test:staff'")).rejects.toThrow(/internal message/);
  });

  test("Ansprechpartner ohne Zugang erhält Nachrichten, Abbestellung wirkt nur für E-Mail", async () => {
    const contact = (await nord.call("POST", `${O}/Contacts`, { PartnerID: bakery, FirstName: "Jule", LastName: "Mehl", Email: "Jule@Lindental.example" })).body.ID;
    await mara.call("PUT", "/api/v1/me/notification-preferences/ticket_reply", { app: true, email: false });
    const t = await report(mara);
    await nord.call("PATCH", `${O}/Tickets(${t.ID})`, { ContactID: contact }, { "if-match": "*" });
    await sys.worker.drain();
    const start = sent.length;
    await say(tech, t.ID, "Hallo zusammen");
    await sys.worker.drain();
    expect(to("jule@lindental.example", start)).toHaveLength(1);
    expect(to("mara@lindental.example", start)).toHaveLength(0);
    expect((await notes(mara, t.ID)).map((n) => n.event)).toContain("ticket_reply");
    await mara.call("PUT", "/api/v1/me/notification-preferences/ticket_reply", { app: true, email: true });
  });

  test("Freigabeliste hält fremde Domains zurück", async () => {
    await smtpOn({ allowedDomains: ["Nordlicht.example "] });
    const start = sent.length;
    const t = await report(mara);
    await sys.worker.drain();
    expect(new Set(sent.slice(start).flatMap((m) => m.to).map((a) => a.split("@")[1]))).toEqual(new Set(["nordlicht.example"]));
    expect((await outbound(t.ID)).find((m) => m.recipient === "mara@lindental.example")).toMatchObject({ status: "suppressed", detail: "domain" });
    await smtpOn();
  });

  test("Kopie der Datenbank unter anderer Adresse versendet nichts", async () => {
    const original = sys.config.publicUrl;
    sys.config.publicUrl = new URL("https://test.nordlicht.example");
    const start = sent.length;
    await report(mara);
    await sys.worker.drain();
    expect(sent.length).toBe(start);
    expect((await nord.get(`${C}/settings`)).body.suspended).toBe(true);
    sys.config.publicUrl = original;
  });

  test("SMTP-Fehler: vorübergehend wird wiederholt, endgültig landet in der Ablage und lässt sich neu anstoßen", async () => {
    await smtpOn({ allowedDomains: ["lindental.example"] });
    refuse = { code: 451, message: "später" };
    const t = await report(mara);
    await sys.worker.drain();
    const [mail] = (await outbound(t.ID)).filter((m) => m.recipient === "mara@lindental.example");
    expect(await jobRow("ref_id = $1", [mail.id])).toMatchObject({ status: "queued", attempts: 1 });
    refuse = { code: 550, message: "unbekannt" };
    await sys.owner.query("UPDATE job SET run_at = now() WHERE ref_id = $1", [mail.id]);
    await sys.worker.drain();
    const job = await jobRow("ref_id = $1", [mail.id]);
    expect(job).toMatchObject({ status: "failed", attempts: 2 });
    expect((await outbound(t.ID)).find((m) => m.id === mail.id).status).toBe("failed");
    refuse = null;
    const start = sent.length;
    await nord.call("POST", `/api/v1/jobs/${job.id}/retry`);
    await sys.worker.drain();
    expect(to("mara@lindental.example", start)).toHaveLength(1);
    expect(headerOf(sent.at(-1)!.raw, "Message-ID")).toBe(mail.message_ref);
    await smtpOn();
  });

  test("Einmal-Link geht nur bei echtem Versand hinaus und wird nicht aufbewahrt", async () => {
    const roles = (await nord.get("/api/v1/roles")).body.value;
    const invite = (email: string) => nord.call("POST", "/api/v1/users", { email, displayName: "Neu Hier", roleIds: [roles.find((r: { key: string }) => r.key === "sales").id] });
    const start = sent.length;
    const res = (await invite("neu1@nordlicht.example")).body;
    expect(res.emailed).toBe(true);
    const token = res.inviteUrl.split("/").at(-1);
    expect((await sys.owner.query("SELECT 1 FROM mail_outbound WHERE body LIKE '%' || $1 || '%' OR sealed_body LIKE '%' || $1 || '%'", [token])).rowCount).toBe(0);
    await sys.worker.drain();
    expect(bodyOf(to("neu1@nordlicht.example", start)[0]!.raw)).toContain(token);
    expect((await sys.owner.query("SELECT sealed_body FROM mail_outbound WHERE recipient = 'neu1@nordlicht.example'")).rows[0].sealed_body).toBeNull();
    await smtpOn({ mode: "record" });
    expect((await invite("neu2@nordlicht.example")).body.emailed).toBe(false);
    await smtpOn();
  });

  test("Passwort vergessen: Link nur an die eigene Adresse, neutrale Antwort, einmal gültig, mit Sicherheitshinweis", async () => {
    await smtpOn();
    const anyone = () => new TestClient(sys.app, "");
    const ask = (email: string) => anyone().call("POST", "/api/v1/auth/forgot", { email });
    const tokens = async (email: string) => (await sys.owner.query("SELECT t.expires_at - t.created_at AS span FROM auth_token t JOIN app_user u ON u.id = t.user_id WHERE u.email = $1", [email])).rows;
    const email = "vertrieb@nordlicht.example", old = await sys.login(email);
    let start = sent.length;
    const [known, unknown] = await Promise.all([ask(" Vertrieb@Nordlicht.example "), ask("niemand@nordlicht.example")]);
    expect([known.status, unknown.status, known.body, unknown.body]).toEqual([202, 202, { ok: true }, { ok: true }]);
    // Sofort noch einmal: kein zweiter Link, der erste gilt weiter
    await Promise.all([ask(email), ask(email)]);
    await sys.worker.drain();
    expect(to("niemand@nordlicht.example", start)).toHaveLength(0);
    const mails = to(email, start);
    expect(mails).toHaveLength(1);
    expect((await tokens(email))[0].span).toEqual(expect.objectContaining({ hours: 1 }));
    const token = /#\/invite\/([\w-]+)/.exec(bodyOf(mails[0]!.raw))![1]!;
    expect((await sys.owner.query("SELECT 1 FROM mail_outbound WHERE body LIKE '%' || $1 || '%'", [token])).rowCount).toBe(0);
    start = sent.length;
    const set = (password: string) => anyone().call("POST", "/api/v1/auth/accept-invite", { token, password });
    expect((await set("kurz")).status).toBe(422);
    expect((await set("Neues-Kennwort-2027!")).status).toBe(200);
    expect((await set("Neues-Kennwort-2027!")).body.error.code).toBe("LINK_INVALID");
    expect((await old.get("/api/v1/me")).status).toBe(401);
    await sys.worker.drain();
    expect(bodyOf(to(email, start)[0]!.raw)).toContain("über einen Einmal-Link neu festgelegt");
    expect((await anyone().call("POST", "/api/v1/auth/login", { email, password: "Neues-Kennwort-2027!" })).status).toBe(200);

    // Portalbenutzer landen im Portal; ohne echten Versand oder bei mehreren Mandanten entsteht kein Link
    start = sent.length;
    await ask("mara@lindental.example");
    await sys.worker.drain();
    expect(bodyOf(to("mara@lindental.example", start)[0]!.raw)).toContain("/portal/#/invite/");
    await sys.owner.query("DELETE FROM auth_token");
    await smtpOn({ mode: "record" });
    await ask("mara@lindental.example");
    await smtpOn();
    const other = await sys.owner.query("INSERT INTO membership (tenant_id, user_id) SELECT t.id, u.id FROM tenant t, app_user u WHERE t.id <> $1 AND u.email = 'technik@nordlicht.example' LIMIT 1 RETURNING id", [tenantId]);
    await ask("technik@nordlicht.example");
    await sys.owner.query("DELETE FROM membership WHERE id = $1", [other.rows[0].id]);
    expect([await tokens("mara@lindental.example"), await tokens("technik@nordlicht.example")]).toEqual([[], []]);
  });

  test("Vorlagen: anpassen, Vorschau, unbekannte Platzhalter, zurücksetzen", async () => {
    const url = `${C}/templates/customer_created/de`;
    const bad = await nord.call("PUT", url, { subject: "Hallo {{constructor}}", body: "{{ticket.number}} {{internal.note}}" }, { "if-match": 'W/"0"' });
    expect(bad.body.error.details.map((d: { target: string; code: string }) => [d.target, d.code])).toEqual([["subject", "PLACEHOLDER_UNKNOWN"], ["body", "PLACEHOLDER_UNKNOWN"]]);
    const text = { subject: "Angekommen {{ ticket.number }}", body: "Moin {{recipient.name}}" };
    expect((await nord.call("POST", `${url}/preview`, text)).body).toEqual({ subject: "Angekommen INC-100001", body: "Moin Erika Beispiel" });
    expect((await nord.call("PUT", url, text)).status).toBe(428);
    expect((await nord.call("PUT", url, text, { "if-match": 'W/"0"' })).status).toBe(204);
    expect((await nord.call("PUT", url, text, { "if-match": 'W/"0"' })).status).toBe(412);
    const t = await report(mara);
    await sys.worker.drain();
    expect(subjectOf(to("mara@lindental.example").at(-1)!.raw)).toBe(`Angekommen ${t.Number}`);
    expect((await sued.get(`${C}/templates`)).body.value.some((x: { custom: boolean }) => x.custom)).toBe(false);
    expect((await nord.call("DELETE", url, undefined, { "if-match": 'W/"1"' })).status).toBe(204);
    expect((await nord.get(`${C}/templates`)).body.value).toHaveLength(MAIL_TEMPLATES.length * 2);
  });
});

describe("Eskalation", () => {
  const shift = (id: string, target: string, minutes: number) => sys.owner.query("UPDATE sla_clock SET due_at = now() + make_interval(mins => $3) WHERE task_id = $1 AND target = $2", [id, target, minutes]);
  const escalations = async (who: TestClient, id: string) => (await notes(who, id)).filter((n) => n.event === "sla_escalation").map((n) => n.data);
  test("Jede Stufe löst je Frist genau einmal aus, auch bei mehreren Diensten", async () => {
    const t = await report(mara);
    const techId = (await tech.get("/api/v1/me")).body.id;
    await nord.call("PATCH", `${O}/Tickets(${t.ID})`, { AssigneeID: techId }, { "if-match": "*" });
    await sys.worker.drain();
    expect(await escalations(tech, t.ID)).toEqual([]);
    await shift(t.ID, "resolution", 5000);
    await shift(t.ID, "response", 10);
    await Promise.all([sys.worker.drain(), sys.worker.drain()]);
    await sys.worker.drain();
    expect(await escalations(tech, t.ID)).toMatchObject([{ target: "response", overdue: false }]);
    expect(await escalations(nord, t.ID)).toEqual([]);
    await shift(t.ID, "response", -5);
    await sys.worker.drain();
    await sys.worker.drain();
    expect(await escalations(tech, t.ID)).toMatchObject([{ overdue: true }, { overdue: false }]);
    expect(await escalations(nord, t.ID)).toHaveLength(1);
    // Neue Frist, gleiche Uhr: bereits gemeldete Stufen schweigen
    await shift(t.ID, "response", 10);
    await sys.worker.drain();
    expect(await escalations(tech, t.ID)).toHaveLength(2);
    expect(await notes(mara, t.ID)).toEqual([]);
  });

  test("Nach einer Pause meldet nur die höchste Stufe; angehaltene und beendete Uhren schweigen", async () => {
    const late = await report(mara), paused = await report(mara);
    await move(tech, paused.ID, { status: "waiting", waitReason: "customer" });
    await sys.worker.drain();
    await sys.owner.query("UPDATE sla_clock SET stopped_at = now() WHERE task_id = $1 AND target = 'response'", [late.ID]);
    await shift(late.ID, "resolution", -500);
    await shift(paused.ID, "resolution", -500);
    await sys.worker.drain();
    expect(await escalations(nord, late.ID)).toHaveLength(1);
    expect(await escalations(tech, late.ID)).toEqual([]); // höchste Stufe geht an den Inhaber
    expect((await sys.owner.query("SELECT notified FROM escalation_event e JOIN sla_clock k ON k.id = e.clock_id WHERE k.task_id = $1", [late.ID])).rows.map((r) => r.notified).sort()).toEqual([false, false, true]);
    expect(await escalations(nord, paused.ID)).toEqual([]);
  });

  test("Stufen verwalten", async () => {
    const step = { target: "response", offsetMinutes: 30, recipients: ["owner"], active: false };
    const made = await nord.call("POST", `${C}/escalations`, step);
    expect(made.status).toBe(201);
    expect((await nord.call("POST", `${C}/escalations`, step)).body.error.code).toBe("DUPLICATE");
    const url = `${C}/escalations/${made.body.id}`;
    expect((await sued.call("DELETE", url, undefined, { "if-match": 'W/"1"' })).status).toBe(404);
    expect((await nord.call("PUT", url, { ...step, active: true }, { "if-match": 'W/"1"' })).body).toMatchObject({ active: true, version: 2 });
    expect((await nord.call("DELETE", url, undefined, { "if-match": 'W/"1"' })).status).toBe(412);
    expect((await nord.call("DELETE", url, undefined, { "if-match": 'W/"2"' })).status).toBe(204);
  });
});

describe("Anhänge", () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(9000, 7)]);
  const upload = async (who: TestClient, ticket: string, fileName: string, content: Buffer, query = "") => {
    const res = await who.raw("POST", `/api/v1/tickets/${ticket}/attachments?fileName=${encodeURIComponent(fileName)}${query}`, { payload: content, headers: { "content-type": "application/octet-stream" } });
    return { status: res.statusCode, body: res.json() };
  };
  const list = async (who: TestClient, ticket: string) => (await who.get(`/api/v1/tickets/${ticket}/attachments`)).body.value as { id: string; fileName: string; scanStatus: string; messageId: string | null }[];
  const stored = async () => (await readdir(sys.files, { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).length;

  test("Hochladen und herunterladen: Kenndaten vom Server, sichere Kopfzeilen, ehrlicher Prüfstatus", async () => {
    const t = await report(mara);
    const { status, body } = await upload(mara, t.ID, '..\\..\\Büro "Foto"\u202egnp.png', PNG);
    expect(status).toBe(201);
    expect(body).toMatchObject({ fileName: "Büro _Foto_gnp.png", mimeType: "image/png", size: PNG.length, scanStatus: "unscanned", fromCustomer: true, uploadedByName: "Mara Lindental" });
    const file = await nord.raw("GET", `/api/v1/attachments/${body.id}/content`);
    expect(file.rawPayload.equals(PNG)).toBe(true);
    expect(file.headers).toMatchObject({ "content-type": "image/png", "x-content-type-options": "nosniff", "content-disposition": "attachment; filename=\"Buro _Foto_gnp.png\"; filename*=UTF-8''B%C3%BCro%20_Foto_gnp.png" });
    expect(file.headers["content-security-policy"]).toContain("sandbox");
    const small = await upload(mara, t.ID, "notiz.txt", Buffer.from("hallo"));
    expect((await mara.raw("GET", `/api/v1/attachments/${small.body.id}/content`)).body).toBe("hallo");
  });

  test("Typ, Größe und Inhalt werden geprüft; Abgelehntes hinterlässt keine Datei", async () => {
    const t = await report(mara);
    const before = await stored();
    for (const [name, content, code] of [
      ["virus.exe", Buffer.from("MZ"), "FILE_TYPE"], ["bild.png", Buffer.from("<script>alert(1)</script>"), "FILE_TYPE"], ["seite.html", Buffer.from("<html>"), "FILE_TYPE"], ["bild.svg", Buffer.from("<svg/>"), "FILE_TYPE"],
      ["text.txt", Buffer.from([1, 0, 2]), "FILE_TYPE"], ["skript.txt", Buffer.from("#!/bin/sh"), "FILE_TYPE"], ["ohne", Buffer.from("x"), "FILE_TYPE"], ["leer.txt", Buffer.alloc(0), "FILE_EMPTY"], ["gross.txt", Buffer.alloc(1024 * 1024 + 1, 65), "FILE_TOO_LARGE"],
    ] as const) expect([name, (await upload(mara, t.ID, name, content)).body.error?.code]).toEqual([name, code]);
    expect(await stored()).toBe(before);
  });

  test("Rechte bei jedem Abruf: intern, andere Kunden, andere Mandanten, gelöscht", async () => {
    const t = await report(mara);
    const open = (await upload(nord, t.ID, "offen.txt", Buffer.from("offen"))).body.id;
    const secret = (await upload(nord, t.ID, "intern.txt", Buffer.from("intern"), "&visibility=internal")).body.id;
    expect((await list(mara, t.ID)).map((a) => a.fileName)).toEqual(["offen.txt"]);
    expect((await list(nord, t.ID)).map((a) => a.fileName).sort()).toEqual(["intern.txt", "offen.txt"]);
    const get = async (who: TestClient, id: string) => (await who.raw("GET", `/api/v1/attachments/${id}/content`)).statusCode;
    expect(await get(mara, open)).toBe(200);
    expect(await get(mara, secret)).toBe(404);
    for (const who of [voss, sued]) {
      expect(await get(who, open)).toBe(404);
      expect((await who.get(`/api/v1/tickets/${t.ID}/attachments`)).status).toBe(404);
      expect((await upload(who, t.ID, "x.txt", Buffer.from("x"))).status).toBe(404);
    }
    expect((await upload(mara, t.ID, "x.txt", Buffer.from("x"), "&visibility=internal")).status).toBe(403);
    expect((await sys.app.inject({ url: `/api/v1/attachments/${open}/content` })).statusCode).toBe(401);
    expect((await mara.call("DELETE", `/api/v1/attachments/${open}`)).status).toBe(403);
    const before = await stored();
    expect((await nord.call("DELETE", `/api/v1/attachments/${open}`)).status).toBe(204);
    await sys.worker.drain();
    expect(await stored()).toBe(before - 1);
    expect(await get(nord, open)).toBe(404);
    await expect(sys.db.pool.query("UPDATE attachment SET visibility = 'public'")).rejects.toThrow(/permission denied/);
  });

  test("Anhang an Nachricht folgt deren Sichtbarkeit und Verfasser; geschlossene Tickets nehmen nichts an", async () => {
    const t = await report(mara);
    const mine = await say(mara, t.ID, "siehe Bild"), note = await say(nord, t.ID, "intern", "internal");
    expect((await upload(mara, t.ID, "a.png", PNG, `&messageId=${mine.ID}`)).body.messageId).toBe(mine.ID);
    expect((await upload(nord, t.ID, "b.png", PNG, `&messageId=${mine.ID}`)).status).toBe(409);
    expect((await upload(nord, t.ID, "b.png", PNG, `&messageId=${note.ID}`)).status).toBe(409); // Notiz ist intern, Datei öffentlich
    expect((await upload(nord, t.ID, "b.png", PNG, `&messageId=${note.ID}&visibility=internal`)).status).toBe(201);
    await move(mara, t.ID, { status: "cancelled", note: "erledigt" });
    expect((await upload(mara, t.ID, "c.png", PNG)).body.error.code).toBe("TICKET_CLOSED");
    expect((await list(mara, t.ID)).map((a) => a.fileName)).toEqual(["a.png"]);
  });

  test("Datei ohne Nachricht benachrichtigt die andere Seite einmal je Schwung", async () => {
    const t = await report(mara);
    await move(tech, t.ID, { status: "in_progress" });
    for (const n of ["1.txt", "2.txt", "3.txt"]) await upload(mara, t.ID, n, Buffer.from(n));
    await upload(nord, t.ID, "geheim.txt", Buffer.from("x"), "&visibility=internal");
    await sys.worker.drain();
    expect((await notes(tech, t.ID)).filter((n) => n.event === "ticket_file").map((n) => n.data.actor).sort()).toEqual(["Kim Petersen", "Mara Lindental"]);
    expect((await notes(mara, t.ID)).filter((n) => n.event === "ticket_file")).toEqual([]);
  });
});

describe("Virenprüfung", () => {
  test("Mit Scanner: erst nach der Prüfung abrufbar, Fund bleibt gesperrt, Ausfall gibt nichts frei", async () => {
    // Spricht das INSTREAM-Protokoll und erkennt die EICAR-Testzeichenfolge
    let down = false;
    const clamd: Server = net.createServer((socket) => {
      const parts: Buffer[] = [];
      socket.on("error", () => {}).on("data", (d) => {
        if (down) return socket.destroy();
        parts.push(d);
        const all = Buffer.concat(parts);
        if (all.subarray(-4).equals(Buffer.alloc(4)) && all.length > 14) socket.end(all.includes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE") ? "stream: Eicar-Test-Signature FOUND\0" : "stream: OK\0");
        return undefined;
      });
    });
    await new Promise<void>((done) => { clamd.listen(0, "127.0.0.1", done); });
    const guarded = await startTestSystem({ clamd: { host: "127.0.0.1", port: port(clamd) } });
    try {
      const user = await guarded.login("inhaber@nordlicht.example");
      const ticket = (await user.get(`${O}/Tickets?$top=1`)).body.value[0].ID;
      const add = async (text: string) => (await user.raw("POST", `/api/v1/tickets/${ticket}/attachments?fileName=a.txt`, { payload: Buffer.from(text), headers: { "content-type": "application/octet-stream" } })).json();
      const code = async (id: string) => (await user.get(`/api/v1/attachments/${id}/content`));
      const eicar = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$" + "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
      const [good, bad] = [await add("harmlos"), await add(eicar)];
      expect(good.scanStatus).toBe("pending");
      expect((await code(good.id)).body.error.code).toBe("FILE_PENDING");
      down = true;
      await guarded.worker.drain();
      expect((await code(bad.id)).body.error.code).toBe("FILE_PENDING");
      down = false;
      await guarded.owner.query("UPDATE job SET run_at = now() WHERE kind = 'attachment.scan'");
      await guarded.worker.drain();
      expect((await code(good.id)).body).toBe("harmlos");
      expect((await code(bad.id)).body.error.code).toBe("FILE_INFECTED");
    } finally {
      await guarded.stop();
      clamd.close();
    }
  }, 60_000); // startet ein zweites Testsystem
});

describe("E-Mail zu Ticket", () => {
  // Echter IMAP-Dialog mit einem lokalen, strengen IMAP-Server
  interface Imap { listen(port: number, host: string, done: () => void): void; close(done: () => void): void; address(): unknown; appendMessage(folder: string, flags: string[], date: undefined, raw: string): void }
  const imap = (createRequire(import.meta.url)("hoodiecrow-imap") as (o: object) => Imap)({ plugins: ["ID", "IDLE", "LITERALPLUS", "UIDPLUS"], users: { support: { password: "imap-geheim" } }, storage: { INBOX: { messages: [{ raw: "Subject: Altbestand\r\nFrom: mara@lindental.example\r\nMessage-ID: <alt@x>\r\n\r\nalt" }] } } });
  let n = 0;
  const message = (h: Record<string, string>, text: string) => `${Object.entries({ From: "Mara Lindental <mara@lindental.example>", To: "support@nordlicht.example", Subject: "Hilfe", "Message-ID": `<m${++n}@lindental.example>`, Date: new Date().toUTCString(), "Content-Type": "text/plain; charset=utf-8", ...h }).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n${text.replaceAll("\n", "\r\n")}`;
  const put = (raw: string) => imap.appendMessage("INBOX", [], undefined, Buffer.from(raw, "utf8").toString("binary"));
  const poll = async () => { await sys.owner.query("UPDATE job SET finished_at = now() - interval '1 hour' WHERE key = 'mail.fetch' AND finished_at IS NOT NULL"); await sys.worker.drain(); };
  const inbound = async (where = "true", values: unknown[] = []) => (await sys.owner.query(`SELECT * FROM mail_inbound WHERE ${where} ORDER BY created_at DESC`, values)).rows;
  const only = async (subject: string) => { const rows = await inbound("subject = $1", [subject]); expect(rows).toHaveLength(1); return rows[0]; };

  beforeAll(async () => {
    await new Promise<void>((done) => { imap.listen(0, "127.0.0.1", done); });
    const res = await smtpOn({ inboundEnabled: true, inboundAddress: "support@nordlicht.example", plusAddressing: true, imapHost: "127.0.0.1", imapPort: port(imap), imapSecurity: "none", imapUser: "support", imapPassword: "imap-geheim", imapFolder: "INBOX", pollMinutes: 1 });
    expect(res.status).toBe(200);
    expect(res.body.imapPasswordSet).toBe(true);
    await poll();
  });
  afterAll(() => new Promise<void>((done) => { imap.close(done); }));

  test("Verbindung testen; Altbestand im Postfach erzeugt keine Tickets", async () => {
    expect((await nord.call("POST", `${C}/test-imap`)).body).toEqual({ ok: true, detail: "", messages: 1 });
    expect(await inbound()).toEqual([]);
    expect((await nord.get(`${C}/settings`)).body.fetch).toMatchObject({ status: "done", lastError: "" });
  });

  test("Ganzer Weg: Mail → Ticket → Antwort per SMTP → Antwort des Kunden landet am selben Ticket", async () => {
    const start = sent.length;
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]).toString("base64");
    put(message({ Subject: "=?UTF-8?Q?B=C3=BCrodrucker_defekt?=", "Content-Type": 'multipart/mixed; boundary="b"' },
      `--b\nContent-Type: text/html; charset=utf-8\n\n<p>Es <b>klemmt</b> &uuml;berall<script>alert(1)</script></p>\n--b\nContent-Type: image/png\nContent-Transfer-Encoding: base64\nContent-Disposition: attachment; filename="foto.png"\n\n${png}\n--b\nContent-Type: application/x-msdownload\nContent-Disposition: attachment; filename="setup.exe"\n\nMZxx\n--b--`));
    await poll();
    await sys.worker.drain();
    const row = await only("Bürodrucker defekt");
    expect(row).toMatchObject({ status: "accepted", partner_id: bakery, from_address: "mara@lindental.example" });
    const ticket = (await nord.get(`${O}/Tickets(${row.task_id})`)).body;
    expect(ticket).toMatchObject({ Title: "Bürodrucker defekt", Source: "email", Unanswered: true, CreatedByName: "Mara Lindental", Description: "Es klemmt überall\n\n[Nicht übernommene Anhänge: setup.exe]" });
    expect(ticket.ContactID).toBeTruthy();
    const files = (await mara.get(`/api/v1/tickets/${row.task_id}/attachments`)).body.value;
    expect(files).toMatchObject([{ fileName: "foto.png", fromCustomer: true, uploadedByName: "Mara Lindental" }]);

    await say(tech, row.task_id, "Welches Modell?");
    await sys.worker.drain();
    const mails = to("mara@lindental.example", start);
    expect(mails).toHaveLength(2);
    const reply = mails[1]!.raw, token = ticketToken(row.task_id, tenantId, sys.config);
    expect(headerOf(reply, "Reply-To")).toBe(`support+${token}@nordlicht.example`);
    expect(headerOf(reply, "In-Reply-To")).toBe(row.message_ref);
    expect((await sys.owner.query("SELECT stopped_at FROM sla_clock WHERE task_id = $1 AND target = 'response'", [row.task_id])).rows[0].stopped_at).toBeInstanceOf(Date);
    await move(tech, row.task_id, { status: "waiting", waitReason: "customer" });

    // Betreff verändert, nur der Bezug auf die Message-ID ordnet zu
    put(message({ Subject: "AW: ganz anderer Betreff", "In-Reply-To": headerOf(reply, "Message-ID") }, "Modell X200\n\nAm 23.12.2026 um 10:00 schrieb Nordlicht Service <service@nordlicht.example>:\n> Welches Modell?"));
    await poll();
    const messages = (await nord.get(`${O}/Tickets(${row.task_id})/Messages`)).body.value;
    expect(messages[0]).toMatchObject({ Body: "Modell X200", FromCustomer: true, AuthorName: "Mara Lindental", Visibility: "public" });
    expect((await nord.get(`${O}/Tickets(${row.task_id})`)).body).toMatchObject({ Status: "in_progress", Unanswered: true });
    // Derselbe Weg über die Antwortadresse
    put(message({ To: `support+${token}@nordlicht.example`, Subject: "ohne Bezug" }, "Seriennummer 7"));
    await poll();
    expect((await only("ohne Bezug")).task_id).toBe(row.task_id);
  });

  test("Dublette, Schleifen und eigene Nachrichten erzeugen nichts", async () => {
    const tickets = async () => (await sys.owner.query("SELECT count(*)::int AS n FROM task")).rows[0].n;
    const once = message({ Subject: "Nur einmal" }, "x");
    put(once);
    await poll();
    const before = await tickets(), start = sent.length;
    put(once);
    put(message({ Subject: "Abwesend", "Auto-Submitted": "auto-replied" }, "Ich bin im Urlaub"));
    put(message({ Subject: "Rundbrief", Precedence: "bulk" }, "x"));
    put(message({ Subject: "Eigene", From: "service@nordlicht.example" }, "x"));
    put(message({ Subject: "Unzustellbar", From: "MAILER-DAEMON@mx.example" }, "x"));
    await poll();
    await sys.worker.drain();
    expect(await tickets()).toBe(before);
    expect(sent.length).toBe(start);
    for (const [subject, reason] of [["Abwesend", "auto_submitted"], ["Rundbrief", "bulk"], ["Eigene", "own_address"], ["Unzustellbar", "auto_sender"]] as const)
      expect(await only(subject)).toMatchObject({ status: "ignored", reason, body: "" });
    await only("Nur einmal");
  });

  test("Zweifel gehen in die Prüfablage: unbekannt, fremder Absender mit Token, gefälschter Token, nur Betreff", async () => {
    const t = await report(mara), token = ticketToken(t.ID, tenantId, sys.config);
    const count = async () => (await nord.get(`${O}/Tickets(${t.ID})/Messages`)).body.value.length;
    const before = await count();
    const forged = token.slice(0, -1) + (token.endsWith("a") ? "b" : "a");
    put(message({ Subject: "S1", From: "fremd@unbekannt.example" }, "Gewonnen!"));
    put(message({ Subject: "S2", From: "Helena Voss <h.voss@voss-partner.example>", "In-Reply-To": `<x.${token}@nordlicht.example>` }, "Zeig mir das"));
    put(message({ Subject: "S3", "In-Reply-To": `<x.${forged}@nordlicht.example>` }, "x"));
    put(message({ Subject: `Re: ${t.Number}` }, "Nur Betreff"));
    put(message({ Subject: "S5", From: "technik@nordlicht.example", "In-Reply-To": `<x.${token}@nordlicht.example>` }, "Als Kunde?"));
    await poll();
    for (const [subject, reason] of [["S1", "unknown_sender"], ["S2", "sender_mismatch"], ["S3", "invalid_token"], [`Re: ${t.Number}`, "subject_only"], ["S5", "staff_sender"]] as const)
      expect(await only(subject)).toMatchObject({ status: "review", reason, task_id: null });
    expect((await only(`Re: ${t.Number}`)).suggested_task_id).toBe(t.ID);
    expect(await count()).toBe(before);
    expect((await notes(tech)).filter((x) => x.event === "mail_review").map((x) => x.data.title)).toContain("S1");
    for (const who of [mara, books]) expect((await who.get(`${C}/inbound`)).status).toBe(403);
    expect((await sued.get(`${C}/inbound`)).body.value).toEqual([]);
  });

  test("Prüfablage: übernehmen als Ticket oder Antwort, verwerfen; Original wird gelöscht", async () => {
    const open = (await tech.get(`${C}/inbound?status=review`)).body.value as { id: string; subject: string; version: number; suggestedTicketId: string }[];
    const get = (subject: RegExp) => open.find((m) => subject.test(m.subject))!;
    const match = { "if-match": 'W/"1"' };
    const s1 = get(/^S1$/), hint = get(/^Re: /), s2 = get(/^S2$/);
    expect((await tech.call("POST", `${C}/inbound/${s1.id}/accept`, { partnerId: office })).status).toBe(428);
    expect((await sued.call("POST", `${C}/inbound/${s1.id}/accept`, { partnerId: office }, match)).status).toBe(409);
    expect((await tech.call("POST", `${C}/inbound/${s1.id}/accept`, { partnerId: office, createContact: true }, match)).status).toBe(403);
    const made = await nord.call("POST", `${C}/inbound/${s1.id}/accept`, { partnerId: office, createContact: true }, match);
    expect(made.status).toBe(200);
    expect((await nord.get(`${O}/Tickets(${made.body.ticketId})?$expand=Contact`)).body).toMatchObject({ Title: "S1", Description: "Gewonnen!", PartnerID: office, Contact: { Email: "fremd@unbekannt.example" } });
    expect((await nord.call("POST", `${C}/inbound/${s1.id}/accept`, { partnerId: office }, match)).status).toBe(404);
    expect((await tech.call("POST", `${C}/inbound/${hint.id}/accept`, { partnerId: office, ticketId: hint.suggestedTicketId }, match)).status).toBe(409);
    expect((await tech.call("POST", `${C}/inbound/${hint.id}/accept`, { partnerId: bakery, ticketId: hint.suggestedTicketId }, match)).body.ticketId).toBe(hint.suggestedTicketId);
    expect((await nord.get(`${O}/Tickets(${hint.suggestedTicketId})/Messages`)).body.value[0].Body).toBe("Nur Betreff");
    expect((await tech.call("POST", `${C}/inbound/${s2.id}/discard`, undefined, match)).status).toBe(204);
    expect((await inbound("status <> 'review' AND raw_key IS NOT NULL"))).toEqual([]);
    expect((await inbound("id = $1", [s1.id]))[0].handled_by).toBeTruthy();
  });

  test("Geschlossenes Ticket, fehlende DMARC-Prüfung und Übergröße werden nicht automatisch übernommen", async () => {
    const t = await report(mara), token = ticketToken(t.ID, tenantId, sys.config);
    await move(mara, t.ID, { status: "cancelled", note: "erledigt" });
    put(message({ Subject: "Zu spät", References: `<x.${token}@nordlicht.example>` }, "doch nicht"));
    put(message({ Subject: "Riesig" }, "A".repeat(26 * 1024 * 1024)));
    await poll();
    expect(await only("Zu spät")).toMatchObject({ status: "review", reason: "ticket_closed" });
    expect(await only("Riesig")).toMatchObject({ status: "review", reason: "too_large", body: "" });
    expect((await settings({ trustedAuthserv: "mx.nordlicht.example" })).status).toBe(200);
    put(`Authentication-Results: mx.angreifer.example; dmarc=pass\r\n${message({ Subject: "D1", "Authentication-Results": "mx.nordlicht.example; dmarc=pass" }, "x")}`);
    put(`Authentication-Results: mx.nordlicht.example; spf=pass; dmarc=pass (p=NONE)\r\n${message({ Subject: "D2" }, "x")}`);
    await poll();
    expect(await only("D1")).toMatchObject({ status: "review", reason: "not_authenticated" });
    expect(await only("D2")).toMatchObject({ status: "accepted" });
    await settings({ trustedAuthserv: "" });
  });
});
