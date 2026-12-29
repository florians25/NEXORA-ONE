# Rollenmatrix

Quelle im Code: `packages/domain/src/permissions.ts` (84 Rechte, 13 Rollenvorlagen). Mandanten erhalten diese Rollen beim Anlegen. Eigene Rollen lassen sich unter **Sicherheit** anlegen, siehe [Sicherheit](module/sicherheit.md).

## Interne Rollen

### Stammdaten und Verwaltung

| Recht | Inhaber | Service Desk | Technik | Disposition | Vertrieb | Einkauf | Buchhaltung | Prüfung |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Geschäftspartner ansehen `partner.read` | ● | ● | ● | ● | ● | ● | ● | ● |
| Geschäftspartner bearbeiten `partner.write` | ● | ● |  |  | ● | ● | ● |  |
| Laufkundschaft bei der Geräteannahme anlegen `partner.walkin` | ● | ● | ● | ● |  |  |  |  |
| Interne Notizen, Steuernummern und Zahlungsbedingungen sehen `partner.internal` | ● | ● |  | ● | ● | ● | ● | ● |
| Firmendaten ansehen `tenant.read` | ● | ● | ● | ● | ● | ● | ● | ● |
| Firmendaten und Service-Einstellungen ändern `tenant.write` | ● |  |  |  |  |  |  |  |
| Zugänge einladen, ändern und sperren `user.manage` | ● |  |  |  |  |  |  |  |
| Änderungs- und Sicherheitsprotokoll ansehen `audit.read` | ● |  |  |  |  |  |  | ● |
| Anmelderegeln, Rollen, Sitzungen und Funktionen verwalten `security.manage` | ● |  |  |  |  |  |  |  |

### Service

| Recht | Inhaber | Service Desk | Technik | Disposition | Vertrieb | Einkauf | Buchhaltung | Prüfung |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Tickets ansehen `ticket.read` | ● | ● | ● | ● | ● | ● | ● | ● |
| Tickets melden und beantworten `ticket.create` | ● | ● | ● | ● | ● |  |  |  |
| Tickets bearbeiten und zuweisen `ticket.write` | ● | ● | ● | ● |  |  |  |  |
| Service Requests genehmigen `ticket.approve` | ● |  |  |  |  |  |  |  |
| Fristen, Zuständigkeit und interne Notizen sehen `ticket.internal` | ● | ● | ● | ● | ● | ● | ● | ● |
| Geräte und Systeme ansehen `ci.read` | ● | ● | ● | ● | ● | ● | ● | ● |
| Geräte und Systeme bearbeiten `ci.write` | ● | ● | ● | ● |  |  |  |  |
| Interne Notizen und Tresor-Verweise sehen `ci.internal` | ● | ● | ● | ● | ● | ● | ● | ● |
| Artikel lesen `knowledge.read` | ● | ● | ● | ● | ● | ● | ● | ● |
| Artikel schreiben `knowledge.write` | ● | ● | ● | ● |  |  |  |  |
| Artikel freigeben und archivieren `knowledge.publish` | ● | ● |  |  |  |  |  |  |
| Leistungen ansehen `catalog.read` | ● | ● | ● | ● | ● | ● | ● | ● |
| Leistungen bestellen `catalog.order` | ● | ● | ● | ● | ● |  |  |  |
| Leistungen und Formulare pflegen `catalog.manage` | ● | ● |  |  |  |  |  |  |
| Problems ansehen `problem.read` | ● | ● | ● | ● |  |  |  | ● |
| Problems bearbeiten `problem.write` | ● | ● | ● |  |  |  |  |  |
| Changes ansehen `change.read` | ● | ● | ● | ● |  |  |  | ● |
| Changes bearbeiten `change.write` | ● | ● | ● | ● |  |  |  |  |
| Changes genehmigen `change.approve` | ● |  |  |  |  |  |  |  |

### Einsatz, Projekte und Werkstatt

