# ADR 0006: Noch kein Redis, Worker und Objektspeicher

Status: umgesetzt in Phase 2; Einzelheiten in [ADR 0007](0007-befehle-und-hintergrund.md)

**Entscheidung.** Phase 1 benötigt ausschließlich PostgreSQL. Hintergrundaufträge (SLA, Abrechnung) starten in Phase 2 als Tabelle mit `FOR UPDATE SKIP LOCKED`; Dokumente in S3-kompatiblem Speicher kommen mit den Ticket-Anhängen.

**Gründe.** Jeder weitere Dienst kostet einen Ein-Personen-Betrieb Wartung und erweitert Backup und Restore. Aufträge in derselben Datenbank lassen sich transaktional mit den Fachdaten anlegen, was Doppelverarbeitung verhindert.
