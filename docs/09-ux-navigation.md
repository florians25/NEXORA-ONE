# UX- und Navigationskonzept

**Marke.** Dunkle Kopfleiste (`#111827`) mit hellblauem N, darunter das Quartz-Theme von OpenUI5 in Hell (`sap_fiori_3`) oder Dunkel (`sap_fiori_3_dark`). Navigationsleiste, Arbeitsfläche, Karten und Kennzahlenbänder gestaltet `css/frame.css`, für Hell und Dunkel über dieselben Variablen. Technik- und Produktbegriffe bleiben im Hintergrund, Beschriftungen nennen die Aufgabe.

**Aufbau.** Kopfleiste mit globaler Suche, Benachrichtigungen und Benutzermenü. Links das Menü in Gruppen, die sich ein- und ausklappen lassen; sichtbar ist nur, was die eigenen Rechte erlauben. Auf schmalen Bildschirmen klappt das Menü über den Inhalt. Einzelheiten und Bausteine: [Oberfläche](module/oberflaeche.md).

| Gruppe | Inhalt | Adressen (Auswahl) |
|---|---|---|
| oben, ohne Gruppe | Startseite, Mein Tag, Zu genehmigen | `#/`, `#/my-day`, `#/approvals` |
| Service | Tickets, Service Management mit Problemen, Changes, größeren Störungen, Meldungen und Lizenzen, Statusseite, Geräte, Wissen, Katalog | `#/tickets`, `#/problems`, `#/changes`, `#/majors`, `#/status`, `#/assets`, `#/knowledge`, `#/catalog` |
| Einsatz und Projekte | Aufträge, Disposition, Zeiten, Projekte, Werkstatt mit Wartung und Ersatzteilen | `#/orders`, `#/dispatch`, `#/times`, `#/projects`, `#/workshop/repairs` |
| Kunden und Vertrieb | Geschäftspartner, Leads, Verkaufschancen, Wiedervorlagen, Angebote, Kundenaufträge, Artikel, Verträge, Abrechnungsläufe | `#/partners`, `#/leads`, `#/pipeline`, `#/quotes`, `#/sales-orders`, `#/products`, `#/contracts`, `#/billing-runs` |
| Einkauf und Lager | Bedarf, Lieferantenanfragen, Rahmenvereinbarungen, Bestellungen, Eingangsrechnungen, Bestand, Wareneingang, Lieferungen, Reklamationen, Seriennummern, Inventur, Fremdkosten | `#/purchase/orders`, `#/purchase/inquiries`, `#/purchase/agreements`, `#/purchase/invoices`, `#/stock`, `#/stock/receiving`, `#/stock/deliveries`, `#/stock/claims`, `#/cost-allocations` |
| Finanzen und Steuerung | Rechnungen, Fakturavorrat, offene Posten, Bank, Mahnwesen, E-Rechnungseingang, Buchführung, Controlling, Dokumente, Datenschutz | `#/finance`, `#/finance/invoices`, `#/controlling`, `#/documents`, `#/privacy` |
| Verwaltung | Benutzer, Firmendaten, Einstellungen je Bereich, automatische Abläufe, eigene Felder, KI-Hilfe, Sicherheit, Änderungsprotokoll | `#/users`, `#/company`, `#/workflow-center`, `#/customizing`, `#/security`, `#/audit` |

Das **Kundenportal** liegt unter `/portal/` mit eigener Oberfläche in IBM Carbon und kürzerem Menü ([Kundenportal](module/kundenportal.md)). Kundenzugänge landen immer dort.

Neue Bereiche erscheinen erst, wenn sie funktionieren. Es gibt keine ausgegrauten Platzhalter.

**Muster.**
- Listen: Suche und Filter oben, Zustand in der Adresse (als Lesezeichen speicherbar), Zeile öffnet das Objekt.
- Detailseite: Weg des Belegs oben, wenige Reiter in der Mitte, Zusammenhang und Angaben rechts ([Aufbau](module/oberflaeche.md#aufbau-der-detailseiten)); Lesen ist Standard, „Bearbeiten“ schaltet um.
- Fehler: am Feld, wenn zuordenbar, sonst als Meldung mit nächstem Schritt.
- Konflikt: Nutzer entscheidet, ob der aktuelle Stand geladen wird; Eingaben gehen nie ungefragt verloren.
- Tastatur: Strg+S sichern, Strg+E bearbeiten, Strg+Enter anlegen.
