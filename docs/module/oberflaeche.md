# Arbeitsplätze und Oberfläche

## Umfang

- **Startseite** je nach Rechten: Service Desk, Technik, Büro oder Kundenportal. Kennzahlen mit Sprung in die passend gefilterte Liste, Diagramme (Eingang und Lösung je Tag, offene Tickets nach Alter und Priorität, eingehaltene Fristen, Auslastung), dringendste Fristen, „Wartet auf mich“, ablaufende Garantien und Laufzeiten, Aktivitäten. Bereiche lassen sich ausblenden und umsortieren.
- **Tickets** als Tabelle, Board nach Status oder Liste mit Ticket daneben. Mehrfachaktionen für Zuständigkeit, Kategorie und Priorität mit Ergebnis je Ticket.
- **Ticketseite** mit laufenden Fristen, gemeinsamem Verlauf aus Nachrichten und Wechseln, Kunde, Ansprechpartner, verknüpften Geräten und weiteren offenen Tickets, „Mir zuweisen“, Tastenkürzeln und lokalem Entwurf.
- **Kundenakte** mit Kennzahlen im Kopf und Geräteliste, **Gerät** mit Service-Map und gleichwertiger Liste.
- **Listenbaustein** für Filterleiste, gespeicherte Ansichten, Spalten, Sortierung und Gruppierung; genutzt von allen großen Listen. Eigene Felder des Mandanten erscheinen dort als Filter, sobald es welche gibt (`customFields(this, "partner")`).
- **Favoriten und Verlauf:** Der Stern steht im Kopf jeder Detailseite, deren Art die globale Suche kennt. `service/Favorites.ts` setzt ihn an einer Stelle für alle Seiten und vermerkt das Öffnen; die Startseite zeigt Favoriten (bis 100) und die zehn zuletzt geöffneten Datensätze.

## Gestaltung von Kennzahlen und Positionen

- **Kennzahlen** (`nx:Kpi` in einem Behälter mit `nxKpis`) stehen flach nebeneinander, getrennt durch feine Linien: ohne Kasten, farbigen Rand oder Schatten. Den Zustand zeigt nur die Farbe des Werts. Führt eine Kennzahl weiter, hat ihre Beschriftung die Linkfarbe.
- **Bereiche** (`nxCard`) haben eine feine Linie und kleine Ecken, keinen Schatten.
- **Belegpositionen** (`salLines`) belegen eine Zeile. Die Zeile führt in die Details, seltene Aktionen stehen im Menü der Zeile. Auf dem Telefon steht die Kurzfassung unter der Bezeichnung. Genutzt in Angeboten, Kostenvoranschlägen, Kundenaufträgen und Rechnungen.

## Datenmodell (Migration 0008)

| Tabelle | Inhalt |
|---|---|
| `saved_view` | gespeicherte Ansicht je Benutzer und Liste: Name, geteilt ja/nein, Zustand als Textpaare, Version für `If-Match` |
| `user_preference` | persönliche Einstellung: `home` (Reihenfolge, ausgeblendete Bereiche), `view:<liste>` (Standardansicht) |

Beide haben `tenant_id`, zusammengesetzte Fremdschlüssel, Row Level Security und Audit-Trigger. Der Inhalt (`state`, `value`) steht nicht im Protokoll. Alle übrigen Zahlen werden bei jedem Aufruf aus den Fachtabellen berechnet; es gibt keine Zwischenspeicherung.

## Schnittstellen

| Aufruf | Recht | Inhalt |
|---|---|---|
| `GET /api/v1/cockpit` | `partner.read` | Startseite; Ticketzahlen mit `ticket.read`, interne Auswertungen mit `ticket.internal`, Geräte mit `ci.read` |
| `GET /api/v1/partners/:id/summary` | `partner.read` | Kennzahlen der Kundenakte |
| `GET /api/v1/tickets/:id/timeline` | `ticket.read` | Wechsel von Status und Priorität; Zuständigkeit nur intern |
| `GET /api/v1/configuration-items/:id/map` | `ci.read` | Nachbarn bis zwei Schritte, höchstens 40 |
| `/api/v1/views`, `/api/v1/me/preferences/:key` | angemeldet | Ansichten und Einstellungen |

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

Weitere Bausteine: `service/bulk.ts` (Mehrfachaktion mit Ergebnisdialog), `service/pick.ts` (Auswahl, auch über alle Treffer), `service/personalize.ts` (Anordnen-Dialog), `control/Kpi`, `BarList`, `DayBars`, `Countdown`, `ServiceMap`, die CSS-Klassen `nxCard`, `nxKpis`, `nxMuted`.

## Entscheidungen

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
- Fristerfüllung und Zeitraum der Auswertungen sind fest (14, 30 und 60 Tage).
- Board: höchstens 20 Karten je Spalte vor dem Nachladen; Gruppierung und Spaltenauswahl gelten nur für Tabellen.
- Mehrfachaktionen ändern höchstens 500 Einträge auf einmal, Etiketten und Übergabeprotokolle höchstens 100. Auf anderen Listen als Tickets, Inventar, Artikel, Wiedervorlagen, Projekten und Verträgen gibt es keine Auswahl aller Treffer.
- Die Service-Map ist nicht verschiebbar oder zoombar.

## Bekannte Einschränkung der Barrierefreiheit

Auf schmalen Breiten zeigt `sap.m.Table` ausgeblendete Spalten unter der Zeile. OpenUI5 1.148 setzt diese Zelle in eine Zeile mit `role="none"`; axe meldet dafür `aria-required-children` (gemessen bei 390, 900 und 1100 Pixeln). Das Markup stammt aus dem Framework und wird hier nicht überschrieben. Mit einem Screenreader ist es noch nicht geprüft.
