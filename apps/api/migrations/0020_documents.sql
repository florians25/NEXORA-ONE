-- Dokumente, Aufbewahrung und Datenschutz: Ablage mit unveränderlichen Fassungen, gemeinsame Sicht auf alle Belegdateien, Volltext,
-- Aufbewahrungsregeln mit Sperren und Löschläufen, verkettete Prüfsummen, Exporte, Datenschutzzentrale.
-- Alle Tabellen sind intern. Kunden erhalten freigegebene Dateien nur über REST mit fester Spaltenliste.
-- Der Schutz vorhandener Belegtabellen bleibt unverändert: Löschläufe können nur eigene Dokumente und Ticketanhänge entfernen.
-- SQLSTATE: NX201 unveränderlich, NX202 Aufbewahrungsfrist läuft oder keine Freigabe, NX203 Löschsperre, NX204 zweite Person nötig, NX205 Verknüpfung ungültig, NX206 abgeschlossen

-- ── Dokumentklassen und Aufbewahrungsregeln ──
CREATE TABLE doc_class (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  description text NOT NULL DEFAULT '',
  -- year_end: Schluss des Kalenderjahres des Dokumentdatums · event: Schluss des Jahres eines Ereignisses, das am Dokument einzutragen ist (z. B. Vertragsende)
  period_start text NOT NULL DEFAULT 'year_end' CHECK (period_start IN ('year_end', 'event')),
  -- von der Anwendung benutzte Klassen lassen sich nicht abschalten
  system boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key)
);
-- Datierte Regeln: es gilt die jüngste, deren Gültigkeit begonnen hat. Alte Regeln bleiben als Nachweis stehen.
CREATE TABLE doc_retention_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  class_id uuid NOT NULL,
  valid_from date NOT NULL,
  -- NULL: keine Frist festgelegt; solche Dokumente schlägt kein Löschlauf von selbst vor
  years smallint CHECK (years BETWEEN 1 AND 100),
  basis text NOT NULL CHECK (length(trim(basis)) > 0),
  source_url text NOT NULL DEFAULT '',
  -- official: am amtlichen Text geprüft · secondary: nur Sekundärquelle · own: eigene Festlegung · unchecked: ungeprüft
  verification text NOT NULL DEFAULT 'unchecked' CHECK (verification IN ('official', 'secondary', 'own', 'unchecked')),
  checked_on date,
  note text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, class_id, valid_from),
  FOREIGN KEY (tenant_id, class_id) REFERENCES doc_class (tenant_id, id)
);
-- Eine kürzere Frist als bisher braucht Fundstelle und Begründung
CREATE FUNCTION guard_retention_rule() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE before smallint := (SELECT years FROM doc_retention_rule WHERE tenant_id = NEW.tenant_id AND class_id = NEW.class_id AND valid_from < NEW.valid_from ORDER BY valid_from DESC LIMIT 1);
BEGIN
  IF before IS NOT NULL AND coalesce(NEW.years, 0) < before AND (NEW.source_url = '' OR length(trim(NEW.note)) < 5) THEN RAISE EXCEPTION 'shorter period needs a source' USING ERRCODE = 'NX202'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER doc_retention_rule_guard BEFORE INSERT ON doc_retention_rule FOR EACH ROW EXECUTE FUNCTION guard_retention_rule();
CREATE FUNCTION doc_period_end(p_from date, p_years integer) RETURNS date LANGUAGE sql IMMUTABLE AS
$$ SELECT make_date(extract(year FROM p_from)::int + p_years, 12, 31) $$;
CREATE VIEW doc_class_rule WITH (security_invoker = true) AS
  SELECT k.*, r.id AS rule_id, r.years, r.basis, r.source_url, r.verification, r.checked_on, r.valid_from, r.note
  FROM doc_class k LEFT JOIN LATERAL (
    SELECT * FROM doc_retention_rule x WHERE x.tenant_id = k.tenant_id AND x.class_id = k.id AND x.valid_from <= (now() AT TIME ZONE 'Europe/Berlin')::date ORDER BY x.valid_from DESC LIMIT 1) r ON true;

-- ── Dokumente ──
CREATE TABLE doc_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  class_id uuid NOT NULL,
  partner_id uuid,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  keywords text[] NOT NULL DEFAULT '{}',
  document_date date NOT NULL,
  -- Ereignis, nach dem die Frist beginnt, z. B. Vertragsende oder letzte Eintragung
  retention_from date,
  visibility text NOT NULL DEFAULT 'internal' CHECK (visibility IN ('internal', 'customer')),
  released_at timestamptz,
  current_version integer NOT NULL DEFAULT 0,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (visibility = 'internal' OR partner_id IS NOT NULL),
  FOREIGN KEY (tenant_id, class_id) REFERENCES doc_class (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX doc_record_partner_idx ON doc_record (tenant_id, partner_id, document_date DESC);
CREATE INDEX doc_record_class_idx ON doc_record (tenant_id, class_id);

CREATE TABLE doc_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  document_id uuid NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  note text NOT NULL DEFAULT '',
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage text NOT NULL CHECK (storage IN ('local', 's3')),
  storage_key text NOT NULL,
  scan_status text NOT NULL DEFAULT 'unscanned' CHECK (scan_status IN ('unscanned', 'pending', 'clean', 'infected')),
  scan_detail text NOT NULL DEFAULT '',
  scanned_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, document_id, version_no),
  FOREIGN KEY (tenant_id, document_id) REFERENCES doc_record (tenant_id, id)
);
-- Frühere Angaben zum Dokument; steht getrennt vom Protokoll, damit Titel und Beschreibung mit dem Dokument gelöscht werden können
CREATE TABLE doc_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  document_id uuid NOT NULL,
  changes jsonb NOT NULL,
  actor_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES doc_record (tenant_id, id)
);
CREATE INDEX doc_history_idx ON doc_history (tenant_id, document_id, created_at DESC);

-- Verknüpfung mit Vorgängen. Den Bezug prüft ein Trigger, weil spätere Module (Projekte) eigene Tabellen mitbringen.
CREATE TABLE doc_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  document_id uuid NOT NULL,
  object_type text NOT NULL CHECK (object_type IN ('asset', 'contract', 'service_order', 'sales_document', 'ticket', 'invoice', 'project')),
  object_id uuid NOT NULL,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, document_id, object_type, object_id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES doc_record (tenant_id, id)
);
CREATE INDEX doc_link_object_idx ON doc_link (tenant_id, object_id);
CREATE FUNCTION doc_object_table(p_type text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_type WHEN 'asset' THEN 'configuration_item' WHEN 'contract' THEN 'contract' WHEN 'service_order' THEN 'service_order' WHEN 'sales_document' THEN 'sales_document'
    WHEN 'ticket' THEN 'task' WHEN 'invoice' THEN 'invoice' WHEN 'project' THEN 'project' END $$;
-- Der Vorgang muss sichtbar sein und zum Kunden des Dokuments gehören; sonst landete ein Dokument in einer fremden Akte.
CREATE FUNCTION check_doc_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t text := doc_object_table(NEW.object_type); target jsonb; owner uuid;
BEGIN
  IF to_regclass('public.' || t) IS NULL THEN RAISE EXCEPTION 'object type not available' USING ERRCODE = 'NX205'; END IF;
  EXECUTE format('SELECT to_jsonb(x) FROM %I x WHERE x.id = $1 AND x.tenant_id = $2', t) INTO target USING NEW.object_id, NEW.tenant_id;
  SELECT partner_id INTO owner FROM doc_record WHERE id = NEW.document_id AND tenant_id = NEW.tenant_id;
  IF target IS NULL OR (target ->> 'partner_id')::uuid IS DISTINCT FROM owner THEN RAISE EXCEPTION 'object does not belong to the partner of the document' USING ERRCODE = 'NX205'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER doc_link_check BEFORE INSERT ON doc_link FOR EACH ROW EXECUTE FUNCTION check_doc_link();

-- Volltext aller Dateien der gemeinsamen Sicht. Beschädigte oder nicht lesbare Dateien erhalten einen Eintrag ohne Text.
CREATE TABLE doc_index (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  source text NOT NULL,
  source_id uuid NOT NULL,
  -- done: Text gelesen · empty: kein Text enthalten, z. B. Scan ohne OCR · unsupported: Dateityp ohne Textauszug · failed: nicht lesbar oder Grenze erreicht
  state text NOT NULL CHECK (state IN ('done', 'empty', 'unsupported', 'failed')),
  truncated boolean NOT NULL DEFAULT false,
  content text NOT NULL DEFAULT '',
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('german'::regconfig, content)) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, source, source_id)
);
CREATE INDEX doc_index_tsv_idx ON doc_index USING gin (tsv);

