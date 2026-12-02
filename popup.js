const $ = (s) => document.querySelector(s);
const envoyer = (type, extra = {}) => chrome.runtime.sendMessage({ type, ...extra });
const PRESETS = { travail: [15, 25, 45, 60], pauseCourte: [3, 5, 10], pauseLongue: [15, 20, 30] };
const MAX = { travail: 180, pauseCourte: 60, pauseLongue: 120 };
const SOUS = { travail: 'Concentration', pauseCourte: 'Petite pause', pauseLongue: 'Grande pause' };
let etat = null, reglages = null;

function mmss(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

function appliquer({ r, e }) {
  etat = e; reglages = r;
  document.body.dataset.phase = e.phase;
  for (const b of document.querySelectorAll('.phases button')) {
    b.setAttribute('aria-pressed', b.dataset.phase === e.phase);
    b.disabled = e.statut !== 'arrete';
  }
  $('#lecture').textContent = e.statut === 'en_cours' ? 'Pause' : e.statut === 'en_pause' ? 'Reprendre' : 'Démarrer';
  const n = r.cyclesAvantLongue, faits = e.cycle % n || (e.cycle && e.phase === 'pauseLongue' ? n : 0);
  $('#cycles').replaceChildren(...Array.from({ length: n }, (_, i) => { const d = document.createElement('i'); if (i < faits) d.className = 'fait'; return d; }));
  const arrete = e.statut === 'arrete';
  $('#moins').hidden = $('#plus').hidden = !arrete;
  $('.cadran').classList.toggle('modifiable', arrete);
  $('#presets').replaceChildren(...(arrete ? PRESETS[e.phase] : []).map((m) => {
    const b = document.createElement('button');
    b.textContent = m + ' min';
    b.setAttribute('aria-pressed', r[e.phase] === m);
    b.addEventListener('click', () => fixerDuree(m));
    return b;
  }));
  tic();
}

// Change la durée de la phase affichée (seulement à l'arrêt) ; elle est gardée pour la suite.
async function fixerDuree(min) {
  if (!etat || etat.statut !== 'arrete') return;
  const v = Math.min(MAX[etat.phase], Math.max(1, Math.round(min)));
  if (v === reglages[etat.phase]) return;
  reglages[etat.phase] = v; etat.restant = v * 60000; tic(); // affichage immédiat
  appliquer(await envoyer('reglages', { reglages: { [etat.phase]: v } }));
}
$('#moins').addEventListener('click', () => fixerDuree(reglages[etat.phase] - 1));
$('#plus').addEventListener('click', () => fixerDuree(reglages[etat.phase] + 1));
// Molette sur le cadran : +/- 1 minute.
$('.cadran').addEventListener('wheel', (ev) => {
  if (etat?.statut !== 'arrete') return;
  ev.preventDefault();
  fixerDuree(reglages[etat.phase] + (ev.deltaY < 0 ? 1 : -1));
}, { passive: false });
// Flèches haut/bas au clavier : +/- 1 minute.
document.addEventListener('keydown', (ev) => {
  if ($('#reglages').hidden && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
    ev.preventDefault();
    fixerDuree(reglages[etat.phase] + (ev.key === 'ArrowUp' ? 1 : -1));
  }
});

function tic() {
  if (!etat) return;
  const total = etat.essai ? 10000 : reglages[etat.phase] * 60000;
  const restant = etat.statut === 'en_cours' ? etat.fin - Date.now() : etat.restant;
  $('#temps').textContent = mmss(restant);
  $('.arc').style.strokeDashoffset = String(1000 * (1 - Math.max(0, Math.min(1, restant / total))));
  $('#sous').textContent = etat.statut === 'en_pause' ? 'En pause' : etat.statut === 'arrete' ? 'Prêt · ' + SOUS[etat.phase] : SOUS[etat.phase] + (etat.essai ? ' (essai)' : '');
  if (etat.statut === 'en_cours' && restant <= 0) envoyer('etat').then(appliquer);
}

async function majMusique() {
  const { enLecture } = await envoyer('musique');
  const m = $('#musique');
  if (!reglages?.couperMusique) m.textContent = 'Coupure de la musique désactivée';
  else if (enLecture) m.replaceChildren('🎵 ', Object.assign(document.createElement('b'), { textContent: enLecture > 1 ? `${enLecture} onglets YouTube` : 'YouTube' }), ' en lecture · coupé à la fin');
  else m.textContent = 'Aucune musique YouTube en lecture';
}

$('#lecture').addEventListener('click', async () => appliquer(await envoyer(etat.statut === 'en_cours' ? 'pauser' : 'demarrer')));
$('#reinit').addEventListener('click', async () => appliquer(await envoyer('reinitialiser')));
$('#passer').addEventListener('click', async () => appliquer(await envoyer('passer')));
$('#essai').addEventListener('click', async () => appliquer(await envoyer('essai')));
for (const b of document.querySelectorAll('.phases button')) b.addEventListener('click', async () => appliquer(await envoyer('choisirPhase', { phase: b.dataset.phase })));

// Réglages
const form = $('#form');
$('#ouvrirReglages').addEventListener('click', () => {
  for (const el of form.elements) if (el.name in reglages) el.type === 'checkbox' ? (el.checked = reglages[el.name]) : (el.value = reglages[el.name]);
  $('#minuteur').hidden = true; $('#reglages').hidden = false;
});
$('#retour').addEventListener('click', () => { $('#reglages').hidden = true; $('#minuteur').hidden = false; majMusique(); });
form.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (!el.name) return;
  let v = el.type === 'checkbox' ? el.checked : Number(el.value);
  if (el.type === 'number') { v = Math.min(Number(el.max), Math.max(Number(el.min), Math.round(v) || Number(el.min))); el.value = v; }
  appliquer(await envoyer('reglages', { reglages: { [el.name]: v } }));
});
$('#toutReinit').addEventListener('click', async () => appliquer(await envoyer('toutReinitialiser')));

envoyer('etat').then((s) => { appliquer(s); majMusique(); });
setInterval(tic, 250);
setInterval(majMusique, 3000);
