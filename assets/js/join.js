// Telefon gracza: profil z selfie, przycisk „Znam!” w pojedynku i odpowiedź do własnego mikrofonu.
import { spokenPunctuation } from './core/normalize.js';
import { fixTeamPhrase, teamSign } from './core/teamnames.js';
import { PlayerLink, extractJoinCode } from './net/players.js';
import { listenOnce, listenContinuous, recognitionCtor, playSfx, audioContext } from './ui/audio.js';
import { AiClient } from './net/ai.js';
import { load, save, remove } from './core/storage.js';
import { icon, setLabel } from './ui/icons.js';
import { PhotoEditor } from './ui/photo-editor.js';

const $ = (id) => document.getElementById(id);
const code = extractJoinCode(location.hash);
// ?gracz=N: osobny profil na tym samym urządzeniu (np. dwie osoby na jednym telefonie albo test w kilku kartach)
const SLOT = (/[?&]gracz=(\d{1,2})\b/.exec(location.search) || [])[1] || '';
const PROFILE_KEY = 'familiada.swieta.myprofile.v1' + (SLOT ? '.' + SLOT : '');
const OUT_KEY = 'familiada.swieta.out.v1' + (SLOT ? '.' + SLOT : ''); // gracz poza grą (wyszedł albo gra się skończyła) – nie dołączamy sami po odświeżeniu
const PID_KEY = 'familiada.swieta.pid.v1' + (SLOT ? '.' + SLOT : '');
// Kopia stanu gry od Karola: gdy telewizor padnie, nowy ekran przejmie grę z tego telefonu.
const SNAP_KEY = 'familiada.swieta.snap.v1' + (SLOT ? '.' + SLOT : '');
function snapMeta() {
  const s = load(SNAP_KEY);
  return s?.snap?.state ? { rev: s.snap.state.rev || 0, age: Date.now() - s.at, status: s.snap.state.game?.status || '' } : null;
}
const ai = new AiClient(() => ({ ai: { url: pstate?.aiUrl || '' } })); // adres pośrednika jak na TV (domyślny, gdy TV nie ma własnego)

