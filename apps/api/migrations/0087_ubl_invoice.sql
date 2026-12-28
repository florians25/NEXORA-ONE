-- XRechnung in der Syntax UBL 2.1 als weiteres Rechnungsformat. Festgeschriebene Belege behalten Format und Datei.
ALTER TABLE finance_settings DROP CONSTRAINT finance_settings_default_format_check,
  ADD CONSTRAINT finance_settings_default_format_check CHECK (default_format IN ('pdf', 'zugferd', 'xrechnung', 'xrechnung_ubl'));
ALTER TABLE partner_finance DROP CONSTRAINT partner_finance_invoice_format_check,
  ADD CONSTRAINT partner_finance_invoice_format_check CHECK (invoice_format IN ('pdf', 'zugferd', 'xrechnung', 'xrechnung_ubl'));
ALTER TABLE invoice DROP CONSTRAINT invoice_format_check,
  ADD CONSTRAINT invoice_format_check CHECK (format IN ('pdf', 'zugferd', 'xrechnung', 'xrechnung_ubl'));
