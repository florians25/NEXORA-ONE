import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest();

/** Kleiner Software-Authenticator nur für Tests (ES256, Attestation "none"). Chromium prüft den echten Ablauf in tests/e2e/security.spec.ts. */
export class Authenticator {
  id = randomBytes(32);
  counter = 0;
  origin: string;
  verified = true;
  private key: KeyObject;
  private cose: Uint8Array;
  constructor(origin = "http://localhost:3000") {
    this.origin = origin;
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.key = pair.privateKey;
    const { x, y } = pair.publicKey.export({ format: "jwk" });
    this.cose = isoCBOR.encode(new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(x!, "base64url"))], [-3, new Uint8Array(Buffer.from(y!, "base64url"))]]));
  }
  private client(type: string, challenge: string) { return Buffer.from(JSON.stringify({ type, challenge, origin: this.origin, crossOrigin: false })); }
  private data(rpId: string, extra?: Buffer) {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    return Buffer.concat([sha(rpId), Buffer.from([0x01 | (this.verified ? 0x04 : 0) | (extra ? 0x40 : 0)]), counter, extra ?? Buffer.alloc(0)]);
  }
  private wrap(response: object) { const id = this.id.toString("base64url"); return { id, rawId: id, type: "public-key", clientExtensionResults: {}, response }; }

  register(request: { challengeId: string; options: { challenge: string; rp: { id?: string } } }) {
    const length = Buffer.alloc(2);
    length.writeUInt16BE(this.id.length);
    const authData = this.data(request.options.rp.id!, Buffer.concat([Buffer.alloc(16), length, this.id, this.cose]));
    const attestation = isoCBOR.encode(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", new Uint8Array(authData)]]) as never);
    return { challengeId: request.challengeId, response: this.wrap({ clientDataJSON: this.client("webauthn.create", request.options.challenge).toString("base64url"), attestationObject: Buffer.from(attestation).toString("base64url"), transports: ["internal"] }) };
  }
  sign(request: { challengeId: string; options: { challenge: string; rpId?: string } }, step = 1) {
    this.counter += step;
    const client = this.client("webauthn.get", request.options.challenge), authData = this.data(request.options.rpId!);
    const signature = createSign("sha256").update(Buffer.concat([authData, sha(client)])).sign(this.key);
    return { challengeId: request.challengeId, response: this.wrap({ clientDataJSON: client.toString("base64url"), authenticatorData: authData.toString("base64url"), signature: signature.toString("base64url") }) };
  }
}
