/* Handwerker-Büro – gemeinsame Daten über Firebase (Firestore + Anmeldung).
   Läuft offline mit lokalem Zwischenspeicher und gleicht bei Internet automatisch ab.
   Aktiv nur, wenn firebase-config.js eine Konfiguration (window.HW_FIREBASE) setzt. */
(() => {
'use strict';
const C = window.HW_FIREBASE;
if (!C || !C.apiKey || !window.FB || !window.HWoff) return;
const F = window.FB;
const app = F.initializeApp(C);
const auth = F.initializeAuth(app, { persistence: [F.indexedDBLocalPersistence, F.browserLocalPersistence] });
const fs = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
if (C.emulator) { F.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }); F.connectFirestoreEmulator(fs, '127.0.0.1', 8080) } // nur für Tests
const toast = m => window.HW?.toast ? HW.toast(m) : console.log(m);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let user = null, readyRes, known = false;
// Einträge, die eine ältere Version nur auf dem Gerät gespeichert hat, vor dem Start sichern
let lokal = null; try { lokal = JSON.parse(localStorage.getItem('hwbuero_v1') || 'null') } catch (e) {}
async function retten() {
  if (!lokal || localStorage.getItem('hwbuero_gerettet')) return;
  let n = 0;
  for (const [col, items] of Object.entries(lokal)) {
    if (!items || typeof items !== 'object') continue;
    for (const it of Object.values(items)) {
      if (!it || !it.id || !/^[\w-]+$/.test(String(it.id)) || (it.geaendert || '') < '2026-12-18T08:00') continue;
      const ref = F.doc(fs, 'firma/hwb/' + col + '/' + it.id);
      try { const s = await F.getDoc(ref); if (!s.exists() || (s.data().geaendert || '') < it.geaendert) { F.setDoc(ref, JSON.parse(JSON.stringify(it))).catch(() => {}); n++ } }
      catch (e) { return } // offline: beim nächsten Start nochmal
    }
  }
  localStorage.setItem('hwbuero_gerettet', new Date().toISOString());
  if (n) setTimeout(() => toast(n + ' Einträge vom Handy nachträglich hochgeladen'), 1500);
}
const readyP = new Promise(r => readyRes = r);

/* Anmeldung */
const css = `#fbLogin{position:fixed;inset:0;z-index:1000;background:var(--bg,#ffe3dc);display:grid;place-items:center;padding:20px}
#fbLogin form{background:var(--card,#fff);color:var(--ink,#111);border:1px solid var(--line,#ddd);border-radius:14px;padding:22px;width:min(380px,100%);display:grid;gap:12px}
#fbLogin input{font:inherit;padding:12px;border:1px solid var(--line,#ccc);border-radius:8px;background:transparent;color:inherit;width:100%}
#fbLogin button{font:inherit;font-weight:600;padding:12px;border-radius:8px;border:0;background:var(--pri,#0d7680);color:var(--priInk,#fff)}
#fbLogin .l{background:none;color:var(--pri,#0d7680);padding:4px;font-weight:400}`;
function showLogin(msg) {
  if (document.getElementById('fbLogin')) return;
  const st = document.createElement('style'); st.textContent = css; document.head.append(st);
  const d = document.createElement('div'); d.id = 'fbLogin';
  d.innerHTML = `<form><h2 style="margin:0">Handwerker-Büro</h2><p class="note" style="margin:0">Bitte einmal anmelden. Danach bleibst du angemeldet, auch ohne Internet.</p>
    <label>E-Mail<input type="email" name="e" autocomplete="username" required></label>
    <label>Passwort<input type="password" name="p" autocomplete="current-password" required></label>
    <button>Anmelden</button><button type="button" class="l" name="r">Passwort vergessen?</button><p id="fbMsg" class="note" style="margin:0;color:var(--acc,#990f3d)">${esc(msg || '')}</p></form>`;
  document.body.append(d);
  const f = d.querySelector('form'), m = d.querySelector('#fbMsg');
  f.onsubmit = async e => {
    e.preventDefault(); m.textContent = 'Anmeldung …';
    try { await F.signInWithEmailAndPassword(auth, f.e.value.trim(), f.p.value) }
    catch (x) { m.textContent = /network/.test(x.code) ? 'Keine Internetverbindung. Die erste Anmeldung braucht Internet.' : /invalid|wrong|user-not-found/.test(x.code) ? 'E-Mail oder Passwort falsch.' : /too-many/.test(x.code) ? 'Zu viele Versuche, bitte kurz warten.' : 'Anmeldung fehlgeschlagen (' + x.code + ')' }
  };
  f.r.onclick = async () => {
    const em = f.e.value.trim(); if (!em) { m.textContent = 'Bitte erst die E-Mail eintragen.'; return }
    try { await F.sendPasswordResetEmail(auth, em); m.textContent = 'E-Mail zum Zurücksetzen wurde verschickt.' } catch (x) { m.textContent = 'Ging nicht (' + x.code + ')' }
  };
}
F.onAuthStateChanged(auth, u => {
  user = u; known = true;
  if (u) { document.getElementById('fbLogin')?.remove(); readyRes(); retten() }
  else showLogin();
});

