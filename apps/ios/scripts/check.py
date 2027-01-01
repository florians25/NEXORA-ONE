#!/usr/bin/env python3
"""Prüft Projektdatei, Ressourcen und Texte der App ohne Xcode. Ersetzt keinen Bau."""
import json
import plistlib
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors: list[str] = []


def check(ok, message):
    if not ok:
        errors.append(message)


# ── Projektdatei: jede Kennung ist genau einmal definiert, jeder Verweis und jede Datei vorhanden ──
project = (ROOT / "NexoraOne.xcodeproj/project.pbxproj").read_text()
defined = re.findall(r"^\t\t([0-9A-F]{24})(?: /\*.*?\*/)? = \{", project, re.M)
check(len(defined) == len(set(defined)), "Kennung mehrfach definiert")
used = set(re.findall(r"\b[0-9A-F]{24}\b", project))
check(used == set(defined), f"Verweise ohne Ziel: {used - set(defined)}")
for opening, closing in ("{}", "()"):
    check(project.count(opening) == project.count(closing), f"Klammern {opening}{closing} unausgeglichen")
for name in ("Base.xcconfig", "Debug.xcconfig", "Release.xcconfig", "Info.plist", "NexoraOne.entitlements"):
    check((ROOT / "Config" / name).is_file() and f"path = {name};" in project, f"Config/{name}")
for folder in re.findall(r"isa = PBXFileSystemSynchronizedRootGroup;\n\t\t\tpath = (\w+);", project):
    check(any((ROOT / folder).rglob("*.swift")), f"Ordner {folder} ohne Quelltext")
for setting in ("INFOPLIST_FILE", "CODE_SIGN_ENTITLEMENTS"):
    for path in re.findall(rf"\t{setting} = ([^;]+);", project):
        check((ROOT / path).is_file(), f"{setting}: {path}")
check((ROOT / re.search(r"relativePath = (\w+);", project)[1] / "Package.swift").is_file(), "Swift-Paket fehlt")
scheme = ET.parse(ROOT / "NexoraOne.xcodeproj/xcshareddata/xcschemes/NexoraOne.xcscheme")
for ref in scheme.iter("BuildableReference"):
    check(re.search(rf"\t\t{ref.get('BlueprintIdentifier')} /\* {ref.get('BlueprintName')} \*/ = \{{\n\t\t\tisa = PBXNativeTarget;", project), f"Schema: {ref.attrib}")

# ── xcconfig: eingebundene Dateien und verwendete Variablen ──
for path in (ROOT / "Config").glob("*.xcconfig"):
    for include in re.findall(r'^#include "(.+)"', path.read_text(), re.M):
        check((path.parent / include).is_file(), f"{path.name}: {include}")

# ── plist, Rechte, Datenschutz ──
info = plistlib.loads((ROOT / "Config/Info.plist").read_bytes())
plistlib.loads((ROOT / "Config/NexoraOne.entitlements").read_bytes())
privacy = plistlib.loads((ROOT / "NexoraOne/Resources/PrivacyInfo.xcprivacy").read_bytes())
check(privacy["NSPrivacyTracking"] is False, "Datenschutzangaben")
sources = {p: p.read_text() for p in ROOT.glob("NexoraOne/**/*.swift")}
code = "\n".join(sources.values())
# Begründung genau für das, was die App benutzt
for key, pattern in {"NSCameraUsageDescription": r"DataScannerViewController|\.camera", "NSFaceIDUsageDescription": "LAContext", "NSMicrophoneUsageDescription": "AVAudio|SFSpeech", "NSLocationWhenInUseUsageDescription": "CLLocation", "NSLocalNetworkUsageDescription": "NWConnection"}.items():
    check((key in info) == bool(re.search(pattern, code)), f"{key} passt nicht zum Quelltext")
check("WKWebView" not in code, "WebView ist nicht erlaubt")

# ── Bilder ──
for contents in (ROOT / "NexoraOne/Resources/Assets.xcassets").rglob("Contents.json"):
    for image in json.loads(contents.read_text()).get("images", []):
        data = (contents.parent / image["filename"]).read_bytes()
        check(data[:8] == b"\x89PNG\r\n\x1a\n" and int.from_bytes(data[16:20]) == int.from_bytes(data[20:24]) == 1024 and data[25] == 2, f"{image['filename']}: 1024×1024 ohne Alphakanal erwartet")

icon = ROOT / "NexoraOne/Resources/AppIcon.icon"
for group in json.loads((icon / "icon.json").read_text())["groups"]:
    for layer in group["layers"]:
        check(ET.parse(icon / "Assets" / layer["image-name"]).getroot().get("viewBox") == "0 0 1024 1024", f"Symbol: {layer['image-name']}")
