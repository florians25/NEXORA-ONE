# Modul: Kundenportal

## Umfang
Eigene OpenUI5-Anwendung `apps/portal`, vom API-Server unter `/portal/` ausgeliefert. Startseite mit allem, was auf den
Kunden wartet; Anliegen melden (drei Schritte, passende Hilfeartikel vor dem Absenden, Standort, Geräte, Dateien),
verfolgen, beantworten, zurückziehen, Lösung bestätigen oder ablehnen, genehmigen; Leistungen bestellen; Hilfe mit Suche
und Rückmeldung; Termine bestätigen oder anders vorschlagen, Kalenderdatei; Leistungsnachweise ansehen und mit Unterschrift
bestätigen; Geräte, Unternehmen, Konto, Benachrichtigungen; Portalbenutzer für Kunden-Admins.

- Externe werden aus der internen Anwendung zur gleichen Sache im Portal umgeleitet (`portalAddress`), Interne aus
  dem Portal zur Hauptanwendung. Das ist Bedienkomfort: die Grenze ist allein der Server (Rechte, RLS).
- Gemeinsamer Code liegt in `packages/ui` (OpenUI5-Bibliothek `nexora.ui`). OpenUI5 und `nexora.ui` kommen aus dem Bundle
  von `apps/web` unter `/resources`; `PORTAL_DIST` zeigt auf das Portal-Bundle. Beide müssen aus demselben Stand stammen.
- Links in E-Mails an Kunden und Einladungen externer Benutzer führen ins Portal.

## Datenmodell und Rechte
Keine Migration, keine neue Tabelle, kein neues Recht.

| Endpunkt | Zugriff |
|---|---|
| `GET /api/v1/portal/home` | externe Benutzer; jeder Abschnitt nur mit dem passenden Leserecht |
| `POST /api/v1/portal/tickets` | externe Benutzer mit `ticket.create`; Partner und Quelle setzt der Server |
| `/api/v1/portal/users`, `/:id`, `/:id/invite` | nur Rolle `customer_admin` des eigenen Partners |

Benutzerverwaltung: nur externe Rollen, nur Rechte, die der Handelnde selbst hat; fremde Benutzer sind „nicht gefunden“;
`If-Match` beim Ändern; Einmal-Link; keine Selbstsperrung; der letzte aktive Kunden-Admin bleibt; Sperren beendet Sitzungen
und offene Links; Anfragen begrenzt; alles im Audit.

## Entscheidungen
- `customer_admin` wird als Rolle geprüft, weil es kein passendes Recht gibt und `user.manage` intern mehr erlaubt.
- Eine schon vergebene E-Mail-Adresse wird ohne Grund abgelehnt. Dass sie nicht verfügbar ist, bleibt erkennbar;
  die Begrenzung der Anfragen bremst das Durchprobieren.
- Navigation auf dem Smartphone unten, weitere Bereiche unter „Mehr“. Nach jedem Seitenwechsel steht der Fokus auf der Überschrift.
- `${version}` nie in UI-Quelltext verwenden: der UI5-Build ersetzt es durch die Paketversion.

## Neuen Bereich anschließen
1. Eintrag in `AREAS` (`apps/portal/webapp/model/areas.ts`) mit Recht und Routen.
2. Route gleichen Namens in `manifest.json`, View und Controller (`PortalController.page`), Texte `por.nav.<key>` und `por.title.<route>`.
3. Wartet dort etwas auf den Kunden: `WAITING` in `apps/api/src/modules/portal.ts` und in `areas.ts`, Text `por.waiting.<kind>`.
4. Seite in `tests/e2e/portal.spec.ts` in die Liste „alle Bereiche“ aufnehmen (axe, Breite, dunkel).

## Was fehlt
- Angebote, Verträge, Rechnungen, Lieferungen, Störungsstatus und Bewertung: Die Endpunkte gehören zu anderen Modulen und
  bestanden hier noch nicht; deshalb gibt es dafür bewusst keine Oberfläche. Der Rechnungsleser sieht bis dahin nur Hilfe und Unternehmen.
- Passwort vergessen per E-Mail: neuer Einmal-Link nur durch Kunden-Admin oder IT-Dienstleister.
- Kein Test mit echten Vorleseprogrammen und echten Smartphones, nur axe und Chromium-Emulation.
- Der Docker-Build mit zwei Bundles ist angepasst, aber nicht gebaut.
