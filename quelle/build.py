#!/usr/bin/env python3
"""Baut aus dem Claude-Artifact (handwerker-app/index.html) die eigenständige Offline-App.

Aufruf:  python3 build.py <quelle/handwerker-app> <ziel/handwerker-offline> <lib-ordner>
<lib-ordner> enthält die heruntergeladenen Bibliotheken (siehe LIESMICH.md).
Das Artifact selbst wird nicht verändert.
"""
import hashlib, json, os, re, shutil, sys

src_dir, out_dir, lib_dir = sys.argv[1:4]
fb_conf = sys.argv[4] if len(sys.argv) > 4 else None  # JSON mit der Firebase-Web-Konfiguration (optional)
here = os.path.dirname(os.path.abspath(__file__))
html = open(os.path.join(src_dir, 'index.html'), encoding='utf-8').read()

def sub(old, new, count=1, regex=False):
    global html
    n = len(re.findall(old, html)) if regex else html.count(old)
    if n != count:
        sys.exit(f'Muster {old[:70]!r} {n}× gefunden, erwartet {count}× – Quelle hat sich geändert, build.py anpassen')
    html = re.sub(old, new, html) if regex else html.replace(old, new)

# 1) Kopf: Google Fonts → lokale Schrift, PWA-Angaben
sub('<link rel="preconnect" href="https://fonts.googleapis.com">\n', '')
sub(r'<link href="https://fonts\.googleapis\.com/css2\?[^"]+" rel="stylesheet">',
    '<link rel="manifest" href="manifest.webmanifest"><meta name="theme-color" content="#0d7680">'
    '<link rel="icon" href="icons/icon-192.png"><link rel="apple-touch-icon" href="icons/apple-touch-icon.png">'
    '<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">'
    '<meta name="apple-mobile-web-app-title" content="Büro">'
    '<style>@font-face{font-family:"Libre Franklin";font-weight:400 500;src:url(fonts/LibreFranklin-Regular.ttf) format("truetype")}'
    '@font-face{font-family:"Libre Franklin";font-weight:600 900;src:url(fonts/LibreFranklin-Bold.ttf) format("truetype")}</style>',
    regex=True)
html = re.sub(r'<meta name="claude:[^>]*>\n?', '', html)

# 2) Bibliotheken lokal statt vom CDN, Ersatz für Claude-Funktionen davor laden
sub('<script src="https://cdn.jsdelivr.net/npm/jspdf@4.2.1/dist/jspdf.umd.min.js"></script>',
    '<script src="offline.js"></script><script src="firebase-config.js"></script><script src="lib/firebase.min.js"></script>'
    '<script src="firebase.js"></script><script src="lib/jspdf.umd.min.js"></script>')
sub('<script src="https://cdn.jsdelivr.net/npm/jspdf-autotable@5.0.9/dist/jspdf.plugin.autotable.min.js"></script>',
    '<script src="lib/jspdf.plugin.autotable.min.js"></script>')
sub("loadScript('https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js')", "loadScript('lib/pdf-lib.min.js')")

# 3) Texte, die auf Claude verweisen
sub("${cloud?'Deine Daten werden in deinem Claude-Konto gespeichert und sind auf Handy und PC gleich.':'Die Cloud-Speicherung ist gerade nicht erreichbar. Daten liegen nur in diesem Browser.'}",
    "${window.HWoff?HWoff.where():''}")
sub("syncEl.textContent='☁ Gemeinsam gespeichert'", "syncEl.textContent=(window.HWoff?HWoff.label():'☁ Gemeinsam gespeichert')")
sub("toast('Claude liest den Beleg …')", "toast('Beleg wird gelesen …')")
sub("'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/pdf.min.mjs'", "new URL('lib/pdfjs/pdf.min.mjs',location.href).href")
sub("'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/legacy/build/pdf.worker.min.mjs'", "new URL('lib/pdfjs/pdf.worker.min.mjs',location.href).href")
sub("s.textContent='Claude liest die Bilder … das kann bis zu einer Minute dauern.'",
    "s.textContent='Bilder werden gelesen … das kann bis zu einer Minute dauern.'")
sub("'Claude wurde für diese App nicht erlaubt.'", "'KI nicht verfügbar.'")

