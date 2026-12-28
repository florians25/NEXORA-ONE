# Modul Arbeitszeit

Kommen, Gehen und Pausen je Person, mit Hinweisen auf mögliche Verstöße und Monatsabschluss. Getrennt von der abrechenbaren Zeit (`time_entry`): Keines der beiden liest oder schreibt das andere. Code: `packages/domain/src/worktime.ts`, `apps/api/src/modules/worktime.ts`, Migrationen `0053_working_time.sql` und `0057_worktime_account.sql`, Seite `Worktime` unter Einsatz und Projekte → Arbeitszeit.

**Kein Rechtsnachweis.** Die Grenzwerte sind aus Fachwissen übernommen und nicht am Gesetzestext geprüft. Vor dem Einsatz arbeitsrechtlich prüfen lassen und, wo es einen Betriebsrat gibt, die Mitbestimmung klären.

## Ablauf

1. **Stempeln:** „Kommen“, „Pause“, „Weiter“, „Gehen“. Es gilt die Uhr des Servers. In der iPhone-App gilt die Uhrzeit des Telefons, auch ohne Verbindung; kommt der Stempel später an, zeigt die Schicht auch die Ankunft.
2. **Nachtragen und korrigieren** mit Pflichtbegründung. Endet eine Schicht vor ihrem Beginn, liegt das Ende am Folgetag.
3. **Monat bestätigen:** die Person selbst, sobald der Monat vorbei und keine Schicht mehr offen ist. Jede spätere Änderung hebt die Bestätigung auf.
4. **Monat abschließen:** die Leitung; ohne Bestätigung nur mit Begründung. Danach hilft nur Wiederöffnen mit Grund.
5. **CSV** je Person oder für alle, Dauer in Minuten.

## Rechte

| Recht | Bedeutung |
|---|---|
| `worktime.own` | eigene Zeiten; alle internen Rollen außer Prüfung |
| `worktime.manage` | alle Personen sehen und korrigieren, Monate abschließen, Einstellungen je Person; ab Werk nur Inhaber |

Für eine Verwaltungskraft legt der Inhaber unter Sicherheit eine eigene Rolle mit `worktime.manage` an. Kunden haben nie Zugriff.

## Datenmodell

| Tabelle | Inhalt |
|---|---|
| `worktime_stamp` | Rohstempel mit Uhrzeit und Ankunft, unveränderlich |
| `worktime_correction` | Nachtrag, Korrektur oder Entfernen: vollständiger neuer Stand mit Grund und Urheber, unveränderlich |
| `worktime_shift` | geltender Stand; die Anwendung darf nur lesen, Trigger führen ihn nach |
| `worktime_month_event` | bestätigt, geändert, abgeschlossen, wieder geöffnet; hält beim Abschluss das Soll je Tag und den Stand des Stundenkontos fest |
| `worktime_person` | Hinweise an oder aus mit Grund, eingeplante Pause, Anfangssaldo, letzter Arbeitstag |
| `worktime_payout` | ausgezahlte Überstunden in Minuten, mit einmaliger Rücknahme (`0058_worktime_payout.sql`) |
| `worktime_rule` | Grenzwerte mit Gültig-ab-Datum und Quelle |

## Hinweise

| Hinweis | Regel |
|---|---|
| Pause zu kurz | über 6 Stunden 30 Minuten, über 9 Stunden 45 Minuten; es zählen nur Abschnitte ab 15 Minuten |
| Zu lange am Stück | mehr als 6 Stunden ohne solche Pause |
| Lange Tage | über 8 Stunden zur Kenntnis, über 10 Stunden als Warnung |
| Ausgleich | Schnitt über 8 Stunden je Werktag in 24 Wochen, erst wenn so lange erfasst wurde |
| Ruhezeit | weniger als 11 Stunden seit der letzten Schicht eines früheren Tages |
| Sonntag, Feiertag | Arbeit zwischen 0 und 24 Uhr, Feiertage nach Bundesland des Mandanten |

Hinweise sperren nichts. Für Personen, für die das Gesetz nicht gilt (etwa Inhaber), schaltet die Leitung sie mit Begründung aus.

## Entscheidungen

