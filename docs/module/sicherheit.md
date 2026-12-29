# Modul Sicherheit und Anmeldung

Zweiter Faktor, Passkeys, Firmenanmeldung, eigene Rollen, Sitzungen, Protokoll, Funktionsschalter und die Anmeldung der späteren App. Code: `apps/api/src/modules/auth.ts`, `apps/api/src/modules/security/`, gemeinsame Oberfläche in `packages/ui`, Migration `0016_security.sql`.

## Umfang

| Bereich | Was es tut |
| --- | --- |
| Pflicht zum zweiten Faktor | Aus (Vorgabe), für bestimmte Rollen, alle internen oder alle Zugänge. Übergangsfrist 0 bis 90 Tage; danach führt die Anmeldung zuerst zur Einrichtung. |
| Zweiter Faktor | Authenticator-App (TOTP) oder Passkey. Zehn Wiederherstellungscodes, gehasht, einmalig. |
| Passwort vergessen | Einmal-Link an die eigene Adresse, 60 Minuten gültig, höchstens einer in 5 Minuten. Der zweite Faktor bleibt Pflicht. Braucht den eingerichteten E-Mail-Versand; ohne ihn und bei Zugängen zu mehreren Mandanten hilft die Verwaltung. |
| Passkeys | Anmeldung ohne Passwort oder als zweiter Faktor, mehrere je Person, mit Name und letzter Nutzung. |
| Firmenanmeldung | OpenID Connect je Mandant: Microsoft Entra ID oder ein anderer Anbieter. |
| Rollen | Berechtigungsmatrix, Kopie, Vergleich, Vorschau „wer gewinnt, wer verliert". |
| Sitzungen | Eigene im Profil, alle in der Verwaltung; Hinweis bei Anmeldung auf einem neuen Gerät. |
| Protokoll | Sicherheitsereignisse mit Filter nach Person, Bereich und Zeitraum. |
| Funktionsschalter | `customer_portal`, `mobile_app`, `bulk_export`, `passkey_login`. |
| App-Anmeldung | OAuth 2, Authorization Code mit PKCE, für `nexora-ios`. |

## Datenmodell

Je Mandant: `security_policy` · `mfa_role` · `tenant_feature` · `sso_provider` · `sso_domain` · `user_identity` · neue Spalten an `role`. Alle mit Row Level Security, zusammengesetzten Fremdschlüsseln und Audit.

Je Person oder kurzlebig, ohne `tenant_id` und nur im Anmeldekontext erreichbar: `passkey` · `auth_challenge` · `known_device` · `sso_flow` · `app_grant` · `app_refresh` · `oauth_request` · neue Spalten an `app_session`.

## Rechte

| Aktion | Recht |
| --- | --- |
| Regeln, Rollen, fremde Sitzungen, Funktionsschalter | `security.manage` (ab Werk nur Inhaber) |
| Firmenanmeldung einrichten | `security.manage` und Rolle Inhaber |
| Sicherheitsprotokoll | `audit.read` |
| Zweiten Faktor anderer zurücksetzen | `user.manage`, nie für sich selbst |
| Eigene Anmeldemittel, Sitzungen, Apps | jeder für sich |

## Aktionen mit erneuter Bestätigung

Die Anmeldung oder Bestätigung darf höchstens 15 Minuten alt sein. Die Liste steht fest in `security/step-up.ts`; ein Test prüft, dass jeder Eintrag eine vorhandene Route trifft.

