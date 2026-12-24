/* Handwerker-Büro – Service Worker: macht die App offline nutzbar */
const VERSION = 'e1e1c05597';
const CACHE = 'hwbuero-' + VERSION;
const SHELL = ["./", "./index.html", "./offline.js", "./firebase.js", "./firebase-config.js", "./lib/firebase.min.js", "./manifest.webmanifest", "./lib/jspdf.umd.min.js", "./lib/jspdf.plugin.autotable.min.js", "./lib/pdf-lib.min.js", "./lib/anthropic.min.js", "./fonts/LibreFranklin-Regular.ttf", "./fonts/LibreFranklin-Bold.ttf", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon.png", "./lib/pdfjs/pdf.min.mjs", "./lib/pdfjs/pdf.worker.min.mjs"];
self.addEventListener('install', e => {
  // Dateien am Browser-Zwischenspeicher vorbei holen, sonst kann die neue Version mit alten Dateien gefüllt werden
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(async u => {
    const r = await fetch(new Request(u, { cache: 'reload' }));
    if (!r.ok) throw new Error('Laden fehlgeschlagen: ' + u);
    await c.put(u, r);
  }))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    // Texterkennung (groß) aus alter Version übernehmen, Rest löschen
    for (const k of await caches.keys()) {
      if (k === CACHE || !k.startsWith('hwbuero-')) continue;
      const old = await caches.open(k), now = await caches.open(CACHE);
      for (const req of await old.keys()) if (req.url.includes('/lib/tesseract/') && !(await now.match(req))) await now.put(req, await old.match(req));
      await caches.delete(k);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (req.mode === 'navigate') {
    // Seite immer aus dem Speicher (passt zur übrigen App-Version); neue Versionen kommen über das SW-Update
    e.respondWith((async () => {
      const c = await caches.open(CACHE);
      return (await c.match('./index.html')) || fetch(req);
    })());
    return;
  }
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    const net = await fetch(req);
    if (net.ok) c.put(req, net.clone());
    return net;
  })());
});
