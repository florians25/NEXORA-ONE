import { addDays, assessChange, localDay, startOfDay } from "@nexora/domain";
import { newToken, sha256 } from "../crypto.ts";
import type { Database, Principal } from "../db.ts";
import { assessmentInput } from "../modules/itsm/impact.ts";

type Create = (p: Principal, body: object, set: string) => Promise<string>;
export interface ItsmSeedRefs { bakery: string; ticketId: string; server: string; till: string; router: string }

/** Erfundene Vorgänge für den Demo-Mandanten; legt keine Tickets, Kunden oder Benutzer an. */
export async function seedItsm(db: Database, p: Principal, technicianId: string, { bakery, ticketId, server, till, router }: ItsmSeedRefs, create: Create) {
  const tz = "Europe/Berlin", today = localDay(Date.now(), tz);
  const at = (day: string, hours: number) => new Date(startOfDay(day, tz) + hours * 3_600_000).toISOString();

  const support = await create(p, { Name: "Erste Hilfe", Description: "Neue Störungen und Anfragen" }, "TicketQueues");
  const network = await create(p, { Name: "Infrastruktur", Description: "Server, Netzwerk und Datensicherung", TakeoverMinutes: 120, CompletionMinutes: 960 }, "TicketQueues");
  await db.asPrincipal(p, (c) => c.query("INSERT INTO ticket_queue_member (tenant_id, queue_id, user_id) VALUES ($1,$2,$4), ($1,$2,$5), ($1,$3,$4)", [p.tenantId, support, network, technicianId, p.userId]));
  const urgent = await create(p, { Name: "Filialbetrieb" }, "TicketTags");
  await create(p, { Name: "Wartet auf Hersteller" }, "TicketTags");
  await create(p, { Position: 10, Name: "Kassen gehen vor", PartnerID: bakery, Keywords: "Kasse*, Bondrucker*", SetQueueID: support, SetPriority: 1, SetTagID: urgent }, "AssignmentRules");
  await create(p, { Name: "Rückfrage zum Fehlerbild", Body: "Guten Tag {{contact.name}},\n\nzu Ihrem Ticket {{ticket.number}} brauchen wir noch eine Angabe: Seit wann tritt der Fehler auf, und erscheint eine Meldung?\n\nViele Grüße\n{{agent.name}}" }, "ReplyTemplates");
  await create(p, { Name: "Behoben und nachfragen", Body: "Guten Tag {{contact.name}},\n\nzu {{ticket.number}} haben wir die Ursache behoben. Bitte prüfen Sie kurz, ob alles wieder läuft.\n\nViele Grüße\n{{agent.name}}", NextStatus: "resolved", Outcome: "fixed", AssignMe: true }, "TicketMacros");
  await create(p, { Name: "Wartet auf Hersteller", Body: "Anfrage beim Hersteller gestellt.", Visibility: "internal", NextStatus: "waiting", WaitReason: "supplier" }, "TicketMacros");
  const workplace = await create(p, { Name: "Neuer Arbeitsplatz", Items: "Benutzerkonto anlegen\nGerät einrichten\nDrucker verbinden\nÜbergabe bestätigen lassen" }, "StepTemplates");
  await create(p, { Name: "Drucker druckt nicht", Type: "incident", Title: "Drucker druckt nicht", Questions: "Welcher Drucker?\nZeigt der Drucker eine Meldung?\nDruckt ein anderer Arbeitsplatz?", Solution: "Druckwarteschlange geleert und Druckdienst neu gestartet, Testseite gedruckt.", Impact: 3, Urgency: 2, QueueID: support }, "TicketTemplates");
  await create(p, { Name: "Kein Internet", Type: "incident", Title: "Keine Internetverbindung", Questions: "Betrifft es alle Arbeitsplätze?\nLeuchtet die Anzeige am Router?\nSeit wann?", Impact: 2, Urgency: 1, QueueID: network }, "TicketTemplates");
  await create(p, { Name: "Neuer Mitarbeiter", Type: "request", Title: "Arbeitsplatz für neuen Mitarbeiter", Questions: "Name und Abteilung?\nErster Arbeitstag?\nWelche Programme und Berechtigungen?", QueueID: support, StepTemplateID: workplace }, "TicketTemplates");
  await create(p, { Name: "Büro-Notebook", Type: "workstation", Criticality: 3, WarrantyMonths: 36, Notes: "Festplatte verschlüsselt ausliefern." }, "CiTemplates");

  const problem = await create(p, {
    Title: "Bondrucker verliert nach Updates die Verbindung", Description: "Nach dem monatlichen Update der Kasse findet der Druckdienst den Anschluss nicht mehr.", Priority: 2, AssigneeID: technicianId,
    Cause: "Das Update setzt den virtuellen Anschluss des Druckers zurück.", Workaround: "Druckdienst an der Kasse neu starten, danach einen Testbon drucken."
  }, "Problems");
  await create(p, { Name: "Monatliche Serverupdates", Description: "Betriebssystemupdates mit Neustart", ImplementPlan: "Sicherung prüfen, Updates einspielen, Server neu starten.", TestPlan: "Anmeldung, Dateizugriff und Warenwirtschaft prüfen.", BackoutPlan: "Updates deinstallieren oder Sicherung einspielen.", PlannedMinutes: 120 }, "ChangeTemplates");
  await create(p, { Kind: "window", Name: "Nachmittags nach Backschluss", PartnerID: bakery, Weekday: 3, StartsTime: "14:00", EndsTime: "18:00" }, "MaintenanceWindows");
  const plan = (Title: string, days: number, hour: number, more: object) => create(p, {
    Type: "normal", Title, AssigneeID: technicianId, PlannedStart: at(addDays(today, days), hour), PlannedEnd: at(addDays(today, days), hour + 2), ImplementPlan: "Konfiguration sichern, Änderung einspielen, Dienste neu starten.", TestPlan: "Kasse, Internet und Warenwirtschaft prüfen.", BackoutPlan: "Gesicherte Konfiguration zurückspielen.", ...more
  }, "Changes");
  const firmware = await plan("Firmware des Routers aktualisieren", 2, 15, { Description: "Sicherheitsupdate des Herstellers einspielen.", Impact: 2, Tested: true, Reversible: true });
  const storage = await plan("Speicher des Warenwirtschaftsservers erweitern", 2, 16, { Description: "Der Datenbereich ist fast voll.", Impact: 2, Reversible: true });

  await create(p, { PartnerID: bakery, Name: "Bürosoftware Standard", Vendor: "Nordbüro Software", Metric: "device", Quantity: 1, ExpiresOn: addDays(today, 45) }, "Licenses").then(async (LicenseID) => {
    for (const CiID of [till, server]) await create(p, { LicenseID, CiID }, "LicenseAssignments");
  });
  const applications = await create(p, { Name: "Anwendungen", Position: 10 }, "StatusGroups"), lines = await create(p, { Name: "Internet und Netz", Position: 20 }, "StatusGroups");
  const mail = await create(p, { Name: "E-Mail-Dienst", Description: "Senden, Empfangen und Kalender", Position: 10, GroupID: applications }, "StatusComponents");
  const remote = await create(p, { Name: "Fernwartung", Description: "Fernzugriff durch unser Team", Position: 20, GroupID: lines }, "StatusComponents");
  await create(p, { Name: "E-Mail verzögert", Kind: "incident", Title: "E-Mails kommen verzögert an", Severity: "degraded", Body: "Zurzeit kommen E-Mails verspätet an. Es geht keine Nachricht verloren. Wir melden uns, sobald wir mehr wissen." }, "StatusTemplates");
  await create(p, { Name: "Wartung am Abend", Kind: "maintenance", Title: "Wartung am Abend", Body: "Wir spielen Aktualisierungen ein. In dieser Zeit kann der Dienst kurz nicht erreichbar sein." }, "StatusTemplates");

  await db.asPrincipal(p, async (c) => {
    const link = (column: "problem_id" | "change_id", id: string, target: "task_id" | "ci_id" | "target_problem_id", to: string) => c.query(`INSERT INTO itsm_link (tenant_id, ${column}, ${target}) VALUES ($1,$2,$3)`, [p.tenantId, id, to]);
    await link("problem_id", problem, "task_id", ticketId);
    await link("problem_id", problem, "ci_id", till);
    await c.query("UPDATE problem SET status = 'known_error' WHERE id = $1", [problem]);
    await c.query("INSERT INTO itsm_journal (tenant_id, problem_id, kind, state) VALUES ($1,$2,'status','known_error')", [p.tenantId, problem]);
    await link("change_id", firmware, "ci_id", router);
    await link("change_id", storage, "ci_id", server);
    await link("change_id", storage, "ci_id", router);
    for (const id of [firmware, storage]) {
      const own = (await c.query("SELECT impact, tested, reversible, routine FROM change_request WHERE id = $1", [id])).rows[0];
      const input = await assessmentInput(c, id, own), result = assessChange(input);
      await c.query("UPDATE change_request SET risk = $2, assessment = $3 WHERE id = $1", [id, result.risk, JSON.stringify({ ...result, criticality: input.criticality, affected: input.affected, partners: input.partners })]);
    }
    await c.query("UPDATE change_request SET status = 'approval', approval = 'pending' WHERE id = $1", [firmware]);
    await c.query("INSERT INTO itsm_journal (tenant_id, change_id, kind, state) VALUES ($1,$2,'status','approval')", [p.tenantId, firmware]);
    const event = (await c.query("INSERT INTO status_event (tenant_id, kind, title, state, severity, starts_at, ends_at, published, general) VALUES ($1,'maintenance','Wartung des E-Mail-Dienstes','scheduled','maintenance',$2,$3,true,true) RETURNING id",
      [p.tenantId, at(addDays(today, 6), 20), at(addDays(today, 6), 22)])).rows[0].id;
    await c.query("INSERT INTO status_event_scope (tenant_id, event_id, component_id) VALUES ($1,$2,$3)", [p.tenantId, event, mail]);
    await c.query("INSERT INTO status_event_update (tenant_id, event_id, state, body) VALUES ($1,$2,'scheduled','Während der Wartung können E-Mails verzögert zugestellt werden. Es geht keine Nachricht verloren.')", [p.tenantId, event]);
    // Zwei gelöste Störungen für das Archiv, eine davon mit Nachbetrachtung
    const past = async (ago: number, minutes: number, title: string, severity: string, service: string, steps: [state: string, body: string][], review: [cause: string, measures: string] = ["", ""]) => {
      const id = (await c.query("INSERT INTO status_event (tenant_id, kind, title, state, severity, starts_at, ends_at, published, general, cause, measures, review_published) VALUES ($1,'incident',$2,'resolved',$3,$4::timestamptz,$4::timestamptz + make_interval(mins => $5),true,true,$6,$7,$6 <> '') RETURNING id", [p.tenantId, title, severity, at(addDays(today, -ago), 9), minutes, ...review])).rows[0].id;
      await c.query("INSERT INTO status_event_scope (tenant_id, event_id, component_id) VALUES ($1,$2,$3)", [p.tenantId, id, service]);
      for (const [i, [state, text]] of steps.entries()) await c.query("INSERT INTO status_event_update (tenant_id, event_id, state, body, created_at) VALUES ($1,$2,$3,$4,$5::timestamptz + make_interval(mins => $6))", [p.tenantId, id, state, text, at(addDays(today, -ago), 9), i === steps.length - 1 ? minutes : i * 10]);
    };
    await past(47, 95, "E-Mail nicht erreichbar", "major", mail, [["investigating", "Der E-Mail-Dienst ist nicht erreichbar. Wir suchen die Ursache."], ["identified", "Ein voller Datenträger hat den Dienst angehalten. Wir schaffen Platz."], ["resolved", "Der E-Mail-Dienst läuft wieder. Verzögerte Nachrichten wurden zugestellt."]],
      ["Ein Protokoll war unbemerkt gewachsen und hatte den Datenträger gefüllt.", "Protokolle werden jetzt täglich gekürzt. Eine Warnung meldet knappen Speicher zwei Wochen im Voraus."]);
    await past(12, 18, "E-Mails kommen verzögert an", "degraded", mail, [["investigating", "E-Mails kommen zurzeit verspätet an."], ["resolved", "Die Verzögerung ist behoben."]]);

    // Überwachung: alle pausiert, damit die Demodaten nie ein fremdes Ziel abrufen; die Tageswerte sind erfunden
    const watch = async (values: Record<string, unknown>, days: number, bad: Record<number, number>) => {
      const columns = Object.keys(values), id = (await c.query(`INSERT INTO monitor (tenant_id, active, ${columns.join(", ")}) VALUES ($1, false, ${columns.map((_, i) => `$${i + 2}`).join(", ")}) RETURNING id`, [p.tenantId, ...Object.values(values)])).rows[0].id as string;
      await c.query("INSERT INTO monitor_state (tenant_id, monitor_id) VALUES ($1,$2)", [p.tenantId, id]);
      await c.query("INSERT INTO monitor_day (tenant_id, monitor_id, day, measured_seconds, down_seconds) SELECT $1, $2, x.day, 86400, x.down FROM unnest($3::date[], $4::int[]) AS x(day, down)",
        [p.tenantId, id, Array.from({ length: days }, (_, i) => addDays(today, -i - 1)), Array.from({ length: days }, (_, i) => (bad[i + 1] ?? 0) * 60)]);
      for (const [ago, minutes] of Object.entries(bad)) await c.query("INSERT INTO monitor_outage (tenant_id, monitor_id, started_at, ended_at, error) VALUES ($1,$2,$3::timestamptz,$3::timestamptz + make_interval(mins => $4),$5)",
        [p.tenantId, id, at(addDays(today, -Number(ago)), 9), minutes, values.kind === "heartbeat" ? "missed" : "timeout"]);
    };
    await watch({ name: "Webmail", kind: "http", target: "https://webmail.nordlicht.example/", component_id: mail, slow_ms: 2000, show_response: true }, 90, { 12: 18, 47: 95 });
    await watch({ name: "Fernwartung", kind: "tcp", target: "fernwartung.nordlicht.example:443", component_id: remote }, 60, { 30: 7 });
    // Ohne gültiges Geheimnis: Zum Verwenden wird eine neue Adresse erzeugt
    await watch({ name: "Nächtliche Datensicherung", kind: "heartbeat", target: "", token_hash: sha256(newToken()), interval_seconds: 86_400, grace_seconds: 7200, partner_id: bakery }, 90, { 21: 340 });
  });
}
