# ADR 0008: Kundenportal mit IBM Carbon

Status: angenommen, 2026-12-25 · ergänzt [ADR 0005](0005-openui5.md)

**Entscheidung.** `apps/portal` nutzt React und die offenen Carbon-Komponenten von IBM (`@carbon/react`, Schrift IBM Plex Sans), gebaut mit Vite. Die interne Anwendung bleibt bei OpenUI5 mit Quartz.

**Gründe.** Auftrag des Betreibers. Das Portal braucht wenige, klare Seiten und keine Fachtabellen. Das Skript ist gepackt rund 210 KB groß; OpenUI5 entfällt für Kunden ganz.

**Regeln.**
- Farben, Abstände und Schriftgrößen nur aus den Carbon-Tokens. Hell gilt `g10`, dunkel `g100`.
- Kein Logo und kein Name von IBM in der Oberfläche; das Zeichen ist das von Nexora One.
- Alles kommt vom eigenen Server, auch die Schrift. Kein CDN.
- Carbon-Pakete melden beim Installieren Nutzungsdaten an IBM. `IBM_TELEMETRY_DISABLED=true` schaltet das im Docker-Build und in den Workflows ab; wer lokal installiert, setzt die Variable selbst.
- Aus `packages/ui` nutzt das Portal nur `service/` und `model/`. Diese Dateien dürfen deshalb nichts aus `sap/` importieren.

**Folgen.** Zwei Oberflächentechniken im Repository: Seiten lassen sich nicht zwischen Team und Portal verschieben. Texte liegen weiter in `.properties`-Dateien, geprüft von `packages/domain/test/i18n.test.ts`. `style-src 'unsafe-inline'` bleibt wegen OpenUI5 nötig.

**Lizenzen.** Carbon und Icons: Apache-2.0. IBM Plex Sans: SIL Open Font License 1.1. React und Vite: MIT.