-- ── Sperren ──
CREATE TABLE doc_hold (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  -- legal_hold: Verfahren, Streit, Prüfung · extension: Ablaufhemmung oder Verlängerung der Frist (§ 147 Abs. 3 AO)
  kind text NOT NULL CHECK (kind IN ('legal_hold', 'extension')),
  scope text NOT NULL CHECK (scope IN ('all', 'class', 'partner', 'document')),
  class_id uuid,
  partner_id uuid,
  document_id uuid,
  reason text NOT NULL CHECK (length(trim(reason)) >= 5),
  -- NULL: bis zur Aufhebung
  until date,
  created_by_name text NOT NULL DEFAULT '',
  released_at timestamptz,
  released_by_name text NOT NULL DEFAULT '',
  release_reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK ((class_id IS NOT NULL) = (scope = 'class') AND (partner_id IS NOT NULL) = (scope = 'partner') AND (document_id IS NOT NULL) = (scope = 'document')),
  CHECK (kind <> 'extension' OR until IS NOT NULL),
  CHECK ((released_at IS NULL) = (release_reason = '')),
  FOREIGN KEY (tenant_id, class_id) REFERENCES doc_class (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
  -- document_id ohne Fremdschlüssel: aufgehobene Sperren überleben die spätere Löschung als Nachweis
);
CREATE INDEX doc_hold_open_idx ON doc_hold (tenant_id) WHERE released_at IS NULL;
CREATE FUNCTION doc_on_hold(p_tenant uuid, p_class uuid, p_partner uuid, p_document uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM doc_hold h WHERE h.tenant_id = p_tenant AND h.released_at IS NULL AND (h.until IS NULL OR h.until >= (now() AT TIME ZONE 'Europe/Berlin')::date)
    AND (h.scope = 'all' OR h.class_id = p_class OR h.partner_id = p_partner OR h.document_id = p_document)) $$;
CREATE FUNCTION guard_doc_hold() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.document_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM doc_record WHERE id = NEW.document_id AND tenant_id = NEW.tenant_id) THEN RAISE EXCEPTION 'document missing' USING ERRCODE = 'foreign_key_violation'; END IF;
    RETURN NEW;
  END IF;
  -- Eine Sperre wird nur aufgehoben, nie umgeschrieben
  IF OLD.released_at IS NOT NULL OR (NEW.kind, NEW.scope, NEW.class_id, NEW.partner_id, NEW.document_id, NEW.reason, NEW.until, NEW.created_by_name)
     IS DISTINCT FROM (OLD.kind, OLD.scope, OLD.class_id, OLD.partner_id, OLD.document_id, OLD.reason, OLD.until, OLD.created_by_name) THEN
    RAISE EXCEPTION 'holds are released, not changed' USING ERRCODE = 'NX201';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER doc_hold_guard BEFORE INSERT OR UPDATE ON doc_hold FOR EACH ROW EXECUTE FUNCTION guard_doc_hold();

-- ── Löschläufe ──
CREATE TABLE doc_deletion_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'done', 'discarded')),
  reason text NOT NULL DEFAULT '',
  created_by uuid,
  created_by_name text NOT NULL DEFAULT '',
  approved_by uuid,
  approved_by_name text NOT NULL DEFAULT '',
  approved_at timestamptz,
  -- nur ausgefüllt, wenn es keine zweite berechtigte Person gibt
  sole_reason text NOT NULL DEFAULT '',
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number)
);
CREATE UNIQUE INDEX doc_deletion_run_open_idx ON doc_deletion_run (tenant_id) WHERE status IN ('proposed', 'approved');
-- Zugleich Löschprotokoll: Nummer, Klasse, Prüfsummen und Frist, aber weder Titel noch Dateiname oder Kunde
CREATE TABLE doc_deletion_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  run_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('document', 'attachment')),
  source_id uuid NOT NULL,
  number text NOT NULL,
  class_key text NOT NULL,
  basis text NOT NULL,
  document_year integer NOT NULL,
  retention_end date,
  sha256 text[] NOT NULL,
  selected boolean NOT NULL DEFAULT true,
  -- open · deleted · kept: abgewählt · blocked: Sperre oder Frist beim Ausführen
  result text NOT NULL DEFAULT 'open' CHECK (result IN ('open', 'deleted', 'kept', 'blocked')),
  detail text NOT NULL DEFAULT '',
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, run_id, source, source_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES doc_deletion_run (tenant_id, id)
);
CREATE INDEX doc_deletion_item_source_idx ON doc_deletion_item (tenant_id, source_id);

CREATE FUNCTION guard_deletion_run() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'proposed' THEN RAISE EXCEPTION 'runs start as proposal' USING ERRCODE = 'NX202'; END IF;
    NEW.created_by := current_actor(); NEW.approved_by := NULL; NEW.approved_at := NULL;
    NEW.created_by_name := coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
    RETURN NEW;
  END IF;
  IF OLD.status IN ('done', 'discarded') OR (NEW.created_by, NEW.number, NEW.created_by_name) IS DISTINCT FROM (OLD.created_by, OLD.number, OLD.created_by_name) THEN RAISE EXCEPTION 'run is closed' USING ERRCODE = 'NX201'; END IF;
  IF OLD.status = 'proposed' AND NEW.status = 'approved' THEN
    IF current_actor() IS NULL THEN RAISE EXCEPTION 'approval needs a person' USING ERRCODE = 'NX204'; END IF;
    NEW.approved_by := current_actor(); NEW.approved_at := now();
    NEW.approved_by_name := (SELECT display_name FROM app_user WHERE id = current_actor());
    IF current_actor() IS NOT DISTINCT FROM OLD.created_by THEN
      IF EXISTS (SELECT 1 FROM membership m JOIN membership_role x ON x.membership_id = m.id JOIN role r ON r.id = x.role_id
                 WHERE m.tenant_id = NEW.tenant_id AND m.active AND m.partner_id IS NULL AND m.user_id <> current_actor() AND 'document.admin' = ANY (r.permissions))
         OR length(trim(NEW.sole_reason)) < 5 THEN
        RAISE EXCEPTION 'a second person must approve' USING ERRCODE = 'NX204';
      END IF;
    ELSE NEW.sole_reason := ''; END IF;
  ELSIF (NEW.approved_by, NEW.approved_at, NEW.approved_by_name, NEW.sole_reason) IS DISTINCT FROM (OLD.approved_by, OLD.approved_at, OLD.approved_by_name, OLD.sole_reason)
     OR (OLD.status = 'proposed' AND NEW.status = 'done') OR (OLD.status = 'approved' AND NEW.status NOT IN ('approved', 'done')) THEN
    RAISE EXCEPTION 'transition not allowed' USING ERRCODE = 'NX201';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER doc_deletion_run_guard BEFORE INSERT OR UPDATE ON doc_deletion_run FOR EACH ROW EXECUTE FUNCTION guard_deletion_run();
CREATE FUNCTION guard_deletion_item() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s text := (SELECT status FROM doc_deletion_run WHERE id = NEW.run_id AND tenant_id = NEW.tenant_id);
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF s IS DISTINCT FROM 'proposed' OR NEW.result <> 'open' THEN RAISE EXCEPTION 'run is fixed' USING ERRCODE = 'NX201'; END IF;
    RETURN NEW;
  END IF;
  -- Nach der Freigabe steht fest, worüber entschieden wurde; es fehlt nur noch das Ergebnis
  IF OLD.result <> 'open' OR (to_jsonb(NEW) - ARRAY['selected', 'result', 'detail', 'finished_at']) <> (to_jsonb(OLD) - ARRAY['selected', 'result', 'detail', 'finished_at'])
     OR (NEW.selected <> OLD.selected AND s <> 'proposed') OR (NEW.result <> 'open' AND s <> 'approved') THEN RAISE EXCEPTION 'log is append-only' USING ERRCODE = 'NX201'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER doc_deletion_item_guard BEFORE INSERT OR UPDATE ON doc_deletion_item FOR EACH ROW EXECUTE FUNCTION guard_deletion_item();

-- Die eigentliche Sperre: ohne freigegebenen Löschlauf, innerhalb der Frist oder unter Sperre verschwindet kein Dokument, gleich über welchen Weg.
CREATE FUNCTION assert_doc_deletable(p_document uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d doc_record; k record;
BEGIN
  SELECT * INTO d FROM doc_record WHERE id = p_document;
  IF NOT FOUND THEN RAISE EXCEPTION 'document missing' USING ERRCODE = 'NX202'; END IF;
  -- Angelegt, aber nie eine Datei hinterlegt: abgebrochener Upload
  IF d.current_version = 0 AND NOT EXISTS (SELECT 1 FROM doc_version WHERE document_id = d.id) THEN RETURN; END IF;
  IF doc_on_hold(d.tenant_id, d.class_id, d.partner_id, d.id) THEN RAISE EXCEPTION 'document is on hold' USING ERRCODE = 'NX203'; END IF;
  SELECT years, period_start INTO k FROM doc_class_rule WHERE id = d.class_id AND tenant_id = d.tenant_id;
  IF k.years IS NOT NULL AND (k.period_start = 'event' AND d.retention_from IS NULL
     OR doc_period_end(coalesce(greatest(d.retention_from, d.document_date), d.document_date), k.years) >= (now() AT TIME ZONE 'Europe/Berlin')::date) THEN
    RAISE EXCEPTION 'retention period is running' USING ERRCODE = 'NX202';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM doc_deletion_item i JOIN doc_deletion_run r ON r.id = i.run_id AND r.tenant_id = i.tenant_id
                 WHERE i.tenant_id = d.tenant_id AND i.source = 'document' AND i.source_id = d.id AND i.selected AND i.result = 'open' AND r.status = 'approved') THEN
    RAISE EXCEPTION 'no approved deletion run' USING ERRCODE = 'NX202';
  END IF;
