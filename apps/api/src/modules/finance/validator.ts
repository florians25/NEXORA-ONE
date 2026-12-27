import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseXml, xmlAll, xmlFind, xmlText, decodeXml, type XmlNode } from "@nexora/domain";
import type { Job, JobContext } from "../communication/jobs.ts";
import { PermanentError, systemPrincipal } from "../communication/jobs.ts";
import { extractInvoiceXml } from "./inbound.ts";
import { hash, storeBlob } from "./base.ts";

// Prüfung mit KoSIT-Validator und veraPDF als eigener Prozess. Ohne Konfiguration gibt es keinen Lauf und keinen Prüfvermerk.
// Die Werkzeuge beschafft infra/einvoice/fetch-validators.sh; nur ein protokollierter Lauf zählt als "offiziell geprüft".

export interface EInvoiceTools { directory: string; java: string }
export interface CheckResult { target: "xml" | "pdf"; tool: string; toolVersion: string; rulesVersion: string; result: "accepted" | "rejected" | "error"; messages: { code: string; level: string; text: string }[]; report: Buffer | null }

export const toolVersions = async (t: EInvoiceTools): Promise<Record<string, string>> => JSON.parse(await readFile(join(t.directory, "versions.json"), "utf8"));
/** Startet Java ohne Zugangsdaten aus der Umgebung und ohne Shell. */
const run = (t: EInvoiceTools, args: string[], cwd: string) => new Promise<{ code: number; stdout: string }>((done, fail) => {
  execFile(t.java, ["-Xmx512m", "-Djava.awt.headless=true", ...args], { cwd, timeout: 120_000, maxBuffer: 20 * 1024 * 1024, env: { PATH: process.env.PATH ?? "", HOME: cwd, LANG: "C.UTF-8" } }, (error, stdout) => {
    const code = (error as { code?: unknown } | null)?.code;
    if (error && typeof code !== "number") fail(error); else done({ code: (code as number | undefined) ?? 0, stdout });
  });
});
const deep = (n: XmlNode, name: string): XmlNode[] => [...(n.name === name ? [n] : []), ...n.children.flatMap((x) => deep(x, name))];

export async function checkXml(t: EInvoiceTools, xml: Buffer): Promise<CheckResult> {
  const versions = await toolVersions(t), dir = await mkdtemp(join(tmpdir(), "nexora-check-")), kosit = join(t.directory, "kosit");
  try {
    await writeFile(join(dir, "invoice.xml"), xml);
    await run(t, ["-jar", join(kosit, "validator.jar"), "-s", join(kosit, "scenarios.xml"), "-r", kosit, "-o", dir, join(dir, "invoice.xml")], dir);
    const report = await readFile(join(dir, "invoice-report.xml")), root = parseXml(decodeXml(report));
    const messages = deep(root, "message").map((m) => ({ code: m.attributes.code ?? "", level: m.attributes.level ?? "", text: m.text.trim().slice(0, 1000) })).filter((m) => m.text).slice(0, 100);
    const accepted = deep(root, "accept").length > 0, rejected = deep(root, "reject").length > 0;
    // Ohne passendes Szenario (z. B. eine fremde Ausprägung) wurde nichts geprüft; das ist keine Ablehnung der Rechnung
    const unmatched = deep(root, "noScenarioMatched").length > 0;
    if (unmatched) messages.unshift({ code: "NO_SCENARIO", level: "error", text: "Für dieses Format liegen keine Prüfregeln vor." });
    return { target: "xml", tool: "KoSIT-Validator", toolVersion: versions.validator ?? "", rulesVersion: `${versions.configuration ?? ""}; Regeln ${versions.xrechnungRules ?? ""}, CEN ${versions.cenRules ?? ""}`, result: unmatched || accepted === rejected ? "error" : accepted ? "accepted" : "rejected", messages, report };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
export async function checkPdf(t: EInvoiceTools, pdf: Buffer): Promise<CheckResult> {
  const versions = await toolVersions(t), dir = await mkdtemp(join(tmpdir(), "nexora-check-"));
  try {
    await writeFile(join(dir, "invoice.pdf"), pdf);
    const { stdout } = await run(t, ["-cp", join(t.directory, "verapdf", "*"), "org.verapdf.apps.GreenfieldCliWrapper", "-f", "3b", "--format", "xml", join(dir, "invoice.pdf")], dir);
    const root = parseXml(stdout), report = deep(root, "validationReport")[0], compliant = report?.attributes.isCompliant;
    const messages = report ? xmlAll(report, "details/rule").filter((r) => r.attributes.status === "failed").map((r) => ({ code: `${r.attributes.specification ?? ""} ${r.attributes.clause ?? ""}`.trim(), level: "error", text: xmlText(xmlFind(r, "description")).slice(0, 1000) })).slice(0, 100) : [];
    return { target: "pdf", tool: "veraPDF", toolVersion: versions.verapdf ?? "", rulesVersion: "PDF/A-3b", result: compliant === "true" ? "accepted" : compliant === "false" ? "rejected" : "error", messages, report: Buffer.from(stdout, "utf8") };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** Aufgabe finance.check: prüft die abgelegten Dateien eines Belegs und schreibt das Protokoll samt Kennwert der geprüften Datei. */
export async function runCheck(job: Job, { db, config }: JobContext) {
  if (!config.einvoiceTools) throw new PermanentError("Kein Prüfwerkzeug eingerichtet");
  const p = systemPrincipal(job.tenant_id), inbound = Boolean(job.payload.inbound);
  const files = await db.asPrincipal(p, async (c) => (await c.query(
    inbound ? "SELECT f.content, f.mime, f.sha256 FROM einvoice_inbound e JOIN finance_file f ON f.id = e.file_id WHERE e.id = $1"
      : "SELECT f.content, f.mime, f.sha256 FROM invoice i JOIN finance_file f ON f.id IN (i.pdf_file_id, i.xml_file_id) WHERE i.id = $1", [job.ref_id])).rows as { content: Buffer; mime: string; sha256: string }[]);
  const results: { check: CheckResult; sha256: string }[] = [];
  for (const f of files) {
    if (f.mime === "application/pdf") {
      results.push({ check: await checkPdf(config.einvoiceTools, f.content), sha256: f.sha256 });
      const xml = inbound ? extractInvoiceXml(f.content) : null;
      if (xml) results.push({ check: await checkXml(config.einvoiceTools, xml), sha256: hash(xml) });
    } else results.push({ check: await checkXml(config.einvoiceTools, f.content), sha256: f.sha256 });
  }
  await db.asPrincipal(p, async (c) => {
    for (const { check, sha256 } of results) {
      const report = check.report && await storeBlob(c, p, `Pruefbericht-${check.target}.xml`, "application/xml", check.report);
      await c.query(
        `INSERT INTO einvoice_check (tenant_id, invoice_id, inbound_id, target, tool, tool_version, rules_version, result, messages, file_sha256, report_file_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [job.tenant_id, inbound ? null : job.ref_id, inbound ? job.ref_id : null, check.target, check.tool, check.toolVersion, check.rulesVersion, check.result, JSON.stringify(check.messages), sha256, report?.id ?? null]);
    }
  });
}
