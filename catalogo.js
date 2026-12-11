// Caffedotto Vini – catalogo
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

const SUPABASE_URL = 'https://omgulcailinihegwbnen.supabase.co';
const SUPABASE_KEY = 'sb_publishable_LUIpSoGxmI0mVq7xh6QtRw_sDFqI2LZ';
const BUCKET = 'vini_foto';
const TABLE = 'vini_articoli';
const sb = createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const euro = (v) => (v == null ? '—' : Number(v).toLocaleString('it-IT', { style: 'currency', currency: 'EUR' }));
const num = (s) => { const v = String(s ?? '').trim().replace(',', '.'); if (v === '') return null; const n = Math.round(Number(v) * 100) / 100; return Number.isFinite(n) && n >= 0 ? n : NaN; };
const cent = (x) => Math.round(x * 100) / 100;
const dec = (v) => (v == null ? '' : String(v).replace('.', ','));

let toastT = 0;
function toast(msg, ms = 2000) {
  const t = $('toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms);
}

// ---------- dati ----------
let wines = [];
const thumbs = new Map(); // percorso foto -> url firmato

const eff = (w, k) => w['prezzo_' + k] ?? w['prezzo_consigliato_' + k];
const hasPrice = (w) => eff(w, 'tavolo') != null && eff(w, 'asporto') != null;
// pronto = prezzo presente e affidabile (scheda completa o prezzo deciso a mano)
function gruppo(w) {
  if (!hasPrice(w)) return 'senza';
  if (w.stato === 'completo' || w.prezzo_manuale) return 'pronto';
  return 'verificare';
}
const titolo = (w) => w.nome || 'Vino da identificare';
const TIPI = { bianco: 'Bianco', rosso: 'Rosso', rosato: 'Rosato', spumante: 'Spumante', champagne: 'Champagne', alcolici: 'Alcolici' };

async function load() {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(TABLE).select('*').order('created_at').range(from, from + 999);
    if (error) { $('grid').innerHTML = `<p class="empty">Errore nel caricamento: ${esc(error.message)}</p>`; return; }
    all.push(...data);
    if (data.length < 1000) break;
  }
  all.forEach((w, i) => { w.n = i + 1; });
  wines = all;
  render();
  await signThumbs(wines.map((w) => w.foto?.[0]).filter(Boolean));
  render();
}
async function signThumbs(paths) {
  const need = [...new Set(paths)].filter((p) => !thumbs.has(p));
  for (let i = 0; i < need.length; i += 100) {
    try {
      const { data } = await sb.storage.from(BUCKET).createSignedUrls(need.slice(i, i + 100), 3600 * 6);
      (data || []).forEach((x) => { if (x.signedUrl) thumbs.set(x.path, x.signedUrl); });
    } catch (e) { console.warn('foto non disponibili', e); }
  }
}

// ---------- filtri ----------
const FKEY = 'vini_catalogo_filtri_v1';
const st = { prezzo: '', tipo: new Set(), gusto: '', stile: '', q: '', sort: 'n' };
try {
  const s = JSON.parse(localStorage.getItem(FKEY) || '{}');
  Object.assign(st, s, { tipo: new Set(s.tipo || []) });
} catch {}
const saveF = () => localStorage.setItem(FKEY, JSON.stringify({ ...st, tipo: [...st.tipo] }));

