import { parseAlert, type AlertInput } from "./itsm.ts";

// Meldungen fremder Überwachungssysteme in das eigene Format übersetzen. Quellen je Format: docs/module/itsm.md.

/** `nexora` ist das eigene, signierte Format; die übrigen Systeme können nicht so signieren */
export const EVENT_FORMATS = ["nexora", "alertmanager", "grafana", "uptime_kuma"] as const;
export type EventFormat = (typeof EVENT_FORMATS)[number];
/** Mehr Alarme verarbeitet eine Anfrage nicht; der Rest wird als abgeschnitten gemeldet */
export const MAX_ALERTS = 200;

/** `since` ist der Beginn der Störung: Alarm und Entwarnung derselben Störung nennen denselben */
export type ForeignAlert = AlertInput & { since: string };
export interface ForeignMessage { alerts: ForeignAlert[]; invalid: number; truncated: number }

type Data = Record<string, unknown>;
const object = (v: unknown): Data => (typeof v === "object" && v !== null && !Array.isArray(v) ? v as Data : {});
const text = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const first = (from: Data, ...names: string[]) => names.map((n) => text(from[n]).trim()).find(Boolean) ?? "";

const SEVERITIES: Record<string, string> = {
  critical: "critical", page: "critical", disaster: "critical", emergency: "critical", high: "high", error: "high", major: "high", warning: "medium", warn: "medium", medium: "medium", average: "medium", minor: "medium", low: "low", info: "low", information: "low", none: "low",
};
/** Rechnername ohne Anschluss: "server1:9100", "[::1]:9100" */
const hostOf = (value: string) => /^\[(.+)\](?::\d+)?$/.exec(value)?.[1] ?? value.replace(/^([^:]+):\d+$/, "$1");

/** Zu lange Angaben kürzen statt die Störung zu verwerfen; alles Weitere prüft die Regel des eigenen Formats */
function translate(a: { key: string; status: string; severity: string; title: string; description: string; device: string; customer: string; since: string }): ForeignAlert | null {
  const { since, ...own } = a;
  const { alert } = parseAlert({ ...own, title: own.title.slice(0, 200), description: own.description.slice(0, 5000), device: own.device.slice(0, 200), customer: own.customer.slice(0, 50) });
  return alert && { ...alert, since: since.slice(0, 50) };
}

/** Alertmanager (Fassung 4) und Grafana senden dieselbe Liste `alerts`, je Alarm mit Fingerabdruck. */
function labelled(body: Data): ForeignMessage | null {
  if (!Array.isArray(body.alerts)) return null;
  const read = body.alerts.slice(0, MAX_ALERTS).map((entry) => {
    const a = object(entry), labels = object(a.labels), notes = object(a.annotations);
    return translate({
      key: text(a.fingerprint), status: text(a.status), severity: SEVERITIES[text(labels.severity).toLowerCase()] ?? "high", title: first(notes, "summary", "title") || text(labels.alertname),
      description: first(notes, "description", "message"), device: hostOf(first(labels, "hostname", "host", "nodename", "instance")), customer: text(labels.customer), since: text(a.startsAt),
    });
  });
  const alerts = read.filter((a) => a !== null);
  return { alerts, invalid: read.length - alerts.length, truncated: body.alerts.length - read.length + (Number(body.truncatedAlerts) || 0) };
}

/** Uptime Kuma meldet je Monitor; Probenachrichten und Hinweise auf Zertifikate kommen ohne Monitor. */
function uptimeKuma(body: Data): ForeignMessage | null {
  if (typeof body.msg !== "string" || !("monitor" in body) || !("heartbeat" in body)) return null;
  const monitor = object(body.monitor), beat = object(body.heartbeat), nothing = { alerts: [], invalid: 0, truncated: 0 };
  if (body.monitor === null || body.heartbeat === null || beat.status === 2 || beat.status === 3) return nothing;
  if (beat.status !== 0 && beat.status !== 1) return null;
  const id = text(monitor.id), name = text(monitor.name) || id, down = beat.status === 0;
  let host = "";
  try { host = new URL(text(monitor.url)).hostname; } catch { /* Monitor ohne Adresse */ }
  const customer = (Array.isArray(monitor.tags) ? monitor.tags : []).map(object).find((t) => ["kunde", "customer"].includes(text(t.name).toLowerCase()));
  const alert = translate({
    key: id && `monitor:${id}`, status: down ? "firing" : "resolved", severity: "high", title: `Nicht erreichbar: ${name}`, description: text(beat.msg),
    device: text(monitor.hostname) || host || name, customer: text(customer?.value), since: text(down ? beat.time : beat.lastDownTime),
  });
  return alert ? { ...nothing, alerts: [alert] } : { ...nothing, invalid: 1 };
}

/** null: Der Rumpf hat nicht den Aufbau dieses Formats. */
export const parseForeignAlerts = (format: Exclude<EventFormat, "nexora">, body: unknown): ForeignMessage | null => (format === "uptime_kuma" ? uptimeKuma(object(body)) : labelled(object(body)));
