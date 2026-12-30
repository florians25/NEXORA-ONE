import Button from "sap/m/Button";
import MessageBox from "sap/m/MessageBox";
import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";
import Element from "sap/ui/core/Element";
import HashChanger from "sap/ui/core/routing/HashChanger";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import FormHost from "./FormHost";

/**
 * Eingabeseite: füllt den Inhaltsbereich statt als Fenster davor zu liegen. Überschrift oben, Schaltflächen fest am unteren Rand.
 * Öffnen, Schließen und Knöpfe heißen wie bei sap.m.Dialog, damit beides mit denselben Abläufen arbeitet.
 * Zurück im Browser und ein Klick ins Menü schließen die Seite; ungespeicherte Eingaben gehen erst nach Rückfrage verloren.
 * @namespace nexora.web.control
 */
export default class FormPage extends Control {
	static readonly metadata: MetadataOptions = {
		properties: { title: { type: "string", defaultValue: "" }, note: { type: "string", defaultValue: "" } },
		defaultAggregation: "content",
		aggregations: {
			content: { type: "sap.ui.core.Control", multiple: true },
			/** Rechts neben den Eingaben, auf schmalen Bildschirmen darunter: was beim Ausfüllen hilft */
			side: { type: "sap.ui.core.Control", multiple: false },
			buttons: { type: "sap.m.Button", multiple: true },
			beginButton: { type: "sap.m.Button", multiple: false },
			endButton: { type: "sap.m.Button", multiple: false },
			_back: { type: "sap.m.Button", multiple: false, visibility: "hidden" }
		},
		associations: { initialFocus: { type: "sap.ui.core.Control", multiple: false } },
		events: { afterOpen: {}, afterClose: {} }
	};
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, form: FormPage) {
			const id = form.getId(), list = (name: string) => (form.getAggregation(name) ?? []) as Control[], one = (name: string) => form.getAggregation(name) as Control | null;
			rm.openStart("section", form).class("nxMask").accessibilityState({ labelledby: `${id}-title` }).openEnd();
			rm.openStart("header").class("nxMaskHead").openEnd();
			rm.renderControl(one("_back")!);
			rm.openStart("div").openEnd().openStart("h1", `${id}-title`).class("nxMaskTitle").attr("tabindex", "-1").openEnd().text(form.getProperty("title") as string).close("h1");
			if (form.getProperty("note")) rm.openStart("p").class("nxMaskNote").openEnd().text(form.getProperty("note") as string).close("p");
			rm.close("div").close("header");
			rm.openStart("div").class("nxMaskBody").openEnd();
			const side = one("side");
			if (side) rm.openStart("div").class("nxMaskCols").openEnd();
			rm.openStart("div").class("nxMaskSheet").openEnd();
			list("content").forEach((c) => rm.renderControl(c));
			rm.close("div");
			if (side) rm.openStart("aside", `${id}-side`).class("nxMaskSide").accessibilityState({ labelledby: `${id}-title` }).openEnd().renderControl(side).close("aside").close("div");
			rm.close("div");
			rm.openStart("footer").class("nxMaskFoot").openEnd();
			for (const b of [...list("buttons"), one("beginButton"), one("endButton")]) if (b) rm.renderControl(b);
			rm.close("footer").close("section");
		}
	};

	private host: FormHost | undefined;
	private dirty = false;
	private asking = false;
	private hash = "";
	private before: HTMLElement | null = null;

	/** Eingabeseiten brauchen den Inhaltsbereich; ohne ihn (Anmeldung) oder über einem offenen Fenster bleibt es beim Dialog. */
	static possible(): boolean { return !!FormHost.current && !document.querySelector(".sapMDialog.sapMDialogOpen"); }

	init() { this.setAggregation("_back", new Button({ icon: "sap-icon://nav-back", type: "Transparent", press: () => this.leave() }), true); }
	isOpen() { return !!this.host; }
	/** Alles Eingegebene ist gesichert: Verlassen fragt nicht mehr nach */
	settled() { this.dirty = false; }
	open(): this {
		if (this.host || !FormHost.current) return this;
		this.host = FormHost.current;
		this.dirty = false;
		this.before = document.activeElement as HTMLElement | null;
		this.hash = window.location.hash;
		const texts = (this.getModel("i18n") as ResourceModel | undefined)?.getResourceBundle() as ResourceBundle | undefined;
		(this.getAggregation("_back") as Button).setTooltip(texts?.getText("mask.back") ?? "");
		// Eigener Eintrag im Verlauf: „Zurück“ schließt nur die Eingabeseite
		this.host.enter();
		window.addEventListener("popstate", this.onBack);
		window.addEventListener("hashchange", this.onLeave);
		window.addEventListener("beforeunload", this.onUnload);
		const first = () => {
			const wanted = Element.getElementById(this.getAssociation("initialFocus", null) as unknown as string) as Control | undefined;
			const target = wanted?.getFocusDomRef() as HTMLElement | null ?? (this.getDomRef()?.querySelector(".nxMaskSheet input:not([readonly]):not([disabled]):not([type=hidden]), .nxMaskSheet textarea:not([readonly])") as HTMLElement | null ?? this.getDomRef("title") as HTMLElement | null);
			const field = target && Element.closestTo(target) as (Control & { getStartSuggestion?(): number; setStartSuggestion?(n: number): void }) | undefined;
			// Eine Kundensuche klappte sonst schon beim Öffnen auf und verdeckte das Formular; ab dem ersten Tippen, Klicken oder Pfeil ist alles wie gewohnt
			if (field && field.getStartSuggestion?.() === 0) {
				field.setStartSuggestion!(1);
				const again = () => field.setStartSuggestion!(0);
				for (const type of ["pointerdown", "keydown", "blur"]) target.addEventListener(type, again, { once: true });
			}
			target?.focus();
			this.fireEvent("afterOpen");
		};
		const host = this.host, delegate = { onAfterRendering: () => { host.removeEventDelegate(delegate); first(); } };
		host.addEventDelegate(delegate);
		this.host.show(this);
		return this;
	}
	close(): this {
		const host = this.host;
		if (!host) return this;
		this.host = undefined;
		window.removeEventListener("popstate", this.onBack);
		window.removeEventListener("hashchange", this.onLeave);
		window.removeEventListener("beforeunload", this.onUnload);
		host.hide(this);
		setTimeout(() => { if (document.activeElement === document.body) this.before?.focus(); this.fireEvent("afterClose"); }, 0);
		return this;
	}
	/** Verlassen ohne Speichern: Abbrechen-Knopf betätigen, damit jeder Ablauf seinen eigenen Abschluss behält */
	private cancel() {
		const end = this.getAggregation("endButton") as Button | null ?? (this.getAggregation("buttons") as Button[] | null)?.at(-1);
		if (end) end.firePress(); else this.close();
		if (this.host) this.close();
	}
	private leave(stay?: () => void) {
		if (this.asking || !this.host) return;
		if (!this.dirty) { this.cancel(); return; }
		this.asking = true;
		const texts = (this.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle, drop = texts.getText("mask.discard")!;
		MessageBox.confirm(texts.getText("mask.discardQuestion")!, { title: drop, actions: [drop, texts.getText("mask.stay")!], emphasizedAction: texts.getText("mask.stay")!, onClose: (action: string | null) => {
			this.asking = false;
			if (action === drop) this.cancel(); else stay?.();
		} });
	}
	private readonly onBack = () => {
		if (this.host?.top() === this && window.location.hash === this.hash) this.leave(() => this.host!.enter());
	};
	private readonly onLeave = () => {
		const host = this.host;
		if (host?.top() !== this || window.location.hash === this.hash) return;
		this.leave(() => HashChanger.getInstance().setHash(this.hash.replace(/^#\/?/, "")));
		if (!this.host) (host.top() as FormPage | undefined)?.onLeave();
	};
	private readonly onUnload = (event: BeforeUnloadEvent) => { if (this.dirty) event.preventDefault(); };

	onAfterRendering() {
		const dom = this.getDomRef()!;
		for (const type of ["input", "change"]) dom.addEventListener(type, () => { this.dirty = true; });
	}
	onkeydown(event: KeyboardEvent) {
		if (event.key.toLowerCase() !== "s" || !(event.ctrlKey || event.metaKey)) return;
		event.preventDefault();
		(document.activeElement as HTMLElement | null)?.blur(); // letzte Eingabe übernehmen
		[...(this.getAggregation("buttons") as Button[] | null ?? []), this.getAggregation("beginButton") as Button | null].find((b) => b?.getType() === "Emphasized" && b.getEnabled())?.firePress();
	}
	exit() { if (this.host) { this.host.hide(this); this.host = undefined; } }
}
