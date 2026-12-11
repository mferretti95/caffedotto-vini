// Caffedotto Vini – scanner (prototipo)
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

// Chiave pubblica: i dati sono protetti da login + RLS (solo utenti autorizzati).
const SUPABASE_URL = 'https://omgulcailinihegwbnen.supabase.co';
const SUPABASE_KEY = 'sb_publishable_LUIpSoGxmI0mVq7xh6QtRw_sDFqI2LZ';
const BUCKET = 'vini_foto';
const TABLE = 'vini_articoli';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- regolazioni ----------
const DEFAULTS = { sharp: 35, still: 10, stable: 350, newScene: 14, gap: 5, filter: 20 };
const BARCODE_WINDOW = 12000; // ms: il codice si aggancia all'ultima bottiglia senza codice
const CFG_KEY = 'vini_cfg_v5';
let cfg = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(CFG_KEY) || '{}') };
const saveCfg = () => localStorage.setItem(CFG_KEY, JSON.stringify(cfg));

// ---------- schermate ----------
function show(id) {
  for (const s of ['login', 'start', 'scanner']) $(s).classList.toggle('hidden', s !== id);
}
// Accesso libero (scelta del titolare): niente login, si entra direttamente.
async function init() {
  show('start');
}
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-err').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
  if (error) { $('login-err').textContent = 'Accesso non riuscito: ' + error.message; return; }
  const r = await sb.from(TABLE).select('id', { count: 'exact', head: true });
  if (r.error) { $('login-err').textContent = 'Utente non autorizzato.'; await sb.auth.signOut(); return; }
  show('start');
});
$('btn-logout').addEventListener('click', async () => { await sb.auth.signOut(); show('login'); });
$('btn-start').addEventListener('click', startScanner);

// ---------- modalità: acquisisci / cerca ----------
let mode = 'acquisisci';
function setMode(m) {
  mode = m;
  document.querySelectorAll('#modes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  $('scanner').classList.toggle('mode-cerca', m === 'cerca');
  if (sheetOpen) closeSheet();
  target = null; step = 'attesa'; scanB = null; renderSteps(); renderList();
  banner(m === 'cerca' ? '🔍 CERCA: codice a barre o etichetta' : '📷 ACQUISISCI: premi Avvia scan', 'info', 1800);
  armed = true; lastShotThumb = null;
  renderCurrent();
}

// ---------- fotocamera ----------
const video = $('video');
const overlay = $('overlay');
const octx = overlay.getContext('2d');
let track = null, torchOn = false;

async function openCamera() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  video.srcObject = stream;
  await video.play();
  track = stream.getVideoTracks()[0];
  try { await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch {}
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  if (caps.torch) $('btn-torch').classList.remove('hidden');
  torchOn = false;
  // se il sistema interrompe la fotocamera, la riapriamo
  track.addEventListener('ended', () => restartCamera(true));
  track.addEventListener('mute', () => setTimeout(() => { if (track?.muted) restartCamera(true); }, 1500));
  lastFrameAt = now();
}

// ---------- controllo "immagine bloccata" ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms) => Promise.race([p, sleep(ms).then(() => { throw new Error('timeout'); })]);
let lastFrameAt = 0, lastVT = -1, lastLoopAt = 0, lastRestart = 0, restarting = false;
if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
  const onFrame = () => { lastFrameAt = now(); video.requestVideoFrameCallback(onFrame); };
  video.requestVideoFrameCallback(onFrame);
}
async function restartCamera(hard = false) {
  if (restarting || document.visibilityState !== 'visible') return;
  restarting = true; lastRestart = now();
  try {
    if (!hard) { try { await video.play(); } catch {} await sleep(700); }
    if (hard || now() - lastFrameAt > 1000 || track?.readyState === 'ended') {
      video.srcObject?.getTracks().forEach((tr) => tr.stop());
      await openCamera();
      toast('Fotocamera riavviata', 1500);
    }
  } catch (e) { toast('Fotocamera non disponibile: ' + (e.message || e) + ' · tocca per riprovare', 4000); }
  finally { restarting = false; lastFrameAt = now(); lastRestart = now(); stillSince = now(); }
}
function watchdog(t) {
  // fotogrammi nuovi? (requestVideoFrameCallback o, in mancanza, il tempo del video)
  if (video.currentTime !== lastVT) { lastVT = video.currentTime; if (!('requestVideoFrameCallback' in video)) lastFrameAt = t; }
  // se è stata la pagina a fermarsi (telefono impegnato), non è colpa della fotocamera
  if (t - lastLoopAt > 500) lastFrameAt = Math.max(lastFrameAt, t);
  lastLoopAt = t;
  if (!restarting && document.visibilityState === 'visible' && t - lastRestart > 6000 &&
      (video.paused || track?.readyState === 'ended' || t - lastFrameAt > 2000)) restartCamera();
}

async function startScanner() {
  show('scanner');
  try {
    await openCamera();
  } catch (err) {
    toast('Fotocamera non disponibile: ' + err.message, 4000);
    return;
  }
  try { await navigator.wakeLock?.request('screen'); } catch {}
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible') {
      try { await navigator.wakeLock?.request('screen'); } catch {}
      lastFrameAt = now(); lastRestart = 0;
      setTimeout(() => { if (video.paused || track?.readyState === 'ended' || now() - lastFrameAt > 1200) restartCamera(); }, 800);
    }
  });
  resizeOverlay();
  await setupBarcode();
  loadNet();
  loadHistory();
  requestAnimationFrame(loop);
}
$('btn-torch').addEventListener('click', async () => {
  torchOn = !torchOn;
  try { await track.applyConstraints({ advanced: [{ torch: torchOn }] }); } catch {}
});

function camBox() { return $('cam').getBoundingClientRect(); }
function resizeOverlay() {
  const r = camBox(), dpr = window.devicePixelRatio || 1;
  overlay.width = r.width * dpr; overlay.height = r.height * dpr;
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener('resize', resizeOverlay);

// mappa coordinate video -> riquadro fotocamera (object-fit: cover)
function mapper() {
  const r = camBox(), vw = video.videoWidth, vh = video.videoHeight;
  const s = Math.max(r.width / vw, r.height / vh);
  const ox = (r.width - vw * s) / 2, oy = (r.height - vh * s) / 2;
  return { toScreen: (x, y) => [x * s + ox, y * s + oy], toVideo: (x, y) => [(x - ox) / s, (y - oy) / s] };
}
function guideRect() {
  const r = camBox();
  // sotto barra, modalità e indicazioni (≈170 px), sopra il banner (≈70 px)
  // etichetta: rettangolo verticale (come l'etichetta di una bottiglia)
  const top = 120, bottom = 74, avail = Math.max(140, r.height - top - bottom);
  const h = avail, w = Math.min(r.width * 0.72, h * 0.62);
  return { x: (r.width - w) / 2, y: top + (avail - h) / 2, w, h };
}
// codice a barre: rettangolo orizzontale più piccolo, al centro
function barcodeRect() {
  const r = camBox();
  const w = Math.min(r.width * 0.78, 380), h = w * 0.42;
  return { x: (r.width - w) / 2, y: Math.max(120, (r.height - h) / 2), w, h };
}
function screenRectToVideo(g) {
  const m = mapper();
  const [x1, y1] = m.toVideo(g.x, g.y), [x2, y2] = m.toVideo(g.x + g.w, g.y + g.h);
  const cx = (v, max) => Math.max(0, Math.min(max, v));
  const x = cx(x1, video.videoWidth), y = cx(y1, video.videoHeight);
  return { x, y, w: cx(x2, video.videoWidth) - x, h: cx(y2, video.videoHeight) - y };
}
const wantsBarcodeFrame = () => mode === 'acquisisci' && (step === 'scelta' || step === 'codice');
function guideRectVideo() {
  const g = guideRect(), m = mapper();
  const [x1, y1] = m.toVideo(g.x, g.y), [x2, y2] = m.toVideo(g.x + g.w, g.y + g.h);
  const cx = (v, max) => Math.max(0, Math.min(max, v));
  const x = cx(x1, video.videoWidth), y = cx(y1, video.videoHeight);
  return { x, y, w: cx(x2, video.videoWidth) - x, h: cx(y2, video.videoHeight) - y };
}

// ---------- analisi immagine (nitidezza + stabilità) ----------
const A = 160;   // lato del campione per nitidezza
const T = 20;    // lato miniatura per confronto scene (A/T intero)
const acan = document.createElement('canvas'); acan.width = A; acan.height = A;
const actx = acan.getContext('2d', { willReadFrequently: true });
let prevThumb = null, lastShotThumb = null, bgThumb = null;
let stillSince = 0, lastSample = null, armed = true;

function sample() {
  const r = guideRectVideo();
  actx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, A, A);
  const d = actx.getImageData(0, 0, A, A).data;
  const g = new Float32Array(A * A);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < A - 1; y++) for (let x = 1; x < A - 1; x++) {
    const k = y * A + x;
    const l = 4 * g[k] - g[k - 1] - g[k + 1] - g[k - A] - g[k + A];
    sum += l; sum2 += l * l; n++;
  }
  const sharp = sum2 / n - (sum / n) ** 2;
  const thumb = new Float32Array(T * T), step = A / T;
  for (let ty = 0; ty < T; ty++) for (let tx = 0; tx < T; tx++) {
    let s = 0;
    for (let y = 0; y < step; y++) for (let x = 0; x < step; x++) s += g[(ty * step + y) * A + tx * step + x];
    thumb[ty * T + tx] = s / (step * step);
  }
  return { sharp, thumb };
}
const thumbDiff = (a, b) => {
  if (!a || !b) return 255;
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  const off = (ma - mb) / a.length; // compensa l'esposizione automatica
  let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i] - off); return s / a.length;
};

