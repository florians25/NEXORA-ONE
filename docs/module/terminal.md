# Modul DOS-Programm

Nexora One im Aussehen alter ERP-Programme: blauer Hintergrund, weißer Text, ganz mit der Tastatur. Es nutzt dieselbe Schnittstelle, dieselben Rechte und dieselben Regeln wie die Weboberfläche und speichert selbst keine Fachdaten. **Unter Windows sind der Start bis zur Anmeldung und der direkte Druck über den PDF-Drucker von Windows geprüft, ein echter Drucker mit Papier noch nicht**; alles Übrige ist geprüft unter Linux und gegen einen Ersatzdrucker im Netz.

## Starten

```
nexora-dos.exe nexora.meine-firma.de     beim ersten Mal, die Adresse merkt sich das Programm
nexora-dos.exe --kasse                   nach der Anmeldung gleich in die Kasse
nexora-dos.exe --anzeige                 Kundenanzeige für den zweiten Bildschirm
```

- Aus den Quellen: `node apps/terminal/src/main.ts http://localhost:3000`, unter Linux und macOS im Terminal, mit `--fenster` im eigenen Fenster.
- **Eigenes Fenster:** Unter Windows öffnet die EXE kein Terminal und keine Konsole, sondern ein Programmfenster. Gezeigt wird es über Microsoft Edge (gehört zu Windows 10 und 11), ersatzweise Chrome, ohne Adresszeile und Reiter und mit eigenem, leerem Profil in `%LOCALAPPDATA%\Nexora\Fenster`. Fehlt beides, erscheint es im gewöhnlichen Browser. Die Seite kommt aus dem Programm selbst, ist nur auf diesem Rechner erreichbar, und ihre Adresse gilt einmal. Das X am Fenster meldet ab und beendet das Programm.
- **Schriftgröße:** passend zum Fenster, Ziel 112 × 34 Zeichen, mindestens 80 × 25. Alt mit Plus und Minus ändert sie, Alt+0 setzt zurück, Menü 94 wählt fest; die Wahl bleibt gemerkt.
- Die Anmeldung steht in jeder Größe mittig und nennt Arbeitsplatz, Server, Datum und Uhrzeit mit Sekunden.
- **Stand:** Darüber steht, wann die EXE gebaut wurde. Fehlt die Zeile, ist es eine Fassung von vor dem 31.12.2026.
- Gemerkt werden Adresse, letzte E-Mail, Drucker und Favoriten in `%APPDATA%\Nexora\terminal.json`, nie Passwort oder PIN.
- **F11** sperrt. Mit eigener PIN (Menü 91) geht es in Sekunden weiter, und eine zweite Person kann sich daneben anmelden. Fünf falsche Eingaben beenden die Sitzung. Die offenen Fenster bleiben je Person erhalten. Von selbst sperrt das Programm nur nach 10 Minuten im Hauptmenü (`lockAfter`); solange eine Maske, Liste oder ein Verkauf offen ist, bleibt es offen. Läuft die Sitzung am Server ab (8 Stunden ohne Anfrage, höchstens 7 Tage), fragt es nur nach dem Passwort und macht an derselben Stelle weiter.
- **Kostenvoranschlag annehmen:** in der Reparatur mit F3; im Verkauf mit F3, sobald er versendet ist, und mit F6 schon aus dem Entwurf (F10 schreibt ihn dabei fest). Im Verkauf entsteht mit der Zusage gleich der Kundenauftrag. In der Reparatur steht unter „Teile & Arbeit“ der Voranschlag neben dem Stand; F7 nennt die noch freie Zeit und warnt, wenn mehr gebucht ist, F9 „Voranschlag abrechnen“ stellt um. Bei der Geräteannahme steht „Freigabe bis EUR netto“: bis zu diesem Betrag wird ohne Rückfrage repariert, und ein Voranschlag bis zu diesem Betrag gilt sofort als angenommen. „Vor-Ort-Termin“ in der Reparatur legt den Serviceauftrag für den Einsatz beim Kunden an. Bei Garantie, Vertrag und Kulanz nimmt der Voranschlag mit F5 freie Positionen ohne Artikel auf, immer mit Preis 0.

## Umfang

