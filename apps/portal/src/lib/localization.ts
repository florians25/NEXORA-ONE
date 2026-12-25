/** Ersatz für sap/base/i18n/Localization: Die gemeinsame Schnittstelle in packages/ui fragt darüber nach der Sprache. */
// Vor der Anmeldung zählt die Sprache des Browsers, danach die des Kontos
let language = navigator.language.startsWith("en") ? "en" : "de";
export default {
  getLanguage: () => language,
  setLanguage(value: string) {
    language = value;
    document.documentElement.lang = value;
  },
};
