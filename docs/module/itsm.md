# Modul ITSM

Warteschlangen, Regeln, Major Incidents, Probleme, Changes, Statusseite, Servicequalität, Lizenzen und Ereigniseingang. Code: `apps/api/src/modules/itsm/`, Regeln ohne Datenbank: `packages/domain/src/itsm.ts`, Migrationen `0014_itsm.sql`, `0061_public_status.sql` und `0062_team_targets.sql`.

## Umfang

| Bereich | Was es tut |
| --- | --- |
| Tickets | Warteschlangen mit Mitgliedern und Standard je Kategorie, Tags, Checklisten mit Vorlagen, Unter-Tickets, verwandte Tickets, Zusammenführen als Duplikat, Antwortvorlagen, einstellbare Prioritätsmatrix, automatisches Schließen gelöster Tickets, Kopieren, Beobachter mit eigenen Hinweisen. |
| Ticket anlegen | Eine Seite statt Fenster: Art der Meldung (Störung, Serviceanfrage, Materialanforderung), Vorlage, Kunde mit Ansprechpartner, Standort und mehreren Geräten, neuer Kunde direkt daraus, Einordnung mit Warteschlange, Zuständigkeit, geplantem Aufwand, Tags und Checkliste, Dateien und interne Notiz. Rechts stehen Kundenübersicht, Priorität mit Fristen und Hinweise auf ähnliche Fälle. „Anlegen und nächstes erfassen“ behält den Kunden. |
| Materialanforderung | Eigener Nummernbereich 84. Positionen mit Menge und Gerät, als Artikel oder freier Text; der Kunde kann sie im Portal selbst anfordern. Ohne Betreff nennt das Ticket die erste Position. Das Team ordnet Artikel zu, „Besorgen“ legt den Kundenauftrag an; Bestellung, Wareneingang und Übergabe folgen im Reiter „Teile“. Besorgte Positionen sind fest. Tabelle `task_material`, `POST /api/v1/tickets/{id}/materials/supply` verlangt `stock.write` und `sales.write`. |
| Antworten mit Folge | Eine Antwort setzt das Ticket auf Wunsch gleich auf „Wartet auf Kunden“ oder löst es, und die Arbeitszeit wird mitgebucht. Alles in einer Transaktion mit Fassungsprüfung; beim Lösen wird der Text zur Lösung. |
| Weitere Personen | Betroffene und Personen in Kopie neben dem Ansprechpartner. Wer in Kopie steht, erhält dieselben E-Mails; Zugriff im Kundenportal entsteht daraus nicht. |
| Mitlesen | Wer dasselbe Ticket offen hat oder gerade schreibt, steht oben auf der Seite. Die Angabe verfällt nach 45 Sekunden und wird nicht protokolliert. |
| Freigabe durch den Kunden | Eine Frage mit Ja oder Nein, im Kundenportal zu entscheiden, wahlweise von einer bestimmten Person. Ablehnen verlangt einen Grund. Telefonische Antworten trägt das Team mit Name ein. Das Ticket wartet so lange und läuft mit der Entscheidung weiter; eine getroffene Entscheidung ist unveränderlich. Kein Ersatz für Angebot oder Auftrag. |
| Rückfrage an Dritte | E-Mail an Hersteller oder Dienstleister aus dem Ticket. Der Kunde sieht sie nicht. Die Antwort wird zur internen Notiz, wenn Absender und Kennung in der Antwortadresse stimmen, sonst kommt sie in die Prüfung. Braucht eingerichteten E-Mail-Versand und Abruf mit Antwortadresse. |
| Zurückstellen | „Senden und zurückstellen bis …“: Das Ticket wartet und läuft zum Termin von selbst weiter, mit Hinweis an die zuständige Person. |
| Kolleg:innen informieren | Aus einer internen Notiz heraus; die Personen werden Beobachter. |
| Nächstes Ticket | Übernimmt das dringendste freie Ticket der eigenen Warteschlangen und aus keiner Warteschlange: zuerst nach Frist, dann Priorität und Alter. Zwei Personen erhalten nie dasselbe. |
| Antwortvorlagen mit Folge | Eine Vorlage kann „Auf Kunden warten“ oder „Ticket lösen“ vorschlagen; die Folge steht vor dem Senden auf dem Knopf. |
| Makros | Antworten, Status, Abschlussart, Zuweisung, Priorität, Tag und Checkliste in einem Schritt; verwaltet unter ITSM-Einstellungen, Vorlagen. |
| Geplant senden | „Senden und …“, „Zum Termin senden“; geplante und zurückgehaltene Nachrichten stehen über dem Verlauf. |
| Eskalation | Mit Grund durch das Team oder durch den Kunden („Dringend nachhaken“); eigene Ansicht „Eskaliert“ in der Liste. |
| Verlauf | Suche, Zitieren in die Antwort, Anheften (steht auf „Daten“), Abtrennen; alles im Menü der Nachricht. |
| Ticketbericht | PDF mit Meldung, Verlauf und Lösung, auf Wunsch mit internen Notizen; im Kundenportal ohne. |
| Schon einmal gelöst | Gelöste Tickets mit ähnlichem Betreff (eigene des Kunden zuerst) und frühere Anliegen der Person; die Lösung wandert mit einem Klick in die Antwort. Nur für das Team. |
| Angebot aus dem Ticket | Legt einen Angebotsentwurf für den Kunden an und verknüpft beide. |
| Vorlagen für häufige Anliegen | Beim Anlegen und in der Telefonannahme wählbar: Betreff, Leitfragen, Einordnung, Checkliste. Zwölf übliche (Passwort, Eintritt, Austritt, Phishing …) lassen sich unter Service Management → Einstellungen übernehmen und danach frei ändern. |
| Telefonannahme | Anrufer über Rufnummer, Name oder Nummer finden, Kundenlage auf einen Blick (offene Tickets, Störungen, Werkstatt, Fristen, Verträge, Anrufe), Schnellvorlagen mit Leitfragen, Hinweise auf ähnliche Tickets und bekannte Fehler, Lösung am Telefon, neue Kunden und Ansprechpartner im selben Schritt, Gesprächsdauer als Arbeitszeit. Der Abschluss läuft in einer Transaktion; dieselbe Kennung legt nichts doppelt an. |
| Rückrufe und Wiedervorlagen | mit Fälligkeit, Zuständigkeit, Versuchen und Hinweis bei Fälligkeit; auch am Ticket |
| Wiederkehrende Tickets | Am Fälligkeitstag entsteht ab 6 Uhr ein Ticket, je Kunde täglich bis jährlich. War das System aus, entsteht es beim nächsten Start, aber nur einmal. Ist der Kunde gesperrt, steht der Grund an der Wiederholung. |
| Nachricht abtrennen | Aus einer Nachricht im Verlauf wird ein eigenes, verknüpftes Ticket. Die Nachricht bleibt auch im alten Ticket stehen. |
| Nachfragen | Antwortet der Kunde nicht, geht nach einstellbaren Tagen eine Nachfrage hinaus; auf Wunsch wird das Ticket später gelöst. Ab Werk aus. |
| Aufwand | Geplante Stunden je Ticket neben der gebuchten Zeit, nur intern sichtbar. |
| Zuordnungsregeln | Bedingungen auf Kategorie, Kunde, Absender und Stichwort; setzen Warteschlange, Person, Priorität und Tag. Testlauf mit Beispiel oder den letzten 50 Tickets, Protokoll am Ticket. |
| Major Incident | Ausrufen, Verantwortlicher, Tickets, Geräte und Kunden, Verlauf, Kunden-Update in alle verknüpften Tickets, gesammelt lösen, Zusammenfassung vor dem Abschluss. |
| Problem | Ursache, Workaround, bekannter Fehler; am Ticket erscheinen passende bekannte Fehler. Verknüpft mit Tickets, Geräten, Changes und Major Incidents. |
| Change | Standard, Normal, Notfall; Risikomatrix mit Begründung aus der CMDB, Genehmigung, Pläne, Wartungsfenster und Sperrzeiten, Kalender mit Konflikthinweis, Durchführung, Prüfung. |
| Statusseite | Dienste in Gruppen, Störungen mit Vorlagen und Nachbetrachtung, geplante Wartungen mit Kalender, Archiv nach Monaten, Updates, Abonnement in der Anwendung und auf Wunsch per E-Mail; auf Wunsch zusätzlich öffentlich ohne Anmeldung, siehe unten. |
| Überwachung | Webseiten, Zertifikate, Ports, Mailserver, DNS, Lebenszeichen und Nexora selbst prüfen; Zentrale für alle Kunden; Verfügbarkeit, Ausfälle, auf Wunsch Ticket und Statusmeldung, siehe unten. |
| Interne Fristen (OLA) | Ziel je Warteschlange für Übernahme und Abschluss, auf Wunsch je Priorität und mit eigener Geschäftszeit, Stand am Ticket, Hinweis bei Überschreitung in der Anwendung und per E-Mail (je Person abschaltbar), Auswertung je Team; siehe unten. |
| Qualität | Fristerfüllung, Erstlösung, Wiedereröffnung, Rückstand und Bewertung nach Monat, Kunde oder Kategorie; Absprung in die Ticketliste, CSV. |
| CMDB | Lizenzen mit Zuweisung und Über-/Unterlizenzierung, Ablaufliste und Ablaufwarnung, Gerätevorlagen, Geräteimport und -export als CSV. Inventar der Kunden: `docs/module/inventar.md`. |
| Ereigniseingang | Signierter Webhook für beliebige Überwachungssysteme; Alertmanager, Grafana und Uptime Kuma mit Schlüssel ohne Signatur; Zählerstände und Messwerte, siehe unten. |
| Geräteabgleich | Geräteliste aus Fernwartung (JSON) oder Microsoft 365 abrufen, vergleichen, nach Auswahl übernehmen: [Inventar](inventar.md#geräteabgleich). |

**Telefonanlage:** Meldet die Anlage Anrufe, erscheint der Anrufer in der Kopfzeile. Ein Klick übernimmt ihn in die Telefonannahme. Verpasste Anrufe stehen im Verlauf und auf Wunsch als Rückruf auf der Liste. Rufnummern wählen über die Anlage. Einrichtung: Abschnitt „Telefonanlage anbinden“. Ohne Anlage öffnen Rufnummern das Telefonprogramm des Geräts; Softphones können auch `https://<Adresse>/#/desk?number=<Rufnummer>` aufrufen. Gespräche werden nicht aufgezeichnet.

**Datenschutz:** Rufnummer, Name und Notiz eines Anrufs stehen nicht im Änderungsprotokoll. Die Löschfrist „Anrufe und erledigte Rückrufe“ ist je Mandant einstellbar. Kennzahlen gelten für das Team, nicht je Person.

### Teile am Ticket

Auch ohne Reparatur lässt sich Material direkt am Ticket beschaffen. „Teil hinzufügen“ legt einen Kundenauftrag zum Ticket an, reserviert vorhandene Ware und meldet den Rest als Bedarf. Bestellen, Wareneingang und Übergabe laufen im selben Reiter; die Übergabe erzeugt Lieferschein, Lagerabgang und Abrechnungsposition. Teile aus Serviceaufträgen und Reparaturen zum Ticket stehen mit in der Liste, soweit sie über den Belegfluss verbunden sind.

## Ticket, Reparatur und Serviceauftrag

Das Ticket ist das Anliegen des Kunden, Reparatur und Serviceauftrag sind die Arbeit daran. Migration 0121, Umsetzung in `modules/ticket-work-link.ts`, Einordnung der Stände in `packages/domain/src/work.ts`.

| Arbeit | Ticket |
|---|---|
| Diagnose, Reparatur oder Serviceauftrag beginnt | In Bearbeitung |
| Reparatur wartet auf Teile, Freigabe oder Abholung; Auftrag ist angehalten; keine andere Arbeit läuft | Wartet, mit passendem Grund |
| Die letzte Arbeit ist fertig, die Reparatur also übergeben | Gelöst, Lösung sind die ausgeführten Arbeiten |
| Arbeit abgebrochen oder ohne Erfolg beendet | Bleibt offen, interne Notiz für das Team |
| Abgeschlossener Auftrag wird wieder geöffnet | Wieder in Bearbeitung |

- Wer ein Ticket löst, obwohl noch Arbeit offen ist, sieht einen Hinweis und kann trotzdem lösen. Von Hand gelöste Tickets fasst die Automatik nicht wieder an.
- Nachfragen beim Kunden und das automatische Lösen pausieren, solange Arbeit offen ist.
- Vier Schalter unter ITSM-Einstellungen, „Priorität und Automatik“: Bearbeitung, Warten, Lösen, Hinweis. Alle sind ab Werk an.

## Datenmodell

`ticket_macro` · `task_outbox` · `task_escalation` · `task_pin` (Migration `0096_ticket_functions.sql`) · `ticket_schedule` (Migration `0070_ticket_repair_plus.sql`) · `service_call` · `follow_up` · `task_watcher` · `task_contact` (Migration `0092_ticket_people.sql`) · `task_presence` · `task_approval` · `task_external` (Migration `0094_ticket_teamwork.sql`) · `ticket_template` · `itsm_settings` · `ticket_queue` · `ticket_queue_member` · `ola_clock` · `ticket_tag` · `task_tag` · `task_relation` · `task_step` · `step_template` · `reply_template` · `assignment_rule` · `assignment_log` · `problem` · `change_template` · `change_request` · `maintenance_window` · `major_incident` · `itsm_link` · `itsm_journal` · `status_component` · `status_event` · `status_event_scope` · `status_event_update` · `status_subscription` · `status_group` · `status_template` · `status_subscriber` (Migration `0095_status_page_plus.sql`) · `monitor` · `monitor_state` · `monitor_outage` · `monitor_sample` · `monitor_day` (Migration `0093_monitoring.sql`) · `ticket_rating` · `license` · `license_assignment` · `ci_template` · `event_source` · `event_alert` · `event_delivery` · `telephony_source` · `telephony_extension` · `live_call`.

`task` erhält Warteschlange, übergeordnetes Ticket, führendes Ticket, Tags, Zähler für Wiedereröffnung und Weitergabe sowie das Ergebnis der beiden Fristen bei der Lösung.

## Rechte

| Aktion | Recht |
| --- | --- |
| Warteschlange, Tags, Checkliste, Verknüpfungen, Major Incident, Statusmeldungen | `ticket.write` |
| Antworten mit Folge, weitere Personen, frühere Lösung übernehmen | `ticket.write`; Zeit mitbuchen zusätzlich `time.track`, neue Person `partner.write` |
| Makro ausführen, Antwort planen, eskalieren, anheften | `ticket.write`; Makros verwalten `tenant.write` |
| Dringend nachhaken im Portal | `ticket.create` |
| Ticketbericht | `ticket.internal`; im Portal `ticket.read` und nie mit internen Notizen |
| Kunden um Freigabe bitten, Entscheidung eintragen, Dritte fragen, zurückstellen, nächstes Ticket | `ticket.write` |
| Freigabe im Portal entscheiden | die gefragte Person, sonst `ticket.approve` |
| Angebot aus dem Ticket | `sales.write` |
| Problem lesen / schreiben | `problem.read` / `problem.write` |
| Change lesen / schreiben / genehmigen, Change-Vorlagen | `change.read` / `change.write` / `change.approve` |
| Lizenzen, Geräteimport / Ablaufliste, Export | `ci.write` / `ci.internal` |
| Warteschlangen, Tags, Regeln, wiederkehrende Tickets, Nachfragen, Vorlagen, Matrix, Dienste, Ereignisquellen verwalten | `tenant.write` |
| Öffentliche Statusseite schalten, Adresse erneuern / Adresse sehen | `tenant.write` / `ticket.internal` |
| Zentrale sehen / alle Prüfungen jetzt ausführen | `ticket.internal` / `ticket.write` |
| Gruppen und Vorlagen der Statusseite pflegen, E-Mail-Abonnenten sehen und austragen | `tenant.write` |
| Nachbetrachtung schreiben / Monatsbericht Verfügbarkeit | `ticket.write` / `ticket.internal` |
| Überwachung einrichten, sofort prüfen / sehen | `tenant.write` / `ticket.internal`; Kunden sehen nur die Verfügbarkeit ihrer Dienste |
| Interne Fristen festlegen / sehen und auswerten | `tenant.write` / `ticket.internal`; Kunden nie |
| Statusseite, Abonnement | `partner.read`; Kunden sehen allgemein freigegebene und eigene Einträge |
| Bewertung | nur Kunden, einmal je Lösung |

Die Datenbank gibt externen Benutzern aus den internen Tabellen keine Zeile heraus. Statusseite und Bewertung laufen über eigene Endpunkte unter `/api/v1/portal/`.

## Entscheidungen

- **Makros** wirken ganz oder gar nicht. Vor dem Ausführen zeigt der Dialog jede Wirkung, der Text bleibt änderbar.
- **Geplant senden:** Schreibt der Kunde vorher, ist das Ticket dann gelöst oder die Person nicht mehr aktiv, geht nichts hinaus; die Nachricht bleibt am Ticket stehen und es kommt ein Hinweis. Ein Termin sendet genau einmal. Dateien lassen sich nicht planen.
- **Eskalation:** höchstens eine offene je Ticket, sie endet spätestens mit der Lösung. Der Grund des Teams ist intern; der Kunde sieht nur, dass er selbst nachgehakt hat. Hinweise gehen an Zuständige, Beobachter und das Team der Warteschlange, sonst an alle, die Tickets bearbeiten.
- **Abschlussart** ist freiwillig, intern und steht in der Qualitätsauswertung.
- **Problem und Change** sind eigene Tabellen statt einer weiteren Art von `task`: Sie können mehrere Kunden betreffen, haben keine Kundenfrist und sind für Kunden nie sichtbar.
- **Risiko** ist Auswirkung mal Eintrittswahrscheinlichkeit. Kritikalität, Zahl und Kunden der verknüpften und davon abhängigen Geräte können die eigene Einschätzung nur verschärfen. Alle Gründe stehen am Change.
- **Genehmigung:** Hat eine zweite Person `change.approve`, darf niemand den eigenen Change genehmigen. In Betrieben mit nur einer berechtigten Person bleibt die eigene Genehmigung möglich und steht im Verlauf.
- **Nach dem Entwurf** sind Inhalt, Risiko, Pläne und Zeiten gesperrt. Ändern heißt zurück in den Entwurf und neu genehmigen. Ein Trigger setzt das durch.
- **Notfall:** Die Umsetzung beginnt sofort. Abschließen geht erst, wenn über die Genehmigung entschieden ist; eine Ablehnung bleibt sichtbar.
- **Konflikte** sind Hinweise und sperren nichts.
- **Regeln** laufen einmal beim Anlegen. Eine per Regel gesetzte Priorität bleibt, bis Auswirkung oder Dringlichkeit geändert werden.
- **Duplikat:** Nachrichten, Dateien und Zeiten bleiben am geschlossenen Ticket, beide Tickets verweisen aufeinander. Zusammenführen lässt sich nicht zurücknehmen.
- **Unter-Tickets** haben eine Ebene, denselben Kunden und sind für ihn sichtbar. Das übergeordnete Ticket lässt sich erst lösen, wenn alle gelöst sind.
- **Erstlösung** heißt: gelöst ohne Weitergabe und ohne Wiedereröffnung. Duplikate zählen im Bericht nicht.
- **Ablaufwarnungen** gehen je Stufe genau einmal an alle mit `ci.write`, in der Anwendung und auf Wunsch per E-Mail. Was sich selbst verlängert, warnt nicht.

## Aufbau der Statusseite

Kundenportal und öffentliche Seite zeigen dasselbe Gerüst aus `status-view.ts`; der Unterschied liegt allein darin, welche Dienste und Meldungen jemand sehen darf.

- **Stand:** der schlechtere Wert aus Statusmeldungen und Prüfungen. Der Haken „Stand aus Prüfungen“ am Dienst schaltet den Einfluss der Prüfungen ab.
- **Kopf:** Gesamtlage, Verfügbarkeit, Dienste in Betrieb, Störungen und ihre mittlere Dauer in 90 Tagen; darunter Suche, Filter und die letzten 14 Tage.
- **Gruppen:** Unter *Statusseite → Einrichtung* anlegen; Reihenfolge der Gruppen und der Dienste darin ist frei. Leser klappen Gruppen zu, eine Gruppe mit Störung bleibt offen. Wird eine Gruppe gelöscht, stehen ihre Dienste ohne Gruppe da.
- **Dienst im Einzelnen:** Verfügbarkeit für 24 Stunden, 7, 30 und 90 Tage; ein Klick zeigt Ausfälle und Meldungen der letzten 90 Tage. Antwortzeiten erscheinen nur bei Prüfungen mit dem Haken „Antwortzeiten auf der Statusseite zeigen“, höchstens 7 Tage zurück. Zeit ohne Messung heißt „keine Daten“.
- **Archiv:** alle abgeschlossenen Meldungen nach Monaten in Europe/Berlin mit Dauer.
- **Wartungskalender:** geplante Wartungen als Monatsblatt, jede einzeln als .ics.
- **Vorlagen:** füllen Titel, Schwere und Text einer neuen Statusmeldung vor.
- **Nachbetrachtung:** Ursache und Maßnahmen zu einer gelösten Störung. Ohne den Haken „Veröffentlichen“ bleibt sie intern; mit ihm sehen sie alle, die die Meldung sehen.
- **Monatsbericht:** *Überwachung → Monatsbericht* liefert Verfügbarkeit, Ausfallzeit und Ausfälle je Prüfung als CSV, für alle oder einen Kunden. Er enthält nur Prüfungen, die es noch gibt.
- **Aufrufe:** `components/<ID>`, `history?month=JJJJ-MM`, `calendar`, `events/<ID>/calendar` unter `/api/v1/portal/status` und `/api/v1/public/status/<Schlüssel>`.

## Zentrale

*Statusseite → Zentrale* zeigt dem Team die ganze Lage und lädt sich jede Minute neu: Kennzahlen, offene Probleme mit Ticket, alle Kunden und eigenen Anwendungen, laufende Meldungen, letzte Ereignisse. Den Zustand von Nexora selbst sieht nur, wer `system.read` hat. Code: `status-center.ts`, Aufruf `GET /api/v1/itsm/status-center`.

- **Alle jetzt prüfen** stellt jede laufende Prüfung sofort an, höchstens dreimal je Minute.
- **Großanzeige** füllt den Bildschirm, etwa für einen Monitor im Büro.
- Im Wartungsfenster und bei pausierten Prüfungen entsteht kein Problem. „Messung überfällig“ heißt: Nexora hat länger nicht gemessen als vorgesehen.

## Öffentliche Statusseite

Ab Werk aus. Unter „Statusseite“ einschalten; die Adresse erscheint dort und lässt sich kopieren und erneuern. Beim Erneuern gilt die alte Adresse sofort nicht mehr, beim Ausschalten bleibt sie für später erhalten.

- **Inhalt:** nur Dienste und Meldungen mit dem Haken für die öffentliche Statusseite; Abgeschlossenes steht im Archiv. Entwürfe, Meldungen für einzelne Kunden und Dienste eines Kunden lassen sich nicht öffentlich machen; die Datenbank und die Abfrage prüfen das zusätzlich. Freitext prüft niemand: Mit einer Meldung werden alle ihre Texte öffentlich, auch frühere Updates.
- **Feste Adresse:** `https://<Kundenportal>/status`. Sie gehört je Installation einem Mandanten; ein zweiter bekommt `STATUS_ADDRESS_TAKEN`. Der Haken steht unter *Einrichtung*. Wer `/status` der internen Adresse aufruft, landet dort.
- **Bild für die eigene Website:** `…/badge.svg` zeigt die Gesamtlage; die Seite bietet den fertigen Text zum Einbinden an.
- **Adresse mit Schlüssel:** `https://<Adresse>/portal/#/status-page/<Schlüssel>`. Der Schlüssel hat 43 Zeichen und ist aus dem Serverschlüssel abgeleitet; gespeichert ist nur seine Prüfsumme. Ein neuer `APP_ENCRYPTION_KEY` macht die Adresse ungültig; dann einmal erneuern.
- **Als Daten:** `GET /api/v1/public/status/<Schlüssel>` liefert dasselbe als JSON, höchstens 120 Abrufe je Minute und Absenderadresse. Zustände: `operational`, `maintenance`, `degraded`, `partial`, `major`.
- **Atom-Feed und Wartungskalender:** `…/feed` und `…/calendar` (.ics) unter derselben Adresse; das Programm des Lesers fragt sie selbst ab.
- **Per E-Mail:** Besucher tragen Adresse und Sprache ein und bestätigen über einen Link; jede Meldung hat einen Abmeldelink. Beides verlangt einen Klick auf der Seite, damit kein Virenscanner bestätigt oder abmeldet. Die Schaltfläche erscheint nur, wenn E-Mails wirklich versendet werden und nicht auf bestimmte Empfänger beschränkt sind. Die Antwort ist immer dieselbe und verrät nicht, ob eine Adresse bekannt ist. Grenzen: 5 Anfragen in 10 Minuten je Absenderadresse, eine Mail in 30 Minuten je Adresse, 100 je Stunde und 5000 Abonnenten je Mandant. Unbestätigtes wird nach zwei Tagen gelöscht, Abgemeldetes sofort. Links sind aus dem Serverschlüssel abgeleitet, gespeichert ist die Prüfsumme. Code: `status-mail.ts`.
- **Suchmaschinen** werden per Kopfzeile und Meta-Angabe gebeten, die Seite nicht aufzunehmen. Das ist eine Bitte, kein Schutz.
- Die Seite läuft auf demselben Server wie die Anwendung. Fällt er aus, ist auch sie nicht erreichbar.

## Überwachung

Nexora prüft fremde Anwendungen selbst: *Statusseite → Überwachung → Prüfung anlegen*. Code: `monitor.ts` (Ablauf), `monitor-routes.ts` (API), `uptime.ts` (Verfügbarkeit), Netzaufrufe in `outbound.ts`.

| Art | Was geprüft wird |
| --- | --- |
| Webseite oder Dienst (HTTP) | Erreichbar in der Zeitgrenze, Statuscode, auf Wunsch ein Text, der vorkommen muss oder nicht vorkommen darf, gültiges Zertifikat, auf Wunsch der Wert eines JSON-Felds, etwa `status` = `ok` |
| Zertifikat (TLS) | Verbindung zu `name:port` mit gültigem Zertifikat; warnt vor dem Ablauf |
| Mailserver | Begrüßung von SMTP, IMAP oder POP3; auf 465, 993 und 995 gleich verschlüsselt |
| DNS-Eintrag | A, AAAA, CNAME, MX, NS oder TXT ist vorhanden oder hat den erwarteten Wert |
| Nexora selbst | Anwendung mit Hintergrunddienst, Mailversand oder Sicherung mit Speicherplatz; verlangt `system.read` |
| Offener Port (TCP) | Verbindung zu `name:port` kommt zustande |
| Lebenszeichen | Die fremde Aufgabe, etwa eine Sicherung, ruft am Ende eine geheime Adresse auf. Bleibt der Aufruf länger aus als Abstand und Kulanz, gilt das als Ausfall. |

Kein Ping: Der verlangt besondere Rechte im Server. Eine Portprüfung sagt mehr aus.

- **Anwendung aufnehmen:** Adresse eingeben; Nexora schlägt Prüfungen für Webseite, Zertifikat, Namensauflösung und Mailempfang vor und probiert jede einmal aus. Geprüft wird nur die eingegebene Adresse, es wird nicht nach weiteren Diensten gesucht. Dienst und Prüfungen entstehen in einem Schritt (`/monitors/suggest`, `/monitors/bundle`).
- **Ausfall:** erst nach der eingestellten Zahl von Fehlversuchen (Vorgabe zwei). Das Team bekommt einen Hinweis in der Anwendung. Mit Kunde entsteht auf Wunsch ein Ticket, mit Dienst eine Statusmeldung: öffentlich nur bei öffentlichem Dienst, beim Dienst eines Kunden nur für ihn. Mehrere Prüfungen eines Dienstes teilen sich eine Meldung.
- **Erholung:** Ausfall und Statusmeldung enden von selbst. Das Ticket wird gelöst, wenn niemand zugewiesen ist, sonst bekommt es eine interne Notiz. Kehrt der Ausfall binnen einer Stunde zurück, lebt dasselbe Ticket wieder auf.
- **Kein Ticket** entsteht bei gesperrtem oder archiviertem Kunden; der Ausfall nennt das.
- **Wartung:** Läuft für den Dienst eine Wartung, gibt es weder Alarm noch Ausfallzeit. Das gilt auch für eine geplante Wartung in ihrem Zeitraum, die niemand auf „Läuft“ gesetzt hat.
- **Verfügbarkeit** ist Zeit, nicht Zahl der Versuche: gemessene Zeit ohne Ausfälle, ab dem ersten Fehlversuch gerechnet, auf zwei Stellen abgerundet, Tage in Europe/Berlin. Wartung und Zeiten, in denen Nexora selbst nicht lief, zählen nicht; nach einem Neustart beginnen die Fehlversuche von vorn.
- **Statusseiten:** Dienste mit Prüfung zeigen 90 Tage als Leiste mit Prozentwert, bei mehreren Prüfungen je Tag den schlechtesten Wert. Ziel, Grund, Name der Prüfung und Kunde erscheinen dort nie. Auch pausierte Prüfungen zeigen ihren Verlauf.
- **Aufbewahrung:** Messwerte 7 Tage, Tageswerte 400 Tage, Ausfälle bis zum Löschen der Prüfung. Antwortinhalte werden nicht gespeichert.
- **Grenzen:** 200 aktive Prüfungen je Mandant, Abstand 1 bis 60 Minuten, Lebenszeichen 1 Minute bis 31 Tage, höchstens drei Weiterleitungen, Textsuche in den ersten 512 KB.
- **Schutz:** nur öffentliche Adressen, auch hinter Namen und Weiterleitungen; eigene Netze gibt der Betreiber je Ziel mit `OUTBOUND_PRIVATE_HOSTS` frei. Keine Zugangsdaten in der Adresse.
- **Adresse für das Lebenszeichen:** `GET` oder `POST /api/v1/public/heartbeat/<Geheimnis>`, nur einmal angezeigt, erneuerbar, gespeichert ist die Prüfsumme. Sie steht nicht im Zugriffsprotokoll der Anwendung; ein vorgeschalteter Server kann sie protokollieren.

## Statusmeldungen per E-Mail

Ab Werk aus. Portalbenutzer schalten sie bei „Benachrichtigungen einstellen“ oder im Konto ein, Mitarbeitende in ihren Einstellungen. Für Ansprechpartner ohne Zugang setzt der Betrieb einen Haken am Ansprechpartner; hat die Person einen Zugang, gilt ihre eigene Einstellung. Es bekommt nur Nachricht, wer die Meldung auch sehen dürfte. Der Versand folgt dem Postausgang und ist damit ab Werk gesperrt. Vorlage: `customer_service_status`.

## Interne Fristen (OLA)

Unter ITSM-Einstellungen, Warteschlangen, je Team eintragen, binnen wie vieler Stunden ein Ticket übernommen und weitergegeben oder gelöst sein soll. Leer heißt: keine Frist.

- Die Uhr beginnt, wenn das Ticket in die Warteschlange kommt, auch bei Wiedereröffnung. Übernommen ist es mit der ersten Zuweisung danach; war beim Eintreffen schon ein Mitglied des Teams zuständig, gilt es sofort als übernommen. Sie endet mit Wechsel der Warteschlange, Lösung oder Storno.
- Gerechnet wird in der Geschäftszeit der Standard-SLA. Ein Team kann stattdessen eine andere SLA-Regel wählen, etwa für die Bereitschaft; es gelten deren Zeiten, Feiertage und Wartegründe. Diese Regeln gelten so, wie sie beim Eintreffen waren.
- „Eigene Zeiten je Priorität“ überschreibt die Ziele nur für die eingetragenen Prioritäten (Migration 0081). Wird ein Ticket hoch- oder herabgestuft, gilt das Ziel der neuen Priorität, gerechnet ab dem Eintreffen und nach der aktuellen Einstellung des Teams. Hat eine Priorität kein Ziel, zählt das Ticket in der Auswertung nicht mit.
- Überschreitungen melden sich einmal, in der Anwendung und per E-Mail (Vorlage „Team: Interne Frist überschritten“; je Person unter Benachrichtigungen abschaltbar): fehlende Übernahme beim Team, fehlender Abschluss bei der zuständigen Person. Hat das Team keine Mitglieder, erfahren es alle mit `ticket.write`.
- Die Auswertung steht unter Servicequalität und zählt Tickets, die im Zeitraum eintrafen. Sie gilt je Team, nicht je Person. Die Filter für Kunde und Kategorie wirken auf sie nicht.
- Kunden sehen davon nichts; die Datenbank gibt ihnen keine Zeile heraus.

## Eigene Status

Unter *ITSM-Einstellungen → Warteschlangen und Tags* gibt der Betrieb eigene Namen vor, etwa „Ersatzteil bestellt“ (Tabelle `ticket_state`, 0066). Jeder zählt als „In Arbeit“ oder „Wartet“ mit Grund. Der Knopf *Eigener Status* am Ticket setzt ihn und wechselt den festen Status dahinter mit; Liste, Board und Verlauf zeigen den eigenen Namen, die Liste filtert danach.

- Fristen, Regeln und Kundenanzeige richten sich allein nach dem festen Status. Kunden sehen den eigenen Namen nie.
- Jeder andere Statuswechsel, auch durch die Antwort des Kunden, beendet den eigenen Status.
- Worauf ein eigener Status zählt, ist nach dem Anlegen fest. Nicht mehr Gebrauchtes wird stillgelegt, nicht gelöscht.
- Neue feste Status, eigene Übergänge und eigene Status für andere Vorgänge gibt es nicht. Die iPhone-App zeigt den festen Status.

## Ereigniseingang

Unter ITSM-Einstellungen, Ereigniseingang, eine Quelle anlegen. Der Schlüssel erscheint einmal; gespeichert wird nur sein Prüfwert.

```
POST /api/v1/events/<Quelle>
Authorization: Bearer <Schlüssel>
X-Nexora-Timestamp: <Unix-Sekunden>
X-Nexora-Signature: sha256=<HMAC-SHA-256 über "<Zeitstempel>.<Rumpf>" mit dem Schlüssel>

{"key": "server1/disk", "status": "firing", "severity": "critical", "title": "Speicher fast voll",
 "description": "", "device": "server1", "customer": "10001"}
```

`key` kennzeichnet die Störung, `status` ist `firing` oder `resolved`, `severity` ist `critical`, `high`, `medium` oder `low`. `device` ist Name, Nummer, Serien- oder Inventarnummer, `customer` die Kundennummer.

- Der Zeitstempel darf höchstens 5 Minuten abweichen; dieselbe Signatur zählt nur einmal (409).
- Gleiche Meldungen werden gebündelt. Kommt eine Meldung binnen 60 Minuten nach der Entwarnung wieder, öffnet sie das alte Ticket.
- Eine Entwarnung löst das Ticket, wenn alle seine Meldungen entwarnt sind und niemand zugewiesen ist; sonst entsteht eine interne Notiz.
- Ohne erkannten Kunden landet die Meldung unter Meldungen zum Zuordnen.
- Je Quelle und Absenderadresse sind 120 Anfragen in der Minute möglich. Das Empfangsprotokoll reicht 90 Tage zurück.

Der Eingang ist mit selbst signierten Anfragen getestet, nicht mit einem bestimmten Produkt.

### Alertmanager, Grafana und Uptime Kuma

Diese Systeme können das eigene Verfahren nicht unterschreiben. Beim Anlegen der Quelle die Art wählen; sie steht danach fest. Die Oberfläche kennzeichnet solche Quellen mit „Ohne Signatur“ und zeigt nach dem Anlegen, wo Adresse und Schlüssel hingehören.

```
POST /api/v1/events/<Quelle>/alerts
Authorization: Bearer <Schlüssel>
```

| Art | Schlüssel eintragen | Störung erkannt an | Gebaut nach |
|---|---|---|---|
| Prometheus Alertmanager, Webhook Fassung 4 | `http_config.authorization.credentials` | `fingerprint` | [Konfiguration](https://github.com/prometheus/alertmanager/blob/main/docs/configuration.md), [webhook.go](https://github.com/prometheus/alertmanager/blob/main/notify/webhook/webhook.go) |
| Grafana Alerting, Contact point „Webhook“ | Authorization Header, Scheme `Bearer` | `fingerprint` | [Webhook notifier](https://github.com/grafana/grafana/blob/main/docs/sources/alerting/configure-notifications/manage-contact-points/integrations/webhook-notifier.md) |
| Uptime Kuma, Benachrichtigung „Webhook“ mit `application/json` | zusätzliche Kopfzeilen | Nummer des Monitors | [webhook.js](https://github.com/louislam/uptime-kuma/blob/master/server/notification-providers/webhook.js), [monitor.js](https://github.com/louislam/uptime-kuma/blob/master/server/model/monitor.js) |

**Nicht gegen das echte System geprüft.** Getestet sind Rümpfe nach den genannten Beschreibungen. HTTP Basic gibt es nicht, weil alle drei die Kopfzeile `Authorization` frei setzen können.

- Jeder Alarm einer Anfrage zählt einzeln, höchstens 200. Fällt einer aus, bleiben die übrigen; Abgeschnittenes und Unbrauchbares steht im Empfangsprotokoll.
- Wiederholte Zustellungen werden gebündelt. Trifft ein Alarm ein, dessen Entwarnung mit demselben Beginn schon da war, geschieht nichts.
- Titel: Anmerkung `summary` oder `title`, sonst `alertname`; Beschreibung: `description` oder `message`. Weitere Labels und Adressen gelangen nicht ins Ticket, weil Kunden es sehen können.
- Schwere: Label `severity` (`critical`, `page` / `high`, `error` / `warning` / `info`, `low`), sonst hoch. Ein Ausfall in Uptime Kuma ist immer hoch.
- Gerät: Label `hostname`, `host`, `nodename` oder `instance` ohne Anschluss; bei Uptime Kuma Rechnername, Adresse oder Name des Monitors. Kunde: Label `customer`, bei Uptime Kuma der Tag „Kunde“ mit der Kundennummer.
- Ohne Signatur gibt es keinen Schutz gegen Mitlesen des Schlüssels am sendenden System: je System eine eigene Quelle anlegen, auf einen Kunden begrenzen und den Schlüssel bei Verdacht erneuern.

### Zählerstände und Messwerte

```
POST /api/v1/events/<Quelle>/readings

{"readings": [{"device": "DR-77", "unit": "Seiten", "value": "1200", "readAt": "2026-03-02T08:00:00Z"},
              {"device": "DR-77", "unit": "Toner %", "value": "18", "kind": "gauge"}]}
```

Quellen im eigenen Format unterschreiben wie oben, die übrigen senden nur den Schlüssel. Bis zu 100 Werte, alle oder keiner. `kind` ist `counter` (läuft nur vorwärts) oder `gauge` (steigt und fällt); ohne Angabe gilt, was der Wert bisher war, sonst `counter`. Derselbe Zeitpunkt zählt nur einmal. Ein unbekanntes Gerät wird abgewiesen. Damit lösen Wartungspläne aus: [Werkstatt und Wartung](werkstatt-und-wartung.md). Kein Überwachungssystem sendet diesen Aufbau von sich aus; es braucht ein Skript.

## Was fehlt

- Öffentliche Statusseite auf einem eigenen Server.
- Abonnenten der öffentlichen Seite bekommen alle öffentlichen Meldungen; eine Auswahl einzelner Dienste gibt es nur mit Zugang.
- Benutzerdefinierte Felder und mehrstufige Genehmigungen.
- Zabbix, Checkmk und andere Systeme mit eigenem Aufbau; sie brauchen ein Skript für das eigene Format.
- Automatische Inventarisierung (kein Durchsuchen von Netzen) und Abgleich von Lizenzen mit Herstellern.
- Zertifikate fragt nur die Überwachung ab; Ablaufdaten im Inventar und Domains werden weiter von Hand oder per Import gepflegt.
- Überwachung: Ping, DNS, Anmeldung mit Zugangsdaten oder eigenen Kopfzeilen, Messung von mehreren Standorten und Hinweise per E-Mail oder SMS. Fällt die eigene Internetleitung aus, gelten alle Ziele als ausgefallen.
- Die Statusseite läuft auf demselben Server wie Nexora. Fällt dieser ganz aus, ist auch sie nicht erreichbar.
- Vertragsdeckung am Ticket kommt aus dem Vertragsmodul.

## Telefonanlage anbinden

Allgemeine Schnittstelle für jede Anlage und jedes Telefon, das beim Klingeln, Abheben und Auflegen eine Adresse aufrufen kann. Geprüft ist sie gegen eine Ersatzanlage im Test, **nicht gegen ein bestimmtes Produkt**.

1. ITSM-Einstellungen, Telefonanlage, „Anlage anbinden“. Die Adresse samt Schlüssel erscheint einmal; gespeichert wird nur der Prüfwert.
2. In der Anlage je Ereignis eine Adresse eintragen (GET, oder POST als Formular oder JSON):

```
https://<Adresse>/api/v1/telephony/<Anlage>/events?key=<Schlüssel>&event=ringing&number=<Rufnummer>&extension=<Durchwahl>&call=<Kennung>
```

| Angabe | Bedeutung |
|---|---|
| `event` | `ringing` klingelt, `answered` abgehoben, `ended` aufgelegt, `missed` verpasst |
| `number` | Rufnummer des Anrufers, auch als SIP-Adresse; unterdrückte Nummern gelten als unbekannt |
| `extension` | klingelnde Durchwahl; ohne Zuordnung zu einer Person sehen alle im Service Desk den Anruf |
| `call` | Kennung des Gesprächs aus der Anlage. Empfohlen: ohne sie wird ein Anruf an der Rufnummer wiedererkannt |

3. Durchwahlen den Personen zuordnen. Dann sieht nur diese Person den Anruf.
4. Zum Wählen die Adresse der Anlage mit den Platzhaltern `{number}` und `{extension}` eintragen, in der Adresse oder im Inhalt. Erst klingelt das eigene Telefon, dann die Gegenstelle. Der Wert für `Authorization` wird verschlüsselt gespeichert und nie angezeigt. Anlagen im eigenen Netz gibt der Betreiber mit `OUTBOUND_PRIVATE_HOSTS` frei.

- Klingelt es an mehreren Apparaten, zählt der Anruf nur als verpasst, wenn niemand abhebt und niemand ihn übernimmt. Je Rufnummer steht höchstens ein offener Rückruf auf der Liste.
- Nur laufende Gespräche liegen in `live_call`; mit dem Auflegen verschwindet die Zeile. Ein Klingeln ohne weitere Meldung blendet sich nach zwei Minuten aus.
- Der Schlüssel steht in der Adresse, weil Telefone meist nichts anderes können. Das eigene Protokoll enthält ihn nicht; vorgeschaltete Server sollten Parameter nicht mitschreiben. Mit dem Schlüssel lassen sich nur Anrufe melden, nichts lesen.
- Die Oberfläche fragt alle drei Sekunden nach, solange das Fenster sichtbar ist.
