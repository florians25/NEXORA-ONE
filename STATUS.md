# Projektstatus

Stand: 31.12.2026 · Fundament, ITSM, Kundenportal, Vertrieb, Einkauf und Lager, Verträge, Finanzen, Projekte, Sicherheit, Werkstatt, Dokumente, Controlling, Abläufe und Kundeninventar umgesetzt · iOS-App läuft im Simulator, noch nicht auf einem Gerät · noch kein Produktiveinsatz

## Fertig und geprüft

- **Fundament:** Mandanten- und Kundentrennung in der Datenbank, unveränderbares Änderungsprotokoll, Anmeldung mit TOTP, Zurücksetzen des Passworts per E-Mail, zehn Rollen, Geschäftspartner, CSV-Import und -Export
- **Tickets:** Störungen, Serviceanfragen und Materialanforderungen (mit Positionen, vom Ticket bis zur Bestellung), Anlagemaske mit Kundenübersicht, Fristen und Hinweisen, Makros, Antworten zum Termin, Eskalation durch Team und Kunden, angeheftete Nachrichten, Abschlussart, Ticketbericht als PDF, feste und eigene Status, wiederkehrende Tickets, Nachricht abtrennen, Nachfragen ohne Antwort, geplanter Aufwand, Fristen nach Geschäftszeit mit Feiertagen, Genehmigung, interne Notizen, Dateien direkt unter ihrer Nachricht; Antwort mit Folge und Arbeitszeit, weitere Personen in Kopie, frühere Lösungen, Vorlagen für häufige Anliegen, Freigabe durch den Kunden im Portal, Rückfrage an Dritte per E-Mail (nicht mit echtem Postfach geprüft), Zurückstellen, Mitlesen, nächstes Ticket → [Modul](docs/module/itsm.md)
- **Briefpapier und Belege:** ein Formularaufbau für alle gedruckten Belege mit Logo, Hausfarbe, eigenen Texten je Belegart, Übertrag, Unterschriftsfeldern und Geschäftsangaben → [Modul](docs/module/belege.md)
- **Unterschrift** auf Angeboten und Kostenvoranschlägen: vor Ort, im Portal, per Link ohne Anmeldung und in der iPhone-App; einfache elektronische Signatur → [Modul](docs/module/belege.md#unterschrift)
- **Telefonannahme:** Anrufer erkennen, Schnellvorlagen, ähnliche Tickets, Lösung am Telefon, Rückrufe und Wiedervorlagen, Beobachter, Ticket kopieren; Anrufe aus der Telefonanlage und Wählen per Klick über eine allgemeine Schnittstelle, nicht mit einer echten Anlage geprüft → [Modul](docs/module/itsm.md)
- **Arbeitsplätze:** Startseite je Rolle mit Kennzahlen und bis zu zwölf eigenen aus gespeicherten Ansichten, Auswertungen mit frei wählbarem Zeitraum, Ticket-Board und geteilte Ansicht, gespeicherte Ansichten, Filter nach eigenen Feldern, Favoriten und Verlauf für alle Vorgänge, Mehrfachaktionen auf Wunsch für alle Treffer (auch Partner, Aufträge, Reparaturen, Bestellungen, Rechnungen, Angebote und Leads), Kundenakte
- **Kommunikation:** E-Mail zu Ticket und zurück, E-Rechnungen auf Wunsch direkt in den Eingang, Vorlagen, Benachrichtigungen, Eskalation; Versand ist ab Werk gesperrt → [Modul](docs/module/kommunikation.md)
- **Geräte (CMDB)** mit Beziehungen und Auswirkungsanalyse
- **Wissen und Servicekatalog** mit Freigabe, Versionen, Tabellen, Bildern und Dateien, Suche nach Wortteilen, häufigen Fragen, Hinweisen bei Freigabe und Wiedervorlage, geführten Formularen und Erfüllungsaufgaben → [Modul](docs/module/wissen-und-katalog.md)
- **Serviceaufträge:** Arbeitszeit oben an Auftrag, Ticket und Projekt sowie in der Kopfleiste mit einem Klick starten und beenden, gemeldeter Bedarf am Auftrag, Notizen des Teams, Folgeauftrag und Kopie, Arbeitsauftrag als PDF, Angaben des Kunden, Disposition mit Konfliktprüfung, Mein Tag, Timer, Zeitfreigabe, Leistungsnachweis als PDF mit Vorher- und Nachher-Fotos und Versand per E-Mail aus Web und App, Kalender-Abo, Zeiten als CSV, monatliches Arbeitszeitblatt (auf Wunsch mit Erinnerung) je Kunde als PDF und per E-Mail mit eigenen Zusatzeinträgen, Wartungspläne und andere wiederkehrende Aufträge → [Modul](docs/module/serviceauftraege.md)
- **Arbeitszeit:** Kommen, Gehen und Pausen getrennt von der Abrechnung, Hinweise nach Arbeitszeitgesetz (Grenzwerte rechtlich ungeprüft), Stundenkonto mit Übertrag und Auszahlung, halbe und stundenweise Abwesenheiten, Obergrenze und Verfall von Überstunden (ab Werk aus, rechtlich ungeprüft), letzter Arbeitstag, Monatsabschluss, CSV → [Modul](docs/module/arbeitszeit.md)
- **Überwachung und Statusseite:** prüft eigene und fremde Webseiten, Ports und Lebenszeichen, misst Verfügbarkeit, legt auf Wunsch Ticket und Statusmeldung an; Statusseite im Portal und öffentlich mit 90-Tage-Verlauf, Archiv, Wartungskalender, Atom-Feed und E-Mail-Abo → [Modul](docs/module/itsm.md)
- **ITSM-Ausbau:** Probleme, Changes mit Genehmigung, größere Störungen, Warteschlangen mit Regeln, Schlagworte, Unter-Tickets, Statusseite (auf Wunsch öffentlich und mit E-Mail an Kunden), interne Fristen je Warteschlange und Priorität mit Hinweis per E-Mail, Bewertung, Lizenzen, Abläufe von Garantien und Zertifikaten, Eingang für Überwachungssysteme (signiert, Alertmanager, Grafana, Uptime Kuma), Geräteabgleich mit JSON-Liste oder Microsoft 365, auf Wunsch nach Zeitplan; Adapter nur gegen Ersatzserver geprüft → [Modul](docs/module/itsm.md)
- **Kundenportal:** eigene Oberfläche in IBM Carbon unter `/portal/`, hell und dunkel, mit Anliegen, Leistungen, Terminen, Angeboten, Lieferungen, Rechnungen, Verträgen, Geräten, Statusseite und Benutzerverwaltung; auf Wunsch eigener Dienst mit eigener Adresse und eigenem Port, ohne Zugang zu Datenbank und Schlüsseln → [Modul](docs/module/kundenportal.md)
- **Vertrieb:** Leads, Verkaufschancen, Artikelstamm mit Dienstleistungen, Pauschalen, Handelsware und Ersatzteilen, Preislisten, Angebote und Kostenvoranschläge als PDF mit Optionen und Annahme im Portal, Kostenvoranschläge nur mit angelegten Artikeln, interne Warnung bei Mehraufwand gegenüber dem Kostenvoranschlag, Kundenaufträge → [Modul](docs/module/vertrieb.md)
- **Einkauf und Lager:** Bestellungen fürs Lager, für einen Kundenauftrag oder eine Reparatur, Lieferantenanfragen mit Angebotsvergleich und Angebot als Datei, Rahmenvereinbarungen mit Abrufen, Versand und Storno an Lieferanten per E-Mail, Antworten der Lieferanten direkt am Beleg, Lieferung ohne Kundenauftrag, Anlieferungen (auch vom Lieferanten per Link gemeldet), Wareneingang, Seriennummern, Teillieferungen, Liefersplit (auch nach Seriennummer) und Sammellieferung für mehrere Aufträge, Übergabe, Rücknahme, Inventur, Eingangsrechnungen → [Modul](docs/module/einkauf-und-lager.md)
- **Vom Auftrag bis zur Rechnung in einer Maske:** Der Kundenauftrag zeigt Weg, Stand und genau einen nächsten Schritt (bestätigen, Ware sichern, bestellen, Wareneingang, liefern, Rechnung), ein Ticket wird mit einem Klick zum Kundenauftrag → [Modul](docs/module/vertrieb.md)
- **Nummern ohne Kürzel:** jede Belegart mit eigenem Bereich (Störung 80, Anfrage 81, Problem 82, Änderung 83, Material 84, Reparatur 70, Angebot 30, Auftrag 20, Lieferung 35, Rechnung 41, Bestellung 45, Rechnungskorrektur und Storno 51, Vertrag 90), Artikel ab 412001, frühere Artikelnummern bleiben auffindbar → [Modul](docs/module/ablaeufe.md)
- **Positionen über die Artikelnummer erfassen** (Eingabetaste holt den Artikel, sonst Artikelsuche), Position als eigene Seite mit Lieferant, Beschaffungsweg und Einkaufspreis; ein Auftrag erzeugt je Lieferant eine Bestellung → [Modul](docs/module/vertrieb.md)
- **Zahlen offener Vorgänge** in der Seitennavigation, je Benutzer nach Recht → [Oberfläche](docs/module/oberflaeche.md)
- **Reklamationen und Retouren** von Kunden und bei Lieferanten: Rücknahme, Ersatz, Gutschrift, Reparatur oder Ablehnung mit Begleitschein, aus Lieferung, Wareneingang, Seriennummer oder Ticket (auch nach dessen Abschluss); noch ohne E-Mail-Versand und Portal → [Modul](docs/module/reklamationen.md)
- **Verträge:** Kontingente, Abrechnungsläufe, Preisanpassung, Kündigung, Kostenaufteilung; die SLA des Vertrags bestimmt die Ticketfristen → [Modul](docs/module/vertraege.md)
- **Finanzen:** Rechnungen, E-Rechnung (mit KoSIT geprüft, als CII oder UBL 2.1, Eingang mit Bezug zur Bestellung), Zahlungen, Mahnungen, offene Posten, Exporte, Teilmengen im Fakturavorrat, Kontoauszug als PDF, Steuerschuld bei Eingangsrechnungen, Bestellnummer, Anwender und Kostenstelle des Kunden auf der Rechnung → [Modul](docs/module/finanzen.md)
- **Buchhaltung:** Schnellbuchen mit Regeln und Belegfotos aus Web und iPhone-App (im Web mit Zuschnitt, Texterkennung auf dem eigenen Server), Buchungsmaske, Vorlagen, Kontenplan, Kontierung, Auslagen, Anlagen, Auswertungen, Umsatzsteuer als Vorbereitung, Abschluss mit Prüfliste; ohne Übermittlung an Behörden → [Modul](docs/module/finanzen.md)
- **Projekte:** Aufgaben, Meilensteine, Planstände mit Vergleich, Plan als Tabelle ausgeben und einlesen, Auslastung, Budget, Zeiten, Abnahme im Portal → [Modul](docs/module/projekte.md)
- **Sicherheit und Anmeldung:** Passkeys, Pflicht zum zweiten Faktor mit Übergangsfrist, erneute Bestätigung vor heiklen Aktionen, eigene Rollen, Sitzungen und Geräte, Firmenanmeldung (OpenID Connect), Anmeldedienst für die App, Funktionsschalter, Sicherheitsprotokoll → [Modul](docs/module/sicherheit.md)
- **Werkstatt und Wartung:** Übersicht mit Statusleiste, nächstem Schritt und Frist je Gerät (Migration 0118), Annahme auch für mehrere Geräte, Vorlagen, Abholerinnerung, Nachbesserung, Aufkleber für Ersatz- und Garantieteile beim Wareneingang, Diagnose, Voranschlag mit Positionsblock und Positionsdetails aus dem Artikelstamm, nach der Zusage werden Teile, Reservierung und Bestellvorschlag automatisch angelegt, sind alle Teile da, geht die Reparatur automatisch in „In Reparatur“ (Migration 0124), Entscheidung im Portal oder automatisch bis zum bei der Annahme freigegebenen Betrag (Migration 0122), Vor-Ort-Termin aus der Reparatur, abgerechnet nur über sie (Migration 0123), Endprüfung mit einem Klick, selbsttätige Übernahme in den Fakturavorrat mit Kundenreferenz, Teile, RMA-Vorgänge mit einseitigem Begleitschein, Leihgeräte, Rückgabe, Wartungspläne nach Kalender, Zählerstand oder Grenzwert; **Etiketten** mit QR- und Strichcode für Reparaturen, Geräte, Seriennummern und Artikel → [Modul](docs/module/werkstatt-und-wartung.md)
- **Teile an Ticket und Reparatur:** eine Liste von Bedarf über Bestellung und Wareneingang bis Einbau oder Übergabe, je Teil mit dem nächsten Schritt → [Modul](docs/module/werkstatt-und-wartung.md)
- **Fremdgeräte und Laufkundschaft:** Schnellannahme in Web und App, Geräteakte ohne Bestand, Verlauf je Gerät, frühere Vorgänge und Reparaturen am Ticket → [Modul](docs/module/werkstatt-und-wartung.md)
- **Dokumente und Datenschutz:** Ablage mit Fassungen und Prüfsummen, Texterkennung für gescannte PDF und Fotos, Aufbewahrung, Löschläufe, Prüfexport, Auskunft und Löschung zu Personen → [Modul](docs/module/dokumente.md)
- **Controlling:** Kennzahlen mit Rückweg zum Beleg, Planung, Cashflow-Vorschau, wiederkehrender Umsatz, Berichte mit Zeitplan, Ergebnisrechnung DB I–III, Kostenstellen-Hierarchie, Umlagen, Umsatz-, Kosten- und Ergebnisprognose, Umlagen auch im Plan, ABC-Analyse, Stundensatz-Kalkulation → [Modul](docs/module/controlling.md)
- **Abläufe, eigene Felder, KI-Hilfe:** Regeln mit Bedingungen, Genehmigungsketten, Webhooks, zusätzliche Felder, Nummernkreise, Textbausteine; KI nur nach Einwilligung und ohne automatische Freigaben → [Modul](docs/module/ablaeufe.md)
- **Datenübernahme** aus einem bisherigen Programm: offene Posten, Verträge, Anfangsbestände, offene Angebote, Aufträge, Tickets und Vertragsguthaben mit Probelauf, Summen zum Abgleich und Rücknahme; bisherige Kundennummern bleiben auffindbar → [Modul](docs/module/datenuebernahme.md)
- **Verknüpfungen:** Zahlung lädt Vertragsguthaben auf, Eingangsrechnung mit Kostenaufteilung, Artikel an Vertragspositionen, Geräte aus Lieferungen, Dokumente an Reparaturen, Projekte in Abläufen und eigenen Feldern
- **IT-Inventar der Kunden und eigene Geräte:** Inventar- und technische Daten, Lebenszyklus, Ausgabe und Rücknahme mit Protokoll, Inventur vor Ort, Übersicht und Bericht, Portalansicht → [Modul](docs/module/inventar.md)
- **Suche über alle Bereiche** (Strg+K) nach eigenem Recht (gescannte Strichcodes öffnen den Beleg sofort) und **Zusammenführen doppelter Geschäftspartner** mit Vorschau; Festgeschriebenes bleibt unverändert → [Modul](docs/module/suche-und-zusammenfuehren.md)
- **Mitteilungen** an Kunden und Team zu Terminen, Werkstatt, Entscheidungen und Fristen im Inventar, je Ereignis abschaltbar; Auftrag, Reparatur und Mahnlauf warnen, wenn der Kunde per E-Mail nicht erreichbar ist → [Modul](docs/module/kommunikation.md)
- **Postfach einrichten und prüfen:** Adresse und Kennwort genügen bei bekannten Anbietern, danach Testbetrieb; die Prüfung schickt eine Nachricht an sich selbst und beurteilt SPF, DKIM und DMARC. Noch an keinem echten Anbieter ausprobiert → [Modul](docs/module/kommunikation.md#echtes-postfach-einrichten)
- **Postfach mit OAuth 2** für Microsoft 365 und Google (nur gegen Ersatzserver geprüft) und Auswertung unzustellbarer E-Mails
- **Betrieb:** Sicherungen am zweiten Ort, Störungsmeldungen auch bei stehender Anwendung, Seite „Systemzustand“, Löschfristen, Kennzahlen für Prometheus, Vorgangskennung, S3-Anhänge in der Sicherung, Lasttest mit 100 Benutzern eingehalten, Aufräumen alter Versionen → [Modul](docs/module/betrieb.md)
- **Wartungs- und Fehleranzeigen** in Anwendung und Kundenportal: gelbe Warnleiste, Wartefenster mit erhaltenen Eingaben, Seiten für Störung, internen Fehler und falsche Links → [Anleitung](docs/installation.md#was-benutzer-während-wartung-und-störung-sehen)
- **Kommissionierung** mit mehreren Entnahmeorten, Grund bei Fehlmengen und App-Ablauf per Scan bis zur Unterschrift, auch ohne Verbindung (Kern gegen das laufende API getestet; im Simulator liefen beide Abläufe durch, mit und ohne Verbindung)
- **Laden am iPad:** Annahme, Abholung, Verkauf vorhandener Artikel auf Rechnung (Überweisung oder Vermerk „Karte“), Kasse und Anliegen für Laufkundschaft auf einer Seite. Noch auf keinem echten iPad ausprobiert → [Modul](docs/module/ios.md)
- **Registrierkasse** am PC unter `/kasse/`, auf Wunsch als eigener Dienst mit eigener Adresse, und auf dem iPad: Verkauf bar oder mit Karte, Rechnung bezahlen, Bon, Storno, Kassentag mit Z-Bon, Prüfdaten nach DSFinV-K. Neue Kassen laufen im Übungsbetrieb. **Nur gegen eine nachgebaute TSE getestet**, nie mit echter TSE, Bondrucker oder Kassenlade; Echtbetrieb erst mit echter TSE und Meldung ans Finanzamt; die Prüfung durch die Steuerberatung verlangt die Anwendung nicht → [Modul](docs/module/kasse.md)
- **Kasse, Ausbau** (Migrationen 0111 und 0114): freie Positionen, eigener Text und Preis je Verkauf, geteilte Zahlung, Einzelrückgabe, Positions- und Gesamtrabatt in Prozent oder Euro, Parken, Bon mit Logo, Strichcode und QR-Codes, Bon per E-Mail, Auswertung, Kundenanzeige mit QR-Code „Bon aufs Handy“, schnelles Sperren mit PIN. In der iPad-App dasselbe mit Bezahlfenster über den ganzen Bildschirm, **dort noch auf keinem Gerät** → [Modul](docs/module/kasse.md)
- **DOS-Programm** (`apps/terminal`): Service, Werkstatt, Verkauf, Lager, Einkauf, Finanzen und Kasse nur mit der Tastatur, Belegdruck im Stil eines Nadeldruckers mit Strichcode, direkt auf jeden eingerichteten Drucker oder als PDF, alle Belege als feste Maske mit nächstem Schritt und Summenblock, Bons auf USB-Bondruckern von Epson, Star und anderen über den Treiber von Windows samt Schublade, Ticket und Reparatur als feste Maske, Rechnung als PDF/A-3b mit ZUGFeRD, Kundenanzeige. 113 Tests, das Druckbild unter Linux mit dem PDF verglichen. Die Windows-EXE startet auf GitHub unter echtem Windows bis zur Anmeldung ([Lauf](https://github.com/florians25/NEXORA-ONE/actions/runs/52810971111)), die übrigen Masken liefen nur unter Linux; nicht signiert; kein echter Drucker, Bondrucker, keine Schublade und kein Fensterkuvert ausprobiert → [Modul](docs/module/terminal.md)
- **Preisetiketten** mit Endpreis und Strichcode für Etikettendrucker, P-touch-Band und A4-Bögen; auf keinem Drucker ausprobiert → [Modul](docs/module/einkauf-und-lager.md)
- **Zeiten rechnen sich selbst ab** (Migration 0113, ab Werk an, abschaltbar): Freigabe nach Wartezeit, Rechnungsentwurf nach Abschluss; Festschreiben und Senden bleiben von Hand → [Modul](docs/module/serviceauftraege.md)
- **Steuerklärung im Rechnungsentwurf** (Migration 0115): Fehlt der Steuermodus für das Leistungsdatum, lässt er sich direkt in der Rechnung festlegen; Entwürfe werden danach und einmalig beim Update neu berechnet.
- **Außendienst in der App** (Migration 0112): nächster Einsatz mit Route, Anruf und Meldung an den Kunden, Folgeauftrag, Kundenakte, Wissen, eigene Woche, Fahrzeugbestand. Die Route über mehrere Halte (ab iOS 18.4) ist auf keinem Gerät geprüft → [Modul](docs/module/ios.md)
- **Kamerascan im Browser** für Suche, Werkstatt, Lager, Inventur beim Kunden und Seriennummern; braucht HTTPS
- **Detailseiten** in zwei Bauarten: Service mit Karten in Spalten, Belege und Aufträge mit Kopfdaten-Block und Positionsraster; Ticketseite dreispaltig mit Empfehlungen, Disposition mit Einsatzplan und Auftragstabelle; Anlegen auf ganzen Seiten → [Oberfläche](docs/module/oberflaeche.md)
- **IBAN wird nicht geprüft** (Weisung des Betreibers vom 30.12.2026, Migration 0110): weder Aufbau noch Prüfziffer; Tippfehler fallen erst bei der Bank auf → [Finanzen](docs/module/finanzen.md)
- **Kundenportal** zusätzlich mit Suche über alles Eigene, Auswertung des Service, Stand der Dienste, freien Guthaben und Kontakt auf der Startseite → [Kundenportal](docs/module/kundenportal.md)
- **Angenommene Voranschläge laufen durch** (Migration 0119): Teile und Bestellvorschlag, im Verkauf auch der Auftrag, Abrechnung wie vereinbart, Warnung bei Mehrzeit; Reparaturen gehen auch ganz ohne Voranschlag oder mit Freigabe bis zu einem Betrag → [Werkstatt](docs/module/werkstatt-und-wartung.md)
- **Ticket folgt der Arbeit** (Migration 0121): Reparatur und Serviceauftrag setzen das Ticket in Bearbeitung, auf Warten und auf Gelöst; Hinweis vor offener Arbeit, nachträgliches Zuordnen, Ticket bei der Annahme automatisch für Firmenkunden; alles abschaltbar → [ITSM](docs/module/itsm.md)
- **Teile verwendet oder nicht verwendet** (Migration 0120): ein Klick in Web, DOS und App; nicht verwendete gehen mit Begründung ins Ersatzteillager und nicht auf die Rechnung → [Werkstatt](docs/module/werkstatt-und-wartung.md)
- **Privatkunden** nehmen Kostenvoranschläge im angemeldeten Kundenportal an. Widerrufsbelehrung und Widerrufsformular liefert Nexora nicht; rechtlich nicht geprüft → [Belege](docs/module/belege.md)
- **Belegfluss** über alle Belegarten als Baum und darunter als Karte, auch für Geräte, Seriennummern und Artikel; Lizenzen fehlen darin noch
- **Installation auf Debian und Ubuntu** mit einem Befehl (`install.sh`) samt Docker und Assistent, der freie Ports zeigt und für einen Proxy Manager oder mit eigenem HTTPS einrichtet (auch das getrennte Kundenportal), Update mit `nexora update`: Sicherung, Rückweg, Vorwarnung, Wartungsseite. Noch auf keinem echten Server mit eigener Domain ausprobiert → [Anleitung](docs/installation.md) Hat Docker wegen vieler anderer Netze keinen Adressbereich mehr frei, nimmt Nexora One einen eigenen.

## Testnachweis (31.12.2026, Entwicklungsumgebung und GitHub Actions)

| Prüfung | Ergebnis |
|---|---|
| `npm test` (Fachlogik und API gegen PostgreSQL 16) | auf GitHub 1616 bestanden, 21 übersprungen am 31.12. ([Lauf](https://github.com/florians25/NEXORA-ONE/actions/runs/52878692527)); lokal mit dem E-Rechnungsprüfer 1475 bestanden, 3 übersprungen. Übersprungen wird, was den E-Rechnungsprüfer der KoSIT oder einen S3-Speicher braucht; mit dem Prüfer bestanden lokal alle E-Rechnungsfälle in CII und UBL |
| `npm run test:e2e` (Chromium, inkl. axe WCAG 2.2 AA hell und dunkel) | 342 Abläufe auf GitHub bestanden am 31.12. ([Lauf](https://github.com/florians25/NEXORA-ONE/actions/runs/52878692527)) |
| CI auf GitHub | Prüfung, Tests, Installation, Einrichtung auf Debian 12/13 und Ubuntu 22.04/24.04 und Browserabläufe grün am 31.12. ([Lauf](https://github.com/florians25/NEXORA-ONE/actions/runs/52878692527)) |
| iOS-Oberfläche im Simulator | alle acht Gruppen in einem Lauf bestanden am 31.12.2026 ([Lauf](https://github.com/florians25/NEXORA-ONE/actions/runs/52893885703)). Der Simulator setzt gelegentlich aus; frühere Läufe brauchten deshalb Wiederholungen |
| Belegformulare | 15 Beispiele aus 13 Belegarten, dazu 5 mit Unterschrift oder als RMA-Schein, mit veraPDF 1.28.2 als PDF/A-3b angenommen; ein mehrseitiger Härtefall gesichtet. Nicht auf Papier gedruckt |
| `lint`, `lint:ui5`, `typecheck` | ohne Befund |
| `infra/test/e2e-install.sh` (Docker, PostgreSQL 17) | auf GitHub mit allen Migrationen bestanden ([Lauf](https://github.com/florians25/NEXORA-ONE/actions/runs/52711284147)): Installation, Update, fehlgeschlagenes Update, Rückkehr, Sicherung mit S3-Anhängen, zweiter Sicherungsort, Störungsmeldung, Personenlöschung, Umzug, E-Rechnungsprüfung im Container, Aufräumen alter Abbilder |

Ausnahmen der axe-Prüfung sind im Test begründet: Kacheln der Startseite, Zeitleiste des Einsatzkalenders, Schaltfläche „Mehr“ unter langen Listen (OpenUI5 benennt sie anders, als sie beschriftet ist). Umgebrochene Tabellenspalten auf schmalen Breiten meldet axe als Abweichung von OpenUI5, siehe [Oberfläche](docs/module/oberflaeche.md).

Ein Test zu Servicevereinbarungen fiel einmal aus, weil „Weitere freie Tage“ leer gespeichert war. Das Feld übernimmt Eingaben jetzt sofort; danach trat der Fehler nicht mehr auf. Die Ursache ist nicht abschließend belegt.

Am 28.12. behoben, weil seltene Testfehler darauf hinwiesen: Absturz von Node beim Lesen von Dokumenten (läuft jetzt in eigenem Prozess, 120 Läufe unter Last ohne Absturz) und verlorene Eingaben in eben geöffneten Dialogen.

Ebenfalls am 28.12. behoben: Der Kamerascan im Web las rund jeden vierzigsten QR-Code in genau gerader Lage nicht (Fehler der Bibliothek). Er prüft jetzt auch um 45° gedrehte Bilder; ein fester Test hält einen solchen Code nach.

Ungeklärt: Der Ablauf „Bericht zusammenstellen, sichern …“ im Controlling fiel auf GitHub einmal aus, weil die Zeile eines gelöschten Berichts 15 Sekunden stehen blieb ([Lauf](https://github.com/florians25/NEXORA-ONE/actions/runs/52398114051/attempts/1)). Der Bericht war gelöscht; in der Wiederholung und lokal unter Last trat es nicht auf.

## Noch nicht geprüft

- Import in DATEV und bei einer Bank; es besteht keine Verbindung zu DATEV, ELSTER oder einer Bank
- echter Etikettendrucker, auch kein Brother P-touch und keine Teile-Aufkleber; die Codes liest ein unabhängiges Programm, Etiketten bei 203 dpi und Bänder bei 180 dpi
- Belege lesen mit echten Kassenbons und Handyfotos (getestet nur mit erzeugten Beispielen)
- KI-Dienst und Webhooks gegen echte Gegenstellen (getestet nur gegen lokale Ersatzserver)
- echtes Überwachungssystem am Meldungseingang
- E-Mail-Abo der Statusseite mit echtem Postausgang; Überwachung fremder Anwendungen über das Internet (getestet nur gegen lokale Ersatzserver)
- Kalender-Abo mit echten Kalenderprogrammen (Outlook, Apple, Google)
- echtes Postfach (Microsoft 365, Google, Provider); getestet nur gegen lokale Testserver
- echter Nginx Proxy Manager vor Anwendung und Kundenportal (geprüft ist nur, dass er sie aus seinem Docker-Netz erreicht)
- öffentliches TLS-Zertifikat, realer Server, arm64, Release-Workflow, fertige Abbilder aus der Registry
- Firmenanmeldung mit echtem Microsoft-Entra-Verzeichnis (getestet nur gegen einen lokalen Anbieter), Passkeys auf echten Geräten (getestet mit nachgebildetem Schlüssel)
- S3-Speicher und ClamAV im Dauerbetrieb; zweiter Sicherungsort, Webhook und Totmannschalter bei einem echten Anbieter
- Passwortwechsel, Firmendaten und Klickweg der Firmenanmeldung **im Browser** (serverseitig getestet)
- Kamerascan im Browser auf echten Telefonen (getestet mit nachgestellter Kamera in Chromium)
- Safari, Firefox, Screenreader; echter Prometheus
- iOS-App: Kern unter Linux und macOS getestet, Oberfläche mit Xcode gebaut; Einsatz, Reparatur, Kundeninventur, Geräterücknahme und Lagerinventur im iPhone-Simulator durchgespielt, Werkstatt und Zählung auch ohne Verbindung mit späterer Übertragung, dazu Schnellerfassung, Foto zur Reparatur, Geräteausgabe, Beleg einreichen und Konflikte mit Änderungen aus dem Büro sowie Arbeitszeit, Voranschlag, RMA, Altteile und Geräte am Auftrag (das Verknüpfen der Lieferantengutschrift ist gebaut und im Kern getestet, im Simulator nicht durchgespielt), Rundgang auf dem iPad; Kamera-Scan von Codes und Belegen (Zuschnitt) ungeprüft (Simulator ohne Kamera); nicht signiert, auf keinem Gerät; Mitteilungen nicht mit Apple ([Einzelheiten](docs/module/ios.md))

## Offen

- **Danach:** [Backlog](docs/10-backlog.md), Lücken gegenüber den Anforderungen im [Abgleich](docs/13-abgleich-masterprompt.md)
- **Lücken je Modul:** im Abschnitt „Offen“ oder „Was fehlt“ der jeweiligen Moduldokumentation

Reihenfolge: [Backlog](docs/10-backlog.md).

## Blockiert

| Thema | Benötigt |
|---|---|
| Annahme von Angeboten im Portal, Verbraucherregeln | Rechtliche Prüfung der Texte |
| Fachliche Prüfung der Steuerlogik | Der Betreiber hat am 29.12.2026 mitgeteilt, dass die Steuerberatung freigegeben hat. Umfang und Nachweis liegen dem Projekt nicht vor; am 30.12.2026 hat er angewiesen, die Sperre zu entfernen. Seitdem lassen sich Rechnungen ohne eingetragene Freigabe festschreiben. Die Regeln sind im Projekt nicht fachlich geprüft |
| E-Mail und Microsoft Entra ID live | Testpostfach bzw. App-Registrierung |
| iOS-App | macOS mit Xcode, Apple-Entwicklerkonto |
| Produktivbetrieb | EU-Server, Domain, AV-Vertrag |

## Nächste Schritte

1. Backlog „Vor dem ersten produktiven Einsatz“
