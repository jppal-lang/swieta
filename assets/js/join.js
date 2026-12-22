// Telefon gracza: profil z selfie, przycisk „Znam!” w pojedynku i odpowiedź do własnego mikrofonu.
import { PlayerLink, extractJoinCode } from './net/players.js';
import { listenOnce, recognitionCtor, playSfx, audioContext } from './ui/audio.js';
import { AiClient } from './net/ai.js';
import { load, save, remove } from './core/storage.js';
import { icon, setLabel } from './ui/icons.js';
import { ACCESSORIES, accessoryById, accessoryUrl, loadImage, detectFace, guessFace, placeAccessory, composePhoto } from './ui/accessories.js';

const $ = (id) => document.getElementById(id);
const code = extractJoinCode(location.hash);
// ?gracz=N: osobny profil na tym samym urządzeniu (np. dwie osoby na jednym telefonie albo test w kilku kartach)
const SLOT = (/[?&]gracz=(\d{1,2})\b/.exec(location.search) || [])[1] || '';
const PROFILE_KEY = 'familiada.swieta.myprofile.v1' + (SLOT ? '.' + SLOT : '');
const PID_KEY = 'familiada.swieta.pid.v1' + (SLOT ? '.' + SLOT : '');
// Kopia stanu gry od Karola: gdy telewizor padnie, nowy ekran przejmie grę z tego telefonu.
const SNAP_KEY = 'familiada.swieta.snap.v1' + (SLOT ? '.' + SLOT : '');
function snapMeta() {
  const s = load(SNAP_KEY);
  return s?.snap?.state ? { rev: s.snap.state.rev || 0, age: Date.now() - s.at, status: s.snap.state.game?.status || '' } : null;
}
const ai = new AiClient(() => ({ ai: {} }));

let pid = load(PID_KEY);
if (!pid) { pid = 'p' + Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => (b % 36).toString(36)).join(''); save(PID_KEY, pid); }
let profile = load(PROFILE_KEY) || null;
let photo = profile?.photo || null;
let pstate = null;
let link = null;
let joined = false;
let lastTurnKey = '';
let sentFor = '';

function setAvatar(el, data) {
  el.style.backgroundImage = data ? `url("${data}")` : '';
  if (data) el.innerHTML = '';
}

