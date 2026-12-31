"""Vergleicht das unter Windows gedruckte Blatt mit dem PDF: gleiche Seitenzahl, gleiches Format, gleiche Stellen schwarz."""
import base64
import sys
import time

import numpy as np
import pymupdf

folder = sys.argv[1]
for _ in range(60):  # der Druckdienst schreibt die Datei nach dem Auftrag
    try:
        printed = pymupdf.open(f"{folder}/ist.pdf")
        break
    except Exception:
        time.sleep(1)
else:
    sys.exit("Es kam kein Blatt aus dem Drucker")
wanted = pymupdf.open(f"{folder}/soll.pdf")


def dark(page):
    p = page.get_pixmap(dpi=100, colorspace=pymupdf.csGRAY)
    return np.frombuffer(p.samples, np.uint8).reshape(p.h, p.stride)[:1169, :826] < 140


def near(a):
    out = a.copy()
    for y in (-2, -1, 0, 1, 2):
        for x in (-2, -1, 0, 1, 2):
            out |= np.roll(a, (y, x), (0, 1))
    return out


print("Seiten:", len(printed), len(wanted), "Format:", printed[0].rect, wanted[0].rect)
assert len(printed) == len(wanted)
print("BILD", base64.b64encode(printed[0].get_pixmap(dpi=80, colorspace=pymupdf.csGRAY).tobytes("png")).decode(), "ENDE")
for a, b in zip(printed, wanted):
    x, y = dark(a), dark(b)
    missing, extra = (y & ~near(x)).sum() / y.sum(), (x & ~near(y)).sum() / x.sum()
    print(f"fehlt {missing:.2%}, zu viel {extra:.2%}")
    assert missing < 0.02 and extra < 0.02
print("ok: gedrucktes Blatt gleicht dem PDF")

# Bon: Der Treiber darf Papier und Seitenzahl selbst bestimmen, an den Stellen im Druckbild ändert das nichts
import json

for _ in range(60):
    try:
        bon = pymupdf.open(f"{folder}/bon.pdf")
        break
    except Exception:
        time.sleep(1)
else:
    sys.exit("Es kam kein Bon aus dem Drucker")
plan = json.load(open(f"{folder}/bon.json", encoding="utf-8"))
print("Bon:", len(bon), [tuple(round(v) for v in p.rect) for p in bon], "soll", round(plan["width"]), round(plan["height"]))
sheets = []
for p in bon:
    m = p.get_pixmap(dpi=144, colorspace=pymupdf.csGRAY)
    print("BON", base64.b64encode(p.get_pixmap(dpi=72, colorspace=pymupdf.csGRAY).tobytes("png")).decode(), "ENDE")
    sheets.append(np.frombuffer(m.samples, np.uint8).reshape(m.h, m.stride)[:, : m.w])
# Lage und Maßstab aus der ersten doppelten Linie, sie reicht über die ganze Breite
first, rule = sheets[0], plan["bars"][0]
rows = [y for y in range(len(first)) if (first[y] < 140).sum() > 0 and (first[y] < 140).sum() == max((r < 140).sum() for r in first)]
line = np.flatnonzero(first[rows[0]] < 140)
left, scale = line[0], (line[-1] - line[0] + 1) / rule["width"]
top = rows[0] - rule["y"] * scale
print("Maßstab", scale / 2, "links", left / 2, "oben", top / 2)
assert 0.95 < scale / 2 <= 1.01
# Getrennt wird nur zwischen zwei Zeilen; jedes Stück beginnt an einer erlaubten Höhe
start = found = pieces = 0
marks = plan["bars"] + [{**i, "x": i["x"] + (i["width"] - i["height"]) / 2, "width": i["height"]} for i in plan["images"]]
for sheet in sheets:
    room = len(sheet) / scale
    end = max([b for b in plan["breaks"] if start + 1 < b <= start + room]) if start + room < plan["height"] else plan["height"]
    for b in marks:
        if not start <= b["y"] < end:
            continue
        assert b["y"] + b["height"] <= end + 0.01, "Balken zerschnitten"
        x, y = int(left + (b["x"] + b["width"] / 2) * scale), int(top + (b["y"] - start + b["height"] / 2) * scale)
        found += sheet[max(0, y - 1) : y + 2, max(0, x - 1) : x + 2].min() < 140
    start, pieces = end, pieces + 1
print(f"{found} von {len(marks)} Stellen bedruckt, {pieces} Stücke")
assert pieces > 1 and found == len(marks)
print("ok: Bon stimmt")
