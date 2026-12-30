# ADR 0011: Programm im DOS-Stil als eigene EXE

Status: angenommen, 2026-12-30 · ergänzt [ADR 0010](0010-kasse-mit-cloud-tse.md)

**Entscheidung.** `apps/terminal` ist ein Textprogramm in TypeScript, das nur die vorhandene Schnittstelle nutzt. Es wird mit der Laufzeit Node.js zu einer Datei für Windows verpackt.

**Gründe.** Auftrag des Betreibers: Bedienung und Ausdrucke wie bei früheren ERP-Programmen, mit F-Tasten und schneller Anmeldung an der Kasse.

**Umsetzung.**
- Keine eigene Fachlogik: Preise, Rabatte, Steuer, Bestand und Rechte rechnet und prüft der Server.
- Bildschirm und Tasten über Steuerzeichen der Konsole, ohne Fremdpaket.
- Verpackt mit `node --build-sea`. Fassung und Prüfsumme der Laufzeit stehen fest in `build.mjs`.
- Die Kundenanzeige liest eine Datei im Benutzerordner, die nur dieser Benutzer lesen darf. Sie enthält nie Kundendaten.
- Ein eigener kleiner PDF-Schreiber setzt dieselben Zeichenzeilen wie der Nadeldrucker, bettet die Schrift ein und schreibt PDF/A-3b mit der XML vom Server.
- Schrift und Fenster stellt ein fester PowerShell-Aufruf mit kleinem C#-Teil (`SetCurrentConsoleFontEx`); nur Zahlen gehen hinein. Im Windows Terminal wirkt er nicht, deshalb startet die EXE dort einmal neu über `conhost.exe`.

**Verworfen.** Kundenanzeige über einen lokalen Netzanschluss: offener Port, Frage der Firewall, feste Startreihenfolge. Belege im DOS-Stil vom Server: Die Zeichenausgabe für den Nadeldrucker entsteht ohnehin hier, zwei Aufbauten liefen auseinander. Electron: ein Browser für eine Textoberfläche.

**Folgen.** Die Datei ist rund 100 MB groß und nicht signiert. Updates der Laufzeit brauchen einen neuen Bau. Gebaut wird unter Linux; vor der ersten Auslieferung ist ein Test unter Windows nötig.
