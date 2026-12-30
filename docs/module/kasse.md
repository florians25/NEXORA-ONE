# Modul Kasse

Registrierkasse für den Laden: am PC im Browser und auf dem iPad. **Noch nie mit einer echten TSE, einem Bondrucker oder einer Kassenlade gelaufen**, nur gegen einen Ersatzserver. Vor dem Echtbetrieb sind eine echte TSE und die Meldung ans Finanzamt nötig, dringend empfohlen ist die Steuerberatung, siehe [unten](#bis-zum-echtbetrieb).

## Umfang

- **Verkaufen**: Artikel suchen oder scannen, Menge, Nachlass und Seriennummer, bar mit Rückgeld oder Karte. Nur angelegte Artikel. Der Verkauf bucht Lagerabgang, Rechnung und Zahlung in einem Schritt.
- **Aufbau wie an einer Ladenkasse**, am PC und am iPad gleich: links Bon und Ziffernblock, in der Mitte die Warengruppen, rechts die Artikeltasten mit Karte und Bar, unten die Funktionen. Erst Zahl, dann Taste: `3` `×` und Artikel = drei Stück; `10` `%` = Rabatt auf die markierte Zeile; Ziffern und `Art.-Nr.` = Artikel über seine Nummer; `50` und `Bar` = Kunde gibt 50 €. Storno entfernt die markierte Zeile. Die Warengruppen pflegen Sie am Artikel; ohne Gruppe steht er unter „Weitere Artikel“.
- **Rechnung bezahlen**: offene Rechnungen ganz oder teilweise bar oder mit Karte.
- **Bon** mit allen Angaben nach § 6 KassenSichV und QR-Code: auf dem Bildschirm, als PDF in 80 oder 58 mm und für Bondrucker (ESC/POS).
- **Belege**: suchen, noch einmal drucken, stornieren. Ein Storno ist ein eigener Gegenbeleg mit Stornorechnung; Geld und Ware gehen zurück.
- **Kassentag**: öffnen, Geld einlegen und entnehmen, zählen, abschließen mit Z-Bon. Eine Differenz verlangt eine Erklärung.
- **Prüfung**: Kassendaten nach DSFinV-K 2.4 als ZIP und Prüfdaten der TSE (TAR) unter „Einrichtung“.

## Aufruf

- Am PC unter `/kasse/` oder über „Kasse“ im Menü „Kunden und Vertrieb“. Jedes Gerät merkt sich seine Kasse. F8 heißt bar, F9 Karte.
- Unter eigener Adresse als eigener Container, siehe [Installation](../installation.md#kasse-unter-eigener-adresse).
- Rechte: `cash.sell` zum Verkaufen, `cash.manage` zum Einrichten ([Rollenmatrix](../05-rollenmatrix.md)).

## Bon drucken

- **Am PC** druckt der Browser. Im Druckdialog den Bondrucker wählen, Ränder „Keine“. Ohne Dialog druckt Chrome oder Edge, wenn er mit `--kiosk-printing` startet und der Bondrucker Standarddrucker ist. Die Kassenlade öffnet dann der Druckertreiber.
- **Am iPad** über AirPrint oder direkt an einen Bondrucker im Netz (ESC/POS, Port 9100); dabei öffnet auch die Lade.

## Bis zum Echtbetrieb

1. Bei fiskaly einen Vertrag für SIGN DE schließen und API-Zugang für die Echtumgebung anlegen.
2. In der Kasse unter „Einrichtung“ eine Kasse anlegen und die TSE anbinden. Schlüssel liegen verschlüsselt in der Datenbank und erscheinen nie wieder.
3. Mit der Steuerberatung klären: Kasse und Konten (Kassendifferenzen 2309/6969), Verfahrensdokumentation, Umgang mit Rechnungen als Bon.
4. Kasse und TSE innerhalb eines Monats ans Finanzamt melden (§ 146a Abs. 4 AO, über ELSTER). Nexora One übermittelt nichts, zeigt aber die nötigen Nummern und hält das Meldedatum fest.
5. „Echtbetrieb aufnehmen“. Das lässt sich nicht zurücknehmen.

Bis dahin läuft der Übungsbetrieb: Er bucht nichts, und jeder Bon trägt „ÜBUNG“.

## Regeln

- **Genau einmal**: Die Kennung des Vorgangs vergibt das Gerät. Eine Wiederholung nach Verbindungsabbruch bucht nicht doppelt.
- **Begonnene Vorgänge** meldet die Kasse der TSE mit der ersten Position. Ein Abbruch bleibt als Beleg ohne Umsatz erhalten.
- **Belege sind unveränderlich**; die Datenbank weist Änderungen ab.
- **TSE-Ausfall**: Verkaufen geht weiter, der Bon trägt den Hinweis, der Beleg ist gekennzeichnet. Nachsigniert wird nicht.
- **Ohne Namen** nur bis 250 € brutto (§ 33 UStDV). Darüber fragt die Kasse nach dem Kunden.
- **Karte** heißt: Zahlung am eigenen Kartengerät. Die Kasse löst keine Zahlung aus und speichert keine Kartendaten.
- **Barausgaben** bucht die Kasse auf nicht zugeordnete Kosten. Denselben Beleg nicht zusätzlich unter „Belege“ buchen.
- **Verbindung nötig**: Ohne Server wird nicht verkauft.

## Technik

Migration `0100`: `cash_register`, `cash_shift`, `cash_receipt`, `cash_receipt_line`, `cash_receipt_payment`; `payment` erhält `cash_receipt_id` und `money`. Server in `modules/cash/`, Oberfläche in `apps/pos`. Entscheidung: [ADR 0010](../adr/0010-kasse-mit-cloud-tse.md).

## Tests

- `apps/api/test/cash.test.ts`: Übung und Echtbetrieb, Rückgeld, Wiederholung, Storno, Abschluss, Ausfall der TSE, DSFinV-K, Rechte. Die TSE ist ein Ersatzserver (`tse-double.ts`).
- `apps/api/test/pos-gateway.test.ts`: eigener Dienst, Freigabeliste, Sitzungen. `packages/domain/test/cash.test.ts`: Steueraufteilung und Summen.
- `tests/e2e/pos.spec.ts`: Verkauf bis Abschluss im Browser mit axe.

## Offen

- Echte TSE, Bondrucker, Kassenlade, Scanner und Prüfung der DSFinV-K mit der Prüfsoftware der Finanzverwaltung (IDEA/AmadeusVerify).
- Wird eine Kasse stillgelegt, muss der Betrieb die TSE bei fiskaly selbst außer Betrieb nehmen und die Abmeldung ans Finanzamt schicken.
- Gutscheine, Pfand, Trinkgeld, geteilte Zahlung und Kassen ohne Verbindung sind nicht vorgesehen.
