// Ekran TV: wyświetla stan otrzymany z panelu prowadzącego, odtwarza efekty i czyta kwestie.
import { fixTeamPhrase, teamSign } from './core/teamnames.js';
import { Hub, PeerLink, webrtcSupported } from './net/link.js';
import { RelayLink, makeRoomCode, parseRoomCode, brokers, relaySupported } from './net/relay.js';
import { qrSvg, scanQr, extractCode } from './ui/qr.js';
import { playSfx, speak, stopSpeaking as stopDeviceSpeech, ttsStatus, onVoicesReady, audioContext } from './ui/audio.js';
import { AiVoice } from './net/tts.js';
import { DEFAULT_AI_URL } from './net/ai.js';
import { stripTags } from './core/stock.js';
import { music } from './ui/music.js';
import { load, save, remove, KEYS, saveGame } from './core/storage.js';
import { startSnow, confetti, fireworks } from './ui/effects.js';
import { toast } from './ui/dom.js';
import { requirePin, PIN_HASH } from './ui/gate.js';
import { LedRow, LedNumber } from './ui/matrix.js';
import { StageLights } from './ui/lights.js';
import { Karol } from './ui/karol.js';
import { icon, setLabel } from './ui/icons.js';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
let view = load(KEYS.tvCache);
let started = false;
// Lektor AI (głos Karola z pośrednika); gdy zawiedzie – syntezator urządzenia.
const aiVoice = new AiVoice(() => ({ on: view?.voice?.ai !== false, url: view?.voice?.aiUrl || '', quality: view?.voice?.quality || 'flash' }));
function stopSpeaking() { aiVoice.stop(); stopDeviceSpeech(); music.duck(false); }
/** Muzyka w tle według ustawień z panelu (gra dopiero po „Rozpocznij” – wymóg przeglądarek). */
function syncMusic(v) {
  const m = v?.music || {};
  if (!started || muted || mute.music || m.on === false) { music.stop(); return; }
  // Utwory Jana: czołówka w poczekalni, przy losowaniu i powitaniu, podkład pod pytania w rundach, osobny w finale, fanfara przy wygranej.
  const st = v?.game?.status;
  music.setTrack(st === 'setup' || st === 'intro' ? 'czolowka' : st === 'playing' || st === 'roundEnd' ? 'tlo' : st === 'finale' ? 'final' : st === 'finished' ? 'wygrana' : null);
  music.setVolume(m.volume ?? 0.35);
  music.start();
}
let muted = false; // awaryjnie i przy wyjściu: cisza we wszystkim
// Jan: osobno „Wycisz głos” (Karol) i „Wycisz muzykę”; pamiętane na tym ekranie. Wyciszony głos = zero zapytań do lektora.
const MUTE_KEY = 'familiada.swieta.tvmute.v1';
const mute = (() => { try { return { voice: false, music: false, ...JSON.parse(localStorage.getItem(MUTE_KEY) || '{}') }; } catch { return { voice: false, music: false }; } })();
if (/[?&]cicho\b/.test(location.search)) mute.voice = true; // strona testu TV: Karol bez lektora (zero kredytów), nie zapisywane
const saveMute = () => { if (/[?&]cicho\b/.test(location.search)) return; try { localStorage.setItem(MUTE_KEY, JSON.stringify(mute)); } catch { /* pełna pamięć */ } };
let lastLine = null;

const hub = new Hub('tv');
let handoverTo = null;
let pairing = null; // bieżący PeerLink oczekujący na odpowiedź
let relay = null;   // łącze przez przekaźnik (tryb „sam telewizor”)
const RELAY_KEY = 'familiada.swieta.relay.tv.v1';
let scanner = null;
const PHOTOS_KEY = 'familiada.swieta.tvphotos.v1';
let photos = load(PHOTOS_KEY) || {};
let joinShown = '';

// ——— Karol prowadzi sam: niewidoczny „mózg” gry (panel w trybie automatycznym) w tym ekranie ———
const SLEEP_KEY = 'familiada.swieta.karol.sleeps.v1'; // telefon prowadzącego przejął grę
let brain = null;
const karolAwake = () => !load(SLEEP_KEY);
/** Minimum graczy (jak w mózgu Karola: 6, w szybkich testach lokalnych 3). */
const MIN_PLAYERS = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && load('familiada.test.fast') ? 3 : 6;
const STOP_KEY = 'familiada.swieta.stopped.v1'; // wyłącznik awaryjny: Karol nie wstaje, dopóki ktoś świadomie nie wznowi
// ——— Ślad etapów: gdy przeglądarka TV padnie („render crashed”), po ponownym otwarciu widać, na czym, i włącza się tryb lekki ———
const CRUMB_KEY = 'familiada.swieta.tvcrumb.v1';
const LITE_KEY = 'familiada.swieta.tvlite.v1';
const lastCrumb = (() => { try { return JSON.parse(localStorage.getItem(CRUMB_KEY) || 'null'); } catch { return null; } })();
function crumb(stage) { try { localStorage.setItem(CRUMB_KEY, JSON.stringify({ stage, at: Date.now() })); } catch { /* pełna pamięć */ } }
const crashedBefore = lastCrumb && lastCrumb.stage !== 'zamknięty' && Date.now() - lastCrumb.at < 10 * 60000;
const TV_BROWSER = /Tizen|SMART-TV|SmartTV|Web0S|NetCast|HbbTV/i.test(navigator.userAgent); // przeglądarka wbudowana w telewizor
const liteForced = TV_BROWSER || crashedBefore || localStorage.getItem(LITE_KEY) === '1' || /[?&]lekki\b/.test(location.search);
if (crashedBefore) localStorage.setItem(LITE_KEY, '1');
if (liteForced) document.body.classList.add('lite', 'lite-hard');
addEventListener('pagehide', () => crumb('zamknięty'));
crumb('wczytywanie');
function ensureBrain() {
  if (brain || !karolAwake() || load(STOP_KEY) || /[?&]test\b/.test(location.search)) return;
  crumb('start Karola');
  setTimeout(() => crumb('Karol działa'), 8000);
  brain = document.createElement('iframe');
  brain.src = new URL('../admin/#brain', location.href).href;
  brain.title = 'Karol';
  brain.hidden = true;
  brain.setAttribute('aria-hidden', 'true');
  document.body.appendChild(brain);
}
function stopBrain() {
  brain?.remove();
  brain = null;
}
function showSaid(m) {
  const el = $('buzz-banner');
  el.classList.add('said');
  el.innerHTML = `${faceHtml({ id: m.pid, name: m.name })}<span>${esc(m.name)}<b>„${esc(m.text)}”</b></span>`;
  el.style.setProperty('--tc', `var(--team-${String(m.team || 'a').toLowerCase()})`);
  el.hidden = false;
  clearTimeout(showBuzz.t);
  showBuzz.t = setTimeout(() => { el.hidden = true; }, 3500);
}
function showBuzz(m) {
  const el = $('buzz-banner');
  el.classList.remove('said');
  el.innerHTML = `${faceHtml({ id: m.pid, name: m.name })}<span>Pierwsza ręka<b>${esc(m.name)}</b></span>`;
  el.style.setProperty('--tc', `var(--team-${String(m.team || 'a').toLowerCase()})`);
  el.hidden = false;
  if (view?.sfx !== false) playSfx('switch');
  lights.play('hit', 1200);
  clearTimeout(showBuzz.t);
  showBuzz.t = setTimeout(() => { el.hidden = true; }, 3500);
}

startSnow($('snow'));

// ——— Scena: światła, Karol i liczniki na matrycy ———
const SHOW = new URL('../images/show/', import.meta.url).href;
const lights = new StageLights($('lights'));
const karol = new Karol($('host-avatar'));
const led = {
  A: new LedNumber($('teamA-led')), B: new LedNumber($('teamB-led')), bank: new LedNumber($('bank-led')),
  sum: new LedNumber($('fin-sum-led')), clock: new LedNumber($('fin-clock-led'), { color: '#ffffff' }),
};
const initial = (name) => esc((name || '?').trim().charAt(0).toUpperCase());
const faceHtml = (p, cls = '') => (photos[p?.id] ? `<img class="${cls}" src="${photos[p.id]}" alt="">` : `<span class="ini ${cls}">${initial(p?.name)}</span>`);
/** Zmniejsza pismo, aż napis zmieści się w swoim polu (długie nazwy drużyn i pytania). */
function fit(el, min = 0.55) {
  el.style.fontSize = '';
  const base = parseFloat(getComputedStyle(el).fontSize);
  for (let k = 1; k > min && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1); k -= 0.06) el.style.fontSize = `${(base * k / $('stage').clientWidth) * 100}cqw`;
}
/** Światła przygasają, gdy Karol czyta pytanie, a pulsują przy przejęciu puli. */
function syncLights() {
  const dim = stage.classList.contains('q-hidden');
  lights.setBase(dim ? 'dim' : view?.round?.phase === 'steal' && view.game.status === 'playing' ? 'steal' : 'idle');
}

// ——— Start (gest użytkownika) ———
function updateTtsInfo() {
  const s = ttsStatus();
  $('tts-info').textContent = s === 'ok'
    ? 'Głos Karola: dostępny polski głos syntezy mowy.'
    : s === 'no-polish-voice'
      ? 'Ten telewizor nie ma polskiego głosu syntezy mowy — kwestie Karola pojawią się jako napisy, a głos może podać telefon prowadzącego.'
      : 'Przeglądarka telewizora nie obsługuje syntezy mowy — kwestie Karola pojawią się jako napisy, a głos może podać telefon prowadzącego.';
  if (hub.isConnected()) hub.send({ t: 'hello', role: 'tv', rev: view?.rev ?? -1, tts: s });
}
onVoicesReady(updateTtsInfo);
updateTtsInfo();
requirePin().then(() => $('btn-start').focus()); // pilot TV: po kodzie OK od razu uruchamia ekran

$('btn-start').addEventListener('click', () => {
  started = true;
  audioContext();
  playSfx('bells', 0.5);
  syncMusic(view);
  $('start-overlay').hidden = true;
  crumb('start ekranu');
  if (!liteForced) requestFullscreen();
  if (karolAwake()) ensureBrain();
  else ensureRelay(); // grę prowadzi telefon – wznawiamy jego połączenie
});

function requestFullscreen() {
  const el = document.documentElement;
  if (!document.fullscreenElement && el.requestFullscreen) el.requestFullscreen().catch(() => {});
}
document.addEventListener('fullscreenchange', () => document.body.classList.toggle('fullscreen', !!document.fullscreenElement));
$('btn-fs').addEventListener('click', () => (document.fullscreenElement ? document.exitFullscreen() : requestFullscreen()));

// Przyciski ekranu pokazują się na chwilę po ruszeniu myszką albo pilotem.
let awakeT = 0;
const wakeUi = () => { document.body.classList.add('awake'); clearTimeout(awakeT); awakeT = setTimeout(() => document.body.classList.remove('awake'), 4000); };
addEventListener('pointermove', wakeUi);
addEventListener('keydown', wakeUi);

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea') || document.documentElement.classList.contains('locked')) return;
  if (e.key === 'f' || e.key === 'F') $('btn-fs').click();
  if (e.key === 'p' || e.key === 'P' || e.key === 'ContextMenu') openSettings();
  if (e.key === ' ' && started && $('settings-overlay').hidden && $('pair-overlay').hidden) { e.preventDefault(); hub.send({ t: 'cmd', c: 'pause' }); }
  if (e.key === 'Enter' && started && view?.game?.status === 'setup' && $('settings-overlay').hidden && $('pair-overlay').hidden && document.activeElement === document.body) hub.send({ t: 'cmd', c: 'start' });
  if (e.key === 'm' || e.key === 'M') { toggleVoice(); toast(mute.voice ? 'Głos Karola wyciszony (napisy zostają)' : 'Głos Karola włączony'); }
  if (e.key === 'n' || e.key === 'N') { toggleMusic(); toast(mute.music ? 'Muzyka wyciszona' : 'Muzyka włączona'); }
  if (e.key === 'Escape') {
    const open = !$('settings-overlay').hidden || !$('pair-overlay').hidden;
    closePairing(); closeSettings();
    if (!open && started && $('stop-overlay').hidden) emergencyStop();
  }
});

