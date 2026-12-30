# Abgleich mit dem Masterprompt

Stand 24.12.2026, Codestand `ac877b0`. Geprüft wurde durch Lesen von Migrationen, Code und Tests, stichprobenartig je Forderung. **Für diesen Abgleich lief kein Test.** Ergebnisse der letzten Läufe stehen in [STATUS.md](../STATUS.md).

| Stand | Bedeutung |
|---|---|
| erfüllt | im Code vorhanden und in mindestens einem automatischen Test enthalten, sofern nicht anders vermerkt |
| teilweise | nutzbar, aber die Forderung ist nicht vollständig abgedeckt |
| fehlt | kein Code gefunden |
| blockiert | braucht Zugang, Gerät, Freigabe oder Vertrag von außen |

Pfade ohne Verzeichnis: Tests `*.test.ts` in `apps/api/test` oder `packages/domain/test`, Browser-Tests `*.spec.ts` in `tests/e2e`, Migrationen in `apps/api/migrations`. „Module“ meint `apps/api/src/modules`.

## 1 Auftrag, 2 Zielprozess

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Durchgängiger Prozess Lead bis Reporting, eigene Identität, für kleine Betriebe | erfüllt | Alle Stationen sind vorhanden. Angebot bis bezahlte Rechnung (`scenario.test.ts`) und Portal-Ticket über mobilen Einsatz bis zur bezahlten Rechnung (`journey.test.ts`) laufen je als ein Test. |
| Ticket ohne Angebot, Vertrag oder Pauschale verändert den Ablauf | erfüllt | Module `contracts/settle.ts`, `contracts.test.ts` |
| Belegfluss mit Vorgänger, Nachfolger, Teilmengen | erfüllt | `document_flow` (0009), `document-flow.ts`, `erp.test.ts` |
| Keine doppelte Dateneingabe | teilweise | Zahlung, Vertragsguthaben, Kostenaufteilung, Lieferung und Gerät und Lieferantenanfrage sind verbunden. |
| Mandant, Kunde, Standort, externe Benutzer getrennt | erfüllt | Row Level Security, `isolation.test.ts`, `idor.test.ts` |

## 3 Technologiestack

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| OpenUI5, TypeScript, XML Views, eigenes Portal | erfüllt, Portal abweichend | `apps/web` mit OpenUI5; `apps/portal` auf Wunsch des Betreibers mit React und IBM Carbon ([ADR 0008](adr/0008-carbon-im-kundenportal.md)) |
| Modularer Monolith, OData V4 mit Filter, Paging, Sortierung, Expand, ETag | erfüllt | eigene OData-Schicht ([ADR 0002](adr/0002-odata.md)), `odata.test.ts`; nicht Unterstütztes ergibt 501 |
| PostgreSQL, Migrationen, RLS, exakte Dezimalwerte, S3 | erfüllt | S3-Tests werden ohne Testspeicher übersprungen (`storage.test.ts`) |
| Native iOS-App | teilweise | siehe Abschnitt 9 |
| OIDC, PKCE, MFA, Passkeys, Entra ID | teilweise | umgesetzt und gegen lokale Gegenstellen getestet (`security.test.ts`, `sso.test.ts`); echtes Entra-Verzeichnis und echte Schlüsselgeräte ungeprüft (blockiert) |
| Docker Compose, TLS, Healthchecks, CI/CD | teilweise | `infra/`, `./nexora`, `install.sh` für Debian und Ubuntu mit Assistent und Wartungsseite; Prüfung, Tests und Installationstest laufen auf GitHub grün. Der Release-Workflow (Abbilder, arm64) lief noch nie |
| Monitoring | teilweise | Kennzahlen für Prometheus, Vorgangskennung, Störungsmeldungen, Seite „Systemzustand“ (`observability.ts`, [Betrieb](module/betrieb.md)); mit keinem echten Prometheus geprüft |
| Monorepo, ADRs, gepinnte Versionen | erfüllt | `docs/adr`, `package-lock.json` |

