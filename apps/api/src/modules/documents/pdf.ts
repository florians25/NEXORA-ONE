import type { StorageConfig } from "../../config.ts";
import { Readable } from "node:stream";
import type { Client, Principal } from "../../db.ts";
import { storeFile } from "../communication/attachments.ts";
import type { Stores } from "../communication/storage.ts";
import type { PdfTools } from "../finance/documents.ts";
import { addVersion, createRecord, type NewDocument } from "./files.ts";

/** Setzt die einfache Auszeichnung der Vorlagen: Überschriften, Listen, Absätze. */
export function markdownToPdf(pdf: PdfTools, source: string) {
  const { doc } = pdf, inline = (t: string) => t.replace(/\*\*(.+?)\*\*/g, "$1").replace(/(?<!\w)[*_](.+?)[*_](?!\w)/g, "$1").replace(/`(.+?)`/g, "$1").replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)");
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { doc.moveDown(0.4); continue; }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line), item = /^([-*]|\d+\.)\s+(.+)$/.exec(line);
    if (heading) { pdf.room(60); doc.moveDown(0.3); pdf.paragraph(inline(heading[2]!), { bold: true, size: heading[1]!.length < 3 ? 12 : 10 }); }
    else pdf.paragraph(item ? `${/\d/.test(item[1]!) ? item[1] : "•"} ${inline(item[2]!)}` : inline(line), { size: 9.5 });
  }
}

/** Legt eine erzeugte Datei als neue Fassung ab; ohne Dokument entsteht eines. */
export async function fileGenerated(c: Client, p: Principal, stores: Stores, storage: StorageConfig, documentId: string | null, record: NewDocument, fileName: string, content: Buffer, note: string) {
  const known = documentId && (await c.query("SELECT 1 FROM doc_record WHERE id = $1", [documentId])).rowCount;
  const id = known ? documentId : (await createRecord(c, p, record)).id;
  const file = await storeFile(stores, storage, p.tenantId, fileName, Readable.from([content]), content.length);
  try { return { id, versionNo: await addVersion(c, p, storage, id, file, note, true) }; }
  catch (e) { await stores.at(file.storage).remove(file.key).catch(() => {}); throw e; }
}
