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
const setStatus = t => { for (const id of ['phS', 'blS']) { const s = document.getElementById(id); if (s) s.textContent = t } };

/* ---------- Downloads ---------- */
const MIME = { pdf: 'application/pdf', json: 'application/json', xml: 'application/xml', csv: 'text/csv', ics: 'text/calendar', zip: 'application/zip' };
const downloads = {
  async save({ filename, data }) {
    const ext = (filename.split('.').pop() || '').toLowerCase();
    const blob = data instanceof Blob ? data : new Blob([data], { type: MIME[ext] || 'application/octet-stream' });
    if (ext === 'json') localStorage.setItem(BK_KEY, new Date().toISOString());
    const file = new File([blob], filename, { type: blob.type || MIME[ext] || 'application/octet-stream' });
    const mobil = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (mobil && navigator.canShare && navigator.canShare({ files: [file] })) return shareSheet(file);
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
};

// iPhone/Android: Datei über das Teilen-Menü weitergeben („In Dateien sichern“, Mail, WhatsApp …).
// Das Teilen-Menü braucht einen frischen Fingertipp, darum ein eigenes Fenster mit Knopf.
function shareSheet(file) {
  return new Promise((res, rej) => {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center';
    const kb = (file.size / 1024).toFixed(0);
    box.innerHTML = `<div style="background:#fff;color:#222;width:100%;max-width:520px;border-radius:16px 16px 0 0;padding:18px 18px calc(18px + env(safe-area-inset-bottom));font:16px system-ui,sans-serif">
      <b style="display:block;margin-bottom:4px">Datei ist fertig</b><div style="word-break:break-all;color:#555;margin-bottom:12px">${file.name.replace(/</g, '&lt;')} · ${kb} KB</div>
      <button type="button" data-s="share" style="width:100%;padding:14px;font-size:17px;border:0;border-radius:10px;background:#1f6feb;color:#fff;margin-bottom:8px">Teilen / In Dateien sichern</button>
      <button type="button" data-s="close" style="width:100%;padding:12px;font-size:16px;border:1px solid #ccc;border-radius:10px;background:#fff;color:#222">Schließen</button>
      <div style="color:#777;font-size:13px;margin-top:10px">Tipp: Im Teilen-Menü „In Dateien sichern“ wählen, dann liegt die Datei in der Dateien-App. Oder direkt per Mail verschicken.</div></div>`;
    const done = ok => { box.remove(); ok ? res() : rej(err('declined')) };
    box.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) { if (e.target === box) done(false); return }
      if (b.dataset.s === 'close') return done(false);
      try { await navigator.share({ files: [file], title: file.name }); done(true) }
      catch (x) { if (x?.name !== 'AbortError') { toast('Teilen ging nicht – Datei wird geöffnet'); const u = URL.createObjectURL(file); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000); done(true) } }
    });
    document.body.append(box);
  });
}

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
    // Weißen Rand abschneiden (z. B. PDF-Seite mit Inhalt nur links), damit die Schrift beim Vergrößern groß genug wird
    let W = img.naturalWidth, H = img.naturalHeight, sx = 0, sy = 0;
    try {
      const f = Math.min(1, 500 / Math.max(W, H)), tw = Math.max(1, Math.round(W * f)), th = Math.max(1, Math.round(H * f));
      const t = document.createElement('canvas'); t.width = tw; t.height = th; const tx = t.getContext('2d', { willReadFrequently: true }); tx.drawImage(img, 0, 0, tw, th);
      const d = tx.getImageData(0, 0, tw, th).data; let x0 = tw, y0 = th, x1 = -1, y1 = -1;
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) { const o = (y * tw + x) * 4; if (d[o] + d[o + 1] + d[o + 2] < 540) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y } }
      if (x1 > x0 && y1 > y0 && (x1 - x0) * (y1 - y0) < tw * th * 0.8) { const m = 6; sx = Math.max(0, (x0 - m) / f); sy = Math.max(0, (y0 - m) / f); W = Math.min(img.naturalWidth - sx, (x1 - x0 + 2 * m) / f); H = Math.min(img.naturalHeight - sy, (y1 - y0 + 2 * m) / f) }
    } catch { }
    // Schrift muss groß genug sein: auf ca. 2500 px Breite bringen (auch hochskalieren, z. B. Bildschirmfotos), max. ~16 MP
    const k = Math.min(2500 / W, 3, Math.sqrt(16e6 / (W * H)));
    const c = document.createElement('canvas'); c.width = Math.round(W * k); c.height = Math.round(H * k);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.filter = 'grayscale(1) contrast(1.4)'; x.drawImage(img, sx, sy, W, H, 0, 0, c.width, c.height);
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

