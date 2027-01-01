// Erzeugt die Symbole der App aus den Carbon-Symbolen (Apache-2.0), die auch Kundenportal und Kasse benutzen.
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

const missing = Object.entries(map).filter(([, carbon]) => !icons[carbon]);
if (missing.length) { console.error("Bei Carbon nicht vorhanden:", missing.map((m) => m.join(" → ")).join(", ")); process.exit(1); }

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
const info = { author: "xcode", version: 1 }, write = (path, value) => writeFileSync(target + path, `${JSON.stringify(value, null, 2)}\n`);
write("Contents.json", { info });
for (const [name, carbon] of Object.entries(map)) {
  const svg = renderToStaticMarkup(createElement(icons[carbon], { size: 32 }));
  // Hilfsflächen von Carbon ohne Füllung stören die Umwandlung in Xcode
  const shapes = [...svg.matchAll(/<(path|circle|rect|polygon|ellipse)\b[^>]*?(?:\/>|><\/\1>)/g)].map((m) => m[0]).filter((s) => !/fill="none"|data-icon-path="inner-path"/.test(s)).map((s) => s.replace(/ (class|style|data-[\w-]+)="[^"]*"/g, "").replace(/><\/\w+>$/, "/>"));
  const folder = `${name}.imageset/`;
  mkdirSync(target + folder);
  writeFileSync(`${target}${folder}icon.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${shapes.join("")}</svg>\n`);
  write(`${folder}Contents.json`, { images: [{ filename: "icon.svg", idiom: "universal" }], info, properties: { "preserves-vector-representation": true, "template-rendering-intent": "template" } });
}
console.log(`${Object.keys(map).length} Symbole`);
