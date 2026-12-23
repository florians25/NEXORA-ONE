# Stammdaten- und Statusmodelle

## Umgesetzt

**Geschäftspartner:** `active` ↔ `blocked` ↔ `archived`, jeder Wechsel erlaubt und protokolliert. Archivierte Partner fehlen in der Standardliste. Sperrwirkungen auf Aufträge und Rechnungen folgen mit diesen Belegen.

**Benutzerzugang:** eingeladen (kein Passwort) → aktiv ↔ deaktiviert. Deaktivieren beendet Sitzungen sofort. Der letzte aktive Inhaber und der eigene Zugang sind geschützt.

## Entwurf für Phase 2 bis 4

Statuswechsel werden als Actions mit Pflichtfeldern umgesetzt; unzulässige Übergänge lehnt der Server ab.

| Objekt | Ablauf |
|---|---|
| Incident | neu → in Bearbeitung ↔ wartet (Kunde, Lieferant, Termin) → gelöst → geschlossen; gelöst → in Bearbeitung bei Wiedereröffnung |
| Service Request | eingereicht → Genehmigung → Erfüllung → abgeschlossen; oder abgelehnt, storniert |
| Change | Entwurf → bewertet → genehmigt → geplant → umgesetzt → geprüft → geschlossen; Standard überspringt die Genehmigung, Emergency holt sie nach |
| Serviceauftrag | geplant → bestätigt → unterwegs → in Arbeit ↔ pausiert → erledigt → bestätigt vom Kunden → fakturierbar |
| Angebot | Entwurf → versendet → angenommen, abgelehnt oder abgelaufen; Änderungen erzeugen eine neue Version |
| Rechnung | Entwurf → festgeschrieben → teilweise bezahlt → bezahlt; Korrektur nur per Folgebeleg |
| Vertrag | Entwurf → aktiv ↔ pausiert → gekündigt → beendet |
| Reparatur | siehe Masterprompt 13.3; Pflichtfelder je Status in Phase 3 festlegen |

SLA-Pausen gelten nur für freigegebene Wartegründe. Fristen rechnet der Server aus Zeitpunkten, Geschäftszeiten und Feiertagen des Bundeslands am Standort (`site.federal_state` ist dafür vorhanden).
