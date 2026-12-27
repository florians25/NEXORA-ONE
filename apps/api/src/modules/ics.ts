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
export function appointmentsToIcs(rows: IcsAppointment[], name?: string): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Nexora One//Einsatzplanung//DE", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", ...(name ? [`NAME:${escape(name)}`, `X-WR-CALNAME:${escape(name)}`, "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"] : [])];
  for (const a of rows)
    lines.push("BEGIN:VEVENT", `UID:${a.id}@nexora-one`, `SEQUENCE:${a.version}`, `DTSTAMP:${stamp(a.updated_at)}`, `DTSTART:${stamp(a.starts_at)}`, `DTEND:${stamp(a.ends_at)}`,
      `SUMMARY:${escape(`${a.number} ${a.title}`)}`, `LOCATION:${escape(a.location)}`, `DESCRIPTION:${escape([a.partner, a.note].filter(Boolean).join("\n"))}`,
      `STATUS:${a.status === "cancelled" ? "CANCELLED" : "CONFIRMED"}`, "END:VEVENT");
  return [...lines, "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n";
}
