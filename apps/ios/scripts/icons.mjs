// Erzeugt die Symbole der App: eigene Strichsymbole für Leisten und Köpfe, alles andere aus den Carbon-Symbolen (Apache-2.0),
// die auch Kundenportal und Kasse benutzen.
// Aufruf im Hauptordner nach `npm ci`: node apps/ios/scripts/icons.mjs
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, URL } from "node:url";

const require = createRequire(import.meta.url);
const icons = require("@carbon/icons-react"), { createElement } = require("react"), { renderToStaticMarkup } = require("react-dom/server");
const target = fileURLToPath(new URL("../NexoraOne/Resources/Icons.xcassets/", import.meta.url));

/** Name in der App → Symbol von Carbon */
const map = {
  archivebox: "Archive", "arrow.3.trianglepath": "Recycle", "arrow.clockwise": "Renew", "arrow.counterclockwise": "Reset", "arrow.left.arrow.right": "ArrowsHorizontal", "arrow.left.arrow.right.circle": "ArrowsHorizontal",
  "arrow.right": "ArrowRight", "arrow.right.circle.fill": "ArrowRight", "arrow.triangle.2.circlepath": "UpdateNow", "arrow.triangle.branch": "Branch", "arrow.triangle.swap": "Shuffle", "arrow.turn.down.right": "DirectionStraightRight", "arrow.turn.left.up": "DirectionRotaryStraight",
  "arrow.uturn.backward": "Undo", banknote: "Money", barcode: "Barcode", "barcode.viewfinder": "Barcode", book: "Book", "box.truck": "DeliveryTruck", "bubble.left": "Chat", calendar: "Calendar", "calendar.badge.clock": "EventSchedule", camera: "Camera", "camera.fill": "Camera", car: "Car",
  cart: "ShoppingCart", "cart.badge.minus": "ShoppingCartMinus", "chart.bar": "ChartBar", checklist: "TaskComplete", checkmark: "Checkmark", "checkmark.circle": "CheckmarkOutline", "checkmark.circle.fill": "CheckmarkFilled", "checkmark.seal": "Certificate", "checkmark.square.fill": "CheckboxCheckedFilled", "minus.square": "CheckboxIndeterminate", square: "Checkbox",
  "chevron.left": "ChevronLeft", "chevron.right": "ChevronRight", "chevron.down": "ChevronDown", "chevron.up": "ChevronUp", circle: "RadioButton", "circle.inset.filled": "RadioButtonChecked", "circle.lefthalf.filled": "InProgress", clock: "Time", "clock.arrow.circlepath": "RecentlyViewed", "clock.badge.checkmark": "Time", "clock.badge.exclamationmark": "Alarm",
  creditcard: "Purchase", "cup.and.saucer": "Cafe", "delete.left": "Delete", desktopcomputer: "Screen", doc: "Document", "doc.badge.ellipsis": "DocumentUnknown", "doc.on.doc": "Copy", "doc.richtext": "DocumentPdf", "doc.text": "Document", "doc.text.viewfinder": "Receipt", "doc.viewfinder": "Scan",
  "ellipsis.circle": "OverflowMenuHorizontal", envelope: "Email", "eurosign.square": "CurrencyEuro", exclamationmark: "ArrowUp", "exclamationmark.2": "WarningAltFilled", "exclamationmark.arrow.triangle.2.circlepath": "WarningAlt", "exclamationmark.circle": "Warning", "exclamationmark.triangle": "WarningAlt", externaldrive: "StoragePool",
  faceid: "FaceActivated", "flag.checkered": "Flag", graduationcap: "Education", "hand.raised": "Locked", hourglass: "Hourglass", key: "Password", "laptopcomputer.and.arrow.down": "Laptop", link: "Link", "list.bullet.rectangle": "ListBoxes", "list.number": "ListNumbered",
  lock: "Locked", "lock.fill": "Locked", "lock.open.fill": "Unlocked", "lock.shield": "Security", magnifyingglass: "Search", map: "Map", "mappin.and.ellipse": "LocationFilled", "mappin.circle": "Location", minus: "Subtract", "minus.circle": "SubtractAlt", paperplane: "SendAlt", "pause.circle": "PauseOutline", "pause.fill": "PauseFilled",
  pencil: "Edit", percent: "Percentage", person: "User", "person.2": "UserMultiple", "person.badge.plus": "UserFollow", "person.crop.circle": "UserAvatar", "person.crop.circle.badge.exclamationmark": "UserAvatar", "person.crop.circle.badge.questionmark": "UserAvatar", "person.crop.rectangle": "UserProfile", "person.fill.questionmark": "User", "person.fill.viewfinder": "UserAvatarFilled", "person.text.rectangle": "Identification",
  phone: "Phone", "phone.badge.waveform": "PhoneOutgoing", photo: "Image", "photo.on.rectangle": "ImageCopy", "play.fill": "PlayFilledAlt", plus: "Add", "plus.circle": "AddAlt", "plus.square.on.square": "DocumentAdd", "point.topleft.down.to.point.bottomright.curvepath": "Roadmap", printer: "Printer", "qrcode.viewfinder": "QrCode", "questionmark.circle": "Help",
  shippingbox: "Package", "shippingbox.and.arrow.backward": "Return", signature: "Pen", "square.and.arrow.up": "Share", "square.grid.2x2": "Grid", "square.and.pencil": "Edit", "square.split.2x1": "SplitScreen", "square.stack.3d.up": "InventoryManagement", stethoscope: "Tools", "stop.fill": "StopFilledAlt", storefront: "Store", "sun.max": "Home", tag: "Tag", "text.bubble": "AddComment", timer: "Timer", touchid: "FingerprintRecognition", trash: "TrashCan",
  tray: "Email", "tray.and.arrow.down": "Download", "tray.and.arrow.up": "Export", "tray.full": "Ticket", "wifi.exclamationmark": "CloudOffline", "wifi.slash": "WifiOff", "wrench.adjustable": "ToolKit", xmark: "Close", "xmark.circle": "CloseOutline", "xmark.circle.fill": "CloseFilled", "xmark.octagon": "Misuse",
};

