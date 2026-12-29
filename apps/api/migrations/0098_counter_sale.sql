-- Ladenverkauf: Kartenzahlung über ein eigenständiges Gerät als Vermerk auf der Rechnung und ein Sammelkunde für Verkäufe ohne Namen.
-- Barzahlung gibt es hier bewusst nicht: Ihre Erfassung wäre eine Kassenfunktion nach § 146a AO und verlangt eine TSE.
ALTER TABLE invoice DROP CONSTRAINT invoice_payment_method_check,
  ADD CONSTRAINT invoice_payment_method_check CHECK (payment_method IN ('transfer', 'direct_debit', 'card'));

-- Höchstens ein Sammelkunde je Mandant; Rechte, Mandantentrennung und Audit gelten wie für jeden Geschäftspartner
ALTER TABLE business_partner ADD COLUMN counter_customer boolean NOT NULL DEFAULT false CHECK (NOT counter_customer OR is_customer);
CREATE UNIQUE INDEX business_partner_counter_idx ON business_partner (tenant_id) WHERE counter_customer AND status <> 'archived';
