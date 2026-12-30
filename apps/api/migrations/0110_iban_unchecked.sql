-- Entscheidung des Betreibers vom 30.12.2026: Bankverbindungen werden nicht mehr auf Aufbau oder Prüfziffer der IBAN geprüft.
-- Pflicht bleibt nur, dass etwas eingetragen ist; ob das Konto stimmt, meldet die Bank.
ALTER TABLE bank_account DROP CONSTRAINT bank_account_iban_check, ADD CONSTRAINT bank_account_iban_check CHECK (iban <> '');
ALTER TABLE partner_bank_account DROP CONSTRAINT partner_bank_account_iban_check, ADD CONSTRAINT partner_bank_account_iban_check CHECK (iban <> '');
ALTER TABLE sepa_mandate DROP CONSTRAINT sepa_mandate_iban_check, ADD CONSTRAINT sepa_mandate_iban_check CHECK (iban <> '');
ALTER TABLE booking_rule DROP CONSTRAINT booking_rule_iban_check;
