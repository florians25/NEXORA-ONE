/**
 * Was der getrennte Portaldienst an die Anwendung weiterreicht. Alles andere gibt es von außen nicht, auch wenn die Anwendung es kennt.
 * Wer im Portal einen neuen Aufruf braucht, trägt ihn hier ein; portal-gateway.test.ts vergleicht die Liste mit dem Quelltext des Portals.
 */
const ID = "[0-9a-f-]{36}", NAME = "[\\w.-]+", TOKEN = "[\\w-]{43}";
const READ = ["GET", "HEAD"], WRITE = ["POST", "PUT", "PATCH", "DELETE"], ANY = [...READ, ...WRITE];

const RULES: [methods: string[], path: string][] = [
  // Anmeldung und eigenes Konto
  [ANY, `/api/v1/auth(/${NAME}){1,3}`],
  [ANY, `/api/v1/me(/${NAME}){0,4}`],
  [ANY, `/api/v1/notifications(/${NAME}){0,2}`],
  [READ, "/api/v1/(maintenance|version)"],
  // Eigens für Kunden gebaut: Jede dieser Routen prüft den Partner
  [ANY, `/api/v1/portal(/${NAME}){1,4}`],
  // Persönliche Links ohne Anmeldung
  [ANY, `/api/v1/(sign|supplier-notice|status-mail)(/${NAME}){0,2}`],
  [READ, `/api/v1/public/status/${TOKEN}(/(history|calendar|feed|components/${ID}|events/${ID}/calendar))?`], [["POST"], `/api/v1/public/status/${TOKEN}/subscription`],
  // Lebenszeichen fremder Anwendungen: Die Adresse mit ihrem Geheimnis zeigt nach außen
  [["GET", "POST"], `/api/v1/public/heartbeat/${TOKEN}`],
  // Anliegen
  [READ, "/odata/v4/Tickets"],
  [READ, `/odata/v4/Tickets\\(${ID}\\)(/Items)?`], [["POST"], `/odata/v4/Tickets\\(${ID}\\)/Messages`],
  [ANY, `/api/v1/tickets/${ID}/(attachments|status)`], [READ, `/api/v1/tickets/${ID}/(catalog|timeline|transitions)`],
  [READ, `/api/v1/custom-values/ticket/${ID}`],
  [READ, `/api/v1/attachments/${ID}/content`], [["DELETE"], `/api/v1/attachments/${ID}`],
  // Termine, Geräte, Stammdaten der eigenen Firma
  [READ, "/odata/v4/(ServiceOrders|Sites|ConfigurationItems)"], [READ, `/odata/v4/(ServiceOrders|ConfigurationItems|BusinessPartners)\\(${ID}\\)`], [READ, `/odata/v4/ConfigurationItems\\(${ID}\\)/(TicketLinks|Relations|Dependents)`],
  [READ, `/api/v1/appointments/${ID}/calendar`], [["POST"], `/api/v1/appointments/${ID}/response`],
  [READ, `/api/v1/service-reports/${ID}/pdf`], [["POST"], `/api/v1/service-reports/${ID}/confirmation`],
  // Katalog und Wissen
  [READ, "/api/v1/catalog(/(choices|orders))?"], [READ, `/api/v1/catalog/services/${ID}`], [["POST"], `/api/v1/catalog/services/${ID}/orders`],
  [READ, `/api/v1/knowledge/(home|faq|search|suggest|articles/${ID})`], [["POST"], `/api/v1/knowledge/articles/${ID}/feedback`],
];
const COMPILED = RULES.map(([methods, path]) => ({ methods: new Set(methods), path: new RegExp(`^${path}$`) }));

/** `url` ist die Adresse, wie sie ankam: Verschlüsselte Zeichen, "..", "//" oder "\" passen auf keine Regel. */
export function allowed(method: string, url: string): boolean {
  const path = url.split("?")[0]!;
  return !path.split("/").some((part) => /^\.+$/.test(part)) && COMPILED.some((r) => r.methods.has(method) && r.path.test(path));
}
