# Compliance-Matrix

> Arbeitsgrundlage, keine Rechts- oder Steuerberatung und keine Zertifizierung. Eine Prüfung durch Steuer- und, soweit nötig, Rechtsberatung vor dem Echtbetrieb bleibt nötig; die Anwendung erzwingt sie nicht.

**Prüfstand.** Recherche am 23.12.2026, Stand 2027 am 26.12.2026 ergänzt, per Websuche. Die Originalseiten von BMF, KoSIT und gesetze-im-internet.de waren aus der Entwicklungsumgebung nicht direkt abrufbar.

| Zeichen | Bedeutung |
|---|---|
| sekundär | nur über Sekundärquellen oder Suchtreffer geprüft; vor dem Echtbetrieb am Originaltext prüfen |
| ungeprüft | aus dem Auftrag oder Fachwissen übernommen, Quelle nicht nachgelesen |
| eigene Festlegung | keine Vorschrift, sondern Wahl des Projekts |

**Freigabe.** Der Betreiber hat am 29.12.2026 eine Freigabe durch seine Steuerberatung mitgeteilt; Umfang und Nachweis liegen dem Projekt nicht vor, deshalb bleibt der Stand der einzelnen Regeln unten unverändert. Am 30.12.2026 hat er angewiesen, die Eintragung in der Anwendung zu entfernen (Migration 0108). Das Festschreiben verlangt seitdem nur einen Steuermodus für das Rechnungsdatum und einen entschiedenen Steuerfall je Position. Früher eingetragene Freigaben bleiben als Historie in `finance_release` lesbar.

## Umsatzsteuer und Rechnung

Regelstand `2027-01.2` in `packages/domain/src/tax-decision.ts`. Tests: `packages/domain/test/finance.test.ts` (Regeln), `apps/api/test/finance.test.ts` und `apps/api/test/legal-2027.test.ts` (Belege). Einzelheiten: [Finanzen](module/finanzen.md).

