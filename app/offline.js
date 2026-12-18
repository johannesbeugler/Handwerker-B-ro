/* Handwerker-Büro – Offline-App
   Ersetzt die Claude-Funktionen (Speicher, Download, Diktat, KI) durch Funktionen auf dem Gerät.
   - Daten: IndexedDB auf dem Gerät (oder gemeinsam über firebase.js), Sicherung als JSON-Datei
   - Diktat: Spracherkennung des Browsers (falls vorhanden), sonst Mikrofon der Handy-Tastatur
   - Foto lesen: mit eigenem KI-Schlüssel (Claude API) oder offline per Texterkennung (Tesseract)
   - Regiezettel/Lager per Text: mit KI-Schlüssel, sonst einfache Erkennung der App */
(() => {
'use strict';
const KI_KEY = 'hwbuero_ki', BK_KEY = 'hwbuero_lastBackup', OCR_KEY = 'hwbuero_ocrReady';
const MODELS = [
  ['claude-opus-5-5', 'Opus 5.5 – beste Erkennung'],
  ['claude-haiku-5-5', 'Haiku 5.5 – sehr günstig']
];
const cfg = () => { try { return JSON.parse(localStorage.getItem(KI_KEY) || '{}') } catch (e) { return {} } };
const setCfg = c => localStorage.setItem(KI_KEY, JSON.stringify(c));
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const err = (code, message) => Object.assign(new Error(message || code), { code });
const loadScript = u => new Promise((res, rej) => { const s = document.createElement('script'); s.src = u; s.onload = res; s.onerror = () => rej(err('load_failed', u)); document.head.append(s) });
const toast = m => window.HW?.toast ? HW.toast(m) : console.log(m);
const setStatus = t => { const s = document.getElementById('phS'); if (s) s.textContent = t };

/* ---------- Downloads ---------- */
const MIME = { pdf: 'application/pdf', json: 'application/json', xml: 'application/xml', csv: 'text/csv', ics: 'text/calendar', zip: 'application/zip' };
const downloads = {
  async save({ filename, data }) {
    const ext = (filename.split('.').pop() || '').toLowerCase();
    const blob = data instanceof Blob ? data : new Blob([data], { type: MIME[ext] || 'application/octet-stream' });
    if (ext === 'json') localStorage.setItem(BK_KEY, new Date().toISOString());
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
};

/* ---------- Diktat (Spracherkennung des Browsers) ---------- */
function makeDictation() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return null;
  let rec = null, want = false, cbP = () => {}, cbF = () => {}, cbS = () => {};
  const state = s => cbS({ state: s });
  const begin = () => new Promise((res, rej) => {
    rec = new SR(); rec.lang = 'de-DE'; rec.continuous = true; rec.interimResults = true;
    let started = false;
    rec.onstart = () => { started = true; state('listening'); res() };
    rec.onresult = e => {
      let part = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) cbF({ text: r[0].transcript }); else part += r[0].transcript;
      }
      cbP({ text: part });
    };
    rec.onerror = e => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { want = false; if (!started) rej(err('not_granted')); else toast('Mikrofon nicht erlaubt') }
      else if (e.error === 'network') { want = false; toast('Spracherkennung braucht hier Internet – bitte das Mikrofon der Tastatur nutzen'); if (!started) rej(err('network')) }
    };
    rec.onend = () => { if (want) { try { rec.start() } catch (x) { want = false; state('idle') } } else state('idle') };
    try { rec.start() } catch (x) { rej(err('failed')) }
  });
  return {
    onPartial(f) { cbP = f }, onFinal(f) { cbF = f }, onState(f) { cbS = f },
    async start() { want = true; await begin() },
    async stop() { want = false; try { rec?.stop() } catch (x) {} }
  };
}

