import type { Button$PressEvent } from "sap/m/Button";
import type { Link$PressEvent } from "sap/m/Link";
import LightBox from "sap/m/LightBox";
import LightBoxItem from "sap/m/LightBoxItem";
import MessageBox from "sap/m/MessageBox";
import type Control from "sap/ui/core/Control";
import type JSONModel from "sap/ui/model/json/JSONModel";
import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import type FileUploader from "sap/ui/unified/FileUploader";
import formatter from "../model/fileFormatter";
import { ApiError, request, upload } from "../service/Api";
import type BaseController from "./BaseController";

export interface Attachment { id: string; fileName: string; mimeType: string; size: number; scanStatus: string; messageId: string | null }
interface Upload { file: File; name: string; size: number; percent: number; error: string; visibility: string; messageId?: string }

/**
 * Baustein der Ticketseite für Anhänge: Liste, Ablagefläche mit Fortschritt und Dateien zur nächsten Nachricht.
 * Fragmente: Attachments (Liste) und AttachmentComposer (im Antwortbereich).
 */
export default class TicketAttachments {
	formatter = formatter;
	private host: BaseController;
	private ticketId = "";
	private uploading = false;
	private timer: ReturnType<typeof setTimeout>;

	constructor(host: BaseController) { this.host = host; }

	/** In onInit der Seite aufrufen. */
	init() {
		this.host.setJson("files", this.empty());
		const accept = (id: string, take: (files: File[]) => void) => {
			const zone = this.host.byId(id) as Control;
			const over = (on: boolean) => zone.toggleStyleClass("nxDropActive", on);
			zone.attachBrowserEvent("dragover", (e: Event) => { if (this.model().getProperty("/canUpload")) { e.preventDefault(); over(true); } });
			zone.attachBrowserEvent("dragleave", () => { over(false); });
			zone.attachBrowserEvent("drop", (e: Event) => {
				over(false);
				if (!this.model().getProperty("/canUpload")) return;
				e.preventDefault();
				take([...((e as unknown as { originalEvent: DragEvent }).originalEvent.dataTransfer?.files ?? [])]);
			});
			// Bildschirmfotos lassen sich direkt einfügen
			zone.attachBrowserEvent("paste", (e: Event) => {
				const files = [...((e as unknown as { originalEvent: ClipboardEvent }).originalEvent.clipboardData?.files ?? [])];
				if (files.length && this.model().getProperty("/canUpload")) { e.preventDefault(); take(files); }
			});
		};
		accept("fileZone", (files) => this.addNow(files));
		accept("fileComposer", (files) => this.addPending(files));
	}
	private empty() { return { value: [], uploads: [], pending: [], loading: true, canUpload: false, canDelete: false, internal: false, share: false, maxBytes: 0, scanning: false }; }
	private model(): JSONModel { return this.host.json("files"); }

	/** Einzeln setzen: setData mit Zusammenführen kopiert die Einträge, und eine laufende Übertragung fände ihren nicht wieder. */
	private assign(values: object) { for (const [key, value] of Object.entries(values)) this.model().setProperty(`/${key}`, value); }

	/** Nach jedem Laden des Tickets aufrufen. */
	async load(ticketId: string, rights: { canUpload: boolean; canDelete: boolean; internal: boolean }) {
		if (ticketId !== this.ticketId) this.model().setData(this.empty());
		this.ticketId = ticketId;
		this.assign(rights);
		await this.refresh();
	}
	private async refresh() {
		clearTimeout(this.timer);
		const id = this.ticketId;
		try {
			const list = await request<{ value: Attachment[]; maxBytes: number; scanning: boolean }>("GET", `/api/v1/tickets/${id}/attachments`);
			if (id !== this.ticketId) return;
			this.assign({ ...list, loading: false });
			if (list.value.some((f) => f.scanStatus === "pending")) this.timer = setTimeout(() => { if (!document.hidden) void this.refresh(); }, 5000);
		} catch (e) {
			this.model().setProperty("/loading", false);
			if (!(e instanceof ApiError && e.status === 404)) this.host.showError(e);
		}
	}

