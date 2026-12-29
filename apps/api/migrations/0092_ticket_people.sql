-- Personen am Ticket neben dem Ansprechpartner: wen das Anliegen betrifft und wer die Nachrichten in Kopie erhält.
CREATE TABLE task_contact (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  -- true: erhält dieselben E-Mails wie der Ansprechpartner; false: nur betroffen
  in_copy boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, task_id, contact_id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id) ON DELETE CASCADE
);
CREATE INDEX task_contact_task_idx ON task_contact (tenant_id, partner_id, task_id);
CREATE INDEX task_contact_contact_idx ON task_contact (tenant_id, partner_id, contact_id);
CREATE TRIGGER task_contact_audit AFTER INSERT OR UPDATE OR DELETE ON task_contact FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE task_contact ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON task_contact USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE, DELETE ON task_contact TO nexora_app;
