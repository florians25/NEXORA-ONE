// Kennzahlen dieses Prozesses im Prometheus-Textformat. Beschriftungen stammen nur aus dem Code (Routenmuster, Entitäten, Aufgabenarten),
// nie aus Anfragen: keine Kennungen, keine Personen, begrenzte Zahl von Reihen.

type Labels = Record<string, string | number>;
const escape = (v: string | number) => String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
const labelText = (labels: Labels) => Object.entries(labels).map(([k, v]) => `${k}="${escape(v)}"`).join(",");
const series = (name: string, labels: string, value: number) => `${name}${labels ? `{${labels}}` : ""} ${value}`;
export type Sample = [labels: Labels, value: number];

/** Ein Messwert, der erst beim Abruf ermittelt wird. */
export const metric = (name: string, type: "counter" | "gauge", help: string, samples: Sample[]) =>
  (samples.length ? [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...samples.map(([l, v]) => series(name, labelText(l), v))] : []);

export class Counter {
  private values = new Map<string, number>();
  private name: string;
  private help: string;
  constructor(name: string, help: string) { this.name = name; this.help = help; }
  add(labels: Labels = {}, by = 1) { const key = labelText(labels); this.values.set(key, (this.values.get(key) ?? 0) + by); }
  lines() { return [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`, ...[...this.values].map(([l, v]) => series(this.name, l, v))]; }
}

const BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
export class Histogram {
  private values = new Map<string, { counts: number[]; sum: number; count: number }>();
  private name: string;
  private help: string;
  constructor(name: string, help: string) { this.name = name; this.help = help; }
  observe(labels: Labels, ms: number) {
    const key = labelText(labels), seconds = ms / 1000;
    let v = this.values.get(key);
    if (!v) this.values.set(key, v = { counts: BUCKETS.map(() => 0), sum: 0, count: 0 });
    BUCKETS.forEach((limit, i) => { if (seconds <= limit) v.counts[i]!++; });
    v.sum += seconds; v.count++;
  }
  lines() {
    const out = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const [l, v] of this.values) {
      const with_ = (le: string | number) => `${l ? `${l},` : ""}le="${le}"`;
      BUCKETS.forEach((limit, i) => out.push(series(`${this.name}_bucket`, with_(limit), v.counts[i]!)));
      out.push(series(`${this.name}_bucket`, with_("+Inf"), v.count), series(`${this.name}_sum`, l, Number(v.sum.toFixed(6))), series(`${this.name}_count`, l, v.count));
    }
    return out;
  }
}

export const httpRequests = new Counter("nexora_http_requests_total", "Beantwortete Anfragen je Methode, Routenmuster und Status");
export const httpDuration = new Histogram("nexora_http_request_duration_seconds", "Dauer der Anfragen je Methode und Routenmuster");
export const odataDuration = new Histogram("nexora_odata_operation_duration_seconds", "Dauer der OData-Zugriffe je Entität, auch innerhalb von Batch-Anfragen");
export const queryDuration = new Histogram("nexora_db_query_duration_seconds", "Dauer der Datenbankabfragen einschließlich Wartezeit auf Sperren");
export const jobDuration = new Histogram("nexora_job_duration_seconds", "Dauer der Hintergrundaufgaben je Art");
export const jobRuns = new Counter("nexora_job_runs_total", "Läufe von Hintergrundaufgaben je Art und Ergebnis (done, retry, failed)");
export const recorded = [httpRequests, httpDuration, odataDuration, queryDuration, jobDuration, jobRuns];