/* Speicher mit derselben Schnittstelle wie in der App erwartet */
const wrapSnap = s => ({ id: s.id, exists: s.exists(), data: () => s.data() });
const wrapQuery = q => ({ docs: q.docs.map(wrapSnap), empty: q.empty, size: q.size, metadata: q.metadata });
const fail = what => e => { console.warn(what, e); toast(e?.code === 'permission-denied' ? 'Dieses Konto hat keinen Zugriff auf die Firmendaten' : 'Abgleich fehlgeschlagen – wird erneut versucht') };
const api = {
  doc(path) {
    const ref = F.doc(fs, path);
    return {
      id: ref.id,
      // Schreiben wirkt sofort lokal; der Abgleich mit dem Server läuft im Hintergrund (auch offline)
      async set(data) { F.setDoc(ref, JSON.parse(JSON.stringify(data))).catch(fail('set')) },
      async delete() { F.deleteDoc(ref).catch(fail('delete')) },
      async get() {
        try { return wrapSnap(navigator.onLine ? await F.getDoc(ref) : await F.getDocFromCache(ref)) }
        catch (e) { try { return wrapSnap(await F.getDocFromCache(ref)) } catch (x) { return { id: ref.id, exists: false, data: () => undefined } } }
      }
    };
  },
  collection(path) {
    const ref = F.collection(fs, path);
    return {
      async get() {
        try { return wrapQuery(navigator.onLine ? await F.getDocs(ref) : await F.getDocsFromCache(ref)) }
        catch (e) { try { return wrapQuery(await F.getDocsFromCache(ref)) } catch (x) { return { docs: [], empty: true, size: 0, metadata: { fromCache: true } } } }
      },
      onSnapshot(cb, onErr) { return F.onSnapshot(ref, { includeMetadataChanges: true }, q => cb(wrapQuery(q)), e => { fail('listen')(e); onErr?.(e) }) }
    };
  }
};

/* Anzeige */
const label = () => navigator.onLine ? '☁ Gemeinsam gespeichert' : '⏸ Offline – wird später abgeglichen';
const setLabel = () => { const s = document.getElementById('sync'); if (s && /Gemeinsam|Offline/.test(s.textContent)) s.textContent = label() };
addEventListener('online', setLabel); addEventListener('offline', setLabel);
document.addEventListener('click', async e => {
  if (e.target.closest?.('[data-off="logout"]')) { if (confirm('Abmelden? Ohne Internet kannst du dich danach nicht wieder anmelden.')) { await F.signOut(auth); location.reload() } }
});

HWoff.setBackend({
  ready: () => readyP,
  db: () => api,
  user: () => ({ async id() { return user?.uid }, async isOwner() { return false }, async name() { return user?.email || '' } }),
  where: () => 'Eure Daten liegen gemeinsam in eurer Firebase-Datenbank (Frankfurt) und zusätzlich auf diesem Gerät, damit die App auch ohne Internet läuft. Änderungen werden abgeglichen, sobald Internet da ist.' + (user ? ' Angemeldet als ' + user.email + '.' : ''),
  label,
  extra: () => user ? '<button type="button" data-off="logout">Abmelden</button>' : ''
});
})();
