import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, sued: TestClient, mara: TestClient, technician: TestClient;
const O = "/odata/v4";
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, mara, technician] = await Promise.all(
    ["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "technik@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
});
afterAll(() => sys?.stop());

describe("Mandantentrennung", () => {
  test("Listen enthalten nur eigene Daten", async () => {
    expect((await nord.get(`${O}/BusinessPartners/$count`)).body).toBe("6");
    const own = (await sued.get(`${O}/BusinessPartners?$expand=Sites,Contacts`)).body.value;
    expect(own.map((p: { Name: string }) => p.Name)).toEqual(["Autohaus Bergblick GmbH"]);
  });

  test("direkter Zugriff auf fremde IDs liefert 404 – lesen, ändern, löschen, navigieren", async () => {
    const p = (await nord.get(`${O}/BusinessPartners?$expand=Sites&$top=1`)).body.value[0];
    const site = p.Sites[0];
    const match = { "if-match": "*" };
    for (const [method, url, body] of [
      ["GET", `BusinessPartners(${p.ID})`], ["GET", `BusinessPartners(${p.ID})/Sites`], ["GET", `Sites(${site.ID})`], ["GET", `Sites(${site.ID})/Partner`],
      ["PATCH", `BusinessPartners(${p.ID})`, { Name: "Übernommen" }], ["PATCH", `Sites(${site.ID})`, { Name: "Übernommen" }], ["DELETE", `Sites(${site.ID})`],
      ["POST", `BusinessPartners(${p.ID})/Sites`, { Name: "Eingeschleust" }],
    ] as const) expect([method, url, (await sued.call(method, `${O}/${url}`, body, match)).status]).toEqual([method, url, 404]);
    // Verweis auf fremden Partner im Rumpf scheitert am zusammengesetzten Fremdschlüssel
    expect((await sued.call("POST", `${O}/Sites`, { PartnerID: p.ID, Name: "Eingeschleust" })).body.error.code).toBe("REFERENCE_INVALID");
    expect((await sued.call("PUT", `/api/v1/me/objects/partner/${p.ID}`, {})).status).toBe(404);
    expect((await sued.get("/api/v1/search?q=Lindental")).body.value).toEqual([]);
    expect((await sued.get(`${O}/AuditEvents?$filter=PartnerID eq ${p.ID}`)).body.value).toEqual([]);
  });

  test("Benutzer anderer Mandanten sind unsichtbar und nicht änderbar", async () => {
    const users = (await nord.get("/api/v1/users")).body.value;
    expect(users.map((u: { email: string }) => u.email)).not.toContain("inhaber@suedwind.example");
    const roleId = (await sued.get("/api/v1/roles")).body.value[0].id;
    expect((await sued.call("PATCH", `/api/v1/users/${users[0].id}`, { version: 1, active: false })).status).toBe(404);
    expect((await sued.call("POST", `/api/v1/users/${users[0].id}/invite`)).status).toBe(404);
    expect((await nord.call("PATCH", `/api/v1/users/${users[0].id}`, { version: 1, roleIds: [roleId] })).status).toBe(409);
  });
});