## 4 Web-UX

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Navigation, Dunkelmodus, Benachrichtigungen, gespeicherte Ansichten, Spaltenwahl, Kalender, Board, Tastatur, Deutsch und Englisch | erfüllt | `app.spec.ts`, `workspaces.spec.ts`, `i18n.test.ts` |
| Globale Suche | erfüllt | 17 Arten je nach Recht, `modules/search.ts`, `search.test.ts` |
| Favoriten, zuletzt geöffnet | erfüllt | Stern auf jeder Detailseite der 14 Arten mit eigener Seite, Startseite zeigt Favoriten und Verlauf (`user_shortcut`, `search.test.ts`) |
| Konfigurierbare Dashboards | teilweise | Bereiche ausblenden und umordnen, keine eigenen Kacheln |
| Mehrfachaktionen, personalisierte Spalten überall | teilweise | bei Tickets, Inventar, Artikeln, Wiedervorlagen, Projekten und Verträgen auch für alle Treffer (`team-targets.spec.ts`), sonst nicht in jeder Liste |
| WCAG 2.2 AA | teilweise | axe hell und dunkel in Browser-Tests, begründete Ausnahmen; kein Test mit Vorleseprogramm, Safari oder Firefox |

## 5 CRM

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Partner, Kontakte, Standorte, Kundenakte, Leads, Pipeline, Wiedervorlagen, Segmente, Preislisten, Nummernkreise, Geschäftsjahr, Kostenstellen | erfüllt | 0001, 0009, 0010; `sales.test.ts`, `workspaces.test.ts` |
| Dubletten | erfüllt | Hinweis beim Anlegen, Dublettenliste, Zusammenführen mit Vorschau, `partner-merge.test.ts`; nicht rückgängig zu machen |
| Import und Export | erfüllt | CSV mit Probelauf für Partner, Geräte und Artikel; seit 26.12.2026 auch offene Posten, Verträge und Bestände (0051, `takeover.test.ts`) |
| USt-IdNr. | manuell | Ergebnis der Prüfung trägt ein Mensch ein; Formatprüfung und Abfrage beim BZSt auf Wunsch entfernt |

## 6 ITSM

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Incident, Request, Problem, Known Error, Major Incident, Change mit Risiko, Kalender, Wartungsfenster, Rückfallplan, Review | erfüllt | 0002, 0014; `tickets.test.ts`, `itsm.test.ts` |
| Tickets: Prioritätsmatrix, Queue, Tags, Checklisten, Unter-Tickets, Duplikate, Beziehungen, Audit | erfüllt | `itsm.test.ts` |
| Servicekatalog, Formulare, Fulfillment, Genehmigungsketten | erfüllt | 0006, 0019; `knowledge.test.ts`, `workflow.test.ts` |
| Wissensbasis | erfüllt | mit Tabellen, Bildern, Dateien und häufigen Fragen (0075, 0080; `knowledge.test.ts`, `mail-and-faq.spec.ts`) |
| Telefonannahme, Rückrufe, Schnellvorlagen, Beobachter | erfüllt | `desk.test.ts`, `desk.spec.ts`; Telefonanlage über allgemeine Schnittstelle (`telephony.test.ts`, `telephony.spec.ts`), nicht mit einer echten Anlage geprüft |
| E-Mail zu Ticket, Webhooks | teilweise | sicheres Threading, signierter Eingang, OAuth 2 und Rückläufer gegen lokale Ersatzserver getestet; kein echtes Postfach angebunden |
| SLA mit Geschäftszeit, Feiertagen, Pausen, Eskalation, DST | erfüllt | `modules/sla.ts`, `packages/domain/test/tickets.test.ts` |
| SLA mit Vertragsbezug | erfüllt | `modules/sla.ts`, Test „SLA aus dem Vertrag“ in `apps/api/test/contracts.test.ts` |
| OLA | erfüllt | Übernahme- und Erledigungsfrist je Warteschlange, Priorität und Geschäftszeit des Teams, Hinweis auch per E-Mail (`ola_clock`, 0062, 0081, `team-targets.test.ts`) |
| Service Map, Statusseite, Ankündigungen, Zufriedenheit, Qualitätsberichte | erfüllt | Statusseite auf Wunsch öffentlich, Meldungen auf Wunsch per E-Mail; echter Versand ungeprüft |