| Recht | Inhaber | Service Desk | Technik | Disposition | Vertrieb | Einkauf | Buchhaltung | Prüfung |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Aufträge und eigene Termine ansehen `order.read` | ● | ● | ● | ● | ● | ● | ● | ● |
| Aufträge bearbeiten, Leistungsnachweise erstellen `order.write` | ● | ● | ● | ● |  |  |  |  |
| Checklisten, Kosten und Zuständigkeit sehen `order.internal` | ● | ● | ● | ● | ● | ● | ● | ● |
| Als Kunde Termine und Nachweise bestätigen `order.confirm` | ● |  |  |  |  |  |  |  |
| Termine, Arbeitszeiten und Abwesenheiten planen `schedule.write` | ● | ● |  | ● |  |  |  |  |
| Eigene Zeiten erfassen `time.track` | ● | ● | ● | ● |  |  |  |  |
| Zeiten aller Personen sehen `time.read` | ● |  |  | ● |  |  | ● | ● |
| Zeiten freigeben `time.approve` | ● |  |  | ● |  |  |  |  |
| Eigene Arbeitszeit stempeln, nachtragen und bestätigen `worktime.own` | ● | ● | ● | ● | ● | ● | ● |  |
| Arbeitszeit aller Personen sehen, korrigieren und Monate abschließen `worktime.manage` | ● |  |  |  |  |  |  |  |
| Reparaturen ansehen `repair.read` | ● | ● | ● | ● | ● | ● | ● | ● |
| Reparaturen annehmen und bearbeiten, Teile buchen `repair.write` | ● | ● | ● | ● |  |  |  |  |
| Endprüfung freigeben `repair.release` | ● | ● | ● | ● |  |  |  |  |
| Als Kunde über Voranschlag und Datenlöschung entscheiden `repair.accept` | ● |  |  |  |  |  |  |  |
| Projekte ansehen `project.read` | ● | ● | ● | ● | ● | ● | ● | ● |
| Projekte planen, steuern und Raten abrechnen `project.write` | ● |  |  | ● | ● |  |  |  |
| Budget, Kosten und Erlöse von Projekten sehen `project.internal` | ● |  |  |  | ● |  | ● | ● |
| Als Kunde Meilensteine und Projekte abnehmen `project.accept` | ● |  |  |  |  |  |  |  |

### Vertrieb, Verträge, Einkauf und Lager

| Recht | Inhaber | Service Desk | Technik | Disposition | Vertrieb | Einkauf | Buchhaltung | Prüfung |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Artikel und Verkaufspreise ansehen `product.read` | ● | ● | ● | ● | ● | ● | ● | ● |
| Artikel bearbeiten `product.write` | ● |  |  |  | ● | ● |  |  |
| Angebote und Kundenaufträge ansehen `sales.read` | ● | ● |  | ● | ● | ● | ● | ● |
| Kosten, Margen und Verkaufschancen sehen `sales.internal` | ● |  |  |  | ● |  | ● | ● |
| Angebote und Kundenaufträge bearbeiten `sales.write` | ● |  |  |  | ● |  |  |  |
| Als Kunde Angebote annehmen `sales.accept` | ● |  |  |  |  |  |  |  |
| Bestellungen und Eingangsrechnungen ansehen `purchase.read` | ● |  |  |  |  | ● | ● | ● |
| Bestellungen bearbeiten, beim Lieferanten reklamieren `purchase.write` | ● |  |  |  |  | ● | ● |  |
| Bestellungen und Eingangsrechnungen freigeben `purchase.approve` | ● |  |  |  |  |  | ● |  |
| Bestand ansehen `stock.read` | ● | ● | ● | ● | ● | ● | ● | ● |
| Bestand bewegen, Reklamationen von Kunden bearbeiten `stock.write` | ● | ● | ● | ● |  | ● |  |  |
| Verträge und Kontingente ansehen `contract.read` | ● | ● | ● | ● | ● | ● | ● | ● |
| Kosten und Margen von Verträgen sehen `contract.internal` | ● |  |  |  | ● |  | ● | ● |
| Verträge bearbeiten `contract.write` | ● |  |  |  | ● |  |  |  |
| Abrechnungsläufe starten und freigeben `billing.run` | ● |  |  |  |  |  | ● |  |

### Finanzen und Steuerung

| Recht | Inhaber | Service Desk | Technik | Disposition | Vertrieb | Einkauf | Buchhaltung | Prüfung |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Rechnungen ansehen `invoice.read` | ● |  |  |  | ● |  | ● | ● |
| Entwürfe und Fakturavorrat sehen `invoice.internal` | ● |  |  |  | ● |  | ● | ● |
| Rechnungsentwürfe bearbeiten `invoice.write` | ● |  |  |  |  |  | ● |  |
| Rechnungen festschreiben und stornieren `invoice.issue` | ● |  |  |  |  |  | ● |  |
| Offene Posten, Zahlungen und Auswertungen sehen `finance.read` | ● |  |  |  |  |  | ● | ● |
| Zahlungen, Mahnungen und Buchungen bearbeiten `finance.write` | ● |  |  |  |  |  | ● |  |
| An der Kasse verkaufen, stornieren und abschließen `cash.sell` | ● | ● |  |  | ● |  | ● |  |
| Kassen und TSE einrichten, Prüfdaten ausgeben `cash.manage` | ● |  |  |  |  |  | ● |  |
| Belege einreichen und die eigenen sehen `receipt.submit` | ● | ● | ● | ● | ● | ● | ● |  |
| Kennzahlen, Ergebnisrechnung, Kostenstellen, Umlagen, Prognose, Cashflow-Vorschau und Berichte sehen `controlling.read` | ● |  |  |  |  |  | ● | ● |
| Planwerte, Kostenstellen, Umlagen, Annahmen und wiederkehrende Kosten pflegen `controlling.write` | ● |  |  |  |  |  | ● |  |
| Interne Kostensätze, Stundensatz-Kalkulation und einzeln bewertete Zeiten sehen `controlling.rates` | ● |  |  |  |  |  | ● |  |
| Auswertungen je Person sehen (Mitbestimmung und Datenschutz vorher klären) `controlling.people` | ● |  |  |  |  |  |  |  |