	// ── Hochladen ──
	private entry(file: File, visibility: string): Upload {
		const max = this.model().getProperty("/maxBytes") as number;
		return { file, name: file.name, size: file.size, percent: 0, visibility, error: file.size > max ? this.host.text("comm.fileTooLarge", [formatter.size(max)]) : "" };
	}
	private list(path: string) { return this.model().getProperty(path) as Upload[]; }
	private addPending(files: File[]) { this.model().setProperty("/pending", [...this.list("/pending"), ...files.map((f) => this.entry(f, "public"))]); }
	/** Lädt sofort hoch, auch für Dateien, die vor dem Anlegen des Tickets gewählt wurden. */
	addNow(files: File[]) {
		const visibility = this.model().getProperty("/internal") && !this.model().getProperty("/share") ? "internal" : "public";
		this.enqueue(files.map((f) => this.entry(f, visibility)));
	}
	private enqueue(entries: Upload[]) {
		this.model().setProperty("/uploads", [...this.list("/uploads"), ...entries]);
		void this.run();
	}
	/** Lädt nacheinander; Fehler bleiben mit Grund stehen und lassen sich wiederholen. */
	private async run() {
		if (this.uploading) return;
		this.uploading = true;
		const ticketId = this.ticketId;
		let next: Upload | undefined;
		let done = 0;
		while (ticketId === this.ticketId && (next = this.list("/uploads").find((u) => !u.error))) {
			const current = next;
			const query = new URLSearchParams({ fileName: current.name, visibility: current.visibility, ...(current.messageId ? { messageId: current.messageId } : {}) });
			try {
				await upload(`/api/v1/tickets/${ticketId}/attachments?${query.toString()}`, current.file, (percent) => {
					current.percent = percent;
					this.model().refresh(true);
				});
				done++;
				if (ticketId === this.ticketId) this.model().setProperty("/uploads", this.list("/uploads").filter((u) => u !== current));
			} catch (e) {
				current.error = e instanceof ApiError ? e.message : this.host.text("networkError");
				current.percent = 0;
				this.model().refresh(true);
			}
		}
		this.uploading = false;
		if (ticketId !== this.ticketId) { if (this.list("/uploads").some((u) => !u.error)) void this.run(); return; }
		if (done) await this.refresh();
	}
	hasPending() { return this.list("/pending").some((u) => !u.error); }
	/** Hängt die vorgemerkten Dateien an die gerade gesendete Nachricht. */
	sendPending(messageId: string, visibility: string) {
		const ready = this.list("/pending").filter((u) => !u.error);
		this.model().setProperty("/pending", []);
		if (ready.length) this.enqueue(ready.map((u) => ({ ...u, messageId, visibility })));
	}

	private picked(event: FileUploader$ChangeEvent) {
		const files = [...((event.getParameter("files") ?? []) as unknown as Iterable<File>)];
		(event.getSource() as FileUploader).clear();
		return files;
	}
	onPick = (event: FileUploader$ChangeEvent) => { this.addNow(this.picked(event)); };
	onPickPending = (event: FileUploader$ChangeEvent) => { this.addPending(this.picked(event)); };
	private drop(event: Button$PressEvent, path: string) {
		const entry = event.getSource().getBindingContext("files")!.getObject() as Upload;
		this.model().setProperty(path, this.list(path).filter((u) => u !== entry));
	}
	onRemovePending = (event: Button$PressEvent) => { this.drop(event, "/pending"); };
	onRemoveUpload = (event: Button$PressEvent) => { this.drop(event, "/uploads"); };
	onRetry = (event: Button$PressEvent) => {
		(event.getSource().getBindingContext("files")!.getObject() as Upload).error = "";
		this.model().refresh(true);
		void this.run();
	};

	// ── Vorhandene Dateien ──
	onPreview = (event: Link$PressEvent) => {
		event.preventDefault();
		this.open(event.getSource().getBindingContext("files")!.getObject() as Attachment);
	};
	/** Dateien, die mit dieser Nachricht kamen */
	of(messageId: string) { return (this.model().getProperty("/value") as Attachment[]).filter((f) => f.messageId === messageId); }
	/** Bild zeigen, alles andere herunterladen */
	open(file: Attachment) {
		const url = `/api/v1/attachments/${file.id}/content`;
		if (!formatter.isImage(file.mimeType, file.scanStatus)) {
			// Als Download statt Seitenwechsel: ein Fehler verlässt die Anwendung nicht
			const link = document.createElement("a");
			link.href = url;
			link.download = file.fileName;
			link.click();
			return;
		}
		const box = new LightBox({ imageContent: [new LightBoxItem({ imageSrc: url, alt: file.fileName, title: file.fileName, subtitle: formatter.size(file.size) })] });
		box.open();
	}
	onDelete = (event: Button$PressEvent) => {
		const file = event.getSource().getBindingContext("files")!.getObject() as Attachment;
		MessageBox.confirm(this.host.text("comm.deleteFileConfirm", [file.fileName]), {
			actions: [MessageBox.Action.DELETE, MessageBox.Action.CANCEL], emphasizedAction: MessageBox.Action.DELETE,
			onClose: async (action: string | null) => {
				if (action === (MessageBox.Action.DELETE as string) && (await this.host.run(() => request("DELETE", `/api/v1/attachments/${file.id}`)))) await this.refresh();
			}
		});
	};
}