| Bereich | Möglich |
| --- | --- |
| Service | Tickets, Materialanforderungen vom Bedarf bis zur Übergabe, Serviceaufträge mit Zeiten und Material, Einsatzplan, Anrufe, Rückrufe, Tagesübersicht |
| Kunden | Partner, Verträge (ansehen), Projekte, Wissen, Änderungen |
| Werkstatt | Geräteannahme, Diagnose, Kostenvoranschlag, Prüfungen, Abholung, Geräte, Reklamationen |
| Verkauf | Angebote, Aufträge, Lieferungen mit Kommissionieren und Rückgabe, Auftrag noch einmal anlegen |
| Kasse | Barverkauf, freie Positionen, Rabatte, Parken, Storno, Rückgabe, Gutscheine, Kaufzettel, Abholscheine, Kundenbestellungen mit Anzahlung, Artikelauskunft, Ladenpreise, Aktionen mit Angebotsbericht (`AN`), Scanliste mit PLU und Strichcode (`SL`), Coupons und Werbetexte für den Bon (`CP`), Kaufnachweis, Zählprotokoll, Abschluss, Barverkauf auf A4 |
| Lager, Einkauf | Artikel anlegen, ändern und kopieren, Konditionen der Lieferanten, Bestand, Wareneingang mit Seriennummern, Umlagern, Verlust, Inventur, Bestellungen, Bestellvorschläge, Lieferantenanfragen, Rahmenverträge |
| Finanzen | Rechnungen, Zahlungen, offene Posten, Eingangsrechnungen, Mahnläufe (ansehen, Vorschlag) |

Einrichtung und Auswertungen bleiben der Weboberfläche vorbehalten. Dokumente lassen sich suchen und als PDF öffnen.

**Kürzel.** Jeder Menüpunkt hat zwei Buchstaben: `RP` öffnet die Reparaturen, `RP 7000003` den Vorgang, `?` zeigt alle. `/` öffnet in jeder Maske die Sprungzeile, danach geht es an derselben Stelle weiter. `B` zeigt in einem Vorgang den Belegfluss.

**Felder.** F1 erklärt das Feld, F3 holt die letzte Eingabe. Zahlenfelder rechnen (`3*12,50`, `100+19%`), Datumsfelder verstehen `h`, `m`, `mo`, `+7` und `u`.

**Kasse ohne Maske.** In der Eingabezeile: `3*412001` drei Stück, `12,50 Text` freie Position, `?Name` Auskunft, `#` Warengruppen. Für die markierte Position: `+` und `-`, `*5` Menge, `10%` Rabatt. `50` und F10 nimmt 50 EUR als gegeben. Strichcodes von Kaufzettel, Abholschein, Auftrag, Gutschein und Bon öffnen den Vorgang. Der Verkäuferplatz (Menü 43) erfasst genauso und druckt am Ende den Kaufzettel.

**Artikel.** Menü 56 oder F2 in der Artikelliste. Ist eine Nummer beim Erfassen unbekannt, fragt das Programm, legt den Artikel an und übernimmt ihn in den Beleg; aus einer Bestellung heraus steht der Lieferant schon da. Seriennummern, Mindestbestand und Lieferant stehen in derselben Maske. Pakete (Stücklisten) entstehen nur in der Weboberfläche.

**Reklamationen.** Menü 25 oder `R` im Beleg: Lieferung, Wareneingang, Rechnung, Seriennummer; über F9 bei Auftrag, Bestellung, Reparatur, Ticket, Partner und Artikel. Mehrere Positionen auf einmal gehen. F2 führt immer den nächsten Schritt aus (annehmen, entscheiden, an den Lieferanten reklamieren, Ersatz bestellen, ausliefern), `N` bestellt den Ersatz neu. Die Rechnung nennt ihren Auftrag nicht mit Kennung; von dort zeigt die Auswahl deshalb alle reklamierbare Ware des Kunden.

**Nachbestellen.** `N` im Artikel, in der Bestellung, im Auftrag und in der Reklamation, F8 in der Artikelliste und bei erledigten Bestellvorschlägen. Vorgeschlagen ist, was bis zum Zielbestand fehlt. Nimmt ein Kunde einen Voranschlag an oder ist ein Auftrag erfasst, meldet das Programm fehlende Teile und bestellt sie auf Wunsch gleich.