| Anlass | Aktionen |
| --- | --- |
| Rechnungen | Rechnungsversand freigeben und Freigabe zurücknehmen |
| Kasse | TSE anbinden, Echtbetrieb aufnehmen |
| Bank | Eigene Bankkonten und Bankverbindungen von Partnern anlegen und ändern, Zahlungsdatei erzeugen und abrufen |
| Zugänge | Geschäftspartner zusammenführen; Zugang anlegen, ändern, einladen; zweiten Faktor zurücksetzen; Rollen; Anmelderegeln; Funktionsschalter; Firmenanmeldung samt neuer Domäne; Webhook-Ziele und Einrichtung der KI-Hilfe; Postfach verbinden: Anwendung ändern und Anmeldung beim Anbieter beginnen |
| Export | Kunden, Geräte, Artikel, DATEV, Kassendaten (DSFinV-K und TSE), Controlling-Berichte, Prüfungsexport, Prüfexport der Dokumente, Datenauskunft |
| Löschen | Löschlauf freigeben, Personendaten löschen, Personenlöschung nach einem Restore wiederholen, Löschfristen setzen |
| Eigenes Konto | Passkey hinzufügen und entfernen, zweiten Faktor abschalten, neue Wiederherstellungscodes, Firmenkonto verknüpfen, App verbinden |

Die Zugangsverwaltung im Kundenportal steht bewusst nicht auf der Liste: Sie reicht nur bis zum eigenen Unternehmen.

## Entscheidungen

- **Kein Aussperren:** Wer nach der Frist keinen zweiten Faktor hat, kann ihn immer noch einrichten. Eine Einstellung „nur Firmenanmeldung" gibt es deshalb nicht. Letzter Ausweg ist `reset-access` auf der Betreiber-Konsole.
- **Ein Passkey zählt als zwei Faktoren** (Besitz und Entsperren des Geräts). Die Benutzerprüfung ist Pflicht. Ein rückläufiger Zähler lehnt die Anmeldung ab und benachrichtigt die Person.
- **Firmenkonten werden nie still verknüpft.** Möglich ist es nur über die Einladung mit gleicher E-Mail-Adresse, im Profil nach Bestätigung oder über eine im DNS bestätigte Domäne für noch nie benutzte Einladungen. Neue Zugänge entstehen dabei nicht.
- **Sitzungen aus der Firmenanmeldung** gelten nur im Mandanten des Anbieters. Dem zweiten Faktor des Anbieters vertraut Nexora One nur, wenn der Inhaber das einschaltet.
- **Aussteller und Verzeichnis** eines Anbieters sind fest. Ein Wechsel würde bestehende Verknüpfungen einem anderen Anbieter anvertrauen.
- **Rollen:** Niemand vergibt oder ändert Rechte, die er selbst nicht hat. Standardrollen sperrt auch die Datenbank. Rollen für Kunden erhalten nur Rechte, die Kunden haben dürfen. Neue Rechte späterer Module kommen nicht von selbst in eigene Rollen.
- **App:** Zugriffstoken gelten 15 Minuten, Erneuerungstoken 30 Tage und höchstens 180 Tage je Gerät. Wird ein verbrauchtes Token erneut vorgelegt, meldet der Server das Gerät ab. Die App hat dieselben Rechte wie die Person, kann aber keine Aktion mit erneuter Bestätigung ausführen.
- **Bekanntes Gerät** heißt: gleiches Gerätecookie oder gleicher Browser im gleichen Netz. Gespeichert wird nur eine Prüfsumme des Netzes, keine IP-Adresse. Die erste Anmeldung löst keinen Hinweis aus.
- **Bibliotheken:** `openid-client` und `@simplewebauthn/server`, beide MIT. Eigene Kryptografie gibt es nicht.

## Einrichtung

`PUBLIC_URL` muss die Adresse sein, die Benutzer im Browser sehen: Passkeys hängen am Hostnamen und verlangen HTTPS (Ausnahme `localhost`). Ein späterer Wechsel des Hostnamens macht alle Passkeys unbrauchbar.

Firmenanmeldung: Seite „Sicherheit", Reiter „Firmenanmeldung". Umleitungsadresse beim Anbieter eintragen, Anbieter anlegen, prüfen, einschalten. Anbieter in privaten Netzen verlangen `SSO_PRIVATE_HOSTS=true`; das nur setzen, wenn alle Mandanten vertrauenswürdig sind.

## Bedrohungsmodell

