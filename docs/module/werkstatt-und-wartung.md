# Modul Werkstatt und Wartung

## Reparatur oder Serviceauftrag?

| | Reparatur | Serviceauftrag |
|---|---|---|
| Wofür | ein **defektes Gerät** | ein **Einsatz** beim Kunden oder aus der Ferne |
| Enthält | Befund, Voranschlag, Teile, Prüfung, Übergabe, Garantie | Termin, Fahrt, Arbeitszeit, Aufgaben, Unterschrift |
| Beispiele | Drucker heizt nicht, Notebook startet nicht | Installation, Wartung, Umzug, Fernhilfe |

Eine Reparatur beim Kunden bleibt eine Reparatur: **Vor-Ort-Termin** in der Reparatur legt den Serviceauftrag dazu an und übernimmt Kunde, Ort, Gerät, Ticket und Kundenreferenz. Ein zweiter Klick öffnet denselben Auftrag, solange er offen ist. Freigegebene Zeiten des Termins stehen in der Reparatur unter „Arbeit und Kosten“, und nur sie rechnet ab; mit angenommenem Voranschlag oder Festpreis ist die Zeit enthalten. Eine laufende Uhr hält den Abschluss der Reparatur auf. In der iPhone-App erscheint der Termin wie jeder andere Einsatz; angelegt wird er im Web oder im DOS-Programm.

## Umfang