**Suchen und scannen.** Das Hauptmenü steht ab 112 × 34 Zeichen ganz auf einer Seite; nur mit sehr großer Schrift blättert F8. Eine Menünummer führt zur Liste. Eine gescannte Beleg-, Serien- oder Artikelnummer öffnet den Vorgang sofort, ebenso in jeder Liste (siebenstellige Nummern) und über Umschalt+F3. Alles andere wird gesucht. Hat ein Beleg hier keine Maske, nennt das Programm ihn und verweist auf die Weboberfläche.

**Tasten.** Die unterste Zeile zeigt, was im Fenster geht; F1 im Hauptmenü erklärt den Rest. Die wichtigsten: Enter weiter, F4 Auswahl, F10 speichern, F12 drucken, Esc zurück, Strg+K springen.

**Tickets und Reparaturen.** Die Geräteannahme legt Privatpersonen und Firmen neu an und entscheidet nach Einstellung über das Ticket. `F9` in der Reparatur ordnet ein offenes Ticket zu; beim Lösen eines Tickets nennt das Programm offene Reparaturen und Aufträge.

**Gerät suchen** steht in Geräteannahme, Ticket, Serviceauftrag und Materialanforderung. `F5` springt aus jedem Feld dorthin, dann tippen oder scannen und Enter; nochmals `F5` zeigt alle. Gesucht wird über alle Kunden nach Seriennummer, Gerätenummer, Name, Modell oder Kunde. Kunde und, bei der Annahme, Bezeichnung, Hersteller, Modell und Seriennummer kommen mit. Ein anderer Kunde entfernt das Gerät wieder. Ausgemusterte, entsorgte und verlorene Geräte erscheinen nicht.

**Materialanforderung** (Menü 9 „Materialbedarf“ und 10 „Material anfordern“, Kürzel MF und MN): Kunde und Gerät wählen, dann Artikelnummer, Enter, Menge, Enter. Was keine Nummer hat, bleibt freier Text und bekommt seinen Artikel später mit Enter auf der Position. Am Ticket zeigt jede Zeile ihren Stand, und F10 führt den nächsten Schritt aus: Besorgen, Bestellen, Wareneingang, Übergeben, Ticket lösen. Steht mehr als eines an, liegt der Rest hinter F9. An jedem anderen Ticket ergänzt F9 „Material anfordern“ Positionen.

**Alle anderen Belege** haben denselben Aufbau: Angebot, Kundenauftrag, Rechnung, Eingangsrechnung, Bestellung, Anlieferung, Wareneingang, Lieferung, Reklamation, Serviceauftrag, Geschäftspartner, Artikel, Seriennummer, Gerät, Vertrag, Projekt, Änderung, Lieferantenanfrage, Rahmenvertrag, Mahnlauf, Kassenbeleg und Kassenbericht. Oben stehen zwei bis vier Gruppen mit festen Feldern, darunter der nächste Schritt mit seiner Taste, und die Summen je Steuersatz. Termine nennen die Tage bis zur Frist, überschrittene stehen rot. Positionen und andere Tabellen haben einen eigenen Reiter (Taste 2 oder Enter), selten gebrauchte Angaben stehen unter „Weiteres“. Die erste Seite passt damit ohne Blättern auf den Schirm; in kleinen Fenstern entfallen erst leere Felder, dann Leerzeilen. Der Reiter „Vorgänge“ zeigt die verbundenen Belege; Enter öffnet sie.

**Maske von Ticket und Reparatur:** Die Übersicht ist eine feste Maske: vier Gruppen ohne Rahmen, jede Angabe am selben Platz, auch wenn sie leer ist. Reparatur: Kunde, Gerät, Auftrag, Abrechnung, darunter der nächste Schritt mit seiner Taste, Fehler und Diagnose; die Positionen mit Teilestatus und Summe stehen im zweiten Reiter, Lagerplatz und Kostenstelle unter „Weiteres“. Ticket: Kunde, Vorgang, Termine mit Reaktions- und Lösungsfrist, Bearbeitung und Beschreibung; der Schriftverkehr steht unter „Nachrichten“. Weitere Reiter zeigen Aufgaben, Zeiten, Belege, RMA, Leihgeräte, Altteile, Abrechnung, Lagerbewegungen und das Protokoll.

