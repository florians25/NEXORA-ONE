/* global location, document, window, fetch, navigator, EventSource, setTimeout, setInterval */
// Anzeige und Tastatur des DOS-Fensters. Gerechnet wird im Programm; hier werden nur Zeichen gemalt und Tasten weitergereicht.
const canvas = document.getElementById("screen"), ink = canvas.getContext("2d", { alpha: false }), note = document.getElementById("note");
const WIDE = 0.602, TALL = 1.164; // Maße der Schrift je Punkt Schriftgröße
let cell = { w: 10, h: 20, size: 16 }, step = 0, colors = [], width = 0, height = 0, cells = [], cursor = null, blink = true, sent = "";

// ── Senden, der Reihe nach: Wer schnell tippt oder scannt, darf kein Zeichen verlieren ──
let waiting = [], busy = false;
/** Die Kundenanzeige zeigt wenige, dafür große Zeichen */
const customer = location.search.includes("anzeige"), FIT = customer ? { w: 40, h: 11 } : { w: 112, h: 34 };
if (customer) document.body.classList.add("customer");
async function send(item) {
  waiting.push(item);
  if (busy) return;
  busy = true;
  while (waiting.length) {
    const body = JSON.stringify(waiting); waiting = [];
    try { await fetch("in", { method: "POST", headers: { "content-type": "application/json" }, body }); } catch { /* die Verbindung meldet sich selbst ab */ }
  }
  busy = false;
}

