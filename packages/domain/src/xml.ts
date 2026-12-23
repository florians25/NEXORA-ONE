// Kleiner XML-Leser für fremde Dateien: ohne DTD, ohne externe oder eigene Entitäten, mit festen Grenzen.
// Damit sind XXE und Entity-Bomben ausgeschlossen statt nur abgeschaltet.

export interface XmlNode { /** lokaler Name */ name: string; ns: string; attributes: Record<string, string>; children: XmlNode[]; text: string }
export type XmlErrorCode = "XML_INVALID" | "XML_DOCTYPE" | "XML_LIMIT";
export class XmlError extends Error {
  code: XmlErrorCode;
  constructor(code: XmlErrorCode) { super(code); this.code = code; }
}
const LIMITS = { chars: 10_000_000, depth: 60, nodes: 200_000, attributes: 50 };
const PREDEFINED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&([^;&]{0,12});?/g, (all, e: string) => {
    if (!all.endsWith(";")) throw new XmlError("XML_INVALID");
    if (PREDEFINED[e]) return PREDEFINED[e];
    const m = /^#(?:x([\da-fA-F]{1,6})|(\d{1,7}))$/.exec(e);
    const point = m ? (m[1] ? parseInt(m[1], 16) : Number(m[2])) : 0;
    if (!(point === 9 || point === 10 || point === 13 || (point >= 32 && point < 0xd800) || (point > 0xdfff && point < 0x110000))) throw new XmlError("XML_INVALID");
    return String.fromCodePoint(point);
  });
}

/** UTF-8 und UTF-16 nach BOM, sonst nach Deklaration; andere Zeichensätze nur, wenn sie eindeutig lesbar sind. */
export function decodeXml(bytes: Uint8Array): string {
  if (bytes.length > LIMITS.chars) throw new XmlError("XML_LIMIT");
  const head = String.fromCharCode(...bytes.subarray(0, 200));
  const declared = /^(?:\xef\xbb\xbf)?<\?xml[^>]*encoding=["']([A-Za-z0-9._-]+)["']/.exec(head)?.[1]?.toLowerCase() ?? "utf-8";
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : declared;
  if (!/^(utf-8|utf-16le|utf-16be|us-ascii|iso-8859-1|iso-8859-15|windows-1252)$/.test(encoding)) throw new XmlError("XML_INVALID");
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { throw new XmlError("XML_INVALID"); }
}

export function parseXml(input: string): XmlNode {
  if (input.length > LIMITS.chars) throw new XmlError("XML_LIMIT");
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input;
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new XmlError("XML_DOCTYPE");
  const fail = (): never => { throw new XmlError("XML_INVALID"); };
  const root: XmlNode = { name: "", ns: "", attributes: {}, children: [], text: "" };
  const stack: { node: XmlNode; raw: string; scope: Record<string, string> }[] = [{ node: root, raw: "", scope: { xml: "http://www.w3.org/XML/1998/namespace" } }];
  let at = 0, nodes = 0;
  const skip = (end: string) => { const i = text.indexOf(end, at); if (i < 0) fail(); const from = at; at = i + end.length; return text.slice(from, i); };
  while (at < text.length) {
    const top = stack[stack.length - 1]!;
    if (text[at] !== "<") {
      const next = text.indexOf("<", at);
      const chunk = text.slice(at, next < 0 ? text.length : next);
      at += chunk.length;
      if (stack.length > 1) top.node.text += decode(chunk);
      else if (chunk.trim()) fail();
      continue;
    }
    if (text.startsWith("<!--", at)) { at += 4; skip("-->"); continue; }
    if (text.startsWith("<![CDATA[", at)) { if (stack.length < 2) fail(); at += 9; top.node.text += skip("]]>"); continue; }
    if (text.startsWith("<?", at)) { at += 2; skip("?>"); continue; }
    if (text.startsWith("</", at)) {
      at += 2;
      if (skip(">").trimEnd() !== top.raw || stack.length < 2) fail();
      stack.pop();
      continue;
    }
    const open = /<([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
    open.lastIndex = at;
    const m = open.exec(text) ?? fail();
    at = open.lastIndex;
    if (++nodes > LIMITS.nodes || stack.length > LIMITS.depth) throw new XmlError("XML_LIMIT");
    if (stack.length === 1 && root.children.length) fail();
    const scope: Record<string, string> = Object.create(top.scope), attributes: Record<string, string> = {};
    let count = 0;
    for (const a of m[2]!.matchAll(/([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      if (++count > LIMITS.attributes) throw new XmlError("XML_LIMIT");
      const value = decode(a[2] ?? a[3]!);
      if (a[1] === "xmlns") scope[""] = value;
      else if (a[1]!.startsWith("xmlns:")) scope[a[1]!.slice(6)] = value;
      else attributes[a[1]!.split(":").at(-1)!] = value;
    }
    const [local, prefix = ""] = m[1]!.split(":").reverse() as [string, string?];
    if (prefix && scope[prefix] === undefined) fail();
    const node: XmlNode = { name: local, ns: scope[prefix] ?? "", attributes, children: [], text: "" };
    top.node.children.push(node);
    if (!m[3]) stack.push({ node, raw: m[1]!, scope });
  }
  if (stack.length !== 1 || root.children.length !== 1) fail();
  return root.children[0]!;
}

/** Erstes Element unter dem Pfad aus lokalen Namen. */
export const xmlFind = (node: XmlNode | undefined, path: string): XmlNode | undefined => path.split("/").reduce<XmlNode | undefined>((n, name) => n?.children.find((c) => c.name === name), node);
export const xmlAll = (node: XmlNode | undefined, path: string): XmlNode[] => path.split("/").reduce<XmlNode[]>((list, name) => list.flatMap((n) => n.children.filter((c) => c.name === name)), node ? [node] : []);
export const xmlText = (node: XmlNode | undefined, path = ""): string => (path ? xmlFind(node, path) : node)?.text.trim() ?? "";

// ── Schreiben ──
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;
export const xmlEscape = (value: string) => value.replace(FORBIDDEN, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Element mit Inhalt; undefined, null und leerer Text ergeben kein Element. */
export type XmlContent = string | null | undefined | readonly (string | null | undefined)[];
export function el(name: string, content: XmlContent, attributes: Record<string, string> = {}): string {
  const body = Array.isArray(content) ? content.filter(Boolean).join("") : typeof content === "string" ? xmlEscape(content) : "";
  if (!body) return "";
  return `<${name}${Object.entries(attributes).map(([k, v]) => ` ${k}="${xmlEscape(v)}"`).join("")}>${body}</${name}>`;
}
