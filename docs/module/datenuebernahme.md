# Modul Datenübernahme

Holt offene Posten, laufende Verträge mit Guthaben, Anfangsbestände, offene Angebote, Aufträge und Tickets aus einem bisherigen Programm. Code: `apps/api/src/modules/takeover/`, Migrationen `0051_data_takeover.sql` und `0084_takeover_plus.sql`, Seite `Takeover` unter Verwaltung → Datenübernahme.

## Ablauf

1. Geschäftspartner, Artikel und Lagerorte anlegen oder einlesen (eigener Import auf deren Listen).
2. Art wählen, Vorlage laden, Datei wählen. Sie wird sofort geprüft, ohne etwas zu ändern.
3. Fehler stehen je Zeile mit Spalte. Ein einziger Fehler verhindert den ganzen Import.
4. Summen mit dem alten Programm vergleichen, dann übernehmen.

CSV in UTF-8 oder Windows-1252, oder JSON als Liste von Objekten mit denselben Überschriften. Höchstens 2000 Zeilen und 2 MB.

| Art | Pflichtspalten | Recht |
|---|---|---|
| Offene Posten | Partner, Belegnummer, Belegdatum, Fällig am, Offener Betrag; Art, wenn der Partner Kunde und Lieferant ist; Steuersatz bei Istversteuerung | `finance.write` |
| Verträge | Vertragsnummer, Kunde, Bezeichnung, Art, Beginn, Abrechnen ab; je Position Position oder Artikelnummer, Menge, Einzelpreis (ohne Artikel), Intervall, Zahlweise, Angebrochene Perioden | `contract.write` |
| Bestände | Artikelnummer, Lagerort, Menge oder Seriennummern; Charge bei Chargenartikeln | `stock.write`, Wert je Stück zusätzlich `purchase.read` |
| Offene Angebote | Angebotsnummer, Kunde, Angebotsdatum; je Zeile Position oder Artikelnummer, Menge, Einzelpreis netto, Steuersatz | `sales.write` |
| Offene Aufträge | Auftragsnummer, Kunde, Auftragsdatum; je Zeile Position oder Artikelnummer, **Offene Menge**, Einzelpreis netto, Steuersatz | `sales.write` |
| Offene Tickets | Ticketnummer, Kunde, Titel, Erstellt am | `ticket.write` |
| Vertragsguthaben | Vertragsnummer, Kunde, Stand am, Guthaben netto oder Guthaben Stunden (12:30 oder 12,5); Konto, wenn der Vertrag mehrere oder keines hat | `billing.run`, für ein neues Konto zusätzlich `contract.write` |

Mehrere Zeilen mit derselben Belegnummer und demselben Kunden sind ein Beleg. Angaben zum Beleg genügen in der ersten Zeile; weichen sie später ab, ist das ein Fehler. „Nettosumme offen“ ist freiwillig und wird gegen die berechnete Summe geprüft.

Partner werden über die eigene Nummer, dann die bisherige Nummer, dann den genauen Namen gefunden; ist das nicht eindeutig, wird die Zeile abgelehnt. Die bisherige Nummer kommt mit dem Partnerimport (Spalte „Bisherige Nummer“ oder „Kundennummer“), steht am Partner und wird von der Suche gefunden. Mehrdeutige Beträge wie „1.234“ werden abgelehnt; „1.234,00“ ist eindeutig.

## Datenmodell

`import_run` (Art, Datei, Prüfsumme, Versuch), `import_row` (Zeile → Posten, Vertrag oder Lagerbeleg), `import_withdrawal` (Rücknahme, unveränderlich); `open_item.import_id`, `original_amount`, `tax_rate`, `tax_on_payment`; `contract.previous_number`. Mit 0084: `sales_document` und `task` tragen `previous_number` und `import_id`, `import_row` verweist auf Beleg, Ticket und Kontobuchung.

## Entscheidungen

