# Controlling und Berichte

Migrationen `0021_controlling.sql`, `0037_controlling_plus.sql`, `0059_controlling_costs.sql` und `0060_controlling_speed.sql`, Domänenregeln `packages/domain/src/controlling.ts` und `controlling-plus.ts`, API `apps/api/src/modules/controlling/`, Oberfläche `CtlCockpit`, `CtlLines`, `CtlDetail`, `CtlRecurring`, `CtlCashflow`, `CtlUnbilled`, `CtlPlanning`, `CtlReports`, `CtlMetrics`, `CtlResult`, `CtlCenters`, `CtlCenter`, `CtlAllocations`, `CtlForecast`, `CtlAbc`, `CtlRates`. Die Zahlentabellen mit fester erster Spalte zeichnet das eigene Control `Matrix`.

**Abgrenzung:** Interne Steuerung, kein Jahresabschluss, keine Steuerunterlage und keine Liquiditätsplanung im insolvenzrechtlichen Sinn. Das Modul rechnet nur und ändert keine Belege.

## Umfang

- **Cockpit** mit Kennzahlen, Vergleich zu Vorperiode oder Vorjahr, Soll/Ist, Handlungsbedarf, Verlauf, größten Abweichungen, Kunden, Auslastung und Servicequalität.
- **Belege:** Jede Kennzahl führt zu den Einzelzeilen und weiter zum Originalbeleg. Die Summe der Zeilen ist genau die Kennzahl.
- **Details** je Kunde, Vertrag, Projekt und Person.
- **Wiederkehrender Umsatz** (MRR, ARR) mit Bewegungen, **nicht fakturierte Leistungen** mit Sprung zur Abrechnung, **Cashflow-Vorschau** mit änderbaren Annahmen.
- **Ergebnisrechnung** als Matrix mit Deckungsbeitrag I bis III; Spalten nach Monat, Kunde, Vertrag, Projekt, Kostenstelle, Artikelgruppe oder Artikel, mit Summe, Anteil am Umsatz, Vergleich und Plan. Zahlen mit Belegen führen zu ihnen. Export als CSV und XLSX.
- **Kostenstellen** mit Hierarchie, Art, verantwortlicher Person und Gültigkeit; Kostenstellenblatt mit Ist, Plan und Abweichung für Monat und Jahr.
- **Umlagen** nach festen Prozenten, Umsatz, Stunden oder statistischer Kennzahl; Vorschau, festgeschriebener Lauf je Monat, Storno; Betriebsabrechnungsbogen mit Export. Der Reiter „Plan“ rechnet dieselben Zyklen auf den freigegebenen Jahresplan.
- **Prognose** von Umsatz, Kosten und Ergebnis je Monat gegen Plan mit drei Szenarien, dazu laufende Projekte bis Projektende. Jede Zeile nennt Quelle, Beleg und ob sie gebucht, vereinbart oder angenommen ist.
- **ABC-Analyse** für Kunden und Artikel mit einstellbaren Grenzen und Konzentrationsrisiko.
- **Stundensatz-Kalkulation** mit gespeicherten Schemata, Rechenweg und Vergleich zum internen Satz.
- **Planung** je Monat, Kennzahl und Kostenstelle in Fassungen.
- **Startseite** beantwortet vier Fragen mit je einem Betrag und dem Weg zu den Einzelheiten: verdient (Deckungsbeitrag im Zeitraum), nicht berechnet (Fakturavorrat und fällige Vertragsperioden), nicht bezahlt (offene Forderungen, brutto) und was kommt (Eingänge laut Cashflow-Vorschau).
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
| Deckungsbeitrag I | Umsatz − Materialeinsatz − Fremdkosten, gleich Rohertrag | berechnet | wie Bestandteile |
| Deckungsbeitrag II | Deckungsbeitrag I − Personalkosten, gleich Deckungsbeitrag im Cockpit | berechnet | wie Bestandteile |
| Umlage | erhaltene − abgegebene Beträge festgeschriebener Läufe; über alle Kostenstellen null | `ctl_alloc_line` | ganze Monate, Leistungszeitraum |
| Deckungsbeitrag III | Deckungsbeitrag II − nicht zugeordnete Kosten − interne Zeit − Umlage. Nach Kunde, Vertrag, Projekt und Artikel sind die Gemeinkosten nach Umsatz oder Kundenzeit centgenau verteilt oder bleiben auf Wunsch unverteilt | berechnet | wie Bestandteile |
| Plankosten einer Kostenstelle | Planwerte für Material, Fremdkosten, Personal, Gemeinkosten und interne Zeit | `ctl_plan` | Kalendermonat |
| Hochrechnung | gebuchte Rechnungen + Fakturavorrat, Vertragsperioden, Auftragsbestand, Projektraten (vereinbart) + Verkaufschancen × Wahrscheinlichkeit × Gewichtung (angenommen) | Finanzen, Verträge, Verkauf, Projekte | Leistungszeitraum; Künftiges ab heute |
| Kostenprognose | gebuchte Kosten + offene Beträge aus den Quellen unter „Kostenprognose“ | siehe dort | Leistungszeitraum; Künftiges ab heute |
| Erwartetes Ergebnis | Hochrechnung − Kostenprognose im selben Szenario | berechnet | Kalenderjahr |
| Umlage im Plan | dieselben Zyklen auf geplante Gemeinkosten und interne Zeit; über alle Kostenstellen null | `ctl_plan`, `ctl_alloc_cycle` | Kalendermonat |
| ABC-Klasse | absteigend; A bis zur ersten Grenze des aufgelaufenen Anteils (Vorgabe 80 %), B bis zur zweiten (95 %), Rest C. Der größte Eintrag ist immer A, Null und Negatives immer C | wie gewählte Kennzahl | Zeitraum |
| Konzentrationsrisiko | Anteil des größten und der fünf größten Einträge an der Summe der positiven Beträge | wie gewählte Kennzahl | Zeitraum |
| Selbstkostensatz, Verkaufssatz | Jahreskosten ÷ produktive Stunden + Gemeinkostenzuschlag; + Gewinnzuschlag. Jeder Schritt auf zwei Stellen gerundet | eigene Eingaben | interner Satz: heute |

