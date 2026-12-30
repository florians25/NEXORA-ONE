import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { getRawAsset, isSea } from "node:sea";

// Schriften und Farbprofil für PDF/A: im gebauten Programm liegen sie in der Datei selbst, sonst in den Paketen
const SOURCES = { "mono.ttf": "dejavu-fonts-ttf/ttf/DejaVuSansMono.ttf", "mono-bold.ttf": "dejavu-fonts-ttf/ttf/DejaVuSansMono-Bold.ttf", "srgb.icc": "pdfkit" };
export type Asset = keyof typeof SOURCES;
/** Das Farbprofil liegt im Paket neben dessen Einstieg und ist nicht eigens freigegeben */
export const assetPath = (name: Asset): string => { const path = createRequire(import.meta.url).resolve(SOURCES[name]); return name === "srgb.icc" ? join(dirname(path), "data", "sRGB_IEC61966_2_1.icc") : path; };
export const asset = (name: Asset): Buffer => (isSea() ? Buffer.from(getRawAsset(name) as ArrayBuffer) : readFileSync(assetPath(name)));
export const assetNames = Object.keys(SOURCES) as Asset[];
