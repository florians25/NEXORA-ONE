# Modul Dokumente, Aufbewahrung und Datenschutz

Keine Rechtsberatung und kein zertifiziertes Verfahren. Fristen und Vorlagen sind vor dem produktiven Einsatz von Steuer- und Rechtsberatung zu prüfen.

## Umfang

- **Dokumentenablage**: Dokumente je Kunde, Gerät, Vertrag, Auftrag, Angebot, Rechnung oder Ticket, mit Klasse, Stichwörtern, Sichtbarkeit und unveränderlichen Fassungen samt SHA-256. Upload und Virenprüfung laufen über den vorhandenen Dateidienst.
- **Gemeinsame Sicht** auf vorhandene Dateien ohne Kopie: Ticketanhänge, Leistungsnachweise, Vertriebsbelege, Lieferscheine und Bestellungen, Rechnungen, Mahnungen, eingehende E-Rechnungen, Eingangsrechnungen, Kontoauszüge, Zahlläufe. Jede Quelle verlangt das Recht ihres Moduls.
- **Volltextsuche** auf Deutsch über Angaben und Text aus PDF, TXT, XML und DOCX.
- **Texterkennung** für gescannte PDF und für Fotos (JPEG, PNG, WebP) der Dokumentenablage, im Hintergrund auf dem eigenen Server. Das Original bleibt unverändert; am Dokument steht, dass der Text aus dem Scan stammt und Lesefehler enthalten kann.
- **Aufbewahrung**: Regeln je Klasse mit Quelle, Gültigkeit und Prüfstand, Löschsperren, Fristverlängerung, Löschlauf mit Freigabe und Protokoll.
- **Integrität**: verkettete Prüfsummen für Änderungsprotokoll, Fassungen und Löschungen, täglicher Prüflauf mit Bericht und Hinweis bei Abweichung.
- **Prüfexport** eines Zeitraums als ZIP: CSV, XML, Beschreibung, Dateien, Prüfsummen. Sieben Tage abrufbar, jeder Abruf gezählt.
- **Datenschutzzentrale**: Verarbeitungsverzeichnis, Dienstleister und Drittländer, Vorlagen (TOM, AVV, Löschkonzept, Vorfälle), Betroffenenanfragen, Einwilligungen, Vorfälle mit 72-Stunden-Uhr.
- **Verfahrensdokumentation** als PDF aus dem Systemzustand, ergänzt um Angaben des Betriebs. Offene Abschnitte sind im PDF markiert.
- **Oberfläche**: Suche mit Vorschau, Abschnitt „Dokumente“ auf Kunden-, Vertrags-, Auftrags- und Geräteseite, Nachweise, Datenschutzzentrale, Portalbereich „Dokumente“.

## Datenmodell (Migration `0020_documents.sql`)

| Bereich | Tabellen |
|---|---|
| Ablage | `doc_class`, `doc_record`, `doc_version`, `doc_history`, `doc_link`, `doc_index` |
| Aufbewahrung | `doc_retention_rule`, `doc_hold`, `doc_deletion_run`, `doc_deletion_item` |
| Integrität | `doc_seal`, `doc_chain_state`, `doc_integrity_run` |
| Export | `doc_export` |
| Datenschutz | `doc_processor`, `doc_processing`, `doc_processing_processor`, `doc_paper`, `doc_request`, `doc_incident`, `doc_case_event`, `doc_consent` |

Alle Tabellen haben `tenant_id`, Row Level Security, zusammengesetzte Fremdschlüssel und Audit-Trigger. Eigene Fehlercodes der Datenbank: `NX201` bis `NX206`.

Hintergrundarbeit über `job`: `doc.scan`, `doc.index`, `doc.seal`, `doc.verify`, `doc.delete`, `doc.export`, `doc.expire`, `doc.due`.

## Rechte

| Recht | Bedeutung | Rollen (Vorgabe) |
|---|---|---|
| `document.read` | Dokumente und Matrix sehen; als Kunde eigene freigegebene Dateien | interne Rollen, Kunden-Admin, Kunden-Rechnungsempfänger |
| `document.write` | Dokumente ablegen, Fassungen, Verknüpfungen | Inhaber, Service Desk, Technik, Disposition, Vertrieb, Einkauf, Buchhaltung |
| `document.admin` | Regeln, Sperren, Löschläufe | Inhaber, Buchhaltung |
| `document.audit` | Prüfläufe, Prüfexporte, Verfahrensdokumentation | Inhaber, Buchhaltung, Prüfer |
| `privacy.manage` | Datenschutzzentrale und Datenschutzunterlagen | Inhaber |

