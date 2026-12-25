import { Button } from "@carbon/react";
import { Edit } from "@carbon/icons-react";
import { request } from "nexora/ui/service/Api";
import { Card, Facts, Head, List, Page } from "../components/base";
import { address } from "../lib/format";
import { t } from "../lib/i18n";
import { go } from "../lib/routes";
import { may, session } from "../lib/session";
import { usePage } from "../lib/usePage";

interface Partner {
  Name: string; CustomerNumber: string | null; Email: string; Phone: string; Website: string; VatID: string | null; Sites: { Name: string; Street: string; PostalCode: string; City: string; Country: string; Phone: string }[];
  Contacts: { FirstName: string; LastName: string; JobTitle: string; Email: string; Phone: string }[];
}

export function CompanyPage() {
  const page = usePage(() => request<Partner>("GET", `/odata/v4/BusinessPartners(${session().partner!.id})?$expand=Sites($orderby=Name),Contacts($orderby=LastName)`));
  return <Page page={page}>{(p) => <>
    <Head title={p.Name}>{may("ticket.create") && <Button kind="tertiary" renderIcon={Edit} onClick={() => { go("tickets/new", { type: "request" }); }}>{t("por.reportChange")}</Button>}</Head>
    <Card title={t("por.masterData")}><Facts row items={[[t("por.customerNumber"), p.CustomerNumber], [t("email"), p.Email], [t("por.phone"), p.Phone], [t("por.website"), p.Website], [t("por.vatId"), p.VatID]]}/></Card>
    <div className="nx-grid">
      <Card><List title={t("por.sites")} items={p.Sites} empty={t("por.noSites")}>{(s) => <><strong>{s.Name}</strong><span>{address(s.Street, s.PostalCode, s.City, s.Country)}</span><span>{s.Phone}</span></>}</List></Card>
      <Card><List title={t("por.contacts")} items={p.Contacts} empty={t("por.noContacts")}>{(c) => <><strong>{`${c.FirstName} ${c.LastName}`}</strong><span>{c.JobTitle}</span><span>{c.Email}</span><span>{c.Phone}</span></>}</List></Card>
    </div>
  </>}</Page>;
}