- **Reparaturen** aus Ticket, Gerät oder Werkstattannahme: Annahmebeleg, Zubehör und Zustand (beide freiwillig), Fotos, Verantwortung für Datensicherung und Zugang.
- **Schnellannahme für Laufkundschaft und Fremdgeräte**: Suche nach Seriennummer, Name, Telefon oder E-Mail; ist nichts bekannt, entstehen Kunde, Ansprechpartner, Geräteakte, Ticket und Reparatur in einem Schritt. Gleiche Telefonnummer oder E-Mail-Adresse meldet der Server, statt den Kunden doppelt anzulegen.
- **Statusmodell** von „Angemeldet“ bis „Abgeschlossen“ mit Pflichtangaben und Freigaben je Status. Sonderausgänge: ohne Fehler, nicht reparierbar, abgelehnt, storniert, beim Hersteller.
- **Vorlagen** für Reparaturen, die sich wiederholen: Diagnose, Arbeiten, Prüfpunkte, Teile und Festpreis mit einem Klick. Eigene Angaben und ein vereinbarter Preis bleiben stehen.
- **Mehrere Geräte annehmen**: gemeinsamer Kunde und je nach Einstellung oder auf Wunsch ein gemeinsames Ticket, danach ein Etikett je Gerät. Entweder werden alle angelegt oder keins.
- **An Abholung erinnern**: von Hand oder nach einstellbaren Tagen, automatisch höchstens dreimal. Gezählt wird nur, was wirklich hinausgeht. Die Übersicht zeigt, seit wie vielen Tagen ein Gerät bereitsteht.
- **Nachbesserung**: Kommt dasselbe Gerät innerhalb der eingestellten Monate wieder, weist die Reparatur auf die frühere hin. Ob es eine Nachbesserung ist, entscheidet immer ein Mensch.
- **Diagnose** mit Fehlercodes, Prüfpunkten und Messwerten. Der Server bewertet Messwerte gegen ihre Grenzen.
- **Kostenvoranschlag** in unveränderlichen Fassungen als PDF. Der Kunde nimmt im Portal an oder lehnt ab; eine Entscheidung am Telefon oder vor Ort lässt sich erfassen. **Wurde bei der Annahme ein Betrag freigegeben**, gilt ein Voranschlag bis einschließlich dieses Nettobetrags beim Bereitstellen sofort als angenommen: Teile werden eingeplant, Fehlendes wird zum Bestellvorschlag, die Reparatur läuft weiter. Wird der Betrag später angehoben, gilt das auch für den wartenden Voranschlag. Der Verlauf nennt die Freigabe als Grund. Mehrkosten über der Freigabe verlangen eine neue Freigabe. Liegen die erfassten Teile, Zeiten und Kosten deutlich darüber (Schwelle unter Firmendaten, Voreinstellung 15 %), warnt die Reparatur in einem Satz, Zuständige erhalten einmal einen Hinweis in der Glocke, und „Kunde informiert" hält Zeitpunkt und Person fest. Danach bleibt die Warnung still, bis die Summe erneut um die Schwelle steigt. An Kunden geht nichts; siehe [Vertrieb](vertrieb.md).
- **Ohne Voranschlag** lässt sich eine Reparatur genauso durchführen und beenden: Gibt es weder Voranschlag noch Freigabelimit, genügt der Reparaturauftrag selbst (`approval.source = "order"`, ohne Obergrenze). Ein verschickter oder abgelehnter Voranschlag hält auf, bis der Kunde zustimmt; ein Limit begrenzt wie bisher. Fehlt die Diagnose, fragt der Schritt „Reparatur beginnen“ sie gleich ab.
- **Teile**: Ersatzteilkatalog mit passenden Modellen und Alternativen, auch direkt an der Artikelseite pflegbar, Reservierung, Entnahme und Rückgabe über das Bestandsjournal, Bedarf im Einkauf bei Fehlbestand, „Fehlendes bestellen“ direkt aus der Reparatur, automatische Reservierung beim Wareneingang auch in Teilmengen, Verbleib der Altteile.
- **Gerätetausch** mit alter und neuer Seriennummer, Austauschbeziehung am Gerät und Übergang der Verträge.
- **RMA-Vorgänge**: RMA-Nummer, Versand, Transit, Vorabaustausch, Ersatzlieferung, Verweis auf die Lieferantengutschrift, Kostenentscheidung. Seite *Werkstatt → RMA-Vorgänge* zeigt alle Vorgänge mit Frist über die Reparaturen hinweg.
- **RMA-Begleitschein**: immer eine Seite mit Gerät, Anspruch, Fehlerbild, Packliste und einem Feld für die Rückmeldung des Herstellers. Lange Texte werden kleiner gesetzt; reicht das nicht, entfällt die Rückmeldung. Der Schein nennt den Kunden bewusst nicht. Ab dem Versand steht er fest. Dazu **Leihgeräte** mit Leihschein.
- **Positionen des Voranschlags nur aus dem Artikelstamm**: Jede Position verweist auf einen aktiven Artikel, freien Text lehnt der Server ab (422 an `items/N/name`), auch die Datenbank nimmt keine neue Zeile ohne Artikel an. Bezeichnung, Artikelnummer, Einheit, Steuerklasse und Art stehen im Artikel; änderbar sind Menge, Preis und ein Zusatz (z. B. „Netzteil tauschen“). Vorgeschlagen wird der Preis des Kunden nach Rabatt, für Arbeit der Stundensatz der Reparatur. Dienstleistungen und Pauschalen legt man dafür einmal als Artikel an.
- **Freie Positionen bei Garantie, Vertrag und Kulanz** (Migration `0125_estimate_free_lines.sql`): Zahlt der Kunde nichts, nimmt der Voranschlag auch Positionen ohne Artikel auf, im Web mit **Freie Position**, in DOS mit F5. Bezeichnung, Menge und Einheit sind frei, der Preis ist immer 0; ein anderer Preis wird abgelehnt, auch von der Datenbank. Artikel werden bei diesen Abrechnungsarten mit 0 vorgeschlagen. Für bezahlte Reparaturen bleibt der Artikel Pflicht.
  - Unter *Reparaturen → Werkstatteinstellungen* stehen der **Artikel für Werkstattarbeit** (aktive Dienstleistung mit Einheit Stunde) und der **Artikel für die Diagnosepauschale**. Der Vorschlag setzt sie ein, Teile kommen mit ihrem eigenen Artikel. Fehlt ein Artikel, etwa bei Nebenkosten oder einer Reparaturpauschale, bleibt die Zeile stehen und nennt, wofür einer zu wählen ist.
  - Fassungen aus der Zeit vor Migration `0091_estimate_products.sql` bleiben unverändert und haben keinen Artikelverweis.
