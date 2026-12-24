import { WF_TEMPLATES, type WfDefinition } from "@nexora/domain";
import type { Client, Database, Principal } from "../db.ts";
import { nextRunAt } from "../modules/workflow/engine.ts";

/** Erfundene Abläufe, Ketten und Felder für den Demo-Mandanten. KI-Hilfe bleibt aus, es gibt kein Webhook-Ziel, kein Ablauf startet durch Demo-Ereignisse. */
export async function seedWorkflow(db: Database, p: Principal, technicianId: string, ticketId: string) {
  await db.asPrincipal(p, async (c) => {
    const role = async (key: string) => (await c.query("SELECT id FROM role WHERE key = $1", [key])).rows[0].id as string;
    const policy = async (name: string, binding: string, object: string | null, measure: string, stages: { name: string; approver: string; roleId?: string; userId?: string; min?: string }[]) => {
      const id = (await c.query("INSERT INTO approval_policy (tenant_id, name, binding, object, measure) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.tenantId, name, binding, object, measure])).rows[0].id as string;
      for (const [i, s] of stages.entries()) await c.query("INSERT INTO approval_stage (tenant_id, policy_id, position, name, approver, user_id, role_id, min_value, due_hours) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,48)", [p.tenantId, id, i + 1, s.name, s.approver, s.userId ?? null, s.roleId ?? null, s.min ?? null]);
      return id;
    };
    const owner = await role("owner");
    await c.query("INSERT INTO staff_manager (tenant_id, user_id, manager_id) VALUES ($1,$2,$3)", [p.tenantId, technicianId, p.userId]);
    await policy("Große Bestellungen", "document", "purchase_order", "amount", [{ name: "Geschäftsführung", approver: "role", roleId: owner, min: "5000" }]);
    await policy("Hohe Rabatte", "document", "quote", "discount", [{ name: "Vertriebsleitung", approver: "role", roleId: await role("dispatcher"), min: "15" }, { name: "Geschäftsführung", approver: "role", roleId: owner, min: "30" }]);
    const goodwill = await policy("Kulanz", "workflow", null, "amount", [{ name: "Vorgesetzte Stelle", approver: "manager" }]);

    const template = (key: string) => WF_TEMPLATES.find((t) => t.key === key)!;
    await workflow(c, p, template("contract").name[0], template("contract").description[0], template("contract").definition(0), true);
    await workflow(c, p, template("sla").name[0], template("sla").description[0], template("sla").definition(0), false);
    await workflow(c, p, "Kulanz anfragen", "Holt für ein Ticket die Zustimmung der vorgesetzten Stelle ein und legt danach die passende Aufgabe an.", {
      object: "ticket", trigger: { kind: "manual" }, condition: { all: [{ field: "status", op: "not_in", value: ["closed", "cancelled", "rejected"] }] },
      steps: [{
        id: "s1", kind: "approval", name: "Zustimmung", config: { policyId: goodwill, title: "Kulanz für {{number}}: {{title}}" },
        then: [{ id: "s2", kind: "task", config: { title: "Kulanz mit dem Kunden besprechen", assign: "assignee", dueMinutes: 1440 } }],
        else: [{ id: "s3", kind: "note", config: { audience: "staff", text: "Kulanz wurde abgelehnt. Bitte regulär abrechnen." } }],
      }],
    }, true);
    await workflow(c, p, template("followup").name[0], template("followup").description[0], template("followup").definition(0), null);

    const field = async (object: string, key: string, type: string, de: string, en: string, more: { options?: string[]; visible?: boolean; position?: number; help?: string } = {}) =>
      (await c.query("INSERT INTO custom_field (tenant_id, object, key, type, label_de, label_en, options, customer_visible, position, help) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id", [p.tenantId, object, key, type, de, en, more.options ?? [], more.visible ?? false, more.position ?? 10, more.help ?? ""])).rows[0].id as string;
    const branch = await field("ticket", "filialtyp", "select", "Filialtyp", "Branch type", { options: ["Backstube", "Verkauf", "Büro"], visible: true });
    const cost = await field("ticket", "kostenstelle", "text", "Kostenstelle", "Cost centre", { position: 20, help: "Nur für die interne Auswertung" });
    await field("partner", "newsletter", "boolean", "Newsletter gewünscht", "Newsletter requested");
    await field("asset", "inventarnummer", "text", "Inventarnummer des Kunden", "Customer inventory number", { visible: true });
    await field("contract", "ansprechpartner", "text", "Ansprechpartner beim Kunden", "Contact at customer");
    for (const [id, value] of [[branch, "Verkauf"], [cost, "KST-4100"]]) await c.query("INSERT INTO custom_value (tenant_id, object, field_id, record_id, value) VALUES ($1,'ticket',$2,$3,$4)", [p.tenantId, id, ticketId, value]);
  });
}

/** `live`: eingeschaltet, veröffentlicht aber aus, oder null für einen Entwurf */
async function workflow(c: Client, p: Principal, name: string, description: string, d: WfDefinition, live: boolean | null) {
  const id = (await c.query("INSERT INTO workflow (tenant_id, name, description, draft) VALUES ($1,$2,$3,$4) RETURNING id", [p.tenantId, name, description, JSON.stringify(d)])).rows[0].id as string;
  if (live === null) return;
  await c.query("INSERT INTO workflow_version (tenant_id, workflow_id, number, definition, note) VALUES ($1,$2,1,$3,'Erste Fassung')", [p.tenantId, id, JSON.stringify(d)]);
  const next = d.trigger.kind === "schedule" && live ? nextRunAt(d.trigger, "Europe/Berlin", Date.now()) : null;
  await c.query("UPDATE workflow SET active = $2, current_version = 1, object = $3, trigger_kind = $4, trigger_event = $5, next_run_at = $6 WHERE id = $1", [id, live, d.object, d.trigger.kind, d.trigger.kind === "event" ? d.trigger.event : null, next]);
}
