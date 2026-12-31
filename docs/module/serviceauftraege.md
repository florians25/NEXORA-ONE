# Modul Serviceaufträge, Disposition und Zeiterfassung

Ein Serviceauftrag ist ein **Einsatz**. Ist ein Gerät defekt, beginnt der Vorgang als Reparatur, auch wenn vor Ort repariert wird; siehe [Reparatur oder Serviceauftrag](werkstatt-und-wartung.md#reparatur-oder-serviceauftrag).

## Umfang

- **Aufträge** aus Ticket, Partner oder frei: Art, Standort, Ansprechpartner, Geräte, Qualifikationen (aus einem Wartungsplan übernommen oder von Hand), Aufgaben und Checklisten, eigener Nummernkreis, Statusautomat, Historie.
- **Termine** mit mehreren Personen, Konfliktprüfung, begründeter Ausnahme, Absage, ICS-Download. Kunden bestätigen eigene Termine oder schlagen andere vor; das Team bekommt dazu eine Mitteilung.
- **Kalender-Abo** der eigenen Termine (Mein Tag → „Termine im Kalender“): geheime Adresse für Outlook, Apple oder Google, die sich erneuern und abschalten lässt. Sie wird nur einmal angezeigt, gespeichert ist nur ihr Prüfwert. Wer die Adresse kennt, sieht die Termine mit Kunde und Ort; gesperrte Personen liefern nichts mehr.
- **Dispositionstafel** für Tag, Woche und zwei Wochen: oben der Einsatzplan je Person mit Auslastung und Abwesenheiten, darunter die Aufträge ohne Termin als Tabelle mit Priorität, Art, Fälligkeit, Dauer, Kunde, Ort und Qualifikation. Aufträge lassen sich auf eine Person ziehen oder per „Termin planen“ im Dialog einplanen; ein Klick auf einen Termin zeigt Zeit, Stand, Kunde, Einsatzort und Kontakt. Filter stehen in der URL.
- **Mein Tag** für unterwegs, **Timer** in der Kopfleiste, **Zeiten** mit Wochenübersicht, Nachtrag, Korrektur, Sammelfreigabe und Ausgabe als CSV mit den Filtern der Liste.
- **Positionen**: Fahrkilometer, Spesen, Fremdleistung, Material als Freitext. Sie buchen keinen Bestand und erzeugen keine Rechnung.
- **Meldung von unterwegs** (App, `order.notify`): „Wir sind unterwegs“ mit Ankunftszeit oder „Wir verspäten uns“ per E-Mail aus eigenen, abschaltbaren Vorlagen. Höchstens einmal je Vorgang; der Verlauf am Auftrag nennt Person, Zeit und ob etwas ankam. Tabelle `service_order_notice`, Migration `0112_field_service_plus.sql`.
- **Gemeldeter Bedarf**: Was über „Bedarf melden“ zu einem Auftrag gemeldet wird, steht unter „Zeiten und Material“ mit Stand (nicht bestellt, angefragt, bestellt mit Termin, eingegangen, verworfen), Melder und Bestellung. Offener Bedarf erscheint als Hinweis im Kopf und lässt sich dort gesammelt bestellen; die Meldung steht auch im Verlauf.
- **Folgevorgang anlegen** (Web): Folgeauftrag mit offenen Aufgaben, Kopie, Angebot, Kostenvoranschlag, Reparatur und Rechnung. Alles ist im Zusammenhang verknüpft.
- **Notizen** des Teams, anheftbar, für Kunden nie sichtbar (`service_order_note`, Migration `0117`). **Übernehmen** trägt die eigene Person als zuständig ein.
- **Angaben des Kunden** (Bestellnummer, Anwender, Kostenstelle) stehen am Auftrag und kommen von dort in die Rechnung.
- **Arbeitsauftrag drucken**: PDF für den Einsatz mit Zugang, Termin, Geräten, Aufgaben, Material und Platz für Zeiten und Unterschrift. Er enthält interne Hinweise und ist nicht für Kunden gedacht.
- **Folgeauftrag** (App, `order.followup`): neuer Auftrag mit Kunde, Ort, Ansprechpartner und Ticket des Ursprungs; `service_order.origin_id` verweist zurück.
- **Fotos** aus Web oder App: „Vorher“ und „Nachher“ stehen mit Beschriftung nebeneinander im Leistungsnachweis, alles andere bleibt intern. Höchstens 6 je Seite. Das Web verkleinert vor dem Hochladen und entfernt dabei Standortangaben; HEIC-Dateien liest der Browser nicht.
- **Zeiten rechnen sich selbst ab** (Außendienst → Einstellungen → Rundung, Migration `0113`): Nach einer Wartezeit (Vorgabe 30 Minuten ohne Änderung) gibt das System erfasste Zeiten frei; sie gehen in den Vertrag oder den Fakturavorrat. Ist Ticket, Auftrag oder Reparatur abgeschlossen und nichts mehr offen, entsteht ein Rechnungsentwurf. Festgeschrieben und versendet wird immer von Hand. Vermutlich vergessene Timer und Zeiten, deren Freigabe jemand zurückgenommen hat, bleiben liegen; ebenso alles, was vor der Einführung erfasst wurde. Beides lässt sich abschalten.
- **Leistungsnachweis** als PDF mit Version, SHA-256 und Bestätigung durch den Kunden. **Versand per E-Mail** an den Ansprechpartner oder eine andere Adresse, nur für die neueste Version; Empfänger, Zeit und Zustellstand stehen am Nachweis.
- **Arbeitszeitblatt je Kunde und Monat** (Geschäftspartner → „Arbeitszeitblatt“): alle Zeiten des Kunden aus Aufträgen, Tickets, Projekten und Werkstatt mit Von–Bis, Summen und Unterschriftsfeld als PDF. Sondereinträge lassen sich von Hand ergänzen; sie stehen nur auf dem Blatt und zählen weder für die Abrechnung noch als Arbeitszeit. Mit „Monatlich erinnern“ erscheint Anfang des Folgemonats ein Hinweis in der Glocke, solange das Blatt Zeiten enthält und nicht per E-Mail gesendet ist; von selbst verschickt wird nichts (Migration `0090`). Beim Senden per E-Mail wird genau diese Fassung aufbewahrt (`time_sheet`, Migration `0088`). Noch nicht freigegebene Zeiten stehen mit auf dem Blatt, die Seite weist darauf hin. Lesen mit `time.read`, ergänzen und senden mit `time.approve`. Der Versand ist immer von Hand, ein automatischer Monatsversand fehlt.
- **Wartungspläne** auch für andere wiederkehrende Aufträge (Vor Ort, Fernwartung, Installation, Projekteinsatz), auf Wunsch automatisch angelegt, siehe [Werkstatt und Wartung](werkstatt-und-wartung.md); Vorlagen, Arbeitszeiten, Abwesenheiten, Leistungsarten und Rundung unter „Außendienst-Einstellungen“.

## Datenmodell (Migration `0007_service_orders.sql`)

| Bereich | Tabellen |
|---|---|
| Stammdaten | `qualification`, `user_qualification`, `work_schedule`, `absence`, `activity_type`, `time_settings`, `checklist_template`, `maintenance_plan` |
| Auftrag | `service_order`, `service_order_item`, `service_order_ci`, `service_order_qualification`, `service_order_position` |
| Termin | `appointment`, `appointment_technician` |
| Zeit | `time_entry` (Buchung), `time_segment` (unveränderliche Rohzeit), `time_operation` (Wiederholschutz) |
| Nachweis | `service_report`, `service_report_confirmation` |

Migration `0071_field_service.sql` ergänzt `service_order_photo`, `service_report_mail`, `calendar_feed` und die Auftragsart am Wartungsplan.

Alle Tabellen haben `tenant_id`, Row Level Security und zusammengesetzte Fremdschlüssel.

## Rechte

| Recht | Bedeutung |
|---|---|
| `order.read` | Aufträge und Termine sehen; Kunden nur eigene |
| `order.write` | Aufträge bearbeiten, Status ändern, Nachweis erstellen |
| `order.internal` | interne Notizen, Checklisten, Kosten, Zuständigkeit |
| `order.confirm` | als Kunde Termine und Nachweise bestätigen |
| `schedule.write` | planen, Arbeitszeiten, Abwesenheiten, Qualifikationen pflegen |
| `time.track` | eigene Zeiten erfassen |
| `time.read` | Zeiten aller Personen sehen |
| `time.approve` | Zeiten freigeben oder zurückweisen |

## Entscheidungen

- **Überschneidung** sichert ein Trigger mit Sperre je Person, kein Exclusion Constraint. Nur so gilt eine begründete Ausnahme auch in der Datenbank.
- **Ein aktiver Timer je Person** erzwingt ein eindeutiger Teilindex. Befehle tragen eine vom Gerät erzeugte UUID und die gesehene Buchung; Wiederholungen wirken einmal.
- **Rohzeiten** ändern sich nie. Korrekturen sind neue Abschnitte mit Begründung und Verweis auf das Original.
- **Rundung und Mindestzeit** wirken je Buchung bei der Freigabe auf Arbeit und Anfahrt zusammen. Die angewandte Regel wird mitgespeichert.
- **Eigene Freigabe** ist erlaubt, damit Einpersonenbetriebe arbeiten können.
- **Tage** gelten in der Zeitzone des Mandanten. Tagessummen teilen über Mitternacht; Zeitumstellungen sind getestet.
- **Vergessene Timer** stoppt nichts automatisch. Die Oberfläche fragt nach dem tatsächlichen Ende, die Freigabe verlangt eine Begründung.
- **Abwesenheiten** kennen bewusst keinen Grund „Krankheit“.
- **Bestätigung** bindet über SHA-256 an genau eine Version. Eine gezeichnete Unterschrift ist freiwillig. Das ist keine qualifizierte elektronische Signatur.
- **Nachweis** führt alle nicht zurückgewiesenen Zeiten und nur abrechenbare Positionen auf, nie Kosten oder interne Notizen.
- Auf Smartphones nutzt die ganze Anwendung größere Bedienflächen (`Component.ts`).

## Offen

- **Arbeitsrecht:** Diese Zeiten dienen der Abrechnung. Kommen, Gehen, Pausen und Hinweise zum Arbeitszeitgesetz: siehe [Arbeitszeit](arbeitszeit.md).
- Stundensätze, Zuschläge und Übergabe an Rechnungen.
- Kalender-Abo mit keinem echten Kalenderprogramm geprüft. Wie oft Outlook oder Google nachsehen, bestimmt der Anbieter. Er braucht Zugriff auf den Server aus dem Internet.
- Zeiterfassung ohne Verbindung: der Server nimmt nachträgliche Zeitpunkte an, die Oberfläche speichert Befehle aber nicht dauerhaft auf dem Gerät.
- Karten und Routen im Web.
- Ein Foto, das nach dem Erstellen des Nachweises dazukommt, erscheint erst in einer neuen Version.
- Die automatische Barrierefreiheitsprüfung nimmt Zeitleiste und Zeilenliste des OpenUI5-Kalenders aus; deren Aufbau meldet axe als Abweichung. Der Dialog bietet dieselben Funktionen.
