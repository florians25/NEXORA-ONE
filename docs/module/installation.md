# Modul: Installation und Updates

## Umfang
`./nexora` (Verwaltung), `infra/compose.yaml` (gehärtet), Schema-Sperre, Versionsanzeige, Release-Workflow,
Prüfskripte `infra/test/e2e-install.sh` und `infra/test/offsite.sh`. Anleitung: [../installation.md](../installation.md).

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

- Hinter einem Proxy ist der Normalfall: Der Assistent erkennt einen Proxy Manager in Docker und bindet die Ports an die Docker-Brücke (`172.17.0.1`). Mit echten Containern geprüft: `127.0.0.1` erreicht er nicht.
- Kundenportal als eigener Dienst: `infra/compose.portal.yaml`, eingebunden sobald `PORTAL_URL` gesetzt ist. Er läuft bei einer Wartung weiter und zeigt deren Seite.
- Belegte Ports (`infra/ports.sh`): gelesen aus `/proc/net`, dazu von Docker veröffentlichte. So zählt auch, was nicht auf
  127.0.0.1 lauscht. Mit eigener Domain weicht die Installation nie von selbst aus, weil Let's Encrypt 80 oder 443 braucht.

## Was fehlt
- Kein echter Nginx Proxy Manager geprüft, nur das Erreichen aus einem fremden Docker-Netz.
- Ohne Proxy (eigener TLS-Proxy) gibt es das getrennte Portal noch nicht.
- Geprüft wird nur der Server selbst, nicht Firewall oder Router davor. Angehaltene Programme und Container zählen als frei.
- Kein veröffentlichtes Abbild; Release-Workflow ist nicht ausgeführt. arm64 nicht gebaut.
- Öffentliches Zertifikat (Let's Encrypt) und echter Server nicht geprüft.
- Auslagerung und Alarmierung: siehe [Betrieb](betrieb.md); nur gegen lokale Testserver geprüft.
- Alte Abbilder werden nicht automatisch aufgeräumt.