/* ---------- KI über eigenen Claude-API-Schlüssel ---------- */
async function shrink(file, max = 1600) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85).split(',')[1];
  } finally { URL.revokeObjectURL(url) }
}
function parseJson(t) {
  t = String(t || '').replace(/```(?:json)?/g, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw err('invalid_json');
  try { return JSON.parse(t.slice(a, b + 1)) } catch (e) { throw err('invalid_json') }
}
async function kiJson(prompt, images, signal) {
  const c = cfg();
  if (!window.Anthropic) await loadScript('lib/anthropic.min.js');
  const client = new Anthropic({ apiKey: c.key, dangerouslyAllowBrowser: true, maxRetries: 1 });
  const model = c.model || MODELS[0][0];
  const content = [];
  for (const f of images || []) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await shrink(f) } });
  content.push({ type: 'text', text: prompt });
  const req = { model, max_tokens: 16000, messages: [{ role: 'user', content }] };
  if (/opus|sonnet/.test(model)) { req.betas = ['server-side-fallback-2026-07-01']; req.fallbacks = 'default' }
  let r;
  try { r = await client.beta.messages.create(req, { signal }) }
  catch (e) {
    if (signal?.aborted || e?.name === 'AbortError' || e instanceof Anthropic.APIUserAbortError) throw err('cancelled');
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw err('bad_key');
    if (e instanceof Anthropic.RateLimitError) throw err('rate_limited');
    if (e instanceof Anthropic.APIConnectionError) throw err('offline');
    throw err('ki_failed', e?.message);
  }
  if (r.stop_reason === 'refusal') throw err('refused');
  return parseJson(r.content.filter(b => b.type === 'text').map(b => b.text).join(''));
}
const kiReady = () => !!cfg().key && navigator.onLine !== false;

/* ---------- Texterkennung offline (Tesseract) ---------- */
let ocrWorker = null;
async function getOcr(progress) {
  if (ocrWorker) return ocrWorker;
  if (!window.Tesseract) await loadScript('lib/tesseract/tesseract.min.js');
  const base = new URL('lib/tesseract/', location.href).href;
  ocrWorker = await Tesseract.createWorker('deu', 1, {
    workerPath: base + 'worker.min.js', corePath: base + 'core', langPath: base + 'lang', gzip: true, workerBlobURL: false,
    logger: m => progress && m.status && progress(m)
  });
  localStorage.setItem(OCR_KEY, '1');
  return ocrWorker;
}
async function prepImage(file) {
  // Groß genug für die Texterkennung, aber nicht riesig; Graustufen mit etwas Kontrast
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url });
    const k = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const x = c.getContext('2d'); x.filter = 'grayscale(1) contrast(1.4)'; x.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url) }
}

const num = s => { s = String(s).replace(/\s/g, ''); if (s.includes(',')) s = s.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'); const n = parseFloat(s); return isNaN(n) ? null : n };
const UNIT = { stk: 'Stk', st: 'Stk', stck: 'Stk', 'stück': 'Stk', stueck: 'Stk', m: 'm', mtr: 'm', meter: 'm', lfm: 'm', rol: 'Rolle', rolle: 'Rolle', ring: 'Ring', pkt: 'Pkt', pak: 'Pkt', pack: 'Pkt', ve: 'VE', kg: 'kg', l: 'l', ltr: 'l', set: 'Set', kart: 'Karton', btl: 'Btl', ds: 'Dose', paar: 'Paar', pa: 'Paar' };
const SKIP = /(summe|zwischensumme|gesamt|netto|brutto|mwst|ust\b|umsatzsteuer|mehrwertsteuer|übertrag|uebertrag|seite \d|rechnungs?nr|lieferschein-?nr|kunden-?nr|auftrags?nr|bestell|datum|telefon|tel\.|fax|e-mail|www\.|iban|bic|bank|steuer|amtsgericht|geschäftsführ|handelsreg|zahlbar|skonto|versand|fracht|porto|pfand|rabatt gesamt|bar\b|ec-?karte|girocard|rückgeld|gegeben|vielen dank|öffnungszeiten|kasse|bon-?nr|filiale|unterschrift|empfangen|ware erhalten)/i;
const BAUMARKT = /(hornbach|obi\b|bauhaus|toom|hagebau|globus|bauspezi|hellweg|baywa|würth|wuerth)/i;
const GROSSHANDEL = /(sonepar|rexel|hagemeyer|obeta|zajadacz|fega|moster|elektro[- ]?großhandel|großhandel|grosshandel|e\/d\/e|eltric|hellmich|wego|kautz|gienger|cordes|gc[- ]gruppe|gmbh|\bkg\b|\bag\b|e\.k\.)/i;
const norm = s => String(s || '').toLowerCase().replace(/[“”"'`´]/g, '').replace(/([a-zäöü])(\d+\s*[x×*g]\s*\d)/g, '$1 $2').replace(/(\d)\s*[x×*]\s*(\d)/g, '$1x$2').replace(/(\d)\s*g\s*(\d)/g, '$1x$2').replace(/(\d)\.(\d)/g, '$1,$2').replace(/mm²|mm2|qmm/g, '').replace(/[^a-z0-9äöüß,x\- ]/g, ' ').replace(/\s+/g, ' ').trim();
const toks = s => norm(s).split(' ').filter(t => t.length >= 2 || /\d/.test(t));

