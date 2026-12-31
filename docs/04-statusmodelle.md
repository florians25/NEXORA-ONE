# Statusmodelle

Die Übergänge prüft der Server, unzulässige lehnt er ab. Quellen: `packages/domain/src` und die `CHECK`-Bedingungen der Migrationen. Was je Übergang Pflicht ist, steht in den [Moduldokumenten](module/). Statusmodelle sind im Code festgelegt, nicht konfigurierbar.

## Stammdaten

- **Geschäftspartner:** aktiv ↔ gesperrt ↔ archiviert, jeder Wechsel erlaubt und protokolliert.
- **Benutzerzugang:** eingeladen → aktiv ↔ deaktiviert. Deaktivieren beendet Sitzungen sofort. Der letzte aktive Inhaber und der eigene Zugang sind geschützt.
- **Gerät:** geplant, aktiv, in Reparatur, außer Betrieb.

## Service

```mermaid
stateDiagram-v2
  state "neu" as n
  state "Genehmigung" as g
  state "in Bearbeitung" as b
  state "wartend" as w
  state "gelöst" as l
  state "geschlossen" as z
  state "abgelehnt" as a
  [*] --> n
  n --> g: nur Anfrage
  g --> b
  g --> a
  n --> b
  n --> w
  b --> w
  w --> b
  b --> l
  w --> l
  l --> b: Widerspruch
  l --> z
```

Tickets lassen sich vor der Lösung stornieren. Lösung, Wartegrund und Ablehnung verlangen eine Angabe. Wartende Tickets halten die Lösungsfrist nur bei freigegebenen Wartegründen an.

| Objekt | Ablauf |
|---|---|
| Problem | neu → Analyse → bekannter Fehler → gelöst → geschlossen; zurück zur Analyse möglich, Storno vor der Lösung |
| Change | Entwurf → Genehmigung → genehmigt → Umsetzung → Review → geschlossen; abgelehnt zurück in den Entwurf. Standard-Change aus Vorlage überspringt die Genehmigung, Notfall-Change holt sie vor dem Schließen nach |
| Major Incident | Untersuchung ↔ Ursache erkannt ↔ Beobachtung → gelöst → geschlossen; wieder aufnehmbar |
| Statusmeldung | Störung: Untersuchung, Ursache erkannt, Beobachtung, gelöst · Wartung: geplant, läuft, abgeschlossen, abgesagt |
| Wissensartikel | Entwurf → Prüfung → veröffentlicht → archiviert; Änderungen erzeugen eine neue Fassung |

## Einsatz und Projekte

| Objekt | Ablauf |
|---|---|
| Serviceauftrag | neu → geplant → in Arbeit ↔ angehalten → fertiggestellt → abgeschlossen. „Geplant“ setzt allein die Terminplanung. Fertigstellen verlangt Arbeitsbericht und erledigte Pflichtpunkte, Wiederöffnen eine Begründung |
| Zeitbuchung | läuft ↔ pausiert → erfasst → freigegeben oder zurückgewiesen |
| Projekt | Entwurf → aktiv ↔ angehalten → abgeschlossen (wieder aufnehmbar); Storno |
| Projektvorgang | offen, in Arbeit, blockiert, erledigt, entfallen · Änderungsantrag: offen → genehmigt oder abgelehnt |

## Vertrieb und Verträge

| Objekt | Ablauf |
|---|---|
| Lead | neu, kontaktiert, qualifiziert, übernommen, verloren |
| Angebot, Kostenvoranschlag | Entwurf → versendet → angenommen, abgelehnt, abgelaufen oder durch neue Fassung ersetzt |
| Reparatur wartet auf Teile | wechselt automatisch zu „In Reparatur“, sobald alle Teile reserviert oder entnommen sind und die Freigabe vorliegt; von Hand zurückgestellt bleibt sie stehen |
| Voranschlag einer Reparatur | wie oben; bis zum bei der Annahme freigegebenen Betrag beim Bereitstellen sofort angenommen, ohne den Status „Wartet auf Freigabe“ |
| Kundenauftrag | offen ↔ abgeschlossen; Storno |
| Vertrag | Entwurf → aktiv ↔ pausiert → gekündigt → beendet; verworfen |
| Abrechnungslauf | Vorschau → freigegeben → läuft → fertig oder fehlgeschlagen (fortsetzbar); Zeile: geplant, erledigt, übersprungen, fehlgeschlagen |
| Buchung am Vertragskonto | beantragt → freigegeben oder abgelehnt |
| Fremdkostenaufteilung | Entwurf → freigegeben → zurückgenommen |
| Fakturavorrat | offen oder gesperrt → im Entwurf → berechnet; storniert |

