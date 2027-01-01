import { describe, expect, it } from "vitest";
import { ServerError } from "../src/api.ts";
import type { App } from "../src/app.ts";
import { articleId } from "../src/modules/lookups.ts";

const row = (ID: string, x: object) => ({ ID, Number: `41200${ID}`, Gtin: null, ManufacturerKey: "", ...x });
/** Server, der nur die Artikelliste kennt; `old` lehnt den neuen Vergleich ab wie vor Migration 0130 */
const app = (rows: object[], asked: string[] = [], old = false) => ({ api: { list: (_set: string, q: { filter: string }) => { asked.push(q.filter); return old && q.filter.includes("ManufacturerKey") ? Promise.reject(new ServerError(400, "BAD_REQUEST", "")) : Promise.resolve({ rows }); } } }) as unknown as App;

describe("Artikel zu einer getippten Nummer", () => {
  it("nimmt die eigene Nummer vor GTIN und Herstellernummer und entscheidet bei Gleichstand nicht selbst", async () => {
    const own = row("1", {}), maker = row("2", { ManufacturerKey: "412001" }), third = row("3", { ManufacturerKey: "412001" });
    expect(await articleId(app([maker, own]), "412001")).toBe("1");
    expect(await articleId(app([maker]), "412-001")).toBe("2");
    expect(await articleId(app([maker, third]), "41 2001")).toBeUndefined();
  });
  it("fragt ohne Trennzeichen und auf einem älteren Server mit der geschriebenen Nummer", async () => {
    const asked: string[] = [];
    expect(await articleId(app([row("2", {})], asked, true), "MW-24.20 X")).toBe("2");
    expect(asked[0]).toContain("ManufacturerKey eq 'mw2420x'"); expect(asked[1]).toContain("ManufacturerNumber eq 'MW-24.20 X'");
  });
});
