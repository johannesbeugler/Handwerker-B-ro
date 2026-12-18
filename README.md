# Handwerker-Büro

Büro-App für alka elektrotechnik: Angebote, Rechnungen (inkl. E-Rechnung), Regieberichte, Lager, Kalender,
Belege und Buchhaltung. Läuft im Browser und als App auf dem iPhone/Android/PC, auch ohne Internet.
Daten liegen gemeinsam in Firebase (Firestore) und werden bei Internet automatisch abgeglichen.

- `app/` – die fertige App. Jeder Push nach `main` veröffentlicht sie automatisch über GitHub Pages.
  Installierte Apps holen sich die neue Version beim nächsten Öffnen mit Internet.
- `quelle/` – Bauskript und Ergänzungen (siehe `quelle/LIESMICH.md`). Die App wird aus dem Claude-Artifact gebaut:

      cp -r app/lib /tmp/lib
      python3 quelle/build.py <ordner-mit-artifact-index.html> app /tmp/lib quelle/firebase-config.json
      touch app/.nojekyll

- `quelle/firestore.rules` – Zugriffsregeln (in der Firebase-Konsole unter Firestore → Regeln eingefügt).
