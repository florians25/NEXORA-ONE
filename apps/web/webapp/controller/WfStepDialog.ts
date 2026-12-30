import MessageStrip from "sap/m/MessageStrip";
import { enumOptions, orNull } from "../service/itsmTools";
import { ConditionEditor } from "../service/conditionEditor";
import type { Catalog, CatalogObject, Definition, Step } from "../service/workflowTools";
import type BaseController from "./BaseController";
import { type Field, openRecord, type Option, type Values } from "./RecordDialog";

const NONE = { key: "", text: "–" };
const number = (value: unknown) => (value === "" || value === undefined || value === null ? null : Number(value));

/** Dialog zum Bearbeiten eines Schritts. Schreibt nur in `step`; gespeichert und geprüft wird auf dem Server. */
export async function editStep(owner: BaseController, catalog: Catalog, object: CatalogObject, step: Step, readonly: boolean): Promise<boolean> {
	const t = (key: string) => owner.text(key), lists = catalog.lists, c = step.config, on = (expr: string) => `\${r>/${expr}}`;
	const optional = (list: Option[]) => [NONE, ...list];
	const recipients: Option[] = [
		...["assignee", "creator", "manager", "queue"].filter((k) => (k !== "queue" || object.key === "ticket") && (k !== "assignee" || object.fields.some((f) => f.key === "assignee"))).map((k) => ({ key: k, text: t(`wf.to.${k}`) })),
		...lists.role.map((r) => ({ key: `role:${r.key}`, text: `${t("wf.role")}: ${owner.formatter.roleName.call(owner, r.text)}` })), ...lists.user.map((u) => ({ key: `user:${u.key}`, text: u.text }))
	];
	const levels = (prefix: string) => enumOptions(owner, prefix, [1, 2, 3]);
	const time = (name: string, label: string, more: Partial<Field> = {}): Field[] => [{ name, label, type: "number", ...more }, { name: `${name}Unit`, label: "wf.unit", type: "select", options: enumOptions(owner, "wf.unit.", ["1", "60", "1440"]), ...(more.visible ? { visible: more.visible } : {}) }];
	const fields: Record<string, () => Field[]> = {
		branch: () => [], end: () => [],
		wait: () => [
			{ name: "mode", label: "wf.waitFor", type: "select", options: enumOptions(owner, "wf.wait.", ["duration", "field"]) }, { name: "field", label: "wf.field", type: "select", options: object.fields.filter((f) => ["date", "datetime"].includes(f.type)).map((f) => ({ key: f.key, text: f.label })), visible: `${on("mode")} === 'field'` },
			...time("minutes", "wf.duration"), { name: "sign", label: "wf.moment", type: "select", options: enumOptions(owner, "wf.sign.", ["before", "after"]), visible: `${on("mode")} === 'field'` }
		],
		approval: () => [{ name: "policyId", label: "wf.policy", type: "select", required: true, options: lists.policy }, { name: "title", label: "wf.question", required: true, maxLength: 300 }],
		task: () => [{ name: "title", label: "wf.taskTitle", required: true }, { name: "assign", label: "assignee", type: "select", options: enumOptions(owner, "wf.assign.", ["none", ...(object.fields.some((f) => f.key === "assignee") ? ["assignee"] : []), "user"]) }, { name: "userId", label: "wf.person", type: "select", options: lists.user, visible: `${on("assign")} === 'user'` }, ...time("minutes", "wf.dueAfter")],
		ticket: () => [
			{ name: "type", group: "mc.g.ticket", label: "wf.type", type: "select", options: enumOptions(owner, "ticketType.", ["incident", "request", "material"]) }, { name: "title", label: "ticketTitle", required: true }, { name: "description", label: "description", type: "area", required: true, maxLength: 5000 }, { name: "impact", group: "mc.g.classification", label: "impact", type: "select", options: levels("impact.") },
			{ name: "urgency", label: "urgency", type: "select", options: levels("urgency.") }, { name: "categoryId", label: "category", type: "select", options: optional(lists.category) }, { name: "queueId", label: "itm.queue", type: "select", options: optional(lists.queue) }, { name: "userId", label: "assignee", type: "select", options: optional(lists.user) }
		],
		update: () => [
			{ name: "status", label: "status", type: "select", options: optional(enumOptions(owner, "ticketStatus.", ["in_progress", "waiting"])) }, { name: "waitReason", label: "waitReason", type: "select", options: enumOptions(owner, "waitReason.", ["customer", "supplier", "appointment"]), visible: `${on("status")} === 'waiting'` },
			{ name: "queueId", label: "itm.queue", type: "select", options: optional(lists.queue) }, { name: "userId", label: "assignee", type: "select", options: optional(lists.user) }, { name: "impact", label: "impact", type: "select", options: optional(levels("impact.")) }, { name: "urgency", label: "urgency", type: "select", options: optional(levels("urgency.")) },
			{ name: "tagId", label: "wf.addTag", type: "select", options: optional(lists.tag) }
		],
		note: () => [{ name: "audience", label: "wf.audience", type: "select", options: enumOptions(owner, "wf.audience.", ["staff", "customer"]) }, { name: "text", label: "wf.text", type: "area", required: true, maxLength: 5000 }],
		notify: () => [{ name: "text", label: "wf.text", required: true }, { name: "to", label: "wf.recipients", type: "multi", options: recipients, required: true }],
		email: () => [
			...(object.key === "ticket" ? [{ name: "audience", label: "wf.audience", type: "select" as const, options: enumOptions(owner, "wf.audience.", ["staff", "customer"]) }] : []), { name: "to", label: "wf.recipients", type: "multi", options: recipients, visible: `${on("audience")} !== 'customer'` },
			{ name: "subject", label: "wf.subject", required: true }, { name: "text", label: "wf.text", type: "area", required: true, maxLength: 5000 }
		],
		webhook: () => [{ name: "endpointId", label: "wf.endpoint", type: "select", required: true, options: lists.endpoint }, { name: "fields", label: "wf.sentFields", type: "multi", options: object.fields.map((f) => ({ key: f.key, text: f.label })) }]
	};
	const minutes = Math.abs(Number((step.kind === "wait" ? (c.mode === "field" ? c.offset : c.minutes) : c.dueMinutes) ?? 0)), unit = !minutes ? 60 : minutes % 1440 === 0 ? 1440 : minutes % 60 === 0 ? 60 : 1;
	const data: Values = {
		mode: "duration", assign: "none", type: "incident", audience: "staff", waitReason: "customer", status: "", queueId: "", userId: "", tagId: "", categoryId: "", policyId: "", endpointId: "", field: "", title: "", text: "", subject: "", description: "", ...(step.kind === "ticket" ? { impact: "2", urgency: "2" } : { impact: "", urgency: "" }),
		...Object.fromEntries(Object.entries(c).filter(([, v]) => v !== null)), stepName: step.name ?? "", minutes: minutes ? String(minutes / unit) : "", minutesUnit: String(unit), sign: Number(c.offset ?? 0) < 0 ? "before" : "after",
		fields: c.fields ?? [], to: ((c.recipients ?? []) as { type: string; id?: string }[]).map((r) => (r.id ? `${r.type}:${r.id}` : r.type))
	};
	const condition = step.kind === "branch" ? new ConditionEditor(owner, catalog, object, step.when ?? null) : null;
	const texts = ["approval", "task", "ticket", "note", "notify", "email"].includes(step.kind);
	return openRecord(owner, {
		title: t(`wf.kind.${step.kind}`), data, saveText: t(readonly ? "close" : "wf.apply"), wide: step.kind === "branch",
		fields: [{ name: "stepName", label: "wf.stepName", maxLength: 100, hint: "wf.stepNameHint" }, ...fields[step.kind]()],
		extra: [...(condition ? [condition.content] : []), ...(texts ? [new MessageStrip({ type: "Information", showIcon: true, text: `${t("wf.placeholders")} ${object.fields.map((f) => `\\{\\{${f.key}\\}\\}`).join(" ")}` }).addStyleClass("sapUiSmallMarginTop")] : [])],
		save: async (d) => {
			if (readonly) return;
			const total = d.minutes === "" ? null : Math.round(Number(String(d.minutes).replace(",", ".")) * Number(d.minutesUnit)), pick = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, d[k]]).filter(([, v]) => v !== "" && v !== undefined && v !== null));
			const to = (d.to as string[]).map((k) => { const [type, id] = k.split(":"); return id ? { type, id } : { type }; });
			step.name = String(d.stepName ?? "").trim();
			if (condition) step.when = condition.value();
			step.config = {
				branch: () => ({}), end: () => ({}),
				wait: () => (d.mode === "field" ? { mode: "field", field: d.field, offset: (d.sign === "before" ? -1 : 1) * (total ?? 0) } : { mode: "duration", minutes: total }),
				approval: () => pick("policyId", "title"), task: () => ({ ...pick("title", "assign"), ...(d.assign === "user" ? pick("userId") : {}), dueMinutes: number(total) }), ticket: () => pick("type", "title", "description", "impact", "urgency", "categoryId", "queueId", "userId"),
				update: () => ({ ...pick("status", "queueId", "userId", "impact", "urgency", "tagId"), ...(d.status === "waiting" ? pick("waitReason") : {}) }), note: () => pick("audience", "text"), notify: () => ({ ...pick("text"), recipients: to }),
				email: () => ({ ...pick("audience", "subject", "text"), ...(d.audience === "customer" ? {} : { recipients: to }) }), webhook: () => pick("endpointId", "fields")
			}[step.kind]!() as Record<string, unknown>;
			return Promise.resolve();
		}
	});
}

