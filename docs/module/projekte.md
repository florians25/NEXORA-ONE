# Projekte

Migration `0018_projects.sql`, Domänenregeln `packages/domain/src/projects.ts`, API `apps/api/src/modules/projects/`, Oberfläche `Projects`, `Project`, `ProjectTasks`, `ProjectWorkload`, `ProjectSettings`, im Portal `Projects` und `Project`.

**Abgrenzung:** Die Zeiterfassung dient Projektsteuerung und Abrechnung. Eine Arbeitszeiterfassung nach Arbeitsrecht (Höchstarbeitszeit, Ruhepausen, Ruhezeiten, Nachweispflichten) liegt getrennt im Modul [Arbeitszeit](arbeitszeit.md). Dieses Modul prüft solche Regeln nicht und ersetzt keinen Nachweis.

## Umfang

- **Projekt** aus Kundenauftrag, Angebot, Vorlage, Kopie oder leer; für einen Kunden oder intern. Abrechnung Festpreis, nach Aufwand oder intern. Status mit geprüften Übergängen, Ampel mit Pflichtbegründung bei Gelb und Rot.
- **Strukturplan:** Phasen, Arbeitspakete, Aufgaben, Meilensteine, vier Abhängigkeitsarten mit Abstand. Balkenplan, Tabelle und Board; „Meine Aufgaben“ über alle Projekte.
- **Terminplan** in Arbeitstagen nach den Geschäftszeiten und Feiertagen des Mandanten, mit Puffer und kritischem Pfad.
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

Erweitert sind `time_entry` (Projekt, Vorgang), `service_settlement` (Projekt, Übergabe) und die Aufteilung von Eingangsrechnungen (Projekt, Phase). Alle neuen Tabellen haben Row Level Security, zusammengesetzte Fremdschlüssel und Audit-Trigger. Eigene SQLSTATE: NX181 Kreis in den Abhängigkeiten, NX182 Struktur passt nicht, NX183 Zeit passt nicht zum Projekt, NX184 abgeschlossen oder entschieden.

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
- **Balkenplan** ist ein eigenes Control auf Basis einer Tabelle: Vorlesehilfen lesen Name, Termine und Stand, alles geht mit der Tastatur; die Tabellenansicht ist gleichwertig.

## Abläufe und eigene Felder

Projekte sind eine Datensatzart in Abläufen: Anlage und Statuswechsel lösen aus, Status, Ampel, Leitung und Termine stehen für Bedingungen bereit. Eigene Felder pflegt die Projektseite. Vorlagen nehmen nicht teil.

## Was fehlt

- Kein Export oder Import von Projektplänen, keine Basispläne zum Vergleich mehrerer Planstände.
- Keine automatische Verteilung bei Überlast.
- Interne Stundensätze sind Annahmen des Betriebs, keine Übernahme aus der Lohnabrechnung.
- Der Belegfluss behält eine gelöste Zuordnung, weil Einträge dort nie gelöscht werden.

## Prüfungen

`packages/domain/test/projects.test.ts`, `apps/api/test/projects.test.ts` und `tests/e2e/projects.spec.ts` (Kernablauf, Budget, Rechte, Portal, axe in Hell und Dunkel, 390 Pixel).