// ---------- filtro "è un'etichetta?" (MobileNet, gira nel telefono) ----------
// Classi ImageNet tipiche di bottiglie ed etichette; persone e stanze non ci rientrano.
const LABEL_CLASSES = ['wine bottle', 'red wine', 'beer bottle', 'pop bottle', 'water bottle', 'whiskey jug', 'water jug',
  'pill bottle', 'packet', 'carton', 'menu', 'book jacket', 'envelope', 'comic book', 'crossword', 'web site',
  'lotion', 'sunscreen', 'perfume', 'hair spray', 'beer glass', 'goblet', 'eggnog', 'cocktail shaker', 'corkscrew', 'wine',
  // etichette fotografate in piano vengono spesso scambiate per queste:
  'doormat', 'brass', 'prayer rug', 'binder', 'notebook', 'beaker'];
let net = null, netState = 'caricamento…', classifying = false, rejectThumb = null, rejectAt = 0, lastVerdict = null;
const ncan = document.createElement('canvas'); ncan.width = ncan.height = 224;
const nctx = ncan.getContext('2d');
async function loadNet() {
  try {
    for (let i = 0; i < 100 && !(window.mobilenet && window.tf); i++) await new Promise((r) => setTimeout(r, 100));
    if (!window.mobilenet) throw new Error('libreria non caricata');
    net = await window.mobilenet.load({ version: 2, alpha: 1.0 });
    netState = 'pronto';
    loadIndex();
  } catch (e) { console.warn(e); netState = 'non disponibile'; }
  $('m-net').textContent = netState;
}
function scoreOf(preds) {
  let s = 0;
  for (const p of preds) if (LABEL_CLASSES.some((c) => p.className.includes(c))) s += p.probability;
  return s;
}
async function labelScore() {
  // ritaglio del riquadro + inquadratura intera: vale il punteggio più alto
  const r = guideRectVideo();
  nctx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, 224, 224);
  const p1 = await net.classify(ncan, 20);
  const side = Math.min(video.videoWidth, video.videoHeight);
  nctx.drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, 224, 224);
  const p2 = await net.classify(ncan, 20);
  const s1 = scoreOf(p1), s2 = scoreOf(p2);
  return s1 >= s2 ? { score: s1, top: p1[0]?.className } : { score: s2, top: p2[0]?.className };
}

// ---------- impronte delle etichette (ricerca per etichetta) ----------
const SIM_SICURA = 0.75, SIM_MARGINE = 0.08, SIM_MIN = 0.60;
const ecan = document.createElement('canvas'); ecan.width = ecan.height = 224;
const ectx = ecan.getContext('2d');
let index = [];            // [{aid, foto, vec}]
let indexReady = false;
async function embedCanvas(src) {
  ectx.drawImage(src, 0, 0, 224, 224);
  const t = net.infer(ecan, true);
  const d = await t.data(); t.dispose();
  let n = 0; for (const v of d) n += v * v; n = Math.sqrt(n) || 1;
  return Float32Array.from(d, (v) => v / n);
}
function packEmb(v) {
  let m = 0; for (const x of v) m = Math.max(m, Math.abs(x));
  const b = new Int8Array(v.length); for (let i = 0; i < v.length; i++) b[i] = Math.round((v[i] / (m || 1)) * 127);
  let str = ''; const u = new Uint8Array(b.buffer); for (let i = 0; i < u.length; i++) str += String.fromCharCode(u[i]);
  return btoa(str);
}
function unpackEmb(s64) {
  const bin = atob(s64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  const b = new Int8Array(u.buffer); let n = 0; for (const x of b) n += x * x; n = Math.sqrt(n) || 1;
  return Float32Array.from(b, (x) => x / n);
}
function dot(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }
function searchIndex(vec) {
  const best = new Map(); // articolo -> somiglianza massima fra le sue foto
  for (const e of index) { const s = dot(vec, e.vec); if (!(best.get(e.aid) >= s)) best.set(e.aid, s); }
  return [...best.entries()].map(([aid, sim]) => ({ aid, sim })).sort((a, b) => b.sim - a.sim);
}
async function selectAll(table, cols) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(table).select(cols).range(from, from + 999);
    if (error) throw error;
    out.push(...data); if (data.length < 1000) break;
  }
  return out;
}
async function loadIndex() {
  try {
    const rows = await selectAll('vini_embeddings', 'articolo_id, foto, emb');
    index = rows.map((r) => ({ aid: r.articolo_id, foto: r.foto, vec: unpackEmb(r.emb) }));
    indexReady = true;
    renderIndexState();
    backfillEmbeddings();
  } catch (e) { console.warn(e); $('m-index').textContent = 'errore: ' + (e.message || e); }
}
function renderIndexState(extra = '') {
  $('m-index').textContent = `${new Set(index.map((e) => e.aid)).size} vini · ${index.length} foto${extra}`;
}
// calcola le impronte delle foto salvate prima (o scattate col filtro non pronto)
let backfilling = false;
async function backfillEmbeddings() {
  if (backfilling || !net) return;
  backfilling = true;
  try {
    const have = new Set(index.map((e) => e.foto));
    const arts = await selectAll(TABLE, 'id, foto');
    const todo = arts.flatMap((a) => (a.foto || []).filter((f) => !have.has(f)).map((f) => ({ aid: a.id, foto: f })));
    for (let i = 0; i < todo.length; i++) {
      renderIndexState(` · impronte ${i}/${todo.length}`);
      const { aid, foto } = todo[i];
      try {
        const dl = await sb.storage.from(BUCKET).download(foto);
        if (dl.error) continue;
        const bmp = await createImageBitmap(dl.data);
        const vec = await embedCanvas(bmp); bmp.close?.();
        await saveEmbedding(aid, foto, vec);
      } catch (e) { console.warn(e); }
      await new Promise((r) => setTimeout(r, 50));
    }
  } catch (e) { console.warn(e); }
  backfilling = false;
  renderIndexState();
}
async function saveEmbedding(aid, foto, vec) {
  const { error } = await sb.from('vini_embeddings').upsert({ articolo_id: aid, foto, emb: packEmb(vec) }, { onConflict: 'foto', ignoreDuplicates: true });
  if (error) throw error;
  if (!index.some((e) => e.foto === foto)) index.push({ aid, foto, vec });
}

// ---------- codici a barre ----------
let detector = null, zxReader = null, zxCanvas = null, zxCtx = null, lastBarcodeScan = 0, barcodeBusy = false;
let barcodeBox = null, zxTurn = 0;

async function setupBarcode() {
  if ('BarcodeDetector' in window) {
    try {
      const fmts = await BarcodeDetector.getSupportedFormats();
      const want = ['ean_13', 'ean_8', 'upc_a', 'upc_e'].filter((f) => fmts.includes(f));
      if (want.length) { detector = new BarcodeDetector({ formats: want }); $('m-reader').textContent = 'nativo'; return; }
    } catch {}
  }
  for (let i = 0; i < 50 && !window.ZXing; i++) await new Promise((r) => setTimeout(r, 100));
  if (!window.ZXing) { $('m-reader').textContent = 'non disponibile'; return; }
  const Z = window.ZXing;
  const hints = new Map();
  hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E]);
  hints.set(Z.DecodeHintType.TRY_HARDER, true);
  zxReader = new Z.MultiFormatReader(); zxReader.setHints(hints);
  zxCanvas = document.createElement('canvas'); zxCtx = zxCanvas.getContext('2d', { willReadFrequently: true });
  $('m-reader').textContent = 'ZXing';
}

