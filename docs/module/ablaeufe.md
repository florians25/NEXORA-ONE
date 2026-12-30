# Modul Abläufe und Anpassung

Automatische Abläufe, Genehmigungsketten, eigene Felder, Nummernkreise und KI-Hilfe. Code: `apps/api/src/modules/workflow/`, Regeln ohne Datenbank: `packages/domain/src/workflow.ts`, `customfields.ts`, `assistant.ts`, Migration `0019_workflow.sql`.

## Umfang

| Bereich | Was es tut |
| --- | --- |
| Abläufe | Auslöser (Fachereignis, Zeitplan, von Hand), Bedingung und Schritte für Ticket, Serviceauftrag, Vertrag, Angebot, Bestellung, Eingangsrechnung, Gerät und Partner. Liste mit Verzweigungen, gleichwertige Grafik, Prüfung, Testlauf ohne Wirkung, unveränderliche Fassungen, vier Vorlagen. |
| Schritte | Verzweigung, Warten, Genehmigung, Aufgabe, Ticket anlegen, Ticket ändern oder zuweisen, Nachricht am Ticket, Benachrichtigung, E-Mail, Webhook, Ende. |
| Ausführung | Protokoll je Schritt, Fehlerwarteschlange mit erneutem Versuch und Abbruch, Zustellungen, ausgelöste Folgeabläufe. |
| Genehmigungen | Ketten mit bis zu zehn Stufen: Rolle, Person oder vorgesetzte Stelle, Betrags- oder Rabattgrenze, Frist, Eskalation, Vertretung. „Zu genehmigen“ zeigt auch offene Freigaben an Ticket, Change, Bestellung und Eingangsrechnung und führt zum Beleg. |
| Eigene Felder | Für Ticket, Partner, Gerät, Serviceauftrag, Artikel, Vertrag, Projekt: Text, Zahl, Ja/Nein, Datum, Auswahl; Pflicht, Prüfung, Reihenfolge, intern oder kundensichtbar, Fassungen, Import und Export als JSON, Filter in den Listen dieser Arten, Werte in Bedingungen und Platzhaltern. |
| Nummernkreise | Präfix und nächste Nummer. E-Mail-Texte bleiben auf der Seite Kommunikation. |
| KI-Hilfe | Zusammenfassung, Einordnung, Antwortentwurf und Wissenssuche mit Quellen am Ticket. Ab Werk aus. |

## Datenmodell

`workflow` · `workflow_version` · `workflow_run` · `workflow_run_step` · `workflow_endpoint` · `workflow_delivery` · `approval_policy` · `approval_stage` · `approval_request` · `approval_request_stage` · `approval_decision` · `approval_delegate` · `staff_manager` · `custom_field` · `custom_field_version` · `custom_value` · `ai_settings` · `ai_request`

`task.custom_values` spiegelt die Werte eigener Felder für den Listenfilter; die übrigen Listen berechnen denselben Text (`CustomValues`) nur, wenn danach gefragt wird. Fassungen, Schrittprotokoll und Entscheidungen sind in der Datenbank unveränderlich.

## Rechte

| Aktion | Recht |
| --- | --- |
| Abläufe, Ausführungen, Ketten lesen / ändern | `workflow.read` / `workflow.write` |
| Webhook-Ziele, eigene Felder, Nummernkreise | `tenant.write` |
| Eigene Genehmigungen, eigene Vertretung | alle Mitarbeitenden |
| Vorgesetzte Stelle | `user.manage` |
| Werte eigener Felder | Lese- oder Schreibrecht des Datensatzes; interne Felder nur mit dessen `*.internal` |
| KI-Hilfe nutzen / einrichten | `ai.use` / Inhaber |

Kunden erhalten aus den Tabellen des Moduls nur freigegebene Felder an ihren eigenen Datensätzen.

## Entscheidungen

