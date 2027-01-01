# Modul Rechnungen und Finanzen

Dieses Modul trifft keine Steuer- oder Rechtsentscheidung. Rechnungen lassen sich festschreiben, sobald ein Steuermodus für das Datum hinterlegt ist; eine Freigabe der Steuerberatung fragt die Anwendung nicht ab. Ob die Regeln zum Betrieb passen, verantwortet der Betreiber.

## Umfang

- **Freigabe-Tor**: Name, Datum, Umfang, Steuermodus und freigegebene Steuerfälle. Vorher gibt es nur Entwürfe und Testbelege mit Aufdruck „ENTWURF/TEST – keine Rechnung“ in eigenem Nummernkreis.
- **Steuermodus**: gilt nach dem Leistungsdatum, nicht nach dem Rechnungsdatum. Fehlt er für einen Tag, nennt der Rechnungsentwurf den Tag und bietet „Steuermodus festlegen“ an (Recht `finance.write`); andere offene Fälle führen über „Steuerfall wählen“ zur begründeten Entscheidung (`invoice.issue`). Jeder neue oder gelöschte Zeitraum rechnet alle Entwürfe neu. Ein Zeitraum vor dem ersten hinterlegten ist erlaubt, solange in ihm keine festgeschriebene Rechnung liegt.
- **Ausgangsrechnungen** frei oder aus dem Fakturavorrat: Rechnung, Abschlags-, Teil- und Schlussrechnung, Korrektur, Storno. Festschreiben vergibt Nummer, PDF/A-3, XML, offenen Posten, Buchung und Siegel in einer Transaktion.
- **E-Rechnung** erzeugen (XRechnung als CII oder UBL, ZUGFeRD; je Kunde in den Finanzangaben wählbar) und empfangen (Upload, Anhang einer eingegangenen E-Mail, auf Wunsch [automatisch aus dem Postfach](kommunikation.md#e-rechnungen-aus-dem-postfach)), mit Dublettenprüfung und Übergabe an die Eingangsrechnungen.
- **Offene Posten und Zahlungen**: Teilzahlung, Skonto, Ausbuchung, Guthaben, Verrechnung, Rücklastschrift, Einlesen von CAMT.053 und CSV mit Vorschlägen, SEPA-Dateien pain.001 und pain.008.
- **Mahnwesen**: Vorschlagslauf, Mahnsperre, Verzugszinsen, Schreiben als PDF, Versand über das Kommunikationsmodul.
- **Buchführung**, wahlweise: SKR03 oder SKR04, Journal, Summen- und Saldenliste, Buchungsstapel im EXTF-Format, Prüfexport.
- **Schnellbuchen**: Kontoumsätze mit Vorschlag und einem Klick buchen, Buchungsregeln, eindeutige Fälle auf Wunsch ohne Zutun, einfache Maske für Barbelege und privat Bezahltes, Rücknahme per Storno, Umsatz auf mehrere Konten aufteilen.
- **Belege** (Schnellbuchen): Foto oder PDF ablegen, Betrag, Datum, Aussteller, Nummer und Steuersätze vorlesen lassen, neben dem Bild prüfen und buchen – gegen Kontoumsatz, Kasse oder Privatkonto. Oder an eine vorhandene Buchung hängen, verwerfen, über den Volltext wiederfinden.
- **Buchungsmaske** mit beliebig vielen Zeilen, Steuerschlüssel, Vorschau, Kostenstelle und Partner; Buchung ansehen, übernehmen, stornieren. **Vorlagen**, auch wiederkehrend; gebucht wird ein fälliger Termin auf Knopfdruck.
- **Kontenplan** mit eigenen Konten, Auswertungszeile und Kontoblatt; **Kontierung** von Eingangsrechnungen je Position mit Vorgaben je Warengruppe und Lieferant.
- **Anlagen**: Bestand, lineare Abschreibung oder Sofortabschreibung, Abschreibungsplan, Lauf mit Rücknahme, Abgang.
- **Auswertungen**: vorläufige Ergebnisrechnung und Vermögensübersicht mit Vergleich und Monatsspalten, Umsatzsteuer als Vorbereitung mit Festhalten der auswärts erfolgten Abgabe.
- **Monatsabschluss** mit Prüfliste; offene Fehler verlangen eine Begründung.
- **Kundenreferenz auf der Rechnung**: Bestellnummer, Anwender und Kostenstelle des Kunden kommen aus Reparatur, Auftrag oder Vertrag. Gilt eine Angabe für alle Vorgänge der Rechnung, steht sie im Kopf, sonst einmal je Vorgang bei der ersten Position. In der E-Rechnung steht die Bestellnummer in BT-13, die Kostenstelle in BT-19, der Anwender als Hinweis.
- **Steuerschuld bei Eingangsrechnungen**: Steht auf einer Rechnung keine Umsatzsteuer, fragt „Steuerschuld prüfen“, ob der Betrieb sie selbst schuldet, und schlägt nach Land und Artikelart etwas vor. Eine Person entscheidet. Mit der Freigabe der Rechnung werden Steuer und Vorsteuer in den Monat gebucht, in dem die Steuer entsteht; ein Wechsel storniert und bucht neu, Skonto mindert beide Seiten. Bei Kleinunternehmern bleibt die Steuer Aufwand. Offene Fälle stehen in den Umsatzsteuerzahlen und in der Prüfliste des Abschlusses.
- **Teilmengen im Fakturavorrat**: „Teilen“ lässt eine Zeile mit der gewünschten Menge stehen und legt den Rest als eigene offene Zeile an, „Zusammenführen“ macht das rückgängig. Ein verworfener Entwurf führt nicht von selbst zusammen.
- **Kontoauszug** als PDF mit allen offenen Belegen zum heutigen Tag: im Kundenportal unter „Rechnungen“ und bei den Finanzangaben des Partners; ohne Mahnvermerke.
- **E-Rechnung zur Bestellung**: Beim Übernehmen ordnet das System Positionen über Bestell-, Artikel-, Hersteller- und EAN-Nummer oder den genauen Namen zu. Mehrdeutiges bleibt offen und wird im Einkauf von Hand zugeordnet.
- **Verkauf im Laden** (App, `modules/mobile/counter.ts`, Migration `0098`): Auftrag, Lagerabgang und Rechnungsentwurf in einem Schritt über die vorhandene Preis-, Lager- und Steuerlogik, je Vorgangs-UUID genau einmal. Festgeschrieben wird direkt danach, wenn Recht (`invoice.issue`) und Freigabe da sind; sonst bleibt der Entwurf mit Grund.
- **Kasse** mit TSE, Bon und Kassenabschluss → [Modul Kasse](kasse.md)
- **Weg einer Rechnung in der Oberfläche**: Im Fakturavorrat steht je Kunde und Vorgang eine Zeile mit Link zur Quelle und „Rechnung erstellen“; mehrere ausgewählte Zeilen eines Kunden werden eine Rechnung. Der Entwurf bietet „Festschreiben und senden“ als einen Schritt mit Bestätigung (die E-Mail-Adresse wird vorher geprüft; scheitert nur der Versand, bleibt die Rechnung festgeschrieben und die Seite sagt es). Danach ist „Zahlung erfassen“ hervorgehoben, bei Überfälligkeit steht „Mahnen“ daneben. Die Seite zeigt offenen Betrag, Herkunft und – mit aktiver Buchführung und `finance.read` – die Buchungen der Rechnung und ihrer Zahlungen.
- **Stand in Worten**: `Invoices.State` (OData, berechnet) kennt Entwurf, Offen, Teilweise bezahlt, Überfällig, Bezahlt, Storniert, Festgeschrieben (ohne offenen Posten) und Testbeleg. Die Rechnungsliste zeigt zuerst Offenes und Entwürfe. „Überfällig“ folgt dem Datum in Europe/Berlin.
- **Oberfläche**: Finanzübersicht mit „Offene Aufgaben“ (nur Aufgaben, die es gibt), Rechnungsliste und Detailseite mit Zusammenhang, Fakturavorrat, offene Posten, Zahlungsabgleich, Zahlläufe, Mahnwesen, E-Rechnungseingang, Buchführung, Finanzangaben je Partner, Einstellungen.
- **Kundenportal**: nur die Endpunkte `/api/v1/portal/invoices` und `/api/v1/portal/open-items` mit fester Spaltenliste.

## Datenmodell (Migrationen `0012`, `0036`, `0038`)

| Bereich | Tabellen |
|---|---|
| Einstellungen | `finance_settings`, `tax_period`, `finance_release`, `bank_account`, `base_rate`, `dunning_level` |
| Partner | `partner_finance`, `partner_bank_account`, `sepa_mandate` |
| Rechnung | `invoice`, `invoice_item`, `invoice_tax`, `invoice_deduction`, `invoice_seal`, `finance_file` |
| E-Rechnung | `einvoice_inbound`, `einvoice_check`, `mail_file` |
| Zahlung | `open_item`, `payment`, `payment_allocation`, `bank_statement`, `bank_transaction`, `payment_run`, `payment_run_item` |
| Mahnung | `dunning_run`, `dunning_notice`, `dunning_notice_item` |
| Buchführung | `ledger_account`, `posting_period`, `journal_entry`, `journal_line`, `supplier_invoice_account`, `posting_template`, `posting_template_line`, `vat_return` |
| Anlagen | `fixed_asset`, `depreciation_run`, `depreciation_item` |
| Schnellbuchen | `booking_rule`, dazu `bank_transaction.booked_auto`, `booking_rule_id` und `finance_settings.auto_booking` |
| Belege | `receipt`, `receipt_entry` (Beleg zu Buchung) |

Alle Tabellen haben `tenant_id`, Row Level Security, zusammengesetzte Fremdschlüssel und Audit-Trigger. Festgeschriebene Rechnungen, Siegel, Zahlungen, Zuordnungen und Buchungen schützt die Datenbank vor Änderung und Löschung.

## Rechte

| Recht | Bedeutung |
|---|---|
| `invoice.read` | Rechnungen lesen; Kunden nur eigene festgeschriebene |
| `invoice.internal` | Fakturavorrat, Entwürfe, interne Notizen |
| `invoice.write` | Entwürfe und Testbelege |
| `invoice.issue` | festschreiben und stornieren |
| `finance.read` | offene Posten, Bank, Mahnungen, Buchführung, Einstellungen |
| `finance.write` | Zahlungen, Zahlläufe, Mahnläufe, Buchungen, Einstellungen |
| `purchase.read`, `purchase.write` | E-Rechnungseingang lesen und bearbeiten |
| `tenant.write` | Freigabe eintragen und widerrufen (Inhaber) |

## Regeln mit Quelle

Steuerregeln: Stand `2026-12.2`, geprüft am 23.12.2026. Gesetzestexte wurden **nur über Suchtreffer** geprüft und gelten daher als Sekundärquelle. Tests: `packages/domain/test/finance.test.ts`, `apps/api/test/finance.test.ts`.

| Regel | Quelle | Gültig ab |
|---|---|---|
| Regelsatz 19 %, ermäßigt 7 % | § 12 UStG | 01.01.2021 |
| Kleinunternehmer mit Hinweis auf der Rechnung | § 19 UStG, § 34a UStDV | 01.01.2025 |
| Grenzen 25.000 € (Vorjahr) und 100.000 € (laufendes Jahr); darüber endet das Festschreiben ohne Steuer | § 19 UStG | 01.01.2025 |
| Tablets, Mobilfunkgeräte u. a. ab 5.000 € an Unternehmer | § 13b Abs. 2 Nr. 10 UStG | 01.10.2014 |
| Bauleistung an Unternehmer: **keine Regel, wird zur Entscheidung vorgelegt** (Kennzeichen am Artikel oder Leistungsart der Position) | § 13b Abs. 2 Nr. 4 UStG | – |
| Leistung an EU-Unternehmer | § 3a Abs. 2, § 14a Abs. 1 UStG | 01.01.2010 |
| Leistung an Nichtunternehmer | § 3a Abs. 1 UStG | 01.01.2010 |
| Innergemeinschaftliche Lieferung | § 4 Nr. 1 b, § 6a UStG | 01.01.2020 |
| Leistung an Unternehmer im Drittland | § 3a Abs. 2 UStG | 01.01.2010 |
| Ausfuhr | § 4 Nr. 1 a, § 6 UStG | 01.01.2010 |
| Pflichtangaben | § 14 Abs. 4, § 14a UStG | 01.01.2025 |
| Hinweis auf Versteuerung nach vereinnahmten Entgelten | § 14 Abs. 4 Nr. 6a UStG ([Sekundärquelle](https://www.steuerschroeder.de/umsatzsteuer-rechnung.html)) | 01.01.2028 |
| Schlussrechnung mit Abzug der Teilentgelte | § 14 Abs. 5 UStG | 01.01.2004 |
| Verzugszins 5 bzw. 9 Prozentpunkte über Basiszins | [§ 288 BGB](https://www.gesetze-im-internet.de/bgb/__288.html) | 29.07.2014 |
| Basiszinssatz 1,52 % | [Bundesbank](https://www.bundesbank.de/de/presse/pressenotizen/bekanntgabe-des-basiszinssatzes-zum-1-juli-2026-anpassung-auf-1-52--941386) | 01.07.2026 |
| Basiszinssatz 1,27 % | [Bundesbank](https://www.bundesbank.de/de/bundesbank/organisation/agb-und-regelungen/basiszinssatz-607820) | 01.07.2025 |
| Basiszinssatz 2,27 % | [Sekundärquelle](https://www.mehrwertsteuerrechner.de/zinsen/basiszinssatz/) | 01.01.2025 |

Der Basiszinssatz ab 01.01.2027 ist nicht hinterlegt. Fehlt ein Satz, fordert die Mahnung keine Zinsen und meldet das.

## Prüfwerkzeuge für E-Rechnungen

`infra/einvoice/fetch-validators.sh` beschafft die Werkzeuge in festen Versionen, `EINVOICE_TOOLS_DIR` schaltet sie ein. Das Docker-Abbild enthält beides samt Java. Ohne sie entstehen E-Rechnungen, aber die Oberfläche weist aus, dass keine externe Prüfung lief.

| Werkzeug | Version | Ausgeführt am 23.12.2026 |
|---|---|---|
| KoSIT Validator | 1.6.3, XRechnung 3.0.2, Bundle 2026-08-31, Regeln 2.6.0, CEN 1.3.16 | 13 von 13 eigenen Belegfällen angenommen; verfälschte Bruttosumme abgelehnt (BR-CO-15) |
| veraPDF | 1.28.2, Profil PDF/A-3b | 13 von 13 bestanden |

Die Konfiguration ist aus den offiziellen Git-Quellen selbst übersetzt, nicht das veröffentlichte ZIP, und enthält die Szenarien für CII und UBL. UBL wurde am 27.12.2026 mit drei Beispielen des CEN und einem eigenen Beleg geprüft; eine falsche Bruttosumme wird abgelehnt.

Erzeugtes UBL wurde am 28.12.2026 geprüft: 12 von 12 eigenen Fällen (`packages/domain/test/ubl-cases.ts`) und eine festgeschriebene Rechnung angenommen, eine verfälschte abgelehnt; zusätzlich liest der eigene Leser jede Datei zurück. Dabei fiel auf, dass die XRechnung als CII bei „nicht steuerbar“ mangels Steuersatz abgelehnt wurde (BR-DE-14); neue Belege nennen ihn.

## Entscheidungen

- **Steuerermittlung** ist eine reine Funktion mit Regelstand. Unklares blockiert das Festschreiben und verlangt eine Entscheidung mit Begründung; sie bleibt mit Name und Zeit am Beleg.
- **Zwei Schreibweisen, ein Inhalt**: UN/CEFACT CII im Profil EN 16931 für XRechnung und ZUGFeRD, UBL 2.1 für XRechnung UBL. Beide entstehen aus demselben Belegmodell. Beim Festschreiben entsteht genau eine Datei im eingestellten Format; sie wird mit dem PDF versiegelt, versendet und im Portal angeboten. Ein späterer Wechsel beim Kunden gilt für neue Rechnungen, Korrektur und Storno behalten das Format des Originals. Abschlags- und Teilrechnung tragen Typ 326, Korrektur und Storno 384 mit negativen Mengen.
- **Siegelkette**: Jedes Siegel umfasst das vorige, Nummer, Inhalt, PDF und XML. Die Prüfung in den Einstellungen findet Lücken und Änderungen. Das ist keine Zertifizierung.
- **Rechnungsdatum** liegt nie in der Zukunft und nie vor dem letzten Beleg.
- **Doppelte Abrechnung** verhindert die Datenbank. Nach einem Storno entsteht eine neue offene Vorratszeile, die alte bleibt berechnet.
- **Teilübernahme** heißt: einzelne Zeilen des Vorrats wählen, nicht Teilmengen.
- **Zahlungen** sind aus Sicht des Kontos vorzeichenbehaftet und unveränderlich. Eine Zuordnung wird durch Gegenbuchung aufgehoben.
- **Guthaben am Vertragskonto** folgt der Zuordnung von Zahlungen, siehe [vertraege.md](vertraege.md#anschlüsse).
- **Vorschläge** beim Zahlungsabgleich bucht ein Mensch, außer in eindeutigen Fällen: Belegnummer oder Ende-zu-Ende-Kennung **und** Betrag treffen genau einen offenen Posten, oder eine dafür freigegebene Regel passt. Das läuft auf Knopfdruck oder, wenn eingeschaltet, nach dem Einlesen; ab Werk ist es aus.
- **Nie selbsttätig** gebucht werden mögliche Doppel, Vorschläge „wie zuletzt“, widersprüchliche Regeln und Umsätze, die einen offenen oder erledigten Beleg nennen, ohne genau zu passen. Sonst landete eine Doppelzahlung als Ertrag im Journal.
- **Bargeld nur an der Kasse** mit TSE (§ 146a AO, [Modul Kasse](kasse.md)). Rechnungen selbst kennen Überweisung, Lastschrift und Karte; „bar“ setzt allein die Kasse, und sie bucht die Zahlung gleich mit.
- **„Karte“ ist ein Vermerk**, keine Zahlung: Der offene Posten bleibt bis zur Zuordnung der Gutschrift stehen, ist für Mahnungen gesperrt und erscheint im Portal nie als überfällig. In der E-Rechnung steht Zahlungsart 1 mit Text, weil Schlüssel 48 Angaben zur Karte verlangt, die hier niemand erfasst.
- **Verkauf ohne Namen** läuft auf einen einzigen Sammelkunden „Laufkundschaft“, nur sofort bezahlt und nur bis 250 € brutto (§ 33 UStDV).
- **Barbelege** stehen gegen Kasse oder Privatkonto; Kontoumsätze kommen allein aus dem Auszug.
- **Belege lesen** geschieht auf dem eigenen Server mit Tesseract und mitgelieferten deutschen Sprachdaten; kein Bild verlässt das Haus. PDF mit Text werden direkt gelesen, gescannte über die Bilder der ersten zwei Seiten. Eine Datei zugleich, höchstens 60 Sekunden und 50 Megapixel.
- **Einreichen ohne Finanzrechte:** Wer `receipt.submit` hat, reicht Belege über die App ein und sieht nur die eigenen mit Stand, keine Konten und keine Buchungen. Person, Zweck, Auftrag und Zahlweise stehen beim Buchen dabei. Bei Firmenkarte und Auslage ist kein Gegenkonto vorgewählt, damit nichts versehentlich gegen die Kasse läuft. Die Erstattung zahlt das System nicht selbst aus.
- **Auslagen** (Menü Buchhaltung): offene privat bezahlte Belege je Person. „Erstatten“ hält Datum, Weg und Betrag je Beleg fest, unveränderlich; jeder Beleg zählt einmal, eine Rücknahme mit Grund öffnet ihn wieder. Die Person bekommt eine Mitteilung. Das ist eine Aufzeichnung ohne Buchung: Der Geldausgang wird wie jeder andere aus Kontoauszug oder Kasse gebucht. Wer den Beleg vorher buchen will, nimmt ein Konto der Zeile „Sonstige Verbindlichkeiten“ als Gegenkonto und bucht die Überweisung später dagegen. Eine Vier-Augen-Prüfung gibt es nicht.
- **Gelesenes ist nur Vorschlag.** Gebucht wird, was ein Mensch bestätigt; auch das selbsttätige Buchen fügt nie einen Beleg an. Was nicht sicher erkannt ist, bleibt leer.
- **Die Belegdatei** ist unveränderlich und liegt je Prüfsumme einmal vor. Eine aus dem Beleg entstandene Buchung behält ihn auch nach dem Storno; der Beleg wird dann wieder frei. Nur nachträglich Angehängtes lässt sich lösen. Gleicher Aussteller, Tag und Betrag löst einen Hinweis aus.
- **Anlagen**: Abschreibung monatsgenau ab dem Monat der Inbetriebnahme; der Abgangsmonat zählt voll (eigene Festlegung). Keine degressive Abschreibung.
- **Umsatzsteuer**: Summen der Steuerkonten ohne amtliche Kennzahlen und ohne Übermittlung.
- **SEPA-Dateien** werden nicht übertragen. Der Posten bleibt offen, bis der Kontoumsatz zugeordnet ist.
- **Mahnungen**: keine automatische Gebühr, keine Pauschale. Zinsen nur, wenn eingeschaltet.
- **Übernommene Posten** aus einem Altsystem haben keine Rechnung und keine Buchung, siehe [Datenübernahme](datenuebernahme.md).
- **Buchführung**: Belege in einem geschlossenen Monat landen im ersten offenen Monat. Bei Istversteuerung bleibt die Steuer bis zur Zahlung auf einem Zwischenkonto.
- **USt-IdNr.**: Die Nummer wird ohne Formatprüfung gespeichert, und die Anwendung fragt nirgends an. Nur für Kunden in anderen EU-Staaten zählt sie steuerlich: Eine Rechnung ohne Umsatzsteuer verlangt in den Finanzangaben des Partners „Bestätigt“ mit Prüfdatum. Geprüft wird außerhalb, etwa beim Bundeszentralamt für Steuern. Ältere Abfragen (`vat_check`) bleiben als Nachweis lesbar.
- **Demodaten**: Die erfundene Freigabe wird am Ende widerrufen, auch der Demomandant ist gesperrt.

## Offen

- Die IBAN wird auf Weisung des Betreibers nirgends geprüft (Migration `0110_iban_unchecked.sql`), nur Leerzeichen werden entfernt. Eine falsche IBAN steht dann so auf Rechnungen und in der Zahlungsdatei; die Bank kann die Datei ablehnen.
- Verkauf im Laden: Bestätigung der Steuerberatung, dass der reine Kartenvermerk keine Kassenfunktion ist; die E-Rechnung mit Kartenvermerk ist nicht mit dem Prüfwerkzeug der KoSIT geprüft.
- Fachliche Prüfung durch eine Steuerberatung, auch für Kontenzuordnung und Texte.
- Import der EXTF-Datei in DATEV und der SEPA-Dateien bei einer Bank sind ungetestet. Es besteht keine Verbindung zu Bank, DATEV oder ELSTER.
- Amtliche Voranmeldung samt Übermittlung, Jahresabschluss, EÜR, OSS-Verfahren, Fremdwährungen, Zahlungsdienstleister.
- Vorsteuer nur mit 19 % und 7 %. Selbst geschuldete Steuer nur mit 19 %, ohne Anzahlungen und Dauerleistungen über mehrere Jahre. Eingangsrechnungen landen ohne Kontierung auf einem Sammelkonto.
- Belege lesen ist mit erzeugten Beispielen geprüft, nicht mit echten Kassenbons und Handyfotos; zerknittertes, blasses oder dunkles Papier wird schlechter gelesen. Ein einzelnes Foto lässt sich im Web vor dem Hochladen zuschneiden und drehen, schräg fotografiertes Papier entzerrt nur die iPhone-App; HEIC nur nach Umwandlung durch das iPhone selbst.
- Ob ein Foto das Papieroriginal ersetzt, regelt die Verfahrensdokumentation; die Software trifft dazu keine Aussage.
- Kontonummern sind ungeprüfte Vorschläge.
