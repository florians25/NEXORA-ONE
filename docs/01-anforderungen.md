# Anforderungskatalog

Quelle ist der Masterprompt vom 23.12.2026; die Nummern in Klammern sind dessen Abschnitte. Der Einzelabgleich mit Belegen steht in [13-abgleich-masterprompt.md](13-abgleich-masterprompt.md).

Priorität: **M** = Muss für den ersten produktiven Einsatz, **S** = Soll, **K** = Kann. Status: ✅ umgesetzt und automatisch getestet, 🟡 teilweise, ⬜ offen. ✅ bedeutet nicht, dass Steuer- oder Rechtsfragen freigegeben sind.

| ID | Modul | Anforderung | Prio | Phase | Status |
|---|---|---|---|---|---|
| A-01 | Admin | Mandanten, Benutzer, Rollen, Rechteprüfung serverseitig (19, 20) | M | 1 | ✅ |
| A-02 | Admin | Anmeldung mit TOTP, Sitzungen, Einladung (3) | M | 1 | ✅ |
| A-03 | Admin | Passkeys, Zwei-Faktor-Pflicht, Firmenanmeldung (3) ✅ gegen lokale Gegenstellen; echtes Entra-Verzeichnis und echte Schlüsselgeräte ungeprüft | S | 2 | 🟡 |
| A-04 | Admin | Eigene Felder, Abläufe, Genehmigungsketten (19) ✅; eigene Status nur für Tickets | S | 5 | 🟡 |
| A-05 | Admin | Eigene Rollen in der Oberfläche (19) | S | 2 | ✅ |
| C-01 | CRM | Partner, Standorte, Ansprechpartner, Nummernkreise, Historie (5) | M | 1 | ✅ |
| C-02 | CRM | Dublettenhinweis, Dublettenliste, Zusammenführen (5) | S | 1/4 | ✅ |
| C-03 | CRM | Leads, Chancen, Pipeline, Wiedervorlagen, Aktivitäten (5) | S | 4 | ✅ |
| C-04 | CRM | Import mit Probelauf für Partner, Geräte, Artikel, offene Posten, Verträge und Bestände (5, 20) | M | 2/6 | ✅ |
| C-05 | CRM | Preislisten, Steuerprofile, Segmente (5) | M | 4 | ✅ |
| U-01 | UX | Navigation, Dunkelmodus ✅; Suche über alle Bereiche ✅; Favoriten und Verlauf für alle Arten der Suche ✅ | M | 1 | ✅ |
| U-02 | UX | Filter als Lesezeichen, benannte Ansichten, wählbare Spalten, Mehrfachaktionen für Tickets ✅; übrige Listen teilweise (4) | S | 2 | 🟡 |
| U-03 | UX | Rollenarbeitsplätze, Board, Einsatzkalender ✅; Startseite nur ausblenden und umordnen (4) | S | 2–5 | 🟡 |
| S-01 | Service | Tickets mit Warteschlangen, Schlagworten, Unter-Tickets, Prioritätsmatrix, Regeln, SLA aus dem Vertrag, interne Fristen ✅ (6) | M | 2 | ✅ |
| S-02 | Service | E-Mail-to-Ticket mit sicherem Threading, OAuth 2 für Microsoft 365 und Google, Rückläufer ✅ gegen lokale Testserver; echtes Postfach offen (6, 17) | M | 2 | 🟡 |
| S-03 | Service | Wissensbasis, Servicekatalog, mehrstufige Genehmigung (6) | S | 2/5 | ✅ |
| S-04 | Service | Problem, Change, Major Incident, Statusseite, auf Wunsch öffentlich (6) | S | 5 | ✅ |
| X-01 | Assets | CMDB, Beziehungen, Auswirkung, Lizenzen, Etiketten, Kamerascan, CSV ✅; Adapter gebaut, am echten System ungeprüft (7) | M | 2 | 🟡 |
| X-02 | Assets | Seriennummern bis zum Kundengerät, IT-Inventar der Kunden mit Lebenszyklus, Übergabe und Inventur, eigene Geräte ohne Kunde (13.2) ✅ | S | 4/5 | ✅ |
| P-01 | Connect | Kundenportal mit eigenem Rollenmodell (17) | M | 2 | ✅ |
| F-01 | Field | Serviceaufträge, Disposition, Zeiten, Material, Leistungsnachweis, Terminbenachrichtigung, Arbeitszeit ✅; Fotos im Nachweis offen (8) | M | 3 | 🟡 |
| F-02 | Field | Native iOS-App: Kern und Server getestet, Oberfläche im Simulator geprüft, nicht auf Geräten (9) | M | 3 | 🟡 |
| R-01 | Maintenance | Reparatur, RMA, Wartung nach Kalender und Zähler und Grenzwert ✅; Offline-Erfassung offen (13.3) | S | 3–5 | 🟡 |
| J-01 | Projekte | Plan, Meilensteine, Budget, Abnahme, Abrechnung (10) | S | 5 | ✅ |
| E-01 | ERP | Artikel, Angebot, Auftrag, Lieferung, Belegfluss (11) | M | 4 | ✅ |
| E-02 | ERP | Einkauf, Wareneingang, Lager, Drei-Wege-Abgleich, Lieferantenanfrage mit Angebotsvergleich, Versand per E-Mail, Rahmenvereinbarung mit Abrufen, Liefermeldung durch Lieferanten ✅; Bewertung offen (13, 13.1) | S | 4 | 🟡 |
| B-01 | Billing | Verträge, Abos, idempotente Abrechnungsläufe (12) | M | 4 | ✅ |
| B-02 | Billing | Vertragsguthaben mit Aufladung durch Zahlungseingang, Fremdkosten (12.1) | M | 4 | ✅ |
| N-01 | Finance | Steuerentscheidung, Rechnungen, Korrekturen (14), Abfrage der USt-IdNr. ✅; Bauleistungen nach § 13b und fachliche Freigabe offen | M | 4 | 🟡 |
| N-02 | Finance | E-Rechnung senden und empfangen, offizielle Prüfung auch in der Docker-Installation (15) | M | 4 | ✅ |
| N-03 | Finance | Offene Posten, Zahlungsabgleich, Mahnwesen, DATEV-Export (16) ✅; Import bei DATEV und Bank ungeprüft | M | 4 | 🟡 |
| N-04 | Finance | Doppelte Buchführung, Kostenstellen, Controlling (16) ✅; Anlagen und USt-Vorbereitung ✅; Belegfoto mit Texterkennung ✅; Profitcenter, amtliche Voranmeldung und Bestandsbewertung offen | K | 5 | 🟡 |
| D-01 | Dokumente | Ablage, Fassungen, Aufbewahrung, Prüfexport, Datenschutz, Löschfrist für Mails (18) ✅; Umgang mit Personendaten im Änderungsprotokoll zu klären | M | 2/4 | 🟡 |
| Q-01 | Betrieb | Installation und Updates mit einem Befehl, TLS, Backup, Restore (3, 20); zuletzt vor den ERP-Modulen geprüft, nie auf realem Server | M | 1 | 🟡 |
| Q-02 | Betrieb | Alarmierung und Auslagerung der Sicherungen ✅ gegen lokale Ziele; Kennzahlen, Vorgangskennung und Lasttest ✅; echte Ziele ungeprüft (20) | S | 6 | 🟡 |
| K-01 | KI | Zusammenfassung, Klassifizierung, Entwürfe, Opt-in (19); nur gegen nachgestellten Dienst getestet | K | 5 | 🟡 |
