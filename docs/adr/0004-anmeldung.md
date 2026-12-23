# ADR 0004: Serverseitige Sitzungen, OIDC folgt für Mobile und Entra ID

Status: angenommen, 2026-12-23

**Entscheidung.** Die Weboberfläche nutzt ein opakes Sitzungs-Cookie (HttpOnly, SameSite=Strict, `__Host-`), nur gehasht gespeichert. Passwörter mit scrypt (N=2^17), TOTP mit Wiederherstellungscodes, CSRF-Token nach dem UI5-Protokoll plus Herkunftsprüfung. Sitzungen enden nach 8 Stunden Untätigkeit oder 7 Tagen.

**Gründe.** Tokens im Browser wären per XSS auslesbar. Opake Sitzungen lassen sich sofort widerrufen, Rechteänderungen wirken beim nächsten Aufruf.

**Offen und geplant.** Passkeys (WebAuthn) und Microsoft Entra ID als externer OIDC-Anbieter in Phase 2; Authorization Code mit PKCE für die iOS-App in Phase 3. Diese Teile des Auftrags sind noch nicht umgesetzt.
