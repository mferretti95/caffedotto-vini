// Caffedotto Vini – prototipo scanner (fase 1)
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

// Chiave pubblica: i dati sono protetti da login + RLS (solo utenti autorizzati).
const SUPABASE_URL = 'https://omgulcailinihegwbnen.supabase.co';
const SUPABASE_KEY = 'sb_publishable_LUIpSoGxmI0mVq7xh6QtRw_sDFqI2LZ';
const BUCKET = 'vini_foto';
const TABLE = 'vini_articoli';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = (id) => document.getElementById(id);

// ---------- regolazioni ----------
const DEFAULTS = { sharp: 35, still: 10, stable: 350, newScene: 14, gap: 3 };
const CFG_KEY = 'vini_cfg_v3';
let cfg = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(CFG_KEY) || '{}') };
const saveCfg = () => localStorage.setItem(CFG_KEY, JSON.stringify(cfg));

// ---------- schermate ----------
function show(id) {
  for (const s of ['login', 'start', 'scanner']) $(s).classList.toggle('hidden', s !== id);
}

async function init() {
  const { data } = await sb.auth.getSession();
  show(data.session ? 'start' : 'login');
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-err').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
  if (error) { $('login-err').textContent = 'Accesso non riuscito: ' + error.message; return; }
  // verifica che l'utente sia autorizzato a leggere i vini
  const r = await sb.from(TABLE).select('id', { count: 'exact', head: true });
  if (r.error) { $('login-err').textContent = 'Utente non autorizzato.'; await sb.auth.signOut(); return; }
  show('start');
});
$('btn-logout').addEventListener('click', async () => { await sb.auth.signOut(); show('login'); });
$('btn-start').addEventListener('click', startScanner);

// ---------- fotocamera ----------
const video = $('video');
const overlay = $('overlay');
const octx = overlay.getContext('2d');
let track = null, torchOn = false;

async function startScanner() {
  show('scanner');
  try {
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
  } catch (err) {
    toast('Fotocamera non disponibile: ' + err.message, 4000);
    return;
  }
  try { await navigator.wakeLock?.request('screen'); } catch {}
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible') { try { await navigator.wakeLock?.request('screen'); } catch {} }
  });
  resizeOverlay();
  await setupBarcode();
  bgTimer = performance.now();
  requestAnimationFrame(loop);
}

$('btn-torch').addEventListener('click', async () => {
  torchOn = !torchOn;
  try { await track.applyConstraints({ advanced: [{ torch: torchOn }] }); } catch {}
});

function resizeOverlay() {
  const dpr = window.devicePixelRatio || 1;
  overlay.width = innerWidth * dpr; overlay.height = innerHeight * dpr;
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener('resize', resizeOverlay);

// mappa coordinate video -> schermo (object-fit: cover)
function mapper() {
  const vw = video.videoWidth, vh = video.videoHeight;
  const s = Math.max(innerWidth / vw, innerHeight / vh);
  const ox = (innerWidth - vw * s) / 2, oy = (innerHeight - vh * s) / 2;
  return { s, ox, oy, toScreen: (x, y) => [x * s + ox, y * s + oy], toVideo: (x, y) => [(x - ox) / s, (y - oy) / s] };
}

// riquadro guida in coordinate schermo
function guideRect() {
  const w = Math.min(innerWidth * 0.78, 520), h = Math.min(innerHeight * 0.5, w * 1.15);
  return { x: (innerWidth - w) / 2, y: (innerHeight - h) / 2 - 20, w, h };
}
function guideRectVideo() {
  const g = guideRect(), m = mapper();
  const [x1, y1] = m.toVideo(g.x, g.y), [x2, y2] = m.toVideo(g.x + g.w, g.y + g.h);
  const cx = (v, max) => Math.max(0, Math.min(max, v));
  const x = cx(x1, video.videoWidth), y = cx(y1, video.videoHeight);
  return { x, y, w: cx(x2, video.videoWidth) - x, h: cx(y2, video.videoHeight) - y };
}

// ---------- analisi immagine (nitidezza + stabilità) ----------
const A = 160;                // lato del campione per nitidezza
const T = 20;                 // lato miniatura per confronto scene (A/T deve essere intero)
const acan = document.createElement('canvas'); acan.width = A; acan.height = A;
const actx = acan.getContext('2d', { willReadFrequently: true });
let prevThumb = null, lastShotThumb = null, bgThumb = null, bgTimer = 0;
let stillSince = 0, lastSample = null, armed = true;

function sample() {
  const r = guideRectVideo();
  actx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, A, A);
  const d = actx.getImageData(0, 0, A, A).data;
  const g = new Float32Array(A * A);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  // varianza del Laplaciano
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < A - 1; y++) for (let x = 1; x < A - 1; x++) {
    const k = y * A + x;
    const l = 4 * g[k] - g[k - 1] - g[k + 1] - g[k - A] - g[k + A];
    sum += l; sum2 += l * l; n++;
  }
  const sharp = sum2 / n - (sum / n) ** 2;
  // miniatura TxT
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
  const off = (ma - mb) / a.length; // compensa i cambi di esposizione automatica
  let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i] - off); return s / a.length;
};

