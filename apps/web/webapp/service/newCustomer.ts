import type BaseController from "../controller/BaseController";
import { openRecord } from "../controller/RecordDialog";
import { request } from "./Api";

export const mayCreateCustomer = (owner: BaseController) => owner.session().permissions.includes("partner.write");

/** Kunden aus einer anderen Maske heraus anlegen: das Nötigste, der Rest folgt am Geschäftspartner. */
export async function createCustomer(owner: BaseController): Promise<{ id: string; name: string } | undefined> {
	const t = (key: string) => owner.text(key), company = "${r>/Kind} === 'company'";
	let made: { id: string; name: string } | undefined;
	await openRecord(owner, {
		title: t("tn.newCustomer"), saveText: t("create"), page: true,
		fields: [
			{ name: "Kind", label: "kind", type: "select", group: "masterData", options: [{ key: "company", text: t("kind.company") }, { key: "person", text: t("kind.person") }] },
			{ name: "Name", label: "companyName", required: true, visible: company },
			{ name: "FirstName", label: "firstName", visible: `!(${company})` }, { name: "LastName", label: "lastName", required: true, visible: `!(${company})` },
			{ name: "Phone", label: "phone", maxLength: 50 }, { name: "Email", label: "email", maxLength: 254 },
			{ name: "ContactFirst", label: "firstName", group: "contact", maxLength: 100, visible: company }, { name: "ContactLast", label: "lastName", maxLength: 100, visible: company },
			{ name: "Street", label: "street", group: "address" }, { name: "PostalCode", label: "postalCode", maxLength: 20 }, { name: "City", label: "city", maxLength: 100 }
		],
		data: { Kind: "company", Name: "", FirstName: "", LastName: "", Phone: "", Email: "", ContactFirst: "", ContactLast: "", Street: "", PostalCode: "", City: "" },
		save: async (v) => {
			const s = v as Record<string, string>, firm = s.Kind === "company", address = s.Street || s.PostalCode || s.City;
			const { ID, Name } = await request<{ ID: string; Name: string }>("POST", "/odata/v4/BusinessPartners", {
				Kind: s.Kind, ...(firm ? { Name: s.Name } : { FirstName: s.FirstName, LastName: s.LastName }), Phone: s.Phone, Email: s.Email, IsCustomer: true,
				...(address ? { Sites: [{ Name: t("mainSite"), Street: s.Street, PostalCode: s.PostalCode, City: s.City, Country: "DE", IsPrimary: true, IsBilling: true, IsDelivery: true }] } : {}),
				...(firm && s.ContactLast.trim() ? { Contacts: [{ FirstName: s.ContactFirst, LastName: s.ContactLast, IsPrimary: true }] } : {})
			});
			made = { id: ID, name: Name };
		}
	});
	return made;
}
