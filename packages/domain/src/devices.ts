// Geräteabgleich: Gerätelisten fremder Quellen lesen und mit dem Inventar vergleichen. Hier wird nichts geschrieben.

export const DEVICE_SOURCE_KINDS = ["json", "intune"] as const;
export type DeviceSourceKind = (typeof DEVICE_SOURCE_KINDS)[number];
export interface DeviceMapping { id: string; name: string; serial: string; manufacturer: string; model: string; seen: string }
export interface SourceDevice { id: string; name: string; serial: string; manufacturer: string; model: string; seen: string | null; type: string | null }

/** Wert unter "a.b.c"; leerer Weg liefert den Wert selbst */
export const pickPath = (value: unknown, path: string): unknown =>
  path.trim().split(".").filter(Boolean).reduce<unknown>((v, key) => (typeof v === "object" && v !== null && Object.hasOwn(v, key) ? (v as Record<string, unknown>)[key] : undefined), value);

const clean = (v: unknown, max: number) => (typeof v === "string" || typeof v === "number" ? [...String(v)].filter((ch) => ch >= " " && ch !== "\x7f").join("").trim().slice(0, max) : "");
/** Zeitpunkt aus ISO-Text (ohne Zone gilt UTC) oder Unix-Zeit; Unsinniges wird leer */
export function toInstantOrNull(value: unknown, now = Date.now()): string | null {
  let ms = NaN;
  if (typeof value === "number" || (typeof value === "string" && /^\d{9,13}$/.test(value.trim()))) { const n = Number(value); ms = n < 1e11 ? n * 1000 : n; }
  else if (typeof value === "string" && /^\d{4}-\d\d-\d\d/.test(value.trim())) { const t = value.trim(); ms = Date.parse(/[Tt ]\d/.test(t) && !/(?:[Zz]|[+-]\d\d:?\d\d)$/.test(t) ? `${t.replace(" ", "T")}Z` : t); }
  return Number.isFinite(ms) && ms > Date.UTC(2000, 0, 1) ? new Date(Math.min(ms, now)).toISOString() : null;
}

/** null: Unter dem Weg liegt keine Liste. */
export function readDevices(body: unknown, listPath: string, map: DeviceMapping): SourceDevice[] | null {
  const list = pickPath(body, listPath);
  if (!Array.isArray(list)) return null;
  const at = (row: unknown, path: string) => (path.trim() ? pickPath(row, path) : undefined);
  return list.map((row) => ({
    id: clean(at(row, map.id), 200), name: clean(at(row, map.name), 200), serial: clean(at(row, map.serial), 100), manufacturer: clean(at(row, map.manufacturer), 100), model: clean(at(row, map.model), 100), seen: toInstantOrNull(at(row, map.seen)), type: null,
  }));
}
/** Felder von managedDevice in Microsoft Graph; Quelle in docs/module/inventar.md */
export const INTUNE_MAPPING: DeviceMapping = { id: "id", name: "deviceName", serial: "serialNumber", manufacturer: "manufacturer", model: "model", seen: "lastSyncDateTime" };
export function readIntune(body: unknown): SourceDevice[] | null {
  const devices = readDevices(body, "value", INTUNE_MAPPING);
  return devices && devices.map((d, i) => ({ ...d, type: /^(ios|ipados|android)/i.test(String(pickPath((pickPath(body, "value") as unknown[])[i], "operatingSystem") ?? "")) ? "mobile" : null }));
}

export interface KnownDevice { id: string; number: string; name: string; serial: string; manufacturer: string; model: string; version: number; present: boolean }
export interface DeviceLink { externalId: string; ciId: string; name: string }
export const DEVICE_FIELDS = ["name", "serial", "manufacturer", "model"] as const;
export type DeviceField = (typeof DEVICE_FIELDS)[number];
export interface DeviceRow {
  key: string;
  status: "new" | "changed" | "unchanged" | "missing" | "unclear";
  /** Warum nicht eindeutig; bei neuen Geräten ein Hinweis */
  reason: "" | "incomplete" | "duplicate" | "ambiguous" | "gone" | "linked" | "same_name";
  device: SourceDevice | null;
  item: { id: string; number: string; name: string; version: number } | null;
  changes: { field: DeviceField; from: string; to: string }[];
  /** Wird mit der Übernahme erstmals (oder neu) verknüpft */
  link: boolean;
  /** Ohne Rückfrage unbedenklich: überschreibt keine vorhandene Angabe */
  safe: boolean;
}