| Regel | Quelle | Gültig ab | Prüfstand | Umsetzung |
|---|---|---|---|---|
| 19 % und 7 % | § 12 UStG | 01.01.2021 | sekundär | getestet |
| Kleinunternehmer mit Hinweistext | § 19 UStG, § 34a UStDV | 01.01.2025 | sekundär | getestet |
| Grenzen 25.000 € (Vorjahr) und 100.000 € (laufendes Jahr) | § 19 UStG | 01.01.2025 | sekundär | Festschreiben ohne Steuer endet an der Grenze; die Umstellung bleibt eine Entscheidung; `legal-2027.test.ts` |
| Reverse Charge für Geräte ab 5.000 € | § 13b Abs. 2 Nr. 10 UStG | 01.10.2014 | sekundär | getestet |
| Kennzeichen „Mobilgerät, Tablet, Spielekonsole“ am Artikel | § 13b Abs. 2 Nr. 10 UStG | 01.10.2014 | sekundär | schlägt die Lieferart vor; `legal-2027.test.ts` |
| Eingang: sonstige Leistung aus der EU, Leistung aus dem Drittland, Inland; Steuer 19 %, Vorsteuer in gleicher Höhe | § 13b Abs. 1, 2 und 5, § 15 Abs. 1 Nr. 4 UStG | 01.01.2010 (EU-Leistung) | sekundär | Person entscheidet je Rechnung, gebucht wird erst nach Freigabe des Falls durch die Steuerberatung; `finance-plus.test.ts`, `recipient-tax.test.ts` |
| Eingang: Ware aus der EU (innergemeinschaftlicher Erwerb) | §§ 1a, 13 Abs. 1 Nr. 6, § 15 Abs. 1 Nr. 3 UStG | – | sekundär | wie oben |
| Entstehung dieser Steuer: EU-Leistung mit Ausführung, sonst mit der Rechnung, spätestens Ende des Folgemonats | § 13b Abs. 1 und 2, § 13 Abs. 1 Nr. 6 UStG | – | sekundär | getestet; Anzahlungen und Dauerleistungen **nicht** abgebildet |
| Bauleistungen | § 13b Abs. 2 Nr. 4 UStG | – | ungeprüft | **keine automatische Regel**: als Bauleistung gekennzeichnete Positionen an Unternehmen lassen sich erst nach begründeter Entscheidung festschreiben (getestet); nicht gekennzeichnete erkennt das System nicht |
| Leistung an EU-Unternehmer | § 3a Abs. 2, § 14a Abs. 1 UStG | 01.01.2010 | sekundär | verlangt bestätigte USt-IdNr.; getestet |
| Leistung an Nichtunternehmer | § 3a Abs. 1 UStG | 01.01.2010 | sekundär | elektronische Leistungen in der EU werden gesperrt; getestet |
| Innergemeinschaftliche Lieferung | § 4 Nr. 1 b, § 6a UStG | 01.01.2020 | sekundär | verlangt Nachweis; getestet |
| Leistung an Unternehmer im Drittland | § 3a Abs. 2 UStG | 01.01.2010 | sekundär | verlangt Nachweis; getestet |
| Ausfuhr | § 4 Nr. 1 a, § 6 UStG | 01.01.2010 | sekundär | verlangt Nachweis; getestet |
| Pflichtangaben | § 14 Abs. 4, § 14a UStG | 01.01.2025 | sekundär | Prüfung vor dem Festschreiben; getestet |
| Fortlaufende, einmalige Rechnungsnummer; Zahlen ohne Buchstaben und mehrere Kreise sind zulässig, der Wechsel des Kreises ebenso | § 14 Abs. 4 Nr. 4 UStG, Abschn. 14.5 Abs. 10 UStAE | – | ungeprüft | Rechnungen ab 4100001, Korrekturen und Stornos im eigenen Kreis ab 5100001, eine gemeinsame Siegelkette; Lücken werden je Kreis geprüft; vergebene Nummern bleiben unverändert, Testbelege behalten `TEST-`; den Wechsel in der Verfahrensdokumentation festhalten; `line-sourcing.test.ts`, `finance.test.ts` |
| Hinweis an Privatkunden auf zwei Jahre Aufbewahrung bei Arbeiten am Grundstück | § 14 Abs. 4 Nr. 9, § 14b Abs. 1 UStG | – | ungeprüft | bei Vor-Ort- und Bauleistungen über 250 €; ob es ein Grundstück betrifft, prüft das System nicht; `legal-2027.test.ts` |
| Hinweis auf Versteuerung nach vereinnahmten Entgelten | § 14 Abs. 4 Nr. 6a UStG | 01.01.2028 | sekundär | hinterlegt |
| Schlussrechnung mit Abzug der Teilentgelte | § 14 Abs. 5 UStG | 01.01.2004 | sekundär | getestet |
| Übernommene offene Posten: Steuer bei Zahlung (Istversteuerung), Skonto und Ausbuchung nach dem Satz aus der Datei | §§ 13, 17, 20 UStG | – | ungeprüft | kein neuer Beleg und keine Erlösbuchung; Behandlung mit der Steuerberatung klären; `takeover.test.ts` |
| Entstehung bei Anzahlung, Änderung der Bemessungsgrundlage | §§ 13, 17 UStG | – | ungeprüft | Behandlung mit der Steuerberatung klären |
| USt-IdNr. | § 18e UStG | – | ungeprüft | Keine Prüfung durch die Anwendung (auf Wunsch entfernt); das Ergebnis trägt ein Mensch ein, ohne „Bestätigt“ keine steuerfreie Leistung an EU-Unternehmer (`finance.test.ts`) |
| Rechnungsabgrenzung | § 250 HGB | – | ungeprüft | nicht umgesetzt, nur bei Bilanzierung |

