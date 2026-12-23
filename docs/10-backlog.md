# Priorisiertes Backlog

Reihenfolge = Priorität. IDs verweisen auf den [Anforderungskatalog](01-anforderungen.md).

## Phase 2 – ITSM

Umgesetzt: Ticket-Kern, SLA-Uhr, Dateianhänge, E-Mail-to-Ticket, CMDB, CSV-Import für Partner, Wissensbasis, Servicekatalog, benannte Ansichten. Offen:

1. **Kundenportal (P-01).** Eigene OpenUI5-App mit den vorhandenen Kundenrollen: melden, verfolgen, antworten, bestellen, Termine bestätigen.
2. **Pflicht zum zweiten Faktor, Passkeys, Entra ID (A-03).**
3. **Echtes Postfach (S-02).** OAuth 2 für Microsoft 365 und Google, Rückläufer, Löschfristen.
4. **Ticket-Ausbau (S-01).** Warteschlangen, Schlagworte, Unter-Tickets, einstellbare Prioritätsmatrix, automatisches Schließen.
5. Lizenzen und QR-Codes (X-01), eigene Rollen (A-05), Genehmigungsketten (S-03).

## Phase 3 – PSA und Field Service

Umgesetzt: Serviceauftrag, Plantafel mit Konflikterkennung, Zeiterfassung, PDF-Leistungsnachweis, Wartungspläne. Offen:

10. Terminbenachrichtigung für Kunden und Team, automatische Wartungsaufträge, Fotos am Auftrag (F-01).
11. Stundensätze und Zuschläge als Grundlage der Abrechnung.
12. OIDC mit PKCE und Sync-Schnittstelle; Operation-UUIDs gibt es für Zeiten bereits.
13. iOS-App (F-02): „Mein Tag“, Offline-Aufträge, Timer, Material, Bestätigung, Konfliktdialog. Braucht macOS mit Xcode.
14. Reparaturannahme (R-01).

## Phase 4 – ERP

15. Artikel, Preise, Steuerkategorien; Angebot bis Auftrag mit Belegfluss (E-01).
16. Tax Engine und Rechnung mit atomarer Festschreibung (N-01).
17. XRechnung und ZUGFeRD mit KoSIT-Validator, Eingangsrechnungen (N-02).
18. Verträge und idempotente Abrechnungsläufe (B-01).
19. Vertragsguthaben und Fremdkosten: alle Akzeptanzfälle aus Abschnitt 12.1 (B-02).
20. Einkauf, Wareneingang, Lagerjournal, Seriennummern (E-02); Akzeptanzfälle aus 13.3.
21. Offene Posten, Zahlungsabgleich, Mahnwesen, DATEV-Export (N-03); CRM-Pipeline (C-03).

## Phase 5 und 6

22. Problem, Change, Projekte, Workflow-Engine, Controlling, Adapter, vollständige Werkstatt.
23. Lasttest, Datenmigration, externer Sicherheitstest, manuelle Barrierefreiheitsprüfung, Verfahrensdokumentation, Fachabnahme.

## Entscheidungen, die beim Inhaber liegen

| Frage | Nötig für | Vorläufige Annahme |
|---|---|---|
| Rechtsform, Bilanzierung oder EÜR, Soll- oder Ist-Besteuerung, § 19? | 15–19 | keine; Steuerlogik bleibt gesperrt |
| Hosting-Anbieter und Domain | Produktivbetrieb | EU-Server mit Docker |
| Postfach: Microsoft 365 oder IMAP/SMTP | 3 | IMAP/SMTP umgesetzt |
| SLA-Stufen und Geschäftszeiten | Livegang | Mo–Fr 8–17 Uhr, einstellbar |
| Kontenrahmen SKR03 oder SKR04 | 21 | konfigurierbar |
| Apple-Entwicklerkonto | 13 | keines vorhanden |
