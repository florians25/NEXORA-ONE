/** Eine Taste: benannt (f1 … f12, up, enter, esc …) oder ein getipptes Zeichen */
export interface Key { name: string; text?: string; ctrl?: boolean; alt?: boolean; shift?: boolean }

const NAMED: Record<string, string> = {
  "[A": "up", "[B": "down", "[C": "right", "[D": "left", "OA": "up", "OB": "down", "OC": "right", "OD": "left", "[H": "home", "[F": "end", "OH": "home", "OF": "end", "[1~": "home", "[4~": "end", "[7~": "home", "[8~": "end",
  "[2~": "insert", "[3~": "delete", "[5~": "pageup", "[6~": "pagedown", "OP": "f1", "OQ": "f2", "OR": "f3", "OS": "f4", "[11~": "f1", "[12~": "f2", "[13~": "f3", "[14~": "f4", "[[A": "f1", "[[B": "f2", "[[C": "f3", "[[D": "f4", "[[E": "f5",
  "[15~": "f5", "[17~": "f6", "[18~": "f7", "[19~": "f8", "[20~": "f9", "[21~": "f10", "[23~": "f11", "[24~": "f12", "[Z": "shift-tab",
};
/** Zerlegt die Eingabe des Terminals. Eingefügter Text kommt als viele einzelne Zeichen an. */
export function parseKeys(input: string): Key[] {
  const out: Key[] = [];
  for (let i = 0; i < input.length;) {
    if (input[i] === "\x1b") {
      const rest = input.slice(i + 1), m = /^(?:\[\[[A-E]|O[A-Z]|\[[0-9;]*[A-Za-z~])/.exec(rest);
      if (m) {
        // Umschalt, Alt und Strg stehen als zweite Zahl dahinter, etwa [1;5C
        const mod = /^\[(\d*);(\d+)([A-Za-z~])$/.exec(m[0]), plain = mod ? (mod[3] === "~" ? `[${mod[1]}~` : /[PQRS]/.test(mod[3]!) ? `O${mod[3]}` : `[${mod[3]}`) : m[0], bits = mod ? Number(mod[2]) - 1 : 0, name = NAMED[plain];
        const sign = /^\[(?:27;5;(43|45|48)~|(43|45|48);5u)$/.exec(m[0]);
        if (sign) out.push({ name: String.fromCharCode(Number(sign[1] ?? sign[2])), ctrl: true });
        else if (name) out.push({ name, ...(bits & 1 ? { shift: true } : {}), ...(bits & 2 ? { alt: true } : {}), ...(bits & 4 ? { ctrl: true } : {}) });
        i += 1 + m[0].length;
      } else if (rest && rest[0] !== "\x1b") { const ch = String.fromCodePoint(rest.codePointAt(0)!); out.push({ name: ch.toLowerCase(), text: ch, alt: true }); i += 1 + ch.length; }
      else { out.push({ name: "esc" }); i += 1; }
      continue;
    }
    const ch = String.fromCodePoint(input.codePointAt(i)!), code = ch.codePointAt(0)!;
    i += ch.length;
    if (ch === "\r" || ch === "\n") { if (!(ch === "\n" && input[i - 2] === "\r")) out.push({ name: "enter" }); }
    else if (ch === "\t") out.push({ name: "tab" });
    else if (code === 0x7f || code === 8) out.push({ name: "backspace" });
    else if (code === 0x1f) out.push({ name: "-", ctrl: true });
    else if (code < 0x20) out.push({ name: String.fromCharCode(code + 96), ctrl: true });
    else out.push({ name: ch.toLowerCase(), text: ch });
  }
  return out;
}