END $$;
CREATE FUNCTION guard_doc_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN PERFORM assert_doc_deletable(OLD.id); RETURN OLD; END IF;
  IF NEW.number <> OLD.number OR NEW.created_by_name <> OLD.created_by_name THEN RAISE EXCEPTION 'number is fixed' USING ERRCODE = 'NX201'; END IF;
  -- Der Kunde wechselt nur, solange nichts verknüpft und nichts freigegeben ist
  IF NEW.partner_id IS DISTINCT FROM OLD.partner_id AND (OLD.released_at IS NOT NULL OR EXISTS (SELECT 1 FROM doc_link WHERE document_id = OLD.id AND tenant_id = OLD.tenant_id)) THEN RAISE EXCEPTION 'partner is fixed' USING ERRCODE = 'NX205'; END IF;
  IF NEW.visibility = 'customer' AND OLD.visibility = 'internal' THEN NEW.released_at := now(); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER doc_record_guard BEFORE UPDATE OR DELETE ON doc_record FOR EACH ROW EXECUTE FUNCTION guard_doc_record();
-- Frühere Angaben festhalten
CREATE FUNCTION keep_doc_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE diff jsonb;
BEGIN
  SELECT jsonb_object_agg(k, jsonb_build_object('old', to_jsonb(OLD) -> k, 'new', to_jsonb(NEW) -> k)) INTO diff
  FROM unnest(ARRAY['title', 'description', 'keywords', 'class_id', 'partner_id', 'document_date', 'retention_from', 'visibility']) k WHERE to_jsonb(OLD) -> k IS DISTINCT FROM to_jsonb(NEW) -> k;
  IF diff IS NOT NULL THEN INSERT INTO doc_history (tenant_id, document_id, changes) VALUES (NEW.tenant_id, NEW.id, diff); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER doc_record_history AFTER UPDATE ON doc_record FOR EACH ROW EXECUTE FUNCTION keep_doc_history();
CREATE FUNCTION guard_doc_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN PERFORM assert_doc_deletable(OLD.document_id); RETURN OLD; END IF;
  -- Nur das Ergebnis einer ausstehenden Virenprüfung kommt hinzu
  IF OLD.scan_status <> 'pending' OR (to_jsonb(NEW) - ARRAY['scan_status', 'scan_detail', 'scanned_at']) <> (to_jsonb(OLD) - ARRAY['scan_status', 'scan_detail', 'scanned_at']) THEN RAISE EXCEPTION 'versions are immutable' USING ERRCODE = 'NX201'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER doc_version_guard BEFORE UPDATE OR DELETE ON doc_version FOR EACH ROW EXECUTE FUNCTION guard_doc_version();
CREATE FUNCTION guard_doc_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'history is append-only' USING ERRCODE = 'NX201'; END IF;
  PERFORM assert_doc_deletable(OLD.document_id); RETURN OLD;
END $$;
CREATE TRIGGER doc_history_guard BEFORE UPDATE OR DELETE ON doc_history FOR EACH ROW EXECUTE FUNCTION guard_doc_history();
-- Ticketanhänge: vorhandene Löschung bleibt möglich, aber nicht unter einer Sperre
CREATE FUNCTION guard_attachment_hold() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF doc_on_hold(OLD.tenant_id, (SELECT id FROM doc_class WHERE tenant_id = OLD.tenant_id AND key = 'ticket_file'), OLD.partner_id, NULL) THEN RAISE EXCEPTION 'attachment is on hold' USING ERRCODE = 'NX203'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER attachment_hold BEFORE UPDATE OF deleted_at ON attachment FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION guard_attachment_hold();

-- ── Verkettete Prüfsummen ──
-- Je Mandant ein Zeiger. Das Änderungsprotokoll wird in Blöcken gesiegelt, damit nicht jede Änderung auf die Kette wartet.
CREATE TABLE doc_chain_state (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant UNIQUE,
  -- bis hierher gesiegelt
  audit_seq bigint NOT NULL DEFAULT 0,
  -- vorgemerkt: erst siegeln, wenn alle damals offenen Transaktionen beendet sind; sonst fehlten spät geschriebene Ereignisse
  marked_seq bigint,
  marked_xid xid8,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE doc_seal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  -- document: Fassungen und Löschungen · audit: Blöcke des Änderungsprotokolls
  chain text NOT NULL CHECK (chain IN ('document', 'audit')),
  chain_no integer NOT NULL CHECK (chain_no > 0),
  kind text NOT NULL CHECK (kind IN ('version', 'deletion', 'audit')),
  ref_id uuid,
  label text NOT NULL,
  from_seq bigint,
  to_seq bigint,
  entries integer NOT NULL DEFAULT 1,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  sealed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  previous_hash text NOT NULL,
  hash text NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, chain, chain_no)
);
CREATE INDEX doc_seal_ref_idx ON doc_seal (tenant_id, ref_id);
CREATE FUNCTION doc_seal_hash(s doc_seal) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(concat_ws('|', s.chain, s.chain_no, s.kind, coalesce(s.ref_id::text, ''), s.label, coalesce(s.from_seq, 0), coalesce(s.to_seq, 0), s.entries, s.content_sha256,
    to_char(s.sealed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), s.previous_hash), 'UTF8')), 'hex') $$;
CREATE FUNCTION add_doc_seal(p_tenant uuid, p_chain text, p_kind text, p_ref uuid, p_label text, p_from bigint, p_to bigint, p_entries integer, p_sha text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s doc_seal; last doc_seal;
BEGIN
  -- Die Zeilensperre reiht gleichzeitige Siegel; Kette ohne Lücke und ohne Gabelung
  PERFORM 1 FROM doc_chain_state WHERE tenant_id = p_tenant FOR UPDATE;
  SELECT * INTO last FROM doc_seal WHERE tenant_id = p_tenant AND chain = p_chain ORDER BY chain_no DESC LIMIT 1;
  s := ROW(gen_random_uuid(), p_tenant, p_chain, coalesce(last.chain_no, 0) + 1, p_kind, p_ref, p_label, p_from, p_to, p_entries, p_sha, clock_timestamp(), coalesce(last.hash, repeat('0', 64)), '');
  s.hash := doc_seal_hash(s);
  INSERT INTO doc_seal SELECT s.*;
  RETURN s.hash;
END $$;
CREATE FUNCTION seal_doc_version() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN PERFORM add_doc_seal(NEW.tenant_id, 'document', 'version', NEW.id, (SELECT number FROM doc_record WHERE id = NEW.document_id) || '/' || NEW.version_no, NULL, NULL, 1, NEW.sha256);
  ELSE PERFORM add_doc_seal(OLD.tenant_id, 'document', 'deletion', OLD.id, (SELECT number FROM doc_record WHERE id = OLD.document_id) || '/' || OLD.version_no, NULL, NULL, 1, OLD.sha256); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER doc_version_seal AFTER INSERT OR DELETE ON doc_version FOR EACH ROW EXECUTE FUNCTION seal_doc_version();

-- Kennwert eines Protokollabschnitts: je Ereignis ein Kennwert, darüber der Kennwert des Blocks
CREATE FUNCTION doc_audit_digest(p_tenant uuid, p_from bigint, p_to bigint, OUT entries integer, OUT digest text) LANGUAGE sql STABLE AS $$
  SELECT count(*)::int, encode(sha256(coalesce(string_agg(sha256(convert_to(concat_ws('|', e.seq, to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), coalesce(e.actor_id::text, ''), e.actor_name, e.action, e.entity,
    coalesce(e.entity_id::text, ''), coalesce(e.partner_id::text, ''), e.changes::text), 'UTF8')), ''::bytea ORDER BY e.seq), ''::bytea)), 'hex')
  FROM audit_event e WHERE e.tenant_id = p_tenant AND e.seq > p_from AND e.seq <= p_to $$;
-- Siegelt einen Block und liefert, ob sofort ein weiterer ansteht.
CREATE FUNCTION seal_audit(p_tenant uuid, p_block integer DEFAULT 5000) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s doc_chain_state; upto bigint; d record; more boolean := false;
BEGIN
  IF p_tenant IS DISTINCT FROM current_tenant() OR current_partner() IS NOT NULL THEN RAISE EXCEPTION 'foreign tenant' USING ERRCODE = 'insufficient_privilege'; END IF;
  SELECT * INTO s FROM doc_chain_state WHERE tenant_id = p_tenant FOR UPDATE;
  -- Nach dem Einspielen in einen anderen Datenbankserver beginnt die Zählung der Transaktionen neu
  IF s.marked_xid > pg_snapshot_xmax(pg_current_snapshot()) THEN s.marked_xid := NULL; END IF;
  IF s.marked_xid IS NOT NULL AND pg_snapshot_xmin(pg_current_snapshot()) >= s.marked_xid THEN
    IF s.marked_seq > s.audit_seq THEN
      SELECT max(seq) INTO upto FROM (SELECT seq FROM audit_event WHERE tenant_id = p_tenant AND seq > s.audit_seq AND seq <= s.marked_seq ORDER BY seq LIMIT p_block) x;
      IF upto IS NOT NULL THEN
        SELECT * INTO d FROM doc_audit_digest(p_tenant, s.audit_seq, upto);
        PERFORM add_doc_seal(p_tenant, 'audit', 'audit', NULL, s.audit_seq + 1 || '-' || upto, s.audit_seq, upto, d.entries, d.digest);
        UPDATE doc_chain_state SET audit_seq = upto, updated_at = now() WHERE tenant_id = p_tenant;
        more := upto < s.marked_seq;
      END IF;
    END IF;
    IF NOT more THEN s.marked_xid := NULL; END IF;
  END IF;
  IF s.marked_xid IS NULL THEN
    UPDATE doc_chain_state SET marked_seq = (SELECT max(seq) FROM audit_event WHERE tenant_id = p_tenant), marked_xid = pg_snapshot_xmax(pg_current_snapshot()), updated_at = now() WHERE tenant_id = p_tenant;
  END IF;
  RETURN more;
