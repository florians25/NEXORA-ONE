# ADR 0003: Mandanten- und Kundentrennung per Row Level Security

Status: angenommen, 2026-12-23

**Entscheidung.** Gemeinsames Schema. Jede Transaktion setzt Mandant, Benutzer und bei externen Benutzern den Geschäftspartner. PostgreSQL filtert danach. Die Laufzeitrolle ist weder Eigentümer noch Superuser; die API verweigert sonst den Start.

**Gründe.** Ein vergessener Filter im Code führt zu leeren Ergebnissen statt zu fremden Daten. Zusammengesetzte Fremdschlüssel verhindern Verweise über Mandanten hinweg, was RLS allein nicht leistet.

**Folgen.** Backups brauchen eine Administratorrolle. Eine SQL-Injection könnte den Kontext umsetzen; dagegen stehen ausnahmslos gebundene Parameter und Namen aus dem festen Modell. Externe Benutzer können in der Datenbank derzeit nur lesen; Portal-Schreibrechte kommen gezielt je Tabelle in Phase 2.
