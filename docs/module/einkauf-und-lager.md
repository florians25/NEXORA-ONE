# Modul Einkauf und Lager

## Umfang

- **Lagerorte**: Lager, Lagerplätze, Fahrzeuge, Werkstatt, Transit, Quarantäne. Bestand je Artikel, Ort, Zustand, Charge und Eigentümer.
- **Bestandsjournal**, das nur ergänzt wird, mit Abgleich gegen den Bestand. Korrekturen sind Gegenbewegungen.
- **Bestellvorschläge** (Bedarf) aus Mindestbestand, Kundenauftrag, Serviceauftrag, Reparatur oder manuell; Sammelbestellung je Lieferant.
- **Lieferanten je Artikel**, auch für Dienstleistungen und Pauschalen: Artikelnummer und Bezeichnung beim Lieferanten, Preis mit Gültigkeit, Staffelpreise, Mindestmenge, Gebinde, Lieferzeit, letzter Einkauf; Hauptlieferant oder gesperrt. Neue Bestellpositionen nehmen den Preis der erreichten Staffel; gesperrte Lieferanten schlägt der Bedarf nicht vor. Ein abgelaufener Preis wird markiert, aber weiter vorgeschlagen.
- **Bestellungen** mit Lieferantenartikeln, Freigabegrenze, PDF, Auftragsbestätigung, Teil-, Über- und Unterlieferung, Restschließung, Storno, neuer Fassung und Direktlieferung.
- **Bestellpositionen** einzeilig auf der Seite der Bestellung, bedient wie im Angebot: Menge, Preis und Rabatt direkt in der Zeile, Reihenfolge per Ziehen oder Menü, Klick öffnet die Details mit Blättern. Dort stehen Konditionen des Lieferanten, letzter Einkauf und Bestand, nach dem Bestellen auch Lieferung, Bestätigung und Berechnung. Passt eine Menge nicht zu Mindestmenge oder Gebinde, schlägt die Zeile die passende vor; bestellt wird, was eingegeben ist. Nicht gespeicherte Zeilen überstehen den Seitenwechsel, nicht aber das Neuladen der Seite.
- **Bedarf und Projekt** hängen an der Position: Beim Ändern eines Entwurfs bleiben sie verbunden. Eine entfernte Position öffnet ihren Bedarf wieder; ist sie einem Projekt oder einer Eingangsrechnung zugeordnet, lässt sie sich nicht entfernen.
- **Lieferantenanfragen** fürs Lager, für einen Kundenauftrag, eine Reparatur oder ausgewählten Bedarf: mehrere Lieferanten anfragen, je Lieferant ein PDF, Angebote mit Preis, Liefertag und Versandkosten erfassen, vergleichen und daraus bestellen, bei einem Lieferanten oder je Artikel getrennt.
- **Rahmenvereinbarungen**: Gesamtmengen, Nettopreise und Laufzeit einmal mit einem Lieferanten vereinbaren und in Teilen abrufen. Ein Abruf ist ein gewöhnlicher Bestellentwurf zum vereinbarten Preis. Je Position steht, was vereinbart, abgerufen, geliefert und offen ist.
- **Bestellt für** Lager, Kundenauftrag oder Reparatur: Beim Anlegen gewählt, stehen die fehlenden Artikel schon in der Bestellung. Der Bezug steht an Liste, Kopf, Position und im Wareneingang.
- **Zuordnung beim Eingang**: Ware geht auch in Teilmengen an den Auftrag, die Reparatur oder den Serviceauftrag, für den sie bestellt wurde. Teilen sich mehrere eine Position, zählt der früheste Bedarfstermin. Storno nimmt die Zuordnung zurück.
- **Wareneingang** mit Seriennummern, Chargen, Befund, Prüfung über Quarantäne, Rücknahme und Rücksendung an den Lieferanten.
- **Preisetiketten** für den Laden (Artikel, Artikelliste, Bestand): Bezeichnung, Endpreis mit Steuer und Strichcode für die Kasse, einzeln auf Etiketten und P-touch-Band oder auf A4-Bögen mit 24, 40 oder 65 Stück ab dem ersten freien Platz. Der Preis ist derselbe, den die Kasse berechnet. Strichcode ist die GTIN, sonst die Artikelnummer.
- **Grundbestand buchen** (Lager, Knopf „Grundbestand buchen“): Erstausstattung für alle Lagerartikel, die noch nie gebucht wurden, mit Mengen nach Verkaufspreis (Vorgabe 20 Kabel und Kleinteile, dann 10, 5, 3, 2 und 1; je Zeile änderbar). Gebucht wird in Schüben zu 500 Artikeln auf Belege der Art „Anfangsbestand“ mit dem Grund „nicht gezählt“. Artikel mit Seriennummer oder Charge bleiben außen vor.
- **Vorgangsseiten:** Bestellung, Anlieferung, Wareneingang und Lieferung zeigen Lieferant oder Kunde mit Anschrift, Bezug, Termine und Beträge, die Positionen mit Artikel- und Herstellernummer sowie bestellter, angekündigter, gelieferter und offener Menge. Eine angekündigte Lieferung steht in der Prozesskette auf „Angekündigt“, bis Ware eingeht (Migration 0132).
- **Aufkleber für Teile** einer Reparatur oder eines Serviceauftrags direkt nach dem Wareneingang, siehe [Werkstatt](werkstatt-und-wartung.md#etiketten).
- **Anlieferungen** zu einer Bestellung: Termin, Lieferscheinnummer, Sendung und Packstücke anmelden, auf mehrere Termine teilen, direkt vereinnahmen. Sichtbar an Bestellung und Kundenauftrag.
- **Teillieferungen und Liefersplit**: mehrere geplante Lieferungen je Kundenauftrag nebeneinander, Aufteilung nach Menge oder Lagerort, geplanter Tag mit Überfälligkeit, Restmengen schließen und wieder öffnen, Vorgabe „nur komplett liefern“. Der Lieferschein nennt bei Teillieferungen bestellte, gelieferte und offene Menge.
- **Sammellieferung**: ein Lieferschein für mehrere offene Aufträge desselben Kunden mit demselben Lieferziel. Beim Vorbereiten einer Lieferung stehen die Positionen der anderen Aufträge mit Menge 0 darunter; wer eine Menge einträgt, nimmt sie mit. Lieferschein, Portal und Lieferung nennen je Position den Auftrag.
- **Belieferung** von Kundenaufträgen: Reservierung, Kommissionierung, Lieferschein, Versandangaben, Übergabe mit freiwilliger Unterschrift, Rücknahme.
- **Reklamationen** von Kunden und bei Lieferanten: siehe [Reklamationen](reklamationen.md).
- **Lieferung ohne Kundenauftrag** („Ohne Auftrag liefern“ bei den Lieferungen): Kunde und Ware genügen. Der Auftrag für Preis und Rechnung entsteht im Hintergrund, auf Wunsch ohne Berechnung.
- **Bedarf melden** findet jeden aktiven Artikel, auch ohne Lagerführung. Am Serviceauftrag gemeldeter Bedarf steht dort mit Stand, Bestellung und Lieferant, ebenso in dessen Verlauf.
- **Material am Serviceauftrag**: Entnahme, Rückgabe, Reservierung, Bedarf. Abrechenbares Material steht im Leistungsnachweis und im Fakturavorrat.
- **Umlagerung, Inventur** (offen oder verdeckt), **Serienakte**, Gerät aus Seriennummer, QR-Etiketten als PDF, Suche nach Nummern.
- **Eingangsrechnungen** mit Dreifachabgleich, Fracht, Dienstleistungen, Toleranz, begründeter Freigabe, Gutschriften und Originaldatei.
- **Kundenportal**: eigene Lieferungen mit Seriennummern und Lieferschein.

## Datenmodell (Migration `0011_supply.sql`)

| Bereich | Tabellen |
|---|---|
| Stammdaten | `stock_location`, `supply_settings`, `product_supplier`, `product_supplier_price`, `product_planning` |
| Bestand | `stock_movement` (Journal), `stock_balance`, `stock_document`, `stock_batch`, `stock_serial`, `serial_asset`, `stock_reservation` |
| Inventur | `stock_count`, `stock_count_item` |
| Einkauf | `purchase_request`, `purchase_order`, `purchase_order_item`, `goods_receipt`, `goods_receipt_item` |
| Lieferantenanfrage | `supplier_inquiry`, `supplier_inquiry_item`, `supplier_inquiry_supplier`, `supplier_inquiry_price` |
| Rahmenvereinbarung | `purchase_agreement`, `purchase_agreement_item`; `purchase_order_item.agreement_item_id` (Migration 0050) |
| Lieferung | `delivery`, `delivery_item`, `delivery_item_serial`, `delivery_handover` |
| Teillieferung | `delivery_closure` (nur anfügen), `delivery_rule` |
| Anlieferung | `inbound_delivery`, `inbound_delivery_item` |
| Rechnung | `supplier_invoice` und `supplier_invoice_item` (Migration 0009, nur ergänzt), `supplier_invoice_file` |
| Technik | `supply_operation` (Wiederholschutz), `supply_pdf` (festgeschriebene Belege), `supply_mail` (Versandnachweise), `supply_reply` und `supply_reply_file` (Antworten der Lieferanten, Migration 0086) |

Alle Tabellen haben `tenant_id`, Row Level Security, zusammengesetzte Fremdschlüssel und Audit-Trigger.

## Rechte

| Recht | Bedeutung |
|---|---|
| `stock.read` | Bestand, Bewegungen, Wareneingänge und Lieferungen sehen |
| `stock.write` | Bestand buchen, Ware annehmen, liefern, zählen, Bedarf melden |
| `purchase.read` | Bestellungen, Einkaufspreise und Eingangsrechnungen sehen |
| `purchase.write` | Bestellungen und Eingangsrechnungen erfassen |
| `purchase.approve` | Bestellungen und Eingangsrechnungen freigeben |
| `order.read` | als Kunde eigene Lieferungen sehen |

## Entscheidungen

- **Übergabe an die Finanzbuchhaltung** ist der Status `approved` der Eingangsrechnung. Das Modul ruft dort nichts auf und bucht nichts.
- **Kein Bestandswert.** Jede Bewegung trägt nur ihre Kostengrundlage. Eine Bewertung verlangt eine Festlegung mit der Steuerberatung.
- **Eigene Freigabe** ist erlaubt, damit Einpersonenbetriebe arbeiten können. Beleg und Protokoll weisen sie aus.
- **Rahmenmenge**: Auch Bestellentwürfe verbrauchen sie. Storno, entfernte Positionen und geschlossene Restmengen geben sie frei. Mehr als vereinbart lässt sich nicht abrufen, auch nicht gleichzeitig.
- **Abgeschlossene Rahmenvereinbarungen** stehen mit Mengen und Preisen fest; ändern lassen sich nur Laufzeitende, Nummer beim Lieferanten und interne Notiz. Ab der Freigabegrenze schließt nur ab, wer Bestellungen freigeben darf. Jeder Abruf durchläuft zusätzlich die normale Freigabe.
- **Bedarf** wird beim Zusammenfassen zu Bestellungen automatisch aus einer laufenden Rahmenvereinbarung bestellt, wenn dort die ganze Menge noch offen ist, sonst zu den üblichen Konditionen.
- **Gleichzeitige Entnahmen** laufen über gesperrte Bestandszeilen; der Bestand kann nicht negativ werden. Wiederholte Buchungen erkennt der Server an der Vorgangsnummer.
- **Direktlieferung**: Der Eingang bucht nach Transit und zugleich die Lieferung an den Kunden.
- **Ware für einen Kundenauftrag** wird beim Eingang automatisch reserviert.
- **Kommissionierliste** als PDF mit Strichcode für noch nicht gebuchte Lieferungen, nach Lagerplatz sortiert (Knopf an der Lieferung).
- **Kommissionierung** nimmt je Position auch mehrere Entnahmeorte und andere Exemplare als geplant an. Weniger als geplant verlangt einen Grund; er steht in der internen Notiz, der Rest bleibt am Auftrag offen. Oberfläche und App nutzen dieselben Funktionen.
- **Jede Lieferung hat einen Kundenauftrag.** Wer ohne liefert, bekommt ihn im Hintergrund mit den hinterlegten Kundenpreisen; so laufen Bestand, Abrechnung und Rücknahme überall gleich. Das verlangt `stock.write` und `sales.write`. Wird der Lieferentwurf verworfen, ist auch dieser Auftrag storniert. Rabatte des Auftrags sind im abrechenbaren Einzelpreis enthalten.
- **Eingeplante Mengen** offener Lieferentwürfe sind für weitere Lieferungen desselben Auftrags vergeben. Ohne genannten Lagerort nimmt der Server erst Reserviertes, dann freien Bestand.
- **Sammellieferung**: Welche Aufträge dazugehören, steht allein an den Positionen (`delivery_item` → `sales_item`, Ansicht `delivery_order`); `delivery.sales_document_id` ist der Auftrag der ersten Position. Bestand, Reservierung, Fakturavorrat mit Auftragsrabatt, Belegfluss, Projektkosten und Rücknahme laufen je Position auf ihren eigenen Auftrag. „Nur komplett liefern“ gilt je Auftrag: Er darf ganz mitgehen oder ganz in eine eigene Lieferung wechseln. Alle beteiligten Aufträge werden in fester Reihenfolge gesperrt. Ein fremder Kunde wird abgelehnt.
- **Kundenaufträge schließen sich selbst**, sobald alles geliefert oder geschlossen und jede Leistung übergeben ist. Eine Rücknahme mit Ersatz oder eine wieder geöffnete Restmenge öffnet sie wieder; von Hand abgeschlossene bleiben zu.
- **Liefersplit** geht bis zur Buchung. Orte, Chargen und Seriennummern wandern mit; ohne Auswahl die letzten Exemplare. Kommissioniertes bleibt kommissioniert.
- **Restmenge schließen** verlangt eine Begründung, gibt Reserviertes frei und lässt sich nur durch einen Gegeneintrag zurücknehmen. Die geschlossene Menge wird nicht berechnet, weil nur gelieferte Ware abrechenbar wird.
- **Nur komplett liefern** wird beim Anlegen, Teilen und Buchen geprüft. Direktlieferungen des Lieferanten sind ausgenommen, weil die Ware dann schon unterwegs ist.
- **Liefermeldung durch den Lieferanten**: „Link für den Lieferanten“ an der Bestellung oder als Zeile in der Bestell-E-Mail (abwählbar). Er meldet ohne Anmeldung Tag, Mengen, Lieferschein- und Sendungsnummer; daraus entsteht eine Anlieferung mit dem Vermerk „Vom Lieferanten gemeldet“, und das Lager bekommt eine Mitteilung. Er sieht Positionen und offene Mengen, nie Preise, Kunden oder interne Notizen. Der Link gilt, solange die Bestellung offen ist (`supplier_link`, nur Prüfsumme gespeichert); zurückziehen geht derzeit nur über die API.
- **Anlieferungen** buchen keinen Bestand. Ein Wareneingang mit Bezug erledigt die Anlieferung, auch wenn weniger kam; der Rest bleibt an der Bestellung offen. Ohne Bezug verringert der Eingang die früheste Ankündigung. Storno des Eingangs öffnet sie wieder, eine neue Fassung oder das Ende der Bestellung verwirft sie.
- **Lieferantenanfrage**: Positionen stehen fest, sobald sie als angefragt gilt; Lieferanten lassen sich danach noch ergänzen. Das PDF nennt weder andere Lieferanten noch den Kunden. Verglichen wird netto einschließlich Versandkosten. Als günstigstes Angebot gilt nur ein vollständiges, nicht abgelaufenes.
- **Versand per E-Mail**: Bestellte Bestellungen, laufende Anfragen und abgeschlossene Rahmenvereinbarungen gehen mit genau dem festgeschriebenen PDF hinaus, jede Anfrage je Lieferant einzeln. Vorgeschlagen wird der Ansprechpartner der Bestellung, sonst die zuletzt genutzte Adresse des Lieferanten, sonst die aus seinen Stammdaten. Am Beleg steht, wann was an wen ging und ob es zurückkam. Ob wirklich gesendet wird, bestimmt die Versandart unter „Kommunikation"; ab Werk ist sie aus. Die Texte sind Vorlagen und lassen sich ändern.
- **Antworten der Lieferanten** stehen als Verlauf „Nachrichten“ an Bestellung, Anfrage und Rahmenvereinbarung, sobald der Postfachabruf unter „Kommunikation" eingerichtet ist. Dann trägt die gesendete Nachricht eine Antwortadresse mit signierter Kennung; ohne Abruf bleibt es bei der Adresse der sendenden Person, und die Antwort erscheint nicht in der Anwendung.
  - Von selbst zugeordnet wird nur, was eine gültige Kennung trägt und von einer Adresse kommt, die beim Lieferanten steht oder an die der Beleg ging. Alles andere steht mit Grund als „Bitte prüfen“ am vermuteten Beleg und in der Prüfablage: „Übernehmen“ oder „Verwerfen“, auf Wunsch wird der Absender Ansprechpartner. Ein Ticket entsteht nie von selbst.
  - Text und Anhänge sind danach unveränderlich. Gelesen ist eine Antwort, wenn jemand sie so markiert, erneut sendet oder das Angebot erfasst. Bis dahin zeigen die Listen „Neue Antwort“, auch als Filter; die Glocke meldet sich bei der Person, die den Beleg zuletzt gesendet hat.
  - „Als Angebot ablegen“ legt eine Kopie des Anhangs in die Dokumentenablage der Anfrage, beim Lieferanten. Die Preise trägt weiterhin jemand ein. Verlangt `purchase.write` und `document.write`.
- **Storno an den Lieferanten**: Wer die Bestellung oder Anfrage per E-Mail bekam, bekommt nach dem Stornieren oder Verwerfen die Absage angeboten, ohne Anhang und ohne den internen Grund. Ohne vorherigen Versand gibt es keine Absage.
- **Verlängerte Rahmenvereinbarung**: Ein anderes Laufzeitende schreibt eine neue Fassung des PDF fest, die früheren bleiben erhalten. Bestellt jemand einen Artikel von Hand, für den eine Vereinbarung läuft, weist die Bestellung darauf hin.
- **Herstellerteilenummer (MPN)** kommt aus dem Artikel und lässt sich an jeder Bestell- und Anfrageposition eintragen, auch ohne Artikel. Sie steht auf dem PDF und bleibt dort, wenn sich der Artikel ändert.
- **Bestellen aus der Anfrage** legt je Lieferant einen Bestellentwurf mit den angebotenen Preisen an, Versandkosten als eigene Position. Was nicht bestellt wird, bleibt offener Bedarf. Solange ein Bedarf angefragt ist, lässt er sich nicht daneben bestellen; Verwerfen gibt ihn frei.
- **Rücknahme** nimmt die Berechnung zurück, liefert Ersatz oder lässt sie bestehen. Ein vorhandenes Gerät zur Seriennummer wird ausgemustert.
- **Geräte aus Lieferungen**: Nach dem Buchen fragt die Lieferung, ob die Exemplare in die Geräteliste des Kunden sollen: anlegen, verbinden oder auslassen. Gibt es dort schon ein Gerät mit gleicher Seriennummer, wird es verbunden, nie doppelt angelegt. Lieferung, Exemplar und Gerät verweisen aufeinander.
- **Kostenaufteilung** an der Eingangsrechnung: Stand je Position mit Verweis. Zurückweisen und Verwerfen löschen Entwürfe; Ändern verlangt, sie vorher zu verwerfen.
- **PDF** werden beim Buchen festgeschrieben. Die Übergabe erzeugt eine zweite Fassung des Lieferscheins.
- **Verdeckte Inventur** zeigt die Sollmenge erst nach dem Sichern einer Zählmenge.
- Der Abschnitt „Bestand und Lieferanten“ (`fragment/ProductSupply`, `service/ProductSupply.ts`) lässt sich in die Artikelseite des Vertriebs einsetzen. Bisher steht er nur auf der Bestandsseite.

## Offen

- **Rahmenvereinbarungen**: Ob eine Abnahmepflicht besteht, regelt der Vertragstext, nicht die Anwendung.
- **Rücksendungen (RMA)** werden nicht aus der Anwendung per E-Mail versendet; Antworten dazu lassen sich deshalb nicht zuordnen.
- **Kamerascan im Web** braucht HTTPS und die Erlaubnis im Browser. Geprüft ist er mit einer nachgestellten Kamera in Chromium, nicht mit echten Telefonen und nicht in Safari. Gelesen werden QR, Data Matrix, Code 128, Code 39, EAN und UPC.
- Preise aus Angeboten der Lieferanten werden von Hand erfasst; das Original lässt sich je Lieferant als Datei an der Anfrage ablegen (Klammer in der Zeile, braucht `document.write`).
- Keine Anbindung an Versanddienste, keine Paketmarken, keine Sendungsverfolgung.
- E-Rechnungen übernimmt die Buchhaltung unter „E-Rechnungseingang“; die Positionen werden dabei der Bestellung zugeordnet, soweit das eindeutig ist.
- Keine Bestandsbewertung.
- Lieferavise per EDI (DESADV) werden nicht empfangen; Lieferanten melden über ihren Link.