// ——— Profil ———
function showForm() {
  $('j-form').hidden = false;
  $('j-game').hidden = true;
  $('j-submit').textContent = joined ? 'Zapisz i wróć do gry' : 'Dołącz do gry';
  const f = $('j-form');
  if (profile) for (const k of ['name', 'age', 'job', 'city', 'hobbies', 'taboo']) f.elements[k].value = profile[k] ?? '';
  if (photo) setAvatar($('j-avatar'), photo);
}
// ——— Selfie i dodatek (czapka, poroże, okulary…) ———
const RAW = 480; // kwadrat, na którym dopasowujemy dodatek
let raw = profile?.photoRaw || null; // selfie bez dodatku (zostaje tylko na tym telefonie)
let acc = profile?.acc || null;      // { id, x, y, w } w pikselach RAW
let face = null;
async function squareJpeg(file, size) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const s = Math.min(img.naturalWidth, img.naturalHeight);
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    c.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size);
    return c.toDataURL('image/jpeg', 0.85);
  } finally { URL.revokeObjectURL(url); }
}
async function rebuildPhoto() {
  if (!raw) return;
  const base = await loadImage(raw);
  const a = acc && accessoryById(acc.id);
  const ai = a ? await loadImage(accessoryUrl(a.id)) : null;
  photo = composePhoto(base, ai, a ? acc : null, RAW);
  setAvatar($('j-avatar'), photo);
  drawAccPreview(base, ai);
}
function drawAccPreview(base, ai) {
  const c = $('j-acc-canvas');
  const g = c.getContext('2d');
  g.clearRect(0, 0, RAW, RAW);
  g.drawImage(base, 0, 0, RAW, RAW);
  if (ai && acc) g.drawImage(ai, acc.x, acc.y, acc.w, acc.w * (ai.naturalHeight / ai.naturalWidth));
}
function renderAccList() {
  const list = $('j-acc-list');
  if (!list.children.length) {
    list.innerHTML = `<button type="button" class="j-acc-item none" data-id="">${icon('x')}<small>Bez</small></button>` +
      ACCESSORIES.map((a) => `<button type="button" class="j-acc-item" data-id="${a.id}" title="${a.name}"><img src="${accessoryUrl(a.id)}" alt="${a.name}"></button>`).join('');
  }
  for (const b of list.children) b.setAttribute('aria-selected', String((acc?.id || '') === b.dataset.id));
  $('j-acc').hidden = !raw;
  $('j-acc-size-row').hidden = !acc;
  $('j-acc-hint').hidden = !acc;
}
async function chooseAcc(id) {
  const a = accessoryById(id);
  if (!a) { acc = null; renderAccList(); await rebuildPhoto(); return; }
  const base = await loadImage(raw);
  if (!face) {
    $('j-acc-busy').hidden = false;
    face = (await detectFace(base, RAW)) || guessFace(RAW);
    $('j-acc-busy').hidden = true;
  }
  const ai = await loadImage(accessoryUrl(a.id));
  acc = { id: a.id, ...placeAccessory(a, ai, face) };
  acc.w0 = acc.w;
  $('j-acc-size').value = 100;
  renderAccList();
  await rebuildPhoto();
}
$('j-acc-list').addEventListener('click', (e) => {
  const b = e.target.closest('.j-acc-item');
  if (b) chooseAcc(b.dataset.id);
});
$('j-acc-size').addEventListener('input', () => {
  if (!acc) return;
  const k = Number($('j-acc-size').value) / 100;
  const w = (acc.w0 || acc.w) * k;
  // skalowanie od środka dodatku (bez obracania)
  const ai = imgCache.get(acc.id);
  const ratio = ai ? ai.naturalHeight / ai.naturalWidth : 1;
  acc.x += (acc.w - w) / 2;
  acc.y += (acc.w - w) * ratio / 2;
  acc.w = w;
  rebuildPhoto();
});
const imgCache = new Map();
ACCESSORIES.forEach((a) => loadImage(accessoryUrl(a.id)).then((i) => imgCache.set(a.id, i)).catch(() => {}));
// przesuwanie palcem po podglądzie
let drag = null;
$('j-acc-canvas').addEventListener('pointerdown', (e) => {
  if (!acc) return;
  const r = e.currentTarget.getBoundingClientRect();
  drag = { x: e.clientX, y: e.clientY, k: RAW / r.width, ax: acc.x, ay: acc.y };
  e.currentTarget.setPointerCapture(e.pointerId);
});
$('j-acc-canvas').addEventListener('pointermove', (e) => {
  if (!drag || !acc) return;
  acc.x = drag.ax + (e.clientX - drag.x) * drag.k;
  acc.y = drag.ay + (e.clientY - drag.y) * drag.k;
  loadImage(raw).then((base) => drawAccPreview(base, imgCache.get(acc.id)));
});
const endDrag = () => { if (drag) { drag = null; rebuildPhoto(); } };
$('j-acc-canvas').addEventListener('pointerup', endDrag);
$('j-acc-canvas').addEventListener('pointercancel', endDrag);

