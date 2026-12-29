/** iCalendar nach RFC 5545. Enthält nur Angaben, die auch der Kunde sehen darf. */
export interface IcsAppointment {
  id: string; version: number; starts_at: Date; ends_at: Date; updated_at: Date; status: string; note: string; number: string; title: string; partner: string; location: string;
}
const stamp = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/g, "");
const escape = (v: string) => v.replace(/[\\;,]/g, "\\$&").replace(/\r?\n|\r/g, "\\n");
/** Zeilen höchstens 75 Byte lang, ohne Mehrbyte-Zeichen zu zerteilen. */
function fold(line: string): string {
  const out: string[] = [];
  let part = "", size = 0;
  for (const char of line) {
    const bytes = Buffer.byteLength(char);
    if (size + bytes > 74) { out.push(part); part = ""; size = 0; }
    part += char;
    size += bytes;
  }
  return [...out, part].join("\r\n ");
}

/** name: Name eines abonnierten Kalenders; Programme fragen ihn dann stündlich ab */
function calendar(events: string[][], area: string, name?: string): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", `PRODID:-//Nexora One//${area}//DE`, "CALSCALE:GREGORIAN", "METHOD:PUBLISH", ...(name ? [`NAME:${escape(name)}`, `X-WR-CALNAME:${escape(name)}`, "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"] : [])];
  return [...lines, ...events.flatMap((e) => ["BEGIN:VEVENT", ...e, "END:VEVENT"]), "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n";
}
export const appointmentsToIcs = (rows: IcsAppointment[], name?: string): string => calendar(rows.map((a) => [
  `UID:${a.id}@nexora-one`, `SEQUENCE:${a.version}`, `DTSTAMP:${stamp(a.updated_at)}`, `DTSTART:${stamp(a.starts_at)}`, `DTEND:${stamp(a.ends_at)}`,
  `SUMMARY:${escape(`${a.number} ${a.title}`)}`, `LOCATION:${escape(a.location)}`, `DESCRIPTION:${escape([a.partner, a.note].filter(Boolean).join("\n"))}`, `STATUS:${a.status === "cancelled" ? "CANCELLED" : "CONFIRMED"}`,
]), "Einsatzplanung", name);

export interface IcsMaintenance { id: string; version: number; title: string; state: string; starts_at: Date; ends_at: Date; updated_at: Date; services: string; text: string }
/** Wartungen der Statusseite; sie belegen keine Zeit im Kalender. */
export const maintenanceToIcs = (rows: IcsMaintenance[], name?: string): string => calendar(rows.map((m) => [
  `UID:${m.id}@nexora-one`, `SEQUENCE:${m.version}`, `DTSTAMP:${stamp(m.updated_at)}`, `DTSTART:${stamp(m.starts_at)}`, `DTEND:${stamp(m.ends_at)}`,
  `SUMMARY:${escape(m.title)}`, `DESCRIPTION:${escape([m.services, m.text].filter(Boolean).join("\n\n"))}`, "TRANSP:TRANSPARENT", `STATUS:${m.state === "cancelled" ? "CANCELLED" : "CONFIRMED"}`,
]), "Statusseite", name);