function bindFilters() {
  document.querySelectorAll('.filters button').forEach((b) => {
    const name = b.dataset.name || b.closest('.group').dataset.name;
    b.addEventListener('click', () => {
      const v = b.dataset.v;
      if (name === 'tipo') { st.tipo.has(v) ? st.tipo.delete(v) : st.tipo.add(v); }
      else st[name] = st[name] === v ? '' : v;
      saveF(); render();
    });
  });
  $('q').value = st.q; $('sort').value = st.sort;
  $('q').addEventListener('input', () => { st.q = $('q').value; saveF(); render(); });
  $('sort').addEventListener('change', () => { st.sort = $('sort').value; saveF(); render(); });
}
function paintFilters() {
  document.querySelectorAll('.filters button').forEach((b) => {
    const name = b.dataset.name || b.closest('.group').dataset.name;
    const v = b.dataset.v;
    b.classList.toggle('on', name === 'tipo' ? st.tipo.has(v) : st[name] === v);
  });
}
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
function matches(w, skipPrezzo = false) {
  if (!skipPrezzo && st.prezzo && gruppo(w) !== st.prezzo) return false;
  if (st.tipo.size && !st.tipo.has(w.tipo)) return false;
  if (st.gusto && w.dolcezza !== st.gusto) return false;
  if (st.stile === 'fermo' && w.effervescenza !== 'fermo') return false;
  if (st.stile === 'bollicine' && !['frizzante', 'spumante'].includes(w.effervescenza)) return false;
  if (st.q) {
    const hay = norm([w.nome, w.produttore, w.denominazione, w.regione, w.provenienza, w.vitigni, w.barcode, '#' + w.n].join(' '));
    if (!norm(st.q).split(/\s+/).every((t) => hay.includes(t))) return false;
  }
  return true;
}
function sorted(list) {
  const by = {
    n: (a, b) => a.n - b.n,
    nome: (a, b) => titolo(a).localeCompare(titolo(b), 'it'),
    produttore: (a, b) => (a.produttore || '~').localeCompare(b.produttore || '~', 'it'),
    regione: (a, b) => (a.regione || '~').localeCompare(b.regione || '~', 'it') || titolo(a).localeCompare(titolo(b), 'it'),
    prezzo_asc: (a, b) => (eff(a, 'tavolo') ?? 1e9) - (eff(b, 'tavolo') ?? 1e9),
    prezzo_desc: (a, b) => (eff(b, 'tavolo') ?? -1) - (eff(a, 'tavolo') ?? -1),
  }[st.sort] || ((a, b) => a.n - b.n);
  return [...list].sort(by);
}

// ---------- griglia ----------
const BADGE = { pronto: ['g', '✓ Con prezzo'], verificare: ['y', '⚠ Da verificare'], senza: ['r', '✕ Senza prezzo'] };
function card(w) {
  const g = gruppo(w), [cls, lab] = BADGE[g];
  const img = thumbs.get(w.foto?.[0]);
  const meta = [TIPI[w.tipo] || null, w.regione, w.annata].filter(Boolean).join(' · ');
  const prezzi = hasPrice(w)
    ? `<div class="prices"><span><small>Tavolo</small>${euro(eff(w, 'tavolo'))}</span><span><small>Asporto</small>${euro(eff(w, 'asporto'))}</span></div>`
    : `<div class="prices none">Prezzo da inserire</div>`;
  return `<button class="card" data-id="${w.id}">
    <div class="ph">${img ? `<img loading="lazy" src="${esc(img)}" alt="">` : '<span>🍷</span>'}<b class="badge ${cls}">${lab}</b><i class="num">#${w.n}</i></div>
    <div class="body">
      ${w.produttore ? `<div class="prod">${esc(w.produttore)}</div>` : ''}
      <div class="name">${esc(titolo(w))}</div>
      <div class="meta">${esc(meta)}</div>
      ${prezzi}
    </div>
  </button>`;
}
function render() {
  paintFilters();
  const counts = { pronto: 0, verificare: 0, senza: 0 };
  const base = wines.filter((w) => matches(w, true));
  base.forEach((w) => counts[gruppo(w)]++);
  $('c-tutti').textContent = base.length;
  for (const k in counts) $('c-' + k).textContent = counts[k];
  const list = sorted(base.filter((w) => !st.prezzo || gruppo(w) === st.prezzo));
  $('summary').textContent = wines.length ? `${list.length} bottiglie su ${wines.length}` : '';
  $('grid').innerHTML = list.length ? list.map(card).join('') : (wines.length ? '<p class="empty">Nessun vino con questi filtri.</p>' : '<p class="empty">Caricamento…</p>');
}
$('grid').addEventListener('click', (e) => {
  const c = e.target.closest('.card'); if (!c) return;
  const w = wines.find((x) => x.id === c.dataset.id); if (w) openSheet(w);
});

