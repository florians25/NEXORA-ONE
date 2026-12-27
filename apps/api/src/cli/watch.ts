import { readdir, rename, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";
import { databaseProblems, describeAlert, hostProblems, readState, reconcile, sameAlert, type Channel, type Disk, type OpenAlert, type Problem, type ProblemKind, type RunState, type WatchState } from "../modules/operations/health.ts";
import { maintenanceActive } from "../modules/operations/maintenance.ts";
import { outbound } from "../outbound.ts";

// Betriebsüberwachung als eigener Prozess: meldet auch dann über den Webhook, wenn die Anwendung oder die Datenbank steht.
// Der Totmannschalter ist die Gegenrichtung: Bleibt der Ping aus, meldet sich der selbst gewählte Dienst, auch wenn der ganze Server fort ist.
const env = process.env;
const STATE = env.STATE_DIR || "/state", BACKUPS = env.BACKUP_DIR || "/backups";
const minDisk = Number(env.ALERT_DISK_MIN_MB || 2048) * 1024 * 1024;
const hosts = { outboundPrivateHosts: new Set((env.OUTBOUND_PRIVATE_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean)) };
const PING_EVERY = Number(env.ALERT_PING_MINUTES || 5) * 60_000;
/** Fehlen diese Dinge, gilt der Betrieb als ausgefallen und der Ping bleibt aus */
const VITAL = ["app", "database", "worker", "backup"];
/** Ohne Datenbank nicht zu beurteilen */
const DATABASE_KINDS: ProblemKind[] = ["app", "worker", "jobs", "mail"];
const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);