# Eigene Oberfläche: Symbole aus der eigenen Sammlung, keine Leisten, Menüs und Auswahlen des Systems
symbols = {p.parent.name.removesuffix(".imageset") for p in (ROOT / "NexoraOne/Resources/Icons.xcassets").glob("*.imageset/Contents.json")}
for path, text in sources.items():
    named = set(re.findall(r'\b(?:Symbol\(|icon: |symbol: )"([^"]+)"', text)) | {n for m in re.findall(r'\b(?:Symbol\(|icon: |symbol: |symbol: String \{|(?:let|var|,) icon = )([^\n]*)', text) for n in re.findall(r'[?:] "([a-z][\w.]+)"', m) if "." in n and not n.startswith(("cash.", "sale.", "sync."))}
    check(named <= symbols, f"{path.name}: Symbole fehlen in Icons.xcassets: {sorted(named - symbols)}")
    if path.parent.name != "Kit":
        found = re.search(r"systemImage:|Image\(systemName|\.navigationTitle\(|\bDatePicker\(|\bPicker\(|\bStepper\(|\bMenu \{|\bForm \{|\bList[ (]\{?|\.confirmationDialog\(|\.alert\(|\.searchable\(|NavigationSplitView|glassEffect|\.font\(\.(?!nx)", text)
        check(not found, f"{path.name}: Bedienelement des Systems statt aus App/Kit: {found and found[0]}")
fonts = {p.name for p in (ROOT / "NexoraOne/Resources/Fonts").glob("*.ttf")}
check(fonts and (ROOT / "NexoraOne/Resources/Fonts").glob("*.txt"), "Schrift oder ihre Lizenz fehlt")

# ── Texte ──
def catalog(name):
    strings = json.loads((ROOT / "NexoraOne/Resources" / name).read_text())["strings"]
    out = {}
    for key, entry in strings.items():
        values = []
        for lang in ("de", "en"):
            text = entry.get("localizations", {}).get(lang, {})
            forms = text.get("variations", {}).get("plural")
            # Mit Mehrzahl braucht jede Sprache beide Formen
            values += [(forms.get(n) or {}).get("stringUnit", {}).get("value", "") for n in ("one", "other")] if forms else [text.get("stringUnit", {}).get("value", "")]
        check(all(values), f"{name}: {key} unvollständig")
        placeholders = [re.findall(r"%(?:lld|@)", v) for v in values]
        check(all(p == placeholders[0] for p in placeholders), f"{name}: {key} mit verschiedenen Platzhaltern")
        out[key] = placeholders[0]
    return out


texts, info_texts = catalog("Localizable.xcstrings"), catalog("InfoPlist.xcstrings")
check({k for k in info if k.endswith("UsageDescription")} <= info_texts.keys(), "Begründungen nicht übersetzt")
swift = {p.name: p.read_text() for p in (ROOT / "Core/Sources/NexoraCore").glob("*.swift")}
wanted = set(re.findall(r'"((?:error|signOut|sync)\.\w+)"', swift["AppModel.swift"])) | set(re.findall(r'\.key\("([\w.]+)"\)', code))
# L("…") sowie die Auswahl zwischen festen Schlüsseln in einem Aufruf
for call in re.findall(r"\bL\(((?:[^()]|\([^()]*\))*)\)", code):
    wanted |= {s for s in re.findall(r'"([a-z]\w*(?:\.\w+)+)"', call)}
wanted |= set(re.findall(r'\bL\("([\w.]+)"[,)]', code))
families = {
    "order.status.": r"enum OrderStatus.*?\{\s*case (.*?)\n", "order.action.": r"enum OrderStatus.*?\{\s*case (.*?)\n",
    "item.": r"enum ItemState.*?case (.*?) \}", "position.": r"enum PositionKind.*?case (.*?) \}",
    "material.kind.": r"struct Withdrawal.*?enum Kind.*?case (.*?) \}", "condition.": r"enum Condition.*?case (.*?) \}", "op.timer.": r"struct TimerCommand.*?enum Action.*?case (.*?) \}",
}
core = "\n".join(swift.values())
for prefix, pattern in families.items():
    names = re.search(pattern, core, re.S)[1]
    wanted |= {prefix + (raw or name) for name, raw in re.findall(r'`?(\w+)`?(?: = "(\w+)")?(?:,|$)', names)}
