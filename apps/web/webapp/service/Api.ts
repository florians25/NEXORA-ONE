import { ApiError } from "nexora/ui/service/Api";

// Aus der gemeinsamen Bibliothek (packages/ui); hier nur der gewohnte Pfad
export { ApiError, request, upload } from "nexora/ui/service/Api";
export type { FieldError } from "nexora/ui/service/Api";
/** Feldfehler, den schon die Oberfläche erkennt */
export const invalid = (owner: { text(key: string): string }, target: string, key = "pur.required") => new ApiError(422, "VALIDATION", owner.text("pur.checkInput"), [{ code: "REQUIRED", target, message: owner.text(key) }]);