Offene Posten, Projektmarge, Vertragsmarge, fällige Vertragsperioden und Servicequalität kommen unverändert aus den Auswertungen der Fachmodule. `GET /controlling/reconciliation` vergleicht die Summen mit Rechnungen, Erlöskonten, Eingangsrechnungen, Vertragsauswertung und Projektbudgets. Ein Test prüft denselben Abgleich.

## Kostenprognose

`GET /controlling/forecast` liefert Umsatz, Kosten und Ergebnis des Jahres, `GET /controlling/forecast/projects` die laufenden Projekte. Beträge sind netto.

| Quelle | Stand | Regel gegen doppelte Zählung |
| --- | --- | --- |
| Gebuchte Kosten | gebucht | Faktensicht `ctl_fact`: Material, Fremdkosten, Kundenzeit, Gemeinkosten, interne Zeit |
| Rechnungen in Prüfung | vereinbart | zählen nur bis zur Freigabe, danach sind sie gebucht |
| Offene Bestellungen | vereinbart | nur die Menge, die weder geschlossen noch berechnet ist; auch eine ungeprüfte Rechnung mindert sie |
| Vertragliche Fremdkosten | vereinbart | geplante Kosten je Vertragsposition und Periode, bis eine Eingangsrechnung zugeordnet ist. Liegt vom selben Lieferanten eine nicht zugeordnete Rechnung für den Zeitraum vor, zählt die Rechnung |
| Wiederkehrende Kosten | vereinbart | mit Lieferant bis zur Rechnung des Zeitraums, ohne Lieferant nur künftige Zahlungen. Löhne zählen nur, soweit sie die gebuchte Zeit des Monats übersteigen |
| Einkauf für Auftragsbestand | angenommen | Einkaufspreis offener Auftragspositionen abzüglich dafür Bestelltem |
| Planwerte | angenommen | füllen im laufenden und in künftigen Monaten je Kostenart nur auf, was gebucht und vereinbart unter dem Plan liegt |

