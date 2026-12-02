// Minuteur Pomodoro. L'état vit dans chrome.storage (le service worker peut s'endormir) ;
// la fin de chaque phase est programmée avec chrome.alarms.

const REGLAGES_DEFAUT = {
  travail: 25, pauseCourte: 5, pauseLongue: 15, cyclesAvantLongue: 4,
  couperMusique: true,      // fin du travail : la musique YouTube s'arrête (en fondu)
  relancerMusique: true,    // début du travail suivant : la musique reprend là où elle était
  pauseAuto: true,          // la pause démarre toute seule après le travail
  travailAuto: false,       // le travail suivant démarre tout seul après la pause
  notifications: true,
};
const NOMS = { travail: 'Travail', pauseCourte: 'Pause courte', pauseLongue: 'Pause longue' };
const COULEURS = { travail: '#d9481f', pauseCourte: '#1f7a4d', pauseLongue: '#2c5d8f' };
const URLS_YT = ['https://www.youtube.com/*', 'https://music.youtube.com/*'];

async function lire() {
  const { reglages, etat } = await chrome.storage.local.get(['reglages', 'etat']);
  const r = { ...REGLAGES_DEFAUT, ...reglages };
  return { r, e: etat || nouvelEtat(r, 'travail', 0) };
}
function nouvelEtat(r, phase, cycle) {
  return { phase, statut: 'arrete', fin: null, restant: duree(r, phase), cycle };
}
const duree = (r, phase) => Math.round(r[phase] * 60 * 1000);

async function ecrire(e) {
  await chrome.storage.local.set({ etat: e });
  await majBadge(e);
}

/* ---------- Actions ---------- */

async function demarrer(e, r, dureeForcee) {
  const restant = dureeForcee ?? e.restant ?? duree(r, e.phase);
  e.statut = 'en_cours';
  e.fin = Date.now() + restant;
  e.restant = restant;
  e.essai = !!dureeForcee;
  await programmer(e.fin);
  if (e.phase === 'travail' && r.relancerMusique) await relancerMusique();
  await ecrire(e);
}

async function programmer(fin) {
  await chrome.alarms.clear('fin');
  await chrome.alarms.create('fin', { when: fin });
  await chrome.alarms.create('badge', { periodInMinutes: 0.5 });
  // Filet de sécurité pour les durées courtes (le service worker reste éveillé pendant ce temps).
  const delai = fin - Date.now();
  if (delai < 60000) setTimeout(verifierFin, delai + 50);
}

async function pauser(e) {
  if (e.statut !== 'en_cours') return;
  e.restant = Math.max(0, e.fin - Date.now());
  e.fin = null;
  e.statut = 'en_pause';
  await chrome.alarms.clear('fin');
  await ecrire(e);
}

async function verifierFin() {
  const { r, e } = await lire();
  if (e.statut === 'en_cours' && e.fin && e.fin <= Date.now() + 500) await finirPhase(e, r);
}

async function finirPhase(e, r, passee = false) {
  await chrome.alarms.clear('fin');
  let suivante, cycle = e.cycle;
  if (e.phase === 'travail') {
    if (!passee) cycle += 1;
    suivante = cycle > 0 && cycle % r.cyclesAvantLongue === 0 && !passee ? 'pauseLongue' : 'pauseCourte';
    if (r.couperMusique && !passee) await couperMusique();
    if (!passee) notifier(r, 'Pause !', `${NOMS[suivante]} de ${r[suivante]} min. La musique est coupée.`);
  } else {
    suivante = 'travail';
    if (!passee) notifier(r, 'On reprend !', r.relancerMusique ? 'Lance le travail : la musique repartira.' : 'Nouvelle session de travail.');
  }
  const n = nouvelEtat(r, suivante, cycle);
  const auto = !passee && (suivante === 'travail' ? r.travailAuto : r.pauseAuto);
  if (auto) await demarrer(n, r);
  else { await chrome.alarms.clear('badge'); await ecrire(n); }
}

function notifier(r, titre, message) {
  if (!r.notifications) return;
  chrome.notifications.create('tempo-' + Date.now(), { type: 'basic', iconUrl: 'icons/128.png', title: titre, message, priority: 2 });
}