wanted |= {"op." + raw for raw in re.findall(r'"([a-z]+\.[a-z_]+)"', re.search(r"enum Action: String, Codable, Sendable \{\n(.*?)\n    \}", swift["Operation.swift"], re.S)[1])}
wanted |= {f"ticket.{kind}.{s}" for kind in ("status", "action") for s in "new approval in_progress waiting resolved closed rejected cancelled".split()}
wanted |= {f"priority.{n}" for n in range(1, 5)} | {f"capture.{k}" for k in "receipt ticket order partner asset".split()} | {f"field.{f}" for f in ("State Result Status WorkSummary InternalNote status measured result note deviceName " + " ".join(re.findall(r'\("(\w+)", \\\.\w+\)', swift["WorkspaceShop.swift"])) + " backupDuty accessDuty priority budgetLimit").split()}
wanted |= {f"wait.{w}" for w in "customer supplier appointment".split()} | {f"asset.type.{a}" for a in "workstation server network printer mobile other".split()} | {f"order.type.{o}" for o in "onsite remote installation maintenance project".split()}
wanted |= {"material.kind.return", "material.kind.loss"}
# Werkstatt, Inventur und Lager: Werte kommen vom Server, deshalb hier je Liste vollständig
shop = {
    "repair.status": "registered received diagnosis waiting_approval parts in_repair external quality ready handed_over closed cancelled", "repair.step": "received diagnosis waiting_approval parts in_repair external quality ready handed_over closed cancelled",
    "repair.issue": "symptom condition accessories serialNumber backupDuty accessDuty diagnosis workSummary note " + " ".join(sorted(set(re.findall(r'"(REPAIR_\w+)"', (ROOT.parent.parent / "packages/domain/src/repair.ts").read_text().split("export function checkRepairChange")[1].split("export function repairProgress")[0])))),
    "repair.outcome": "no_fault not_repairable declined", "repair.backup": "customer provider not_needed", "repair.access": "not_needed customer_present on_request vault", "repair.kind": "diagnosis repair quality", "repair.phase": "diagnosis quality",
    "cash.method": "cash card split", "cash.type": "transit_in private_in transit_out private_out expense", "cash.kind": "sale invoice_payment void return opening deposit withdrawal difference aborted",
    "cash.taxClass": "standard reduced", "cash.refund": "cash card voucher", "shop.price.status": "active planned ended", "shop.promo.status": "active planned draft ended", "shop.coupon.status": "active planned ended blocked", "shop.coupon.kind": "advert coupon", "shop.coupon.p": "CASH_COUPON_MINIMUM CASH_COUPON_SCOPE", "cash.period": "today yesterday week month",
    "road": "on_the_way delayed", "road.outcome": "queued sent recorded suppressed failed portal off disabled opted_out no_address", "hold": "absent material access postponed clarify",
    "counter.action": " ".join(re.search(r"enum CounterAction.*?case (.*?)\n", code, re.S)[1].split(", ")), "sale.payment": "card transfer", "sale.gap": " ".join(re.search(r"enum Gap.*?case (.*?) \}", "\n".join(swift.values()), re.S)[1].split(", ")),
    "worktime": "in break resume out", "rma.status": "requested approved shipped at_supplier returning received closed rejected cancelled", "rma.step": "approved shipped at_supplier returning received closed rejected cancelled",
    "rma.reaction": "repaired replaced credited rejected quoted", "oldPart.disposition": "customer supplier dispose keep", "rma.costBearer": "supplier own customer",
    "receipt.paid": "company cash private", "report.mail": "queued sent recorded failed suppressed returned", "estimate.status": "sent accepted rejected superseded expired",
    "repair.filePhase": "intake work handover", "photo.phase": "none before after", "check": "passed failed not_applicable open", "intake.ticket": "auto yes no", "handover.way": "pickup delivery shipping disposed", "device.status": "planned stock active in_repair lost retired disposed",
    "device.kind": "ticket repair order delivery issue return status",
    "device.carrier": "erased destroyed retained none", "device.spec": "os cpu ram storage hostname ip mac firmware phone imei url registrar nameserver issuer release", "count.set": "found missing open",
    "pick": "open done waiting", "pick.refused": "pick post handover", "pick.shipping": "carrier own pickup", "stock.state": "available reserved blocked defective", "serial.status": "new in_stock delivered installed consumed lost scrapped returned_supplier voided", "hit": "repair ticket order asset serial product location", "scanned": "waiting found misplaced repeated new unknown ambiguous foreign rejected counted extra place complete notListed",
}
wanted |= {f"{family}.{value}" for family, values in shop.items() for value in values.split()}
# Mitteilungen: Schlüssel kommen vom Server
wanted |= {"push." + e for e in re.findall(r'"(ticket_\w+|sla_\w+)"', (ROOT.parent / "api/src/modules/mobile/push.ts").read_text())} | {"push.general"}
check(wanted <= texts.keys(), f"Texte fehlen: {sorted(wanted - texts.keys())}")
check(texts.keys() <= wanted, f"Texte ungenutzt: {sorted(texts.keys() - wanted)}")

if errors:
    print("\n".join(errors))
    sys.exit(1)
print(f"{len(defined)} Projektobjekte, {len(sources)} Quelldateien, {len(texts)} Texte in zwei Sprachen: keine Befunde")