/** Platzhalter, die viele Geräte gemeinsam haben */
const NO_SERIAL = new Set(["", "0", "none", "n/a", "na", "unknown", "default", "defaultstring", "systemserialnumber", "tobefilledbyo.e.m.", "notspecified", "notapplicable", "invalid"]);
const serialKey = (serial: string) => { const k = serial.toLowerCase().replace(/\s+/g, ""); return NO_SERIAL.has(k) || /^0+$/.test(k) ? "" : k; };
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const twice = (values: string[]) => { const seen = new Set<string>(), double = new Set<string>(); for (const v of values) if (v) (seen.has(v) ? double : seen).add(v); return double; };
const ORDER = ["new", "changed", "unclear", "missing", "unchanged"];

/** Zuordnung über die externe Kennung, sonst über eine eindeutige Seriennummer beim selben Kunden. */
export function compareDevices(devices: readonly SourceDevice[], links: readonly DeviceLink[], items: readonly KnownDevice[]): DeviceRow[] {
  const byId = new Map(items.map((i) => [i.id, i])), byExternal = new Map(links.map((l) => [l.externalId, l])), listed = new Set(devices.map((d) => d.id));
  // Eine Verknüpfung zählt nur, solange ihre Kennung noch in der Quelle steht: neu eingeschriebene Geräte erhalten eine neue
  const taken = new Set(links.filter((l) => listed.has(l.externalId)).map((l) => l.ciId)), matched = new Set<string>();
  const doubleIds = twice(devices.map((d) => d.id)), doubleSerials = twice(devices.map((d) => serialKey(d.serial))), names = new Set(items.filter((i) => i.present).map((i) => i.name.toLowerCase()));
  const rows = devices.map((device, index): DeviceRow => {
    const row = (status: DeviceRow["status"], reason: DeviceRow["reason"] = "", more: Partial<DeviceRow> = {}): DeviceRow => ({ key: device.id && !doubleIds.has(device.id) ? device.id : `#${index}`, status, reason, device, item: null, changes: [], link: false, safe: false, ...more });
    if (!device.id || !device.name) return row("unclear", "incomplete");
    if (doubleIds.has(device.id)) return row("unclear", "duplicate");
    const link = byExternal.get(device.id), serial = serialKey(device.serial);
    let item = link && byId.get(link.ciId);
    if (!item) {
      if (serial && doubleSerials.has(serial)) return row("unclear", "duplicate");
      const found = serial ? items.filter((i) => serialKey(i.serial) === serial) : [], present = found.filter((i) => i.present);
      if (present.length > 1) return row("unclear", "ambiguous");
      if (!found.length) { const known = names.has(device.name.toLowerCase()); return row("new", known ? "same_name" : "", { link: true, safe: !known }); }
      item = present[0] ?? found[0]!;
      if (item.present && taken.has(item.id)) return row("unclear", "linked");
    }
    const target = { id: item.id, number: item.number, name: item.name, version: item.version };
    if (!item.present) return row("unclear", "gone", { item: target });
    matched.add(item.id);
    const current = item, changes = DEVICE_FIELDS.filter((f) => (f !== "name" ? device[f] && !same(device[f], current[f]) && (f !== "serial" || !!serial) : !!link && device.name !== link.name && !same(device.name, current.name)))
      .map((field) => ({ field, from: current[field], to: device[field] }));
    return row(changes.length || !link ? "changed" : "unchanged", "", { item: target, changes, link: !link, safe: changes.every((c) => !c.from) });
  });
  const missing = links.filter((l) => !listed.has(l.externalId) && !matched.has(l.ciId)).flatMap((l): DeviceRow[] => {
    const item = byId.get(l.ciId);
    return item?.present ? [{ key: `-${l.externalId}`, status: "missing", reason: "", device: null, item: { id: item.id, number: item.number, name: item.name, version: item.version }, changes: [], link: false, safe: false }] : [];
  });
  const name = (r: DeviceRow) => r.device?.name ?? r.item?.name ?? "";
  return [...rows, ...missing].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || name(a).localeCompare(name(b), "de") || a.key.localeCompare(b.key));
}