END $$;

CREATE TABLE doc_integrity_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  trigger text NOT NULL CHECK (trigger IN ('schedule', 'manual')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'ok', 'deviation', 'failed')),
  -- geprüfte Anzahl je Bereich
  checked jsonb NOT NULL DEFAULT '{}',
  -- Abweichungen mit Bereich, Bezeichnung und Code; höchstens 200
  findings jsonb NOT NULL DEFAULT '[]',
  finding_count integer NOT NULL DEFAULT 0,
  -- letzter Kennwert beider Ketten: außerhalb des Systems notiert, belegt er auch ein vollständiges Neuschreiben
  heads jsonb NOT NULL DEFAULT '{}',
  created_by_name text NOT NULL DEFAULT '',
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX doc_integrity_run_idx ON doc_integrity_run (tenant_id, created_at DESC);

-- ── Exporte ──
CREATE TABLE doc_export (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('audit', 'person')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'ready', 'failed', 'expired')),
  date_from date,
  date_to date,
  request_id uuid,
  file_name text NOT NULL DEFAULT '',
  size_bytes bigint,
  sha256 text,
  storage text,
  storage_key text,
  detail text NOT NULL DEFAULT '',
  summary jsonb NOT NULL DEFAULT '{}',
  downloads integer NOT NULL DEFAULT 0,
  expires_at timestamptz,
  created_by uuid,
  created_by_name text NOT NULL DEFAULT '',
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (kind <> 'audit' OR (date_from IS NOT NULL AND date_to >= date_from)),
  CHECK ((kind = 'person') = (request_id IS NOT NULL)),
  CHECK (status <> 'ready' OR (storage_key IS NOT NULL AND expires_at IS NOT NULL AND sha256 IS NOT NULL))
);
CREATE INDEX doc_export_list_idx ON doc_export (tenant_id, created_at DESC);

-- ── Datenschutz ──
CREATE TABLE doc_processor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  service text NOT NULL DEFAULT '',
  data_categories text NOT NULL DEFAULT '',
  country char(2) NOT NULL DEFAULT 'DE' CHECK (country ~ '^[A-Z]{2}$'),
  third_country boolean NOT NULL DEFAULT false,
  -- Grundlage nach Art. 45, 46, 47, 49 DSGVO
  transfer_basis text CHECK (transfer_basis IN ('adequacy', 'scc', 'bcr', 'exception')),
  transfer_note text NOT NULL DEFAULT '',
  contract_signed_on date,
  document_id uuid,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'ended')),
  next_review_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  -- Übermittlung in ein Drittland nur mit benannter Grundlage; aktiv nur mit Vertrag
  CHECK (NOT third_country OR transfer_basis IS NOT NULL OR status <> 'active'),
  CHECK (status <> 'active' OR contract_signed_on IS NOT NULL),
  FOREIGN KEY (tenant_id, document_id) REFERENCES doc_record (tenant_id, id)
);
CREATE TABLE doc_processing (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  -- controller: Verantwortlicher (Art. 30 Abs. 1) · processor: Auftragsverarbeiter (Art. 30 Abs. 2)
  role text NOT NULL DEFAULT 'controller' CHECK (role IN ('controller', 'processor')),
  purpose text NOT NULL DEFAULT '',
  legal_basis text NOT NULL DEFAULT '',
  data_subjects text NOT NULL DEFAULT '',
  data_categories text NOT NULL DEFAULT '',
  recipients text NOT NULL DEFAULT '',
  retention text NOT NULL DEFAULT '',
  measures text NOT NULL DEFAULT '',
  contact text NOT NULL DEFAULT '',
  -- draft: mitgelieferter Vorschlag oder unfertig · active: geprüft und gültig · ended
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'ended')),
  reviewed_on date,
  reviewed_by_name text NOT NULL DEFAULT '',
  next_review_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);
CREATE TABLE doc_processing_processor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  processing_id uuid NOT NULL,
  processor_id uuid NOT NULL,
  UNIQUE (tenant_id, processing_id, processor_id),
  FOREIGN KEY (tenant_id, processing_id) REFERENCES doc_processing (tenant_id, id),
  FOREIGN KEY (tenant_id, processor_id) REFERENCES doc_processor (tenant_id, id)
);
CREATE INDEX doc_processing_processor_idx ON doc_processing_processor (tenant_id, processor_id);

-- Bearbeitbare Vorlagen und Abschnitte der Verfahrensdokumentation; abgelegt werden sie als PDF-Fassung im Dokumentenbestand
CREATE TABLE doc_paper (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_.]{1,39}$'),
  kind text NOT NULL CHECK (kind IN ('template', 'procedure')),
  position smallint NOT NULL DEFAULT 0,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  hint text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '' CHECK (length(body) <= 100000),
  -- false: noch Wortlaut der Vorlage
  edited boolean NOT NULL DEFAULT false,
  document_id uuid,
  updated_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key),
  FOREIGN KEY (tenant_id, document_id) REFERENCES doc_record (tenant_id, id)
);

CREATE TABLE doc_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  -- Art. 15, 16, 17, 18, 20, 21 DSGVO
  kind text NOT NULL CHECK (kind IN ('access', 'rectification', 'erasure', 'restriction', 'portability', 'objection')),
  person_name text NOT NULL CHECK (length(trim(person_name)) BETWEEN 1 AND 200),
  email text NOT NULL DEFAULT '',
  -- gefundene Person im Bestand; ohne Zuordnung sind Export und Löschung gesperrt
  contact_id uuid,
  user_id uuid,
  person_partner_id uuid,
  channel text NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'letter', 'phone', 'portal', 'personal')),
  description text NOT NULL DEFAULT '',
  received_on date NOT NULL,
  due_on date NOT NULL,
  -- Verlängerung um höchstens zwei Monate mit Mitteilung (Art. 12 Abs. 3)
  extended_on date,
  extension_reason text NOT NULL DEFAULT '',
  identity_status text NOT NULL DEFAULT 'open' CHECK (identity_status IN ('open', 'verified', 'doubtful')),
  identity_method text NOT NULL DEFAULT '',
  identity_by_name text NOT NULL DEFAULT '',
  identity_at timestamptz,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'rejected', 'withdrawn')),
  assignee_id uuid,
  answer text NOT NULL DEFAULT '',
  closed_at timestamptz,
  closed_by_name text NOT NULL DEFAULT '',
  -- Ergebnis der Löschung: je Bereich Anzahl, Maßnahme und Grund; keine Inhalte
  erasure jsonb,
  erased_at timestamptz,
  erased_by_name text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (identity_status <> 'verified' OR (identity_method <> '' AND identity_at IS NOT NULL)),
  CHECK ((extended_on IS NULL) = (extension_reason = '')),
  CHECK (status = 'open' OR (closed_at IS NOT NULL AND answer <> '')),
  -- Kennungen ohne Fremdschlüssel auf die Person: nach der Löschung bleibt der Nachweis
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX doc_request_due_idx ON doc_request (tenant_id, due_on) WHERE status = 'open';
CREATE INDEX doc_request_assignee_idx ON doc_request (tenant_id, assignee_id);
ALTER TABLE doc_export ADD FOREIGN KEY (tenant_id, request_id) REFERENCES doc_request (tenant_id, id);
CREATE INDEX doc_export_request_idx ON doc_export (tenant_id, request_id);

CREATE TABLE doc_incident (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  -- controller: Meldung an die Aufsicht binnen 72 Stunden (Art. 33 Abs. 1) · processor: unverzüglich an den Verantwortlichen (Art. 33 Abs. 2)
  role text NOT NULL DEFAULT 'controller' CHECK (role IN ('controller', 'processor')),
  occurred_at timestamptz,
  -- Kenntnis: ab hier läuft die Frist
  known_at timestamptz NOT NULL,
  deadline_at timestamptz NOT NULL,
  categories text[] NOT NULL DEFAULT '{}' CHECK (categories <@ ARRAY['confidentiality', 'integrity', 'availability']),
  affected_groups text NOT NULL DEFAULT '',
  affected_count integer CHECK (affected_count >= 0),
  data_categories text NOT NULL DEFAULT '',
  consequences text NOT NULL DEFAULT '',
  measures text NOT NULL DEFAULT '',
  risk text NOT NULL DEFAULT 'unknown' CHECK (risk IN ('unknown', 'none', 'risk', 'high')),
  -- Meldeentscheidung mit Begründung, auch wenn nicht gemeldet wird (Art. 33 Abs. 5)
  decision text NOT NULL DEFAULT 'open' CHECK (decision IN ('open', 'report', 'no_report')),
  decision_reason text NOT NULL DEFAULT '',
  decided_by_name text NOT NULL DEFAULT '',
  decided_at timestamptz,
  reported_at timestamptz,
  report_reference text NOT NULL DEFAULT '',
  late_reason text NOT NULL DEFAULT '',
  notify_subjects text NOT NULL DEFAULT 'open' CHECK (notify_subjects IN ('open', 'yes', 'no')),
  subjects_reason text NOT NULL DEFAULT '',
  subjects_notified_at timestamptz,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  assignee_id uuid,
  closed_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (occurred_at <= known_at),
  CHECK (deadline_at = known_at + interval '72 hours'),
  CHECK (decision = 'open' OR (decision_reason <> '' AND decided_at IS NOT NULL)),
  CHECK (reported_at IS NULL OR decision = 'report'),
  CHECK (reported_at <= deadline_at OR late_reason <> ''),
  CHECK (notify_subjects <> 'no' OR subjects_reason <> ''),
  -- Abschluss erst nach beiden Entscheidungen und erfolgter Meldung
  CHECK (status = 'open' OR (closed_at IS NOT NULL AND decision <> 'open' AND notify_subjects <> 'open' AND risk <> 'unknown' AND (decision = 'no_report' OR reported_at IS NOT NULL) AND (notify_subjects = 'no' OR subjects_notified_at IS NOT NULL))),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX doc_incident_open_idx ON doc_incident (tenant_id, deadline_at) WHERE status = 'open';
CREATE INDEX doc_incident_assignee_idx ON doc_incident (tenant_id, assignee_id);
CREATE FUNCTION guard_doc_case() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' THEN RAISE EXCEPTION 'case is closed' USING ERRCODE = 'NX206'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER doc_request_guard BEFORE UPDATE ON doc_request FOR EACH ROW EXECUTE FUNCTION guard_doc_case();
CREATE TRIGGER doc_incident_guard BEFORE UPDATE ON doc_incident FOR EACH ROW EXECUTE FUNCTION guard_doc_case();

CREATE TABLE doc_case_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  request_id uuid,
  incident_id uuid,
  kind text NOT NULL CHECK (kind IN ('note', 'status', 'identity', 'decision', 'export', 'erasure', 'deadline')),
  body text NOT NULL CHECK (length(trim(body)) > 0),
  actor_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  CHECK (num_nonnulls(request_id, incident_id) = 1),
  FOREIGN KEY (tenant_id, request_id) REFERENCES doc_request (tenant_id, id),
  FOREIGN KEY (tenant_id, incident_id) REFERENCES doc_incident (tenant_id, id)
);
CREATE INDEX doc_case_event_request_idx ON doc_case_event (tenant_id, request_id, created_at);
CREATE INDEX doc_case_event_incident_idx ON doc_case_event (tenant_id, incident_id, created_at);

