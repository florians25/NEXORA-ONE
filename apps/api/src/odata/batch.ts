import { randomUUID } from "node:crypto";
import type { Principal } from "../db.ts";
import { AppError, toAppError, type Lang } from "../errors.ts";
import { SERVICE_ROOT, type ODataRequest, type ODataResponse, type ODataService } from "./service.ts";

const bad = (hint: string) => new AppError(400, "BAD_REQUEST", { hint });
const MAX_REQUESTS = 100;

interface Part { headers: Record<string, string>; body: string }

function parseHeaders(block: string): Record<string, string> {
  return Object.fromEntries(block.split(/\r?\n/).filter(Boolean).map((line) => {
    const at = line.indexOf(":");
    if (at < 1) throw bad("Ungültiger Header im Batch");
    return [line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()];
  }));
}

function splitHead(text: string): [head: string, rest: string] {
  const match = /\r?\n\r?\n/.exec(text);
  return match ? [text.slice(0, match.index), text.slice(match.index + match[0].length)] : [text, ""];
}

export function boundaryOf(contentType: string | undefined): string {
  const match = /^multipart\/mixed\s*;.*?boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType ?? "");
  if (!match) throw bad("multipart/mixed mit boundary erwartet");
  return match[1] ?? match[2]!;
}

function parseMultipart(body: string, boundary: string): Part[] {
  const sections = `\r\n${body}`.split(new RegExp(`\\r?\\n--${boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  const end = sections.findIndex((s) => s.startsWith("--"));
  if (end < 1) throw bad("Batch ist unvollständig");
  return sections.slice(1, end).map((section) => {
    const [head, rest] = splitHead(section.replace(/^[ \t]*\r?\n/, ""));
    return { headers: parseHeaders(head), body: rest };
  });
}

function parseRequest(text: string): ODataRequest {
  const [head, rest] = splitHead(text);
  const [requestLine = "", ...headerLines] = head.split(/\r?\n/);
  const match = /^(GET|POST|PATCH|DELETE) (\S+) HTTP\/1\.1$/.exec(requestLine.trim());
  if (!match) throw bad("Ungültige Anfragezeile im Batch");
  let url = match[2]!;
  if (/^https?:/i.test(url)) url = url.replace(/^https?:\/\/[^/]+/i, "");
  if (url.startsWith("/")) {
    if (!url.startsWith(SERVICE_ROOT)) throw bad("Batch-Anfrage außerhalb des Dienstes");
    url = url.slice(SERVICE_ROOT.length);
  }
  let body: unknown;
  if (rest.trim()) {
    try { body = JSON.parse(rest); } catch { throw bad("Ungültiges JSON im Batch"); }
  }
  return { method: match[1]!, url, headers: parseHeaders(headerLines.join("\n")), body };
}

const REASONS: Record<number, string> = { 200: "OK", 201: "Created", 204: "No Content" };
function serialize(res: ODataResponse, contentId?: string): string {
  return ["Content-Type: application/http", "Content-Transfer-Encoding: binary", ...(contentId ? [`Content-ID: ${contentId}`] : []), "",
    `HTTP/1.1 ${res.status} ${REASONS[res.status] ?? "Error"}`,
    ...Object.entries(res.headers).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`), "", res.body ?? ""].join("\r\n");
}
function join(parts: string[], boundary: string): string {
  return parts.map((part) => `--${boundary}\r\n${part}\r\n`).join("") + `--${boundary}--\r\n`;
}

class ChangesetFailed extends Error {
  response: ODataResponse;
  constructor(response: ODataResponse) { super("changeset"); this.response = response; }
}

export async function handleBatch(service: ODataService, body: string, contentType: string | undefined, continueOnError: boolean, p: Principal, lang: Lang) {
  const out: string[] = [];
  let budget = MAX_REQUESTS;
  const spend = (n: number) => { if ((budget -= n) < 0) throw new AppError(413, "BAD_REQUEST", { hint: `höchstens ${MAX_REQUESTS} Anfragen je Batch` }); };

  for (const part of parseMultipart(body, boundaryOf(contentType))) {
    let failed = false;
    if (part.headers["content-type"]?.toLowerCase().startsWith("multipart/mixed")) {
      const changes = parseMultipart(part.body, boundaryOf(part.headers["content-type"]));
      spend(changes.length);
      // Changeset: alles oder nichts in einer Transaktion
      try {
        const responses = await service.db.asPrincipal(p, async (tx) => {
          const results: string[] = [];
          const created = new Map<string, string>();
          for (const change of changes) {
            const req = parseRequest(change.body);
            if (req.method === "GET") throw bad("GET ist im Changeset nicht erlaubt");
            const contentId = change.headers["content-id"];
            req.url = req.url.replace(/^\$([^/?]+)/, (all, id) => created.get(id) ?? all);
            const res = await service.handle(req, p, lang, tx);
            if (res.status >= 400) throw new ChangesetFailed(res);
            if (contentId && res.headers.location) created.set(contentId, res.headers.location.slice(SERVICE_ROOT.length));
            results.push(serialize(res, contentId));
          }
          return results;
        });
        const inner = `changeset_${randomUUID()}`;
        out.push(`Content-Type: multipart/mixed;boundary=${inner}\r\n\r\n${join(responses, inner)}`);
      } catch (e) {
        failed = true;
        const error = e instanceof ChangesetFailed ? null : toAppError(e);
        if (error?.status === 500) throw e;
        out.push(serialize(e instanceof ChangesetFailed ? e.response : service.errorResponse(error!, lang)));
      }
    } else {
      spend(1);
      const res = await service.handle(parseRequest(part.body), p, lang);
      failed = res.status >= 400;
      out.push(serialize(res));
    }
    if (failed && !continueOnError) break;
  }
  const boundary = `batch_${randomUUID()}`;
  return { contentType: `multipart/mixed;boundary=${boundary}`, body: join(out, boundary) };
}