async function scanBarcode(now) {
  if (barcodeBusy || now - lastBarcodeScan < (detector ? 120 : 220)) return;
  lastBarcodeScan = now; barcodeBusy = true;
  try {
    if (detector) {
      const res = await withTimeout(detector.detect(video), 1500);
      if (res.length) {
        const b = res[0];
        const pts = b.cornerPoints?.length ? b.cornerPoints.map((p) => [p.x, p.y])
          : [[b.boundingBox.x, b.boundingBox.y], [b.boundingBox.right, b.boundingBox.y], [b.boundingBox.right, b.boundingBox.bottom], [b.boundingBox.x, b.boundingBox.bottom]];
        onBarcode(b.rawValue, pts);
      }
    } else if (zxReader) {
      const Z = window.ZXing;
      // iPhone: un tentativo sul ritaglio della cornice del codice ad alta risoluzione (barre più nitide),
      // uno sull'inquadratura intera, alternati
      zxTurn = (zxTurn + 1) % 3;
      let src;
      if (zxTurn < 2) {
        const k = barcodeRect(), padX = k.w * 0.25, padY = k.h * 0.6;
        src = screenRectToVideo({ x: k.x - padX, y: k.y - padY, w: k.w + 2 * padX, h: k.h + 2 * padY });
      } else src = { x: 0, y: 0, w: video.videoWidth, h: video.videoHeight };
      if (src.w < 20 || src.h < 20) throw new Error('ritaglio vuoto');
      const scale = Math.min(zxTurn < 2 ? 2 : 1, (zxTurn < 2 ? 1100 : 900) / Math.max(src.w, src.h));
      zxCanvas.width = Math.round(src.w * scale); zxCanvas.height = Math.round(src.h * scale);
      zxCtx.drawImage(video, src.x, src.y, src.w, src.h, 0, 0, zxCanvas.width, zxCanvas.height);
      try {
        const lum = new Z.HTMLCanvasElementLuminanceSource(zxCanvas);
        const r = zxReader.decode(new Z.BinaryBitmap(new Z.HybridBinarizer(lum)));
        const rp = (r.getResultPoints() || []).map((p) => [src.x + p.getX() / scale, src.y + p.getY() / scale]);
        let pts;
        if (rp.length >= 2) {
          const xs = rp.map((p) => p[0]), ys = rp.map((p) => p[1]);
          const x1 = Math.min(...xs), x2 = Math.max(...xs), yc = ys.reduce((a, b) => a + b) / ys.length;
          const pad = (x2 - x1) * 0.08, hh = (x2 - x1) * 0.35;
          pts = [[x1 - pad, yc - hh], [x2 + pad, yc - hh], [x2 + pad, yc + hh], [x1 - pad, yc + hh]];
        }
        onBarcode(r.getText(), pts);
      } catch { /* nessun codice in questo fotogramma */ }
    }
  } catch {}
  barcodeBusy = false;
}

// ---------- bottiglie ----------
// b = { id, num, created, photos:[{path, url, state}], barcode, barcodeAt, assente, error, chain, el, announced }
const bottles = [];
let current = null, lastEvent = 0, forceNew = false;
let target = null, targetUntil = 0; // bottiglia scelta dalla lista da completare
let targetKind = 'foto';            // 'codice' = si aspetta solo il codice a barre, niente foto automatiche
let nextNum = 1;
const now = () => performance.now();

function bottleStatus(b) {
  if (b.error || b.photos.some((p) => p.state === 'error') || (!b.photos.length && b.barcode && now() - b.barcodeAt > cfg.gap * 1000)) return 'r';
  if (b.photos.length && (b.barcode || b.assente)) return 'g';
  if (b.photos.length) return 'y';
  return 'p'; // in corso
}

function needNewBottle(t, barcode) {
  if (!current || forceNew) return true;
  if (t - lastEvent > cfg.gap * 1000) return true;
  if (barcode && current.barcode && current.barcode !== barcode) return true;
  return false;
}
function activeBottle(t, barcode) {
  if (target && t < targetUntil) return target;
  if (target) { target = null; }
  // codice a barre dopo la foto dell'etichetta: stessa bottiglia, anche se è passato qualche secondo
  if (barcode && current && !forceNew && !current.barcode && current.photos.length && t - current.lastPhotoAt < BARCODE_WINDOW) return current;
  if (needNewBottle(t, barcode)) newBottle();
  return current;
}
function newBottle() {
  const prev = current;
  current = makeBottle({ id: crypto.randomUUID(), created: false });
  bottles.unshift(current);
  forceNew = false;
  renderList(); renderCount();
  if (prev && prev.photos.length && !prev.barcode && !prev.assente) {
    banner(`NUOVA BOTTIGLIA n° ${current.num} · la ${prev.num} è senza codice`, 'warn');
  } else {
    banner(`NUOVA BOTTIGLIA n° ${current.num}`, 'info');
  }
  vibrate([20, 30, 20, 30, 20]);
  return current;
}
function makeBottle(o) {
  return { photos: [], barcode: null, barcodeAt: 0, assente: false, error: null, chain: Promise.resolve(), el: null, announced: false,
    num: nextNum++, when: new Date(), localAt: now(), ops: 0, ...o };
}
function checkComplete(b) {
  if (!b.announced && b.photos.length && (b.barcode || b.assente)) {
    b.announced = true;
    banner(`✓ BOTTIGLIA n° ${b.num} COMPLETA · premi Avvia scan per la prossima`, 'ok', 2200);
    vibrate([80, 60, 80]);
    if (b === target) target = null;
    if (b === current) forceNew = true; // la prossima etichetta è una bottiglia nuova
  }
}

// ---------- flusso guidato: attesa → etichetta → scelta → codice → attesa ----------
// La fotocamera resta sempre accesa; si scatta solo dopo "Avvia scan".
let step = 'attesa', scanB = null;
function setStep(s, b = scanB) {
  step = s; scanB = s === 'attesa' ? null : b; target = scanB;
  armed = true; lastShotThumb = null; confirmOk = null; stillSince = now();
  renderSteps(); renderList(); renderCurrent();
}
function startScan(b = null) { if (mode !== 'acquisisci') setMode('acquisisci'); setStep('etichetta', b); vibrate(20); }
function goIdle() { setStep('attesa'); }
function renderSteps() {
  const box = $('scan-actions'); box.innerHTML = '';
  const btn = (label, cls, fn) => { const e = document.createElement('button'); e.className = cls; e.textContent = label; e.onclick = fn; return e; };
  const note = (txt) => { const p = document.createElement('p'); p.className = 'step-note'; p.textContent = txt; return p; };
  const row = (...els) => { const d = document.createElement('div'); d.className = 'row'; d.append(...els); return d; };
  const n = scanB ? ` n° ${scanB.num}` : '';
  if (step === 'attesa') box.append(btn('▶ Avvia scan', 'big start', () => startScan()));
  else if (step === 'etichetta') box.append(note(`Inquadra l'etichetta${n} nella cornice: scatta da sola · tocca l'immagine per mettere a fuoco`),
    row(btn('Annulla', 'mid', cancelScan), btn('📸 Scatta ora', 'big', manualShot)));
  else if (step === 'scelta') box.append(
    btn('📷 Scannerizza barcode', 'big', () => setStep('codice')),
    btn('✓ Completa senza codice', 'big alt', completeWithout),
    row(btn('Scarta questa bottiglia', 'mid danger', cancelScan)));
  else if (step === 'codice') box.append(
    note(`Inquadra il codice a barre della bottiglia${n}`),
    row(btn('← Indietro', 'mid', () => setStep('scelta')), btn('✓ Completa senza codice', 'mid', completeWithout)));
}
function completeWithout() {
  const b = scanB;
  if (b && b.photos.length) markAssente(b);
  goIdle();
}
function cancelScan() {
  const b = scanB;
  // bottiglia nuova appena iniziata: si toglie; una vecchia presa dalla lista resta com'era
  if (b && !b.fromList && b.photos.length) discardBottle(b);
  goIdle();
}

function onBarcode(code, pts) {
  const t = now();
  if (pts) barcodeBox = { pts, until: t + 900 };
  if (!/^\d{8,14}$/.test(code)) return;
  if (sheetOpen) return;
  if (mode === 'cerca') { lookup(code); return; }
  // in acquisizione il codice vale solo dopo l'etichetta (scelta) o dopo "Scannerizza barcode"
  if ((step !== 'scelta' && step !== 'codice') || !scanB) return;
  const b = scanB;
  if (b.barcode === code) return;
  b.barcode = code; b.barcodeAt = t; b.assente = false;
  lastEvent = t;
  vibrate([30, 40, 30]);
  enqueue(b, async () => {
    await ensureRow(b);
    const { error } = await sb.from(TABLE).update({ barcode: code, barcode_assente: false }).eq('id', b.id);
    if (error) throw error;
  });
  checkComplete(b);
  if (b.photos.length) goIdle(); else setStep('etichetta', b);
  renderAll(b);
  checkDuplicateBarcode(b, code);
}

