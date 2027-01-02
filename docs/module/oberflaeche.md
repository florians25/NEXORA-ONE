# Arbeitsplätze und Oberfläche

## Umfang

- **Startseite** je nach Rechten: Service Desk, Technik, Büro oder Kundenportal. Kennzahlen mit Sprung in die passend gefilterte Liste, Diagramme (Eingang und Lösung je Tag, offene Tickets nach Alter und Priorität, eingehaltene Fristen, Auslastung), dringendste Fristen, „Wartet auf mich“, ablaufende Garantien und Laufzeiten, Aktivitäten. Bereiche lassen sich ausblenden und umsortieren.
- **Eigene Kennzahlen** (Startseite, „Eigene Kennzahlen“): Jede Person wählt eine gespeicherte Listenansicht, gibt eine Bezeichnung und auf Wunsch eine Schwelle an. Die Zeile zeigt die Zahl der Treffer, ein Klick öffnet die Liste mit genau dieser Ansicht. Höchstens zwölf, mit Umordnen, Ändern und Entfernen.
- **Zahlen in der Seitennavigation:** Rechts am Eintrag steht, wie viele Vorgänge offen sind, nur für Bereiche, die man lesen darf. Die Zahl entspricht der Liste dahinter mit dem Filter „Offen“. Bei Wiedervorlagen zählen fällige und überfällige, bei Rechnungen die Entwürfe, bei offenen Posten die Forderungen, bei Bankumsätzen die nicht zugeordneten. Ein zugeklappter Eintrag zeigt die Summe seiner Unterpunkte. Der Stand wird bei jedem Seitenwechsel und jede Minute neu geholt (`GET /api/v1/navigation/counts`).
- **Zeitraum der Auswertungen:** letzte 7, 14, 30, 60 oder 90 Tage, dieses Jahr oder ein eigener Zeitraum bis zwei Jahre. Die Wahl gilt je Person und Auswertung.
- **Unvollständig geladene Seiten:** Programmdateien sind komprimiert und tragen je Version eine eigene Adresse, damit Zwischenspeicher keine alten Stände mischen. Fehlt einer Seite trotzdem eine Datei, lädt sie sich einmal selbst neu; hilft das nicht, nennt die Fehlerseite den technischen Grund, der auch im Serverprotokoll steht.
- **Mehrfachaktionen**, jeweils mit „Alle … auswählen“ und Ergebnis je Eintrag:

| Liste | Aktionen |
|---|---|
| Geschäftspartner | Status |
| Serviceaufträge | Verantwortliche, Priorität |
| Reparaturen (Tabelle) | Techniker, Priorität, Etiketten |
| Bestellungen | Abschließen, PDFs als ZIP |
| Ausgangsrechnungen | Per E-Mail senden, PDFs als ZIP; kein Festschreiben und kein Storno |
| Angebote | Zuständige, Nachfassen am |
| Kundenaufträge | Zuständige |
| Leads | Zuständige, Status (Neu, Kontaktiert, Qualifiziert) |

  Tickets, Inventar, Artikel, Wiedervorlagen, Projekte und Verträge haben ihre bisherigen Aktionen.
- **Tickets** als Tabelle, Board nach Status oder Liste mit Ticket daneben. Mehrfachaktionen für Zuständigkeit, Kategorie und Priorität mit Ergebnis je Ticket.
- **Ticketseite** in drei Spalten mit einklappbaren Karten auf grauem Grund: links Beschreibung, Angaben, Zuordnung und Fristen; in der Mitte Kunde, Antwortfeld und Verlauf mit Tagestrennern, Suche und Filter; rechts umschaltbar „Vorgänge“ und „Empfehlungen“ (gelöste Tickets mit Übereinstimmung des Betreffs in Prozent, verknüpfte und passende Wissensartikel). Im Kopf Statusweg, Angaben, Fristen, Priorität und Status groß. Weitere Reiter: Checkliste, Dateien, Teile, Aufträge und Zeiten, Belegfluss.
- **Kundenakte** mit Kennzahlen im Kopf und Geräteliste, **Gerät** mit Service-Map und gleichwertiger Liste.
- **Listenbaustein** für Filterleiste, gespeicherte Ansichten, Spalten, Sortierung und Gruppierung; genutzt von allen großen Listen. Eigene Felder des Mandanten erscheinen dort als Filter, sobald es welche gibt (`customFields(this, "partner")`).
- **Favoriten und Verlauf:** Der Stern steht im Kopf jeder Detailseite, deren Art die globale Suche kennt. `service/Favorites.ts` setzt ihn an einer Stelle für alle Seiten und vermerkt das Öffnen; die Startseite zeigt Favoriten (bis 100) und die zehn zuletzt geöffneten Datensätze.

