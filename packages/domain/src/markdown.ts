/**
 * Sicherer Markdown-Ausschnitt für die Wissensdatenbank.
 * Grundsatz: Der gesamte Text wird maskiert; HTML entsteht ausschließlich aus den hier erzeugten Elementen.
 */
export interface Heading { level: number; text: string }
/** Liefert zu einem Dateinamen die Adresse einer Datei dieses Artikels; alles andere bleibt Text. */
export type FileLookup = (name: string) => string | undefined;

export const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Nur absolute Web- und Mail-Adressen ohne Steuer- oder Leerzeichen; alles andere bleibt Text. */
const SAFE_URL = /^(https?:\/\/|mailto:)[^\s\p{Cc}"'<>\\`]+$/iu;

function inline(text: string, file: FileLookup): string {
  // Code zuerst herauslösen, damit darin nichts weiter gedeutet wird
  return text.split(/(`[^`\n]+`)/).map((part, i) => {
    if (i % 2) return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
    return part.split(/(!?\[[^\]\n]*\]\([^()\n]*\))/).map((piece, j) => {
      if (j % 2) {
        const [, image, label = "", target = ""] = /^(!?)\[([^\]]*)\]\(([^)]*)\)$/.exec(piece)!, own = file(target.trim());
        // Bilder nur aus dem Artikel selbst: fremde Adressen würden Leser verraten
        if (image) return own ? `<img src="${escapeHtml(own)}" alt="${escapeHtml(label)}">` : emphasis(piece);
        const url = own ?? target;
        return own || SAFE_URL.test(url) ? `<a href="${escapeHtml(url)}">${emphasis(label || url)}</a>` : emphasis(piece);
      }
      return emphasis(piece);
    }).join("");
  }).join("");
}
const emphasis = (text: string) => escapeHtml(text).replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>").replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");

const ITEM = /^\s*(?:([-*])|\d{1,4}[.)])\s+(.*)$/;

const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const isTable = (line: string, next: string | undefined) => line.includes("|") && next !== undefined && RULE.test(next) && cells(line).length === cells(next).length;

export function renderMarkdown(source: string, file: FileLookup = () => undefined): { html: string; headings: Heading[] } {
  const text = (v: string) => inline(v, file);
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  const headings: Heading[] = [];
  let paragraph: string[] = [];
  const flush = () => { if (paragraph.length) out.push(`<p>${paragraph.map(text).join(" ")}</p>`); paragraph = []; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    const item = ITEM.exec(line);
    if (line.startsWith("```")) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !lines[i]!.startsWith("```")) code.push(lines[i]!);
      out.push(`<pre>${escapeHtml(code.join("\n"))}</pre>`);
    } else if (heading) {
      flush();
      const level = heading[1]!.length + 1;
      const title = heading[2]!.trim();
      headings.push({ level, text: title.replace(/\*\*|`/g, "") });
      out.push(`<h${level}>${text(title)}</h${level}>`);
    } else if (isTable(line, lines[i + 1])) {
      flush();
      const head = cells(line), body: string[] = [];
      for (i += 2; i < lines.length && lines[i]!.includes("|"); i++) {
        const row = cells(lines[i]!);
        body.push(`<tr>${head.map((_, n) => `<td>${text(row[n] ?? "")}</td>`).join("")}</tr>`);
      }
      i--;
      out.push(`<table><thead><tr>${head.map((h) => `<th>${text(h)}</th>`).join("")}</tr></thead><tbody>${body.join("")}</tbody></table>`);
    } else if (item) {
      flush();
      const tag = item[1] ? "ul" : "ol";
      const items: string[] = [];
      for (let next: RegExpExecArray | null = item; next && Boolean(next[1]) === Boolean(item[1]); next = ITEM.exec(lines[++i] ?? "")) items.push(`<li>${text(next[2]!)}</li>`);
      i--;
      out.push(`<${tag}>${items.join("")}</${tag}>`);
    } else if (/^>\s?/.test(line)) {
      flush();
      const quote: string[] = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]!); i++) quote.push(text(lines[i]!.replace(/^>\s?/, "")));
      i--;
      out.push(`<blockquote>${quote.join(" ")}</blockquote>`);
    } else if (!line.trim()) flush();
    else paragraph.push(line.trim());
  }
  flush();
  return { html: out.join("\n"), headings };
}

export interface DiffLine { kind: "same" | "added" | "removed"; text: string }

/** Zeilenvergleich über die längste gemeinsame Teilfolge. Sehr große Texte werden als Ganzes ersetzt. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split("\n"), b = after.split("\n");
  const as = (kind: DiffLine["kind"]) => (text: string): DiffLine => ({ kind, text });
  if (a.length * b.length > 4_000_000) return [...a.map(as("removed")), ...b.map(as("added"))];
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length)
    if (a[i] === b[j]) { out.push(as("same")(a[i]!)); i++; j++; }
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push(as("removed")(a[i++]!));
    else out.push(as("added")(b[j++]!));
  return [...out, ...a.slice(i).map(as("removed")), ...b.slice(j).map(as("added"))];
}
