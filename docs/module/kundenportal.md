# Modul: Kundenportal

## Umfang
Eigene OpenUI5-Anwendung `apps/portal`, vom API-Server unter `/portal/` ausgeliefert. Startseite mit allem, was auf den
Kunden wartet; Anliegen melden (drei Schritte, passende Hilfeartikel vor dem Absenden, Standort, Geräte, Dateien),
verfolgen, beantworten, zurückziehen, Lösung bestätigen oder ablehnen, genehmigen; Leistungen bestellen; Hilfe mit Suche
und Rückmeldung; Termine bestätigen oder anders vorschlagen, Kalenderdatei; Leistungsnachweise ansehen und mit Unterschrift
bestätigen; Angebote mit optionalen Positionen ansehen, annehmen oder ablehnen; Lieferungen mit Lieferschein,
Seriennummern und noch Offenem; Rechnungen mit Zahlungsstand, Zahlungsweg, PDF und E-Rechnung (XML); Verträge mit
Laufzeit, Kündigungstag, Guthaben und Kontingenten samt Verlauf; Geräte mit freigegebenen Inventarangaben und „Änderung melden“, Unternehmen, Konto, Benachrichtigungen; Portalbenutzer für Kunden-Admins.

- Externe werden aus der internen Anwendung zur gleichen Sache im Portal umgeleitet (`portalAddress`), Interne aus
  dem Portal zur Hauptanwendung. Das ist Bedienkomfort: die Grenze ist allein der Server (Rechte, RLS).
- Gemeinsamer Code liegt in `packages/ui` (OpenUI5-Bibliothek `nexora.ui`). OpenUI5 und `nexora.ui` kommen aus dem Bundle
  von `apps/web` unter `/resources`; `PORTAL_DIST` zeigt auf das Portal-Bundle. Beide müssen aus demselben Stand stammen.
- Hinweise zu Terminen und Reparaturen öffnen den Vorgang; Kunden stellen sie im Konto unter „Termine“ und „Reparaturen“ ein.
- Links in E-Mails an Kunden und Einladungen externer Benutzer führen ins Portal.

## Datenmodell und Rechte
Keine Migration, keine neue Tabelle, kein neues Recht.

| Endpunkt | Zugriff |
|---|---|
| `GET /api/v1/portal/home` | externe Benutzer; jeder Abschnitt nur mit dem passenden Leserecht |
| `POST /api/v1/portal/tickets` | externe Benutzer mit `ticket.create`; Partner und Quelle setzt der Server |
| `/api/v1/portal/quotes`, `/:id`, `/:id/pdf`, `/:id/totals` | `sales.read`; `/:id/decision` nur mit `sales.accept` |
| `/api/v1/portal/deliveries`, `/:id/pdf` | `order.read` |
| `/api/v1/portal/invoices`, `/:id`, `/:id/pdf`, `/:id/xml`, `/open-items` | `invoice.read` |
| `/api/v1/portal/contracts`, `/:id` | `contract.read` |
| `/api/v1/portal/users`, `/:id`, `/:id/invite` | nur Rolle `customer_admin` des eigenen Partners |

Angebote, Lieferungen, Rechnungen und Verträge: Die Tabellen bleiben für Kunden gesperrt. Jeder Endpunkt bindet den Partner
aus der Sitzung und gibt eine feste Spaltenliste aus. Kosten, Margen, interne Notizen, Mahnvermerke und Ausbuchungen
sind nie enthalten; fremde Belege sind „nicht gefunden“.

Benutzerverwaltung: nur externe Rollen, nur Rechte, die der Handelnde selbst hat; fremde Benutzer sind „nicht gefunden“;
`If-Match` beim Ändern; Einmal-Link; keine Selbstsperrung; der letzte aktive Kunden-Admin bleibt; Sperren beendet Sitzungen
und offene Links; Anfragen begrenzt; alles im Audit.

## Entscheidungen
- `customer_admin` wird als Rolle geprüft, weil es kein passendes Recht gibt und `user.manage` intern mehr erlaubt.
- Eine schon vergebene E-Mail-Adresse wird ohne Grund abgelehnt. Dass sie nicht verfügbar ist, bleibt erkennbar;
  die Begrenzung der Anfragen bremst das Durchprobieren.
- Die Summe zur Auswahl optionaler Positionen rechnet der Server mit derselben Regel wie die Annahme; die Oberfläche
  rechnet nicht. Während der Rechnung ist „Annehmen“ gesperrt; scheitert sie, springt die Auswahl zurück.
- Wird ein Angebot zwischenzeitlich entschieden, ersetzt oder ungültig (409), lädt die Seite den neuen Stand.
- Ein offenes Angebot wartet auf der Startseite nur bei Benutzern mit `sales.accept`.
- Noch nicht Geliefertes erscheint erst, wenn der Auftrag bestätigt versendet oder teilweise geliefert ist.
- Die Bankverbindung stammt aus dem festgeschriebenen Beleg, nicht aus den heutigen Einstellungen.
- Aufstockung und Verlängerung eines Vertrags sind Anfragen: sie öffnen ein vorbereitetes Anliegen und buchen nichts.
- Navigation auf dem Smartphone unten, weitere Bereiche unter „Mehr“. Nach jedem Seitenwechsel steht der Fokus auf der Überschrift.
- `${version}` nie in UI-Quelltext verwenden: der UI5-Build ersetzt es durch die Paketversion.

## Neuen Bereich anschließen
1. Eintrag in `AREAS` (`apps/portal/webapp/model/areas.ts`) mit Recht und Routen.
2. Route gleichen Namens in `manifest.json`, View und Controller (`PortalController.page`), Texte `por.nav.<key>` und `por.title.<route>`.
3. Wartet dort etwas auf den Kunden: `WAITING` in `apps/api/src/modules/portal.ts` und in `areas.ts`, Text `por.waiting.<kind>`.
4. Seite in `tests/e2e/portal.spec.ts` in die Liste „alle Bereiche“ aufnehmen (axe, Breite, dunkel).

## Was fehlt
- Reparaturstatus und Wartung kommen aus anderen Modulen.
- Keine Online-Zahlung und kein Kontoauszug als Datei.
- Listen enden bei 200 Angeboten, 200 Lieferungen und 500 Rechnungen, ohne Hinweis und ohne Nachladen.
- In `apps/web` stehen noch Zweige für externe Benutzer (`session.external`). Sie sind unerreichbar, seit `Component.ts`
  Externe vor dem Start umleitet, und können in einem eigenen Schritt entfallen.
- Passwort vergessen per E-Mail: neuer Einmal-Link nur durch Kunden-Admin oder IT-Dienstleister.
- Kein Test mit echten Vorleseprogrammen und echten Smartphones, nur axe und Chromium-Emulation.
- Der Docker-Build mit zwei Bundles ist angepasst, aber nicht gebaut.