- **Positionsblock im Reiter „Voranschläge“**: Artikelnummer eintragen und Eingabetaste, sonst Artikelsuche; Menge und Preis in der Zeile, Beschaffungsstand daneben. Jede Position hat eine eigene Seite mit Zusatz, Kosten und Marge (nur intern), Lieferanten, Bestellungen und letzten Verkäufen. Der Arbeitsstand lässt sich sichern; ausgestellte Fassungen sind nur lesbar.
- **Teile und Voranschlag gehören zusammen**: Geplante Teile lassen sich in den Voranschlag übernehmen. Umgekehrt legt die Annahme jeden Warenartikel des Voranschlags als Teil an, gleich ob per Portal, Link, Unterschrift oder Telefon. Vorhandenes wird reserviert, für den Rest entsteht ein **Bestellvorschlag**, und der Einkauf bekommt einen Hinweis. Wer die Zusage in der Oberfläche einträgt, sieht beides sofort und kann mit „Jetzt bestellen“ weitergehen. War ein Artikel noch nicht lagergeführt, stellt die Anwendung ihn um, denn sonst ließe er sich weder reservieren noch einbauen. Steht er ohne Bestand noch in einem anderen laufenden Auftrag oder einer laufenden Bestellung, bleibt er, wie er ist; das steht dann im Verlauf der Reparatur. Einplanen geht auf Wunsch schon vor der Zusage.
- **Unterschrift zum Voranschlag**: vor Ort am Bildschirm oder in der iPhone-App, im Portal (freiwillig) oder über einen persönlichen Link ohne Anmeldung, siehe [Belege](belege.md#unterschrift).
- **Endprüfung** mit einem Klick: „Endprüfung bestanden“ oder „Zurückstellen“ mit Begründung. Prüfpunkte sind freiwillig; nur ein eingetragener Fehlbefund hält auf.
- **Abrechnung von selbst**: Mit „Abholbereit“ steht die Reparatur im Fakturavorrat, mit Bestellnummer, Anwender und Kostenstelle des Kunden. Die Angaben des Kunden lassen sich bis zum Abschluss nachtragen.
- **Angenommener Voranschlag wird weitergeführt** (Migration `0119_agreed_estimates.sql`): Berechnet werden die Leistungen wie angenommen, Teile nach Entnahme zum vereinbarten Preis. Gebuchte Zeit zählt nur gegen die vereinbarten Stunden; Nebenkosten zählen zusätzlich, wenn sie nach dem Voranschlag erfasst wurden. Wer mehr Zeit bucht als vereinbart, sieht es sofort beim Buchen, die Reparatur zeigt es im Kopf, und die Zuständigen bekommen einmal je Voranschlag einen Hinweis in der Glocke. „Mehrzeit berechnen“ setzt sie als eigene Position dazu; übersteigt die Summe die Freigabe, ist vor der Endprüfung ein neuer Voranschlag nötig. Der Reiter „Rechnung“ stellt angenommen und Stand je Kostenart gegenüber.
  - Drei Arten der Abrechnung: „Wie angenommen“ (Voreinstellung), „Wie angenommen, Mehrzeit zusätzlich“ und „Nach gebuchter Zeit“; für die Werkstatt unter *Werkstatteinstellungen*, je Reparatur unter *Bearbeiten*. Reparaturen, deren Voranschlag schon vor der Migration angenommen war, rechnen weiter nach gebuchter Zeit ab.
  - Zeiten aus der Zeiterfassung, die an der Reparatur hängen, werden daneben nicht noch einmal berechnet. Stehen sie schon auf einer Rechnung, hält die Fertigmeldung an (`REPAIR_TIME_BILLED`).
- **Rückgabe** mit Reparaturbericht und Unterschrift. Löschung und Entsorgung nur nach protokollierter Freigabe.
- **Wartungspläne** je Gerät, Vertrag oder Standort nach Kalender, Zählerstand („alle 25.000 Seiten“) oder Grenzwert („Toner unter 20 %“), mit Teilebedarf, Eskalation und Protokoll.
- **Oberfläche**: Übersicht mit Statusleiste (jeder Stand mit Anzahl, ein Klick filtert) und je Gerät Status mit Dauer, nächster Schritt, fehlende Teile, Frist, Techniker und Lagerplatz; dazu Listen, Reparaturseite, Wartungskalender, Ersatzteile, Auswertung mit Einzelnachweis, Historie am Gerät.
- **Kundenportal**: Stand der Reparatur, Voranschlag, Löschfreigabe, Belege und freigegebene Fotos.

### Teile von Bedarf bis Einbau

Der Reiter „Teile“ zeigt je Teil Menge, Stand (Bedarf, Bestellt, Eingegangen, Verwendet), die Bestellung mit Lieferant und Termin sowie den einen nächsten Schritt: bestellen, Wareneingang buchen oder verwenden. „Bestellen“ sammelt alle offenen Teile, schlägt je Teil den Lieferanten mit Preis und Lieferzeit vor und legt eine Bestellung je Lieferant an. Grundlage ist `GET /api/v1/parts-flow`.

Jedes Teil, auch aus dem Voranschlag, endet auf einem von zwei Wegen, gleich in Web, DOS und App:

- **Verwendet**: ein Klick, ohne Frage nach dem Lagerort. Entnommen wird das Zurückgelegte, sonst freier Bestand. „Alle verwendet“ bucht alles Bereitliegende auf einmal. Einzelstücke und Chargen zeigt die Maske zur Kontrolle; anderer Lagerort und Teilmenge stehen unter den weiteren Schritten. Ohne Freigabe des Kunden lehnt der Server ab.
- **Nicht verwendet**: verlangt eine Begründung ab 10 Zeichen. Zurückgelegte oder schon entnommene Ware geht ins Ersatzteillager, offener Bedarf an den Einkauf entfällt, berechnet wird das Teil nicht. Menge, Grund und Lagerort stehen im Verlauf und an der Lagerbewegung, nicht im Kundenportal. Bereits Bestelltes bleibt bestellt und kommt nach dem Eingang frei ins Lager.

Sind alle Teile da, wechselt die Reparatur automatisch von „Wartet auf Teile“ zu „In Reparatur“, mit dem Vermerk „Alle Teile sind da“ im Verlauf. Das geschieht beim Buchen des Wareneingangs (bei Prüfpflicht mit der Freigabe der Prüfung), beim Reservieren und wenn ein Teil entfällt. Ware ohne Bezug zu einer Reparatur geht zuerst an die mit der frühesten Zusage. Fehlt noch die Freigabe des Kunden, bleibt der Status stehen. Ein Hintergrundlauf holt Reparaturen nach, die schon vorher warteten; wer den Status von Hand zurückstellt, wird nicht überstimmt (Migration `0124_repair_continues.sql`).

Solange ein Teil offen ist, lässt sich die Reparatur nicht zur Endprüfung geben. Das Ersatzteillager ist in den Werkstatteinstellungen wählbar; ohne Angabe nimmt Nexora einen Lagerort, dessen Name mit „Ersatzteil“ beginnt, oder legt ihn beim ersten Mal an (Migration `0120_unused_parts.sql`).

## Datenmodell (Migration `0017_repair.sql`)

| Bereich | Tabellen |
|---|---|
| Stammdaten | `repair_settings`, `repair_fault_code`, `spare_part`, `spare_part_model`, `spare_part_alternative` |
| Vorlagen | `repair_template`, `repair_template_part` (Migration `0070_ticket_repair_plus.sql`) |
| Reparatur | `repair_order`, `repair_event`, `repair_check`, `repair_labor`, `repair_part`, `repair_old_part`, `repair_charge`, `repair_file` |
| Freigaben | `repair_estimate`, `repair_estimate_item`, `repair_estimate_decision`, `repair_erasure`; Arbeitsstand in `repair_estimate_draft`, `repair_estimate_draft_item` (0107) |
| Hersteller und Austausch | `repair_rma`, `repair_loan`, `repair_exchange` |
| Abschluss | `repair_handover`, `repair_paper` (festgeschriebene PDF) |
| Wartung | `maintenance_plan` (erweitert), `maintenance_plan_part`, `maintenance_event`, `maintenance_protocol`, `asset_meter_reading` |

Alle Tabellen haben `tenant_id`, Row Level Security, zusammengesetzte Fremdschlüssel und Audit-Trigger. Sie sind für Kunden gesperrt; das Portal liest nur eine feste Spaltenliste.

## Rechte

| Recht | Bedeutung |
|---|---|
| `repair.read` | Reparaturen sehen; als Kunde nur die eigenen |
| `repair.write` | Reparaturen anlegen und bearbeiten, Protokolle schreiben |
| `repair.release` | Endprüfung freigeben, Fehlercodes pflegen |
| `repair.accept` | als Kunde über Voranschlag und Löschung entscheiden |
| `schedule.write` | Wartungspläne pflegen, verschieben, auslassen |
| `product.write` | Ersatzteilkatalog pflegen |
| `sales.internal` | eigene Kosten und Ergebnis sehen |

## Entscheidungen

- **Keine Kennwörter in der Reparaturakte.** Der Server prüft Freitexte auf Kennwörter, PINs und Schlüssel und lehnt sie ab, ohne den Text zu speichern oder zu wiederholen. Die Prüfung ist eine Hilfe und erkennt nicht alles. Vorgesehen ist ein Verweis auf den Passworttresor.
- **Abrechnung** läuft mit der Fertigmeldung in den Fakturavorrat. Garantie, Vertrag und Kulanz bleiben ohne Berechnung. Ein Garantieersatz ist kein Umsatz.
- **Rechnung aus der Reparatur**: Der Reiter „Rechnung“ zeigt vor der Fertigmeldung die voraussichtliche Abrechnung, danach jede Position mit ihrem Stand und dem Link zur Rechnung. „Rechnung erstellen“ legt aus allen offenen Positionen einen Entwurf an (Recht `invoice.write`); geprüft und festgeschrieben wird auf der Rechnungsseite.
- **Dokumente**: Eine Reparatur ist ein Vorgang der Dokumentenverwaltung. Der Abschnitt auf der Reparaturseite zeigt und ergänzt Dokumente desselben Kunden; Fotos bleiben im eigenen Abschnitt.
- **Keine doppelte Berechnung**: Verknüpfte Zeiten aus der Zeiterfassung rechnet allein die Zeiterfassung ab.
- **Sonderausgänge** berechnen nur die Diagnosepauschale. Nebenkosten bleiben dann beim Betrieb.
- **Wiedereröffnen** nimmt offene Positionen aus dem Fakturavorrat zurück. Stehen sie schon auf einer Rechnung, lehnt der Server das Wiedereröffnen ab.
- **Zustimmung im Portal** ist an die Prüfsumme des angezeigten PDF gebunden. Sie ist keine qualifizierte elektronische Signatur.
- **Automatische Wartungsaufträge** erzeugt der Hintergrunddienst je Plan und Fälligkeit genau einmal. Pläne ohne diese Einstellung startet ein Mensch.
- **Grenzwert** (Migration `0067_monitoring_formats.sql`): Der letzte Messwert am Gerät löst genau einen Auftrag aus, solange keiner offen ist und höchstens einmal am Tag. Der Grenzwert selbst ist noch in Ordnung. Nach erledigter Wartung zählt erst ein neuer Messwert; einen abgesagten Auftrag gibt es erst wieder, wenn der Wert zwischendurch in Ordnung war. Einen Plan nach Grenzwert kann man deshalb weder verschieben noch auslassen, nur den erzeugten Auftrag.
- **Zählerstand und Messwert**: Ein Zähler läuft nur vorwärts, ein Messwert steigt und fällt. Beide kommen von Hand am Gerät oder mit dem Schlüssel einer Ereignisquelle, siehe [ITSM](itsm.md#zählerstände-und-messwerte). Pläne nach Zählerstand lesen nur Zähler.
- **Ausfallzeit** (Migration `0075_knowledge_plus.sql`): Der Plan nennt freiwillig, wie lange das Gerät voraussichtlich ausfällt, das Protokoll hält die tatsächlichen Minuten fest. *Wartung → Ausfallzeiten* zeigt je Plan Summe, Erwartung und längsten Ausfall sowie, in wie vielen Protokollen überhaupt eine Angabe steht. Leer heißt „nicht festgehalten“, nicht „kein Ausfall“.
- **Verlangte Qualifikationen** stehen am Wartungsplan (`maintenance_plan_qualification`, Migration `0062_team_targets.sql`) und gehen auf jeden daraus erzeugten Auftrag über. Die Planliste nennt sie. Die Disposition warnt, wenn sie jemandem fehlen, und verlangt dann eine Begründung. Schon erzeugte Aufträge ändern sich nicht.
- **Beim ersten Mal behoben** heißt: Dasselbe Gerät kam innerhalb von 90 Tagen nicht erneut in die Werkstatt.

- **Fremdgeräte** (`configuration_item.managed = false`, Migration `0032_foreign_devices.sql`) haben eine Akte mit allen Vorgängen, zählen aber weder zum Bestand noch zu Inventur, Berichten, Verträgen und Erinnerungen. „Ins Inventar übernehmen“ macht daraus ein betreutes Gerät. Kunden sehen im Portal nur betreute Geräte.
- **Laufkundschaft anlegen** verlangt nur `partner.walkin`. Das Recht öffnet die übrigen Stammdaten nicht.
- **Ticket und Reparatur** laufen zusammen: Das Ticket folgt dem Stand der Reparatur und löst sich mit der Übergabe → [ITSM](itsm.md#ticket-reparatur-und-serviceauftrag). Eine Reparatur ohne Ticket lässt sich nachträglich zuordnen (Web: Link im Feld „Ticket“, DOS: F9 „Mehr“).
- **Ticket bei der Annahme:** „Automatisch“ richtet sich nach den Werkstatteinstellungen: bei Firmenkunden (Vorgabe), bei allen Kunden oder nur auf Wunsch. Bei der Annahme geht „Anlegen“ oder „Nicht anlegen“ vor. Ohne das Recht `ticket.create` entsteht bei „Automatisch“ keins. Schnittstelle: `openTicket: "auto"`.

## Offen

- **iPhone-App:** Bestellnummer, Anwender und Kostenstelle des Kunden lassen sich dort noch nicht erfassen.
- **Messwerte aus Monitoring** braucht ein Skript beim sendenden System; mit einem echten System ist das nicht geprüft.
- **Meldungen an Kunden** gibt es zu Voranschlag, Abholbereitschaft und Rückgabe (siehe [Kommunikation](kommunikation.md)). Zu einer angefragten Datenlöschung steht der Hinweis nur im Kundenportal.
- **Keine Offline-Erfassung im Web.** Etiketten liest die Kamera oder ein Handscanner; Handscanner arbeiten wie eine Tastatur; Fotos kommen über die Dateiauswahl des Geräts.
- Keine Anbindung an Hersteller- oder Versandportale. RMA-Nummer und Sendungsdaten werden von Hand eingetragen.

## Etiketten

„Etikett" auf der Reparaturseite druckt ein Annahmeetikett: Auftragsnummer, Kunde, Gerät, Seriennummer, Ticketnummer, Zusage und Fehlerbeschreibung; auf größeren Etiketten dazu Annahmetag, Zubehör und Ablageort. Der Strichcode (Code 128) enthält nur die Auftragsnummer, der QR-Code die Adresse der Reparatur. Inventar-, Seriennummern- und Artikeletiketten entstehen genauso, auch für bis zu 100 gewählte Einträge.

**Aufkleber für Teile** ordnen Ersatz- und Garantieteile ihrer Reparatur zu: Reparatur- und Ticketnummer, Kunde, Teil mit Seriennummer, Gerät, auf größeren Etiketten dazu Garantie, RMA-Nummer, Wareneingang und Datum. Der Code öffnet beim Scannen die Reparatur.

- **Wareneingang:** Nach dem Buchen öffnet sich der Druck von selbst, wenn Teile für eine Reparatur oder einen Serviceauftrag dabei sind; später über „Teile-Aufkleber drucken“ am Wareneingang. Verteilt wird wie bei der Reservierung nach Bedarfstermin (Sicht `goods_receipt_share`). Beschädigte Ware, zurückgenommene Eingänge und abgeschlossene Reparaturen erhalten keinen Aufkleber.
- **Anzahl:** bis zehn ganze Stück je ein Aufkleber („1 von 2“), sonst einer mit der Menge.
- **Garantieteil vom Hersteller:** Sobald ein RMA-Vorgang auf „erhalten“ steht, öffnet sich der Druck; außerdem über das Druckersymbol am Vorgang.
- **Teil aus dem eigenen Lager:** Druckersymbol in der Teileliste der Reparatur.

- **Größen:** Bänder für Brother P-touch (12, 18, 24 und 36 mm), Etiketten 62 × 29, 62 × 50, 57 × 32, 89 × 36 und 100 × 50 mm oder eine eigene Größe; eine PDF-Seite je Etikett. Wechselt der Drucker, genügt eine andere Auswahl.
- **Schriftband** (unter 26 mm Höhe): QR-Code ohne Strichcode. Der Rand bleibt frei, weil der Druckkopf ihn nicht erreicht (auf 24 mm etwa 3 mm je Seite). Auf 12 mm passen Nummer, Kunde und Gerät, der Fehler erst ab 18 mm; dort enthält der QR-Code nur die Nummer für das Scanfeld.
- Größe und Sofortdruck merkt sich der Browser, weil der Drucker am Arbeitsplatz hängt.
- **Drucken** läuft über das Druckfenster des Browsers und den Druckertreiber: Etikettendrucker wählen, Papierformat wie das Material, 100 %, keine Ränder, bei Bändern Querformat und die Länge wie gewählt. „Nach der Annahme" öffnet das Druckfenster von selbst. Ganz ohne Druckfenster druckt Chrome oder Edge mit dem Startparameter `--kiosk-printing` auf den Standarddrucker.
- **Scannen:** Das Feld „Etikett scannen" neben der Überschrift „Reparaturen“ öffnet die Reparatur zu Auftrags-, Ticket- oder Seriennummer. Es genügt ein Handscanner, der als Tastatur arbeitet.
- **Geprüft:** Ein unabhängiger Decoder liest beide Codes in allen Größen bei 203 dpi. Auf einem echten Etikettendrucker ist noch nichts gedruckt worden.
- **Datenschutz:** Kundenname und Fehlertext stehen lesbar auf dem Gerät. Vor dem Versand an Hersteller das Etikett entfernen oder überkleben.

Code: `apps/api/src/modules/labels.ts`, `apps/web/webapp/service/labels.ts`.
