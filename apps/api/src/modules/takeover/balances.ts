import { add, compare, isZero, multiply } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { lockAccount, postEntry, reverseEntry } from "../contracts/accounts.ts";
import { userName } from "../contracts/store.ts";
import { partnerFinder, type Line, type Takeover } from "./read.ts";

/** Stunden als „12,5“ oder „12:30“ in Minuten */
function minutes(x: Line): string | null {
  const clock = /^(\d{1,6}):([0-5]\d)$/.exec(x.text("Hours").trim());
  if (clock) return String(Number(clock[1]) * 60 + Number(clock[2]));
  const hours = x.amount("Hours");
  return hours === null ? null : multiply([hours, "60"]);
}

/** Guthaben auf Vertragskonten: nur eine Anfangsbuchung im Journal. Zahlung, Umsatz und Steuer sind im Altsystem gelaufen. */
export const balances = (service: ODataService): Takeover => ({
  kind: "balances", permission: "billing.run",
  columns: [
    ["Vertragsnummer", "Number", "Vertrag", "Contract number"], ["Kunde", "Partner", "Customer", "Kundennummer"], ["Konto", "Account", "Kontoname", "Account"], ["Guthaben netto", "Money", "Guthaben", "Betrag netto", "Net balance"], ["Guthaben Stunden", "Hours", "Stunden", "Hours"],
    ["Stand am", "Date", "Stand", "As of"], ["Hinweis", "Note", "Bemerkung", "Note"],
  ],
  example: { Number: "V-4711", Partner: "Beispiel GmbH", Account: "Stundenkontingent", Money: "", Hours: "12:30", Date: "31.12.2025", Note: "" },
  async start({ c, p, lang, today, runId, fileName }) {
    const find = await partnerFinder(c), name = await userName(c, p);
    return async ([row]) => {
      const x = row!, partner = find(x), number = x.required("Number", 50), label = x.text("Account", 100), date = x.date("Date", true), note = x.text("Note", 1000), unit = x.has("Hours") ? "time" : "money";
      x.number = number; x.name = [partner?.name ?? x.text("Partner"), label].filter(Boolean).join(" · ");
      const amount = unit === "time" ? minutes(x) : x.amount("Money", { need: true });
      if (x.has("Hours") && x.has("Money")) x.problem("Money", "IMPORT_ONE_BALANCE");
      if (amount !== null && isZero(amount)) x.problem(unit === "time" ? "Hours" : "Money", "INVALID_VALUE");
      if (date && date > today) x.problem("Date", "INVALID_VALUE");
      if (x.messages.length || !partner || !date || amount === null) return;
      const list = (await c.query("SELECT id, status FROM contract WHERE partner_id = $1 AND $2 IN (lower(number), lower(previous_number)) AND status <> 'cancelled'", [partner.id, number.toLowerCase()])).rows as { id: string; status: string }[];
      if (list.length !== 1) { x.problem("Number", list.length ? "IMPORT_CONTRACT_AMBIGUOUS" : "IMPORT_CONTRACT_UNKNOWN"); return; }
      const contract = list[0]!, accounts = (await c.query("SELECT id, name, unit FROM contract_account WHERE contract_id = $1 AND active", [contract.id])).rows as { id: string; name: string; unit: string }[];
      const fitting = label ? accounts.filter((a) => a.name.toLowerCase() === label.toLowerCase()) : accounts.filter((a) => a.unit === unit);
      if (fitting.length > 1 || (!fitting.length && !label)) { x.problem("Account", "IMPORT_ACCOUNT_UNCLEAR"); return; }
      if (fitting[0] && fitting[0].unit !== unit) { x.problem(unit === "time" ? "Hours" : "Money", "IMPORT_ACCOUNT_UNIT"); return; }
      let id = fitting[0]?.id;
      if (!id) {
        const res = await service.handle({ method: "POST", url: "ContractAccounts", headers: {}, body: { ContractID: contract.id, Name: label, Unit: unit } }, p, lang, c), data = JSON.parse(res.body!) as { ID: string; error?: { message: string } };
        if (data.error) { x.messages.push({ field: "", column: "", message: data.error.message }); return; }
        id = data.ID;
        x.hint("IMPORT_ACCOUNT_CREATED");
      }
      const a = await lockAccount(c, id);
      const known = (await c.query("SELECT bool_or(type = 'opening') AS opening, count(*)::int AS n FROM contract_entry e WHERE account_id = $1 AND type <> 'reversal' AND NOT EXISTS (SELECT 1 FROM contract_entry v WHERE v.type = 'reversal' AND v.origin_id = e.id)", [id])).rows[0];
      if (known.opening) { x.problem("Number", "IMPORT_BALANCE_KNOWN"); return; }
      if (known.n) x.hint("IMPORT_ACCOUNT_USED");
      const entry = await postEntry(c, p, a, { type: "opening", amount, key: `import/${runId}`, rule: "import_opening", bookedOn: date, document: { type: "import_run", id: runId, label: `${fileName}, Zeile ${x.line}`.slice(-200) }, note, approvedBy: name });
      x.ref = { partnerId: partner.id, contractId: contract.id, contractEntryId: entry.id };
    };
  },
  async totals({ c, runId }) {
    const rows = (await c.query("SELECT a.unit, sum(e.amount)::text AS total FROM contract_entry e JOIN contract_account a ON a.id = e.account_id WHERE e.key = $1 GROUP BY a.unit", [`import/${runId}`])).rows, of = (unit: string) => rows.find((r) => r.unit === unit)?.total as string | undefined;
    const time = Number(of("time") ?? 0);
    return { credit: add("0.00", of("money") ?? "0"), hours: `${Math.floor(time / 60)}:${String(time % 60).padStart(2, "0")}` };
  },
});

/** Storniert die Anfangsbuchungen eines Laufs, solange danach nichts verbraucht, reserviert oder übertragen wurde. */
export async function reverseBalances(c: Client, p: Principal, runId: string, day: string, reason: string) {
  const rows = (await c.query(
    `SELECT e.id, e.seq, e.account_id, EXISTS (SELECT 1 FROM contract_entry v WHERE v.type = 'reversal' AND v.origin_id = e.id) AS reversed FROM import_row r JOIN contract_entry e ON e.id = r.contract_entry_id WHERE r.run_id = $1 ORDER BY e.account_id`, [runId])).rows;
  const by = await userName(c, p);
  for (const e of rows) {
    if (e.reversed) continue;
    await lockAccount(c, e.account_id);
    const later = (await c.query(
      `SELECT coalesce(sum(reserved), 0)::text AS reserved, bool_or(type NOT IN ('payment', 'grant', 'reversal', 'reserve', 'release') AND NOT EXISTS (SELECT 1 FROM contract_entry v WHERE v.type = 'reversal' AND v.origin_id = x.id)) AS used FROM contract_entry x WHERE account_id = $1 AND seq > $2`, [e.account_id, e.seq])).rows[0];
    if (later.used || compare(later.reserved, "0")) throw new AppError(409, "IMPORT_IN_USE");
    await reverseEntry(c, p, e.id, day, reason, by);
  }
}