$('j-photo').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    raw = await squareJpeg(file, RAW);
    face = null;
    const keep = acc?.id;
    acc = null;
    renderAccList();
    if (keep) await chooseAcc(keep); else await rebuildPhoto();
  } catch { alert('Nie udało się wczytać zdjęcia.'); }
});
renderAccList();
if (raw) rebuildPhoto();
$('j-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  profile = {
    name: f.elements.name.value.trim().slice(0, 40),
    age: f.elements.age.value ? Number(f.elements.age.value) : null,
    job: f.elements.job.value.trim(), city: f.elements.city.value.trim(), hobbies: f.elements.hobbies.value.trim(), taboo: f.elements.taboo.value.trim(),
    photo,
    photoRaw: raw,
    acc,
  };
  if (!profile.name) return;
  save(PROFILE_KEY, profile);
  audioContext(); // odblokowanie dźwięku gestem
  sendJoin();
  showGame();
});
// ——— Menu gracza: nowe zdjęcie, dodatek, ankieta, wyjście ———
function toggleMenu(open = $('j-menu').hidden) {
  $('j-menu').hidden = !open;
  $('j-edit').setAttribute('aria-expanded', String(open));
  if (!open) { leaveArmed = false; setLabel($('m-leave'), 'Wyjdź z gry'); }
}
$('j-edit').addEventListener('click', () => toggleMenu());
$('m-form').addEventListener('click', () => { toggleMenu(false); showForm(); });
$('m-photo').addEventListener('click', () => { toggleMenu(false); showForm(); $('j-photo').click(); });
$('m-acc').addEventListener('click', () => {
  toggleMenu(false);
  showForm();
  if (!raw) { $('j-photo').click(); return; }
  $('j-acc').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
let leaveArmed = false;
$('m-leave').addEventListener('click', () => {
  if (!leaveArmed) { leaveArmed = true; setLabel($('m-leave'), 'Na pewno? Naciśnij jeszcze raz'); return; }
  link?.send({ t: 'leave', pid });
  joined = false;
  toggleMenu(false);
  remove(SNAP_KEY);
  showForm();
  $('j-status').textContent = '';
});

function sendJoin() {
  if (!link || !profile) return;
  const { photo: ph, photoRaw: _raw, acc: _acc, ...prof } = profile;
  link.send({ t: 'join', pid, profile: prof, photo: ph || null, snap: snapMeta() });
  joined = true;
}

// ——— Gra ———
function showGame() {
  $('j-form').hidden = true;
  $('j-game').hidden = false;
  $('j-me-name').textContent = profile.name;
  setAvatar($('j-me-avatar'), photo);
  if (!photo) $('j-me-avatar').textContent = (profile.name || '?').trim().charAt(0).toUpperCase();
  render();
}

function render() {
  if (!profile || $('j-game').hidden) return;
  const s = pstate;
  const me = s?.players?.find((p) => p.id === pid);
  const team = me?.team ? s.teams.find((t) => t.id === me.team) : null;
  $('j-me-team').textContent = !s ? 'Czekam na Karola…' : !me ? 'Dołączam…' : team ? `Drużyna ${team.name}` : 'Drużyna zostanie wylosowana';
  $('j-me-name').parentElement.parentElement.className = 'j-me card pad' + (me?.team ? ' team-' + me.team : '');
  document.body.dataset.team = me?.team || '';
  const playing = s && !['setup', 'intro'].includes(s.status);
  $('j-score').hidden = !playing;
  if (playing) {
    $('j-score').replaceChildren(...s.teams.map((t) => {
      const d = document.createElement('div');
      d.className = `team-${t.id}${me?.team === t.id ? ' mine' : ''}`;
      const n = document.createElement('span'); n.textContent = t.name;
      const b = document.createElement('b'); b.textContent = t.score;
      d.append(n, b);
      return d;
    }));
  }
  $('j-q').hidden = !s?.question;
  $('j-q').textContent = s?.question || '';
  $('j-line').textContent = s?.line || '';
  const t = s?.turn || { mode: 'idle', pids: [] };
  const mine = t.pids?.includes(pid);
  const key = `${t.mode}:${(t.pids || []).join(',')}:${s?.question || ''}`;
  if (key !== lastTurnKey) { lastTurnKey = key; sentFor = ''; $('j-live').textContent = ''; if (mine && t.mode !== 'idle') { navigator.vibrate?.(200); playSfx('switch', 0.5); } }
  $('j-buzz').hidden = !(t.mode === 'buzz' && mine);
  $('j-ready').hidden = !(t.mode === 'ready' && mine);
  $('j-choice').hidden = !(t.mode === 'choice' && mine);
  $('j-start').hidden = !(s?.canStart && me);
  const canAnswer = mine && ['answer', 'talk', 'finale'].includes(t.mode) && sentFor !== key;
  $('j-answer').hidden = !canAnswer;
  let status = 'Czekaj na swoją kolej…';
  if (s?.status === 'setup') status = s.canStart ? 'Wszyscy już są? Naciśnij „Zaczynamy”.' : s.missing ? `Czekamy na jeszcze ${s.missing} ${s.missing === 1 ? 'osobę' : s.missing < 5 ? 'osoby' : 'osób'} (minimum ${s.minPlayers}).` : 'Czekamy na pozostałych graczy…';
  if (t.mode === 'ready') status = mine ? 'Idziesz do pojedynku! Naciśnij „Gotowy”.' : 'Za chwilę pojedynek – trzymaj kciuki!';
  else if (t.mode === 'choice') status = mine ? 'Wygraliście pojedynek! Gracie dalej czy oddajecie pytanie rywalom?' : 'Zwycięzca pojedynku decyduje: gramy czy oddajemy…';
  else if (t.mode === 'listen') status = 'Karol czyta pytanie…';
  else if (t.mode === 'buzz') status = mine ? 'Pojedynek! Naciśnij, gdy znasz odpowiedź!' : 'Pojedynek – trzymaj kciuki!';
  else if (t.mode === 'talk') status = mine ? 'Karol pyta Ciebie – odpowiedz!' : 'Karol rozmawia z innym graczem';
  else if (t.mode === 'finale') status = mine ? 'FINAŁ – odpowiadaj szybko!' : 'Finał – kibicuj!';
  else if (t.mode === 'answer') status = mine ? (sentFor === key ? 'Wysłano – Karol sprawdza' : t.first === pid ? 'Pierwsza ręka jest Twoja – mów!' : 'Twoja kolej – mów!') : 'Odpowiada ktoś inny';
  if (mine && sentFor === key && t.mode !== 'buzz') status = 'Wysłano – Karol sprawdza';
  const myTeam = s?.players?.find((x) => x.id === pid)?.team;
  if (s?.confer && myTeam === s.confer) status = t.mode === 'answer' && mine && sentFor !== key ? 'Narada! Jedna odpowiedź za całą drużynę – kto pierwszy wyśle, ta się liczy.' : sentFor === key ? status : 'Rywale mają dwa błędy – naradzajcie się po cichu!';
  $('j-status').textContent = status;
  dressPanel();
}

// Gdy nic nie trzeba robić, w ramce stoi Karol.
function dressPanel() {
  const busy = ['j-buzz', 'j-ready', 'j-choice', 'j-answer'].some((id) => !$(id).hidden);
  $('j-karol').hidden = busy;
  $('j-panel').classList.toggle('mine', busy);
}

// Odliczanie z TV. Wiadomość idzie chwilę przez sieć, więc telefon kończy liczyć trochę wcześniej (zapas),
// a TV i tak czeka dodatkowe 1,5 s, zanim uzna, że czas minął.
const NET_DELAY = 400;
let clockEnd = 0, clockTotal = 0, clockT = null;
function setClock(c) {
  clearInterval(clockT);
  if (!c || !(c.left > 0)) { clockEnd = 0; $('j-clock').hidden = true; return; }
  clockEnd = Date.now() + c.left - NET_DELAY;
  clockTotal = c.total || c.left;
  $('j-clock').hidden = false;
  const tick = () => {
    const ms = Math.max(0, clockEnd - Date.now());
    const n = Math.ceil(ms / 1000);
    $('j-clock-n').textContent = n + ' s';
    $('j-clock-fill').style.width = (100 * ms / clockTotal).toFixed(1) + '%';
    $('j-clock').classList.toggle('low', n <= 5);
    if (!ms) clearInterval(clockT);
  };
  tick();
  clockT = setInterval(tick, 200);
}

$('j-start').addEventListener('click', () => {
  link?.send({ t: 'start', pid });
  $('j-start').hidden = true;
  $('j-status').textContent = 'Zaczynamy!';
});
$('j-ready').addEventListener('click', () => {
  link?.send({ t: 'ready', pid });
  $('j-ready').hidden = true;
  $('j-status').textContent = 'Gotowe – czekamy na pozostałych…';
  dressPanel();
});

function sendChoice(play) {
  link?.send({ t: 'choice', pid, play });
  $('j-choice').hidden = true;
  $('j-status').textContent = play ? 'Gramy!' : 'Oddajemy pytanie';
  dressPanel();
}
$('j-play').addEventListener('click', () => sendChoice(true));
$('j-pass').addEventListener('click', () => sendChoice(false));

// Ekran telefonu nie gaśnie w trakcie gry (tam, gdzie przeglądarka na to pozwala).
let wake = null;
async function keepAwake() {
  try { if (!wake && navigator.wakeLock && document.visibilityState === 'visible') { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch { /* brak zgody lub wsparcia */ }
}
document.addEventListener('visibilitychange', keepAwake);
document.addEventListener('click', keepAwake);

$('j-buzz').addEventListener('click', () => {
  link?.send({ t: 'buzz', pid, at: Date.now() });
  $('j-buzz').hidden = true;
  $('j-status').textContent = 'Zgłoszono!';
  dressPanel();
  navigator.vibrate?.(80);
});

function sendAnswer(text) {
  const t = String(text || '').trim();
  if (!t) return;
  link?.send({ t: 'answer', pid, text: t });
  sentFor = lastTurnKey;
  $('j-live').textContent = `„${t}”`;
  $('j-text').value = '';
  render();
}
$('j-send').addEventListener('click', () => sendAnswer($('j-text').value));
$('j-text').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendAnswer($('j-text').value); });

// Mikrofon: rozpoznawanie mowy przeglądarki, a gdy go nie ma – nagranie i zamiana na tekst przez Gemini.
let listening = null;
$('j-mic').addEventListener('click', async () => {
  const btn = $('j-mic');
  if (listening) { listening.stop(); return; }
  btn.classList.add('on');
  $('j-live').textContent = 'Słucham…';
  try {
    let text;
    if (recognitionCtor()) {
      listening = listenOnce({ onInterim: (x) => { $('j-live').textContent = x; } });
      text = await listening.result;
    } else {
      text = await recordAndTranscribe();
    }
    if (text) sendAnswer(text); else $('j-live').textContent = 'Nic nie usłyszałem – spróbuj jeszcze raz albo wpisz.';
  } catch (e) {
    if (recognitionCtor() && /niedostępne|usługą|not-allowed|Błąd/.test(e.message)) {
      try { const text = await recordAndTranscribe(); if (text) { sendAnswer(text); return; } } catch (e2) { $('j-live').textContent = e2.message; }
    } else $('j-live').textContent = e.message;
  } finally {
    listening = null;
    btn.classList.remove('on');
  }
});

async function recordAndTranscribe() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((m) => window.MediaRecorder?.isTypeSupported?.(m)) || '';
  const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const stopped = new Promise((ok) => { rec.onstop = ok; });
  rec.start();
  $('j-live').textContent = 'Nagrywam… (dotknij, aby zakończyć)';
  listening = { stop: () => rec.state !== 'inactive' && rec.stop() };
  const auto = setTimeout(() => listening.stop(), 5000);
  await stopped;
  clearTimeout(auto);
  stream.getTracks().forEach((t) => t.stop());
  $('j-live').textContent = 'Rozpoznaję…';
  const blob = new Blob(chunks, { type: rec.mimeType || type || 'audio/webm' });
  return ai.transcribe(blob, pstate?.question || '');
}

// ——— Połączenie ———
async function connect() {
  if (!code) { $('j-bad').hidden = false; $('j-conn').textContent = ''; return; }
  link = new PlayerLink(code);
  link.onBroker = (up) => {
    $('j-conn').textContent = up ? 'połączono' : 'łączę ponownie…';
    $('j-conn').classList.toggle('on', up);
    if (up) { link.send({ t: 'hello', pid, snap: snapMeta() }); if (profile && !$('j-game').hidden) sendJoin(); }
  };
  link.onMessage((msg) => {
    if (msg.t === 'pstate') {
      pstate = msg;
      setClock(msg.clock);
      if (joined && profile && !msg.players.some((p) => p.id === pid)) sendJoin(); // panel nas nie zna (np. nowa gra)
      render();
    }
    if (msg.t === 'snap' && msg.snap?.state) save(SNAP_KEY, { at: Date.now(), snap: msg.snap });
    if (msg.t === 'needSnap' && msg.pid === pid) { const s = load(SNAP_KEY); if (s?.snap) link.send({ t: 'snapOffer', pid, snap: s.snap, at: s.at }); }
    if (msg.t === 'snapClear') remove(SNAP_KEY); // gra zakończona na TV – stara kopia już niepotrzebna
    if (msg.t === 'nope' && msg.pid === pid) { sentFor = ''; $('j-live').textContent = 'To nie Twoja kolej.'; render(); }
  });
  await link.start();
  setInterval(() => { if (link.up) link.send({ t: 'hello', pid, snap: snapMeta() }); }, 15000);
}

if (profile?.name) showGame(); else showForm();
connect();

// Nowy kod z innego ekranu (np. laptop zamiast TV) otwarty w tej samej karcie: łączymy się od nowa.
addEventListener('hashchange', () => {
  const next = extractJoinCode(location.hash);
  if (next && next !== code) location.reload();
});