## 7 CMDB und Lizenzen

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| CI-Arten, Beziehungen, Auswirkung, Vorlagen, Lizenzen, Ablaufwarnungen, Tresor-Verweis statt Passwort, CSV-Import | erfüllt | 0003, 0014; `cmdb.test.ts`, `itsm.test.ts`, `import.test.ts` |
| Lebenszyklus, Besitzer, Zuständigkeit | erfüllt | sieben Zustände mit Verlauf, Eigentumsart, Benutzer und zuständige Person (0026), `inventory.test.ts` |
| QR- und Barcode-Erfassung | erfüllt | Etiketten mit QR- und Strichcode für Reparaturen, Geräte, Seriennummern und Artikel, Suche per Handscanner (`modules/labels.ts`); Kamerascan in App und Web (`camera.spec.ts`, nachgestellte Kamera), auf echten Telefonen ungeprüft |
| Adapter RMM, MDM, Microsoft 365, Monitoring | teilweise | Eingang für Alertmanager, Grafana und Uptime Kuma, Geräteabgleich über JSON-Liste und Microsoft 365 (`adapter.test.ts`, `adapter.spec.ts`); nur gegen Ersatzserver geprüft |

## 8 Serviceaufträge und Field Service

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Auftragsarten, Aufgaben, Qualifikation, Disposition, Konflikte, Auslastung, Material, Spesen, Leistungsnachweis mit Prüfsumme | erfüllt | 0007, 0011; `orders.test.ts`, `time.test.ts`, `supply.test.ts` |
| Kunde und Team über Termine benachrichtigen | erfüllt | `modules/communication/notices.ts`, `notices.test.ts` |
| Kalenderexport | erfüllt | ICS-Datei und Abo (`field-service.test.ts`); mit keinem echten Kalenderprogramm geprüft |
| Fotos, Vorher und Nachher | erfüllt | Web und App, gekennzeichnet im Leistungsnachweis (0071; `field-service.test.ts`, `field-service.spec.ts`) |
| Karten und Routen (optional) | teilweise | Navigationslink in der App, im Web nichts |
| Wiederkehrende Aufträge | erfüllt | über Wartungspläne für jede Auftragsart (`field-service.test.ts`) |

## 9 iOS-App

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Fachkern: Warteschlange, Idempotenz, ETags, Konflikte, Timer, verschlüsselte Ablage | erfüllt | `apps/ios/Core`, unter Linux getestet; Serverseite `mobile.test.ts` |
| Oberfläche: Mein Tag, Timer, Material, Scan, Fotos, Unterschrift | teilweise | mit Xcode gebaut und im Simulator durchgespielt; auf keinem Gerät gelaufen, Kamera-Scan ungeprüft |
| Reparatur und Kommissionierung in der App | erfüllt | auch ohne Verbindung (`WorkshopTests.swift`, `PickingTests.swift`, `mobile.test.ts`, `supply.test.ts`); Kamera nicht mit echtem Gerät geprüft |
| Push | teilweise | Server getestet mit nachgestellter Gegenstelle; mit Apple ungeprüft, keine Termin-Mitteilung |
| Versandbestätigung des Leistungsnachweises | erfüllt | Versand per E-Mail mit Zustellstand in Web und App; echter Versand nach Einrichtung des Postausgangs |
| Signierung, TestFlight | blockiert | macOS, Xcode und Apple-Entwicklerkonto nötig |

## 10 Projekte und Zeiten

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Strukturplan, Meilensteine, Abhängigkeiten, Budget, Festpreis und Aufwand, Risiken, Änderungen, Abnahme | erfüllt | 0018; `projects.test.ts` |
| Zeiten mit Freigabe, Korrektur, Rundung, Mindestzeit, Zuschlägen, Sätzen, Kontingent; Rohzeit bleibt | erfüllt | `time.test.ts`, `contracts.test.ts` |
| Export der Zeiten | erfüllt | CSV aus „Zeiten“ (`field-service.test.ts`) und Controlling-Berichte |
| Persönliche Arbeitszeit getrennt von Abrechnung, Arbeitsrecht | teilweise | Kommen, Gehen, Pausen, Hinweise zu Höchstarbeitszeit, Ruhezeit und Pausen, Stundenkonto mit Übertrag, Monatsabschluss ([Modul](module/arbeitszeit.md)); Grenzwerte rechtlich ungeprüft |
| Basisplan zum Vergleich | erfüllt | Planstände mit Vergleich in Balkenplan und Tabelle (0076; `projects.test.ts`) |