In Angebot und Auftrag ist die Steuer nur eine Vorschau ([Vertrieb](module/vertrieb.md)). Das Vertragsmodul bucht keine Umsatzsteuer ([Verträge](module/vertraege.md)).

## Verkauf im Laden

Recherche am 29.12.2026 per Websuche. Die amtlichen Seiten ließen sich nicht direkt öffnen, gelesen sind nur ihre Suchauszüge. Für Kassenbeleg und DSFinV-K 2.4 lagen Verordnungstext und Formatbeschreibung vor. Tests: `apps/api/test/cash.test.ts`, `apps/api/test/counter-sale.test.ts`, `packages/domain/test/cash.test.ts`, `packages/domain/test/finance.test.ts`. Modul: [Kasse](module/kasse.md).

| Regel | Quelle | Gültig ab | Prüfstand | Umsetzung |
|---|---|---|---|---|
| Systeme, die Verkäufe mit zumindest teilweise baren Zahlungen erfassen und abwickeln, haben eine Kassenfunktion und brauchen eine zertifizierte Sicherheitseinrichtung (TSE) | § 146a Abs. 1 AO, KassenSichV, AEAO zu § 146a Nr. 1.2 (Neufassung vom 26.10.2026) | 01.01.2020 | sekundär | Bargeld nur an der Kasse mit angebundener TSE (fiskaly SIGN DE) im Echtbetrieb; der Verkauf ohne Kasse lehnt `cash` weiter ab. Nur gegen einen Ersatzserver getestet, **nie mit echter TSE** |
| Angaben auf dem Beleg: Betrieb, Zeitpunkte, Menge und Art, Vorgangsnummer, Entgelt und Steuer, Seriennummern, Zahlungsart, Signaturzähler und Prüfwert, lesbar oder als QR-Code; Ausfall kenntlich | § 6 KassenSichV, AEAO zu § 146a | 01.01.2024 | gelesen | auf Bildschirm, PDF und Bondrucker; Ausfall steht auf dem Bon; getestet |
| Einzelaufzeichnung, tägliche Aufzeichnung der Einnahmen und Ausgaben, Kassensturzfähigkeit | § 146 Abs. 1 AO | 29.12.2016 | sekundär | jeder Vorgang einzeln und unveränderlich, auch Abbruch, Einlage und Entnahme; Abschluss mit gezähltem Bestand; getestet |
| Digitale Schnittstelle für die Kassen-Nachschau | § 4 KassenSichV, DSFinV-K 2.4 | 2.4: durch die Steuerberatung zu bestätigen | gelesen | ZIP nach DSFinV-K 2.4 und TAR der TSE; Aufbau gegen die Beschreibung geprüft, nicht mit der Prüfsoftware der Finanzverwaltung |
| Meldung elektronischer Kassen und Belegausgabe an jeden Kunden | § 146a Abs. 2 und 4 AO | Belegausgabe 01.01.2020, Meldeverfahren 01.01.2025 | sekundär | Bon nach jedem Verkauf. Die Meldung über ELSTER macht der Betrieb selbst; Nexora One zeigt die Nummern und hält das Datum fest, **übermittelt nichts** |
| Ein Programm, das ausschließlich unbare Zahlungen kennt, hat keine Kassenfunktion; der Ausschluss gehört in die Verfahrensdokumentation | Umkehrschluss aus AEAO zu § 146a Nr. 1.2, Hinweise des ZDH | 01.01.2020 | sekundär, **durch die Steuerberatung zu bestätigen** | „Karte“ ist nur ein Vermerk über die Zahlung an einem eigenständigen Kartengerät; die App löst keine Zahlung aus. Die Rechnung bleibt offen, bis die Gutschrift auf dem Konto zugeordnet ist, und wird nicht gemahnt; getestet |
| Rechnung bis 250 € ohne Name und Anschrift des Empfängers | § 33 UStDV | 01.01.2017 | sekundär | Verkauf ohne Namen nur bis 250 € brutto und nur sofort bezahlt (Karte, an der Kasse auch bar); Privatkunden ohne Anschrift bis 250 € als PDF; darüber Pflicht zur Anschrift; getestet |
| Zweites Kassengesetz: Pflicht zu einer elektronischen Kasse mit TSE ab 100.000 € Jahresumsatz, ausgenommen bei weniger als 12.000 € Barumsatz | § 146b AO (neu), Bundestag 11.12.2026, Bundesrat 18.12.2026 | 01.01.2028 | sekundär, Verkündung **nicht** bestätigt | keine eigene Prüfung der Grenzen; die Kasse erfüllt die Vorgabe erst mit echter TSE |
| Mehrzweckgutschein: Die Ausgabe ist kein Umsatz, die Steuer entsteht beim Einlösen | § 3 Abs. 13 bis 15 UStG, BMF vom 02.11.2020 (III C 2 - S 7100/19/10001 :002), Abschn. 3.17 UStAE | 01.01.2019 | sekundär, **durch die Steuerberatung zu bestätigen** | Ausgabe als Verbindlichkeit ohne Steuer, Einlösung als Zahlungsmittel; kein Einzweckgutschein (bei nur einem Steuersatz und Leistungsort im Inland zu klären); getestet |
| Gutscheine verjähren drei Jahre nach Ende des Ausgabejahres | §§ 195, 199 BGB | 01.01.2002 | sekundär | Gültigkeit bis zum 31.12. des dritten Folgejahres; getestet |
| Anzahlung: Steuer entsteht mit dem Geldeingang | § 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG | 01.01.2007 | sekundär | Abschlagsrechnung mit dem Kassenbeleg, Verrechnung bei Abholung; nur bei einem Steuersatz; getestet |
| Werbung mit einer Preisermäßigung nennt den niedrigsten Gesamtpreis der letzten 30 Tage | § 11 PAngV | 28.05.2022 | sekundär, rechtlich nicht geprüft | Der Normalpreis steht nur auf Bildschirmen des Personals. Etikett und Kundenanzeige zeigen keinen durchgestrichenen Preis; die Aktion zeigt beim Pflegen den niedrigsten Ladenpreis der 30 Tage davor (ohne frühere Listenpreise, Test `cash-promotion.test.ts`); für eigene Werbung muss der Betrieb den 30-Tage-Preis selbst angeben |
| Ein Coupon des Betriebs mindert beim Einlösen das Entgelt und damit die Steuer je Steuersatz; er ist kein Gutschein mit Guthaben und kein Zahlungsmittel | § 10 Abs. 1 UStG; Abgrenzung zu § 3 Abs. 13 UStG (Preiserstattungs- und Rabattgutscheine) | 01.01.2019 | ungeprüft, **steuerlich nicht bestätigt** | Nachlass als Rabatt auf die passenden Positionen vor der Steuerberechnung; die Ausgabe ist kein Umsatz; getestet in `cash-coupon.test.ts` |
| Bedingungen einer Verkaufsförderung sind klar angegeben | § 5a UWG | 28.05.2022 | ungeprüft, rechtlich nicht geprüft | Jeder Coupon druckt Wert, Mindesteinkauf, Warengruppe, Ausnahmen und Gültigkeit; nach der Ausgabe lassen sie sich nicht verschlechtern; `cash-coupon.test.ts` |