## Rahmen und große Bildschirme

`css/frame.css` gestaltet den Rahmen aller Seiten über die Variablen `--fr-*`, je ein Satz für Hell und Dunkel: dunkle Seitennavigation, graue Arbeitsfläche, Karten mit Kopfzeile, Kennzahlen als durchgehendes Band. Eine neue Seite braucht dafür nur `nxStack` für die Seite, `nxCard` mit `nxCardHead` für einen Abschnitt und `nxKpis` für Kennzahlen.

Ab 1900 Pixel stehen auf der Startseite mehr Spalten nebeneinander und Masken nutzen die ganze Breite; ab 2400 Pixel liegen die Karten dort in gleich hohen Reihen zu je vier. Ab 2200 Pixel zeigen Listen drei weitere Spalten, ab 2800 alle; wer eigene Spalten gewählt hat, behält sie. Ab 2400 und 3400 Pixel wächst die Schrift.

## Gestaltung von Kennzahlen und Positionen

- **Kennzahlen** (`nx:Kpi` in einem Behälter mit `nxKpis`) stehen flach nebeneinander, getrennt durch feine Linien: ohne Kasten, farbigen Rand oder Schatten. Den Zustand zeigt nur die Farbe des Werts. Führt eine Kennzahl weiter, hat ihre Beschriftung die Linkfarbe.
- **Bereiche** (`nxCard`) haben eine feine Linie und kleine Ecken, keinen Schatten.
- **Belegpositionen** (`salLines`) belegen eine Zeile. Die Zeile führt in die Details, seltene Aktionen stehen im Menü der Zeile. Auf dem Telefon steht die Kurzfassung unter der Bezeichnung. Genutzt in Angeboten, Kostenvoranschlägen, Kundenaufträgen und Rechnungen.

## Aufbau der Detailseiten

- **Zwei Bauarten** (gemeinsame Klasse `rcPage`): Service- und Kundenseiten (`svPage`) zeigen die Angaben links als Karten (`svSide`), die Arbeit daneben. Belege und Aufträge (`erpPage`) beginnen mit dem Block **Kopfdaten** (`erpHead`): Spalten für Partner, Beleg, Bedingungen und Werte mit Feldern im Lesemodus, darunter die Positionen als Raster.
- **Kopf:** Symbol, Nummer und Name, Status groß rechts (eingeklappt klein neben dem Titel), höchstens drei sichtbare Aktionen (`calmActions`), der Weg des Belegs als Leiste (`nxPath`) und eine Zeile Fakten.
- **Mitte:** wenige Reiter. Der erste heißt überall **„Daten“** (Platz `side`, Klasse `nxData` oder `svSide`; beim Ticket „Übersicht“): alle Angaben des Datensatzes, offen. Beim Öffnen erscheint der auf dieser Seitenart zuletzt gewählte Reiter (`startTab`, je Gerät), sonst „Daten“. Leere Nebentabellen erscheinen nicht, nur der Knopf zum Anlegen.
- **Rechts** (Platz `rail`): eine kurze, schmale Spalte, höchstens zwei oder drei Themen. Meist nur **Zusammenhang** (`addRelated`): die ersten sechs verbundenen Vorgänge mit Art, Stand und Betreff, „Alle n anzeigen“ klappt den Rest auf, darunter „Folgevorgang anlegen“ als ein Menü. Beim Ticket kommen offene Freigaben und der Kunde dazu. Ohne Inhalt entfällt die Spalte. Rechnungsentwürfe erscheinen dort schon vor dem Festschreiben.
- **Seiten ohne Reiter** (zum Beispiel Abrechnungslauf, Archivbeleg) behalten rechts einklappbare Themen (`foldCard`).
- **Dateien und Belegfluss** kommen in den Platz `filesHost`; ältere Objektseiten erhalten sie als Abschnitt.
- **Anlegen** geschieht auf einer eigenen Eingabeseite (`FormPage`), kurze Rückfragen bleiben Fenster. Jede Gruppe ist eine Karte, höchstens zwei nebeneinander, Beschriftung über dem Feld. Masken mit einem Feld „Kunde“ zeigen rechts die Kundenübersicht (`CustomerPanel`): Kontakt, Vereinbarung, Verträge, offene Tickets und Reparaturen.
- **Filterleiste:** Die ersten fünf Filter stehen immer da, die übrigen hinter „Weitere Filter“. Ein gesetzter Filter bleibt sichtbar.

