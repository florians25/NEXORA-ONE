# Modul Inventar

IT-Inventar der Kunden: was sie haben, wo es steht, wer es benutzt und was damit geschehen ist. Baut auf den Geräten der CMDB auf (`docs/module/itsm.md`) und ersetzt den früheren Menüpunkt „Geräte“.

## Umfang

- **Inventardaten am Gerät**: Anschaffung, Wert, Lieferant, Beleghinweis, Eigentum (Kunde, Leasing, Miete, Leihgerät), Raum, zuständige Person, geplanter Ersatz.
- **Technische Daten** je Geräteart aus einer festen Liste, geprüft und vereinheitlicht (IP, MAC, IMEI, Rufnummer, URL).
- **Lebenszyklus**: Geplant, Lager/Reserve, Aktiv, In Reparatur, Verloren/gestohlen, Ausgemustert, Entsorgt. Verlauf mit Person, Zeitpunkt und Grund, bei Außerbetriebnahme mit Angabe zum Datenträger und Nachweis.
- **Ausgabe und Rücknahme** an Mitarbeitende des Kunden mit Zustand, Zubehör, Unterschrift und PDF-Protokoll. Seite je Person mit allen Geräten und Lizenzen, gesammelte Rücknahme beim Austritt.
- **Inventur beim Kunden** je Standort oder für alle: eingefrorene Sollliste, Handscanner oder Handarbeit, mehrere Personen zugleich, Abschluss mit PDF-Protokoll.
- **Übersicht je Kunde**: Bestand, Wert, Lücken, Garantie, Ersatz und Vertragsende im wählbaren Zeitraum, Art und Alter; Filter nach Standort, Raum und Person; Sammeländerungen; Bericht als PDF und CSV.
- **Verlauf je Gerät**: Tickets, Reparaturen, Serviceaufträge, Lieferung, Übergaben und Statuswechsel in einer Liste, jede Art nur mit dem eigenen Leserecht; Hinweis, wenn dieselbe Seriennummer an anderer Stelle vorkommt.
- **Gerätesuche beim Anlegen** (`service/DeviceSearch.ts`): Lupe neben dem Gerätefeld in Reparatur, Ticket, Serviceauftrag und Wartungsplan, in der Sammelannahme auch für mehrere Geräte. Sucht über alle Kunden nach Serien-, Geräte- und Inventarnummer, Name, Hersteller, Modell oder Kunde und trägt Kunde und Gerät ein; braucht `ci.read`. Im DOS-Programm mit `F5` ([Terminal](terminal.md)).
- **Fremdgeräte**: Akte ohne Bestand, siehe [Werkstatt](werkstatt-und-wartung.md). Die Geräteliste zeigt sie über den Filter „Betreuung“.
- **Eigene Geräte** des Betriebs ohne Kunde: beim Anlegen „Eigenes Gerät“ ankreuzen, Filter „Betreuung: Eigene Geräte“. Mit Raum, Wert, Garantie, „Benutzt von“ (eigene Person), Lebenszyklus, Etikett, Erinnerungen und Suche.
- **Kundenportal**: eigenes Inventar mit freigegebenen Angaben, Protokolle, Änderung melden (wird ein Ticket).

## Datenmodell (Migration `0026_inventory.sql`)

| Tabelle | Inhalt |
|---|---|
| `configuration_item` | neue Spalten; `present` ist berechnet: weder verloren noch ausgemustert noch entsorgt |
| `ci_lifecycle` | Zustandswechsel, unveränderlich, von einem Trigger geschrieben |
| `ci_holder` | wer das Gerät von wann bis wann hatte, von einem Trigger geschrieben |
| `ci_protocol`, `ci_protocol_item` | Übergabeprotokolle mit PDF und Prüfsumme, unveränderlich |
| `ci_count`, `ci_count_item` | Inventur mit eingefrorener Sollliste; nach dem Abschluss gesperrt |

Übergaben und Inventuren haben eigene Nummernkreise. Alle neuen Tabellen haben Row Level Security, zusammengesetzte Fremdschlüssel und Audit. Kunden sind dort gesperrt; das Portal liest eine feste Spaltenliste.

**Regel für andere Module:** Wer fragt, ob ein Gerät noch da ist, prüft `present` (OData: `Present`), nicht `status <> 'retired'`.