- **Offener Posten statt Rechnung:** Es entsteht kein Beleg dieses Systems, keine Nummer, keine Buchung und kein Umsatz im Controlling. Zahlen, Skonto, Verrechnen und Mahnen laufen wie sonst; die Mahnung nennt den ursprünglichen Rechnungsbetrag.
- **Buchführung:** Belege ab Beginn der Buchführung werden abgelehnt, weil Erlös und Steuer fehlten. Eröffnungswerte der Sammelkonten bucht die Buchhaltung von Hand; bis dahin meldet die Prüfliste des Monatsabschlusses eine Abweichung.
- **Steuer:** Der Satz wird nur für Skonto, Ausbuchung und Istversteuerung gebraucht. Belege mit zwei Sätzen kommen in zwei Zeilen. Die Behandlung ist nicht steuerlich freigegeben.
- **Verträge** rechnen erst ab „Abrechnen ab“; früheres wird nie nachberechnet. Sie bleiben Entwurf, außer man wählt „gleich aktivieren“. Verträge mit Privatkunden, die Hinweise auslösen, bleiben immer Entwurf.
- **Bestände** sind Lagerbelege der Art „Anfangsbestand“. Hat ein Artikel am Ort schon Bestand, wird die Zeile abgelehnt. Ohne Wert gilt der letzte bekannte Einkaufspreis.
- **Angebote** kommen als Entwurf mit alter Nummer und altem Datum. So laufen sie nicht ab, stehen nicht im Kundenportal und lösen nichts aus. Soll der Kunde online annehmen, wird das Angebot einmal aus Nexora One gesendet.
- **Aufträge** kommen offen und nur mit der Menge, die noch fehlt. Früher Geliefertes und Berechnetes bleibt im alten Programm. Es entsteht keine Reservierung und keine Lagerbuchung; geliefert und berechnet wird danach wie sonst.
- **Tickets** behalten ihr ursprüngliches Datum. Zusagefristen (SLA, OLA) laufen für sie nicht, sonst schlüge sofort Alarm. Herkunft und bisheriger Verlauf stehen als interne Notiz; Kunden sehen sie nicht. Das Ticket selbst sieht der Kunde im Portal.
- **Keine Nebenwirkungen:** Während der Übernahme unterdrückt die Datenbank Meldungen, E-Mails und Abläufe für neue Belege und Tickets. Spätere Änderungen lösen sie wie sonst aus.
- **Vertragsguthaben** ist eine eigene Buchung „Anfangsbestand aus der Datenübernahme“ auf dem Vertragskonto. Sie ist ohne Zahlung, Umsatz und Steuer; diese sind im alten Programm gelaufen. Der Vertrag muss schon da sein. Fehlt das genannte Konto, wird es angelegt.
- **Alte Nummer:** Belege und Tickets zeigen „Übernommen, bisherige Nummer …“; die Suche findet sie darüber.
- **Nicht doppelt:** Dieselbe Datei läuft nur einmal, derselbe Beleg oder Vertrag ebenso.
- **Rücknahme** nur als Ganzes und nur, solange nichts bezahlt, gemahnt, im Zahllauf oder aktiviert ist. Bestände und Vertragsguthaben werden gegengebucht. Angebote werden als ersetzt, Aufträge und Tickets als storniert geführt und bleiben nachvollziehbar; ein zurückgenommenes Ticket sieht der Kunde weiter als „Storniert“. Sobald ein Beleg oder Ticket bearbeitet ist oder ein Guthaben verbraucht wurde, geht die Rücknahme nicht mehr. Verträge lassen sich erst zurücknehmen, wenn kein übernommenes Guthaben mehr darauf steht.

## Prüfung

`apps/api/test/takeover.test.ts` und `tests/e2e/import.spec.ts`. Mit Dateien eines echten Altsystems wurde nicht geprüft.

## Offen

- Vertragsdeckung und zugeordnete Geräte, Buchungsjournal, Anhänge zu Belegen und Tickets.
