# Modul Serviceaufträge, Disposition und Zeiterfassung

## Umfang

- **Aufträge** aus Ticket, Partner oder frei: Art, Standort, Ansprechpartner, Geräte, Qualifikationen (aus einem Wartungsplan übernommen oder von Hand), Aufgaben und Checklisten, eigener Nummernkreis `SA-`, Statusautomat, Historie.
- **Termine** mit mehreren Personen, Konfliktprüfung, begründeter Ausnahme, Absage, ICS-Download. Kunden bestätigen eigene Termine oder schlagen andere vor.
- **Dispositionstafel** für Tag und Woche mit Ziehen, gleichwertigem Dialog, Auslastung und Filtern in der URL.
- **Mein Tag** für unterwegs, **Timer** in der Kopfleiste, **Zeiten** mit Wochenübersicht, Nachtrag, Korrektur und Sammelfreigabe.
- **Positionen**: Fahrkilometer, Spesen, Fremdleistung, Material als Freitext. Sie buchen keinen Bestand und erzeugen keine Rechnung.
- **Leistungsnachweis** als PDF mit Version, SHA-256 und Bestätigung durch den Kunden.
- **Wartungspläne**, Vorlagen, Arbeitszeiten, Abwesenheiten, Leistungsarten und Rundung unter „Außendienst-Einstellungen“.

## Datenmodell (Migration `0007_service_orders.sql`)

| Bereich | Tabellen |
|---|---|
| Stammdaten | `qualification`, `user_qualification`, `work_schedule`, `absence`, `activity_type`, `time_settings`, `checklist_template`, `maintenance_plan` |
| Auftrag | `service_order`, `service_order_item`, `service_order_ci`, `service_order_qualification`, `service_order_position` |
| Termin | `appointment`, `appointment_technician` |
| Zeit | `time_entry` (Buchung), `time_segment` (unveränderliche Rohzeit), `time_operation` (Wiederholschutz) |
| Nachweis | `service_report`, `service_report_confirmation` |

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
- Schlägt der Kunde einen anderen Termin vor, wird das Team nicht benachrichtigt. Übrige Terminmeldungen: siehe [Kommunikation](kommunikation.md).
- Wartungsaufträge entstehen auf Knopfdruck; es läuft kein Hintergrunddienst.
- Kalender nur als Download, kein Abonnement.
- Zeiterfassung ohne Verbindung: der Server nimmt nachträgliche Zeitpunkte an, die Oberfläche speichert Befehle aber nicht dauerhaft auf dem Gerät.
- Fotos am Auftrag, Karten und Routen, Materialreservierung, Projekte, CSV-Export der Zeiten.
- Die automatische Barrierefreiheitsprüfung nimmt Zeitleiste und Zeilenliste des OpenUI5-Kalenders aus; deren Aufbau meldet axe als Abweichung. Der Dialog bietet dieselben Funktionen.