// ---------- articolo già esistente (doppioni in acquisizione) ----------
const SIM_DOPPIONE = 0.80;
async function checkDuplicateBarcode(b, code) {
  if (b.dupHandled) return;
  const { data, error } = await sb.from(TABLE).select('*').eq('barcode', code).neq('id', b.id).order('created_at').limit(1);
  if (error || !data.length) return;
  showDuplicate(b, data[0], `Stesso codice a barre ${code}`);
}
function checkDuplicateLabel(b, vec) {
  if (b.dupHandled || !indexReady) return;
  const hits = searchIndex(vec).filter((h) => h.aid !== b.id && !bottles.some((x) => x.id === h.aid && x.dupOf));
  const [a, b2] = hits;
  if (!a || a.sim < SIM_DOPPIONE || (b2 && a.sim - b2.sim < SIM_MARGINE)) return;
  // se nel frattempo arriva il codice a barre decide lui; altrimenti avviso dopo 3 s
  setTimeout(async () => {
    if (b.barcode || b.dupHandled || !bottles.includes(b)) return;
    const { data } = await sb.from(TABLE).select('*').eq('id', a.aid).single();
    if (data) showDuplicate(b, data, `Etichetta molto simile (${Math.round(a.sim * 100)}%)`);
  }, 3000);
}
let dupQueue = [];
async function showDuplicate(b, ex, motivo) {
  if (b.dupHandled) return;
  if (sheetOpen) { dupQueue.push([b, ex, motivo]); return; }
  b.dupHandled = true;
  vibrate([300, 100, 300]);
  banner(`⚠ ARTICOLO GIÀ ESISTENTE`, 'warn', 2500);
  const exB = bottles.find((x) => x.id === ex.id);
  const urls = await signed(ex.foto);
  const nome = [ex.produttore, ex.nome].filter(Boolean).join(' · ') || (exB ? `Bottiglia n° ${exB.num}` : 'Articolo già acquisito');
  $('sh-title').textContent = 'Articolo già esistente';
  setPill('y', 'Doppione?');
  $('sh-photos').innerHTML = urls.map((u) => `<img src="${esc(u)}" alt="">`).join('');
  $('sh-info').innerHTML = `
    <p class="dup">La bottiglia n° ${b.num} che stai acquisendo sembra già in catalogo.<br><small>${esc(motivo)}</small></p>
    <div class="kv"><span>Già in catalogo</span><b>${esc(nome)}${ex.annata ? ' ' + esc(ex.annata) : ''}</b></div>
    <div class="kv"><span>Codice a barre</span><b>${esc(ex.barcode || '—')}</b></div>
    <div class="kv"><span>Prezzo al tavolo</span><b>${euro(ex.prezzo_tavolo ?? ex.prezzo_consigliato_tavolo)}</b></div>
    ${ex.when || ex.created_at ? `<div class="kv"><span>Acquisito il</span><b>${new Date(ex.created_at).toLocaleString('it-IT')}</b></div>` : ''}`;
  $('sh-actions').innerHTML = '';
  addAction('Scarta questa scansione', 'big', () => { discardBottle(b); closeSheet(); banner('Scansione scartata · passa la prossima', 'info'); });
  addAction('Unisci le foto a quello esistente', 'big alt', () => { mergeInto(b, ex); closeSheet(); banner("Foto aggiunte all'articolo esistente", 'ok'); });
  addAction('È un vino diverso: tienila', 'big grey', () => { closeSheet(); });
  openSheet();
}
function dropFromList(b) {
  const i = bottles.indexOf(b); if (i >= 0) bottles.splice(i, 1);
  if (current === b) { current = null; forceNew = true; }
  if (target === b) target = null;
  if (scanB === b) goIdle();
  droppedIds.add(b.id);
  b.dupOf = true;
  renderList(); renderCount(); renderCurrent(); renderQueue();
}
function discardBottle(b) {
  enqueue(b, async () => {
    if (b.created) { const { error } = await sb.from(TABLE).delete().eq('id', b.id); if (error) throw error; }
    index = index.filter((e) => e.aid !== b.id);
  });
  dropFromList(b);
}
function mergeInto(b, ex) {
  enqueue(b, async () => {
    const paths = b.photos.filter((p) => p.state === 'saved').map((p) => p.path);
    const { data, error } = await sb.from(TABLE).select('foto, barcode').eq('id', ex.id).single();
    if (error) throw error;
    const patch = { foto: [...new Set([...(data.foto || []), ...paths])] };
    if (!data.barcode && b.barcode) patch.barcode = b.barcode;
    const u = await sb.from(TABLE).update(patch).eq('id', ex.id);
    if (u.error) throw u.error;
    const e2 = await sb.from('vini_embeddings').update({ articolo_id: ex.id }).eq('articolo_id', b.id);
    if (e2.error) throw e2.error;
    if (b.created) { const d = await sb.from(TABLE).delete().eq('id', b.id); if (d.error) throw d.error; }
    notifyChange(ex.id);
    index.forEach((e) => { if (e.aid === b.id) e.aid = ex.id; });
    const exB = bottles.find((x) => x.id === ex.id);
    if (exB) { exB.photos.push(...b.photos.filter((p) => p.state === 'saved')); if (patch.barcode) exB.barcode = patch.barcode; renderCard(exB); }
  });
  dropFromList(b);
}

let flashUntil = 0;
async function takeLabelPhoto(t) {
  if (step !== 'etichetta' || mode !== 'acquisisci') return;
  const b = scanB || newBottle();
  if (b.photos.length >= 4) { toast('Massimo 4 foto per bottiglia'); goIdle(); return; }
  lastEvent = t;
  flashUntil = t + 600;
  vibrate(60);
  // una foto per volta: subito dopo si sceglie codice a barre o "completa senza"
  if (b.barcode || b.assente) { banner('Foto aggiunta ✓', 'ok'); goIdle(); }
  else { setStep('scelta', b); banner(`Bottiglia n° ${b.num} · etichetta presa ✓`, 'ok'); }
  let vec = null;
  try { if (net) vec = await embedCanvas(cropCanvas()); } catch (e) { console.warn(e); }
  const blob = await captureJpeg();
  const photo = { path: `${b.id}/${Date.now()}.jpg`, url: URL.createObjectURL(blob), state: 'pending' };
  b.photos.push(photo); b.lastPhotoAt = t;
  if (vec && b.photos.length === 1 && !b.barcode) checkDuplicateLabel(b, vec);
  renderAll(b);
  enqueue(b, async () => {
    await ensureRow(b);
    const up = await sb.storage.from(BUCKET).upload(photo.path, blob, { contentType: 'image/jpeg', upsert: true });
    if (up.error) { photo.state = 'error'; throw up.error; }
    const { data, error } = await sb.from(TABLE).select('foto').eq('id', b.id).single();
    if (error) throw error;
    const foto = [...new Set([...(data.foto || []), photo.path])];
    const u = await sb.from(TABLE).update({ foto }).eq('id', b.id);
    if (u.error) throw u.error;
    photo.state = 'saved';
    if (vec) { try { await saveEmbedding(b.id, photo.path, vec); renderIndexState(); } catch (e) { console.warn(e); } }
  });
  checkComplete(b);
}

async function ensureRow(b) {
  if (b.created) return;
  const { error } = await sb.from(TABLE).insert({ id: b.id, stato: 'da_ricercare', barcode: b.barcode, barcode_assente: b.assente });
  if (error) throw error;
  b.created = true;
}

// coda sequenziale per bottiglia: 3 tentativi, poi errore visibile
let pending = 0;
function enqueue(b, fn) {
  pending++; b.ops = (b.ops || 0) + 1; renderQueue();
  b.chain = b.chain.then(async () => {
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await fn(); b.error = null; notifyChange(b.id); return; }
      catch (e) { last = e; console.warn(e); await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); }
    }
    b.error = (last && (last.message || last.error || String(last))) || 'errore sconosciuto';
    b.retryFn = fn;
  }).finally(() => { pending--; b.ops--; renderAll(b); });
}