## Rechtsregeln

Der amtliche Text (gesetze-im-internet.de, EUR-Lex) war in der Entwicklungsumgebung **nicht erreichbar**. „Sekundär“ heißt: in Fachquellen (IHK, Haufe, IWW) nachgelesen, nicht am Gesetzestext. Die Anwendung zeigt diesen Prüfstand je Regel. Tests: `apps/api/test/documents.test.ts`.

| Regel | Quelle | Gültig ab | Prüfstand | Test |
|---|---|---|---|---|
| Ausgangs- und Eingangsrechnungen 8 Jahre | § 14b Abs. 1 UStG, § 147 Abs. 3 AO | 01.01.2025 | sekundär | „gesetzliche Fristen“ |
| Buchungsbelege 8 Jahre | § 147 Abs. 1 Nr. 4, Abs. 3 AO, § 257 Abs. 4 HGB | 01.01.2025 | sekundär | „gesetzliche Fristen“ |
| Bücher, Abschlüsse, Verfahrensdokumentation 10 Jahre | § 147 Abs. 1 Nr. 1, Abs. 3 AO, § 257 Abs. 4 HGB | 01.01.2025 (Eintrag im System) | sekundär | „gesetzliche Fristen“ |
| Geschäftsbriefe 6 Jahre | § 147 Abs. 1 Nr. 2 und 3, Abs. 3 AO, § 257 Abs. 4 HGB | 01.01.2025 (Eintrag im System) | sekundär | „gesetzliche Fristen“ |
| Fristbeginn am Ende des Kalenderjahres | § 147 Abs. 4 AO, § 257 Abs. 5 HGB | – | sekundär | „die Datenbank lässt innerhalb der Frist nichts löschen“ |
| Lieferscheine, Leistungsnachweise, Verträge 8 Jahre | eigene Festlegung wie Buchungsbelege | 01.01.2025 | eigene Festlegung | – |
| Datenschutznachweise 3 Jahre | eigene Festlegung nach § 195 BGB | 01.01.2025 | ungeprüft | – |
| Technische Unterlagen, Ticketanhänge, Sonstiges | keine Frist hinterlegt; der Betrieb bestimmt sie | – | ungeprüft | – |
| Fristhemmung (laufende Prüfung, Verfahren) | § 147 Abs. 3 AO | – | ungeprüft | „Löschlauf: zweite Person, Sperren …“ (Löschsperre von Hand) |
| Antwort an Betroffene binnen eines Monats, um zwei Monate verlängerbar | Art. 12 Abs. 3 DSGVO | 25.05.2018 | ungeprüft | „Frist: ein Monat …“ |
| Auskunft und Datenübertragung | Art. 15 und 20 DSGVO | 25.05.2018 | ungeprüft | „Auskunft erst nach Identitätsprüfung …“ |
| Löschung, Vorrang gesetzlicher Aufbewahrung | Art. 17 Abs. 1 und 3 DSGVO | 25.05.2018 | ungeprüft | „Löschung: Vorschau und Ergebnis …“ |
| Meldung an die Aufsicht binnen 72 Stunden, spätere Meldung mit Begründung, Dokumentation | Art. 33 Abs. 1 und 5, Art. 34 DSGVO | 25.05.2018 | ungeprüft | „Vorfall: 72 Stunden ab Kenntnis …“ |
| Verzeichnis, Auftragsverarbeitung, Drittländer | Art. 30, 28, 44 bis 49 DSGVO | 25.05.2018 | ungeprüft | „Verzeichnis: Drittland nur mit Grundlage …“ |
| Nachweis und Widerruf der Einwilligung | Art. 7 Abs. 1 und 3 DSGVO | 25.05.2018 | ungeprüft | „… Einwilligungen lassen nur den Widerruf zu“ |

## Löschkonzept

| Daten | Löschung |
|---|---|
| Abgelegte Dokumente, Ticketanhänge | Nach Fristende im Löschlauf, freigegeben durch eine zweite Person mit `document.admin`. Gibt es keine, ist die eigene Freigabe mit Begründung möglich. |
| Klassen ohne Frist | Kommen nie in einen Löschlauf, bis der Betrieb eine Frist festlegt. |
| Finale Belege (Rechnungen, Buchungen, Lieferscheine, Leistungsnachweise) | Das Modul löscht sie nicht. |
| Personendaten auf Anfrage | Löschung oder Anonymisierung nach Vorschau. Was bleibt, steht mit Grund und Frist im Ergebnis. |
| Änderungsprotokoll | Bleibt unveränderlich und enthält damit weiter ältere personenbezogene Werte. Der Betrieb muss das rechtlich bewerten. |
| Prüfexporte und Auskünfte | Datei nach sieben Tagen gelöscht, der Nachweis bleibt. |

