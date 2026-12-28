# Modul Datenübernahme

Holt offene Posten, laufende Verträge und Anfangsbestände aus einem bisherigen Programm. Code: `apps/api/src/modules/takeover/`, Migration `0051_data_takeover.sql`, Seite `Takeover` unter Verwaltung → Datenübernahme.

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

Partner werden über die eigene Nummer, dann die bisherige Nummer, dann den genauen Namen gefunden; ist das nicht eindeutig, wird die Zeile abgelehnt. Die bisherige Nummer kommt mit dem Partnerimport (Spalte „Bisherige Nummer“ oder „Kundennummer“), steht am Partner und wird von der Suche gefunden. Mehrdeutige Beträge wie „1.234“ werden abgelehnt; „1.234,00“ ist eindeutig.

## Datenmodell

`import_run` (Art, Datei, Prüfsumme, Versuch), `import_row` (Zeile → Posten, Vertrag oder Lagerbeleg), `import_withdrawal` (Rücknahme, unveränderlich); `open_item.import_id`, `original_amount`, `tax_rate`, `tax_on_payment`; `contract.previous_number`.

## Entscheidungen

- **Offener Posten statt Rechnung:** Es entsteht kein Beleg dieses Systems, keine Nummer, keine Buchung und kein Umsatz im Controlling. Zahlen, Skonto, Verrechnen und Mahnen laufen wie sonst; die Mahnung nennt den ursprünglichen Rechnungsbetrag.
- **Buchführung:** Belege ab Beginn der Buchführung werden abgelehnt, weil Erlös und Steuer fehlten. Eröffnungswerte der Sammelkonten bucht die Buchhaltung von Hand; bis dahin meldet die Prüfliste des Monatsabschlusses eine Abweichung.
- **Steuer:** Der Satz wird nur für Skonto, Ausbuchung und Istversteuerung gebraucht. Belege mit zwei Sätzen kommen in zwei Zeilen. Die Behandlung ist nicht steuerlich freigegeben.
- **Verträge** rechnen erst ab „Abrechnen ab“; früheres wird nie nachberechnet. Sie bleiben Entwurf, außer man wählt „gleich aktivieren“. Verträge mit Privatkunden, die Hinweise auslösen, bleiben immer Entwurf.
- **Bestände** sind Lagerbelege der Art „Anfangsbestand“. Hat ein Artikel am Ort schon Bestand, wird die Zeile abgelehnt. Ohne Wert gilt der letzte bekannte Einkaufspreis.
- **Nicht doppelt:** Dieselbe Datei läuft nur einmal, derselbe Beleg oder Vertrag ebenso.
- **Rücknahme** nur als Ganzes und nur, solange nichts bezahlt, gemahnt, im Zahllauf oder aktiviert ist. Bestände werden gegengebucht.

## Prüfung

`apps/api/test/takeover.test.ts` und `tests/e2e/import.spec.ts`. Mit Dateien eines echten Altsystems wurde nicht geprüft.

## Offen

- Vertragskonten mit Guthaben, Vertragsdeckung und zugeordnete Geräte, Buchungsjournal, offene Angebote und Aufträge, Tickets.