Vertrags- und Auftragskosten folgen der Gewichtung des Szenarios wie ihr Umsatz. Was nicht zählt, nennt die Seite mit Anzahl und Betrag: Lagerware vor der Ausgabe, durch Rechnungen gedeckte Beträge, wiederkehrende Kosten ohne Kostenart und Auftragspositionen ohne Einkaufspreis. Fehlen für künftige Monate jegliche Personalkosten, weist sie darauf hin, weil das Ergebnis sonst zu gut aussieht. Zahlungen wie Steuern oder Tilgung bekommen die Kostenart „Keine Kosten, nur Zahlung“ und bleiben nur im Cashflow. Projekte zeigen Gesamtwerte über ihre Laufzeit aus dem Projektbudget und sind keine Zusatzposten zum Jahr.

## Artikel an Zeiten

Eine Zeit bekommt ihren Artikel beim Anlegen und bei geänderter Zuordnung: zuerst aus der Auftragsposition, über die das Projekt Zeiten abrechnet, sonst aus der Leistungsart. Der Artikel wird gestempelt; eine spätere Änderung der Leistungsart ändert alte Zeiten nicht. Zeiten von vorher und Zeiten ohne passende Quelle stehen unter „nicht zugeordnet“. Die Abrechnung nimmt zuerst den Artikel des Verrechnungssatzes, sonst den der Zeit, damit Umsatz und Personalkosten beim selben Artikel stehen.

## Datenmodell

| Objekt | Inhalt |
| --- | --- |
| `ctl_fact` (Sicht) | jede Erlös-, Kosten- und Zeitzeile mit Kunde, Vertrag, Projekt, Person, Kostenstelle, Artikel und Beleg; einzige Grundlage aller Summen |
| `internal_rate` (erweitert), `internal_rate_span` | Satz je Person, Rolle (Qualifikation) oder allgemein, mit Gültigkeit |
| `ctl_plan`, `ctl_plan_value` | Planfassungen; freigegebene sind unveränderlich, je Jahr ist höchstens eine aktiv |
| `ctl_settings`, `ctl_recurring_cost` | Annahmen und wiederkehrende Zahlungen der Vorschau; für die Prognose zusätzlich Kostenart, enthaltene Vorsteuer und Lieferant |
| `activity_type.product_id`, `time_entry.product_id` | Artikel der Leistungsart und der daraus gestempelte Artikel der Zeit |
| `ctl_report`, `ctl_report_schedule`, `ctl_report_recipient`, `ctl_report_file` | Berichte, Zeitpläne, Empfänger, zugestellte Dateien (90 Tage) |
| `cost_center` (erweitert) | übergeordnete Kostenstelle, Haupt- oder Hilfskostenstelle, verantwortliche Person, Gültigkeit, Notiz |
| `ctl_statistic`, `ctl_statistic_value` | statistische Kennzahlen wie Kopfzahl, Wert je Kostenstelle ab einem Monat |
| `ctl_alloc_cycle`, `ctl_alloc_receiver` | Umlagezyklen: Sender, Anteil, Schlüssel, Reihenfolge, Empfänger |
| `ctl_alloc_run`, `ctl_alloc_primary`, `ctl_alloc_line` | festgeschriebene Läufe mit primären Kosten und Verrechnungen; je Monat ist höchstens einer gültig |
| `ctl_scenario` | Gewichtung der drei Prognoseszenarien |
| `ctl_rate_scheme` | Kalkulationsschemata |

Alle Tabellen haben Row Level Security, zusammengesetzte Fremdschlüssel und Audit-Trigger und stehen im Isolationstest. Kunden sehen keine Zeile. Eigene SQLSTATE: NX211 Fassung freigegeben oder archiviert, NX212 Kreis in der Kostenstellen-Hierarchie, NX213 Umlagelauf festgeschrieben.

## Rechte

