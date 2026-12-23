# Compliance-Matrix

> Arbeitsgrundlage, keine Rechts- oder Steuerberatung und keine Zertifizierung. Die Live-Schaltung steuerlicher Funktionen setzt die dokumentierte Freigabe durch Steuerberatung und, soweit nötig, Rechtsberatung voraus.

Recherche am 23.12.2026 per Websuche. Die Originalseiten von BMF, KoSIT und gesetze-im-internet.de waren aus der Entwicklungsumgebung nicht direkt abrufbar. **Alle Einträge sind deshalb vor der Umsetzung am Originaltext zu prüfen.**

| Thema | Grundlage | Anforderung an das System | Phase | Status / Test |
|---|---|---|---|---|
| E-Rechnung: Empfang | § 14 UStG | seit 01.01.2025 für inländische Unternehmen | 4 | offen |
| E-Rechnung: Ausstellung | § 14, § 27 UStG | ab 01.01.2027 bei Vorjahresumsatz über 800.000 €, sonst ab 01.01.2028; Ausnahmen u. a. Kleinunternehmer | 4 | offen |
| E-Rechnung: Nachlauf | BMF-FAQ, Frage 11 | für Umsätze aus 2025 und 2026 laut Sekundärquelle sonstige Rechnung bis 30.06.2027 möglich; FAQ sind keine förmliche Verwaltungsanweisung | 4 | **am Original prüfen** |
| XRechnung | EN 16931, KoSIT | Version 3.0.x maßgeblich; Bundle „Summer 2026 Bugfix“ (31.08.2026) und Zeitplan 4.0 (Frühjahr 2027) nur aus Sekundärquellen; Validator-Version je Beleg speichern | 4 | **am Original prüfen** |
| ZUGFeRD / Factur-X | EN 16931 | PDF/A-3 mit XML im EN-16931-Profil | 4 | offen |
| Rechnungsangaben | §§ 14, 14a UStG | Pflichtangaben je Fall, lückenlose Nummernkreise | 4 | offen; Nummernvergabe transaktional, Test „parallele Anlage“ |
| Kleinunternehmer | § 19 UStG | 25.000 € Vorjahr / 100.000 € laufendes Jahr als datierte Regel | 4 | offen |
| Reverse Charge, EU, Drittland | §§ 3a, 13b UStG | Entscheidung dokumentieren, Unklares blockieren | 4 | offen |
| USt-IdNr. | § 18e UStG | Formatprüfung ist keine Bestätigung; BZSt-/VIES-Abfrage mit Nachweis | 1/4 | Format ✅ `validation.test.ts`, Abfrage offen |
| Vorauszahlungen | §§ 13, 14 Abs. 5, 17 UStG | Steuerentstehung bei Zahlung, Anrechnung in der Schlussrechnung | 4 | offen |
| Rechnungsabgrenzung | § 250 HGB | nur bei Bilanzierung, von EÜR trennen | 4/5 | offen |
| Aufbewahrung Rechnungen | § 14b UStG | 8 Jahre ab Ende des Ausstellungsjahres; § 147 Abs. 3 AO bleibt unberührt (Ablaufhemmung) | 4 | offen |
| Aufbewahrung Buchführung | § 147 AO, § 257 HGB | Buchungsbelege 8, Bücher und Abschlüsse 10, Handelsbriefe 6 Jahre; Übergangsrecht prüfen | 4 | offen |
| Unveränderbarkeit | GoBD, § 146 AO | Änderungen nachvollziehbar, Verfahrensdokumentation | 1/4 | technisches Protokoll ✅ `isolation.test.ts`; Hash-Kette, Belegfestschreibung und Verfahrensdokumentation offen |
| Datenminimierung, Zugriff | Art. 5, 25, 32 DSGVO | Rollen, Kundentrennung, Verschlüsselung | 1 | ✅ `isolation.test.ts`, `auth.test.ts`; organisatorische Maßnahmen offen |
| Auskunft, Löschung | Art. 15, 17 DSGVO | Export, Anonymisierung mit Aufbewahrungsvorrang | 2/6 | offen, siehe unten |
| Auftragsverarbeitung | Art. 28 DSGVO | AV-Vertrag, TOM, Unterauftragnehmer | 6 | offen |
| Feiertage für Fristen und Planung | Feiertagsgesetze der Länder | gesetzliche Feiertage je Bundesland; Orts- und Einmalfeiertage von Hand | 2 | berechnet ✅ `tickets.test.ts`; Regeln stammen aus Sekundärquellen, **am Landesrecht prüfen** |
| Arbeitszeit | ArbZG | Aufzeichnung ist möglich; Höchstarbeitszeit, Ruhezeit und Pausen werden nicht geprüft | 3 | offen, Hinweis in der Oberfläche |
| Bestätigter Leistungsnachweis | – | Name, Zeitpunkt und SHA-256 der Belegversion; keine qualifizierte elektronische Signatur | 3 | ✅ `orders.test.ts`; Beweiswert rechtlich klären |
| Verzug, Mahnung | §§ 286, 288 BGB | getrennte Regeln für Unternehmer und Verbraucher | 4 | offen |
| Verbraucherabos | § 312k BGB u. a. | Kündigungsschaltfläche, Laufzeit, Widerruf | 4 | offen; Partnerart `person`/`company` vorhanden |
| Barrierefreiheit | WCAG 2.2 AA (Ziel) | automatische und manuelle Prüfung | 1–6 | automatisiert ✅ `app.spec.ts`; manuelle Prüfung mit Screenreader offen |

**Datenschutzhinweis zum Protokoll:** Das Audit-Log enthält alte und neue Feldwerte und damit personenbezogene Daten. Vor dem Produktivgang ist eine Löschfrist festzulegen und technisch umzusetzen. Bis dahin löscht das System keine Protokolldaten.

## Quellen

- [BMF: FAQ E-Rechnung](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html)
- [IHK Stuttgart: E-Rechnungen, Ende der Übergangsfrist](https://www.ihk.de/stuttgart/fuer-unternehmen/recht-und-steuern/steuerrecht/steuermeldungen/e-rechnungen-5864496)
- [IHK Magdeburg: Obligatorische E-Rechnungen](https://www.ihk.de/magdeburg/recht/steuerrecht/obligatorische-e-rechnungen-ab-2025-6195316)
- [Ebner Stolz: Nachlauffrist und Vorsteuerabzug](https://www.ebnerstolz.de/de/unser-angebot/leistungen/steuerberatung/umsatzsteuer/e-rechnung-nachlauffrist-2027-vorsteuerabzug-117134.html)
- [KoSIT: Validator-Konfiguration XRechnung](https://github.com/itplr-kosit/validator-configuration-xrechnung)
- [§ 14b UStG](https://www.gesetze-im-internet.de/ustg_1980/__14b.html)
- [DGB: Feiertage](https://www.dgb.de/service/ratgeber/feiertage/), [ADAC: Feiertage 2027](https://www.adac.de/news/reise-feiertage-brueckentage-2027/)
- [Haufe: Aufbewahrungsfristen](https://www.haufe.de/id/beitrag/aufbewahrungsfristen-HI844776.html)
