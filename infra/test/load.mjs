/* global Buffer, URL, performance, setTimeout */
// Lasttest gegen eine laufende Installation mit Demodaten: node infra/test/load.mjs [--url http://localhost:3000] [--users 20] [--seconds 60] [--warmup 10]
// Ablauf, Voraussetzungen und Grenzwerte: docs/12-betrieb.md, Abschnitt "Lasttest".
import http from "node:http";
import https from "node:https";
import { parseArgs } from "node:util";

const { values: opt } = parseArgs({ options: {
  url: { type: "string", default: "http://localhost:3000" }, users: { type: "string", default: "20" }, seconds: { type: "string", default: "60" }, warmup: { type: "string", default: "10" },
  think: { type: "string", default: "3000" }, password: { type: "string", default: "Demo-Zugang-2026!" }, remote: { type: "string" }, json: { type: "boolean", default: false },
} });
const base = new URL(opt.url), users = Number(opt.users), seconds = Number(opt.seconds), think = Number(opt.think), warmup = Number(opt.warmup);
const stop = (text) => { console.error(text); process.exit(2); };
if (![users, seconds].every((n) => Number.isInteger(n) && n > 0) || users > 500 || !(think >= 0) || !(warmup >= 0)) stop("--users (höchstens 500), --seconds, --warmup und --think müssen Zahlen sein.");
if (!["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) && opt.remote !== base.hostname)
  stop(`${base.hostname} ist nicht dieser Rechner. Der Test erzeugt Last und schreibt Notizen. Nur gegen eine eigene Testinstallation: --remote ${base.hostname}`);

/** Grenzwerte: 95 % der Schritte in höchstens so vielen Millisekunden. Ein Schritt ist fertig, wenn alle seine Anfragen beantwortet sind. */
const LIMITS = { "Ticketliste": 400, "Ticket öffnen": 800, "Notiz schreiben": 400, "Suche": 400, "Rechnungsliste": 400, "Dispositionstafel": 400, "Portal Startseite": 400, "Portal Ticket": 800, "Portal Rechnungen": 400, "Cockpit": 1500, "Cashflow": 1500, "Prognose": 1500, "Dokumente": 1500 };
const MAX_ERRORS = 0.005;

const client = base.protocol === "https:" ? https : http;
const failures = new Map(), steps = new Map(), requests = [];
let measuring = false;

/** Ein Benutzer: eigene Verbindungen wie ein Browser (höchstens 6) und eigene Absenderadresse, sonst griffe die Begrenzung je Adresse. */
class User {
  constructor(session, n) {
    this.session = session;
    this.agent = new client.Agent({ keepAlive: true, maxSockets: 6 });
    this.address = `10.200.${n >> 8}.${n & 255}`;
  }
  send(method, path, body, headers = {}) {
    const start = performance.now(), text = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
    return new Promise((done, fail) => {
      const req = client.request(new URL(path, base), { method, agent: this.agent, timeout: 30_000, headers: {
        accept: "application/json", "accept-language": "de", "x-forwarded-for": this.address, ...(this.session ? { cookie: this.session.cookie, "x-csrf-token": this.session.csrf } : {}),
        ...(text === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(text) }), ...headers,
      } }, (res) => {
        const parts = [];
        res.on("data", (d) => parts.push(d)).on("error", fail).on("end", () => done({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString("utf8"), ms: performance.now() - start }));
      });
      req.on("error", fail).on("timeout", () => req.destroy(new Error("Zeitüberschreitung")));
      req.end(text);
    });
  }
  async call(method, path, body, headers) {
    let res;
    const route = path.split("?")[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "…");
    try { res = await this.send(method, path, body, headers); } catch (e) { res = { status: e.code ?? e.message, text: "", ms: 0 }; }
    // Fehler innerhalb eines Batches stehen im Inhalt, nicht im Status
    const inner = route.endsWith("$batch") ? /HTTP\/1\.1 ([45]\d\d)/.exec(res.text)?.[1] : undefined, ok = res.status >= 200 && res.status < 300 && !inner;
    if (measuring) {
      requests.push(res.ms);
      if (!ok) { const key = `${inner ?? res.status} ${method} ${route}`; failures.set(key, (failures.get(key) ?? 0) + 1); }
    }
    return { ...res, ok };
  }
  json(path) { return this.call("GET", path).then((r) => (r.ok ? JSON.parse(r.text) : null)); }
  async batch(url) {
    const b = "batch_last";
    const r = await this.call("POST", "/odata/v4/$batch", `--${b}\r\nContent-Type:application/http\r\nContent-Transfer-Encoding:binary\r\n\r\nGET ${url} HTTP/1.1\r\nAccept:application/json\r\n\r\n\r\n--${b}--\r\n`, { "content-type": `multipart/mixed; boundary=${b}` });
    const at = r.text.indexOf('{"');
    return r.ok && at >= 0 ? JSON.parse(r.text.slice(at, r.text.lastIndexOf("}") + 1)) : null;
  }
}
async function login(email) {
  const guest = new User(null, 1), res = await guest.send("POST", "/api/v1/auth/login", { email, password: opt.password }).catch((e) => stop(`${base.origin} ist nicht erreichbar: ${e.message}`));
  if (res.status !== 200) stop(`Anmeldung ${email}: ${res.status}. Der Test braucht die Demodaten (npm run db:seed)${res.status === 429 ? " und nach vielen Anmeldungen eine Minute Pause" : ""}.`);
  const cookie = res.headers["set-cookie"].map((c) => c.split(";")[0]).join("; "), session = { cookie, csrf: "Fetch" };
  session.csrf = (await new User(session, 1).send("GET", "/api/v1/me")).headers["x-csrf-token"];
  return session;
}
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const all = (user, paths) => Promise.all(paths.map((p) => user.json(p)));
const OPEN = encodeURIComponent("Status ne 'resolved' and Status ne 'closed' and Status ne 'rejected' and Status ne 'cancelled'");
const YEAR = new Date().getFullYear();
const WORDS = ["Drucker", "VPN", "Lastkunde 17", "RE-100001", "INC-100001", "Lindental", "Postfach"];

// Die Anfragen entsprechen denen, die beide Oberflächen für diese Seiten senden (am 26.12.2026 im Browser mitgeschnitten)
const work = {
  async "Ticketliste"(u) {
    const [page] = await Promise.all([
      u.batch(`Tickets?$count=true&$orderby=CreatedAt%20desc&$filter=${OPEN}&$select=CreatedAt,CreatedByName,DueAt,ID,Number,Priority,Status,Tags,Title,Type,UpdatedAt,WaitReason&$expand=Assignee($select=DisplayName,ID),Category($select=ID,Name),Partner($select=ID,Name),Queue($select=ID,Name),Site($select=ID,Name)&$skip=0&$top=50`),
      all(u, ["/api/v1/views?list=tickets", "/api/v1/notifications/unread", "/api/v1/time/timer"])]);
    if (page?.value?.length) u.tickets = page.value.map((t) => t.ID);
  },
  async "Ticket öffnen"(u) {
    const id = u.ticket = pick(u.tickets), t = await u.json(`/odata/v4/Tickets(${id})?$expand=Partner($select=Name),Site($select=Name,Street,PostalCode,City,Country),Messages,Request,Assignee($select=DisplayName),Category($select=Name),Contact($select=FirstName,LastName,JobTitle,Phone,Mobile,Email),SlaClocks,Incident`);
    await all(u, [
      ...["transitions", "timeline", "catalog", "devices", "desk", "mail-problems", "attachments"].map((x) => `/api/v1/tickets/${id}/${x}`), `/api/v1/itsm/tickets/${id}`, `/api/v1/custom-values/ticket/${id}`, `/api/v1/workflows/for/ticket/${id}`, "/api/v1/ai/status",
      `/api/v1/contracts/coverage?ticketId=${id}`, `/api/v1/time-entries?ticketId=${id}`, `/odata/v4/Tickets(${id})/Items?$expand=Ci($select=ID,Name,Number,Type)`, `/odata/v4/Tickets(${id})/ServiceOrders?$orderby=CreatedAt%20desc`,
      "/odata/v4/Agents?$select=ID,DisplayName&$filter=Active%20eq%20true&$orderby=DisplayName", ...["TicketQueues", "TicketTags", "StepTemplates"].map((x) => `/odata/v4/${x}?$select=ID,Name,Active&$orderby=Name`),
      ...(t ? [`/odata/v4/Tickets?$select=ID,Number,Title,Status,WaitReason&$top=6&$orderby=CreatedAt%20desc&$filter=PartnerID%20eq%20${t.PartnerID}%20and%20ID%20ne%20${id}%20and%20${OPEN}`] : [])]);
  },
  // Intern: Kunden erhalten keine Nachricht
  "Notiz schreiben": (u) => u.call("POST", `/odata/v4/Tickets(${u.ticket ?? pick(u.tickets)})/Messages`, { Body: "Notiz aus dem Lasttest", Visibility: "internal" }),
  "Suche": (u) => u.json(`/api/v1/search?top=3&q=${encodeURIComponent(pick(WORDS))}`),
  "Rechnungsliste": (u) => Promise.all([u.json("/api/v1/views?list=invoices"),
    u.batch("Invoices?$count=true&$expand=OpenItem($select=DueOn,ID,OpenAmount),Partner($select=ID,Name)&$orderby=CreatedAt%20desc&$select=DueOn,GrossTotal,ID,InvoiceDate,Kind,NetTotal,Number,ReferenceLabel,Status,Title&$skip=0&$top=50")]),
  "Dispositionstafel": (u) => u.json(`/api/v1/dispatch?from=${new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format()}&days=7&q=`),
  "Portal Startseite": (u) => all(u, ["/api/v1/me", "/api/v1/portal/home", "/api/v1/auth/methods", "/api/v1/notifications/unread"]),
  async "Portal Ticket"(u) {
    const list = await u.json(`/odata/v4/Tickets?$select=ID,Number,Title,Status,WaitReason,UpdatedAt&$orderby=UpdatedAt%20desc&$top=25&$skip=0&$count=true&$filter=${OPEN}`), id = list?.value.length ? pick(list.value).ID : null;
    if (id) await all(u, [`/odata/v4/Tickets(${id})?$expand=Site($select=Name),Messages,Request`, ...["transitions", "timeline", "catalog", "attachments"].map((x) => `/api/v1/tickets/${id}/${x}`), `/odata/v4/Tickets(${id})/Items?$expand=Ci($select=ID,Name)`, `/api/v1/custom-values/ticket/${id}`]);
  },
  "Portal Rechnungen": (u) => all(u, ["/api/v1/portal/invoices", "/api/v1/portal/open-items"]),
  // Schwere Auswertungen der Leitung; sie laufen im selben Prozess wie alles andere und dürfen die übrigen Schritte nicht ausbremsen
  "Cockpit": (u) => u.json(`/api/v1/controlling/cockpit?from=${YEAR}-01-01&to=${YEAR}-12-31`),
  "Cashflow": (u) => u.json("/api/v1/controlling/cashflow"),
  "Prognose": (u) => u.json(`/api/v1/controlling/forecast?year=${YEAR}`),
  "Dokumente": (u) => all(u, ["/api/v1/documents", "/api/v1/documents/overview"]),
};
const ROUTINE = {
  office: ["Ticketliste", "Ticket öffnen", "Notiz schreiben", "Suche", "Ticket öffnen", "Rechnungsliste", "Ticketliste", "Dispositionstafel", "Ticket öffnen", "Suche"],
  portal: ["Portal Startseite", "Portal Ticket"], accounting: ["Portal Startseite", "Portal Rechnungen"],
  lead: ["Cockpit", "Ticketliste", "Cashflow", "Suche", "Prognose", "Rechnungsliste", "Dokumente", "Ticket öffnen"],
};

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const staff = await login("inhaber@nordlicht.example"), customers = [await login("jonas@lindental.example"), await login("rechnung@lindental.example")];
// Jeder zwanzigste Benutzer wertet aus, jeder fünfte ist im Kundenportal, abwechselnd mit Zugang zu Anliegen und zu Rechnungen
const people = Array.from({ length: users }, (_, i) => i % 5 === 4 ? Object.assign(new User(customers[(i - 4) / 5 % 2], i + 2), { routine: (i - 4) / 5 % 2 ? "accounting" : "portal" }) : Object.assign(new User(staff, i + 2), { routine: i % 20 === 0 ? "lead" : "office" }));
await work.Ticketliste(people[0]);
if (!people[0].tickets) stop("Keine offenen Tickets gefunden. Der Test braucht die Demodaten.");
for (const p of people) p.tickets = people[0].tickets;

let end;
async function live(user, i) {
  const list = ROUTINE[user.routine];
  await sleep(Math.random() * Math.max(think, 500));
  for (let n = i; performance.now() < end; n++) {
    const name = list[n % list.length], start = performance.now();
    await work[name](user);
    if (measuring && start >= started) (steps.get(name) ?? steps.set(name, []).get(name)).push(performance.now() - start);
    await sleep((user.routine === "lead" ? 4 : 1) * think * (0.5 + Math.random())); // Lesezeit, im Mittel "think"; Auswertungen liest man länger
  }
  user.agent.destroy();
}
// Anlauf ohne Messung: Alle kommen auf einmal, und ein frisch gestarteter Dienst übersetzt Abfragen und Prüfregeln erst beim ersten Aufruf
const started = performance.now() + warmup * 1000;
end = started + seconds * 1000;
setTimeout(() => { measuring = true; }, warmup * 1000);
await Promise.all(people.map(live));
const duration = (performance.now() - started) / 1000;

const quantile = (list, q) => Math.round([...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.ceil(q * list.length) - 1)] ?? 0);
const failed = [...failures.values()].reduce((a, b) => a + b, 0), rate = failed / requests.length;
const table = Object.keys(LIMITS).filter((n) => steps.has(n)).map((name) => { const l = steps.get(name); return { schritt: name, anzahl: l.length, p50: quantile(l, 0.5), p95: quantile(l, 0.95), p99: quantile(l, 0.99), grenze: LIMITS[name] }; });
const missed = [...table.filter((r) => r.p95 > r.grenze).map((r) => `${r.schritt}: p95 ${r.p95} ms über ${r.grenze} ms`), ...(rate > MAX_ERRORS ? [`Fehlerquote ${(rate * 100).toFixed(2)} % über ${MAX_ERRORS * 100} %`] : [])];
if (opt.json) console.log(JSON.stringify({ users, seconds, think, requests: requests.length, perSecond: requests.length / duration, errorRate: rate, steps: table, failures: Object.fromEntries(failures), missed }, null, 2));
else {
  console.log(`${users} Benutzer, ${Math.round(duration)} s, Lesezeit ${think} ms: ${requests.length} Anfragen (${(requests.length / duration).toFixed(1)} je Sekunde), einzelne Anfrage p50 ${quantile(requests, 0.5)} / p95 ${quantile(requests, 0.95)} / p99 ${quantile(requests, 0.99)} ms`);
  console.table(Object.fromEntries(table.map(({ schritt, ...r }) => [schritt, r])));
  console.log(`Fehler: ${failed} (${(rate * 100).toFixed(2)} %)`);
  for (const [k, n] of failures) console.log(`  ${n} × ${k}`);
  if ([...failures.keys()].some((k) => k.startsWith("429"))) console.log("429: Die Anwendung begrenzt je Absenderadresse. Für den Test muss sie dem X-Forwarded-For dieses Rechners vertrauen (TRUST_PROXY=loopback bzw. uniquelocal).");
}
console.log(missed.length ? `NICHT BESTANDEN\n  ${missed.join("\n  ")}` : "Grenzwerte eingehalten");
process.exitCode = missed.length ? 1 : 0;
