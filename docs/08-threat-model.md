# Threat Model

Stand 24.12.2026, alle Module. Schutzgüter: Stammdaten, Tickets und Dateien, Rechnungen, Zahlungs- und Bankdaten, Preise und Margen, Arbeitszeiten, Zugänge und Schlüssel, Protokoll. Alle Nachweise sind eigene Tests; eine externe Prüfung gab es nicht.

| Bedrohung | Maßnahme | Nachweis |
|---|---|---|
| Zugriff auf fremde Mandanten oder Kunden (IDOR) | Row Level Security, zusammengesetzte Fremdschlüssel, 404 statt 403; jede Route wird mit fremden Kennungen aufgerufen | `isolation.test.ts`, `idor.test.ts` |
| Auslesen interner Felder über Filter oder Sortierung | Feldrechte im OData-Modell | `isolation.test.ts` |
| Angriff aus dem Internet über das Kundenportal | auf Wunsch eigener Container ohne Datenbank und Schlüssel, Freigabeliste, Teamzugänge dort gesperrt | `portal-gateway.test.ts`, `portal-apart.spec.ts` |
| SQL-Injection | gebundene Parameter, Namen nur aus dem Modell, eigener Filter-Parser | `odata.test.ts` |
| Rechteausweitung durch Benutzerverwalter | Vergabe und Verwaltung nur im Rahmen eigener Rechte, auch bei eigenen Rollen und im Portal | `auth.test.ts`, `security.test.ts`, `portal.test.ts` |
| „Passwort vergessen“ verrät Zugänge oder öffnet sie | gleiche Antwort und Dauer mit und ohne Zugang, höchstens ein Link in 5 Minuten, 60 Minuten und einmal gültig, zweiter Faktor bleibt, Hinweis an die Person; kein Link bei mehreren Mandanten | `communication.test.ts` |
| Kontoübernahme zwischen Mandanten | kein Einmal-Link für Konten mit mehreren Mandanten; Firmenkonto wird nie still verknüpft | `auth.test.ts`, `sso.test.ts` |
| Gefälschte Anmeldetoken | Signatur, Aussteller, Verzeichnis, `state` und PKCE geprüft | `sso.test.ts`, `security.test.ts` |
| Gestohlenes App-Token | kurze Laufzeit, Erneuerung rotiert, Wiederverwendung sperrt das Gerät | `security.test.ts` |
| Offene Sitzung am fremden Rechner | frische Bestätigung vor heiklen Aktionen, Hinweis bei neuem Gerät | `security.test.ts` |
| Passwort-Raten | Sperre je Quelle und Konto, Rate-Limit, scrypt, gleiche Antwort für unbekannte Konten | `auth.test.ts` |
| Sitzungsdiebstahl | HttpOnly, SameSite=Strict, Token nur gehasht, Ablauf, Widerruf | `auth.test.ts` |
| CSRF | Token, Herkunftsprüfung, `Sec-Fetch-Site` | `auth.test.ts` |
| XSS | Escaping durch OpenUI5 und React, Artikeltexte nur aus dem eigenen Markdown-Umsetzer (maskiert jede Eingabe), CSP ohne `unsafe-eval` und ohne Inline-Skripte | Browser-Tests laufen mit aktiver CSP |
| Wiederverwendung von TOTP-Codes | jeder Zeitschritt einmal gültig, Geheimnis AES-256-GCM-verschlüsselt | `auth.test.ts` |
| Manipulation von Protokoll und Belegen | nur Leserecht, Trigger, verkettete Prüfsummen, täglicher Prüflauf | `isolation.test.ts`, `documents.test.ts`, `finance.test.ts` |
| Doppelte Rechnung, Zahlung oder Lagerbuchung | eindeutige Schlüssel in der Datenbank, Sperren, Vorgangs-UUID | `finance.test.ts`, `contracts.test.ts`, `supply.test.ts` |
| Überlastung | Größenlimits, Rate-Limit, Abfrage-Timeout 15 s, höchstens 100 Batch-Anfragen | teilweise in `odata.test.ts` |
| Schadhafte Dateien | Typ und Inhalt geprüft, Auslieferung nur nach Rechteprüfung, optional ClamAV | `communication.test.ts`; dort mit nachgestelltem Scanner, echtes ClamAV nur von Hand geprüft |
| Präparierte XML- und Archivdateien (XXE, Archivbomben) | keine externen Entitäten, Größen- und Tiefengrenzen | `documents.test.ts`, `packages/domain/test/finance.test.ts` |
| Fremde Mail in ein Ticket einschleusen | signierte Referenz statt Betreff, Absenderprüfung, Prüfablage | `communication.test.ts` |
| Mailversand aus Testsystemen | Versand ab Werk gesperrt, an die öffentliche Adresse gebunden | `communication.test.ts` |
| Zugriff auf interne Netze über Mailserver, Webhooks, Anmeldeanbieter (SSRF) | private Adressen gesperrt, Umleitungen nicht verfolgt | `communication.test.ts`, `workflow.test.ts`, `sso.test.ts` |
| Falsche Anrufmeldungen, Schlüssel der Telefonanlage in der Adresse | Schlüssel nur als Prüfwert, erneuerbar, erlaubt nur das Melden; Grenze je Absender; Zugangsdaten zum Wählen verschlüsselt und an den eingetragenen Rechner gebunden | `telephony.test.ts` |
| Falsche Meldungen im Ereigniseingang ohne Signatur (Alertmanager, Grafana, Uptime Kuma) | in der Oberfläche gekennzeichnet; Schlüssel nur als Prüfwert, erneuerbar, erlaubt nur Melden und Messwerte; Quelle auf einen Kunden begrenzbar; Grenze je Absender, je Anfrage 200 Alarme; jede Zustellung im Protokoll. Rest: Wer den Schlüssel am sendenden System liest, kann Tickets erzeugen und unbearbeitete lösen | `adapter.test.ts` |
| Geräteabgleich: Zugangsdaten zu Fernwartung und Microsoft 365, untergeschobene Gerätelisten | nur lesendes Recht nötig; Geheimnis verschlüsselt, an den Rechner gebunden, nie ausgegeben; Token nur an Microsoft Graph; private Adressen gesperrt; Übernahme nur nach Auswahl durch eine Person | `adapter.test.ts` |
| Rechteausweitung über Abläufe | ein Ablauf darf nur, was veröffentlichende und startende Person dürfen; kein freier Code | `workflow.test.ts` |
| Abfluss von Kundendaten an einen KI-Dienst | ab Werk aus, Vorschau, Schwärzung, keine internen Notizen, keine selbsttätige Änderung | `workflow.test.ts` |
| Preise und Margen im Portal | eigene Endpunkte und Feldrechte | `portal.test.ts`, `sales.test.ts` |
| Weitergegebener oder erratener Link zum Unterschreiben | 256 Bit Zufall, nur Prüfsumme gespeichert, Ablauf, Zurückziehen, Geheimnis im Rumpf statt in der Adresse; wer den Link besitzt, kann unterschreiben | `signing.test.ts` |
| Weitergegebener Lieferantenlink | Geheimnis aus dem Serverschlüssel abgeleitet, nur Prüfsumme gespeichert; gilt nur bei offener Bestellung, zeigt keine Preise, erzeugt nur eine Ankündigung ohne Bestand | `supplier-notice.test.ts` |
| Öffentliche Statusseite verrät Internes | Ab Werk aus. Nur ausdrücklich öffentliche, allgemeine Dienste und Meldungen, geprüft in Datenbank, Befehl und Abfrage; die Antwort ist auf eine feste Feldliste ohne Kennungen beschränkt. Nicht erratbarer, erneuerbarer Schlüssel, nur als Prüfsumme gespeichert, 120 Abrufe je Minute, nicht im Zugriffsprotokoll der API, `noindex` | `itsm.test.ts` „Öffentliche Statusseite“ |
| Skripte in Artikeln | eigenes, eng begrenztes Markdown, kein HTML | `knowledge.test.ts` |
| Nachträglich geänderte Zeiten | Rohzeit unveränderlich, Korrektur als Folgeabschnitt | `time.test.ts` |
| Kennzahlen verraten Betriebs- oder Personendaten | ab Werk aus, eigener Anschluss mit Schlüssel, nur Routenmuster und Summen | `observability.test.ts` |
| Datenverlust | verschlüsseltes Backup samt Anhängen; Restore im Docker-Installationstest, zuletzt am 27.12.2026 | [Betrieb](12-betrieb.md) |

