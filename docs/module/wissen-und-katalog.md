# Wissensdatenbank und Servicekatalog

## Umfang

**Wissensdatenbank:** Kategorien, Schlagwörter, Sichtbarkeit (intern, alle Kunden, ausgewählte Kunden), Ablauf Entwurf → Prüfung → veröffentlicht → archiviert, unveränderliche Versionen mit Zeilenvergleich und Wiederherstellen, Wiedervorlage, deutsche Volltextsuche mit Rangfolge und Hervorhebung, Rückmeldung hilfreich/nicht hilfreich, Verknüpfung mit Tickets, Entwurf aus einem Ticket, Vorschläge im Melde-Dialog.

**Servicekatalog:** Kategorien und Leistungen mit Symbol, Sichtbarkeit je Kunde, Dauer und Preishinweis; Formular-Editor (Text, mehrzeilig, Zahl, Datum, Auswahl, Ja/Nein, Gerät, Standort; Pflicht, Hilfe, Bedingung auf ein früheres Feld); geführte Bestellung; interne und Kundengenehmigung; Aufgaben mit Reihenfolge, Zuständigkeit und Erledigt-Status; Bestellübersicht.

## Datenmodell (Migration 0006)

`kb_category`, `kb_article` (Arbeitsstand), `kb_version` (unveränderlich), `kb_publication` (für Leser gültige Fassung, Suchvektor), `kb_audience`, `kb_feedback`, `task_article`, `catalog_category`, `catalog_service`, `catalog_audience`, `catalog_order` (bis auf die interne Genehmigung unveränderlich), `fulfillment_task`.

## Rechte

| Recht | Inhaber, Service Desk | Technik, Disposition | Vertrieb | Einkauf, Buchhaltung, Prüfer | Kunden |
|---|---|---|---|---|---|
| knowledge.read | ja | ja | ja | ja | ja |
| knowledge.write | ja | ja | | | |
| knowledge.publish | ja | | | | |
| catalog.read | ja | ja | ja | ja | ja |
| catalog.order | ja | ja | ja | | ja |
| catalog.manage | ja | | | | |

Genehmigen (intern und Kunde) verlangt `ticket.approve`; intern hat das standardmäßig nur der Inhaber.

## Entscheidungen

- Kunden haben nur Zugriff auf `kb_publication` und freigegebene Leistungen. Entwürfe, Versionen und Aufgaben sind für sie in der Datenbank nicht vorhanden.
- Eine neue Version ersetzt die veröffentlichte Fassung erst nach erneuter Freigabe. Sichtbarkeit und Kategorie gelten sofort, die Sichtbarkeit eines veröffentlichten Artikels ändert nur, wer veröffentlichen darf.
- Markdown ist ein eigener, kleiner Ausschnitt: alles wird maskiert, Links nur mit http, https oder mailto. Der Server erzeugt das HTML, `sap.m.FormattedText` filtert zusätzlich.
- Eine Bestellung legt das Ticket über den vorhandenen OData-Weg an (gleiche Transaktion, Nummernkreis, SLA-Uhr). Eingaben, Formularfassung und Preis werden an der Bestellung festgehalten.
- Bei beiden Genehmigungen entscheidet erst die interne, dann der Kunde. Solange intern offen ist, verhindert ein Datenbank-Trigger die Bearbeitung (`APPROVAL_PENDING`); Ablehnen und Stornieren bleiben möglich.
- Preise sind Hinweise (`numeric`), es wird nichts abgerechnet. Externe sehen sie nur, wenn freigegeben.
- Eigene REST-Endpunkte unter `/api/v1/knowledge` und `/api/v1/catalog` statt OData-Entitäten, weil Freigabe, Versionen und Bestellung Kommandos sind.

## Was fehlt

- Anhänge und Bilder in Artikeln, Tabellen im Markdown, eigene FAQ-Ansicht.
- Suche zerlegt keine zusammengesetzten Wörter ("Drucker" findet nicht "Netzwerkdrucker", außer im Titel).
- Keine Benachrichtigung bei Freigabeanfragen, Bestellungen oder fälligen Wiedervorlagen.
- Mehrstufige Genehmigungsketten, Vier-Augen-Zwang beim Veröffentlichen.
- Kundenauswahl in den Editoren lädt höchstens 200 Kunden; Listen sind auf 500 Einträge begrenzt.
- Kein Löschen von Kategorien und Leistungen (nur deaktivieren).