## 11 Vertrieb und Fakturierung

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Artikel, Staffeln, Kundenpreise, Bundles, Angebotsversionen, Optionen, Annahme im Portal, Auftrag, Freigabe | erfüllt | 0009, 0010; `sales.test.ts` |
| Rechnungsarten, Abschlag, Teil, Schluss, Korrektur, Storno; keine Doppelfakturierung | erfüllt | 0012, eindeutige Schlüssel in `billable_item`; `finance.test.ts` |
| Rechtliche Gutschrift durch Leistungsempfänger | fehlt | wird nicht mit der Korrektur vermischt, aber auch nicht angeboten |
| PDF- und E-Mail-Vorlagen | teilweise | E-Mail-Vorlagen änderbar; PDF-Aufbau ist fest |
| Versand | teilweise | Angebote und Rechnungen per E-Mail; keine Anbindung an Versanddienste |

## 12 Verträge und Abrechnung

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Vertragsarten, Laufzeit, Verlängerung, Versionen, Mengenwechsel, Pause, Kündigung, Intervalle, Anteilsregel | erfüllt | 0013; `contracts.test.ts` |
| Lauf mit Vorschau, Freigabe, Wiederholung ohne Doppel | erfüllt | `contracts/billing.ts`, Test „Unterbrochener Job mit Retry“ |
| Deckung am Ticket, MRR/ARR, Kündigungsquote, Marge, Warnungen | erfüllt | `contracts/settle.ts`, `contracts/analytics.ts` |
| Überweisung, SEPA-Dateien, Rücklastschrift, Teilzahlung, Erstattung | erfüllt | `finance/payments.ts`; Datei nie bei einer Bank eingereicht |
| Zahlungsdienstleister (optional) | fehlt | keine Anbindung |
| Verbraucherabos | teilweise | Hinweise nach § 309 Nr. 9 und § 312k BGB; kein Onlineabschluss, daher keine Kündigungsschaltfläche; Rechtsprüfung offen |

### 12.1 Guthaben und Fremdkosten

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Unveränderliches Journal, Reservierung, Verbrauch, Verfall nur nach Klausel, Storno, Sperren | erfüllt | `contract_entry`, Test „Konkurrierende Buchungen“ |
| Alle 14 genannten Akzeptanzfälle | erfüllt | je ein Test in `contracts.test.ts` |
| Zahlungseingang speist das Vertragskonto, Abstimmung mit Finanzjournal | teilweise | **keine Verbindung.** Einzahlungen werden beantragt und freigegeben; Auswertung listet nicht verknüpfte Zahlungen (`contracts/analytics.ts`) |
| Aufteilung auf Kunde, Vertrag, Auftrag, Gerät, Kostenstelle | teilweise | Projekt ist kein Ziel der Aufteilung (`cost_allocation_line`); Projektkosten laufen getrennt über `project_cost` |
| Vorschläge aus Anbieter-, RMM- oder Clouddaten | teilweise | nur aus wiederkehrenden Eingangsrechnungen |
| Portal: Guthaben, Verbrauch, Verlängerung | erfüllt | Verlängern und Auffüllen als Anfrage, `contracts.test.ts` |
| Open-Book-Modell | fehlt | Einkaufspreise sind für Kunden immer verborgen |
| Steuerliche Kontierung freigegeben | blockiert | Steuerberatung |