| Recht | Wirkung |
| --- | --- |
| `controlling.read` | Kennzahlen, Belege, Vorschau, Berichte |
| `controlling.write` | Planwerte, Annahmen, wiederkehrende Kosten, Kostenstellen, Umlagen, Szenarien |
| `controlling.rates` | interne Kostensätze, einzeln bewertete Zeiten, Stundensatz-Kalkulation (Speichern zusätzlich mit `controlling.write`) |
| `controlling.people` | Auswertungen je Person |

Die Inhaberrolle hat alle vier, die Buchhaltung alle außer `controlling.people`, die Prüferrolle nur `controlling.read`. Technik und Kunden haben keines.

**Auswertung je Person:** Sie kann der Mitbestimmung unterliegen (§ 87 Abs. 1 Nr. 6 BetrVG) und verarbeitet Beschäftigtendaten. Vor der Vergabe von `controlling.people` Zweck, Rechtsgrundlage und Beteiligung des Betriebsrats klären. Ohne dieses Recht erscheint nur die Teamsumme, und das erst ab einer einstellbaren Teamgröße (Vorgabe 3). Das Modul bildet keine Rangliste und speichert keine Auslastung.

## Berichte und Versand

Der Generator nimmt nur Gruppierungen, Kennzahlen und Filter aus dem Katalog an; freies SQL gibt es nicht. Geplante Berichte rechnet die Hintergrundverarbeitung ab 6 Uhr je Empfänger mit dessen aktuellen Rechten. Wer kein Recht mehr hat, erhält nichts. Die E-Mail enthält nur einen Link, keine Zahlen; der Versand folgt den Einstellungen der Kommunikation. Die Datei liegt für den Empfänger in „Berichte“ bereit. Der Export aus dem Generator verlangt eine frische Bestätigung und folgt dem Schalter für Massenexporte.

## Entscheidungen

- **Live-Rechnung statt Monatsständen.** So stimmt die Kennzahl immer mit den Belegen überein. Gespeicherte Summen lohnen sich nach der Messung erst bei größeren Mengen.
- **Teilweise aufgeteilte Eingangsrechnungen** zählen je Position genau einmal: der freigegebene Teil beim Ziel, der Rest wie eine nicht aufgeteilte Position.
- **Lagerware** wird erst bei der Ausgabe zu Kosten. Die Eingangsrechnung über Lagerware zählt nicht noch einmal, auch nicht über eine Aufteilung; der Abgleich weist sie als erklärte Differenz aus.
- **Planfassungen** statt Überschreiben: Änderungen entstehen als Kopie.
- **Umlagen sind interne Verrechnung.** Sie erzeugen keine Buchung im Journal. Umgelegt werden nicht zugeordnete Kosten und interne Zeit einer Kostenstelle, nur für abgeschlossene Monate.
- **Festschreiben wie gezeigt.** Die Vorschau trägt eine Prüfsumme. Haben sich Kosten oder Zyklen seitdem geändert, lehnt der Server ab. Ein Lauf wird nie geändert, nur mit Grund storniert. Ändern sich danach die Kosten des Monats, weist die Seite darauf hin.
- **Reihenfolge der Zyklen** ist fachlich: Ein späterer Zyklus verteilt auch, was sein Sender vorher erhalten hat. Bezugsgröße null bei allen Empfängern lässt die Kosten beim Sender.
- **Umlage im Plan** wird immer neu gerechnet und nie gespeichert; Läufe des Ists bleiben unberührt. In Ergebnisrechnung und Kostenstellenblatt steht sie nur für Monate mit festgeschriebenem Lauf, damit Plan und Ist auf derselben Stufe stehen. Der Plan kennt keine Stunden: Zyklen nach Stunden verteilen nach geplanten Personalkosten, die Seite sagt das.
- **Prognose ohne Doppelzählung.** Jede Leistung steht in genau einer Zeile. Aufträge mit Vertragsbezug und Chancen, die schon Auftrag sind, zählen nicht; die Seite nennt Anzahl und Betrag des Ausgeschlossenen.
- **Kalkulation ohne Vorgaben.** Einzige hinterlegte Rechtswerte sind der Mindestlohn 2026 und 2027 und die Grenze von acht Stunden am Tag; beide erzeugen nur Hinweise. Branchenübliche Werte fehlen, und das Modul ändert weder interne Sätze noch Preislisten.
- **Sätze je Rolle** nutzen die vorhandenen Qualifikationen. Vorrang: Person, Rolle, allgemein.