async function newestBackup(): Promise<RunState | null> {
  // Sicherungen aus der Zeit vor den Zustandsdateien
  const name = (await readdir(BACKUPS).catch(() => [] as string[])).filter((f) => /^nexora-.*\.dump\.gpg$/.test(f)).sort().at(-1);
  const info = name && await stat(join(BACKUPS, name)).catch(() => null);
  return info ? { result: "ok", at: info.mtime.toISOString(), file: name, bytes: info.size, error: "" } : null;
}
async function disk(): Promise<Disk | null> {
  const found = (await Promise.all([STATE, BACKUPS].map((path) => statfs(path).catch(() => null)))).filter((s) => s !== null).map((s) => ({ freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize, minBytes: minDisk }));
  return found.sort((a, b) => a.freeBytes - b.freeBytes)[0] ?? null;
}
async function serviceProblems(): Promise<{ problems: Problem[]; undecided: (a: OpenAlert) => boolean }> {
  const client = new pg.Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 5000, statement_timeout: 10_000 });
  client.on("error", () => {});
  let found: ReturnType<typeof databaseProblems>;
  try {
    await client.connect();
    const { at } = (await client.query("SELECT at FROM worker_pulse")).rows[0];
    found = databaseProblems(at, (await client.query("SELECT * FROM system_problems()")).rows, Date.now());
  } catch { return { problems: [{ kind: "database", subject: "", detail: {}, graceMinutes: 5 }], undecided: (a) => DATABASE_KINDS.includes(a.kind) }; } finally { await client.end().catch(() => {}); }
  const ready = await fetch(env.APP_READY_URL || "http://app:3000/readyz", { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
  // Steht die Anwendung, ist der stehende Hintergrunddienst dieselbe Störung. Die Karenz deckt Updates ab.
  const pending = (a: OpenAlert) => found.pending.some((p) => sameAlert(p, a));
  return ready ? { problems: found.problems, undecided: pending } : { problems: [{ kind: "app", subject: "", detail: {}, graceMinutes: 10 }, ...found.problems.filter((p) => p.kind !== "worker")], undecided: (a) => a.kind === "worker" || pending(a) };
}

const silent = (configured: boolean, before?: Channel): Channel => ({ configured, ok: configured ? before?.ok ?? null : null, at: configured ? before?.at ?? null : null, error: configured ? before?.error ?? "" : "" });
/** Fehlertexte nennen nie die Adresse: sie enthält bei vielen Diensten ein Geheimnis. */
async function send(url: string, body?: object): Promise<Channel> {
  const at = new Date().toISOString();
  try {
    const res = await outbound(hosts, url, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { method: "GET" });
    return res.status >= 200 && res.status < 300 ? { configured: true, ok: true, at, error: "" } : { configured: true, ok: false, at, error: `HTTP ${res.status}` };
  } catch (e) { return { configured: true, ok: false, at, error: (e as Error).message }; }
}
const message = (a: OpenAlert, resolved: boolean) => {
  const { title, text } = describeAlert(a, resolved), installation = env.PUBLIC_URL ?? "";
  // "text" verstehen Slack, Mattermost und verwandte Dienste ohne Anpassung
  return { event: resolved ? "resolved" : "problem", kind: a.kind, subject: a.subject, title, detail: text, since: a.since, at: new Date().toISOString(), installation, text: `${title} (${installation})\n${text}` };
};

let lastPing = 0;
async function cycle(): Promise<void> {
  const now = Date.now(), before = await readState<WatchState>(STATE, "watch");
  let open = before?.alerts ?? [];
  const facts = {
    backup: { automatic: env.AUTOBACKUP === "1", maxAgeHours: Number(env.BACKUP_MAX_AGE_HOURS || 26), last: await readState<RunState>(STATE, "backup"), success: await readState<RunState>(STATE, "backup-success") ?? await newestBackup() },
    offsite: { type: (env.OFFSITE_TYPE || "") as WatchState["offsite"]["type"], last: await readState<RunState>(STATE, "offsite"), success: await readState<RunState>(STATE, "offsite-success") },
    disk: await disk(),
  };
  const services = await serviceProblems();
  // Während einer Wartung stehen Anwendung und Datenbank mit Absicht
  if (await maintenanceActive(env.MAINTENANCE_DIR, now)) services.problems = services.problems.filter((p) => !["app", "worker", "database"].includes(p.kind));
  const change = reconcile(open, [...services.problems, ...hostProblems(facts, now, open)], now, services.undecided);
  let webhook = silent(Boolean(env.ALERT_WEBHOOK_URL), before?.webhook);
  open = [...change.start, ...change.update];
  for (const [list, resolved] of [[change.notify, false], [change.resolve, true]] as const) for (const a of list) {
    log(`${describeAlert(a, resolved).title}${a.subject ? ` (${a.subject})` : ""}`);
    if (webhook.configured) webhook = await send(env.ALERT_WEBHOOK_URL!, message(a, resolved));
    const delivered = !webhook.configured || webhook.ok === true;
    if (!delivered) log(`Webhook nicht zugestellt: ${webhook.error}; neuer Versuch in einer Minute`);
    // Nicht zugestellte Meldungen bleiben offen und werden wiederholt
    if (!resolved) open = open.map((x) => (sameAlert(x, a) ? { ...x, notified: delivered } : x));
    else if (!delivered) open.push(a);
  }
  let ping = silent(Boolean(env.ALERT_PING_URL), before?.ping);
  if (ping.configured && now - lastPing >= PING_EVERY && ![...open.filter((a) => a.notified), ...change.notify].some((a) => VITAL.includes(a.kind))) {
    ping = await send(env.ALERT_PING_URL!);
    if (ping.ok) lastPing = now; else log(`Totmannschalter nicht erreicht: ${ping.error}`);
  }
  const state: WatchState = { at: new Date().toISOString(), ...facts, webhook, ping, alerts: open };
  await writeFile(join(STATE, ".watch.json"), JSON.stringify(state), { mode: 0o644 });
  await rename(join(STATE, ".watch.json"), join(STATE, "watch.json"));
}

/** Klartext für ./nexora status und doctor; liefert false, wenn etwas nicht stimmt. */
async function report(): Promise<boolean> {
  let s: WatchState | null = null;
  const current = () => s && Date.now() - Date.parse(s.at) < 5 * 60_000;
  // Kurz nach dem Start liegt die erste Prüfung noch nicht vor
  for (let i = 0; i < 15 && !current(); i++) { if (i) await new Promise((done) => setTimeout(done, 2000)); s = await readState<WatchState>(STATE, "watch"); }
  const line = (ok: boolean, text: string) => console.log(`  ${ok ? "ok    " : "FEHLER"}  ${text}`);
  if (!s || !current()) { line(false, "Betriebsüberwachung hat noch keinen aktuellen Stand (./nexora logs watch)"); return false; }
  const when = (r: RunState | null) => (r ? `${new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Berlin" }).format(new Date(r.at))} (${r.file}, ${(r.bytes / 1048576).toFixed(1)} MB)` : "keine");
  const bad = (kind: string) => s.alerts.some((a) => a.kind === kind && a.notified) || s[kind as "backup" | "offsite"]?.last?.result === "failed";
  line(!bad("backup"), `Sicherung: ${when(s.backup.success)}${s.backup.automatic ? "" : ", tägliche Sicherung ist ausgeschaltet"}`);
  if (s.offsite.type) line(!bad("offsite"), `Zweiter Ort (${s.offsite.type}): ${when(s.offsite.success)}`);
  else console.log("  Hinweis Zweiter Ort für Sicherungen ist nicht eingerichtet (OFFSITE_TYPE, docs/installation.md)");
  if (s.disk) line(!bad("disk"), `Speicherplatz: ${Math.floor(s.disk.freeBytes / 1048576)} MB frei`);
  for (const [name, c] of [["Webhook für Störungen", s.webhook], ["Totmannschalter", s.ping]] as const)
    if (!c.configured) console.log(`  Hinweis ${name} ist nicht eingerichtet`); else line(c.ok !== false, `${name}: ${c.ok === null ? "noch nicht verwendet" : c.ok ? "zuletzt zugestellt" : c.error}`);
  for (const a of s.alerts) {
    const { title, text } = describeAlert(a, false);
    // Innerhalb der Karenzzeit nur ein Hinweis, z. B. während eines Neustarts
    if (a.notified) line(false, `${title}. ${text}`); else console.log(`  Hinweis Unter Beobachtung: ${title}. ${text}`);
  }
  return !s.alerts.some((a) => a.notified) && s.backup.last?.result !== "failed" && s.offsite.last?.result !== "failed" && s.webhook.ok !== false && s.ping.ok !== false;
}
async function test(): Promise<boolean> {
  let ok = true;
  const tell = (name: string, c: Channel) => { ok &&= c.ok === true; console.log(`${name}: ${c.ok ? "zugestellt" : `FEHLER ${c.error}`}`); };
  if (env.ALERT_WEBHOOK_URL) tell("Webhook", await send(env.ALERT_WEBHOOK_URL, { event: "test", title: "Test", detail: "Testmeldung", at: new Date().toISOString(), installation: env.PUBLIC_URL ?? "", text: `Testmeldung von Nexora One (${env.PUBLIC_URL ?? ""})` }));
  if (env.ALERT_PING_URL) tell("Totmannschalter", await send(env.ALERT_PING_URL));
  if (!env.ALERT_WEBHOOK_URL && !env.ALERT_PING_URL) { console.log("Weder ALERT_WEBHOOK_URL noch ALERT_PING_URL ist gesetzt."); return false; }
  return ok;
}

const { positionals: [command] } = parseArgs({ allowPositionals: true });
if (command === "report") process.exitCode = await report() ? 0 : 1;
else if (command === "test") process.exitCode = await test() ? 0 : 1;
else if (command === "once") await cycle();
else {
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(0));
  log(`Betriebsüberwachung gestartet (Webhook ${env.ALERT_WEBHOOK_URL ? "an" : "aus"}, Totmannschalter ${env.ALERT_PING_URL ? "an" : "aus"})`);
  for (;;) {
    await cycle().catch((e: Error) => log(`Prüfung gescheitert: ${e.message}`));
    await new Promise((done) => setTimeout(done, Number(env.WATCH_SECONDS || 60) * 1000));
  }
}
