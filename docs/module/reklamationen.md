# Modul Reklamationen

Defekte, falsche oder nicht gewünschte Ware: vom Kunden zurücknehmen und beim Lieferanten reklamieren. Gerätereparaturen mit Herstellertausch bleiben in der [Werkstatt](werkstatt-und-wartung.md).

## Ablauf

Die Seite zeigt immer genau einen nächsten Schritt.

**Kunde:** anlegen → Ware angekommen → entscheiden → erledigt

| Entscheidung | Was gebucht wird | Erledigt |
|---|---|---|
| Ersatz | Rücknahme zur Lieferung mit Ersatzbedarf; vorhandener Bestand wird reserviert | mit der Lieferung des Ersatzes |
| Gutschrift | Rücknahme zur Lieferung; Gutschrift im Fakturavorrat | sofort |
| Reparatur | je Seriennummer eine Reparatur, sonst eine je Position | mit dem Ende aller Reparaturen |
| Abgelehnt | nichts; die Ware geht unverändert zurück | mit der Rückgabe |

**Lieferant:** anlegen → Ware zurücksenden → Ersatz eingetroffen, Gutschrift oder Ablehnung → erledigt

- Aus der Reklamation eines Kunden: „An Lieferanten reklamieren“, sobald über Ersatz oder Gutschrift entschieden ist. Die Bestellung findet sich über die Seriennummer, sonst stehen die letzten Bestellungen des Artikels zur Wahl.
- Direkt: aus Wareneingang, Seriennummer oder Liste, ohne Kunden.
- Der Wareneingang des Ersatzes schließt die Reklamation. Eine Gutschrift ist auch ohne Rücksendung möglich.
- Bleibt der Ersatz aus, schließt Gutschrift oder Ablehnung auch die Restmenge der Bestellung.

Einstiege für Kunden: Lieferung, Seriennummer, Ticket, Liste (Suche nach Seriennummer, Artikel oder Lieferschein).

## Regeln

- Aus einem Ticket lässt sich **auch nach dessen Abschluss** reklamieren. Hat der Kunde keine Ware bekommen, geht es um die Leistung: Dann entsteht ein eigenes Ticket, das mit dem alten verknüpft ist.
- Bis zur Entscheidung liegt angekommene Ware als **Eigentum des Kunden** im Lager und zählt nicht zum eigenen Bestand.
- Reklamierbar ist, was geliefert und weder zurückgenommen noch schon reklamiert ist. Seriennummern sind einzeln zu wählen.
- Kommt weniger an als angemeldet, geht es mit der angekommenen Menge weiter.
- Eine Reklamation beim Lieferanten gehört zu genau einer Bestellung.
- Zurückziehen geht nur, solange keine Ware bewegt ist.
- Das Programm zeigt den Tag der Übergabe und die vergangenen Tage. Es bewertet **keine Gewährleistung** und entscheidet nichts selbst.
- Retourenbegleitschein als PDF ohne Preise, mit Barcode. Mit Rücksendung oder Rückgabe wird er festgeschrieben.

## Rechte

| Schritt | Recht |
|---|---|
| Ansehen, Begleitschein | `stock.read` |
| Reklamation eines Kunden | `stock.write`, Reparatur zusätzlich `repair.write` |
| Reklamation beim Lieferanten | `purchase.write`, Rücksendung zusätzlich `stock.write` |

## Datenmodell (Migration `0102_claims.sql`)

`claim`, `claim_item`, `claim_item_serial`, `claim_event` (Verlauf, unveränderlich), Sicht `claim_list`. Lieferung, Wareneingang, Restschließung und Reparatur schließen fertige Reklamationen über Trigger.

API: `/api/v1/claims`, `/api/v1/claims/sources`, OData `Claims`. Gebucht wird über Lieferung (`returnDelivery`, `completeDelivery`) und Bestellung (`returnToSupplier`).

## Grenzen

- Der Betrag einer Lieferantengutschrift wird unter Eingangsrechnungen erfasst, nicht hier.
- Kein Versand per E-Mail und keine Anmeldung im Kundenportal.
