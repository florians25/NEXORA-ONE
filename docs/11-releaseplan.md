# Releaseplan

Ohne Termine: Jede Phase endet, wenn ihre Kriterien erfüllt sind.

| Release | Inhalt | Stand | Freigabekriterien, soweit offen |
|---|---|---|---|
| 0.1 | Fundament | umgesetzt | Container-Betrieb mit heutigem Umfang erneut prüfen |
| 0.2 | ITSM und Portal | umgesetzt | echtes Postfach |
| 0.3 | Field Service | Web umgesetzt | App in Xcode bauen und auf Geräten testen |
| 0.4 | ERP | umgesetzt | E-Rechnungsprüfung in der Installation; **schriftliche Freigabe der Steuerberatung** vor echten Rechnungen |
| 0.5 | Erweiterung: Projekte, Werkstatt, Abläufe, Controlling | umgesetzt | Lücken 1 bis 10 aus dem [Backlog](10-backlog.md) |
| 1.0 | Härtung | offen | Sicherheitstest, Restore im Zielsystem, Verfahrensdokumentation, Lasttest, manuelle Barrierefreiheitsprüfung, Fachabnahme |

„Umgesetzt“ heißt: im Code vorhanden und automatisch getestet. Kein Release ist freigegeben, es gibt noch keine Versions-Tags und keinen Produktiveinsatz. Die Module entstanden gemeinsam; die Nummern ordnen nur den Umfang.

**Reihenfolge bis zum Pilotbetrieb:** Backlog 1 bis 10, Installation auf einem Testserver mit echter Domain, Pilot mit eigenem Betrieb und Testkunden ohne echte Rechnungen, dann Freigabe der Steuerberatung.

**Versionen und Migrationen.** Migrationen laufen nur vorwärts und zunächst additiv; Spalten entfallen frühestens ein Release später, damit die vorige Anwendungsversion lauffähig bleibt. Rollback der Anwendung heißt voriges Image starten, Rollback der Daten heißt Restore.
