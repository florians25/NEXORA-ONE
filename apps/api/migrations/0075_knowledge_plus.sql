-- Bilder und Dateien in der Wissensdatenbank, Ausfallzeit der Wartung, Hinweise zu Freigaben, Wiedervorlagen und Abläufen.

-- ── Dateien am Artikel ──
CREATE TABLE kb_file (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  article_id uuid NOT NULL,
  -- im Text wird die Datei über ihren Namen eingefügt, deshalb je Artikel nur einmal
  file_name text NOT NULL CHECK (length(trim(file_name)) BETWEEN 1 AND 200),
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL,
  storage text NOT NULL,
  storage_key text NOT NULL,
  scan_status text NOT NULL CHECK (scan_status IN ('unscanned', 'pending', 'clean', 'infected')),
  scan_detail text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  -- aus der Arbeitsfassung entfernt; die Datei bleibt, solange die veröffentlichte Fassung sie braucht
  removed_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (storage_key),
  FOREIGN KEY (tenant_id, article_id) REFERENCES kb_article (tenant_id, id)
);
CREATE UNIQUE INDEX kb_file_name ON kb_file (tenant_id, article_id, lower(file_name)) WHERE removed_at IS NULL;
ALTER TABLE kb_publication ADD COLUMN file_ids uuid[] NOT NULL DEFAULT '{}';
CREATE TRIGGER kb_file_author BEFORE INSERT ON kb_file FOR EACH ROW EXECUTE FUNCTION stamp_creator();

-- ── Je Anlass, Datum und Stufe genau eine Erinnerung ──
CREATE TABLE due_reminder (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  article_id uuid,
  ci_id uuid,
  license_id uuid,
  due_on date NOT NULL,
  -- Tage vorher; 0 am Tag selbst
  step integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, article_id, ci_id, license_id, due_on, step),
  CHECK (num_nonnulls(article_id, ci_id, license_id) = 1),
  FOREIGN KEY (tenant_id, article_id) REFERENCES kb_article (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, ci_id) REFERENCES configuration_item (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, license_id) REFERENCES license (tenant_id, id) ON DELETE CASCADE
);

-- ── Ausfallzeit der Wartung ──
ALTER TABLE maintenance_plan ADD COLUMN downtime_minutes integer CHECK (downtime_minutes BETWEEN 0 AND 100000);
ALTER TABLE maintenance_protocol ADD COLUMN downtime_minutes integer CHECK (downtime_minutes BETWEEN 0 AND 100000);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['kb_file','due_reminder'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
CREATE TRIGGER kb_file_audit AFTER INSERT OR UPDATE OR DELETE ON kb_file FOR EACH ROW EXECUTE FUNCTION audit_row('storage_key');
CREATE TRIGGER due_reminder_audit AFTER INSERT OR UPDATE OR DELETE ON due_reminder FOR EACH ROW EXECUTE FUNCTION audit_row();
-- Kunden erreichen nur Dateien der veröffentlichten und für sie sichtbaren Fassung
CREATE POLICY external_read ON kb_file FOR SELECT USING (tenant_id = current_tenant() AND current_partner() IS NOT NULL
  AND EXISTS (SELECT 1 FROM kb_publication p WHERE p.id = kb_file.article_id AND kb_file.id = ANY (p.file_ids)));
GRANT SELECT, INSERT ON kb_file, due_reminder TO nexora_app;
GRANT UPDATE (scan_status, scan_detail, removed_at) ON kb_file TO nexora_app;

-- einmal je Kalendertag ab 6 Uhr Ortszeit
CREATE FUNCTION schedule_knowledge_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT n.id, 'knowledge.due', 'knowledge.due:' || (now() AT TIME ZONE n.time_zone)::date, 5 FROM tenant n
    WHERE extract(hour FROM now() AT TIME ZONE n.time_zone) >= 6
      AND EXISTS (SELECT 1 FROM kb_article a WHERE a.tenant_id = n.id AND a.status <> 'archived' AND a.review_due <= (now() AT TIME ZONE n.time_zone)::date)
  ON CONFLICT (tenant_id, key) DO NOTHING;
END $$;
REVOKE EXECUTE ON FUNCTION schedule_knowledge_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_knowledge_jobs() TO nexora_app;