## Rechte

| Recht | Bedeutung |
|---|---|
| `ci.read` | Geräte sehen; als Kunde nur die eigenen mit freigegebenen Angaben |
| `ci.write` | anlegen, Zustand ändern, ausgeben, zurücknehmen, Inventur führen |
| `ci.internal` | Wert, Lieferant, Beleg, Verlauf, Protokolle, Übersicht und Berichte |
| `document.read` | als Kunde Übergabeprotokolle öffnen |
| `ticket.create` | als Kunde Änderungen melden |

Neue Rechte gibt es nicht. Der CSV-Bericht verlangt eine frische Anmeldung und steht wie der PDF-Bericht im Audit.

## Entscheidungen

- **Eigene Geräte** haben `partner_id` leer (Migration `0055_own_equipment.sql`). Kunden sehen sie nie. Standort, Ansprechpartner, Übergabeprotokoll, Inventur, Beziehungen, Tickets und Reparaturaufträge verlangen einen Kunden und sind dort gesperrt. Aus einem eigenen Gerät wird kein Kundengerät und umgekehrt; dafür ein neues Gerät anlegen.
- **Wert**: intern, bis jemand ihn je Gerät freigibt. Er kann aus unserem Einkauf stammen, deshalb ist „sichtbar“ nie die Vorgabe. Bei unserem Eigentum ist die Freigabe ausgeschlossen. Der Bericht enthält nur freigegebene Werte, weil er zum Weitergeben gedacht ist.
- **Zustand** hat einen eigenen Vorgang. In und aus Verloren, Ausgemustert und Entsorgt führt nur er, weil eine Begründung dazugehört; eine einfache Änderung über OData lehnt der Server dort ab.
- **Verlust** lässt die Person am Gerät stehen, alle anderen Abgänge und das Lager beenden die Zuordnung.
- **Ohne Unterschrift** verlangt das Protokoll eine Begründung.
- **Inventur** ändert Geräte erst beim Abschluss und nur, was ausgewählt ist. Hat sich ein Gerät seit dem Start geändert, bricht der Abschluss ab, statt den neueren Stand zu überschreiben. Doppeltes Scannen ändert nichts. Personen stehen weder in Sollliste noch Protokoll.
- **Gezählt** werden Arbeitsplätze, Server, Netzwerk, Drucker, Mobilgeräte und Sonstiges, keine virtuellen Maschinen, Dienste, Domains, Zertifikate oder Software.
- **Meldungen aus dem Portal** ändern nichts am Gerät. Das Team prüft das Ticket.
- **Datenschutz**: Auskunft nennt aktuelle und frühere Geräte und Protokolle. Löschung beendet die Zuordnung; der Name im Verlauf verschwindet mit der Anonymisierung des Ansprechpartners. Protokolle bleiben als Nachweis mit Namen erhalten.
- **Zugangsdaten** gehören nicht ins Inventar. Der Server weist erkannte Kennwörter in allen Texten ab; die Prüfung erkennt nicht alles.
- **Erinnerungen** an fälligen Ersatz, Ende von Leasing oder Miete und Ende der Garantie gehen täglich zusammengefasst an die zuständige Person, sonst an alle mit `ci.write`; Vorlauf unter Kommunikation, Ereignisse. Ausgemusterte Geräte und bereits abgelaufene Garantien werden nicht gemeldet.

## Geräteabgleich

Unter ITSM-Einstellungen, Geräteabgleich, legt die Verwaltung je Kunde eine Quelle an. „Abrufen“ liest die Geräteliste und zeigt eine Vorschau; ins Inventar kommt nur, was eine Person auswählt. Auf Wunsch ruft Nexora täglich oder wöchentlich ab 6 Uhr selbst ab und legt die Vorschau bereit: Die Schaltfläche heißt dann „Prüfen (n)“. Übernommen wird dabei nie etwas. **Bisher nur gegen einen Ersatzserver geprüft, nicht gegen das echte System.**