## 13 Einkauf, Lager, Lebenszyklus

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Bedarf, Bestellung, Genehmigung, Bestätigung, Teil- und Überlieferung, Direktlieferung | erfüllt | 0011; `supply.test.ts` |
| Lieferantenanfrage, Angebotsvergleich | erfüllt | siehe [Einkauf und Lager](module/einkauf-und-lager.md) |
| Abrufbestellung | umgesetzt | Rahmenvereinbarung mit Mengen, Preisen und Laufzeit; Abrufe verringern die offene Menge; [Modul](module/einkauf-und-lager.md) |
| Bestellung an den Lieferanten senden | erfüllt | PDF per E-Mail mit Nachweis am Beleg; echter Versand nach Einrichtung des Postausgangs |
| Wareneingang mit Qualität, Quarantäne, Serien, Chargen | erfüllt | `supply.test.ts` |
| Lagerorte, Technikerlager, Transit, Fremdeigentum, Inventur, Gegenbuchung, kein Minusbestand | erfüllt | `stock_movement`, `supply.test.ts` |
| Pick, Pack, Lieferung, Übergabenachweis | erfüllt | auch ohne vorherigen Kundenauftrag (0072) |
| Drei-Wege-Abgleich mit Teilrechnungen, Fracht, Gutschrift | erfüllt | `packages/domain/test/supply.test.ts` |
| Bestandsbewertung | fehlt | laut Auftrag erst nach fachlicher Entscheidung; diese steht aus |

### 13.2 Seriennummern und Assets

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Serien eindeutig, weitergegeben, Kundengerät aus Lieferung, Austausch ohne Überschreiben | erfüllt | `stock_serial`, `serial_asset`; `supply.test.ts`, `repair.test.ts` |
| Leihgerät, Rückgabe, protokollierte Datenlöschung | erfüllt | `repair_loan`, `repair_erasure`; `repair.test.ts` |
| Eigene Betriebsmittel, Leasing, Miete | erfüllt | Kauf, Leasing, Miete und Leihgerät beim Kunden, eigene Geräte ohne Kunden; keine Inventur eigener Geräte |
| Komponenten mit Ein- und Ausbaudatum | teilweise | Altteile und Neuteile je Reparatur, kein Baum aller verbauten Teile |

### 13.3 Werkstatt und Wartung

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Annahme, Diagnose, Voranschlag, Freigabe, Teile, Tausch, RMA, Prüfung, Übergabe | erfüllt | 0017; `repair.test.ts` |
| Wartung nach Kalender und Zähler, idempotente Aufträge, Reservierung, Eskalation, Protokoll | erfüllt | `repair/maintenance.ts`, `repair.test.ts` |
| Qualifikation, Wartungsfenster und SLA je Plan | teilweise | Checkliste, Teile und nötige Qualifikation je Plan (`0062`, Anzeige in der Planliste) ja |
| Zustandsbasierte Wartung | teilweise | Auslöser bei Grenzwert, Messwerte von Hand oder über die Schnittstelle; kein echtes Messgerät geprüft |
| Berichte | erfüllt | Durchlaufzeit, Erstlösung, Garantiequote, Kosten, Ausfallzeit je Wartungsplan (0075; `repair.test.ts`) |
| Benachrichtigung des Kunden | erfüllt | Portal und E-Mail bei Voranschlag, Abholbereitschaft und Rückgabe (`notices.test.ts`) |
| Reparatur offline in der App | fehlt | siehe Abschnitt 9 |

## 14 Steuerlogik

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Datierte Regeln, dokumentierte Entscheidung, Unklares sperrt | erfüllt | `packages/domain/src/tax-decision.ts`; `finance.test.ts` |
| 19/7 %, § 19, EU, Drittland, Rundung, Rabatte, Schlussrechnung, lückenlose Nummern | erfüllt | `finance.test.ts` (API und Fachlogik) |
| § 13b vollständig | teilweise | Nr. 10 (Geräte ab 5.000 €) als Regel; Bauleistungen (Nr. 4) am Artikel gekennzeichnet und zur Entscheidung vorgelegt. Eingangsseite: EU-Leistung, EU-Ware, Drittland und Inland mit 19 % nach Freigabe; 7 % und Anzahlungen fehlen. |
| OSS | fehlt | Fälle werden gesperrt statt berechnet; nur bei Bedarf nötig |
| Freigabe, amtlicher Text geprüft | blockiert | Steuerberatung; Quellen bisher nur sekundär geprüft. Auf Weisung des Betreibers sperrt die Anwendung das Festschreiben seit dem 30.12.2026 nicht mehr. |

