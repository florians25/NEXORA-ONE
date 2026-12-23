# ADR 0007: REST-Befehle und Hintergrundaufträge in der Datenbank

Status: angenommen, 2026-12-23

**Entscheidung.** Statuswechsel, Terminplanung und Timer sind REST-Befehle, keine OData-Actions. Hintergrundaufträge stehen in der Tabelle `job` und laufen im API-Prozess. Anhänge liegen in einem Volume oder wahlweise in S3-kompatiblem Speicher.

**Gründe.** Befehle brauchen eigene Pflichtfelder und Fehler; die eigene OData-Schicht bleibt so klein. Aufträge entstehen in derselben Transaktion wie die Fachdaten und gehen bei einem Absturz nicht verloren. Ein zusätzlicher Dienst entfällt.

**Folgen.** Aufträge laufen mindestens einmal und müssen wiederholbar sein. Eine kopierte Datenbank versendet keine Mail, weil der Versand an die öffentliche Adresse gebunden ist.
