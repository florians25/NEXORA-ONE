import { AppError } from "../errors.ts";

// Bausteine für REST-Befehle neben OData
export const uuid = { type: "string", format: "uuid" } as const;
export const instant = { type: "string", format: "date-time" } as const;
export const day = { type: "string", format: "date" } as const;
export const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
export const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;

export function assertVersion(ifMatch: string | undefined, version: number | string) {
  if (!ifMatch) throw new AppError(428, "PRECONDITION_REQUIRED");
  if (ifMatch !== "*" && ifMatch !== `W/"${version}"`) throw new AppError(412, "CONFLICT_VERSION");
}

/** Lange Listen seitenweise: `skip` überspringt schon Geladenes, `more` sagt, ob etwas folgt. Die Abfrage holt dafür eine Zeile mehr. */
export const PAGE = 100;
export const pageQuery = { type: "object", additionalProperties: false, properties: { skip: { type: "string", pattern: "^\\d{1,6}$" } } } as const;
export const pageSql = (req: { query: unknown }, size = PAGE) => `LIMIT ${size + 1} OFFSET ${Number((req.query as { skip?: string }).skip ?? 0)}`;
export const paged = <T>(rows: T[], size = PAGE) => ({ value: rows.slice(0, size), more: rows.length > size });
/** Auswahl aus einer Liste: Kennungen mit Komma, höchstens 100 */
export const idList = { type: "object", additionalProperties: false, required: ["ids"], properties: { ids: { type: "string", pattern: "^[0-9a-f-]{36}(,[0-9a-f-]{36}){0,99}$" } } } as const;
