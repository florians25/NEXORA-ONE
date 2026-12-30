# Suche und Zusammenführen von Geschäftspartnern

## Globale Suche

`GET /api/v1/search?q=&type=&top=` (`modules/search.ts`) durchsucht Partner, Ansprechpartner, Standorte, Tickets, Serviceaufträge, Projekte, Reparaturen, Geräte, Angebote, Kundenaufträge, Verträge, Rechnungen, Bestellungen, Lieferantenanfragen, Artikel, Dokumente (Titel und Nummer) und Wissensartikel. In der Kopfzeile erscheinen Vorschläge, die Eingabetaste öffnet die Ergebnisseite `#/search?q=…&type=…`, Strg+K (Befehl+K) führt von überall ins Suchfeld.

- **Rechte je Art.** Jede Art verlangt ihr Leserecht, Rechnungen zusätzlich `invoice.internal`. Datenschutzunterlagen findet nur `privacy.manage`. Kundenzugänge finden allein eigene Partnerdaten, Tickets, Serviceaufträge und Geräte.
- **Reihenfolge.** Genaue Nummer, Nummernanfang, Titelanfang, Text. Alle Wörter müssen vorkommen.
- **Geschwindigkeit.** `LIKE` nutzt hinter Row Level Security keinen Index. Die Datenbankfunktion `search_candidates` prüft Mandant und Kunde deshalb selbst, sucht über Trigramm-Indizes und liefert nur Kennungen; die Angaben dazu liest die Suche wieder durch Row Level Security. Gemessen mit 200.000 Tickets, je 50.000 Partnern, Aufträgen, Angeboten und Rechnungen, 100.000 Geräten: Funktion 1 bis 260 ms je Art, ohne sie 590 ms allein für Tickets; ganze Anfrage über alle Arten 0,07 bis 1,1 s auf einem stark ausgelasteten Rechner.
- **Neue Art aufnehmen:** Zweig in `search_candidates` (neue Migration), Index mit genau demselben Ausdruck, Eintrag in `SEARCH_TYPES` und `model/searchFormatter.ts`. `search.test.ts` vergleicht Ausdruck und Index.

## Strichcode scannen

Ein Scanner im Suchfeld (oder die Kamera) öffnet den Vorgang ohne Umweg über die Trefferliste. `GET /api/v1/scan?code=` (`modules/scan.ts`) vergleicht nur ganze Nummern: alle gedruckten Belegnummern, dann Kassenbons (`K1-12` führt zur Rechnung), RMA-Nummern, zuletzt Seriennummern, GTIN und frühere Nummern. Auch die QR-Codes unserer Etiketten löst sie auf. Passt nichts oder mehreres, folgt die normale Suche. Tippt der Scanner mit englischer Tastaturbelegung `ß` statt `-`, wird der Code trotzdem erkannt. Neue Belegart mit Strichcode: Eintrag in `SCAN_TYPES`.

## Zusammenführen (C-02)

Dubletten und Zusammenführen verlangen `partner.merge` (Vorgabe: Inhaber), das Zusammenführen selbst eine frische Bestätigung.

1. **Dublettenliste** nennt übereinstimmende Merkmale: USt-IdNr., E-Mail, Telefon, Website, Name ohne Rechtsform, ähnlicher Name am selben Ort. Paare lassen sich als verschieden vermerken.
2. **Vorschau** vergleicht Feld für Feld und zeigt, was übergeht, was bleibt, was verhindert und was Kundenzugänge danach neu sehen. Sie ändert nichts.
3. **Zusammenführen** läuft in einer Transaktion und nur für genau den Stand der Vorschau; sonst antwortet der Server mit `PARTNER_MERGE_CHANGED`.

### Regel je Tabelle

`modules/partners/merge-map.ts` entscheidet für jede Tabelle mit Partnerbezug, ob Zeilen umgehängt werden oder stehen bleiben. `partner-merge.test.ts` vergleicht die Liste mit dem Datenbankkatalog: **Eine neue Tabelle mit Partnerbezug lässt den Test scheitern, bis sie eingetragen ist.**

- Laufendes geht mit Verlauf über. Festgeschriebenes, Abgeschlossenes und das Protokoll bleiben unverändert beim stillgelegten Partner.
- Was über Fremdschlüssel, Belegfluss oder Abrechnungsquelle mit einem bleibenden Beleg zusammenhängt, bleibt ebenfalls.
- Bliebe dadurch etwas Offenes zurück (Angebot, laufender Vertrag, offener Posten, aktives Mandat), lehnt der Server mit Begründung ab. Oft hilft, die Richtung zu tauschen.
- Ansprechpartner und Standorte, die ein bleibender Beleg braucht, bleiben und werden für das Ziel kopiert.
- Hat das Ziel eine eindeutige Angabe schon (Segment, IBAN, Konditionen), gilt die des Ziels.
- Verschiedene USt-IdNrn., Löschsperren und stillgelegte Ziele verhindern das Zusammenführen.
- Der stillgelegte Partner ist archiviert, trägt `MergedIntoID` und nimmt weder Änderungen noch neue Vorgänge an. Die Suche führt von ihm zum Ziel.

### Kundenzugänge

Über jeden Zugang des stillgelegten Partners wird einzeln entschieden: sperren (Vorgabe) oder zum Ziel umhängen (verlangt `user.manage`). Seine Sitzungen und App-Anmeldungen enden in beiden Fällen. Sieht irgendein Zugang danach mehr als vorher, nennt die Vorschau Personen und Umfang, und der Server verlangt eine ausdrückliche Bestätigung.

## Nicht enthalten

- Rückgängig machen. Werte eigener Felder am Partner werden nicht übertragen, die Vorschau weist darauf hin.
- Kunden mit laufenden Verträgen, offenen Angeboten oder offenen Posten lassen sich nicht aufgeben, nur als Ziel verwenden.
- Volltextsuche in Dokumenten und Nachrichten. Ansprechpartner werden nur mit ihrem Partner zusammengeführt, nicht untereinander.
- Die Dublettensuche dauerte mit 50.000 Partnern rund 6 s; höchstens 200 Paare werden gezeigt.
