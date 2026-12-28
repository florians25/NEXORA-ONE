import { ApiError, request, upload } from "nexora/ui/service/Api";
import { useCallback, useEffect, useRef, useState } from "react";
import { showError } from "../lib/feedback";
import { size } from "../lib/format";
import { t } from "../lib/i18n";

export interface Attachment { id: string; fileName: string; mimeType: string; size: number; scanStatus: string; uploadedByName: string; createdAt: string; messageId: string | null }
export interface Upload { id: number; file: File; percent: number; error: string; messageId?: string }
interface Stored { value: Attachment[]; maxBytes: number; scanning: boolean }

let handover: { ticketId: string; files: File[] } | undefined;
/** Vor dem Melden gewählte Dateien; die Ticketseite lädt sie nach dem Anlegen hoch. */
export const handOver = (ticketId: string, files: File[]) => { handover = { ticketId, files }; };
let next = 1;

/** Dateien eines Anliegens: Liste, Übertragung mit Fortschritt und Dateien zur nächsten Nachricht. Lädt erst, wenn das Anliegen da ist. */
export function useFiles(ticketId: string, ready: boolean) {
  const [stored, setStored] = useState<Stored>();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [pending, setPending] = useState<Upload[]>([]);
  const queue = useRef<Upload[]>([]), running = useRef(false), alive = useRef(true), timer = useRef<ReturnType<typeof setTimeout>>(undefined), max = useRef(Infinity);

  const change = useCallback((list: Upload[]) => { queue.current = list; if (alive.current) setUploads(list); }, []);
  const load = useCallback(async () => {
    clearTimeout(timer.current);
    try {
      const list = await request<Stored>("GET", `/api/v1/tickets/${ticketId}/attachments`);
      if (!alive.current) return;
      max.current = list.maxBytes;
      setStored(list);
      // Solange der Virenscanner prüft, regelmäßig nachsehen
      if (list.value.some((f) => f.scanStatus === "pending")) timer.current = setTimeout(() => { if (!document.hidden) void load(); }, 5000);
    } catch (e) { if (!(e instanceof ApiError && e.status === 404)) showError(e); }
  }, [ticketId]);

  const entry = useCallback((file: File, messageId?: string): Upload => ({ id: next++, file, percent: 0, error: file.size > max.current ? t("comm.fileTooLarge", [size(max.current)]) : "", ...(messageId ? { messageId } : {}) }), []);
  /** Lädt nacheinander, auch wenn die Seite inzwischen verlassen ist; Fehler bleiben mit Grund stehen und lassen sich wiederholen. */
  const work = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    let current: Upload | undefined, done = 0;
    while ((current = queue.current.find((u) => !u.error))) {
      const { id, file, messageId } = current;
      const patch = (values: Partial<Upload>) => { change(queue.current.map((u) => (u.id === id ? { ...u, ...values } : u))); };
      const query = new URLSearchParams({ fileName: file.name, visibility: "public", ...(messageId ? { messageId } : {}) });
      try {
        await upload(`/api/v1/tickets/${ticketId}/attachments?${query.toString()}`, file, (percent) => { patch({ percent }); });
        done++;
        change(queue.current.filter((u) => u.id !== id));
      } catch (e) { patch({ error: e instanceof ApiError ? e.message : t("networkError"), percent: 0 }); }
    }
    running.current = false;
    if (done && alive.current) await load();
  }, [change, load, ticketId]);
  const add = useCallback((files: File[], messageId?: string) => { change([...queue.current, ...files.map((f) => entry(f, messageId))]); void work(); }, [change, entry, work]);

  useEffect(() => {
    if (!ready) return undefined;
    alive.current = true;
    void load().then(() => {
      if (handover?.ticketId !== ticketId) return;
      const { files } = handover;
      handover = undefined;
      if (files.length) add(files);
    });
    return () => { alive.current = false; clearTimeout(timer.current); };
  }, [add, load, ready, ticketId]);

  return {
    stored, uploads, pending, add,
    retry: (id: number) => { change(queue.current.map((u) => (u.id === id ? { ...u, error: "" } : u))); void work(); },
    remove: (id: number) => { change(queue.current.filter((u) => u.id !== id)); },
    addPending: (files: File[]) => { setPending((p) => [...p, ...files.map((f) => entry(f))]); },
    removePending: (id: number) => { setPending((p) => p.filter((u) => u.id !== id)); },
    /** Hängt die vorgemerkten Dateien an die gerade gesendete Nachricht. */
    sendPending: (messageId: string) => { const ready = pending.filter((u) => !u.error).map((u) => u.file); setPending([]); if (ready.length) add(ready, messageId); },
  };
}
export type Files = ReturnType<typeof useFiles>;