const HERST = { legr: 'Legrand', elta: 'Eltako', hage: 'Hager', siem: 'Siemens', abbs: 'ABB', bj: 'Busch-Jaeger', schn: 'Schneider Electric', spel: 'Spelsberg', kais: 'Kaiser', phoe: 'Phoenix Contact', dehn: 'Dehn', obo: 'OBO Bettermann', gira: 'Gira', jung: 'Jung', wago: 'Wago', merten: 'Merten', thpg: 'Theben', theb: 'Theben', dooe: 'Doepke', doep: 'Doepke', mennek: 'Mennekes', menn: 'Mennekes', berk: 'Berker', ledv: 'Ledvance', osra: 'Osram', phil: 'Philips', sieb: 'Siedle', ritt: 'Rittal', stri: 'Striebel & John', fran: 'Fränkische', pfla: 'Pflitsch' };
const herstellerAus = b => b.replace(/^([A-Za-zÄÖÜ]{2,6})\b\.?/, (m, k) => { const h = HERST[k.toLowerCase()]; return h && (k === k.toUpperCase() || k.length <= 4) ? h : m });
function parseOcr(text) {
  const lines = text.split(/\n/).map(l => l.replace(/[|_]+/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  let lieferant = '', datum = null;
  for (const l of lines.slice(0, 12)) { if (!lieferant && (BAUMARKT.test(l) || GROSSHANDEL.test(l)) && /[a-z]{3}/i.test(l)) lieferant = l.slice(0, 60) }
  const dm = text.match(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2}|\d{2})\b/);
  if (dm) { const y = dm[3].length === 2 ? '20' + dm[3] : dm[3]; datum = `${y}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}` }
  const brutto = BAUMARKT.test(text);
  const out = [];
  const SNRX = /(?:s\/n|\bsn\b|ser(?:ien)?[.\s-]*(?:nr|nummer)|seriennummer|fabrik[.\s-]*(?:nr|nummer))\.?\s*[:.#]?\s*([A-Z0-9][A-Z0-9\-\/.]{3,30})/i;
  const TYPRX = /\b(?:typ|type|modell)\b\.?\s*[:.]?\s*([A-Z0-9][A-Z0-9\-\/.+,]{1,30}[A-Z0-9])/i;
  // Nur den Positionsteil lesen: ab der Tabellenkopfzeile bis zur Summenzeile
  let von = lines.findIndex(l => /(bezeichnung|artikel|beschreibung|text).{0,40}(menge|anzahl|stk)|(menge|anzahl).{0,40}(bezeichnung|artikel)/i.test(l));
  let bis = lines.findIndex((l, i) => i > von && /^(gesamtwert|gesamtbetrag|warenwert|nettobetrag|netto-?summe|summe|zwischensumme|endbetrag|rechnungsbetrag|gesamt\b)|gesamtwert|endbetrag/i.test(l));
  const teil = lines.slice(von >= 0 ? von + 1 : 0, bis > 0 ? bis : lines.length);
  let pending = []; // Textzeilen ohne Preis, deren Zugehörigkeit noch offen ist
  const anVorige = t => { const last = out[out.length - 1]; if (last && (last.bez + ' ' + t).length <= 200) last.bez = (last.bez + ' ' + t).trim() };
  const pendingAnVorige = () => { if (pending.length) { anVorige(pending.join(' ')); pending = [] } };
  for (const raw of teil) {
    const l = raw.replace(/(\d):(\d{2})(?=\s|$)/g, '$1,$2').replace(/(\s\d{1,5})\.(\d{2})$/, '$1,$2');
    const snm = l.match(SNRX), tym = l.match(TYPRX), last = out[out.length - 1];
    const rest = l.replace(SNRX, ' ').replace(TYPRX, ' ').replace(/[^a-zäöü]/gi, '');
    if ((snm || tym) && last && rest.length < 4) { if (snm && !last.seriennr) last.seriennr = snm[1]; if (tym && !last.typ) last.typ = tym[1]; continue }
    const prices = [...l.matchAll(/(?<![\d,.])(\d{1,5}(?:\.\d{3})*,\d{2})(?![\d,])\s*(?:€|eur)?/gi)].map(m => num(m[1]));
    if (SKIP.test(l) || (!/[a-zäöü]{2}/i.test(l) && !(prices.length && /^\s*(?:\d{1,3}\s+)?\d{4,}/.test(l))) || l.length < 5) continue;
    // Menge mit Einheit, z. B. "100 m", "5 Stk", "2,5 kg"
    let menge = null, einheit = '';
    const vorPreis = l.match(/\s(\d{1,5})\s+(?=-?\d{1,5}(?:\.\d{3})*,\d{2}\s*(?:€|eur)?\s*$)/i) || l.match(/\s(\d{1,5})\s+(?=-?\d{1,5}(?:\.\d{3})*,\d{2}\s+-?\d{1,5}(?:\.\d{3})*,\d{2}\s*(?:€|eur)?\s*$)/i);
    let mu = [...l.matchAll(new RegExp(/(?:^|\s)(\d{1,5}(?:,\d{1,3})?)\s*(stk|stck|st|stück|stueck|mtr|meter|lfm|m|rolle|rol|ring|pkt|pak|pack|ve|kg|ltr|l|set|kart|btl|ds|paar|pa)\b\.?/.source, 'gi'))].pop() || null;
    if (mu && vorPreis && /\d[a-z]/i.test(mu[0])) mu = null; // „100M“ gehört zur Bezeichnung, die Menge steht vor dem Preis
    if (mu) { menge = num(mu[1]); einheit = UNIT[mu[2].toLowerCase()] || mu[2] }
    // Spalten „Menge PE Einzelpreis Wert“: Menge und Preiseinheit trennen, Preis ist je PE (Probe: Menge × Preis ÷ PE = Wert)
    let peOk = null;
    const pem = l.match(/\s(\d{1,5}(?:,\d{1,3})?)\s+(1|10|100|1000)\s+(-?\d{1,5}(?:\.\d{3})*,\d{2})\s+(-?\d{1,5}(?:\.\d{3})*,\d{2})\s*(?:€|eur)?\s*$/i);
    if (pem) { const m1 = num(pem[1]), pe = +pem[2], p1 = num(pem[3]), p2 = num(pem[4]); if (m1 > 0 && Math.abs(m1 * p1 / pe - p2) < 0.05 * Math.max(1, Math.abs(p2))) peOk = { menge: m1, ek: p1 / pe, text: pem[0] } }
    if (peOk) { mu = null; menge = peOk.menge; einheit = '' }
    let mpe = null;
    if (!mu && !peOk) { mpe = vorPreis || l.match(/\s(\d{1,4})[\s.](1|10|100)\s+(?=-?\d{1,5}(?:\.\d{3})*,\d{2})/); if (mpe) menge = num(mpe[1]) }
    if (mu || mpe || peOk) { }
    else { const lead = l.match(/^(?:\d{1,3}\s+)?(\d{1,4})\s*[x×]?\s+[a-zäöü]/i); if (lead) menge = num(lead[1]) }
    // Bezeichnung: Zahlen am Anfang (Pos., Art.-Nr.) und Preise/Mengen am Ende entfernen
    let bez = l.replace(SNRX, ' ');
    if (peOk) bez = bez.replace(peOk.text, ' ');
    bez = bez.replace(/(?<![\d,.])\d{1,5}(?:\.\d{3})*,\d{2}(?![\d,])\s*(?:€|eur)?/gi, ' ');
    if (mu) bez = bez.replace(mu[0], ' ');
    if (mpe) bez = bez.replace(mpe[0], ' ');
    bez = bez.replace(/^\s*(?:pos\.?\s*)?\d{1,3}\s+/i, '').replace(/^\s*[\d\-\/]{5,}\s+/, '').replace(/\s[A-Z]?\s?$/, '').replace(/\s+\d{1,4}\s*$/, '').replace(/\s+/g, ' ').trim();
    bez = bez.replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').trim(); // wortgetreu: Hersteller-Kürzel und Herstellernummer bleiben
    if (!/[a-zäöü]{2}/i.test(bez) && !(prices.length && pending.length)) continue;
    const artnr = (l.match(/\b(\d{5,})\b/) || [])[1] || '';
    const hit = bestMatch(bez);
    if (!prices.length && !mu && !mpe && !peOk && (!hit || !/^\d/.test(l) || menge == null)) { // Textzeile ohne Preis: Fortsetzung oder Anfang der nächsten Bezeichnung
      const fz = l.replace(SNRX, ' ').replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').trim(); // wortgetreu: führende Zahlen (z. B. „20 EW-53“, „2504-214“) bleiben
      if (!/[a-zäöü]{2}/i.test(fz)) continue;
      if (!pending.length && /^[a-zäöüß(\d]/.test(fz)) anVorige(fz); else pending.push(fz);
      continue }
    // Neue Position: offene Zeilen davor gehören zu ihr, wenn ihre eigene Bezeichnung fehlt oder klein/mit Klammer beginnt
    if (pending.length) { if (!bez || /^[a-zäöüß(]/.test(bez)) { bez = (pending.join(' ') + ' ' + bez).trim(); pending = [] } else pendingAnVorige() }
    if (menge == null) menge = 1;
    let ek = null;
    if (peOk) ek = peOk.ek;
    else if (prices.length >= 2) {
      const [p1, p2] = prices.slice(-2);
      if (Math.abs(p1 * menge - p2) < 0.05 * Math.max(1, p2)) ek = p1;
      else if (Math.abs(p1 * menge / 100 - p2) < 0.05 * Math.max(1, p2)) ek = p1 / 100;
      else ek = p2 / menge; // Einzelpreis passt nicht zur Summe → Summe ÷ Menge
    } else if (prices.length === 1 && (menge === 1 || mpe)) ek = prices[0] / menge; // eine Spalte = Gesamtpreis der Position
    if (ek != null && brutto) ek = ek / 1.19;
    if (prices.length && prices.every(p => p === 0)) { out.push({ _raw: true, _weg: true, bez: '' }); continue } // Gratisposition (0,00 €) weglassen
    out.push({ artnr, typ: tym ? tym[1] : '', seriennr: snm ? snm[1] : '', bez, _raw: true, menge, einheit: einheit || hit?.e || 'Stk', ek: ek == null ? null : Math.round(ek * 10000) / 10000, artikelId: hit?.lager ? hit.id : null });
  }
  pendingAnVorige();
  for (let i = out.length - 1; i >= 0; i--) { if (out[i]._weg) out.splice(i, 1); else delete out[i]._raw }
  return { lieferant, datum, positionen: out };
}

// Text mit Wortpositionen lesen und Zeilen selbst bilden: so bleiben Tabellenzeilen auch bei
// zweizeiligen Bezeichnungen sauber getrennt (Tesseracts eigene Zeilen mischen sonst Spalten).
async function leseZeilen(w, canvas) {
  await w.setParameters({ tessedit_pageseg_mode: '11', preserve_interword_spaces: '0' });
  const { data } = await w.recognize(canvas, {}, { blocks: true, text: true });
  const words = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) for (const wd of l.words || []) {
    const t = String(wd.text || '').trim(); if (!t || wd.confidence < (/^\d+$/.test(t) ? 0 : 15)) continue;
    words.push({ t, x: wd.bbox.x0, x1: wd.bbox.x1, yc: (wd.bbox.y0 + wd.bbox.y1) / 2, h: wd.bbox.y1 - wd.bbox.y0 });
  }
  if (!words.length) return data.text || '';
  const hs = words.map(w => w.h).sort((a, b) => a - b), h = hs[Math.floor(hs.length / 2)] || 20;
  // Von links nach rechts: jedes Wort an die Zeile hängen, deren letztes Wort links davon auf gleicher Höhe liegt
  // (vergleicht mit dem Nachbarwort, nicht mit einer festen Höhe → schiefe Fotos gehen auch)
  words.sort((a, b) => a.x - b.x);
  const zeilen = [];
  for (const wd of words) {
    let best = null, bd = Infinity;
    for (const z of zeilen) { const l = z.w[z.w.length - 1]; if (l.x1 > wd.x + h * 0.5) continue; const dy = Math.abs(l.yc - wd.yc); if (dy < h * 0.55) { const d = dy * 4 + (wd.x - l.x1) / 20; if (d < bd) { bd = d; best = z } } }
    if (best) best.w.push(wd); else zeilen.push({ w: [wd] });
  }
  zeilen.sort((a, b) => a.w[0].yc - b.w[0].yc);
  return zeilen.map(z => z.w.map(w => w.t).join(' ')).join('\n');
}
async function ocrMaterial(images, signal, prompt = '') {
  // PDF mit Textebene: den echten Text nehmen statt Texterkennung (Zeichen für Zeichen genau)
  const mi = prompt.indexOf('TEXT AUS DER PDF');
  if (mi >= 0) {
    const pdfTxt = prompt.slice(prompt.indexOf('\n', mi) + 1);
    const seiten = (pdfTxt.match(/^--- .*Seite \d+ ---$/gm) || []).length;
    if (seiten >= images.length && /[a-zäöü]{3}/i.test(pdfTxt)) {
      const r = parseOcr(pdfTxt.replace(/^--- .*Seite \d+ ---$/gm, ''));
      r._local = true;
      if (r.positionen.length) { toast('Aus dem PDF-Text gelesen – bitte kurz prüfen'); return r }
    }
  }
  setStatus('Texterkennung auf dem Gerät wird vorbereitet …');
  const w = await getOcr(m => { if (m.status === 'recognizing text') setStatus('Text wird gelesen … ' + Math.round((m.progress || 0) * 100) + ' %') });
  let text = '';
  for (let i = 0; i < images.length; i++) {
    if (signal?.aborted) throw err('cancelled');
    setStatus(`Bild ${i + 1} von ${images.length} wird gelesen …`);
    text += '\n' + await ocrText(images[i], i, images.length, signal);
  }
  const r = parseOcr(text);
  r._local = true;
  if (!r.positionen.length) toast('Offline nichts erkannt. Tipp: Foto gerade und hell aufnehmen oder Positionen von Hand eintragen.');
  else toast('Offline erkannt – bitte Positionen genau prüfen');
  return r;
}


/* ---------- Belege offline auslesen (Tesseract + Regeln, ohne KI) ---------- */
const ocrCache = new Map();
async function blobKey(b) { const buf = new Uint8Array(await b.slice(0, 65536).arrayBuffer()); let h = 2166136261; for (let i = 0; i < buf.length; i += 7) h = Math.imul(h ^ buf[i], 16777619); return b.size + ':' + (h >>> 0) }
async function ocrText(img, i, n, signal) {
  const key = await blobKey(img).catch(() => null);
  if (key && ocrCache.has(key)) return ocrCache.get(key);
  if (signal?.aborted) throw err('cancelled');
  const pre = n > 1 ? `Bild ${i + 1} von ${n}: ` : '';
  setStatus(pre + 'Texterkennung auf dem Gerät wird vorbereitet …');
  const w = await getOcr(m => { if (m.status === 'recognizing text') setStatus(pre + 'Text wird gelesen … ' + Math.round((m.progress || 0) * 100) + ' %') });
  const txt = await leseZeilen(w, await prepImage(img));
  if (signal?.aborted) throw err('cancelled');
  if (key) { ocrCache.set(key, txt); if (ocrCache.size > 30) ocrCache.delete(ocrCache.keys().next().value) }
  return txt;
}
const jsonAfter = (prompt, marker, end = '\n') => { const i = prompt.indexOf(marker); if (i < 0) return null; const rest = prompt.slice(i + marker.length); const j = rest.indexOf(end); try { return JSON.parse((j < 0 ? rest : rest.slice(0, j)).trim()) } catch { return null } };
function promptInfo(prompt) {
  return {
    hist: jsonAfter(prompt, 'haben Vorrang: ') || {},
    firma: jsonAfter(prompt, 'eigene Firma (', ', auch') || ['alka elektrotechnik'],
    personen: jsonAfter(prompt, 'dann ihr Name: ', '. Kein') || [],
    baustellen: jsonAfter(prompt, 'Baustellen (id | Name | Kunde): ') || []
  };
}
const MONEY = /(?<![\d,.])(-?\d{1,3}(?:[.\s']\d{3})*[,.]\d{2}|-?\d+[,.]\d{2})(?![\d])-?/g;
const moneys = l => [...String(l).replace(/(\d)\s+,\s*(\d{2})/g, '$1,$2').matchAll(MONEY)].map(m => { let v = m[1].replace(/\s|'/g, ''); if (/,\d{2}$/.test(v)) v = v.replace(/\./g, '').replace(',', '.'); else v = v.replace(/,/g, ''); let n = parseFloat(v); if (m[0].endsWith('-') && n > 0) n = -n; return n }).filter(n => !isNaN(n) && Math.abs(n) < 1e6);
const r2o = n => Math.round(n * 100) / 100;
const MARKEN = [
  [/hornbach/i, 'Hornbach', 'material'], [/\bobi\b/i, 'OBI', 'material'], [/bauhaus/i, 'Bauhaus', 'material'], [/\btoom\b/i, 'toom Baumarkt', 'material'], [/hagebau/i, 'hagebaumarkt', 'material'], [/hellweg/i, 'Hellweg', 'material'], [/globus/i, 'Globus Baumarkt', 'material'], [/baywa/i, 'BayWa', 'material'],
  [/sonepar/i, 'Sonepar', 'material'], [/rexel/i, 'Rexel', 'material'], [/hagemeyer/i, 'Hagemeyer', 'material'], [/obeta/i, 'Obeta', 'material'], [/zajadacz/i, 'Zajadacz', 'material'], [/\bfega\b/i, 'FEGA & Schmitt', 'material'], [/w[üu]e?rth/i, 'Würth', 'material'], [/hellmich/i, 'Hellmich', 'material'], [/\bwego\b/i, 'WEGO', 'material'], [/gienger/i, 'Gienger', 'material'], [/cordes/i, 'Cordes & Graefe', 'material'], [/conrad/i, 'Conrad', 'material'], [/reichelt/i, 'reichelt', 'material'], [/amazon/i, 'Amazon', 'material'],
  [/\baral\b/i, 'Aral', 'kraftstoff'], [/\bshell\b/i, 'Shell', 'kraftstoff'], [/\besso\b/i, 'Esso', 'kraftstoff'], [/totalenergies|\btotal\s+tankstelle/i, 'TotalEnergies', 'kraftstoff'], [/\bjet\b/i, 'JET', 'kraftstoff'], [/\bavia\b/i, 'AVIA', 'kraftstoff'], [/\bstar\b.*tank|orlen/i, 'star / ORLEN', 'kraftstoff'], [/\bagip\b|\beni\b/i, 'Eni', 'kraftstoff'], [/\bhem\b/i, 'HEM', 'kraftstoff'], [/raiffeisen.*tank/i, 'Raiffeisen Tankstelle', 'kraftstoff'],
  [/telekom/i, 'Telekom', 'telefon'], [/vodafone/i, 'Vodafone', 'telefon'], [/telef[oó]nica|\bo2\b/i, 'O2 / Telefónica', 'telefon'], [/1\s*&\s*1/i, '1&1', 'telefon'],
  [/deutsche post|\bdhl\b/i, 'Deutsche Post / DHL', 'buero'], [/deutsche bahn|\bdb fernverkehr|\bdb vertrieb/i, 'Deutsche Bahn', 'reise'], [/a\.?t\.?u\b/i, 'A.T.U', 'kfz']
];
const KAT_REGEL = [
  [/tankstelle|kraftstoff|super\s*e?10|super\s*95|super\s*plus|diesel|adblue|liter|ladestrom|kwh.*laden|zapfs[äa]ule/i, 'kraftstoff'],
  [/restaurant|gastst[äa]tte|gasthaus|pizzeria|imbiss|bewirtung|speisen|getr[äa]nke|trinkgeld|caf[eé]\b|b[äa]ckerei/i, 'bewirtung'],
  [/hotel|[üu]bernachtung|parkhaus|parken|parkschein|maut|fahrkarte|ticket|bahncard/i, 'reise'],
  [/werkstatt|reifen|inspektion|[öo]lwechsel|waschanlage|autow[äa]sche|hauptuntersuchung|t[üu]v\b|dekra/i, 'kfz'],
  [/kfz-?versicherung|kfz-?steuer|leasing/i, 'kfzfix'],
  [/mobilfunk|festnetz|internet|dsl\b|glasfaser/i, 'telefon'],
  [/porto|briefmarke|druckerei|toner|papier|b[üu]robedarf/i, 'buero'],
  [/lizenz|abo\b|abonnement|software|cloud/i, 'software'],
  [/arbeitsschuh|sicherheitsschuh|arbeitshose|arbeitsjacke|handschuh|schutzbrille|warnweste/i, 'kleidung'],
  [/bohrmaschine|akku-?schrauber|bohrhammer|s[äa]ge\b|zange|schraubendreher|werkzeug|messger[äa]t|pr[üu]fger[äa]t|leiter\b/i, 'werkzeug'],
  [/kabel|leitung|nym|nyy|h07|schalter|steckdose|abzweigdose|installationsdose|ls-?schalter|fi-?schalter|leitungsschutz|sicherung|verteiler|klemme|wago|kabelkanal|leerrohr|d[üu]bel|schraube|lampe|leuchte|led\b|elektro/i, 'material']
];
const RX = {
  datumKw: /(rechnungs|beleg|liefer|leistungs|bon)?-?datum|datum|date/i,
  nr: /(?:rechnungs?|re|beleg|bon|quittungs?|kassenbon|invoice|transaktions|trans|vorgangs)[\s.\-]*(?:nr|nummer|no|#)\.?\s*[:#]?\s*([A-Z0-9][A-Z0-9\-\/.]{2,24})/i,
  nr2: /\b(?:rechnung|invoice)\s+([A-Z]{0,4}[\-\/]?\d[\d\-\/]{3,20})\b/i,
  seite: /(?:seite|blatt|page)\s*(\d{1,2})\s*(?:von|\/|of|v\.)\s*(\d{1,2})/i,
  seiteNur: /(?:seite|blatt|page)\s*(\d{1,2})\b/i,
  uebertrag: /[üu]bertrag|[üu]bertr\.|vortrag/i,
  stark: /(zu\s*zahlen|zahlbetrag|rechnungsbetrag|gesamtbetrag|endbetrag|endsumme|gesamtsumme|summe\s*brutto|brutto\s*summe|bruttobetrag|gesamt\s*brutto|brutto\s*gesamt|rechnungssumme|total\s*eur|summe\s*eur|eur\s*summe|zu\s*zahlender\s*betrag)/i,
  schwach: /\b(summe|gesamt|total|brutto|betrag|bar\s*bezahlt|bezahlt|kartenzahlung)\b/i,
  nichtBrutto: /(netto|zwischensumme|zw\.?-?summe|[üu]bertrag|vortrag|mwst|ust|umsatzsteuer|mehrwertsteuer|steuer|skonto|gegeben|r[üu]ckgeld|rabatt|anzahlung|bereits)/i,
  netto: /(netto|nettobetrag|warenwert|summe\s*netto|nettosumme|zwischensumme\s*netto)/i,
  steuer: /(mwst|ust|umsatzsteuer|mehrwertsteuer|steuer|\bmw\b|vat)/i,
  satz: /(?<![\d,])(19|7|16|5)[,.]?0{0,2}\s*%/
};
function parseBeleg(text, P) {
  const raw = String(text || '');
  const lines = raw.split(/\n/).map(l => l.replace(/[|_]+/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const low = raw.toLowerCase();
  const r = { istBeleg: true, datum: null, lieferant: '', belegnr: '', text: '', kat: '', zahlart: '', saetze: [], brutto: 0, baustelleId: null, kaeufer: null, skonto: null };
  const firmaRx = new RegExp((P.firma || []).filter(x => x && x.length >= 3).map(x => x.toLowerCase().split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).concat(['alka']).join('|'), 'i');
  // Lieferant: bekannte Marke, sonst Zeile mit Rechtsform, sonst erste sinnvolle Kopfzeile
  let mk = MARKEN.find(m => m[0].test(raw));
  if (mk) r.lieferant = mk[1];
  else {
    const kopf = lines.slice(0, 15).filter(l => !firmaRx.test(l));
    const rf = kopf.find(l => /\b(gmbh|ag|kg|ohg|gbr|e\.\s?k\.|ug|mbh|e\.v\.|inh\.)\b/i.test(l) && /[a-zäöü]{3}/i.test(l));
    const erste = kopf.find(l => /[a-zäöü]{4}/i.test(l) && !/(rechnung|quittung|beleg|kassenbon|lieferschein|seite|datum|kunde|tel|fax|www|@|straße|str\.|\d{5}\s)/i.test(l) && (l.match(/\d/g) || []).length < 4);
    r.lieferant = (rf || erste || '').replace(/[^\wäöüÄÖÜß&.,\-+ ]/g, '').trim().slice(0, 60);
  }
  // Datum: bevorzugt neben „Datum“, sonst erstes Datum
  const dRx = /\b(\d{1,2})[.\-\/](\d{1,2})[.\-\/](20\d{2}|\d{2})\b|\b(20\d{2})-(\d{2})-(\d{2})\b/;
  const toIso = m => { if (!m) return null; let d, mo, y; if (m[4]) { y = m[4]; mo = m[5]; d = m[6] } else { d = m[1]; mo = m[2]; y = m[3].length === 2 ? '20' + m[3] : m[3] } if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return null; return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  for (const l of lines) { if (/(rechnungs|beleg|bon)-?\s?datum|\bvom\b|^datum/i.test(l)) { const iso = toIso(l.match(dRx)); if (iso) { r.datum = iso; break } } }
  if (!r.datum) for (const l of lines) { if (RX.datumKw.test(l) && !/(liefer|leistungs).*bis|f[äa]llig|zahlbar/i.test(l)) { const iso = toIso(l.match(dRx)); if (iso) { r.datum = iso; break } } }
  if (!r.datum) for (const l of lines) { if (/f[äa]llig|zahlbar bis|skonto/i.test(l)) continue; const iso = toIso(l.match(dRx)); if (iso) { r.datum = iso; break } }
  // Rechnungsnummer
  for (const l of lines) { const m = l.match(RX.nr) || l.match(RX.nr2); if (m && /\d/.test(m[1])) { r.belegnr = m[1].replace(/[.\-\/]+$/, ''); break } }
  // Beträge
  const pick = (rx, notRx) => { const c = []; lines.forEach((l, i) => { if (!rx.test(l) || (notRx && notRx.test(l))) return; let ms = moneys(l); if (!ms.length && lines[i + 1] && !/[a-zäöü]{3}/i.test(lines[i + 1])) ms = moneys(lines[i + 1]); if (ms.length) c.push({ v: ms[ms.length - 1], i }) }); return c };
  let br = pick(RX.stark, /skonto|netto|mwst|ust\b|steuer/i);
  if (!br.length) br = pick(RX.schwach, RX.nichtBrutto);
  const gutschrift = /gutschrift|erstattung|retoure|r[üu]ckgabe/i.test(low);
  const brutto = br.length ? br.reduce((a, b) => Math.abs(b.v) >= Math.abs(a.v) ? b : a).v : 0;
  const nettoC = pick(RX.netto, /brutto|zwischensumme\s*brutto/i);
  let netto = nettoC.length ? nettoC.reduce((a, b) => Math.abs(b.v) >= Math.abs(a.v) ? b : a).v : 0;
  // Beschriftete Beträge in einer Zeile, z. B. „Netto 23,05 MwSt 4,38 Brutto 27,43“
  const lab = (rx) => { for (const l of lines) { const m = l.match(rx); if (m) { const v = moneys(m[1]); if (v.length) return v[0] } } return 0 };
  const labBrutto = lab(/brutto\s*(?:eur|€)?\s*:?\s*(-?\d[\d.\s]*[,.]\d{2})/i), labNetto = lab(/netto\s*(?:eur|€)?\s*:?\s*(-?\d[\d.\s]*[,.]\d{2})/i), labMwst = lab(/(?:mwst|ust|steuer)\s*(?:eur|€)?\s*:?\s*(-?\d[\d.\s]*[,.]\d{2})(?!\s*%)/i);
  if (!netto && labNetto) netto = labNetto;
  // Steuerzeilen je Satz
  const proSatz = {};
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]; const sm = l.match(RX.satz); if (!sm || !(RX.steuer.test(l) || /^[a-c]\s|^\s*[a-c]\s*=|\b[a-c]\s*\d/i.test(l) || moneys(l).length >= 2)) continue;
    if (/skonto|rabatt/i.test(l)) continue;
    const satz = +sm[1] === 16 ? 19 : +sm[1] === 5 ? 7 : +sm[1]; const q = satz / 100;
    const ms = moneys(l.replace(RX.satz, ' ')).filter(v => v !== 0);
    let e = null;
    if (ms.length >= 3) { for (let a = 0; a < ms.length && !e; a++) for (let b = 0; b < ms.length && !e; b++) for (let c = 0; c < ms.length && !e; c++) if (a !== b && b !== c && a !== c && Math.abs(ms[a] + ms[b] - ms[c]) < 0.03 && Math.abs(ms[a] * q - ms[b]) < Math.max(0.05, Math.abs(ms[a]) * 0.01)) e = { netto: ms[a], mwst: ms[b] } }
    if (!e && ms.length >= 2) { const [x, y] = ms.slice(-2); for (const [n, m] of [[x, y], [y, x]]) if (!e && Math.abs(n * q - m) < Math.max(0.05, Math.abs(n) * 0.01)) e = { netto: n, mwst: m }; for (const [m, b] of [[x, y], [y, x]]) if (!e && Math.abs(b / (1 + q) * q - m) < Math.max(0.05, Math.abs(b) * 0.01)) e = { netto: r2o(b - m), mwst: m } }
    if (!e && ms.length >= 1 && RX.steuer.test(l)) { const m = ms[ms.length - 1]; e = { netto: r2o(m / q), mwst: m, nurSteuer: true } }
    if (e && (!proSatz[satz] || Math.abs(e.netto) > Math.abs(proSatz[satz].netto))) proSatz[satz] = { satz, ...e };
  }
  let saetze = Object.values(proSatz).map(s => ({ satz: s.satz, netto: r2o(s.netto), mwst: r2o(s.mwst), nurSteuer: s.nurSteuer }));
  const sum = a => r2o(a.reduce((x, s) => x + s.netto + s.mwst, 0));
  let total = brutto || labBrutto || (labNetto && labMwst ? r2o(labNetto + labMwst) : 0);
  if (!saetze.length && labNetto && labMwst) { const q = labMwst / labNetto; const satz = Math.abs(q - 0.07) < 0.01 ? 7 : 19; saetze = [{ satz, netto: labNetto, mwst: labMwst }] }
  if (!total && saetze.length && !saetze.some(s => s.nurSteuer)) total = sum(saetze);
  if (!total && netto && saetze.length === 1) total = r2o(netto + saetze[0].mwst);
  if (total) {
    if (saetze.length === 1 && saetze[0].nurSteuer) { const m = saetze[0].mwst; saetze = [{ satz: saetze[0].satz, netto: r2o(total - m), mwst: m }] }
    if (!saetze.length || Math.abs(sum(saetze) - total) > Math.max(0.05, Math.abs(total) * 0.01)) {
      if (saetze.length > 1 && saetze.every(s => !s.nurSteuer)) { /* mehrere Sätze, Summe passt nicht → Bruttosumme maßgeblich, auf größten Satz verteilen */ const rest = r2o(total - sum(saetze.slice(1))); const q = saetze[0].satz / 100; saetze[0] = { satz: saetze[0].satz, netto: r2o(rest / (1 + q)), mwst: r2o(rest - rest / (1 + q)) } }
      else if (netto && Math.abs(netto) < Math.abs(total)) { const m = r2o(total - netto); const q = m / netto; const satz = Math.abs(q - 0.07) < 0.01 ? 7 : Math.abs(q - 0.19) < 0.01 ? 19 : 19; saetze = Math.abs(q - satz / 100) < 0.01 ? [{ satz, netto, mwst: m }] : [{ satz: 19, netto: r2o(total / 1.19), mwst: r2o(total - total / 1.19) }] }
      else { const satz = saetze[0]?.satz || 19, q = satz / 100; saetze = [{ satz, netto: r2o(total / (1 + q)), mwst: r2o(total - total / (1 + q)) }] }
    }
  }
  saetze = saetze.map(({ nurSteuer, ...s }) => s);
  if (gutschrift) { total = -Math.abs(total); saetze = saetze.map(s => ({ ...s, netto: -Math.abs(s.netto), mwst: -Math.abs(s.mwst) })) }
  r.saetze = saetze; r.brutto = r2o(total || 0);
  // Skonto
  const sk = raw.match(/(\d{1,2}(?:[,.]\d{1,2})?)\s*%\s*skonto|skonto[^\n%]{0,40}?(\d{1,2}(?:[,.]\d{1,2})?)\s*%/i);
  if (sk && r.brutto) { const proz = num(sk[1] || sk[2]); const skl = lines.find(l => /skonto/i.test(l) && moneys(l).length); let mit = null; if (skl) { const ms = moneys(skl).filter(v => v < r.brutto && v > r.brutto * 0.85); if (ms.length) mit = ms[ms.length - 1] } if (!mit && proz > 0 && proz < 10) mit = r2o(r.brutto * (1 - proz / 100)); if (proz > 0 && proz < 10) r.skonto = { proz, bruttoMit: mit } }
  // Zahlart
  if (/girocard|ec-?karte|ec\s+cash|maestro|v\s?pay|visa|mastercard|kreditkarte|kartenzahlung|contactless|kontaktlos|debit/i.test(raw)) r.zahlart = 'karte';
  else if (/paypal/i.test(raw)) r.zahlart = 'paypal';
  else if (/r[üu]ckgeld|\bbar\b|barzahlung|bar bezahlt|gegeben/i.test(raw)) r.zahlart = 'bar';
  else if (/lastschrift|wird.{0,30}abgebucht|bankeinzug|sepa-?mandat/i.test(raw)) r.zahlart = 'lastschrift';
  else if (/zahlbar\s+(bis|innerhalb|sofort)|bitte [üu]berweisen|[üu]berweisung|zahlungsziel/i.test(raw)) r.zahlart = 'ueberweisung';
  // Kategorie: eigene frühere Zuordnung > Marke > Stichworte
  const hk = Object.entries(P.hist || {}).find(([k]) => k && (r.lieferant.toLowerCase() === k || (k.length >= 4 && low.includes(k))));
  r.kat = hk ? hk[1] : mk ? mk[2] : (KAT_REGEL.find(([rx]) => rx.test(raw)) || [, 'sonstiges'])[1];
  if (r.kat === 'material' && Math.abs(r.saetze.reduce((a, s) => a + s.netto, 0)) > 800 && /(maschine|ger[äa]t|laptop|notebook|computer|anh[äa]nger)/i.test(raw) && !mk) r.kat = 'anlage';
  // Käufer
  if (firmaRx.test(raw)) r.kaeufer = 'Firma';
  else { const p = (P.personen || []).find(n => n && n.length >= 3 && low.includes(n.toLowerCase())); if (p) r.kaeufer = p }
  // Baustelle
  for (const [id, name, kunde] of P.baustellen || []) { const cand = [name, kunde].filter(x => x && x.length >= 4); if (cand.some(x => low.includes(String(x).toLowerCase()))) { r.baustelleId = id; break } }
  // Kurztext
  if (r.kat === 'material') { const pos = parseOcr(raw).positionen.map(p => p.bez).filter(b => b.length >= 4 && !/(str\.|stra(ß|ss)e|weg\b|platz\b|\d{5}|gmbh|\bag\b|\bkg\b|tel|fax|filiale|niederlassung|rechnung|kunde|zahlbar|iban)/i.test(b)).slice(0, 3); r.text = pos.join(', ').slice(0, 60) || 'Material' }
  else r.text = ({ kraftstoff: 'Kraftstoff', bewirtung: 'Bewirtung', reise: 'Reisekosten', kfz: 'Kfz-Werkstatt', telefon: 'Telefon / Internet', buero: 'Büro / Porto' })[r.kat] || '';
  // Seiteninfo für das Zusammenfassen
  const sm = raw.match(RX.seite) || raw.match(RX.seiteNur);
  r._seite = sm ? +sm[1] : null; r._von = sm && sm[2] ? +sm[2] : null;
  r._uebertrag = RX.uebertrag.test(raw); r._summe = br.length > 0;
  r._leer = !r.brutto && !r.belegnr && !r.datum && !r.lieferant;
  return r;
}
const nrNorm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
function gruppiere(teile) {
  // teile[i] = parseBeleg-Ergebnis für Bild i; zusammengehörende Seiten in Gruppen sammeln
  const gruppen = [];
  for (let i = 0; i < teile.length; i++) {
    const t = teile[i], g = gruppen[gruppen.length - 1], v = g && teile[g[g.length - 1]];
    let dazu = false;
    if (t.belegnr && nrNorm(t.belegnr).length >= 3) { const alt = gruppen.find(gr => gr.some(k => teile[k].belegnr && nrNorm(teile[k].belegnr) === nrNorm(t.belegnr))); if (alt) { alt.push(i); continue } }
    if (g) {
      const gNr = g.map(k => teile[k].belegnr).find(Boolean);
      const gLief = g.map(k => teile[k].lieferant).find(Boolean);
      const gleicherLief = !t.lieferant || !gLief || t.lieferant.toLowerCase() === gLief.toLowerCase();
      if (gNr && t.belegnr && nrNorm(gNr).length >= 3) dazu = nrNorm(gNr) === nrNorm(t.belegnr);
      else if (t._seite > 1 && (v._seite === t._seite - 1 || (!v._seite && g.length === t._seite - 1)) && gleicherLief) dazu = true;
      else if (t._seite > 1 && !v._seite && gleicherLief && !v._summe) dazu = true;
      else if (t._uebertrag && !v._summe && gleicherLief) dazu = true;
      else if (v._uebertrag && !v._summe && gleicherLief && !(t._seite === 1)) dazu = true;
      else if (t._leer && v._von && (v._seite || 1) < v._von) dazu = true;
      if (dazu && v._von && t._von && v._von !== t._von && !(gNr && t.belegnr)) dazu = false;
    }
    if (dazu) g.push(i); else gruppen.push([i]);
  }
  return gruppen.map(g => {
    const ts = g.map(k => teile[k]);
    const mitSumme = [...ts].reverse().find(t => t._summe && t.brutto) || [...ts].reverse().find(t => t.brutto) || ts[ts.length - 1];
    const erst = f => (ts.find(t => t[f]) || {})[f] || null;
    const texte = [...new Set(ts.map(t => t.text).filter(Boolean))].join(', ').slice(0, 60);
    const { _seite, _von, _uebertrag, _summe, _leer, ...b } = { ...mitSumme, datum: erst('datum'), lieferant: erst('lieferant') || '', belegnr: erst('belegnr') || '', kaeufer: erst('kaeufer'), baustelleId: erst('baustelleId'), zahlart: mitSumme.zahlart || erst('zahlart') || '', skonto: mitSumme.skonto || erst('skonto'), text: texte || mitSumme.text, kat: ts.find(t => t.kat && t.kat !== 'sonstiges')?.kat || mitSumme.kat };
    b.bilder = g; return b;
  });
}
async function ocrBeleg(prompt, images, signal) {
  const P = promptInfo(prompt), multi = prompt.includes('"bilder"');
  const teile = [];
  for (let i = 0; i < images.length; i++) teile.push(parseBeleg(await ocrText(images[i], i, images.length, signal), P));
  setStatus('');
  if (multi) {
    if (teile.every(t => !t.brutto)) throw err('ocr_empty');
    const belege = gruppiere(teile);
    toast(`Offline gelesen: ${belege.length} Beleg${belege.length === 1 ? '' : 'e'} aus ${images.length} Bildern – bitte Beträge prüfen`);
    return { belege, _local: true };
  }
  // Ein Aufruf mit mehreren Bildern = Seiten desselben Belegs
  const alle = teile.length > 1 ? (() => { const ts = teile; const mit = [...ts].reverse().find(t => t.brutto) || ts[0]; return { ...mit, datum: ts.find(t => t.datum)?.datum || null, lieferant: ts.find(t => t.lieferant)?.lieferant || '', belegnr: ts.find(t => t.belegnr)?.belegnr || '' } })() : teile[0];
  const { _seite, _von, _uebertrag, _summe, _leer, ...r } = alle;
  if (!r.brutto) throw err('ocr_empty');
  toast('Offline gelesen – bitte Beträge prüfen');
  r._local = true; return r;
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
    if (images.length && prompt.includes('"istBeleg"')) return ocrBeleg(prompt, images, opt.signal);
    if (images.length && prompt.includes('"positionen"')) return ocrMaterial(images, opt.signal, prompt);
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
    if (el.closest('#lockBar') || el.matches('[data-go="backup"],[data-off="update"],[data-off="ocr"]')) continue;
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
window.HWoff = { card, parseOcr, parseBeleg, gruppiere, ocrText, prepImage, getOcr, bestMatch, where, label, afterRender, setBackend: b => { backend = b } };
})();
