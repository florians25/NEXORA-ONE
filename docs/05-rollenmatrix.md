# Rollenmatrix

Quelle im Code: `packages/domain/src/permissions.ts`. Mandanten erhalten diese Rollen beim Anlegen.

| Recht | Inhaber | Service Desk | Technik | Disposition | Vertrieb | Einkauf | Buchhaltung | Prüfung | Kunden-Admin | Ansprechpartner |
|---|---|---|---|---|---|---|---|---|---|---|
| `partner.read` Partner lesen | ● | ● | ● | ● | ● | ● | ● | ● | eigene | eigene |
| `partner.write` Partner anlegen, ändern | ● | ● | | | ● | ● | ● | | | |
| `partner.internal` Notizen, Steuernummer, Zahlungsbedingung | ● | ● | | ● | ● | ● | ● | ● | | |
| `tenant.read` Firmendaten lesen | ● | ● | ● | ● | ● | ● | ● | ● | | |
| `tenant.write` Firmendaten und Einstellungen ändern | ● | | | | | | | | | |
| `user.manage` Benutzer verwalten | ● | | | | | | | | | |
| `audit.read` Protokoll lesen | ● | | | | | | | ● | | |
| `ticket.read` Tickets sehen | ● | ● | ● | ● | ● | ● | ● | ● | eigene | eigene |
| `ticket.create` Melden und antworten | ● | ● | ● | ● | ● | | | | ● | ● |
| `ticket.write` Bearbeiten, zuweisen, Status ändern | ● | ● | ● | ● | | | | | | |
| `ticket.approve` Service Requests genehmigen oder ablehnen | ● | | | | | | | | ● | |
| `ticket.internal` Fristen, Zuständigkeit und interne Notizen sehen | ● | ● | ● | ● | ● | ● | ● | ● | | |
| `ci.read` Geräte und Systeme sehen | ● | ● | ● | ● | ● | ● | ● | ● | eigene | eigene |
| `ci.write` Anlegen, ändern, verknüpfen | ● | ● | ● | ● | | | | | | |
| `ci.internal` Interne Notizen und Tresor-Verweise sehen | ● | ● | ● | ● | ● | ● | ● | ● | | |
| `knowledge.read` Artikel lesen | ● | ● | ● | ● | ● | ● | ● | ● | freigegebene | freigegebene |
| `knowledge.write` Artikel schreiben und zur Prüfung geben | ● | ● | ● | ● | | | | | | |
| `knowledge.publish` Freigeben, veröffentlichen, archivieren | ● | ● | | | | | | | | |
| `catalog.read` Leistungen sehen | ● | ● | ● | ● | ● | ● | ● | ● | freigegebene | freigegebene |
| `catalog.order` Leistungen bestellen | ● | ● | ● | ● | ● | | | | ● | ● |
| `catalog.manage` Leistungen und Formulare pflegen | ● | ● | | | | | | | | |
| `order.read` Serviceaufträge und eigene Termine sehen | ● | ● | ● | ● | ● | ● | ● | ● | eigene | eigene |
| `order.write` Aufträge anlegen, bearbeiten, Status ändern, Leistungsnachweis erstellen | ● | ● | ● | ● | | | | | | |
| `order.internal` Interne Notizen, Checklisten, Kosten und Zuständigkeit sehen | ● | ● | ● | ● | ● | ● | ● | ● | | |
| `order.confirm` Als Kunde Termine und Leistungsnachweise bestätigen | ● | | | | | | | | ● | |
| `schedule.write` Termine planen, Arbeitszeiten, Abwesenheiten und Qualifikationen pflegen | ● | ● | | ● | | | | | | |
| `time.track` Eigene Zeiten erfassen | ● | ● | ● | ● | | | | | | |
| `time.read` Zeiten aller Personen sehen | ● | | | ● | | | ● | ● | | |
| `time.approve` Zeiten freigeben oder zurückweisen | ● | | | ● | | | | | | |

Regeln:

- Externe Rollen gelten nur für Zugänge, die an einen Kunden gebunden sind, und umgekehrt (Datenbank-Trigger).
- „eigene“ setzt die Datenbank durch: Externe sehen ausschließlich ihren Geschäftspartner.
- Niemand vergibt oder verwaltet Rechte, die er selbst nicht besitzt.
- Artikel und Leistungen sehen Externe nur, wenn sie für ihren Kunden freigegeben sind.
- Techniker sehen fremde Zeiten nicht, nur die Summe je Auftrag oder Ticket.
- Eigene Rollen lassen sich noch nicht in der Oberfläche anlegen.
- Interne Felder verhalten sich ohne Recht wie unbekannte Felder, auch in Filter und Sortierung.
