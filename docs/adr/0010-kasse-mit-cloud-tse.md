# ADR 0010: Registrierkasse mit Cloud-TSE und eigener Oberfläche

Status: angenommen, 2026-12-29 · ergänzt [ADR 0008](0008-carbon-im-kundenportal.md) und [ADR 0009](0009-kundenportal-als-eigener-dienst.md)

**Entscheidung.** Nexora One bekommt eine Kasse. Sie signiert über fiskaly SIGN DE (Cloud-TSE), nutzt Preise, Lager, Steuer und Rechnung der Anwendung und hat eine eigene Oberfläche `apps/pos` in React und IBM Carbon. Auf Wunsch (`POS_URL`) läuft sie als eigener Container.

**Gründe.** Auftrag des Betreibers. Ohne TSE wäre eine Barkasse unzulässig (§ 146a AO). Eine Cloud-TSE braucht keine Hardware am Server und passt zu Browser und iPad. Bausteine und Schutz des Kundenportals lassen sich übernehmen.

**Umsetzung.**
- Jeder Verkauf erzeugt Auftrag, Lagerabgang, Rechnung, Zahlung und Bon in einer Transaktion. Es gibt keine zweite Preis- oder Steuerlogik.
- Eine neue Kasse beginnt im Übungsbetrieb: gekennzeichneter Bon, keine Buchung. Der Echtbetrieb verlangt eine TSE der Echtumgebung und ist nicht umkehrbar. Eine eingetragene Freigabe der Steuerberatung war bis zum 30.12.2026 ebenfalls Bedingung.
- Fällt die TSE aus, läuft der Verkauf weiter; der Bon weist den Ausfall aus.
- Eigener Dienst wie beim Kundenportal: Freigabeliste `apps/api/src/pos/routes.ts`, eigene Instanz auf Port 3003, eigenes Cookie, nur Zugänge des Teams, kein Zugriff auf Datenbank und Schlüssel.

**Verworfen.** Kasse ohne TSE oder nur mit Karte: für Bargeld unzulässig. TSE als USB-Stick: bräuchte Hardware am Server. Kasse im Kundenportal: Kunden und Team bekämen dieselbe Adresse und Sitzung.

**Folgen.** Der Betrieb braucht einen Vertrag mit fiskaly und meldet Kasse und TSE selbst ans Finanzamt. Ein neuer Aufruf der Kasse braucht einen Eintrag in der Freigabeliste.
