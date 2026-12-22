// Ekran TV: wyświetla stan otrzymany z panelu prowadzącego, odtwarza efekty i czyta kwestie.
import { Hub, PeerLink, webrtcSupported } from './net/link.js';
import { RelayLink, makeRoomCode, parseRoomCode, brokers, relaySupported } from './net/relay.js';
import { qrSvg, scanQr, extractCode } from './ui/qr.js';
import { playSfx, speak, stopSpeaking as stopDeviceSpeech, ttsStatus, onVoicesReady, audioContext } from './ui/audio.js';
import { AiVoice } from './net/tts.js';
import { stripTags } from './core/stock.js';
import { music } from './ui/music.js';
import { load, save, remove, KEYS, saveGame } from './core/storage.js';
import { startSnow, confetti } from './ui/effects.js';
import { toast } from './ui/dom.js';
import { requirePin, PIN_HASH } from './ui/gate.js';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
let view = load(KEYS.tvCache);
let started = false;
// Lektor AI (głos Karola z pośrednika); gdy zawiedzie – syntezator urządzenia.
const aiVoice = new AiVoice(() => ({ on: view?.voice?.ai !== false, url: view?.voice?.aiUrl || '', quality: view?.voice?.quality || 'best' }));
function stopSpeaking() { aiVoice.stop(); stopDeviceSpeech(); music.duck(false); }
/** Muzyka w tle według ustawień z panelu (gra dopiero po „Rozpocznij” – wymóg przeglądarek). */
function syncMusic(v) {
  const m = v?.music || {};
  if (!started || muted || m.on === false) { music.stop(); return; }
  // Utwory Jana: czołówka w poczekalni, przy losowaniu i powitaniu, podkład pod pytania w rundach, osobny w finale, fanfara przy wygranej.
  const st = v?.game?.status;
  music.setTrack(st === 'setup' || st === 'intro' ? 'czolowka' : st === 'playing' || st === 'roundEnd' ? 'tlo' : st === 'finale' ? 'final' : st === 'finished' ? 'wygrana' : null);
  music.setVolume(m.volume ?? 0.35);
  music.start();
}
let muted = false;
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
function ensureBrain() {
  if (brain || !karolAwake() || load(STOP_KEY)) return;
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
  el.innerHTML = `${photos[m.pid] ? `<img src="${photos[m.pid]}" alt="">` : '💬'} <span>${esc(m.name)}: <b>„${esc(m.text)}”</b></span>`;
  el.style.setProperty('--tc', `var(--team-${String(m.team || 'a').toLowerCase()})`);
  el.hidden = false;
  clearTimeout(showBuzz.t);
  showBuzz.t = setTimeout(() => { el.hidden = true; }, 3500);
}
function showBuzz(m) {
  const el = $('buzz-banner');
  el.classList.remove('said');
  el.innerHTML = `${photos[m.pid] ? `<img src="${photos[m.pid]}" alt="">` : '🔔'} <span>Pierwsza ręka: <b>${esc(m.name)}</b></span>`;
  el.style.setProperty('--tc', `var(--team-${String(m.team || 'a').toLowerCase()})`);
  el.hidden = false;
  if (view?.sfx !== false) playSfx('switch');
  clearTimeout(showBuzz.t);
  showBuzz.t = setTimeout(() => { el.hidden = true; }, 3500);
}

startSnow($('snow'));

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
  requestFullscreen();
  if (karolAwake()) ensureBrain();
  else ensureRelay(); // grę prowadzi telefon – wznawiamy jego połączenie
});