- **Rechte eines Ablaufs:** Er handelt mit den aktuellen Rechten der Person, die ihn veröffentlicht hat, bei Start von Hand mit der Schnittmenge beider Personen. Fällt ein Recht weg oder wird die Person deaktiviert, stoppt der Schritt oder der Ablauf.
- **Keine freien Ausdrücke:** Bedingungen sind ein geprüfter Baum über den Feldkatalog. Es gibt weder SQL noch JavaScript. Interne Felder in Texten an Kunden lehnt die Prüfung ab.
- **Einmaligkeit:** Auslöser und Schritte tragen eindeutige Schlüssel. Ein wiederholter Auftrag löst nichts doppelt aus.
- **Schleifenschutz:** Derselbe Ablauf startet am selben Datensatz nicht erneut aus eigener Wirkung; Tiefe und Häufigkeit sind begrenzt. Der Grund steht im Protokoll.
- **Genehmigungsketten kommen hinzu.** Die Freigabe der Bestellung, der Rechnungsabgleich und die Statusregeln des Angebots bleiben unverändert. Ändert sich der Beleg, gilt die Genehmigung nicht mehr.
- **Niemand genehmigt sich selbst:** Ausgeschlossen sind die anfragende und die anlegende Person, auch über Vertretung. Bleibt niemand übrig, meldet das die Anfrage, statt durchzuwinken.
- **Die Eskalation** erweitert den Kreis der Entscheidenden, sie entscheidet nichts.
- **Webhooks:** nur https an öffentliche Adressen, geprüft bei jeder Verbindung, ohne Weiterleitungen. Ausnahmen nennt der Betrieb in `OUTBOUND_PRIVATE_HOSTS`.
- **Nummern haben kein Kürzel.** Jede Art hat ihren eigenen Bereich, die ersten beiden Stellen nennen sie: 80 Störung, 81 Anfrage, 82 Problem, 83 Änderung, 70 Reparatur, 30 Angebot, 20 Kundenauftrag, 35 Lieferung, 41 Rechnung, 51 Rechnungskorrektur und Storno, 45 Bestellung, 90 Vertrag; dazu 15 Serviceauftrag, 23 Kostenvoranschlag, 28 Projekt, 34 Eingangsrechnung, 44 Wareneingang, 50 Gerät. Den ganzen Plan enthält `number_range_plan()` in Migration `0106_service_numbers.sql`. Belege haben sieben Stellen, Artikel sechs ab 412001, Geschäftspartner sechs ab 200001. Debitoren (10001) und Kreditoren (70001) bleiben fünfstellig.
- **Umstellung:** Vergebene Belegnummern bleiben, neue Belege erhalten die neuen Nummern. Artikel mit automatisch vergebener Nummer wurden umnummeriert; die alte steht in `product.previous_number` und wird von Suche, Kasse, Scan und Datenübernahme gefunden. Selbst eingestellte Präfixe bleiben unberührt. Hat ein Bereich schon Nummern einer anderen Art ausgegeben (30 galt kurz für Rechnungen), beginnt die neue Art hinter der letzten davon, damit keine Nummer für zwei Belege steht.
- **Nummernkreise** lassen sich nur erhöhen. Rechnungen, Mahnungen, Buchungen, Zahl- und Abrechnungsläufe sowie Kunden und Lieferanten sind gesperrt.

## Webhook prüfen

```
X-Nexora-Delivery: <Kennung, bei Wiederholung gleich>
X-Nexora-Timestamp: <Unix-Sekunden>
X-Nexora-Signature: v1=<HMAC-SHA-256 über "<Kennung>.<Zeitstempel>.<Rumpf>" mit dem Geheimnis>
```

## KI-Hilfe

Ohne eigenen Schlüssel oder eigene Adresse ist nichts angebunden. Es gibt zwei Adapter: Claude-API und eine selbst betriebene Adresse mit OpenAI-kompatibler Schnittstelle. **Beide sind nur gegen einen im Test gestarteten Ersatzserver geprüft, nicht gegen einen echten Dienst.**

- Einschalten können nur Inhaber, mit Einwilligung in den Datenschutzhinweis. Neues Ziel, weniger Schwärzung oder interne Notizen verlangen eine neue Einwilligung.
- Der Schlüssel liegt verschlüsselt in der Datenbank und wird nie ausgeliefert.
- Vor jedem Senden steht die Vorschau des vollständigen Textes. Eine Prüfsumme stellt sicher, dass genau dieser Text gesendet wird. Das Protokoll reicht 90 Tage zurück.
- E-Mail, Telefon und IBAN werden ab Werk geschwärzt. Namen und Anschriften erkennt das Schwärzen nicht.
- Gesendet wird nur, was die fragende Person selbst lesen darf. Tickettext ist im Auftrag als Material gekennzeichnet; das Modell hat keine Werkzeuge. Ganz ausschließen lässt sich eine Beeinflussung des Entwurfs durch Tickettext nicht, deshalb übernimmt immer ein Mensch.
- Abläufe können keine KI aufrufen. Kein Vorschlag gibt etwas frei.

## Was fehlt

- Eigene Felder an Projekten sind intern; das Portal zeigt sie nicht. Interne Projekte haben keinen Kunden, dort scheitern die Aktionen Aufgabe und Ticket mit Hinweis.
- Die Rabattgrenze misst den eingegebenen Rabatt, nicht den Abstand zum Listenpreis.
- Wer genehmigt, sieht Nummer, Titel und Betrag auch ohne Leserecht am Beleg.
- Frei gestaltbare PDF-Vorlagen; eigene Texte je Belegart gibt es unter [Belege](belege.md#eigene-texte-je-belegart).
- Parallele Zweige und Mehrheitsentscheidungen in einer Stufe.