/* ---------- Musique YouTube ---------- */

async function couperMusique() {
  const onglets = await chrome.tabs.query({ url: URLS_YT });
  const coupes = [];
  await Promise.all(onglets.map(async (t) => {
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: fondreEtPauser });
      if (res?.result) coupes.push(t.id);
    } catch {}
  }));
  await chrome.storage.session.set({ coupes });
}

async function relancerMusique() {
  const { coupes = [] } = await chrome.storage.session.get('coupes');
  await Promise.all(coupes.map((id) => chrome.scripting.executeScript({ target: { tabId: id }, func: reprendre }).catch(() => {})));
  await chrome.storage.session.set({ coupes: [] });
}

// Exécutées DANS la page YouTube.
function fondreEtPauser() {
  const videos = [...document.querySelectorAll('video')].filter((v) => !v.paused && !v.ended);
  if (!videos.length) return false;
  for (const v of videos) {
    const depart = v.volume, debut = performance.now(), D = 2500;
    const pas = () => {
      const k = Math.min(1, (performance.now() - debut) / D);
      v.volume = depart * (1 - k);
      if (k < 1) requestAnimationFrame(pas);
      else { v.pause(); v.volume = depart; }
    };
    requestAnimationFrame(pas);
  }
  return true;
}
function reprendre() {
  const v = document.querySelector('video');
  if (!v || !v.paused) return;
  const cible = v.volume; v.volume = 0;
  v.play().then(() => {
    const debut = performance.now(), D = 2000;
    const pas = () => { const k = Math.min(1, (performance.now() - debut) / D); v.volume = cible * k; if (k < 1) requestAnimationFrame(pas); };
    requestAnimationFrame(pas);
  }).catch(() => { v.volume = cible; });
}

/* ---------- Badge sur l'icône ---------- */

async function majBadge(e) {
  let texte = '';
  if (e.statut === 'en_cours') {
    const s = Math.max(0, Math.ceil((e.fin - Date.now()) / 1000));
    texte = s >= 60 ? String(Math.ceil(s / 60)) : s + 's';
  } else if (e.statut === 'en_pause') texte = '❚❚';
  await chrome.action.setBadgeBackgroundColor({ color: COULEURS[e.phase] });
  await chrome.action.setBadgeText({ text: texte });
}

/* ---------- Événements ---------- */

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === 'fin') await verifierFin();
  if (a.name === 'badge') { const { e } = await lire(); await majBadge(e); await verifierFin(); }
});

chrome.runtime.onMessage.addListener((msg, _s, repondre) => {
  (async () => {
    const { r, e } = await lire();
    switch (msg.type) {
      case 'etat': await verifierFin(); break;
      case 'demarrer': if (e.statut !== 'en_cours') await demarrer(e, r); break;
      case 'essai': await demarrer(nouvelEtat(r, 'travail', e.cycle), r, 10000); break;
      case 'pauser': await pauser(e); break;
      case 'reinitialiser': await chrome.alarms.clearAll(); await ecrire(nouvelEtat(r, e.phase, e.cycle)); break;
      case 'toutReinitialiser': await chrome.alarms.clearAll(); await ecrire(nouvelEtat(r, 'travail', 0)); break;
      case 'passer': await finirPhase(e, r, true); break;
      case 'choisirPhase': if (e.statut === 'arrete') await ecrire(nouvelEtat(r, msg.phase, e.cycle)); break;
      case 'reglages': {
        const nr = { ...r, ...msg.reglages };
        await chrome.storage.local.set({ reglages: nr });
        if (e.statut === 'arrete') await ecrire(nouvelEtat(nr, e.phase, e.cycle));
        break;
      }
      case 'musique': {
        const onglets = await chrome.tabs.query({ url: URLS_YT, audible: true });
        return repondre({ enLecture: onglets.length });
      }
    }
    const fin = await lire();
    repondre(fin);
  })();
  return true;
});

chrome.runtime.onStartup.addListener(async () => { const { e } = await lire(); await majBadge(e); });