- **Pausen** werden nie automatisch abgezogen. Eine Lücke zwischen zwei Schichten desselben Tages zählt für die Hinweise als Pause.
- **Tag:** Eine Schicht gehört zum Tag ihres Beginns (Zeitzone des Mandanten), auch über Mitternacht. Zeitumstellungen sind getestet.
- **Rundung:** gerechnet wird mit vollen Minuten, wie sie angezeigt werden; die Stempel behalten ihre Sekunden.
- **Soll** kommt aus dem Arbeitszeitmodell ohne Feiertage und Abwesenheiten und zählt ab dem ersten erfassten Tag. Hat das Modell keine Lücke für die Pause (Vorgabe 08:00 bis 17:00), ist das Soll zu hoch; die Seite weist die Leitung darauf hin, und die eingeplante Pause gleicht es aus.
- **Stundenkonto:** Anfangssaldo plus die Salden aller Monate seit dem ersten erfassten Tag. Offene Monate rechnen laufend mit; beim Abschluss wird der Stand am Monatsende festgehalten (`account_minutes`), und spätere Monate rechnen von dort weiter.
- **Reihenfolge:** Abgeschlossen wird vom ältesten Monat an, wieder geöffnet vom jüngsten. Vor einem abgeschlossenen Monat lässt sich nichts nachtragen. Das erzwingt die Datenbank, sonst stimmte der Übertrag nicht.
- **Auszahlung** („Überstunden auszahlen“, nur Leitung): zieht Stunden an ihrem Tag vom Konto ab, höchstens was dann und heute darauf steht. Reine Aufzeichnung ohne Geldbetrag und Buchung; das Geld läuft über die Lohnabrechnung. Unveränderlich, Rücknahme mit Grund, beides nur in offenen Monaten. Die Person sieht den Eintrag, die CSV enthält ihn. Eine Vier-Augen-Prüfung gibt es nicht.
- **Anfangssaldo** je Person unter „Einstellungen“, etwa aus der bisherigen Zeiterfassung; fest, sobald ein Monat abgeschlossen ist. Er steht im Änderungsprotokoll.
- **Letzter Arbeitstag** je Person unter „Einstellungen“ bei Austritt: Danach zählt kein Soll, und die Person fehlt in späteren Monaten, sofern dort nichts erfasst oder ausgezahlt ist. Ist ein Monat ab dem alten oder neuen Tag schon abgeschlossen, muss er zuerst wieder geöffnet werden.
- **Halbe Abwesenheitstage:** Vormittag oder Nachmittag, getrennt um 12 Uhr, nur für einen einzelnen Tag. Das Soll und die verfügbare Zeit in Disposition, Projekten und Controlling sinken um die Hälfte, unabhängig von der Länge der Tageshälfte. Die Disposition warnt nur, wenn der Termin in die betroffene Hälfte fällt.
- **Saldo** läuft bis zum letzten abgeschlossenen Tag. Der heutige Tag zählt erst nach dem Gehen.
- **Vergessenes Gehen** stoppt nichts automatisch. Nach 16 Stunden fragt die Seite nach, über 24 Stunden geht nur noch der Nachtrag.
- **Überschneidungen** und zwei offene Schichten verhindert die Datenbank (Trigger mit Sperre je Person, eindeutiger Teilindex).
- **Gesetzesänderung:** neue Zeile in `worktime_rule` per Migration; ältere Tage behalten ihre Grenzwerte. Leere Tagesgrenzen und eine Wochengrenze sind vorgesehen und getestet.
- **Aufbewahrung:** Nichts wird automatisch gelöscht. Die Frist legt der Betrieb fest. Die Auskunft zu Personen enthält die Arbeitszeiten.
- **Änderungsprotokoll:** ohne Uhrzeiten und Begründungen, weil es auch die Prüfung liest. Der Zeitpunkt eines Eintrags verrät aber, wann jemand gestempelt hat.

## Prüfung

`packages/domain/test/worktime.test.ts`, `apps/api/test/worktime.test.ts`, `isolation.test.ts`, `idor.test.ts`, `tests/e2e/worktime.spec.ts`.

## Offen

- Verfall und Obergrenze von Überstunden, Übergabe der Auszahlungen an die Lohnabrechnung; stundenweise Abwesenheiten.
- Ersatzruhetage, Ausnahmen für einzelne Branchen, Tarifverträge, Nachtarbeit und Jugendliche.
- Stempeln am Terminal.
- Ein geändertes Arbeitszeitmodell wirkt auf alle noch nicht abgeschlossenen Monate.