/** Eigene Strichsymbole des Entwurfs, 24 × 24, Strichstärke 1,9 mit runden Enden. Sie gehen gleichnamigen von Carbon vor. */
const circle = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
const own = {
  "nx.today": "M4 6h16M4 12h16M4 18h10", "nx.order": "M14.5 6.5a4 4 0 0 0-5 5L4 17l3 3 5.5-5.5a4 4 0 0 0 5-5L15 12l-3-3z",
  "nx.parts": "M12 3l8 4.5v9L12 21l-8-4.500v-9zM4 7.5l8 4.5 8-4.500M12 12v9", person: `${circle(12, 8, 4)}M4 20c1-4 4-6 8-6s7 2 8 6`,
  "nx.scan": "M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 9v6M12 9v6M16 9v6",
  "mappin.circle": `M12 21s7-6.500 7-12a7 7 0 0 0-14 0c0 5.500 7 12 7 12z${circle(12, 9, 2.5)}`, "nx.go": "M20 4L4 11l7 2 2 7z",
  phone: "M6 3h3l2 5-2.500 1.500a11 11 0 0 0 6 6L16 13l5 2v3a3 3 0 0 1-3 3A15 15 0 0 1 3 6a3 3 0 0 1 3-3z",
  "chevron.left": "M15 5l-7 7 7 7", "chevron.right": "M9 5l7 7-7 7", "chevron.down": "M5 9l7 7 7-7", "chevron.up": "M5 15l7-7 7 7",
  "ellipsis.circle": ["M6 12h.01M12 12h.01M18 12h.01", 3], xmark: "M6 6l12 12M18 6L6 18", "nx.bolt": "M13 3L6 13h5l-1 8 7-10h-5z", plus: "M12 5v14M5 12h14", minus: "M5 12h14", checkmark: "M5 12.500l4.500 4.500L19 7.500",
  "pause.fill": ["M9 6v12M15 6v12", 2.6],
};

const missing = Object.entries(map).filter(([, carbon]) => !icons[carbon]);
if (missing.length) { console.error("Bei Carbon nicht vorhanden:", missing.map((m) => m.join(" → ")).join(", ")); process.exit(1); }

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
const info = { author: "xcode", version: 1 }, write = (path, value) => writeFileSync(target + path, `${JSON.stringify(value, null, 2)}\n`);
write("Contents.json", { info });
const save = (name, svg) => {
  const folder = `${name}.imageset/`;
  mkdirSync(target + folder, { recursive: true });
  writeFileSync(`${target}${folder}icon.svg`, `${svg}\n`);
  write(`${folder}Contents.json`, { images: [{ filename: "icon.svg", idiom: "universal" }], info, properties: { "preserves-vector-representation": true, "template-rendering-intent": "template" } });
};
for (const [name, line] of Object.entries(own)) {
  const [d, width] = Array.isArray(line) ? line : [line, 1.9];
  save(name, `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="${d}" fill="none" stroke="#000" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/></svg>`);
}
for (const [name, carbon] of Object.entries(map).filter(([name]) => !own[name])) {
  const svg = renderToStaticMarkup(createElement(icons[carbon], { size: 32 }));
  // Hilfsflächen von Carbon ohne Füllung stören die Umwandlung in Xcode
  const shapes = [...svg.matchAll(/<(path|circle|rect|polygon|ellipse)\b[^>]*?(?:\/>|><\/\1>)/g)].map((m) => m[0]).filter((s) => !/fill="none"|data-icon-path="inner-path"/.test(s)).map((s) => s.replace(/ (class|style|data-[\w-]+)="[^"]*"/g, "").replace(/><\/\w+>$/, "/>"));
  save(name, `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${shapes.join("")}</svg>`);
}
console.log(`${new Set([...Object.keys(map), ...Object.keys(own)]).size} Symbole`);
