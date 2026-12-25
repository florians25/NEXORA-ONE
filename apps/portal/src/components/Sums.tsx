export type Sum = [label: string, value: string, id?: string];
/** Aufstellung; die letzte Zeile ist der Endbetrag */
export const Sums = ({ items, busy }: { items: Sum[]; busy?: boolean }) => <dl className="nx-sums" aria-busy={busy || undefined}>{items.map(([label, value, id], i) => <div key={i} className={i === items.length - 1 ? "nx-total" : undefined}><dt>{label}</dt><dd id={id}>{value}</dd></div>)}</dl>;