describe("Kundentrennung innerhalb eines Mandanten", () => {
  test("externer Benutzer sieht ausschließlich den eigenen Partner ohne interne Felder", async () => {
    const { value } = (await mara.get(`${O}/BusinessPartners?$expand=Sites,Contacts`)).body;
    expect(value).toHaveLength(1);
    expect(value[0].Name).toBe("Bäckerei Lindental GmbH");
    expect(value[0]).not.toHaveProperty("InternalNote");
    expect((await mara.get(`${O}/Sites/$count`)).body).toBe("2");
    const other = (await nord.get(`${O}/BusinessPartners?$filter=startswith(Name,'Kanzlei')&$expand=Contacts`)).body.value[0];
    expect((await mara.get(`${O}/BusinessPartners(${other.ID})`)).status).toBe(404);
    expect((await mara.get(`${O}/Contacts(${other.Contacts[0].ID})`)).status).toBe(404);
    expect((await mara.get("/api/v1/search?q=Voss")).body.value).toEqual([]);
  });

  test("interne Felder sind auch über Filter, Sortierung und $select nicht erreichbar", async () => {
    for (const q of ["$filter=contains(InternalNote,'Backstube')", "$orderby=InternalNote", "$select=InternalNote"]) {
      expect((await mara.get(`${O}/BusinessPartners?${q}`)).status).toBe(400);
      expect((await technician.get(`${O}/BusinessPartners?${q}`)).status).toBe(400);
    }
  });

  test("externer Benutzer darf nichts schreiben und keine Verwaltung aufrufen", async () => {
    const own = (await mara.get(`${O}/BusinessPartners`)).body.value[0];
    expect((await mara.call("PATCH", `${O}/BusinessPartners(${own.ID})`, { Name: "X" }, { "if-match": "*" })).status).toBe(403);
    for (const url of ["/api/v1/users", "/api/v1/roles", "/api/v1/tenant", `${O}/AuditEvents`, `${O}/PaymentTerms`]) expect([url, (await mara.get(url)).status]).toEqual([url, 403]);
    // Auch ohne Rechteprüfung der Anwendung hält die Datenbank dicht
    const partner = { tenantId: "", userId: "", membershipId: "", partnerId: own.ID, permissions: new Set<string>() };
    const tenantId = (await sys.owner.query("SELECT tenant_id FROM business_partner WHERE id = $1", [own.ID])).rows[0].tenant_id;
    await sys.db.asPrincipal({ ...partner, tenantId }, async (c) => {
      expect((await c.query("SELECT count(*)::int AS n FROM business_partner")).rows[0].n).toBe(1);
      expect((await c.query("UPDATE business_partner SET name = 'X'")).rowCount).toBe(0);
      expect((await c.query("SELECT 1 FROM audit_event")).rowCount).toBe(0);
      expect((await c.query("SELECT 1 FROM app_user")).rowCount).toBe(0);
    });
  });
});

test("Datenbank: ohne Kontext keine Daten; jede Tabelle hat Row Level Security", async () => {
  expect((await sys.db.pool.query("SELECT 1 FROM business_partner")).rowCount).toBe(0);
  expect((await sys.db.pool.query("SELECT 1 FROM app_user")).rowCount).toBe(0);
  const { rows } = await sys.owner.query("SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND NOT relrowsecurity");
  expect(rows.map((r) => r.relname)).toEqual(["schema_migration"]);
});

test("Audit-Log: Änderungen werden erfasst und sind nicht veränderbar", async () => {
  const p = (await nord.get(`${O}/BusinessPartners?$filter=startswith(Name,'Hofgut')`)).body.value[0];
  await nord.call("PATCH", `${O}/BusinessPartners(${p.ID})`, { Phone: "+49 7531 1" }, { "if-match": p["@odata.etag"] });
  const [event] = (await nord.get(`${O}/AuditEvents?$filter=PartnerID eq ${p.ID}&$top=1`)).body.value;
  expect(event).toMatchObject({ Action: "update", Entity: "business_partner", ActorName: "Kim Petersen" });
  expect(JSON.parse(event.Changes)).toEqual({ phone: { old: "+49 7531 555010", new: "+49 7531 1" } });
  await expect(sys.owner.query("UPDATE audit_event SET action = 'x'")).rejects.toThrow(/append-only/);
  await expect(sys.owner.query("DELETE FROM audit_event")).rejects.toThrow(/append-only/);
  await expect(sys.db.pool.query("INSERT INTO audit_event (tenant_id, action, entity) SELECT id,'x','x' FROM tenant")).rejects.toThrow(/permission denied/);
});

test("CMDB: Geräte, Beziehungen und Vorgangsbezüge sind für andere Mandanten unsichtbar", async () => {
  const [task] = (await nord.get(`${O}/Tickets?$filter=Status eq 'new'&$top=1`)).body.value;
  expect((await nord.call("POST", `${O}/TicketMaterials`, { TicketID: task.ID, Name: "Toner schwarz", Quantity: "1" })).status).toBe(201);
  for (const set of ["ConfigurationItems", "CiRelations", "TicketItems", "TicketMaterials"]) {
    expect([set, (await sued.get(`${O}/${set}`)).body.value]).toEqual([set, []]);
    const [own] = (await nord.get(`${O}/${set}?$top=1`)).body.value;
    expect([set, (await sued.get(`${O}/${set}(${own.ID})`)).status]).toEqual([set, 404]);
  }
});

