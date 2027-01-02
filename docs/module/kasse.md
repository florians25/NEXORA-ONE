# Modul Kasse

Registrierkasse für den Laden: am PC im Browser und auf dem iPad. **Noch nie mit einer echten TSE, einem Bondrucker oder einer Kassenlade gelaufen**, nur gegen einen Ersatzserver. Vor dem Echtbetrieb sind eine echte TSE und die Meldung ans Finanzamt nötig, dringend empfohlen ist die Steuerberatung, siehe [unten](#bis-zum-echtbetrieb).

## Umfang

- **Verkaufen**: Artikel suchen oder scannen, Menge, Nachlass und Seriennummer, bar mit Rückgeld, Karte oder beides geteilt. Der Verkauf bucht Lagerabgang, Rechnung und Zahlung in einem Schritt.
- **Aufbau wie an einer Ladenkasse**, am PC und am iPad gleich: links Bon und Ziffernblock, in der Mitte die Warengruppen, rechts die Artikeltasten mit Karte und Bar, unten die Funktionen. Erst Zahl, dann Taste: `3` `×` und Artikel = drei Stück; `10` `%` = Rabatt auf die markierte Zeile; Ziffern und `Art.-Nr.` = Artikel über seine Nummer; `50` und `Bar` = Kunde gibt 50 €. Storno entfernt die markierte Zeile. Die Warengruppen pflegen Sie am Artikel; ohne Gruppe steht er unter „Weitere Artikel“.
- **Freie Position** für alles ohne angelegten Artikel: Text, Menge, Einzelpreis mit Steuer, Einheit und Steuersatz. Über den Stift an der markierten Zeile lassen sich auch bei Artikeln Text und Preis für diesen einen Verkauf ändern; der Artikel bleibt unverändert. Pakete behalten ihren Text und Preis.
- **Rabatt** auf eine Position oder den ganzen Bon, jeweils in Prozent oder Euro. Der Gesamtrabatt gilt zusätzlich zu Positionsrabatten und verteilt sich auf die Steuersätze. Bon, Kundenanzeige und Beleg zeigen vollen Preis und Rabatt; die Rechnung enthält den verringerten Preis. Weil Rechnungen von netto rechnen, kann ein Rabatt in Euro um einen Cent abweichen.
- **Rechnung bezahlen**: offene Rechnungen ganz oder teilweise bar oder mit Karte.
- **Bon** mit allen Angaben nach § 6 KassenSichV und QR-Code, dazu Logo, Steuertabelle, Strichcode der Belegnummer und auf Wunsch ein eigener QR-Code (etwa für Bewertungen, unter „Einrichtung“): auf dem Bildschirm, als PDF in 80 oder 58 mm und für Bondrucker (ESC/POS). Versand als PDF per E-Mail.
- **Rechnung scannen**: Der Strichcode einer Rechnung in der Artikelsuche öffnet sie gleich zum Bezahlen.
- **Belege**: suchen, noch einmal drucken, stornieren, einzelne Positionen zurücknehmen. Der Strichcode eines Bons öffnet den Beleg direkt aus der Artikelsuche. Ein Storno ist ein eigener Gegenbeleg mit Stornorechnung; Geld und Ware gehen zurück.
- **Kassentag**: öffnen, Geld einlegen und entnehmen, zählen, abschließen mit Z-Bon. Eine Differenz verlangt eine Erklärung.
- **Auswertung**: Umsatz nach Stunde oder Tag, Artikel, Warengruppe und Person.
- **Sperren** (Schloss oben oder F4) und mit eigener PIN entsperren, auf Wunsch auch von selbst nach 2 bis 30 Minuten. Der laufende Verkauf bleibt erhalten.
- **Kundenanzeige** auf einem zweiten Bildschirm: Artikel, Rabatt, Summe, Rückgeld, nie Kundendaten.
- **Bon aufs Handy**: Nach dem Bezahlen zeigt die Kundenanzeige einen QR-Code. Er öffnet ohne Anmeldung genau diesen Bon, 30 Tage lang, auch als PDF. Die Datenbank kennt nur die Prüfsumme des Links. Das Telefon des Kunden muss die Adresse des Kundenportals erreichen; abschaltbar je Kasse unter „Einrichtung“.
- **Preisetiketten** aus Artikel und Bestand, siehe [Einkauf und Lager](einkauf-und-lager.md).
- **Prüfung**: Kassendaten nach DSFinV-K 2.4 als ZIP und Prüfdaten der TSE (TAR) unter „Einrichtung“.

## Ladenalltag

Kasse, Verkäuferplatz und Warenausgabe arbeiten mit denselben Vorgängen, egal ob im DOS-Programm, in der Web-Kasse oder in der App.

- **Verkäuferplatz**: Preis, Bestand je Lagerplatz, erwartete Lieferung, Garantie und Alternativen aus derselben Warengruppe nachsehen; größere Einkäufe als **Kaufzettel** drucken. Der Kunde bezahlt damit an der Kasse. Gerechnet wird beim Bezahlen neu; weicht die Summe ab, sagt es die Kasse. Einmal kassiert ist der Zettel **abgegolten** und lässt sich wie ein verworfener nicht noch einmal buchen, auch nicht gleichzeitig an einer zweiten Kasse und auch nicht nach einem Storno; dann schreibt man einen neuen. Das gilt ebenso, solange alle Kassen üben. Gibt es schon eine Kasse im Echtbetrieb, verbraucht ein Übungsverkauf den Zettel nicht.
- **Abholschein**: bezahlte Ware gibt das Lager gegen den Schein heraus. Das Lager ist schon mit dem Verkauf abgebucht, der Schein hält nur die Übergabe fest.
- **Kundenbestellung** mit Anzahlung: wird ein Kundenauftrag mit Reservierung und Bestellvorschlag; bei Abholung rechnet die Kasse die Anzahlung an. Eine Anzahlung geht nur, wenn der Auftrag einen einzigen Steuersatz hat.
- **Gutscheine** verkaufen, auch in Teilbeträgen einlösen, Guthaben prüfen, sperren; eine Rückgabe kann als Gutschein ausgezahlt werden. Es gibt nur Mehrzweckgutscheine. Der ganze Code steht nur auf dem Ausdruck; jeder Druck wird protokolliert.
- **Ladenpreise und Aktionen**: Endpreis je Artikel ab einem Tag, mit Enddatum als Aktion. Eine Aktion geht dem dauerhaften Ladenpreis vor; ein besserer eigener Preis des Kunden bleibt. Ein begonnener Preis ist unveränderlich, nur sein Ende lässt sich setzen (Recht `sales.write`).
- **Aktionen** (Web unter Kunden und Vertrieb, Web-Kasse, DOS `AN`; in der iPhone- und iPad-App zum Nachsehen): ein Angebotszeitraum mit vielen Artikeln. Artikel kommen über Name, Nummer, Strichcode, PLU oder als ganze Warengruppe hinein, mit Festpreis oder Nachlass in Prozent und Preisendung. Beim Freigeben entsteht je Artikel ein Ladenpreis; danach stehen Preise und Beginn fest. Eine laufende Aktion endet mit dem heutigen Tag, eine geplante wird wieder Entwurf. Ansehen `cash.sell`, pflegen `cash.manage`.
- **Coupons und Werbetexte** (Web unter Kunden und Vertrieb, Web-Kasse, DOS `CP`; in der App zum Nachsehen und Einzeldruck): Ein Werbetext steht in seinem Druckzeitraum auf jedem Verkaufsbon oder ab einem Mindestbetrag. Ein Coupon bringt Prozent oder Euro Nachlass, auf Wunsch mit Mindesteinkauf, nur für eine Warengruppe oder nicht auf Aktionsware. Entweder trägt jeder gedruckte Coupon einen eigenen Code und gilt einmal, oder alle teilen sich einen Code wie SOMMER10 und gelten beliebig oft. Höchstens drei Coupons je Bon.
- **Coupon drucken**: je Kasse unter dem Bon mit Trennzeile oder nach dem Schnitt als eigener Zettel (umschaltbar in beide Richtungen auf der Seite Coupons in Web, Web-Kasse und App, in der Einrichtung der Kasse und im DOS-Programm mit `CP` und F8). Ein Nachdruck trägt dieselben Codes; ein stornierter Einkauf macht seine Coupons ungültig.
- **Coupon einlösen**: nach der Ware scannen oder den Code eintippen, ein Coupon je Bon. Er senkt den Preis der passenden Positionen nach allen anderen Rabatten. Fehlt der Mindesteinkauf oder passende Ware, sagt es die Kasse und lässt ihn ungenutzt. Ein Storno gibt ihn wieder frei. Ist ein Coupon ausgegeben, stehen Wert und Bedingungen fest. Ansehen und einlösen `cash.sell`, pflegen und einzeln ausgeben `cash.manage`.
- **Angebotsbericht** je Aktion und je Zeitraum, am Bildschirm, als PDF und CSV: verkaufte Menge, Umsatz, Nachlass zum Normalpreis, geplante Menge und Vergleich mit ebenso vielen Tagen davor. Rückgaben und Stornos sind abgezogen, Übungen zählen nicht. Rohertrag nur mit `sales.internal`.
- **PLU**: Kurznummer mit höchstens fünf Ziffern am Artikel. PLU tippen und Eingabetaste holt den Artikel an jeder Kasse; sie geht Artikelnummern vor. Fehlende Nummern vergibt die Artikelliste auf Knopfdruck.
- **Scanliste**: PLU, Artikelnummer, Preis und Strichcode nach Warengruppe, für alle Kassenartikel, eine Gruppe, eine Aktion oder nur Ware ohne eigenen Strichcode; als PDF, im DOS-Programm (`SL`) auch als Textdruck.
- **Kaufnachweis** ohne Bon über Seriennummer, Artikel, Kunde, Datum oder Betrag, mit Ende der Herstellergarantie laut Artikelstamm.
- **Zählprotokoll** nach Scheinen und Münzen beim Abschluss.
- **Artikel für Kasse oder Dienstleistung**: Zwei Kennzeichen am Artikel steuern, wo er angeboten wird; beides zugleich ist der Normalfall.

## Aufruf

- Am PC unter `/kasse/` oder über „Kasse“ im Menü „Kunden und Vertrieb“. Jedes Gerät merkt sich seine Kasse. F8 heißt bar, F9 Karte.
- Unter eigener Adresse als eigener Container, siehe [Installation](../installation.md#kasse-unter-eigener-adresse).
- Rechte: `cash.sell` zum Verkaufen, `cash.manage` zum Einrichten ([Rollenmatrix](../05-rollenmatrix.md)).

## Bon drucken

- **Am PC** druckt der Browser auf jedem eingerichteten Drucker, auch auf USB-Bondruckern von Epson und Star. Im Druckdialog den Bondrucker wählen, Ränder „Keine“. Ohne Dialog druckt Chrome oder Edge, wenn er mit `--kiosk-printing` startet und der Bondrucker Standarddrucker ist. Die Kassenlade öffnet dann der Druckertreiber.
- **Im DOS-Programm** auf jedem in Windows eingerichteten Bondrucker (USB, Epson oder Star) samt Schublade oder im Netz mit ESC/POS, siehe [DOS-Programm](terminal.md#drucken).
- **Am iPad** über AirPrint oder direkt an einen Bondrucker im Netz (ESC/POS, Port 9100); dabei öffnet auch die Lade.

## Bis zum Echtbetrieb

1. Bei fiskaly einen Vertrag für SIGN DE schließen und API-Zugang für die Echtumgebung anlegen.
2. In der Kasse unter „Einrichtung“ eine Kasse anlegen und die TSE anbinden. Schlüssel liegen verschlüsselt in der Datenbank und erscheinen nie wieder.
3. Mit der Steuerberatung klären: Kasse und Konten (Kassendifferenzen 2309/6969), Verfahrensdokumentation, Umgang mit Rechnungen als Bon.
4. Kasse und TSE innerhalb eines Monats ans Finanzamt melden (§ 146a Abs. 4 AO, über ELSTER). Nexora One übermittelt nichts, zeigt aber die nötigen Nummern und hält das Meldedatum fest.
5. „Echtbetrieb aufnehmen“. Das lässt sich nicht zurücknehmen.

Bis dahin läuft der Übungsbetrieb: Er bucht nichts, **auch keinen Lagerbestand**, und jeder Bon trägt „ÜBUNG“.

## Bestand

Im Echtbetrieb entstehen Lagerabgang, Lieferschein, Rechnung, Zahlung und Bon zusammen in einem Vorgang: entweder alles oder nichts. Dieselbe Übertragung bucht nur einmal, auch wenn das Netz abreißt. Pakete buchen ihre Bestandteile ab, Seriennummern gehen auf „ausgeliefert“. Was nicht da ist, lässt sich nicht verkaufen; greifen zwei Plätze gleichzeitig nach dem letzten Stück, bekommt es einer. Storno und Rückgabe buchen die Ware zurück, auf Wunsch als defekt. Dienstleistungen, freie Positionen und Artikel ohne Bestandsführung ändern den Bestand nicht.

## Regeln

- **Genau einmal**: Die Kennung des Vorgangs vergibt das Gerät. Eine Wiederholung nach Verbindungsabbruch bucht nicht doppelt.
- **Begonnene Vorgänge** meldet die Kasse der TSE mit der ersten Position. Ein Abbruch bleibt als Beleg ohne Umsatz erhalten.
- **Belege sind unveränderlich**; die Datenbank weist Änderungen ab.
- **TSE-Ausfall**: Verkaufen geht weiter, der Bon trägt den Hinweis, der Beleg ist gekennzeichnet. Nachsigniert wird nicht.
- **Ohne Namen** nur bis 250 € brutto (§ 33 UStDV). Darüber fragt die Kasse nach dem Kunden.
- **Karte** heißt: Zahlung am eigenen Kartengerät. Die Kasse löst keine Zahlung aus und speichert keine Kartendaten.
- **Barausgaben** bucht die Kasse auf nicht zugeordnete Kosten. Denselben Beleg nicht zusätzlich unter „Belege“ buchen.
- **Verbindung nötig**: Ohne Server wird nicht verkauft.

- **Die PIN ersetzt keine Anmeldung.** Sie verdeckt die Kasse; die Sitzung läuft weiter. Nach fünf falschen Eingaben beendet der Server die Sitzung. Gespeichert ist nur ein Prüfwert.
- **Preise mit Steuer werden in netto umgerechnet**, weil Rechnung und Bon übereinstimmen müssen. Dadurch kann der Betrag einer freien Position um einen Cent von der Eingabe abweichen (9,99 € wird 9,98 €). Es gilt immer die angezeigte Summe.

## Technik

Migration `0131`: `cash_coupon`, `cash_coupon_print`, `cash_coupon_use`, `cash_register.coupon_cut`. Migration `0128`: `shop_promotion`, `shop_promotion_item`, `product.plu`. Migration `0127`: `shop_price`. Migration `0126`: `cash_voucher`, `cash_voucher_entry`, `cash_slip`, `cash_slip_item`, `cash_pickup`, Kennzeichen am Artikel. Migration `0111`: Rückgabe, eigener QR-Code, Bonversand, PIN. Migration `0100`: `cash_register`, `cash_shift`, `cash_receipt`, `cash_receipt_line`, `cash_receipt_payment`; `payment` erhält `cash_receipt_id` und `money`. Server in `modules/cash/`, Oberfläche in `apps/pos`. Entscheidung: [ADR 0010](../adr/0010-kasse-mit-cloud-tse.md).

## Tests

- `apps/api/test/cash.test.ts`: Übung und Echtbetrieb, Rückgeld, Wiederholung, Storno, Abschluss, Ausfall der TSE, DSFinV-K, Rechte. Die TSE ist ein Ersatzserver (`tse-double.ts`).
- `apps/api/test/cash-promotion.test.ts`: Aktionen, Freigabe, Bericht, PLU, Scanliste, Rechte.
- `apps/api/test/cash-coupon.test.ts`: Coupons und Werbetexte, beide Druckarten, Einlösen, gleichzeitige Kassen, Storno, Rechte.
- `apps/api/test/cash-shop.test.ts`: Gutscheine, Kaufzettel, Abholschein, Kundenbestellung mit Anzahlung, Ladenpreise, Kaufnachweis, Zählprotokoll, Kassendaten.
- `apps/api/test/pos-gateway.test.ts`: eigener Dienst, Freigabeliste, Sitzungen. `packages/domain/test/cash.test.ts`: Steueraufteilung und Summen.
- `tests/e2e/pos.spec.ts`: Verkauf bis Abschluss im Browser mit axe.

## Offen

- Der Schnitt zwischen Bon und Coupon ist auf keinem echten Bondrucker ausprobiert. Aus dem Browser und im Windows-Druck ist jeder Zettel ein eigener Druckauftrag; geschnitten wird nur, wenn der Treiber nach jedem Auftrag schneidet.
- Der niedrigste Preis der 30 Tage davor berücksichtigt nur Ladenpreise und den heutigen Normalpreis; frühere Änderungen am Listenpreis kennt er nicht.
- Echte TSE, Bondrucker, Kassenlade, Scanner und Prüfung der DSFinV-K mit der Prüfsoftware der Finanzverwaltung (IDEA/AmadeusVerify).
- Wird eine Kasse stillgelegt, muss der Betrieb die TSE bei fiskaly selbst außer Betrieb nehmen und die Abmeldung ans Finanzamt schicken.
- Pfand, Trinkgeld, Einzweckgutscheine, Rücknahme von Altgeräten und Kassen ohne Verbindung sind nicht vorgesehen.
