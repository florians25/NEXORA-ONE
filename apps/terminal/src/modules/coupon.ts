import type { App, Field } from "../app.ts";
import { amount, day, money, str, word } from "../format.ts";
import { openList } from "../list.ts";
import { openRecord, type RecordAction, type RecordView } from "../record.ts";
import { S, type Style } from "../screen.ts";
import { bonTarget, printReceipt } from "./bonprint.ts";
import { ask, ifMatch, step } from "./common.ts";

// Werbetexte und Coupons auf dem Kassenbon: pflegen, einzeln ausgeben, auswerten. Wert und Bedingungen prüft der Server.

const C = "/api/v1/cash", P = `${C}/coupons`;
export interface Coupon {
  id: string; kind: "advert" | "coupon"; title: string; text: string; percent: string | null; amount: string | null; minimum: string; groupId: string | null; group: string; excludesReduced: boolean; singleUse: boolean; code: string | null; validDays: number | null; validTo: string | null;
  printFrom: string | null; printTo: string | null; printMinimum: string; status: string; state: string; fixed: boolean; printed: number; used: number; granted: string; revenue: string; createdBy: string; version: number;
}
interface Group { id: string; name: string; children?: Group[] }
const STATE: Record<string, string> = { active: "Läuft", planned: "Geplant", ended: "Beendet", blocked: "Gesperrt" }, TONE: Record<string, Style> = { active: S.good, blocked: S.bad };
const KIND: Record<string, string> = { advert: "Werbetext", coupon: "Coupon" };
const dot = (v: unknown) => str(v).replace(",", "."), worth = (a: Coupon) => (a.percent ? `${amount(a.percent)} %` : a.amount ? `${money(a.amount)} EUR` : "");
const span = (a: Coupon) => (a.printFrom ? `${day(a.printFrom)} bis ${day(a.printTo)}` : "nicht auf Bons");

