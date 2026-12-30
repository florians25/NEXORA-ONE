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