## 15 E-Rechnung

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Erzeugung XRechnung (CII) und ZUGFeRD (PDF/A-3) | erfüllt | `packages/domain/src/einvoice.ts`; am 23.12.2026 13 eigene Fälle mit KoSIT und veraPDF geprüft, siehe [Finanzen](module/finanzen.md) |
| UBL | erfüllt | wird gelesen und als XRechnung UBL 2.1 erzeugt; `packages/domain/src/einvoice.ts`, 12 eigene Fälle am 28.12.2026 mit KoSIT geprüft |
| Offizielle Prüfung im Betrieb | erfüllt | im Docker-Abbild enthalten; `infra/test/einvoice-probe.mjs` prüft das im Installationstest |
| Empfang per Upload und E-Mail, Schutz gegen XXE, Dubletten, Übernahme | erfüllt | auf Wunsch automatisch aus dem Postfach in den Eingang, Übernahme immer durch eine Person (`mail-and-faq.test.ts`); mit echtem Postfach ungeprüft |
| Versand per E-Mail, Wiederholung, Archiv | erfüllt | `finance.test.ts`; Rückläufer am Beleg (`mailbox.test.ts`) |
| Peppol (optional) | fehlt | braucht zudem einen Zugangsanbieter |

## 16 Finanzen

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Offene Posten, Skonto, CAMT/CSV, Zuordnung, Mahnwesen mit Sperre und Freigabe | erfüllt | `finance.test.ts` |
| Doppelte Buchführung, Perioden, SKR03/04, Storno, Kostenstellen | erfüllt | `finance/ledger.ts`, `finance.test.ts` |
| Profitcenter | fehlt | kein Datenmodell |
| UStVA, Anlagen und Abschreibung, Abschluss | fehlt | erst nach Klärung der Unternehmensform |
| DATEV-Export | teilweise | Datei erzeugt und getestet; Import bei DATEV ungeprüft (blockiert) |
| Controlling mit Rückweg zum Beleg, Cashflow, Auslastung | erfüllt | 0021; `controlling.test.ts` |

## 17 Portal und Kommunikation

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Fünf Rollen, alle genannten Funktionen, keine internen Angaben | erfüllt | `apps/portal`; `portal.test.ts`, `portal.spec.ts`. Listen enden ohne Hinweis bei 200 bis 500 Einträgen. |
| Benachrichtigungszentrum, Präferenzen, Vorlagen, signierte Webhooks | erfüllt | `communication.test.ts`, `workflow.test.ts` |
| Schutz vor Versand aus Testsystemen | erfüllt | `communication.test.ts` |
| Microsoft-365-Integration | teilweise | Postfach mit OAuth 2 gegen Ersatzserver getestet; ein Test mit echtem Konto fehlt |
| Passwort vergessen per E-Mail | erfüllt | `auth.ts` (`/auth/forgot`), `communication.test.ts`; braucht eingerichteten Versand, sonst Link über Verwalter |

## 18 Dokumente, GoBD, DSGVO

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Versionen, Volltext, Fristen, Sperren, Löschlauf, Hashkette, Prüfexport, Entwurf der Verfahrensdokumentation | erfüllt | 0020; `documents.test.ts` |
| Auskunft, Löschung, Vorfall, Verzeichnis, Auftragsverarbeiter | erfüllt | `documents.test.ts` |
| Texterkennung für Scans | erfüllt | gescannte PDF und Fotos auf dem eigenen Server, höchstens 10 Seiten, keine Handschrift (`documents.test.ts`) |
| Virenprüfung | teilweise | nur mit eingerichtetem ClamAV; sonst sind Dateien ungeprüft abrufbar |
| Löschkonzept für Änderungsprotokoll, Mails und Sicherungen | teilweise | Protokoll und Postfachablage ohne Frist; nach einem Restore müssen Löschungen von Hand wiederholt werden |
| Extern unveränderbare Ablage | teilweise | Prüfsummen in derselben Datenbank, keine automatische Verankerung außerhalb |
| Rechtliche Freigabe, AV-Verträge | blockiert | Rechts- und Steuerberatung, Hoster |