## Datenmodell (Migrationen 0008 und 0089)

| Tabelle | Inhalt |
|---|---|
| `saved_view` | gespeicherte Ansicht je Benutzer und Liste: Name, geteilt ja/nein, Zustand als Textpaare, Version für `If-Match` |
| `user_preference` | persönliche Einstellung: `home` (Reihenfolge, ausgeblendete Bereiche), `view:<liste>` (Standardansicht), `period:<auswertung>` (Zeitraum) |
| `home_tile` | eigene Kennzahl: Liste, Ansicht, Bezeichnung, Schwelle, Reihenfolge. Nur für die Person selbst sichtbar, nicht für Externe; wird die Ansicht gelöscht, bleibt die Zeile ohne Ansicht stehen |

Alle haben `tenant_id`, zusammengesetzte Fremdschlüssel, Row Level Security und Audit-Trigger. Der Inhalt (`state`, `value`, Bezeichnung) steht nicht im Protokoll. Alle übrigen Zahlen werden bei jedem Aufruf aus den Fachtabellen berechnet; es gibt keine Zwischenspeicherung.

## Schnittstellen

| Aufruf | Recht | Inhalt |
|---|---|---|
| `GET /api/v1/cockpit` | `partner.read` | Startseite; Ticketzahlen mit `ticket.read`, interne Auswertungen mit `ticket.internal`, Geräte mit `ci.read` |
| `GET /api/v1/partners/:id/summary` | `partner.read` | Kennzahlen der Kundenakte |
| `GET /api/v1/tickets/:id/timeline` | `ticket.read` | Wechsel von Status und Priorität; Zuständigkeit nur intern |
| `GET /api/v1/configuration-items/:id/map` | `ci.read` | Nachbarn bis zwei Schritte, höchstens 40 |
| `/api/v1/views`, `/api/v1/me/preferences/:key` | angemeldet | Ansichten und Einstellungen; ohne `list` alle sichtbaren Ansichten |
| `/api/v1/me/home-tiles`, `…/:id`, `…/order` | angemeldet, nur intern | eigene Kennzahlen; Ändern und Entfernen mit `If-Match`, Umordnen nennt alle Zeilen mit Fassung |
| `GET /api/v1/finance/exports/invoices?ids=` | `invoice.internal` | bis zu 100 festgeschriebene Rechnungen als ZIP, mit erneuter Bestätigung der Person und Eintrag im Protokoll |
| `GET /api/v1/purchase/exports/orders?ids=` | `purchase.read` | ebenso für festgeschriebene Bestellungen |

OData `$orderby` versteht zusätzlich einwertige Verknüpfungen wie `Partner/Name`; Rechte auf Ziel und Feld werden geprüft.

## Rechte

- Externe sehen nur eigene Vorgänge und Geräte (Row Level Security). Frist, Zuständigkeit und Auslastung werden für sie weder abgefragt noch gebunden.
- Geteilte Ansichten sieht das eigene Team, nie ein Kunde. Ändern kann nur, wer sie angelegt hat; löschen zusätzlich, wer `tenant.write` hat.

## Den Listenbaustein verwenden

In der View: eine leere `FlexBox` für die Filterleiste, eine Tabelle mit ausgesetzter Bindung und eine Toolbar. Wählbare Spalten tragen `app:key`; ohne `app:key` bleibt eine Spalte immer sichtbar, mit `visible="false"` ist sie nur wählbar.

