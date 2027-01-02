# Modul Vertrieb

Migrationen `0010_sales.sql` und `0034_cost_estimates.sql`, API unter `apps/api/src/modules/sales/`, Rechenregeln in `packages/domain/src/sales.ts`, Oberfläche unter `apps/web/webapp` (Controller `Sales*`, `Product*`, `Lead*`, `Pipeline`, `Opportunity`, `Quotes`, `PriceList`).

## Umfang

- **Artikel:** eine Auswahl „Artikelart“ für Dienstleistung, Pauschale, Handelsware, Ersatzteil, Verbrauchsmaterial, Zubehör, Lizenz und Servicepaket. Das Formular zeigt nur die Felder der gewählten Art. Dazu Liste mit Marge und Hauptlieferant, Filter „Fehlende Angaben“, Kopieren, Stückliste für Servicepakete, Verwendung.
- **Pauschalen und Dienstleistungen:** mit Zeitbedarf; daraus ergibt sich der Erlös je Stunde. Er ist eine Kalkulationshilfe und belegt keine Zeiten in der Disposition.
- **Weitere Angaben** (Menü am Artikel): Bestelltext für Lieferanten, Nachfolgeartikel, Internetseite, Garantie, Gewicht, Ursprungsland, Zolltarifnummer. Garantie, Gewicht, Ursprungsland und Zolltarifnummer werden gespeichert und angezeigt, aber von keinem Ablauf ausgewertet.
- **Mehrere Artikel ändern:** Verkaufspreis in Prozent auf den bisherigen oder den Einkaufspreis, Gruppe, Steuerklasse oder Status. Die Vorschau zeigt alte und neue Preise; hat jemand einen Artikel zwischendurch geändert, wird nichts übernommen.
- **CSV-Import mit Probelauf und CSV-Export**, auch mit Artikelart (`HAWA`, `ERSA`, `VERB`, `DIEN` werden verstanden) und einem Lieferanten je Zeile mit Artikelnummer und Preis. Lieferantenspalten verlangen `purchase.write`, im Export `purchase.read`.
- **Preislisten einlesen:** Der Import versteht auch Listen von Lieferanten und Onlineshops (bis 10.000 Zeilen, 8 MB). Ohne Artikelnummer vergibt Nexora die nächste freie Nummer. Warengruppen mit Untergruppen entstehen von selbst, fehlende Lieferanten auf Wunsch. Vorhandene Artikel werden erkannt an: eigener Nummer, GTIN, Hersteller mit Herstellernummer, Lieferantennummer. Steht ein Artikel mehrfach in der Datei, entsteht er einmal; die weiteren Zeilen liefern nur ihren Lieferanten mit Preis. Anfangsbestände werden nur gebucht, wenn ein Lagerort gewählt ist. Fehlerhafte Zeilen lassen sich auslassen. Gemessen mit 3.500 Zeilen: Prüfung 16 s, Übernahme 26 s (Entwicklungsrechner). Nennt die Liste Bestände, ist ein Lagerort vorbelegt und sie werden mitgebucht, aber nur für Artikel ohne jede Lagerbewegung. Wurde das vergessen, holt dieselbe Datei sie nach; Preise und Artikeldaten bleiben dabei unverändert.
- **Warengruppen** in zwei Ebenen, Pflege unter „Preise und Einstellungen“. Filter und Kasse nehmen bei einer Warengruppe ihre Untergruppen mit; das Aufwandskonto der Warengruppe gilt für Untergruppen ohne eigenes.
- **Herstellernummer:** Suche, Artikelauswahl, Positionserfassung, Kasse, Web-App, iPhone-App und DOS-Programm finden Artikel auch über die Herstellernummer, mit und ohne Leerzeichen, Punkt, Binde- und Schrägstrich. Die eigene Artikelnummer geht vor.
- **Preisfindung:** Kundenpreis vor Preisliste des Kunden vor Standardpreisliste vor Artikelpreis; Staffeln, Gültigkeit, Kundenrabatt. Der Rechner am Artikel zeigt jeden geprüften Preis und warum er zählt oder nicht. Belegpositionen merken sich die Preisherkunft.
- **CRM:** Leads mit Umwandlung und Dublettenhinweis, Verkaufschancen als Board (Ziehen oder Menü) und Liste, Phasen, Verlustgründe, Aktivitäten mit Wiedervorlage, Segmente, Konditionen und Kommunikationsverlauf in der Kundenakte.
- **Angebot:** Positionen als einzeilige Tabelle, Menge, Preis und Rabatt direkt in der Zeile; eine leere Zeile am Ende nimmt die nächste Artikelnummer: Eingabetaste holt den Artikel und springt zur Menge, die nächste zur neuen Zeile. Suchbegriff oder Lupe öffnen die Artikelsuche (mehrere wählbar). Eine andere Nummer in einer Zeile tauscht den Artikel, die Menge bleibt. Ein Klick öffnet die Position als eigene Seite (Beschreibung, Einheit, Steuerklasse, Optional, intern Kosten, Marge und Preisherkunft) mit Blättern und „Übernehmen und weitere“; Reihenfolge per Ziehen oder Menü, Steuervorschau je Klasse, Kosten und Marge intern, Fassungen, Ablauf, PDF, Versand über das Kommunikationsmodul, Nachfassen, Annahme durch Kunden oder erfasst durch Mitarbeiter.
- **Kostenvoranschlag:** zweite Form desselben Belegs (`sales_document.estimate`) mit eigenem Nummernkreis, eigenem PDF und eigenen E-Mail-Vorlagen. Er nennt geschätzte Kosten und ist kein Festpreis. Fassungen, Versand, Annahme, Portal und Auftrag laufen wie beim Angebot. „Als Angebot übernehmen" legt einen neuen Beleg mit denselben Positionen an, auch umgekehrt; die Herkunft steht im Belegfluss. Kostenvoranschläge zu Reparaturen entstehen weiterhin in der [Werkstatt](werkstatt-und-wartung.md). Seine Positionen kommen nur aus dem Artikelstamm: freien Text lehnt der Server ab, und aus einem Angebot übernommene freie Positionen sperren den Versand (`ESTIMATE_PRODUCT_REQUIRED`).
- **Beschaffung je Position** (nur mit `sales.internal`, Migration `0104_item_sourcing.sql`): Lieferant, Beschaffungsweg (erst Lager oder immer bestellen), Bedarfstermin, vereinbarter Einkaufspreis und interne Notiz. „Ware besorgen“ legt daraus je Lieferant eine Bestellung an. Ein geänderter Lieferant gilt auch für schon gemeldeten, noch nicht bestellten Bedarf. Die Seite zeigt dazu Konditionen aller Lieferanten, Preisfindung, Bestand und letzte Verkäufe (`GET /api/v1/sales/products/:id/facts`).
- **Kundenauftrag:** aus Angebot (auch Teilmengen) oder direkt, Auftragsbestätigung als PDF, Serviceaufträge aus Positionen, Übergabe an den Fakturavorrat nach Menge oder Prozent, Rücknahme, Storno, Abschluss.
- **Ein Weg, ein nächster Schritt:** Der Kundenauftrag zeigt Bestätigt, Ware bereit, Geliefert, Berechnet und Bezahlt und hebt genau einen nächsten Schritt hervor (`service/orderSteps.ts`): bestätigen, Ware besorgen, bestellen, Wareneingang buchen, liefern, Leistungen abrechnen, Rechnung erstellen und fertigstellen. Wer einen Schritt nicht ausführen darf, liest, wer an der Reihe ist.
- **Ware am Auftrag:** Reservieren, Bestellen (auch bei einem neuen Lieferanten), Wareneingang und Lieferung mit Mengen und Seriennummern gehen vom Auftrag aus. Ist alles da, wird die zuständige Person benachrichtigt. Ein Storno gibt reservierte Ware frei, verwirft Lieferentwürfe und offenen Bedarf; Bestellungen beim Lieferanten bleiben bestehen und werden genannt.
- **Auftragsliste** mit dem Stand jedes Auftrags (`GET /api/v1/parts-flow/orders`). Aus einem Ticket entsteht ein Kundenauftrag über „Folgevorgang anlegen“.
- **Warnung bei Mehraufwand:** Liegt der bisherige Aufwand deutlich über dem angenommenen Kostenvoranschlag, steht das in einem Satz am Kundenauftrag und am Voranschlag; Zuständige erhalten einmal je Überschreitung einen Hinweis in der Glocke. „Kunde informiert" hält Zeitpunkt, Person und Betrag fest, danach bleibt die Warnung still, bis die Summe erneut um die Schwelle steigt. Die Schwelle steht unter Firmendaten (Voreinstellung 15 %). Sie ist eine Einstellung des Betriebs und sagt nicht, wann eine Überschreitung rechtlich wesentlich ist. An Kunden geht nichts, das Portal zeigt nichts davon.
- **Angenommener Kostenvoranschlag läuft weiter** (Migration `0119_agreed_estimates.sql`): Mit der Zusage, auf welchem Weg auch immer, entstehen der Kundenauftrag, die Reservierung und für fehlende Ware der Bestellvorschlag. Ist ein Serviceauftrag daraus fertiggestellt, gehen seine vereinbarten Leistungen in den Fakturavorrat; gebuchte Zeit wird daneben nicht berechnet. Zeit über den vereinbarten Stunden steht gesperrt im Vorrat, bis jemand entscheidet, und der Auftrag zeigt „gebucht von vereinbart“. Sind alle Waren geliefert und alle Leistungen übergeben, entsteht der Rechnungsentwurf im Hintergrund (wenn die Entwürfe unter *Zeiterfassung* eingeschaltet sind). Beim Angebot bleibt es beim Knopf „Auftrag anlegen“, weil dort Teilmengen und Termin zu wählen sind. Früher angelegte Aufträge ändern sich nicht.
- **Unterschrift** auf Angebot und Kostenvoranschlag vor Ort, im Portal oder per Link, siehe [Belege](belege.md#unterschrift).
- **Belegfluss:** `GET /api/v1/document-flow/:type/:id`, Baum `control/FlowTree.ts` mit `service/documentFlow.ts` und `service/flowTree.ts`, gleich aufgebaut wie im DOS-Programm; dieselben Daten zeigt „Zusammenhang“ rechts auf den Detailseiten (`service/related.ts`).
- **Rechnung erstellen** direkt am Kundenauftrag, Vertrag, Projekt und Serviceauftrag aus den offenen Positionen (`service/invoiceFrom.ts`, `GET /api/v1/finance/billables?referenceId=`).
- **Offene Vorgänge am Partner:** `GET /api/v1/partners/:id/open-processes`, je Art nur mit Leserecht.
- **Startseite:** Kennzahlen, Wiedervorlagen, Angebote ohne Antwort und Chancen je Phase.

## Datenmodell

`product_component`, `product_import`, `price_list`, `product_price`, `customer_segment`, `partner_segment`, `partner_sales`, `pipeline_stage`, `opportunity`, `sales_lead`, `crm_activity`, `sales_file`, `quote_decision`, `sales_transfer`; dazu Spalten an `product`, `sales_document`, `sales_item` aus 0009. Angebot und Auftrag sind beide `sales_document` (Feld `kind`), eine neue Fassung ist ein eigener Datensatz mit gemeinsamer Wurzel. Offene Mengen werden aus Belegfluss und Übergaben berechnet, nicht gespeichert.

## Rechte

| Recht | Wirkung |
| --- | --- |
| `product.read` / `product.write` | Artikel lesen / pflegen, importieren |
| `sales.read` / `sales.write` | Vertrieb lesen / bearbeiten |
| `sales.internal` | Kosten, Marge, erwarteter Wert, Preislisten, Konditionen, interne Notizen |
| `purchase.read` | Einkaufspreis am Artikel (auch ohne `sales.internal`) |
| `sales.accept` | Kunde nimmt Angebote an oder lehnt ab |
| `order.write` | Serviceauftrag aus Auftragspositionen erzeugen; die Rolle Vertrieb hat dieses Recht nicht |
| `billing.run` | Übergabe an die Abrechnung auch ohne `sales.write` |

Externe erreichen Angebote ausschließlich über `/api/v1/portal/quotes…` mit fester Spaltenliste; die OData-Mengen des Vertriebs liefern ihnen durch Row Level Security keine Zeilen oder sind gesperrt.

## Entscheidungen

- Eine Position wird entweder nach Menge oder nach Prozent abgerechnet. Der letzte Schritt übergibt den Rest, damit keine Rundungsdifferenz bleibt.
- Lagerartikel übergibt der Vertrieb nie an die Abrechnung, das folgt aus der Lieferung. Pakete mit Lagerartikeln werden deshalb beim Einfügen aufgelöst.
- **Bisheriger Aufwand** eines Auftrags aus einem Kostenvoranschlag (`repair/overrun.ts`, Migration `0082_repair_followups.sql`): Positionen zählen voll. Wo dazu ein Serviceauftrag oder ein Projekt läuft, gilt der höhere Betrag aus Vereinbarung und dem, was dafür berechnet wird. Noch nicht freigegebene Zeiten sind mit Satz und Rundung geschätzt. Laufende Timer zählen ab dem Stopp, Fahrt und Spesen mit dem Abschluss des Serviceauftrags; Zuschläge kommen mit der Freigabe hinzu, vom Vertrag gedeckte Zeiten zählen nicht.
- Die Form steht mit der Nummer fest. Kennzahlen, Freigaberegeln und Abläufe behandeln Kostenvoranschläge wie Angebote.
- Mit dem Versand ist eine Fassung fest. Die Annahme hält Name, Zeitpunkt, Fassung, gewählte Optionen und SHA-256 des PDF fest; stimmt die Prüfsumme nicht, wird sie abgelehnt.
- Die Annahme setzt die verknüpfte Verkaufschance auf gewonnen.
- Steuerbeträge in Angebot und Auftrag sind eine Vorschau. Maßgeblich ist die Rechnung; die fachliche Prüfung durch eine Steuerberatung steht aus.
- Die Antwort des Kunden auf ein Angebot erhält die zuständige Person, sonst alle mit `sales.write`: in der Glocke und per E-Mail nach eigener Einstellung.
- E-Mails laufen nur über das Kommunikationsmodul und werden erst nach dessen Freischaltung versendet.

## Andere Module anbinden

- Belegfluss: Typ in `modules/document-flow.ts` mit `registerDocumentType` anmelden (Tabelle, Route, Leserecht), Oberfläche mit `registerFlowType` und Text `flow.<typ>`. Verknüpfungen schreibt `linkDocuments`.
- Zwei Stufen stehen nicht in `document_flow`, sondern werden aus ihrer einzigen Quelle abgeleitet (`LINKS` in `document-flow.ts`): Ticket zu Serviceauftrag aus `service_order.task_id`, Rechnung zu Zahlung aus `payment_allocation` (nur mit `finance.read`, ohne Verrechnungen).
- Kundenportal: Antwortformen stehen im OpenAPI-Dokument unter `/api/v1/portal/quotes`.
- Lager: gelieferte Mengen am Auftrag entstehen aus Belegfluss-Einträgen von Auftrag zu Lieferung. Stornierte Lieferungen muss das Lager dort berücksichtigen.

## Nicht enthalten

- Eine Nachricht an den Kunden bei Mehraufwand. Die Anzeige einer wesentlichen Überschreitung (§ 649 BGB) bleibt Aufgabe des Teams.
- Fremdwährungen, Provisionen, Kampagnen, qualifizierte elektronische Signatur.
