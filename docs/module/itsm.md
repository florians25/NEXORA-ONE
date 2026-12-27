# Modul ITSM

Warteschlangen, Regeln, Major Incidents, Probleme, Changes, Statusseite, Servicequalität, Lizenzen und Ereigniseingang. Code: `apps/api/src/modules/itsm/`, Regeln ohne Datenbank: `packages/domain/src/itsm.ts`, Migration `0014_itsm.sql`.

## Umfang

| Bereich | Was es tut |
| --- | --- |
| Tickets | Warteschlangen mit Mitgliedern und Standard je Kategorie, Tags, Checklisten mit Vorlagen, Unter-Tickets, verwandte Tickets, Zusammenführen als Duplikat, Antwortvorlagen, einstellbare Prioritätsmatrix, automatisches Schließen gelöster Tickets, Kopieren, Beobachter mit eigenen Hinweisen. |
| Telefonannahme | Anrufer über Rufnummer, Name oder Nummer finden, Kundenlage auf einen Blick (offene Tickets, Störungen, Werkstatt, Fristen, Verträge, Anrufe), Schnellvorlagen mit Leitfragen, Hinweise auf ähnliche Tickets und bekannte Fehler, Lösung am Telefon, neue Kunden und Ansprechpartner im selben Schritt, Gesprächsdauer als Arbeitszeit. Der Abschluss läuft in einer Transaktion; dieselbe Kennung legt nichts doppelt an. |
| Rückrufe und Wiedervorlagen | mit Fälligkeit, Zuständigkeit, Versuchen und Hinweis bei Fälligkeit; auch am Ticket |
| Zuordnungsregeln | Bedingungen auf Kategorie, Kunde, Absender und Stichwort; setzen Warteschlange, Person, Priorität und Tag. Testlauf mit Beispiel oder den letzten 50 Tickets, Protokoll am Ticket. |
| Major Incident | Ausrufen, Verantwortlicher, Tickets, Geräte und Kunden, Verlauf, Kunden-Update in alle verknüpften Tickets, gesammelt lösen, Zusammenfassung vor dem Abschluss. |
| Problem | Ursache, Workaround, bekannter Fehler; am Ticket erscheinen passende bekannte Fehler. Verknüpft mit Tickets, Geräten, Changes und Major Incidents. |
| Change | Standard, Normal, Notfall; Risikomatrix mit Begründung aus der CMDB, Genehmigung, Pläne, Wartungsfenster und Sperrzeiten, Kalender mit Konflikthinweis, Durchführung, Prüfung. |
| Statusseite | Dienste, Störungen, geplante Wartungen, Updates, Abonnement in der Anwendung. |
| Qualität | Fristerfüllung, Erstlösung, Wiedereröffnung, Rückstand und Bewertung nach Monat, Kunde oder Kategorie; Absprung in die Ticketliste, CSV. |
| CMDB | Lizenzen mit Zuweisung und Über-/Unterlizenzierung, Ablaufliste und Ablaufwarnung, Gerätevorlagen, Geräteimport und -export als CSV. Inventar der Kunden: `docs/module/inventar.md`. |
| Ereigniseingang | Signierter Webhook für beliebige Überwachungssysteme, siehe unten. |

**Telefonanlage:** Meldet die Anlage Anrufe, erscheint der Anrufer in der Kopfzeile. Ein Klick übernimmt ihn in die Telefonannahme. Verpasste Anrufe stehen im Verlauf und auf Wunsch als Rückruf auf der Liste. Rufnummern wählen über die Anlage. Einrichtung: Abschnitt „Telefonanlage anbinden“. Ohne Anlage öffnen Rufnummern das Telefonprogramm des Geräts; Softphones können auch `https://<Adresse>/#/desk?number=<Rufnummer>` aufrufen. Gespräche werden nicht aufgezeichnet.

**Datenschutz:** Rufnummer, Name und Notiz eines Anrufs stehen nicht im Änderungsprotokoll. Die Löschfrist „Anrufe und erledigte Rückrufe“ ist je Mandant einstellbar. Kennzahlen gelten für das Team, nicht je Person.

## Datenmodell

`service_call` · `follow_up` · `task_watcher` · `ticket_template` · `itsm_settings` · `ticket_queue` · `ticket_queue_member` · `ticket_tag` · `task_tag` · `task_relation` · `task_step` · `step_template` · `reply_template` · `assignment_rule` · `assignment_log` · `problem` · `change_template` · `change_request` · `maintenance_window` · `major_incident` · `itsm_link` · `itsm_journal` · `status_component` · `status_event` · `status_event_scope` · `status_event_update` · `status_subscription` · `ticket_rating` · `license` · `license_assignment` · `ci_template` · `event_source` · `event_alert` · `event_delivery` · `telephony_source` · `telephony_extension` · `live_call`.

`task` erhält Warteschlange, übergeordnetes Ticket, führendes Ticket, Tags, Zähler für Wiedereröffnung und Weitergabe sowie das Ergebnis der beiden Fristen bei der Lösung.

## Rechte

| Aktion | Recht |
| --- | --- |
| Warteschlange, Tags, Checkliste, Verknüpfungen, Major Incident, Statusmeldungen | `ticket.write` |
| Problem lesen / schreiben | `problem.read` / `problem.write` |
| Change lesen / schreiben / genehmigen, Change-Vorlagen | `change.read` / `change.write` / `change.approve` |
| Lizenzen, Geräteimport / Ablaufliste, Export | `ci.write` / `ci.internal` |
| Warteschlangen, Tags, Regeln, Vorlagen, Matrix, Dienste, Ereignisquellen verwalten | `tenant.write` |
| Statusseite, Abonnement | `partner.read`; Kunden sehen allgemein freigegebene und eigene Einträge |
| Bewertung | nur Kunden, einmal je Lösung |

Die Datenbank gibt externen Benutzern aus den internen Tabellen keine Zeile heraus. Statusseite und Bewertung laufen über eigene Endpunkte unter `/api/v1/portal/`.

## Entscheidungen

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
- **Ablaufwarnungen** gehen je Stufe genau einmal an alle mit `ci.write`, nur in der Anwendung. Was sich selbst verlängert, warnt nicht.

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

Der Eingang ist mit selbst signierten Anfragen getestet, nicht mit einem bestimmten Produkt. Systeme, die diese Signatur nicht erzeugen können, brauchen ein kleines Skript dazwischen.

## Was fehlt

- Statusmeldungen und Ablaufwarnungen per E-Mail; es gibt sie nur im Benachrichtigungszentrum.
- Öffentliche Statusseite ohne Anmeldung.
- Benutzerdefinierte Felder und mehrstufige Genehmigungen.
- Automatische Inventarisierung und Abgleich von Lizenzen mit Herstellern.
- Zertifikate und Domains werden nicht abgefragt; das Ablaufdatum wird von Hand oder per Import gepflegt.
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
