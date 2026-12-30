import { connect } from "node:net";

/** Adresse eines Bondruckers im Netz; `Name:Port`, ohne Port gilt 9100 */
export function printerAddress(input: string): { host: string; port: number } | null {
  const m = /^([A-Za-z0-9.-]{1,253})(?::(\d{1,5}))?$/.exec(input.trim()), port = Number(m?.[2] ?? 9100);
  return m && port > 0 && port < 65536 ? { host: m[1]!, port } : null;
}
/** Druckdaten kommen fertig vom Server (ESC/POS) und gehen unverändert an den Drucker */
export function sendToPrinter(address: string, data: Uint8Array): Promise<void> {
  const to = printerAddress(address);
  if (!to) return Promise.reject(new Error("PRINTER_ADDRESS"));
  return new Promise((resolve, reject) => {
    const socket = connect(to.port, to.host);
    socket.setTimeout(8000, () => socket.destroy(new Error("PRINTER_TIMEOUT")));
    socket.on("error", reject);
    socket.on("connect", () => { socket.end(data, () => resolve()); });
  });
}
