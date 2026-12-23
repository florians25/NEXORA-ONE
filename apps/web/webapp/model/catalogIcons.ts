/** Auswahl passender Symbole aus der OpenUI5-Iconschrift. */
export default ["product", "laptop", "it-host", "key", "shield", "email", "phone", "print", "cloud", "database", "globe", "group", "wrench", "cart", "education"]
	.map((name) => ({ key: `sap-icon://${name}`, text: name }));