## Messung

`apps/api/src/cli/controlling-load.ts` erzeugt in einer eigenen, leeren Datenbank fünf erfundene Jahre eines Betriebs mit 15 Personen, ruft jede Seite über die API auf und endet mit Fehler, wenn der mittlere Wert einen Grenzwert übersteigt. Nur für die Entwicklung; der Datenbankname muss genannt werden und auf `_last` enden.

```
createdb nexora_last
node --env-file=.env apps/api/src/cli/controlling-load.ts nexora_last 3
dropdb nexora_last
```

Bestand: 131.481 Zeiten, 20.000 Aufträge, 98.565 abgerechnete Leistungen, 10.949 Rechnungen mit 32.434 Positionen, 7.500 Eingangsrechnungen, 15.000 Lagerbewegungen, 250 Verträge, 100 Projekte, 59 Umlageläufe. Mittlerer von je drei Aufrufen in Millisekunden. Der Rechner mit vier Kernen lief unter fremder Last, vorher mit Systemlast 12 bis 18, nachher mit 7 bis 11. Ein Teil des Unterschieds kommt daher; Werte unter etwa einem Drittel Abstand sind nicht aussagekräftig.

| Aufruf | vorher | nachher | Grenze |
| --- | ---: | ---: | ---: |
| Cockpit, ein Monat | 14.865 | 2.450 | 4.000 |
| Cockpit, zwölf Monate | 14.111 | 2.675 | 4.000 |
| Cockpit, fünf Jahre | 15.976 | 3.498 | 6.000 |
| Ergebnisrechnung, zwölf Monate je Monat | 2.331 | 987 | 2.000 |
| Ergebnisrechnung, zwölf Monate je Kostenstelle | 2.124 | 1.046 | 2.000 |
| Ergebnisrechnung, zwölf Monate je Artikel | 2.080 | 1.145 | 2.000 |
| Ergebnisrechnung, fünf Jahre je Kunde | 2.546 | 1.101 | 2.500 |
| Kostenstellen, ein Monat | 548 | 416 | 1.000 |
| Kostenstellenblatt | 1.214 | 860 | 2.000 |
| Umlage, ein Monat | 624 | 475 | 1.000 |
| Umlage im Plan, ein Jahr | 12 | 11 | 500 |
| Prognose, laufendes Jahr | 3.386 | 3.172 | 4.000 |
| Prognose, laufende Projekte | 4.409 | 271 | 1.000 |
| ABC-Analyse, zwölf Monate | 738 | 535 | 1.000 |
| Belege zum Umsatz, zwölf Monate | 520 | 366 | 1.000 |
| Belege zu Personalkosten, fünf Jahre | 1.056 | 798 | 1.500 |
| Kundenblatt, zwölf Monate | 2.439 | 1.861 | 2.000 |
| Vertragsblatt, zwölf Monate | 1.020 | 667 | 1.500 |
| Projektblatt, zwölf Monate | 870 | 457 | 1.500 |
| Auslastung, zwölf Monate | 553 | 98 | 500 |
| Wiederkehrender Umsatz | 70 | 54 | 1.000 |
| Cashflow | 1.022 | 1.078 | 1.500 |
| Nicht fakturiert | 1.029 | 890 | 1.500 |
| Abgleich, zwölf Monate | 47.512 | 3.773 | 5.000 |

