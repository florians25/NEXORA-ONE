/** Merkt sich Einstellungen und den laufenden Verkauf auf diesem Gerät; ohne Speicher (privater Modus) geht es ohne weiter. */
export function recall<T>(key: string, fallback: T): T { try { return JSON.parse(localStorage.getItem(`nexora.pos.${key}`) ?? "null") as T ?? fallback; } catch { return fallback; } }
export function remember(key: string, value: unknown) { try { if (value === null) localStorage.removeItem(`nexora.pos.${key}`); else localStorage.setItem(`nexora.pos.${key}`, JSON.stringify(value)); } catch { /* bleibt bis zum Neuladen */ } }