function bestMatch(text) {
  const tt = toks(text); if (!tt.length) return null;
  const cands = [];
  for (const a of HW.all('artikel')) cands.push({ n: a.name, e: a.einheit, id: a.id, lager: true, s: norm(a.name + ' ' + (a.nr || '')) });
  for (const k of HW.KAT) cands.push({ n: k.n, e: k.e, s: norm(k.n + ' ' + k.s) });
  let best = null, bs = 0;
  for (const c of cands) {
    const ct = toks(c.n); if (!ct.length) continue;
    let hit = 0, dimHit = false, dimMiss = false;
    for (const t of ct) {
      const isDim = /\d/.test(t);
      const found = tt.includes(t) || (t.length >= 4 && tt.some(x => x.length >= 4 && (x.startsWith(t) || t.startsWith(x))));
      if (found) { hit += isDim ? 2 : 1; if (isDim) dimHit = true } else if (isDim) dimMiss = true;
    }
    if (dimMiss) continue; // falscher Querschnitt / falsche Größe → kein Treffer
    const score = hit / (ct.length + 1) + (c.lager ? 0.15 : 0) + (dimHit ? 0.2 : 0);
    if (hit >= 2 && score > bs) { bs = score; best = c }
  }
  return bs >= 0.6 ? best : null;
}

function parseOcr(text) {
  const lines = text.split(/\n/).map(l => l.replace(/[|_]+/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  let lieferant = '', datum = null;
  for (const l of lines.slice(0, 12)) { if (!lieferant && (BAUMARKT.test(l) || GROSSHANDEL.test(l)) && /[a-z]{3}/i.test(l)) lieferant = l.slice(0, 60) }
  const dm = text.match(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2}|\d{2})\b/);
  if (dm) { const y = dm[3].length === 2 ? '20' + dm[3] : dm[3]; datum = `${y}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}` }
  const brutto = BAUMARKT.test(text);
  const out = [];
  for (const l of lines) {
    if (SKIP.test(l) || !/[a-zäöü]{2}/i.test(l) || l.length < 5) continue;
    const prices = [...l.matchAll(/(?<![\d,.])(\d{1,5}(?:\.\d{3})*,\d{2})(?![\d,])\s*(?:€|eur)?/gi)].map(m => num(m[1]));
    // Menge mit Einheit, z. B. "100 m", "5 Stk", "2,5 kg"
    let menge = null, einheit = '';
    const mu = l.match(/(?:^|\s)(\d{1,5}(?:,\d{1,3})?)\s*(stk|stck|st|stück|stueck|mtr|meter|lfm|m|rolle|rol|ring|pkt|pak|pack|ve|kg|ltr|l|set|kart|btl|ds|paar|pa)\b\.?/i);
    if (mu) { menge = num(mu[1]); einheit = UNIT[mu[2].toLowerCase()] || mu[2] }
    else { const lead = l.match(/^(?:\d{1,3}\s+)?(\d{1,4})\s*[x×]?\s+[a-zäöü]/i); if (lead) menge = num(lead[1]) }
    // Bezeichnung: Zahlen am Anfang (Pos., Art.-Nr.) und Preise/Mengen am Ende entfernen
    let bez = l.replace(/(?<![\d,.])\d{1,5}(?:\.\d{3})*,\d{2}(?![\d,])\s*(?:€|eur)?/gi, ' ');
    if (mu) bez = bez.replace(mu[0], ' ');
    bez = bez.replace(/^\s*(?:pos\.?\s*)?\d{1,3}\s+/i, '').replace(/^\s*[\d\-\/]{5,}\s+/, '').replace(/\s[A-Z]?\s?$/, '').replace(/\s+\d{1,4}\s*$/, '').replace(/\s+/g, ' ').trim();
    if (!/[a-zäöü]{3}/i.test(bez)) continue;
    const artnr = (l.match(/\b(\d{5,})\b/) || [])[1] || '';
    const hit = bestMatch(bez);
    if (!hit && !prices.length && menge == null) continue; // nur Text ohne Menge/Preis → vermutlich Adresse o. Ä.
    if (menge == null) menge = 1;
    let ek = null;
    if (prices.length >= 2) {
      const [p1, p2] = prices.slice(-2);
      if (Math.abs(p1 * menge - p2) < 0.05 * Math.max(1, p2)) ek = p1;
      else if (Math.abs(p1 * menge / 100 - p2) < 0.05 * Math.max(1, p2)) ek = p1 / 100;
      else ek = p2 / menge; // Einzelpreis passt nicht zur Summe → Summe ÷ Menge
    } else if (prices.length === 1 && menge === 1) ek = prices[0];
    if (ek != null && brutto) ek = ek / 1.19;
    out.push({ artnr, bez: hit && !hit.lager ? hit.n : bez, menge, einheit: einheit || hit?.e || 'Stk', ek: ek == null ? null : Math.round(ek * 1000) / 1000, artikelId: hit?.lager ? hit.id : null });
  }
  return { lieferant, datum, positionen: out };
}