// Ustawienia → zamknięcie gry: koniec u wszystkich i powrót do menu głównego (po powrocie – czysta poczekalnia).
let exitArmed = 0;
let logWaiter = null;
$('set-log').addEventListener('click', async () => {
  // Wypowiedzi Karola z tego urządzenia: czas, runda, pytanie, do kogo, źródło (ai / szablon / kod), tekst.
  // Najpierw pełny log od Karola (z pamięci), a gdy nie odpowie – kopia z przeglądarki.
  const local = load('familiada.swieta.karollog.v1') || [];
  const fromBrain = await new Promise((res) => { logWaiter = res; hub.send({ t: 'cmd', c: 'log' }); setTimeout(() => res(null), 1500); });
  logWaiter = null;
  const log = fromBrain?.length >= local.length ? fromBrain : local;
  if (!log.length) { toast('Log jest pusty – Karol jeszcze nic nie powiedział na tym urządzeniu.'); return; }
  const txt = log.map((e) => `${e.at.replace('T', ' ').slice(0, 19)} | ${e.status} r${e.round} ${e.phase} | ${e.src}${e.to ? ' → ' + e.to : ''} | ${e.text}${e.question ? `  [pytanie: ${e.question}]` : ''}`).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([txt + '\n'], { type: 'text/plain;charset=utf-8' }));
  a.download = `karol-log-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.txt`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`Pobrano log: ${log.length} wypowiedzi`, 'ok');
});
// Jan 26.12: selfie z ostatniej gry idą na 24 h do Workera; na TV pojawia się kod do przekazania Claude'owi.
$('set-selfies')?.addEventListener('click', async () => {
  const btn = $('set-selfies');
  const v = view || {};
  const fin = v.finale;
  const people = Object.entries(photos).map(([id, photo]) => { const p = (v.players || []).find((x) => x.id === id) || memo.people[id] || {}; return { name: p.name || '', team: p.team || '', photo }; });
  if (!people.length) { setLabel(btn, 'Brak selfie na tym ekranie'); return; }
  setLabel(btn, 'Wysyłam…');
  const aw = fin?.awards;
  const last = memo.finale || {};
  const meta = { winner: fin?.winnerTeam ? teamName(v, fin.winnerTeam) : last.winner || '', gp: aw?.gp?.name || last.gp || '', mvp: aw?.mvp?.name || last.mvp || '', teamA: teamName(v, 'A'), teamB: teamName(v, 'B'), score: fin?.totals ? `${fin.totals.A}:${fin.totals.B}` : last.score || '' };
  try {
    const url = (v.voice?.aiUrl || DEFAULT_AI_URL).replace(/\/+$/, '');
    const res = await fetch(url + '/selfies', { method: 'POST', headers: { 'content-type': 'application/json', 'x-familiada-code': PIN_HASH }, body: JSON.stringify({ people, meta }) });
    const d = await res.json().catch(() => ({}));
    setLabel(btn, d.code ? `Kod dla Claude’a: ${d.code.toUpperCase()} (${d.count} selfie)` : 'Błąd: ' + (d.error || res.status));
  } catch (e) { setLabel(btn, 'Błąd wysyłki: ' + (e.message || e)); }
});
$('set-exit').addEventListener('click', () => {
  if (Date.now() - exitArmed > 4000) { exitArmed = Date.now(); setLabel($('set-exit'), 'Na pewno? Naciśnij jeszcze raz'); return; }
  exitToMenu();
});
/** Koniec gry u wszystkich (gracze, wirtualni goście, telefony), cisza i powrót TV do ekranu głównego. */
function exitToMenu() {
  hub.send({ t: 'cmd', c: 'newgame' });
  muted = true;
  stopSpeaking();
  music.stop();
  setTimeout(() => { stopBrain(); location.href = new URL('../', location.href).href; }, 900);
}

// ——— Wyłącznik awaryjny ———
async function workerCall(path) {
  const url = view?.voice?.aiUrl;
  if (!url) return false;
  try {
    const r = await fetch(url.replace(/\/+$/, '') + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-familiada-code': PIN_HASH }, body: '{}' });
    return r.ok;
  } catch { return false; }
}
async function emergencyStop() {
  save(STOP_KEY, Date.now());
  hub.send({ t: 'cmd', c: 'newgame' }); // koniec gry u wszystkich (telefony wracają do poczekalni)
  muted = true;
  stopSpeaking();
  music.stop();
  setTimeout(stopBrain, 700);
  $('stop-overlay').hidden = false;
  $('stop-worker').textContent = 'Blokuję AI i lektora w pośredniku…';
  const ok = await workerCall('/stop');
  $('stop-worker').textContent = ok ? 'Pośrednik zablokowany: żadnych wywołań AI i lektora (do wznowienia albo przez 6 godzin).' : 'Nie udało się połączyć z pośrednikiem – gra i tak jest zatrzymana na tym ekranie.';
}
async function resumeFromStop() {
  remove(STOP_KEY);
  muted = false;
  $('stop-overlay').hidden = true;
  await workerCall('/resume');
  ensureBrain();
  syncMusic(view);
}
$('btn-stop').addEventListener('click', emergencyStop);
$('btn-unstop').addEventListener('click', resumeFromStop);
if (load(STOP_KEY)) { $('stop-overlay').hidden = false; $('stop-worker').textContent = 'Gra została zatrzymana przyciskiem STOP.'; }

// ——— Parowanie ———
const adminUrl = (code) => new URL(`../admin/#p=${code}`, location.href).href;
const relayUrl = (code) => new URL(`../admin/#r=${code}`, location.href).href;

function relayStatus(text, cls = '') {
  const el = $('relay-status');
  el.textContent = text;
  el.className = 'pair-status ' + cls;
}

function showRelayQr(code) {
  const url = relayUrl(code);
  $('relay-qr').replaceChildren(qrSvg(url, { ecc: 'M' }));
  $('relay-qr').dataset.code = code;
  $('relay-qr').dataset.url = url;
}

function wireRelay(link) {
  hub.addPeer(link);
  link.on('broker', (up) => {
    if (relay !== link) return;
    if (up) relayStatus(link.open ? 'Połączono!' : 'Gotowe – zeskanuj kod telefonem.', link.open ? 'ok' : '');
    else relayStatus('Brak połączenia z internetem lub przekaźnikiem – ponawiam…', 'err');
  });
  link.on('open', () => {
    if (relay !== link) return;
    relayStatus('Połączono!', 'ok');
  });
}

/** Tworzy (albo wznawia zapisane) łącze przez przekaźnik. Przy nowym kodzie próbuje kolejnych brokerów. */
async function ensureRelay(fresh = false) {
  if (!relaySupported()) {
    relayStatus('Ta przeglądarka nie obsługuje szyfrowanego połączenia (WebSocket/WebCrypto). Użyj połączenia bez internetu poniżej.', 'err');
    return;
  }
  if (relay && !fresh) return;
  if (relay) { hub.removePeer(relay); relay = null; }
  const saved = !fresh && load(RELAY_KEY);
  if (saved && parseRoomCode(saved)) {
    const link = new RelayLink('tv', saved);
    relay = link;
    showRelayQr(saved);
    relayStatus('Łączę z przekaźnikiem…');
    wireRelay(link);
    link.start();
    return;
  }
  const list = brokers();
  for (let i = 0; i < list.length; i++) {
    const code = makeRoomCode(i);
    const link = new RelayLink('tv', code);
    relay = link;
    $('relay-qr').innerHTML = '<div class="muted">Przygotowuję kod…</div>';
    relayStatus(i ? `Łączę z zapasowym przekaźnikiem (${i + 1}/${list.length})…` : 'Łączę z przekaźnikiem…');
    const ok = await link.start();
    if (relay !== link) { link.close(); return; }
    if (ok) {
      save(RELAY_KEY, code);
      showRelayQr(code);
      wireRelay(link);
      relayStatus('Gotowe – zeskanuj kod telefonem.');
      return;
    }
    link.close();
  }
  relay = null;
  relayStatus('Nie udało się połączyć z żadnym przekaźnikiem. Sprawdź internet w telewizorze i naciśnij „Nowy kod”.', 'err');
}

async function newOffer() {
  if (!webrtcSupported()) {
    pairStatus('Ta przeglądarka nie obsługuje WebRTC. Użyj trybu jednego urządzenia (panel w nowym oknie).', 'err');
    return;
  }
  if (pairing && !pairing.open) pairing.close();
  const peer = new PeerLink();
  pairing = peer;
  $('offer-qr').innerHTML = '<div class="muted">Przygotowuję kod…</div>';
  $('offer-code').textContent = '';
  pairStatus('');
  try {
    const code = await peer.createOffer();
    if (pairing !== peer) return;
    const url = adminUrl(code);
    const svg = qrSvg(url, { ecc: 'M' });
    $('offer-qr').replaceChildren(svg);
    $('offer-code').textContent = url;
    $('offer-qr').dataset.code = code;
    hub.addPeer(peer);
    peer.on('open', () => {
      pairStatus('Połączono!', 'ok');
      toast('Telefon prowadzącego połączony', 'ok');
      setTimeout(closePairing, 700);
    });
  } catch (e) {
    console.error(e);
    pairStatus('Nie udało się przygotować połączenia: ' + e.message, 'err');
  }
}

function pairStatus(text, cls = '') {
  const el = $('pair-status');
  el.textContent = text;
  el.className = 'pair-status ' + cls;
}

function openPairing() {
  $('pair-overlay').hidden = false;
  ensureRelay();
  if ($('direct-pair').open && (!pairing || pairing.open || pairing._dead)) newOffer();
  setTimeout(() => $('btn-close-pair').focus(), 50);
}
function closePairing() {
  $('pair-overlay').hidden = true;
  stopScan();
}

async function submitAnswer(raw) {
  const code = extractCode(raw);
  if (!code) return;
  if (!pairing) await newOffer();
  try {
    pairStatus('Łączę…');
    await pairing.acceptAnswer(code);
    setTimeout(() => {
      if (pairing && !pairing.open) pairStatus('Wciąż łączę… Jeśli to trwa długo, sprawdź, czy oba urządzenia są w tej samej sieci Wi-Fi, i wygeneruj nowy kod.', 'err');
    }, 9000);
  } catch (e) {
    pairStatus(e.message, 'err');
  }
}

function startScan() {
  stopScan();
  $('cam-hint').textContent = 'Pokaż kamerze kod QR z telefonu…';
  scanner = scanQr($('cam'), { facingMode: 'user', accept: (t) => /^[A-Za-z0-9_-]{40,}$/.test(extractCode(t)) });
  $('btn-scan').textContent = 'Wyłącz kamerę';
  scanner.result
    .then((text) => { $('cam-hint').textContent = 'Odczytano kod ✔'; submitAnswer(text); })
    .catch((e) => { if (e.message !== 'Przerwano.') $('cam-hint').textContent = e.message; })
    .finally(() => { $('btn-scan').textContent = 'Włącz kamerę'; scanner = null; });
}
function stopScan() { scanner?.stop(); scanner = null; }

// ——— Ustawienia ekranu (telefon prowadzącego tylko awaryjnie, gdy Karol „śpi”) ———
function openSettings() {
  $('settings-overlay').hidden = false;
  syncMuteButtons();
  $('set-sleep-info').hidden = karolAwake();
  setTimeout(() => $('btn-close-settings').focus(), 50);
}
function closeSettings() { $('settings-overlay').hidden = true; }
$('btn-pair').addEventListener('click', openSettings);
$('btn-close-settings').addEventListener('click', closeSettings);
$('set-fs').addEventListener('click', () => $('btn-fs').click());
$('set-pause').addEventListener('click', () => { hub.send({ t: 'cmd', c: 'pause' }); closeSettings(); });
function syncMuteButtons() {
  $('set-mute').innerHTML = `${icon(mute.voice ? 'speaker-high' : 'speaker-slash')}<span class="lbl">${mute.voice ? 'Włącz głos Karola' : 'Wycisz głos Karola'}</span>`;
  $('set-music').innerHTML = `${icon(mute.music ? 'speaker-high' : 'speaker-slash')}<span class="lbl">${mute.music ? 'Włącz muzykę' : 'Wycisz muzykę'}</span>`;
  $('btn-voice').classList.toggle('off', mute.voice);
  $('btn-music').classList.toggle('off', mute.music);
  $('btn-voice').title = mute.voice ? 'Włącz głos Karola (M)' : 'Wycisz głos Karola (M)';
  $('btn-music').title = mute.music ? 'Włącz muzykę (N)' : 'Wycisz muzykę (N)';
}
function toggleVoice() { mute.voice = !mute.voice; saveMute(); if (mute.voice) stopSpeaking(); syncMuteButtons(); }
function toggleMusic() { mute.music = !mute.music; saveMute(); syncMusic(view); syncMuteButtons(); }
$('set-mute').addEventListener('click', toggleVoice);
$('set-music').addEventListener('click', toggleMusic);
$('btn-voice').addEventListener('click', toggleVoice);
$('btn-music').addEventListener('click', toggleMusic);
syncMuteButtons();
let newGameArmed = 0;
// Szybkie przyciski na TV: „Od nowa” (ci sami gracze) i „Zakończ grę” (czysta poczekalnia). Drugie naciśnięcie potwierdza.
const armed = {};
function confirmPress(id, label, fn) {
  $(id).addEventListener('click', () => {
    if (Date.now() - (armed[id] || 0) > 4000) {
      armed[id] = Date.now();
      setLabel($(id), 'Na pewno? Jeszcze raz');
      setTimeout(() => { if (Date.now() - armed[id] >= 3900) setLabel($(id), label); }, 4000);
      return;
    }
    armed[id] = 0;
    setLabel($(id), label);
    fn();
  });
}
confirmPress('btn-restart', 'Od nowa', () => hub.send({ t: 'cmd', c: 'restart' }));
$('set-finmode').addEventListener('click', () => {
  const next = view?.finaleMode === 'duo' ? 'teams' : 'duo';
  hub.send({ t: 'cmd', c: 'finaleMode', mode: next });
  setText('set-finmode-l', next === 'duo' ? 'Finał: dwie osoby' : 'Finał: drużyna na drużynę');
  toast(next === 'duo' ? 'Finał: dwie osoby wybrane przez kapitana (jak wcześniej)' : 'Finał: drużyna na drużynę, grają wszyscy', 'ok');
});
$('btn-test-fin').addEventListener('click', () => { hub.send({ t: 'cmd', c: 'testFinal' }); toast('Test: sam finał – dolosowuję gości i zaczynamy', 'ok'); });
$('btn-test-steal').addEventListener('click', () => { hub.send({ t: 'cmd', c: 'testSteal' }); toast('Test: przejęcie – goście będą pudłować', 'ok'); });
$('btn-fill').addEventListener('click', () => { hub.send({ t: 'cmd', c: 'fillBots' }); toast('Dolosowuję gości na wolne miejsca…', 'ok'); });
confirmPress('btn-end', 'Zakończ grę', exitToMenu);

$('set-newgame').addEventListener('click', () => {
  if (Date.now() - newGameArmed > 4000) { newGameArmed = Date.now(); setLabel($('set-newgame'), 'Na pewno? Naciśnij jeszcze raz'); return; }
  newGameArmed = 0;
  setLabel($('set-newgame'), 'Nowa gra');
  hub.send({ t: 'cmd', c: 'newgame' });
  closeSettings();
});
$('set-host').addEventListener('click', () => { closeSettings(); openPairing(); });
$('btn-close-pair').addEventListener('click', closePairing);
$('btn-new-offer').addEventListener('click', () => { ensureRelay(true); if ($('direct-pair').open) newOffer(); });
$('direct-pair').addEventListener('toggle', () => { if ($('direct-pair').open && (!pairing || pairing.open || pairing._dead)) newOffer(); });
$('btn-scan').addEventListener('click', () => (scanner ? stopScan() : startScan()));
$('btn-answer').addEventListener('click', () => submitAnswer($('answer-input').value));
$('answer-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAnswer(e.target.value); });
$('btn-copy-offer').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('offer-code').textContent); toast('Skopiowano link'); } catch { toast('Zaznacz i skopiuj ręcznie', 'err'); }
});

