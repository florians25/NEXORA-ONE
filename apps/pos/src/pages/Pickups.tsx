import { Button } from "@carbon/react";
import { Printer } from "@carbon/icons-react";
import { useState } from "react";
import type { PageProps } from "../App";
import { printBon } from "../components/Bon";
import { Browse, useOne } from "../components/Browse";
import { api, type PickupRow } from "../lib/api";
import { arrived } from "../lib/cart";
import { Card, Facts, Muted, Note, Status } from "#portal/components/base";
import { TextField } from "#portal/components/form";
import { dayTime, quantity } from "#portal/lib/format";
import { t } from "#portal/lib/i18n";
import { useForm } from "#portal/lib/useForm";

const STATES = { open: "pos.pickupState.open", done: "pos.pickupState.done", cancelled: "pos.pickupState.cancelled" };
const State = ({ of }: { of: PickupRow["status"] }) => <Status text={t(STATES[of])} tone={of === "open" ? "warning" : of === "done" ? "success" : "none"}/>;

/** Warenausgabe: bezahlte Ware gegen Abholschein herausgeben, jede genau einmal */
export function PickupsPage(_: PageProps) {
  const [open] = useState(() => arrived("pickups")?.id);
  return <Browse title={t("pos.page.pickups")} find={t("pos.pickupFind")} empty={t("pos.noPickups")} hint={<Muted>{t("pos.pickupPick")}</Muted>} load={api.pickups} open={open}
    states={[{ id: "open", name: t("pos.pickupState.open") }, { id: "done", name: t("pos.pickupState.done") }, { id: "", name: t("pos.all") }]}
    first={t("pos.pickup")} name={(p) => p.number} columns={[
      { title: t("pos.date"), cell: (p) => dayTime(p.createdAt) }, { title: t("pos.customer"), cell: (p) => p.customerName || t("pos.walkIn") }, { title: t("pos.receipt"), cell: (p) => p.receipt }, { title: t("pos.state"), cell: (p) => <State of={p.status}/> },
    ]} detail={(id, changed) => <PickupView key={id} id={id} changed={changed}/>}/>;
}
function PickupView({ id, changed }: { id: string; changed: () => void }) {
  const [p, setP] = useOne(id, api.pickup), f = useForm({ collectedBy: "", note: "" });
  if (!p) return null;
  const give = () => { if (!f.missing(["collectedBy"])) void f.submit(async () => { setP(await api.handOut(p, { collectedBy: f.values.collectedBy.trim(), ...(f.values.note.trim() ? { note: f.values.note.trim() } : {}) })); changed(); }); };
  return <Card title={t("pos.pickupTitle", [p.number])} action={<State of={p.status}/>}>
    {p.training && <Note tone="warning">{t("pos.pickupTraining")}</Note>}
    <Facts row items={[[t("pos.customer"), p.customerName || t("pos.walkIn")], [t("pos.receipt"), p.receipt], [t("pos.soldBy"), p.createdBy], [t("pos.date"), dayTime(p.createdAt)], [t("pos.pickupNote"), p.note], [t("pos.collectedBy"), p.collectedBy], [t("pos.handedOut"), p.doneAt && `${dayTime(p.doneAt)}, ${p.doneBy}`]]}/>
    <table className="pos-table pos-roomy"><thead><tr><th className="pos-end">{t("pos.amountSold")}</th><th>{t("pos.goods")}</th><th>{t("pos.location")}</th></tr></thead>
      <tbody>{p.items.map((i) => <tr key={i.position}><td className="pos-end"><strong>{quantity(i.quantity)}</strong></td><td>{i.name}<small>{[i.number, i.serials.length > 0 && t("pos.serialsOf", [i.serials.join(", ")])].filter(Boolean).join(" · ")}</small></td><td><strong>{i.location || "–"}</strong></td></tr>)}</tbody></table>
    {p.status === "cancelled" && <Note tone="error">{t("pos.pickupVoid")}</Note>}
    {p.status === "open" && <><TextField id="collectedBy" label={t("pos.collectedBy")} help={t("pos.collectedByHint")} required maxLength={200} {...f.bind("collectedBy")} onEnter={give}/><TextField id="handOutNote" label={t("pos.note")} maxLength={500} {...f.bind("note")} onEnter={give}/></>}
    <div className="nx-actions">{p.status === "open" && <Button id="handOut" disabled={f.busy} onClick={give}>{t("pos.handOut")}</Button>}{p.status !== "cancelled" && <Button kind="ghost" renderIcon={Printer} onClick={() => void printBon(() => api.pickupBon(id))}>{t("pos.reprint")}</Button>}</div>
  </Card>;
}
