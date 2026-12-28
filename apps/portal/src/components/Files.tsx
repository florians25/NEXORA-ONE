import { Button, ProgressBar } from "@carbon/react";
import { Close, Document, DocumentPdf, Image, Renew, Table, Video, Zip, type CarbonIconType } from "@carbon/icons-react";
import { useState, type ReactNode } from "react";
import { dateTime, size, type Tone } from "../lib/format";
import { t } from "../lib/i18n";
import { List, Meta, Muted, Status } from "./base";
import { Dialog, PickFiles } from "./form";
import type { Attachment, Files, Upload } from "./useFiles";

const IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const SCAN: Record<string, Tone> = { clean: "success", infected: "error", pending: "info" };
const loadable = (f: Attachment) => f.scanStatus === "clean" || f.scanStatus === "unscanned";
const isImage = (f: Attachment) => IMAGES.includes(f.mimeType) && loadable(f);
const content = (f: Attachment) => `/api/v1/attachments/${f.id}/content`;
export const fileIcon = (type: string): CarbonIconType => (type.startsWith("image/") ? Image : type.startsWith("video/") ? Video : type === "application/pdf" ? DocumentPdf : /zip|7z/.test(type) ? Zip : /excel|spreadsheet|csv/.test(type) ? Table : Document);
const Remove = ({ onClick }: { onClick: () => void }) => <Button kind="ghost" size="sm" hasIconOnly renderIcon={Close} iconDescription={t("comm.remove")} tooltipPosition="left" onClick={onClick}/>;

/** Nimmt gezogene Dateien und eingefügte Bildschirmfotos an. */
export function DropZone({ enabled, onFiles, children }: { enabled: boolean; onFiles: (files: File[]) => void; children: ReactNode }) {
  const [over, setOver] = useState(false);
  const take = (event: { preventDefault: () => void }, files: FileList | undefined) => { if (files?.length) { event.preventDefault(); onFiles([...files]); } };
  if (!enabled) return <>{children}</>;
  return <div className={over ? "nx-stack nx-drop nx-drop-on" : "nx-stack nx-drop"} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => { setOver(false); }}
    onDrop={(e) => { e.preventDefault(); setOver(false); take(e, e.dataTransfer.files); }} onPaste={(e) => { take(e, e.clipboardData.files); }}>{children}</div>;
}

/** Dateiname: Bilder öffnen sich in der Seite, alles andere wird heruntergeladen. */
export function FileName({ file: f }: { file: Attachment }) {
  const [shown, setShown] = useState(false);
  if (!loadable(f)) return <>{f.fileName}</>;
  if (!isImage(f)) return <a href={content(f)} download={f.fileName} className="cds--link">{f.fileName}</a>;
  return <><button type="button" className="cds--link nx-linkbutton" onClick={() => { setShown(true); }}>{f.fileName}</button>
    {shown && <Dialog title={f.fileName} size="md" onClose={() => { setShown(false); }}><img src={content(f)} alt={f.fileName} className="nx-preview"/></Dialog>}</>;
}

/** Vorhandene Dateien und laufende Übertragungen */
export function FileList({ files, canUpload }: { files: Files; canUpload: boolean }) {
  const { stored, uploads } = files;
  const value = stored?.value ?? [];
  return <DropZone enabled={canUpload} onFiles={files.add}>
    <List id="files" title={`${t("comm.files")} (${value.length})`} items={value} empty={stored ? t("comm.noFiles") : ""} icon={(f) => (isImage(f) && f.size < 3_000_000 ? undefined : fileIcon(f.mimeType))}>{(f) => <span className="nx-file">
      {isImage(f) && f.size < 3_000_000 && <img src={content(f)} alt="" loading="lazy" className="nx-thumb"/>}
      <span>
        <FileName file={f}/>
        <Meta><Muted>{size(f.size)}</Muted><Muted>{f.uploadedByName}</Muted><Muted>{dateTime(f.createdAt)}</Muted><Status text={t(`comm.scan.${f.scanStatus}`)} tone={SCAN[f.scanStatus] ?? "none"}/></Meta>
      </span>
    </span>}</List>
    {value.length > 0 && !stored?.scanning && <Muted>{t("comm.scanHint")}</Muted>}
    {uploads.length > 0 && <List label={t("comm.uploads")} items={uploads} tools={(u) => u.error && <><Button kind="ghost" size="sm" hasIconOnly renderIcon={Renew} iconDescription={t("comm.retry")} tooltipPosition="left" onClick={() => { files.retry(u.id); }}/><Remove onClick={() => { files.remove(u.id); }}/></>}>
      {(u) => (u.error ? <>{u.file.name}<br/><span className="nx-error">{u.error}</span></> : <ProgressBar label={u.file.name} helperText={`${u.percent} %`} value={u.percent}/>)}
    </List>}
    {canUpload && <div className="nx-actions"><PickFiles id="ticket--filePicker" label={t("comm.chooseFiles")} onFiles={files.add}/><Muted>{t("comm.dropHint")}</Muted></div>}
  </DropZone>;
}

/** Gewählte, noch nicht gesendete Dateien */
export const Chosen = ({ label, items, onRemove }: { label: string; items: (Pick<Upload, "id" | "error"> & { name: string })[]; onRemove: (id: number) => void }) => (items.length
  ? <List label={label} items={items} tools={(f) => <Remove onClick={() => { onRemove(f.id); }}/>}>{(f) => <>{f.name}{f.error && <><br/><span className="nx-error">{f.error}</span></>}</>}</List> : null);
