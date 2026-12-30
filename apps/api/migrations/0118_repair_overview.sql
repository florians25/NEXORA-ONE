-- Reparaturübersicht: Lagerplatz und Dauer im aktuellen Status
CREATE OR REPLACE VIEW repair_list WITH (security_invoker = true) AS
  SELECT o.id, o.tenant_id, o.number, o.partner_id, b.name AS partner_name, o.ci_id, o.device_name, o.manufacturer, o.model, o.serial_number, o.symptom, o.status, o.outcome, o.billing, o.priority, o.assignee_id,
         u.display_name AS assignee_name, o.fault_code_id, f.code AS fault_code, o.received_at, o.desired_on, o.promised_on, o.finished_at, o.created_at, o.updated_at,
         o.status NOT IN ('ready', 'handed_over', 'closed', 'cancelled') AND coalesce(o.promised_on < (now() AT TIME ZONE 'Europe/Berlin')::date, false) AS overdue,
         o.status NOT IN ('ready', 'handed_over', 'closed', 'cancelled') AND EXISTS (SELECT 1 FROM repair_part_state p WHERE p.order_id = o.id AND p.issued + p.reserved < p.quantity) AS parts_missing,
         o.version, o.storage_place, coalesce((SELECT max(e.created_at) FROM repair_event e WHERE e.tenant_id = o.tenant_id AND e.order_id = o.id AND e.kind = 'status'), o.created_at) AS status_since
  FROM repair_order o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN app_user u ON u.id = o.assignee_id LEFT JOIN repair_fault_code f ON f.id = o.fault_code_id;
