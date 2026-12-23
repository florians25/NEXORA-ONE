# Rollenmatrix

Quelle im Code: `packages/domain/src/permissions.ts`. Mandanten erhalten diese Rollen beim Anlegen.

| Recht | Inhaber | Service Desk | Technik | Disposition | Vertrieb | Einkauf | Buchhaltung | Prüfung | Kunden-Admin | Ansprechpartner |
|---|---|---|---|---|---|---|---|---|---|---|
| `partner.read` Partner lesen | ● | ● | ● | ● | ● | ● | ● | ● | eigene | eigene |
| `partner.write` Partner anlegen, ändern | ● | ● | | | ● | ● | ● | | | |
| `partner.internal` Notizen, Steuernummer, Zahlungsbedingung | ● | ● | | ● | ● | ● | ● | ● | | |
| `tenant.read` Firmendaten lesen | ● | ● | ● | ● | ● | ● | ● | ● | | |
| `tenant.write` Firmendaten ändern | ● | | | | | | | | | |
| `user.manage` Benutzer verwalten | ● | | | | | | | | | |
| `audit.read` Protokoll lesen | ● | | | | | | | ● | | |

Regeln:

- Externe Rollen gelten nur für Zugänge, die an einen Kunden gebunden sind, und umgekehrt (Datenbank-Trigger).
- „eigene“ setzt die Datenbank durch: Externe sehen ausschließlich ihren Geschäftspartner.
- Niemand vergibt oder verwaltet Rechte, die er selbst nicht besitzt.
- Interne Felder verhalten sich ohne Recht wie unbekannte Felder, auch in Filter und Sortierung.
