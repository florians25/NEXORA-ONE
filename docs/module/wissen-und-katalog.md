# Wissensdatenbank und Servicekatalog

## Umfang

**Wissensdatenbank:** Kategorien, Schlagwörter, Sichtbarkeit (intern, alle Kunden, ausgewählte Kunden), Ablauf Entwurf → Prüfung → veröffentlicht → archiviert, unveränderliche Versionen mit Zeilenvergleich und Wiederherstellen, Wiedervorlage, deutsche Volltextsuche mit Rangfolge und Hervorhebung, Rückmeldung hilfreich/nicht hilfreich, Verknüpfung mit Tickets, Entwurf aus einem Ticket, Vorschläge im Melde-Dialog, Tabellen, Bilder und Dateien im Artikel, Hinweise bei Freigabe und Wiedervorlage.

**Servicekatalog:** Kategorien und Leistungen mit Symbol, Sichtbarkeit je Kunde, Dauer und Preishinweis; Formular-Editor (Text, mehrzeilig, Zahl, Datum, Auswahl, Ja/Nein, Gerät, Standort; Pflicht, Hilfe, Bedingung auf ein früheres Feld); geführte Bestellung; interne und Kundengenehmigung; Aufgaben mit Reihenfolge, Zuständigkeit und Erledigt-Status; Bestellübersicht.

## Datenmodell (Migrationen 0006, 0075 und 0080)

`kb_category`, `kb_article` (Arbeitsstand), `kb_version` (unveränderlich), `kb_publication` (für Leser gültige Fassung, Suchvektor), `kb_file` (Bilder und Dateien), `kb_audience`, `kb_feedback`, `due_reminder` (schon verschickte Hinweise), `task_article`, `catalog_category`, `catalog_service`, `catalog_audience`, `catalog_order` (bis auf die interne Genehmigung unveränderlich), `fulfillment_task`.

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
- Markdown ist ein eigener, kleiner Ausschnitt: alles wird maskiert, Links nur mit http, https oder mailto. Der Server erzeugt das HTML ausschließlich aus eigenen Elementen. Die Anwendung zeigt es über ein eigenes Control, weil `sap.m.FormattedText` weder Tabellen noch Bilder kennt.
- Bilder und Dateien lassen sich nur einbinden, wenn sie am selben Artikel hängen; fremde Bildadressen lädt der Artikel nie. Hochladen und Entfernen macht den Artikel wieder zum Entwurf. Leser sehen genau die Dateien der freigegebenen Fassung, und erst nach der Virenprüfung, sofern sie eingerichtet ist.
- **Häufige Fragen** sind gewöhnliche Artikel mit einem Haken unter „Einstellungen“ (Migration 0080). Die eigene Ansicht ordnet sie nach Kategorie, die Antwort klappt auf und wird erst dann geladen; im Kundenportal stehen sie auf der Hilfeseite oben. Der Haken gilt sofort und ohne neue Version, Sichtbarkeit und Freigabe bleiben unverändert.
- Die Suche findet auch Wortteile („Drucker“ findet „Netzwerkdrucker“). Ganze Wörter stehen in der Trefferliste vor Wortteilen.
- Wer einen Artikel zur Prüfung gibt oder eine Leistung mit interner Genehmigung bestellt, löst einen Hinweis an alle aus, die entscheiden dürfen, außer an sich selbst. Fällige Wiedervorlagen meldet ein täglicher Lauf je Artikel und Termin einmal. Beides geht auch per E-Mail, wenn die Person das eingestellt hat.
- **Wer eine Aufgabe aus einer Bestellung hat**, bekommt einen Hinweis mit seinen Aufgaben, in der Anwendung und per E-Mail, sobald sie bearbeitet werden kann: ohne Genehmigung sofort, sonst nach der letzten, je Bestellung einmal. Sind keine Aufgaben zugewiesen, erfahren nach einer Genehmigung die Zuständigen des Tickets davon; ohne Genehmigung genügt der übliche Hinweis auf das neue Ticket. Wer selbst bestellt, bekommt keinen.
- Eine Bestellung legt das Ticket über den vorhandenen OData-Weg an (gleiche Transaktion, Nummernkreis, SLA-Uhr). Eingaben, Formularfassung und Preis werden an der Bestellung festgehalten.
- Bei beiden Genehmigungen entscheidet erst die interne, dann der Kunde. Solange intern offen ist, verhindert ein Datenbank-Trigger die Bearbeitung (`APPROVAL_PENDING`); Ablehnen und Stornieren bleiben möglich.
- Preise sind Hinweise (`numeric`), es wird nichts abgerechnet. Externe sehen sie nur, wenn freigegeben.
- Eigene REST-Endpunkte unter `/api/v1/knowledge` und `/api/v1/catalog` statt OData-Entitäten, weil Freigabe, Versionen und Bestellung Kommandos sind.

## Was fehlt

- Mehrstufige Genehmigungsketten, Vier-Augen-Zwang beim Veröffentlichen.
- Kundenauswahl in den Editoren lädt höchstens 200 Kunden; Listen sind auf 500 Einträge begrenzt.
- Kein Löschen von Kategorien und Leistungen (nur deaktivieren).
