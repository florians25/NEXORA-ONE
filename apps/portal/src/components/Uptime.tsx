import { uptimeLevel, uptimePercent } from "nexora/ui/model/uptime";
import { dateTime, day } from "../lib/format";
import { t } from "../lib/i18n";
import Localization from "../lib/localization";

type Percent = number | null;
/** `percent` gilt für 90 Tage */
export interface UptimeData { percent: Percent; percentDay: Percent; percentWeek: Percent; percentMonth: Percent; days: { day: string; percent: Percent }[] }
const text = (value: Percent) => (value === null ? t("por.uptime.unmeasured") : uptimePercent(value, Localization.getLanguage()));

/** Verfügbarkeit der letzten 90 Tage: Höhe und Farbe sagen dasselbe, Tage mit Ausfall stehen zusätzlich als Text darunter. */
export function Uptime({ data, name }: { data: UptimeData; name: string }) {
  const bad = data.days.filter((d) => d.percent !== null && d.percent < 100).reverse();
  return <div className="nx-uptime">
    <div className="nx-uptime-bars" role="img" aria-label={t(data.percent === null ? "por.uptime.labelNone" : "por.uptime.label", [name, text(data.percent), String(bad.length)])}>
      {data.days.map((d) => <span key={d.day} className={`nx-uptime-${uptimeLevel(d.percent)}`} title={`${day(d.day)}: ${text(d.percent)}`}/>)}
    </div>
    <div className="nx-uptime-axis" aria-hidden="true"><span>{t("por.uptime.ago")}</span><span>{t("por.uptime.today")}</span></div>
    <dl className="nx-periods">{([["day", data.percentDay], ["week", data.percentWeek], ["month", data.percentMonth], ["quarter", data.percent]] as const).map(([key, value]) => <div key={key}><dt>{t(`por.uptime.${key}`)}</dt><dd>{text(value)}</dd></div>)}</dl>
    {bad.length > 0 && <details><summary>{t("por.uptime.days", [String(bad.length)])}</summary><ul>{bad.map((d) => <li key={d.day}>{day(d.day)}: {text(d.percent)}</li>)}</ul></details>}
  </div>;
}

export interface Slot { at: string; ms: number | null; failed: boolean }
/** Antwortzeiten als Linie; Lücken bleiben Lücken. Dieselben Werte stehen darunter als Tabelle. */
export function Trend({ slots, name }: { slots: Slot[]; name: string }) {
  const measured = slots.filter((s) => s.ms !== null || s.failed), values = measured.flatMap((s) => (s.ms === null ? [] : [s.ms]));
  if (!measured.length) return <span className="nx-muted">{t("por.uptime.unmeasured")}</span>;
  const number = (v: number) => `${new Intl.NumberFormat(Localization.getLanguage()).format(v)}\u00a0ms`, average = values.length ? number(Math.round(values.reduce((a, b) => a + b, 0) / values.length)) : null, highest = Math.max(1, ...values);
  const width = 1000 / slots.length, lines: string[][] = [];
  let joined = false;
  slots.forEach((s, i) => {
    if (s.ms !== null) { const point = `${((i + 0.5) * width).toFixed(1)},${(100 - (s.ms / highest) * 90).toFixed(1)}`; if (joined) lines.at(-1)!.push(point); else lines.push([point]); }
    joined = s.ms !== null;
  });
  const say = (s: Slot) => [s.ms !== null && number(s.ms), s.failed && t("por.uptime.failed")].filter(Boolean).join(", ") || t("por.uptime.unmeasured");
  return <figure className="nx-chart nx-trend">
    <figcaption>{average ? t("por.uptime.average", [average, number(highest)]) : t("por.uptime.noAnswer")}</figcaption>
    <svg viewBox="0 0 1000 100" preserveAspectRatio="none" role="img" aria-label={average ? t("por.uptime.trend", [name, average, number(highest)]) : `${name}: ${t("por.uptime.noAnswer")}`}>
      {slots.map((s, i) => s.failed && <rect key={s.at} className="nx-trend-failed" x={i * width} width={width} y="0" height="100"/>)}
      {lines.map((l) => <polyline key={l[0]} points={(l.length === 1 ? [l[0], l[0]] : l).join(" ")} vectorEffect="non-scaling-stroke"/>)}
      {slots.map((s, i) => <rect key={s.at} className="nx-trend-hit" x={i * width} width={width} y="0" height="100"><title>{`${dateTime(s.at)}: ${say(s)}`}</title></rect>)}
    </svg>
    <div className="nx-uptime-axis" aria-hidden="true"><span>{dateTime(slots[0]!.at)}</span><span>{t("por.uptime.now")}</span></div>
    <details><summary>{t("por.report.asTable")}</summary><table className="nx-table"><thead><tr><th scope="col">{t("por.uptime.time")}</th><th scope="col">{t("por.status.response")}</th></tr></thead><tbody>{[...measured].reverse().map((s) => <tr key={s.at}><th scope="row">{dateTime(s.at)}</th><td>{say(s)}</td></tr>)}</tbody></table></details>
  </figure>;
}
