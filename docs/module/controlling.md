# Controlling und Berichte

Migration `0021_controlling.sql`, Domänenregeln `packages/domain/src/controlling.ts`, API `apps/api/src/modules/controlling/`, Oberfläche `CtlCockpit`, `CtlLines`, `CtlDetail`, `CtlRecurring`, `CtlCashflow`, `CtlUnbilled`, `CtlPlanning`, `CtlReports`, `CtlMetrics`.

**Abgrenzung:** Interne Steuerung, kein Jahresabschluss, keine Steuerunterlage und keine Liquiditätsplanung im insolvenzrechtlichen Sinn. Das Modul rechnet nur und ändert keine Belege.

## Umfang

- **Cockpit** mit Kennzahlen, Vergleich zu Vorperiode oder Vorjahr, Soll/Ist, Handlungsbedarf, Verlauf, größten Abweichungen, Kunden, Auslastung und Servicequalität.
- **Belege:** Jede Kennzahl führt zu den Einzelzeilen und weiter zum Originalbeleg. Die Summe der Zeilen ist genau die Kennzahl.
- **Details** je Kunde, Vertrag, Projekt und Person.
- **Wiederkehrender Umsatz** (MRR, ARR) mit Bewegungen, **nicht fakturierte Leistungen** mit Sprung zur Abrechnung, **Cashflow-Vorschau** mit änderbaren Annahmen.
- **Planung** je Monat, Kennzahl und Kostenstelle in Fassungen.
- **Berichte** auf festem Feldkatalog, gespeichert, geteilt, als CSV, XLSX und PDF, mit Zeitplan; Monatsübersicht als PDF.
- **Abgleich** mit den Fachmodulen in der Oberfläche.

## Kennzahlen

Jede Kennzahl hat genau eine Definition. Die Oberfläche zeigt denselben Inhalt unter „Kennzahlen erklärt“. Beträge sind netto in Euro, wenn nichts anderes steht. Fachliche Tage gelten in Europe/Berlin.

| Kennzahl | Formel | Quelle | Stichtag |
| --- | --- | --- | --- |
| Umsatz | Positionen festgeschriebener Rechnungen nach Rabatt; Korrektur und Storno mindern | `invoice` | Leistungszeitraum, taggenau verteilt, ohne Anzahlungen; oder Belegdatum einschließlich Anzahlungen |
| davon Anzahlungen | Anzahlungsrechnungen abzüglich in Schlussrechnungen verrechneter Anzahlungen | `invoice` | nur Belegdatum |
| Materialeinsatz | Ausgaben und Lieferungen zum Einstandswert, Material in Aufträgen, Projektkosten, zugeordnete Eingangsrechnungen über Waren | Lager, Aufträge, Projekte, Einkauf | Buchungstag oder Leistungszeitraum |
| Fremdkosten | Fremdleistungen aus Aufträgen, Projekten und zugeordneten Eingangsrechnungen | Aufträge, Projekte, Einkauf | Tag oder Leistungszeitraum |
| Rohertrag | Umsatz − Materialeinsatz − Fremdkosten | berechnet | wie Bestandteile |
| Personalkosten | Arbeits- und Fahrzeit für Kunden und Projekte × interner Satz, je Buchung gerundet; abgelehnte Zeiten zählen nicht | `time_entry`, `internal_rate` | Tag der Buchung |
| Deckungsbeitrag | Rohertrag − Personalkosten; Prozent bezogen auf Umsatz | berechnet | wie Bestandteile |
| Nicht zugeordnete Kosten | Eingangsrechnungen und Verbrauch ohne Kunde, Vertrag, Auftrag oder Projekt; mindern den Deckungsbeitrag nicht | Einkauf, Lager | Tag oder Leistungszeitraum |
| Interne Zeit | Zeit ohne Kunde und Projekt, in Stunden und zum internen Satz | `time_entry` | Tag der Buchung |
| Projektmarge | wie im Projektbudget | Projekte | gesamte Laufzeit |
| Vertragsmarge | wie in der Vertragsauswertung, also einschließlich noch nicht berechneter Positionen; zusätzlich nach eigener Zeit | Verträge | letzte 12 Monate |
| Fakturierbare Auslastung | abrechenbare Zeit ÷ Arbeitszeit laut Modell ohne Feiertage und Abwesenheiten | Zeiterfassung, Arbeitszeitmodelle | Zeitraum, höchstens bis heute |
| Nicht fakturierte Leistungen | offener Fakturavorrat und fällige Vertragsperioden; nicht freigegebene Zeiten nur in Stunden | Finanzen, Verträge, Zeiten | heute |
| Offene Posten | brutto nach Fälligkeit | Finanzen | heute |
| MRR, ARR | Monatswert laufender Verträge; × 12 | Verträge | Monatsende |
| Cashflow | Anfangsbestand + erwartete Ein- und Auszahlungen je Woche, brutto; jede Zeile gebucht, vereinbart oder angenommen | Finanzen, Verträge, Einkauf, `ctl_recurring_cost` | ab heute |
| Soll/Ist | freigegebene Planwerte; nur bei vollen Monaten und ohne weiteren Filter | `ctl_plan` | Kalendermonat |

Offene Posten, Projektmarge, Vertragsmarge, fällige Vertragsperioden und Servicequalität kommen unverändert aus den Auswertungen der Fachmodule. `GET /controlling/reconciliation` vergleicht die Summen mit Rechnungen, Erlöskonten, Eingangsrechnungen, Vertragsauswertung und Projektbudgets. Ein Test prüft denselben Abgleich.

## Datenmodell