test("ITSM: Vorgänge, Vorlagen und Protokolle bleiben im Mandanten und für Kunden unerreichbar", async () => {
  const seeded = ["TicketQueues", "TicketQueueMembers", "TicketTags", "StepTemplates", "ReplyTemplates", "TicketTemplates", "AssignmentRules", "Problems", "ChangeTemplates", "Changes", "MaintenanceWindows", "StatusComponents", "StatusGroups", "StatusTemplates", "Licenses", "LicenseAssignments", "CiTemplates"];
  for (const set of seeded) {
    expect([set, (await sued.get(`${O}/${set}`)).body.value]).toEqual([set, []]);
    const [own] = (await nord.get(`${O}/${set}?$top=1`)).body.value;
    expect([set, (await sued.get(`${O}/${set}(${own.ID})`)).status]).toEqual([set, 404]);
  }
  for (const set of [...seeded, "TicketSteps", "AssignmentLogs", "MajorIncidents", "TicketRatings", "EventSources", "EventAlerts", "EventDeliveries", "TelephonySources", "TelephonyExtensions", "DeviceSources"]) {
    expect([set, (await sued.get(`${O}/${set}`)).body.value]).toEqual([set, []]);
    expect([set, (await mara.get(`${O}/${set}`)).status]).toEqual([set, 403]);
  }
  // Auch ohne die Rechteprüfung der Anwendung gibt die Datenbank einem Kunden nichts Internes heraus
  const own = (await sys.owner.query("SELECT id, tenant_id FROM business_partner WHERE name = 'Bäckerei Lindental GmbH'")).rows[0];
  const internal = ["home_tile", "itsm_settings", "letterhead", "paper_text", "ticket_queue", "ticket_queue_member", "ticket_tag", "ticket_state", "task_tag", "task_relation", "task_contact", "ticket_macro", "task_outbox", "task_escalation", "task_pin", "task_step", "step_template", "reply_template", "assignment_rule", "assignment_log", "problem", "change_template", "change_request", "maintenance_window",
    "major_incident", "itsm_link", "itsm_journal", "license", "license_assignment", "ci_template", "ci_lifecycle", "ci_holder", "ci_protocol", "ci_protocol_item", "ci_count", "ci_count_item", "ci_count_list", "event_source", "event_alert", "event_delivery",
    "staff_manager", "approval_delegate", "approval_policy", "approval_stage", "workflow", "workflow_version", "workflow_run", "workflow_run_step", "workflow_endpoint", "workflow_delivery", "approval_request", "approval_request_stage", "approval_decision", "custom_field_version", "ai_settings", "ai_request", "notice_settings", "appointment_notice", "ci_reminder", "ticket_template", "service_call", "follow_up", "task_watcher", "task_presence", "task_approval", "task_external", "telephony_source", "telephony_extension", "live_call",
    "delivery_closure", "delivery_rule", "inbound_delivery", "inbound_delivery_item", "inbound_delivery_list",
    "supplier_inquiry", "supplier_inquiry_item", "supplier_inquiry_supplier", "supplier_inquiry_price", "supplier_inquiry_list", "supplier_inquiry_reference", "supply_mail", "supply_reply", "supply_reply_file", "supply_reply_open",
    "purchase_agreement", "purchase_agreement_item", "purchase_agreement_progress", "purchase_agreement_list",
    "product_supplier_price", "product_list", "import_run", "import_row", "import_withdrawal", "vat_check", "supplier_link", "expense_refund", "expense_refund_item",
    "worktime_rule", "worktime_person", "worktime_shift", "worktime_stamp", "worktime_correction", "worktime_month_event", "worktime_payout", "cash_receipt_mail", "cash_receipt_link", "cash_pin", "service_order_notice", "service_order_note", "ola_clock", "maintenance_plan_qualification", "device_source", "device_link", "due_reminder", "project_baseline", "project_plan_import", "ticket_schedule", "repair_template", "repair_template_part", "service_order_photo", "service_report_mail", "time_sheet", "time_sheet_line", "calendar_feed", "estimate_overrun", "worktime_reduction",
    "monitor", "monitor_state", "monitor_outage", "monitor_sample", "monitor_day", "status_group", "status_template", "status_subscriber",
    "cash_register", "cash_shift", "cash_receipt", "cash_receipt_line", "cash_receipt_payment", "cash_voucher", "cash_voucher_entry", "cash_slip", "cash_slip_item", "cash_pickup", "shop_price", "shop_promotion", "shop_promotion_item", "cash_coupon", "cash_coupon_print", "cash_coupon_use",
    "claim", "claim_item", "claim_item_serial", "claim_event", "claim_list", "repair_estimate_draft", "repair_estimate_draft_item"];
  await sys.db.asPrincipal({ tenantId: own.tenant_id, userId: "", membershipId: "", partnerId: own.id, permissions: new Set<string>() }, async (c) => {
    for (const table of internal) expect([table, (await c.query(`SELECT 1 FROM ${table}`)).rowCount]).toEqual([table, 0]);
  });
});

