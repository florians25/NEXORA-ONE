-- Texterkennung für gescannte PDF und Fotos in der Dokumentenablage. Läuft auf dem eigenen Server.
-- none: nicht nötig oder nicht vorgesehen · open: steht an · done: versucht; der Text kann Lesefehler enthalten
ALTER TABLE doc_index ADD COLUMN recognition text NOT NULL DEFAULT 'none' CHECK (recognition IN ('none', 'open', 'done'));
CREATE INDEX doc_index_recognition_idx ON doc_index (tenant_id) WHERE recognition = 'open';
UPDATE doc_index i SET recognition = 'open' FROM doc_file f WHERE f.tenant_id = i.tenant_id AND f.source = i.source AND f.file_id = i.source_id
  AND ((i.state = 'empty' AND f.mime_type = 'application/pdf') OR (i.state = 'unsupported' AND i.source = 'document' AND f.mime_type IN ('image/jpeg', 'image/png', 'image/webp')));

CREATE OR REPLACE FUNCTION schedule_document_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- stündlich siegeln; der erste Lauf merkt vor, der nächste siegelt
  INSERT INTO job (tenant_id, kind, key, max_attempts) SELECT s.tenant_id, 'doc.seal', 'doc.seal', 3 FROM doc_chain_state s
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0 WHERE job.status IN ('done', 'failed', 'discarded') AND job.finished_at < now() - interval '1 hour';
  -- Text neuer Dateien lesen
  INSERT INTO job (tenant_id, kind, key, max_attempts) SELECT s.tenant_id, 'doc.index', 'doc.index', 3 FROM doc_chain_state s
    WHERE EXISTS (SELECT 1 FROM doc_file f WHERE f.tenant_id = s.tenant_id AND f.scan_status IN ('clean', 'unscanned') AND NOT EXISTS (SELECT 1 FROM doc_index i WHERE i.tenant_id = f.tenant_id AND i.source = f.source AND i.source_id = f.file_id))
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0 WHERE job.status = 'done' OR (job.status IN ('failed', 'discarded') AND job.finished_at < now() - interval '1 hour');
  -- Schrift in Scans und Fotos erkennen
  INSERT INTO job (tenant_id, kind, key, max_attempts) SELECT DISTINCT i.tenant_id, 'doc.recognize', 'doc.recognize', 3 FROM doc_index i WHERE i.recognition = 'open'
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0 WHERE job.status = 'done' OR (job.status IN ('failed', 'discarded') AND job.finished_at < now() - interval '1 hour');
  -- Fristen je Stunde, wenn etwas offen ist
  INSERT INTO job (tenant_id, kind, key, max_attempts) SELECT s.tenant_id, 'doc.due', 'doc.due', 3 FROM doc_chain_state s
    WHERE EXISTS (SELECT 1 FROM doc_request r WHERE r.tenant_id = s.tenant_id AND r.status = 'open') OR EXISTS (SELECT 1 FROM doc_incident i WHERE i.tenant_id = s.tenant_id AND i.status = 'open')
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0 WHERE job.status IN ('done', 'failed', 'discarded') AND job.finished_at < now() - interval '1 hour';
  -- abgelaufene Exporte entfernen
  INSERT INTO job (tenant_id, kind, key, max_attempts) SELECT DISTINCT e.tenant_id, 'doc.expire', 'doc.expire', 3 FROM doc_export e WHERE e.status = 'ready' AND e.expires_at < now()
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0 WHERE job.status = 'done' OR (job.status IN ('failed', 'discarded') AND job.finished_at < now() - interval '1 hour');
  -- wöchentlicher Prüflauf
  INSERT INTO job (tenant_id, kind, key, max_attempts) SELECT s.tenant_id, 'doc.verify', 'doc.verify:' || to_char(now() AT TIME ZONE 'Europe/Berlin', 'IYYY-IW'), 3 FROM doc_chain_state s ON CONFLICT (tenant_id, key) DO NOTHING;
END $$;