```xml
<FlexBox id="bar" wrap="Wrap" alignItems="End" class="nxTiles nxFilterBar"/>
<Table id="table" updateFinished=".updateCount" growing="true" items="{path: '/Orders', suspended: true, parameters: {$count: true}, events: {dataReceived: '.onDataReceived'}, templateShareable: false}">
  <headerToolbar><OverflowToolbar id="toolbar"><Title text="{i18n>orders} ({filter>/count})"/><ToolbarSpacer/></OverflowToolbar></headerToolbar>
  <columns><Column app:key="name"><Text text="{i18n>name}"/></Column></columns>
```

Im Controller (Route mit `:?query:`):

```ts
onInit() {
	this.list = new ListSupport(this, {
		list: "orders", route: "orders", bar: "bar", table: "table", toolbar: "toolbar",
		fields: [
			{ key: "q", label: "search", kind: "search" },
			{ key: "status", label: "status", kind: "multi", path: "Status", options: [{ key: "open", text: this.text("status.open") }] },
			{ key: "partner", label: "customer", kind: "partner", path: "PartnerID" },
			{ key: "period", label: "tk.period", kind: "period", path: "CreatedAt" }
		],
		sorts: [{ key: "CreatedAt", label: "sort.CreatedAt", desc: true }],
		groups: [{ key: "status", label: "status", path: "Status", text: (row) => row.getProperty("Status") as string }]
	});
}
updateCount() { this.list.updateCount(); }
```

- `list` muss zum Muster der Schnittstelle passen (Kleinbuchstaben) und ist der Schlüssel der gespeicherten Ansichten.
- Der Baustein legt das Modell `filter` an und hört selbst auf die Route. `list.refresh()` lädt neu, `list.set({...})` ändert den Zustand.
- Filter mit interner Wirkung nur aufnehmen, wenn das Recht besteht. Zustandswerte sind immer Text.
- Sprünge von außen setzen `v: "std"`, damit die persönliche Standardansicht nicht dazwischenkommt.

Felder und Sortierungen der zwölf Listen, aus denen Kennzahlen entstehen, stehen in `service/listFields.ts` (`LISTS`). Liste und Kennzahl nutzen dieselbe Beschreibung, deshalb stimmen Zahl und Treffer überein. Eine weitere Liste wird dort eingetragen und im Controller mit `LISTS.<name>.fields(this, {})` verwendet.

Weitere Bausteine: `service/listBulk.ts` (Auswahl und Aktionen einer Liste), `service/period.ts` (Auswahl des Zeitraums), `service/homeTiles.ts`, `service/bulk.ts` (Mehrfachaktion mit Ergebnisdialog), `service/pick.ts` (Auswahl, auch über alle Treffer), `service/personalize.ts` (Anordnen-Dialog), `control/Kpi`, `BarList`, `DayBars`, `Countdown`, `ServiceMap`, die CSS-Klassen `nxCard`, `nxKpis`, `nxMuted`.

## Entscheidungen