// ---------- lista condivisa e aggiornata live fra più telefoni ----------
// Ogni telefono avvisa gli altri (canale Realtime "broadcast", nessuna modifica al database)
// e, per sicurezza, rilegge la lista ogni 10-30 s. Così tutti vedono le stesse bottiglie.
const SEL = 'id, created_at, barcode, barcode_assente, foto';
const droppedIds = new Set();      // scartate/eliminate qui: non farle ricomparire
let chan = null, chanLive = false, syncTimer = null, syncing = false, wantFull = false, lastFull = 0;
const pendingSync = new Set();
function setupSync() {
  try {
    chan = sb.channel('vini-lista', { config: { broadcast: { self: false } } });
    chan.on('broadcast', { event: 'cambio' }, ({ payload }) => {
      (payload?.ids || []).forEach((id) => pendingSync.add(id));
      scheduleSync(250);
    }).subscribe((st) => { chanLive = st === 'SUBSCRIBED'; renderSyncState(); });
  } catch (e) { console.warn('realtime', e); }
  setInterval(() => {
    if (document.visibilityState === 'visible' && now() - lastFull > (chanLive ? 30000 : 10000)) scheduleSync(0, true);
  }, 2000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleSync(300, true); });
}
function renderSyncState() { const el = $('m-sync'); if (el) el.textContent = chanLive ? 'live ✓' : 'ogni 10 s'; }
function notifyChange(...ids) {
  if (!chan || !ids.length) return;
  try { chan.send({ type: 'broadcast', event: 'cambio', payload: { ids } }).catch?.(() => {}); } catch {}
}
function scheduleSync(delay = 0, full = false) {
  if (full) wantFull = true;
  clearTimeout(syncTimer); syncTimer = setTimeout(runSync, delay);
}
async function runSync() {
  if (syncing) { syncTimer = setTimeout(runSync, 600); return; }
  syncing = true;
  try {
    if (wantFull) { wantFull = false; pendingSync.clear(); await syncAll(); }
    else if (pendingSync.size) { const ids = [...pendingSync]; pendingSync.clear(); await syncIds(ids); }
  } catch (e) { console.warn('sync', e); }
  syncing = false;
}
async function syncAll() {
  const { data, error } = await sb.from(TABLE).select(SEL).order('created_at', { ascending: false }).limit(60);
  if (error) throw error;
  lastFull = now();
  const ids = new Set(data.map((r) => r.id));
  const oldest = data.length === 60 ? new Date(data[data.length - 1].created_at) : null;
  const gone = bottles.filter((b) => b.created && !ids.has(b.id) && (!oldest || b.when >= oldest)).map((b) => b.id);
  await applyRows(data, gone);
}
async function syncIds(ids) {
  const { data, error } = await sb.from(TABLE).select(SEL).in('id', ids);
  if (error) throw error;
  const got = new Set(data.map((r) => r.id));
  await applyRows(data, ids.filter((id) => !got.has(id)));
}
// fonde le righe del database con la lista di questo telefono, senza toccare il lavoro in corso qui
async function applyRows(rows, goneIds = []) {
  const changed = [];
  for (const r of rows) {
    if (droppedIds.has(r.id)) continue;
    let b = bottles.find((x) => x.id === r.id);
    if (!b) {
      b = makeBottle({
        id: r.id, created: true, barcode: r.barcode, assente: r.barcode_assente, announced: true,
        photos: (r.foto || []).map((p) => ({ path: p, state: 'saved' })), when: new Date(r.created_at), localAt: 0,
      });
      bottles.push(b); changed.push(b.id); continue;
    }
    if (b.ops || b.error) continue; // salvataggi in corso (o da riprovare) qui: vince la versione di questo telefono
    let diff = false;
    if ((r.barcode || null) !== (b.barcode || null)) { b.barcode = r.barcode; diff = true; }
    if (!!r.barcode_assente !== !!b.assente) { b.assente = r.barcode_assente; diff = true; }
    const have = new Set(b.photos.map((p) => p.path));
    const add = (r.foto || []).filter((p) => !have.has(p));
    if (add.length) { b.photos.push(...add.map((p) => ({ path: p, state: 'saved' }))); diff = true; }
    if (b.photos.length && (b.barcode || b.assente)) b.announced = true;
    if (diff) changed.push(b.id);
  }
  let removed = 0;
  for (const id of goneIds) {
    const b = bottles.find((x) => x.id === id);
    // non togliere una bottiglia appena creata qui (il database potrebbe non averla ancora mostrata)
    if (!b || b === scanB || b.ops || (b.localAt && now() - b.localAt < 20000)) continue;
    bottles.splice(bottles.indexOf(b), 1); removed++;
    index = index.filter((e) => e.aid !== id);
    if (target === b) target = null;
  }
  if (!changed.length && !removed) return;
  bottles.sort((a, b) => b.when - a.when);
  [...bottles].reverse().forEach((b, i) => { b.num = i + 1; });
  nextNum = bottles.length + 1;
  await signThumbs();
  renderList(); renderCount(); renderCurrent(); renderSteps();
  if (changed.length) refreshEmbeddings(changed);
}
async function signThumbs() {
  const need = bottles.map((b) => b.photos[0]).filter((p) => p && !p.url && p.path);
  if (!need.length) return;
  try {
    const s = await sb.storage.from(BUCKET).createSignedUrls(need.map((p) => p.path), 3600);
    (Array.isArray(s.data) ? s.data : []).forEach((x) => { const p = need.find((q) => q.path === x.path); if (p && x.signedUrl) p.url = x.signedUrl; });
  } catch (e) { console.warn(e); }
}
// impronte delle etichette salvate da altri telefoni: servono a riconoscere i doppioni anche qui
async function refreshEmbeddings(ids) {
  if (!indexReady) return;
  try {
    const { data, error } = await sb.from('vini_embeddings').select('articolo_id, foto, emb').in('articolo_id', ids);
    if (error) throw error;
    for (const r of data) {
      const e = index.find((x) => x.foto === r.foto);
      if (e) e.aid = r.articolo_id; else index.push({ aid: r.articolo_id, foto: r.foto, vec: unpackEmb(r.emb) });
    }
    renderIndexState();
  } catch (e) { console.warn(e); }
}

// ---------- storico da Supabase ----------
async function loadHistory() {
  try { await syncAll(); } catch (e) { toast('Storico non caricato: ' + (e.message || e), 3000); }
  setupSync();
}

// ---------- JPEG compresso (max ~100 KB) ----------
function cropCanvas() {
  const r = guideRectVideo();
  const padX = r.w * 0.12, padY = r.h * 0.12;
  const sx = Math.max(0, r.x - padX), sy = Math.max(0, r.y - padY);
  const sw = Math.min(video.videoWidth - sx, r.w + 2 * padX), sh = Math.min(video.videoHeight - sy, r.h + 2 * padY);
  const k = Math.min(1, 448 / Math.max(sw, sh));
  const c = document.createElement('canvas'); c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  c.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}
async function captureJpeg() {
  const r = guideRectVideo();
  const padX = r.w * 0.12, padY = r.h * 0.12;
  const sx = Math.max(0, r.x - padX), sy = Math.max(0, r.y - padY);
  const sw = Math.min(video.videoWidth - sx, r.w + 2 * padX), sh = Math.min(video.videoHeight - sy, r.h + 2 * padY);
  let maxSide = 1000;
  const c = document.createElement('canvas'), cx = c.getContext('2d');
  for (let round = 0; round < 4; round++) {
    const k = Math.min(1, maxSide / Math.max(sw, sh));
    c.width = Math.round(sw * k); c.height = Math.round(sh * k);
    cx.drawImage(video, sx, sy, sw, sh, 0, 0, c.width, c.height);
    for (let q = 0.8; q >= 0.45; q -= 0.1) {
      const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', q));
      if (blob.size <= 100 * 1024) return blob;
    }
    maxSide *= 0.8;
  }
  return await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.4));
}

// ---------- ciclo principale ----------
let lastAnalysis = 0;
let lastClassifyAt = 0, confirmOk = null;
function loop(t) {
  requestAnimationFrame(loop);
  watchdog(t);
  if (!video.videoWidth || restarting) return;
  if (t - lastAnalysis >= 90 && !sheetOpen) {
    lastAnalysis = t;
    const { sharp, thumb } = sample();
    const motion = thumbDiff(thumb, prevThumb);
    prevThumb = thumb;
    if (motion > cfg.still) stillSince = t;
    const stable = t - stillSince >= cfg.stable;
    const diffLast = thumbDiff(thumb, lastShotThumb);
    const diffBg = bgThumb ? thumbDiff(thumb, bgThumb) : 255;
    lastSample = { thumb };
    if (diffLast >= cfg.newScene) armed = true;
    $('m-sharp').textContent = sharp.toFixed(0);
    $('m-motion').textContent = motion.toFixed(1);
    $('m-diff').textContent = Math.min(diffLast, diffBg).toFixed(0);

    let hint;
    if (mode === 'cerca') {
      hint = 'Inquadra il codice a barre o l\'etichetta';
      const okS = sharp >= cfg.sharp;
      const rejected = rejectThumb && t - rejectAt < 1500 && thumbDiff(thumb, rejectThumb) < cfg.newScene;
      $('diag').textContent = net ? (indexReady ? `Catalogo: ${$('m-index').textContent}` : 'Carico le impronte…') : 'Carico il riconoscimento etichette…';
      if (!okS) hint = 'Avvicina / metti a fuoco';
      else if (!stable) hint = 'Tieni ferma la bottiglia';
      else if (rejected) hint = 'Etichetta non riconosciuta · prova il codice a barre';
      else if (armed && net && indexReady && !classifying && t > flashUntil && !lookingUp) {
        classifying = true; armed = false; lastShotThumb = thumb;
        hint = 'Cerco l\'etichetta…';
        findByLabel(thumb).catch((e) => console.warn(e)).finally(() => { classifying = false; });
      }
    } else {
      const okS = sharp >= cfg.sharp, okM = stable, okD = armed && diffBg >= cfg.newScene;
      // dopo uno scarto riprova solo se l'inquadratura cambia o dopo 1,2 s
      const rejected = rejectThumb && t - rejectAt < 1200 && thumbDiff(thumb, rejectThumb) < cfg.newScene;
      const v = lastVerdict ? ` · Etichetta ${Math.round(lastVerdict.score * 100)}% ${lastVerdict.score * 100 >= cfg.filter ? '✓' : '✗'}` : '';
      $('diag').textContent = `Nitidezza ${sharp.toFixed(0)} ${okS ? '✓' : '✗'} · Fermo ${motion.toFixed(1)} ${okM ? '✓' : '✗'} · Pronto ${okD ? '✓' : '✗'}${v}`;
      const n = scanB ? ` · bottiglia n° ${scanB.num}` : '';
      hint = { attesa: 'Premi ▶ Avvia scan', etichetta: `Inquadra l'etichetta${n}`,
        scelta: 'Etichetta presa ✓ · scegli qui sotto', codice: `Inquadra il codice a barre${n}` }[step];
      if (step !== 'etichetta') { $('diag').textContent = ''; confirmOk = null; }
      else {
      if (!okS) hint = 'Avvicina / metti a fuoco';
      else if (!okM) hint = 'Tieni ferma la bottiglia';
      if (okS && okM && okD && t > flashUntil) {
        if (cfg.filter <= 0 || netState === 'non disponibile') {
          lastShotThumb = thumb; armed = false;
          takeLabelPhoto(t);
        } else if (!net) {
          hint = 'Carico il filtro etichette… (tocca per scattare)';
        } else if (rejected) {
          hint = 'Non sembra un\'etichetta · tocca per scattare';
        } else if (!classifying && t - lastClassifyAt >= 600) {
          classifying = true; lastClassifyAt = t;
          const shot = thumb;
          withTimeout(labelScore(), 4000).then((res) => {
            lastVerdict = res;
            $('m-top').textContent = `${res.top || '–'} (${Math.round(res.score * 100)}%)`;
            if (res.score * 100 >= cfg.filter) {
              rejectThumb = null;
              // serve una seconda conferma sulla stessa inquadratura: niente scatti su frame di passaggio
              if (!confirmOk || thumbDiff(shot, confirmOk) >= cfg.newScene) { confirmOk = shot; return; }
              confirmOk = null;
              if (!sheetOpen && mode === 'acquisisci' && step === 'etichetta' && now() > flashUntil) { lastShotThumb = shot; armed = false; takeLabelPhoto(now()); }
            } else { confirmOk = null; rejectThumb = shot; rejectAt = now(); }
          }).catch((e) => console.warn(e)).finally(() => { classifying = false; });
        }
      }
      if (!okM) confirmOk = null;
      }
      if (t < flashUntil) hint = 'Etichetta acquisita ✓';
    }
    $('hint').textContent = hint;
  }
  // il lettore di codici lavora solo quando serve (ricerca, oppure dopo l'etichetta)
  const wantCode = mode === 'cerca' || step === 'scelta' || step === 'codice';
  if (!sheetOpen && wantCode && !(zxReader && classifying)) scanBarcode(t);
  draw(t);
}

