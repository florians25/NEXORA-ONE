import { Button } from "@carbon/react";
import { CheckmarkFilled, CircleDash } from "@carbon/icons-react";
import { useState, type ReactNode } from "react";
import { api, downloadCash, downloadTse, type Register } from "../lib/api";
import { Card, Facts, List, Muted, Note, Status } from "#portal/components/base";
import { Check, Dialog, LongText, TextField } from "#portal/components/form";
import { announce, confirmed, run } from "#portal/lib/feedback";
import { dayTime, day } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";
import { useForm } from "#portal/lib/useForm";

interface Props { registers: Register[]; chosen: string | undefined; reload: () => Promise<void>; onUse: (id: string) => void }
type Open = "create" | "edit" | "tse" | "live";
const Step = ({ ok, title, children, action }: { ok: boolean; title: string; children: ReactNode; action?: ReactNode }) => <li>{ok ? <CheckmarkFilled size={20} className="pos-ok" aria-label={t("pos.stepDone")}/> : <CircleDash size={20} aria-label={t("pos.stepOpen")}/>}<div className="nx-stack"><h3>{title}</h3><p>{children}</p>{action && <div className="nx-actions">{action}</div>}</div></li>;
/** Einrichtung in vier Schritten: Kasse, TSE, Echtbetrieb, Meldung ans Finanzamt */
export function SetupPage({ registers, chosen, reload, onUse }: Props) {
  const [id, setId] = useState(chosen ?? registers[0]?.id), [open, setOpen] = useState<Open>();
  const r = registers.find((x) => x.id === id) ?? registers[0], close = () => { setOpen(undefined); }, done = async (next?: Register) => { setOpen(undefined); await reload(); if (next) setId(next.id); };
  return <div className="nx-page"><h1>{t("pos.page.setup")}</h1>
    <List title={t("pos.registers")} items={registers} empty={t("pos.noneManage")} action={<Button size="md" id="createRegister" onClick={() => { setOpen("create"); }}>{t("pos.create")}</Button>}
      tools={(x) => <>{x.active && x.id !== chosen && <Button kind="tertiary" size="md" onClick={() => { onUse(x.id); announce(t("pos.usedHere", [x.name])); }}>{t("pos.useHere")}</Button>}{registers.length > 1 && x.id !== r?.id && <Button kind="ghost" size="md" onClick={() => { setId(x.id); }}>{t("pos.show")}</Button>}</>}>
      {(x) => <><strong>{x.code} {x.name}</strong><span className="nx-meta"><Status text={t(x.active ? `pos.mode.${x.mode}` : "pos.retired")} tone={x.active ? (x.mode === "live" ? "success" : "warning") : "none"}/>{x.id === chosen && <Muted>{t("pos.thisDevice")}</Muted>}</span></>}
    </List>
    {r && <>
      <Card title={`${r.code} ${r.name}`} action={<Button kind="ghost" size="md" onClick={() => { setOpen("edit"); }}>{t("pos.edit")}</Button>}>
        <Facts row items={[[t("pos.serialRegister"), r.serialNumber], [t("pos.serialTse"), r.tse.serial], [t("pos.liveSince"), r.liveSince && dayTime(r.liveSince)], [t("pos.reported"), r.reportedOn && day(r.reportedOn)]]}/>
        {r.active && <ol className="pos-steps">
          <Step ok={r.tse.ready} title={t("pos.step.tse")} action={r.mode === "training" && <Button size="md" kind={r.tse.ready ? "ghost" : "primary"} onClick={() => { setOpen("tse"); }}>{t(r.tse.ready ? "pos.tseChange" : r.tse.started ? "pos.tseResume" : "pos.tseConnect")}</Button>}>{r.tse.ready ? t(r.tse.environment === "LIVE" ? "pos.tseLive" : "pos.tseTest") : t("pos.tseHint")}</Step>
          <Step ok={r.mode === "live"} title={t("pos.step.live")} action={r.mode === "training" && <Button size="md" disabled={r.tse.environment !== "LIVE" || !r.tse.ready} onClick={() => { setOpen("live"); }}>{t("pos.goLive")}</Button>}>{t(r.mode === "live" ? "pos.isLive" : "pos.liveHint")}</Step>
          <Step ok={!!r.reportedOn} title={t("pos.step.report")} action={!r.reportedOn && r.mode === "live" && <Button size="md" onClick={() => { setOpen("edit"); }}>{t("pos.reportedEnter")}</Button>}>{r.reportedOn ? t("pos.reportedOn", [day(r.reportedOn)]) : t("pos.reportHint")}</Step>
        </ol>}
      </Card>
      {(r.mode === "live" || !r.active) && <Exports register={r}/>}
      <Card title={t("pos.printer")}><p>{t("pos.printerHint")}</p></Card>
    </>}
    {open === "create" && <CreateDialog onClose={close} onDone={(x) => { onUse(x.id); void done(x); }}/>}
    {open === "edit" && r && <EditDialog register={r} onClose={close} onDone={() => void done()}/>}
    {open === "tse" && r && <TseDialog register={r} onClose={close} onDone={() => void done()}/>}
    {open === "live" && r && <LiveDialog register={r} onClose={close} onDone={() => void done()}/>}
  </div>;
}

