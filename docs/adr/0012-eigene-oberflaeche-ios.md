# ADR 0012: Eigene Oberfläche in der iOS-App

Stand: 31.12.2026 · Angenommen

## Anlass

Die App sah aus wie jede App mit Standardelementen von Apple und änderte ihr Aussehen mit jeder iOS-Version. Gewünscht ist ein eigenes, dichtes Bild wie in einem ERP-Programm, mit farbigen Knöpfen.

## Entscheidung

- Kopfzeile, Reiter, Karten, Knöpfe, Auswahl- und Datumsfelder, Rückfragen und Meldungen zeichnet die App selbst (`NexoraOne/App/Kit`), weiter in Swift und SwiftUI. Kein WebView.
- Schrift IBM Plex Sans und Symbole aus Carbon, wie Kundenportal und Kasse im Browser.
- Mindestversion iOS 18, weil sich eigene Behälter für Listen und Auswahlen erst damit sauber bauen lassen.
- Abgleich, Offline-Betrieb und Fachlogik (`NexoraCore`) bleiben unverändert.

## Nachtrag vom 01.01.2027

Der Betreiber hat einen neuen Entwurf freigegeben: Liquid Glass, kaum gerundete Knöpfe, Blau der Marke. Die Oberfläche bleibt eigen, nutzt für Glasflächen aber ab iOS 26 `glassEffect` des Systems; auf iOS 18 ist es nachgebildet. Die Schrift ist jetzt die des Systems statt IBM Plex Sans, Abstände sind größer als im ersten Bild.

## Folgen

- Gleicher Aufbau auf iOS 18 und 26, das Glas unterscheidet sich leicht; neue Gestaltung von Apple wirkt nicht mehr von selbst.
- Bedienungshilfen sind unsere Aufgabe: Jeder Baustein trägt Bezeichnung, Wert und Zustand für VoiceOver, die Schrift wächst mit, Kontrast mindestens 4,5:1.
- Kamera, Fotoauswahl, Teilen, Drucken, PDF-Anzeige und Entsperren stellt weiterhin das System.
