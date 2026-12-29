-- Eine Erinnerung ist keine Änderung an der Wiedervorlage. Bisher zählte sie die Version hoch: Wer den Eintrag
-- gerade offen hatte und erledigte, bekam „von jemand anderem geändert“ gemeldet.

DROP TRIGGER crm_activity_touch ON crm_activity;
CREATE TRIGGER crm_activity_touch BEFORE UPDATE ON crm_activity FOR EACH ROW
  WHEN (to_jsonb(NEW) - 'reminded_at' IS DISTINCT FROM to_jsonb(OLD) - 'reminded_at') EXECUTE FUNCTION touch_row();