### Dokumente, Datenschutz, Abläufe

| Recht | Inhaber | Service Desk | Technik | Disposition | Vertrieb | Einkauf | Buchhaltung | Prüfung |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Abläufe, Ausführungen und Protokolle sehen `workflow.read` | ● | ● |  |  |  |  |  | ● |
| Abläufe und Genehmigungsketten pflegen und veröffentlichen `workflow.write` | ● |  |  |  |  |  |  |  |
| KI-Hilfe am Ticket verwenden, sofern eingeschaltet `ai.use` | ● | ● | ● | ● |  |  |  |  |
| Dokumente sehen `document.read` | ● | ● | ● | ● | ● | ● | ● | ● |
| Dokumente ablegen und verknüpfen `document.write` | ● | ● | ● | ● | ● | ● | ● |  |
| Aufbewahrung, Sperren und Löschläufe verwalten `document.admin` | ● |  |  |  |  |  | ● |  |
| Prüfläufe, Prüfexporte und Verfahrensdokumentation `document.audit` | ● |  |  |  |  |  | ● | ● |
| Datenschutzzentrale führen `privacy.manage` | ● |  |  |  |  |  |  |  |
| Systemzustand sehen, Störungen melden lassen `system.read` | ● |  |  |  |  |  |  |  |

## Kundenrollen

| Recht | Kunden-Admin | Ansprechpartner | Besteller | Freigeber | Rechnungsleser |
|---|:-:|:-:|:-:|:-:|:-:|
| Geschäftspartner ansehen `partner.read` | ● | ● | ● | ● | ● |
| Tickets ansehen `ticket.read` | ● | ● | ● | ● |  |
| Tickets melden und beantworten `ticket.create` | ● | ● | ● | ● |  |
| Service Requests genehmigen `ticket.approve` | ● |  |  | ● |  |
| Geräte und Systeme ansehen `ci.read` | ● | ● | ● | ● |  |
| Artikel lesen `knowledge.read` | ● | ● | ● | ● | ● |
| Leistungen ansehen `catalog.read` | ● | ● | ● | ● |  |
| Leistungen bestellen `catalog.order` | ● | ● | ● | ● |  |
| Aufträge und eigene Termine ansehen `order.read` | ● | ● | ● | ● |  |
| Als Kunde Termine und Nachweise bestätigen `order.confirm` | ● |  |  | ● |  |
| Angebote und Kundenaufträge ansehen `sales.read` | ● |  |  | ● | ● |
| Als Kunde Angebote annehmen `sales.accept` | ● |  |  | ● |  |
| Verträge und Kontingente ansehen `contract.read` | ● |  |  | ● | ● |
| Rechnungen ansehen `invoice.read` | ● |  |  |  | ● |
| Reparaturen ansehen `repair.read` | ● | ● | ● | ● |  |
| Als Kunde über Voranschlag und Datenlöschung entscheiden `repair.accept` | ● |  |  | ● |  |
| Dokumente sehen `document.read` | ● |  |  |  | ● |
| Projekte ansehen `project.read` | ● | ● |  | ● |  |
| Als Kunde Meilensteine und Projekte abnehmen `project.accept` | ● |  |  | ● |  |

## Regeln

- Kundenrollen gelten nur für Zugänge, die an einen Kunden gebunden sind, und umgekehrt (Datenbank-Trigger).
- Kunden sehen ausschließlich ihren eigenen Geschäftspartner; das setzt die Datenbank durch. Artikel und Leistungen sehen sie nur, wenn sie für sie freigegeben sind.
- Niemand vergibt oder verwaltet Rechte, die er selbst nicht besitzt.
- Interne Felder verhalten sich ohne Recht wie unbekannte Felder, auch in Filter und Sortierung.
- Techniker sehen fremde Zeiten nicht, nur die Summe je Auftrag oder Ticket.
- Kommen, Gehen und Pausen anderer Personen sieht nur, wer `worktime.manage` hat; `time.read` genügt nicht.
- Auswertungen je Person (`controlling.people`) können der Mitbestimmung unterliegen, siehe [Controlling](module/controlling.md).
