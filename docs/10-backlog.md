# Priorisiertes Backlog

Reihenfolge = Priorität. IDs verweisen auf den [Anforderungskatalog](01-anforderungen.md).

## Phase 2 – ITSM

1. **Ticket-Kern (S-01).** Incident und Service Request mit gemeinsamer Task-Basis.
   - Ein Ticket lässt sich ohne Angebot anlegen; Priorität folgt aus Auswirkung und Dringlichkeit.
   - Unzulässige Statuswechsel lehnt der Server ab; jeder Wechsel steht im Protokoll.
   - Interne Notizen sind für Kundenbenutzer auch per direktem API-Aufruf nicht lesbar.
2. **SLA-Uhr (S-01).** Reaktions- und Lösungsziel mit Geschäftszeiten.
   - Tests decken Wochenende, Landesfeiertag, Zeitumstellung, Pause und Neustart ab.
3. **Dateianhänge (D-01).** Objektspeicher, Typ- und Größenprüfung, Virenscan, Rechteprüfung bei jedem Download.
4. **Kundenportal (P-01).** Eigene OpenUI5-App: Ticket melden, verfolgen, antworten.
5. **E-Mail-to-Ticket (S-02).** Threading über signierte Referenz, keine Zuordnung allein über den Betreff; Test-Postfach statt echter Kunden.
6. **CMDB (X-01).** Geräte, Beziehungen, Verknüpfung mit Tickets, CSV-Import mit Probelauf.
7. **CSV-Import für Partner (C-04).** Probelauf, Fehlerbericht je Zeile, Rückverfolgung.
8. **Passkeys, Entra ID, Pflicht zum zweiten Faktor (A-03).**
9. Wissensbasis und Servicekatalog (S-03), benannte Ansichten und Spaltenwahl (U-02), eigene Rollen (A-05).

## Phase 3 – PSA und Field Service

10. Serviceauftrag aus Ticket, Plantafel mit Konflikterkennung (F-01).
11. Zeiterfassung: Rohzeit bleibt erhalten, keine überlappenden Timer; Material; PDF-Leistungsnachweis mit Bestätigung und Belegversion.
12. OIDC mit PKCE und Sync-Schnittstelle mit Operation-UUIDs.
13. iOS-App (F-02): „Mein Tag“, Offline-Aufträge, Timer, Material, Bestätigung, Konfliktdialog. Braucht macOS mit Xcode.
14. Reparaturannahme und einfache Wartungspläne (R-01).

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
| Postfach: Microsoft 365 oder IMAP/SMTP | 5 | IMAP/SMTP zuerst |
| SLA-Stufen und Geschäftszeiten | 2 | Mo–Fr 8–17 Uhr |
| Kontenrahmen SKR03 oder SKR04 | 21 | konfigurierbar |
| Apple-Entwicklerkonto | 13 | keines vorhanden |
