/** Tag in Deutschland als JJJJ-MM-TT, gleich in welcher Zeitzone das Gerät steht */
export const dayOf = (at: Date | string) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date(at));
export const today = () => dayOf(new Date());
