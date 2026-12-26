# Modul Einkauf und Lager

## Umfang

- **Lagerorte**: Lager, Lagerplätze, Fahrzeuge, Werkstatt, Transit, Quarantäne. Bestand je Artikel, Ort, Zustand, Charge und Eigentümer.
- **Bestandsjournal**, das nur ergänzt wird, mit Abgleich gegen den Bestand. Korrekturen sind Gegenbewegungen.
- **Bedarf** aus Mindestbestand, Kundenauftrag, Serviceauftrag oder manuell; Sammelbestellung je Lieferant.
- **Bestellungen** mit Lieferantenartikeln, Freigabegrenze, PDF, Auftragsbestätigung, Teil-, Über- und Unterlieferung, Restschließung, Storno, neuer Fassung und Direktlieferung.
- **Bestellpositionen** einzeilig auf der Seite der Bestellung, bedient wie im Angebot: Menge, Preis und Rabatt direkt in der Zeile, Reihenfolge per Ziehen oder Menü, Klick öffnet die Details mit Blättern. Dort stehen Konditionen des Lieferanten, letzter Einkauf und Bestand, nach dem Bestellen auch Lieferung, Bestätigung und Berechnung. Passt eine Menge nicht zu Mindestmenge oder Gebinde, schlägt die Zeile die passende vor; bestellt wird, was eingegeben ist. Nicht gespeicherte Zeilen überstehen den Seitenwechsel, nicht aber das Neuladen der Seite.
- **Bedarf und Projekt** hängen an der Position: Beim Ändern eines Entwurfs bleiben sie verbunden. Eine entfernte Position öffnet ihren Bedarf wieder; ist sie einem Projekt oder einer Eingangsrechnung zugeordnet, lässt sie sich nicht entfernen.
- **Wareneingang** mit Seriennummern, Chargen, Befund, Prüfung über Quarantäne, Rücknahme und Rücksendung an den Lieferanten.
- **Belieferung** von Kundenaufträgen: Reservierung, Kommissionierung, Lieferschein, Versandangaben, Übergabe mit freiwilliger Unterschrift, Rücknahme.
- **Material am Serviceauftrag**: Entnahme, Rückgabe, Reservierung, Bedarf. Abrechenbares Material steht im Leistungsnachweis und im Fakturavorrat.
- **Umlagerung, Inventur** (offen oder verdeckt), **Serienakte**, Gerät aus Seriennummer, QR-Etiketten als PDF, Suche nach Nummern.
- **Eingangsrechnungen** mit Dreifachabgleich, Fracht, Dienstleistungen, Toleranz, begründeter Freigabe, Gutschriften und Originaldatei.
- **Kundenportal**: eigene Lieferungen mit Seriennummern und Lieferschein.

## Datenmodell (Migration `0011_supply.sql`)

| Bereich | Tabellen |
|---|---|
| Stammdaten | `stock_location`, `supply_settings`, `product_supplier`, `product_planning` |
| Bestand | `stock_movement` (Journal), `stock_balance`, `stock_document`, `stock_batch`, `stock_serial`, `serial_asset`, `stock_reservation` |
| Inventur | `stock_count`, `stock_count_item` |
| Einkauf | `purchase_request`, `purchase_order`, `purchase_order_item`, `goods_receipt`, `goods_receipt_item` |
| Lieferung | `delivery`, `delivery_item`, `delivery_item_serial`, `delivery_handover` |
| Rechnung | `supplier_invoice` und `supplier_invoice_item` (Migration 0009, nur ergänzt), `supplier_invoice_file` |
| Technik | `supply_operation` (Wiederholschutz), `supply_pdf` (festgeschriebene Belege) |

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
- **Gleichzeitige Entnahmen** laufen über gesperrte Bestandszeilen; der Bestand kann nicht negativ werden. Wiederholte Buchungen erkennt der Server an der Vorgangsnummer.
- **Direktlieferung**: Der Eingang bucht nach Transit und zugleich die Lieferung an den Kunden.
- **Ware für einen Kundenauftrag** wird beim Eingang automatisch reserviert.
- **Kommissionierung** nimmt je Position auch mehrere Entnahmeorte und andere Exemplare als geplant an. Weniger als geplant verlangt einen Grund; er steht in der internen Notiz, der Rest bleibt am Auftrag offen. Oberfläche und App nutzen dieselben Funktionen.
- **Lieferungen** setzen einen Kundenauftrag voraus. Rabatte des Auftrags sind im abrechenbaren Einzelpreis enthalten.
- **Rücknahme** nimmt die Berechnung zurück, liefert Ersatz oder lässt sie bestehen. Ein vorhandenes Gerät zur Seriennummer wird ausgemustert.
- **Geräte aus Lieferungen**: Nach dem Buchen fragt die Lieferung, ob die Exemplare in die Geräteliste des Kunden sollen: anlegen, verbinden oder auslassen. Gibt es dort schon ein Gerät mit gleicher Seriennummer, wird es verbunden, nie doppelt angelegt. Lieferung, Exemplar und Gerät verweisen aufeinander.
- **Kostenaufteilung** an der Eingangsrechnung: Stand je Position mit Verweis. Zurückweisen und Verwerfen löschen Entwürfe; Ändern verlangt, sie vorher zu verwerfen.
- **PDF** werden beim Buchen festgeschrieben. Die Übergabe erzeugt eine zweite Fassung des Lieferscheins.
- **Verdeckte Inventur** zeigt die Sollmenge erst nach dem Sichern einer Zählmenge.
- Der Abschnitt „Bestand und Lieferanten“ (`fragment/ProductSupply`, `service/ProductSupply.ts`) lässt sich in die Artikelseite des Vertriebs einsetzen. Bisher steht er nur auf der Bestandsseite.

## Offen

- **Versand der Bestellung**: Das PDF geht außerhalb der Anwendung an den Lieferanten.
- **Kein Kamerascanner** in der Weboberfläche; die iOS-App scannt mit der Kamera. Handscanner arbeiten wie eine Tastatur; der QR-Code auf dem Etikett öffnet die Seite über die Kamera des Telefons.
- Keine Anbindung an Versanddienste, keine Paketmarken, keine Sendungsverfolgung.
- Keine Übernahme von Rechnungsdaten aus E-Rechnungen; das Original wird nur aufbewahrt.
- Keine Bestandsbewertung, keine Lieferung ohne Kundenauftrag, keine Reparaturabwicklung.
- Der Status des Kundenauftrags ändert sich durch Lieferungen nicht.
