# Verträge und Abrechnung

Migration `0013_contracts.sql`, Domänenregeln `packages/domain/src/contracts.ts`, API `apps/api/src/modules/contracts/`, Oberfläche `Contracts`, `Contract`, `ContractAnalytics`, `ContractPrices`, `BillingRuns`, `BillingRun`, `CostAllocations`, `CostAllocation`.

## Umfang

- **Verträge:** zehn Arten, Laufzeit, Mindestlaufzeit, Verlängerung, Kündigungsfrist, Pause, Kündigung samt Rücknahme und Ende. Aktivierte Bedingungen und Positionen ändern sich nur zum Stichtag; jede Änderung ist eine Fassung.
- **Positionen:** Menge, Mindestmenge, Preis, Rabatt, Rhythmus in Monaten, im Voraus oder nachträglich, Add-ons. Die Regel für angebrochene Perioden ist Pflicht und hat keine Vorgabe.
- **Abrechnungslauf:** Vorschau, Freigabe, Ausführung als Job, Protokoll je Zeile, Fortsetzen nach Abbruch, Rücknahme einzelner Zeilen.
- **Vertragskonto:** Geld oder Stunden, unveränderliches Journal, Reservierung, Übertrag, Verfall, Überziehung.
- **Servicevereinbarung (SLA):** Die SLA des am Meldetag geltenden Vertrags bestimmt die Ticketfristen und geht der des Kunden und dem Standard vor. Ein Vertrag nur für bestimmte Geräte zählt, sobald eines davon am Ticket hängt, und geht dann vor. Gelten mehrere gleichrangig, zählt die kürzere Lösungszeit.
- **Leistungen:** Stundensätze, Zuschläge, Deckung, Preise für Kilometer, Spesen und Fremdleistungen.
- **Fremdkosten:** Aufteilung von Eingangsrechnungspositionen, Vorschlag aus der vorigen Aufteilung, Vergleich geplant und tatsächlich, Marge.
- **Auswertung und Warnungen:** MRR, ARR, Vertragswert, Kündigungsquote, Marge, Fristen, niedriges Guthaben, Mehrverbrauch, fehlende Lieferantenrechnung.
- **Portal:** `GET /api/v1/portal/contracts` und `/:id` mit fester Spaltenliste, ohne Kosten, Margen, Lieferanten und interne Notizen.

## Datenmodell

| Tabelle | Inhalt |
| --- | --- |
| `contract`, `contract_version`, `contract_pause` | Vertrag, Fassungen, Pausen |
| `contract_item`, `contract_item_version` | Positionen und ihre Mengen und Preise je Stichtag |
| `contract_ci`, `contract_coverage` | Geräte und vereinbarte Leistungen |
| `contract_account`, `contract_entry`, `contract_booking` | Konto, Journal, Buchungsanträge |
| `billing_run`, `billing_run_line` | Lauf und Zeilen mit eindeutigem Schlüssel |
| `hourly_rate`, `surcharge_rule`, `position_price` | Preise |
| `service_settlement` | Ergebnis je freigegebener Zeit oder Auftragsposition |
| `cost_allocation`, `cost_allocation_line` | Aufteilung von Fremdkosten |

Alle Tabellen haben Row Level Security, zusammengesetzte Fremdschlüssel und Audit-Trigger. Eigene SQLSTATE: NX131 Konto überzogen, NX132 Aufteilung passt nicht, NX133 Vertrag oder Eintrag ist abgeschlossen, NX134 Pausen überschneiden sich.

## Rechte

| Recht | Wirkung |
| --- | --- |
| `contract.read` | Verträge, Konten und Läufe sehen; Kunden nur das Portal |
| `contract.internal` | Kosten, Marge, interne Notiz |
| `contract.write` | Verträge und Preise pflegen, Buchungen beantragen, reservieren |
| `billing.run` | Läufe, Freigabe von Buchungen, Storno, Klärung |
| `purchase.read`, `purchase.write`, `purchase.approve` | Fremdkosten sehen, aufteilen, freigeben |
| `time.approve` | löst die Abrechnung einer Zeit aus |

## Entscheidungen

- **Keine Doppelabrechnung:** Der Schlüssel besteht aus Position, Periode und Fassung und ist in der Datenbank eindeutig. Eine rückwirkende Änderung ergibt eine Differenzzeile; die alte Zeile bleibt.
- **Restcent:** Teile einer Periode werden als Differenz gerundeter Summen berechnet. Zusammen ergeben sie genau den Periodenpreis.
- **Rechnung:** Das Modul schreibt nur `billable_item`. Rechnungen erzeugt das Finanzmodul. Bereits übernommene Zeilen lassen sich hier nicht zurücknehmen.
- **Konto:** Salden entstehen aus dem Journal. Jede Buchung sperrt das Konto, damit gleichzeitige Buchungen nicht überziehen.
- **Verfall** ist nur mit eingetragener Vertragsklausel möglich. Ohne Regel bleibt der Rest erhalten.
- **Mehrverbrauch:** berechnen, überziehen oder erst klären. Leistungen werden nie automatisch gesperrt.
- **Vorrang der Stundensätze:** Vertrag vor Kunde vor Qualifikation vor Leistungsart.
- **Eingangsrechnungen** belasten nie allein einen Kunden. Nur eine freigegebene Aufteilung mit Haken „nach Ist-Kosten“ auf einer Position mit diesem Preismodell geht in die Abrechnung ein.
- **Eigene Freigabe:** Wer eine Buchung beantragt, darf sie mit `billing.run` auch selbst freigeben. Kleine Betriebe haben oft nur eine Person; Antrag und Freigabe stehen getrennt im Protokoll.

