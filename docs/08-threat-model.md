# Threat Model

Stand Phase 2. Schutzgüter: Kundenstammdaten, Tickets und Dateien, Arbeitszeiten, Zugänge, Postfach-Kennwort, Protokoll; später Rechnungen und Zahlungsdaten.

| Bedrohung | Maßnahme | Nachweis |
|---|---|---|
| Zugriff auf fremde Mandanten oder Kunden (IDOR) | Row Level Security, zusammengesetzte Fremdschlüssel, 404 statt 403 | `isolation.test.ts` |
| Auslesen interner Felder über Filter oder Sortierung | Feldrechte im OData-Modell | `isolation.test.ts` |
| SQL-Injection | gebundene Parameter, Namen nur aus dem Modell, eigener Filter-Parser | `odata.test.ts` |
| Rechteausweitung durch Benutzerverwalter | Vergabe und Verwaltung nur im Rahmen eigener Rechte | `auth.test.ts` |
| Kontoübernahme zwischen Mandanten | kein Einmal-Link für Konten mit mehreren Mandanten | `auth.test.ts` |
| Passwort-Raten | Sperre je Quelle und Konto, Rate-Limit, scrypt, gleiche Antwort für unbekannte Konten | `auth.test.ts` |
| Sitzungsdiebstahl | HttpOnly, SameSite=Strict, Token nur gehasht, Ablauf, Widerruf | `auth.test.ts` |
| CSRF | Token, Herkunftsprüfung, `Sec-Fetch-Site` | `auth.test.ts` |
| XSS | OpenUI5-Escaping, CSP ohne `unsafe-eval` und ohne Inline-Skripte | Browser-Tests laufen mit aktiver CSP |
| Wiederverwendung von TOTP-Codes | jeder Zeitschritt einmal gültig, Geheimnis AES-256-GCM-verschlüsselt | `auth.test.ts` |
| Manipulation des Protokolls über die Anwendung | nur Leserecht, Trigger gegen Ändern und Löschen | `isolation.test.ts` |
| Überlastung | Größenlimits, Rate-Limit, Abfrage-Timeout 15 s, höchstens 100 Batch-Anfragen | teilweise in `odata.test.ts` |
| Schadhafte Dateien | Typ und Inhalt geprüft, Auslieferung nur nach Rechteprüfung, optional ClamAV | `communication.test.ts`; dort mit nachgestelltem Scanner, echtes ClamAV nur von Hand geprüft |
| Fremde Mail in ein Ticket einschleusen | signierte Referenz statt Betreff, Absenderprüfung, Prüfablage | `communication.test.ts` |
| Mailversand aus Testsystemen | Versand ab Werk gesperrt, an die öffentliche Adresse gebunden | `communication.test.ts` |
| Zugriff auf interne Netze über Mailserver-Adresse | private Adressen gesperrt, außer ausdrücklich erlaubt | `communication.test.ts` |
| Skripte in Artikeln | eigenes, eng begrenztes Markdown, kein HTML | `knowledge.test.ts` |
| Nachträglich geänderte Zeiten | Rohzeit unveränderlich, Korrektur als Folgeabschnitt | `time.test.ts` |
| Datenverlust | verschlüsseltes Backup, erprobter Restore | [Betrieb](12-betrieb.md) |

## Bekannte Restrisiken

- **Datenbank-Eigentümer** und Superuser können das Protokoll ändern (Trigger abschalten). Externe Verankerung von Hashes folgt in Phase 4.
- **Kontosperre:** 30 Fehlversuche in 15 Minuten aus verschiedenen Quellen sperren ein Konto kurzzeitig; ein Angreifer kann das ausnutzen.
- **Zwei-Faktor-Anmeldung ist freiwillig.** Eine Pflicht je Mandant ist noch offen.
- **Gefälschte Absender:** Ohne hinterlegten vertrauenswürdigen Prüfserver (DMARC-Ergebnis) kann eine gefälschte Kundenadresse ein neues Ticket erzeugen.
- **Mail mindestens einmal:** Bei einem Abbruch im falschen Moment kann eine Nachricht doppelt ankommen.
- **Rate-Limit je Prozess** im Arbeitsspeicher; bei mehreren Instanzen wäre ein gemeinsamer Speicher nötig.
- **Entwicklungswerkzeuge:** `npm audit` meldet moderate Schwachstellen in der Kette `@ui5/cli → pacote → sigstore`. Sie betreffen nur den Build, nicht das ausgelieferte Image. Laufzeitabhängigkeiten sind ohne Befund.
- Kein externer Penetrationstest.