// ——— Stan połączenia ———
function renderConn() {
  const s = hub.status();
  const on = s.webrtc + s.local > 0;
  $('conn-dot').className = 'status-dot ' + (on ? 'on' : 'off');
  $('conn-text').textContent = on ? (s.webrtc ? 'Prowadzi telefon' : brain ? 'Prowadzi Karol' : 'Panel w tym urządzeniu') : brain ? 'Budzę Karola…' : relay ? 'Czekam na telefon prowadzącego…' : 'Karol śpi';
  $('conn').classList.toggle('alert', !on);
}
hub.on('status', renderConn);
hub.on('connected', (link) => {
  link.send({ t: 'hello', role: 'tv', rev: view?.rev ?? -1, tts: ttsStatus() });
  // Telefon prowadzącego się podłączył: Karol oddaje mu grę (stan) i zasypia.
  if (link.kind !== 'local' && brain) { handoverTo = link; hub.local.send({ t: 'handover' }); }
  if (link.kind === 'relay' && !$('pair-overlay').hidden) {
    toast('Telefon prowadzącego połączony', 'ok');
    setTimeout(closePairing, 700);
  }
  if (link.kind === 'local' && !$('pair-overlay').hidden && !pairing?.open) {
    toast('Panel prowadzącego połączony w tym urządzeniu', 'ok');
    closePairing();
  }
  renderConn();
});
hub.on('disconnected', (link, reason) => {
  renderConn();
  if (link.kind === 'webrtc') {
    toast('Utracono połączenie z telefonem. Zeskanuj nowy kod.', 'err');
    if (pairing === link) pairing = null;
  }
  if (link.kind === 'relay' && !karolAwake()) {
    toast('Telefon prowadzącego nie odpowiada – czekam, aż wróci (kod QR w Ustawieniach pozostaje ważny).', 'err', 5000);
  }
  console.info('rozłączono', link.kind, reason);
});
renderConn();

// ——— Zdjęcia osób, do których Karol właśnie mówi (para do pojedynku, rozmowa, odpowiedź) ———
function showSpotlight(line) {
  const el = $('spotlight');
  const ids = (line.players || (line.player ? [line.player] : [])).filter(Boolean);
  const st = view?.game?.status;
  const people = ids.map((id) => view?.players?.find((p) => p.id === id)).filter(Boolean);
  // Jan 25.12: zdjęcia po stronie swojej drużyny, jak na tablicy – drużyna A po lewej, B po prawej
  if (people.length === 2 && people[0].team === 'B' && people[1].team === 'A') people.reverse();
  el.classList.toggle('side-a', people.length === 1 && people[0].team === 'A');
  if (!people.length || !['playing', 'finale', 'roundEnd'].includes(st)) { el.hidden = true; el.replaceChildren(); return; }
  el.classList.toggle('duel', people.length === 2);
  // W pojedynku przy zdjęciu awatar drużyny: Melo (Ogon Mela, A) i Pluto (Nos Pluta, B).
  const teamAv = (p) => (people.length === 2 && (p.team === 'A' || p.team === 'B') ? `<img class="team-av" src="../assets/images/druzyny/${p.team === 'A' ? 'melo' : 'pluto'}.webp" alt="">` : '');
  el.innerHTML = people.map((p) => `<figure style="--tc: var(--team-${String(p.team || 'a').toLowerCase()})">${faceHtml(p)}${teamAv(p)}<figcaption>${esc(p.name)}</figcaption></figure>`).join(people.length === 2 ? '<b class="vs">VS</b>' : '');
  el.hidden = false;
  el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
}

// ——— Odliczanie czasu (odpowiedź, „Gotowy”, wybór, finał) – to samo co na telefonach ———
let tvClockEnd = 0, tvClockTotal = 0, tvClockT = null, tvClockLast = null;
function setTvClock(c) {
  clearInterval(tvClockT);
  const el = $('tv-clock');
  if (!c || c.kind === 'finale' || !(c.left > 0)) { el.hidden = true; tvClockEnd = 0; return; }
  tvClockEnd = Date.now() + c.left;
  tvClockTotal = c.total || c.left;
  el.hidden = false;
  const tick = () => {
    const ms = Math.max(0, tvClockEnd - Date.now());
    const n = Math.ceil(ms / 1000);
    $('tv-clock-n').textContent = n;
    $('tv-clock-arc').style.strokeDashoffset = String(100.5 * (1 - ms / tvClockTotal));
    el.classList.toggle('low', n <= 5);
    if (n !== tvClockLast && n > 0 && n <= 5 && view?.sfx !== false) playSfx('tick', 0.4);
    tvClockLast = n;
    if (!ms) { clearInterval(tvClockT); setTimeout(() => { if (!tvClockEnd || Date.now() >= tvClockEnd) el.hidden = true; }, 1200); }
  };
  tick();
  tvClockT = setInterval(tick, 200);
}

// ——— Wiadomości z panelu ———
let hushed = false;
// Przejęcie (Jan 25.12): propozycje drużyny z narady na ekranie, kapitan wybiera jedną na telefonie
function showStealProps(msg) {
  const box = $('steal-props');
  const list = msg?.props || [];
  if (!list.length) { box.hidden = true; return; }
  $('steal-props-h').textContent = msg.picked ? `Kapitan ${msg.captain} wybrał:` : `Propozycje drużyny ${msg.team} · wybiera ${msg.captain}`;
  $('steal-props-list').replaceChildren(...list.map((x) => {
    const li = document.createElement('li');
    if (msg.picked && x.pid === msg.picked) li.className = 'picked';
    const b = document.createElement('b'); b.textContent = x.text;
    const s = document.createElement('small'); s.textContent = x.name;
    li.append(b, s);
    return li;
  }));
  box.hidden = false;
}

hub.on('message', (msg) => {
  if (msg?.t === 'karolLog') { logWaiter?.(msg.log || []); return; }
  switch (msg.t) {
    case 'hush': hushed = true; stopSpeaking(); setSpeaking(false); break; // ktoś nacisnął „Znam!” w trakcie czytania
    case 'hello': hub.send({ t: 'hello', role: 'tv', rev: view?.rev ?? -1, tts: aiVoice.available ? 'ok' : ttsStatus() }); break;
    case 'clock': setTvClock(msg.clock); break;
    case 'update':
      if (msg.view) { applyView(msg.view, msg.events || []); setTvClock(msg.view.clock); }
      if (msg.say) say(msg.say, msg.view?.voice);
      break;
    case 'replay': if (lastLine) say(lastLine, view?.voice, true); break;
    case 'stopSpeech': stopSpeaking(); setSpeaking(false); break;
    case 'testSound': playSfx('hit'); say({ id: 'test', text: 'Próba mikrofonu! Raz, dwa, trzy. Proszę państwa, słychać mnie?' }, view?.voice, true); break;
    case 'fullscreen': requestFullscreen(); break;
    case 'photos': photos = msg.map || {}; save(PHOTOS_KEY, photos); if (view) renderSplash(view); break;
    case 'buzz': showBuzz(msg); break;
    case 'stealProps': showStealProps(msg); break;
    case 'said': showSaid(msg); break;
    case 'handoverState': {
      const to = handoverTo;
      handoverTo = null;
      if (!to?.open) break;
      to.send({ t: 'adopt', state: msg.state, interview: msg.interview, finQ: msg.finQ, playersCode: msg.playersCode });
      save(SLEEP_KEY, true);
      stopBrain();
      renderConn();
      toast('Karol odpoczywa – grę prowadzi telefon prowadzącego.', 'ok', 6000);
      break;
    }
    case 'handback': {
      if (!msg.state?.game) break;
      saveGame(msg.state);
      if (msg.interview) save(KEYS.interview, msg.interview); else remove(KEYS.interview);
      if (msg.playersCode) save('familiada.swieta.players.code.v1', msg.playersCode);
      remove(SLEEP_KEY);
      setTimeout(() => { ensureBrain(); renderConn(); }, 1600);
      toast('Karol wraca i prowadzi dalej!', 'ok', 5000);
      break;
    }
    default: break;
  }
});

// ——— Renderowanie ———
function applyView(v, events) {
  const prev = view;
  view = v;
  save(KEYS.tvCache, v);
  const draw = events.find((e) => e.type === 'teamsDraw');
  if (draw) startDrawAnimation(draw.order, v);
  render(prev, v);
  syncMusic(v);
  if (events.length) playEvents(events, v);
}

function setText(id, text) { const el = $(id); if (el.textContent !== String(text)) el.textContent = text; }