## 19 Abläufe und Verwaltung

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Versionierte Abläufe, Testmodus, Genehmigungsketten, Fehlerliste, Funktionsschalter, eigene Rollen | erfüllt | 0016, 0019; `workflow.test.ts`, `security.test.ts` |
| Eigene Felder | erfüllt | Filter in allen Listen der sieben Arten (`workflow.test.ts`, `shortcuts.spec.ts`) |
| Konfigurierbare Statusmodelle | teilweise | eigene Status für Tickets unterhalb der festen; Übergänge und andere Vorgänge sind im Code festgelegt |
| Benutzergruppen | teilweise | Warteschlangen und Rollen, keine freien Gruppen |
| KI-Hilfe mit Opt-in, Quellen, menschlicher Kontrolle | teilweise | nur gegen nachgestellten Dienst getestet (`workflow.test.ts`); echter Zugang fehlt |

## 20 Nichtfunktionales

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Schutz gegen IDOR, SQLi, XSS, CSRF, SSRF, XXE, Brute Force; Rate Limits, CSP, Verschlüsselung | erfüllt | [Threat Model](08-threat-model.md) mit Testverweisen |
| SBOM, Abhängigkeitsprüfung, Lizenzscan | erfüllt | im CI-Workflow (`npm audit`, `npm run licenses`); Entwicklungswerkzeug `@sapui5/types` unter SAP-Lizenz als Ausnahme, rechtlich nicht bewertet |
| Tracing, Alarmierung | teilweise | Störungsmeldung über Glocke, E-Mail und Webhook; Vorgangskennung in Logs und Webhooks, Kennzahlen im Prometheus-Format; kein OpenTelemetry-Export, kein echter Prometheus geprüft |
| Übersicht der Hintergrundaufträge mit Wiederholung | erfüllt | `communication/jobs.ts`, `communication.test.ts`; ohne Meldung nach außen |
| Tägliche verschlüsselte Sicherung, Restore, Runbook | teilweise | `infra/backup.sh`, [Betrieb](12-betrieb.md); keine Auslagerung. Bei S3 sind Anhänge nicht enthalten. |
| Import mit Probelauf und Fehlerbericht | erfüllt | CSV; JSON seit 26.12.2026 für offene Posten, Verträge und Bestände |
| Last | teilweise | `infra/test/load.mjs`, 20 000 Tickets: Grenzwerte bei 20 gleichzeitigen Benutzern eingehalten, bei 100 überschritten ([Betrieb](12-betrieb.md)) |

## 21 Vorgehen, 22 Abnahme, 23 Referenzen, 24 Start

| Forderung | Stand | Beleg oder Lücke |
|---|---|---|
| Geforderte Dokumente, CLAUDE.md, STATUS.md | erfüllt | `docs/`; einige Moduldokumente nennen inzwischen gelöste Lücken |
| Zwei Mandanten, zwei Kunden, direkte API | erfüllt | `isolation.test.ts`, `idor.test.ts` |
| Portal-Ticket bis fakturierte Rechnung mit Offline-Timer | erfüllt | `journey.test.ts` und `journey.spec.ts`, Zeiten und Material über die Schnittstelle der App |
| Angebot, Teilrechnung, Schlussrechnung, Korrektur | erfüllt | `scenario.test.ts`, `finance.test.ts` |
| Abo, Vorauszahlung, Fremdkosten | erfüllt | `contracts.test.ts` |
| Beschaffung bis Asset, Reparatur, Wartung | erfüllt | `supply.test.ts`, `repair.test.ts` |
| Steuerfälle, offizielle E-Rechnungsprüfung | teilweise | Tests vorhanden, fachliche Freigabe offen |
| Rücklastschrift, Mahnsperre, SLA mit DST, Offline-Konflikt | erfüllt | `finance.test.ts`, `mobile.test.ts`, `packages/domain/test/tickets.test.ts` |
| Wiederherstellung aus Backup | teilweise | im Docker-Installationstest, zuletzt vor den ERP-Modulen gelaufen |
| XCTest | blockiert | Kerntests laufen unter Linux, Oberfläche braucht macOS |
| Offizielle Referenzen prüfen | teilweise | amtliche Seiten waren nicht abrufbar; [Compliance-Matrix](07-compliance-matrix.md) kennzeichnet das |