# 4) Einstellungen um die Karte „Offline-App“ ergänzen
sub('einstellungen:vSettings}[view]', "einstellungen:()=>vSettings()+(window.HWoff?HWoff.card():'')}[view]")

sub('main.innerHTML=fn();', 'main.innerHTML=fn();window.HWoff?.afterRender?.(view);')

# 4b) Speichern sofort in den Speicher (Firebase/IndexedDB puffern selbst, auch offline)
sub("  if(cloud){try{await db.doc(base+col+'/'+item.id).set(", "  if(cloud||db){try{await db.doc(base+col+'/'+item.id).set(")
sub("  if(cloud){try{await db.doc(base+col+'/'+id).delete()}", "  if(cloud||db){try{await db.doc(base+col+'/'+id).delete()}")

# 5) Interne Funktionen für offline.js bereitstellen
sub('/* ---------- Start: Speicher verbinden ---------- */',
    'window.HW={S,all,KAT,katSearch,toast,render,put};\n/* ---------- Start: Speicher verbinden ---------- */')

if 'cdn.jsdelivr' in html or 'googleapis' in html:
    sys.exit('Es sind noch Verweise auf externe Server übrig')

# --- Ausgabe ---
if os.path.isdir(out_dir):
    shutil.rmtree(out_dir)
os.makedirs(out_dir)
def cp(a, b):
    os.makedirs(os.path.dirname(os.path.join(out_dir, b)) or out_dir, exist_ok=True)
    shutil.copyfile(a, os.path.join(out_dir, b))

open(os.path.join(out_dir, 'index.html'), 'w', encoding='utf-8').write(html)
cp(os.path.join(here, 'offline.js'), 'offline.js')
cp(os.path.join(here, 'manifest.webmanifest'), 'manifest.webmanifest')
cp(os.path.join(here, 'firebase.js'), 'firebase.js')
conf = json.load(open(fb_conf)) if fb_conf else None
open(os.path.join(out_dir, 'firebase-config.js'), 'w').write('window.HW_FIREBASE = ' + json.dumps(conf, indent=1) + ';\n')
for f in os.listdir(os.path.join(here, 'icons')):
    cp(os.path.join(here, 'icons', f), 'icons/' + f)
for f in os.listdir(os.path.join(src_dir, 'fonts')):
    cp(os.path.join(src_dir, 'fonts', f), 'fonts/' + f)
for rel in ['firebase.min.js', 'jspdf.umd.min.js', 'jspdf.plugin.autotable.min.js', 'pdf-lib.min.js', 'anthropic.min.js',
            'tesseract/tesseract.min.js', 'tesseract/worker.min.js',
            'tesseract/core/tesseract-core-lstm.wasm.js', 'tesseract/core/tesseract-core-simd-lstm.wasm.js',
            'tesseract/core/tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract/lang/deu.traineddata.gz',
            'pdfjs/pdf.min.mjs', 'pdfjs/pdf.worker.min.mjs']:
    cp(os.path.join(lib_dir, rel), 'lib/' + rel)

shell = ['./', './index.html', './offline.js', './firebase.js', './firebase-config.js', './lib/firebase.min.js', './manifest.webmanifest', './lib/jspdf.umd.min.js',
         './lib/jspdf.plugin.autotable.min.js', './lib/pdf-lib.min.js', './lib/anthropic.min.js',
         './fonts/LibreFranklin-Regular.ttf', './fonts/LibreFranklin-Bold.ttf',
         './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
         './lib/pdfjs/pdf.min.mjs', './lib/pdfjs/pdf.worker.min.mjs']
h = hashlib.sha256()
for p in shell[1:]:
    h.update(open(os.path.join(out_dir, p[2:]), 'rb').read())
h.update(open(os.path.join(here, 'sw.js'), 'rb').read())  # Änderungen am Service Worker ändern auch die Version
sw = open(os.path.join(here, 'sw.js'), encoding='utf-8').read()
sw = sw.replace('__VERSION__', h.hexdigest()[:10]).replace('__SHELL__', json.dumps(shell))
open(os.path.join(out_dir, 'sw.js'), 'w', encoding='utf-8').write(sw)
print('OK', out_dir, 'Version', h.hexdigest()[:10])