// Jan 26.12: imiona, drużyny i wynik finału zostają przy selfie także po „Zakończ grę” (dla zdjęć robionych później).
const MEMO_KEY = 'familiada.swieta.tvmemo.v1';
const memo = load(MEMO_KEY) || { people: {}, finale: null };
function rememberGame(v) {
  let dirty = false;
  for (const p of v.players || []) {
    const m = memo.people[p.id];
    if (p.name && (!m || m.name !== p.name || m.team !== (p.team || ''))) { memo.people[p.id] = { name: p.name, team: p.team || '' }; dirty = true; }
  }
  const f = v.finale;
  if (f?.awards && f.phase === 'done') {
    const fin = { winner: f.winnerTeam ? teamName(v, f.winnerTeam) : '', winnerTeam: f.winnerTeam || '', gp: f.awards.gp?.name || '', mvp: f.awards.mvp?.name || '', score: `${f.totals?.A ?? ''}:${f.totals?.B ?? ''}` };
    if (JSON.stringify(fin) !== JSON.stringify(memo.finale)) { memo.finale = fin; dirty = true; }
  }
  if (dirty) save(MEMO_KEY, memo);
}
function render(prev, v) {
  try { rememberGame(v); } catch { /* pamięć pomocnicza */ }
  const r = v.round;
  const g = v.game;
  setText('set-finmode-l', v.finaleMode === 'duo' ? 'Finał: dwie osoby' : 'Finał: drużyna na drużynę');
  if (!(r && r.phase === 'steal' && g.status === 'playing')) $('steal-props').hidden = true; // koniec przejęcia: chowamy propozycje
  const mode = v.finale && (g.status === 'finale' || g.status === 'finished') ? 'finale' : g.status === 'finished' ? 'summary' : r && (g.status === 'playing' || g.status === 'roundEnd') ? 'board' : 'splash';
  stage.className = 'stage mode-' + mode + (stage.classList.contains('q-hidden') ? ' q-hidden' : '') + (stage.classList.contains('shake') ? ' shake' : '');
  const pregame = mode === 'splash' && ['setup', 'intro'].includes(g.status);
  document.body.classList.toggle('boardview', mode === 'board' || mode === 'finale'); // plansza na scenie (tło od Jana)
  document.body.classList.toggle('lobbyview', mode === 'splash' || mode === 'summary');
  lights.setScene(mode === 'board' || mode === 'finale' ? 'board' : 'lobby');
  karol.setIdle(pregame && !v.host ? 'wave' : mode === 'summary' ? 'happy' : 'smile');
  syncLights();
  document.body.classList.toggle('pregame', pregame); // poczekalnia i powitanie: scena zamiast paska drużyn
  document.body.classList.toggle('host-quiet', pregame && !v.host); // po zakończeniu gry stara kwestia Karola znika
  if (!v.host && prev?.host) { $('host-text').textContent = ''; }

  v.teams.forEach((t) => {
    const nm = $(`team${t.id}-name`);
    if (nm.textContent !== t.name || nm.dataset.mode !== mode) { nm.textContent = t.name; nm.dataset.mode = mode; fit(nm); $(`team${t.id}-sign`).innerHTML = teamSign(t.name); }
    setText(`team${t.id}-score`, t.score);
    led[t.id].set(t.score, !!prev);
    const el = document.querySelector(`.team[data-team="${t.id}"]`);
    const active = r && r.phase !== 'done' && r.controlling === t.id && r.phase !== 'steal';
    const stealing = r && r.phase === 'steal' && r.controlling !== t.id;
    el.classList.toggle('active', !!active);
    el.classList.toggle('stealing', !!stealing);
    setText(`team${t.id}-player`, r && r.phase !== 'done' ? (r.current?.[t.id] || '') : '');
    // Jan 25.12: kolejka drużyny pod paskiem – zdjęcia w kolejności odpowiadania, bieżąca osoba wyróżniona
    const q = $(`team${t.id}-queue`);
    const members = (v.players || []).filter((p) => p.team === t.id);
    const cur = r && r.phase !== 'done' ? r.currentId?.[t.id] : null;
    const qk = members.map((p) => p.id + (photos[p.id] ? '+' : '')).join(',');
    if (q.dataset.k !== qk) { q.dataset.k = qk; q.replaceChildren(...members.map((p) => { const li = document.createElement('li'); li.dataset.pid = p.id; li.innerHTML = faceHtml(p) + `<small>${esc(p.name)}</small>`; return li; })); }
    q.style.setProperty('--qn', String(Math.max(3, members.length))); // Jan 26.12: jedna kolumna, zdjęcia tym większe, im mniej osób
    q.hidden = !r || mode !== 'board' || !members.length;
    [...q.children].forEach((li) => li.classList.toggle('on', li.dataset.pid === cur));
    q.classList.toggle('turn', !!(active || stealing || (r && r.phase === 'faceoff')));
    const strikes = mode !== 'finale' && r && r.controlling === t.id ? r.strikes : 0;
    $(`team${t.id}-strikes`).querySelectorAll('i').forEach((x, i) => x.classList.toggle('on', i < strikes));
  });

  const label = $('round-label');
  if (mode === 'finale') label.textContent = 'FINAŁ';
  else if (g.status === 'finished') label.textContent = 'Koniec gry';
  else if (r && g.roundIndex >= 0) label.textContent = g.tiebreak ? `Dogrywka ×${r.multiplier}` : `Pytanie ${g.roundIndex + 1}${r.multiplier > 1 ? ` ×${r.multiplier}` : ''}`;
  else label.textContent = g.status === 'intro' ? 'Poznajmy się!' : 'Familiada Świąteczna';
  label.classList.toggle('final', mode === 'finale' || ((!!g.final || !!g.tiebreak) && g.status !== 'finished'));
  const bank = r && g.status !== 'finished' && mode !== 'finale' ? r.bank : 0;
  setText('bank', bank);
  led.bank.set(bank, !!prev);
  setText('phase', mode === 'finale' ? '' : phaseText(v));

  if (r) {
    setText('category', categoryName(r.category));
    if ($('question-text').textContent !== r.question) { $('question-text').textContent = r.question; fit($('question'), 0.6); }
    renderBoard(prev?.round, r);
  }

  if (mode === 'finale') renderFinale(prev?.finale, v.finale);
  else stopClock();
  if (mode === 'splash') renderSplash(v);
  if (mode === 'summary') renderSummary(v);
  renderEndcard(v);
  renderFinRules(v);
  $('pause').hidden = !g.paused;

  if (v.host && (!prev || prev.host?.id !== v.host.id || prev.host?.at !== v.host.at)) showLine(v.host);
}

const CATS = { swieta: 'Święta', rodzina: 'Rodzina', jedzenie: 'Jedzenie', szkola: 'Szkoła', zwierzeta: 'Zwierzęta', podroze: 'Podróże i przyroda', kultura: 'Kultura', sport: 'Sport i rozrywka' };
const categoryName = (c) => CATS[c] || '';

function teamName(v, id) { return v.teams.find((t) => t.id === id)?.name || ''; }

function phaseText(v) {
  const r = v.round;
  if (!r || v.game.status === 'finished') return '';
  if (r.phase === 'faceoff') return 'Pojedynek o pytanie';
  if (r.phase === 'play') return `Odpowiada: ${teamName(v, r.controlling)}`;
  if (r.phase === 'steal') return fixTeamPhrase(`Drużyna ${teamName(v, r.controlling === 'A' ? 'B' : 'A')} może przejąć pulę!`);
  if (r.phase === 'done') return r.awardedTo ? fixTeamPhrase(`Drużyna ${teamName(v, r.awardedTo)} zdobywa ${r.awarded} pkt`) : 'Runda zakończona';
  return '';
}