**Teile einer Reparatur:** Enter auf einem Teil fragt „Verwendet“ oder „Nicht verwendet“. „Verwendet“ bucht ohne weitere Fragen, nur Einzelstücke und Chargen zeigt die Maske. „Nicht verwendet“ verlangt eine Begründung und bucht das Teil ins Ersatzteillager. F3 „Teile verwendet“ setzt alles Bereitliegende auf einmal.

**Bedarf am Serviceauftrag:** F9 „Bedarf melden“ erfasst fehlende Teile. Unter „Material & Kosten“ steht jede Meldung mit Stand, Bestellung und Person. Enter öffnet die Bestellung, bestellt sofort oder verwirft.

## Kundenanzeige

Ein Textbild in Bernstein auf Schwarz mit 40 Zeichen je Zeile, gedacht für einen kleinen zweiten Bildschirm (etwa 10 Zoll). Oben die Firma, darunter laufen die Artikel durch, unten Rabatt, Gutschein, Summe, Gegeben und Rückgeld, danach „Vielen Dank“. Ohne QR-Code.

Ist ein zweiter Bildschirm angeschlossen, öffnet sie sich dort mit der Kasse von selbst; abstellen und von Hand öffnen unter „Kasse“ → „Kundenanzeige“. Windows muss die Bildschirme **erweitern** (Windows-Taste und P), nicht duplizieren: Sonst meldet es nur einen, und das Programm sagt das. Die Tasten bleiben bei der Kasse.

Sie braucht keine Anmeldung und zeigt nie Kundendaten. Kasse und Anzeige laufen am selben Rechner unter demselben Windows-Benutzer; die Reihenfolge beim Starten ist egal. Ist die Kasse gesperrt, geschlossen oder abgestürzt, steht dort nur noch die Firma und „Diese Kasse ist geschlossen“, nach einem Absturz spätestens nach 40 Sekunden ([ADR 0011](../adr/0011-dos-programm.md)).

## Drucken

F12 druckt jede Liste und jeden Vorgang: gleich auf den Drucker, am Bildschirm oder als PDF (nach `Dokumente\Nexora`). Formulare gibt es für Angebot, Kostenvoranschlag, Auftragsbestätigung, Lieferschein, Kommissionierliste, Rechnung und Korrektur, Bestellung, Wareneingangsschein, Retourenschein, Annahmeschein (mit Abholabschnitt) und Reparaturzettel. **Serviceschein zum Ausfüllen von Hand:** an Serviceauftrag und Reparatur mit den bekannten Angaben, leer unter `VD` Vordrucke; dort liegt auch ein leerer Annahmeschein. Alle Linien bestehen aus Zeichen (`=`, `-`, `.`, `|`), PDF und Druckerausgabe haben denselben Aufbau. Firma, Titel und Belegnummer stehen groß in Schreibmaschinenschrift (Courier Prime, OFL), alle Kopfdaten rechts neben der Anschrift in einem Block, die Rechnung schließt mit einer Fußzeile aus Firma, Bank und Steuernummer. Positionen mit Zusatztext beginnen fett, der Endbetrag steht zwischen zwei ganzen Linien. Zwischen den Positionen steht eine Punktreihe. F6 in der Ansicht wechselt zwischen fünf Gestaltungen („Formular 1992“ ist die Vorgabe) und merkt sie sich.

