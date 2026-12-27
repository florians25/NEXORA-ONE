-- Meldungen gängiger Überwachungssysteme im eigenen Format, Messwerte an Geräten und Wartung nach Grenzwert.

-- Die Art legt Aufbau und Nachweis fest: nur das eigene Format ist signiert, die übrigen weisen sich allein mit dem Schlüssel aus.
-- Sie ist nach dem Anlegen fest, damit eine signierte Quelle nicht unbemerkt schwächer wird.
ALTER TABLE event_source ADD COLUMN format text NOT NULL DEFAULT 'nexora' CHECK (format IN ('nexora', 'alertmanager', 'grafana', 'uptime_kuma'));
-- Bei Quellen ohne Signatur steht in signature der Prüfwert der Entwarnung (Alarm und Beginn), damit eine späte Wiederholung nichts neu öffnet
ALTER TABLE event_delivery DROP CONSTRAINT event_delivery_result_check,
  ADD CONSTRAINT event_delivery_result_check CHECK (result IN ('created', 'bundled', 'repeated', 'resolved', 'ignored', 'unassigned', 'rejected', 'reading'));

-- Zähler laufen nur vorwärts, Messwerte (Akkuzustand, Füllstand) steigen und fallen
ALTER TABLE asset_meter_reading ADD COLUMN gauge boolean NOT NULL DEFAULT false;
CREATE OR REPLACE FUNCTION check_meter_reading() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM configuration_item WHERE tenant_id = NEW.tenant_id AND id = NEW.ci_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM asset_meter_reading WHERE tenant_id = NEW.tenant_id AND ci_id = NEW.ci_id AND unit = NEW.unit AND read_at > NEW.read_at)
    OR (NOT NEW.gauge AND NOT NEW.reset AND NEW.value < (SELECT value FROM asset_meter_reading WHERE tenant_id = NEW.tenant_id AND ci_id = NEW.ci_id AND unit = NEW.unit AND NOT gauge ORDER BY read_at DESC LIMIT 1))
  THEN RAISE EXCEPTION 'meter runs backwards' USING ERRCODE = 'NX174'; END IF;
  RETURN NEW;
END $$;

ALTER TABLE maintenance_plan
  ADD COLUMN limit_value numeric(14,3) CHECK (limit_value >= 0),
  -- true: auslösen, wenn der Wert unter die Grenze fällt; false: wenn er darüber steigt
  ADD COLUMN limit_below boolean NOT NULL DEFAULT true,
  DROP CONSTRAINT maintenance_plan_trigger_kind_check, ADD CONSTRAINT maintenance_plan_trigger_kind_check CHECK (trigger_kind IN ('calendar', 'meter', 'limit')),
  DROP CONSTRAINT maintenance_plan_check, ADD CONSTRAINT maintenance_plan_check CHECK (trigger_kind = 'calendar'
    OR (ci_id IS NOT NULL AND length(trim(meter_unit)) > 0 AND CASE trigger_kind WHEN 'meter' THEN meter_interval IS NOT NULL ELSE limit_value IS NOT NULL END));
