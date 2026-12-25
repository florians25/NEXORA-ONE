# ADR 0005: OpenUI5 1.148, selbst ausgeliefert

Status: angenommen, 2026-12-23 · gilt seit [ADR 0008](0008-carbon-im-kundenportal.md) nur für die interne Anwendung

**Entscheidung.** OpenUI5 1.148.12 mit TypeScript und XML Views, vollständig vom eigenen Server geladen.

**Gründe.** Kein CDN bedeutet keine Übermittlung von IP-Adressen an Dritte und eine strikte Content Security Policy ohne `unsafe-eval`. 1.148 erhält laut npm-Registry weiterhin Korrekturen neben der neuesten Version 1.154. Der offizielle Wartungsplan ließ sich aus dieser Umgebung nicht abrufen und ist vor dem Produktivgang zu bestätigen.

**Folgen.** `style-src 'unsafe-inline'` bleibt nötig, weil OpenUI5 Inline-Styles setzt. Das Paket ist rund 100 MB groß, geladen werden nur benötigte Teile.