const fields = (groups: Group[], a?: Coupon): Field[] => {
  const coupon = (v: Record<string, unknown>) => v.kind === "coupon", open = !a?.fixed, one = (v: Record<string, unknown>) => coupon(v) && v.use !== "shared", shared = (v: Record<string, unknown>) => coupon(v) && v.use === "shared";
  return [
    ...(a ? [] : [{ key: "kind", label: "Art", kind: "select" as const, required: true, value: "coupon", options: [{ id: "coupon", name: "Coupon mit Nachlass" }, { id: "advert", name: "Werbetext" }] }]),
    { key: "title", label: "Überschrift", required: true, max: 60, value: a?.title }, { key: "text", label: "Text", kind: "long", max: 500, value: a?.text, help: "Steht unter der Überschrift" },
    ...(open ? [
      { key: "off", label: "Nachlass", required: true, max: 12, value: a ? (a.percent ? `${amount(a.percent)}%` : amount(a.amount)) : "", when: coupon, help: "10% oder 5 für 5 EUR" },
      { key: "minimum", label: "Mindesteinkauf EUR", kind: "number" as const, value: a && Number(a.minimum) ? amount(a.minimum) : "", when: coupon, help: "Mindestens so hoch wie ein Nachlass in EUR" },
      { key: "groupId", label: "Warengruppe", kind: "select" as const, value: a?.groupId ?? "", options: [{ id: "", name: "Alle Ladenartikel" }, ...groups], when: coupon },
      { key: "excludesReduced", label: "Nicht auf Aktionsware", kind: "check" as const, value: a?.excludesReduced ?? false, when: coupon },
      { key: "use", label: "Einlösen", kind: "select" as const, required: true, value: a && !a.singleUse ? "shared" : "single", options: [{ id: "single", name: "Einmal je Bon, eigener Code" }, { id: "shared", name: "Beliebig oft, gemeinsamer Code" }], when: coupon },
      { key: "code", label: "Gemeinsamer Code", required: true, max: 16, value: a?.code ?? "", when: shared, help: "Etwa SOMMER10" }, { key: "validDays", label: "Gültig Tage", kind: "number" as const, required: true, value: String(a?.validDays ?? 60), when: one, help: "Ab dem Tag, an dem er gedruckt wird" },
    ] : []),
    ...(open || a?.validTo ? [{ key: "validTo", label: "Gültig bis", kind: "date" as const, required: true, value: a?.validTo, when: (v: Record<string, unknown>) => (a && !open ? true : shared(v)) }] : []),
    { key: "printFrom", label: "Auf Bons von", kind: "date", value: a?.printFrom, help: "Leer: nur einzeln ausgeben" }, { key: "printTo", label: "Auf Bons bis", kind: "date", value: a?.printTo },
    { key: "printMinimum", label: "Nur Bons ab EUR", kind: "number", value: a && Number(a.printMinimum) ? amount(a.printMinimum) : "", help: "Leer: auf jedem Verkaufsbon" },
  ];
};
const bodyOf = (v: Record<string, unknown>, a?: Coupon) => {
  const kind = a?.kind ?? str(v.kind), base = { ...(a ? {} : { kind }), title: v.title, text: str(v.text), printFrom: v.printFrom || null, printTo: v.printTo || null, printMinimum: dot(v.printMinimum) || "0" };
  if (kind !== "coupon") return base;
  if (a?.fixed) return { ...base, ...(a.validTo ? { validTo: v.validTo } : {}) };
  const off = dot(v.off).replace(/\s/g, "").replace(/€|EUR$/i, ""), share = v.use === "shared";
  return { ...base, percent: off.endsWith("%") ? off.slice(0, -1) : null, amount: off.endsWith("%") ? null : off, minimum: dot(v.minimum) || "0", groupId: v.groupId || null, excludesReduced: Boolean(v.excludesReduced), singleUse: !share, code: share ? str(v.code) : null, validDays: share ? null : Number(v.validDays), validTo: share ? v.validTo : null };
};
const groupsOf = async (app: App) => (await app.api.get<{ value: Group[] }>(`${C}/product-groups`)).value.flatMap((g) => [{ id: g.id, name: g.name }, ...(g.children ?? []).map((u) => ({ id: u.id, name: `${g.name} / ${u.name}` }))]);
/** Werbetext oder Coupon ohne die Felder der anderen Art */
const formOf = (groups: Group[], a?: Coupon) => fields(groups, a).filter((f) => !a || a.kind === "coupon" || !f.when).map((f) => (a && f.when ? { ...f, when: (v: Record<string, unknown>) => f.when!({ ...v, kind: a.kind }) } : f));

