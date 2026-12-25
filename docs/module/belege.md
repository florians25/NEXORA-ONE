# Briefpapier und gedruckte Belege

Alle Belege entstehen mit demselben Formularbaukasten (`apps/api/src/modules/form.ts`): Angebot, Kostenvoranschlag, Auftragsbestätigung, Rechnung, Mahnung, Bestellung, Lieferschein, Rücknahmeschein, Annahmebeleg, Reparatur- und Wartungsbericht, Leistungsnachweis, Statusbericht, Übergabe- und Inventurprotokoll, Inventarbericht, Verfahrensdokumentation und Datenschutzvorlagen. Auswertungen im Controlling und Geräteetiketten haben eigene Formate.

## Aufbau

- **Kopf:** Firma, Kontakt, Logo und Linie in der Hausfarbe. Anschriftfeld, Rücksendeangabe, Informationsblock, Falz- und Lochmarken sind an DIN 5008 Form B ausgerichtet; Maße aus Sekundärquellen, nicht an der Norm selbst geprüft.
- **Tabelle:** Kopf auf jeder Seite wiederholt; bei Geldbeträgen Übertrag am Seitenende und am Anfang der Folgeseite. Nicht gewählte Optionen zählen nicht mit.
- **Summenblock, Bedingungen, Unterschriftsfelder** (Angebot, Kostenvoranschlag, Lieferschein, Annahmebeleg; abschaltbar).
- **Fuß:** Anschrift, Kontakt und Steuerangaben, Registerangaben, Bank. Folgeseiten tragen Belegart, Nummer und Seitenzahl.
- **Schrift:** IBM Plex Sans (SIL Open Font License, `apps/api/assets/fonts`), eingebettet. Zeichen, die dort fehlen, setzt DejaVu Sans.

Entwürfe tragen einen Vermerk auf jeder Seite.

## Einstellen

*Verwaltung → Firmendaten → Briefpapier und Belege*: Logo (PNG oder JPEG in RGB, höchstens 1 MB), Hausfarbe, Marken, Unterschriftsfelder und ein Musterbeleg. Lesen mit `tenant.read`, ändern mit `tenant.write` und ETag.

Woher die übrigen Angaben kommen: Firma und Steuer aus den Firmendaten, Bank, Ansprechpartner und Registerangaben aus *Finanzen → Einstellungen*. Welche Pflichtangaben auf Geschäftsbriefen stehen müssen, hängt von der Rechtsform ab (für die GmbH § 35a GmbHG); die Anwendung prüft das nicht.

## Daten und Regeln

Tabelle `letterhead` (0035), eine Zeile je Mandant; ohne Zeile gelten Vorgaben. Das Logo wird vor dem Speichern probeweise gedruckt. Im Änderungsprotokoll steht nur seine Prüfsumme. Änderungen wirken auf neue Belege; festgeschriebene liegen als Datei vor und bleiben unverändert.

## Geprüft

`apps/api/test/letterhead.test.ts` und ein Ablauf im Browser. Am 25.12.2026 nahm veraPDF 1.28.2 (PDF/A-3b) 15 Beispiele aus 13 Belegarten an. Nicht geprüft: Ausdruck auf Papier und Sitz im Fensterumschlag.
