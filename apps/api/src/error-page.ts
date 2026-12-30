import type { FastifyRequest } from "fastify";
import type { AppError, Lang } from "./errors.ts";
import { errorBody } from "./errors.ts";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const TEXTS = {
  de: {
    missing: ["Seite nicht gefunden", "Diese Adresse gibt es nicht. Vielleicht ist der Link veraltet oder unvollständig."],
    login: ["Bitte melden Sie sich an", "Ihre Sitzung ist abgelaufen. Öffnen Sie den Link nach der Anmeldung noch einmal."],
    denied: ["Kein Zugriff", "Diese Seite ist für Ihren Zugang nicht freigegeben."],
    busy: ["Bitte einen Moment warten", "Gerade kamen zu viele Anfragen. Versuchen Sie es in einer Minute noch einmal."],
    system: ["Es ist ein Fehler aufgetreten", "Der Fehler liegt bei uns und wurde aufgezeichnet. Bitte versuchen Sie es in einigen Minuten noch einmal."],
    other: ["Das hat nicht geklappt", ""], home: "Zur Startseite", signIn: "Anmelden", id: "Fehlernummer für den Support",
  },
  en: {
    missing: ["Page not found", "This address does not exist. The link may be outdated or incomplete."],
    login: ["Please sign in", "Your session has expired. Open the link again after signing in."],
    denied: ["No access", "This page is not available to your account."],
    busy: ["Please wait a moment", "There were too many requests. Try again in a minute."],
    system: ["An error has occurred", "The error is on our side and has been recorded. Please try again in a few minutes."],
    other: ["That did not work", ""], home: "Go to home page", signIn: "Sign in", id: "Error number for support",
  },
} as const satisfies Record<Lang, object>;

/** Ein Mensch öffnet die Adresse im Browser, z. B. über einen Link; Programme und Oberfläche verlangen JSON. */
export const wantsPage = (req: FastifyRequest) => (req.method === "GET" || req.method === "HEAD") && (req.headers.accept ?? "").includes("text/html");

/** Verständliche Fehlerseite ohne technische Einzelheiten. Die Nummer steht auch im Protokoll. */
export function errorPage(error: AppError, lang: Lang, req: FastifyRequest): string {
  const t = TEXTS[lang], s = error.status;
  const kind = s >= 500 ? "system" : s === 401 ? "login" : s === 403 ? "denied" : s === 429 ? "busy" : s === 404 && error.code === "NOT_FOUND" ? "missing" : "other";
  const [title, text] = t[kind];
  const home = req.url.startsWith("/portal") ? "/portal/" : "/";
  return `<!DOCTYPE html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>
:root{color-scheme:light dark;--grund:#f4f4f4;--flaeche:#fff;--text:#161616;--leise:#525252;--link:#0f62fe;--rand:${kind === "system" ? "#da1e28" : "#0f62fe"}}
@media (prefers-color-scheme:dark){:root{--grund:#161616;--flaeche:#262626;--text:#f4f4f4;--leise:#c6c6c6;--link:#78a9ff}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1rem;background:var(--grund);color:var(--text);font:1rem/1.5 system-ui,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
main{width:100%;max-width:34rem;background:var(--flaeche);border-top:4px solid var(--rand);padding:2rem}
h1{margin:0 0 .5rem;font-size:1.5rem;line-height:1.3;font-weight:600}p{margin:0 0 1rem}a{color:var(--link)}small{color:var(--leise);overflow-wrap:anywhere}
</style></head>
<body><main><h1>${title}</h1><p>${esc(text || errorBody(error, lang).error.message)}</p><p><a href="${home}">${kind === "login" ? t.signIn : t.home}</a></p>${kind === "system" ? `<small>${t.id}: ${esc(req.id)}</small>` : ""}</main></body></html>`;
}