let pid = load(PID_KEY);
if (!pid) { pid = 'p' + Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => (b % 36).toString(36)).join(''); save(PID_KEY, pid); }
let profile = load(PROFILE_KEY) || null;
let photo = profile?.photo || null;
let pstate = null;
// Zdjęcia po finale (Jan 26.12): tylko zdobywca ma swoje zdjęcie na telefonie i może je zapisać.
const giftSrc = {};
const giftMeta = {};
const GIFT_LABEL = { final: '📸 Pamiątkowe zdjęcie obu drużyn', gp: '🏆 Grand Prix turnieju', mvp: '⭐ MVP gry', team0: '🎉 Zwycięska drużyna', team1: '🎉 Zwycięska drużyna', team2: '🎉 Zwycięska drużyna' };
let giftKey = '';
function renderGifts(list) {
  const box = document.getElementById('j-gifts');
  const key = list.map((g) => g.id + (giftSrc[g.id] ? '+' : '')).join(',');
  if (key === giftKey) return;
  giftKey = key;
  box.hidden = !list.length;
  document.getElementById('j-gifts-list').innerHTML = list.map((g) => `<figure class="j-gift">${giftSrc[g.id] ? `<img src="${giftSrc[g.id]}" alt="">` : '<div class="j-gift-wait">Pobieram zdjęcie…</div>'}<figcaption>${GIFT_LABEL[g.kind] || ''}</figcaption>${giftSrc[g.id] ? `<button class="btn gold block" type="button" data-gift="${g.id}">Zapisz zdjęcie</button>` : ''}</figure>`).join('');
  for (const g of list) {
    giftMeta[g.id] = g;
    if (giftSrc[g.id] !== undefined) continue;
    giftSrc[g.id] = null;
    ai.storedImage(g.id).then((src) => { if (src) { giftSrc[g.id] = src; giftKey = ''; renderGifts(pstate?.gifts?.[pid] || list); } else delete giftSrc[g.id]; });
  }
}
// Jan 26.12: zapisane zdjęcie ma pasek z datą, ksywkami obu drużyn i wynikiem.
async function withCaption(src, cap) {
  const raw = await (await fetch(src)).blob();
  if (!cap) return raw;
  try {
    const img = await createImageBitmap(raw);
    const w = img.width, fs = Math.round(w / 42), pad = Math.round(fs * 0.9);
    const lines = [`🎄 Familiada Świąteczna · ${cap.date}`, `🏆 ${cap.win}`, `👏 ${cap.lose}`];
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.font = `${fs}px system-ui, sans-serif`;
    const wrap = (t) => { const out = []; let cur = ''; for (const word of t.split(' ')) { const n = cur ? cur + ' ' + word : word; if (ctx.measureText(n).width > w - pad * 2 && cur) { out.push(cur); cur = word; } else cur = n; } out.push(cur); return out; };
    const rows = lines.flatMap(wrap);
    const bar = pad * 2 + rows.length * fs * 1.35;
    c.width = w; c.height = img.height + bar;
    ctx.fillStyle = '#0b1240'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0);
    ctx.textBaseline = 'top';
    rows.forEach((r, i) => { ctx.font = `${i === 0 ? 'bold ' : ''}${fs}px system-ui, sans-serif`; ctx.fillStyle = i === 0 ? '#f5c84b' : '#fff'; ctx.fillText(r, pad, img.height + pad + i * fs * 1.35); });
    if (cap.score) { ctx.font = `bold ${Math.round(fs * 1.4)}px system-ui, sans-serif`; ctx.fillStyle = '#f5c84b'; ctx.textAlign = 'right'; ctx.fillText(cap.score.replace(':', ' : '), w - pad, img.height + pad); }
    return await new Promise((r) => c.toBlob((b) => r(b || raw), 'image/jpeg', 0.92));
  } catch { return raw; }
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-gift]');
  if (!b) return;
  const src = giftSrc[b.dataset.gift];
  if (!src) return;
  const blob = await withCaption(src, giftMeta[b.dataset.gift]?.cap);
  const file = new File([blob], `familiada-${b.dataset.gift.slice(0, 6)}.${blob.type.includes('png') ? 'png' : 'jpg'}`, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: 'Familiada Świąteczna' }); return; } catch { /* anulowane – zostaje pobranie */ } }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
let link = null;
let joined = false;
let lastTurnKey = '';
let sentFor = '';
let listening = null;

function setAvatar(el, data) {
  el.style.backgroundImage = data ? `url("${data}")` : '';
  if (data) el.innerHTML = '';
}

// ——— Profil ———
function showForm() {
  $('j-form').hidden = false;
  $('j-game').hidden = true;
  $('j-submit').textContent = joined ? 'Zapisz' : 'Dołącz do gry';
  const f = $('j-form');
  if (profile) for (const k of ['name', 'age', 'job', 'city', 'hobbies', 'taboo']) f.elements[k].value = profile[k] ?? '';
  $('j-form-title').textContent = joined ? 'Moje dane' : load(OUT_KEY) && profile ? 'Jesteś poza grą – dołącz ponownie' : 'Przedstaw się Karolowi';
  $('j-form-back').hidden = !joined;
  scrollTo(0, 0);
  renderCall();
}
// ——— Podstrony „Zdjęcie” i „Dodatki” (dane gracza to osobny formularz) ———
let raw = profile?.photoRaw || null; // selfie bez dodatku (zostaje tylko na tym telefonie)
let acc = profile?.acc || null;      // { id, x, y, w, w0 } na kwadracie 480 px
const editor = new PhotoEditor({
  onOpen() {
    $('j-form').hidden = true;
    $('j-game').hidden = true;
    $('j-photo-ed').hidden = false;
    scrollTo(0, 0);
    renderCall();
  },
  onClose(result, next) {
    $('j-photo-ed').hidden = true;
    if (result) { // zapis od razu, bez wysyłania formularza
      ({ photo, raw, acc } = result);
      profile = { ...profile, photo, photoRaw: raw, acc };
      save(PROFILE_KEY, profile);
      sendJoin();
    }
    showGame();
    scrollTo(0, 0);
    if (next && !myTurn()) openEditor('acc', editor.first);
  },
});
const openEditor = (mode, first = false) => editor.open(mode, { photo, raw, acc }, first);
$('j-me-avatar').addEventListener('click', () => openEditor('photo'));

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
  const first = !joined && !photo;
  sendJoin();
  showGame();
  scrollTo(0, 0);
  if (first) openEditor('photo', true); // gracz już jest w grze, zdjęcie i dodatek może pominąć
});
$('j-form-back').addEventListener('click', () => { showGame(); scrollTo(0, 0); });
// ——— Menu gracza: zdjęcie, dodatki, dane, wyjście ———
function toggleMenu(open = $('j-menu').hidden) {
  $('j-menu').hidden = !open;
  $('j-edit').setAttribute('aria-expanded', String(open));
  if (!open) { leaveArmed = false; setLabel($('m-leave'), 'Wyjdź z gry'); }
}
$('j-edit').addEventListener('click', () => toggleMenu());
$('m-form').addEventListener('click', () => { toggleMenu(false); showForm(); });
$('m-photo').addEventListener('click', () => { toggleMenu(false); openEditor('photo'); });
$('m-acc').addEventListener('click', () => { toggleMenu(false); openEditor('acc'); });
let leaveArmed = false;
$('m-leave').addEventListener('click', () => {
  if (!leaveArmed) { leaveArmed = true; setLabel($('m-leave'), 'Na pewno? Naciśnij jeszcze raz'); return; }
  link?.send({ t: 'leave', pid });
  toggleMenu(false);
  joined = false;
  remove(SNAP_KEY);
  save(OUT_KEY, true);
  showForm();
  $('j-status').textContent = '';
});

