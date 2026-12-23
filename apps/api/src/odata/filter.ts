import { isIsoDate } from "@nexora/domain";
import { AppError } from "../errors.ts";
import type { EdmType } from "./edm.ts";

const bad = (hint: string) => new AppError(400, "BAD_REQUEST", { hint });

type Token = { kind: "string" | "number" | "guid" | "date" | "word" | "punct"; value: string };

const TOKEN = new RegExp([
  /(?<string>'(?:[^']|'')*')/, /(?<guid>[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b)/,
  /(?<date>\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?)/, /(?<number>-?\d+(?:\.\d+)?)/,
  /(?<word>[A-Za-z_][\w]*)/, /(?<punct>[(),])/,
].map((r) => r.source).join("|"), "giy");

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  while (pos < input.length) {
    if (/\s/.test(input[pos]!)) { pos++; continue; }
    TOKEN.lastIndex = pos;
    const match = TOKEN.exec(input);
    if (!match) throw bad(`Unerwartetes Zeichen an Position ${pos}`);
    const [kind, value] = Object.entries(match.groups!).find(([, v]) => v !== undefined)!;
    tokens.push({ kind: kind as Token["kind"], value: value! });
    pos = TOKEN.lastIndex;
  }
  if (tokens.length > 500) throw bad("Filter zu lang");
  return tokens;
}

export interface SqlContext {
  /** Löst eine Eigenschaft in einen quotierten SQL-Ausdruck auf oder wirft */
  column(name: string): { sql: string; type: EdmType };
  /** Bindet einen Wert als Parameter und liefert den Platzhalter */
  bind(value: unknown): string;
}

const CASTS: Record<EdmType, string> = {
  "Edm.Guid": "uuid", "Edm.String": "text", "Edm.Int32": "integer", "Edm.Int64": "bigint",
  "Edm.Decimal": "numeric", "Edm.Boolean": "boolean", "Edm.DateTimeOffset": "timestamptz", "Edm.Date": "date",
};
const COMPARE: Record<string, string> = { eq: "=", ne: "<>", lt: "<", le: "<=", gt: ">", ge: ">=" };
type Operand = { sql: string; type: EdmType | "null" | "literal"; raw?: string; kind?: Token["kind"] };

/** Übersetzt $filter in parametrisiertes SQL. Rekursiver Abstieg: or → and → not → Vergleich/Funktion. */
export function filterToSql(input: string, ctx: SqlContext): string {
  const tokens = tokenize(input);
  let i = 0;
  let depth = 0;
  const peek = () => tokens[i];
  const isWord = (w: string) => peek()?.kind === "word" && peek()!.value.toLowerCase() === w;
  const next = () => tokens[i++] ?? (() => { throw bad("Unerwartetes Ende des Filters"); })();
  const expect = (p: string) => { if (next().value !== p) throw bad(`"${p}" erwartet`); };

  function or(): string {
    if (++depth > 50) throw bad("Filter zu tief verschachtelt");
    let left = and();
    while (isWord("or")) { i++; left = `(${left} OR ${and()})`; }
    depth--;
    return left;
  }
  function and(): string {
    let left = unary();
    while (isWord("and")) { i++; left = `(${left} AND ${unary()})`; }
    return left;
  }
  function unary(): string {
    if (isWord("not")) {
      if (++depth > 50) throw bad("Filter zu tief verschachtelt");
      i++;
      const inner = `NOT coalesce(${unary()}, false)`;
      depth--;
      return inner;
    }
    if (peek()?.value === "(") { i++; const inner = or(); expect(")"); return `(${inner})`; }
    const word = peek()?.value.toLowerCase();
    if (peek()?.kind === "word" && ["contains", "startswith", "endswith"].includes(word!) && tokens[i + 1]?.value === "(") {
      i += 2;
      const hay = operand(); expect(","); const needle = operand(); expect(")");
      const [h, n] = [typed(hay, "Edm.String"), typed(needle, "Edm.String")];
      const call = word === "contains" ? `strpos(${h}, ${n}) > 0` : word === "startswith" ? `starts_with(${h}, ${n})` : `right(${h}, length(${n})) = ${n}`;
      return `(${call})`;
    }
    const left = operand();
    const op = peek()?.kind === "word" ? peek()!.value.toLowerCase() : undefined;
    if (op === "in") {
      i++; expect("(");
      const items = [typed(operand(), left.type as EdmType)];
      while (peek()?.value === ",") { i++; items.push(typed(operand(), left.type as EdmType)); }
      expect(")");
      return `${left.sql} IN (${items.join(", ")})`;
    }
    if (op && COMPARE[op]) {
      i++;
      const right = operand();
      if (left.type === "null" || right.type === "null") {
        if (op !== "eq" && op !== "ne") throw bad("null erlaubt nur eq und ne");
        const other = left.type === "null" ? right : left;
        return `${other.sql} IS ${op === "ne" ? "NOT " : ""}NULL`;
      }
      const type = left.type !== "literal" ? left.type : right.type !== "literal" ? right.type : "Edm.String";
      const [l, r] = [typed(left, type), typed(right, type)];
      return op === "ne" ? `${l} IS DISTINCT FROM ${r}` : `${l} ${COMPARE[op]} ${r}`;
    }
    if (left.type === "Edm.Boolean") return left.sql;
    throw bad("Vergleich erwartet");
  }
  function operand(): Operand {
    const t = next();
    if (t.kind === "word") {
      const word = t.value.toLowerCase();
      if (["tolower", "toupper", "trim"].includes(word) && peek()?.value === "(") {
        i++;
        if (++depth > 50) throw bad("Filter zu tief verschachtelt");
        const inner = typed(operand(), "Edm.String");
        depth--;
        expect(")");
        return { sql: `${{ tolower: "lower", toupper: "upper", trim: "btrim" }[word]}(${inner})`, type: "Edm.String" };
      }
      if (t.value === "null") return { sql: "NULL", type: "null" };
      if (t.value === "true" || t.value === "false") return { sql: t.value, type: "Edm.Boolean" };
      if (peek()?.value === "(") throw new AppError(501, "NOT_IMPLEMENTED", { hint: `Funktion ${t.value}` });
      return ctx.column(t.value);
    }
    if (t.kind === "punct") throw bad("Wert erwartet");
    return { sql: "", type: "literal", raw: t.kind === "string" ? t.value.slice(1, -1).replaceAll("''", "'") : t.value, kind: t.kind };
  }
  function typed(o: Operand, type: EdmType): string {
    if (o.type === "null") throw bad("null ist hier nicht erlaubt");
    if (o.type !== "literal") {
      if (o.type !== type) throw bad("Datentypen passen nicht zusammen");
      return o.sql;
    }
    const ok = {
      "Edm.String": o.kind === "string", "Edm.Guid": o.kind === "guid", "Edm.DateTimeOffset": o.kind === "date", "Edm.Boolean": false, "Edm.Date": o.kind === "date" && isIsoDate(o.raw),
      "Edm.Int32": o.kind === "number", "Edm.Int64": o.kind === "number", "Edm.Decimal": o.kind === "number",
    }[type];
    if (!ok) throw bad("Wert passt nicht zum Datentyp der Eigenschaft");
    // Ganzzahlspalten mit Dezimalwert vergleichen ist zulässig, daher numeric
    return `${ctx.bind(o.raw)}::${type.startsWith("Edm.Int") ? "numeric" : CASTS[type]}`;
  }

  const sql = or();
  if (i < tokens.length) throw bad(`Unerwartet: ${tokens[i]!.value}`);
  return sql;
}