| Objekt | Inhalt |
| --- | --- |
| `ctl_fact` (Sicht) | jede Erlös-, Kosten- und Zeitzeile mit Kunde, Vertrag, Projekt, Person, Kostenstelle, Artikel und Beleg; einzige Grundlage aller Summen |
| `internal_rate` (erweitert), `internal_rate_span` | Satz je Person, Rolle (Qualifikation) oder allgemein, mit Gültigkeit |
| `ctl_plan`, `ctl_plan_value` | Planfassungen; freigegebene sind unveränderlich, je Jahr ist höchstens eine aktiv |
| `ctl_settings`, `ctl_recurring_cost` | Annahmen und wiederkehrende Zahlungen der Vorschau |
| `ctl_report`, `ctl_report_schedule`, `ctl_report_recipient`, `ctl_report_file` | Berichte, Zeitpläne, Empfänger, zugestellte Dateien (90 Tage) |

Alle Tabellen haben Row Level Security, zusammengesetzte Fremdschlüssel und Audit-Trigger und stehen im Isolationstest. Kunden sehen keine Zeile. Eigener SQLSTATE: NX211 Fassung freigegeben oder archiviert.

## Rechte

| Recht | Wirkung |
| --- | --- |
| `controlling.read` | Kennzahlen, Belege, Vorschau, Berichte |
| `controlling.write` | Planwerte, Annahmen, wiederkehrende Kosten |
| `controlling.rates` | interne Kostensätze und einzeln bewertete Zeiten |
| `controlling.people` | Auswertungen je Person |

Die Inhaberrolle hat alle vier, die Buchhaltung alle außer `controlling.people`, die Prüferrolle nur `controlling.read`. Technik und Kunden haben keines.

**Auswertung je Person:** Sie kann der Mitbestimmung unterliegen (§ 87 Abs. 1 Nr. 6 BetrVG) und verarbeitet Beschäftigtendaten. Vor der Vergabe von `controlling.people` Zweck, Rechtsgrundlage und Beteiligung des Betriebsrats klären. Ohne dieses Recht erscheint nur die Teamsumme, und das erst ab einer einstellbaren Teamgröße (Vorgabe 3). Das Modul bildet keine Rangliste und speichert keine Auslastung.

## Berichte und Versand

Der Generator nimmt nur Gruppierungen, Kennzahlen und Filter aus dem Katalog an; freies SQL gibt es nicht. Geplante Berichte rechnet die Hintergrundverarbeitung ab 6 Uhr je Empfänger mit dessen aktuellen Rechten. Wer kein Recht mehr hat, erhält nichts. Die E-Mail enthält nur einen Link, keine Zahlen; der Versand folgt den Einstellungen der Kommunikation. Die Datei liegt für den Empfänger in „Berichte“ bereit. Der Export aus dem Generator verlangt eine frische Bestätigung und folgt dem Schalter für Massenexporte.

## Entscheidungen

- **Live-Rechnung statt Monatsständen.** So stimmt die Kennzahl immer mit den Belegen überein. Gespeicherte Summen lohnen sich nach der Messung erst bei deutlich größeren Mengen.
- **Teilweise aufgeteilte Eingangsrechnungen** zählen je Position genau einmal: der freigegebene Teil beim Ziel, der Rest wie eine nicht aufgeteilte Position.
- **Lagerware** wird erst bei der Ausgabe zu Kosten. Die Eingangsrechnung über Lagerware zählt nicht noch einmal, auch nicht über eine Aufteilung; der Abgleich weist sie als erklärte Differenz aus.
- **Planfassungen** statt Überschreiben: Änderungen entstehen als Kopie.
- **Sätze je Rolle** nutzen die vorhandenen Qualifikationen. Vorrang: Person, Rolle, allgemein.

## Messung

Synthetische Daten: 200.000 Zeitbuchungen, 20.000 Rechnungen mit 80.000 Positionen, 12.000 Positionen aus Eingangsrechnungen, 300 Kunden, fünf Jahre. Entwicklungsrechner unter gleichzeitiger Fremdlast, je drei Aufrufe über HTTP.

| Aufruf | Dauer |
| --- | --- |
| Cockpit, ein Monat | 2,0–2,5 s |
| Cockpit, ein Jahr | 2,8–3,5 s |
| Cockpit, fünf Jahre | 4,2–5,3 s |
| Belege, fünf Jahre | 2,7–4,0 s |
| Abgleich, fünf Jahre | 3,7–3,8 s |
| Cashflow, Auslastung, MRR, offene Leistungen | unter 0,12 s |

## Grenzen

- Steuern, Löhne und Kredite kennt die Vorschau nur als wiederkehrende Kosten.
- Skonto mindert den Umsatz nicht. Preisdifferenzen zwischen Wareneingang und Rechnung fehlen im Materialeinsatz.
- Bei Kleinunternehmern zählt nicht abziehbare Vorsteuer nicht zu den Kosten.
- Mehrfach stornierte Leistungen aus Zeiten können die Vertragszuordnung verlieren. Lieferungen aus Kundenaufträgen zählen nicht als Projekterlös.
- Ist eine Auftragsposition mit Kosten erfasst und zusätzlich die Eingangsrechnung zugeordnet, zählt beides, wie im Projektmodul.
- Qualifikationen haben keinen Beginn; ein Satz je Rolle gilt daher auch für frühere Zeiten seit seinem Gültigkeitsdatum.
- Arbeitszeitmodelle kennen Pausen nur als Lücke. Ohne Lücke fällt die Auslastung zu niedrig aus. Ausgeschiedene Personen fehlen in der Arbeitszeit.
- Aus der Summe einer einzelnen Buchung lässt sich auch ohne `controlling.rates` ein Satz ableiten, wenn ein Filter nur diese Buchung trifft.
- Nicht enthalten: Prognose aus Verkaufschancen, Deckungsbeitragsstufen, Umlagen, Konsolidierung über Mandanten, Versand an externe Empfänger.