## Die 20 wichtigsten Lücken

Reihenfolge nach Nutzen für den ersten echten Betrieb. Größe: klein = eng begrenzte Änderung, mittel = mehrere Schichten samt Oberfläche und Tests, groß = eigenes Teilmodul. Punkte, die nur außerhalb des Repositorys lösbar sind, stehen darunter.

| Nr. | Lücke | Abschnitt | Größe |
|---|---|---|---|
| 1 | ~~SLA des Vertrags in der Fristberechnung anwenden~~ erledigt | 6, 12 | klein |
| 2 | ~~Bauleistungen nach § 13b zur Prüfung vorlegen~~ erledigt; Regel fachlich klären | 14 | klein |
| 3 | ~~Offizielle E-Rechnungsprüfung in der Docker-Installation lauffähig machen~~ erledigt | 15 | mittel |
| 4 | ~~Zahlungseingang mit dem Vertragsguthaben verbinden~~ erledigt | 12.1 | mittel |
| 5 | Docker-Installation, Update und Restore mit allen Modulen erneut prüfen, CI in Betrieb nehmen | 3, 20 | mittel |
| 6 | ~~Alarmierung bei Ausfall, Fehlern und fehlender Sicherung; Sicherung automatisch auslagern~~ erledigt | 20 | mittel |
| 7 | ~~Durchgehender Test vom Portal-Ticket bis zur fakturierten Rechnung~~ erledigt | 22 | mittel |
| 8 | ~~Kunden und Team über Termine, Voranschläge und Fertigmeldung benachrichtigen~~ erledigt | 8, 13.3 | mittel |
| 9 | ~~OAuth 2 für Microsoft 365 und Google, Rückläufer auswerten~~ erledigt; Prüfung mit echtem Konto offen | 6, 17 | mittel |
| 10 | ~~Globale Suche; Favoriten für alle wichtigen Objekte~~ erledigt | 4 | mittel |
| 11 | ~~Löschfristen für Mails, Löschungen nach Restore wiederholen~~ erledigt; Personendaten im Änderungsprotokoll zu klären | 18 | mittel |
| 12 | ➖ USt-IdNr. beim BZSt abfragen: gebaut und auf Wunsch wieder entfernt | 5, 14 | mittel |
| 13 | ✅ Import von Altdaten: offene Posten, Verträge, Bestände (seit 26.12.2026) | 5, 20 | mittel |
| 14 | ✅ Arbeitszeit getrennt erfassen, Ruhe- und Höchstzeiten prüfen | 10 | groß |
| 15 | ~~Geschäftspartner zusammenführen~~ erledigt | 5 | groß |
| 16 | ✅ Eigene Betriebsmittel ohne Kunden; Lebenszyklus und Erinnerungen beim Kunden erledigt | 13.2 | mittel |
| 17 | ~~Lieferantenanfrage und Angebotsvergleich; Bestellung per E-Mail~~ erledigt | 13 | mittel |
| 18 | ~~Kamerascan im Web~~ erledigt, auf echten Telefonen ungeprüft; ~~Reparatur und Kommissionierung in App und Warteschlange~~ erledigt | 9, 13.3 | groß |
| 19 | ~~Adapter für Überwachung und Microsoft 365, zustandsbasierte Wartung~~ gebaut, Prüfung am echten System offen | 7, 13.3 | klein |
| 20 | ~~Lasttest, Tracing und Betriebskennzahlen~~ erledigt | 20 | – |

**Nur außerhalb lösbar:** Freigabe durch Steuerberatung, Rechtsprüfung (Verbraucher, Datenschutz, Arbeitsrecht), Bau und Test der App mit Xcode und Apple-Konto, Probeimport bei DATEV und Bank, echtes Postfach und Entra-Verzeichnis, Server mit Domain und AV-Vertrag, externer Sicherheitstest.
