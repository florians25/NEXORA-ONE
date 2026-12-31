-- Liegt ein Kostenvoranschlag im Betrag, den der Kunde bei der Annahme freigegeben hat, gilt er ohne Rückfrage als angenommen
ALTER TABLE repair_estimate_decision DROP CONSTRAINT repair_estimate_decision_channel_check, ADD CONSTRAINT repair_estimate_decision_channel_check CHECK (channel IN ('portal', 'onsite', 'phone', 'written', 'link', 'limit'));
