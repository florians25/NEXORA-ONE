-- Rechtsstand 2027: Basiszinssatz, Vorjahresumsatz mit Jahr für die E-Rechnungspflicht (§ 27 Abs. 38 UStG) und § 19 UStG.

-- Eigene Einträge des Mandanten für denselben Tag bleiben unverändert.
INSERT INTO base_rate (tenant_id, valid_from, rate, source)
  SELECT t.id, '2027-01-01', 2.02, 'Deutsche Bundesbank, Bekanntgabe zum 1. Januar 2027' FROM tenant t
  WHERE NOT EXISTS (SELECT 1 FROM base_rate b WHERE b.tenant_id = t.id AND b.valid_from = '2027-01-01');

-- Ein Umsatz ohne Jahr darf im Folgejahr nicht weitergelten. Bisherige Werte bleiben ohne Jahr stehen und werden neu abgefragt.
ALTER TABLE finance_settings ADD COLUMN prior_turnover_year integer CHECK (prior_turnover_year BETWEEN 2020 AND 2100);

ALTER FUNCTION provision_finance(uuid) RENAME TO provision_finance_2026;
CREATE FUNCTION provision_finance(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  SELECT provision_finance_2026(p_tenant);
  INSERT INTO base_rate (tenant_id, valid_from, rate, source) VALUES (p_tenant, '2027-01-01', 2.02, 'Deutsche Bundesbank, Bekanntgabe zum 1. Januar 2027');
$$;
REVOKE EXECUTE ON FUNCTION provision_finance(uuid) FROM PUBLIC;

-- Mobilgeräte, Tablets und Spielekonsolen: ab 5.000 € schuldet der Unternehmer die Steuer (§ 13b Abs. 2 Nr. 10 UStG)
ALTER TABLE product ADD COLUMN reverse_charge_goods boolean NOT NULL DEFAULT false, ADD CONSTRAINT product_reverse_charge_goods CHECK (NOT reverse_charge_goods OR kind = 'goods');

-- Verarbeitungsverzeichnis: Entwürfe für Controlling und KI-Hilfe, gültig erst nach Prüfung durch den Betrieb
CREATE FUNCTION provision_processing_2027(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO doc_processing (tenant_id, name, role, purpose, legal_basis, data_subjects, data_categories, recipients, retention, measures) VALUES
    (p_tenant, 'Controlling und Auslastung', 'controller', 'Kalkulation, Deckungsbeiträge und Auslastung; keine Leistungsbewertung einzelner Beschäftigter', 'Art. 6 Abs. 1 Buchst. b und f DSGVO; Zulässigkeit je Person vorab prüfen, gegebenenfalls Mitbestimmung nach § 87 Abs. 1 Nr. 6 BetrVG', 'Beschäftigte', 'Arbeitszeiten, abrechenbare Zeiten, interne Kostensätze', '', 'Vom Betrieb festzulegen', 'Auslastung je Person nur mit eigenem Recht; Gruppenwerte erst ab einer Mindestgröße'),
    (p_tenant, 'KI-Hilfe', 'controller', 'Vorschläge für Texte und Zuordnungen; Entscheidungen trifft immer ein Mensch', 'Art. 6 Abs. 1 Buchst. f DSGVO; vor dem Einschalten prüfen', 'Beschäftigte, Ansprechpartner bei Kunden', 'Inhalte der ausgewählten Vorgänge', 'Eingetragener KI-Anbieter; Vertrag zur Auftragsverarbeitung und Drittlandtransfer prüfen', 'Vom Betrieb festzulegen', 'Nur nach ausdrücklichem Einschalten; Beschäftigte unterweisen (Art. 4 KI-Verordnung)');
$$;
REVOKE EXECUTE ON FUNCTION provision_processing_2027(uuid) FROM PUBLIC;
SELECT provision_processing_2027(id) FROM tenant;
