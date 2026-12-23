# UX- und Navigationskonzept

**Marke.** Dunkle Kopfleiste (`#111827`) mit hellblauem N, darunter das Quartz-Theme von OpenUI5 (`sap_fiori_3`) in Hell oder Dunkel. Technik- und Produktbegriffe bleiben im Hintergrund, Beschriftungen nennen die Aufgabe.

**Aufbau.** Kopfleiste mit globaler Suche und Benutzermenü, links die Module, unten links die Verwaltung. Auf schmalen Bildschirmen klappt die Navigation über den Inhalt.

| Bereich | Adresse | Phase |
|---|---|---|
| Startseite | `#/` | 1 |
| Geschäftspartner, Kundenakte | `#/partners`, `#/partners/{id}` | 1 |
| Benutzer, Firmendaten, Änderungsprotokoll | `#/users`, `#/company`, `#/audit` | 1 |
| Tickets als Liste, Board oder geteilte Ansicht | `#/tickets`, `#/tickets/{id}` | 2 |
| Geräte, Wissen, Katalog | `#/assets`, `#/knowledge`, `#/catalog` | 2 |
| Kommunikation, Service-Einstellungen | `#/communication`, `#/service` | 2 |
| Aufträge, Mein Tag, Disposition, Zeiten | `#/orders`, `#/my-day`, `#/dispatch`, `#/times` | 3 |
| Verkauf, Einkauf, Lager, Verträge, Finanzen | | 4 |
| Auswertungen, Projekte | | 5 |

Neue Bereiche erscheinen erst, wenn sie funktionieren. Es gibt keine ausgegrauten Platzhalter.

**Muster.**
- Listen: Suche und Filter oben, Zustand in der Adresse (als Lesezeichen speicherbar), Zeile öffnet das Objekt.
- Objektseite: Abschnitte statt verschachtelter Reiter; Lesen ist Standard, „Bearbeiten“ schaltet um.
- Fehler: am Feld, wenn zuordenbar, sonst als Meldung mit nächstem Schritt.
- Konflikt: Nutzer entscheidet, ob der aktuelle Stand geladen wird; Eingaben gehen nie ungefragt verloren.
- Tastatur: Strg+S sichern, Strg+E bearbeiten, Strg+Enter anlegen.