// ---------- salvataggio ----------
async function savePatch(w, patch) {
  const { error } = await sb.from(TABLE).update(patch).eq('id', w.id);
  if (error) { toast('Non salvato: ' + error.message, 3500); return false; }
  Object.assign(w, patch);
  return true;
}
async function savePrezzi(w, tav, asp) {
  return savePatch(w, { prezzo_tavolo: tav, prezzo_asporto: asp, prezzo_manuale: tav != null || asp != null });
}

// ---------- scheda ----------
function openOverlay(id) { $(id).classList.remove('hidden'); document.body.classList.add('lock'); }
function closeOverlay(id) { $(id).classList.add('hidden'); if (document.querySelectorAll('.overlay:not(.hidden)').length === 0) document.body.classList.remove('lock'); }
$('sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet' || e.target.closest('[data-close]')) { closeOverlay('sheet'); render(); } });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('wizard').classList.contains('hidden')) closeWizard();
  else if (!$('sheet').classList.contains('hidden')) { closeOverlay('sheet'); render(); }
});

const seg = (name, cur, opts) => `<div class="seg" data-field="${name}">${opts.map(([v, l]) => `<button data-v="${v}" class="${cur === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
async function openSheet(w) {
  await signThumbs(w.foto || []);
  const photos = (w.foto || []).map((p) => thumbs.get(p)).filter(Boolean);
  const g = gruppo(w), [cls, lab] = BADGE[g];
  const row = (k, v) => (v == null || v === '' ? '' : `<div class="kv"><span>${k}</span><b>${esc(v)}</b></div>`);
  const fonti = Array.isArray(w.fonti) ? w.fonti : [];
  $('sheet-body').innerHTML = `
    <div class="gallery">${photos.length ? photos.map((u) => `<img src="${esc(u)}" alt="">`).join('') : '<div class="nophoto">🍷</div>'}</div>
    <div class="sh-title">
      <span class="badge ${cls}">${lab}</span>
      ${w.produttore ? `<div class="prod">${esc(w.produttore)}</div>` : ''}
      <h2>${esc(titolo(w))}${w.annata ? ` <small>${w.annata}</small>` : ''}</h2>
      <div class="meta">Articolo #${w.n}${w.barcode ? ' · codice ' + esc(w.barcode) : ''}</div>
    </div>
    <div class="pedit">
      ${['tavolo', 'asporto'].map((k) => `<label><span>${k === 'tavolo' ? 'Al tavolo' : 'Asporto'}</span>
        <input type="text" inputmode="decimal" data-k="${k}" value="${dec(w['prezzo_' + k])}" placeholder="${dec(w['prezzo_consigliato_' + k]) || '—'}">
        <small>Consigliato: ${euro(w['prezzo_consigliato_' + k])}</small></label>`).join('')}
    </div>
    <p class="hint">Lascia vuoto per usare il prezzo consigliato. Si salva da solo quando esci dal campo.</p>
    <div class="classi">
      <div><span>Categoria</span>${seg('tipo', w.tipo, Object.entries(TIPI))}</div>
      <div><span>Gusto</span>${seg('dolcezza', w.dolcezza, [['secco', 'Secco'], ['dolce', 'Dolce']])}</div>
      <div><span>Stile</span>${seg('effervescenza', w.effervescenza, [['fermo', 'Fermo'], ['frizzante', 'Frizzante'], ['spumante', 'Spumante']])}</div>
    </div>
    <div class="info">
      ${row('Denominazione', w.denominazione)}${row('Regione', w.regione)}${row('Provenienza', w.provenienza)}${row('Vitigni', w.vitigni)}
      ${row('Gradazione', w.gradazione != null ? String(w.gradazione).replace('.', ',') + '% vol' : null)}
      ${row('Descrizione', w.descrizione)}${row('Abbinamenti', w.abbinamenti)}
      ${row('Prezzo d\'acquisto online', w.prezzo_medio_online != null ? euro(w.prezzo_medio_online) : null)}
      ${fonti.length ? `<div class="kv"><span>Fonte</span><b>${fonti.map((f) => f.url ? `<a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.sito || f.url)}</a>` : esc(f.sito)).join(', ')}</b></div>` : ''}
      ${row('Note della ricerca', w.note_ricerca)}
    </div>`;
  $('sheet-body').querySelectorAll('.pedit input').forEach((inp) => {
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
    inp.addEventListener('change', async () => {
      const v = num(inp.value); if (Number.isNaN(v)) { toast('Prezzo non valido'); return; }
      const k = inp.dataset.k;
      const tav = k === 'tavolo' ? v : w.prezzo_tavolo, asp = k === 'asporto' ? v : w.prezzo_asporto;
      if (await savePrezzi(w, tav, asp)) toast(v == null ? `${k}: torna al consigliato` : `Prezzo ${k} salvato: ${euro(v)}`);
    });
  });
  $('sheet-body').querySelectorAll('.seg').forEach((s) => s.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const field = s.dataset.field, v = w[field] === b.dataset.v ? null : b.dataset.v;
    if (await savePatch(w, { [field]: v })) {
      s.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.v === v));
      toast('Salvato');
    }
  }));
  openOverlay('sheet');
  $('sheet').querySelector('.panel').scrollTop = 0;
}