## E-Rechnung

| Thema | Grundlage | Prüfstand | Umsetzung |
|---|---|---|---|
| Empfang seit 01.01.2025 | § 14 UStG | sekundär | Upload und Postfach, CII und UBL; getestet |
| Ausstellung ab 01.01.2027 bei Vorjahresumsatz über 800.000 €, sonst ab 01.01.2028; Ausnahmen u. a. Kleinunternehmer, bis 250 €, Verbraucher | §§ 14, 27 UStG, §§ 33, 34a UStDV | sekundär | Festschreiben als PDF wird gesperrt; ohne Angabe des Vorjahresumsatzes ebenfalls; `legal-2027.test.ts` |
| Nachlauf für Umsätze aus 2025 und 2026 bis 30.06.2027 | BMF-FAQ, Frage 11 | sekundär und **widersprüchlich** | nicht abgebildet; das System verlangt die E-Rechnung ohne Nachlauf |
| XRechnung 3.0.2, Bundle 2026-08-31 | EN 16931, KoSIT | sekundär für den Zeitplan 4.0 (Frühjahr 2027) | am 23.12.2026 13 von 13 eigenen Fällen mit KoSIT Validator 1.6.3 angenommen; Ergebnis mit Version je Beleg gespeichert |
| XRechnung 3.0.2 in der Schreibweise UBL 2.1, je Kunde wählbar; gleiches Bundle, gleicher Geltungszeitraum | EN 16931, [KoSIT-Konfiguration](https://github.com/itplr-kosit/validator-configuration-xrechnung) | sekundär, siehe Zeile darüber | am 28.12.2026 12 von 12 eigenen Fällen mit KoSIT Validator 1.6.3 angenommen; `einvoice-ubl.test.ts` (Domäne und API) |
| ZUGFeRD als PDF/A-3b | EN 16931 | sekundär | 13 von 13 Fällen mit veraPDF 1.28.2 bestanden |

UBL wird beim Empfang gelesen und mit KoSIT geprüft (EN 16931, am 27.12.2026 drei Beispiele des CEN angenommen). In der Docker-Installation laufen die Prüfwerkzeuge nicht.

## Zahlung und Vertrag

| Regel | Quelle | Gültig ab | Prüfstand | Test |
|---|---|---|---|---|
| Verzugszins 5 bzw. 9 Prozentpunkte über Basiszins | § 288 BGB | 29.07.2014 | sekundär | „Verzug“ in `packages/domain/test/finance.test.ts` |
| Beginn des Verzugs getrennt nach Unternehmer und Verbraucher | § 286 BGB | – | ungeprüft | ebenda |
| Basiszins 2,02 % / 1,52 % / 1,27 % | Bundesbank | 01.01.2027 / 01.07.2026 / 01.07.2025 | Suchtreffer der Bundesbank | ebenda und `legal-2027.test.ts`; ab 01.07.2027 **nicht hinterlegt** |
| Basiszins 2,27 % | Sekundärquelle | 01.01.2025 | sekundär | ebenda |
| Laufzeit, Verlängerung, Frist bei Verbrauchern | § 309 Nr. 9 a–c BGB | Verträge ab 01.03.2022 | ungeprüft | `packages/domain/test/contracts.test.ts` |
| Kostenvoranschlag ohne Gewähr, Anzeige einer wesentlichen Überschreitung | § 649 BGB | Verträge ab 01.01.2018, zuvor § 650 BGB | ungeprüft | Hinweis im PDF, `apps/api/test/sales.test.ts`; interne Warnung ab einer Schwelle des Betriebs (Voreinstellung 15 %, keine Rechtsaussage), `estimate-overrun.spec.ts`; die Anzeige beim Kunden bleibt Aufgabe des Teams, **kein** automatischer Versand. Wortlaut und Schwelle rechtlich prüfen |
| Bestell- und Kündigungsschaltfläche, Widerruf | §§ 312g, 312j, 312k BGB | – | ungeprüft | Privatkunden können aus der Ferne nichts Kostenpflichtiges annehmen oder bestellen (`CONSUMER_ONLINE`). Ausnahme auf Weisung des Betreibers seit 30.12.2026: Kostenvoranschläge angemeldet im Portal, Schaltfläche „Zahlungspflichtig beauftragen“ und Hinweis auf den Widerruf; Widerrufsbelehrung und Widerrufsfunktion fehlen im System; `legal-2027.test.ts` |
| Endpreise für Verbraucher | PAngV | 28.05.2022 | ungeprüft | Portal und Voranschlag nennen Bruttopreise; `legal-2027.test.ts` |

Mahngebühren setzt das System nie automatisch an.

## Controlling und Betrieb

| Regel | Quelle | Gültig ab | Prüfstand | Umsetzung |
|---|---|---|---|---|
| Mindestlohn 13,90 € / 14,60 € | MiLoG, Mindestlohnanpassungsverordnung | 01.01.2026 / 01.01.2027 | sekundär | Hinweis in der Stundensatz-Kalkulation; `packages/domain/test/controlling-plus.test.ts` |
| Mehr als 8 Stunden werktäglich | § 3 ArbZG | – | ungeprüft | Hinweis, keine Arbeitszeiterfassung; ebenda |
| Geringwertige Wirtschaftsgüter bis 800 € | § 6 Abs. 2 EStG | 01.01.2018 | sekundär | Hinweis, die Behandlung bleibt eine Wahl; `legal-2027.test.ts` |
| Auswertungen zu Personen | Art. 6, 30 DSGVO, § 26 BDSG, § 87 BetrVG | – | ungeprüft | Verarbeitungsverzeichnis als Entwurf; Auslastung je Person nur mit eigenem Recht |
| Impressum und Datenschutzhinweis | § 5 DDG, Art. 13 DSGVO | – | ungeprüft | Links aus `IMPRINT_URL` und `PRIVACY_URL`; den Inhalt liefert der Betreiber |

## Aufbewahrung und GoBD

Tests: `apps/api/test/documents.test.ts`. Einzelheiten und Löschkonzept: [Dokumente](module/dokumente.md).

| Regel | Quelle | Prüfstand | Test |
|---|---|---|---|
| Rechnungen 8 Jahre | § 14b Abs. 1 UStG, § 147 Abs. 3 AO | sekundär | „gesetzliche Fristen“ |
| Buchungsbelege 8 Jahre | § 147 Abs. 1 Nr. 4, Abs. 3 AO, § 257 Abs. 4 HGB | sekundär | „gesetzliche Fristen“ |
| Bücher, Abschlüsse, Verfahrensdokumentation 10 Jahre | § 147 Abs. 1 Nr. 1, Abs. 3 AO, § 257 Abs. 4 HGB | sekundär | „gesetzliche Fristen“ |
| Geschäftsbriefe 6 Jahre | § 147 Abs. 1 Nr. 2 und 3, Abs. 3 AO, § 257 Abs. 4 HGB | sekundär | „gesetzliche Fristen“ |
| Fristbeginn am Ende des Kalenderjahres | § 147 Abs. 4 AO, § 257 Abs. 5 HGB | sekundär | „die Datenbank lässt innerhalb der Frist nichts löschen“ |
| Fristhemmung | § 147 Abs. 3 AO | ungeprüft | Löschsperre von Hand, „Löschlauf …“ |
| Lieferscheine, Leistungsnachweise, Verträge 8 Jahre | – | eigene Festlegung | – |
| Unveränderbarkeit und Nachvollziehbarkeit | GoBD, § 146 AO | ungeprüft | Siegelketten für Rechnungen und Protokoll, „Manipulationen … lösen Alarm aus“ |
| Verfahrensdokumentation | GoBD | ungeprüft | Entwurf aus der Anwendung; der Betrieb muss ihn ergänzen und freigeben |

## Buchführung

Tests: `packages/domain/test/accounting.test.ts`, `packages/domain/test/quickbooking.test.ts`, `apps/api/test/accounting.test.ts`, `apps/api/test/quickbooking.test.ts`. Alles sind vorbereitende Auswertungen.

| Regel | Quelle | Gültig ab | Prüfstand | Umsetzung |
|---|---|---|---|---|
| Lineare Abschreibung, im ersten Jahr monatsanteilig | [§ 7 Abs. 1 Satz 4 EStG](https://www.haufe.de/id/kommentar/littmannbitzpust-das-einkommensteuerrecht-estg-7-a-7-die-zwoeftelungsregelung-bei-nach-dem-31122003-angeschafftenhergestellten-wg-7-abs1-s4-estg-HI6818600.html) | 01.01.2004 | sekundär | getestet; Nutzungsdauer trägt ein Mensch ein |
| Geringwertige Güter bis 800 € netto | [§ 6 Abs. 2 EStG](https://www.firma.de/afa-rechner/) | 01.01.2018 | sekundär | Sofortabschreibung wählbar |
| Abgangsmonat wird voll abgeschrieben | – | – | eigene Festlegung | getestet; Steuerberatung bestätigt |
| Kontonummern nach SKR03 und SKR04 | – | – | ungeprüft | Vorschlag, je Mandant änderbar |
| Umsatzsteuer je Zeitraum | § 18 UStG | – | ungeprüft | Summen aus Steuerkonten ohne Kennzahlen, **keine Übermittlung**; Abgabe wird nur festgehalten |
| Buchungen nicht veränderbar, Korrektur durch Storno | GoBD, § 146 AO | – | ungeprüft | getestet, auch bei selbsttätig Gebuchtem; Regel und Auslöser bleiben im Protokoll |

## Datenschutz und Arbeitsrecht

| Thema | Quelle | Prüfstand | Umsetzung |
|---|---|---|---|
| Datenminimierung, Zugriff | Art. 5, 25, 32 DSGVO | ungeprüft | `isolation.test.ts`, `idor.test.ts`; organisatorische Maßnahmen offen |
| Auskunft, Datenübertragung, Löschung | Art. 12, 15, 17, 20 DSGVO | ungeprüft | `documents.test.ts` |
| Vorfall binnen 72 Stunden | Art. 33, 34 DSGVO | ungeprüft | Fristen und Nachweis, keine Meldung durch das System; `documents.test.ts` |
| Verzeichnis, Auftragsverarbeitung, Drittland, Einwilligung | Art. 7, 28, 30, 44–49 DSGVO | ungeprüft | `documents.test.ts`; echte Verträge fehlen |
| Personenbezogene Werte im Änderungsprotokoll | Art. 5, 17 DSGVO | offen | Protokoll wird nie gelöscht; Löschfrist festlegen und umsetzen |
| Auswertung je Person | § 87 Abs. 1 Nr. 6 BetrVG | ungeprüft | eigenes Recht, sonst nur Teamsumme; `controlling.test.ts` |
| Arbeitszeit: Pausen, Dauer | §§ 3, 4 ArbZG | ungeprüft | nur Hinweise, keine Sperre: über 6 h 30 min, über 9 h 45 min, Abschnitte ab 15 min, höchstens 6 h am Stück; über 8 h, über 10 h und Schnitt über 24 Wochen; `packages/domain/test/worktime.test.ts` |
| Arbeitszeit: Ruhezeit, Sonn- und Feiertage | §§ 5, 9 ArbZG | ungeprüft | nur Hinweise unter 11 h und bei Arbeit von 0 bis 24 Uhr; Ausnahmen und Ersatzruhetage kennt das System nicht; ebenda |
| Arbeitszeit: Aufzeichnung | § 16 Abs. 2 ArbZG, § 3 ArbSchG | ungeprüft | Beginn, Ende und Pausen mit unveränderlichen Rohstempeln, keine automatische Löschung; Aufbewahrungsfrist festlegen; `worktime.test.ts` |
| Arbeitszeit: Obergrenze und Verfall von Überstunden | Arbeits-, Tarifvertrag oder Betriebsvereinbarung; ggf. § 307 BGB, § 87 BetrVG | ungeprüft | ab Werk aus; Zulässigkeit klärt der Betrieb, Hinweis in Oberfläche und Doku; wirkt frühestens ab dem nächsten Monat, mit Vorwarnung und eigener Buchung; `packages/domain/test/worktime.test.ts`, `apps/api/test/worktime.test.ts` |
| Arbeitszeit: geplante Reform | noch nicht in Kraft | ungeprüft | Grenzwerte tragen ein Gültig-ab-Datum (`worktime_rule`), Tagesgrenzen lassen sich durch eine Wochengrenze ersetzen |
| Feiertage | Feiertagsgesetze der Länder | sekundär | `packages/domain/test/tickets.test.ts`; Orts- und Einmalfeiertage von Hand |

## Weitere Nachweise

| Thema | Umsetzung |
|---|---|
| Bestätigter Leistungsnachweis | Name, Zeitpunkt und SHA-256 der Belegversion, `orders.test.ts`; keine qualifizierte elektronische Signatur, Beweiswert klären |
| Unterschrift auf Angebot und Kostenvoranschlag | Name, Zeitpunkt, Weg und SHA-256 des PDF mit Nachweisseite, `signing.test.ts`; einfache elektronische Signatur (Art. 3 Nr. 10, Art. 25 Abs. 1 eIDAS-Verordnung, Wortlaut nicht an der Quelle geprüft), keine fortgeschrittene oder qualifizierte. Beweiswert und Texte rechtlich klären |
| Hinweis auf eine Nachbesserung bei Reparaturen | Vorgabe 24 Monate, je Betrieb einstellbar, nur ein Hinweis ohne Rechtsfolge, `repair.test.ts`; angelehnt an § 634a Abs. 1 Nr. 1 BGB, Wortlaut nicht an der Quelle geprüft. Frist und Beginn rechtlich klären |
| Barrierefreiheit, Ziel WCAG 2.2 AA | axe in den Browser-Tests; manuelle Prüfung mit Vorleseprogramm offen |

## Quellen

- [BMF: FAQ E-Rechnung](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html)
- [IHK Stuttgart: E-Rechnungen, Ende der Übergangsfrist](https://www.ihk.de/stuttgart/fuer-unternehmen/recht-und-steuern/steuerrecht/steuermeldungen/e-rechnungen-5864496)
- [IHK Magdeburg: Obligatorische E-Rechnungen](https://www.ihk.de/magdeburg/recht/steuerrecht/obligatorische-e-rechnungen-ab-2025-6195316)
- [Ebner Stolz: Nachlauffrist und Vorsteuerabzug](https://www.ebnerstolz.de/de/unser-angebot/leistungen/steuerberatung/umsatzsteuer/e-rechnung-nachlauffrist-2027-vorsteuerabzug-117134.html)
- [KoSIT: Validator-Konfiguration XRechnung](https://github.com/itplr-kosit/validator-configuration-xrechnung)
- [§ 14b UStG](https://www.gesetze-im-internet.de/ustg_1980/__14b.html)
- [DGB: Feiertage](https://www.dgb.de/service/ratgeber/feiertage/), [ADAC: Feiertage 2027](https://www.adac.de/news/reise-feiertage-brueckentage-2027/)
- [BMF: Neufassung des AEAO zu § 146a vom 26.10.2026](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Weitere_Steuerthemen/Abgabenordnung/AO-Anwendungserlass/2026-10-26-neufassung-aeao-zu-paragraf-146a.pdf), [BMF: FAQ Belegpflicht](https://www.bundesfinanzministerium.de/Content/DE/FAQ/FAQ-steuergerechtigkeit-belegpflicht.html), [Amtliches AO-Handbuch, § 146a](https://ao.bundesfinanzministerium.de/ao/2026/Abgabenordnung/Vierter-Teil/Zweiter-Abschnitt/Erster-Unterabschnitt/Paragraf-146a/inhalt.html)
- [IHK Düsseldorf: Registrierkassenpflicht und TSE](https://www.ihk.de/duesseldorf/recht-und-steuern/registrierkassenpflicht-tse-7273956)
- [Haufe: Aufbewahrungsfristen](https://www.haufe.de/id/beitrag/aufbewahrungsfristen-HI844776.html)
