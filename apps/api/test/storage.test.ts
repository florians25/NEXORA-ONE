import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { LocalStore, S3Store, type FileStore } from "../src/modules/communication/storage.ts";

// S3 nur gegen einen echten kompatiblen Dienst: TEST_S3_ENDPOINT, TEST_S3_ACCESS_KEY, TEST_S3_SECRET_KEY; der Bucket "nexora-test" muss bestehen
const env = process.env;
let directory: string;
beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), "nexora-store-")); });
afterAll(() => rm(directory, { recursive: true, force: true }));

const s3 = (secretKey = env.TEST_S3_SECRET_KEY!) => new S3Store({ endpoint: new URL(env.TEST_S3_ENDPOINT!), region: "us-east-1", bucket: "nexora-test", accessKey: env.TEST_S3_ACCESS_KEY!, secretKey });
const key = "0b7e/abc123";
const contract = (open: () => FileStore) => {
  test("Schreiben, lesen, löschen", async () => {
    const store = open(), content = Buffer.alloc(3 * 1024 * 1024, "Größe");
    await store.put(key, Readable.from([content.subarray(0, 5), content.subarray(5)]), content.length);
    expect((await buffer(await store.get(key))).equals(content)).toBe(true);
    await store.remove(key);
    await store.remove(key); // schon weg ist kein Fehler
    await expect(store.get(key)).rejects.toThrow();
  });
  test("Abbruch beim Schreiben hinterlässt nichts", async () => {
    const store = open();
    const broken = Readable.from((async function* () { yield Buffer.from("halb"); throw new Error("Abbruch"); })());
    await expect(store.put(key, broken, 100)).rejects.toThrow();
    await expect(store.get(key)).rejects.toThrow();
  });
};

describe("Lokales Verzeichnis", () => {
  contract(() => new LocalStore(directory));
  test("Schlüssel verlassen das Verzeichnis nicht", async () => {
    for (const bad of ["../x", "a/../../x", "/etc/passwd", "a//b", ""]) await expect(new LocalStore(directory).get(bad)).rejects.toThrow("Speicherschlüssel");
    expect((await readdir(directory, { recursive: true })).filter((f) => f.endsWith(".part"))).toEqual([]);
  });
});
describe.skipIf(!env.TEST_S3_ENDPOINT)("S3-kompatibler Dienst", () => {
  contract(() => s3());
  test("Falscher Schlüssel wird abgelehnt, die Meldung verrät nichts", async () => {
    await expect(s3("falsch").put(key, Readable.from(["x"]), 1)).rejects.toThrow("Speicher antwortet mit 403");
  });
});