- **Zahlungsbedingungen**: je Bedingung eine Zeile, zuerst Skonto. Nach einer Teilzahlung nennt die Rechnung den Rest und kein Skonto mehr.
- **Barverkauf A4**: F12 im Kassenbeleg. Der Beleg bleibt der Bon; das Blatt nennt dessen Nummer und Prüfwert.
- **Strichcode** (Code 128) mit der Belegnummer oben rechts, auf der Kommissionierliste zusätzlich je Position: GTIN, sonst Artikelnummer.
- **Fensterkuvert**: Die Anschrift liegt im Fenster nach DIN 5008 Form B, mit Falz- und Lochmarke. Zugesichert ist das nur im PDF bei Druck in Originalgröße. Am Nadeldrucker hängt es davon ab, wie das Papier eingelegt ist (Druckbeginn 25 mm von links); Falzmarken druckt er nicht.
- **ZUGFeRD**: Das PDF einer festgeschriebenen Rechnung enthält dieselbe XML-Datei wie das Original auf dem Server und ist als PDF/A-3b aufgebaut. Entwürfe und Rechnungen ohne diese XML tragen sie nicht und behaupten es auch nicht. veraPDF 1.28.2 bestätigt PDF/A-3b, die XML ist Byte für Byte gleich. An Kunden geht per E-Mail weiter das Original vom Server; der DOS-Ausdruck heißt deshalb „Zweitausdruck“.
- **Drucker**: jeder in Windows eingerichtete, ob USB, Netz oder WLAN. „Drucken“ schickt das Blatt ohne PDF-Datei und ohne Anzeigeprogramm dorthin, Aufbau und Maße wie im PDF, in der Auflösung des Druckers. Ohne Auswahl gilt der Standarddrucker, Menü 92 wählt einen anderen. Das Programm zeichnet über das Druckwesen von Windows (`src/direct.ts`); die Schrift kommt als Umriss mit, kein Treiber tauscht sie aus. Sehr nah am Rand liegende Falzmarken druckt nicht jedes Gerät. Unter Linux und macOS übernimmt CUPS (`lp`).
- **Nadeldrucker** (wahlweise, Menü 92): im Netz über TCP (Anschluss 9100), ESC/P mit 24 oder 9 Nadeln, die Strichcodes als Punktgrafik. In der Einstellung „Reiner Text“ fehlen die Strichcodes.
- **Bondrucker**: in der Kasse F12, „Bondrucker“. Zur Wahl steht jeder in Windows eingerichtete Drucker (USB, Epson, Star und andere) mit 80 oder 58 mm Papier, danach auf Wunsch ein Probedruck. Er druckt im Zeichenstil alter Kassen: Sternzeilen um den Kopf, `=` und `-` als Linien, Druckkopf-Schrift (VT323, OFL), Artikelnummer in eigener Spalte, großer Endbetrag und Strichcode, ohne Logo. Hat die Kasse keinen eigenen Fußtext, steht auf Verkäufen „Vielen Dank für Ihren Einkauf!“. Der Bon läuft über den Treiber des Herstellers, das Programm braucht daher die Sprache des Druckers nicht zu kennen; das Abschneiden stellt der Treiber ein. Wahlweise ein Bondrucker im Netz mit ESC/POS (Anschluss 9100). Unter Linux und macOS gehen die Druckdaten als ESC/POS an CUPS, das passt für Epson, nicht für Star.
- **Kassenschublade** am Bondrucker: öffnet bei Barzahlung vor dem Druck und über F12, mit dem Impuls für Epson (`ESC p`) oder Star (`BEL`). Manche Star-Modelle nehmen ihn am Treiber vorbei nicht an; dort „Keine oder über den Druckertreiber“ wählen und die Schublade im Treiber einstellen.

Mit einem echten Epson- oder Star-Drucker und einer echten Schublade ist das **noch nicht geprüft**. Der automatische Ablauf druckt einen Bon unter Windows über „Microsoft Print to PDF“ und vergleicht die Lage der Balken.

Mahnungen und Dokumente gibt es nur als PDF vom Server.

## Herunterladen

Der Ablauf „DOS-Programm“ auf GitHub (Actions → Run workflow, Version eingeben) baut die EXE, startet sie auf einem echten Windows bis zur Anmeldung und legt danach das Release `dos-v…` an. Ohne den Haken „Release anlegen“ baut und prüft er nur.

## Bauen

```
npm install
npm run build:exe -w @nexora/terminal
```

Ergebnis in `apps/terminal/dist`: `nexora-dos.exe` (rund 100 MB, braucht keine Installation) und `nexora-dos` für Linux. Gebaut wird unter Linux x64. Die Laufzeit Node.js ist in `build.mjs` auf Fassung und Prüfsumme festgelegt. Die EXE ist nicht signiert; Windows SmartScreen warnt deshalb beim ersten Start.

## Tests

`apps/terminal/test`: Tasten und Eingaben, Formulare (Lage der Anschrift, Strichcodes aus den gedruckten Balken zurückgelesen, XML), dazu Abläufe gegen die echte Schnittstelle: Anmelden, Sperren, Personenwechsel, Ticket, Verkauf mit Rabatten, Kundenanzeige das Öffnen gescannter Belege, Artikel, Nachbestellen und Reklamation bis zur Ersatzbestellung.
