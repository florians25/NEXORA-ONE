"""Startet nexora-dos.exe in einer echten Windows-Konsole (ConPTY), prüft das erste Bild und beendet das Programm mit der Tastatur."""
import re
import sys
import threading
import time

from winpty import PtyProcess

seen = []
program = PtyProcess.spawn([sys.argv[1], "nexora.invalid"], dimensions=(40, 120))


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