async function ocrMaterial(images, signal) {
  setStatus('Texterkennung auf dem Gerät wird vorbereitet …');
  const w = await getOcr(m => { if (m.status === 'recognizing text') setStatus('Text wird gelesen … ' + Math.round((m.progress || 0) * 100) + ' %') });
  let text = '';
  for (let i = 0; i < images.length; i++) {
    if (signal?.aborted) throw err('cancelled');
    setStatus(`Bild ${i + 1} von ${images.length} wird gelesen …`);
    const { data } = await w.recognize(await prepImage(images[i]));
    text += '\n' + data.text;
  }
  const r = parseOcr(text);
  r._local = true;
  if (!r.positionen.length) toast('Offline nichts erkannt. Tipp: Foto gerade und hell aufnehmen oder Positionen von Hand eintragen.');
  else toast('Offline erkannt – bitte Positionen genau prüfen');
  return r;
}

/* ---------- „sample“: KI oder Ersatz ---------- */
const sample = {
  async limits() { return { images: { maxCount: 5, mediaTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/*'] } } },
  async json(prompt, opt = {}) {
    const images = opt.images || [];
    if (kiReady()) {
      try { return await kiJson(prompt, images, opt.signal) }
      catch (e) {
        if (e.code === 'cancelled') throw e;
        if (e.code === 'bad_key') toast('KI-Schlüssel ungültig – bitte in den Einstellungen prüfen');
        else if (e.code === 'offline') toast('Keine Internetverbindung – Erkennung auf dem Gerät');
        else if (e.code === 'rate_limited') toast('KI gerade ausgelastet – Erkennung auf dem Gerät');
        else toast('KI nicht erreichbar – Erkennung auf dem Gerät');
        if (!images.length) throw e;
      }
    }
    if (images.length && prompt.includes('"positionen"')) return ocrMaterial(images, opt.signal);
    throw err('offline'); // Text: die App nimmt dann ihre einfache Erkennung
  }
};


/* ---------- Datenspeicher auf dem Gerät (IndexedDB, gleiche Schnittstelle wie der Claude-Speicher) ---------- */
function makeLocalDb() {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('hwbuero', 1);
    r.onupgradeneeded = () => { const st = r.result.createObjectStore('docs', { keyPath: 'path' }); st.createIndex('col', 'col') };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => { const d = await open(); return new Promise((res, rej) => { const t = d.transaction('docs', mode); const out = fn(t.objectStore('docs')); t.oncomplete = () => res(out.result ?? out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || err('quota_exceeded')) }) };
  const split = p => { p = p.replace(/\/+$/, ''); const i = p.lastIndexOf('/'); return [p.slice(0, i), p.slice(i + 1)] };
  const listeners = {}; const due = {};
  const snapDoc = (id, data) => ({ id, exists: data !== undefined, data: () => data && JSON.parse(JSON.stringify(data)) });
  const query = async col => { const all = await tx('readonly', st => st.index('col').getAll(col)); return { docs: all.map(x => snapDoc(x.id, x.data)), empty: !all.length, size: all.length, metadata: { fromCache: false } } };
  const notify = col => { if (!listeners[col]?.size || due[col]) return; due[col] = true; setTimeout(async () => { due[col] = false; const q = await query(col); for (const f of listeners[col]) try { f(q) } catch (e) { console.error(e) } }, 0) };
  try { const bc = new BroadcastChannel('hwbuero'); bc.onmessage = e => notify(e.data); var bcast = c => bc.postMessage(c) } catch (e) { var bcast = () => {} }
  return {
    doc(path) {
      const [col, id] = split(path);
      return {
        id,
        async set(data) { await tx('readwrite', st => st.put({ path: col + '/' + id, col, id, data: JSON.parse(JSON.stringify(data)) })); notify(col); bcast(col) },
        async get() { const r = await tx('readonly', st => st.get(col + '/' + id)); return snapDoc(id, r?.data) },
        async delete() { await tx('readwrite', st => st.delete(col + '/' + id)); notify(col); bcast(col) }
      };
    },
    collection(path) {
      const col = path.replace(/\/+$/, '');
      return {
        get: () => query(col),
        onSnapshot(cb, onErr) {
          (listeners[col] ||= new Set()).add(cb);
          query(col).then(cb, e => onErr?.(e));
          return () => listeners[col].delete(cb);
        }
      };
    },
    async exportAll() { return tx('readonly', st => st.getAll()) }
  };
}
const localUser = { async id() { return 'geraet' }, async isOwner() { return true }, async name() { return '' } };
let backend = null; // wird von firebase.js gesetzt, wenn gemeinsame Daten eingerichtet sind
const getDb = () => backend?.db ? backend.db() : (window.__hwLocalDb ||= makeLocalDb());

/* ---------- Ersatz für das Claude-Objekt ---------- */
let dict;
window.claude = {
  use(name) {
    if (name === 'downloads') return Promise.resolve(downloads);
    if (name === 'sample') return Promise.resolve(sample);
    if (name === 'dictation') { if (dict === undefined) dict = makeDictation(); return dict ? Promise.resolve(dict) : Promise.reject(err('unsupported')) }
    if (name === 'db') return backend?.ready ? backend.ready().then(() => getDb()) : Promise.resolve(getDb());
    if (name === 'user') return backend?.user ? backend.ready().then(() => backend.user()) : Promise.resolve(localUser);
    return Promise.reject(err('unsupported'));
  }
};

/* ---------- Installieren ---------- */
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; refreshCard() });
window.addEventListener('appinstalled', () => { installEvt = null; toast('App installiert'); refreshCard() });
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/* ---------- Service Worker (offline) ---------- */
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  // Neue App-Version: sobald Internet da ist, wird sie geholt und die App lädt einmal neu
  const hadCtl = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadCtl || reloading) return;
    const ed = document.getElementById('ed');
    if (ed && !ed.hidden) { toast('Neue Version da – wird nach dem Schließen geladen'); const iv = setInterval(() => { if (ed.hidden) { clearInterval(iv); reloading = true; location.reload() } }, 2000); return }
    reloading = true; location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    window.__hwReg = reg;
    const check = () => { if (navigator.onLine) reg.update().catch(() => {}) };
    addEventListener('online', check);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check() });
    setInterval(check, 30 * 60 * 1000);
  }).catch(() => {});
}
// Daten dauerhaft speichern (Browser soll sie nicht von selbst löschen)
navigator.storage?.persist?.().catch(() => {});

