import { addDays, billableMinutes, localDay, startOfDay } from "@nexora/domain";
import type { Database, Principal } from "../db.ts";
import { settleTimeEntry } from "../modules/contracts/settle.ts";
import { addRate, billRate, lockRate } from "../modules/projects/billing.ts";
import { addDependency, addItem, setItemStatus } from "../modules/projects/plan.ts";
import { changeStatus, createProject, lockItem, lockProject, recordAcceptance, reschedule } from "../modules/projects/store.ts";

/** Erfundene Projekte: Festpreis mit Raten, Aufwand aus einem Kundenauftrag, internes Projekt und eine Vorlage. */
export async function seedProjects(db: Database, p: Principal, technician: string, partners: string[], create: (p: Principal, body: object, set?: string) => Promise<string>) {
  const [bakery, office] = partners as [string, string];
  const tz = "Europe/Berlin", today = localDay(Date.now(), tz), owner = p.userId;
  await create(p, { Rate: "52", ValidFrom: addDays(today, -400) }, "InternalRates");
  await create(p, { UserID: owner, Rate: "68", ValidFrom: addDays(today, -400) }, "InternalRates");
  const internalCenter = await create(p, { Code: "INT-100", Name: "Interne Organisation" }, "CostCenters");
  await create(p, { Code: "INT-200", Name: "Weiterbildung" }, "CostCenters");

  await db.asPrincipal(p, async (c) => {
    const activity = (await c.query("SELECT id FROM activity_type WHERE active AND billable ORDER BY lower(name) LIMIT 1")).rows[0].id as string;
    const settings = (await c.query("SELECT * FROM time_settings")).rows[0];
    /** Buchung mit Rohabschnitt; frühe Morgenstunden, damit sie sich mit nichts überschneidet */
    const book = async (projectId: string, itemId: string, partnerId: string | null, userId: string, day: string, hour: number, minutes: number, description: string, release: boolean) => {
      const from = new Date(startOfDay(day, tz) + hour * 3_600_000), to = new Date(from.getTime() + minutes * 60_000);
      const { rows } = await c.query(
        `INSERT INTO time_entry (tenant_id, user_id, partner_id, project_id, project_item_id, activity_type_id, description, billable, status, source, day, work_seconds) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'recorded','manual',$9,$10) RETURNING id`,
        [p.tenantId, userId, partnerId, projectId, itemId, activity, description, partnerId !== null, day, minutes * 60]);
      await c.query("INSERT INTO time_segment (tenant_id, user_id, entry_id, kind, started_at, ended_at, end_received_at) VALUES ($1,$2,$3,'work',$4,$5,now())", [p.tenantId, userId, rows[0].id, from, to]);
      if (!release) return;
      await c.query("UPDATE time_entry SET status = 'released', billable_minutes = $2, decided_at = now(), decided_by_name = 'Kim Petersen' WHERE id = $1",
        [rows[0].id, partnerId ? billableMinutes(minutes * 60, { roundingMinutes: settings.rounding_minutes, roundingMode: settings.rounding_mode, minimumMinutes: settings.minimum_minutes }) : 0]);
      await settleTimeEntry(c, p, rows[0].id);
    };
    const member = (projectId: string, userId: string, role: string) => c.query("INSERT INTO project_member (tenant_id, project_id, user_id, role) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [p.tenantId, projectId, userId, role]);
    const budget = (projectId: string, itemId: string, minutes: number, labour: string, material: string, external: string, revenue: string) =>
      c.query("INSERT INTO project_budget (tenant_id, project_id, item_id, minutes, labour, material, external, revenue) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [p.tenantId, projectId, itemId, minutes, labour, material, external, revenue]);
    const status = async (itemId: string, x: Parameters<typeof setItemStatus>[3]) => { const { item, project } = await lockItem(c, itemId); await setItemStatus(c, p, item, x); await reschedule(c, p, project.id); };
    /** Abgeschlossenes liegt in der Vergangenheit */
    const finished = (itemId: string, start: string, end: string) => c.query("UPDATE project_item SET start_date = $2, end_date = $3, done_at = $3::date + time '15:00' WHERE id = $1", [itemId, start, end]);

    // ── Festpreis, läuft, mit Raten und Abnahme ──
    const start = addDays(today, -28);
    const archive = (await createProject(c, p, { title: "Digitale Aktenablage einführen", description: "Papierakten in eine durchsuchbare Ablage überführen, Rechte einrichten und das Team schulen.", partnerId: office, leadId: owner, billingType: "fixed", startDate: start, dueDate: addDays(today, 24) })).id;
    await member(archive, technician, "Technik");
    const phase = (projectId: string, name: string, portalVisible = true) => addItem(c, p, projectId, { kind: "phase", name, portalVisible });
    const [concept, build, launch] = [await phase(archive, "Konzept"), await phase(archive, "Aufbau"), await phase(archive, "Einführung")];
    const task = (projectId: string, parentId: string, name: string, assigneeId: string | null, hours: number, durationDays: number) => addItem(c, p, projectId, { kind: "task", parentId, name, assigneeId, effortMinutes: hours * 60, durationDays });
    const mile = (projectId: string, parentId: string | null, name: string, acceptanceRequired = true) => addItem(c, p, projectId, { kind: "milestone", parentId, name, acceptanceRequired, portalVisible: true });
    const survey = await task(archive, concept, "Bestand und Ablauf aufnehmen", owner, 6, 2), rights = await task(archive, concept, "Rechte- und Ordnerkonzept", owner, 8, 3), agreed = await mile(archive, concept, "Konzept freigegeben");
    const servers = await addItem(c, p, archive, { kind: "package", parentId: build, name: "Technische Grundlage" });
    const setup = await task(archive, servers, "Ablageserver einrichten", technician, 10, 3), scan = await task(archive, servers, "Scanstrecke anbinden", technician, 6, 2);
    const migrate = await task(archive, build, "Altakten übernehmen", technician, 24, 6), ready = await mile(archive, build, "System bereit zur Prüfung"), migrated = await mile(archive, build, "Altakten übernommen", false);
    const training = await task(archive, launch, "Schulung in zwei Gruppen", owner, 6, 2), support = await task(archive, launch, "Begleitung der ersten Woche", technician, 8, 5), live = await mile(archive, launch, "Betrieb übergeben");
    for (const [fromId, toId, type, lagDays] of [[survey, rights, "FS", 0], [rights, agreed, "FS", 0], [agreed, setup, "FS", 0], [setup, scan, "SS", 1], [setup, ready, "FS", 0], [scan, ready, "FS", 0], [ready, migrate, "FS", 0], [migrate, migrated, "FS", 0], [ready, training, "FS", 2], [migrated, support, "FS", 0], [training, support, "FS", 0], [support, live, "FS", 0]] as const)
      await addDependency(c, p, archive, { fromId, toId, type, lagDays });
    await budget(archive, concept, 14 * 60, "952", "0", "0", "2400"); await budget(archive, build, 40 * 60, "2080", "640", "900", "4200"); await budget(archive, launch, 14 * 60, "824", "0", "0", "1800");
    const [first] = await addRate(c, p, await lockProject(c, archive), { itemId: agreed, name: "1. Rate: Konzept", amount: "2400" });
    await addRate(c, p, await lockProject(c, archive), { itemId: ready, name: "2. Rate: System bereit", amount: "4200" });
    await addRate(c, p, await lockProject(c, archive), { itemId: live, name: "Schlussrate", amount: "1800" });
    await reschedule(c, p, archive);
    await changeStatus(c, p, await lockProject(c, archive), "active", "");
    for (const id of [survey, rights, agreed, setup, scan, ready]) await status(id, { status: "done" });
    await finished(survey, addDays(today, -28), addDays(today, -27)); await finished(rights, addDays(today, -26), addDays(today, -23)); await finished(agreed, addDays(today, -23), addDays(today, -23));
    await finished(setup, addDays(today, -21), addDays(today, -16)); await finished(scan, addDays(today, -15), addDays(today, -13)); await finished(ready, addDays(today, -2), addDays(today, -2));
    await reschedule(c, p, archive);
    await recordAcceptance(c, p, await lockProject(c, archive), { itemId: agreed, result: "accepted", name: "Helena Voss", channel: "document" });
    await billRate(c, p, await lockProject(c, archive), await lockRate(c, first!), {});
    await status(migrate, { progress: 25 });
    await book(archive, survey, office, owner, addDays(today, -28), 5, 210, "Bestandsaufnahme", true); await book(archive, rights, office, owner, addDays(today, -25), 5, 180, "Ordnerkonzept", true);
    await book(archive, setup, office, technician, addDays(today, -20), 5, 200, "Server eingerichtet", true); await book(archive, scan, office, technician, addDays(today, -14), 5, 170, "Scanner angebunden", true); await book(archive, migrate, office, technician, addDays(today, -3), 5, 150, "Erste Aktenjahrgänge", false);
    await c.query("INSERT INTO project_cost (tenant_id, project_id, item_id, kind, name, amount, day) VALUES ($1,$2,$3,'material','Netzteil und Kabel aus Bestand',86.40,$4)", [p.tenantId, archive, build, addDays(today, -19)]);
    await c.query("UPDATE project SET portal_visible = true, portal_note = 'Das System steht bereit. Bitte prüfen Sie die Ablage und nehmen Sie den Meilenstein ab.', health = 'yellow', health_reason = 'Übernahme der Altakten dauert länger als geplant.', health_at = now() WHERE id = $1", [archive]);
    for (const [title, probability, impact, measure] of [["Scanqualität alter Akten reicht nicht aus", 3, 4, "Stichprobe je Jahrgang, unleserliche Seiten nachscannen"], ["Schulungstermin fällt in die Urlaubszeit", 2, 3, "Ersatztermin vormerken"]] as const)
      await c.query("INSERT INTO project_risk (tenant_id, project_id, title, probability, impact, measure, owner_id, due_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [p.tenantId, archive, title, probability, impact, measure, owner, addDays(today, 10)]);
    await c.query("INSERT INTO project_issue (tenant_id, project_id, title, owner_id, due_on) VALUES ($1,$2,'Aufbewahrungsfristen je Aktenart klären',$3,$4)", [p.tenantId, archive, owner, addDays(today, 5)]);
    await c.query("INSERT INTO project_change (tenant_id, project_id, number, title, reason, cost_effect, revenue_effect, days_effect) VALUES ($1,$2,1,'Zweiter Scanplatz am Empfang','Post soll direkt beim Eingang erfasst werden.',420,690,5)", [p.tenantId, archive]);

    // ── Aufwand aus dem laufenden Kundenauftrag ──
    const order = (await c.query("SELECT d.id, (SELECT i.id FROM sales_item i WHERE i.document_id = d.id AND i.unit_code = 'HUR' ORDER BY i.quantity DESC LIMIT 1) AS item FROM sales_document d WHERE d.kind = 'order' AND d.status = 'open' AND d.partner_id = $1 AND d.title = 'Wartung und Umbau Backstube'", [bakery])).rows[0];
    const rebuild = (await createProject(c, p, { title: "Netzwerkumbau Backstube", documentId: order.id, timeItemId: order.item, billingType: "time_material", leadId: owner, startDate: addDays(today, -7), dueDate: addDays(today, 21) })).id;
    await member(rebuild, technician, "Technik vor Ort");
    const work = await phase(rebuild, "Umbau"), cabling = await task(rebuild, work, "Verkabelung Backstube", technician, 12, 4), cabinet = await task(rebuild, work, "Netzwerkschrank montieren", technician, 6, 2), measure = await task(rebuild, work, "Messung und Dokumentation", technician, 4, 1), handover = await mile(rebuild, work, "Netz übergeben");
    for (const [fromId, toId] of [[cabling, cabinet], [cabinet, measure], [measure, handover]] as const) await addDependency(c, p, rebuild, { fromId, toId });
    await reschedule(c, p, rebuild);
    await changeStatus(c, p, await lockProject(c, rebuild), "active", "");
    await status(cabling, { progress: 40 });
    await book(rebuild, cabling, bakery, technician, addDays(today, -2), 5, 165, "Kabelkanäle Backstube", false);
    await c.query("UPDATE project SET portal_visible = true, portal_note = 'Wir arbeiten vor Betriebsbeginn, damit die Backstube läuft.' WHERE id = $1", [rebuild]);

    // ── Intern, Planung und Vorlage ──
    const inside = (await createProject(c, p, { title: "Notfallhandbuch aktualisieren", billingType: "internal", leadId: owner, startDate: addDays(today, -3), costCenterId: internalCenter })).id;
    const contacts = await addItem(c, p, inside, { kind: "task", name: "Kontaktlisten prüfen", assigneeId: owner, effortMinutes: 180, durationDays: 2 }), drill = await addItem(c, p, inside, { kind: "task", name: "Wiederanlauf üben", assigneeId: technician, effortMinutes: 240, durationDays: 1 });
    await addDependency(c, p, inside, { fromId: contacts, toId: drill });
    await reschedule(c, p, inside);
    await changeStatus(c, p, await lockProject(c, inside), "active", "");

    const template = (await createProject(c, p, { title: "Vorlage: Arbeitsplätze ausrollen", template: true, billingType: "fixed", startDate: today, description: "Bewährter Ablauf für fünf bis zwanzig Arbeitsplätze." })).id;
    const [prepare, rollout] = [await phase(template, "Vorbereitung"), await phase(template, "Rollout")];
    const list = await task(template, prepare, "Benutzer und Programme aufnehmen", null, 4, 2), image = await task(template, prepare, "Standardinstallation vorbereiten", null, 8, 3), pilot = await mile(template, prepare, "Pilot abgenommen"), devices = await task(template, rollout, "Geräte ausliefern und einrichten", null, 20, 5), done = await mile(template, rollout, "Rollout abgeschlossen");
    for (const [fromId, toId] of [[list, image], [image, pilot], [pilot, devices], [devices, done]] as const) await addDependency(c, p, template, { fromId, toId });
    await reschedule(c, p, template);
    await createProject(c, p, { title: "WLAN und Arbeitsplätze Nebenstelle", partnerId: office, billingType: "time_material", leadId: owner, startDate: addDays(today, 14), dueDate: addDays(today, 60), copyFrom: template });
  });
}
