import { uptimeLevel, uptimePercent } from "nexora/ui/model/uptime";
import { day } from "../lib/format";
import { t } from "../lib/i18n";
import Localization from "../lib/localization";

export interface UptimeData { percent: number | null; days: { day: string; percent: number | null }[] }

/** Verfügbarkeit der letzten 90 Tage: Höhe und Farbe sagen dasselbe, Tage mit Ausfall stehen zusätzlich als Text darunter. */
export function Uptime({ data, name }: { data: UptimeData; name: string }) {
  const percent = (value: number | null) => (value === null ? t("por.uptime.unmeasured") : uptimePercent(value, Localization.getLanguage())), bad = data.days.filter((d) => d.percent !== null && d.percent < 100).reverse();
  return <span className="nx-uptime">
    <span className="nx-uptime-bars" role="img" aria-label={t(data.percent === null ? "por.uptime.labelNone" : "por.uptime.label", [name, percent(data.percent), String(bad.length)])}>
      {data.days.map((d) => <span key={d.day} className={`nx-uptime-${uptimeLevel(d.percent)}`} title={`${day(d.day)}: ${percent(d.percent)}`}/>)}
    </span>
    <span className="nx-uptime-axis" aria-hidden="true"><span>{t("por.uptime.ago")}</span><span>{data.percent === null ? percent(null) : t("por.uptime.percent", [percent(data.percent)])}</span><span>{t("por.uptime.today")}</span></span>
    {bad.length > 0 && <details><summary>{t("por.uptime.days", [String(bad.length)])}</summary><ul>{bad.map((d) => <li key={d.day}>{day(d.day)}: {percent(d.percent)}</li>)}</ul></details>}
  </span>;
}