function sendJoin() {
  if (!link || !profile) return;
  const { photo: ph, photoRaw: _raw, acc: _acc, ...prof } = profile;
  link.send({ t: 'join', pid, profile: prof, photo: ph || null, snap: snapMeta() });
  joined = true;
  remove(OUT_KEY);
}

// ——— Gra ———
function showGame() {
  $('j-form').hidden = true;
  $('j-game').hidden = false;
  renderCall();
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
  $('j-me-team').textContent = !s ? 'Czekam na Karola…' : !me ? 'Dołączam…' : team ? fixTeamPhrase(`Drużyna ${team.name}`) : 'Drużyna zostanie wylosowana';
  $('j-me-name').parentElement.parentElement.className = 'j-me card pad' + (me?.team ? ' team-' + me.team : '');
  document.body.dataset.team = me?.team || '';
  const playing = s && !['setup', 'intro'].includes(s.status);
  $('j-score').hidden = !playing;
  if (playing) {
    $('j-score').replaceChildren(...s.teams.map((t) => {
      const d = document.createElement('div');
      d.className = `team-${t.id}${me?.team === t.id ? ' mine' : ''}`;
      const n = document.createElement('span'); n.textContent = t.name;
      d.innerHTML = teamSign(t.name);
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
  const key = `${t.mode}:${(t.pids || []).join(',')}:${s?.question || ''}:${t.try || 0}`; // try: „Było!” w finale – kolejna odpowiedź
  if (key !== lastTurnKey) { lastTurnKey = key; sentFor = ''; $('j-live').textContent = ''; if (mine && t.mode !== 'idle') { buzzPhone(200); playSfx('switch', 0.5); } }
  $('j-buzz').hidden = !(t.mode === 'buzz' && mine);
  $('j-ready').hidden = !(t.mode === 'ready' && mine);
  $('j-choice').hidden = !(t.mode === 'choice' && mine);
  renderProps(t);
  renderConfer(s, t, mine);
  renderFin2(t, mine);
  $('j-skip').hidden = !(mine && t.mode === 'finale');
  renderFinPick(t, mine);
  $('j-start').hidden = !(s?.canStart && me);
  const canAnswer = mine && ['answer', 'talk', 'finale'].includes(t.mode) && sentFor !== key;
  $('j-answer').hidden = !canAnswer;
  if (!canAnswer) listening?.stop(); // kolej minęła albo odpowiedź poszła z klawiatury
  syncFinaleMic(t, mine);
  let status = 'Czekaj na swoją kolej…';
  // Jan 27.12: gracz, który nie odpowiada, widzi wyraźnie „Czekaj na swoją kolej” i kto teraz gra
  const who = (t.pids || []).map((id) => s?.players?.find((x) => x.id === id)?.name).filter(Boolean).join(' i ') || 'inny gracz';
  if (s?.status === 'setup') status = s.canStart ? 'Wszyscy już są? Naciśnij „Zaczynamy”.' : s.missing ? `Czekamy na jeszcze ${s.missing} ${s.missing === 1 ? 'osobę' : s.missing < 5 ? 'osoby' : 'osób'} (minimum ${s.minPlayers}).` : 'Czekamy na pozostałych graczy…';
  if (t.mode === 'ready' && s?.status === 'finale') status = mine ? 'FINAŁ! Posłuchaj Karola i naciśnij „Gotowy”.' : 'Finalista szykuje się do gry…';
  else if (t.mode === 'ready') status = mine ? 'Idziesz do pojedynku! Naciśnij „Gotowy”.' : 'Za chwilę pojedynek – trzymaj kciuki!';
  else if (t.mode === 'choice') status = mine ? 'Wygraliście pojedynek! Gracie dalej czy oddajecie pytanie rywalom?' : 'Zwycięzca pojedynku decyduje: gramy czy oddajemy…';
  else if (t.mode === 'listen') status = 'Karol czyta pytanie…';
  else if (t.mode === 'buzz') status = mine ? 'Pojedynek! Naciśnij, gdy znasz odpowiedź!' : `Czekaj na swoją kolej. Teraz pojedynek: ${who}.`;
  else if (t.mode === 'talk') status = mine ? 'Karol pyta Ciebie – odpowiedz!' : `Czekaj na swoją kolej. Karol rozmawia teraz z: ${who}.`;
  else if (t.mode === 'fin2') status = mine ? (t.stage === 'fix' ? 'Kapitanie, masz 5 sekund – wpisz inną odpowiedź!' : t.teams ? 'FINAŁ drużynowy! Wpisuj odpowiedzi albo klikaj „Dalej”.' : 'FINAŁ! Wpisuj odpowiedzi – nie podglądaj drugiej osoby!') : 'Finał – kibicuj!';
  else if (t.mode === 'finale') status = mine ? (IOS ? 'FINAŁ! Dotknij mikrofonu, powiedz odpowiedź i kliknij „Wyślij”.' : 'FINAŁ – mów odpowiedź i klikaj „Wyślij”!') : 'Finał – kibicuj!';
  else if (t.mode === 'answer') status = mine ? (sentFor === key ? 'Wysłano – Karol sprawdza' : t.first === pid ? 'Pierwsza ręka jest Twoja – mów!' : 'Twoja kolej – mów!') : `Czekaj na swoją kolej. Teraz odpowiada: ${who}.`;
  if (mine && sentFor === key && t.mode !== 'buzz') status = 'Wysłano – Karol sprawdza';
  const myTeam = s?.players?.find((x) => x.id === pid)?.team;
  if (t.mode === 'finpick') status = mine ? 'Jesteś kapitanem! Wybierz dwie osoby do finału.' : 'Kapitan wybiera, kto zagra w finale…';
  else if (t.propose && mine) status = t.pick?.pid === pid
    ? (t.pick.props.length ? 'Jesteś kapitanem! Wybierz propozycję drużyny albo wpisz swoją – Twoja jest od razu ostateczna.' : 'Jesteś kapitanem! Drużyna wpisuje propozycje – Ty decydujesz. Możesz też od razu wpisać swoją.')
    : sentFor === key ? 'Propozycja wysłana – kapitan decyduje' : 'Narada! Wpisz albo podyktuj swoją propozycję – kapitan wybierze jedną.';
  else if (s?.confer && myTeam === s.confer) status = t.mode === 'answer' && mine && sentFor !== key ? 'Narada! Jedna odpowiedź za całą drużynę – kto pierwszy wyśle, ta się liczy.' : sentFor === key ? status : 'Rywale mają dwa błędy – naradzajcie się po cichu!';
  $('j-status').textContent = status;
  $('j-status').classList.toggle('wait', !mine && /^Czekaj na swoją kolej/.test(status));
  dressPanel();
}

// Gracz poprawia zdjęcie albo dane, a Karol właśnie na niego czeka: pasek u góry zapisuje zmiany i wraca do gry.
const myTurn = () => { const t = pstate?.turn; return !!t && t.mode !== 'idle' && !!t.pids?.includes(pid); };
function renderCall() { $('j-call').hidden = !(joined && $('j-game').hidden && myTurn()); }
$('j-call').addEventListener('click', () => {
  if (editor.isOpen) { editor.next = false; editor.commit(); } else $('j-form').requestSubmit();
});

// Gdy nic nie trzeba robić, w ramce stoi Karol.
function dressPanel() {
  const busy = ['j-buzz', 'j-ready', 'j-choice', 'j-props', 'j-finpick', 'j-answer'].some((id) => !$(id).hidden);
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

// Przejęcie: propozycje drużyny widzi tylko kapitan (na TV ich nie ma) i jednym dotknięciem wybiera odpowiedź.
let propsKey = '';
function renderProps(t) {
  const show = !!t.propose && t.pick?.pid === pid && t.pids?.includes(pid) && t.pick.props.length > 0;
  $('j-props').hidden = !show;
  $('j-text').placeholder = show ? 'albo wpisz własną odpowiedź' : 'albo wpisz tutaj';
  if (!show) { propsKey = ''; return; }
  const k = JSON.stringify(t.pick.props);
  if (k === propsKey) return;
  propsKey = k;
  $('j-props-list').replaceChildren(...t.pick.props.map((x) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn j-prop'; b.dataset.of = x.pid;
    const a = document.createElement('b'); a.textContent = x.text;
    const n = document.createElement('small'); n.textContent = x.pid === pid ? 'Twoja' : x.name;
    b.append(a, n);
    return b;
  }));
}
// Narada (Jan): po 2. błędzie rywali każdy z drużyny wpisuje propozycję; cała drużyna widzi listę, kapitan wybiera przy przejęciu.
let confKey = '';
function renderConfer(s, t, mine) {
  const myTeam = s?.players?.find((x) => x.id === pid)?.team;
  const show = !!s && s.status === 'playing' && !!s.confer && s.confer === myTeam && Array.isArray(s.confProps) && !(mine && t.mode === 'answer');
  $('j-confer').hidden = !show;
  if (!show) { confKey = ''; return; }
  const k = JSON.stringify(s.confProps);
  if (k === confKey) return;
  confKey = k;
  $('j-conf-list').replaceChildren(...s.confProps.map((x) => {
    const d = document.createElement('div');
    d.className = 'btn j-prop';
    const a = document.createElement('b'); a.textContent = x.text;
    const n = document.createElement('small'); n.textContent = x.pid === pid ? 'Twoja' : x.name;
    d.append(a, n);
    return d;
  }));
}
function sendConfer() {
  const text = spokenPunctuation($('j-conf-text').value);
  if (!text) return;
  link?.send({ t: 'prop', pid, text });
  $('j-conf-text').value = '';
  buzzPhone(40);
}
$('j-conf-send').addEventListener('click', sendConfer);
$('j-conf-text').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendConfer(); });
// Finał (Jan 24.12): pytania na telefonie, odpowiedzi wpisywane, „Dalej” pomija i wraca później.
let f2 = null; // { key, list: [indeksy], idx, sent: Set }
function renderFin2(t, mine) {
  const show = mine && t.mode === 'fin2' && Array.isArray(t.qs);
  $('j-fin2').hidden = !show;
  if (!show) { f2 = null; return; }
  const list = (t.only || t.qs.map((_, i) => i)).slice();
  const key = `${t.stage}:${list.join(',')}:${t.qs.join('|')}`;
  if (!f2 || f2.key !== key) { f2 = { key, list, idx: 0, sent: new Set(), qs: t.qs, stage: t.stage, doneSent: false }; showFin2Q(); setTimeout(() => $('j-fin2-text').focus(), 50); }
  $('j-answer').hidden = true;
  $('j-fin2-h').classList.toggle('fix', t.stage === 'fix');
}
function fin2Left() { return f2 ? f2.list.filter((i) => !f2.sent.has(i)) : []; }
function showFin2Q() {
  const left = fin2Left();
  const done = !left.length;
  $('j-fin2-done').hidden = !done;
  for (const id of ['j-fin2-q', 'j-fin2-skip']) $(id).hidden = done;
  $('j-fin2-text').closest('.j-type').hidden = done;
  if (done) {
    $('j-fin2-h').textContent = 'Wszystko wpisane!';
    if (!f2.doneSent) { f2.doneSent = true; link?.send({ t: 'fin2done', pid }); }
    return;
  }
  if (!left.includes(f2.list[f2.idx])) f2.idx = f2.list.indexOf(left[0]);
  const qi = f2.list[f2.idx];
  $('j-fin2-h').textContent = f2.stage === 'fix' ? `Powtórka! Wpisz inną odpowiedź (${f2.list.indexOf(qi) + 1}/${f2.list.length})` : `Pytanie ${qi + 1} z ${f2.qs.length}`;
  $('j-fin2-q').textContent = f2.qs[qi];
  $('j-fin2-skip').hidden = left.length < 2;
}
function fin2Next() {
  const left = fin2Left();
  if (!left.length) return showFin2Q();
  const cur = f2.list[f2.idx];
  const after = left.filter((i) => f2.list.indexOf(i) > f2.list.indexOf(cur));
  f2.idx = f2.list.indexOf(after[0] ?? left[0]);
  showFin2Q();
  $('j-fin2-text').focus();
}
function fin2Send() {
  if (!f2) return;
  const text = spokenPunctuation($('j-fin2-text').value);
  if (!text) return;
  const qi = f2.list[f2.idx];
  link?.send({ t: 'fin2', pid, q: qi, text });
  f2.sent.add(qi);
  $('j-fin2-text').value = '';
  buzzPhone(30);
  fin2Next();
}
$('j-fin2-send').addEventListener('click', fin2Send);
$('j-fin2-text').addEventListener('keydown', (e) => { if (e.key === 'Enter') fin2Send(); });
$('j-fin2-skip').addEventListener('click', () => { $('j-fin2-text').value = ''; fin2Next(); });
$('j-props-list').addEventListener('click', (e) => {
  const b = e.target.closest('.j-prop');
  if (!b) return;
  link?.send({ t: 'pick', pid, of: b.dataset.of });
  $('j-props').hidden = true;
  $('j-status').textContent = 'Wybrane – Karol sprawdza!';
  dressPanel();
});

// Finał: kapitan wybiera dwie osoby ze swojej drużyny (może też siebie), w kolejności gry.
let finSel = [];
let finKey = '';
function renderFinPick(t, mine) {
  const show = t.mode === 'finpick' && mine && Array.isArray(t.options);
  $('j-finpick').hidden = !show;
  if (!show) { finKey = ''; finSel = []; return; }
  const k = JSON.stringify(t.options);
  if (k !== finKey) { finKey = k; finSel = []; }
  $('j-finpick-list').replaceChildren(...t.options.map((x) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn j-prop'; b.dataset.pid = x.pid;
    const at = finSel.indexOf(x.pid);
    b.setAttribute('aria-pressed', String(at >= 0));
    const a = document.createElement('b'); a.textContent = x.pid === pid ? `${x.name} (Ty)` : x.name;
    const n = document.createElement('small'); n.textContent = at === 0 ? 'gra pierwszy' : at === 1 ? 'gra drugi' : '';
    b.append(a, n);
    return b;
  }));
  $('j-finpick-ok').disabled = finSel.length < Math.min(2, t.options.length);
}
$('j-finpick-list').addEventListener('click', (e) => {
  const b = e.target.closest('.j-prop');
  if (!b) return;
  const id = b.dataset.pid;
  finSel = finSel.includes(id) ? finSel.filter((x) => x !== id) : [...finSel, id].slice(-2);
  renderFinPick(pstate?.turn || {}, true);
});
$('j-finpick-ok').addEventListener('click', () => {
  link?.send({ t: 'finpick', pid, pick: finSel });
  $('j-finpick').hidden = true;
  $('j-status').textContent = 'Wybrane – Karol ogłasza finalistów!';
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
  buzzPhone(80);
});

function sendAnswer(text) {
  const t = spokenPunctuation(text);
  if (!t) return;
  link?.send({ t: 'answer', pid, text: t });
  sentFor = lastTurnKey;
  $('j-live').textContent = `„${t}”`;
  $('j-text').value = '';
  $('j-send').classList.remove('pulse');
  render();
}
$('j-send').addEventListener('click', () => sendAnswer($('j-text').value));
$('j-skip').addEventListener('click', () => sendAnswer('dalej'));
$('j-text').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendAnswer($('j-text').value); });