// ---------- codici a barre ----------
let detector = null, zxReader = null, zxCanvas = null, zxCtx = null, lastBarcodeScan = 0, barcodeBusy = false;
let barcodeBox = null; // {pts:[[x,y]...] in coord video, until}

async function setupBarcode() {
  if ('BarcodeDetector' in window) {
    try {
      const fmts = await BarcodeDetector.getSupportedFormats();
      const want = ['ean_13', 'ean_8', 'upc_a', 'upc_e'].filter((f) => fmts.includes(f));
      if (want.length) { detector = new BarcodeDetector({ formats: want }); $('m-reader').textContent = 'nativo'; return; }
    } catch {}
  }
  // fallback ZXing (iPhone)
  for (let i = 0; i < 50 && !window.ZXing; i++) await new Promise((r) => setTimeout(r, 100));
  if (!window.ZXing) { $('m-reader').textContent = 'non disponibile'; return; }
  const Z = window.ZXing;
  const hints = new Map();
  hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E]);
  zxReader = new Z.MultiFormatReader(); zxReader.setHints(hints);
  zxCanvas = document.createElement('canvas'); zxCtx = zxCanvas.getContext('2d', { willReadFrequently: true });
  $('m-reader').textContent = 'ZXing';
}

async function scanBarcode(now) {
  if (barcodeBusy || now - lastBarcodeScan < (detector ? 120 : 300)) return;
  lastBarcodeScan = now; barcodeBusy = true;
  try {
    if (detector) {
      const res = await detector.detect(video);
      if (res.length) {
        const b = res[0];
        const pts = b.cornerPoints?.length ? b.cornerPoints.map((p) => [p.x, p.y])
          : [[b.boundingBox.x, b.boundingBox.y], [b.boundingBox.right, b.boundingBox.y], [b.boundingBox.right, b.boundingBox.bottom], [b.boundingBox.x, b.boundingBox.bottom]];
        onBarcode(b.rawValue, pts);
      }
    } else if (zxReader) {
      const Z = window.ZXing;
      const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
      zxCanvas.width = Math.round(video.videoWidth * scale); zxCanvas.height = Math.round(video.videoHeight * scale);
      zxCtx.drawImage(video, 0, 0, zxCanvas.width, zxCanvas.height);
      try {
        const lum = new Z.HTMLCanvasElementLuminanceSource(zxCanvas);
        const r = zxReader.decode(new Z.BinaryBitmap(new Z.HybridBinarizer(lum)));
        const rp = (r.getResultPoints() || []).map((p) => [p.getX() / scale, p.getY() / scale]);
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

// ---------- bottiglie (raggruppamento foto + codice) ----------
const bottles = [];       // tutte le bottiglie della sessione
let current = null;       // bottiglia in corso
let lastEvent = 0;
let forceNew = false;

function needNewBottle(now, barcode) {
  if (!current || forceNew) return true;
  if (now - lastEvent > cfg.gap * 1000) return true;
  if (barcode && current.barcode && current.barcode !== barcode) return true;
  return false;
}
function newBottle() {
  current = { id: crypto.randomUUID(), barcode: null, photos: 0, created: false, chain: Promise.resolve(), thumbEl: null, state: 'pending' };
  bottles.unshift(current);
  forceNew = false;
  renderCount();
  return current;
}

function onBarcode(code, pts) {
  const now = performance.now();
  if (pts) barcodeBox = { pts, until: now + 900 };
  if (!/^\d{8,14}$/.test(code)) return;
  if (current && current.barcode === code && now - lastEvent < cfg.gap * 1000) { lastEvent = now; return; }
  if (needNewBottle(now, code)) newBottle();
  if (current.barcode === code) return;
  current.barcode = code; current.barcodeAt = now;
  lastEvent = now;
  vibrate([30, 40, 30]);
  const b = current;
  enqueue(b, async () => {
    await ensureRow(b);
    const { error } = await sb.from(TABLE).update({ barcode: code }).eq('id', b.id);
    if (error) throw error;
  });
  renderCurrent();
}

let flashUntil = 0;
async function takeLabelPhoto(now) {
  // il codice a barre di solito è l'ultimo passo: la foto dopo il codice è una bottiglia nuova
  if (needNewBottle(now) || (current && current.barcode && now - current.barcodeAt > 1200)) newBottle();
  const b = current;
  if (b.photos >= 4) return;
  b.photos++;
  const n = b.photos;
  lastEvent = now;
  flashUntil = now + 600;
  vibrate(60);
  const blob = await captureJpeg();
  if (n === 1) addThumb(b, blob);
  renderCurrent();
  enqueue(b, async () => {
    await ensureRow(b);
    const path = `${b.id}/${n}.jpg`;
    const up = await sb.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: true });
    if (up.error) throw up.error;
    const { data, error } = await sb.from(TABLE).select('foto').eq('id', b.id).single();
    if (error) throw error;
    const foto = [...new Set([...(data.foto || []), path])];
    const u = await sb.from(TABLE).update({ foto }).eq('id', b.id);
    if (u.error) throw u.error;
  });
}

async function ensureRow(b) {
  if (b.created) return;
  const { error } = await sb.from(TABLE).insert({ id: b.id, stato: 'da_ricercare', barcode: b.barcode });
  if (error) throw error;
  b.created = true;
}

// coda sequenziale per bottiglia, con contatore globale
let pending = 0, failed = 0;
function enqueue(b, fn) {
  pending++; renderQueue();
  b.chain = b.chain.then(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await fn(); b.state = 'saved'; return; }
      catch (e) { console.warn(e); await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); }
    }
    b.state = 'error'; failed++;
  }).finally(() => { pending--; renderQueue(); renderThumb(b); });
}

