"""Startet nexora-dos.exe in einer echten Windows-Konsole (ConPTY), prüft das erste Bild und beendet das Programm mit der Tastatur."""
import os
import re
import subprocess
import sys
import threading
import time

from winpty import PtyProcess

seen = []
# NEXORA_FENSTER: in dieser Konsole bleiben, statt ein eigenes Fenster zu öffnen
program = PtyProcess.spawn([sys.argv[1], "nexora.invalid"], dimensions=(40, 120), env=dict(os.environ, NEXORA_FENSTER="1"))


def read():
    try:
        while True:
            seen.append(program.read(4096))
    except EOFError:
        pass


def text():
    # Steuerzeichen entfernen, damit nur bleibt, was auf dem Bildschirm steht
    return re.sub(r"\x1b(\[[0-9;?]*[a-zA-Z]|\][^\x07]*\x07)", "", "".join(seen))


def wait(condition, seconds, what):
    end = time.time() + seconds
    while time.time() < end:
        if condition():
            print("ok:", what)
            return
        time.sleep(0.2)
    print("Bildschirm:", ascii(text()[-3000:]))
    program.terminate(force=True)
    sys.exit("Nicht erreicht: " + what)


threading.Thread(target=read, daemon=True).start()
wait(lambda: all(word in text() for word in ("Anmeldung", "E-Mail", "Passwort")), 60, "Anmeldemaske mit Umlauten und Rahmen")
program.write("test@example.org")
wait(lambda: "test@example.org" in text(), 15, "Tastatureingabe")
program.write("\x1b")
wait(lambda: "Die Eingaben verwerfen?" in text(), 15, "Rückfrage bei Esc")
program.write("j")
wait(lambda: not program.isalive(), 15, "Beenden")

# Ohne Vorgabe darf das Programm in ein eigenes Fenster wechseln, aber nie einfach verschwinden
name = os.path.basename(sys.argv[1])
seen.clear()
program = PtyProcess.spawn([sys.argv[1], "nexora.invalid"], dimensions=(40, 120), env={k: v for k, v in os.environ.items() if k != "NEXORA_FENSTER"})
threading.Thread(target=read, daemon=True).start()
wait(lambda: not program.isalive() or "Passwort" in text(), 90, "Start ohne Vorgabe")
if program.isalive():
    print("ok: läuft in dieser Konsole")
else:
    time.sleep(5)
    found = name in subprocess.run(["tasklist", "/FI", f"IMAGENAME eq {name}"], capture_output=True, text=True).stdout
    if not found:
        print("Bildschirm:", ascii(text()[-3000:]))
        sys.exit("Das Programm ist beendet, ohne ein Fenster zu öffnen")
    print("ok: läuft in eigenem Fenster")
subprocess.run(["taskkill", "/F", "/IM", name], capture_output=True)
