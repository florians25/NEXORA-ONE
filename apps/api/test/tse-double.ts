import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

/* Ersatz für die TSE: dieselben Pfade und Regeln wie fiskaly SIGN DE V2, ohne echte Signatur. Nur für Tests. */
/* eslint-disable @typescript-eslint/no-explicit-any */
export async function startTseDouble() {
  const state = { environment: "TEST", down: false, tss: new Map<string, any>(), tx: new Map<string, any>(), counter: 0, log: [] as { method: string; path: string; body: any }[], failAt: "" };
  const read = async (req: IncomingMessage) => { let s = ""; for await (const c of req) s += c; return s ? JSON.parse(s) : {}; };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x"), path = url.pathname.replace("/api/v2", ""), body = await read(req), method = req.method!;
    const send = (status: number, data: object) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    state.log.push({ method, path, body });
    if (state.down || (state.failAt && `${method} ${path}`.includes(state.failAt))) return send(503, { code: "E_DOWN" });
    if (path === "/auth") return body.api_secret === "geheim-1234" ? send(200, { access_token: `t-${state.environment}`, access_token_claims: { env: state.environment }, access_token_expires_in: 3600 }) : send(401, { code: "E_UNAUTHORIZED" });
    if (!req.headers.authorization?.startsWith("Bearer t-")) return send(401, { code: "E_UNAUTHORIZED" });
    const [, , tssId, kind, id, tail] = path.split("/") as string[], tss = state.tss.get(tssId!);
    if (!kind) {
      if (method === "PUT") { state.tss.set(tssId!, { state: "CREATED", serial_number: "ab".repeat(32), signature_algorithm: "ecdsa-plain-SHA384", signature_timestamp_format: "unixTime", transaction_data_encoding: "UTF-8", public_key: "PUBLIC", certificate: `-----BEGIN CERTIFICATE-----\n${"C".repeat(1500)}\n-----END CERTIFICATE-----`, puk: "PUK-123456", pin: "", admin: false }); return send(200, { ...state.tss.get(tssId!), admin_puk: "PUK-123456" }); }
      if (!tss) return send(404, { code: "E_TSS_NOT_FOUND" });
      if (method === "PATCH") { if (body.state === "INITIALIZED" && !tss.admin) return send(401, { code: "E_ADMIN" }); tss.state = body.state; }
      return send(200, { ...tss, puk: undefined, pin: undefined });
    }
    if (!tss) return send(404, { code: "E_TSS_NOT_FOUND" });
    if (kind === "admin") {
      if (id === "auth") { if (body.admin_pin !== tss.pin) return send(401, { code: "E_PIN" }); tss.admin = true; return send(200, {}); }
      if (id === "logout") { tss.admin = false; return send(200, {}); }
      if (body.admin_puk !== tss.puk) return send(401, { code: "E_PUK" });
      tss.pin = body.new_admin_pin; return send(200, {});
    }
    if (kind === "client") return tss.admin ? send(200, { serial_number: body.serial_number }) : send(401, { code: "E_ADMIN" });
    if (kind === "export") return tail === "file" ? (res.writeHead(200, { "content-type": "application/x-tar" }), void res.end(Buffer.from([0, 1, 2, 255]))) : send(200, { state: "COMPLETED" });
    const revision = Number(url.searchParams.get("tx_revision")), known = state.tx.get(id!);
    if (known && revision <= known.revision) return JSON.stringify(known.body) === JSON.stringify(body) ? send(200, known.answer) : send(409, { code: "E_TX_REVISION" });
    if ((known?.revision ?? 0) + 1 !== revision) return send(409, { code: "E_TX_REVISION" });
    const now = Math.floor(Date.now() / 1000), number = known?.number ?? state.tx.size + 1;
    const answer = { number, time_start: known?.start ?? now, ...(body.state === "FINISHED" ? { time_end: now, qr_code_data: `V0;NX;Kassenbeleg-V1;${id}`, signature: { value: `SIGN-${number}==`, counter: String(++state.counter) } } : {}), log: { timestamp: now } };
    state.tx.set(id!, { revision, number, start: known?.start ?? now, body, answer });
    send(200, answer);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { state, host, url: `http://${host}`, stop: () => new Promise((r) => server.close(r)) };
}
