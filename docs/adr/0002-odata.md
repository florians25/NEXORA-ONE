# ADR 0002: Eigene schlanke OData-V4-Schicht

Status: angenommen, 2026-12-23

**Entscheidung.** `apps/api/src/odata` setzt die Teilmenge von OData V4 um, die OpenUI5 benötigt, und beantwortet alles andere ausdrücklich mit 501.

**Alternativen.** SAP CAP (`@sap/cds`) ist funktional passend, steht aber unter proprietärer SAP-Lizenz; der Auftrag verlangt lizenzkostenfreie, eigenständige Technik. Freie Parser auf npm decken Batch, ETags und feldbezogene Rechte nicht ab.

**Unterstützt.** `$filter` (Vergleiche, `and/or/not`, `in`, `contains/startswith/endswith`, `tolower/toupper/trim`), `$search`, `$orderby`, `$top/$skip`, `$count`, `$select`, `$expand` mit Optionen, `nextLink`, Navigation, Deep Insert, ETags, `$batch` mit atomaren Changesets, IEEE754-Dezimalzahlen.

**Nicht unterstützt.** `$apply`, Lambda (`any/all`), Pfade über Navigation in `$filter`, Actions/Functions, `$skiptoken`, Delta. Actions folgen mit den Statusübergängen in Phase 2.

**Folgen.** Eigener Code braucht eigene Tests: `odata.test.ts` prüft Semantik, Fehler und Injektionsversuche; die Browser-Tests prüfen das Zusammenspiel mit dem OpenUI5-Modell.