function requestFullscreen() {
  const el = document.documentElement;
  if (!document.fullscreenElement && el.requestFullscreen) el.requestFullscreen().catch(() => {});
}
document.addEventListener('fullscreenchange', () => document.body.classList.toggle('fullscreen', !!document.fullscreenElement));
$('btn-fs').addEventListener('click', () => (document.fullscreenElement ? document.exitFullscreen() : requestFullscreen()));

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea') || document.documentElement.classList.contains('locked')) return;
  if (e.key === 'f' || e.key === 'F') $('btn-fs').click();
  if (e.key === 'p' || e.key === 'P' || e.key === 'ContextMenu') openSettings();
  if (e.key === ' ' && started && $('settings-overlay').hidden && $('pair-overlay').hidden) { e.preventDefault(); hub.send({ t: 'cmd', c: 'pause' }); }
  if (e.key === 'Enter' && started && view?.game?.status === 'setup' && $('settings-overlay').hidden && $('pair-overlay').hidden && document.activeElement === document.body) hub.send({ t: 'cmd', c: 'start' });
  if (e.key === 'm' || e.key === 'M') { muted = !muted; if (muted) stopSpeaking(); syncMusic(view); toast(muted ? 'Głos wyciszony na tym ekranie' : 'Głos włączony'); }
  if (e.key === 'Escape') {
    const open = !$('settings-overlay').hidden || !$('pair-overlay').hidden;
    closePairing(); closeSettings();
    if (!open && started && $('stop-overlay').hidden) emergencyStop();
  }
});

// Ustawienia → zamknięcie gry: koniec u wszystkich i powrót do menu głównego (po powrocie – czysta poczekalnia).
let exitArmed = 0;
$('set-exit').addEventListener('click', () => {
  if (Date.now() - exitArmed > 4000) { exitArmed = Date.now(); $('set-exit').textContent = '🏠 Na pewno? Naciśnij jeszcze raz'; return; }
  hub.send({ t: 'cmd', c: 'newgame' });
  muted = true;
  stopSpeaking();
  music.stop();
  setTimeout(() => { stopBrain(); location.href = new URL('../', location.href).href; }, 900);
});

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
  $('stop-worker').textContent = ok ? '✅ Pośrednik zablokowany: żadnych wywołań AI i lektora (do wznowienia albo przez 6 godzin).' : '⚠ Nie udało się połączyć z pośrednikiem – gra i tak jest zatrzymana na tym ekranie.';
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
  $('set-mute').textContent = muted ? '🔊 Włącz głos i muzykę' : '🔇 Wycisz głos i muzykę';
  $('set-sleep-info').hidden = karolAwake();
  setTimeout(() => $('btn-close-settings').focus(), 50);
}
function closeSettings() { $('settings-overlay').hidden = true; }
$('btn-pair').addEventListener('click', openSettings);
$('btn-close-settings').addEventListener('click', closeSettings);
$('set-fs').addEventListener('click', () => $('btn-fs').click());
$('set-pause').addEventListener('click', () => { hub.send({ t: 'cmd', c: 'pause' }); closeSettings(); });
$('set-mute').addEventListener('click', () => {
  muted = !muted;
  if (muted) stopSpeaking();
  syncMusic(view);
  openSettings();
});
let newGameArmed = 0;
// Szybkie przyciski na TV: „Od nowa” (ci sami gracze) i „Zakończ grę” (czysta poczekalnia). Drugie naciśnięcie potwierdza.
const armed = {};
function confirmPress(id, label, fn) {
  $(id).addEventListener('click', () => {
    if (Date.now() - (armed[id] || 0) > 4000) {
      armed[id] = Date.now();
      $(id).textContent = 'Na pewno? Jeszcze raz';
      setTimeout(() => { if (Date.now() - armed[id] >= 3900) $(id).textContent = label; }, 4000);
      return;
    }
    armed[id] = 0;
    $(id).textContent = label;
    fn();
  });
}
confirmPress('btn-restart', '↺ Od nowa', () => hub.send({ t: 'cmd', c: 'restart' }));
confirmPress('btn-end', '■ Zakończ grę', () => hub.send({ t: 'cmd', c: 'newgame' }));

