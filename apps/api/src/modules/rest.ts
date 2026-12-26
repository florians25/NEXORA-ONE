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
