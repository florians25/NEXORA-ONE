import { FileUploaderButton, Modal, PasswordInput, RadioButton, RadioButtonGroup, Search, Select, SelectItem, TextArea, TextInput, Checkbox, ContentSwitcher, Switch } from "@carbon/react";
import { useId, useRef, useState, type ReactNode } from "react";
import { t } from "../lib/i18n";

interface Field { value: string; onValue: (value: string) => void; label: string; error?: string | undefined; field?: string; id?: string; help?: string | undefined; required?: boolean; readOnly?: boolean }
/** Der Stern ist nur für das Auge; Vorleser erfahren die Pflicht über aria-required. */
const caption = (label: string, required?: boolean) => (required ? <>{label}<span aria-hidden="true" className="nx-required"> *</span></> : label);
const common = ({ label, error, field, help, required, value, readOnly }: Field) => ({
  labelText: caption(label, required), helperText: help, value, readOnly, invalid: !!error, invalidText: error, "aria-required": required || undefined, "data-field": field,
});

export function TextField({ type = "text", onEnter, maxLength, autoComplete, placeholder, inputMode, ...f }: Field & { type?: string; onEnter?: () => void; maxLength?: number; autoComplete?: string; placeholder?: string; inputMode?: "numeric" | "decimal" }) {
  const own = useId();
  const props = { ...common(f), id: f.id ?? own, maxLength, autoComplete, placeholder, inputMode, onChange: (e: React.ChangeEvent<HTMLInputElement>) => { f.onValue(e.target.value); }, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); } } };
  return type === "password" ? <PasswordInput {...props} showPasswordLabel={t("por.showPassword")} hidePasswordLabel={t("por.hidePassword")}/> : <TextInput {...props} type={type}/>;
}
export function LongText({ rows = 4, maxLength, onPaste, ...f }: Field & { rows?: number; maxLength?: number; onPaste?: React.ClipboardEventHandler }) {
  const own = useId();
  return <TextArea {...common(f)} id={f.id ?? own} rows={rows} maxLength={maxLength} onPaste={onPaste} onChange={(e) => { f.onValue(e.target.value); }}/>;
}
export function Choose({ options, choose, size, hideLabel, ...f }: Field & { options: { id: string; name: string }[]; choose?: string; size?: "md"; hideLabel?: boolean }) {
  const own = useId();
  return <Select {...common(f)} id={f.id ?? own} size={size} hideLabel={hideLabel} onChange={(e) => { f.onValue(e.target.value); }}>
    {choose !== undefined && <SelectItem value="" text={choose}/>}
    {options.map((o) => <SelectItem key={o.id} value={o.id} text={o.name}/>)}
  </Select>;
}
export function Radios({ label, options, value, onValue, horizontal, hideLegend, field }: { label: string; options: { id: string; name: string }[]; value: string; onValue: (value: string) => void; horizontal?: boolean; hideLegend?: boolean; field?: string }) {
  const name = useId();
  return <RadioButtonGroup name={name} legendText={hideLegend ? <span className="cds--visually-hidden">{label}</span> : label} valueSelected={value} orientation={horizontal ? "horizontal" : "vertical"} onChange={(v) => { onValue(String(v)); }} data-field={field}>
    {options.map((o) => <RadioButton key={o.id} id={`${name}-${o.id}`} value={o.id} labelText={o.name}/>)}
  </RadioButtonGroup>;
}
export function Check({ label, checked, onValue, disabled, hideLabel }: { label: ReactNode; checked: boolean; onValue: (checked: boolean) => void; disabled?: boolean; hideLabel?: boolean }) {
  const id = useId();
  return <Checkbox id={id} labelText={label as string} checked={checked} disabled={disabled} hideLabel={hideLabel} onChange={(_, { checked: on }) => { onValue(on); }}/>;
}

/** Suche, die mit Eingabetaste, beim Leeren oder nach kurzer Pause sucht */
export function SearchBox({ value, onSearch, label, maxLength = 100 }: { value: string; onSearch: (value: string) => void; label: string; maxLength?: number }) {
  const [text, setText] = useState(value);
  const [from, setFrom] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Ändert sich die Adresse von außen (Zurück-Taste), zieht das Feld nach
  if (value !== from) { setFrom(value); if (text.trim() !== value) setText(value); }
  const send = (q: string) => { clearTimeout(timer.current); if (q.trim() !== value) onSearch(q.trim()); };
  return <Search className="nx-search" size="lg" labelText={label} placeholder={label} value={text} closeButtonLabelText={t("por.clearSearch")} {...{ maxLength }}
    onChange={(e) => { const q = e.target.value; setText(q); clearTimeout(timer.current); if (!q) send(""); else timer.current = setTimeout(() => { send(q); }, 600); }}
    onKeyDown={(e) => { if (e.key === "Enter") send(text); }}/>;
}
/** Umschalter für die Auswahl einer Liste */
export function Show({ value, options, onValue }: { value: string; options: { id: string; name: string }[]; onValue: (value: string) => void }) {
  return <ContentSwitcher className="nx-show" aria-label={t("por.showLabel")} selectedIndex={Math.max(0, options.findIndex((o) => o.id === value))} onChange={({ name }) => { if (name !== undefined && String(name) !== value) onValue(String(name)); }}>
    {options.map((o) => <Switch key={o.id} name={o.id} text={o.name}/>)}
  </ContentSwitcher>;
}
export const PickFiles = ({ id, label, onFiles, kind = "tertiary" }: { id: string; label: string; onFiles: (files: File[]) => void; kind?: "tertiary" | "ghost" }) =>
  <FileUploaderButton id={id} labelText={label} buttonKind={kind} size="md" multiple disableLabelChanges onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; if (files.length) onFiles(files); }}/>;

interface DialogProps {
  title: string; children?: ReactNode; onClose: () => void; busy?: boolean; size?: "xs" | "sm" | "md";
  /** Hauptaktion; fehlt sie, bietet der Dialog nur das Schließen an */
  action?: string; onAction?: () => void; disabled?: boolean; danger?: boolean; cancel?: string; alert?: boolean;
}
export function Dialog({ title, children, onClose, busy, size = "sm", action, onAction, disabled, danger, cancel = t("cancel"), alert }: DialogProps) {
  return <Modal open size={size} modalHeading={title} aria-label={title} closeButtonLabel={action ? t("por.closeDialog") : t("close")} passiveModal={!action} {...(action ? {} : { preventCloseOnClickOutside: true })}
    primaryButtonText={action} secondaryButtonText={action ? cancel : undefined} primaryButtonDisabled={disabled || busy} danger={danger} alert={alert}
    selectorPrimaryFocus={alert ? ".cds--modal-footer button" : ".cds--modal-content :is(input:not([type=file], [readonly]), textarea, select)"} onRequestClose={() => { if (!busy) onClose(); }} onRequestSubmit={onAction}>
    <div className="nx-stack" aria-busy={busy}>{children}</div>
  </Modal>;
}