Behoben: Projektbudget (Sätze einmal statt je Zeit, Aufteilungen und Fakturavorrat über Indizes), Vertragsmargen und geplante Kosten in einer Abfrage statt je Vertrag, ein Durchgang weniger in der Ergebnisrechnung, gemerkter Zeitzonenversatz für die Auslastung und vier neue Indizes; der Index aktiver Abrechnungen enthält jetzt den Vertrag.

Die ersten Zielwerte waren strenger. Nach den Verbesserungen lagen noch Cockpit (1,5, 2 und 3 s), laufende Prognose (2,5 s) und Abgleich (3 s) darüber, Ergebnisrechnung (1,5 s), Kostenstellen und Umlage (je 0,5 s) nur knapp darunter oder je nach Last darüber. Ihre Grenzen sind deshalb angehoben und schützen vor Rückschritten, sie sind kein Beleg für ausreichendes Tempo. Hauptgrund war die Vertragsabrechnung mit sieben Abfragen je Vertrag. Sie rechnet die Vorschau inzwischen für alle Verträge gemeinsam und ohne Sperre; gesperrt wird nur noch beim Abrechnen selbst. Die Tabelle oben stammt von davor, neuere Zeiten stehen unter [Lasttest](../12-betrieb.md#lasttest).

## Grenzen

- Steuern, Löhne und Kredite kennt die Vorschau nur als wiederkehrende Kosten.
- Skonto mindert den Umsatz nicht. Preisdifferenzen zwischen Wareneingang und Rechnung fehlen im Materialeinsatz.
- Bei Kleinunternehmern zählt nicht abziehbare Vorsteuer nicht zu den Kosten.
- Mehrfach stornierte Leistungen aus Zeiten können die Vertragszuordnung verlieren. Lieferungen aus Kundenaufträgen zählen nicht als Projekterlös.
- Ist eine Auftragsposition mit Kosten erfasst und zusätzlich die Eingangsrechnung zugeordnet, zählt beides, wie im Projektmodul.
- Qualifikationen haben keinen Beginn; ein Satz je Rolle gilt daher auch für frühere Zeiten seit seinem Gültigkeitsdatum.
- Arbeitszeitmodelle kennen Pausen nur als Lücke. Ohne Lücke fällt die Auslastung zu niedrig aus. Ausgeschiedene Personen fehlen in der Arbeitszeit.
- Aus der Summe einer einzelnen Buchung lässt sich auch ohne `controlling.rates` ein Satz ableiten, wenn ein Filter nur diese Buchung trifft.
- Die Kostenprognose kennt keine Abschreibungen, Zinsen und Steuern, soweit sie nicht als wiederkehrende Kosten erfasst sind, und keine Kosten zu Verkaufschancen. Sie ist nicht mit einem handelsrechtlichen Abschluss abgestimmt.
- Rechnungen und wiederkehrende oder vertragliche Kosten passen über Lieferant und Zeitraum zusammen. Schickt ein Lieferant für denselben Zeitraum eine andere Rechnung, fällt der erwartete Betrag im Zweifel weg.
- Ein Serviceauftrag aus einem Kundenauftrag kann bis zur Übergabe der Auftragsposition doppelt zählen. Freie Positionen in Rechnungsentwürfen ohne Fakturavorrat fehlen.
- Umlagen gibt es nur nach Leistungszeitraum und für ganze Monate; in der Sicht nach Belegdatum und in angeschnittenen Monaten fehlen sie.
- Zeiten ohne Artikel stehen in der Sicht nach Artikel unter „nicht zugeordnet“. Weil das bei älteren Beständen viele sind, bietet die ABC-Analyse für Artikel nur Umsatz und Deckungsbeitrag I.
- Buchungen außerhalb der Gültigkeit einer Kostenstelle werden nicht verhindert, sondern auf dem Kostenstellenblatt gezählt.
- Der Vergleich der Kalkulation nutzt den Satz der Rolle oder den allgemeinen, nicht die Sätze einzelner Personen.
- Nicht enthalten: eigene Planwerte für Bezugsgrößen der Umlage, mehrstufige Iteration zwischen gegenseitig belasteten Kostenstellen, Konsolidierung über Mandanten, Versand an externe Empfänger.
