"""Startet nexora-dos.exe unter einem echten Windows wie per Doppelklick: eigenes Fenster, kein Terminal, Tasten kommen an, Schließen beendet das Programm."""
import base64
import ctypes
import io
import json
import os
import subprocess
import sys
import tempfile
import time
from ctypes import wintypes

from PIL import ImageGrab

user = ctypes.WinDLL("user32", use_last_error=True)
user.SetProcessDPIAware()
exe = os.path.abspath(sys.argv[1])
name = os.path.basename(exe)
TERMINALS = ("ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS")


def windows():
    found = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def each(handle, _):
        if user.IsWindowVisible(handle):
            title, kind = ctypes.create_unicode_buffer(300), ctypes.create_unicode_buffer(300)
            user.GetWindowTextW(handle, title, 300)
            user.GetClassNameW(handle, kind, 300)
            found.append((handle, kind.value, title.value))
        return True

    user.EnumWindows(each, 0)
    return found


def ours():
    return [w for w in windows() if w[1] == "Chrome_WidgetWin_1" and w[2].startswith("Nexora One")]


def running():
    return name in subprocess.run(["tasklist", "/FI", f"IMAGENAME eq {name}"], capture_output=True, text=True).stdout


def picture(title):
    image = ImageGrab.grab()
    small = image.convert("P", palette=1, colors=32)
    data = io.BytesIO()
    small.save(data, "PNG", optimize=True)
    text = base64.b64encode(data.getvalue()).decode()
    print("BILD", title)
    for i in range(0, len(text), 4000):
        print(text[i:i + 4000])
    print("ENDE")
    return image.convert("RGB")


def wait(condition, seconds, what):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            print("ok:", what)
            return
        time.sleep(0.3)
    print("Fenster:", ascii(windows()))
    picture("fehler")
    subprocess.run(["taskkill", "/F", "/IM", name], capture_output=True)
    sys.exit("Nicht erreicht: " + what)


def blue(box):
    image = ImageGrab.grab(box).convert("RGB")
    pixels = list(image.resize((60, 40), 0).getdata())
    return sum(1 for p in pixels if p == (0, 0, 128)) / len(pixels)


def press(code):
    user.keybd_event(code, 0, 0, 0)
    user.keybd_event(code, 0, 2, 0)
    time.sleep(0.08)


before = {w[0] for w in windows() if w[1] in TERMINALS}
os.environ["NEXORA_CONFIG_DIR"] = tempfile.mkdtemp()
# Wie der Explorer: ohne Konsole des Aufrufers
os.startfile(exe, arguments="nexora.invalid")
wait(ours, 90, "eigenes Fenster")
handle = ours()[0][0]
rect = wintypes.RECT()


def box():
    user.GetWindowRect(handle, ctypes.byref(rect))
    return (max(0, rect.left), max(0, rect.top), rect.right, rect.bottom)


wait(lambda: blue(box()) > 0.5, 30, "blauer Schirm")
time.sleep(2)
extra = [w for w in windows() if w[1] in TERMINALS and w[0] not in before]
if extra:
    sys.exit("Ein Terminal ist offen: " + ascii(extra))
print("ok: kein Terminal")
user.SetForegroundWindow(handle)
first = picture("start")
for letter in "TEST":
    press(ord(letter))
time.sleep(1)
second = picture("getippt")
if first.crop(box()).tobytes() == second.crop(box()).tobytes():
    sys.exit("Nach dem Tippen sieht alles aus wie vorher")
# Deutsche Tastatur: Umlaut und ein Akzent aus zwei Tasten kommen ohne Eingabefeld im Fenster an
user.LoadKeyboardLayoutW.restype = ctypes.c_void_p
user.LoadKeyboardLayoutW.argtypes = [wintypes.LPCWSTR, wintypes.UINT]
user.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, ctypes.c_void_p, ctypes.c_void_p]
german = user.LoadKeyboardLayoutW("00000407", 1)
user.PostMessageW(handle, 0x0050, None, german)  # WM_INPUTLANGCHANGEREQUEST
time.sleep(1)
for code in (0xDE, 0xDD, ord("E")):  # ä, dann Akut und e
    press(code)
time.sleep(1)
third = picture("umlaute")
if second.crop(box()).tobytes() == third.crop(box()).tobytes():
    sys.exit("Umlaut und Akzent kamen nicht an")
user.PostMessageW(handle, 0x0010, 0, 0)  # WM_CLOSE, wie das X am Fenster
wait(lambda: not ours(), 15, "Fenster geschlossen")
wait(lambda: not running(), 20, "Programm beendet")

# Kundenanzeige: eigenes Programm, bildschirmfüllend, liest den Stand der Kasse. Hier gibt es nur einen Bildschirm, darum der Hauptbildschirm.
folder = os.path.join(os.environ["NEXORA_CONFIG_DIR"], "Nexora")
os.makedirs(folder, exist_ok=True)
stand = {"state": "sale", "company": "Beispiel GmbH", "lines": [{"quantity": "2 Stück", "text": "Patchkabel 2 m", "gross": "9,80"}, {"quantity": "1 Stück", "text": "Toner schwarz", "gross": "79,90"}], "discount": "", "gross": "89,70", "given": "", "change": ""}
with open(os.path.join(folder, "anzeige.json"), "w", encoding="utf-8") as f:
    json.dump(stand, f)
os.environ["NEXORA_ANZEIGE"] = "hauptbildschirm"
os.startfile(exe, arguments="--anzeige")
display = lambda: [w for w in ours() if "Kundenanzeige" in w[2]]
wait(display, 90, "Kundenanzeige offen")
handle = display()[0][0]
full = (user.GetSystemMetrics(0), user.GetSystemMetrics(1))
wait(lambda: box() == (0, 0) + full, 40, "Kundenanzeige füllt den Bildschirm")
time.sleep(2)
shown = picture("anzeige")
amber = sum(1 for p in shown.resize((120, 80), 0).getdata() if p == (232, 150, 20))
if amber < 200:
    sys.exit(f"Die Kundenanzeige zeigt nichts: {amber}")
if not os.path.exists(os.path.join(folder, "anzeige-offen.txt")):
    sys.exit("Das Lebenszeichen der Anzeige fehlt")
user.PostMessageW(handle, 0x0010, 0, 0)
wait(lambda: not running(), 20, "Kundenanzeige beendet")