CREATE TABLE doc_consent (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid,
  contact_id uuid,
  person_name text NOT NULL CHECK (length(trim(person_name)) BETWEEN 1 AND 200),
  email text NOT NULL DEFAULT '',
  purpose text NOT NULL CHECK (length(trim(purpose)) BETWEEN 1 AND 300),
  -- Wortlaut, dem zugestimmt wurde (Art. 7 Abs. 1)
  wording text NOT NULL CHECK (length(trim(wording)) > 0),
  channel text NOT NULL CHECK (channel IN ('email', 'letter', 'phone', 'portal', 'personal', 'web')),
  evidence text NOT NULL DEFAULT '',
  granted_on date NOT NULL,
  withdrawn_on date,
  withdrawn_channel text CHECK (withdrawn_channel IN ('email', 'letter', 'phone', 'portal', 'personal', 'web')),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (withdrawn_on >= granted_on),
  CHECK ((withdrawn_on IS NULL) = (withdrawn_channel IS NULL)),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX doc_consent_partner_idx ON doc_consent (tenant_id, partner_id);
CREATE INDEX doc_consent_email_idx ON doc_consent (tenant_id, lower(email));
CREATE FUNCTION guard_doc_consent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Nur der Widerruf kommt hinzu; eine neue Einwilligung ist ein neuer Eintrag
  IF OLD.withdrawn_on IS NOT NULL OR (to_jsonb(NEW) - ARRAY['withdrawn_on', 'withdrawn_channel', 'updated_at', 'version']) <> (to_jsonb(OLD) - ARRAY['withdrawn_on', 'withdrawn_channel', 'updated_at', 'version']) THEN RAISE EXCEPTION 'consent is evidence' USING ERRCODE = 'NX201'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER doc_consent_guard BEFORE UPDATE ON doc_consent FOR EACH ROW EXECUTE FUNCTION guard_doc_consent();

-- ── Gemeinsame Sicht: vorhandene Belegdateien werden gezeigt, nicht kopiert ──
-- permission: Recht für Mitarbeiter · portal_permission: Recht für Kunden, NULL = nie sichtbar · objects: Vorgänge, in deren Akte die Datei erscheint
CREATE VIEW doc_file WITH (security_invoker = true) AS
  SELECT r.tenant_id, 'document'::text AS source, r.id, v.id AS file_id, r.partner_id, r.number, r.title, k.key AS class_key, r.document_date, r.retention_from, r.visibility = 'customer' AS customer_visible,
    v.file_name, v.mime_type, v.size_bytes, v.sha256, v.scan_status, v.storage, v.storage_key, NULL::text AS blob, 'document'::text AS ref_type, r.id AS ref_id, r.number AS ref_number,
    -- Datenschutzunterlagen sieht nur, wer die Datenschutzzentrale führt
    CASE k.key WHEN 'privacy' THEN 'privacy.manage' ELSE 'document.read' END AS permission, 'document.read'::text AS portal_permission, r.keywords, r.description, v.created_by_name, v.created_at,
    ARRAY(SELECT l.object_id FROM doc_link l WHERE l.tenant_id = r.tenant_id AND l.document_id = r.id) AS objects
  FROM doc_record r JOIN doc_class k ON k.id = r.class_id JOIN doc_version v ON v.tenant_id = r.tenant_id AND v.document_id = r.id AND v.version_no = r.current_version
  UNION ALL
  SELECT a.tenant_id, 'attachment', a.id, a.id, a.partner_id, t.number, a.file_name, 'ticket_file', (a.created_at AT TIME ZONE 'Europe/Berlin')::date, (t.closed_at AT TIME ZONE 'Europe/Berlin')::date, a.visibility = 'public',
    a.file_name, a.mime_type, a.size_bytes, a.sha256, a.scan_status, a.storage, a.storage_key, NULL, 'ticket', t.id, t.number, 'ticket.read', 'ticket.read', '{}'::text[], t.title, a.uploaded_by_name, a.created_at,
    ARRAY[t.id] || ARRAY(SELECT x.ci_id FROM task_ci x WHERE x.tenant_id = a.tenant_id AND x.task_id = t.id) || ARRAY(SELECT o.id FROM service_order o WHERE o.tenant_id = a.tenant_id AND o.task_id = t.id)
  FROM attachment a JOIN task t ON t.id = a.task_id AND t.tenant_id = a.tenant_id WHERE a.deleted_at IS NULL
  UNION ALL
  SELECT s.tenant_id, 'service_report', s.id, s.id, s.partner_id, s.number, o.title, 'service_report', (s.created_at AT TIME ZONE 'Europe/Berlin')::date, NULL, true,
    s.number || '-LN' || s.report_version || '.pdf', 'application/pdf', s.size, s.sha256, 'clean', NULL, NULL, 'service_report', 'service_order', o.id, o.number, 'order.read', 'order.read', '{}', '', s.created_by_name, s.created_at,
    ARRAY[o.id] || ARRAY(SELECT x.ci_id FROM service_order_ci x WHERE x.tenant_id = s.tenant_id AND x.order_id = o.id)
  FROM service_report s JOIN service_order o ON o.id = s.order_id AND o.tenant_id = s.tenant_id
  UNION ALL
  SELECT s.tenant_id, 'sales_file', s.id, s.id, s.partner_id, s.number, d.title, 'business_letter', (s.created_at AT TIME ZONE 'Europe/Berlin')::date, NULL, s.kind = 'quote' AND d.sent_at IS NOT NULL,
    s.number || CASE s.kind WHEN 'quote' THEN '' ELSE '-AB' END || CASE WHEN s.sequence > 1 THEN '-' || s.sequence ELSE '' END || '.pdf', 'application/pdf', s.size, s.sha256, 'clean', NULL, NULL, 'sales_file', CASE d.kind WHEN 'quote' THEN 'quote' ELSE 'order' END, d.id, d.number,
    'sales.read', 'sales.read', '{}', '', s.created_by_name, s.created_at, ARRAY[d.id]
  FROM sales_file s JOIN sales_document d ON d.id = s.document_id AND d.tenant_id = s.tenant_id
  UNION ALL
  SELECT s.tenant_id, 'supply_pdf', s.id, s.id, l.partner_id, s.number, '', 'delivery_note', coalesce(l.delivered_on, (s.created_at AT TIME ZONE 'Europe/Berlin')::date), NULL, l.status = 'posted',
    s.number || '.pdf', 'application/pdf', s.size, s.sha256, 'clean', NULL, NULL, 'supply_pdf', 'delivery', l.id, l.number, 'stock.read', 'order.read', '{}', '', s.created_by_name, s.created_at, ARRAY[l.id, l.sales_document_id]
  FROM supply_pdf s JOIN delivery l ON l.id = s.document_id AND l.tenant_id = s.tenant_id WHERE s.document_type = 'delivery'
  UNION ALL
  SELECT s.tenant_id, 'supply_pdf', s.id, s.id, o.supplier_id, s.number, '', 'business_letter', o.order_date, NULL, false,
    s.number || CASE WHEN s.revision > 1 THEN '-' || s.revision ELSE '' END || '.pdf', 'application/pdf', s.size, s.sha256, 'clean', NULL, NULL, 'supply_pdf', 'purchase_order', o.id, o.number, 'purchase.read', NULL, '{}', '', s.created_by_name, s.created_at, ARRAY[o.id]
  FROM supply_pdf s JOIN purchase_order o ON o.id = s.document_id AND o.tenant_id = s.tenant_id WHERE s.document_type = 'purchase_order'
  UNION ALL
  SELECT i.tenant_id, 'invoice', f.id, f.id, i.partner_id, i.number, i.title, 'invoice_out', i.invoice_date, NULL, true,
    f.name, f.mime, f.size, f.sha256, 'clean', NULL, NULL, 'finance_file', 'invoice', i.id, i.number, 'invoice.internal', 'invoice.read', '{}', '', i.issued_by_name, f.created_at,
    ARRAY[i.id, i.reference_id] || ARRAY(SELECT w.from_id FROM document_flow w WHERE w.tenant_id = i.tenant_id AND w.to_type = 'invoice' AND w.to_id = i.id)
  FROM invoice i JOIN finance_file f ON f.tenant_id = i.tenant_id AND f.id IN (i.pdf_file_id, i.xml_file_id) WHERE i.status = 'issued'
  UNION ALL
  SELECT n.tenant_id, 'dunning', f.id, f.id, n.partner_id, u.number, '', 'business_letter', u.day, NULL, false,
    f.name, f.mime, f.size, f.sha256, 'clean', NULL, NULL, 'finance_file', 'dunning', n.id, u.number, 'finance.read', NULL, '{}', '', u.released_by_name, f.created_at, ARRAY[n.id]
  FROM dunning_notice n JOIN dunning_run u ON u.id = n.run_id AND u.tenant_id = n.tenant_id JOIN finance_file f ON f.id = n.file_id AND f.tenant_id = n.tenant_id
  UNION ALL
  SELECT e.tenant_id, 'einvoice_inbound', f.id, f.id, e.supplier_id, e.number, e.seller_name, 'invoice_in', coalesce(e.invoice_date, (e.received_at AT TIME ZONE 'Europe/Berlin')::date), NULL, false,
    f.name, f.mime, f.size, f.sha256, 'unscanned', NULL, NULL, 'finance_file', 'einvoice_inbound', e.id, e.number, 'purchase.read', NULL, '{}', '', '', f.created_at, ARRAY[e.id, e.supplier_invoice_id]
  FROM einvoice_inbound e JOIN finance_file f ON f.id = e.file_id AND f.tenant_id = e.tenant_id
  UNION ALL
  SELECT s.tenant_id, 'supplier_invoice_file', s.id, s.id, i.supplier_id, i.number, i.supplier_number, 'invoice_in', i.invoice_date, NULL, false,
    s.file_name, s.mime_type, s.size_bytes, s.sha256, s.scan_status, s.storage, s.storage_key, NULL, 'supplier_invoice', i.id, i.number, 'purchase.read', NULL, '{}', '', s.created_by_name, s.created_at, ARRAY[i.id]
  FROM supplier_invoice_file s JOIN supplier_invoice i ON i.id = s.invoice_id AND i.tenant_id = s.tenant_id
  UNION ALL
  SELECT b.tenant_id, 'bank_statement', f.id, f.id, NULL, b.statement_id, '', 'accounting_record', (b.created_at AT TIME ZONE 'Europe/Berlin')::date, NULL, false,
    f.name, f.mime, f.size, f.sha256, 'unscanned', NULL, NULL, 'finance_file', 'bank_statement', b.id, b.statement_id, 'finance.read', NULL, '{}', '', b.imported_by_name, b.created_at, ARRAY[b.id]
  FROM bank_statement b JOIN finance_file f ON f.id = b.file_id AND f.tenant_id = b.tenant_id
  UNION ALL
  SELECT u.tenant_id, 'payment_run', f.id, f.id, NULL, u.number, '', 'accounting_record', u.execution_on, NULL, false,
    f.name, f.mime, f.size, f.sha256, 'clean', NULL, NULL, 'finance_file', 'payment_run', u.id, u.number, 'finance.read', NULL, '{}', '', u.released_by_name, f.created_at, ARRAY[u.id]
  FROM payment_run u JOIN finance_file f ON f.id = u.file_id AND f.tenant_id = u.tenant_id;

-- Mit Frist und Sperre. protected: Belegtabellen, aus denen die Anwendung nie löscht
CREATE VIEW doc_file_list WITH (security_invoker = true) AS
  SELECT f.*, k.id AS class_id, k.name AS class_name, k.years, k.basis, k.period_start,
    CASE WHEN k.years IS NULL OR (k.period_start = 'event' AND f.retention_from IS NULL) THEN NULL
      ELSE doc_period_end(greatest(f.retention_from, f.document_date), k.years) END AS retention_end,
    doc_on_hold(f.tenant_id, k.id, f.partner_id, CASE WHEN f.source = 'document' THEN f.id END) AS on_hold,
    f.source NOT IN ('document', 'attachment') AS protected
  FROM doc_file f JOIN doc_class_rule k ON k.tenant_id = f.tenant_id AND k.key = f.class_key;

-- ── Stempel, Protokoll, Zeilenrechte ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['doc_class','doc_record','doc_hold','doc_deletion_run','doc_export','doc_processor','doc_processing','doc_paper','doc_request','doc_incident','doc_consent'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['doc_retention_rule','doc_record','doc_version','doc_link','doc_hold','doc_integrity_run','doc_export','doc_request','doc_incident','doc_consent'] LOOP
    EXECUTE format('CREATE TRIGGER %I_stamp BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION stamp_itsm(''created_by_name'')', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['doc_history','doc_case_event'] LOOP
    EXECUTE format('CREATE TRIGGER %I_stamp BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION stamp_itsm(''actor_name'')', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['doc_class','doc_retention_rule','doc_record','doc_version','doc_history','doc_link','doc_index','doc_hold','doc_deletion_run','doc_deletion_item','doc_chain_state','doc_seal','doc_integrity_run','doc_export',
    'doc_processor','doc_processing','doc_processing_processor','doc_paper','doc_request','doc_incident','doc_case_event','doc_consent'] LOOP
    -- Titel, Namen und Beschreibungen stehen nicht im unlöschbaren Protokoll
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row(%s)', t, t, CASE t
      WHEN 'doc_record' THEN '''title'',''description'',''keywords''' WHEN 'doc_version' THEN '''file_name'',''note'',''storage_key''' WHEN 'doc_history' THEN '''changes'''
      WHEN 'doc_index' THEN '''content'',''tsv''' WHEN 'doc_paper' THEN '''body''' WHEN 'doc_export' THEN '''storage_key'',''summary'''
      WHEN 'doc_request' THEN '''person_name'',''email'',''description'',''answer''' WHEN 'doc_case_event' THEN '''body''' WHEN 'doc_consent' THEN '''person_name'',''email'',''evidence''' ELSE '' END);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['doc_retention_rule','doc_seal','doc_case_event'] LOOP
    EXECUTE format('CREATE TRIGGER %I_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['doc_retention_rule','doc_seal','doc_case_event','doc_record','doc_version','doc_history','doc_hold','doc_deletion_run','doc_deletion_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['doc_hold','doc_deletion_run','doc_deletion_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I_no_delete BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, t);
  END LOOP;
END $$;
-- Ein Prüfsiegel und der Zeiger ändern sich ständig; das Siegel ist selbst Nachweis
DROP TRIGGER doc_seal_audit ON doc_seal;
DROP TRIGGER doc_chain_state_audit ON doc_chain_state;
CREATE TRIGGER doc_seal_audit AFTER INSERT ON doc_seal FOR EACH ROW WHEN (NEW.kind = 'deletion') EXECUTE FUNCTION audit_row();
CREATE TRIGGER doc_chain_state_audit AFTER DELETE ON doc_chain_state FOR EACH ROW EXECUTE FUNCTION audit_row();
-- Gelesener Text ist abgeleitet; nur sein Entfernen ist von Belang
DROP TRIGGER doc_index_audit ON doc_index;
CREATE TRIGGER doc_index_audit AFTER DELETE ON doc_index FOR EACH ROW EXECUTE FUNCTION audit_row('content', 'tsv');

GRANT SELECT ON doc_class_rule, doc_file, doc_file_list, doc_chain_state, doc_seal TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON doc_class, doc_hold, doc_deletion_run, doc_deletion_item, doc_integrity_run, doc_export, doc_processor, doc_processing, doc_paper, doc_request, doc_incident, doc_consent TO nexora_app;
GRANT SELECT, INSERT ON doc_retention_rule, doc_case_event TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON doc_record, doc_version, doc_index TO nexora_app;
GRANT SELECT, INSERT, DELETE ON doc_history, doc_link, doc_processing_processor TO nexora_app;
REVOKE EXECUTE ON FUNCTION add_doc_seal(uuid, text, text, uuid, text, bigint, bigint, integer, text), seal_audit(uuid, integer), assert_doc_deletable(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION seal_audit(uuid, integer), assert_doc_deletable(uuid) TO nexora_app;

-- ── Daueraufgaben ──
CREATE FUNCTION schedule_document_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- stündlich siegeln; der erste Lauf merkt vor, der nächste siegelt
  INSERT INTO job (tenant_id, kind, key, max_attempts) SELECT s.tenant_id, 'doc.seal', 'doc.seal', 3 FROM doc_chain_state s
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0 WHERE job.status IN ('done', 'failed', 'discarded') AND job.finished_at < now() - interval '1 hour';
  -- Text neuer Dateien lesen
  INSERT INTO job (tenant_id, kind, key, max_attempts) SELECT s.tenant_id, 'doc.index', 'doc.index', 3 FROM doc_chain_state s
    WHERE EXISTS (SELECT 1 FROM doc_file f WHERE f.tenant_id = s.tenant_id AND f.scan_status IN ('clean', 'unscanned') AND NOT EXISTS (SELECT 1 FROM doc_index i WHERE i.tenant_id = f.tenant_id AND i.source = f.source AND i.source_id = f.file_id))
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
REVOKE EXECUTE ON FUNCTION schedule_document_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_document_jobs() TO nexora_app;

-- ── Grundeinstellungen je Mandant ──
CREATE FUNCTION provision_documents(p_tenant uuid) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES
    (p_tenant, 'document', 'DOK-', 100001, 999999), (p_tenant, 'doc_deletion', 'LL-', 100001, 999999), (p_tenant, 'doc_request', 'DSA-', 100001, 999999), (p_tenant, 'doc_incident', 'DSV-', 100001, 999999);
  INSERT INTO doc_chain_state (tenant_id) VALUES (p_tenant);
  INSERT INTO doc_class (tenant_id, key, name, description, period_start, system) VALUES
    (p_tenant, 'invoice_out', 'Ausgangsrechnungen', 'Eigene Rechnungen und Korrekturen als PDF und XML', 'year_end', true),
    (p_tenant, 'invoice_in', 'Eingangsrechnungen', 'Rechnungen von Lieferanten', 'year_end', true),
    (p_tenant, 'accounting_record', 'Buchungsbelege', 'Kontoauszüge, Zahlungsdateien und andere Belege zu Buchungen', 'year_end', true),
    (p_tenant, 'annual_accounts', 'Bücher und Abschlüsse', 'Bücher, Inventare, Jahresabschlüsse, Eröffnungsbilanz', 'year_end', false),
    (p_tenant, 'procedure', 'Verfahrensdokumentation', 'Arbeitsanweisungen und Organisationsunterlagen zum Verständnis der Bücher', 'event', true),
    (p_tenant, 'business_letter', 'Geschäftsbriefe', 'Angebote, Auftragsbestätigungen, Bestellungen, Mahnungen, Schriftwechsel zu Geschäften', 'year_end', true),
    (p_tenant, 'delivery_note', 'Lieferscheine', 'Liefer- und Rücknahmescheine', 'year_end', true),
    (p_tenant, 'service_report', 'Leistungsnachweise', 'Bestätigte Arbeitsnachweise', 'year_end', true),
    (p_tenant, 'contract', 'Verträge', 'Verträge und Nachträge; Frist ab Vertragsende', 'event', false),
    (p_tenant, 'ticket_file', 'Ticketanhänge', 'Dateien aus der Störungsbearbeitung', 'year_end', true),
    (p_tenant, 'technical', 'Technische Unterlagen', 'Netzpläne, Handbücher, Konfigurationen, Fotos', 'year_end', false),
    (p_tenant, 'privacy', 'Datenschutz', 'Verträge zur Auftragsverarbeitung, Nachweise, Antworten an Betroffene; Frist ab Ende', 'event', true),
    (p_tenant, 'general', 'Sonstige Dokumente', '', 'year_end', false);
  -- Der amtliche Text war beim Erstellen nicht erreichbar; deshalb höchstens "secondary". Vor dem ersten Löschlauf prüfen.
  INSERT INTO doc_retention_rule (tenant_id, class_id, valid_from, years, basis, source_url, verification, note)
  SELECT p_tenant, k.id, r.valid_from::date, r.years, r.basis, r.url, r.verification, r.note
  FROM (VALUES
    ('invoice_out', '2025-01-01', 8, '§ 14b Abs. 1 UStG, § 147 Abs. 1 Nr. 4, Abs. 3 AO', 'https://www.gesetze-im-internet.de/ustg_1980/__14b.html', 'secondary', 'Bis 2024 zehn Jahre; verkürzt durch das Vierte Bürokratieentlastungsgesetz.'),
    ('invoice_in', '2025-01-01', 8, '§ 14b Abs. 1 UStG, § 147 Abs. 1 Nr. 4, Abs. 3 AO', 'https://www.gesetze-im-internet.de/ustg_1980/__14b.html', 'secondary', 'Bis 2024 zehn Jahre.'),
    ('accounting_record', '2025-01-01', 8, '§ 147 Abs. 1 Nr. 4, Abs. 3 AO, § 257 Abs. 1 Nr. 4, Abs. 4 HGB', 'https://www.gesetze-im-internet.de/ao_1977/__147.html', 'secondary', 'Bis 2024 zehn Jahre.'),
    ('annual_accounts', '2025-01-01', 10, '§ 147 Abs. 1 Nr. 1, Abs. 3 AO, § 257 Abs. 1 Nr. 1, Abs. 4 HGB', 'https://www.gesetze-im-internet.de/ao_1977/__147.html', 'secondary', ''),
    ('procedure', '2025-01-01', 10, '§ 147 Abs. 1 Nr. 1, Abs. 3 AO', 'https://www.gesetze-im-internet.de/ao_1977/__147.html', 'secondary', 'Frist ab Ablösung der beschriebenen Fassung, daher Ereignis eintragen.'),
    ('business_letter', '2025-01-01', 6, '§ 147 Abs. 1 Nr. 2 und 3, Abs. 3 AO, § 257 Abs. 1 Nr. 2 und 3, Abs. 4 HGB', 'https://www.gesetze-im-internet.de/ao_1977/__147.html', 'secondary', ''),
    ('delivery_note', '2025-01-01', 8, 'Eigene Festlegung wie Buchungsbelege, weil Rechnungen auf Lieferscheine verweisen können', 'https://www.gesetze-im-internet.de/ao_1977/__147.html', 'own', '§ 147 Abs. 3 AO lässt für reine Lieferscheine ein früheres Ende zu; Entscheidung der Steuerberatung.'),
    ('service_report', '2025-01-01', 8, 'Eigene Festlegung wie Buchungsbelege, weil Leistungsnachweise die Abrechnung begründen', 'https://www.gesetze-im-internet.de/ao_1977/__147.html', 'own', ''),
    ('contract', '2025-01-01', 8, 'Eigene Festlegung wie Buchungsbelege, gerechnet ab Vertragsende', 'https://www.gesetze-im-internet.de/ao_1977/__147.html', 'own', 'Reine Geschäftsbriefe: sechs Jahre.'),
    ('ticket_file', '2025-01-01', NULL, 'Keine Frist festgelegt; vom Betrieb zu bestimmen (Art. 5 Abs. 1 Buchst. e DSGVO)', '', 'unchecked', ''),
    ('technical', '2025-01-01', NULL, 'Keine Frist festgelegt; vom Betrieb zu bestimmen', '', 'unchecked', ''),
    ('privacy', '2025-01-01', 3, 'Eigene Festlegung nach der regelmäßigen Verjährung (§ 195 BGB)', 'https://www.gesetze-im-internet.de/bgb/__195.html', 'unchecked', ''),
    ('general', '2025-01-01', NULL, 'Keine Frist festgelegt; vom Betrieb zu bestimmen', '', 'unchecked', '')
  ) r(key, valid_from, years, basis, url, verification, note) JOIN doc_class k ON k.tenant_id = p_tenant AND k.key = r.key;

  -- Vorschläge, alle als Entwurf: erst nach Prüfung durch den Betrieb gültig
  INSERT INTO doc_processing (tenant_id, name, role, purpose, legal_basis, data_subjects, data_categories, recipients, retention, measures) VALUES
    (p_tenant, 'Kundenverwaltung und Vertrieb', 'controller', 'Anbahnung und Durchführung von Verträgen', 'Art. 6 Abs. 1 Buchst. b und f DSGVO', 'Ansprechpartner bei Kunden, Interessenten und Lieferanten', 'Name, dienstliche Kontaktdaten, Schriftwechsel, Angebote', '', 'Geschäftsbriefe sechs Jahre, sonst bis zum Wegfall des Zwecks', 'Siehe technische und organisatorische Maßnahmen'),
    (p_tenant, 'Ticketbearbeitung und Service', 'controller', 'Bearbeitung von Störungen und Aufträgen', 'Art. 6 Abs. 1 Buchst. b DSGVO', 'Ansprechpartner und Benutzer bei Kunden', 'Name, Kontaktdaten, Meldungen, Anhänge, Unterschriften', '', 'Leistungsnachweise wie Buchungsbelege, übrige Inhalte vom Betrieb festzulegen', 'Siehe technische und organisatorische Maßnahmen'),
    (p_tenant, 'Abrechnung und Buchhaltung', 'controller', 'Rechnungen, Zahlungen, steuerliche Pflichten', 'Art. 6 Abs. 1 Buchst. b und c DSGVO', 'Kunden, Lieferanten, Ansprechpartner', 'Rechnungsdaten, Bankverbindungen, Zahlungen', 'Steuerberatung, Finanzverwaltung, Kreditinstitute', 'Buchungsbelege acht Jahre, Bücher zehn Jahre', 'Siehe technische und organisatorische Maßnahmen'),
    (p_tenant, 'Zeiterfassung und Einsatzplanung', 'controller', 'Arbeitszeitnachweis, Planung, Abrechnung', 'Art. 6 Abs. 1 Buchst. b und c DSGVO, § 26 BDSG', 'Beschäftigte', 'Arbeitszeiten, Abwesenheiten, Qualifikationen, Einsätze', '', 'Vom Betrieb festzulegen', 'Siehe technische und organisatorische Maßnahmen'),
    (p_tenant, 'Benutzerkonten und Protokollierung', 'controller', 'Zugriffsschutz, Nachvollziehbarkeit', 'Art. 6 Abs. 1 Buchst. c und f DSGVO, Art. 32 DSGVO', 'Beschäftigte, Portalbenutzer', 'E-Mail-Adresse, Anmeldungen, Änderungen', '', 'Vom Betrieb festzulegen', 'Siehe technische und organisatorische Maßnahmen'),
    (p_tenant, 'Betreuung von Kundensystemen', 'processor', 'Wartung, Fernzugriff und Betrieb im Auftrag des Kunden', 'Art. 28 DSGVO, Vertrag zur Auftragsverarbeitung', 'Beschäftigte und Kunden des Auftraggebers', 'Alle auf den betreuten Systemen gespeicherten Daten', '', 'Nach Weisung des Auftraggebers', 'Siehe technische und organisatorische Maßnahmen');

  INSERT INTO doc_paper (tenant_id, key, kind, position, title, hint, body) VALUES
    (p_tenant, 'tom', 'template', 1, 'Technische und organisatorische Maßnahmen', 'Art. 32 DSGVO', $t$## Vertraulichkeit

- Zutritt zu Geschäftsräumen und Servern: [AUSFÜLLEN: Schließanlage, Besucherregelung]
- Zugang zur Anwendung: persönliche Konten, gehashte Kennwörter, Zwei-Faktor-Anmeldung: [AUSFÜLLEN: für wen verpflichtend]
- Zugriff nach Rollen; Trennung der Mandanten und Kunden in der Datenbank
- Mobile Geräte: [AUSFÜLLEN: Verschlüsselung, Sperre, Verlustmeldung]

## Integrität

- Änderungen an Geschäftsdaten werden protokolliert; das Protokoll ist über verkettete Prüfsummen prüfbar
- Übertragung verschlüsselt: [AUSFÜLLEN: Zertifikate, zuständige Person]
- Hochgeladene Dateien werden auf Schadsoftware geprüft: [AUSFÜLLEN: Virenprüfung eingerichtet ja/nein]

## Verfügbarkeit und Belastbarkeit

- Datensicherung: [AUSFÜLLEN: Zeitplan, Ort, Aufbewahrung, Verschlüsselung]
- Wiederherstellung zuletzt getestet am: [AUSFÜLLEN]

## Überprüfung

- Prüfung dieser Maßnahmen: [AUSFÜLLEN: Turnus, zuständige Person]
- Schulung und Verpflichtung der Beschäftigten: [AUSFÜLLEN]
$t$),
    (p_tenant, 'avv', 'template', 2, 'Vertrag zur Auftragsverarbeitung', 'Art. 28 Abs. 3 DSGVO', $t$## 1. Parteien und Gegenstand

Zwischen [AUSFÜLLEN: Auftraggeber] (Verantwortlicher) und [AUSFÜLLEN: Auftragnehmer] (Auftragsverarbeiter). Gegenstand ist [AUSFÜLLEN: Leistungen], Grundlage ist der Vertrag [AUSFÜLLEN: Nummer und Datum].

## 2. Dauer, Art und Zweck

Dauer: [AUSFÜLLEN]. Art und Zweck: [AUSFÜLLEN]. Kategorien betroffener Personen: [AUSFÜLLEN]. Arten von Daten: [AUSFÜLLEN].

## 3. Weisungen

Der Auftragsverarbeiter verarbeitet Daten nur auf dokumentierte Weisung. Hält er eine Weisung für rechtswidrig, teilt er dies unverzüglich mit. Weisungsberechtigt: [AUSFÜLLEN].

## 4. Vertraulichkeit und Sicherheit

Eingesetzte Personen sind zur Vertraulichkeit verpflichtet. Die technischen und organisatorischen Maßnahmen sind als Anlage 1 beigefügt.

## 5. Weitere Auftragsverarbeiter

Genehmigte Unterauftragsverarbeiter stehen in Anlage 2. Änderungen werden [AUSFÜLLEN: Frist] vorher angekündigt; der Auftraggeber kann widersprechen.

## 6. Unterstützung

Der Auftragsverarbeiter unterstützt bei Anfragen Betroffener, bei Meldungen nach Art. 33 und 34 und bei Folgenabschätzungen. Verletzungen des Schutzes personenbezogener Daten meldet er unverzüglich an [AUSFÜLLEN].

## 7. Ende, Nachweise

Nach Abschluss werden Daten nach Wahl des Auftraggebers gelöscht oder zurückgegeben, soweit keine Aufbewahrungspflicht besteht. Nachweise und Überprüfungen: [AUSFÜLLEN].
$t$),
    (p_tenant, 'erasure_concept', 'template', 3, 'Löschkonzept', 'Art. 5 Abs. 1 Buchst. e, Art. 17 DSGVO', $t$## Grundsätze

Gelöscht wird, wenn der Zweck entfallen ist und keine Aufbewahrungspflicht besteht. Fristen je Dokumentklasse stehen in der Aufbewahrungsmatrix. Sperren wegen Streit oder Prüfung gehen vor.

## Ablauf

- Löschläufe: Vorschlag prüfen, Freigabe durch eine zweite Person, Turnus: [AUSFÜLLEN]
- Betroffenenanfragen: zuständig [AUSFÜLLEN]

## Datensicherungen

Gelöschte Daten verbleiben bis zum Ablauf in den Sicherungen: [AUSFÜLLEN: Tage]. Nach einer Wiederherstellung werden die seitdem abgeschlossenen Löschungen anhand der Löschliste wiederholt. Zuständig: [AUSFÜLLEN].

## Weitere Orte

Postfächer, Fernwartungsprotokolle, Papierakten, mobile Geräte: [AUSFÜLLEN]
$t$),
    (p_tenant, 'incident_plan', 'template', 4, 'Vorgehen bei Datenschutzvorfällen', 'Art. 33 und 34 DSGVO', $t$## Sofort

1. Vorfall in der Datenschutzzentrale anlegen, Zeitpunkt der Kenntnis eintragen
2. Schaden begrenzen, Spuren sichern: [AUSFÜLLEN: Ansprechpartner Technik]
3. Datenschutzverantwortliche Person informieren: [AUSFÜLLEN]

## Innerhalb von 72 Stunden

- Risiko für Betroffene bewerten, Entscheidung mit Begründung festhalten
- Meldung an die zuständige Aufsichtsbehörde: [AUSFÜLLEN: Behörde, Meldeweg]
- Bei Auftragsverarbeitung: unverzüglich den Auftraggeber informieren

## Danach

- Bei hohem Risiko Betroffene benachrichtigen
- Ursache beheben, Maßnahmen dokumentieren, Vorfall abschließen
$t$),
    (p_tenant, 'proc.company', 'procedure', 1, 'Unternehmen und Verantwortliche', 'Wer betreibt das System, wer ist verantwortlich?', '[AUSFÜLLEN: Unternehmen, Rechtsform, Standorte, verantwortliche Personen, Steuerberatung]'),
    (p_tenant, 'proc.input', 'procedure', 2, 'Belegeingang und Erfassung', 'Wie kommen Papier- und elektronische Belege ins System?', '[AUSFÜLLEN: Eingangswege, Zuständigkeit, Zeitnähe der Erfassung, Umgang mit Papierbelegen und Scans]'),
    (p_tenant, 'proc.processing', 'procedure', 3, 'Verarbeitung und Buchung', 'Wer prüft, gibt frei und bucht?', '[AUSFÜLLEN: Arbeitsabläufe, Vier-Augen-Regeln, Übergabe an die Finanzbuchhaltung]'),
    (p_tenant, 'proc.control', 'procedure', 4, 'Internes Kontrollsystem', 'Welche Kontrollen gibt es, wer führt sie durch?', '[AUSFÜLLEN: Abstimmungen, Stichproben, Prüfung der Berechtigungen]'),
    (p_tenant, 'proc.operation', 'procedure', 5, 'Betrieb und Hosting', 'Wo läuft das System, wer hat Zugang zum Server?', '[AUSFÜLLEN: Standort, Betreiber, Administratoren, Aktualisierung der Software]'),
    (p_tenant, 'proc.backup', 'procedure', 6, 'Datensicherung und Wiederherstellung', 'Zeitplan, Aufbewahrung, letzter Test der Wiederherstellung', '[AUSFÜLLEN: Zeitplan, Speicherort, Aufbewahrung, Datum des letzten Wiederherstellungstests]'),
    (p_tenant, 'proc.exit', 'procedure', 7, 'Systemwechsel und Auslagerung', 'Wie bleiben Daten bei einem Wechsel lesbar und auswertbar?', '[AUSFÜLLEN: Vorgehen bei Ablösung, Aufbewahrung der Exporte]');
END $fn$;
REVOKE EXECUTE ON FUNCTION provision_documents(uuid) FROM PUBLIC;
SELECT provision_documents(id) FROM tenant;

-- Neue Rechte, entspricht packages/domain/src/permissions.ts
UPDATE role SET permissions = permissions || CASE key
    WHEN 'owner' THEN '{document.read,document.write,document.admin,document.audit,privacy.manage}'::text[]
    WHEN 'service_desk' THEN '{document.read,document.write}'
    WHEN 'technician' THEN '{document.read,document.write}'
    WHEN 'dispatcher' THEN '{document.read,document.write}'
    WHEN 'sales' THEN '{document.read,document.write}'
    WHEN 'purchasing' THEN '{document.read,document.write}'
    WHEN 'accounting' THEN '{document.read,document.write,document.admin,document.audit}'
    WHEN 'auditor' THEN '{document.read,document.audit}'
    WHEN 'customer_admin' THEN '{document.read}'
    WHEN 'customer_billing' THEN '{document.read}'
    ELSE '{}'::text[] END;