## Buchungsregeln im Journal

Jede Bewegung trägt Regel, Beleg, Leistungszeitraum, Person und bei Folgebuchungen den Ursprung.

| `rule` | Grundlage |
| --- | --- |
| `payment_received`, `payment_returned`, `opening_balance`, `refund_paid` | Beleg der Zahlung |
| `agreed_price`, `cost_plus` | Preismodell der Vertragsposition |
| `period_grant`, `rollover_clause` | Kontoregel; Verfall mit Fundstelle im Vertrag |
| `service_time`, `reservation`, `reservation_used`, `reservation_released` | freigegebene Zeit oder Auftrag |
| `recalculation` | Differenz nach Änderung oder Gutschrift |
| `overdraft_billed`, `carryover` | Ausgleich über Rechnung, Übertrag auf Folgekonto |
| `manual_correction`, `reversal` | Freigabe mit Notiz, Rücknahme |

## Verbraucherverträge

Verbraucher sind Geschäftspartner der Art `person`. Die Regel gilt für Verträge ab 01.03.2022 (Gesetz für faire Verbraucherverträge) und ist in `packages/domain/test/contracts.test.ts` geprüft.

| Vorschrift | Umsetzung |
| --- | --- |
| § 309 Nr. 9 a BGB | Hinweis bei mehr als zwei Jahren Erstlaufzeit |
| § 309 Nr. 9 b BGB | feste Verlängerung wird nicht angewandt, der Vertrag läuft unbefristet weiter |
| § 309 Nr. 9 c BGB | höchstens ein Monat Kündigungsfrist |
| § 312k BGB | Hinweis; eine Kündigungsschaltfläche ist nötig, sobald Verträge online abgeschlossen werden können. Privatkunden können im Portal nur Kostenvoranschläge annehmen, sonst nichts Kostenpflichtiges. |

Die Aktivierung verlangt eine bestätigte Prüfung der Hinweise. Das ersetzt keine Rechtsberatung.

## Steuer

Zahlung, Leistungszeitraum, steuerlicher Zeitpunkt und Verbrauch sind getrennte Angaben. Das Modul bucht keine Umsatzsteuer; Steuer- und Bruttobetrag einer Zahlung sind Angaben aus dem Beleg. Zu klären mit der Steuerberatung vor dem Echtbetrieb: Anzahlungen (§ 13 Abs. 1 Nr. 1 a UStG), Anzahlungs- und Schlussrechnung (§ 14 Abs. 5 UStG), Änderung der Bemessungsgrundlage (§ 17 UStG), Rechnungsabgrenzung (§ 250 HGB).

## Anschlüsse

- **Aufladung:** Am Vertragskonto entsteht mit „Guthaben berechnen“ eine Zeile im Fakturavorrat (`contract_credit`, Code: `topup.ts`). Das Finanzmodul schreibt das Guthaben gut, sobald die Rechnung bezahlt ist.
  - Bei Teilzahlung zählt der bezahlte Anteil, auf den Cent ohne Rundungsrest. Skonto gilt als bezahlt, eine Ausbuchung nicht.
  - Rücklastschrift, aufgehobene Zuordnung und Storno nehmen die Gutschrift im gleichen Umfang zurück (`payment_returned`). Der Saldo kann dadurch negativ werden.
  - Jede Gutschrift hat einen eindeutigen Schlüssel je Rechnungsposition; ein zweiter Lauf bucht nichts. Zurückgenommen wird sie nur an der Zahlung.
  - Welcher Steuersatz und Steuerzeitpunkt für eine Aufladung gilt, legt das Modul nicht fest; die Steuerklasse ist eine Eingabe.
- Zahlungen ohne Finanzbeleg erscheinen in der Auswertung.
- Eine Eingangsrechnung muss im Einkauf freigegeben sein, bevor ihre Aufteilung freigegeben werden kann. Die Rechnung zeigt den Stand je Position und bietet vorhandene Entwürfe nach der Freigabe an. Lagerware lässt sich nicht aufteilen.
- **Artikel an der Position:** Bezeichnung, Einheit, Steuer und Preis des Kunden sind ein Vorschlag und bleiben änderbar.

## Was fehlt

- Freigabe der Steuer- und Verbraucherregeln durch Fachleute