// ---------- inserimento prezzi bottiglia per bottiglia ----------
let queue = [], qi = 0, includiVerificare = false;
function buildQueue() {
  queue = wines.filter((w) => gruppo(w) === 'senza' || (includiVerificare && gruppo(w) === 'verificare')).sort((a, b) => a.n - b.n);
}
$('btn-prezzi').addEventListener('click', () => {
  if (!wines.length) return;
  buildQueue(); qi = 0;
  openOverlay('wizard'); showStep();
});
$('wiz-close').addEventListener('click', closeWizard);
function closeWizard() { closeOverlay('wizard'); render(); }

async function showStep() {
  const tot = queue.length;
  $('wiz-bar').style.width = tot ? `${Math.round((qi / tot) * 100)}%` : '100%';
  const toggle = `<label class="chk"><input type="checkbox" id="wiz-ver" ${includiVerificare ? 'checked' : ''}> Includi anche i ${wines.filter((w) => gruppo(w) === 'verificare').length} vini con prezzo da verificare</label>`;
  if (qi >= tot) {
    $('wiz-step').textContent = 'Finito';
    $('wiz-body').innerHTML = `<div class="done"><div class="big">🎉</div>
      <p>${tot ? 'Hai passato tutte le bottiglie della lista.' : 'Non ci sono bottiglie senza prezzo.'}</p>
      <p class="hint">Senza prezzo adesso: <b>${wines.filter((w) => gruppo(w) === 'senza').length}</b></p>
      ${toggle}
      <button class="primary" id="wiz-end">Torna al catalogo</button></div>`;
    $('wiz-end').addEventListener('click', closeWizard);
    bindToggle();
    return;
  }
  const w = queue[qi];
  $('wiz-step').textContent = `Bottiglia ${qi + 1} di ${tot}`;
  if (w.foto?.some((p) => !thumbs.has(p))) {
    $('wiz-body').innerHTML = '<p class="empty">Carico la bottiglia…</p>';
    await signThumbs(w.foto || []);
  }
  if (queue[qi] !== w) return; // l'utente è già andato avanti
  const photos = (w.foto || []).map((p) => thumbs.get(p)).filter(Boolean);
  const meta = [TIPI[w.tipo], w.denominazione, w.regione, w.annata].filter(Boolean).join(' · ');
  $('wiz-body').innerHTML = `
    <div class="wiz-photo">${photos.length ? `<img src="${esc(photos[0])}" alt="">` : '<div class="nophoto">🍷</div>'}</div>
    <div class="wiz-info">
      <div class="meta">Articolo #${w.n}</div>
      ${w.produttore ? `<div class="prod">${esc(w.produttore)}</div>` : ''}
      <h2>${esc(titolo(w))}</h2>
      <div class="meta">${esc(meta)}</div>
      ${w.prezzo_medio_online != null ? `<div class="ref">Trovato online: <b>${euro(w.prezzo_medio_online)}</b> · consigliati ${euro(w.prezzo_consigliato_tavolo)} / ${euro(w.prezzo_consigliato_asporto)}</div>` : '<div class="ref">Nessun prezzo trovato online.</div>'}
    </div>
    <div class="wiz-form">
      <label class="calc"><span>Prezzo d'acquisto (IVA inclusa) <small>facoltativo: calcola tavolo ×2,5 e asporto ×1,5 sul prezzo senza IVA</small></span>
        <input id="w-acq" type="text" inputmode="decimal" placeholder="es. 8,50"></label>
      <div class="two">
        <label><span>Al tavolo €</span><input id="w-tav" type="text" inputmode="decimal" value="${dec(w.prezzo_tavolo)}" placeholder="${dec(w.prezzo_consigliato_tavolo)}"></label>
        <label><span>Asporto €</span><input id="w-asp" type="text" inputmode="decimal" value="${dec(w.prezzo_asporto)}" placeholder="${dec(w.prezzo_consigliato_asporto)}"></label>
      </div>
      <div class="wiz-btns">
        <button id="w-prev" class="ghost" ${qi === 0 ? 'disabled' : ''}>← Indietro</button>
        <button id="w-skip" class="ghost">Salta</button>
        <button id="w-save" class="primary">Salva e avanti →</button>
      </div>
      ${toggle}
    </div>`;
  const acq = $('w-acq'), tav = $('w-tav'), asp = $('w-asp');
  acq.addEventListener('input', () => {
    const p = num(acq.value); if (p == null || Number.isNaN(p)) return;
    const ni = p / 1.22;
    tav.value = String(cent(ni * 2.5)).replace('.', ',');
    asp.value = String(cent(ni * 1.5)).replace('.', ',');
  });
  [acq, tav].forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); (el === acq ? tav : asp).focus(); } }));
  asp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('w-save').click(); } });
  $('w-prev').addEventListener('click', () => { if (qi > 0) { qi--; showStep(); } });
  $('w-skip').addEventListener('click', () => { qi++; showStep(); });
  $('w-save').addEventListener('click', async () => {
    const t = num(tav.value), a = num(asp.value);
    if (Number.isNaN(t) || Number.isNaN(a)) { toast('Prezzo non valido'); return; }
    if (t == null && a == null) { toast('Scrivi almeno un prezzo, oppure premi Salta'); return; }
    $('w-save').disabled = true;
    if (await savePrezzi(w, t, a)) { toast(`Salvato: tavolo ${euro(t ?? w.prezzo_consigliato_tavolo)}, asporto ${euro(a ?? w.prezzo_consigliato_asporto)}`); qi++; showStep(); }
    else $('w-save').disabled = false;
  });
  bindToggle();
  setTimeout(() => (w.prezzo_tavolo == null ? acq : tav).focus({ preventScroll: true }), 50);
}
function bindToggle() {
  const c = $('wiz-ver'); if (!c) return;
  c.addEventListener('change', () => {
    includiVerificare = c.checked;
    const cur = queue[qi];
    buildQueue();
    const i = cur ? queue.indexOf(cur) : -1;
    qi = i >= 0 ? i : Math.min(qi, queue.length);
    showStep();
  });
}

// ---------- avvio ----------
bindFilters();
load();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
