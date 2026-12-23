# ADR 0001: Modularer Monolith mit Fastify statt NestJS

Status: angenommen, 2026-12-23

**Entscheidung.** Ein Node.js-Prozess mit Fastify 5 und klaren Modulen. TypeScript läuft ohne Build-Schritt per Type Stripping. Laufzeit in Containern ist Node 24 LTS (Support bis April 2028).

**Gründe.** Der Auftrag nennt NestJS als Beispiel. Fachlogik und Rechte liegen hier in einem deklarativen Entitätsmodell; dafür bringt ein Dekorator- und DI-Framework wenig, kostet aber Abhängigkeiten und einen Build. Fastify liefert Schema-Validierung, OpenAPI und schnelle Tests ohne Netzwerk.

**Folgen.** Modulgrenzen sind Konvention, nicht Framework-Zwang. Ein Wechsel zu NestJS bliebe möglich, weil es Fastify als Unterbau unterstützt. TypeScript bleibt auf 6.0, bis `typescript-eslint` Version 7 unterstützt (Peer-Bereich derzeit `<6.1`).
