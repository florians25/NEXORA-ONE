# Modul: Installation und Updates

## Umfang
`./nexora` (Verwaltung), `infra/compose.yaml` (gehärtet), Schema-Sperre, Versionsanzeige, Release-Workflow,
Prüfskript `infra/test/e2e-install.sh`. Anleitung: [../installation.md](../installation.md).

## Datenmodell und Rechte
Keine neuen Tabellen oder Migrationen. `GET /api/v1/version` nur angemeldet (alle Rollen, auch extern).

## Entscheidungen
- Standardweg baut lokal aus dem Git-Stand; fertige Abbilder erst nach dem ersten Versions-Tag.
- Version nicht in `/healthz`: eine öffentliche Versionsangabe hilft Angreifern.
- API startet nur, wenn Schema und Migrationen genau passen; die Migration lehnt neuere Datenbanken ab.
- Rückkehr: bisheriges Abbild als `:rollback`, letztes erfolgreiches als `:installiert`. Rückspielen über eine
  Zwischendatenbank; der vorherige Stand bleibt als `nexora_vorher`.
- Der mitgelieferte Proxy wird über `PROXY_REPLICAS=0` abgeschaltet, nicht über ein Profil, damit bestehende
  Aufrufe von `docker compose up` ihn weiterhin starten.
- Anhänge: Volume `files` unter `/data/files` (in der Anwendung `ATTACHMENT_DIR`), Teil der Sicherung.

## Was fehlt
- Kein veröffentlichtes Abbild; Release-Workflow ist nicht ausgeführt. arm64 nicht gebaut.
- Öffentliches Zertifikat (Let's Encrypt) und echter Server nicht geprüft.
- Keine automatische Auslagerung der Sicherungen, keine Alarmierung bei ausgefallener Sicherung (nur Healthcheck).
- Alte Abbilder werden nicht automatisch aufgeräumt.
