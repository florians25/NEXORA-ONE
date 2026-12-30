# Briefpapier und gedruckte Belege

Alle Belege entstehen mit demselben Formularbaukasten (`apps/api/src/modules/form.ts`): Angebot, Kostenvoranschlag, Auftragsbestätigung, Rechnung, Mahnung, Bestellung, Lieferschein, Rücknahmeschein, Annahmebeleg, Reparatur- und Wartungsbericht, Leistungsnachweis, Statusbericht, Übergabe- und Inventurprotokoll, Inventarbericht, Verfahrensdokumentation und Datenschutzvorlagen. Auswertungen im Controlling und Geräteetiketten haben eigene Formate.

## Aufbau

- **Kopf:** Logo links, Firma und Kontakt rechts, grauer Informationskasten mit Nummer, Datum, Kundennummer, Bearbeiter und Seite. Anschriftfeld, Rücksendeangabe, Informationsblock, Falz- und Lochmarken sind an DIN 5008 Form B ausgerichtet; Maße aus Sekundärquellen, nicht an der Norm selbst geprüft.
- **Tabelle:** Kopf auf jeder Seite wiederholt; bei Geldbeträgen Übertrag am Seitenende und am Anfang der Folgeseite. Nicht gewählte Optionen zählen nicht mit.
- **Summenblock, Bedingungen, Unterschriftsfelder** (Angebot, Kostenvoranschlag, Lieferschein, Annahmebeleg; abschaltbar).
- **Rand:** Belegnummer als Strichcode (Code 128).
- **Fuß:** vier Spalten mit Balken in der Hausfarbe: Anschrift, Kontakt, Steuerangaben, Bank. Folgeseiten tragen Belegart, Nummer und Seitenzahl.
- **Schrift:** Liberation Sans (SIL Open Font License, `apps/api/assets/fonts`), eingebettet. Zeichen, die dort fehlen, setzt DejaVu Sans.

Entwürfe tragen einen Vermerk auf jeder Seite.

## Einstellen

*Verwaltung → Firmendaten → Briefpapier und Belege*: Logo (PNG oder JPEG in RGB, höchstens 1 MB), Hausfarbe, Marken, Unterschriftsfelder und ein Musterbeleg. Lesen mit `tenant.read`, ändern mit `tenant.write` und ETag.

Woher die übrigen Angaben kommen: Firma und Steuer aus den Firmendaten, Bank, Ansprechpartner und Registerangaben aus *Finanzen → Einstellungen*. Welche Pflichtangaben auf Geschäftsbriefen stehen müssen, hängt von der Rechtsform ab (für die GmbH § 35a GmbHG); die Anwendung prüft das nicht.

## Daten und Regeln

Tabelle `letterhead` (0035, Telefax und Internetseite 0045), eine Zeile je Mandant; ohne Zeile gelten Vorgaben. Das Logo wird vor dem Speichern probeweise gedruckt. Im Änderungsprotokoll steht nur seine Prüfsumme. Änderungen wirken auf neue Belege; festgeschriebene liegen als Datei vor und bleiben unverändert.

## Eigene Texte je Belegart

*Firmendaten → Texte auf Belegen* (Tabelle `paper_text`, 0065). Bei Angebot, Kostenvoranschlag und Auftragsbestätigung aus dem Vertrieb sind Einleitung und Schlusstext eine Vorgabe: Neue Belege übernehmen sie, am einzelnen Beleg bleiben sie änderbar. Lieferschein, Rücknahmeschein, Bestellung, Lieferantenanfrage, Annahmebeleg, Kostenvoranschlag der Werkstatt, Reparaturbericht und Wartungsprotokoll drucken den Schlusstext nach den festen Hinweisen. Vorgeschriebene Angaben lassen sich damit weder ersetzen noch entfernen. Rechnungstexte stehen in den Finanz-Einstellungen.

Der Aufbau der Formulare ist bewusst fest; einen freien Vorlagen-Editor gibt es nicht. Für den Inhalt eigener Texte prüft das System nichts rechtlich.

## Geprüft

`apps/api/test/letterhead.test.ts` und ein Ablauf im Browser. Am 25.12.2026 nahm veraPDF 1.28.2 (PDF/A-3b) 15 Beispiele aus 13 Belegarten an, am 26.12.2026 im neuen Aufbau fünf Beispiele samt ZUGFeRD. Nicht geprüft: Ausdruck auf Papier und Sitz im Fensterumschlag.

## Unterschrift

Für Angebote und Kostenvoranschläge aus Vertrieb und Werkstatt (`modules/signing.ts`):

| Weg | Ablauf |
| --- | --- |
| Vor Ort | *Unterschrift einholen → Hier unterschreiben lassen*, oder in der iPhone-App an der Reparatur. Optionen sind wählbar, der Endbetrag rechnet mit. |
| Aus der Ferne | *Link zum Unterschreiben*: Der Empfänger öffnet `/portal/#/sign/…` ohne Anmeldung, sieht Positionen und PDF, unterschreibt oder lehnt ab. |
| Portal | Annahme mit freiwilliger Unterschrift |

- **Bindung:** Die Unterschrift gilt für genau das PDF mit der gezeigten SHA-256-Prüfsumme. Eine neue Fassung macht den Link unbrauchbar.
- **Unterschriebene Fassung:** das ursprüngliche PDF mit eingesetzter Unterschrift und einer Nachweisseite (Name, Weg, Zeitpunkt, Prüfsumme). Sie ist unveränderlich.
- **Link:** Er erscheint nur einmal, gespeichert ist allein seine Prüfsumme. Er gilt bis zum Ablauf des Angebots; ein neuer Link macht den alten ungültig, Zurückziehen geht jederzeit. Das Geheimnis verschwindet nach dem Öffnen aus der Adresszeile. Wer den Link hat, kann unterschreiben.
- **E-Mail:** nur mit eingerichtetem und freigegebenem Versand; sonst den Link kopieren.
- **Privatkunden** nehmen Kostenvoranschläge angemeldet im Portal an; die Schaltfläche heißt „Zahlungspflichtig beauftragen“, ein Hinweis nennt das Widerrufsrecht (Weisung des Betreibers vom 30.12.2026, rechtlich ungeprüft). Die Widerrufsbelehrung stellt der Betrieb selbst bereit. Angebote und der persönliche Link bleiben gesperrt (409 `CONSUMER_ONLINE`).
- **Rechtlich** ist das eine einfache elektronische Signatur, keine fortgeschrittene oder qualifizierte. Wo das Gesetz Schriftform verlangt, reicht sie nicht. Eine rechtliche Prüfung steht aus.