| Art | Einrichtung |
|---|---|
| JSON-Liste | https-Adresse, Kopfzeile und Geheimnis, Ort der Liste (`data.items`) und Namen der Felder, auch verschachtelt (`system.serial`). Eine Anfrage, keine Blätterung. |
| Microsoft 365 (Intune) | Anwendung in Microsoft Entra mit der Anwendungsberechtigung `DeviceManagementManagedDevices.Read.All`; Verzeichnis-ID, Anwendungs-ID, Geheimnis. Gelesen werden nur Kennung, Name, Seriennummer, Hersteller, Modell, Betriebssystem und letzter Abgleich, seitenweise. |

Gebaut nach der Beschreibung von Microsoft: [managedDevice auflisten](https://github.com/microsoftgraph/microsoft-graph-docs-contrib/blob/main/api-reference/v1.0/api/intune-devices-manageddevice-list.md), [Felder](https://github.com/microsoftgraph/microsoft-graph-docs-contrib/blob/main/api-reference/v1.0/resources/intune-devices-manageddevice.md), [Anmeldung ohne Benutzer](https://github.com/microsoftgraph/microsoft-graph-docs-contrib/blob/main/concepts/auth-v2-service.md), [Blättern](https://github.com/microsoftgraph/microsoft-graph-docs-contrib/blob/main/concepts/paging.md).

- **Zuordnung** über die gemerkte Kennung der Quelle, sonst über eine eindeutige Seriennummer beim selben Kunden. Platzhalter wie „Default string“ gelten nicht als Seriennummer. Gleicher Name ist nur ein Hinweis.
- **Vorschau**: Neu, Geändert, Unverändert, Fehlt in der Quelle, Nicht eindeutig (mit Grund). Vorausgewählt ist nur, was keine vorhandene Angabe überschreibt. Leere Angaben der Quelle ändern nichts. Ein eigener Gerätename bleibt, bis sich der Name in der Quelle ändert.
- **Übernehmen** gilt für genau die gezeigte Vorschau: Hat sich ein Gerät inzwischen geändert, bricht sie ab. Alles oder nichts, mit den Rechten der Person (`ci.write`). Neue Geräte stehen im Importprotokoll.
- **Gelöscht oder ausgemustert** wird nie etwas; fehlende Geräte werden nur gezeigt. In der Quelle wird nie geschrieben.
- **Zuletzt gesehen** steht im Kopf der Geräteseite und wird bei jedem Abruf fortgeschrieben.
- **Meldung**: Wer Einstellungen verwalten darf, erfährt von neuen Abweichungen, je Abweichung einmal. Auch ein fehlgeschlagener Abruf wird einmal gemeldet; der Grund steht an der Quelle.
- **Geheimnis**: verschlüsselt, nie ausgegeben, an den Rechner der Adresse gebunden. Abrufe gehen nur an öffentliche https-Adressen oder vom Betreiber freigegebene Ziele. Grenzen: 5000 Geräte, 8 MB je Antwort.

Code: `apps/api/src/modules/itsm/device-sync.ts`, Regeln: `packages/domain/src/devices.ts`, Migrationen `0068_device_sync.sql` (`device_source`, `device_link`) und `0078_device_schedule.sql` (Zeitplan), Tests: `apps/api/test/adapter.test.ts`, `packages/domain/test/devices.test.ts`, `tests/e2e/adapter.spec.ts`.

## Was fehlt

- Beginn der Zuordnung ist bei Geräten unbekannt, die vor der Migration schon eine Person hatten.
- Lizenzen lassen sich gesammelt zurücknehmen, aber nicht über das Protokoll ausgeben.
- Keine Restwerte und keine Abschreibung; ausgewiesen wird nur der Anschaffungswert.
- Keine Inventur ohne Netz im Web. Der Kamerascan ist mit einer nachgestellten Kamera in Chromium geprüft, Handscanner arbeiten wie eine Tastatur; mit echten Geräten ist beides noch nicht geprüft.
- Kein eigener Agent und kein Durchsuchen von Netzen.
- Geräteabgleich gegen ein echtes Fernwartungssystem und gegen Microsoft 365 ist nicht geprüft.
- Aufbewahrungsfristen für Übergabeprotokolle sind nicht automatisiert.

Code: `apps/api/src/modules/inventory/`, `apps/web/webapp/service/InventoryDialogs.ts`, Tests in `apps/api/test/inventory.test.ts` und `tests/e2e/inventory.spec.ts`.
