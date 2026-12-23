import { createHash, createHmac, randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { dirname, join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { S3Config, StorageConfig } from "../../config.ts";

/** Ablage für Dateien. Schlüssel vergibt ausschließlich der Server. */
export interface FileStore {
  put(key: string, content: Readable, size: number): Promise<void>;
  get(key: string): Promise<Readable>;
  remove(key: string): Promise<void>;
}
export type StoreName = "local" | "s3";

export class LocalStore implements FileStore {
  root: string;
  constructor(root: string) { this.root = resolve(root); }
  private path(key: string) {
    if (!/^[\w-]+(\/[\w-]+)*$/.test(key)) throw new Error("Ungültiger Speicherschlüssel");
    return join(this.root, key);
  }
  /** Erst vollständig schreiben, dann umbenennen: halbe Dateien sind nie sichtbar. */
  async put(key: string, content: Readable) {
    const path = this.path(key), partial = `${path}.${randomBytes(4).toString("hex")}.part`;
    await mkdir(dirname(path), { recursive: true, mode: 0o750 });
    try {
      await pipeline(content, createWriteStream(partial, { mode: 0o640, flush: true }));
      await rename(partial, path);
    } catch (e) {
      await rm(partial, { force: true });
      throw e;
    }
  }
  async get(key: string) {
    // Fehlt die Datei, scheitert es hier und nicht mitten in der Antwort
    return (await open(this.path(key), "r")).createReadStream();
  }
  async remove(key: string) { await rm(this.path(key), { force: true }); }
}

/** S3-kompatibler Speicher mit Signature V4 und Pfadadressierung. */
export class S3Store implements FileStore {
  config: S3Config;
  constructor(config: S3Config) { this.config = config; }

  private request(method: string, key: string, body?: Readable, size?: number): Promise<http.IncomingMessage> {
    const { endpoint, region, bucket, accessKey, secretKey } = this.config;
    const path = `${endpoint.pathname.replace(/\/$/, "")}/${bucket}/${key}`.split("/").map(encodeURIComponent).join("/");
    const time = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
    const day = time.slice(0, 8);
    const signed: Record<string, string> = { host: endpoint.host, "x-amz-content-sha256": "UNSIGNED-PAYLOAD", "x-amz-date": time };
    const names = Object.keys(signed).sort();
    const canonical = [method, path, "", ...names.map((n) => `${n}:${signed[n]}`), "", names.join(";"), "UNSIGNED-PAYLOAD"].join("\n");
    const scope = `${day}/${region}/s3/aws4_request`;
    const hmac = (k: string | Buffer, v: string) => createHmac("sha256", k).update(v).digest();
    const signingKey = ["s3", "aws4_request"].reduce((k, v) => hmac(k, v), hmac(hmac(`AWS4${secretKey}`, day), region));
    const signature = hmac(signingKey, ["AWS4-HMAC-SHA256", time, scope, createHash("sha256").update(canonical).digest("hex")].join("\n")).toString("hex");
    return new Promise((done, fail) => {
      const req = (endpoint.protocol === "http:" ? http : https).request(endpoint, {
        method, path, timeout: 60_000,
        headers: { ...signed, ...(size === undefined ? {} : { "content-length": size }), authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` },
      }, done);
      req.on("error", fail).on("timeout", () => req.destroy(new Error("Speicher antwortet nicht")));
      if (body) pipeline(body, req).catch((e: Error) => { req.destroy(e); fail(e); });
      else req.end();
    });
  }
  private async finish(res: http.IncomingMessage, allowed: number[]) {
    res.resume(); // Antworttext nicht übernehmen: er kann Angaben zum Zugang enthalten
    if (!allowed.includes(res.statusCode!)) throw new Error(`Speicher antwortet mit ${res.statusCode}`);
  }
  async put(key: string, content: Readable, size: number) { await this.finish(await this.request("PUT", key, content, size), [200, 201]); }
  async get(key: string) {
    const res = await this.request("GET", key);
    if (res.statusCode !== 200) await this.finish(res, [200]);
    return res;
  }
  async remove(key: string) { await this.finish(await this.request("DELETE", key), [200, 204, 404]); }
}

/** Neue Dateien gehen in den eingestellten Speicher; ältere bleiben dort lesbar, wo sie liegen. */
export class Stores {
  current: StoreName;
  private stores: Partial<Record<StoreName, FileStore>>;
  constructor(config: StorageConfig) {
    this.stores = { local: new LocalStore(config.directory), ...(config.s3 ? { s3: new S3Store(config.s3) } : {}) };
    this.current = config.s3 ? "s3" : "local";
  }
  at(name: string): FileStore {
    const store = this.stores[name as StoreName];
    if (!store) throw new Error(`Speicher ${name} ist nicht eingerichtet`);
    return store;
  }
  newKey(tenantId: string) { return `${tenantId}/${randomBytes(20).toString("hex")}`; }
}

export class TooLarge extends Error {}
/** Zählt, begrenzt und bildet die Prüfsumme, während der Inhalt durchläuft. */
export function measure(limit: number) {
  const hash = createHash("sha256");
  let size = 0;
  const stream = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      if (size > limit) return done(new TooLarge());
      hash.update(chunk);
      done(null, chunk);
    },
  });
  return { stream, result: () => ({ size, sha256: hash.digest("hex") }) };
}

/** clamd INSTREAM: jeder Block mit vier Byte Länge, ein leerer Block beendet die Übertragung. */
export async function scan(clamd: { host: string; port: number }, content: Readable): Promise<{ clean: boolean; detail: string }> {
  const socket = net.connect(clamd.port, clamd.host);
  socket.setTimeout(60_000, () => socket.destroy(new Error("Virenscanner antwortet nicht")));
  const answer = (async () => {
    const parts: Buffer[] = [];
    for await (const part of socket) parts.push(part as Buffer);
    return Buffer.concat(parts).toString("utf8").replaceAll("\0", "").trim();
  })();
  answer.catch(() => {}); // wird unten abgewartet
  try {
    const framed = Readable.from((async function* () {
      yield "zINSTREAM\0";
      for await (const chunk of content as AsyncIterable<Buffer>) {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(chunk.length);
        yield Buffer.concat([length, chunk]);
      }
      yield Buffer.alloc(4);
    })());
    await Promise.race([pipeline(framed, socket, { end: false }), answer]);
    const text = await answer;
    if (/^stream: OK$/.test(text)) return { clean: true, detail: "" };
    const found = /^stream: (.+) FOUND$/.exec(text);
    if (found) return { clean: false, detail: found[1]!.slice(0, 200) };
    throw new Error(`Virenscanner: ${text.slice(0, 200) || "keine Antwort"}`);
  } finally {
    content.destroy();
    socket.destroy();
  }
}