test("Dokumente und Datenschutz: fremde Mandanten und Kunden erreichen nichts, auch nicht über die Datenbank", async () => {
  const own = (await sys.owner.query("SELECT id, tenant_id FROM business_partner WHERE name = 'Bäckerei Lindental GmbH'")).rows[0];
  const doc = (await nord.call("POST", "/api/v1/documents", { title: "Netzplan", classKey: "technical", partnerId: own.id })).body.id as string;
  expect((await sued.get(`/api/v1/documents/${doc}`)).status).toBe(404);
  expect((await sued.call("POST", "/api/v1/documents", { title: "x", classKey: "general", partnerId: own.id })).status).toBe(409);
  const tables = (await sys.owner.query("SELECT relname AS name FROM pg_class WHERE relkind = 'r' AND relname LIKE 'doc\\_%' ORDER BY 1")).rows.map((r) => r.name as string);
  expect(tables.length).toBe(22);
  const other = (await sys.owner.query("SELECT id FROM tenant WHERE id <> $1", [own.tenant_id])).rows[0].id as string;
  await sys.db.asPrincipal({ tenantId: own.tenant_id, userId: "", membershipId: "", partnerId: own.id, permissions: new Set<string>() }, async (c) => {
    for (const table of tables) expect([table, (await c.query(`SELECT 1 FROM ${table}`)).rowCount]).toEqual([table, 0]);
  });
  await sys.db.asPrincipal({ tenantId: other, userId: "", membershipId: "", partnerId: null, permissions: new Set<string>() }, async (c) => {
    for (const table of tables) expect([table, (await c.query(`SELECT 1 FROM ${table} WHERE tenant_id <> $1`, [other])).rowCount]).toEqual([table, 0]);
  });
  await expect(sys.db.asPrincipal({ tenantId: other, userId: "", membershipId: "", partnerId: null, permissions: new Set<string>() }, (c) => c.query("SELECT seal_audit($1)", [own.tenant_id]))).rejects.toMatchObject({ code: "42501" });
});

test("Jede Tabelle mit Mandantenbezug ist geschützt: RLS, Trennung, zusammengesetzte Fremdschlüssel, Audit", async () => {
  const tables = (await sys.owner.query(
    `SELECT c.relname AS name, c.relrowsecurity AS rls,
            EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid WHERE t.tgrelid = c.oid AND f.proname LIKE 'audit%') AS audit
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id'
     WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`)).rows as { name: string; rls: boolean; audit: boolean }[];
  expect(tables.length).toBeGreaterThan(15);
  expect(tables.filter((t) => !t.rls).map((t) => t.name)).toEqual([]);
  // Bewusst ohne Audit: das Protokoll selbst, technische Zähler (auch der Lesestand des Postfachs), Messwerte der Überwachung (Einrichtung und Ausfälle stehen darin), Anmeldetoken, persönliche Ansichten und Hinweise
  const unaudited = ["audit_event", "auth_token", "mail_cursor", "monitor_day", "monitor_sample", "monitor_state", "notification", "number_range", "session", "task_presence", "user_shortcut"];
  expect(tables.filter((t) => !t.audit && !unaudited.includes(t.name)).map((t) => t.name)).toEqual([]);

  const tenant = (await sys.owner.query("SELECT tenant_id, user_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@suedwind.example'")).rows[0];
  const principal = { tenantId: tenant.tenant_id, userId: tenant.user_id, partnerId: null } as never;
  const leaks: string[] = [];
  await sys.db.asPrincipal(principal, async (c) => {
    for (const { name } of tables) {
      if (!(await c.query("SELECT has_table_privilege($1, 'SELECT') AS ok", [name])).rows[0].ok) continue;
      if ((await c.query(`SELECT 1 FROM "${name}" WHERE tenant_id <> $1 LIMIT 1`, [tenant.tenant_id])).rowCount) leaks.push(name);
    }
  });
  expect(leaks).toEqual([]);

  // Verweise zwischen Mandantentabellen müssen den Mandanten enthalten
  const { rows: loose } = await sys.owner.query(
    `SELECT con.conrelid::regclass || '.' || con.conname AS fk FROM pg_constraint con
     JOIN pg_attribute s ON s.attrelid = con.conrelid AND s.attname = 'tenant_id'
     JOIN pg_attribute r ON r.attrelid = con.confrelid AND r.attname = 'tenant_id'
     WHERE con.contype = 'f' AND NOT s.attnum = ANY(con.conkey)`);
  expect(loose).toEqual([]);
});