const TEAM_COLOR = { A: '#7be89a', B: '#ff7f7a' };
/** Rząd tablicy: numer, odpowiedź i punkty z punktów świetlnych (jak w teleturnieju). */
function slotSpec(a) {
  const num = { text: String(a.n), from: 0.012, to: 0.05, color: a.revealed && !a.free ? TEAM_COLOR[a.by] : '#ffffff', sweep: false };
  if (!a.revealed) return { cells: [num, { leader: true, from: 0.065, to: 0.9 }, { text: '--', from: 0.9, to: 0.988, align: 'r', alpha: 0.55 }] };
  const color = a.free ? '#d9862b' : undefined;
  return { cells: [num, { text: a.text, from: 0.065, to: 0.885, color }, { text: String(a.points), from: 0.9, to: 0.988, align: 'r', color: a.free ? color : '#ffffff' }] };
}
function renderBoard(prevRound, r) {
  const board = $('board');
  const sameQuestion = prevRound && prevRound.question === r.question && board.children.length === r.answers.length;
  if (!sameQuestion) {
    board.style.setProperty('--n', Math.max(5, r.answers.length));
    board.replaceChildren(...r.answers.map((a) => {
      const li = document.createElement('li');
      li.className = 'slot';
      li.innerHTML = '<span class="sr"><span class="txt"></span> <span class="pts"></span></span><canvas aria-hidden="true"></canvas>';
      li.led = new LedRow(li.querySelector('canvas'));
      return li;
    }));
  }
  r.answers.forEach((a, i) => {
    const li = board.children[i];
    const was = li.classList.contains('revealed');
    if (a.revealed) {
      li.querySelector('.txt').textContent = a.text;
      li.querySelector('.pts').textContent = a.points;
      li.classList.toggle('by-A', a.by === 'A');
      li.classList.toggle('by-B', a.by === 'B');
      li.classList.toggle('free', !!a.free);
      if (!was) {
        li.classList.add('revealed', 'just');
        setTimeout(() => li.classList.remove('just'), 1800);
      }
    } else if (was) {
      li.className = 'slot';
    }
    li.led.draw(slotSpec(a), (a.revealed && !was) || !sameQuestion);
  });
}
/** Punkty z odsłoniętej odpowiedzi lecą do puli. */
function flyPoints() {
  const li = [...document.querySelectorAll('#board .slot.just:not(.free)')].pop();
  if (!li || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const s = stage.getBoundingClientRect(); const a = li.getBoundingClientRect(); const b = $('bank-led').getBoundingClientRect();
  const el = document.createElement('b');
  el.className = 'fly';
  el.textContent = '+' + li.querySelector('.pts').textContent;
  el.style.left = `${a.right - s.left - a.height}px`; el.style.top = `${a.top + a.height / 2 - s.top}px`;
  stage.appendChild(el);
  const dx = b.left + b.width / 2 - (a.right - a.height); const dy = b.top + b.height / 2 - (a.top + a.height / 2);
  el.animate([
    { transform: 'translate(-50%,-50%) scale(.6)', opacity: 0 },
    { transform: 'translate(-50%,-70%) scale(1.5)', opacity: 1, offset: 0.3 },
    { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(.6)`, opacity: 0.2 },
  ], { duration: 1100, delay: 450, easing: 'cubic-bezier(.5,0,.2,1)', fill: 'both' }).onfinish = () => el.remove();
}

// ——— Losowanie drużyn: duże zdjęcie gracza na środku, potem przelatuje do swojej drużyny ———
let drawAnim = null;
const crowd = (n) => (n > 8 ? ' crowd' : n > 3 ? ' many' : '');
function startDrawAnimation(order, v) {
  if (drawAnim) { clearTimeout(drawAnim.timer); drawAnim.fly?.remove(); }
  const sfxOn = v.sfx !== false;
  const people = new Map(v.players.map((p) => [p.id, p]));
  const el = $('splash-teams');
  el.innerHTML = v.teams.map((t) => `<div class="st" style="--tc: var(--team-${t.id.toLowerCase()})"><h3>${teamSign(t.name)}${esc(t.name)}</h3><section class="draw-list" data-team="${t.id}"></section></div>`).join('');
  $('splash').classList.remove('lobby');
  $('splash-sub').textContent = 'Losujemy drużyny…';
  el.classList.add('drawing');
  el.dataset.drawn = '1';
  $('join-box').hidden = true;
  let i = 0;
  drawAnim = { timer: null, fly: null };
  const finish = () => {
    drawAnim?.fly?.remove();
    drawAnim = null;
    el.classList.remove('drawing');
    if (sfxOn) playSfx('bells');
    if (view) renderSplash(view);
  };
  const step = () => {
    if (!drawAnim) return;
    if (i >= order.length) return finish();
    const o = order[i++];
    const p = people.get(o.id);
    const list = el.querySelector(`.draw-list[data-team="${o.team}"]`);
    const stage = $('stage');
    const fly = document.createElement('figure');
    fly.className = 'draw-big';
    fly.style.setProperty('--tc', `var(--team-${o.team.toLowerCase()})`);
    fly.innerHTML = `${faceHtml(p)}<figcaption>${esc(p?.name || '')}</figcaption>`;
    stage.appendChild(fly);
    drawAnim.fly = fly;
    if (sfxOn) playSfx('tick');
    // chwila na środku, potem lot do kolumny drużyny
    drawAnim.timer = setTimeout(() => {
      if (!drawAnim) return;
      const from = (fly.querySelector('img, .ini') || fly).getBoundingClientRect();
      const slot = document.createElement('div');
      slot.className = 'drop pending';
      slot.innerHTML = `${faceHtml(p, 'ph')}<span>${esc(p?.name || '')}</span>`;
      list?.appendChild(slot);
      if (list) list.className = 'draw-list' + crowd(order.filter((x) => x.team === o.team).length);
      const to = (slot.querySelector('.ph') || slot).getBoundingClientRect();
      const k = Math.max(0.08, to.height / from.height);
      fly.style.transform = `translate(calc(-50% + ${to.left + to.width / 2 - (from.left + from.width / 2)}px), calc(-50% + ${to.top + to.height / 2 - (from.top + from.height / 2)}px)) scale(${k})`;
      fly.classList.add('go');
      drawAnim.timer = setTimeout(() => {
        fly.remove();
        slot.classList.remove('pending');
        if (sfxOn) playSfx('switch', 0.5);
        if (drawAnim) drawAnim.timer = setTimeout(step, 350);
      }, 750);
    }, 1100);
  };
  step();
}

function renderJoin(v) {
  const box = $('join-box');
  // QR tylko w poczekalni; po „Zaczynamy” (losowanie, powitanie) ekran należy do graczy
  const show = !!v.join && v.game.status === 'setup' && !drawAnim;
  box.hidden = !show;
  if (show && joinShown !== v.join) { $('join-qr').replaceChildren(qrSvg(v.join, { ecc: 'M' })); joinShown = v.join; }
}

function renderSplash(v) {
  renderJoin(v);
  // Wolne miejsca w poczekalni: można je zapełnić wirtualnymi gośćmi (prowadzi ich Karol, znikają z końcem gry).
  $('test-btns').hidden = !(v.game.status === 'setup' && karolAwake() && !$('join-box').hidden && v.players.some((p) => !p.bot));
  $('btn-fill').hidden = !(v.game.status === 'setup' && karolAwake() && !$('join-box').hidden && v.players.length < MIN_PLAYERS);
  if (drawAnim) return;
  const sub = $('splash-sub');
  sub.textContent = v.game.status === 'intro' ? 'Poznajmy naszych zawodników!' : v.game.status === 'setup' ? (karolAwake() ? 'Gdy wszyscy dołączą, ktoś naciska „Zaczynamy” na telefonie.' : 'Czekamy na prowadzącego…') : 'Za chwilę kolejne pytanie…';
  const now = v.host?.player || null;
  const lobby = ['setup', 'intro'].includes(v.game.status) && !v.players.some((p) => p.team);
  const lobbyOn = lobby && !$('join-box').hidden;
  $('splash').classList.toggle('lobby', lobbyOn);
  const miss = Math.max(0, MIN_PLAYERS - v.players.length);
  if (v.game.status === 'setup' && karolAwake() && miss) sub.textContent = `Gramy od ${MIN_PLAYERS} osób. ${miss === 1 ? 'Brakuje jeszcze jednej!' : `Brakuje jeszcze ${miss}.`}`;
  if (lobbyOn) sub.innerHTML = `<b>Zeskanuj kod telefonem i dołącz</b>${esc(sub.textContent)}`;
  const card = (p) => `<figure class="pcard${p.id === now ? ' now' : ''}">${faceHtml(p)}<figcaption>${esc(p.name)}</figcaption></figure>`;
  const seats = lobbyOn ? '<figure class="pcard free"><span class="ini"></span><figcaption>wolne</figcaption></figure>'.repeat(miss) : '';
  const count = Math.max(1, v.players.length + (lobbyOn ? miss : 0));
  const cols = count <= 4 ? 2 : count <= 6 ? 3 : count <= 8 ? 4 : count <= 10 ? 5 : 6; // jak najwięksi zawodnicy w poczekalni
  const teams = lobby ? `<div class="st lobby-list" style="--tc: var(--gold-300); --cols: ${lobbyOn ? cols : Math.min(count, 7)}; --rows: ${Math.ceil(count / (lobbyOn ? cols : 7))}"><h3>${lobbyOn ? 'Zeskanuj kod telefonem i dołącz' : 'Nasi zawodnicy'}</h3><div class="seats">${v.players.map(card).join('')}${seats}</div></div>` : v.teams.map((t) => {
    const names = v.players.filter((p) => p.team === t.id);
    return `<div class="st" style="--tc: var(--team-${t.id.toLowerCase()})"><h3>${teamSign(t.name)}${esc(t.name)}</h3><section class="draw-list${crowd(names.length)}">${names.map((p) => `<div class="drop${p.id === now ? ' now' : ''}">${faceHtml(p, 'ph')}<span>${esc(p.name)}</span></div>`).join('') || '<div class="muted">Skład poznamy za chwilę</div>'}</section></div>`;
  }).join('');
  const el = $('splash-teams');
  if (renderSplash.last !== teams || !el.children.length || el.dataset.drawn) { renderSplash.last = teams; delete el.dataset.drawn; el.innerHTML = teams; }
}

// ——— Finał ———
let clock = null;
let clockId = null;
function stopClock() { clearInterval(clock); clock = null; clockId = null; $('fin-clock').textContent = ''; document.body.classList.remove('fin-ticking', 'fin-low'); }
function startClock(t, sfxOn) {
  stopClock();
  clockId = t.id;
  document.body.classList.add('fin-ticking');
  const end = Date.now() + t.seconds * 1000;
  let last = null;
  const tick = () => {
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    if (left !== last) {
      last = left;
      $('fin-clock').textContent = left;
      led.clock.color = left <= 5 ? '#ff5a52' : '#ffffff';
      led.clock.set(left, false);
      document.body.classList.toggle('fin-low', left <= 5);
      if (sfxOn && left > 0 && left <= 5) playSfx('tick', 0.6);
      if (left === 0) { if (sfxOn) playSfx('timeup'); clearInterval(clock); clock = null; }
    }
  };
  tick();
  clock = setInterval(tick, 200);
}

let finActive = -1;
// Finał drużynowy (Jan 26.12): przed sprawdzaniem lista pytań, potem pytanie po pytaniu odpowiedzi A i B, na dole suma
function renderTeamFinale(f) {
  const sec = $('finale');
  sec.classList.add('teams');
  if (f.timer && f.timer.id !== clockId && started) startClock(f.timer, view?.sfx !== false);
  if (!f.timer && clockId !== null) stopClock();
  // Jan 26.12: pytania tylko na telefonach; tablica pokazuje postęp każdego gracza.
  $('fin-qs').hidden = true;
  const prog = $('fin-prog');
  prog.hidden = f.phase !== 'play';
  if (!prog.hidden) {
    for (const t of ['A', 'B']) {
      setText(`fp-name${t}`, teamName(view, t));
      const rows = (f.progress || []).filter((x) => x.team === t);
      const ul = $(`fp-list${t}`);
      const k = JSON.stringify(rows);
      if (ul.dataset.k === k) continue;
      ul.dataset.k = k;
      ul.innerHTML = rows.map((x) => {
        const p = (view.players || []).find((q) => q.id === x.id) || x;
        return `<li class="${x.done ? 'done' : ''}">${faceHtml(p)}<span>${esc(x.name)}</span><b class="fp-dots">${f.rows.map((_, i) => `<i class="${i < x.n ? 'on' : ''}"></i>`).join('')}</b></li>`;
      }).join('');
    }
  }
  const box = $('fin-teams');
  box.hidden = f.phase === 'play';
  if (box.hidden) return;
  let cur = -1;
  f.rows.forEach((r, i) => { if (r.A || r.B) cur = i; });
  if (cur < 0) cur = 0;
  const row = f.rows[cur];
  setText('ft-q', `${cur + 1}/${f.rows.length} · ${row.q}`);
  for (const t of ['A', 'B']) {
    setText(`ft-name${t}`, teamName(view, t));
    const c = row[t];
    setText(`ft-pts${t}`, c ? String(c.points) : '');
    const ul = $(`ft-list${t}`);
    const k = JSON.stringify(c?.items || null);
    if (ul.dataset.k !== k) {
      ul.dataset.k = k;
      ul.replaceChildren(...(c ? (c.items.length ? c.items : [{ text: 'brak odpowiedzi', points: 0, names: [] }]) : []).map((it) => {
        const li = document.createElement('li');
        li.className = it.points ? 'hit' : 'miss';
        li.innerHTML = `<b>${esc(it.text)}</b><i>${it.points}</i><small>${esc(it.names.join(', '))}</small>`;
        return li;
      }));
    }
    $(`ft-list${t}`).closest('.ft-col').classList.toggle('waiting', !c);
  }
  setText('ft-top', row.top ? 'Na tablicy: ' + row.top.map((a) => `${a.text} ${a.points}`).join(' · ') : '');
  setText('ft-totA', f.totals.A); setText('ft-totB', f.totals.B);
  $('fin-teams').classList.toggle('done', f.phase === 'done');
  $('fin-teams').dataset.win = f.phase === 'done' ? (f.winnerTeam || '') : '';
}
function renderFinale(prevF, f) {
  if (f.mode === 'teams') { renderTeamFinale(f); return; }
  $('finale').classList.remove('teams'); $('fin-teams').hidden = true; $('fin-prog').hidden = true;
  $('fin-name1').textContent = f.names[0] || '';
  $('fin-name2').textContent = f.names[1] || ''; // nowy finał: obie osoby grają razem
  if (f.timer && f.timer.id !== clockId && started) startClock(f.timer, view?.sfx !== false);
  if (!f.timer && clockId !== null) stopClock();
  const board = $('fin-board');
  if (board.children.length !== f.rows.length) {
    board.replaceChildren(...f.rows.map(() => {
      const li = document.createElement('li');
      li.innerHTML = '<span class="sr ft a"></span> <span class="sr ft b"></span><canvas aria-hidden="true"></canvas>';
      li.led = new LedRow(li.querySelector('canvas'));
      return li;
    }));
  }
  const cells = (cell, left) => {
    const T = left ? { from: 0.012, to: 0.4 } : { from: 0.6, to: 0.988, align: 'r' };
    const P = left ? { from: 0.41, to: 0.485, align: 'r' } : { from: 0.515, to: 0.59 };
    if (!cell) return [{ leader: true, ...T, align: 'l' }];
    if (cell.text == null) return [{ text: '×××××', ...T, alpha: 0.35 }, { text: '--', ...P, alpha: 0.5 }];
    return [{ text: cell.text || '--', ...T }, { text: String(cell.points), ...P, color: cell.points ? '#ffffff' : '#ff5a52' }];
  };
  f.rows.forEach((row, i) => {
    const li = board.children[i];
    let fresh = false;
    for (const [side, c] of [['a', row.p1], ['b', row.p2]]) {
      const el = li.querySelector('.ft.' + side);
      const txt = c?.text != null ? `${c.text} ${c.points}` : '';
      if (txt && el.textContent !== txt) fresh = true;
      el.textContent = txt;
      el.classList.toggle('hidden', !!c && c.text == null); // odpowiedź już jest, ale jeszcze zakryta
    }
    li.led.draw({ cells: [...cells(row.p1, true), ...cells(row.p2, false)] }, fresh);
    if (fresh) finActive = i;
  });
  // Jan 25.12: pytania finału na ekranie (obie osoby są przy telewizorze), przy sprawdzaniu podświetla się bieżące
  const qs = $('fin-qs');
  const revealing = f.rows.some((r) => r.p1?.text != null || r.p2?.text != null);
  // przed sprawdzaniem: lista pytań na tablicy; przy sprawdzaniu: bieżące pytanie nad tablicą
  qs.hidden = revealing || f.phase === 'done' || !f.rows.some((r) => r.q);
  setText('fin-q', revealing && f.phase !== 'done' && finActive >= 0 ? f.rows[finActive]?.q || '' : '');
  if (qs.children.length !== f.rows.length || f.rows.some((r, i) => qs.children[i]?.dataset.q !== r.q)) {
    qs.replaceChildren(...f.rows.map((r) => { const li = document.createElement('li'); li.textContent = r.q || ''; li.dataset.q = r.q || ''; return li; }));
  }
  led.sum.set(f.total, !!prevF);
  setText('fin-sum', f.total);
  setText('fin-target', f.target);
  $('fin-result').textContent = f.phase === 'done' ? (f.won ? `${teamName(view, f.team)} wygrywa finał!` : `Zabrakło ${Math.max(0, f.target - f.total)} pkt`) : '';
  document.body.classList.toggle('fin-done', f.phase === 'done');
  $('fin-result').className = 'fin-result ' + (f.phase === 'done' ? (f.won ? 'win' : 'lose') : '');
}

// ——— Osobne plansze nagród finału drużynowego: Grand Prix, potem MVP, potem zdjęcia drużyny ———
// Zdjęcia z Gemini przychodzą od mózgu (ta sama przeglądarka) kanałem BroadcastChannel – nie przez sieć.
const awardImgs = {};
let awardGame = '';
if (typeof BroadcastChannel === 'function') {
  new BroadcastChannel('familiada.swieta.awardimg').onmessage = (e) => {
    const m = e.data || {};
    if (m.game !== awardGame) { awardGame = m.game; for (const k of Object.keys(awardImgs)) delete awardImgs[k]; }
    awardImgs[m.kind] = m.src;
    if (view) { awardKey = ''; renderEndcard(view); }
  };
}
let awardKey = '', stopAwardFw = null, postTimer = null;
// Warstwa „social” na zdjęciu (Jan 26.12): licznik lajków rośnie, serduszka lecą w górę, wpadają komentarze rodziny.
const POST_COMS = {
  team: ['Najlepsza drużyna w rodzinie! 👏', 'Rewanż na Wielkanoc! 😤', 'Duma rodziny ❤️', 'Ale sweterki! 😍', 'Gratulacje, mistrzowie! 🏆', 'Mam to zdjęcie na tapecie 😂'],
  gp: ['Wiedziałam, że wygrasz! 😍', 'Gdzie można kupić taki puchar? 😂', 'Mistrzostwo! 🏆', 'Duma rodziny ❤️', 'Autograf poproszę ✍️', 'Brawo, brawo, brawo! 👏'],
  mvp: ['MVP! Kto by pomyślał 😎', 'Legenda świątecznego stołu 🙌', 'Teraz to Ty zmywasz 😂', 'Brawo!!! 👏👏', 'Najlepszy gracz wieczoru ⭐', 'Udostępniam cioci ❤️'],
};
const POST_WHO = ['ciocia_basia', 'wujek.zbyszek', 'ciocia_online', 'kuzyn_kamil', 'sasiadka_z_parteru', 'pierniczek_2026', 'mama_wszystkich'];
let postFx = [];
function stopPostLayer() { postFx.forEach(clearInterval); postFx = []; $('award-post-hearts')?.replaceChildren(); $('award-post-coms')?.replaceChildren(); }
function startPostLayer(kind) {
  stopPostLayer();
  const fmt = (n) => (n >= 1000 ? (n / 1000).toFixed(1).replace('.', ',') + ' tys.' : String(n));
  const goal = { like: 1800 + Math.floor(Math.random() * 3200), com: 60 + Math.floor(Math.random() * 140), share: 20 + Math.floor(Math.random() * 60) };
  const t0 = Date.now();
  const count = () => {
    const k = Math.min(1, (Date.now() - t0) / 15000);
    const e = 1 - (1 - k) ** 3;
    setText('award-post-nlike', fmt(Math.round(goal.like * e)));
    setText('award-post-ncom', fmt(Math.round(goal.com * e)));
    setText('award-post-nshare', fmt(Math.round(goal.share * e)));
    setText('award-post-nbig', Math.round(goal.like * e).toLocaleString('pl-PL'));
  };
  count();
  postFx.push(setInterval(count, 120));
  setText('award-post-clock', new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }));
  const pop = $('award-post-pop');
  pop.classList.remove('go'); void pop.offsetWidth; pop.classList.add('go'); // „podwójne stuknięcie” w zdjęcie
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.body.classList.contains('lite')) return;
  const hearts = $('award-post-hearts');
  postFx.push(setInterval(() => {
    const h = document.createElement('i');
    h.textContent = ['❤️', '💖', '😍', '👏', '🎉', '💛'][Math.floor(Math.random() * 6)];
    h.style.setProperty('--x', (Math.random() * 6 - 3).toFixed(1) + 'cqh');
    h.style.setProperty('--s', (0.8 + Math.random() * 0.8).toFixed(2));
    h.style.animationDuration = (2.4 + Math.random() * 1.6).toFixed(1) + 's';
    hearts.append(h);
    h.addEventListener('animationend', () => h.remove());
  }, 260));
  const coms = $('award-post-coms');
  const pool = [...POST_COMS[kind] || POST_COMS.team].sort(() => Math.random() - 0.5);
  let ci = 0;
  const addCom = () => {
    if (ci >= pool.length) return;
    const li = document.createElement('li');
    li.innerHTML = `<b>${esc(POST_WHO[Math.floor(Math.random() * POST_WHO.length)])}</b> ${esc(pool[ci++])}`;
    coms.append(li);
    while (coms.children.length > 3) coms.firstElementChild.remove();
  };
  setTimeout(addCom, 900);
  postFx.push(setInterval(addCom, 1700));
}
function renderPost(v, show) {
  const post = $('award-post');
  clearInterval(postTimer);
  const team = show === 'team';
  const srcs = team ? ['team0', 'team1', 'team2'].map((k) => awardImgs[k]).filter(Boolean) : awardImgs[show] ? [awardImgs[show]] : [];
  $('award-board').classList.toggle('has-post', !!srcs.length);
  post.hidden = !srcs.length;
  if (!srcs.length) { stopPostLayer(); return false; }
  const f = v.finale;
  const aw = f.awards;
  const tm = team ? f.winnerTeam : aw[show].team;
  $('award-post-av').src = `../assets/images/druzyny/${tm === 'A' ? 'melo' : 'pluto'}.webp`;
  setText('award-post-tag', team ? '🎉 Zwycięzcy' : show === 'gp' ? '🏆 Grand Prix' : '⭐ MVP');
  setText('award-post-likes', new Date().toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' }));
  const cap = team ? `<b>Drużyna ${esc(teamName(v, tm))}</b> wygrywa Familiadę Świąteczną! Finał ${f.totals.A} : ${f.totals.B} 🎄 #FamiliadaŚwiąteczna`
    : show === 'gp' ? `<b>${esc(aw.gp.name)}</b> zdobywa Grand Prix turnieju: ${aw.gp.points} pkt w finale! 🏆 #FamiliadaŚwiąteczna`
      : `<b>${esc(aw.mvp.name)}</b> to MVP całej gry: ${aw.mvp.points} pkt! ⭐ #FamiliadaŚwiąteczna`;
  $('award-post-cap').innerHTML = cap;
  startPostLayer(team ? 'team' : show);
  let i = 0;
  const show1 = () => {
    $('award-post-img').src = srcs[i];
    $('award-post-dots').innerHTML = srcs.length > 1 ? srcs.map((_, j) => `<i class="${j === i ? 'on' : ''}"></i>`).join('') : '';
  };
  show1();
  if (srcs.length > 1) postTimer = setInterval(() => { i = (i + 1) % srcs.length; show1(); }, 2700);
  return true;
}
// Jan 26.12 „efekt wow”: werbel w pętli przy napięciu (coraz szybszy), talerz przy ogłoszeniu
let drumTimer = null;
function drumroll(on) {
  clearTimeout(drumTimer); drumTimer = null;
  if (!on || view?.sfx === false) return;
  const t0 = Date.now();
  const hit = () => {
    const e = Math.min(1, (Date.now() - t0) / 8000);
    playSfx('snare', 0.08 + 0.22 * e);
    drumTimer = setTimeout(hit, 95 - 45 * e + Math.random() * 12);
  };
  hit();
}
/** Zdjęcie obu drużyn na pełnym ekranie, z datą, ksywkami i wynikiem finału. */
/** Jan 26.12: wielkie wejście pucharu (klip z Google Flow) jak w finale ligi, z błyskiem i hukiem. */
let trophyOn = false;
function renderTrophy(on) {
  const fig = $('award-trophy');
  if (!fig || on === trophyOn) return;
  trophyOn = on;
  fig.hidden = !on;
  $('award-board').classList.toggle('has-trophy', on);
  const vid = $('award-trophy-vid');
  if (!on) { vid.pause(); return; }
  const lite = document.body.classList.contains('lite') || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  fig.classList.toggle('still', !!lite);
  fig.classList.remove('go'); void fig.offsetWidth; fig.classList.add('go');
  playSfx('crash');
  if (lite) return;
  try { vid.currentTime = 0; } catch { /* jeszcze się wczytuje */ }
  vid.play().catch(() => fig.classList.add('still'));
}
function renderFull(v, on) {
  const fig = $('award-full');
  const src = on && awardImgs.final;
  fig.hidden = !src;
  $('award-board').classList.toggle('has-full', !!src);
  if (!src) return false;
  const f = v.finale;
  const win = f.winnerTeam, lose = win === 'A' ? 'B' : 'A';
  const ppl = (t) => (v.players || []).filter((p) => p.team === t && !p.bot).map((p) => p.name).join(', ');
  const img = $('award-full-img');
  if (img.src !== src) { img.src = src; $('award-full-bg').src = src; img.style.animation = 'none'; void img.offsetWidth; img.style.animation = ''; }
  setText('award-full-date', new Date().toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' }));
  setText('award-full-wname', teamName(v, win)); setText('award-full-wppl', ppl(win));
  setText('award-full-lname', teamName(v, lose)); setText('award-full-lppl', ppl(lose));
  document.querySelector('.ab-full-lose').hidden = !ppl(lose);
  setText('award-full-score', `${f.totals[win]} : ${f.totals[lose]}`);
  return true;
}
/** Statystyki gry i okładka gazety (Jan 26.12). */
function gameStatsTv(v) {
  const st = v.stats || {};
  const ps = (v.players || []).filter((p) => p.team);
  const top = (fn) => ps.length ? ps.reduce((b, p) => (fn(st[p.id] || {}) > fn(st[b.id] || {}) ? p : b), ps[0]) : null;
  const hits = top((s) => s.hits || 0), run = top((s) => s.bestRun || 0), best = top((s) => s.bestHit?.points || 0), miss = top((s) => s.misses || 0);
  const out = [];
  if (hits && st[hits.id]?.hits) out.push(['🎯', 'Najwięcej trafień', hits.name, st[hits.id].hits]);
  if (best && st[best.id]?.bestHit) out.push(['💎', `Najwyżej punktowana odpowiedź: „${st[best.id].bestHit.text}”`, best.name, st[best.id].bestHit.points + ' pkt']);
  if (run && (st[run.id]?.bestRun || 0) >= 2) out.push(['🔥', 'Najdłuższa seria bez pudła', run.name, st[run.id].bestRun + ' z rzędu']);
  if (miss && st[miss.id]?.misses) out.push(['🥔', 'Najwięcej pudeł (ale z uśmiechem)', miss.name, st[miss.id].misses]);
  const sc = v.finale?.awards?.scores || {};
  const byFin = ps.filter((p) => sc[p.id]).sort((a, b) => sc[b.id].fin - sc[a.id].fin);
  if (byFin[0] && out.length < 4) out.push(['🚀', 'Najwięcej punktów w finale', byFin[0].name, sc[byFin[0].id].fin + ' pkt']);
  const teamPts = ['A', 'B'].map((t) => [t, ps.filter((p) => p.team === t).reduce((n, p) => n + (sc[p.id]?.all || 0), 0)]);
  if (out.length < 4) out.push(['📊', 'Punkty drużyn w całej grze', teamPts.map(([t]) => teamName(v, t)).join(' : '), teamPts.map(([, n]) => n).join(' : ')]);
  return out;
}
function renderAltBoard(v, show) {
  const el = $('award-board');
  const sp = v.finale.special;
  $('award-stats').hidden = show !== 'stats';
  $('award-cover').hidden = show !== 'cover';
  el.classList.toggle('has-alt', show !== 'special');
  if (show === 'special' && sp) {
    el.style.setProperty('--tc', `var(--team-${String(sp.team || 'a').toLowerCase()})`);
    setText('award-kicker', 'Nagroda specjalna Karola');
    setText('award-icon', sp.icon || '🎁');
    const p = (v.players || []).find((q) => q.id === sp.id) || sp;
    $('award-face').innerHTML = faceHtml(p);
    setText('award-name', sp.name);
    setText('award-team', teamName(v, sp.team));
    setText('award-pts', sp.title);
    setText('award-why', sp.why);
    setText('award-desc', sp.desc || '');
  } else if (show === 'stats') {
    $('award-stats-list').innerHTML = gameStatsTv(v).map(([i, t, n, val]) => `<li><i>${i}</i><span>${esc(n)}<small>${esc(t)}</small></span><b class="v">${esc(String(val))}</b></li>`).join('');
  } else if (show === 'cover') {
    const f = v.finale, win = f.winnerTeam, lose = win === 'A' ? 'B' : 'A';
    const wn = teamName(v, win) || 'Zwycięzcy';
    const heads = [`${wn} bierze wszystko!`, `Sensacja przy stole: ${wn} z pucharem!`, `${wn} mistrzami Familiady!`, `Rodzina w szoku: ${wn} nie do zatrzymania!`];
    setText('kc-head', win ? heads[(f.totals[win] + f.totals[lose]) % heads.length] : 'Remis! Rodzina żąda rewanżu!');
    setText('kc-date', new Date().toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
    const img = $('kc-img');
    img.src = awardImgs.final || awardImgs.gp || '../assets/images/puchar.jpg';
    const ppl = (t) => (v.players || []).filter((p) => p.team === t && !p.bot).map((p) => p.name).join(', ');
    const humans = (v.players || []).filter((p) => p.team && !p.bot);
    $('kc-faces').innerHTML = [...humans.filter((p) => p.team === win), ...humans.filter((p) => p.team !== win)].slice(0, 12)
      .map((p, i) => `<li class="${p.team === win ? 'win' : ''}" style="animation-delay:${1.2 + i * 0.25}s">${faceHtml(p)}<span>${p.team === win ? '🏆 ' : ''}${esc(p.name)}</span></li>`).join('');
    setText('kc-cap', win ? `Na zdjęciu: ${ppl(win) || wn} z pucharem. Obok bijący brawo ${ppl(lose) || teamName(v, lose)}.` : 'Obie drużyny po zaciętym finale.');
    const aw = f.awards;
    setText('kc-lead', win ? `Wieczór przy świątecznym stole zakończył się wielkim finałem. Drużyna ${wn} pokonała drużynę ${teamName(v, lose)} ${f.totals[win]} do ${f.totals[lose]}. Prowadzący Karol nie krył wzruszenia, a ciocia od razu zapowiedziała rewanż.` : 'Finał zakończył się remisem. Prowadzący Karol zapowiada dogrywkę.');
    setText('kc-side', [aw?.gp ? `Grand Prix: ${aw.gp.name} (${aw.gp.points} pkt w finale).` : '', aw?.mvp ? `MVP: ${aw.mvp.name}.` : '', f.special ? `Nagroda specjalna „${f.special.title}”: ${f.special.name}.` : ''].filter(Boolean).join(' '));
  }
}
function renderAwardBoard(v, show) {
  const el = $('award-board');
  const aw = v.finale?.awards;
  renderTrophy(show === 'trophy');
  if (['stats', 'cover'].includes(show) && aw) {
    const k = show + ':' + (awardImgs.final ? 1 : 0) + ':' + (v.finale.special?.id || '');
    if (k === awardKey) return;
    awardKey = k;
    stopAwardFw?.(); stopAwardFw = null;
    clearInterval(postTimer); stopPostLayer(); $('award-post').hidden = true; el.classList.remove('has-post');
    renderFull(v, false);
    drumroll(false); el.classList.remove('suspense', 'reveal');
    el.dataset.kind = show;
    renderAltBoard(v, show);
    el.hidden = false;
    el.classList.remove('in'); void el.offsetWidth; el.classList.add('in');
    if (show !== 'stats') stopAwardFw = fireworks($('award-fw'));
    return;
  }
  if (show === 'trophy') {
    if (awardKey === 'trophy') return;
    awardKey = 'trophy';
    stopAwardFw?.(); stopAwardFw = null;
    clearInterval(postTimer); stopPostLayer(); $('award-post').hidden = true; el.classList.remove('has-post', 'has-alt', 'suspense', 'reveal');
    $('award-stats').hidden = true; $('award-cover').hidden = true; drumroll(false); renderFull(v, false);
    el.dataset.kind = 'trophy';
    el.hidden = false;
    return;
  }
  el.classList.remove('has-alt'); $('award-stats').hidden = true; $('award-cover').hidden = true;
  if (show !== 'gp' && show !== 'mvp' && show !== 'special') { drumroll(false); el.classList.remove('suspense', 'reveal'); }
  if (show === 'special' && !v.finale.special) show = null;
  const hidden = !!v.finale?.awardHidden && ['gp', 'mvp', 'special'].includes(show);
  const xid = show === 'special' ? v.finale.special.id : show && show !== 'team' && aw ? aw[show].id : v.finale?.winnerTeam;
  const key = show && aw ? show + ':' + xid + ':' + (show === 'team' ? (awardImgs.final ? 1 : 0) : awardImgs[show] ? 1 : 0) + (hidden ? ':?' : '') : '';
  if (key === awardKey) return;
  const wasSuspense = awardKey === show + ':' + xid + ':' + (awardImgs[show] ? 1 : 0) + ':?' || (awardKey.startsWith(show + ':') && awardKey.endsWith(':?'));
  awardKey = key;
  stopAwardFw?.(); stopAwardFw = null;
  if (!key) { el.hidden = true; drumroll(false); el.classList.remove('suspense', 'reveal'); clearInterval(postTimer); stopPostLayer(); renderFull(v, false); return; }
  el.dataset.kind = show;
  if (show === 'team') {
    clearInterval(postTimer); stopPostLayer(); $('award-post').hidden = true;
    renderFull(v, true);
    el.hidden = false;
    el.classList.remove('in'); void el.offsetWidth; el.classList.add('in');
    stopAwardFw = fireworks($('award-fw'));
    return;
  }
  const sp = v.finale.special;
  const x = show === 'special' ? sp : aw[show];
  const p = (v.players || []).find((q) => q.id === x.id) || x;
  el.dataset.kind = show;
  el.classList.remove('has-alt');
  el.style.setProperty('--tc', hidden ? 'var(--gold, #f5c84b)' : `var(--team-${String(x.team || 'a').toLowerCase()})`);
  setText('award-kicker', show === 'gp' ? 'Grand Prix turnieju' : show === 'mvp' ? 'MVP gry' : 'Nagroda specjalna Karola');
  setText('award-icon', show === 'gp' ? '🏆' : show === 'mvp' ? '⭐' : sp.icon || '🎁');
  setText('award-pts', show === 'gp' ? `${x.points} pkt w finale` : show === 'mvp' ? `${x.points} pkt w całej grze` : sp.title);
  // Jan 27.12: przy Grand Prix i MVP też statystyki, za co
  const q = (t) => `„${t}”`;
  const gpWhy = `${x.hits ?? ''}${x.hits != null ? ' trafień na 5 pytań finału' : 'Najwięcej punktów w finale'}${x.list?.length ? ': ' + x.list.map(q).join(', ') : ''}`;
  const mvpWhy = x.rounds != null ? `${x.rounds} pkt w rundach + ${x.fin} pkt w finale (bez mnożników) · ${x.hits} trafień${x.tops ? ` · ${x.tops}× odpowiedź nr 1` : ''}` : 'Najwięcej punktów w rundach i finale';
  setText('award-why', show === 'gp' ? gpWhy : show === 'mvp' ? mvpWhy : sp.why);
  setText('award-desc', show === 'special' ? sp.desc || '' : '');
  renderFull(v, false);
  // Jan 26.12: napięcie – najpierw kategoria i za co, twarz i imię zwycięzcy dopiero przy ogłoszeniu
  if (hidden) {
    $('award-face').innerHTML = '<div class="ab-mystery" aria-hidden="true"><span>?</span></div>';
    setText('award-name', 'A zwycięzcą jest…');
    setText('award-team', '');
    clearInterval(postTimer); stopPostLayer(); $('award-post').hidden = true; el.classList.remove('has-post');
    el.classList.add('suspense'); el.classList.remove('reveal');
    drumroll(true);
    el.hidden = false;
    el.classList.remove('in'); void el.offsetWidth; el.classList.add('in');
    return;
  }
  $('award-face').innerHTML = faceHtml(p);
  setText('award-name', x.name);
  setText('award-team', teamName(v, x.team));
  el.classList.remove('suspense');
  drumroll(false);
  if (wasSuspense) {
    if (view?.sfx !== false) playSfx('crash', 0.7);
    if (!document.body.classList.contains('lite')) setTimeout(() => confetti($('award-cf'), { duration: 5000 }), 150);
  }
  // po ogłoszeniu najpierw chwila na twarz i imię, dopiero potem post z wygenerowanym zdjęciem
  if (show !== 'special' && wasSuspense) {
    clearInterval(postTimer); stopPostLayer(); $('award-post').hidden = true; el.classList.remove('has-post');
    const k = key;
    setTimeout(() => { if (awardKey === k) renderPost(v, show); }, 3000);
  } else if (show !== 'special') renderPost(v, show); else { clearInterval(postTimer); stopPostLayer(); $('award-post').hidden = true; el.classList.remove('has-post'); }
  el.hidden = false;
  if (wasSuspense) { el.classList.remove('reveal'); void el.offsetWidth; el.classList.add('reveal'); }
  else { el.classList.remove('in'); void el.offsetWidth; el.classList.add('in'); }
  stopAwardFw = fireworks($('award-fw'));
}

// ——— Plansza końcowa: zwycięska drużyna (awatar, uczestnicy), fajerwerki, „Graj dalej” ———
let endTimer = null, endKey = '', stopFireworks = null;
function renderFinRules(v) {
  const f = v.finale;
  const on = !!(f && f.mode === 'teams' && f.phase === 'play' && !f.timer && !f.answered && v.game.status === 'finale' && (f.progress || []).every((p) => !p.n && !p.done));
  const el = $('fin-rules');
  if (el.hidden === !on) return;
  el.hidden = !on;
  if (!on) return;
  setText('fr-a', teamName(v, 'A')); setText('fr-b', teamName(v, 'B'));
  setText('fr-sec', `${f.seconds || 35} sekund`);
}
function renderEndcard(v) {
  const el = $('endcard');
  const fin = v.game.status === 'finished';
  const key = fin ? `${v.teams.map((t) => t.score).join(':')}:${v.finale?.total ?? ''}:${v.finale?.awardShow ?? ''}` : '';
  if (!fin) { clearTimeout(endTimer); endTimer = null; endKey = ''; el.hidden = true; stopFireworks?.(); stopFireworks = null; renderAwardBoard(v, null); return; }
  // Finał drużynowy: najpierw osobne plansze Grand Prix i MVP, plansza końcowa dopiero po nich.
  const awShow = v.finale?.mode === 'teams' && v.finale.awards ? v.finale.awardShow : 'done';
  renderAwardBoard(v, ['trophy', 'gp', 'mvp', 'team', 'special', 'stats', 'cover'].includes(awShow) ? awShow : null);
  if (awShow !== 'done') { clearTimeout(endTimer); endTimer = null; endKey = ''; el.hidden = true; return; }
  if (key === endKey) return;
  endKey = key;
  clearTimeout(endTimer);
  // Najpierw chwila na wynik finału na tablicy, potem plansza końcowa.
  endTimer = setTimeout(() => {
    const w = v.game.winner;
    const team = v.teams.find((t) => t.id === w);
    const av = $('endcard-av');
    av.hidden = !w;
    if (w) av.src = `../assets/images/druzyny/${w === 'A' ? 'melo' : 'pluto'}.webp`;
    $('endcard-title').textContent = team ? fixTeamPhrase(`Wygrywa drużyna ${team.name}!`) : 'Remis! Wszyscy wygrywają!';
    const [A, B] = v.teams;
    const f = v.finale;
    $('endcard-sub').textContent = `${A.name} ${A.score} : ${B.score} ${B.name}` + (f && f.phase === 'done' ? (f.won ? ` · finał wygrany: ${f.total} pkt!` : ` · finał: ${f.total} pkt`) : '');
    const ppl = (v.players || []).filter((p) => !w || p.team === w);
    $('endcard-team').innerHTML = ppl.map((p) => `<li style="--tc: var(--team-${String(p.team || 'a').toLowerCase()})">${faceHtml(p)}<span>${esc(p.name)}</span></li>`).join('');
    $('endcard-team').classList.toggle('many', ppl.length > 5);
    // Finał drużynowy: wynik finału, Grand Prix i MVP z awatarami
    const aw = f?.mode === 'teams' ? f.awards : null;
    if (f?.mode === 'teams') $('endcard-sub').textContent = `Finał: ${A.name} ${f.totals.A} : ${f.totals.B} ${B.name}`;
    $('endcard-awards').hidden = true; // nagrody mają własne plansze (Jan 26.12)
    if (aw) $('endcard-sub').textContent += ` · 🏆 Grand Prix: ${aw.gp.name} · ⭐ MVP: ${aw.mvp.name}`;
    el.style.setProperty('--tc', `var(--team-${String(w || 'a').toLowerCase()})`);
    el.hidden = false;
    stopFireworks?.();
    stopFireworks = fireworks($('fireworks'));
    $('btn-again').focus({ preventScroll: true });
  }, v.finale?.mode === 'teams' && v.finale.awards ? 1200 : v.finale ? 7000 : 2500);
}
$('btn-end-card').addEventListener('click', () => exitToMenu()); // Jan: po grze także „Zakończ grę”
$('btn-again').addEventListener('click', () => {
  $('endcard').hidden = true; stopFireworks?.(); stopFireworks = null;
  hub.send({ t: 'cmd', c: 'rematch' });
  toast('Gramy dalej – te same składy, kapitanami najlepsi', 'ok');
});
$('btn-newteams').addEventListener('click', () => {
  $('endcard').hidden = true; stopFireworks?.(); stopFireworks = null;
  hub.send({ t: 'cmd', c: 'again' });
  toast('Nowa gra – losujemy składy od nowa', 'ok');
});

function renderSummary(v) {
  const [A, B] = v.teams;
  const w = v.game.winner;
  $('summary-title').textContent = w ? fixTeamPhrase(`Wygrywa drużyna ${teamName(v, w)}!`) : 'Remis! Wszyscy wygrywają!';
  $('summary').classList.toggle('draw', !w);
  $('summary-scores').innerHTML = [A, B].map((t) => `<div class="${w === t.id ? 'win' : ''}" style="--tc: var(--team-${t.id.toLowerCase()})"><span>${teamSign(t.name)}${esc(t.name)}</span><b class="sr">${t.score}</b><canvas aria-hidden="true"></canvas></div>`).join('');
  $('summary-scores').querySelectorAll('canvas').forEach((c, i) => { const n = new LedNumber(c); n.set(0); n.set([A, B][i].score); });
  const stats = v.stats || {};
  const items = v.players
    .map((p) => ({ p, s: stats[p.id] || { hits: 0, points: 0 } }))
    .filter((x) => x.s.hits > 0)
    .sort((a, b) => b.s.points - a.s.points)
    .slice(0, 3)
    .map((x) => `<li>${faceHtml(x.p)}<span><b>${esc(x.p.name)}</b>${x.s.points} pkt</span></li>`);
  $('summary-stats').innerHTML = items.join('');
}

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }

// ——— Efekty ———
function playEvents(events, v) {
  const sfxOn = v.sfx !== false;
  for (const ev of events) {
    switch (ev.type) {
      case 'hit': if (sfxOn) playSfx(ev.top ? 'top' : 'hit'); flash('gold'); lights.play('hit', 1900); karol.react('happy'); flyPoints(); break;
      case 'strike': lights.play('miss', 1100); karol.react('sad'); showX(ev.strikes); if (sfxOn) playSfx('miss'); flash('red'); break;
      case 'faceoffMiss': case 'stealFail': lights.play('miss', 1100); karol.react('sad'); showX(1); if (sfxOn) playSfx('miss'); flash('red'); break;
      case 'stealChance': if (sfxOn) setTimeout(() => playSfx('steal'), 900); break;
      case 'control': if (sfxOn) playSfx('switch'); break;
      case 'roundStart': if (sfxOn) playSfx('round'); break;
      case 'finaleAward': if ((ev.show === 'gp' || ev.show === 'mvp' || ev.show === 'special') && !v.finale?.awardHidden) { lights.play('win', 2400); karol.react('happy', 1600); flash('gold'); } break;
      case 'finaleTReveal': lights.play(ev.points ? 'hit' : 'miss', 1100); karol.react(ev.points ? 'happy' : 'sad', 1300); if (sfxOn) playSfx(ev.points ? 'hit' : 'miss'); if (ev.points) flash('gold'); break;
      case 'revealRest': case 'revealFree': if (sfxOn) playSfx('reveal'); break;
      case 'roundEnd': if (ev.team && ev.points && sfxOn) setTimeout(() => playSfx('bells'), 600); break;
      case 'gameEnd': lights.play('win', 9000); karol.react('happy', 9000); if (sfxOn) playSfx('win'); confetti($('confetti')); break;
      case 'finaleStart': if (sfxOn) playSfx('round'); break;
      case 'finaleSecond': if (sfxOn) playSfx('switch'); break;
      case 'finaleDuplicate': if (sfxOn) playSfx('buzzer'); flash('red'); break;
      case 'finaleReveal': lights.play(ev.points ? 'hit' : 'miss', 1100); karol.react(ev.points ? 'happy' : 'sad', 1300); if (sfxOn) playSfx(ev.points ? 'hit' : 'miss'); flash(ev.points ? 'gold' : 'red'); break;
      case 'finaleEnd': if (ev.won) { lights.play('win', 9000); karol.react('happy', 9000); if (sfxOn) playSfx('win'); confetti($('confetti')); } else if (sfxOn) playSfx('bells'); break;
      default: break;
    }
  }
}

function showX(n) {
  const el = $('big-x');
  el.innerHTML = Array.from({ length: Math.min(3, n) }, (_, i) => `<img src="${SHOW}x.webp" alt="" style="--i: ${i}">`).join('');
  stage.classList.remove('shake'); void stage.offsetWidth; stage.classList.add('shake');
  setTimeout(() => { el.innerHTML = ''; stage.classList.remove('shake'); }, 1500);
}
function flash(color) {
  const el = $('flash');
  el.className = 'flash';
  void el.offsetWidth;
  el.className = 'flash ' + color;
}

// ——— Prowadzący ———
function showLine(line) {
  const t = $('host-text');
  const shown = stripTags(line.text);
  t.textContent = shown;
  t.classList.toggle('short', shown.length <= 70);
  t.classList.toggle('long', shown.length > 150 && shown.length <= 240);
  t.classList.toggle('xlong', shown.length > 240);
  const b = $('host-bubble');
  b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
}

function setSpeaking(on) { $('host').classList.toggle('speaking', on); karol.speak(on); }

function say(line, voice = {}, force = false) {
  if (!line?.text) return;
  if (!force && lastLine && lastLine.id === line.id && lastLine.at === line.at) return;
  lastLine = line;
  showSpotlight(line);
  // Wywołanie pary do pojedynku: krótka wstawka; milknie, zanim Karol zacznie czytać pytanie.
  if (line.players?.length === 2 && view?.game?.status === 'playing') music.sting('pojedynek');
  else if (line.reveal === 'question' || line.players?.length !== 2) music.endSting();
  // Pytanie pojawia się na ekranie (także w dymku) dopiero, gdy Karol skończy je czytać.
  const reveal = line.reveal === 'question';
  const cut = reveal ? line.text.search(/Pytanie:/) : -1;
  showLine(cut >= 0 ? { ...line, text: line.text.slice(0, cut) + 'Pytanie: …' } : line);
  if (reveal) { stage.classList.add('q-hidden'); syncLights(); }
  hushed = false;
  const done = () => { if (reveal) { stage.classList.remove('q-hidden'); syncLights(); if (cut >= 0) showLine(line); } };
  if (muted || mute.voice || voice?.muted || !started) { done(); if (reveal) hub.send({ t: 'speech', state: 'end', reveal }); return; }
  // Finał: pytania czytane szybciej (to samo nagranie, odtwarzane o połowę szybciej, wysokość głosu bez zmian – bez nowych nagrań).
  const finQ = view?.game?.status === 'finale' && /^fq-/.test(line.id || '');
  const opts = {
    rate: (voice?.rate ?? 1) * (finQ ? 1.5 : 1),
    volume: voice?.volume ?? 1,
    onStart: () => { setSpeaking(true); music.duck(true); hub.send({ t: 'speech', state: 'start' }); },
    onEnd: () => {
      setSpeaking(false); music.duck(false);
      if (hushed) { hushed = false; hub.send({ t: 'speech', state: 'end' }); return; } // przerwane przez „Znam!” – pytanie dalej zakryte
      done(); hub.send({ t: 'speech', state: 'end', reveal });
    },
  };
  const device = () => speak(stripTags(line.text), opts);
  if (voice?.ai === false) { device(); return; }
  stopDeviceSpeech();
  // Kawałek, którego lektor AI nie dostarczy, czyta syntezator urządzenia.
  aiVoice.speak(line.text, { ...opts, fallback: (t) => speak(stripTags(t), { rate: opts.rate, volume: opts.volume }) })
    .then((ok) => { hub.send({ t: 'ttsInfo', last: aiVoice.last }); if (!ok && lastLine === line) device(); })
    .catch(() => { if (lastLine === line) device(); });
}

if (view) render(null, view);

// Słabszy telewizor: jeśli obraz nie nadąża, zatrzymujemy ruchome ozdoby (snopy świateł, cień Karola), gra zostaje płynna.
function watchFps() {
  let slow = 0;
  const measure = () => {
    if (document.hidden) { setTimeout(measure, 5000); return; }
    let n = 0;
    const t0 = performance.now();
    const tick = (t) => {
      n++;
      if (t - t0 < 2000) { requestAnimationFrame(tick); return; }
      slow = n / 2 < 40 ? slow + 1 : 0;
      if (slow >= 2) document.body.classList.add('lite'); else setTimeout(measure, slow ? 1000 : 15000);
    };
    requestAnimationFrame(tick);
  };
  setTimeout(measure, 4000);
}
watchFps();

// ——— Wersja strony: numer w ustawieniach, a nowa wersja wczytuje się sama między grami (poczekalnia, koniec gry) ———
let myVersion = null;
async function fetchVersion() {
  try { const r = await fetch(new URL('../version.json', location.href).href + '?t=' + Date.now(), { cache: 'no-store' }); return r.ok ? (await r.json()).v : null; } catch { return null; }
}
fetchVersion().then((v) => { myVersion = v; $('set-version').textContent = (v ? `Wersja: ${v}` : 'Wersja: lokalna') + ` · ${(navigator.userAgent.match(/(Tizen [\d.]+|Chrome\/\d+|SamsungBrowser\/[\d.]+)/g) || []).join(' ')}${liteForced ? ' · tryb lekki' : ''}`; });
if (crashedBefore) {
  const n = document.createElement('div');
  n.className = 'crash-note';
  n.textContent = `Poprzednio przeglądarka telewizora przerwała stronę (etap: ${lastCrumb.stage}). Włączyłem tryb lekki: bez animacji i pełnego ekranu.`;
  document.body.appendChild(n);
  setTimeout(() => n.remove(), 15000);
}
setInterval(async () => {
  if (!myVersion || document.hidden) return;
  const v = await fetchVersion();
  const st = view?.game?.status;
  const between = !view || st === 'setup' || st === 'finished';
  if (v && v !== myVersion && between && !drawAnim) { $('set-version').textContent = `Wczytuję nową wersję ${v}…`; location.reload(); }
}, 90000);
