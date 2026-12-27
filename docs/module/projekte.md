# Projekte

Migrationen `0018_projects.sql` und `0076_project_plans.sql`, Domänenregeln `packages/domain/src/projects.ts` und `project-file.ts`, API `apps/api/src/modules/projects/`, Oberfläche `Projects`, `Project`, `ProjectTasks`, `ProjectWorkload`, `ProjectSettings`, im Portal `Projects` und `Project`.

**Abgrenzung:** Die Zeiterfassung dient Projektsteuerung und Abrechnung. Eine Arbeitszeiterfassung nach Arbeitsrecht (Höchstarbeitszeit, Ruhepausen, Ruhezeiten, Nachweispflichten) liegt getrennt im Modul [Arbeitszeit](arbeitszeit.md). Dieses Modul prüft solche Regeln nicht und ersetzt keinen Nachweis.

## Umfang

- **Projekt** aus Kundenauftrag, Angebot, Vorlage, Kopie oder leer; für einen Kunden oder intern. Abrechnung Festpreis, nach Aufwand oder intern. Status mit geprüften Übergängen, Ampel mit Pflichtbegründung bei Gelb und Rot.
- **Strukturplan:** Phasen, Arbeitspakete, Aufgaben, Meilensteine, vier Abhängigkeitsarten mit Abstand. Balkenplan, Tabelle und Board; „Meine Aufgaben“ über alle Projekte.
- **Terminplan** in Arbeitstagen nach den Geschäftszeiten und Feiertagen des Mandanten, mit Puffer und kritischem Pfad.
- **Planstände:** den Plan festhalten und später vergleichen. Der erste Stand entsteht beim Start von selbst. Der Vergleich zeigt im Balkenplan den alten Zeitraum, in der Tabelle die Abweichung in Tagen und nennt, was neu ist oder entfallen.
- **Plan als Tabelle:** Download als CSV und Einlesen mit Probelauf und Fehlerliste je Zeile.
- **Zeiten** über die vorhandene Zeiterfassung: Ziel ist Ticket, Auftrag, Projekt, Aufgabe oder interne Kostenstelle. Freigabe, Korrekturverlauf und Rohzeit neben Abrechnungszeit gelten unverändert.
- **Raten** an Meilensteinen, auf Wunsch erst nach Abnahme durch den Kunden.
- **Budget** je Phase: Plan, Ist, gebunden, Prognose, Erlös, Warnschwelle.
- **Steuerung:** Risiken und Chancen, offene Punkte, Änderungsanträge mit Entscheidung, Abnahmeprotokoll, Statusbericht als PDF.
- **Auslastung** je Person und Woche gegen persönliche Arbeitszeit, Feiertage, Abwesenheit und Termine.
- **Portal:** eigene, freigegebene Projekte mit freigegebenen Phasen, Meilensteinen und Berichten; Abnahme oder Ablehnung.

## Datenmodell

| Tabelle | Inhalt |
| --- | --- |
| `project`, `project_member` | Projekt oder Vorlage, Team |
| `project_item`, `project_dependency` | Strukturplan und Abhängigkeiten |
| `project_link` | zugeordnete Tickets und Serviceaufträge |
| `internal_rate` | interner Stundensatz je Person oder allgemein, mit Gültigkeit |
| `project_budget`, `project_cost`, `project_commitment` | Plan je Phase, Kosten ohne Beleg, vorgemerkte Bestellpositionen |
| `project_billing` | Raten |
| `project_risk`, `project_issue`, `project_change` | Steuerung |
| `project_acceptance`, `project_report` | unveränderliche Abnahmen und Berichte |
| `project_baseline` | unveränderliche Planstände |
| `project_plan_import` | wer wann welche Datei eingelesen hat, mit Prüfsumme |

Erweitert sind `time_entry` (Projekt, Vorgang), `service_settlement` (Projekt, Übergabe) und die Aufteilung von Eingangsrechnungen (Projekt, Phase). Alle neuen Tabellen haben Row Level Security, zusammengesetzte Fremdschlüssel und Audit-Trigger. Eigene SQLSTATE: NX181 Kreis in den Abhängigkeiten, NX182 Struktur passt nicht, NX183 Zeit passt nicht zum Projekt, NX184 abgeschlossen oder entschieden.

### Aufbau der Tabelle

Nötig ist nur die Spalte `Vorgang`. Weitere: `Nr.`, `Ebene` (1 bis 3), `Art` (Phase, Arbeitspaket, Aufgabe, Meilenstein), `Beschreibung`, `Dauer (Arbeitstage)`, `Aufwand (Stunden)`, `Frühestens ab`, `Zuständig` (Name oder E-Mail-Adresse), `Vorgänger`, `Priorität`. Vorgänger stehen als Nummer mit Art und Abstand, mehrere durch Semikolon getrennt: `3; 5AA+2` heißt „nach dem Ende von 3 und zwei Tage nach dem Beginn von 5“. Kürzel: EA, AA, EE, AE, englisch FS, SS, FF, SF. Beginn, Ende, Status und Fortschritt gibt der Download mit aus, beim Einlesen zählen sie nicht. Fehlt die Ebene, ergibt sie sich aus der Art.