test("Controlling: wiederkehrende Kosten, Pläne, Berichte und Fakten bleiben im Mandanten und für Kunden unerreichbar", async () => {
  const [own] = (await nord.get(`${O}/RecurringCosts?$top=1`)).body.value;
  expect((await sued.get(`${O}/RecurringCosts`)).body.value).toEqual([]);
  expect((await sued.get(`${O}/RecurringCosts(${own.ID})`)).status).toBe(404);
  expect((await mara.get(`${O}/RecurringCosts`)).status).toBe(403);
  const C = "/api/v1/controlling", plan = (await nord.get(`${C}/plans`)).body.value[0], report = (await nord.get(`${C}/reports`)).body.value[0];
  for (const url of ["plans", "reports"]) expect([url, (await sued.get(`${C}/${url}`)).body.value]).toEqual([url, []]);
  expect((await sued.get(`${C}/plans/${plan.id}`)).status).toBe(404);
  for (const [method, url] of [["DELETE", `plans/${plan.id}`], ["POST", `plans/${plan.id}/activate`], ["DELETE", `reports/${report.id}`]] as const) expect([url, (await sued.call(method, `${C}/${url}`, method === "POST" ? {} : undefined, { "if-match": "*" })).status]).toEqual([url, 404]);
  // Jede Tabelle des Moduls ist auch ohne Anwendungsprüfung getrennt
  const tables = (await sys.owner.query("SELECT relname FROM pg_class WHERE relkind = 'r' AND relname LIKE 'ctl\\_%'")).rows.map((r) => r.relname as string);
  expect(tables.length).toBe(17);
  const [a, b] = await Promise.all(["Nordlicht IT-Service", "Südwind Systemhaus"].map(async (name) => (await sys.owner.query("SELECT id FROM tenant WHERE name = $1", [name])).rows[0].id as string));
  await sys.db.asPrincipal({ tenantId: b!, userId: report.id, membershipId: "", partnerId: null, permissions: new Set() }, async (c) => {
    for (const t of [...tables, "ctl_fact", "internal_rate_span"]) expect([t, (await c.query(`SELECT 1 FROM ${t} WHERE tenant_id = $1`, [a])).rowCount]).toEqual([t, 0]);
  });
});

test("Betrieb: Störungen, Löschfristen und Löschliste bleiben im Mandanten und für Kunden unerreichbar", async () => {
  const [a, b] = await Promise.all(["Nordlicht IT-Service", "Südwind Systemhaus"].map(async (name) => (await sys.owner.query("SELECT id FROM tenant WHERE name = $1", [name])).rows[0].id as string));
  await sys.owner.query("INSERT INTO system_alert (tenant_id, kind) VALUES ($1, 'disk')", [a]);
  await sys.owner.query("INSERT INTO erasure_replay (tenant_id, number, erased_at) VALUES ($1, 'DA-1', now())", [a]);
  await sys.owner.query("INSERT INTO data_retention_run (tenant_id, area, days, cutoff, deleted) VALUES ($1, 'job', 14, now(), 1)", [a]);
  await sys.owner.query("INSERT INTO job (tenant_id, kind, key, status) VALUES ($1, 'x', 'nur-a', 'failed')", [a]);
  const customer = (await sys.owner.query("SELECT id FROM business_partner WHERE name = 'Bäckerei Lindental GmbH'")).rows[0].id as string;
  for (const [tenantId, partnerId] of [[b!, null], [a!, customer]] as const)
    await sys.db.asPrincipal({ tenantId, userId: "", membershipId: "", partnerId, permissions: new Set() }, async (c) => {
      for (const t of ["system_alert", "data_retention", "data_retention_run", "erasure_replay", "erasure_list"]) expect([t, (await c.query(`SELECT 1 FROM ${t} WHERE tenant_id = $1`, [a])).rowCount]).toEqual([t, 0]);
      expect((await c.query("SELECT 1 FROM system_problems() WHERE subject = 'x'")).rowCount).toBe(0);
      expect((await c.query("SELECT 1 FROM retention_due('job', now() + interval '1 day')")).rowCount).toBe(0);
    });
  await expect(sys.db.asPrincipal({ tenantId: a!, userId: "", membershipId: "", partnerId: customer, permissions: new Set() }, (c) => c.query("SELECT apply_retention()"))).rejects.toMatchObject({ code: "42501" });
});
