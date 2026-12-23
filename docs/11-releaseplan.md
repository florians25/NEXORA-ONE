# Releaseplan

Ohne Termine: Jede Phase endet, wenn ihre Kriterien erfüllt sind.

| Release | Inhalt | Freigabekriterien |
|---|---|---|
| 0.1 | Phase 1, Fundament | Tests grün, Backup und Restore erprobt, Container-Betrieb geprüft |
| 0.2 | Phase 2, ITSM und Portal | Portal-Ticket bis SLA durchgängig; eigene Portal-App; Kundentrennung auch für Anhänge getestet |
| 0.3 | Phase 3, Field Service | Offline-Timer bis Leistungsnachweis, Sync-Konflikte getestet; iOS-Tests auf macOS |
| 0.4 | Phase 4, ERP | offizielle E-Rechnungs-Validierung; **schriftliche Freigabe der Steuerberatung** vor echten Rechnungen |
| 0.5 | Phase 5, Erweiterung | Workflow-Simulation, Berichte bis zum Beleg nachvollziehbar |
| 1.0 | Phase 6, Härtung | Sicherheitstest, Restore im Zielsystem, Verfahrensdokumentation, Fachabnahme |

Aufträge, Disposition und Zeiten aus 0.3 sind vorgezogen und bereits enthalten. Versions-Tags sind noch keine gesetzt.

**Versionen und Migrationen.** Migrationen laufen nur vorwärts und zunächst additiv; Spalten entfallen frühestens ein Release später, damit die vorige Anwendungsversion lauffähig bleibt. Rollback der Anwendung heißt voriges Image starten, Rollback der Daten heißt Restore.