## Rechte

| Recht | Wirkung |
| --- | --- |
| `project.read` | Projekte sehen; Kunden nur das Portal |
| `project.write` | planen, steuern, Raten abrechnen |
| `project.internal` | Budget, Kosten, interne Sätze, Beträge; Änderungsanträge entscheiden |
| `project.accept` | als Kunde abnehmen |
| `purchase.approve` | zusätzlich nötig, um Eingangsrechnungen zuzuordnen |

Den Stand einer Aufgabe melden die zuständige Person und wer planen darf.

## Entscheidungen

- **Keine Doppelabrechnung.** Im Festpreis wird Zeit nie einzeln berechnet, auch nicht auf zugeordneten Tickets und Serviceaufträgen. Nach Aufwand läuft Zeit durch die Zeitabrechnung des Vertragsmoduls. Raten und Stunden aus einem Kundenauftrag zählen über `sales_transfer` gegen dessen Positionen; mehr als beauftragt wird zur Klärung gesperrt.
- **Material, Kilometer und Spesen** auf zugeordneten Serviceaufträgen bleiben nach ihrem eigenen Kennzeichen abrechenbar, auch im Festpreis.
- **Zuschläge** gelten nicht, wenn Stunden gegen eine Auftragsposition zählen: dort gilt der vereinbarte Preis.
- **Angebot:** Ein Projekt lässt sich aus einem Angebot planen, aber erst starten, wenn daraus ein Kundenauftrag geworden ist.
- **Terminplan:** Es gilt die Arbeitswoche des Mandanten. Abwesenheiten einzelner Personen verschieben keine Termine, sie erscheinen in der Auslastung. Offene Aufgaben in der Vergangenheit werden als überfällig gezeigt, nicht verschoben. Verschieben im Balkenplan setzt „frühestens ab“; Vorgänger gehen vor.
- **Kreise** verhindert die Datenbank mit Sperre auf dem Projekt, auch bei gleichzeitigen Änderungen.
- **Prognose:** Personalkosten aus Ist und Restaufwand zum allgemeinen Satz; Material und Fremdleistung mindestens der Plan. Genehmigte Änderungen erhöhen den Gesamtplan. Fehlende Sätze oder Einkaufswerte werden genannt statt geschätzt.
- **Kosten** werden nicht geändert, sondern mit Gegenbuchung storniert.
- **Abnahme** bezieht sich auf genau den gesehenen Stand (`If-Match`). Eine spätere Entscheidung ersetzt die frühere, beide bleiben stehen. Sie ist keine qualifizierte elektronische Signatur; ihre rechtliche Wirkung ist nicht geprüft.
- **Statusbericht** enthält keine Kosten. Die Fassung für den Kunden zeigt nur Freigegebenes.
- **Einlesen** ergänzt den Plan und überschreibt nichts. Enthält eine Zeile einen Fehler, wird nichts übernommen. Dieselbe Datei ein zweites Mal ist erlaubt, der Probelauf weist darauf hin.
- **Laufende Nummer und Ebene** statt „1.2.3“, weil Tabellenprogramme daraus ein Datum machen.
- **Balkenplan** ist ein eigenes Control auf Basis einer Tabelle: Vorlesehilfen lesen Name, Termine und Stand, alles geht mit der Tastatur; die Tabellenansicht ist gleichwertig.

## Abläufe und eigene Felder

Projekte sind eine Datensatzart in Abläufen: Anlage und Statuswechsel lösen aus, Status, Ampel, Leitung und Termine stehen für Bedingungen bereit. Eigene Felder pflegt die Projektseite. Vorlagen nehmen nicht teil.

## Was fehlt

- Kein direkter Austausch mit Microsoft Project (MPP oder XML); die CSV-Spalten sind verwandt, aber nicht mit dem Programm geprüft.
- Der Vergleich zeigt Termine und Aufwand, keine Kosten.
- Keine automatische Verteilung bei Überlast.
- Interne Stundensätze sind Annahmen des Betriebs, keine Übernahme aus der Lohnabrechnung.
- Der Belegfluss behält eine gelöste Zuordnung, weil Einträge dort nie gelöscht werden.

## Prüfungen

`packages/domain/test/projects.test.ts`, `apps/api/test/projects.test.ts` und `tests/e2e/projects.spec.ts` (Kernablauf, Budget, Rechte, Portal, axe in Hell und Dunkel, 390 Pixel).
