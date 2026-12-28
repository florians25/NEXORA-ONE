# ADR 0009: Kundenportal als eigener Dienst

Status: angenommen, 2026-12-28 · ergänzt [ADR 0001](0001-modularer-monolith.md)

**Entscheidung.** Auf Wunsch (`PORTAL_URL`) läuft das Kundenportal als eigener Container mit eigener Adresse und eigenem Port. Er liefert die Seiten aus und reicht freigegebene API-Aufrufe an die Anwendung weiter. Zugang zu Datenbank, Schlüsseln und Dateien hat er nicht.

**Gründe.** Auftrag des Betreibers. Von außen erreichbar ist damit nur, was Kunden brauchen; die interne Anwendung kann im Firmennetz bleiben. Eine Lücke im Portaldienst öffnet weder Datenbank noch interne Schnittstellen.

**Umsetzung.**
- `apps/api/src/portal/routes.ts` ist die Freigabeliste (Methode und Pfad). Alles andere ergibt 404, auch `$batch` und verschlüsselte Pfade.
- Die Anwendung öffnet eine zweite Instanz auf Port 3001, die nur der Portaldienst erreicht: eigene Herkunft, eigenes Cookie, nur Kundenzugänge. Am Hauptport gelten dann nur Zugänge des Teams.
- Weitergereicht werden nur benötigte Kopfzeilen. `Authorization` fehlt: App-Zugänge gelten dort nicht.
- Rechte und Row Level Security prüft weiterhin allein die Anwendung. Die Liste ist eine zusätzliche Schranke.

**Verworfen.** Eigener Dienst mit eigener Datenanbindung: doppelte Rechteprüfung, mehr Angriffsfläche. Reine Pfadsperre im Reverse Proxy: hängt an der Einrichtung beim Betreiber und ist nicht testbar.

**Folgen.** Ein neuer Aufruf im Portal braucht einen Eintrag in der Liste. Fehlt er, scheitern `portal-gateway.test.ts` oder jeder Browsertest, der ihn auslöst. Ohne `PORTAL_URL` bleibt alles wie bisher unter `/portal/`.
