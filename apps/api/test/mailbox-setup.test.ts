import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { judgeDmarc, judgeSpf, providerByDomain, providerByMx } from "@nexora/domain";
import { checkTiming, mailDns, problemOf } from "../src/modules/communication/setup.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

const C = "/api/v1/communication", ADDRESS = "service@nordlicht.example";
let sys: TestSystem, nord: TestClient, sued: TestClient, tech: TestClient, mara: TestClient;

// ── Ein kleiner Anbieter: was per SMTP hineingeht, liegt danach im IMAP-Postfach ──
interface Imap { listen(port: number, host: string, done: () => void): void; close(done: () => void): void; address(): unknown; appendMessage(folder: string, flags: string[], date: undefined, raw: string): void }
const old = (n: number) => ({ raw: `Authentication-Results: mx.anbieter.example;\r\n dmarc=pass header.from=x.example\r\nSubject: Alt ${n}\r\nFrom: mara@lindental.example\r\nMessage-ID: <alt-${n}@x.example>\r\n\r\nAlt` });
const imap = (createRequire(import.meta.url)("hoodiecrow-imap") as (o: object) => Imap)({ plugins: ["ID", "UIDPLUS"], users: { [ADDRESS]: { password: "geheim" } }, storage: { INBOX: { messages: [old(1), old(2), old(3)] } } });
let plus = true, deliver = true, extra = "";
const sent: { to: string[]; raw: string }[] = [];
const smtp = new SMTPServer({
  authOptional: false, allowInsecureAuth: true, disabledCommands: ["STARTTLS"],
  onAuth: (auth, _s, done) => (auth.username === ADDRESS && auth.password === "geheim" ? done(null, { user: "x" }) : done(Object.assign(new Error("Anmeldung falsch"), { responseCode: 535 }))),
  onData(stream, session, done) {
    const parts: Buffer[] = [];
    stream.on("data", (d: Buffer) => parts.push(d)).on("end", () => {
      const raw = Buffer.concat(parts).toString("utf8"), to = session.envelope.rcptTo.map((r) => r.address);
      sent.push({ to, raw });
      if (deliver && (plus || !to[0]!.includes("+"))) imap.appendMessage("INBOX", [], undefined, extra + raw);
      done();
    });
  },
});
const port = (s: { address(): unknown }) => (s.address() as AddressInfo).port;
const servers = () => ({ smtp: { host: "127.0.0.1", port: port(smtp.server), security: "none" }, imap: { host: "127.0.0.1", port: port(imap), security: "none" } });
const load = async (who = nord) => (await who.get(`${C}/settings`)).body;
const setup = async (more: object = {}, who = nord) => who.call("POST", `${C}/setup`, { address: ADDRESS, password: "geheim", inbound: true, ...servers(), ...more }, { "if-match": `W/"${(await load()).version}"` });
const check = async () => { const { findings, recommend } = (await nord.call("POST", `${C}/check`)).body; return { recommend, map: Object.fromEntries(findings.map((f: { key: string; state: string; code: string }) => [f.key, `${f.state}:${f.code}`])) }; };
const none = () => Promise.reject(Object.assign(new Error("nichts"), { code: "ENODATA" }));
let txt: Record<string, string[]> = {}, mx: Record<string, string[]> = {}, srv: Record<string, { host: string; port: number }[]> = {};

beforeAll(async () => {
  await Promise.all([new Promise<void>((done) => { smtp.listen(0, "127.0.0.1", done); }), new Promise<void>((done) => { imap.listen(0, "127.0.0.1", done); })]);
  Object.assign(checkTiming, { every: 50, arrive: 1_000, tagged: 400 });
  mailDns.mx = (d) => (mx[d] ? Promise.resolve(mx[d]) : none()); mailDns.txt = (d) => (txt[d] ? Promise.resolve(txt[d]) : none()); mailDns.srv = (d) => (srv[d] ? Promise.resolve(srv[d]) : none());
  sys = await startTestSystem();
  [nord, sued, tech, mara] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "technik@nordlicht.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
});
beforeEach(() => { txt = {}; mx = {}; srv = {}; plus = true; deliver = true; extra = ""; });
afterAll(async () => { await sys?.stop(); await Promise.all([new Promise<void>((done) => { smtp.close(done); }), new Promise<void>((done) => { imap.close(done); })]); });

