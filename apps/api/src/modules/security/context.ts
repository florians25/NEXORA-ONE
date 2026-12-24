import type { FastifyRequest } from "fastify";
import type { Config } from "../../config.ts";
import type { Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Sessions } from "./session.ts";

export type LoginMethod = "password" | "passkey" | "sso" | "app";

/** Zustand der laufenden Anmeldung, je Anfrage frisch aus der Datenbank. */
export interface AuthState {
  sessionId: string;
  method: LoginMethod;
  /** in dieser Sitzung wurde ein zweiter Faktor geprüft */
  mfa: boolean;
  /** innerhalb der letzten Minuten bestätigt; heikle Aktionen verlangen das */
  fresh: boolean;
  /** Ende der Übergangsfrist, solange der zweite Faktor fehlt */
  deadline: Date | null;
  /** Frist abgelaufen: erreichbar ist nur noch die Einrichtung */
  enroll: boolean;
  grantId: string | null;
  providerId: string | null;
  features: ReadonlySet<string>;
}

export interface SecurityContext { db: Database; config: Config; sessions: Sessions }

export const strict = { rateLimit: { max: 30, timeWindow: "1 minute" } };
export const str = (maxLength: number, minLength = 1) => ({ type: "string", minLength, maxLength });
export const body = (required: string[], properties: object, optional: object = {}) => ({
  type: "object", required, additionalProperties: false, properties: { ...properties, ...optional },
});
export const ifMatch = (req: FastifyRequest) => req.headers["if-match"];

export function requireAuth(req: FastifyRequest): { p: Principal; auth: AuthState } {
  if (!req.principal || !req.auth) throw new AppError(401, "AUTH_REQUIRED");
  return { p: req.principal, auth: req.auth };
}