$('set-newgame').addEventListener('click', () => {
  if (Date.now() - newGameArmed > 4000) { newGameArmed = Date.now(); $('set-newgame').textContent = '🔄 Na pewno? Naciśnij jeszcze raz'; return; }
  newGameArmed = 0;
  $('set-newgame').textContent = '🔄 Nowa gra';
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
  if (!people.length || !['playing', 'finale', 'roundEnd'].includes(st)) { el.hidden = true; el.replaceChildren(); return; }
  el.innerHTML = people.map((p) => `<figure style="--tc: var(--team-${String(p.team || 'a').toLowerCase()})">${photos[p.id] ? `<img src="${photos[p.id]}" alt="">` : `<span class="ini">${esc((p.name || '?').trim().charAt(0).toUpperCase())}</span>`}<figcaption>${esc(p.name)}</figcaption></figure>`).join(people.length === 2 ? '<b class="vs">VS</b>' : '');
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
hub.on('message', (msg) => {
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

function render(prev, v) {
  const r = v.round;
  const g = v.game;
  const mode = v.finale && (g.status === 'finale' || g.status === 'finished') ? 'finale' : g.status === 'finished' ? 'summary' : r && (g.status === 'playing' || g.status === 'roundEnd') ? 'board' : 'splash';
  stage.className = 'stage mode-' + mode + (stage.classList.contains('q-hidden') ? ' q-hidden' : '');
  const pregame = mode === 'splash' && ['setup', 'intro'].includes(g.status);
  document.body.classList.toggle('boardview', mode === 'board'); // plansza na scenie (tło od Jana)
  document.body.classList.toggle('pregame', pregame); // poczekalnia i powitanie: scena zamiast paska drużyn
  document.body.classList.toggle('host-quiet', pregame && !v.host); // po zakończeniu gry stara kwestia Karola znika
  if (!v.host && prev?.host) { $('host-text').textContent = ''; }

  v.teams.forEach((t) => {
    setText(`team${t.id}-name`, t.name);
    const sc = $(`team${t.id}-score`);
    if (sc.textContent !== String(t.score)) {
      sc.textContent = t.score;
      if (prev) { sc.classList.remove('bump'); void sc.offsetWidth; sc.classList.add('bump'); }
    }
    const el = document.querySelector(`.team[data-team="${t.id}"]`);
    const active = r && r.phase !== 'done' && r.controlling === t.id && r.phase !== 'steal';
    const stealing = r && r.phase === 'steal' && r.controlling !== t.id;
    el.classList.toggle('active', !!active);
    el.classList.toggle('stealing', !!stealing);
    setText(`team${t.id}-player`, r && r.phase !== 'done' ? (r.current?.[t.id] || '') : '');
    const strikes = mode !== 'finale' && r && r.controlling === t.id ? r.strikes : 0;
    $(`team${t.id}-strikes`).querySelectorAll('i').forEach((x, i) => x.classList.toggle('on', i < strikes));
  });

  const label = $('round-label');
  if (mode === 'finale') label.textContent = 'FINAŁ';
  else if (g.status === 'finished') label.textContent = 'Koniec gry';
  else if (r && g.roundIndex >= 0) label.textContent = g.tiebreak ? `Dogrywka · ×${r.multiplier}` : `Pytanie ${g.roundIndex + 1}${r.multiplier > 1 ? ` · ×${r.multiplier}` : ''}`;
  else label.textContent = g.status === 'intro' ? 'Poznajmy się!' : 'Familiada Świąteczna';
  label.classList.toggle('final', mode === 'finale' || ((!!g.final || !!g.tiebreak) && g.status !== 'finished'));
  setText('bank', r && g.status !== 'finished' && mode !== 'finale' ? r.bank : 0);
  setText('phase', mode === 'finale' ? '' : phaseText(v));

  if (r) {
    setText('category', categoryName(r.category));
    setText('question-text', r.question);
    renderBoard(prev?.round, r);
  }

  if (mode === 'finale') renderFinale(prev?.finale, v.finale);
  else stopClock();
  if (mode === 'splash') renderSplash(v);
  if (mode === 'summary') renderSummary(v);
  $('pause').hidden = !g.paused;

  if (v.host && (!prev || prev.host?.id !== v.host.id || prev.host?.at !== v.host.at)) showLine(v.host);
}

const CATS = { swieta: 'Święta', rodzina: 'Rodzina', jedzenie: 'Jedzenie', szkola: 'Szkoła', zwierzeta: 'Zwierzęta', podroze: 'Podróże i przyroda', kultura: 'Kultura', sport: 'Sport i rozrywka' };
const categoryName = (c) => CATS[c] || '';

function teamName(v, id) { return v.teams.find((t) => t.id === id)?.name || ''; }

function phaseText(v) {
  const r = v.round;
  if (!r || v.game.status === 'finished') return '';
  if (r.phase === 'faceoff') return 'Pojedynek o przejęcie pytania';
  if (r.phase === 'play') return `Odpowiada: ${teamName(v, r.controlling)}`;
  if (r.phase === 'steal') return `Drużyna ${teamName(v, r.controlling === 'A' ? 'B' : 'A')} może przejąć pulę!`;
  if (r.phase === 'done') return r.awardedTo ? `Drużyna ${teamName(v, r.awardedTo)} zdobywa ${r.awarded} pkt` : 'Runda zakończona';
  return '';
}

function renderBoard(prevRound, r) {
  const board = $('board');
  const sameQuestion = prevRound && prevRound.question === r.question && board.children.length === r.answers.length;
  if (!sameQuestion) {
    board.replaceChildren(...r.answers.map((a) => {
      const li = document.createElement('li');
      li.className = 'slot';
      li.innerHTML = `<div class="tile"><div class="face front"><span class="num">${a.n}</span><span class="dots"></span></div><div class="face back"><span class="num">${a.n}</span><span class="txt"></span><span class="pts"></span></div></div>`;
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
  });
}

// ——— Losowanie drużyn: duże zdjęcie gracza na środku, potem przelatuje do swojej drużyny ———
let drawAnim = null;
function startDrawAnimation(order, v) {
  if (drawAnim) { clearTimeout(drawAnim.timer); drawAnim.fly?.remove(); }
  const sfxOn = v.sfx !== false;
  const people = new Map(v.players.map((p) => [p.id, p]));
  const el = $('splash-teams');
  el.innerHTML = v.teams.map((t) => `<div class="st" style="--tc: var(--team-${t.id.toLowerCase()})"><h3>${esc(t.name)}</h3><div class="draw-list" data-team="${t.id}"></div></div>`).join('');
  $('splash-sub').textContent = '🎲 Losujemy drużyny…';
  el.classList.add('drawing');
  $('join-box').hidden = true;
  let i = 0;
  drawAnim = { timer: null, fly: null };
  const face = (p) => (photos[p?.id] ? `<img src="${photos[p.id]}" alt="">` : `<span class="ini">${esc((p?.name || '?').trim().charAt(0).toUpperCase())}</span>`);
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
    fly.innerHTML = `${face(p)}<figcaption>${esc(p?.name || '')}</figcaption>`;
    stage.appendChild(fly);
    drawAnim.fly = fly;
    if (sfxOn) playSfx('tick');
    // chwila na środku, potem lot do kolumny drużyny
    drawAnim.timer = setTimeout(() => {
      if (!drawAnim) return;
      const from = (fly.querySelector('img, .ini') || fly).getBoundingClientRect();
      const slot = document.createElement('div');
      slot.className = 'drop pending';
      slot.innerHTML = `${photos[p?.id] ? `<img class="ph" src="${photos[p.id]}" alt="">` : ''}${esc(p?.name || '')}`;
      list?.appendChild(slot);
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
  if (drawAnim) return;
  const sub = $('splash-sub');
  sub.textContent = v.game.status === 'intro' ? 'Poznajmy naszych zawodników!' : v.game.status === 'setup' ? (karolAwake() ? 'Gdy wszyscy dołączą, ktoś naciska „Zaczynamy” na telefonie.' : 'Czekamy na prowadzącego…') : 'Za chwilę kolejne pytanie…';
  const now = v.host?.player || null;
  const lobby = ['setup', 'intro'].includes(v.game.status) && !v.players.some((p) => p.team);
  const lobbyOn = lobby && !$('join-box').hidden;
  $('splash').classList.toggle('lobby', lobbyOn);
  const miss = Math.max(0, MIN_PLAYERS - v.players.length);
  if (v.game.status === 'setup' && karolAwake() && miss) sub.textContent = `Gramy od ${MIN_PLAYERS} osób – brakuje jeszcze ${miss}. Zeskanujcie kod!`;
  const card = (p) => `<figure class="pcard${p.id === now ? ' now' : ''}">${photos[p.id] ? `<img src="${photos[p.id]}" alt="">` : `<span class="ini">${esc((p.name || '?').trim().charAt(0).toUpperCase())}</span>`}<figcaption>${esc(p.name)}</figcaption></figure>`;
  const teams = lobby ? `<div class="st lobby-list" style="--tc: var(--gold-300)"><h3>Dołączyli: ${v.players.length}${miss && v.game.status === 'setup' ? ` <small>/ min. ${MIN_PLAYERS}</small>` : ''}</h3>${v.players.map(card).join('') || '<div class="muted">jeszcze nikt</div>'}</div>` : v.teams.map((t) => {
    const names = v.players.filter((p) => p.team === t.id);
    return `<div class="st" style="--tc: var(--team-${t.id.toLowerCase()})"><h3>${esc(t.name)}</h3>${names.map((p) => `<div class="${p.id === now ? 'now' : ''}">${photos[p.id] ? `<img class="ph" src="${photos[p.id]}" alt="">` : ''}${esc(p.name)}</div>`).join('') || '<div class="muted">—</div>'}</div>`;
  }).join('');
  const el = $('splash-teams');
  if (el.innerHTML !== teams) el.innerHTML = teams;
}

// ——— Finał ———
let clock = null;
let clockId = null;
function stopClock() { clearInterval(clock); clock = null; clockId = null; $('fin-clock').textContent = ''; $('fin-clock').classList.remove('low'); }
function startClock(t, sfxOn) {
  stopClock();
  clockId = t.id;
  const end = Date.now() + t.seconds * 1000;
  let last = null;
  const tick = () => {
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    if (left !== last) {
      last = left;
      $('fin-clock').textContent = left;
      $('fin-clock').classList.toggle('low', left <= 5);
      if (sfxOn && left > 0 && left <= 5) playSfx('tick', 0.6);
      if (left === 0) { if (sfxOn) playSfx('timeup'); clearInterval(clock); clock = null; }
    }
  };
  tick();
  clock = setInterval(tick, 200);
}

function renderFinale(prevF, f) {
  $('fin-name1').textContent = f.names[0] || '';
  $('fin-name2').textContent = f.phase === 'p1' ? '' : (f.names[1] || '');
  if (f.timer && f.timer.id !== clockId && started) startClock(f.timer, view?.sfx !== false);
  if (!f.timer && clockId !== null) stopClock();
  const board = $('fin-board');
  if (board.children.length !== f.rows.length) {
    board.replaceChildren(...f.rows.map(() => {
      const li = document.createElement('li');
      li.innerHTML = '<span class="ft a"></span><span class="fp a"></span><span class="fp b"></span><span class="ft b"></span>';
      return li;
    }));
  }
  f.rows.forEach((row, i) => {
    const li = board.children[i];
    const put = (cell, side) => {
      const t = li.querySelector('.ft.' + side);
      const p = li.querySelector('.fp.' + side);
      const shown = cell && cell.text != null;
      const nt = shown ? cell.text : cell?.filled ? '■■■■■■' : '';
      const np = shown ? String(cell.points) : cell?.filled ? '■■' : '';
      if (t.textContent !== nt) {
        t.textContent = nt; p.textContent = np;
        if (shown) { li.classList.remove('just'); void li.offsetWidth; li.classList.add('just'); }
      }
      t.classList.toggle('hidden', !shown && !!cell);
      p.classList.toggle('zero', shown && !cell.points);
    };
    put(row.p1, 'a');
    put(row.p2, 'b');
  });
  setText('fin-sum', f.total);
  setText('fin-target', f.target);
  $('fin-result').textContent = f.phase === 'done' ? (f.won ? `🏆 ${teamName(view, f.team)} wygrywa finał!` : `Zabrakło ${Math.max(0, f.target - f.total)} pkt`) : '';
  $('fin-result').className = 'fin-result ' + (f.phase === 'done' ? (f.won ? 'win' : 'lose') : '');
}

function renderSummary(v) {
  const [A, B] = v.teams;
  const w = v.game.winner;
  $('summary-title').textContent = w ? `Wygrywa: ${teamName(v, w)}!` : 'Remis! Wszyscy wygrywają!';
  $('summary-scores').innerHTML = [A, B].map((t) => `<div class="${w === t.id ? 'win' : ''}">${esc(t.name)}<b>${t.score}</b></div>`).join('');
  const stats = v.stats || {};
  const items = v.players
    .map((p) => ({ p, s: stats[p.id] || { hits: 0, points: 0 } }))
    .filter((x) => x.s.hits > 0)
    .sort((a, b) => b.s.points - a.s.points)
    .slice(0, 6)
    .map((x, i) => `<li>${i === 0 ? '⭐ ' : ''}${esc(x.p.name)}: ${x.s.hits} traf. · ${x.s.points} pkt</li>`);
  $('summary-stats').innerHTML = items.join('');
}

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }

// ——— Efekty ———
function playEvents(events, v) {
  const sfxOn = v.sfx !== false;
  for (const ev of events) {
    switch (ev.type) {
      case 'hit': if (sfxOn) playSfx(ev.top ? 'top' : 'hit'); flash('gold'); break;
      case 'strike': showX(ev.strikes); if (sfxOn) playSfx('miss'); flash('red'); break;
      case 'faceoffMiss': case 'stealFail': showX(1); if (sfxOn) playSfx('miss'); flash('red'); break;
      case 'stealChance': if (sfxOn) setTimeout(() => playSfx('steal'), 900); break;
      case 'control': if (sfxOn) playSfx('switch'); break;
      case 'roundStart': if (sfxOn) playSfx('round'); break;
      case 'revealRest': case 'revealFree': if (sfxOn) playSfx('reveal'); break;
      case 'roundEnd': if (ev.team && ev.points && sfxOn) setTimeout(() => playSfx('bells'), 600); break;
      case 'gameEnd': if (sfxOn) playSfx('win'); confetti($('confetti')); break;
      case 'finaleStart': if (sfxOn) playSfx('round'); break;
      case 'finaleSecond': if (sfxOn) playSfx('switch'); break;
      case 'finaleDuplicate': if (sfxOn) playSfx('buzzer'); flash('red'); break;
      case 'finaleReveal': if (sfxOn) playSfx(ev.points ? 'hit' : 'miss'); flash(ev.points ? 'gold' : 'red'); break;
      case 'finaleEnd': if (ev.won) { if (sfxOn) playSfx('win'); confetti($('confetti')); } else if (sfxOn) playSfx('bells'); break;
      default: break;
    }
  }
}

function showX(n) {
  const el = $('big-x');
  el.innerHTML = Array.from({ length: Math.min(3, n) }, () => '<span>✕</span>').join('');
  setTimeout(() => { el.innerHTML = ''; }, 1200);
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
  t.classList.toggle('long', shown.length > 160 && shown.length <= 260);
  t.classList.toggle('xlong', shown.length > 260);
  const b = $('host-bubble');
  b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
}

function setSpeaking(on) { $('host').classList.toggle('speaking', on); }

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
  if (reveal) stage.classList.add('q-hidden');
  hushed = false;
  const done = () => { if (reveal) { stage.classList.remove('q-hidden'); if (cut >= 0) showLine(line); } };
  if (muted || voice?.muted || !started) { done(); if (reveal) hub.send({ t: 'speech', state: 'end', reveal }); return; }
  const opts = {
    rate: voice?.rate ?? 1,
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
