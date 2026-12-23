# Anforderungskatalog

Quelle ist der Masterprompt vom 23.12.2026; die Nummern in Klammern sind dessen Abschnitte. Priorität: **M** = Muss für den ersten produktiven Einsatz, **S** = Soll, **K** = Kann. Status: ✅ umgesetzt und getestet, 🟡 teilweise, ⬜ offen.

| ID | Modul | Anforderung | Prio | Phase | Status |
|---|---|---|---|---|---|
| A-01 | Admin | Mandanten, Benutzer, Rollen, Rechteprüfung serverseitig (19, 20) | M | 1 | ✅ |
| A-02 | Admin | Anmeldung mit TOTP, Sitzungen, Einladung (3) | M | 1 | ✅ |
| A-03 | Admin | Passkeys, Microsoft Entra ID (3) | S | 2 | ⬜ |
| A-04 | Admin | Formularfelder, Regeln, Workflow-Engine (19) | S | 5 | ⬜ |
| A-05 | Admin | eigene Rollen in der Oberfläche anlegen (19) | S | 2 | ⬜ |
| C-01 | CRM | Partner, Standorte, Ansprechpartner, Nummernkreise, Historie (5) | M | 1 | ✅ |
| C-02 | CRM | Dublettenerkennung: Hinweis beim Anlegen ✅, Zusammenführen offen (5) | S | 1/4 | 🟡 |
| C-03 | CRM | Leads, Chancen, Pipeline, Wiedervorlagen, Aktivitäten (5) | S | 4 | ⬜ |
| C-04 | CRM | CSV-Import mit Probelauf, Export für Geschäftspartner (5, 20) | M | 2 | ✅ |
| C-05 | CRM | Preislisten, Steuerprofile, Segmente (5) | M | 4 | ⬜ |
| U-01 | UX | Navigation, Suche, Favoriten, zuletzt geöffnet, Dunkelmodus (4) | M | 1 | ✅ |
| U-02 | UX | Filter als Lesezeichen, benannte Ansichten, wählbare Spalten, Mehrfachaktionen für Tickets ✅; übrige Listen teilweise (4) | S | 2 | 🟡 |
| U-03 | UX | Rollenarbeitsplätze, Ticket-Board, Einsatzkalender ✅; frei konfigurierbare Dashboards offen (4) | S | 2–5 | 🟡 |
| S-01 | Service | Incident, Service Request, SLA, Kommunikation, Anhänge ✅; Warteschlangen, Schlagworte, Unter-Tickets, einstellbare Prioritätsmatrix, automatisches Schließen offen (6) | M | 2 | 🟡 |
| S-02 | Service | E-Mail-to-Ticket mit sicherem Threading ✅ gegen lokale Testserver; echtes Postfach und OAuth 2 offen (6, 17) | M | 2 | 🟡 |
| S-03 | Service | Wissensbasis, Servicekatalog (6); mehrstufige Genehmigung offen | S | 2 | ✅ |
| S-04 | Service | Problem, Change, Major Incident, Statusseite (6) | S | 5 | ⬜ |
| X-01 | Assets | CMDB, Beziehungen, Auswirkung ✅; Lizenzen, QR, CSV-Import für Geräte offen (7) | M | 2 | 🟡 |
| X-02 | Assets | vollständiger Lebenszyklus mit Seriennummern (13.2) | S | 4/5 | ⬜ |
| P-01 | Connect | Kundenportal mit eigenem Rollenmodell (17); Datentrennung und Kundenrollen in der gemeinsamen Oberfläche ✅, eigene App offen | M | 2 | 🟡 |
| F-01 | Field | Serviceaufträge, Disposition, Zeiten, Leistungsnachweis ✅; Material nur als Freitext, keine Fotos (8) | M | 3 | 🟡 |
| F-02 | Field | native iOS-App, offlinefähig (9) | M | 3 | ⬜ |
| R-01 | Maintenance | Wartungspläne ✅; Reparaturprozess, RMA offen (13.3) | S | 3–5 | 🟡 |
| E-01 | ERP | Artikel, Angebot, Auftrag, Lieferung, Belegfluss (11) | M | 4 | ⬜ |
| E-02 | ERP | Einkauf, Wareneingang, Lager, Drei-Wege-Abgleich (13, 13.1) | S | 4 | ⬜ |
| B-01 | Billing | Verträge, Abos, idempotente Abrechnungsläufe (12) | M | 4 | ⬜ |
| B-02 | Billing | Vertragsguthaben und Fremdkostenverrechnung (12.1) | M | 4 | ⬜ |
| N-01 | Finance | Tax Engine, Rechnungen, Korrekturen (14) | M | 4 | ⬜ |
| N-02 | Finance | E-Rechnung senden und empfangen, offizielle Validierung (15) | M | 4 | ⬜ |
| N-03 | Finance | offene Posten, Zahlungsabgleich, Mahnwesen, DATEV-Export (16) | M | 4 | ⬜ |
| N-04 | Finance | doppelte Buchführung, Kostenstellen, Controlling (16) | K | 5 | ⬜ |
| D-01 | Dokumente | Ticket-Anhänge mit Typprüfung und optionalem Virenscan ✅; Versionen, Aufbewahrung offen (18) | M | 2/4 | 🟡 |
| Q-01 | Betrieb | Docker-Installation und Updates mit einem Befehl, TLS, Backup und Restore, Healthchecks (3, 20) | M | 1 | 🟡 |
| Q-02 | Betrieb | Tracing, Alerting, Lasttests (20) | S | 6 | ⬜ |
| K-01 | KI | Zusammenfassung, Klassifizierung, Entwürfe, Opt-in (19) | K | 5 | ⬜ |

Q-01 ist erst vollständig, wenn Backup und Alarmierung auf einem realen Server laufen.
