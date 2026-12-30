# Modul DOS-Programm

Nexora One im Aussehen alter ERP-Programme: blauer Hintergrund, weißer Text, ganz mit der Tastatur. Es nutzt dieselbe Schnittstelle, dieselben Rechte und dieselben Regeln wie die Weboberfläche und speichert selbst keine Fachdaten. **Unter Windows ist nur der Start bis zur Anmeldung geprüft, ein echter Nadel-, Bon- oder Endlosdrucker noch nicht**; alles Übrige ist geprüft unter Linux und gegen einen Ersatzdrucker im Netz.

## Starten

```
nexora-dos.exe nexora.meine-firma.de     beim ersten Mal, die Adresse merkt sich das Programm
nexora-dos.exe --kasse                   nach der Anmeldung gleich in die Kasse
nexora-dos.exe --anzeige                 Kundenanzeige für den zweiten Bildschirm
```

- Aus den Quellen: `node apps/terminal/src/main.ts http://localhost:3000`.
- Das Fenster braucht mindestens 80 × 25 Zeichen, die Schrift Consolas oder Lucida Console.
- Gemerkt werden Adresse, letzte E-Mail, Drucker und Favoriten in `%APPDATA%\Nexora\terminal.json`, nie Passwort oder PIN.
- **F11** sperrt. Mit eigener PIN (Menü 91) geht es in Sekunden weiter, und eine zweite Person kann sich daneben anmelden. Fünf falsche Eingaben beenden die Sitzung. Die offenen Fenster bleiben je Person erhalten.

## Umfang

| Bereich | Möglich |
| --- | --- |
| Service | Tickets, Serviceaufträge mit Zeiten und Material, Einsatzplan, Anrufe, Rückrufe, Tagesübersicht |
| Kunden | Partner, Verträge (ansehen), Projekte, Wissen, Änderungen |
| Werkstatt | Geräteannahme, Diagnose, Kostenvoranschlag, Prüfungen, Abholung, Geräte, Reklamationen |
| Verkauf | Angebote, Aufträge, Lieferungen mit Kommissionieren und Rückgabe |
| Kasse | Barverkauf, freie Positionen, Rabatt je Position und auf den Bon, Parken, Storno, Rückgabe, Kassenabschluss |
| Lager, Einkauf | Bestand, Wareneingang mit Seriennummern, Umlagern, Verlust, Inventur, Bestellungen |
| Finanzen | Rechnungen, Zahlungen, offene Posten, Eingangsrechnungen |

Einrichtung, Auswertungen, Rahmenverträge, Lieferantenanfragen, Mahnläufe und Dokumente bleiben der Weboberfläche vorbehalten.

**Suchen und scannen.** Im Hauptmenü führt eine Menünummer zur Liste. Eine gescannte Beleg-, Serien- oder Artikelnummer öffnet den Vorgang sofort, ebenso in jeder Liste (siebenstellige Nummern) und über Umschalt+F3. Alles andere wird gesucht. Hat ein Beleg hier keine Maske, nennt das Programm ihn und verweist auf die Weboberfläche.

**Tasten.** Die unterste Zeile zeigt, was im Fenster geht; F1 im Hauptmenü erklärt den Rest. Die wichtigsten: Enter weiter, F4 Auswahl, F10 speichern, F12 drucken, Esc zurück, Strg+K springen.

## Kundenanzeige

Zeigt Firma, Artikel, Rabatt, Summe, Gegeben und Rückgeld, danach „Vielen Dank“, ohne QR-Code. Sie braucht keine Anmeldung und zeigt nie Kundendaten. Kasse und Anzeige laufen am selben Rechner unter demselben Windows-Benutzer; die Reihenfolge beim Starten ist egal. Ist die Kasse gesperrt, geschlossen oder abgestürzt, steht dort nur noch Firma und „Willkommen“, nach einem Absturz spätestens nach 40 Sekunden ([ADR 0011](../adr/0011-dos-programm.md)).

## Drucken

F12 druckt jede Liste und jeden Vorgang: am Bildschirm, als PDF (nach `Dokumente\Nexora`) oder auf dem Formulardrucker (Menü 92). Formulare gibt es für Angebot, Kostenvoranschlag, Auftragsbestätigung, Lieferschein, Kommissionierliste, Rechnung und Korrektur, Bestellung, Wareneingangsschein, Retourenschein, Annahmeschein und Reparaturzettel. Alle Linien bestehen aus Zeichen (`=`, `-`, `|`), PDF und Druckerausgabe haben denselben Aufbau.

- **Strichcode** (Code 128) mit der Belegnummer oben rechts, auf der Kommissionierliste zusätzlich je Position: GTIN, sonst Artikelnummer.
- **Fensterkuvert**: Die Anschrift liegt im Fenster nach DIN 5008 Form B, mit Falz- und Lochmarke. Zugesichert ist das nur im PDF bei Druck in Originalgröße. Am Nadeldrucker hängt es davon ab, wie das Papier eingelegt ist (Druckbeginn 25 mm von links); Falzmarken druckt er nicht.
- **ZUGFeRD**: Das PDF einer festgeschriebenen Rechnung enthält dieselbe XML-Datei wie das Original auf dem Server und ist als PDF/A-3b aufgebaut. Entwürfe und Rechnungen ohne diese XML tragen sie nicht und behaupten es auch nicht. veraPDF 1.28.2 bestätigt PDF/A-3b, die XML ist Byte für Byte gleich. An Kunden geht per E-Mail weiter das Original vom Server; der DOS-Ausdruck heißt deshalb „Zweitausdruck“.
- **Nadeldrucker**: im Netz über TCP (Anschluss 9100), ESC/P mit 24 oder 9 Nadeln, die Strichcodes als Punktgrafik. In der Einstellung „Reiner Text“ fehlen die Strichcodes. Drucker nur mit USB erreicht das Programm nicht, dort hilft das PDF.
- **Bondrucker**: ESC/POS im Netz, eingerichtet in der Kasse unter F12.

Mahnungen gibt es nur als PDF vom Server.

## Herunterladen

Der Ablauf „DOS-Programm“ auf GitHub (Actions → Run workflow, Version eingeben) baut die EXE, startet sie auf einem echten Windows bis zur Anmeldung und legt danach das Release `dos-v…` an. Ohne den Haken „Release anlegen“ baut und prüft er nur.

## Bauen

```
npm install
npm run build:exe -w @nexora/terminal
```

Ergebnis in `apps/terminal/dist`: `nexora-dos.exe` (rund 100 MB, braucht keine Installation) und `nexora-dos` für Linux. Gebaut wird unter Linux x64. Die Laufzeit Node.js ist in `build.mjs` auf Fassung und Prüfsumme festgelegt. Die EXE ist nicht signiert; Windows SmartScreen warnt deshalb beim ersten Start.

## Tests

`apps/terminal/test`: Tasten und Eingaben, Formulare (Lage der Anschrift, Strichcodes aus den gedruckten Balken zurückgelesen, XML), dazu Abläufe gegen die echte Schnittstelle: Anmelden, Sperren, Personenwechsel, Ticket, Verkauf mit Rabatten, Kundenanzeige und das Öffnen gescannter Belege.