// Finał (Jan): mikrofon finalisty włączony przez cały finał, bez klikania przy każdym pytaniu.
// Odpowiedź liczy się tylko, gdy biegnie zegar (Karol skończył czytać), więc głos Karola z TV nie jest odpowiedzią;
// wypowiedź podobna do treści pytania też jest pomijana. Po finale mikrofon się wyłącza.
// iPhone/iPad (Safari): ciągłe rozpoznawanie mowy zawodzi, więc w finale mikrofon działa jak w rundach – dotknij i mów.
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let finMic = null;
let finMicBlocked = false;
const normQ = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ł ]/g, ' ').replace(/\s+/g, ' ').trim();
// Jan 24.12: rozpoznana odpowiedź trafia do pola, a gracz zatwierdza ją przyciskiem „Wyślij” (bez automatu i bez warunku zegara,
// który gubił odpowiedzi). Wypowiedź podobna do treści pytania (głos Karola z TV) jest pomijana.
function finaleHeard(text) {
  const s = pstate;
  const t = s?.turn;
  if (!t || t.mode !== 'finale' || !t.pids?.includes(pid)) return;
  const a = normQ(text);
  const q = normQ(s.question);
  if (!a || (q && a.length > 8 && (q.includes(a) || a.includes(q)))) return; // to było pytanie z TV
  $('j-text').value = spokenPunctuation(text);
  $('j-live').textContent = 'Usłyszałem – sprawdź i kliknij „Wyślij”';
  $('j-send').classList.add('pulse');
}
function startFinaleMic() {
  if (finMic || !recognitionCtor()) return false;
  finMic = listenContinuous({
    onFinal: finaleHeard,
    onInterim: (x) => { if (x) $('j-text').value = x; },
    onError: () => { finMic = null; finMicBlocked = true; $('j-mic').classList.remove('on'); render(); }, // dalej mikrofon włącza przycisk
  });
  if (finMic) { $('j-mic').classList.add('on'); $('j-live').textContent = 'Mikrofon włączony na cały finał – mów odpowiedzi!'; }
  return !!finMic;
}
function stopFinaleMic() { finMic?.stop(); finMic = null; $('j-mic').classList.remove('on'); }
function syncFinaleMic(t, mine) {
  const inFinale = pstate?.status === 'finale' && t.mode === 'finale' && mine;
  // Między pytaniami (Karol czyta) mikrofon zostaje; wyłącza się po finale albo gdy gra druga osoba.
  if (!inFinale) { if (finMic && (pstate?.status !== 'finale' || (t.mode === 'finale' && !mine))) stopFinaleMic(); return; }
  if (!finMic && !finMicBlocked && !IOS) startFinaleMic(); // iPhone: ciągłe rozpoznawanie nie działa – mikrofon na dotknięcie, jak w rundach // gdy przeglądarka nie pozwoli bez dotknięcia, przycisk mikrofonu włączy go na cały finał
}

