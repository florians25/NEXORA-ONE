import { crc32, inflateSync } from "node:zlib";
import { validationError } from "../errors.ts";

const MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), MAX_SIDE = 4000;
/** Farbkanäle je Farbtyp */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** Vollständiges PNG in vernünftiger Größe? Ein beschädigtes Bild bräche sonst erst beim Entpacken im PDF ab, und das außerhalb der Anfrage. */
function complete(file: Buffer): boolean {
  if (!file.subarray(0, 8).equals(MAGIC)) return false;
  const data: Buffer[] = [];
  let expected = 0;
  for (let at = 8; at + 12 <= file.length;) {
    const length = file.readUInt32BE(at), end = at + 12 + length, type = file.toString("latin1", at + 4, at + 8);
    if (end > file.length || crc32(file.subarray(at + 4, end - 4)) !== file.readUInt32BE(end - 4)) return false;
    if (at === 8) {
      if (type !== "IHDR" || length !== 13) return false;
      const width = file.readUInt32BE(16), height = file.readUInt32BE(20), depth = file[24]!, channels = CHANNELS[file[25]!];
      if (!width || !height || width > MAX_SIDE || height > MAX_SIDE || !channels || ![1, 2, 4, 8, 16].includes(depth) || file[28] !== 0) return false;
      expected = (Math.ceil((width * depth * channels) / 8) + 1) * height;
    } else if (type === "IDAT") data.push(file.subarray(at + 8, end - 4));
    else if (type === "IEND") {
      try { return inflateSync(Buffer.concat(data), { maxOutputLength: expected }).length === expected; } catch { return false; }
    }
    at = end;
  }
  return false;
}

/** Gezeichnete Unterschrift aus Base64, mit oder ohne vorangestelltes data:-Schema; null, wenn keine mitkam. */
export function signatureImage(value: string | null | undefined, max = 300_000): Buffer | null {
  if (!value) return null;
  const image = Buffer.from(value.replace(/^data:image\/png;base64,/, ""), "base64");
  if (image.length > max || !complete(image)) throw validationError([{ field: "signature", code: "INVALID_VALUE" }]);
  return image;
}