function draw(t) {
  const r = camBox();
  octx.clearRect(0, 0, r.width, r.height);
  const g = guideRect();
  const flashing = t < flashUntil;
  const blink = flashing && Math.floor((flashUntil - t) / 120) % 2 === 0;
  if (mode === 'acquisisci' && (step === 'etichetta' || flashing)) {
    octx.lineWidth = flashing ? 8 : 3;
    octx.strokeStyle = flashing ? (blink ? '#22ff66' : '#16a34a') : 'rgba(255,255,255,0.75)';
    roundRect(g.x, g.y, g.w, g.h, 18); octx.stroke();
    if (flashing) { octx.fillStyle = 'rgba(34,255,102,0.12)'; roundRect(g.x, g.y, g.w, g.h, 18); octx.fill(); }
  } else if (wantsBarcodeFrame()) {
    const k = barcodeRect();
    octx.lineWidth = 3; octx.strokeStyle = 'rgba(255,255,255,0.85)';
    roundRect(k.x, k.y, k.w, k.h, 12); octx.stroke();
    // linea centrale tipo "mirino" per allineare le barre
    octx.lineWidth = 2; octx.strokeStyle = 'rgba(239,68,68,0.8)';
    octx.beginPath(); octx.moveTo(k.x + 10, k.y + k.h / 2); octx.lineTo(k.x + k.w - 10, k.y + k.h / 2); octx.stroke();
  } else if (mode === 'cerca') {
    octx.lineWidth = 2; octx.strokeStyle = 'rgba(255,255,255,0.45)'; octx.setLineDash([10, 8]);
    roundRect(g.x, g.y, g.w, g.h, 18); octx.stroke(); octx.setLineDash([]);
  }
  if (focusMark && t < focusMark.until) {
    const s = 34 + 10 * Math.max(0, (focusMark.until - t - 600) / 300);
    octx.lineWidth = 2; octx.strokeStyle = '#facc15';
    octx.strokeRect(focusMark.x - s, focusMark.y - s, 2 * s, 2 * s);
  }
  if (barcodeBox && t < barcodeBox.until) {
    const m = mapper();
    const p = barcodeBox.pts.map(([x, y]) => m.toScreen(x, y));
    octx.lineWidth = 6; octx.strokeStyle = '#22ff66';
    octx.beginPath(); octx.moveTo(p[0][0], p[0][1]);
    for (let i = 1; i < p.length; i++) octx.lineTo(p[i][0], p[i][1]);
    octx.closePath(); octx.stroke();
    octx.fillStyle = 'rgba(34,255,102,0.18)'; octx.fill();
  }
}
function roundRect(x, y, w, h, r) {
  octx.beginPath(); octx.moveTo(x + r, y); octx.arcTo(x + w, y, x + w, y + h, r); octx.arcTo(x + w, y + h, x, y + h, r);
  octx.arcTo(x, y + h, x, y, r); octx.arcTo(x, y, x + w, y, r); octx.closePath();
}

// ---------- RICERCA: codice -> scheda tecnica ----------
let lastLookup = { code: null, at: 0 };
async function lookup(code) {
  const t = now();
  if (lastLookup.code === code && t - lastLookup.at < 4000) return;
  lastLookup = { code, at: t };
  vibrate([30, 40, 30]);
  lookingUp = true; setTimeout(() => { lookingUp = false; }, 1500);
  const { data, error } = await sb.from(TABLE).select('*').eq('barcode', code).order('created_at', { ascending: false });
  if (error) { toast('Errore ricerca: ' + error.message, 3000); return; }
  if (!data.length) { openNotFound(code); return; }
  openScheda(data[0], data.length);
}

let lookingUp = false;
async function findByLabel(shot) {
  const res = await withTimeout(labelScore(), 4000);
  lastVerdict = res;
  if (res.score * 100 < cfg.filter) { rejectThumb = shot; rejectAt = now(); return; }
  const vec = await embedCanvas(cropCanvas());
  const hits = searchIndex(vec);
  const [a, b2] = hits;
  if (!a || a.sim < SIM_MIN) {
    rejectThumb = shot; rejectAt = now();
    banner('Etichetta non riconosciuta · prova il codice a barre', 'warn', 1800);
    return;
  }
  if (sheetOpen || mode !== 'cerca') return;
  vibrate([30, 40, 30]);
  if (a.sim >= SIM_SICURA && (!b2 || a.sim - b2.sim >= SIM_MARGINE)) {
    const { data, error } = await sb.from(TABLE).select('*').eq('id', a.aid).single();
    if (error) { toast('Errore: ' + error.message, 3000); return; }
    openScheda(data, 1, `Riconosciuta dall'etichetta (somiglianza ${Math.round(a.sim * 100)}%)`);
  } else {
    openCandidates(hits.filter((h) => h.sim >= SIM_MIN - 0.05).slice(0, 3));
  }
}
async function openCandidates(hits) {
  const { data, error } = await sb.from(TABLE).select('*').in('id', hits.map((h) => h.aid));
  if (error) { toast('Errore: ' + error.message, 3000); return; }
  const rows = hits.map((h) => ({ ...data.find((d) => d.id === h.aid), sim: h.sim })).filter((r) => r.id);
  const thumbs = await signed(rows.map((r) => (r.foto || [])[0]).filter(Boolean));
  let ti = 0;
  $('sh-title').textContent = 'Quale di queste?';
  setPill('y', 'Da confermare');
  $('sh-photos').innerHTML = '';
  $('sh-info').innerHTML = '<p class="note">L\'etichetta somiglia a più bottiglie del catalogo (per esempio annate diverse). Scegli quella giusta.</p>';
  $('sh-actions').innerHTML = '';
  for (const r of rows) {
    const url = (r.foto || [])[0] ? thumbs[ti++] : null;
    const nome = [r.produttore, r.nome].filter(Boolean).join(' · ') || `Non ancora identificata${r.barcode ? ' · EAN ' + r.barcode : ''}`;
    const btn = document.createElement('button');
    btn.className = 'cand';
    btn.innerHTML = `${url ? `<img src="${esc(url)}" alt="">` : '<div class="noimg">?</div>'}<span><b>${esc(nome)}${r.annata ? ' ' + esc(r.annata) : ''}</b><small>somiglianza ${Math.round(r.sim * 100)}% · tavolo ${euro(r.prezzo_tavolo ?? r.prezzo_consigliato_tavolo)}</small></span>`;
    btn.onclick = () => openScheda(r, 1, `Scelta fra ${rows.length} simili`);
    $('sh-actions').append(btn);
  }
  addAction('Nessuna di queste', 'big grey', closeSheet);
  openSheet();
}