// ---------- JPEG compresso (max ~100 KB) ----------
async function captureJpeg() {
  const r = guideRectVideo();
  // allarga un po' il ritaglio attorno al riquadro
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
function loop(now) {
  requestAnimationFrame(loop);
  if (!video.videoWidth) return;
  if (now - lastAnalysis >= 90) {
    lastAnalysis = now;
    const { sharp, thumb } = sample();
    const motion = thumbDiff(thumb, prevThumb);
    prevThumb = thumb;
    if (motion > cfg.still) stillSince = now;
    const stable = now - stillSince >= cfg.stable;
    const diffLast = thumbDiff(thumb, lastShotThumb);
    const diffBg = bgThumb ? thumbDiff(thumb, bgThumb) : 255;
    lastSample = { sharp, motion, diffLast, thumb };
    $('m-sharp').textContent = sharp.toFixed(0);
    $('m-motion').textContent = motion.toFixed(1);
    $('m-diff').textContent = Math.min(diffLast, diffBg).toFixed(0);

    let hint = "Inquadra l'etichetta";
    if (sharp < cfg.sharp) hint = 'Avvicina / metti a fuoco';
    else if (!stable) hint = 'Tieni ferma la bottiglia';
    // dopo uno scatto si riarma solo quando l'inquadratura cambia molto (bottiglia tolta o girata)
    if (diffLast >= cfg.newScene) armed = true;
    const okS = sharp >= cfg.sharp, okM = stable, okD = armed && diffBg >= cfg.newScene;
    $('diag').textContent = `Nitidezza ${sharp.toFixed(0)} ${okS ? '✓' : '✗'} · Fermo ${motion.toFixed(1)} ${okM ? '✓' : '✗'} · Pronto ${okD ? '✓' : '✗'} (${Math.min(diffLast, diffBg).toFixed(0)})`;
    if (okS && okM && okD && now > flashUntil) {
      lastShotThumb = thumb; armed = false;
      takeLabelPhoto(now);
    } else if (!okD && okS && okM && now > flashUntil) hint = 'Etichetta già acquisita · passa oltre';
    if (now < flashUntil) hint = 'Etichetta acquisita ✓';
    else if (current && now - lastEvent < cfg.gap * 1000 && !current.barcode) hint = 'Gira verso il codice a barre';
    $('hint').textContent = hint;
  }
  scanBarcode(now);
  draw(now);
}

function draw(now) {
  octx.clearRect(0, 0, innerWidth, innerHeight);
  const g = guideRect();
  const flashing = now < flashUntil;
  const blink = flashing && Math.floor((flashUntil - now) / 120) % 2 === 0;
  octx.lineWidth = flashing ? 8 : 3;
  octx.strokeStyle = flashing ? (blink ? '#22ff66' : '#16a34a') : 'rgba(255,255,255,0.75)';
  roundRect(g.x, g.y, g.w, g.h, 18); octx.stroke();
  if (flashing) { octx.fillStyle = 'rgba(34,255,102,0.12)'; roundRect(g.x, g.y, g.w, g.h, 18); octx.fill(); }

  if (barcodeBox && now < barcodeBox.until) {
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

// ---------- UI ----------
function vibrate(p) { try { navigator.vibrate?.(p); } catch {} }
let toastT;
function toast(msg, ms = 1500) {
  $('toast').textContent = msg; $('toast').classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('show'), ms);
}
function renderCount() { $('count').textContent = `${bottles.length} bottigli${bottles.length === 1 ? 'a' : 'e'}`; }
function renderQueue() {
  $('queue').textContent = pending ? `Salvataggio… (${pending})` : failed ? `⚠ ${failed} non salvate` : 'Tutto salvato';
}
function renderCurrent() {
  if (!current) { $('current').textContent = ''; return; }
  $('current').innerHTML = `Bottiglia ${bottles.length}: ` +
    `<span class="${current.photos ? 'ok' : ''}">${current.photos} foto</span> · ` +
    (current.barcode ? `<span class="ok">EAN ${current.barcode}</span>` : 'codice a barre: –');
}
function addThumb(b, blob) {
  const d = document.createElement('div'); d.className = 't';
  const img = document.createElement('img'); img.src = URL.createObjectURL(blob);
  const lab = document.createElement('div'); lab.className = 'b';
  d.append(img, lab); $('thumbs').prepend(d); b.thumbEl = d; renderThumb(b);
}
function renderThumb(b) {
  if (!b.thumbEl) return;
  b.thumbEl.className = 't ' + (b.state === 'saved' ? 'saved' : b.state === 'error' ? 'error' : '');
  b.thumbEl.querySelector('.b').textContent = b.barcode ? 'EAN ✓' : '';
}

video.addEventListener('click', () => {
  if (!video.videoWidth || performance.now() < flashUntil) return;
  if (lastSample) lastShotThumb = lastSample.thumb;
  armed = false;
  takeLabelPhoto(performance.now());
});
$('btn-next').addEventListener('click', () => { forceNew = true; lastShotThumb = null; armed = true; $('current').textContent = 'Pronto per la prossima bottiglia'; vibrate(20); });
$('btn-bg').addEventListener('click', () => { bgThumb = prevThumb; toast('Sfondo memorizzato'); });

// pannello regolazioni
const sliders = { sharp: 's-sharp', still: 's-still', stable: 's-stable', newScene: 's-new', gap: 's-gap' };
const labels = { sharp: 'v-sharp', still: 'v-still', stable: 'v-stable', newScene: 'v-new', gap: 'v-gap' };
function syncSliders() {
  for (const k in sliders) { $(sliders[k]).value = cfg[k]; $(labels[k]).textContent = cfg[k]; }
}
for (const k in sliders) {
  $(sliders[k]).addEventListener('input', (e) => { cfg[k] = Number(e.target.value); $(labels[k]).textContent = cfg[k]; saveCfg(); });
}
$('btn-settings').addEventListener('click', () => { syncSliders(); $('settings').classList.remove('hidden'); });
$('btn-close-settings').addEventListener('click', () => $('settings').classList.add('hidden'));
$('btn-reset').addEventListener('click', () => { cfg = { ...DEFAULTS }; saveCfg(); syncSliders(); });

renderQueue();
init();