/** Auslöser und Datensatzart. Ein Wechsel der Art leert Bedingung und Schritte nicht; die Prüfung nennt, was nicht mehr passt. */
export async function editTrigger(owner: BaseController, catalog: Catalog, d: Definition): Promise<boolean> {
	const events = (object: string) => (catalog.objects.find((o) => o.key === object)?.events ?? []).map((e) => ({ key: e.key, text: e.label })), schedule = "${r>/kind} === 'schedule'";
	return openRecord(owner, {
		title: owner.text("wf.trigger"), saveText: owner.text("wf.apply"),
		data: { object: d.object, kind: d.trigger.kind, event: d.trigger.event ?? events(d.object)[0]?.key ?? "", every: d.trigger.every ?? "day", time: d.trigger.time ?? "07:17", day: String(d.trigger.day ?? 1), repeat: d.trigger.repeat ?? "once" },
		fields: [
			{ name: "object", label: "wf.object", type: "select", options: catalog.objects.map((o) => ({ key: o.key, text: o.label })) }, { name: "kind", label: "wf.starts", type: "select", options: enumOptions(owner, "wf.trigger.", ["event", "schedule", "manual"]) },
			{ name: "event", label: "wf.event", type: "select", options: events(d.object), visible: "${r>/kind} === 'event'" }, { name: "every", label: "wf.every", type: "select", options: enumOptions(owner, "wf.every.", ["day", "week", "month"]), visible: schedule },
			{ name: "day", label: "wf.dayNumber", type: "number", hint: "wf.dayHint", visible: `${schedule} && \${r>/every} !== 'day'` }, { name: "time", label: "wf.time", maxLength: 5, hint: "wf.timeHint", visible: schedule },
			{ name: "repeat", label: "wf.repeat", type: "select", options: enumOptions(owner, "wf.repeat.", ["once", "always"]), visible: schedule }
		],
		changed: (name, model) => {
			if (name !== "object") return;
			const list = events(model.getProperty("/object") as string);
			model.setProperty("/options/event", list);
			model.setProperty("/event", list[0]?.key ?? "");
		},
		save: async (v) => {
			d.object = v.object as string;
			d.trigger = v.kind === "event" ? { kind: "event", event: orNull(v.event) as string } : v.kind === "manual" ? { kind: "manual" } : { kind: "schedule", every: v.every as string, time: v.time as string, repeat: v.repeat as string, ...(v.every === "day" ? {} : { day: Number(v.day) }) };
			return Promise.resolve();
		}
	});
}
