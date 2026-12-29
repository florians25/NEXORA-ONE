/** Bausteine der Freigabelisten */
export const ID = "[0-9a-f-]{36}", NAME = "[\\w.-]+";
export const READ = ["GET", "HEAD"], ANY = [...READ, "POST", "PUT", "PATCH", "DELETE"];
export type Rules = [methods: string[], path: string][];

/** `url` ist die Adresse, wie sie ankam: Verschlüsselte Zeichen, "..", "//" oder "\\" passen auf keine Regel. */
export function allowlist(rules: Rules) {
  const compiled = rules.map(([methods, path]) => ({ methods: new Set(methods), path: new RegExp(`^${path}$`) }));
  return (method: string, url: string): boolean => {
    const path = url.split("?")[0]!;
    return !path.split("/").some((part) => /^\.+$/.test(part)) && compiled.some((r) => r.methods.has(method) && r.path.test(path));
  };
}
