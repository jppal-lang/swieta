// Telefon gracza: profil z selfie, przycisk „Znam!” w pojedynku i odpowiedź do własnego mikrofonu.
import { PlayerLink, extractJoinCode, shrinkPhoto } from './net/players.js';
import { listenOnce, recognitionCtor, playSfx, audioContext } from './ui/audio.js';
import { AiClient } from './net/ai.js';
import { load, save, remove } from './core/storage.js';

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
  const f = $('j-form');
  if (profile) for (const k of ['name', 'age', 'job', 'city', 'hobbies', 'taboo']) f.elements[k].value = profile[k] ?? '';
  if (photo) setAvatar($('j-avatar'), photo);
}
$('j-photo').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try { photo = await shrinkPhoto(file); setAvatar($('j-avatar'), photo); } catch { alert('Nie udało się wczytać zdjęcia.'); }
});
$('j-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  profile = {
    name: f.elements.name.value.trim().slice(0, 40),
    age: f.elements.age.value ? Number(f.elements.age.value) : null,
    job: f.elements.job.value.trim(), city: f.elements.city.value.trim(), hobbies: f.elements.hobbies.value.trim(), taboo: f.elements.taboo.value.trim(),
    photo,
  };
  if (!profile.name) return;
  save(PROFILE_KEY, profile);
  audioContext(); // odblokowanie dźwięku gestem
  sendJoin();
  showGame();
});
$('j-edit').addEventListener('click', showForm);

function sendJoin() {
  if (!link || !profile) return;
  const { photo: ph, ...prof } = profile;
  link.send({ t: 'join', pid, profile: prof, photo: ph || null, snap: snapMeta() });
  joined = true;
}

// ——— Gra ———
function showGame() {
  $('j-form').hidden = true;
  $('j-game').hidden = false;
  $('j-me-name').textContent = profile.name;
  setAvatar($('j-me-avatar'), photo);
  if (!photo) $('j-me-avatar').textContent = '🙂';
  render();
}

function render() {
  if (!profile || $('j-game').hidden) return;
  const s = pstate;
  const me = s?.players?.find((p) => p.id === pid);
  const team = me?.team ? s.teams.find((t) => t.id === me.team) : null;
  $('j-me-team').textContent = !s ? 'Czekam na Karola…' : !me ? 'Dołączam…' : team ? `Drużyna ${team.name}` : 'Drużyna zostanie wylosowana';
  $('j-me-name').parentElement.parentElement.className = 'j-me card pad' + (me?.team ? ' team-' + me.team : '');
  $('j-score').textContent = s ? s.teams.map((t) => `${t.name}: ${t.score}`).join('  ·  ') : '';
  $('j-q').hidden = !s?.question;
  $('j-q').textContent = s?.question || '';
  $('j-line').textContent = s?.line ? `Karol: „${s.line}”` : '';
  const t = s?.turn || { mode: 'idle', pids: [] };
  const mine = t.pids?.includes(pid);
  const key = `${t.mode}:${(t.pids || []).join(',')}:${s?.question || ''}`;
  if (key !== lastTurnKey) { lastTurnKey = key; sentFor = ''; $('j-live').textContent = ''; if (mine && t.mode !== 'idle') { navigator.vibrate?.(200); playSfx('switch', 0.5); } }
  $('j-buzz').hidden = !(t.mode === 'buzz' && mine);
  $('j-ready').hidden = !(t.mode === 'ready' && mine);
  $('j-start').hidden = !(s?.canStart && me);
  const canAnswer = mine && ['answer', 'talk', 'finale'].includes(t.mode) && sentFor !== key;
  $('j-answer').hidden = !canAnswer;
  let status = 'Czekaj na swoją kolej…';
  if (s?.status === 'setup') status = s.canStart ? 'Wszyscy już są? Naciśnij „Zaczynamy”.' : s.missing ? `Czekamy na jeszcze ${s.missing} ${s.missing === 1 ? 'osobę' : s.missing < 5 ? 'osoby' : 'osób'} (minimum ${s.minPlayers}).` : 'Czekamy na pozostałych graczy…';
  if (t.mode === 'ready') status = mine ? 'Idziesz do pojedynku! Naciśnij „Gotowy”.' : 'Za chwilę pojedynek – trzymaj kciuki!';
  else if (t.mode === 'listen') status = '🎙️ Karol czyta pytanie…';
  else if (t.mode === 'buzz') status = mine ? 'Pojedynek! Naciśnij, gdy znasz odpowiedź!' : 'Pojedynek – trzymaj kciuki!';
  else if (t.mode === 'talk') status = mine ? 'Karol pyta Ciebie – odpowiedz!' : 'Karol rozmawia z innym graczem';
  else if (t.mode === 'finale') status = mine ? 'FINAŁ – odpowiadaj szybko!' : 'Finał – kibicuj!';
  else if (t.mode === 'answer') status = mine ? (sentFor === key ? '✅ Wysłano – Karol sprawdza' : t.first === pid ? 'Pierwsza ręka jest Twoja – mów!' : 'Twoja kolej – mów!') : 'Odpowiada ktoś inny';
  if (mine && sentFor === key && t.mode !== 'buzz') status = '✅ Wysłano – Karol sprawdza';
  $('j-status').textContent = status;
}

$('j-start').addEventListener('click', () => {
  link?.send({ t: 'start', pid });
  $('j-start').hidden = true;
  $('j-status').textContent = '▶ Zaczynamy!';
});
$('j-ready').addEventListener('click', () => {
  link?.send({ t: 'ready', pid });
  $('j-ready').hidden = true;
  $('j-status').textContent = '✅ Gotowe – czekamy na pozostałych…';
});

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
  $('j-status').textContent = '🔔 Zgłoszono!';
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