/* ---------- Einstellungen: Karte „Offline-App“ ---------- */
const lsSize = () => { let n = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); n += (k.length + (localStorage.getItem(k) || '').length) * 2 } return n };
const daysSince = iso => iso ? Math.floor((Date.now() - new Date(iso)) / 864e5) : null;
function card() {
  const c = cfg(), lb = localStorage.getItem(BK_KEY), d = daysSince(lb);
  return `<div class="blk" id="offCard" style="margin-top:14px"><h3>Offline-App</h3>
  <p class="note" style="margin:0 0 8px">${esc(where())} Letzte Sicherung: <b>${lb ? new Date(lb).toLocaleDateString('de-DE') + (d > 14 ? ' – bitte neu sichern' : '') : 'noch keine'}</b>. Die Sicherungsdatei auf PC, USB-Stick oder Cloud ablegen. Damit kannst du die Daten auch auf ein anderes Gerät übertragen („Sicherung einspielen“).</p>
  <div class="bar" style="margin-bottom:10px">${standalone() ? '<span class="note">✓ Als App installiert</span>' : installEvt ? '<button type="button" class="p" data-off="install">📲 Als App installieren</button>' : isIOS ? '<span class="note">Installieren auf dem iPhone: in Safari unten auf „Teilen“ ⬆︎ und dann „Zum Home-Bildschirm“.</span>' : '<span class="note">Installieren: im Browser-Menü (⋮) „App installieren“ bzw. „Zum Startbildschirm hinzufügen“ wählen.</span>'}
  <button type="button" data-off="ocr">${localStorage.getItem(OCR_KEY) ? '✓ Texterkennung offline bereit' : 'Texterkennung für offline laden (ca. 5 MB)'}</button>${backend?.extra ? backend.extra() : ''}<button type="button" data-off="update">Nach Update suchen</button><span class="note" id="offVer"></span></div>
  <h3 style="margin-top:6px">KI für Fotos und Diktat (freiwillig)</h3>
  <p class="note" style="margin:0 0 8px">Ohne KI liest die App Lieferscheine mit der Texterkennung auf dem Gerät und füllt Regiezettel mit einer einfachen Erkennung aus – das klappt bei sauberem Druck gut, bei Handschrift kaum. Mit einem eigenen Claude-API-Schlüssel (von <b>platform.claude.com</b> → API Keys) fragt die App bei Internet die KI. Bezahlt wird pro Nutzung über dein Anthropic-Konto: mit Opus etwa 3–8 Cent pro Foto, mit Haiku unter 1 Cent. Der Schlüssel bleibt nur auf diesem Gerät.</p>
  <div class="f2"><label>API-Schlüssel<input type="password" id="offKey" data-offk="key" autocomplete="off" placeholder="sk-ant-…" value="${esc(c.key || '')}"></label>
  <label>Modell<select id="offModel" data-offk="model">${MODELS.map(([v, l]) => `<option value="${v}" ${v === (c.model || MODELS[0][0]) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label></div>
  <div class="bar"><button type="button" data-off="test">Schlüssel testen</button>${c.key ? '<button type="button" data-off="delkey">Schlüssel löschen</button>' : ''}<span class="note" id="offMsg"></span></div></div>`;
}
async function showVer() { try { const k = (await caches.keys()).filter(x => x.startsWith('hwbuero-')).pop(); const el = document.getElementById('offVer'); if (el && k) el.textContent = 'Version ' + k.slice(8, 14) } catch (e) {} }
function refreshCard() { const el = document.getElementById('offCard'); if (el) el.outerHTML = card() }
document.addEventListener('change', e => {
  const k = e.target.dataset?.offk; if (!k) return;
  const c = cfg(); c[k] = e.target.value.trim(); if (!c.key) delete c.key; setCfg(c);
  toast(k === 'key' ? 'Schlüssel gespeichert' : 'Modell gespeichert');
});
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-off]'); if (!b) return;
  const a = b.dataset.off, msg = document.getElementById('offMsg');
  if (a === 'install' && installEvt) { installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; refreshCard() }
  if (a === 'update') {
    const reg = window.__hwReg; if (!reg) { toast('Update hier nicht möglich'); return }
    b.disabled = true; b.textContent = 'Suche …';
    try { await reg.update(); await new Promise(r => setTimeout(r, 2500)); if (!reg.installing && !reg.waiting) toast('Du hast schon die neueste Version') } catch (x) { toast('Keine Verbindung – später nochmal versuchen') }
    b.disabled = false; b.textContent = 'Nach Update suchen'; return;
  }
  if (a === 'delkey') { const c = cfg(); delete c.key; setCfg(c); refreshCard(); toast('Schlüssel gelöscht') }
  if (a === 'ocr') {
    b.disabled = true; b.textContent = 'Wird geladen …';
    try { await getOcr(m => { if (m.progress != null) b.textContent = 'Wird geladen … ' + Math.round(m.progress * 100) + ' %' }); refreshCard(); toast('Texterkennung ist jetzt auch offline bereit') }
    catch (x) { b.disabled = false; b.textContent = 'Texterkennung für offline laden'; toast('Laden fehlgeschlagen – Internet nötig') }
  }
  if (a === 'test') {
    const key = document.getElementById('offKey').value.trim(); if (!key) { msg.textContent = 'Bitte erst einen Schlüssel eintragen.'; return }
    const c = cfg(); c.key = key; c.model = document.getElementById('offModel').value; setCfg(c);
    msg.textContent = 'Wird getestet …';
    try { const r = await kiJson('Antworte nur mit JSON: {"ok":true}', [], undefined); msg.textContent = r?.ok ? '✓ Funktioniert' : 'Antwort unerwartet' }
    catch (x) { msg.textContent = x.code === 'bad_key' ? '✗ Schlüssel ungültig' : x.code === 'offline' ? '✗ Keine Internetverbindung' : '✗ Fehler: ' + (x.message || x.code) }
  }
});

/* ---------- Erinnerung an die Sicherung ---------- */
window.addEventListener('load', () => setTimeout(() => {
  const d = daysSince(localStorage.getItem(BK_KEY));
  const hasData = window.HW && (HW.all('dokumente').length + HW.all('regie').length + HW.all('artikel').length) > 0;
  if (hasData && (d == null || d > 14)) toast((d == null ? 'Tipp: Noch keine Sicherung gemacht' : 'Tipp: Lange keine Sicherung gemacht')+' – Einstellungen → Sicherung herunterladen');
  // Texterkennung im Hintergrund für offline vorbereiten (einmalig, nur mit Internet)
  if (!localStorage.getItem(OCR_KEY) && navigator.onLine && 'serviceWorker' in navigator && location.protocol !== 'file:')
    setTimeout(() => getOcr().then(w => { w.terminate(); ocrWorker = null }).catch(() => {}), 8000);
}, 3000));


/* ---------- Einstellungen sperren (nur lesen, ändern mit Passwort) ---------- */
let unlockedUntil = 0;
const sha = async t => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, '0')).join('');
const firma = () => ({ id: 'firma', ...(HW.S.settings.firma || {}) });
const sperre = () => firma().sperre || null;
const unlocked = () => Date.now() < unlockedUntil;
function lockBar() {
  const sp = sperre();
  if (!sp) return `<div class="blk" id="lockBar" style="margin-bottom:14px"><b>🔓 Einstellungen ohne Schutz.</b> <span class="note">Lege ein Passwort fest, dann kann man sie nur noch lesen und mit Passwort ändern.</span>
    <div class="bar" style="margin-top:8px"><input type="password" id="lockPw" data-lockok placeholder="Neues Passwort (mind. 4 Zeichen)" autocomplete="new-password" style="max-width:260px"><input type="password" id="lockPw2" data-lockok placeholder="Wiederholen" autocomplete="new-password" style="max-width:200px"><button type="button" class="p" data-lockok data-lock="set">Passwort festlegen</button></div></div>`;
  if (unlocked()) return `<div class="blk" id="lockBar" style="margin-bottom:14px"><b>🔓 Entsperrt</b> <span class="note">– Änderungen möglich (sperrt sich nach 15 Minuten oder beim Verlassen von selbst).</span>
    <div class="bar" style="margin-top:8px"><button type="button" class="p" data-lockok data-lock="lock">Wieder sperren</button><input type="password" id="lockPw" data-lockok placeholder="Neues Passwort" autocomplete="new-password" style="max-width:200px"><input type="password" id="lockPw2" data-lockok placeholder="Wiederholen" autocomplete="new-password" style="max-width:200px"><button type="button" data-lockok data-lock="set">Passwort ändern</button><button type="button" data-lockok data-lock="off">Schutz entfernen</button></div></div>`;
  return `<div class="blk" id="lockBar" style="margin-bottom:14px"><b>🔒 Nur lesen.</b> <span class="note">Zum Ändern Passwort eingeben.</span>
    <div class="bar" style="margin-top:8px"><input type="password" id="lockPw" data-lockok placeholder="Passwort" autocomplete="current-password" style="max-width:220px"><button type="button" class="p" data-lockok data-lock="open">Entsperren</button></div></div>`;
}
function afterRender(view) {
  const main = document.getElementById('main'); if (!main) return;
  if (view !== 'einstellungen') { unlockedUntil = 0; return }
  showVer();
  if (!document.getElementById('lockBar')) { const h = main.querySelector('.head'); (h || main.firstChild)?.insertAdjacentHTML(h ? 'afterend' : 'beforebegin', lockBar()) }
  const lock = !!sperre() && !unlocked();
  main.classList.toggle('locked', lock);
  for (const el of main.querySelectorAll('input,select,textarea,button')) {
    if (el.closest('#lockBar') || el.matches('[data-go="backup"]')) continue;
    if (lock) { if (!el.disabled) { el.disabled = true; el.dataset.lockdis = '1' } }
    else if (el.dataset.lockdis) { el.disabled = false; delete el.dataset.lockdis }
  }
}
const lockCss = document.createElement('style');
lockCss.textContent = '#main.locked label.btn{opacity:.5;pointer-events:none}#main.locked input:disabled,#main.locked textarea:disabled,#main.locked select:disabled{opacity:.8}';
document.head.append(lockCss);
const saveFirma = async f => { HW.S.settings.firma = f; await HW.put('settings', f) };
const rerender = () => { HW.render() };
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-lock]'); if (!b) return;
  const a = b.dataset.lock, pw = document.getElementById('lockPw')?.value || '', pw2 = document.getElementById('lockPw2')?.value || '';
  if (a === 'lock') { unlockedUntil = 0; rerender(); return }
  if (a === 'open') {
    const sp = sperre(); if (sp && await sha(sp.salt + pw) === sp.hash) { unlockedUntil = Date.now() + 15 * 60 * 1000; rerender(); setTimeout(() => { if (!unlocked()) rerender() }, 15 * 60 * 1000 + 500) }
    else toast('Passwort falsch');
    return;
  }
  if (a === 'set') {
    if (pw.length < 4) { toast('Bitte mindestens 4 Zeichen'); return }
    if (pw !== pw2) { toast('Die beiden Passwörter sind nicht gleich'); return }
    const salt = Array.from(crypto.getRandomValues(new Uint8Array(12)), x => x.toString(16).padStart(2, '0')).join('');
    const f = firma(); f.sperre = { salt, hash: await sha(salt + pw), am: new Date().toISOString() };
    await saveFirma(f); unlockedUntil = 0; toast('Passwort gespeichert – Einstellungen sind jetzt gesperrt'); rerender(); return;
  }
  if (a === 'off') { const f = firma(); delete f.sperre; await saveFirma(f); toast('Schutz entfernt'); rerender() }
});
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'lockPw' && sperre() && !unlocked()) { e.preventDefault(); document.querySelector('[data-lock="open"]')?.click() } });

const where = () => backend?.where ? backend.where() : 'Deine Daten liegen nur auf diesem Gerät (in der installierten App).';
const label = () => backend?.label ? backend.label() : '✓ Auf diesem Gerät gespeichert';
window.HWoff = { card, parseOcr, bestMatch, where, label, afterRender, setBackend: b => { backend = b } };
})();