## Einkauf und Lager

| Objekt | Ablauf |
|---|---|
| Bedarf | offen → bestellt; storniert |
| Lieferantenanfrage | Entwurf → angefragt → bestellt; verworfen |
| Rahmenvereinbarung | Entwurf → abgeschlossen → beendet; „beginnt noch“, „läuft bald aus“ (unter 30 Tage), „abgelaufen“ und „voll abgerufen“ ergeben sich aus Laufzeit und Abrufen |
| Bestellung | Entwurf → Freigabe → freigegeben → bestellt → erledigt; storniert |
| Lieferung | Entwurf → kommissioniert → gebucht; storniert |
| Reklamation Kunde | angemeldet → Ware da → entschieden → erledigt; zurückgezogen |
| Reklamation Lieferant | angemeldet → zurückgesendet → erledigt; zurückgezogen |
| Inventur | offen → gebucht; storniert |
| Seriennummer | neu, am Lager, ausgeliefert, installiert, verbraucht, verloren, verschrottet, zurück an Lieferant, ungültig |
| Eingangsrechnung | erhalten → Prüfung → freigegeben oder abgelehnt; storniert |

## Finanzen

| Objekt | Ablauf |
|---|---|
| Rechnung | Entwurf → festgeschrieben, danach unveränderlich. Korrektur und Storno sind eigene Belege. Den Zahlungsstand liefert der offene Posten |
| E-Rechnungseingang | neu → übernommen oder abgelehnt |
| Bankumsatz | offen, zugeordnet, ignoriert |
| Zahllauf | Entwurf → Datei erzeugt; storniert. Ob die Bank ausgeführt hat, zeigt erst der Kontoauszug |
| Mahnung | vorgeschlagen → freigegeben oder verworfen |
| Buchungsperiode | offen, geschlossen |

## Werkstatt

```mermaid
stateDiagram-v2
  state "angemeldet" as r
  state "angenommen" as e
  state "Diagnose" as d
  state "wartet auf Freigabe" as f
  state "Teile" as t
  state "in Reparatur" as i
  state "Fremdreparatur" as x
  state "Qualitätsprüfung" as q
  state "fertig" as b
  state "übergeben" as h
  state "abgeschlossen" as c
  [*] --> r
  r --> e
  e --> d
  d --> f
  f --> t
  d --> t
  t --> i
  d --> i
  d --> x
  i --> q
  q --> b: Freigaberecht
  d --> b: ohne Reparatur
  b --> i: Wiederöffnen
  b --> h
  h --> c
```

Vereinfacht; Storno und weitere Rückwege stehen in `packages/domain/src/repair.ts`. Ergebnis: repariert, ohne Befund, nicht reparabel oder abgelehnt. RMA: beantragt → genehmigt → versendet → beim Lieferanten → Rückweg → erhalten → geschlossen; abgelehnt, storniert.

## Abläufe, Dokumente, Controlling

| Objekt | Ablauf |
|---|---|
| Ablauf-Ausführung | läuft ↔ wartet → fertig, fehlgeschlagen oder abgebrochen |
| Genehmigung | offen → genehmigt, abgelehnt oder zurückgezogen |
| Löschlauf | vorgeschlagen → freigegeben → erledigt; verworfen |
| Datenschutzanfrage | offen → beantwortet, abgelehnt oder zurückgezogen |
| Prüfexport | wartet → bereit → abgelaufen; fehlgeschlagen |
| Prüflauf | wartet → ohne Befund, Abweichung oder fehlgeschlagen |
| Planung | Entwurf → aktiv → archiviert |