describe("Anbieter und DNS", () => {
  test("Anbieter nach Adresse und nach Posteingangsserver", () => {
    expect(providerByDomain("GMX.de")?.smtp).toEqual({ host: "mail.gmx.net", port: 465, security: "tls" });
    expect(providerByMx(["mx00.ionos.de."])?.imap?.host).toBe("imap.ionos.de");
    expect(providerByMx(["w0123456.kasserver.com"])?.smtp?.host).toBe("w0123456.kasserver.com");
    expect(providerByMx(["firma-de.mail.protection.outlook.com"])?.oauth).toBe("microsoft");
    expect([providerByMx([]), providerByMx(["mx.boese-ionos.de"]), providerByDomain("nordlicht.example")]).toEqual([null, null, null]);
  });
  test("SPF und DMARC", () => {
    expect([[], ["v=spf1 include:_spf.x.example ~all", "google-site"], ["v=spf1 -all", "v=spf1 ~all"], ["v=spf1 +all"], ["v=spf1 a all"], ["v=spf10 -all"]].map(judgeSpf)).toEqual(["missing", "ok", "several", "open", "open", "missing"]);
    expect([[], ["v=DMARC1; p=reject; rua=mailto:x@y.example"], ["v=DMARC1; p=none; sp=reject"], ["v=DMARC1;p=none", "v=DMARC1;p=none"]].map(judgeDmarc)).toEqual(["missing", "ok", "monitor", "several"]);
  });
  test("Fehler in Klartext", () => {
    expect([{ code: "EAUTH" }, { authenticationFailed: true }, { code: "ENOTFOUND" }, { code: "ERR_TLS_CERT_ALTNAME_INVALID" }, { code: "ECONNREFUSED" }, { code: "EENVELOPE", responseCode: 553 }].map(problemOf))
      .toEqual(["MAIL_LOGIN", "MAIL_LOGIN", "MAIL_HOST", "MAIL_CERTIFICATE", "MAIL_CONNECT", "MAIL_REFUSED"]);
  });
  test("Vorschlag: eigene Domain beim Hoster, Angaben der Domain selbst, sonst nichts", async () => {
    const ask = async (address: string) => (await nord.call("POST", `${C}/setup/suggest`, { address })).body;
    mx = { "nordlicht.example": ["smtpin.rzone.de"] };
    expect(await ask(ADDRESS)).toMatchObject({ found: true, name: "STRATO", oauth: null, smtp: { host: "smtp.strato.de" } });
    mx = {}; srv = { "_submissions._tcp.nordlicht.example": [{ host: "mail.nordlicht.example", port: 465 }], "_imaps._tcp.nordlicht.example": [{ host: "imap.nordlicht.example", port: 993 }] };
    expect(await ask(ADDRESS)).toMatchObject({ found: true, name: "", imap: { host: "imap.nordlicht.example", port: 993, security: "tls" } });
    srv = {};
    expect(await ask(ADDRESS)).toEqual({ found: false, name: "", oauth: null, smtp: null, imap: null });
    expect((await nord.call("POST", `${C}/setup/suggest`, { address: "keine" })).body.error.details[0]).toMatchObject({ target: "address", code: "INVALID_EMAIL" });
  });
});