## Bekannte Restrisiken

- **Datenbank-Eigentümer** und Superuser können Trigger abschalten. Prüfsummen decken das auf, liegen aber in derselben Datenbank: Wer beides neu schreibt, fällt nur mit einem außerhalb abgelegten Siegel auf. Eine automatische Ablage außerhalb gibt es nicht.
- **Kontosperre:** 30 Fehlversuche in 15 Minuten aus verschiedenen Quellen sperren ein Konto kurzzeitig; ein Angreifer kann das ausnutzen.
- **Zwei-Faktor-Pflicht ist ab Werk aus.** Der Inhaber schaltet sie unter „Sicherheit“ ein.
- **Firmenanmeldung:** Wer beim Anbieter gesperrt wird, behält eine laufende Sitzung bis zu deren Ende.
- **Virenprüfung** nur mit eingerichtetem ClamAV; sonst sind neue Dateien ungeprüft abrufbar.
- **Verlorenes Gerät:** Die App ist noch nie auf einem Gerät gelaufen; ihr lokaler Schutz ist nur im Kern getestet.
- **Adresse der öffentlichen Statusseite:** Wer sie kennt, kann sie weitergeben. Beim JSON-Abruf steht der Schlüssel im Pfad und damit in Protokollen vorgeschalteter Server. Freitext in Meldungen prüft das Programm nicht auf Kundennamen.
- **Sicherungen** liegen ab Werk auf demselben Server.
- **Gefälschte Absender:** Ohne hinterlegten vertrauenswürdigen Prüfserver (DMARC-Ergebnis) kann eine gefälschte Kundenadresse ein neues Ticket erzeugen.
- **Mail mindestens einmal:** Bei einem Abbruch im falschen Moment kann eine Nachricht doppelt ankommen.
- **Rate-Limit je Prozess** im Arbeitsspeicher; bei mehreren Instanzen wäre ein gemeinsamer Speicher nötig.
- **Entwicklungswerkzeuge:** `npm audit` meldet moderate Schwachstellen in der Kette `@ui5/cli → pacote → sigstore`. Sie betreffen nur den Build, nicht das ausgelieferte Image. Laufzeitabhängigkeiten sind ohne Befund.
- Kein externer Penetrationstest.