// ── Malen ──
function paint(x, y) {
  const c = cells[y * width + x];
  if (!c) return;
  const on = cursor && cursor[0] === x && cursor[1] === y && blink;
  ink.fillStyle = colors[c[2]]; ink.fillRect(x * cell.w, y * cell.h, cell.w, cell.h);
  if (c[0] !== " ") {
    ink.save(); ink.beginPath(); ink.rect(x * cell.w, y * cell.h, cell.w, cell.h); ink.clip();
    ink.fillStyle = colors[c[1]];
    if (!line(c[0], x * cell.w, y * cell.h)) ink.fillText(c[0], x * cell.w, y * cell.h + cell.base);
    ink.restore();
  }
  if (on) { ink.fillStyle = colors[c[1]]; ink.fillRect(x * cell.w, (y + 1) * cell.h - Math.max(2, Math.round(cell.h / 9)), cell.w, Math.max(2, Math.round(cell.h / 9))); }
}
// Rahmen selbst gezogen, damit Linien in jeder Größe ohne Lücke aneinanderstoßen. Je Zeichen: oben, rechts, unten, links; 1 einfach, 2 doppelt
const LINES = { "─": "0101", "│": "1010", "┌": "0110", "┐": "0011", "└": "1100", "┘": "1001", "├": "1110", "┤": "1011", "┬": "0111", "┴": "1101", "┼": "1111", "═": "0202", "║": "2020", "╔": "0220", "╗": "0022", "╚": "2200", "╝": "2002", "╠": "2220", "╣": "2022", "╦": "0222", "╩": "2202", "╬": "2222", "╟": "2120", "╢": "2021", "╞": "1210", "╡": "1012", "╤": "0212", "╧": "1202", "╥": "0121", "╨": "2101", "╪": "1212", "╫": "2121" };
function line(ch, left, top) {
  const arms = LINES[ch];
  if (!arms) return false;
  const [up, right, down, back] = [...arms].map(Number), { w, h } = cell, t = Math.max(1, Math.round(w / 8)), gap = t, cx = left + Math.floor((w - t) / 2), cy = top + Math.floor((h - t) / 2), off = gap + Math.floor(t / 2) + (t > 1 ? 0 : 1);
  const across = Math.max(right, back), along = Math.max(up, down), bar = (x1, y1, x2, y2) => ink.fillRect(x1, y1, x2 - x1, y2 - y1), end = left + w, floor = top + h;
  // Senkrechte Striche: jeder reicht bis dahin, wo ihn der waagerechte trifft
  for (const s of along === 2 ? [-1, 1] : along ? [0] : []) {
    const x = cx + s * off, open = s < 0 ? back : s > 0 ? right : 0;
    const from = up ? top : s === 0 ? (across === 2 ? (right && back ? cy + off : cy - off) : cy) : open ? cy + off * (across === 2 ? 1 : 0) : cy - off * (across === 2 ? 1 : 0);
    const to = down ? floor : s === 0 ? (across === 2 ? (right && back ? cy - off : cy + off) : cy) + t : (open ? cy - off * (across === 2 ? 1 : 0) : cy + off * (across === 2 ? 1 : 0)) + t;
    if (up && down && s !== 0 && open === 2) { bar(x, top, x + t, cy - off + t); bar(x, cy + off, x + t, floor); } else bar(x, from, x + t, to);
  }
  for (const s of across === 2 ? [-1, 1] : across ? [0] : []) {
    const y = cy + s * off, open = s < 0 ? up : s > 0 ? down : 0;
    const from = back ? left : s === 0 ? (along === 2 ? cx + off : cx) : open ? cx + off * (along === 2 ? 1 : 0) : cx - off * (along === 2 ? 1 : 0);
    const to = right ? end : s === 0 ? (along === 2 ? cx - off : cx) + t : (open ? cx - off * (along === 2 ? 1 : 0) : cx + off * (along === 2 ? 1 : 0)) + t;
    if (back && right && s !== 0 && open === 2) { bar(left, y, cx - off + t, y + t); bar(cx + off, y, end, y + t); } else if (back && right && s === 0 && along === 2 && up && down) { bar(left, y, cx - off + t, y + t); bar(cx + off, y, end, y + t); } else bar(from, y, to, y + t);
  }
  return true;
}
function repaint() { for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) paint(x, y); }
/** Zeichen so groß, dass 112 × 34 hineinpassen, mit Alt und Plus größer; mindestens bleiben 80 × 25 */
function measure() {
  const dpr = window.devicePixelRatio || 1, W = Math.floor(window.innerWidth * dpr), H = Math.floor(window.innerHeight * dpr);
  if (W < 50 || H < 50) return;
  const most = customer ? Infinity : Math.min(W / 80 / WIDE, H / 25 / TALL), size = Math.max(6, Math.min(most, Math.min(W / FIT.w / WIDE, H / FIT.h / TALL) * (customer ? 1 : 1.1 ** step)));
  const w = Math.max(4, Math.floor(size * WIDE)), h = Math.max(8, Math.floor(size * TALL));
  cell = { w, h, size: w / WIDE, base: Math.round((h - (w / WIDE) * TALL) / 2 + (w / WIDE) * 0.928) };
  canvas.width = W; canvas.height = H; canvas.style.width = `${W / dpr}px`; canvas.style.height = `${H / dpr}px`;
  ink.font = `${cell.size}px Nexora, Consolas, monospace`; ink.textBaseline = "alphabetic";
  ink.fillStyle = customer ? "#000" : "#000080"; ink.fillRect(0, 0, W, H);
  const now = [Math.min(220, Math.max(customer ? FIT.w : 80, Math.floor(W / w))), Math.min(80, Math.max(customer ? FIT.h : 24, Math.floor(H / h)))];
  // Der Rest am Rand verteilt sich, das Bild steht mittig
  ink.setTransform(1, 0, 0, 1, Math.max(0, Math.floor((W - now[0] * w) / 2)), Math.max(0, Math.floor((H - now[1] * h) / 2)));
  // Passt eine andere Zahl von Zeichen hinein, schickt das Programm ein neues Bild; das alte liefe über den Rand
  if (sent !== now.join()) { sent = now.join(); cells = []; cursor = null; void send({ size: now }); } else repaint();
}
function show(frame) {
  if (frame.title) document.title = frame.title;
  if (frame.colors) colors = frame.colors;
  if (frame.zoom !== undefined && frame.zoom !== step) { step = frame.zoom; measure(); }
  if (frame.width) { width = frame.width; height = frame.height; cells = []; }
  const before = cursor;
  cursor = frame.cursor; blink = true;
  for (const [x, y, text, fg, bg] of frame.runs) [...text].forEach((ch, i) => { cells[y * width + x + i] = [ch, fg, bg]; paint(x + i, y); });
  if (before) paint(before[0], before[1]);
  if (cursor) { paint(cursor[0], cursor[1]); }
}