describe("Einrichten und prüfen", () => {
  test("Ohne Postfach gibt es nichts zu prüfen", async () => {
    expect((await nord.call("POST", `${C}/check`)).body.error.code).toBe("MAIL_NOT_SET_UP");
  });
  test("Falsches Kennwort oder falscher Server: verständliche Meldung am Feld, nichts gesichert", async () => {
    const before = await load();
    const bad = await setup({ password: "falsch" });
    expect([bad.status, bad.body.error.details]).toEqual([422, [expect.objectContaining({ target: "password", code: "MAIL_LOGIN" })]]);
    expect((await setup({ smtp: { host: "127.0.0.1", port: 9, security: "none" } })).body.error.details).toMatchObject([{ target: "smtpHost", code: "MAIL_CONNECT" }]);
    expect((await setup({ imap: undefined })).body.error.details).toMatchObject([{ target: "imapHost", code: "REQUIRED" }]);
    expect(await load()).toEqual(before);
  });
  test("Eingerichtet läuft zuerst der Testbetrieb: nichts geht an Kunden, das Kennwort bleibt verborgen", async () => {
    const res = await setup({ fromName: "Nordlicht Service" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ mode: "redirect", redirectTo: "inhaber@nordlicht.example", fromAddress: ADDRESS, inboundEnabled: true, inboundAddress: ADDRESS, smtpUser: ADDRESS, smtpPasswordSet: true, imapPasswordSet: true });
    expect(JSON.stringify(res.body)).not.toContain("geheim");
    expect((await sys.owner.query("SELECT smtp_password FROM mail_settings WHERE smtp_password IS NOT NULL")).rows[0].smtp_password).not.toContain("geheim");
    expect((await nord.call("POST", `${C}/setup`, { address: ADDRESS, password: "geheim", inbound: true, ...servers() }, { "if-match": 'W/"0"' })).status).toBe(412);
  });
  test("Prüfung: Nachricht kommt an, Zusatz in der Adresse geht, DNS wird beurteilt; Vorschläge lassen sich übernehmen", async () => {
    extra = "DKIM-Signature: v=1; a=rsa-sha256; d=nordlicht.example;\r\n s=x; b=abc\r\n";
    txt = { "nordlicht.example": ["v=spf1 include:_spf.anbieter.example ~all"], "_dmarc.nordlicht.example": ["v=DMARC1; p=none"] };
    const { version, plusAddressing } = await load(), { map, recommend } = await check();
    expect(map).toEqual({ smtp: "ok:ok", imap: "ok:ok", arrival: "ok:ok", tagged: "ok:ok", spf: "ok:ok", dkim: "ok:ok", dmarc: "warning:monitor" });
    expect(sent.slice(-2).flatMap((m) => m.to)).toEqual([ADDRESS, expect.stringMatching(/^service\+pruefung0+@nordlicht\.example$/)]);
    expect(recommend).toEqual({ ...(plusAddressing ? {} : { plusAddressing: true }), trustedAuthserv: "mx.anbieter.example" });
    expect((await nord.call("POST", `${C}/check/apply`, recommend, { "if-match": `W/"${version}"` })).body).toMatchObject({ plusAddressing: true, trustedAuthserv: "mx.anbieter.example", mode: "redirect", smtpPasswordSet: true });
    // Die eigenen Prüfnachrichten werden nie zu Tickets
    await sys.owner.query("UPDATE job SET finished_at = now() - interval '1 hour' WHERE key = 'mail.fetch' AND finished_at IS NOT NULL");
    await sys.worker.drain();
    expect((await sys.owner.query("SELECT count(*)::int AS n FROM mail_inbound WHERE status <> 'ignored'")).rows[0].n).toBe(0);
  });
  test("Anbieter ohne Zusatz in der Adresse, verschwundene Nachricht und fehlende Einträge", async () => {
    plus = false;
    const first = await check();
    expect(first.map).toMatchObject({ arrival: "ok:ok", tagged: "warning:warning", spf: "error:missing", dkim: "warning:missing", dmarc: "error:missing" });
    expect(first.recommend).toEqual({ plusAddressing: false });
    deliver = false;
    expect((await check()).map).toMatchObject({ smtp: "ok:ok", arrival: "error:missing" });
  });
  test("Nur mit Recht, je Betrieb getrennt", async () => {
    for (const who of [tech, mara]) for (const path of ["check", "setup/suggest"]) expect((await who.call("POST", `${C}/${path}`, { address: ADDRESS })).status).toBe(403);
    expect((await sued.call("POST", `${C}/check`)).body.error.code).toBe("MAIL_NOT_SET_UP");
  });
  test("Läuft der echte Versand schon, bleibt er beim erneuten Einrichten an", async () => {
    const { version, smtpPasswordSet: _a, imapPasswordSet: _b, suspended: _c, fetch: _d, ...now } = await load();
    expect((await nord.call("PUT", `${C}/settings`, { ...now, mode: "live" }, { "if-match": `W/"${version}"` })).status).toBe(200);
    expect((await setup({ inbound: false, imap: undefined })).body).toMatchObject({ mode: "live", inboundEnabled: false, imapPasswordSet: true });
    expect((await check()).map).toMatchObject({ smtp: "ok:ok", imap: "skipped:skipped" });
  });
});
