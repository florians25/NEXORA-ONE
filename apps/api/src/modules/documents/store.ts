import type { FastifyReply } from "fastify";
import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import type { Client } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Stores } from "../communication/storage.ts";

/** Zeile der gemeinsamen Sicht, soweit zum Lesen des Inhalts nötig */
export interface FileRow { file_id: string; file_name: string; mime_type: string; size_bytes: string; sha256: string; scan_status: string; storage: string | null; storage_key: string | null; blob: string | null }
export const FILE_COLUMNS = "file_id, file_name, mime_type, size_bytes, sha256, scan_status, storage, storage_key, blob";

const BLOBS: Record<string, string> = { finance_file: "content", service_report: "file", sales_file: "file", supply_pdf: "file" };
/** Inhalt aus der Belegtabelle; Dateien im Speicher liefert `openStored`. */
export async function loadBlobRow(c: Client, f: FileRow): Promise<Buffer | null> {
  if (!f.blob) return null;
  const column = BLOBS[f.blob];
  if (!column) throw new Error(`Unbekannte Dateitabelle ${f.blob}`);
  return (await c.query(`SELECT ${column} AS content FROM ${f.blob} WHERE id = $1`, [f.file_id])).rows[0]?.content ?? null;
}
export async function openStored(stores: Stores, f: Pick<FileRow, "storage" | "storage_key">): Promise<Readable> {
  try { return await stores.at(f.storage!).get(f.storage_key!); } catch (e) { throw Object.assign(new AppError(503, "STORAGE_UNAVAILABLE"), { cause: e }); }
}
export async function toBuffer(stream: Readable, limit: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) { size += (chunk as Buffer).length; if (size > limit) { stream.destroy(); throw new AppError(413, "FILE_TOO_LARGE"); } parts.push(chunk as Buffer); }
  return Buffer.concat(parts);
}
export async function hashStream(stream: Readable): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of stream) h.update(chunk as Buffer);
  return h.digest("hex");
}

/** Nur diese Typen stellt der Browser selbst dar; alles andere wird heruntergeladen. */
const INLINE = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"]);
export function sendFile(reply: FastifyReply, f: Pick<FileRow, "file_name" | "mime_type" | "scan_status">, content: Buffer | Readable, size: number, inline: boolean) {
  if (f.scan_status === "infected") throw new AppError(403, "FILE_INFECTED");
  if (f.scan_status === "pending") throw new AppError(409, "FILE_PENDING");
  const show = inline && INLINE.has(f.mime_type);
  const ascii = f.file_name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(f.file_name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  reply.header("content-type", f.mime_type).header("content-length", size)
    .header("content-disposition", `${show ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encoded}`)
    .header("x-content-type-options", "nosniff").header("cache-control", "private, no-store")
    // Vorschau nur eingebettet in die eigene Oberfläche. "sandbox" sperrte den PDF-Betrachter des Browsers; Skripte und Nachladen bleiben verboten.
    .header("content-security-policy", show ? "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'self'" : "default-src 'none'; sandbox");
  return reply.send(content);
}

/** Schreibt ein ZIP ohne Kompression als Strom in eine temporäre Datei; der Speicherbedarf bleibt bei einer Datei. */
export class ZipFile {
  private directory: Buffer[] = [];
  private offset = 0;
  private hash = createHash("sha256");
  private stamp: [number, number];
  private names = new Set<string>();
  readonly entries: { name: string; size: number; sha256: string }[] = [];
  private folder: string;
  private path: string;
  private out: ReturnType<typeof createWriteStream>;
  private constructor(folder: string, at: Date) {
    this.folder = folder;
    this.path = join(folder, `${randomBytes(6).toString("hex")}.zip`);
    this.out = createWriteStream(this.path, { mode: 0o600 });
    this.out.on("error", () => {}); // der nächste Schreibversuch meldet den Fehler
    this.stamp = [(at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1), ((at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate()];
  }
  static async create(at = new Date()) { return new ZipFile(await mkdtemp(join(tmpdir(), "nexora-zip-")), at); }
  private write(data: Buffer): Promise<void> {
    this.hash.update(data);
    this.offset += data.length;
    // Ab hier bräuchte es ZIP64
    if (this.offset > 0xffff_0000) throw new AppError(422, "EXPORT_TOO_LARGE");
    return new Promise((ok, fail) => { this.out.write(data, (e) => (e ? fail(e) : ok())); });
  }
  /** Freier Name: gleiche Dateinamen erhalten eine Nummer. */
  unique(wanted: string): string {
    const clean = wanted.split("/").map((x) => x.replace(/[^\p{L}\p{N}. _()-]/gu, "_").replace(/^\.+/, "_").slice(0, 160) || "_").join("/");
    let name = clean;
    for (let n = 2; this.names.has(name.toLowerCase()); n++) name = clean.replace(/(\.[^./]*)?$/, (ext) => ` (${n})${ext}`);
    this.names.add(name.toLowerCase());
    return name;
  }
  async add(wanted: string, content: Buffer): Promise<{ name: string; sha256: string }> {
    if (this.entries.length >= 65_000) throw new AppError(422, "EXPORT_TOO_LARGE");
    const name = this.unique(wanted), raw = Buffer.from(name, "utf8"), common = Buffer.alloc(26), start = this.offset;
    common.writeUInt16LE(20, 0); common.writeUInt16LE(0x0800, 2); common.writeUInt16LE(0, 4); common.writeUInt16LE(this.stamp[0], 6); common.writeUInt16LE(this.stamp[1], 8);
    common.writeUInt32LE(crc32(content), 10); common.writeUInt32LE(content.length, 14); common.writeUInt32LE(content.length, 18); common.writeUInt16LE(raw.length, 22);
    await this.write(Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), common, raw]));
    await this.write(content);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(start, 10);
    this.directory.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), common, tail, raw]));
    const sha256 = createHash("sha256").update(content).digest("hex");
    this.entries.push({ name, size: content.length, sha256 });
    return { name, sha256 };
  }
  /** Schließt das Archiv ab und legt es im Dateispeicher ab. */
  async store(stores: Stores, tenantId: string): Promise<{ storage: string; key: string; size: number; sha256: string }> {
    const index = Buffer.concat(this.directory), end = Buffer.alloc(18);
    end.writeUInt16LE(this.entries.length, 4); end.writeUInt16LE(this.entries.length, 6); end.writeUInt32LE(index.length, 8); end.writeUInt32LE(this.offset, 12);
    await this.write(Buffer.concat([index, Buffer.from("PK\x05\x06", "latin1"), end]));
    this.out.end();
    await finished(this.out);
    const { size } = await stat(this.path), key = stores.newKey(tenantId), storage = stores.current;
    await stores.at(storage).put(key, createReadStream(this.path), size);
    return { storage, key, size, sha256: this.hash.digest("hex") };
  }
  async dispose() { this.out.destroy(); await rm(this.folder, { recursive: true, force: true }); }
}