function CreateDialog({ onDone, onClose }: { onDone: (r: Register) => void; onClose: () => void }) {
  const f = useForm({ code: "K1", name: t("pos.defaultName") });
  const save = () => {
    if (f.missing(["code", "name"])) return;
    if (!/^[A-Z0-9-]{1,10}$/.test(f.values.code)) { f.fail("code", t("pos.codeInvalid")); return; }
    void f.submit(async () => { onDone(await api.create(f.values)); });
  };
  return <Dialog title={t("pos.create")} busy={f.busy} onClose={onClose} action={t("pos.create")} onAction={save}>
    <p>{t("pos.createHint")}</p>
    <TextField label={t("pos.code")} help={t("pos.codeHint")} required maxLength={10} {...f.bind("code")} onValue={(v) => { f.set("code", v.toUpperCase()); }}/>
    <TextField label={t("pos.name")} required maxLength={60} {...f.bind("name")} onEnter={save}/>
  </Dialog>;
}
function EditDialog({ register: r, onDone, onClose }: { register: Register; onDone: () => void; onClose: () => void }) {
  const f = useForm({ name: r.name, receiptFooter: r.receiptFooter, receiptLink: r.receiptLink, receiptLinkText: r.receiptLinkText, receiptDownload: r.receiptDownload, couponCut: r.couponCut, reportedOn: r.reportedOn ?? "" });
  const save = () => { if (f.values.receiptLink.trim() && !/^https:\/\/\S+$/.test(f.values.receiptLink.trim())) { f.fail("receiptLink", t("pos.linkInvalid")); return; } if (!f.missing(["name"])) void f.submit(async () => { await api.change(r, { ...f.values, receiptLink: f.values.receiptLink.trim(), reportedOn: f.values.reportedOn || null }); onDone(); }); };
  const retire = async () => { if (await confirmed(t("pos.retireAsk", [r.name]), t("pos.retire"), true)) await run(async () => { await api.change(r, { active: false }); onDone(); }); };
  return <Dialog title={t("pos.edit")} busy={f.busy} onClose={onClose} action={t("pos.save")} onAction={save}>
    <TextField label={t("pos.name")} required maxLength={60} {...f.bind("name")}/>
    <LongText label={t("pos.footer")} help={t("pos.footerHint")} maxLength={500} rows={3} {...f.bind("receiptFooter")}/>
    <TextField id="receiptLink" type="url" label={t("pos.link")} help={t("pos.linkHint")} maxLength={300} {...f.bind("receiptLink")}/>
    {f.values.receiptLink.trim() && <TextField id="receiptLinkText" label={t("pos.linkText")} placeholder={t("pos.linkTextHint")} maxLength={60} {...f.bind("receiptLinkText")}/>}
    <Check label={t("pos.download")} checked={f.values.receiptDownload} onValue={(on) => { f.set("receiptDownload", on); }}/>
    <Check label={t("pos.couponCut")} checked={f.values.couponCut} onValue={(on) => { f.set("couponCut", on); }}/>
    <TextField label={t("pos.reported")} type="date" help={t("pos.reportedHint")} {...f.bind("reportedOn")}/>
    {r.active && <Button kind="danger--ghost" size="md" disabled={!!r.shift} onClick={() => void retire()}>{t("pos.retire")}</Button>}
  </Dialog>;
}
function TseDialog({ register: r, onDone, onClose }: { register: Register; onDone: () => void; onClose: () => void }) {
  const [known, setKnown] = useState(false), f = useForm({ key: "", secret: "", tseId: "", adminPin: "" });
  const save = () => {
    if (f.missing(["key", "secret", ...(known ? ["tseId", "adminPin"] as const : [])])) return;
    const { key, secret, tseId, adminPin } = f.values;
    void f.submit(async () => { await api.tse(r.id, { key: key.trim(), secret: secret.trim(), ...(known ? { tseId: tseId.trim(), adminPin: adminPin.trim() } : {}) }); announce(t("pos.tseDone")); onDone(); });
  };
  return <Dialog title={t("pos.tseConnect")} busy={f.busy} onClose={onClose} action={t("pos.connect")} onAction={save}>
    <p>{t("pos.tseForm")}</p>
    {r.shift && <Note tone="warning">{t("pos.closeFirst")}</Note>}
    <TextField label="API Key" required autoComplete="off" {...f.bind("key")}/>
    <TextField label="API Secret" type="password" required autoComplete="off" {...f.bind("secret")}/>
    <Check label={t("pos.tseKnown")} checked={known} onValue={setKnown}/>
    {known && <><TextField label={t("pos.tseId")} required {...f.bind("tseId")}/><TextField label={t("pos.tsePin")} type="password" autoComplete="off" required {...f.bind("adminPin")}/></>}
  </Dialog>;
}
function LiveDialog({ register: r, onDone, onClose }: { register: Register; onDone: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); if (await run(() => api.live(r.id))) onDone(); setBusy(false); };
  return <Dialog title={t("pos.goLive")} busy={busy} onClose={onClose} action={t("pos.goLive")} onAction={() => void go()}>
    <p>{t("pos.liveText")}</p><Note tone="warning">{t("pos.liveFinal")}</Note>
  </Dialog>;
}
/** Unterlagen für Betriebsprüfung und Kassen-Nachschau */
function Exports({ register: r }: { register: Register }) {
  const f = useForm({ from: "", to: "" }), [file, setFile] = useState<{ id: string; ready: boolean }>();
  const ask = (go: (range: { from: string; to: string }) => Promise<unknown>) => { if (!f.missing(["from", "to"])) void f.submit(() => go(f.values)); };
  const check = async (id: string) => { const { state } = await api.tseState(r.id, id); if (state === "ERROR" || state === "CANCELLED") { setFile(undefined); throw new Error(state); } setFile({ id, ready: state === "COMPLETED" }); };
  return <Card title={t("pos.exports")}><p>{t("pos.exportsHint")}</p>
    <div className="pos-pair"><TextField label={t("pos.from")} type="date" required {...f.bind("from")}/><TextField label={t("pos.to")} type="date" required {...f.bind("to")}/></div>
    <div className="nx-actions"><Button size="md" disabled={f.busy} onClick={() => { ask(({ from, to }) => downloadCash(r.id, from, to)); }}>{t("pos.exportCash")}</Button><Button size="md" kind="tertiary" disabled={f.busy || !r.tse.ready} onClick={() => { ask(async (range) => { await check((await api.askTse(r.id, range)).id); }); }}>{t("pos.exportTse")}</Button></div>
    {file && (file.ready ? <Button size="md" kind="tertiary" onClick={() => void run(() => downloadTse(r.id, file.id))}>{t("pos.tseLoad")}</Button> : <div className="nx-actions"><Muted>{t("pos.tseWait")}</Muted><Button size="md" kind="ghost" onClick={() => void run(() => check(file.id))}>{t("pos.tseCheck")}</Button></div>)}
  </Card>;
}
