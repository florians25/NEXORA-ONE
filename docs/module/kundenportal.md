# Modul: Kundenportal

## Umfang
Eigene Anwendung `apps/portal` mit React und IBM Carbon ([ADR 0008](../adr/0008-carbon-im-kundenportal.md)), vom API-Server unter `/portal/` ausgeliefert. Startseite mit allem, was auf den
Kunden wartet; Anliegen melden (Störung, Serviceanfrage oder Materialanforderung mit Positionen und Gerät; drei Schritte, passende Hilfeartikel vor dem Absenden, Standort, Geräte, Dateien),
verfolgen, beantworten, zurückziehen, Lösung bestätigen oder ablehnen, genehmigen; Leistungen bestellen; Hilfe mit Suche
und Rückmeldung; Termine bestätigen oder anders vorschlagen, Kalenderdatei; Leistungsnachweise ansehen und mit Unterschrift
bestätigen; Angebote und Kostenvoranschläge mit optionalen Positionen ansehen, annehmen oder ablehnen; Lieferungen mit Lieferschein,
Seriennummern und noch Offenem; Rechnungen mit Zahlungsstand, Zahlungsweg, PDF, E-Rechnung (XML) und Kontoauszug als PDF; Verträge mit
Laufzeit, Kündigungstag, Guthaben und Kontingenten samt Verlauf; Geräte mit freigegebenen Inventarangaben und „Änderung melden“, Unternehmen, Konto, Benachrichtigungen; Portalbenutzer für Kunden-Admins.

- **Startseite** auch mit laufenden Reparaturen (Status, Fortschritt, Zusagetermin, abholbereite zuerst), Stand der Dienste, freien Guthaben, bald endenden Garantien und Kontakt zum Dienstleister.
- **Suche** (`#/search`) über Anliegen, Geräte, Termine, Reparaturen, Angebote, Rechnungen, Verträge und Projekte; je Art nur mit Leserecht.
- **Auswertung** (`#/report`) über 3, 6 oder 12 Kalendermonate: gemeldete und gelöste Anliegen, eingehaltene Fristen, mittlere Lösungszeit, Bewertungen, Einsätze, Reparaturen, auffällige Geräte. Fristen zählen erst, wenn sie beendet oder abgelaufen sind.
- Externe werden aus der internen Anwendung zur gleichen Sache im Portal umgeleitet (`portalAddress`), Interne aus
  dem Portal zur Hauptanwendung. Das ist Bedienkomfort: die Grenze ist allein der Server (Rechte, RLS).
- Das Portal steht für sich: `PORTAL_DIST` zeigt auf das Bundle, OpenUI5 lädt es nicht. Aus `packages/ui` nutzt es nur die
  Teile ohne OpenUI5 (`service/`, `model/`).
- Dateien unter `/portal/assets/` tragen eine Prüfsumme im Namen und bleiben ein Jahr im Browser; die Startseite nie.
- Hinweise zu Terminen und Reparaturen öffnen den Vorgang; Kunden stellen sie im Konto unter „Termine“ und „Reparaturen“ ein.
- Links in E-Mails an Kunden und Einladungen externer Benutzer führen ins Portal.
- **Anliegen und Reparatur** verweisen aufeinander: die Reparatur auf das Anliegen, aus dem sie entstand, das Anliegen auf seine Reparaturen mit Stand (`GET /api/v1/portal/tickets/:id/repairs`). Genannt wird nur, was der Kunde mit seinen Rechten sieht.
- **Unterschreiben ohne Anmeldung:** `#/sign` zeigt ein Angebot oder einen Kostenvoranschlag zum persönlichen Link, siehe [Belege](belege.md#unterschrift).

## Eigener Dienst
Mit `PORTAL_URL` läuft das Portal getrennt ([ADR 0009](../adr/0009-kundenportal-als-eigener-dienst.md), Einrichtung in der [Anleitung](../installation.md#kundenportal-getrennt-betreiben)).
Neue API-Aufrufe in `apps/api/src/portal/routes.ts` freigeben. Während einer Wartung zeigt der Dienst selbst die Wartungsseite.
Nicht geprüft: Firmenanmeldung und Passkeys von Kunden über die getrennte Adresse mit echten Anbietern und Geräten.

## Datenmodell und Rechte
Keine Migration, keine neue Tabelle, kein neues Recht.

| Endpunkt | Zugriff |
|---|---|
| `GET /api/v1/portal/home` | externe Benutzer; jeder Abschnitt nur mit dem passenden Leserecht |
| `GET /api/v1/portal/search`, `GET /api/v1/portal/report` | externe Benutzer; jede Art und jeder Abschnitt nur mit dem passenden Leserecht |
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
- Unter 1056 Pixeln Breite liegt die Navigation hinter „Menü öffnen“. Nach jedem Seitenwechsel steht der Fokus auf der Überschrift.
- Hell folgt das Portal dem Carbon-Schema Gray 10, dunkel Gray 100; die Kopfleiste bleibt dunkel.
- Bilder öffnen in einer Vorschau, andere Dateien werden geladen.
- Datumsfelder sind die des Browsers; Uhrzeiten gelten immer in Europe/Berlin (`fromBerlin`).
- Fehler in Feldern stehen am Feld, Fehler eines ganzen Vorgangs in einem Dialog.

## Neuen Bereich anschließen
1. Eintrag in `AREAS` (`apps/portal/src/lib/areas.ts`) mit Recht und Routen.
2. Route gleichen Namens in `src/lib/routes.ts`, Seite in `src/pages/` (`usePage`, `<Page>`) und Eintrag in `PAGES` (`src/App.tsx`), Texte `por.nav.<key>` und `por.title.<route>`.
3. Wartet dort etwas auf den Kunden: `WAITING` in `apps/api/src/modules/portal.ts` und in `areas.ts`, Text `por.waiting.<kind>`.
4. Seite in `tests/e2e/portal.spec.ts` in die Liste „alle Bereiche“ aufnehmen (axe, Breite, dunkel).

## Was fehlt
- Reparaturstatus und Wartung kommen aus anderen Modulen.
- Keine Online-Zahlung.
- Kein Test mit echten Vorleseprogrammen und echten Smartphones, nur axe und Chromium-Emulation.
