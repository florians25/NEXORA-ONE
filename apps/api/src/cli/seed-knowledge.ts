import type { Client, Principal } from "../db.ts";
import { saveService } from "../modules/catalog.ts";
import { changeArticle, createArticle, type ArticleInput } from "../modules/knowledge.ts";

const ARTICLES: (ArticleInput & { category: string; publish: boolean })[] = [
  { category: "Anleitungen", publish: true, visibility: "customers", title: "Drucker neu verbinden", summary: "So verbinden Sie einen Netzwerkdrucker wieder mit Ihrem Arbeitsplatz.", tags: ["Drucker", "Netzwerk"],
    body: "## Vorbereitung\n\n- Drucker einschalten und Display prüfen\n- Netzwerkkabel oder WLAN kontrollieren\n\n## Verbindung herstellen\n\n1. Öffnen Sie die **Einstellungen**\n2. Wählen Sie `Bluetooth und Geräte`\n3. Entfernen Sie den Drucker und fügen Sie ihn neu hinzu\n\n## Wenn es nicht klappt\n\nMelden Sie ein Ticket mit dem Namen des Druckers." },
  { category: "Anleitungen", publish: true, faq: true, visibility: "customers", title: "Passwort für das E-Mail-Postfach ändern", summary: "Sichere Passwörter wählen und auf allen Geräten aktualisieren.", tags: ["E-Mail", "Passwort"],
    body: "## Passwort ändern\n\nÄndern Sie das Passwort im Webzugang unter *Konto*.\n\n## Danach\n\nTragen Sie das neue Passwort auch auf Mobilgeräten ein." },
  { category: "Intern", publish: true, visibility: "internal", title: "Ablauf bei Ausfall des Warenwirtschaftsservers", summary: "Interne Schritte für den Technikdienst.", tags: ["Server", "Notfall"],
    body: "## Prüfen\n\n1. Erreichbarkeit der Management-Konsole\n2. Freier Speicher\n\n## Eskalation\n\nNach 30 Minuten die Inhaberin informieren." },
  { category: "Anleitungen", publish: false, visibility: "customers", title: "Arbeiten von unterwegs mit VPN", summary: "Entwurf für die Einrichtung des VPN-Zugangs.", tags: ["VPN"], body: "## Einrichtung\n\nWird ergänzt." },
];

const field = (key: string, label: string, type: "text" | "textarea" | "date" | "select" | "boolean" | "ci" | "site", more: object = {}) =>
  ({ key, label, type, required: false, help: "", options: [] as string[], showIf: null, ...more });

/** Beispielinhalte über dieselbe Schreiblogik wie im Betrieb. Es entstehen keine Bestellungen. */
export async function seedKnowledge(c: Client, p: Principal, partnerId: string) {
  const ids = async (table: string) => new Map((await c.query(`SELECT name, id FROM ${table}`)).rows.map((r) => [r.name as string, r.id as string]));
  const kb = await ids("kb_category");
  for (const { category, publish, ...article } of ARTICLES) {
    const id = await createArticle(c, p, { ...article, categoryId: kb.get(category) ?? null });
    if (publish) {
      await changeArticle(c, p, id, "submit");
      await changeArticle(c, p, id, "publish");
    }
  }
  const catalog = await ids("catalog_category");
  await saveService(c, p, {
    name: "Neuer Arbeitsplatz", categoryId: catalog.get("Arbeitsplatz") ?? null, icon: "sap-icon://laptop", active: true, visibility: "customers",
    summary: "Notebook oder PC einrichten und übergeben.", description: "Wir beschaffen, richten ein und übergeben den Arbeitsplatz. Hardware wird gesondert angeboten.",
    durationDays: 10, price: "149.00", priceNote: "Einrichtungspauschale zzgl. USt., ohne Hardware", pricePublic: true, approvalCustomer: true,
    form: [
      field("person", "Für wen ist der Arbeitsplatz?", "text", { required: true }),
      field("start", "Arbeitsbeginn", "date", { required: true }),
      field("kind", "Geräteart", "select", { required: true, options: ["Notebook", "Desktop-PC"] }),
      field("docking", "Dockingstation benötigt", "boolean", { showIf: { field: "kind", equals: "Notebook" } }),
      field("site", "Standort", "site", { help: "Wohin soll geliefert werden?" }),
      field("remarks", "Weitere Wünsche", "textarea"),
    ],
    fulfillment: [{ title: "Hardware bestellen" }, { title: "Betriebssystem und Programme einrichten" }, { title: "Benutzerkonto anlegen" }, { title: "Übergabe und Einweisung" }],
  }, null);
  await saveService(c, p, {
    name: "Zugang zu einem Netzlaufwerk", categoryId: catalog.get("Zugänge und Rechte") ?? null, icon: "sap-icon://key", active: true, visibility: "customers",
    summary: "Lese- oder Schreibrechte für eine Person.", durationDays: 2, approvalInternal: true,
    form: [field("person", "Person", "text", { required: true }), field("folder", "Ordner", "text", { required: true }), field("right", "Recht", "select", { required: true, options: ["Lesen", "Schreiben"] })],
    fulfillment: [{ title: "Berechtigung setzen" }, { title: "Mit der Person testen" }],
  }, null);
  await saveService(c, p, {
    name: "Firewall-Regel ändern", categoryId: catalog.get("Netzwerk und Server") ?? null, icon: "sap-icon://shield", active: true, visibility: "selected", partnerIds: [partnerId],
    summary: "Freischaltung für eine Anwendung.", durationDays: 3, price: "90.00", priceNote: "je Änderung, intern kalkuliert",
    form: [field("device", "Betroffenes Gerät", "ci"), field("target", "Ziel und Port", "text", { required: true })],
    fulfillment: [{ title: "Regel prüfen und dokumentieren" }],
  }, null);
}