async function signed(paths) {
  if (!paths?.length) return [];
  try { // senza foto la scheda si apre lo stesso (es. rete debole)
    const s = await sb.storage.from(BUCKET).createSignedUrls(paths, 3600);
    return (Array.isArray(s.data) ? s.data : []).map((x) => x.signedUrl).filter(Boolean);
  } catch (e) { console.warn('foto non disponibili', e); return []; }
}
const euro = (v) => (v == null ? '—' : Number(v).toLocaleString('it-IT', { style: 'currency', currency: 'EUR' }));

async function openScheda(w, dup, via) {
  const urls = await signed(w.foto);
  const titolo = [w.produttore, w.nome].filter(Boolean).join(' · ') || 'Vino non ancora identificato';
  $('sh-title').textContent = titolo + (w.annata ? ` ${w.annata}` : '');
  const ric = w.stato === 'completo';
  setPill(ric ? 'g' : 'y', ric ? 'Scheda completa' : 'Da ricercare');
  $('sh-photos').innerHTML = urls.map((u) => `<img src="${esc(u)}" alt="">`).join('');
  const row = (k, v) => (v == null || v === '' ? '' : `<div class="kv"><span>${k}</span><b>${esc(v)}</b></div>`);
  $('sh-info').innerHTML = `
    <div class="prezzi">${prezzoBox(w, 'tavolo', 'Al tavolo')}${prezzoBox(w, 'asporto', 'Asporto')}</div>
    ${row('Codice a barre', w.barcode)}
    ${row('Tipo', w.tipo)}${row('Denominazione', w.denominazione)}${row('Annata', w.annata)}
    ${row('Vitigni', w.vitigni)}${row('Gradazione', w.gradazione != null ? w.gradazione + '%' : null)}
    ${row('Regione', w.regione)}${row('Provenienza', w.provenienza)}${row('Abbinamenti', w.abbinamenti)}${row('Descrizione', w.descrizione)}
    ${row('Prezzo medio online', w.prezzo_medio_online != null ? euro(w.prezzo_medio_online) : null)}
    ${ric ? '' : '<p class="note">Caratteristiche e prezzo verranno compilati dalla ricerca con Claude (fase 3).</p>'}
    ${dup > 1 ? `<p class="note">⚠ Ci sono ${dup} articoli con questo codice: mostro il più recente.</p>` : ''}
    ${via ? `<p class="note">${esc(via)}</p>` : ''}`;
  $('sh-actions').innerHTML = '';
  bindPrezzi(w);
  openSheet();
}