// Mikrofon: rozpoznawanie mowy przeglądarki, a gdy go nie ma – nagranie i zamiana na tekst przez Gemini.
$('j-mic').addEventListener('click', async () => {
  const btn = $('j-mic');
  if (pstate?.turn?.mode === 'finale' && recognitionCtor() && !IOS) { if (finMic) stopFinaleMic(); else { finMicBlocked = false; startFinaleMic(); } return; }
  if (listening) { listening.stop(); return; }
  const turn = lastTurnKey;
  // Wynik liczy się tylko w tej samej kolejce i gdy nic jeszcze nie wysłano.
  const heard = (x) => {
    if (pstate?.turn?.mode === 'finale') { // finał: tekst do pola, gracz zatwierdza „Wyślij”
      $('j-text').value = spokenPunctuation(x); $('j-live').textContent = 'Usłyszałem – sprawdź i kliknij „Wyślij”'; $('j-send').classList.add('pulse'); return;
    }
    if (lastTurnKey === turn && sentFor !== turn) sendAnswer(x);
  };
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
    if (text) heard(text); else $('j-live').textContent = 'Nic nie usłyszałem – spróbuj jeszcze raz albo wpisz.';
  } catch (e) {
    if (recognitionCtor() && /niedostępne|usługą|not-allowed|Błąd/.test(e.message)) {
      try { const text = await recordAndTranscribe(); if (text) { heard(text); return; } } catch (e2) { $('j-live').textContent = e2.message; }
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
    if (up) { link.send({ t: 'hello', pid, snap: snapMeta() }); if (profile && (joined || !$('j-game').hidden)) sendJoin(); }
  };
  link.onMessage((msg) => {
    if (msg.t === 'pstate') {
      pstate = msg;
      setClock(msg.clock);
      if (joined && profile && !msg.players.some((p) => p.id === pid)) sendJoin(); // panel nas nie zna (np. nowa gra)
      render();
      renderCall();
      renderGifts(msg.gifts?.[pid] || []);
    }
    if (msg.t === 'snap' && msg.snap?.state) save(SNAP_KEY, { at: Date.now(), snap: msg.snap });
    if (msg.t === 'needSnap' && msg.pid === pid) { const s = load(SNAP_KEY); if (s?.snap) link.send({ t: 'snapOffer', pid, snap: s.snap, at: s.at }); }
    if (msg.t === 'snapClear') remove(SNAP_KEY); // gra zakończona na TV – stara kopia już niepotrzebna
    if (msg.t === 'ended' && joined) { // „Zakończ grę” na TV: koniec udziału; do nowej gry dołącza się od nowa
      joined = false;
      remove(SNAP_KEY);
      save(OUT_KEY, true);
      showForm();
    }
    if (msg.t === 'adopt' && msg.from === pid && /^p[a-z0-9]{6,40}$/.test(String(msg.to || ''))) { pid = msg.to; save(PID_KEY, pid); sentFor = ''; lastTurnKey = ''; sendJoin(); render(); }
    if (msg.t === 'nope' && msg.pid === pid) { sentFor = ''; $('j-live').textContent = 'To nie Twoja kolej.'; render(); }
  });
  await link.start();
  setInterval(() => { if (link.up) link.send({ t: 'hello', pid, snap: snapMeta() }); }, 15000);
}

if (profile?.name && !load(OUT_KEY)) showGame(); else showForm();
connect();

// Nowy kod z innego ekranu (np. laptop zamiast TV) otwarty w tej samej karcie: łączymy się od nowa.
addEventListener('hashchange', () => {
  const next = extractJoinCode(location.hash);
  if (next && next !== code) location.reload();
});

// Wibracja tylko po pierwszym dotknięciu ekranu – inaczej przeglądarka ją blokuje i zgłasza błąd.
function buzzPhone(ms) { if (navigator.userActivation?.hasBeenActive !== false) navigator.vibrate?.(ms); }

// ——— Nowa wersja strony: telefon sam się przeładowuje, ale tylko poza grą (poczekalnia albo koniec gry), jak TV ———
let phoneVersion = null;
async function fetchPhoneVersion() {
  try { const r = await fetch(new URL('../version.json', location.href).href + '?t=' + Date.now(), { cache: 'no-store' }); return r.ok ? (await r.json()).v : null; } catch { return null; }
}
fetchPhoneVersion().then((v) => { phoneVersion = v; });
setInterval(async () => {
  if (!phoneVersion || document.hidden) return;
  const v = await fetchPhoneVersion();
  const st = pstate?.status;
  const between = !pstate || st === 'setup' || st === 'finished';
  if (v && v !== phoneVersion && between && joined && !$('j-game').hidden) location.reload(); // nie w trakcie edycji profilu ani zdjęcia
}, 60000);
