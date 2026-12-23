# Stammdaten- und Statusmodelle

## Umgesetzt

**Geschäftspartner:** `active` ↔ `blocked` ↔ `archived`, jeder Wechsel erlaubt und protokolliert. Archivierte Partner fehlen in der Standardliste. Sperrwirkungen auf Aufträge und Rechnungen folgen mit diesen Belegen.

**Benutzerzugang:** eingeladen (kein Passwort) → aktiv ↔ deaktiviert. Deaktivieren beendet Sitzungen sofort. Der letzte aktive Inhaber und der eigene Zugang sind geschützt.

**Ticket** (`packages/domain/src/tickets.ts`): neu → in Bearbeitung ↔ wartend → gelöst → geschlossen. Anfragen können vor der Bearbeitung eine Genehmigung durchlaufen und abgelehnt werden. Lösung, Wartegrund und Ablehnung verlangen eine Angabe. Kunden bestätigen eine Lösung oder widersprechen und ziehen unbearbeitete Meldungen zurück.

**Serviceauftrag** (`packages/domain/src/orders.ts`): neu → geplant → in Arbeit ↔ angehalten → fertiggestellt → abgeschlossen; Abbruch bis zur Fertigstellung. „Geplant“ setzt allein die Terminplanung. Fertigstellen verlangt einen Arbeitsbericht und erledigte Pflichtpunkte. Wiederöffnen verlangt eine Begründung.

**Zeitbuchung:** läuft ↔ pausiert → erfasst → freigegeben oder zurückgewiesen.

**Artikel:** Entwurf → Prüfung → veröffentlicht → archiviert; Änderungen erzeugen eine neue Version.

Unzulässige Übergänge lehnt der Server ab. Wartende Tickets halten die Lösungsfrist nur bei freigegebenen Wartegründen an. Feiertage folgen dem Bundesland am Standort, sonst dem der Firma.

## Entwurf für kommende Phasen

| Objekt | Ablauf |
|---|---|
| Change | Entwurf → bewertet → genehmigt → geplant → umgesetzt → geprüft → geschlossen; Standard überspringt die Genehmigung, Emergency holt sie nach |
| Angebot | Entwurf → versendet → angenommen, abgelehnt oder abgelaufen; Änderungen erzeugen eine neue Version |
| Rechnung | Entwurf → festgeschrieben → teilweise bezahlt → bezahlt; Korrektur nur per Folgebeleg |
| Vertrag | Entwurf → aktiv ↔ pausiert → gekündigt → beendet |
| Reparatur | siehe Masterprompt 13.3; Pflichtfelder je Status noch festlegen |
