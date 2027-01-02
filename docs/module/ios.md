# Modul iOS- und iPadOS-App

Native App für den Außendienst mit SwiftUI, ohne WebView und ohne fremde Bibliotheken. Code: `apps/ios`, Schnittstelle `apps/api/src/modules/mobile/`, Migration `0023_mobile.sql`.

## Stand

| Teil | Stand |
| --- | --- |
| Schnittstelle `modules/mobile` | gebaut und getestet |
| Kern `apps/ios/Core` (Anmeldung, Speicher, Warteschlange, Konflikte, Timer, Zustand der Oberfläche) | unter Linux (Swift 6.2) und macOS getestet, unter Linux auch gegen das laufende API |
| Oberfläche `apps/ios/NexoraOne` | mit Xcode auf einem GitHub-Mac gebaut, läuft im iPhone-Simulator |
| Unit- und UI-Tests der App, Workflow `ios.yml` | alle sechs App-Gruppen und der Kern bestanden am 28.12.2026 ([Lauf](https://github.com/florians25/NEXORA-ONE/actions/runs/52379258642)) |
| Signatur, Gerät, TestFlight, App Store | nicht begonnen; braucht Mac und Apple-Entwicklerkonto |
| Mitteilungen über Apple | gegen einen eigenen HTTP/2-Server getestet, **nicht mit Apple** |

Auf einem echten Gerät lief die App noch nicht.

## Umfang

| Bereich | Was die App vorsieht |
| --- | --- |
| Laden | Arbeitsplatz am Tresen: auf dem iPad in voller Breite ein eigener Reiter mit zwei Spalten, auf dem iPhone und in schmalen Fenstern einspaltig unter „Teile“. Suche nach Name, Telefon, Nummer oder Code; abholbereite, heute angenommene und übrige offene Reparaturen; Kunde mit offenen Vorgängen; Gerät annehmen (danach Annahmebeleg und Etikett), abholen mit Unterschrift, verkaufen, Anliegen aufnehmen |
| Heute | Karte mit der Route des Tages und nummerierten Halten, Zahl der Einsätze und Kilometer, nächster Einsatz mit „Anfahrt starten“ (beginnt die Fahrtzeit und öffnet Apple Karten) und Anruf, darunter „Danach“ mit den übrigen Einsätzen. Weiter unten offene Aufträge, dringende und alle Tickets, Arbeitszeit stempeln (auch ohne Verbindung), Route über alle Halte (ab iOS 18.4), Schnellerfassung, Fahrzeugbestand, Wissen, eigene Woche und der Stand der Übertragung |
| Auftrag (Bereich) | Kalender von gestern bis in 14 Tagen, alle eigenen Aufträge |
| Teile | Nummer eingeben oder mit dem Handscanner lesen, Lager, Kommissionierung, Werkstatt, Annahme, Laden, Inventur beim Kunden |
| Auftrag | Checkliste, Arbeits- und Fahrtzeit, Zeit nachtragen, Material mit Charge und Seriennummer, Fotos (auf Wunsch als Vorher oder Nachher im Leistungsnachweis), Fotos durchblättern und vergrößern (zwei Finger oder doppelt tippen), Geräte verknüpfen oder neu anlegen, Notizen, Auslagen, Status (beim Pausieren mit fertigen Gründen), Route in Karten, Adresse kopieren, Anruf, Meldung „unterwegs“ oder „verspätet“, Folgeauftrag |
| Kundenakte | Ansprechpartner, Standorte, offene Aufträge und Tickets, letzte Einsätze, Geräte mit Suche, Verträge, Kontingente und offene Beträge je nach Recht; nur mit Verbindung |
| Unterwegs | Bestand im eigenen Fahrzeug durchsuchen (auch ohne Netz), Wissensartikel suchen und lesen, eigene Woche mit Stunden je Tag |
| Kasse | Bezahlen im ganzen Bildschirm mit Scheinen, Ziffernblock und geteilter Zahlung; Rückgeld groß; freie Positionen, eigener Text und Preis, Positionsrabatt und Gesamtrabatt in Prozent oder Euro; Kundenanzeige auf einem zweiten Bildschirm mit QR-Code „Bon aufs Handy“; Bons parken; Artikel einzeln zurücknehmen; Bon mit Logo, Strichcode und QR-Code, per E-Mail oder als Zweitschrift; Strichcode vom Bon öffnet den Beleg; Auswertung; Sperre |
| Abschluss | „Leistung bestätigen“ auf einem Blatt: Arbeits- und Fahrtzeit, Auslagen und Material, Text der ausgeführten Arbeiten, Unterschrift mit Name, Vorschau als PDF. „Abschließen“ beendet die Zeit und den Auftrag; mit Unterschrift schreibt der Server gleich den Nachweis fest und bestätigt ihn. Das braucht Verbindung; ohne sie bleibt die Unterschrift stehen, bis es wieder geht |
| Leistungsnachweis | auch nachträglich: Vorschau, Festschreiben, Bestätigung mit Name und freiwilliger Unterschrift, Teilen als PDF, Senden per E-Mail mit Zustellstand |
| Belege | scannen mit der Dokumentkamera des Systems (findet die Ränder, entzerrt, mehrere Seiten), aus Fotos oder als PDF; Zahlweise, Zweck und Auftrag angeben, auch ohne Verbindung; „Meine Belege“ zeigt Gelesenes und Stand |
| Tickets | eigene und freie Tickets, Hinweis auf offene Reparaturen und Aufträge beim Lösen, Nachricht intern oder an den Kunden, Status, Foto, Timer |
| Schnellerfassung | Kunde, Ticket, Auftrag, Gerät |
| Scannen | eigener Knopf neben der Leiste, Kamera über den ganzen Bildschirm mit Licht. Artikel zeigen Nummer, Seriennummer, Bestand im Fahrzeug und im Lager, Garantie und mit dem Recht `product.read` den Verkaufspreis ohne Steuer. „Entnehmen“ bucht ein Stück auf den offenen Auftrag, „Zurücklegen“ nimmt entnommenes Material zurück, „Zählen“ speist die Lagerzählung, die auf dem Gerät läuft. Alle anderen Codes öffnen ihr Objekt |
| Fremdgeräte | Annahme mit neuem Kunden, Geräteakte und Ticket (automatisch nach Einstellung, immer oder nie) in einem Schritt, auch ohne Verbindung; Hinweis auf bekannte Kunden, sobald Telefon oder E-Mail eingegeben ist |
| Werkstatt | Übersicht nach Status, Annahme am Tresen, zu einem Gerät oder aus einem Ticket; Befund, Prüfungen mit Messwert, Arbeitszeit, Teile planen, auf verwendet oder mit Begründung auf nicht verwendet setzen, Fotos, nächster Schritt mit fehlenden Angaben, Übergabe mit Unterschrift, Belege als PDF |
| Serien-Scan | Lagerplatz setzen oder nächster Schritt für viele Geräte, ein Scan je Gerät |
| Kostenvoranschlag | Aus Zeit, Teilen und Kosten vorschlagen lassen, Zeilen ändern und ausstellen; an der Reparatur ansehen, vor Ort unterschreiben lassen, Link zum Unterschreiben weitergeben, unterschriebene Fassung öffnen und teilen; nur mit Verbindung. Angebote werden bewusst nur im Web, im Portal oder per Link unterschrieben |
| RMA, Altteile und Leihgeräte | An der Reparatur: Vorgang beim Hersteller anlegen und fortschreiben, Begleitschein, Gutschrift des Lieferanten verknüpfen (mit Einsicht in den Einkauf); Altteil mit Verbleib, Rücksendefrist und Pfand erfassen und abschließen; eigenes Gerät ausgeben und zurücknehmen, Leihschein; nur mit Verbindung |
| Inventur beim Kunden | Stichtagsliste je Kunde oder Standort, fortlaufend scannen, unbekannte Geräte aufnehmen, Abweichungen gezielt übernehmen, Protokoll als PDF |
| Gerätekarte | Person, Ort, Garantie, technische Angaben, Verlauf mit allen Vorgängen; Zustand ändern, ausgeben und zurücknehmen mit Unterschrift |
| Lager | Bestand und Reservierungen, Umlagern, Seriennummer mit Bewegungen, Lagerinventur auf Wunsch ohne Sollmengen |
| Übertragung | Stand, wartende Vorgänge, Konflikte und Ablehnungen mit Entscheidung |
| Profil | App-Sperre, Mitteilungen, Karte auf der Startseite, eigene Belege, Übertragung, Abmelden |

## Schnittstelle

Zugriff nur mit Bearer-Token der App-Anmeldung (siehe [Sicherheit](sicherheit.md)) oder interner Sitzung, Recht `order.internal`, Funktionsschalter `mobile_app`.

| Weg | Zweck |
| --- | --- |
| `GET /api/v1/mobile/snapshot` | Arbeitsstand zum Lesen ohne Verbindung: eigene Aufträge und Tickets, bis zu 80 offene Reparaturen, Kunden (Kontaktdaten nur zu laufenden Vorgängen); `ETag`/304; `x-server-time` |
| `GET /api/v1/mobile/stock` | Bestand zum Nachschlagen: Artikel, Mengen je Ort, Seriennummern; ohne Preise; Recht `stock.read` |
| `POST /api/v1/mobile/operations` | ein vorgemerkter Vorgang, genau einmal |
| `POST /api/v1/mobile/receipts` | Beleg einreichen, je `operationId` genau einmal; verlangt nur `receipt.submit`, nicht den Zugriff auf Finanzen |
| `POST /api/v1/mobile/photos` | Foto an Auftrag (internes Dokument), Ticket oder Reparatur (ohne Angabe intern) |
| `POST /api/v1/mobile/counter-sales/preview` | Verkauf durchrechnen, ohne zu speichern; Recht `invoice.write` |
| `POST /api/v1/mobile/counter-sales` | Verkauf genau einmal buchen; dazu `stock.write` für Lagerware, `invoice.issue` zum Ausstellen |
| `POST /api/v1/mobile/counter-tickets` | neuer Kunde und sein Anliegen in einem Schritt; Rechte `ticket.create` und `partner.walkin` |
| `GET /api/v1/mobile/customers/{id}` | Kundenakte; Recht `partner.read`, Tickets, Geräte, Verträge und Beträge nur mit deren Leserecht |
| `PUT`, `DELETE /api/v1/mobile/push-device` | Gerät für Mitteilungen an- und abmelden |

Zeiten (`/time/operations`, `/time-entries`) und Material (`/service-orders/{id}/material`), Teile einer Reparatur (`/repair-parts/{id}/issue`) und Umlagerungen (`/stock/postings`) trugen schon eine Vorgangs-UUID; die App nutzt sie unverändert.

**Datenmodell:** `mobile_operation` (Vorgang, Prüfsumme des Inhalts, Kennungen des Ergebnisses; unveränderlich) und `push_device` (Adresse je verbundener App; verschwindet mit ihr). Beide mit `tenant_id`, Row Level Security auf die eigene Person, zusammengesetzten Fremdschlüsseln und Audit. Adresse und Inhalt stehen nicht im Protokoll.

## Entscheidungen

- **Jeder Vorgang ist wiederholbar.** Die UUID entsteht einmal auf dem Gerät. Gleicher Inhalt wirkt einmal, anderer Inhalt führt zu 409. Ein fehlgeschlagener Vorgang hinterlässt nichts.
- **Kein stilles Überschreiben.** Jede Änderung nennt den gesehenen Stand; `*` lehnt der Server ab. Bei 412 vergleicht die App genau die geänderten Felder: Sind sie unverändert, geht der Vorgang mit neuem Stand hinaus. Sonst entscheidet die Person zwischen vorher, Server und eigener Eingabe. Notizen werden angehängt.
- **Zeitpunkte bleiben roh.** Offline erfasste Timer behalten den Zeitpunkt des Geräts. Der Server lehnt Zukunft (über zwei Minuten), mehr als 31 Tage alte Zeiten und Überschneidungen ab. Die App warnt bei falscher Uhr, korrigiert aber nichts. Ein abgelehnter Timer lässt sich als manuelle Zeit nachtragen.
- **Offline angelegte Objekte** lassen sich sofort bearbeiten; die Warteschlange setzt Kennung und Stand vor dem Senden ein. Wird ein Vorgang abgelehnt, warten nur die darauf aufbauenden.
- **Stempel tragen die Uhr des Telefons.** Der Server nimmt sie bis zu 7 Tage rückwirkend an, nie in der Zukunft und nie vor dem, was die Schicht schon enthält. Wann der Stempel ankam, hält er unveränderlich fest und zeigt es an der Schicht. Ein abgelehnter Stempel steht unter „Übertragung“ und hält spätere nicht auf.
- **Die Erneuerung läuft einzeln.** Ein Erneuerungstoken gilt einmal; doppelte Vorlage trennt das Gerät.
- **Leistungsnachweis braucht Verbindung.** Das Dokument entsteht nur auf dem Server, die Bestätigung bindet sich an dessen Prüfsumme. Auch die E-Mail verschickt der Server; bricht die Verbindung ab, sendet eine Wiederholung nicht doppelt. Ist der Versand nicht eingerichtet, sagt die App das.
- **Werkstatt und Lager gehen auch ohne Verbindung.** Annahme, Befund, Prüfungen, Arbeitszeit, Teile, Fotos, Schritte, Übergabe und Umlagern laufen über dieselbe Warteschlange wie Einsätze. Der Server führt sie mit denselben Funktionen aus wie die Weboberfläche.
- **Zwei Fassungen der Regeln, eine Prüfung.** Damit die App ohne Netz sagt, welcher Schritt geht und was fehlt, stehen die Statusregeln der Reparatur auch in `RepairRules.swift`. Beide Seiten prüfen gegen dieselbe Datei `Fixtures/repair-steps.json` (neu erzeugen mit `UPDATE_FIXTURES=1`). Verbindlich bleibt der Server: Er prüft beim Übertragen erneut, eine Ablehnung steht dann unter „Übertragung“.
- **Freigabe und Bestand sind ohne Netz der letzte bekannte Stand.** Die App rechnet eigene Entnahmen ein, kennt aber weder fremde Buchungen noch die Kosten einzelner Positionen. Ob das Limit des Kunden reicht, entscheidet endgültig der Server.
- **Nach der Übergabe** steht der Reparaturbericht oben unter „Nächster Schritt“, damit er an der Theke sofort zur Hand ist.
- **Übergabe ohne Netz:** Unterschrift und Zeitpunkt entstehen auf dem Gerät, der Reparaturbericht erst beim Übertragen auf dem Server. Der Kunde bestätigt damit die Rückgabe, nicht den Wortlaut des Berichts.
- **Verkaufen nur mit Verbindung.** Preise, Steuer und Bestand rechnet allein der Server; die App zeigt seine Vorschau. Der Auftrag liegt vor dem Senden auf dem Gerät: Fehlt die Antwort, lässt er sich nur unverändert wiederholen und wird höchstens einmal gebucht, auch nach einem Neustart. Bis dahin beginnt kein neuer Verkauf.
- **Kasse** (Recht `cash.sell`): eigener Bildschirm im Laden mit Verkauf, Rechnung bezahlen, Belegen, Storno, Bargeldbewegung und Abschluss → [Modul Kasse](kasse.md). Der Bon geht über AirPrint oder direkt an einen Bondrucker im Netz (ESC/POS), dabei öffnet die Lade. Eingerichtet wird die Kasse im Browser.
- **Kassensperre:** ein Tipp verdeckt die ganze App, der angefangene Bon bleibt stehen. Entsperrt wird mit PIN (prüft der Server, nach fünf falschen Eingaben endet die Anmeldung des Geräts) oder Face ID/Touch ID; auch ein Neustart hebt sie nicht auf. Auf Wunsch sperrt die Kasse nach 1 bis 15 Minuten ohne Bedienung. Die PIN entsteht nur in der Kasse am Computer, weil der Server dafür eine frisch bestätigte Anmeldung verlangt. Ohne PIN und ohne Face ID/Touch ID wird nicht gesperrt.
- **Rabatt:** Der Gesamtrabatt gehört zum Bon, nicht zu den Zeilen, und kommt zu den Positionsrabatten dazu. Beträge gelten mit Steuer für die ganze Position. Gerechnet wird nur auf dem Server; weil Belege von netto rechnen, kann die Summe um einen Cent abweichen.
- **Kundenanzeige:** Ein Bildschirm an USB-C, HDMI oder AirPlay zeigt bei geöffneter Kasse Firmenname, Artikel, Rabatt und Summe, nach dem Bezahlen Rückgeld und QR-Code. Nie Kunde oder Seriennummer; Einlagen und Entnahmen erscheinen nicht; gesperrt bleibt nur der Firmenname. Außerhalb der Kasse spiegelt das iPad wie gewohnt. Ohne zweiten Bildschirm zeigt „Kunden zeigen“ dieselbe Seite auf dem iPad. Fehlt der Link (an der Kasse abgeschaltet, kein Netz), fehlt nur der QR-Code. Mit dem SDK von iOS 27 meldet die App die Szene zusätzlich als `UISceneAccessory` an. Noch nicht an einem echten Bildschirm geprüft.
- **Geparkte Bons** liegen nur auf diesem Gerät und verschwinden beim Abmelden. Im selben Kassentag behalten sie ihre Vorgangskennung, danach bekommen sie eine neue.
- **Meldung an den Kunden** geht als `order.notify` durch die Warteschlange. Nach 30 Minuten ohne Netz lehnt der Server sie ab, weil die Zeit nicht mehr stimmt. Im Auftrag steht, ob die E-Mail hinausging; sonst rät die App zum Anruf.
- **Folgeauftrag** (`order.followup`) übernimmt Kunde, Einsatzort, Ansprechpartner, Ticket und auf Wunsch Geräte und verweist auf den Ursprung; auch ohne Netz.
- **Wissensartikel zeichnet die App selbst**, ohne WebView. Bilder und PDF lädt sie nur vom eigenen Server.
- **Verkauf auf Rechnung bleibt ohne Bargeld.** „Karte“ ist dort ein Vermerk über die Zahlung am eigenen Kartengerät ([Compliance-Matrix](../07-compliance-matrix.md)).
- **Laden nach Fensterbreite, nicht nach Gerät.** Wird das Fenster schmal, geht es im Bereich „Teile“ einspaltig weiter. Wer nicht verkaufen darf, sieht einen Hinweis statt des Knopfs; mit den mitgelieferten Rollen verkauft nur die Leitung, die Buchhaltung nur Leistungen.
- **Lagerinventur zählt ohne Netz weiter**, wenn die Liste vorher geöffnet war. Jede Zählung trägt eine eigene Kennung und wirkt genau einmal. Beginnen, Buchen und Abbrechen brauchen Verbindung.
- **Nur mit Verbindung:** PDF-Belege, Voranschlag (Positionen nur aus angelegten Artikeln), RMA, Altteile, Leihgeräte, Fotos ansehen, Gerätekarte, Ausgabe und Rücknahme von Geräten, Lebenslauf einer Seriennummer, abgeschlossene Reparaturen.
- **Kommissionierung:** Fach und Ware scannen, je Scan ein Stück; Exemplare zählen einmal und kommen von dort, wo sie laut Bestand liegen. Fehlt Ware, verlangt die App einen Grund, der Rest bleibt am Auftrag offen. Melden, Buchen und Übergabe mit Unterschrift gehen ohne Netz, wenn die Lieferung einmal geöffnet war. Lehnt der Server einen Abschluss ab, bleibt er samt Unterschrift liegen, bis jemand neu sendet oder verwirft. Beginnen und Verwerfen brauchen Verbindung.
- **Inventur beim Kunden zählt auch ohne Netz weiter.** Scans liegen mit Dateischutz auf dem Gerät und gehen später in derselben Reihenfolge hinaus. Voraussetzung ist, dass die Inventur vorher geöffnet war. Abmelden warnt, weil es sie löscht.
- **Ein Scan löst nichts Endgültiges aus.** Serien-Scans gehen höchstens einen Schritt weiter und nur, wenn nichts fehlt; Übergabe, Abschluss und Buchung verlangen eine eigene Bestätigung.
- **Mitteilungen ohne Inhalt.** Apple erhält Art des Ereignisses, Zahl der ungelesenen Mitteilungen und Ticketkennung, keine Namen, Nummern oder Texte.

## Schutz auf dem Gerät

- Zugang im Schlüsselbund, nur auf diesem Gerät und nur entsperrt lesbar.
- Alle Dateien mit vollständigem Dateischutz, ohne Datensicherung, getrennt nach Betrieb und Person.
- App-Sperre mit Face ID, Touch ID oder Gerätecode; Inhalte verdeckt, sobald die App nicht aktiv ist.
- Abmelden löscht lokale Daten auch ohne Verbindung und warnt vor nicht übertragenen Vorgängen.
- Belege gehen einseitig als Bild, mehrseitig als PDF. Im Arbeitsstand stehen nur die eigenen; die Datei selbst lässt sich in der App nicht erneut öffnen.
- Fotos werden neu gezeichnet; Standort und Aufnahmedaten bleiben zurück.
- Nur https; `http://localhost` ausschließlich im Debug-Bau.

## Karte und was an Apple geht

Die Karte kommt von MapKit, ohne fremde Bibliothek. Damit sie die Route zeigt, gehen an den Kartendienst von Apple:

- die Anschriften der heutigen Einsätze (Straße, Postleitzahl, Ort), ohne Kunde, Auftrag oder Namen;
- der Standort, und zwar erst, wenn jemand auf der Karte den Knopf dafür antippt und iOS die Freigabe gibt. Ist sie einmal erteilt, beginnt die Route danach jedes Mal am Standort. An den Server von Nexora One geht er nicht.

„Profil → Karte auf der Startseite“ schaltet beides ab. Ergebnisse bleiben nur im Speicher, solange die App läuft. Ohne Karte (abgeschaltet, kein Netz, keine Anschrift gefunden) steht an ihrer Stelle der dunkelblaue Kopf. Eine Anschrift zählt nur mit Straße und gleicher Postleitzahl als gefunden. Kilometer und Fahrzeit erscheinen nur, wenn Apple jede Strecke berechnet hat; ohne Standort heißt es „dazwischen“, weil die Anfahrt zum ersten Halt fehlt. Fernwartung hat keinen Halt auf der Karte.

Der Betreiber nimmt die Übermittlung in seine Datenschutzunterlagen auf oder schaltet die Karte auf den Geräten ab.

## Einrichten und Bauen

Voraussetzung: Mac mit Xcode 26.1 oder neuer (das App-Symbol braucht das SDK von iOS 26), die App selbst läuft ab iOS 18, für Geräte ein Apple-Entwicklerkonto.

1. `apps/ios/Config/Local.xcconfig` anlegen (nicht im Repository):

   ```
   DEVELOPMENT_TEAM = ABCDE12345
   NEXORA_BUNDLE_ID = de.ihrefirma.nexora
   ```

2. `apps/ios/NexoraOne.xcodeproj` öffnen, Schema `NexoraOne`, Simulator wählen, starten. Als Server genügt `http://localhost:3000` des Entwicklungsrechners.
3. Tests: `swift test --package-path apps/ios/Core` und in Xcode ⌘U. Integrationstest nur gegen eine Wegwerf-Datenbank mit Beispieldaten: `NEXORA_TEST_URL=http://localhost:3000 swift test --package-path apps/ios/Core`.
4. Ohne eigenen Mac: Ablauf „iOS“ in GitHub Actions von Hand starten. Er baut die App, startet den Server mit Beispieldaten, spielt Einsatz, Werkstatt, Erfassung und iPad-Rundgang auf iOS 26 sowie Rundgang und Kommissionierung auf iOS 18 nebeneinander durch und legt Bildschirmfotos als Dateien „bilder-…“ ab (verkleinert auch im Protokoll). Nur Beispieldaten verwenden: Bei öffentlichem Repository sind sie öffentlich.
5. Schnellprüfung ohne Mac: `python3 apps/ios/scripts/check.py` prüft Projektdatei, Ressourcen und Texte.

**Mitteilungen:** Im Entwicklerkonto Push für die Bundle-ID einschalten und einen APNs-Schlüssel (`.p8`) erzeugen. Auf dem Server `APNS_KEY_FILE` (bei Docker `APNS_KEY` mit der Ausgabe von `base64 -w0 schluessel.p8` in `infra/.env`), `APNS_KEY_ID`, `APNS_TEAM_ID` und `APNS_TOPIC` (die Bundle-ID) setzen; in Docker die Schlüsseldatei über `infra/compose.override.yaml` einbinden. Ohne diese Angaben meldet die App, dass der Versand nicht eingerichtet ist.

**TestFlight:**

1. App in App Store Connect mit derselben Bundle-ID anlegen.
2. `CURRENT_PROJECT_VERSION` in `Config/Base.xcconfig` erhöhen.
3. Ziel „Any iOS Device“, Product → Archive, im Organizer „Distribute App“ → TestFlight.
4. Datenschutzangaben ausfüllen; Grundlage ist `PrivacyInfo.xcprivacy` (Benutzer- und Gerätekennung, Fotos, Eingaben; kein Tracking). Der Betreiber prüft sie, ebenso die Angabe zur Verschlüsselung (nur die des Systems).
5. Für die Prüfung durch Apple einen erreichbaren Testserver mit Testzugang angeben.

## Oberfläche

Glasflächen schweben über dem Inhalt, Inhalte stehen auf weißen Karten ([ADR 0012](../adr/0012-eigene-oberflaeche-ios.md)). Die Bausteine stehen in `NexoraOne/App/Kit`; `scripts/check.py` lehnt Listen, Menüs, Auswahlfelder, Leisten und Symbole des Systems außerhalb davon ab.

- **Glas** (`Kit/Glass.swift`): ab iOS 26 das Liquid Glass des Systems, auf iOS 18 aus Unschärfe, Lichtkante, Haarlinie und Schatten nachgebildet. „Transparenz reduzieren“ macht daraus deckende Flächen, „Kontrast erhöhen“ zeichnet Ränder.
- **Maße:** Knöpfe, Felder und weiße Karten 12 Punkt Rundung, große Glasflächen 18, Leisten 16. Abstand zum Rand 16, Knöpfe im Kopf 46.
- **Farben:** Blau `#1352C4` handelt, Dunkelblau `#0C3474` trägt die Köpfe von Belegen mit Ringen, Cyan `#38BDF8` steht nur als Punkt in deren Mitte. Seiten `#EEF2F6`, Karten weiß. Rot löscht und beendet, Orange unterbricht oder warnt; der Status steht immer auch als Text. Keine Verläufe, keine getönten Kacheln. Dunkle Darstellung mit eigenen Werten.
- **Navigation:** iPhone mit schwebender Leiste (Heute, Auftrag, Teile, Profil) und dem Knopf zum Scannen daneben, iPad mit Leiste links, dort zusätzlich Laden und Tickets. Ein zweiter Tipper auf den offenen Bereich führt an dessen Anfang. Die laufende Zeit schwebt in jedem Bereich über der Leiste.
- **Auftrag:** eine Seite ohne Reiter. Oben Aufgaben und Material, darunter Angaben, Kunde, Zeiten, Fotos und alles Weitere; seltene Handgriffe hinter „…“. Ab 840 Punkten Breite zwei Spalten.
- **Reparatur und Ticket** (`DocumentPage`): dunkelblauer Kopf, Ablauf in Abschnitten, Handgriffe, Bereiche und unten der nächste Schritt mit dem, was dafür noch fehlt. Während des Schreibens verschwindet die untere Leiste.
- **Kasse:** iPad links Suche, Warengruppen und Artikel, rechts Bon, Summe, Ziffernblock und Bezahlen, unten die Funktionen. iPhone mit den Bereichen Artikel und Bon, Summe und Bezahlen immer unten. Summe und Rückgeld stehen weiß auf dunklem Blau.
- **Schrift** ist die des Systems und wächst mit der eingestellten Textgröße. **Symbole** aus IBM Carbon (Apache 2.0), ergänzt um eigene Strichzeichen; neu erzeugen mit `node apps/ios/scripts/icons.mjs`.
- **Vom System bleiben** Kamera und Scanner, Fotoauswahl, Teilen, Drucken, PDF-Anzeige, Tastatur, Anmeldefenster und Entsperren mit Gesicht oder Finger. Dafür gibt es keinen sicheren oder erlaubten Ersatz.

## Geprüft

Stand 02.01.2027, Commit `53fcd68`: alle zehn Jobs in [Lauf 53272231228](https://github.com/florians25/nexora-one/actions/runs/53272231228) bestanden (iPhone und iPad mit iOS 26, iPad in dunkler Darstellung, iPhone mit iOS 18). Nur Simulator, kein Gerät.

| Prüfung | Ergebnis |
| --- | --- |
| `apps/api/test/mobile.test.ts` | 18 Tests: Belege einreichen, Reparatur und Lagerzählung über die Warteschlange, Bestand ohne Preise, Wiederholung und Gleichzeitigkeit, Konflikte, Rechte, Mandanten, Einsatz bis zur Unterschrift, Offline-Zeiten, Fotos, Mitteilungen mit Prüfung der Signatur |
| `apps/api/test/mobile-desk.test.ts` | 4 Tests: Stempel mit Uhrzeit des Geräts, Grenzen und Rechte, Gerät am Auftrag, RMA-Schritte |
| `apps/api/test/counter-sale.test.ts` | 9 Tests: kein Bargeld, Vorschau, einmaliger Lagerabgang bei Wiederholung und Gleichzeitigkeit, Rechte und Mandant, Entwurf ohne Freigabe, Grenze von 250 €, Anliegen eines neuen Kunden |
| `apps/ios/Core` unter Linux | 148 Tests, davon ein Teil gegen das laufende API mit Beispieldaten: Laden von der Kundensuche bis zum Verkauf mit verlorener Antwort, Reparatur ohne Netz von der Annahme bis zur Übergabe mit verlorenen Antworten, Statusregeln in 480 Lagen gleich wie auf dem Server, Inventur beim Kunden, Lagerinventur mit Umlagerung, ein Einsatz ohne Netz, bei dem jede Antwort einmal verloren geht, Konflikt zweier Geräte, mehrere eigene Eingaben neben fremden Änderungen, gleichzeitige Erneuerung, Abrufe |
| Oberfläche im Simulator | `DayUITests`: Tag mit drei Einsätzen, Karte an und aus, Material über den Scanner, Abschluss mit Unterschrift; `JourneyUITests`: ein Einsatz gegen den echten Server mit Beispieldaten, von der Anmeldung über Timer, Checkliste, Materialbuchung, Foto und Abschluss bis zu Unterschrift und Abmeldung; `ShopUITests`: Reparatur vom Code bis zum Bericht, Serien-Scan, Inventur mit Protokoll, Rücknahme eines Geräts, Lagerinventur, Umlagern, große Schrift; `OfflineUITests`: ohne Verbindung Befund, Freigabelimit, Teileentnahme, Geräteannahme und Zählung, danach Neustart mit Verbindung und vollständige Übertragung; `CaptureUITests`: Schnellerfassung von Kunde, Ticket, Auftrag und Gerät samt abgelehnter Eingabe, Foto zur Reparatur mit Freigabe für das Portal, Ausgabe eines Geräts mit Protokoll, Beleg einreichen, zwei Konflikte mit einer Änderung aus dem Büro; `PickingUITests`: Kommissionierung vom Auftrag bis zur Unterschrift und ohne Netz; `TourUITests`: Rundgang auf dem iPad in dunkler Darstellung; dazu Anmeldeseite mit Apples Prüfung der Bedienungshilfen und 5 Tests der Plattform (Schlüsselbund, Fotos, Unterschrift) |
| `scripts/check.py` | Projektdatei, Verweise, Schema, plist, Symbol, Begründungen, 1708 Texte in beiden Sprachen, Symbole vorhanden, keine Standardelemente außerhalb von `App/Kit` |
| Projektdatei | zusätzlich mit der Bibliothek `xcodeproj` geöffnet: drei Ziele, Paket und Konfigurationen aufgelöst |

## Offen

- Test auf einem Gerät, VoiceOver; Dynamic Type nur auf der Anmeldeseite geprüft, auf „Heute“ meldet Apples Prüfung eine Schrift, die sich nicht anpasst
- Scannen mit der Kamera: der Simulator hat keine, dort wird der Code eingetippt
- Verknüpfen der Lieferantengutschrift am RMA-Vorgang: gebaut und im Kern geprüft, im Simulator nicht durchgespielt (Altteile schon)
- Kommissionierung nur für Lieferungen aus Kundenaufträgen
- Mitteilungen mit Apple; keine Mitteilungen über Termine, weil der Server dazu keine erzeugt
- Übertragung nur bei geöffneter App; kein Hintergrundabgleich, keine Widgets
- Geräte aus der Schnellerfassung gehören zu keinem Auftrag; am Auftrag selbst angelegte werden verknüpft
- Die Dokumentkamera gibt es im Simulator nicht; Zuschneiden und Entzerren sind auf keinem Gerät geprüft. Der Oberflächentest nimmt ein Bild aus der Mediathek.
- **Laden:** Drucken über „Teilen“ braucht einen AirPrint-Drucker und ist ungetestet; ob ein Etikettendrucker das Format 62 × 29 mm annimmt, hängt vom Gerät ab
- Bewusst ohne Mikrofon: Diktat über die Systemtastatur.
- Karte und Route auf einem Gerät, mit echtem Standort und außerhalb des WLANs
