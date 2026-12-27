-- Nachvollziehbarkeit: Vorgangskennung an Hintergrundaufgaben und Kennzahlen der Warteschlange.

-- Die Anwendung setzt app.trace je Transaktion. Als Vorgabewert erreicht sie auch Aufgaben, die Trigger und Funktionen anlegen.
ALTER TABLE job ADD COLUMN trace text DEFAULT nullif(current_setting('app.trace', true), '')
  CHECK (trace ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$');

CREATE INDEX job_open_idx ON job (kind) WHERE status IN ('queued', 'running', 'failed');

-- Nur Summen über alle Mandanten, nur ohne Mandantenkontext: für den Abruf der Kennzahlen
CREATE FUNCTION job_metrics() RETURNS TABLE (kind text, waiting integer, running integer, retrying integer, failed integer, oldest_due timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT j.kind, (count(*) FILTER (WHERE j.status = 'queued'))::int, (count(*) FILTER (WHERE j.status = 'running'))::int,
         (count(*) FILTER (WHERE j.status = 'queued' AND j.last_error <> ''))::int, (count(*) FILTER (WHERE j.status = 'failed'))::int,
         min(j.run_at) FILTER (WHERE j.status = 'queued' AND j.run_at <= now())
    FROM job j WHERE current_tenant() IS NULL AND j.status IN ('queued', 'running', 'failed') GROUP BY j.kind
$$;
REVOKE EXECUTE ON FUNCTION job_metrics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION job_metrics() TO nexora_app;

-- Dispositionstafel: "Aufträge ohne Termin" las sonst je offenem Auftrag die ganze Termintabelle (Lasttest: 48 ms statt 0,2 ms bei 5 000 Terminen)
CREATE INDEX appointment_by_order_idx ON appointment (tenant_id, order_id);

-- Ablage: Der Planer durchlief alle Dateien sonst einmal je Dokumentklasse (Lasttest: 4,2 s statt 0,5 s bei 20 000 Dateien). LIMIT hält die Reihenfolge fest: erst Datei, dann ihre Klasse.
CREATE OR REPLACE VIEW doc_file_list WITH (security_invoker = true) AS
  SELECT f.*, k.id AS class_id, k.name AS class_name, k.years, k.basis, k.period_start,
    CASE WHEN k.years IS NULL OR (k.period_start = 'event' AND f.retention_from IS NULL) THEN NULL
      ELSE doc_period_end(greatest(f.retention_from, f.document_date), k.years) END AS retention_end,
    doc_on_hold(f.tenant_id, k.id, f.partner_id, CASE WHEN f.source = 'document' THEN f.id END) AS on_hold,
    f.source NOT IN ('document', 'attachment') AS protected
  FROM doc_file f CROSS JOIN LATERAL (SELECT * FROM doc_class_rule r WHERE r.tenant_id = f.tenant_id AND r.key = f.class_key LIMIT 1) k;
