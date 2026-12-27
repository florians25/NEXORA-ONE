import { describe, expect, it } from "vitest";
import { MAX_ALERTS, parseForeignAlerts } from "../src/index.ts";

// Rümpfe nach den öffentlichen Beschreibungen, siehe docs/module/itsm.md
const alertmanager = (alerts: object[], more: object = {}) => ({
  version: "4", groupKey: '{}:{alertname="InstanceDown"}', truncatedAlerts: 0, status: "firing", receiver: "nexora", groupLabels: { alertname: "InstanceDown" }, commonLabels: {}, commonAnnotations: {}, externalURL: "http://alertmanager:9093", alerts, ...more,
});
const down = { status: "firing", labels: { alertname: "InstanceDown", instance: "server1:9100", job: "node", severity: "critical" }, annotations: { summary: "Server 1 antwortet nicht", description: "Seit fünf Minuten keine Werte" }, startsAt: "2026-03-02T08:00:00.000Z", endsAt: "0001-01-01T00:00:00Z", generatorURL: "http://prometheus:9090/graph", fingerprint: "a3f1c2d4e5b60718" };
// Beispiel aus der Dokumentation von Grafana, gekürzt um die Adressen
const grafana = {
  receiver: "My Super Webhook", status: "firing", orgId: 1, version: "1", groupKey: "{}:{}", truncatedAlerts: 0, title: "[FIRING:2]  (blue)", state: "alerting", message: "**Firing**", externalURL: "https://play.grafana.org/", groupLabels: {}, commonLabels: { team: "blue" }, commonAnnotations: {},
  alerts: [
    { status: "firing", labels: { alertname: "High memory usage", team: "blue", zone: "us-1" }, annotations: { description: "The system has high memory usage", runbook_url: "https://myrunbook.com/runbook/1234", summary: "This alert was triggered for zone us-1" }, startsAt: "2021-10-12T09:51:03.157076+02:00", endsAt: "0001-01-01T00:00:00Z", fingerprint: "c6eadffa33fcdf37", values: { B: 44.23943737541908, C: 1 } },
    { status: "firing", labels: { alertname: "High CPU usage", team: "blue", zone: "eu-1" }, annotations: { description: "The system has high CPU usage", runbook_url: "https://myrunbook.com/runbook/1234", summary: "This alert was triggered for zone eu-1" }, startsAt: "2021-10-12T09:56:03.157076+02:00", endsAt: "0001-01-01T00:00:00Z", fingerprint: "bc97ff14869b13e3", values: { B: 44.23943737541908, C: 1 } },
  ],
};
const kuma = (heartbeat: object | null, monitor: object | null = {}) => ({
  heartbeat: heartbeat && { monitorID: 7, msg: "connect ECONNREFUSED", ping: null, important: true, duration: 60, retries: 0, timezone: "Europe/Berlin", timezoneOffset: "+01:00", localDateTime: "2026-03-02 09:00:00", ...heartbeat },
  monitor: monitor && { id: 7, name: "Webshop", type: "http", url: "https://shop.example.com/start", hostname: null, tags: [{ name: "Kunde", value: "10001", color: "#000" }], ...monitor }, msg: "[Webshop] [🔴 Down] connect ECONNREFUSED",
});

describe("Alertmanager und Grafana", () => {
  it("übersetzt jeden Alarm einzeln", () => {
    const r = parseForeignAlerts("alertmanager", alertmanager([down, { ...down, status: "resolved", fingerprint: "b", labels: { alertname: "Disk", severity: "warning", hostname: "nas", customer: "10001" }, annotations: {} }]))!;
    expect(r.alerts[0]).toEqual({ key: "a3f1c2d4e5b60718", status: "firing", severity: 1, title: "Server 1 antwortet nicht", description: "Seit fünf Minuten keine Werte", device: "server1", customer: "", since: "2026-03-02T08:00:00.000Z" });
    expect(r.alerts[1]).toMatchObject({ key: "b", status: "resolved", severity: 3, title: "Disk", device: "nas", customer: "10001" });
  });
  it("liest das Beispiel aus der Dokumentation von Grafana", () => {
    const r = parseForeignAlerts("grafana", grafana)!;
    expect(r).toMatchObject({ invalid: 0, truncated: 0 });
    expect(r.alerts.map((a) => [a.key, a.title, a.severity])).toEqual([["c6eadffa33fcdf37", "This alert was triggered for zone us-1", 2], ["bc97ff14869b13e3", "This alert was triggered for zone eu-1", 2]]);
  });
  it("kürzt, zählt Unbrauchbares und Abgeschnittenes", () => {
    const long = { ...down, annotations: { summary: "x".repeat(500), description: "a\u0000b" } };
    const r = parseForeignAlerts("alertmanager", alertmanager([long, { status: "firing" }, null as never, { ...down, status: "?" }], { truncatedAlerts: 4 }))!;
    expect(r).toMatchObject({ invalid: 3, truncated: 4 });
    expect(r.alerts[0]).toMatchObject({ title: "x".repeat(200), description: "ab" });
    expect(parseForeignAlerts("alertmanager", alertmanager(Array(MAX_ALERTS + 3).fill(down)))).toMatchObject({ truncated: 3 });
    expect(["2001:db8::1", "[2001:db8::1]:9100"].map((instance) => parseForeignAlerts("alertmanager", alertmanager([{ ...down, labels: { instance, alertname: "x" } }]))!.alerts[0]!.device)).toEqual(["2001:db8::1", "2001:db8::1"]);
    for (const body of [null, [], {}, { alerts: "x" }]) expect(parseForeignAlerts("grafana", body)).toBeNull();
  });
});

describe("Uptime Kuma", () => {
  it("Ausfall und Rückkehr nennen denselben Beginn", () => {
    expect(parseForeignAlerts("uptime_kuma", kuma({ status: 0, time: "2026-03-02 08:00:00.123" }))!.alerts).toEqual([{ key: "monitor:7", status: "firing", severity: 2, title: "Nicht erreichbar: Webshop", description: "connect ECONNREFUSED", device: "shop.example.com", customer: "10001", since: "2026-03-02 08:00:00.123" }]);
    expect(parseForeignAlerts("uptime_kuma", kuma({ status: 1, time: "2026-03-02 08:09:00.000", lastDownTime: "2026-03-02 08:00:00.123" }, { hostname: "10.1.2.3", url: "https://", tags: [] }))!.alerts[0]).toMatchObject({ status: "resolved", device: "10.1.2.3", customer: "", since: "2026-03-02 08:00:00.123" });
  });
  it("Probe, Wartung und Fremdes lösen nichts aus", () => {
    expect(parseForeignAlerts("uptime_kuma", { heartbeat: null, monitor: null, msg: "Testing" })).toEqual({ alerts: [], invalid: 0, truncated: 0 });
    expect(parseForeignAlerts("uptime_kuma", kuma({ status: 3 }))!.alerts).toEqual([]);
    expect(parseForeignAlerts("uptime_kuma", kuma({ status: 0 }, { id: null }))).toMatchObject({ alerts: [], invalid: 1 });
    for (const body of [{}, { msg: "x" }, kuma({ status: 9 }), alertmanager([down])]) expect(parseForeignAlerts("uptime_kuma", body)).toBeNull();
  });
});