// ── Tastatur ──
const NAMED = { Enter: "enter", Tab: "tab", Escape: "esc", Backspace: "backspace", Delete: "delete", Insert: "insert", ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Home: "home", End: "end", PageUp: "pageup", PageDown: "pagedown" };
document.addEventListener("keydown", (e) => {
  if (e.isComposing || (e.altKey && e.key === "F4")) return;
  const name = NAMED[e.key] ?? (/^F([1-9]|1[0-2])$/.test(e.key) ? e.key.toLowerCase() : ""), graph = e.getModifierState("AltGraph");
  const press = (key) => { e.preventDefault(); void send({ key }); };
  if (name) return press({ name: name === "tab" && e.shiftKey ? "shift-tab" : name, ...(e.shiftKey ? { shift: true } : {}), ...(e.altKey ? { alt: true } : {}), ...(e.ctrlKey ? { ctrl: true } : {}) });
  // AltGr meldet Windows als Strg und Alt zusammen; @, € und Klammern sind trotzdem gewöhnliche Zeichen
  if (graph || !(e.ctrlKey || e.altKey) || e.key.length !== 1) return;
  if (e.ctrlKey && e.key.toLowerCase() === "v") return;
  // Kopieren gibt es hier nicht, und beenden soll es das Programm nicht
  if (e.ctrlKey && e.key.toLowerCase() === "c") { e.preventDefault(); return; }
  press({ name: e.key.toLowerCase(), ...(e.ctrlKey ? { ctrl: true } : { text: e.key, alt: true }) });
});
// Alles Übrige kommt als Text: Zeichen, Akzente aus zwei Tasten, Eingefügtes.
// Bewusst ohne Eingabefeld: Schreibhilfen des Browsers setzen sonst einen farbigen Punkt neben die Eingabe.
document.addEventListener("keypress", (e) => { e.preventDefault(); if (e.charCode >= 32) void send({ text: String.fromCodePoint(e.charCode) }); });
document.addEventListener("paste", (e) => { e.preventDefault(); const text = e.clipboardData?.getData("text/plain"); if (text) void send({ text }); });
const focus = () => canvas.focus({ preventScroll: true });
document.addEventListener("mousedown", (e) => { e.preventDefault(); focus(); });
window.addEventListener("focus", focus); canvas.addEventListener("blur", () => setTimeout(focus));
for (const name of ["contextmenu", "dragover", "drop"]) document.addEventListener(name, (e) => e.preventDefault());
document.addEventListener("wheel", (e) => { e.preventDefault(); if (Math.abs(e.deltaY) > 1) void send({ key: { name: e.deltaY > 0 ? "down" : "up" } }); }, { passive: false });
window.addEventListener("resize", measure);
setInterval(() => { blink = !blink; if (cursor) paint(cursor[0], cursor[1]); }, 530);

// ── Verbindung zum Programm ──
window.addEventListener("pagehide", () => navigator.sendBeacon("bye"));
void document.fonts.load("16px Nexora").finally(() => {
  // Eigenes Fenster: rund neun Zehntel des Bildschirms, mittig. In einem gewöhnlichen Browserfenster wirkt das nicht.
  const w = Math.round(window.screen.availWidth * 0.88), h = Math.round(window.screen.availHeight * 0.9), at = window.screen;
  // Die Kundenanzeige hat ihren Platz vom Programm: der zweite Bildschirm
  if (!customer && (window.matchMedia("(display-mode: standalone)").matches || !window.toolbar.visible)) { window.resizeTo(w, h); window.moveTo((at.availLeft ?? 0) + Math.round((at.availWidth - w) / 2), (at.availTop ?? 0) + Math.round((at.availHeight - h) / 2)); }
  measure(); focus();
  const source = new EventSource("out");
  source.onmessage = (e) => { note.hidden = true; show(JSON.parse(e.data)); };
  source.addEventListener("end", () => { source.close(); note.textContent = "Nexora One ist beendet. Dieses Fenster kann geschlossen werden."; note.hidden = false; window.close(); });
  let lost = 0;
  source.onerror = () => { if (++lost > 3) { note.textContent = "Nexora One läuft nicht mehr. Bitte dieses Fenster schließen und das Programm neu starten."; note.hidden = false; } };
  source.onopen = () => { lost = 0; };
});