**Datensicherungen**: `infra/backup.sh` löscht verschlüsselte Sicherungen nach `KEEP_DAYS` Tagen (Vorgabe 30). Bis dahin enthalten sie gelöschte Daten. Am zweiten Ort gilt `OFFSITE_KEEP_DAYS` (Vorgabe 90); selbst angelegte Kopien erfasst das Skript nicht. Nach dem Einspielen einer Sicherung:

1. System noch nicht freigeben.
2. `./nexora restore` übernimmt die neueste Löschliste im Sicherungsverzeichnis (`*.erasures.gpg`) und nennt die Zahl der betroffenen Personen. Ist der Server verloren, die neueste Liste vom zweiten Ort mitkopieren.
3. Datenschutzzentrale, „Löschfristen“: jede vorgemerkte Löschung ansehen und wiederholen. Löschläufe für Dokumente erneut vorschlagen und freigeben.
4. Prüflauf starten und das Ergebnis festhalten.

Die Wiederholung läuft bewusst nicht von selbst. Einzelheiten: [Betrieb](betrieb.md).

## Entscheidungen

- **Sperre in der Datenbank.** Trigger verhindern das Löschen innerhalb der Frist, bei Löschsperre und ohne freigegebenen Löschlauf, auch bei direktem Zugriff der Anwendungsrolle.
- **Regeln gelten ab ihrem Datum** und werden nicht geändert, sondern abgelöst. Eine kürzere Regel verlangt Quelle und Bemerkung.
- **Löschprotokoll ohne Inhalt**: Nummer, Klasse, Grundlage, Prüfsumme und Ergebnis, kein Titel.
- **Protokollkette in Abschnitten**: Das Änderungsprotokoll hatte keine Kette. Neue Einträge werden im Hintergrund gesammelt gesiegelt; bis dahin zeigt die Oberfläche die Zahl offener Einträge. Wer Datenbank und Kette zugleich neu schreiben kann, ist damit nicht erkennbar. Dafür das letzte Kettenglied regelmäßig außerhalb notieren.
- **Textauszug und Texterkennung** in einem eigenen Prozess ohne Zugangsdaten, mit Zeitgrenze (20 und 60 Sekunden), 30 MB und Speichergrenze, ohne externe Entitäten. Ein Fehler oder Absturz lässt nur das Dokument ohne Suchtext. Kein Thread: Node 24 stürzte dabei selten mit dem ganzen Dienst ab (V8 gab WebAssembly-Code zu früh frei).
- **Vorschau** nur für PDF und Bilder, eingebettet nur in die eigene Oberfläche, ohne Skripte. Alles andere wird heruntergeladen.
- **Identität vor Auskunft und Löschung.** Festgehalten wird das Vorgehen, keine Ausweiskopie.
- **Datenschutzunterlagen** sieht nur, wer `privacy.manage` hat, auch in der Suche.

## Offen

- Texterkennung liest je Scan höchstens 10 Seiten und bricht nach etwa 20 Sekunden ab; Handschrift, HEIC-Bilder und Bilder außerhalb der Dokumentenablage liest sie nicht.
- Amtliche Quellen prüfen, dann den Prüfstand der Regeln auf „amtlicher Text geprüft“ setzen.
- Die Anwendung meldet nichts an Behörden und benachrichtigt keine Betroffenen; sie hält fest, was der Betrieb getan hat.
- Exporte sind nicht zusätzlich verschlüsselt und auf 4 GB begrenzt.
- Die Auskunft enthält keine gespeicherten Ansichten und Oberflächeneinstellungen. Aktive Konten müssen vor der Löschung abgemeldet werden.
- Die Auskunft nennt keine Passkeys und bekannten Browser; beim Anonymisieren eines Kontos werden sie gelöscht.
- Prüfläufe und Exporte laufen in derselben Aufgabenverteilung wie der Mailversand; große Bestände verzögern andere Aufgaben, solange nur ein Prozess arbeitet.
- Ohne eingerichteten Virenscanner sind neue Dateien ungeprüft abrufbar; die Oberfläche weist darauf hin.