// prezzo di vendita: se vuoto vale il consigliato
function prezzoBox(w, k, label) {
  const cons = w['prezzo_consigliato_' + k], scelto = w['prezzo_' + k];
  const eff = scelto ?? cons;
  return `<div class="pbox" data-k="${k}">
    <span>${label}</span>
    <b class="peff">${euro(eff)}</b>
    <small class="pstato">${scelto != null ? 'scelto da te' : cons != null ? 'consigliato' : 'nessun prezzo'}</small>
    <small>Consigliato: ${euro(cons)}</small>
    <label class="pin">Prezzo di vendita €
      <input type="number" inputmode="decimal" min="0" step="0.5" value="${scelto ?? ''}" placeholder="${cons ?? ''}">
    </label>
    <button class="preset ${scelto != null ? '' : 'hidden'}">↺ usa il consigliato</button>
  </div>`;
}
function bindPrezzi(w) {
  document.querySelectorAll('#sh-info .pbox').forEach((box) => {
    const k = box.dataset.k, input = box.querySelector('input'), reset = box.querySelector('.preset');
    const save = async (val) => {
      const patch = { ['prezzo_' + k]: val };
      const altro = k === 'tavolo' ? 'asporto' : 'tavolo';
      patch.prezzo_manuale = val != null || w['prezzo_' + altro] != null;
      const { error } = await sb.from(TABLE).update(patch).eq('id', w.id);
      if (error) { toast('Prezzo non salvato: ' + error.message, 3000); return; }
      w['prezzo_' + k] = val; w.prezzo_manuale = patch.prezzo_manuale;
      const cons = w['prezzo_consigliato_' + k];
      box.querySelector('.peff').textContent = euro(val ?? cons);
      box.querySelector('.pstato').textContent = val != null ? 'scelto da te' : cons != null ? 'consigliato' : 'nessun prezzo';
      reset.classList.toggle('hidden', val == null);
      toast(val != null ? `Prezzo ${k} salvato: ${euro(val)}` : `Prezzo ${k}: torna al consigliato`);
    };
    input.addEventListener('change', () => {
      const v = input.value.trim().replace(',', '.');
      if (v === '') return save(null);
      const n = Math.round(Number(v) * 100) / 100;
      if (!(n >= 0)) { toast('Prezzo non valido'); return; }
      save(n);
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    reset.addEventListener('click', () => { input.value = ''; save(null); });
  });
}
function openNotFound(code) {
  $('sh-title').textContent = 'Non in catalogo';
  setPill('r', 'Nuova');
  $('sh-photos').innerHTML = '';
  $('sh-info').innerHTML = `<div class="kv"><span>Codice a barre</span><b>${esc(code)}</b></div><p class="note">Questa bottiglia non è ancora stata acquisita.</p>`;
  $('sh-actions').innerHTML = '';
  addAction('Acquisiscila ora', 'big', () => { closeSheet(); setMode('acquisisci'); });
  openSheet();
}

// ---------- scheda bottiglia dalla lista ----------
let sheetOpen = false;
function openSheet() { sheetOpen = true; $('sheet').classList.remove('hidden'); }
function closeSheet() {
  sheetOpen = false; $('sheet').classList.add('hidden'); stillSince = now();
  const next = dupQueue.shift();
  if (next) setTimeout(() => showDuplicate(...next), 300);
}
$('sh-close').addEventListener('click', closeSheet);
$('sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });
function setPill(c, txt) { const p = $('sh-status'); p.className = 'pill ' + c; p.textContent = txt; }
function addAction(label, cls, fn) {
  const b = document.createElement('button'); b.className = cls; b.textContent = label; b.onclick = fn; $('sh-actions').append(b);
}

async function openBottle(b) {
  const st = bottleStatus(b);
  $('sh-title').textContent = `Bottiglia n° ${b.num}`;
  setPill(st, { g: 'Completa', y: 'Manca il codice a barre', r: 'Da rifare', p: 'In corso' }[st]);
  const missing = b.photos.filter((p) => !p.url && p.path).map((p) => p.path);
  if (missing.length) {
    const s = await sb.storage.from(BUCKET).createSignedUrls(missing, 3600);
    (s.data || []).forEach((x) => { const p = b.photos.find((q) => q.path === x.path); if (p && x.signedUrl) p.url = x.signedUrl; });
  }
  $('sh-photos').innerHTML = b.photos.length
    ? b.photos.map((p) => `<img src="${esc(p.url || '')}" class="${p.state}" alt="">`).join('')
    : '<p class="note">Nessuna foto dell\'etichetta.</p>';
  const problems = [];
  if (b.error) problems.push('Salvataggio non riuscito: ' + b.error);
  if (b.photos.some((p) => p.state === 'error')) problems.push('Una o più foto non sono state salvate.');
  if (!b.photos.length) problems.push('Manca la foto dell\'etichetta.');
  $('sh-info').innerHTML = `
    <div class="kv"><span>Codice a barre</span><b>${b.barcode ? esc(b.barcode) : b.assente ? 'assente (salvata così)' : '—'}</b></div>
    <div class="kv"><span>Foto</span><b>${b.photos.length}</b></div>
    ${b.when ? `<div class="kv"><span>Acquisita</span><b>${b.when.toLocaleString('it-IT')}</b></div>` : ''}
    ${problems.map((p) => `<p class="err">${esc(p)}</p>`).join('')}`;
  $('sh-actions').innerHTML = '';
  if (b.error && b.retryFn) addAction('Riprova a salvare', 'big', () => { const f = b.retryFn; b.retryFn = null; b.error = null; enqueue(b, f); closeSheet(); });
  if (!b.barcode) addAction('Ripassa il codice a barre', 'big', () => focusBottle(b, 'Mostra il codice a barre', 'codice'));
  if (b.photos.length < 4) addAction(b.photos.length ? 'Aggiungi foto etichetta' : 'Fai la foto dell\'etichetta', 'big alt', () => focusBottle(b, "Inquadra l'etichetta", 'foto'));
  if (!b.barcode && !b.assente && b.photos.length) addAction('Senza codice: salva così', 'big alt', () => markAssente(b));
  addAction('Elimina questa scansione', 'mid danger', () => deleteBottle(b));
  openSheet();
}

function focusBottle(b, msg, kind = 'foto') {
  if (mode !== 'acquisisci') setMode('acquisisci');
  b.fromList = b.created || b.announced || b !== scanB;
  setStep(kind === 'codice' ? 'codice' : 'etichetta', b);
  closeSheet();
  banner(`${msg} · bottiglia n° ${b.num}`, 'info', 2500);
  renderList(); renderCurrent();
}
function markAssente(b) {
  b.assente = true;
  enqueue(b, async () => {
    await ensureRow(b);
    const { error } = await sb.from(TABLE).update({ barcode_assente: true }).eq('id', b.id);
    if (error) throw error;
  });
  checkComplete(b); closeSheet(); renderAll(b);
}
async function deleteBottle(b) {
  if (!confirm(`Eliminare la bottiglia n° ${b.num}? Finirà nel cestino.`)) return;
  const paths = b.photos.map((p) => p.path);
  if (b.created) {
    // le foto non si cancellano: restano nell'archivio (sicurezza ad accesso libero); la scheda va nel cestino
    const { error } = await sb.from(TABLE).delete().eq('id', b.id);
    if (error) { toast('Non eliminata: ' + error.message, 3000); return; }
  }
  bottles.splice(bottles.indexOf(b), 1);
  if (current === b) current = null;
  if (target === b) target = null;
  if (scanB === b) goIdle();
  droppedIds.add(b.id); notifyChange(b.id);
  closeSheet(); renderList(); renderCount(); renderCurrent();
}

// ---------- UI ----------
function vibrate(p) { try { navigator.vibrate?.(p); } catch {} }
let toastT;
function toast(msg, ms = 1500) {
  $('toast').textContent = msg; $('toast').classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('show'), ms);
}
let bannerT;
function banner(msg, kind = 'info', ms = 1600) {
  const el = $('banner'); el.textContent = msg; el.className = 'show ' + kind;
  clearTimeout(bannerT); bannerT = setTimeout(() => { el.className = ''; }, ms);
}
function renderCount() {
  const n = bottles.length, g = bottles.filter((b) => bottleStatus(b) === 'g').length;
  $('count').textContent = `${n} bottigli${n === 1 ? 'a' : 'e'} · ${g} complete`;
}
function renderQueue() {
  const bad = bottles.filter((b) => bottleStatus(b) === 'r').length;
  $('queue').textContent = pending ? `Salvataggio… (${pending})` : bad ? `⚠ ${bad} da rifare` : 'Tutto salvato';
}
function renderCurrent() {
  if (mode === 'cerca') { $('current').textContent = 'Ricerca: inquadra il codice a barre oppure l\'etichetta'; return; }
  const b = scanB || (step === 'attesa' ? bottles[0] : null);
  if (!b) { $('current').textContent = 'Pronto per la prima bottiglia'; return; }
  $('current').innerHTML = (scanB ? '🎯 ' : 'Ultima · ') + `Bottiglia n° ${b.num}: ` +
    `<span class="${b.photos.length ? 'ok' : ''}">${b.photos.length} foto</span> · ` +
    (b.barcode ? `<span class="ok">EAN ${esc(b.barcode)}</span>` : b.assente ? 'senza codice' : '<span class="warn">codice a barre mancante</span>');
}
function renderList() {
  const list = $('list');
  list.textContent = '';
  // numeri sempre consecutivi, dal più vecchio (uguali su tutti i telefoni)
  [...bottles].reverse().forEach((b, i) => { b.num = i + 1; }); nextNum = bottles.length + 1;
  for (const b of bottles) {
    if (!b.el) {
      b.el = document.createElement('button');
      b.el.addEventListener('click', () => openBottle(b));
    }
    renderCard(b);
    list.append(b.el);
  }
}
function renderCard(b) {
  if (!b.el) return;
  const st = bottleStatus(b);
  const p = b.photos[0];
  b.el.className = 'card ' + st + (b === target ? ' target' : '');
  b.el.innerHTML = (p?.url ? `<img src="${esc(p.url)}" alt="">` : `<div class="noimg">${b.barcode ? '|||' : '?'}</div>`) +
    `<span class="num">${b.num}</span><span class="tag">${{ g: '✓', y: 'no codice', r: 'rifare', p: '…' }[st]}</span>`;
}
function renderAll(b) { renderCard(b); renderCurrent(); renderCount(); renderQueue(); }

// pulsanti
// tocco sull'immagine = metti a fuoco in quel punto (se il telefono lo permette)
let focusMark = null, focusBackT = null, focusTipShown = false;
video.addEventListener('click', (e) => {
  // immagine ferma: il tocco riavvia la fotocamera
  if (video.paused || !video.videoWidth || track?.readyState === 'ended' || now() - lastFrameAt > 1500) { lastRestart = 0; restartCamera(true); return; }
  const box = camBox();
  focusAt(e.clientX - box.left, e.clientY - box.top);
});
async function focusAt(sx, sy) {
  focusMark = { x: sx, y: sy, until: now() + 900 };
  stillSince = now(); confirmOk = null; // dopo la messa a fuoco si riparte da capo con il controllo
  const caps = track?.getCapabilities ? track.getCapabilities() : {};
  const [vx, vy] = mapper().toVideo(sx, sy);
  const pt = { x: Math.max(0, Math.min(1, vx / video.videoWidth)), y: Math.max(0, Math.min(1, vy / video.videoHeight)) };
  const adv = {};
  if ('pointsOfInterest' in caps || navigator.mediaDevices.getSupportedConstraints?.().pointsOfInterest) adv.pointsOfInterest = [pt];
  const modes = caps.focusMode || [];
  if (modes.includes('single-shot')) adv.focusMode = 'single-shot';
  else if (modes.includes('continuous')) adv.focusMode = 'continuous';
  if ((caps.exposureMode || []).includes('single-shot') && adv.pointsOfInterest) adv.exposureMode = 'single-shot';
  let ok = false;
  if (Object.keys(adv).length) {
    try {
      // per far ripartire l'autofocus su alcuni telefoni serve prima "manual"
      if (modes.includes('manual') && adv.focusMode) { try { await track.applyConstraints({ advanced: [{ focusMode: 'manual' }] }); } catch {} }
      await track.applyConstraints({ advanced: [adv] }); ok = true;
    } catch (err) { console.warn('fuoco', err); }
  }
  vibrate(15);
  if (ok && adv.focusMode === 'single-shot') {
    clearTimeout(focusBackT);
    focusBackT = setTimeout(() => { track?.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {}); }, 4000);
  }
  if (!ok && !focusTipShown) {
    focusTipShown = true;
    toast('Questo telefono non lascia scegliere il punto di fuoco al browser: tieni la bottiglia a 20–30 cm e lascia che metta a fuoco da solo', 4500);
  }
}
function manualShot() {
  if (mode !== 'acquisisci' || step !== 'etichetta' || now() < flashUntil || !video.videoWidth) return;
  if (lastSample) lastShotThumb = lastSample.thumb;
  armed = false;
  takeLabelPhoto(now());
}
$('btn-bg').addEventListener('click', () => { bgThumb = prevThumb; toast('Sfondo memorizzato'); });
document.querySelectorAll('#modes button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

// pannello regolazioni
const sliders = { sharp: 's-sharp', still: 's-still', stable: 's-stable', newScene: 's-new', gap: 's-gap', filter: 's-filter' };
const labels = { sharp: 'v-sharp', still: 'v-still', stable: 'v-stable', newScene: 'v-new', gap: 'v-gap', filter: 'v-filter' };
function syncSliders() { for (const k in sliders) { $(sliders[k]).value = cfg[k]; $(labels[k]).textContent = cfg[k]; } }
for (const k in sliders) {
  $(sliders[k]).addEventListener('input', (e) => { cfg[k] = Number(e.target.value); $(labels[k]).textContent = cfg[k]; saveCfg(); });
}
$('btn-settings').addEventListener('click', () => { syncSliders(); $('settings').classList.remove('hidden'); });
$('btn-close-settings').addEventListener('click', () => $('settings').classList.add('hidden'));
$('btn-reset').addEventListener('click', () => { cfg = { ...DEFAULTS }; saveCfg(); syncSliders(); });

// aggiorna i colori (es. codice letto senza foto diventa rosso dopo la pausa)
setInterval(() => { bottles.slice(0, 6).forEach(renderCard); renderQueue(); renderCount(); }, 1000);

// ---------- app installabile ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn(e));
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
let installEvt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; if (!standalone) $('btn-install').classList.remove('hidden'); });
$('btn-install').addEventListener('click', async () => {
  if (!installEvt) return;
  installEvt.prompt();
  const r = await installEvt.userChoice;
  if (r.outcome === 'accepted') $('btn-install').classList.add('hidden');
  installEvt = null;
});
addEventListener('appinstalled', () => { $('btn-install').classList.add('hidden'); toast('App installata ✓'); });
if (!standalone && /iphone|ipad|ipod/i.test(navigator.userAgent)) $('ios-install').classList.remove('hidden');

renderQueue();
renderSteps();
renderCurrent();
init();
