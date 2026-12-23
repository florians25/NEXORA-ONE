import { resolve } from "node:path";

/** Relative Pfade in .env beziehen sich auf das Repository, nicht auf das Arbeitsverzeichnis. */
const REPO_ROOT = resolve(import.meta.dirname, "../../..");

export interface Config {
  databaseUrl: string;
  encryptionKey: Buffer;
  publicUrl: URL;
  host: string;
  port: number;
  /** Adressen des Reverse-Proxys, z. B. "uniquelocal" oder CIDR; false = X-Forwarded-For ignorieren */
  trustProxy: string | false;
  webDist: string | undefined;
  logLevel: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const required = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`Umgebungsvariable ${name} fehlt (siehe .env.example)`);
    return value;
  };
  const encryptionKey = Buffer.from(required("APP_ENCRYPTION_KEY"), "base64");
  if (encryptionKey.length !== 32) throw new Error("APP_ENCRYPTION_KEY muss 32 Byte Base64 sein (openssl rand -base64 32)");
  const publicUrl = new URL(required("PUBLIC_URL"));
  if (env.NODE_ENV === "production" && publicUrl.protocol !== "https:" && publicUrl.hostname !== "localhost")
    throw new Error("PUBLIC_URL muss in Produktion https verwenden");
  return {
    databaseUrl: required("DATABASE_URL"),
    encryptionKey,
    publicUrl,
    host: env.HOST ?? "127.0.0.1",
    port: Number(env.PORT ?? 3000),
    trustProxy: env.TRUST_PROXY || false,
    webDist: env.WEB_DIST ? resolve(REPO_ROOT, env.WEB_DIST) : undefined,
    logLevel: env.LOG_LEVEL ?? "info",
  };
}