| Bedrohung | Schutz | Rest |
| --- | --- | --- |
| Erratene oder gestohlene Passwörter | scrypt, Begrenzung der Versuche, zweiter Faktor, Hinweis bei neuem Gerät | Die Pflicht ist ab Werk aus |
| Phishing | Passkeys sind an die Adresse gebunden | TOTP und Passwort bleiben abfangbar |
| Übernommene Sitzung | Gehashte Token, `HttpOnly`-Cookie, CSRF-Token, erneute Bestätigung, Beenden aus der Ferne | Innerhalb von 15 Minuten nach einer Bestätigung keine weitere Hürde |
| Übernahme über die Firmenanmeldung | PKCE, `state`, `nonce`, Bindung an den Browser, Prüfung von Aussteller, Empfänger, Signatur und Verzeichnis | Wer den Anbieter beherrscht, beherrscht die verknüpften Zugänge |
| Zugriffe auf interne Dienste über Anbieteradressen (SSRF) | Nur HTTPS, private Adressen beim Verbindungsaufbau gesperrt, keine Weiterleitungen | Entfällt mit `SSO_PRIVATE_HOSTS=true` |
| Gestohlenes App-Token | Kurze Laufzeit, Wechsel bei jeder Erneuerung, Erkennung der Wiederverwendung | Bis zu 15 Minuten nutzbar |
| Rechteausweitung durch Verwalter | Vergabe nur im Rahmen eigener Rechte, Protokoll, Vorschau | Inhaber dürfen alles im eigenen Mandanten |
| Fremde Kennungen in Adressen (IDOR) | Row Level Security in der Datenbank, Rechteprüfung je Route | siehe Prüfungen |
| Geheimnisse im Protokoll | Felder ausgenommen, Token nur gehasht, Geheimnis des Anbieters verschlüsselt | Betreiber mit Datenbank und Schlüssel sieht alles |
| Aussperren durch Regeln | Einrichtung immer möglich, letzter Inhaber geschützt | Verlust aller Faktoren: Verwaltung oder Konsole |

## Durchgeführte Prüfungen

- `apps/api/test/security.test.ts`: Pflicht und Frist, Zurücksetzen, Passkeys mit Software-Authenticator, Zähler, Herkunft, erneute Bestätigung, Rollen, Sitzungen, Schalter, Protokoll ohne Geheimnisse, App-Anmeldung.
- `apps/api/test/sso.test.ts`: eigener OpenID-Connect-Server im Test, darunter gefälschte Signatur, falscher Aussteller und Empfänger, falsches Verzeichnis, wiederholter `state`, gesperrte interne Adressen.
- `apps/api/test/idor.test.ts`: ruft jede Route der Schnittstellenbeschreibung mit Kennungen eines anderen Mandanten und eines anderen Kunden auf. Im normalen Lauf mit passenden und wechselnden Kennungen je Route, mit `IDOR_FULL=1` jede Route mit jeder Tabelle (etwa fünf Minuten).
- `tests/e2e/security.spec.ts`: Passkeys mit dem virtuellen Authenticator von Chromium, Rollen, Bestätigung, Barrierefreiheit hell, dunkel und bei 390 Pixeln.

## Was fehlt

- **Kein echter Entra-Mandant geprüft.** Entra ID ist nach Dokumentation umgesetzt und nur gegen den Testserver erprobt. Vor dem Einsatz mit einem echten Verzeichnis testen.
- Der Umweg über den Anbieter ist nur auf Ebene der Schnittstelle getestet, nicht als Klickweg im Browser.
- Passkeys auf echten Geräten (Windows Hello, Touch ID, Android, Sicherheitsschlüssel) sind nicht geprüft.
- Die App gibt es noch nicht; ihre Anmeldung ist nur über Tests erprobt.
- Keine automatische Anlage oder Sperrung von Zugängen durch den Anbieter (SCIM, Back-Channel Logout). Wer beim Anbieter gesperrt wird, behält eine laufende Sitzung bis zu deren Ende.
- Keine externe Sicherheitsprüfung (Penetrationstest).