- **Zeiträume** zählen beide Randtage und richten sich nach Europe/Berlin. Die Vorperiode ist gleich lang und endet am Tag davor. Vorgaben bleiben 14 Tage (Eingang und Lösung), 30 Tage (Fristen, Abläufe), 60 Tage voraus (Laufzeiten) und 90 Tage (Service Management, Werkstatt, Abschlussquote). Lange Zeiträume zeigt das Diagramm je Woche oder Monat.
- **Eigene Kennzahlen speichern keine Zahl.** Gezählt wird beim Anzeigen mit den Rechten der Person. Fehlt das Recht oder die Ansicht, steht der Grund da. Eine erreichte Schwelle steht auch in Worten da.
- **Rechnungen senden** überspringt in der Mehrfachaktion, was schon versandt ist oder wartet (`onlyUnsent`), und meldet Adressen mit früherem Rückläufer, statt sie stillschweigend anzuschreiben.
- **Zustand in der Adresse.** Ansicht, Filter, Spalten und Darstellung sind verlinkbar; gespeicherte Ansichten enthalten dieselben Parameter.
- **Diagramme als eigene Controls.** OpenUI5 enthält keine Diagrammbibliothek. Balken sind echte Tabellen, das Tagesdiagramm hat eine aufklappbare Tabelle; keine Aussage hängt allein an der Farbe.
- **Board nutzt den vorhandenen Statusbefehl.** Erlaubte Wechsel kommen vom Server, Pflichtangaben werden abgefragt, `If-Match` verhindert Überschreiben. „Verschieben“ ist die gleichwertige Alternative zum Ziehen.
- **Countdown rechnet keine Geschäftszeit.** Er zählt die Uhrzeit bis zum Zeitpunkt, den der Server berechnet hat. Der Balken zeigt deshalb verstrichene Uhrzeit, nicht verbrauchte Geschäftszeit.
- **Mehrfachaktionen laufen je Eintrag einzeln** mit dessen Version (Artikel gemeinsam: alle oder keiner). Teilerfolge sind möglich und werden benannt.
- **„Alle … auswählen“** erscheint, wenn alle geladenen Zeilen markiert sind und der Filter mehr Treffer hat. Welche Einträge gemeint sind, steht in diesem Moment fest; ändert jemand einen davon, bevor die Aktion läuft, wird er nicht überschrieben, sondern gemeldet. Ein neuer Filter hebt die Auswahl auf. Lehnt der Server wegen zu vieler Anfragen ab, wartet die Aktion und macht dann weiter.
- **Entwürfe bleiben im Browser**, getrennt nach Benutzer und Ticket, samt Sichtbarkeit. Beim Abmelden werden sie gelöscht; läuft die Sitzung nur ab, bleiben sie liegen.
- **Fokus beim Öffnen von Dialogen.** OpenUI5 setzt den Anfangsfokus nach der Öffnungsbewegung ein zweites Mal. `service/dialogFocus.ts` hält ihn in dem Feld, das inzwischen gewählt wurde; schnelle Eingaben landen sonst im ersten Feld.

## Was fehlt

- Die offene Startseite lädt alle zwei Minuten nach, solange sie zu sehen ist und kein Dialog offen steht; sofortige Meldungen gibt es nicht.
- Feste Zeiträume haben noch die Kennzahlen der Kundenakte (30 und 60 Tage) und der Filter ablaufender Lizenzen (60 Tage). Finanzen, Vertragsauswertung und Controlling rechnen in Monaten und haben ihre eigene Auswahl.
- Eigene Kennzahlen gibt es für Tickets, Geschäftspartner, Inventar, Verträge, Projekte, Serviceaufträge, Reparaturen, Bestellungen, Rechnungen, Angebote, Kundenaufträge und Leads; gezählt werden Treffer, keine Summen.
- Board: höchstens 20 Karten je Spalte vor dem Nachladen; Gruppierung und Spaltenauswahl gelten nur für Tabellen.
- Mehrfachaktionen ändern höchstens 500 Einträge auf einmal, Etiketten, Übergabeprotokolle und PDF-Sammlungen höchstens 100. Weitere Listen, etwa Verkaufschancen, Lagerbewegungen und Eingangsrechnungen, haben keine Auswahl aller Treffer.
- Die Service-Map ist nicht verschiebbar oder zoombar.

## Bekannte Einschränkung der Barrierefreiheit

Auf schmalen Breiten zeigt `sap.m.Table` ausgeblendete Spalten unter der Zeile. OpenUI5 1.148 setzt diese Zelle in eine Zeile mit `role="none"`; axe meldet dafür `aria-required-children` (gemessen bei 390, 900 und 1100 Pixeln). Das Markup stammt aus dem Framework und wird hier nicht überschrieben. Mit einem Screenreader ist es noch nicht geprüft. Die Browsertests lassen die Regel nur aus, wenn eine solche Tabelle zu sehen ist (`popinRules`).

**Daten zuerst:** Auf den Seiten von Artikel, Bestand, Lieferantenanfrage, Projekt und Gerät stehen Bestand, Preise, Positionen, Strukturplan und Verlauf direkt unter den Kopfdaten statt in eigenen Reitern. Karten einer Reihe sind gleich hoch. Ein neu geöffneter Beleg beginnt mit offenem Kopf.

**Zeilenhöhe in Firefox:** Firefox berechnet Tabellenzeilen zu niedrig, wenn Zellen auf einer Grundlinie stehen und eine davon mehrzeilig ist; die letzte Zeile wurde abgeschnitten. `style.css` gleicht das nur für Firefox aus. Die Browsertests laufen in Chromium und zeigen diesen Fehler nicht: Änderungen an Tabellenzellen zusätzlich in Firefox ansehen.
