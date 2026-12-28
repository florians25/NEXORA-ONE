-- E-Rechnungen aus dem Postfach und häufige Fragen.

-- Ausdrücklich einschalten: Bis dahin landen Rechnungen wie bisher in der Prüfablage
ALTER TABLE mail_settings ADD COLUMN auto_einvoice boolean NOT NULL DEFAULT false;
CREATE INDEX einvoice_inbound_mail_idx ON einvoice_inbound (tenant_id, mail_id) WHERE mail_id IS NOT NULL;

-- Wie Kategorie und Sichtbarkeit eine Eigenschaft des Artikels, nicht seiner Version
ALTER TABLE kb_article ADD COLUMN faq boolean NOT NULL DEFAULT false;
ALTER TABLE kb_publication ADD COLUMN faq boolean NOT NULL DEFAULT false;
CREATE INDEX kb_publication_faq_idx ON kb_publication (tenant_id) WHERE faq;
