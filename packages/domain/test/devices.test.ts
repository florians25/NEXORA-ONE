import { describe, expect, it } from "vitest";
import { compareDevices, readDevices, readIntune, toInstantOrNull, type KnownDevice, type SourceDevice } from "../src/index.ts";

const dev = (id: string, more: Partial<SourceDevice> = {}): SourceDevice => ({ id, name: `PC-${id}`, serial: "", manufacturer: "", model: "", seen: null, type: null, ...more });
const item = (id: string, more: Partial<KnownDevice> = {}): KnownDevice => ({ id, number: `G-${id}`, name: `Gerät ${id}`, serial: "", manufacturer: "", model: "", version: 1, present: true, ...more });

describe("Gerätelisten lesen", () => {
  it("nimmt zugeordnete, auch verschachtelte Felder", () => {
    const map = { id: "agent.id", name: "hostname", serial: "system.serial", manufacturer: "", model: "system.model", seen: "last" };
    expect(readDevices({ data: { items: [{ agent: { id: 42 }, hostname: " BUERO-1\u0000 ", system: { serial: "S1", model: { no: 1 } }, last: 1_767_225_600 }] } }, "data.items", map))
      .toEqual([{ id: "42", name: "BUERO-1", serial: "S1", manufacturer: "", model: "", seen: "2026-01-01T00:00:00.000Z", type: null }]);
    expect(readDevices([], "", map)).toEqual([]);
    expect(readDevices({ data: 1 }, "data", map)).toBeNull();
    expect(readDevices({}, "constructor", map)).toBeNull();
  });
  it("liest das Beispiel aus der Dokumentation von Microsoft Graph", () => {
    const value = [{ "@odata.type": "#microsoft.graph.managedDevice", id: "705c034c-034c-705c-4c03-5c704c035c70", deviceName: "Device Name value", lastSyncDateTime: "2017-01-01T00:02:49.3205976-08:00", operatingSystem: "Operating System value", model: "Model value", manufacturer: "Manufacturer value", serialNumber: "Serial Number value" }];
    expect(readIntune({ value })).toEqual([{ id: "705c034c-034c-705c-4c03-5c704c035c70", name: "Device Name value", serial: "Serial Number value", manufacturer: "Manufacturer value", model: "Model value", seen: "2017-01-01T08:02:49.320Z", type: null }]);
    expect(readIntune({ value: [{ ...value[0], operatingSystem: "iOS" }] })![0]!.type).toBe("mobile");
  });
  it("Zeitpunkte: ohne Zone UTC, Unsinn leer, nie in der Zukunft", () => {
    const now = Date.UTC(2026, 5, 1);
    expect(["2026-01-02 03:04:05", "2026-01-02", "0001-01-01T00:00:00Z", "gestern", "", null, 1_767_225_600_000, "2099-01-01T00:00:00Z"].map((v) => toInstantOrNull(v, now)))
      .toEqual(["2026-01-02T03:04:05.000Z", "2026-01-02T00:00:00.000Z", null, null, null, null, "2026-01-01T00:00:00.000Z", "2026-06-01T00:00:00.000Z"]);
  });
});

describe("Vergleich mit dem Inventar", () => {
  const status = (...r: Parameters<typeof compareDevices>) => compareDevices(...r).map((x) => [x.key, x.status, x.reason, x.item?.id ?? null, x.safe]);
  it("Kennung vor Seriennummer, sonst neu", () => {
    const items = [item("a", { serial: "S 1" }), item("b", { serial: "S2" })];
    expect(status([dev("1", { serial: "s1" }), dev("2", { serial: "S1x" }), dev("3", { serial: "S2" })], [{ externalId: "2", ciId: "a", name: "PC-2" }], items)).toEqual([
      ["2", "changed", "", "a", false], ["3", "changed", "", "b", true], ["1", "unclear", "linked", null, false]]);
  });
  it("nicht eindeutig: doppelte Seriennummern, unvollständig, ausgemustert", () => {
    const items = [item("a", { serial: "S1" }), item("b", { serial: "S1" }), item("c", { serial: "S3", present: false })];
    expect(status([dev("1", { serial: "S1" }), dev("2", { serial: "S2" }), dev("3", { serial: "S2" }), dev("4", { serial: "S3" }), dev("5", { name: "" }), dev("6"), dev("6")], [], items).map((r) => r[2]).sort()).toEqual(["ambiguous", "duplicate", "duplicate", "duplicate", "duplicate", "gone", "incomplete"]);
  });
  it("Platzhalter gelten nicht als Seriennummer; gleicher Name ist nur ein Hinweis", () => {
    expect(status([dev("1", { serial: "Default string" }), dev("2", { serial: "0000", name: "gerät a" })], [], [item("a", { serial: "Default String" })])).toEqual([["2", "new", "same_name", null, false], ["1", "new", "", null, true]]);
  });
  it("leere Angaben überschreiben nichts, eigene Namen bleiben, bis sich der Name der Quelle ändert", () => {
    const items = [item("a", { name: "Empfang", serial: "S1", manufacturer: "Lenovo", model: "T14" })], link = [{ externalId: "1", ciId: "a", name: "PC-1" }];
    expect(status([dev("1", { manufacturer: "LENOVO" })], link, items)).toEqual([["1", "unchanged", "", "a", true]]);
    const [r] = compareDevices([dev("1", { name: "PC-NEU", model: "T16" })], link, items);
    expect(r).toMatchObject({ status: "changed", safe: false, changes: [{ field: "name", from: "Empfang", to: "PC-NEU" }, { field: "model", from: "T14", to: "T16" }] });
  });
  it("fehlt in der Quelle; neu eingeschriebene Geräte finden über die Seriennummer zurück", () => {
    const items = [item("a", { serial: "S1" }), item("b"), item("c", { present: false })], links = [{ externalId: "1", ciId: "a", name: "PC-1" }, { externalId: "2", ciId: "b", name: "" }, { externalId: "3", ciId: "c", name: "" }];
    expect(status([dev("neu", { serial: "S1" })], links, items)).toEqual([["neu", "changed", "", "a", true], ["-2", "missing", "", "b", false]]);
  });
});
