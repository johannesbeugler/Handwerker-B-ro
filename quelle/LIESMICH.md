# Handwerker-Büro – Offline-App (Quelle)

Die Offline-App wird aus dem Claude-Artifact gebaut (`handwerker-app/index.html`). Das Artifact bleibt unverändert.

Neu bauen (nach Änderungen am Artifact):

    python3 build.py /mnt/project-files/handwerker-app /tmp/out /mnt/project-files/handwerker-offline-quelle/lib [firebase-config.json]
    # Mit Firebase-Konfiguration: gemeinsame Daten (Firestore, Anmeldung). Ohne: Daten nur auf dem Gerät (IndexedDB).
    # Ergebnis in das GitHub-Repo (GitHub Pages) pushen → Apps aktualisieren sich beim nächsten Öffnen mit Internet.

`build.py` bricht ab, wenn sich eine der ersetzten Stellen im Artifact geändert hat.

Dateien:
- `offline.js` – ersetzt `claude.use()`: downloads (Datei-Download), dictation (Web Speech API),
  sample (Claude API mit eigenem Schlüssel über @anthropic-ai/sdk, sonst Tesseract-Texterkennung +
  Katalogabgleich), db/user → abgelehnt, App speichert dann in localStorage. Karte „Offline-App“ in Einstellungen.
- `sw.js` – Service Worker (App-Hülle vorab, Texterkennung beim ersten Gebrauch in den Cache).
- `lib/` – jspdf 4.2.1, jspdf-autotable 5.0.9, pdf-lib 1.17.1, tesseract.js 7.0.0 + core 6.1.2 (nur LSTM),
  deu.traineddata (4.0.0_best_int), anthropic.min.js (@anthropic-ai/sdk 1.21.0, mit esbuild als IIFE gebündelt).

Seit 18.12.2026:
- `firebase.js` – gemeinsamer Speicher über Firestore (persistentLocalCache, offline schreiben, später abgleichen) +
  E-Mail/Passwort-Anmeldung. Schreibt ohne auf den Server zu warten. `firestore.rules` mit __EMAIL1__/__EMAIL2__ ersetzen.
- `lib/firebase.min.js` – firebase 13.5.1 gebündelt aus `fb-entry.js` (esbuild IIFE → window.FB).
- `lib/pdfjs/` – pdfjs-dist 4.10.38 legacy (Beleg-PDFs).
- Ohne Firebase: IndexedDB-Speicher in offline.js (gleiche doc/collection/onSnapshot-Schnittstelle wie der Claude-Speicher).
- App-Update: sw.js-Version = Hash der Dateien; neue Version → Service Worker tauscht → Seite lädt einmal neu.
- Getestet mit Firebase-Emulator (firebase-tools@14, Java 21): zwei Nutzer, offline schreiben, Abgleich, fremdes Konto gesperrt.