async function card(app: App, id: string): Promise<void> {
  await openRecord(app, async () => {
    const a = await app.api.get<Coupon>(`${P}/${id}`), manage = app.api.may("cash.manage"), coupon = a.kind === "coupon", at = ifMatch(a.version);
    const status = (view: RecordView, to: string, done: string) => step(app, view, done, () => app.api.call("POST", `${P}/${id}/status`, { status: to }, at));
    const actions: RecordAction[] = !manage ? [] : [
      ...(coupon && a.status === "active" ? [{ key: "f2", label: "Einzeln drucken", run: async (v: RecordView) => {
        if (!bonTarget()) return app.say("Es ist kein Bondrucker eingerichtet (Kasse, F12, Bondrucker).", "bad");
        if (!(await app.confirm("Einen Coupon ohne Einkauf ausgeben?", "Drucken"))) return;
        const made = await app.run(() => app.api.call<{ id: string }>("POST", `${P}/${id}/hand-out`));
        if (made) { await printReceipt(app, made.id, false, false, `${C}/coupon-prints`); await v.refresh(app); }
      } }] : []),
      { key: "f6", label: "Bearbeiten", run: async (v: RecordView) => { const groups = await app.run(() => groupsOf(app)); if (groups) await ask(app, v, `${word(KIND, a.kind)} bearbeiten`, formOf(groups, a), "Gespeichert.", (x) => app.api.call("PATCH", `${P}/${id}`, bodyOf(x, a), at)); } },
      a.status === "active" ? { key: "f8", label: "Druck beenden", run: async (v: RecordView) => { if (await app.confirm(coupon ? "Nicht mehr drucken? Ausgegebene Coupons gelten weiter." : "Nicht mehr drucken?", "Beenden")) await status(v, "ended", "Wird nicht mehr gedruckt."); } } : { key: "f8", label: "Wieder einschalten", run: (v: RecordView) => status(v, "active", "Eingeschaltet.") },
    ];
    return {
      title: `${word(KIND, a.kind)} ${a.title}`.slice(0, 60), status: { text: word(STATE, a.state), ...(TONE[a.state] ? { tone: TONE[a.state]! } : {}) },
      tabs: [{ name: word(KIND, a.kind), blocks: [
        { panels: [
          ...(coupon ? [{ title: "Nachlass", facts: [["Wert", worth(a), S.strong], ["Mindesteinkauf", Number(a.minimum) ? `${money(a.minimum)} EUR` : "ohne"], ["Gilt für", a.group || "alle Ladenartikel"], ["Aktionsware", a.excludesReduced ? "ausgenommen" : "eingeschlossen"], ["Einlösen", a.singleUse ? "einmal je Coupon" : "beliebig oft"], ...(a.code ? [["Code", a.code, S.strong]] : []), ["Gültig", a.validTo ? `bis ${day(a.validTo)}` : `${a.validDays} Tage ab Druck`]] as [string, string, Style?][] }] : []),
          { title: "Druck", facts: [["Auf Bons", span(a)], ["Ab Einkauf", Number(a.printMinimum) ? `${money(a.printMinimum)} EUR` : "jedem"], ["Gedruckt", String(a.printed)], ["Angelegt von", a.createdBy]] },
          ...(coupon ? [{ title: "Ergebnis", facts: [["Eingelöst", String(a.used)], ["Nachlass EUR", money(a.granted)], ["Umsatz EUR", money(a.revenue), S.strong]] as [string, string, Style?][] }] : []),
        ] }, { text: "" }, { text: a.title, tone: S.strong }, ...a.text.split("\n").filter(Boolean).map((text) => ({ text })),
      ] }],
      actions, more: manage ? [
        ...(coupon && a.status !== "blocked" ? [{ label: "Sperren, auch ausgegebene", run: async (v: RecordView) => { if (await app.confirm("Sperren? Auch schon ausgegebene Coupons nimmt die Kasse dann nicht mehr an.", "Sperren", true)) await status(v, "blocked", "Gesperrt."); } }] : []),
        ...(a.fixed ? [] : [{ label: "Löschen", run: async (v: RecordView) => { if (await app.confirm(`„${a.title}“ löschen?`, "Löschen", true) && await step(app, null, "Gelöscht.", () => app.api.call("DELETE", `${P}/${id}`, undefined, at))) app.close(v); } }]),
      ] : [],
    };
  });
}
/** Unter dem Bon oder nach dem Schnitt als eigener Zettel; gilt je Kasse */
async function placing(app: App) {
  const list = await app.run(() => app.api.get<{ value: { id: string; code: string; name: string; active: boolean; couponCut: boolean; version: number }[] }>(`${C}/registers`)), all = list?.value.filter((r) => r.active) ?? [];
  const r = all.length < 2 ? all[0] : await app.choose("Kasse", all.map((x) => ({ label: `${x.code}  ${x.name}`, hint: x.couponCut ? "einzelner Zettel" : "unter dem Bon", value: x })));
  if (!r) return;
  const cut = await app.choose(`Coupons an Kasse ${r.code}`, [{ label: "Direkt unter dem Bon", value: "no" }, { label: "Einzelner Zettel, Schnitt nach dem Bon", value: "yes" }], `Jetzt: ${r.couponCut ? "einzelner Zettel" : "unter dem Bon"}`);
  if (cut) await app.run(() => app.api.call("PATCH", `${C}/registers/${r.id}`, { couponCut: cut === "yes" }, ifMatch(r.version)), cut === "yes" ? "Coupons kommen als einzelner Zettel." : "Coupons stehen unter dem Bon.");
}
export async function coupons(app: App, q = ""): Promise<void> {
  await openList<Coupon>(app, {
    title: "Coupons und Werbetexte", search: q, filters: [{ id: "", name: "Alle" }, { id: "active", name: "Läuft" }, { id: "planned", name: "Geplant" }, { id: "ended", name: "Beendet" }, { id: "blocked", name: "Gesperrt" }], filter: "", empty: "Noch keine Coupons oder Werbetexte.", open: (r) => card(app, r.id),
    load: async (text, skip, status) => { const r = await app.api.get<{ value: Coupon[]; more: boolean }>(`${P}?${new URLSearchParams({ ...(text ? { q: text } : {}), ...(status ? { status } : {}), skip: String(skip) }).toString()}`); return { rows: r.value, count: skip + r.value.length + (r.more ? 1 : 0) }; },
    columns: [{ title: "Überschrift", width: 3, grow: true, get: (r) => r.title }, { title: "Art", width: 9, get: (r) => word(KIND, r.kind) }, { title: "Wert", width: 11, right: true, get: worth }, { title: "Auf Bons bis", width: 12, get: (r) => (r.printTo ? day(r.printTo) : "-") }, { title: "Gedruckt", width: 8, right: true, get: (r) => String(r.printed) }, { title: "Eingelöst", width: 9, right: true, get: (r) => (r.kind === "coupon" ? String(r.used) : "") }, { title: "Status", width: 8, get: (r) => word(STATE, r.state), tone: (r) => TONE[r.state] ?? S.dim }],
    actions: app.api.may("cash.manage") ? [{ key: "f2", label: "Neu", free: true, run: async (_r, view) => {
      const groups = await app.run(() => groupsOf(app));
      if (!groups) return;
      const made = await app.form("Coupon oder Werbetext", formOf(groups), (x) => app.api.call<Coupon>("POST", P, bodyOf(x)), "Anlegen");
      if (made) { await card(app, made.id); await view.load(app, true); }
    } }, { key: "f8", label: "Unter Bon / einzeln", free: true, run: () => placing(app) }] : [],
  });
}
/** Am Tresen: Was ist dieser Coupon wert, gilt er noch? */
export async function couponInfo(app: App, code: string): Promise<void> {
  const x = await app.run(() => app.api.call<{ title: string; value: string; terms: string[]; validTo: string; problem: string | null; receipt: string | null; hint: string }>("POST", `${P}/lookup`, { code }));
  if (x) await app.message(`Coupon ${x.hint}`, [`${x.value}: ${x.title}`, ...x.terms, `Gültig bis ${day(x.validTo)}`, "", x.problem ? `${PROBLEM[x.problem] ?? "Gilt nicht"}${x.receipt ? `, Beleg ${x.receipt}` : ""}.` : "Gültig. Nach der Ware scannen, dann zieht die Kasse ihn ab."].join("\n"));
}
export const PROBLEM: Record<string, string> = { CASH_COUPON_MINIMUM: "Mindesteinkauf fehlt", CASH_COUPON_SCOPE: "Keine passende Ware", CASH_COUPON_USED: "Schon eingelöst", CASH_COUPON_EXPIRED: "Abgelaufen", CASH_COUPON_BLOCKED: "Gesperrt", CASH_COUPON_VOIDED: "Einkauf storniert" };
/** Einmalcode vom Bon; gemeinsame Codes wie SOMMER10 erkennt erst der Server */
export const isCoupon = (code: string) => /^97\d{14}$/.test(code.replace(/[\s-]/g, ""));
