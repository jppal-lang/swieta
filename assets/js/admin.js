// Panel prowadzącego: źródło prawdy o stanie gry. Każda zmiana jest zapisywana lokalnie
// i wysyłana do ekranu TV jako pełny widok (spójność wyników na obu urządzeniach).
import { fixTeamPhrase } from './core/teamnames.js';
import { dramaQuestion, moreQuestion } from './core/qtalk.js';
import { reduce, createInitialState, tvView, currentPlayer, other, isFinalRound, isTiebreak, sanitizePlayer, newId, nextStep, answersFor, leadingTeam, teamPlayers, multiplierFor, finaleOutcome } from './core/engine.js';
import { Host, HOST_NAME } from './core/host.js';
import { matchAnswer, normalizeText } from './core/normalize.js';
import { repairQuestion } from './core/qcheck.js';
import { QuestionBank, CATEGORIES, loadOverrides, saveOverrides } from './core/questions.js';
import { requirePin, isUnlocked } from './ui/gate.js';
import { drawTeams, ageGroupOf } from './core/teams.js';
import { AiClient } from './net/ai.js';
import { startStereoMeter, listInputs } from './ui/stereo.js';
import { PlayersChannel, joinUrl, validPhoto } from './net/players.js';
import { stepSituation, answerSituation, eventSituation, chatSituation, chatReactSituation, capWords } from './core/aiprompts.js';
import { cityTheme } from './core/cities.js';
import { loadGame, saveGame, load, save, remove, KEYS, buildExport, parseImport, wipeAll } from './core/storage.js';
import { Hub, PeerLink, deviceSettings, saveDeviceSettings, webrtcSupported } from './net/link.js';
import { qrSvg, scanQr, extractCode } from './ui/qr.js';
import { recognitionCtor, recognitionMode, installLocalRecognition, listenOnce, speak, stopSpeaking, ttsStatus, onVoicesReady } from './ui/audio.js';
import { RelayLink, extractRoomCode, relaySupported } from './net/relay.js';
import { $, $$, esc, toast, guard, download } from './ui/dom.js';
import { stripTags } from './core/stock.js';
import { judge, judgeFinale, faceoffWinner, speechMs, acceptSnapshot } from './core/autopilot.js';

// Tryb „mózg”: panel działa niewidocznie w ekranie TV i Karol prowadzi grę sam.
const BRAIN = /[#&]brain\b/.test(location.hash);
// Testy: przyspieszone tempo Karola (tylko na localhost)
const FAST = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && load('familiada.test.fast') ? 1 : 0;
/** Minimum graczy, żeby gra miała sens (Jan: 6). W szybkich testach lokalnych mniej. */
const MIN_PLAYERS = FAST ? 3 : 6;
const MISSING_PL = ['', 'jednego gracza', 'dwóch graczy', 'trzech graczy', 'czterech graczy', 'pięciu graczy', 'sześciu graczy'];
const missingPlayers = () => Math.max(0, MIN_PLAYERS - state.players.length);
const SPEECH_K = FAST ? 0.05 : 1;
const WAIT_K = FAST ? 0.25 : 1;
if (BRAIN) document.documentElement.classList.add('brain');

const UNDO_LIMIT = 25;

let state = loadGame() || createInitialState();
let undoStack = load(KEYS.undo) || [];
let bank;
let host;
let lastEvents = [];
let interview = load(KEYS.interview) || null;
const hub = new Hub('admin');
let relay = null;      // łącze przez przekaźnik (tryb „sam telewizor”)
let tvTts = null;      // czy ekran TV ma polski głos ('ok' | 'no-polish-voice' | 'unsupported')
const RELAY_KEY = 'familiada.swieta.relay.admin.v1';
let pendingRelay = null;

const ai = new AiClient(() => state?.settings);
let aiToken = 0; // nowsza kwestia unieważnia spóźnioną odpowiedź AI

// ———————————————————— Start ————————————————————
async function boot() {
  try {
    const [qRes, hRes] = await Promise.all([fetch('../data/questions.json'), fetch('../data/host-lines.json')]);
    if (!qRes.ok || !hRes.ok) throw new Error('HTTP ' + qRes.status + '/' + hRes.status);
    bank = new QuestionBank(await qRes.json(), loadOverrides());
    host = new Host(await hRes.json());
  } catch (e) {
    $('#loading').textContent = 'Nie udało się wczytać danych gry (' + e.message + '). Odśwież stronę.';
    return;
  }
  $('#loading').hidden = true;
  if (!BRAIN) handlePairHash();
  await requirePin();
  if (BRAIN) {
    bindUi();
    renderAll();
    await ensurePlayersChannel();
    brainStart();
    return;
  }
  const wantDemo = location.hash === '#demo';
  if (wantDemo) history.replaceState(null, '', location.pathname);
  bindUi();
  renderAll();
  if (wantDemo) startDemo();
  ensurePlayersChannel();
  const saved = pendingRelay || load(RELAY_KEY);
  pendingRelay = null;
  if (!relay && saved && extractRoomCode(saved)) connectRelay(extractRoomCode(saved));
  showTab(sessionStorage.getItem('familiada.tab') || 'game');
}

// ———————————————————— Akcje i synchronizacja ————————————————————
function persist() {
  saveGame(state);
  save(KEYS.undo, undoStack);
  if (BRAIN) { save(BRAIN_AT_KEY, Date.now()); queueSnapshot(); }
}

function broadcast(events = [], say = null) {
  const view = tvView(state);
  view.join = playersCh ? joinUrl(playersCh.code) : null;
  view.clock = clockInfo();
  hub.send({ t: 'update', view, events, say });
  // +2,5 s na pobranie nagrania (lektor AI zaczyna mówić z opóźnieniem).
  if (say) { lastSayAt = Date.now(); speechBusyUntil = Math.max(speechBusyUntil, lastSayAt + (speechMs(say.text) + 2500) * SPEECH_K); speakOnPhone(say); }
  sendPlayersState();
}

// ———————————————————— Telefony graczy ————————————————————
const PLAYERS_CODE_KEY = 'familiada.swieta.players.code.v1';
const PHOTOS_KEY = 'familiada.swieta.photos.v1';
let playersCh = null;
let photos = load(PHOTOS_KEY) || {};
const leftTeams = new Map(); // gracze, którzy wyszli w trakcie gry: pid -> drużyna (wracają do niej)
const botAct = new Map(); // wirtualni goście: klucz ruchu -> czas reakcji (ten sam ruch nie idzie dwa razy)
let buzz = null; // { pid, round } – kto pierwszy nacisnął w pojedynku
let questionShown = -2; // runda, której pytanie Karol już przeczytał (-1 = czyta)
let apReading = -2;     // runda, której pytanie Karol właśnie czyta (autopilot)
let revealTimer = null;
let readingSince = 0; // kiedy Karol zaczął czytać pytanie
function markQuestionShown() {
  clearTimeout(revealTimer);
  if (questionShown !== -1) return;
  // W przyspieszonych testach „czytanie” trwałoby ułamek sekundy i nikt nie zdążyłby kliknąć „Znam!”: trzymamy minimum.
  const rest = FAST ? readingSince + 2500 - Date.now() : 0;
  if (rest > 0) { revealTimer = setTimeout(markQuestionShown, rest); return; }
  questionShown = state.game.roundIndex;
  sendPlayersState();
  if (BRAIN) apAfterChange();
}

async function ensurePlayersChannel() {
  if (playersCh || !PlayersChannel.supported()) return;
  let code = load(PLAYERS_CODE_KEY);
  if (!code) { code = PlayersChannel.create(relay?.broker ?? 0); save(PLAYERS_CODE_KEY, code); }
  try {
    playersCh = new PlayersChannel(code);
    playersCh.onMessage(onPlayerMsg);
    await playersCh.start();
  } catch (e) { console.warn('kanał graczy', e); playersCh = null; return; }
  broadcast();
  renderPeople();
}

function turnInfo() {
  const g = state.game;
  const r = state.round;
  const id = (p) => p?.id || null;
  if (apReady) return { mode: 'ready', pids: apReady.need.filter((id) => !apReady.got.has(id)) };
  // Rozmowa: telefon dostaje pole odpowiedzi dopiero, gdy Karol zadał pytanie (inaczej gracz odpowiada na tablicę „do rozmowy”).
  if (apChat?.phase === 'ask') return apChat.asked ? { mode: 'talk', pids: [apChat.pid] } : { mode: 'listen', pids: [] };
  if (interview) {
    const s = currentStep();
    if (s?.kind === 'ask' && s.pid) return { mode: 'talk', pids: [s.pid] };
    return { mode: 'idle', pids: [] };
  }
  if (state.finale && g.status === 'finale') {
    const f = state.finale;
    const pid = f.players?.[f.phase === 'p2' ? 1 : 0];
    // Kapitan wybiera finalistów (Jan): dwie osoby z drużyny, w kolejności, może też siebie.
    if (BRAIN && apFinPick && !apFinPick.done && f.phase === 'p1') return apFinPick.asked ? { mode: 'finpick', pids: [apFinPick.pid], options: apFinPick.options } : { mode: 'listen', pids: [] };
    // Finał Jana (24.12): obie osoby zostają, odpowiadają naraz, wpisując na telefonach.
    if (BRAIN && apF2?.mode === 'teams' && f.mode === 'teams') {
      if (apF2.stage === 'play') return { mode: 'fin2', pids: f.players.filter((x) => !apF2.doneSet.has(x)), qs: f.questions.map((q) => q.question), stage: 'play', teams: true };
      return { mode: 'listen', pids: [] };
    }
    if (BRAIN && apF2 && f.phase !== 'done') {
      const qs = f.questions.map((q) => q.question);
      if (apF2.stage === 'gate') return apF2.asked ? { mode: 'ready', pids: f.players.filter((x) => !apF2.ready.has(x)) } : { mode: 'listen', pids: [] };
      if (apF2.stage === 'play') return { mode: 'fin2', pids: f.players.filter((x, i) => !apF2.done[i]), qs, stage: 'play' };
      if (apF2.stage === 'fix' && apF2.fix && !apF2.fix.done) return { mode: 'fin2', pids: [apF2.fix.pid], qs, only: apF2.fix.qs, stage: 'fix' };
      return { mode: 'listen', pids: [] };
    }
    // Przed turą finalisty: „Gotowy” na telefonie (pierwszy po wyjściu drugiego z pokoju, drugi plecami do TV).
    if (BRAIN && apFin && !apFin.ready && apFin.key === f.phase) return apFin.gateAsked && pid ? { mode: 'ready', pids: [pid] } : { mode: 'listen', pids: [] };
    if (BRAIN && !apFin?.asked) return { mode: f.phase === 'done' ? 'idle' : 'listen', pids: [] };
    return pid ? { mode: 'finale', pids: [pid], try: apFin?.tries || 0 } : { mode: 'idle', pids: [] };
  }
  if (r && g.status === 'playing' && !g.paused) {
    // Po pojedynku zwycięzca decyduje: gramy czy oddajemy pytanie rywalom.
    // Przyciski „Gramy/Oddajemy” dopiero, gdy Karol zapowie decyzję (inaczej wybór przepada, zanim ktokolwiek go usłyszy).
    if (BRAIN && r.phase === 'faceoff' && apFo?.choice && !apFo.final) return apFo.choice.asked ? { mode: 'choice', pids: [apFo.choice.pid] } : { mode: 'listen', pids: [] };
    // Pojedynek: „Znam!” działa już w trakcie czytania pytania (Karol wtedy przerywa i czeka na odpowiedź).
    if (BRAIN && r.phase === 'faceoff' && questionShown === -1 && state.settings.faceoff !== false) {
      const both = [id(currentPlayer(state, 'A')), id(currentPlayer(state, 'B'))].filter(Boolean);
      if (!buzz || buzz.round !== g.roundIndex) return { mode: 'buzz', pids: both };
      if (apFo?.interrupted) return { mode: 'answer', pids: [buzz.pid], first: buzz.pid };
    }
    if (questionShown === -1) return { mode: 'listen', pids: [] };
    if (BRAIN && r.phase === 'faceoff' && (apFo?.control || apFo?.final)) return { mode: 'listen', pids: [] }; // pojedynek rozstrzygnięty
    if (r.phase === 'faceoff') {
      const both = [id(currentPlayer(state, 'A')), id(currentPlayer(state, 'B'))].filter(Boolean);
      if (state.settings.faceoff !== false && (!buzz || buzz.round !== g.roundIndex)) return { mode: 'buzz', pids: both };
      return { mode: 'answer', pids: BRAIN && buzz?.pid ? [buzz.pid] : both, first: buzz?.pid || null };
    }
    if (r.phase === 'play') return { mode: 'answer', pids: [id(currentPlayer(state, r.controlling))].filter(Boolean) };
    if (r.phase === 'steal' && BRAIN) {
      // Przejęcie (Jan): każdy z drużyny podaje propozycję, widzi je tylko kapitan i on wybiera jedną.
      if (!apSteal || apSteal.round !== g.roundIndex || !apSteal.asked || apSteal.picked) return { mode: 'listen', pids: [] };
      return { mode: 'answer', pids: teamPlayers(state, other(r.controlling)).map((p) => p.id), propose: true,
        pick: { pid: apSteal.pid, props: apSteal.props.map(({ pid, name, text }) => ({ pid, name, text })) } };
    }
    if (r.phase === 'steal') return { mode: 'answer', pids: teamPlayers(state, other(r.controlling)).map((p) => p.id) };
  }
  return { mode: 'idle', pids: [] };
}

function sendPlayersState() {
  if (!playersCh) return;
  const r = state.round;
  playersCh.send({
    t: 'pstate',
    status: state.game.status,
    teams: state.teams.map((t) => ({ id: t.id, name: t.name, score: t.score })),
    players: state.players.map((p) => ({ id: p.id, name: p.name, team: p.team })),
    turn: turnInfo(),
    clock: clockInfo(),
    confer: r && state.game.status === 'playing' && ((r.phase === 'play' && r.strikes >= 2) || r.phase === 'steal') ? other(r.controlling) : null,
    // propozycje drużyny z narady – widzi je cała drużyna na telefonach
    confProps: BRAIN && r && state.game.status === 'playing' && r.phase === 'play' && r.strikes >= 2 ? (apPre?.round === state.game.roundIndex && apPre.team === other(r.controlling) ? apPre.props.map(({ pid, name, text }) => ({ pid, name, text })) : []) : null,
    question: state.game.status === 'finale' ? (BRAIN && state.finale?.phase !== 'done' && apFin?.asked ? state.finale.questions[finQ]?.question || null : null) : questionShown === -1 ? null : r?.question || null,
    line: stripTags(state.host.line?.text || ''),
    canStart: BRAIN && state.game.status === 'setup' && !interview && missingPlayers() === 0,
    missing: missingPlayers(),
    minPlayers: MIN_PLAYERS,
    karol: BRAIN,
    aiUrl: state.settings.ai?.url || '',
    // Jan 27.12: zdjęcia trafiają na telefony dopiero na koniec, po wszystkich planszach nagród na TV
    gifts: (state.game.status === 'finished' || state.game.status === 'finale') && (state.finale?.mode !== 'teams' || !state.finale?.awards || state.finale.awardShow === 'done') ? awardImgs.gifts : null, // id zdjęć po finale: telefon pokazuje tylko swoje
  });
}

function sendPhotosToTv() {
  const map = {};
  for (const p of state.players) if (photos[p.id]) map[p.id] = photos[p.id];
  if (Object.keys(map).length) hub.send({ t: 'photos', map });
}

function onPlayerMsg(msg) {
  const pid = String(msg.pid || '');
  if (!/^p[a-z0-9]{6,40}$/.test(pid)) return;
  const p = state.players.find((x) => x.id === pid);
  switch (msg.t) {
    case 'hello': sendPlayersState(); if (BRAIN) brainSnapCheck(pid, msg.snap); break;
    case 'start': if (BRAIN && p) brainStartGame(p); break;
    case 'snapOffer': if (BRAIN && !(Number(msg.at) > 0 && Number(msg.at) < (load(RESET_AT_KEY) || 0))) brainAdoptSnap(msg.snap); break;
    case 'join': {
      const prof = msg.profile || {};
      const name = String(prof.name || '').trim().slice(0, 40);
      if (!name) return;
      // Jan 27.12 (gra na żywo): telefon zgubił swój identyfikator (np. tryb prywatny, inna przeglądarka) i wrócił jako
      // nowa osoba bez drużyny – a w grze czekano na „starego” gracza. Ta sama nazwa = ta sama osoba: telefon przejmuje jej miejsce.
      if (!p?.team) {
        const old = state.players.find((x) => !x.bot && x.id !== pid && x.team && normalizeText(x.name) === normalizeText(name));
        if (old) {
          if (p) dispatch({ type: 'REMOVE_PLAYER', pid }, { speak: false, undoable: false });
          if (validPhoto(msg.photo)) { photos[old.id] = msg.photo; save(PHOTOS_KEY, photos); }
          playersCh?.send({ t: 'adopt', from: pid, to: old.id });
          sendPlayersState();
          return;
        }
      }
      // Powrót po „Wyjdź z gry”: ta sama osoba wraca do swojej drużyny.
      const back = leftTeams.get(pid);
      const team = p?.team ?? (back && state.game.status !== 'setup' ? back : null) ?? (state.settings.teamsAfterTalk === false ? autoTeam() : null);
      leftTeams.delete(pid);
      if (validPhoto(msg.photo)) { photos[pid] = msg.photo; save(PHOTOS_KEY, photos); }
      // Prawdziwa osoba ma pierwszeństwo do imienia: wirtualny gość o tym samym imieniu dostaje inne.
      const twin = state.players.find((x) => x.bot && x.id !== pid && normalizeText(x.name) === normalizeText(name));
      if (twin) {
        const taken = new Set([...state.players.map((x) => normalizeText(x.name)), normalizeText(name)]);
        const alt = BOT_POOL.find((b) => !taken.has(normalizeText(b.name)));
        if (alt) dispatch({ type: 'UPSERT_PLAYER', player: sanitizePlayer({ ...twin, name: alt.name, age: alt.age, job: alt.job, hobbies: alt.hobbies }) }, { speak: false, undoable: false });
      }
      dispatch({ type: 'UPSERT_PLAYER', player: sanitizePlayer({ ...(p || {}), id: pid, name, age: prof.age, job: prof.job, city: prof.city, hobbies: prof.hobbies, taboo: prof.taboo, team, phone: true }) }, { speak: false, undoable: false });
      sendPhotosToTv();
      if (!p) toast(`📱 ${name} dołącza do gry`, 'ok');
      sendPlayersState();
      if (BRAIN) brainSnapCheck(pid, msg.snap);
      break;
    }
    case 'ready': if (BRAIN && apF2?.stage === 'gate' && state.finale?.players.includes(pid)) { apF2.ready.add(pid); sendPlayersState(); apF2Drive(); break; }
      if (BRAIN) { if (apFin && !apFin.ready && apFin.gateAsked && state.finale?.players[finP()] === pid) apFinGo(); else apReadyMark(pid); } break;
    case 'leave': {
      if (!p) return;
      if (p.team) leftTeams.set(pid, p.team);
      dispatch({ type: 'REMOVE_PLAYER', pid: pid }, { speak: false, undoable: false });
      delete photos[pid]; save(PHOTOS_KEY, photos);
      sendPhotosToTv();
      toast(`📱 ${p.name} wychodzi z gry`);
      if (BRAIN && apFo?.expect === pid) apTimeout();
      sendPlayersState();
      break;
    }
    case 'choice': if (BRAIN && apFo?.choice?.pid === pid && !apFo.final) apDecide(msg.play !== false); break;
    case 'buzz': {
      const t = turnInfo();
      if (t.mode !== 'buzz' || !t.pids.includes(pid) || !p) return;
      buzz = { pid, round: state.game.roundIndex };
      buzzWins[pid] = (buzzWins[pid] || 0) + 1;
      const tn = teamName(p.team);
      toast(`🔔 Pierwsza ręka: ${p.name} (${tn})`, 'ok');
      setHostLine({ id: 'buzz-' + Date.now(), text: `Pierwsza ręka w górze: ${p.name}! Słuchamy, drużyna ${tn}.`, at: Date.now() }, { player: pid });
      hub.send({ t: 'buzz', pid, name: p.name, team: p.team });
      if (BRAIN) apOnBuzz(pid);
      sendPlayersState();
      break;
    }
    case 'finpick': if (BRAIN && apFinPick && !apFinPick.done && apFinPick.pid === pid && Array.isArray(msg.pick)) apFinPickDone(msg.pick.map(String)); break;
    case 'prop': { // propozycja wpisana podczas narady (po 2. błędzie rywali)
      const text = String(msg.text || '').trim().slice(0, 60);
      const r = state.round;
      if (!BRAIN || !text || !p || !r || state.game.status !== 'playing') break;
      const team = other(r.controlling);
      if (p.team !== team) break;
      const add = (list) => { const old = list.find((x) => x.pid === p.id); if (old) old.text = text; else list.push({ pid: p.id, name: p.name, text }); };
      if (r.phase === 'play' && r.strikes >= 2) {
        if (!apPre || apPre.round !== state.game.roundIndex || apPre.team !== team) apPre = { round: state.game.roundIndex, team, props: [] };
        add(apPre.props);
      } else if (r.phase === 'steal' && apSteal && !apSteal.picked && apSteal.team === team && p.id !== apSteal.pid) { add(apSteal.props); if (apSteal.asked) sendStealProps(); }
      else break;
      sendPlayersState();
      break;
    }
    case 'fin2': { // odpowiedź wpisana w finale: { q, text }
      const f = state.finale;
      if (!BRAIN || !apF2 || !f) break;
      const q = Number(msg.q);
      const text = String(msg.text || '').trim().slice(0, 60);
      if (!f.questions[q] || !text) break;
      if (apF2.mode === 'teams') {
        if (apF2.stage === 'play' && f.players.includes(pid)) {
          (apF2.ansBy[pid] ||= {})[q] = text;
          const n = Object.values(apF2.ansBy[pid]).filter((x) => x && !SKIP.test(x)).length;
          dispatch({ type: 'FINALE_T_PROGRESS', player: pid, n }, { undoable: false, speak: false });
        }
        break;
      }
      if (apF2.stage === 'play') { const i = f.players.indexOf(pid); if (i >= 0 && !apF2.done[i]) apF2.ans[i][q] = text; }
      else if (apF2.stage === 'fix' && apF2.fix?.pid === pid && apF2.fix.qs.includes(q)) apF2.fix.ans[q] = text;
      break;
    }
    case 'fin2done': {
      if (!BRAIN || !apF2 || !state.finale) break;
      if (apF2.mode === 'teams') {
        if (apF2.stage === 'play' && state.finale.players.includes(pid)) {
          apF2.doneSet.add(pid);
          const n = Object.values(apF2.ansBy[pid] || {}).filter((x) => x && !SKIP.test(x)).length;
          dispatch({ type: 'FINALE_T_PROGRESS', player: pid, n, done: true }, { undoable: false, speak: false });
        }
        sendPlayersState();
        if (apF2.stage === 'play' && state.finale.players.every((x) => apF2.doneSet.has(x))) apTTimeUp(); // wszyscy skończyli przed czasem
        break;
      }
      if (apF2.stage === 'play') { const i = state.finale.players.indexOf(pid); if (i >= 0) apF2.done[i] = true; }
      else if (apF2.stage === 'fix' && apF2.fix?.pid === pid) apF2.fix.done = true;
      sendPlayersState();
      apF2Drive();
      break;
    }
    case 'pick': if (BRAIN && apSteal && !apSteal.picked && apSteal.pid === pid) { const pr = apSteal.props.find((x) => x.pid === msg.of); if (pr) apStealPick(pr); } break;
    case 'answer': {
      const text = String(msg.text || '').trim().slice(0, 120);
      const t = turnInfo();
      if (!text || !t.pids.includes(pid) || !p) { playersCh?.send({ t: 'nope', pid }); return; }
      if (BRAIN) { if (!apAnswer(p, text, t)) playersCh?.send({ t: 'nope', pid }); break; }
      if (t.mode === 'talk') { $('#talk-input').value = text; saveTalkAnswer(); break; }
      if (t.mode === 'finale') { $('#fin-input').value = text; finCheck(); toast(`📱 ${p.name}: „${text}”`); break; }
      if (t.mode === 'answer' || t.mode === 'buzz') {
        showTab('game');
        $('#answer-input').value = text;
        checkAnswer();
        $('#phone-answer').textContent = `📱 ${p.name} (${teamName(p.team)}): „${text}” – zatwierdź trafienie albo błąd`;
        $('#phone-answer').hidden = false;
      }
      break;
    }
    default: break;
  }
}

function renderPlayersJoin() {
  const box = $('#players-join');
  if (!box) return;
  const n = state.players.filter((p) => p.phone).length;
  box.innerHTML = playersCh
    ? `📱 Gracze dołączają swoim telefonem: QR „Dołącz do gry” na ekranie TV${n ? ` · dołączyło: <b>${n}</b>` : ''}. <a href="${esc(joinUrl(playersCh.code))}" target="_blank" rel="noopener">link</a>`
    : '📱 Telefony graczy: połącz najpierw TV z panelem (przekaźnik).';
}

// ——— Głos Karola: na TV, na telefonie albo na obu ———
function voiceOut() { return deviceSettings().voiceOut || 'auto'; }
function phoneSpeaks() {
  const o = voiceOut();
  if (o === 'phone' || o === 'both') return true;
  if (o === 'tv') return false;
  // auto: telefon mówi, gdy TV jest połączony, ale nie ma polskiego głosu
  return hub.isConnected() && tvTts !== null && tvTts !== 'ok';
}
function renderVoiceInfo() {
  const el = $('#voice-info');
  if (!el) return;
  const tv = tvTts === 'ok' ? 'TV ma polski głos.' : tvTts ? 'TV nie ma polskiego głosu.' : 'Stan głosu TV: nieznany (TV niepołączony).';
  const ph = ttsStatus() === 'ok' ? 'Telefon ma polski głos.' : 'Telefon nie ma polskiego głosu.';
  el.textContent = `${tv} ${ph} ${phoneSpeaks() ? 'Teraz mówi telefon.' : ''}`.trim();
}
function speakOnPhone(line, force = false) {
  if (BRAIN) return;
  if (!line?.text || state.settings.voice.muted) return;
  if (!force && !phoneSpeaks()) return;
  speak(stripTags(line.text), { rate: state.settings.voice.rate ?? 1, volume: state.settings.voice.volume ?? 1 });
}

/**
 * Wykonuje akcję silnika, dobiera kwestię prowadzącego, zapisuje i wysyła na TV.
 * @returns {boolean} czy stan się zmienił
 */
function dispatch(action, { undoable = true, speak = true } = {}) {
  let res;
  try {
    res = reduce(state, { id: action.id || newId('a'), ...action });
  } catch (e) {
    toast(e.message, 'err');
    return false;
  }
  if (res.ignored) return false;
  if (undoable) {
    undoStack.push(state);
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  }
  state = res.state;
  let line = null;
  let aiSit = null;
  if (speak && res.events.length) {
    lastEvents = res.events;
    line = lineForEvents(res.events);
    aiSit = line && ai.available ? eventSituation(res.events, state) : null;
    if (aiSit) { aiSit.fallback = line; line = null; }
    // Drugi błąd: drużyna przeciwna może już się naradzać (jak w teleturnieju) – Karol zawsze to mówi.
    const s2 = res.events.find((e) => e.type === 'strike' && e.strikes === 2);
    if (s2 && (line || aiSit?.fallback)) {
      const base = line || aiSit.fallback;
      line = { ...base, text: fixTeamPhrase(`${base.text} Drużyna ${teamName(other(s2.team))}, możecie się już naradzać!`) };
      aiSit = null;
    }
    if (line && res.events.some((e) => e.type === 'roundStart') && state.round?.question) {
      // W pojedynku część pytań z zawieszeniem głosu przed końcówką („Co robimy… w szkole!”) – tylko gdzie brzmi naturalnie.
      const drama = BRAIN && state.round.phase === 'faceoff' && Math.random() < 0.6 ? dramaQuestion(state.round.question) : null;
      const lead = state.round.phase === 'faceoff' ? FACEOFF_LEAD[Math.floor(Math.random() * FACEOFF_LEAD.length)] : 'Pytanie:';
      line = { ...line, text: `${line.text} ${lead} ${drama || state.round.question}`, reveal: 'question' };
      questionShown = -1;
      readingSince = Date.now();
      apReading = state.game.roundIndex;
      clearTimeout(revealTimer);
      revealTimer = setTimeout(() => markQuestionShown(), (4500 + line.text.length * 85) * SPEECH_K); // zapas na lektora AI
    }
    if (line) { aiToken++; state = reduce(state, { type: 'HOST_LINE', line }).state; logKarol(line); }
  }
  persist();
  broadcast(res.events, line);
  renderAll();
  if (aiSit) sayWithAi(aiSit, aiSit.fallback, { timeout: 4000 });
  if (BRAIN) apAfterChange();
  return true;
}

/** Kwestia z AI (albo szablon, gdy AI nie zdąży). Spóźniona odpowiedź nie nadpisze nowszej kwestii. */
async function sayWithAi(sit, fallback, { timeout = 6000, player = null, onDone, suffix = '', maxWords = 0, question = false } = {}) {
  const token = ++aiToken;
  const { fallback: _f, ...data } = sit;
  $('#host-line').classList.add('thinking');
  aiBusy++;
  let line = null;
  try { line = await ai.line(data, timeout); } finally { aiBusy--; }
  if (line && maxWords) { const cut = capWords(line.text, maxWords, { question }); line = cut ? { ...line, text: cut } : null; } // za długie = zapasowa kwestia
  $('#host-line').classList.remove('thinking');
  if (token !== aiToken) return;
  const l = line ? { ...line, text: line.text + suffix, src: 'ai' } : fallback;
  if (l) setHostLine(l, player ? { player } : {});
  renderAiStatus();
  onDone?.();
}

function lineForEvents(events) {
  const absurd = apAbsurd;
  apAbsurd = false;
  for (const ev of events) {
    if (absurd && ev.type === 'strike' && ev.strikes < 3) { const l = host.pick('miss_absurd', state, {}); if (l) return l; }
    const l = host.lineForEvent(ev, state);
    if (l) return l;
  }
  return null;
}

function setHostLine(line, extra = {}) {
  if (!line) return;
  const l = { ...line, ...extra, text: fixTeamPhrase(line.text), at: Date.now() };
  state = reduce(state, { type: 'HOST_LINE', line: l }).state;
  logKarol(l);
  persist();
  broadcast([], l);
  renderHost();
}

// ——— Log wypowiedzi Karola (tylko na tym urządzeniu; TV: Ustawienia → „Pobierz log Karola”) ———
const KAROL_LOG_KEY = 'familiada.swieta.karollog.v1';
// Log trzymamy w pamięci (TV pobiera go od Karola) i kopię w przeglądarce. Pamięć przeglądarki bywa pełna
// (zdjęcia graczy) – wtedy zostawiamy krótszą kopię, ale log w pamięci zostaje cały.
const karolLog = load(KAROL_LOG_KEY) || [];
function logKarol(l) {
  try {
    const r = state.round;
    const who = l.player ? state.players.find((p) => p.id === l.player)?.name : '';
    const src = l.src || (/^(call|check|pts|choice|nobuzz|fo)-/.test(l.id || '') ? 'kod' : l.id ? 'szablon' : 'kod');
    karolLog.push({ at: new Date(l.at || Date.now()).toISOString(), status: state.game.status, round: state.game.roundIndex + 1, phase: r?.phase || '', question: r?.question || '', to: who || '', src, text: l.text });
    if (karolLog.length > 3000) karolLog.splice(0, karolLog.length - 3000);
    if (!save(KAROL_LOG_KEY, karolLog)) save(KAROL_LOG_KEY, karolLog.slice(-400));
  } catch { /* log nie może zatrzymać gry */ }
}

function undo() {
  const prev = undoStack.pop();
  if (!prev) { toast('Nie ma czego cofnąć'); return; }
  const rev = state.rev + 1;
  state = { ...prev, rev };
  persist();
  broadcast([], null);
  renderAll();
  toast('Cofnięto ostatnią operację');
}

// Inna karta z panelem w tej samej przeglądarce zmieniła stan
addEventListener('storage', (e) => {
  if (e.key === KEYS.game && e.newValue) {
    const s = loadGame();
    if (s && s.rev > state.rev) { state = s; undoStack = load(KEYS.undo) || []; renderAll(); }
  }
});

// ———————————————————— Połączenie ————————————————————
hub.on('message', (msg, link) => {
  if (msg.t === 'speech' && msg.state === 'end' && msg.reveal) markQuestionShown();
  // Lektor zaczął mówić: do zgłoszenia końca Karol „mówi” (szacunek bywa krótszy niż prawdziwe nagranie
  // i wtedy następna kwestia ucinała poprzednią). Limit 45 s na wypadek, gdyby koniec nie dotarł.
  if (msg.t === 'speech' && msg.state === 'start') speechBusyUntil = Math.max(speechBusyUntil, Date.now() + 45000 * SPEECH_K);
  if (msg.t === 'speech' && msg.state === 'end' && Date.now() - lastSayAt > 900) speechBusyUntil = Date.now();
  if (BRAIN) brainHubMsg(msg, link);
  else if (msg.t === 'adopt' && msg.state) adoptFromKarol(msg);
  if (msg.t === 'ttsInfo' && msg.last) {
    const l = msg.last;
    const who = { elevenlabs: 'ElevenLabs', 'elevenlabs-v4': 'ElevenLabs v4, z emocjami', gemini: 'Gemini' }[String(l.provider || '').replace(/-cache$/, '')] || l.provider || '';
    $('#tts-status').textContent = l.ok ? `Lektor działa${who ? ` (${who})` : ''}.` : `Lektor nie odpowiada (${l.error || 'błąd'}) – mówi głos urządzenia.`;
  }
  if (msg.t === 'hello' && msg.role === 'tv') setTimeout(sendPhotosToTv, 300);
  if (msg.t === 'hello' && msg.role === 'tv') {
    if (msg.tts) { tvTts = msg.tts; renderVoiceInfo(); }
    link.send({ t: 'update', view: tvView(state), events: [], say: null });
  }
});
hub.on('connected', (link) => {
  link.send({ t: 'update', view: tvView(state), events: [], say: null });
  renderConn();
  if (link.kind === 'webrtc') { toast('Połączono z ekranem TV ✔', 'ok'); $('#dlg-pair').close(); }
  if (link.kind === 'relay') { toast('Połączono z telewizorem ✔', 'ok'); $('#dlg-pair').close(); }
});
hub.on('disconnected', (link) => {
  renderConn();
  if (link.kind === 'webrtc') toast('Utracono połączenie z TV. Stan gry jest bezpieczny — połącz ponownie (kod na TV).', 'err', 6000);
  if (link.kind === 'relay') toast('Telewizor nie odpowiada. Łączę ponownie… Stan gry jest bezpieczny.', 'err', 6000);
});
hub.on('status', () => { renderConn(); renderVoiceInfo(); if (!BRAIN) renderSettings(); });

function renderConn() {
  const s = hub.status();
  const on = s.webrtc + s.local > 0;
  $('#conn-dot').className = 'status-dot ' + (on ? 'on' : 'off');
  $('#conn-text').textContent = s.webrtc ? 'TV połączony' : s.local ? 'TV w tym urządzeniu' : relay ? 'Czekam na TV…' : 'TV niepołączony';
  const d = $('#conn-detail');
  if (d) d.textContent = on ? 'Połączenie aktywne. Wyniki są synchronizowane na bieżąco.' : 'Brak połączenia. Gra działa dalej na telefonie, a po połączeniu TV dostanie aktualny stan.';
}

async function acceptOfferCode(code) {
  if (!webrtcSupported()) { toast('Ta przeglądarka nie obsługuje WebRTC.', 'err'); return; }
  const dlg = $('#dlg-pair');
  if (!dlg.open) dlg.showModal();
  $('#pair-busy').hidden = false;
  $('#pair-answer').hidden = true;
  $('#pair-status').textContent = '';
  try {
    const peer = new PeerLink();
    const answer = await peer.acceptOffer(code);
    hub.addPeer(peer);
    $('#answer-qr').replaceChildren(qrSvg(answer, { ecc: 'M' }));
    $('#answer-code').textContent = answer;
    $('#pair-busy').hidden = true;
    $('#pair-answer').hidden = false;
    $('#pair-status').textContent = 'Czekam, aż TV odczyta kod…';
    $('#pair-status').className = 'pair-status';
    peer.on('open', () => { $('#pair-status').textContent = 'Połączono!'; $('#pair-status').className = 'pair-status ok'; });
  } catch (e) {
    $('#pair-busy').hidden = true;
    $('#pair-status').textContent = e.message;
    $('#pair-status').className = 'pair-status err';
  }
}

async function connectRelay(code) {
  if (!relaySupported()) { toast('Ta przeglądarka nie obsługuje szyfrowanego połączenia (WebSocket/WebCrypto).', 'err', 6000); return; }
  if (relay?.code === code) { toast('Łączę z telewizorem…'); return; }
  if (relay) { hub.removePeer(relay); relay = null; }
  let link;
  try { link = new RelayLink('admin', code); } catch (e) { toast(e.message, 'err'); return; }
  relay = link;
  save(RELAY_KEY, code);
  hub.addPeer(link);
  link.on('broker', (up) => { if (relay === link) renderConn(); if (!up && relay === link && !link.open) $('#conn-text').textContent = 'Brak internetu – ponawiam…'; });
  renderConn();
  toast('Łączę z telewizorem…');
  await link.start();
}

function handlePairHash() {
  const r = extractRoomCode(location.hash);
  const m = /[#&]p=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (!r && !m) return;
  history.replaceState(null, '', location.pathname + location.search); // nie zostawiamy kodu w historii
  if (r) { if (isUnlocked()) connectRelay(r); else pendingRelay = r; return; }
  acceptOfferCode(m[1]);
}
addEventListener('hashchange', handlePairHash);

let scanner = null;
function openScanner() {
  const dlg = $('#dlg-scan');
  dlg.showModal();
  scanner = scanQr($('#scan-video'), { facingMode: 'environment', accept: (t) => !!extractRoomCode(t) || /p=|^[A-Za-z0-9_-]{40,}$/.test(t.trim()) });
  scanner.result
    .then((text) => { dlg.close(); const r = extractRoomCode(text); if (r) connectRelay(r); else acceptOfferCode(extractCode(text)); })
    .catch((e) => { if (e.message !== 'Przerwano.') $('#scan-hint').textContent = e.message; });
}
function closeScanner() { scanner?.stop(); scanner = null; $('#dlg-scan').close(); }

function openLocalTv() {
  window.open(new URL('../tv/', location.href).href, 'familiada-tv', 'popup,width=1280,height=720');
  toast('Przeciągnij okno TV na ekran telewizora i włącz pełny ekran (F).');
}

// ———————————————————— Rozgrywka ————————————————————
// Pytania zagrane kiedykolwiek na tym urządzeniu (Jan 24.12: jutro bez powtórek z wcześniejszych gier).
// Osobno od stanu gry, więc „Zakończ grę” ani nowa gra ich nie czyszczą. Gdy pula się skończy, bank i tak coś dobierze.
const PLAYED_KEY = 'familiada.swieta.played.v1';
// Jan 26.12: zagrane pytanie nie wraca przez 24 miesiące. Zapis: { id: kiedy zagrane (ms) }; stara lista bez dat liczy się od teraz.
const PLAYED_FOR = 730 * 24 * 3600 * 1000;
function playedMap() {
  const a = load(PLAYED_KEY, {});
  if (Array.isArray(a)) { const now = Date.now(); const m = Object.fromEntries(a.map((id) => [id, now])); save(PLAYED_KEY, m); return m; }
  return a && typeof a === 'object' ? a : {};
}
function playedIds() { const m = playedMap(); const since = Date.now() - PLAYED_FOR; return Object.keys(m).filter((id) => m[id] >= since); }
function markPlayed(ids) { const m = playedMap(); const now = Date.now(); ids.forEach((id) => { m[id] = now; }); save(PLAYED_KEY, m); }
function usedEver() { return [...new Set([...state.game.usedQuestionIds, ...playedIds()])]; }
function startRound() {
  // Test „Sam finał” (przycisk w poczekalni): od razu finał dla drużyny z prawdziwymi graczami
  if (BRAIN && testMode === 'final' && state.game.status !== 'finale') {
    testMode = null;
    const human = state.players.find((p) => !p.bot && p.team);
    const team = human?.team || 'A';
    dispatch({ type: 'ADJUST_SCORE', team, delta: 250 }, { speak: false, undoable: false });
    return startFinale();
  }
  const q = bank.pickNext(state.settings, usedEver(), Math.random, answersFor(state.settings, state.game.roundIndex + 1));
  if (!q) { toast('Brak pytań do wylosowania', 'err'); return; }
  markPlayed([q.id]);
  dispatch({ type: 'START_ROUND', question: q });
  clearAnswerInput();
}

function nextAction() {
  const g = state.game;
  const r = state.round;
  if (g.status === 'finished') return;
  if (g.status === 'setup' || g.status === 'intro') return startRound();
  if (g.status === 'finale') return finaleNext();
  if (r && r.phase === 'done') {
    const step = nextStep(state);
    if (step === 'round' || step === 'tiebreak') return startRound();
    if (step === 'finale') return startFinale();
    return dispatch({ type: 'END_GAME' });
  }
  if (r && r.phase !== 'done') {
    if (!confirm('Zakończyć rundę teraz? Pula trafi do drużyny, która ma pytanie.')) return;
    dispatch({ type: 'AWARD', team: r.controlling });
  }
}

// ———————————————————— Finał ————————————————————
let finQ = 0; // bieżące pytanie finału (indeks)
let finTick = null;

function startFinale() {
  if ((state.settings.finale?.mode || 'teams') === 'teams') {
    // Finał drużynowy (Jan 26.12): grają wszyscy, drużyna na drużynę
    const n = state.settings.finale?.questions || 5;
    const used = usedEver();
    const qs = [];
    for (let i = 0; i < n; i++) { const q = bank.pickNext(state.settings, used, Math.random, 5); if (!q) break; used.push(q.id); qs.push(q); }
    finQ = 0;
    apFinPick = null; apF2 = null;
    markPlayed(qs.map((q) => q.id));
    dispatch({ type: 'FINALE_START', mode: 'teams', questions: qs }, { speak: false });
    if (BRAIN) apFinale();
    return;
  }
  const team = leadingTeam(state);
  if (!team) { toast('Remis – zagrajcie dogrywkę.', 'err'); return; }
  const n = state.settings.finale?.questions || 5;
  const used = usedEver();
  const qs = [];
  for (let i = 0; i < n; i++) {
    const q = bank.pickNext(state.settings, used, Math.random, 5);
    if (!q) break;
    used.push(q.id);
    qs.push(q);
  }
  // Domyślnie prawdziwi gracze przed wirtualnymi gośćmi (kapitan może potem wybrać innych).
  const members = teamPlayers(state, team);
  const ps = [...members.filter((p) => !p.bot), ...members.filter((p) => p.bot)].map((p) => p.id);
  finQ = 0;
  apFinPick = null; apF2 = null;
  markPlayed(qs.map((q) => q.id));
  dispatch({ type: 'FINALE_START', team, players: ps.slice(0, 2), questions: qs });
}

const finP = () => (state.finale?.phase === 'p2' ? 1 : 0);

function finaleNext() {
  const f = state.finale;
  if (!f) return;
  if (f.phase === 'p1') {
    if (f.entries[0].some((e) => e && !e.revealed) && !confirm('Nie wszystkie odpowiedzi pierwszej osoby są odsłonięte. Przejść dalej?')) return;
    finQ = 0;
    stopFinTimer(false);
    dispatch({ type: 'FINALE_NEXT' });
  } else if (f.phase === 'p2') {
    stopFinTimer(false);
    dispatch({ type: 'FINALE_END' });
  }
}

function finAdvance() {
  const f = state.finale;
  const p = finP();
  const n = f.questions.length;
  for (let k = 1; k <= n; k++) {
    const i = (finQ + k) % n;
    if (!f.entries[p][i]) { finQ = i; return; }
  }
}

function finRecord(ai, text) {
  const f = state.finale;
  if (!f || f.phase === 'done') return;
  const p = finP();
  const before = f.entries[p][finQ];
  dispatch({ type: 'FINALE_ENTRY', player: p, q: finQ, ai, text: text ?? $('#fin-input').value.trim() });
  if (state.finale.entries[p][finQ] && !before) finAdvance();
  $('#fin-input').value = '';
  $('#fin-suggest').innerHTML = '';
  renderFinale();
}

function finCheck() {
  const f = state.finale;
  if (!f) return;
  const text = $('#fin-input').value.trim();
  const q = f.questions[finQ];
  if (!text || !q) { $('#fin-suggest').innerHTML = ''; return; }
  const p1ai = f.entries[0][finQ]?.ai;
  const sugg = matchAnswer(text, q.answers).slice(0, 3);
  const chips = sugg.map((s) => {
    const dup = finP() === 1 && p1ai === s.index;
    return `<button class="chip ${dup ? 'warn' : 'ok'}" data-fin-ai="${s.index}" type="button">${dup ? '⚠ Powtórzone: ' : '✔ '}${esc(q.answers[s.index].text)} <small>${q.answers[s.index].points} pkt · ${s.label}</small></button>`;
  });
  chips.push(`<button class="chip" data-fin-ai="-1" type="button">✕ Brak na liście – 0 pkt</button>`);
  $('#fin-suggest').innerHTML = chips.join('');
}

function finTimerToggle() {
  const f = state.finale;
  if (!f) return;
  if (finTick) { stopFinTimer(true); return; }
  const secs = f.times[finP()] || 15;
  dispatch({ type: 'FINALE_TIMER', seconds: secs }, { undoable: false, speak: false });
  const end = Date.now() + secs * 1000;
  const tick = () => {
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    $('#fin-clock').textContent = left;
    $('#fin-clock').classList.toggle('low', left <= 5);
    if (left <= 0) stopFinTimer(false);
  };
  tick();
  finTick = setInterval(tick, 250);
  $('#fin-timer').textContent = '⏹ Stop';
}
function stopFinTimer(send) {
  clearInterval(finTick);
  finTick = null;
  $('#fin-timer').textContent = '⏱ Start';
  if (send && state.finale?.timer) dispatch({ type: 'FINALE_TIMER', stop: true }, { undoable: false, speak: false });
}

function renderFinale() {
  const f = state.finale;
  const show = !!f && (state.game.status === 'finale' || state.game.status === 'finished');
  $('#finale-live').hidden = !show;
  if (!show) return;
  if (f.mode === 'teams') {
    // Finał drużynowy prowadzi Karol; panel pokazuje tylko wynik
    $('#fin-title').textContent = 'Finał drużynowy';
    $('#fin-info').textContent = `${teamName('A')} ${f.totals.A} : ${f.totals.B} ${teamName('B')}` + (f.phase === 'play' ? ' · gracze wpisują odpowiedzi' : f.phase === 'done' ? ' · koniec' : ' · sprawdzamy');
    $('#fin-total').textContent = Math.max(f.totals.A, f.totals.B);
    $('#fin-players').hidden = true; $('#fin-say').hidden = true; $('#fin-timer').disabled = true;
    $('#fin-q-label').textContent = '';
    $('#fin-list').innerHTML = f.questions.map((q, i) => `<li><b>${i + 1}. ${esc(q.question)}</b></li>`).join('');
    return;
  }
  const p = finP();
  const name = (id) => state.players.find((x) => x.id === id)?.name || '';
  const p1sum = f.entries[0].reduce((a, e) => a + (e?.points || 0), 0);
  $('#fin-title').textContent = `Finał · ${teamName(f.team)}`;
  $('#fin-info').textContent = f.phase === 'done'
    ? (f.won ? `🏆 Wygrana! ${f.total} pkt.` : `Koniec finału: ${f.total} pkt (cel ${f.target}).`)
    : f.phase === 'p1'
      ? `Odpowiada pierwsza osoba${name(f.players[0]) ? ': ' + name(f.players[0]) : ''} (${f.times[0]} s).`
      : `Odpowiada druga osoba${name(f.players[1]) ? ': ' + name(f.players[1]) : ''} (${f.times[1]} s). Brakuje ${Math.max(0, f.target - p1sum)} pkt. Powtórzenie odpowiedzi = sygnał.`;
  $('#fin-total').textContent = f.total;
  $('#fin-target').textContent = f.target;
  const team = teamPlayers(state, f.team);
  const opts = (sel) => '<option value="">—</option>' + team.map((x) => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  $('#fin-p1').innerHTML = opts(f.players[0]);
  $('#fin-p2').innerHTML = opts(f.players[1]);
  $('#fin-players').hidden = f.phase !== 'p1' || !team.length;
  $('#fin-say').hidden = f.phase === 'done';
  $('#fin-timer').disabled = f.phase === 'done';
  $('#fin-q-label').textContent = f.questions[finQ] ? `Pytanie ${finQ + 1}/${f.questions.length}: ${f.questions[finQ].question}` : '';
  $('#fin-list').innerHTML = f.questions.map((q, i) => {
    const cell = (e, k) => {
      if (!e) return `<span class="muted">${k === p && f.phase !== 'done' ? '…' : '—'}</span>`;
      return `<span>${esc(e.text)}</span> <span class="pts">${e.points}</span>${e.revealed ? ' <span class="muted">✓ na TV</span>' : ` <button class="btn small" data-fin-reveal="${k}:${i}" type="button">Odsłoń</button>`}`;
    };
    return `<li class="fin-row ${i === finQ && f.phase !== 'done' ? 'cur' : ''}" data-fin-q="${i}">
      <span class="n">${i + 1}</span>
      <div><div class="fq">${esc(q.question)}</div>
      <div class="fa">1: ${cell(f.entries[0][i], 0)}</div>
      ${f.phase !== 'p1' ? `<div class="fa">2: ${cell(f.entries[1][i], 1)}</div>` : ''}</div></li>`;
  }).join('');
}

function reveal(index) {
  const r = state.round;
  if (!r || r.answers[index]?.revealed) return;
  // W pojedynku punkty trafiają do puli, a prowadzący potem wskazuje drużynę, która gra.
  dispatch({ type: 'REVEAL', index });
  clearAnswerInput();
}

function strike() {
  const r = state.round;
  if (!r || r.phase === 'done') return;
  dispatch({ type: 'STRIKE' });
  clearAnswerInput();
}

function clearAnswerInput() {
  $('#answer-input').value = '';
  if ($('#phone-answer')) $('#phone-answer').hidden = true;
  $('#suggest').innerHTML = '';
  $$('.ans.suggested').forEach((el) => el.classList.remove('suggested'));
}

function checkAnswer() {
  const text = $('#answer-input').value.trim();
  const box = $('#suggest');
  $$('.ans.suggested').forEach((el) => el.classList.remove('suggested'));
  if (!text || !state.round) { box.innerHTML = ''; return; }
  const r = state.round;
  const sugg = matchAnswer(text, r.answers).filter((s) => !r.answers[s.index].revealed).slice(0, 3);
  const already = matchAnswer(text, r.answers).filter((s) => r.answers[s.index].revealed && s.score >= 0.85);
  const chips = sugg.map((s) => `<button class="chip ok" data-reveal="${s.index}" type="button">✔ ${esc(r.answers[s.index].text)} <small>${s.label}</small></button>`);
  if (!sugg.length) chips.push(`<span class="chip none">${already.length ? 'Ta odpowiedź jest już odsłonięta' : 'Brak dopasowania – oceń sam'}</span>`);
  chips.push('<button class="chip no" data-strike type="button">✕ Błąd</button>');
  box.innerHTML = chips.join('');
  sugg.forEach((s) => $(`.ans[data-i="${s.index}"]`)?.classList.add('suggested'));
}

// ———————————————————— Mikrofon ————————————————————
let micMode = 'unsupported';
let listening = null;

async function initMic() {
  micMode = await recognitionMode();
  const dev = deviceSettings();
  const status = {
    unsupported: 'Ta przeglądarka nie obsługuje rozpoznawania mowy. Wpisuj odpowiedzi ręcznie.',
    local: 'Dostępne rozpoznawanie mowy na urządzeniu (dźwięk nie opuszcza telefonu).',
    'local-downloadable': 'Można pobrać polski model do rozpoznawania lokalnego. Bez niego przeglądarka wysyła dźwięk do usługi dostawcy (np. Google, Apple).',
    cloud: 'Rozpoznawanie mowy w tej przeglądarce działa przez serwery dostawcy przeglądarki (np. Google lub Apple). Nagranie odpowiedzi trafia do tej usługi.',
  }[micMode];
  $('#mic-status').textContent = status;
  $('#btn-mic-install').hidden = micMode !== 'local-downloadable';
  const consent = dev.mic === 'cloud' || (dev.mic === 'local' && micMode === 'local');
  $('#s-mic').checked = !!dev.mic && consent;
  $('#s-mic').disabled = micMode === 'unsupported';
  const show = micMode !== 'unsupported';
  $('#btn-mic').hidden = !show;
  $('#btn-talk-mic').hidden = !show;
  $('#mic-info').textContent = show ? '' : 'Mikrofon niedostępny w tej przeglądarce – wpisz odpowiedź.';
}

function micAllowed() {
  const dev = deviceSettings();
  if (micMode === 'local') return dev.mic === 'local' || dev.mic === 'cloud';
  return dev.mic === 'cloud';
}

async function askMicConsent() {
  const text = micMode === 'local'
    ? 'Rozpoznawanie mowy będzie działać lokalnie na tym telefonie. Przeglądarka poprosi o dostęp do mikrofonu.'
    : 'Rozpoznawanie mowy w tej przeglądarce wysyła nagranie wypowiedzi do serwerów dostawcy przeglądarki (np. Google lub Apple), które zwracają tekst. Aplikacja sama niczego nie zapisuje ani nie wysyła. Czy chcesz włączyć mikrofon?';
  $('#mic-consent-text').textContent = text;
  const dlg = $('#dlg-mic');
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const ok = dlg.returnValue === 'yes';
      if (ok) saveDeviceSettings({ mic: micMode === 'local' ? 'local' : 'cloud' });
      $('#s-mic').checked = ok;
      resolve(ok);
    }, { once: true });
  });
}

async function toggleMic(input, button, onDone) {
  if (listening) { listening.stop(); return; }
  if (!recognitionCtor()) { toast('Mikrofon niedostępny – wpisz odpowiedź.', 'err'); return; }
  if (!micAllowed() && !(await askMicConsent())) return;
  button.classList.add('listening');
  const before = input.value;
  listening = listenOnce({ local: micMode === 'local', onInterim: (t) => { input.value = t; } });
  try {
    const text = await listening.result;
    input.value = text || before;
    if (text) onDone?.(text);
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    button.classList.remove('listening');
    listening = null;
  }
}

// ———————————————————— Rozmowa ————————————————————
function startInterview() {
  if (!state.players.length) { toast('Najpierw dodaj uczestników w zakładce „Osoby”.', 'err'); showTab('people'); return; }
  interview = { steps: host.interviewSteps(state, { short: BRAIN }), idx: 0, answered: {} };
  save(KEYS.interview, interview);
  if (state.game.status === 'setup') dispatch({ type: 'START_INTRO' }, { speak: false });
  showStep();
  showTab('talk');
}

function currentStep() { return interview?.steps[interview.idx] || null; }

function showStep(reroll = false) {
  const step = currentStep();
  if (!step) return renderTalk();
  if (step.kind === 'teams' && state.settings.teamsAfterTalk !== false && state.players.length >= 2 && !reroll) {
    // Po rozmowie ze wszystkimi Karol losuje drużyny (wyrównany wiek); TV pokazuje animację, Karol ogłasza składy.
    const keep = rematchOrder && rematchOrder.every((o) => state.players.some((p) => p.id === o.id)) && state.players.every((p) => rematchOrder.some((o) => o.id === p.id));
    const { order } = keep ? { order: rematchOrder } : drawTeams(state.players, { mode: 'balanced' }, Math.random);
    rematchOrder = null;
    dispatch({ type: 'DRAW_TEAMS', order });
    renderTalk();
    if (BRAIN) apInterviewStep();
    return;
  }
  const line = host.lineForStep(step, state);
  const sit = ai.available ? stepSituation(step, state) : null;
  if (sit) {
    aiToken++;
    $('#talk-line').textContent = `${HOST_NAME} myśli…`;
    sayWithAi(sit, line, { timeout: 7000, player: step.pid || null, onDone: renderTalk });
  } else if (line) { aiToken++; setHostLine(line, { player: step.pid || null }); }
  renderTalk();
  if (BRAIN) apInterviewStep();
}

function talkNext() {
  if (!interview) return startInterview();
  const step = currentStep();
  if (step?.kind === 'start') {
    interview = null;
    remove(KEYS.interview);
    showTab('game');
    if (BRAIN) apReadyThen(() => startRound()); else startRound();
    return;
  }
  interview.idx = Math.min(interview.steps.length - 1, interview.idx + 1);
  // pomiń pytania o dane, które w międzyczasie zostały uzupełnione
  let s = currentStep();
  while (s && s.kind === 'ask' && s.field !== 'followup') {
    const p = state.players.find((x) => x.id === s.pid);
    const val = s.field === 'name' ? (p?.anon ? '' : p?.name) : p?.[s.field];
    if (!p || (val !== null && val !== '' && val !== undefined)) { interview.idx++; s = currentStep(); } else break;
  }
  save(KEYS.interview, interview);
  showStep();
}

function talkBack() {
  if (!interview || interview.idx === 0) return;
  interview.idx -= 1;
  save(KEYS.interview, interview);
  showStep();
}

function parseAge(text) {
  const m = /(\d{1,3})/.exec(text);
  if (m) return Number(m[1]);
  const words = { jeden: 1, dwa: 2, trzy: 3, cztery: 4, piec: 5, szesc: 6, siedem: 7, osiem: 8, dziewiec: 9, dziesiec: 10, jedenascie: 11, dwanascie: 12, trzynascie: 13, czternascie: 14, pietnascie: 15, szesnascie: 16, siedemnascie: 17, osiemnascie: 18, dziewietnascie: 19, dwadziescia: 20 };
  const n = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l');
  for (const [w, v] of Object.entries(words)) if (n.includes(w)) return v;
  return null;
}

function saveTalkAnswer() {
  const step = currentStep();
  const text = $('#talk-input').value.trim();
  if (!step || step.kind !== 'ask' || !text) { toast('Wpisz lub podyktuj odpowiedź.'); return; }
  const p = state.players.find((x) => x.id === step.pid);
  if (!p) return;
  if (step.field === 'name') {
    const name = text.replace(/^(mam na imi[eę]|nazywam si[eę]|jestem|to)\s+/i, '').replace(/[.!?,]+$/, '').trim().slice(0, 40);
    if (!name) return;
    const { anon, ...rest } = p;
    dispatch({ type: 'UPSERT_PLAYER', player: { ...rest, name } }, { speak: false });
  } else if (step.field === 'age') {
    const age = parseAge(text);
    if (!age) { toast('Nie rozpoznałem liczby – wpisz wiek cyframi.', 'err'); return; }
    dispatch({ type: 'UPSERT_PLAYER', player: { ...p, age } }, { speak: false });
  } else if (step.field === 'job' || step.field === 'hobbies') {
    dispatch({ type: 'UPSERT_PLAYER', player: { ...p, [step.field]: text } }, { speak: false });
  }
  const updated = state.players.find((x) => x.id === step.pid);
  const line = host.reactToAnswer(step.field, text, updated, state);
  if (ai.available) {
    $('#talk-line').textContent = `${HOST_NAME} myśli…`;
    sayWithAi(answerSituation(step.field, text, updated, state), line, { timeout: 6000, player: step.pid, onDone: renderTalk });
  } else if (line) { aiToken++; setHostLine(line, { player: step.pid }); }
  interview.answered[interview.idx] = text;
  save(KEYS.interview, interview);
  $('#talk-input').value = '';
  renderTalk();
}

// ———————————————————— Karol prowadzi sam (tryb „mózg” w ekranie TV) ————————————————————
const BRAIN_AT_KEY = 'familiada.swieta.brain.at.v1';
const RESET_AT_KEY = 'familiada.swieta.reset.at.v1'; // świadomie zakończona gra: starych kopii z telefonów nie wskrzeszamy
let aiBusy = 0;          // kwestie AI w drodze
let lastSayAt = 0;
let speechBusyUntil = 0; // do kiedy Karol (szacunkowo) mówi
let apStarted = false;
let apTimer = null;      // następny krok, gdy Karol skończy mówić
let apDeadline = null;   // limit czasu na odpowiedź
let apDeadlineAt = 0, apDeadlineTotal = 0; // widoczne odliczanie (TV i telefony)
let apReadyAt = 0;
let finClock = null;     // { id, end, total } – zegar finału
// Liczniki zdarzeń autopilota (dla testów i diagnostyki), zapisywane w localStorage tej karty.
function bumpStat(k) { try { const s = JSON.parse(localStorage.getItem('familiada.swieta.apstats.v1') || '{}'); s[k] = (s[k] || 0) + 1; localStorage.setItem('familiada.swieta.apstats.v1', JSON.stringify(s)); } catch { /* bez znaczenia */ } }
// Zapas na opóźnienie sieci: odliczanie na ekranach kończy się wcześniej niż prawdziwy limit.
const CLOCK_GRACE = 1500;
/** Aktualne odliczanie: ile ms zostało i ile było razem (null = brak). */
function clockInfo() {
  const now = Date.now();
  const f = state.finale;
  if (f?.timer && state.game.status === 'finale') {
    if (finClock?.id !== f.timer.id) finClock = { id: f.timer.id, end: now + f.timer.seconds * 1000, total: f.timer.seconds * 1000 };
    if (finClock.end > now) return { left: finClock.end - now, total: finClock.total, kind: 'finale' };
    return null;
  }
  if (apReady && apReadyAt > now) return { left: apReadyAt - now, total: 45000 * (FAST ? 0.3 : 1), kind: 'ready' };
  if (apDeadline && apDeadlineAt > now) return { left: apDeadlineAt - now, total: apDeadlineTotal, kind: 'answer' };
  return null;
}
let apReady = null;       // „Gotowy?” przed pytaniem: { need: [pid], got: Set, fn }
let apReadyTimer = null;
let apChat = null;       // rozmowa w rundzie: { pid, round, phase: 'ask' | 'react' }
const apChatted = new Set(); // z kim Karol już pogadał w tej grze
let apChatCount = {};      // ile rozmów w danej rundzie
const CHAT_PER_ROUND = [2, 2, 1, 1, 1];
const apCityUsed = new Set(); // wątki o mieście już użyte w tej grze (np. gołębie tylko raz)
const CHAT_MEM_KEY = 'familiada.swieta.chatmem.v1'; // co gracze mówili Karolowi w poprzednich grach
let apAbsurd = false;      // następne pudło było „z czapy” – Karol ironizuje
const memKey = (p) => String(p?.name || '').trim().toLowerCase();
let apFo = null;         // pojedynek: { round, tries, expect, cycles, control }
let apPre = null; // narada przed przejęciem (po 2. błędzie): { round, team, props: [{ pid, name, text }] } – Jan: gracze wpisują propozycje na telefonach
let apSteal = null; // przejęcie: { round, team, pid (kapitan), props: [{ pid, name, text }], asked, picked }
let apFinPick = null; // wybór finalistów: { team, pid (kapitan), options, asked, done }
let apFin = null;        // finał: { key, left, asked, startedAt, revealing }
let snapTimer = null;
let snapAsked = 0;

/** Wykonuje fn, gdy Karol skończy mówić (i nie czeka na AI), z dodatkową pauzą. Jeden krok naraz. */
function apQuiet(fn, extra) {
  if (extra == null) extra = 350 + Math.random() * 200; // 0,35–0,55 s jak w programie, nie mechanicznie równo
  clearTimeout(apTimer);
  const tick = () => {
    if (!apStarted || state.game.paused || aiBusy > 0 || Date.now() < speechBusyUntil + extra * WAIT_K) { apTimer = setTimeout(tick, 100); return; }
    apTimer = null;
    fn();
  };
  apTimer = setTimeout(tick, 100); // krótkie przerwy między kwestiami (Jan: jak w programie, ok. 0,3–0,7 s)
}
/** Jak apQuiet, ale z osobnym zegarem (rozmowa w rundzie nie może zgubić swojego kroku). */
let apChatTimer = null;
function apChatQuiet(fn, extra = 600) {
  clearTimeout(apChatTimer);
  const tick = () => {
    if (!apStarted || state.game.paused || aiBusy > 0 || Date.now() < speechBusyUntil + extra * WAIT_K) { apChatTimer = setTimeout(tick, 250); return; }
    apChatTimer = null;
    fn();
  };
  apChatTimer = setTimeout(tick, 250);
}
function apClearDeadline() { const had = apDeadline; clearTimeout(apDeadline); apDeadline = null; apDeadlineAt = 0; if (had) clockChanged(); }
let clockSendT = null;
function clockChanged() { clearTimeout(clockSendT); clockSendT = setTimeout(() => { hub.send({ t: 'clock', clock: clockInfo() }); sendPlayersState(); }, 30); }
function apArm(ms, fn) {
  apClearDeadline();
  const shown = ms * (FAST ? 0.3 : 1);
  apDeadlineAt = Date.now() + shown;
  apDeadlineTotal = shown;
  apDeadline = setTimeout(() => { apDeadline = null; apDeadlineAt = 0; clockChanged(); if (apStarted && !state.game.paused) fn(); }, shown + CLOCK_GRACE);
  clockChanged();
}

/** Nowa gra na tym ekranie: wyniki od zera, lista graczy pusta (telefony dołączą od nowa same). */
let rematchOrder = null; // rewanż: składy i kolejka z poprzedniej gry (najlepsi pierwsi)
let testMode = null; // 'final' | 'steal' – tryby z przycisków testowych w poczekalni
let buzzWins = {}; // pierwsza ręka w pojedynkach w tej grze (nagroda „Najszybsza ręka”)
function brainNewGame({ keepPlayers = false } = {}) {
  buzzWins = {};
  testMode = null;
  clearTimeout(tTimer); tAwarding = false;
  // „Zakończ grę”: najpierw mówimy telefonom, że gra skończona – inaczej, widząc pustą listę graczy, same by dołączyły.
  if (!keepPlayers) playersCh?.send({ t: 'ended' });
  clearTimeout(apTimer);
  botAct.clear();
  leftTeams.clear();
  apJudging = false;
  clearTimeout(apCheckTimer);
  apReady = null;
  clearTimeout(apReadyTimer);
  apClearDeadline();
  interview = null;
  remove(KEYS.interview);
  apFo = null;
  apFin = null;
  apFinPick = null; apF2 = null;
  apSteal = null; apPre = null;
  apChat = null;
  clearTimeout(apChatTimer);
  apChatted.clear();
  apCityUsed.clear();
  apChatCount = {};
  buzz = null;
  questionShown = -2;
  dispatch({ type: 'RESET_GAME', keepUsed: true }, { speak: false, undoable: false });
  for (const p of [...state.players]) {
    if (keepPlayers) dispatch({ type: 'UPSERT_PLAYER', player: { ...p, team: null } }, { speak: false, undoable: false });
    else dispatch({ type: 'REMOVE_PLAYER', pid: p.id }, { speak: false, undoable: false });
  }
  undoStack = [];
  save(RESET_AT_KEY, Date.now());
  playersCh?.send({ t: 'snapClear' });
  persist();
  sendPlayersState();
}

function brainStart() {
  // Ekran używany wcześniej: zakończona albo dawno porzucona gra – zaczynamy od poczekalni.
  const lastAt = load(BRAIN_AT_KEY) || 0;
  if (state.game.status === 'finished' || (state.game.status !== 'setup' && Date.now() - lastAt > 6 * 3600e3)) brainNewGame();
  apStarted = true;
  // wznowienie po odświeżeniu ekranu: pytanie już przeczytane, pojedynek od nowa
  if (state.game.status === 'playing' && state.round) questionShown = state.game.roundIndex;
  if (interview) apQuiet(() => showStep(), 1500);
  else apAfterChange();
  sendPlayersState();
}

function brainStartGame(p) {
  if (state.game.status !== 'setup' || interview) return;
  const miss = missingPlayers();
  if (miss) {
    toast(`Brakuje jeszcze ${miss} (minimum ${MIN_PLAYERS})`, 'err');
    setHostLine({ text: `[excited] Jeszcze chwilka! Do dobrej gry potrzebuję co najmniej ${MIN_PLAYERS} osób, a brakuje ${MISSING_PL[miss] || miss + ' graczy'}. Zeskanujcie kod na ekranie!` });
    sendPlayersState();
    return;
  }
  toast(`▶ ${p?.name || 'Ktoś'} startuje grę`, 'ok');
  startInterview();
  sendPlayersState();
}

// ——— Wirtualni goście („Uzupełnij składy” na TV) ———
// Zwykli gracze w stanie gry z flagą bot. Nie mają telefonów ani kart w przeglądarce: odpowiada za nich
// ten sam mózg, który prowadzi grę, więc STOP, „Zakończ grę” i zamknięcie TV kończą ich razem z grą.
// Nigdy nie startują gry sami – „Zaczynamy” zawsze naciska człowiek.
const BOT_POOL = [
  { name: 'Grażyna', age: 58, job: 'księgowa', hobbies: 'ogród, krzyżówki' },
  { name: 'Tomek', age: 14, job: 'uczeń', hobbies: 'gry komputerowe, piłka' },
  { name: 'Zenon', age: 71, job: 'emerytowany kolejarz', hobbies: 'wędkowanie' },
  { name: 'Halina', age: 44, job: 'pielęgniarka', hobbies: 'pieczenie ciast' },
  { name: 'Kuba', age: 9, job: 'trzecia klasa', hobbies: 'klocki, rower' },
  { name: 'Wiesia', age: 66, job: 'emerytowana nauczycielka', hobbies: 'seriale, robótki' },
  { name: 'Staszek', age: 47, job: 'kierowca autobusu', hobbies: 'grzybobranie' },
  { name: 'Ola', age: 12, job: 'szósta klasa', hobbies: 'taniec, rysowanie' },
  { name: 'Bartek', age: 35, job: 'informatyk', hobbies: 'rower górski' },
  { name: 'Basia', age: 29, job: 'fryzjerka', hobbies: 'podróże' },
];
const BOT_MISS = ['skarpetki', 'kapusta', 'telewizor', 'rower', 'śnieg', 'ciocia', 'pierniki', 'kot', 'samochód', 'parasol', 'gitara', 'herbata'];
const BOT_CHAT = ['Oj, to długa historia!', 'Najbardziej lubię, jak cała rodzina jest razem.', 'Szczerze? Lubię {h}.', 'U nas w Krakowie to zawsze jest wesoło!', 'Nie powiem, żeby mnie zaskoczyć!'];
const isBot = (pid) => !!state.players.find((p) => p.id === pid)?.bot;

function fillBots() {
  if (!BRAIN || state.game.status !== 'setup' || interview) return;
  const n = state.players.length;
  const target = MIN_PLAYERS; // tylko do minimum gry (6); od 6 osób drużyny mogą być nierówne, np. 6 na 5
  const taken = new Set(state.players.map((p) => normalizeText(p.name)));
  const pool = BOT_POOL.filter((b) => !taken.has(normalizeText(b.name))).sort(() => Math.random() - 0.5);
  const added = [];
  for (let i = n; i < target && pool.length; i++) {
    const b = pool.shift();
    const id = 'pbot' + Math.random().toString(36).slice(2, 10);
    dispatch({ type: 'UPSERT_PLAYER', player: sanitizePlayer({ ...b, id, city: 'Kraków', bot: true, team: state.settings.teamsAfterTalk === false ? autoTeam() : null }) }, { speak: false, undoable: false });
    added.push(b.name);
  }
  if (!added.length) return;
  toast(`🎲 Dolosowani goście: ${added.join(', ')}`, 'ok');
  sendPhotosToTv();
  sendPlayersState();
  persist();
}

/** Bot „myśli” przez chwilę, potem robi ruch – raz na dany moment gry. */
function botLater(key, [min, max], fn) {
  const now = Date.now();
  // Goście „myślą” dopiero, gdy Karol skończy mówić – inaczej odpowiadają w pół zdania (wywołanie gracza, rozmowa).
  if (aiBusy > 0 || now < speechBusyUntil + 600) {
    if (botAct.get(key)) botAct.set(key, Math.max(botAct.get(key), now + min));
    return;
  }
  if (!botAct.has(key)) { botAct.set(key, now + min + Math.random() * (max - min)); return; }
  const at = botAct.get(key);
  if (at && now >= at) { botAct.set(key, 0); fn(); }
}

function botAnswerText(pid) {
  const r = state.round;
  if (state.game.status === 'finale' && state.finale) {
    const q = state.finale.questions[finQ];
    const used = new Set((state.finale.entries || []).flat().filter(Boolean).map((e) => normalizeText(e.text)));
    const opts = (q?.answers || []).filter((a) => !used.has(normalizeText(a.text)));
    return Math.random() < 0.6 && opts.length ? opts[Math.floor(Math.random() * Math.min(4, opts.length))].text : BOT_MISS[Math.floor(Math.random() * BOT_MISS.length)];
  }
  const open = (r?.answers || []).filter((a) => !a.revealed);
  const p = state.players.find((x) => x.id === pid);
  const kid = p?.age && p.age < 12;
  if (testMode === 'steal' && r) {
    // Test przejęcia: goście wygrywają pojedynek najlepszą odpowiedzią, a potem w grze pudłują – drużyna ludzi przejmuje
    if (r.phase === 'faceoff' && open.length) return r.answers[0].revealed ? open[0].text : r.answers[0].text;
    if (r.phase === 'play') return BOT_MISS[Math.floor(Math.random() * BOT_MISS.length)];
  }
  const hitChance = r?.phase === 'faceoff' ? 0.75 : r?.phase === 'steal' ? 0.45 : kid ? 0.5 : 0.62;
  if (open.length && Math.random() < hitChance) {
    // częściej popularne odpowiedzi, czasem dalsze
    const i = Math.min(open.length - 1, Math.floor(Math.random() * Math.random() * open.length));
    return open[i].text;
  }
  return BOT_MISS[Math.floor(Math.random() * BOT_MISS.length)];
}

function botTick() {
  if (!state.players.some((p) => p.bot)) { botAct.clear(); return; }
  if (state.game.paused) return;
  const t = turnInfo();
  const bots = t.pids.filter(isBot);
  if (!bots.length) return;
  const ri = state.game.roundIndex;
  const send = (m) => onPlayerMsg(m);
  if (t.mode === 'ready') {
    for (const pid of bots) botLater(`ready:${ri}:${apReadyAt}:${state.game.status}:${state.finale?.phase || ''}:${pid}`, [600, 1800], () => send({ t: 'ready', pid }));
  } else if (t.mode === 'fin2') {
    for (const pid of bots) botLater(`f2:${t.stage}:${pid}`, [5000, 12000], () => {
      const qs = t.only || state.finale?.questions.map((_, i) => i) || [];
      for (const q of qs) send({ t: 'fin2', pid, q, text: botFinText(q) });
      send({ t: 'fin2done', pid });
    });
  } else if (t.mode === 'choice') {
    botLater(`choice:${ri}`, [1500, 3000], () => send({ t: 'choice', pid: bots[0], play: testMode === 'steal' || Math.random() < 0.85 }));
  } else if (t.mode === 'buzz') {
    // „Znam!” dopiero, gdy pytanie jest już na ekranie – ludzie mają szansę być pierwsi.
    if (questionShown !== ri) return;
    for (const pid of bots) botLater(`buzz:${ri}:${pid}`, [1500, 5500], () => send({ t: 'buzz', pid }));
  } else if (t.mode === 'answer' && t.propose) {
    // Narada przy przejęciu: goście też podają propozycje, a gość-kapitan sam wybiera.
    for (const pid of bots) if (!apSteal?.props.some((x) => x.pid === pid)) botLater(`prop:${ri}:${pid}`, [2500, 7000], () => send({ t: 'answer', pid, text: botAnswerText(pid) }));
    const pk = t.pick;
    if (pk && isBot(pk.pid) && pk.props.length) {
      const wait = t.pids.some((id) => !isBot(id) && !pk.props.some((x) => x.pid === id)) ? [9000, 12000] : [2500, 4000];
      botLater(`pick:${ri}:${pk.props.length}`, wait, () => { const ps = apSteal?.props || []; const pr = ps[Math.floor(Math.random() * ps.length)]; if (pr) send({ t: 'pick', pid: pk.pid, of: pr.pid }); });
    }
  } else if (t.mode === 'answer' || t.mode === 'finale') {
    // W rundzie gość odpowiada dopiero, gdy Karol go wywoła (zaplanowana kwestia Karola jeszcze czeka).
    if (t.mode === 'answer' && state.round?.phase === 'play' && (apTimer || apJudging)) return;
    const pid = bots[0];
    const step = t.mode === 'finale' ? `fin:${state.finale?.phase}:${finQ}:${apFin?.tries || 0}` : `ans:${ri}:${state.round?.phase}:${state.round?.strikes}:${state.round?.answers.filter((a) => a.revealed).length}:${buzz?.pid || ''}:${apFo?.tries?.length || 0}`;
    botLater(step, t.mode === 'finale' ? [1500, 4000] : t.pids.some((id) => !isBot(id)) ? [6000, 9000] : [2000, 4500], () => send({ t: 'answer', pid, text: botAnswerText(pid) }));
  } else if (t.mode === 'talk') {
    const p = state.players.find((x) => x.id === bots[0]);
    const line = BOT_CHAT[Math.floor(Math.random() * BOT_CHAT.length)].replace('{h}', (p?.hobbies || 'święta').split(',')[0].trim());
    botLater(`talk:${ri}:${apChat?.round ?? ''}:${interview?.idx ?? ''}:${bots[0]}`, [2000, 4000], () => send({ t: 'answer', pid: bots[0], text: line }));
  }
}

function brainHubMsg(msg, link) {
  if (msg.t === 'cmd' && msg.c === 'log') { link.send({ t: 'karolLog', log: karolLog }); return; }
  if (msg.t === 'cmd') {
    if (msg.c === 'fillBots') fillBots();
    if (msg.c === 'finaleMode' && ['teams', 'duo'].includes(msg.mode)) { dispatch({ type: 'SET_SETTINGS', patch: { finale: { mode: msg.mode } } }, { speak: false, undoable: false }); persist(); }
    // Przyciski testowe w poczekalni (Jan 24.12): dolosowuje gości i od razu startuje grę w trybie testu
    if ((msg.c === 'testFinal' || msg.c === 'testSteal') && state.game.status === 'setup' && !interview) {
      if (!state.players.some((p) => !p.bot)) { toast('Najpierw dołącz z telefonu', 'err'); return; }
      fillBots();
      testMode = msg.c === 'testFinal' ? 'final' : 'steal';
      setTimeout(() => brainStartGame({ name: msg.c === 'testFinal' ? 'Test: sam finał' : 'Test: przejęcie' }), 800);
    }
    if (msg.c === 'pause' && state.game.status !== 'setup') dispatch({ type: state.game.paused ? 'RESUME' : 'PAUSE' }, { undoable: false });
    if (msg.c === 'start') brainStartGame(null);
    if (msg.c === 'newgame') { brainNewGame(); toast('Nowa gra', 'ok'); }
    if (msg.c === 'restart') { brainNewGame({ keepPlayers: true }); toast('Od nowa – ci sami gracze', 'ok'); }
    // „Graj dalej” z planszy końcowej: ci sami gracze, od razu nowa gra (bez „Zaczynamy” na telefonie).
    if (msg.c === 'again') { rematchOrder = null; brainNewGame({ keepPlayers: true }); setTimeout(() => brainStartGame({ name: 'Nowe składy' }), 600); }
    // Rewanż (Jan 26.12): te same składy; kapitanami zostają najlepsi, dalej w kolejce ci z mniejszą liczbą punktów
    if (msg.c === 'rematch') {
      const pts = (p) => (state.stats[p.id]?.points || 0) + (state.finale?.mode === 'teams' ? (state.finale.answers[p.id] || []).reduce((s2, a) => s2 + (a?.points || 0), 0) : 0);
      const order = [];
      for (const t of ['A', 'B']) state.players.filter((p) => p.team === t).sort((a, b) => pts(b) - pts(a)).forEach((p) => order.push({ id: p.id, team: t }));
      rematchOrder = order.length >= 2 ? order : null;
      brainNewGame({ keepPlayers: true });
      setTimeout(() => brainStartGame({ name: 'Rewanż' }), 600);
    }
  }
  if (msg.t === 'handover') {
    // Telefon prowadzącego przejmuje grę: Karol oddaje stan i zasypia.
    apStarted = false;
    apReady = null;
    clearTimeout(apReadyTimer);
    apChat = null;
    clearTimeout(apChatTimer);
    clearTimeout(apTimer);
    apClearDeadline();
    link.send({ t: 'handoverState', state, interview, finQ, playersCode: playersCh?.code || load(PLAYERS_CODE_KEY) });
  }
}

// ——— Rozmowa ———
function apInterviewStep() {
  const step = currentStep();
  if (!step || !apStarted) return;
  apClearDeadline();
  if (step.kind === 'ask') {
    apQuiet(() => apArm(step.optional ? 30000 : 45000, () => talkNext()), 300);
    return;
  }
  apQuiet(() => talkNext(), step.kind === 'teams' ? 3500 : 900);
}
function apInterviewAnswered() {
  apClearDeadline();
  apQuiet(() => talkNext(), 900);
}

// ——— Rundy ———
function apAfterChange() {
  if (!apStarted || interview || apReady) return;
  const g = state.game;
  const r = state.round;
  if (g.paused) { apClearDeadline(); return; }
  if (g.status === 'finale') { apFinale(); return; }
  if (!['playing', 'roundEnd'].includes(g.status) || !r) return;
  const ri = g.roundIndex;
  if (r.phase === 'done') {
    apClearDeadline();
    apFo = null;
    if (r.answers.some((a) => !a.revealed)) {
      // Jan: brakujące odpowiedzi po jednej, od góry; przy nieoczywistych Karol jest zaskoczony.
      apQuiet(() => {
        if (state.game.roundIndex !== ri || state.round?.phase !== 'done') return;
        const ans = state.round.answers;
        const i = ans.findIndex((a) => !a.revealed);
        if (i < 0) return;
        const first = first2(state.round);
        dispatch({ type: 'REVEAL', index: i }, { speak: false, undoable: false });
        const a = ans[i];
        const odd = i >= 3 || a.points <= 8; // nisko na tablicy = nieoczywista
        const text = odd ? pickOne(SURPRISE).replace('{a}', a.text) : first ? pickOne(MISSING) : '';
        if (text) setHostLine({ id: 'rv-' + Date.now(), text, at: Date.now() });
      }, first2(r) ? 1800 : 1300);
    } else apQuiet(() => { if (state.game.roundIndex === ri) apNextRound(); }, 2500);
    return;
  }
  if (r.phase === 'faceoff') {
    if (!apFo || apFo.round !== ri) apFo = { round: ri, tries: [], expect: null, cycles: 0, control: null };
    if (apFo.final) {
      const team = apFo.final;
      apClearDeadline();
      apQuiet(() => {
        if (state.round?.phase !== 'faceoff' || state.game.roundIndex !== ri) return;
        // Na planszy zaczyna kolejna osoba z drużyny (osoby z pojedynku już odpowiadały).
        dispatch({ type: 'NEXT_PLAYER', team }, { speak: false, undoable: false });
        dispatch({ type: 'SET_CONTROL', team });
      }, 900);
    } else if (apFo.control) {
      if (!apFo.choice) apAskChoice();
    } else if (apFo.expect) apQuiet(() => apArm(20000, apTimeout), 300);
    else if (questionShown === ri) apQuiet(() => apArm(25000, apNoBuzz), 300);
    return;
  }
  if (apChat && (apChat.round !== ri || r.phase !== 'play')) { clearTimeout(apChatTimer); apChat = null; }
  if (apChat) return; // Karol rozmawia z graczem
  if (questionShown === -1) { if (apReading !== ri && r.phase === 'play') apReadQuestion('Całe pytanie brzmiało:'); return; } // przerwane w pojedynku
  if (r.phase === 'play' && questionShown === ri && apChatMaybe(ri)) return;
  if (r.phase === 'play' && questionShown === ri && apCallNext(ri)) return;
  if (r.phase === 'steal') { apStealStart(ri); return; }
  apQuiet(() => apArm(25000, apTimeout), 300);
}

// ——— Karol wywołuje kolejną osobę do odpowiedzi (jak w teleturnieju) ———
let apCalled = '';
const turnKey = (ri) => { const r = state.round; return `${ri}:${currentPlayer(state, r.controlling)?.id}:${r.controlling}:${r.strikes}:${r.answers.filter((a) => a.revealed).length}`; };
const CALL_LINES = ['{n}, Twoja kolej!', '{n}, słuchamy!', 'Teraz {n}. Proszę!', '{n}, co mówią ankietowani?'];
const CHAT_SILENT = ['[amused] No cóż, {n}, widzę wszystko na Twojej twarzy… Przejdźmy do pytania!', '[laughs] Milczenie jest złotem, {n}! Wracamy do gry.', '[amused] {n}, rozumiem, tajemnica rodzinna! Przejdźmy do pytania.', '[playfully] Cisza w eterze… Nic nie szkodzi, {n}, wracamy do gry.', '[amused] {n} zbiera myśli. Dobrze, dobrze, wracamy do pytania!'];
const SURPRISE = ['[surprised] {a}? No proszę, tego bym nie zgadł!', '[surprised] {a}! Ankietowani potrafią zaskoczyć!', '[laughs] {a}? Serio? Ludzie mają fantazję!', '[surprised] A tu {a}! Kto by pomyślał?'];
const MISSING = ['Zobaczmy, czego zabrakło.', 'Sprawdźmy, czego nie odkryliście.'];
const pickOne = (arr) => arr[Math.floor(Math.random() * arr.length)];
const first2 = (r) => r.answers.every((a) => !a.free); // pierwsze odsłonięcie po rundzie: dłuższa pauza
const FACEOFF_LEAD = ['Pytanie:', 'Posłuchajcie uważnie. Pytanie:', 'Uwaga! Pytanie:', 'Z życia wzięte. Pytanie:']; // zawsze z „Pytanie:” (TV i lektor dzielą po nim)
const CALL_MORE = ['Szukamy dalej! {n}, słuchamy!', 'Szukamy dalej. {n}?', '{n}, szukamy dalej!'];
const POS = ['na pierwszym miejscu', 'na drugim miejscu', 'na trzecim miejscu', 'na czwartym miejscu', 'na piątym miejscu', 'na szóstym miejscu'];
// Gdy coś już jest na tablicy, Karol czasem dopytuje krótko: „Zenon, co jeszcze robimy w szkole?”.
function apCallNext(ri) {
  const p = currentPlayer(state, state.round.controlling);
  const key = turnKey(ri);
  if (!p || apCalled === key) return false;
  apCalled = key;
  apQuiet(() => {
    // Gracz już odpowiedział i Karol ją sprawdza – nie wołamy go w pół „Sprawdźmy…”.
    if (apJudging || state.round?.phase !== 'play' || state.game.roundIndex !== ri || turnKey(ri) !== key) return;
    aiToken++;
    const more = state.round.answers.some((a) => a.revealed) && Math.random() < 0.45 ? moreQuestion(state.round.question) : null;
    const found = state.round.answers.some((a) => a.revealed);
    const pool = found && Math.random() < 0.5 ? CALL_MORE : CALL_LINES; // po pierwszym trafieniu „szukamy dalej”
    const text = more ? `${p.name}, ${more.charAt(0).toLowerCase()}${more.slice(1)}` : pool[Math.floor(Math.random() * pool.length)].replace('{n}', p.name);
    setHostLine({ id: 'call-' + Date.now(), text, at: Date.now() }, { player: p.id });
    bumpStat('calls');
    sendPlayersState();
    apQuiet(() => apArm(25000, apTimeout), 300);
  }, 300);
  return true;
}

// ——— Krótka rozmowa z graczem w rundzie (raz na grę na osobę, najwyżej 2 na rundę) ———
function apChatMaybe(ri) {
  const r = state.round;
  const p = currentPlayer(state, r.controlling);
  // Rozmowy rozłożone na grę (jak w telewizji): na początku więcej, potem gra przyspiesza, ale ktoś zawsze może zostać zagadnięty.
  const limit = CHAT_PER_ROUND[Math.min(ri, CHAT_PER_ROUND.length - 1)];
  // Z wirtualnymi gośćmi Karol nie rozmawia (Jan): woła ich i od razu słucha odpowiedzi.
  if (!p || p.bot || apChatted.has(p.id) || (apChatCount[ri] || 0) >= limit) return false;
  apChatCount[ri] = (apChatCount[ri] || 0) + 1;
  apChatted.add(p.id);
  bumpStat('chats');
  apChat = { pid: p.id, round: ri, phase: 'ask' };
  apCalled = turnKey(ri); // po rozmowie Karol sam prosi o odpowiedź
  apClearDeadline();
  apChatQuiet(() => {
    if (apChat?.pid !== p.id) return;
    const fallback = host.lineForStep({ kind: 'ask', field: 'followup', pid: p.id }, state);
    const mem = (load(CHAT_MEM_KEY) || {})[memKey(p)];
    const memory = mem && Date.now() - mem.at < 3 * 86400e3 && Math.random() < 0.5 ? mem : null;
    const theme = !memory && p.city && Math.random() < 0.7 ? cityTheme(p.city, apCityUsed) : null;
    if (ai.available) sayWithAi(chatSituation(p, state, { theme, memory }), fallback, { timeout: 5000, player: p.id, maxWords: 18, question: true, onDone: () => { if (apChat?.pid === p.id) apChat.q = stripTags(state.host.line?.text || ''); } });
    else if (fallback) { aiToken++; setHostLine(fallback, { player: p.id }); }
    sendPlayersState();
    apChatQuiet(() => { if (apChat?.pid === p.id && apChat.phase === 'ask') { apChat.asked = true; sendPlayersState(); apArm(15000, () => apChatEnd(p, null)); } }, 300);
  }, 600);
  return true;
}

function apChatAnswer(p, text) {
  apClearDeadline();
  // zapamiętane na następną grę (Karol może wrócić do ciekawej odpowiedzi, ale nie musi)
  const mem = load(CHAT_MEM_KEY) || {};
  mem[memKey(p)] = { q: apChat?.q || '', a: String(text).slice(0, 120), at: Date.now() };
  save(CHAT_MEM_KEY, mem);
  showSaid(p, text);
  apChatEnd(p, text);
}

function apChatEnd(p, text) {
  if (!apChat || apChat.pid !== p.id) return;
  apChat.phase = 'react';
  sendPlayersState();
  // Powrót do gry zawsze z dokładnym pytaniem z tablicy (AI nie może go przekręcić ani wymyślić innego).
  const q = String(state.round?.question || '').trim();
  // Jak w programie: po rozmowie pytanie wraca z tym, co już jest na tablicy („Mamy już: pizza. Szukamy dalej!”).
  const found = (state.round?.answers || []).filter((a) => a.revealed).map((a) => a.text.toLowerCase());
  const besides = found.length ? ` Mamy już: ${found.slice(-2).join(', ')}. Szukamy dalej!` : ''; // mianownik, najwyżej dwie
  const backTo = q ? `${p.name}, wracamy do pytania: ${q}${besides}` : `${p.name}, a teraz Twoja odpowiedź?`;
  const back = { text: `[excited] ${p.name}, a teraz do rzeczy. ${q ? `Pytanie brzmi: ${q}${besides}` : 'Twoja odpowiedź?'}` };
  if (text) {
    const r = host.reactToAnswer('followup', text, p, state);
    const fallback = r ? { ...r, text: `${r.text} ${backTo}` } : back;
    if (ai.available) sayWithAi(chatReactSituation(text, p, state), fallback, { timeout: 5000, player: p.id, maxWords: 14, suffix: ` ${backTo}` });
    else { aiToken++; setHostLine(fallback, { player: p.id }); }
  } else {
    // Jan: gracz milczy – Karol z humorem odpuszcza i wraca do pytania.
    const silent = pickOne(CHAT_SILENT).replace('{n}', p.name);
    aiToken++; setHostLine({ text: `${silent} ${q ? `Pytanie brzmi: ${q}${besides}` : 'Twoja odpowiedź?'}` }, { player: p.id });
  }
  apChatQuiet(() => { apChat = null; sendPlayersState(); apAfterChange(); }, 400);
}

function apNoBuzz() {
  const r = state.round;
  if (r?.phase !== 'faceoff' || apFo?.expect) return;
  const cands = [currentPlayer(state, 'A'), currentPlayer(state, 'B')].filter(Boolean);
  if (!cands.length) return;
  const pick = cands[Math.floor(Math.random() * cands.length)];
  buzz = { pid: pick.id, round: state.game.roundIndex };
  setHostLine({ id: 'nobuzz-' + Date.now(), text: `Cisza? To ja wybieram. Odpowiada ${pick.name}!`, at: Date.now() }, { player: pick.id });
  apOnBuzz(pick.id);
  sendPlayersState();
}

function apOnBuzz(pid) {
  if (!apFo || apFo.round !== state.game.roundIndex) apFo = { round: state.game.roundIndex, tries: [], expect: null, cycles: 0, control: null };
  apFo.expect = pid;
  if (questionShown === -1) {
    // Kliknięcie przed końcem pytania: Karol przerywa czytanie i czeka na odpowiedź.
    apFo.interrupted = true;
    apReading = -2; // już nie czyta: po pojedynku trzeba przeczytać całe pytanie, inaczej gra by stanęła
    bumpStat('interrupts');
    clearTimeout(revealTimer);
    hub.send({ t: 'hush' });
    speechBusyUntil = 0;
    aiToken++;
    setHostLine({ id: 'stop-' + Date.now(), text: '[excited] Stop! Słucham!', at: Date.now() });
    sendPlayersState();
  }
  apAfterChange();
}

function showSaid(p, text) {
  if (text) hub.send({ t: 'said', pid: p.id, name: p.name, team: p.team, text });
}

function apAnswer(p, text, t) {
  if (t.mode === 'talk' && apChat?.phase === 'ask' && apChat.pid === p.id) { apChatAnswer(p, text); return true; }
  if (t.mode === 'talk') {
    const idx = interview?.idx;
    $('#talk-input').value = text;
    saveTalkAnswer();
    if (interview && interview.answered[idx] != null) apInterviewAnswered();
    return true;
  }
  if (t.mode === 'finale') return apFinaleAnswer(p, text);
  const r = state.round;
  if (!r || t.mode !== 'answer') return false;
  if (apJudging) return true; // Karol właśnie powtarza poprzednią odpowiedź
  if (r.phase === 'faceoff') {
    if (apFo?.expect !== p.id || apFo.control || apFo.final || apFo.choice) return false;
    apCheck(p, text, () => { if (!apFo || apFo.control || apFo.final || apFo.choice) return; apFaceoffAnswer(p, text); });
    return true;
  }
  if (r.phase === 'steal' && t.propose) {
    // Propozycja do narady: nie idzie na TV ani na tablicę, tylko na telefon kapitana.
    if (!apSteal || apSteal.picked || !apSteal.asked) return false;
    const said = text.slice(0, 60);
    // Jan: kapitan może też odpowiedzieć sam – jego własna odpowiedź jest od razu ostateczna.
    if (p.id === apSteal.pid) { apStealPick({ pid: p.id, name: p.name, text: said }); return true; }
    const old = apSteal.props.find((x) => x.pid === p.id);
    if (old) old.text = said; else apSteal.props.push({ pid: p.id, name: p.name, text: said });
    sendStealProps();
    sendPlayersState();
    return true;
  }
  if (r.phase === 'play' || r.phase === 'steal') {
    apCheck(p, text, () => apJudgeRound(p, text));
    return true;
  }
  return false;
}

function apJudgeRound(p, text) {
  {
    {
      const rr = state.round;
      const { index } = judge(text, rr.answers);
      if (index < 0) {
        const odd = matchAnswer(text, rr.answers)[0]?.score || 0;
        apAbsurd = odd < 0.25 && Math.random() < 0.6;
        dispatch({ type: 'STRIKE', text, odd });
        return;
      }
      // Zwykłe trafienie w trakcie gry: Karol mówi, co jest na tablicy i za ile punktów.
      // Koniec rundy, przejęcie albo czyszczenie tablicy mają swoje kwestie – wtedy zwykły komentarz.
      const preview = reduce(state, { type: 'REVEAL', index });
      const plain = rr.phase === 'play' && preview.events.length === 1 && preview.events[0].type === 'hit' && preview.state.round?.phase === 'play';
      if (!plain) { dispatch({ type: 'REVEAL', index }); return; }
      const a = rr.answers[index];
      const top = index === 0;
      // Czasem zwykły komentarz Karola, żeby nie brzmiało jak z szablonu.
      if (!top && Math.random() < 0.3) { dispatch({ type: 'REVEAL', index }); return; }
      dispatch({ type: 'REVEAL', index }, { speak: false });
      const pts = a.points * (state.round.multiplier || 1);
      const name = a.text.charAt(0).toUpperCase() + a.text.slice(1);
      const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
      let say = top
        ? pick([`[excited] Jest ${a.text}! Najwyżej punktowana odpowiedź!`, `[shouting] ${name}! Numer jeden na tablicy!`, `[excited] No pewnie, ${a.text}! To była najczęstsza odpowiedź.`])
        : pick([`[excited] Jest ${a.text}! Brawo!`, `[happily] ${name}! Zgadza się!`, `[excited] Jest! ${name}!`, `[happily] Tak jest, ${a.text}!`,
          // jak w teleturnieju: krótko, z miejscem na tablicy
          `[excited] Patrzymy… jest! ${name}, ${POS[index] || 'na tablicy'}!`, `[happily] Mamy to! ${name} ${POS[index] || 'na tablicy'}!`]);
      if (top || Math.random() < 0.4) say += ` ${pick(['Za', 'To jest'])} ${pts} ${ptsWord(pts)}.`;
      aiToken++;
      setHostLine({ id: 'pts-' + Date.now(), text: say }, { player: p.id });
    }
  }
}

// ——— Przejęcie: narada drużyny, propozycje na telefon kapitana, kapitan wybiera jedną ———
const STEAL_MS = 40000;
function stealCaptain(team) {
  const list = teamPlayers(state, team);
  return list.find((x) => !x.bot) || list[0] || null; // kapitan: prawdziwy gracz, gość tylko w samych gościach
}
function apStealStart(ri) {
  const team = other(state.round.controlling);
  if (apSteal?.round === ri && apSteal.team === team) { if (apSteal.asked && !apSteal.picked && !apDeadline) apArm(STEAL_MS / 2, apStealTimeout); return; }
  const cap = stealCaptain(team);
  if (!cap) { apQuiet(() => apArm(30000, apTimeout), 300); return; }
  apSteal = { round: ri, team, pid: cap.id, props: apPre?.round === ri && apPre.team === team ? [...apPre.props] : [], asked: false, picked: false }; // propozycje z narady przechodzą do kapitana
  apQuiet(() => {
    if (apSteal?.round !== ri || state.round?.phase !== 'steal') return;
    aiToken++;
    // Jan 25.12: po trzecim błędzie Karol odczytuje propozycje z narady, TV je pokazuje, a kapitan wybiera jedną na telefonie
    const seen = new Set();
    const uniq = apSteal.props.filter((x) => { const k = normalizeText(x.text); if (!k || seen.has(k)) return false; seen.add(k); return true; });
    const list = uniq.slice(0, 6).map((x) => `„${String(x.text).trim().replace(/[.!?…]+$/, '')}”`);
    const text = list.length
      ? `[excited] Trzeci błąd! Drużyna ${teamName(team)} może przejąć punkty. Wasze propozycje: ${list.join(', ')}. ${cap.name}, jako kapitan wybierz jedną na telefonie!`
      : `[excited] Drużyna ${teamName(team)}, narada! Każdy podaje na telefonie swoją propozycję, a kapitan, ${cap.name}, wybiera jedną odpowiedź za całą drużynę!`;
    setHostLine({ id: 'steal-' + Date.now(), text, at: Date.now() }, { player: cap.id });
    apSteal.asked = true;
    sendStealProps();
    sendPlayersState();
    apArm(STEAL_MS, apStealTimeout);
  }, 300);
}
/** Propozycje drużyny na ekranie TV (Jan 25.12). picked: wybrana propozycja się wyróżnia. */
function sendStealProps(picked = null) {
  if (!apSteal) { hub.send({ t: 'stealProps', props: null }); return; }
  hub.send({ t: 'stealProps', team: teamName(apSteal.team), captain: state.players.find((x) => x.id === apSteal.pid)?.name || '', props: apSteal.props.map(({ pid, name, text }) => ({ pid, name, text })), picked });
}
function apStealTimeout() {
  if (!apSteal || apSteal.picked || state.round?.phase !== 'steal') return;
  // Kapitan nie zdążył: bierzemy jego propozycję albo ostatnią zgłoszoną; bez propozycji przejęcie przepada.
  const pr = apSteal.props.find((x) => x.pid === apSteal.pid) || apSteal.props[apSteal.props.length - 1];
  if (pr) { apStealPick(pr, true); return; }
  apSteal.picked = true;
  apTimeout();
}
function apStealPick(pr, late = false) {
  if (!apSteal || apSteal.picked || state.round?.phase !== 'steal') return;
  apSteal.picked = true;
  apClearDeadline();
  sendPlayersState();
  sendStealProps(pr.pid);
  const cap = state.players.find((x) => x.id === apSteal.pid) || state.players.find((x) => x.id === pr.pid);
  const said = `„${String(pr.text).trim().replace(/[.!?…]+$/, '').slice(0, 50)}”`;
  const line = late ? `Czas minął! Bierzemy propozycję: ${said}. Sprawdźmy!`
    : pr.pid === cap?.id ? `${cap.name} decyduje: ${said}. Sprawdźmy!`
    : `Kapitan wybiera propozycję ${pr.name}: ${said}. Sprawdźmy!`;
  apCheck(cap, pr.text, () => apJudgeRound(cap, pr.text), line);
}

// ——— Karol powtarza odpowiedź gracza, zanim pokaże wynik („Sprawdźmy…”, „Zobaczmy, co na to ankietowani”) ———
let apJudging = false;
const CHECK_LINES = ['Sprawdźmy! {a}?', '{a}? Zobaczmy, co na to ankietowani!', '{a}. Sprawdzamy!', '{n} mówi: {a}. Sprawdźmy!'];
const CHECK_LATE = ['{a}… Ciekawe, o czym pomyśleli ankietowani!', '{a}? No to zobaczmy!', 'Sprawdźmy! {a}?'];
const ptsWord = (n) => (n === 1 ? 'punkt' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'punkty' : 'punktów');
function apCheck(p, text, then, custom = '') {
  apClearDeadline();
  showSaid(p, text);
  apJudging = true;
  const said = String(text).trim().replace(/[.!?…]+$/, '').slice(0, 50);
  const late = (state.round?.answers || []).filter((a) => !a.revealed).length <= 2;
  const pool = late ? CHECK_LATE : CHECK_LINES;
  const line = custom || pool[Math.floor(Math.random() * pool.length)].replace('{n}', p.name).replace('{a}', `„${said}”`);
  aiToken++;
  setHostLine({ id: 'check-' + Date.now(), text: line }, { player: p.id });
  const ri = state.game.roundIndex;
  const phase = state.round?.phase;
  // Osobny zegar: inne kroki Karola (apQuiet) nie mogą skasować oceny odpowiedzi.
  clearTimeout(apCheckTimer);
  const tick = () => {
    if (!apStarted || state.game.paused || aiBusy > 0 || Date.now() < speechBusyUntil + 250 * WAIT_K) { apCheckTimer = setTimeout(tick, 100); return; }
    apJudging = false;
    if (state.game.roundIndex !== ri || state.round?.phase !== phase) return;
    try { then(); } catch (e) { console.error('Karol: ocena odpowiedzi', e); }
  };
  apCheckTimer = setTimeout(tick, 100);
}
let apCheckTimer = null;

function apFaceoffAnswer(p, text) {
  const r = state.round;
  apClearDeadline();
  const { index } = judge(text, r.answers);
  const top = Math.max(...r.answers.map((a) => a.points));
  apFo.tries.push({ pid: p.id, team: p.team, points: index >= 0 ? r.answers[index].points : 0 });
  const w = apFo.chain ? (index >= 0 ? p.team : 'chain') : faceoffWinner(apFo.tries, top);
  let chainNext = null;
  if (w === 'next' || w === 'chain') {
    // Obie osoby z pojedynku (albo kolejna osoba) spudłowały: pytanie idzie do następnej osoby,
    // najpierw z drużyny, która zgłosiła się pierwsza, potem na zmianę do drużyny przeciwnej.
    if (w === 'next') { apFo.chain = true; apFo.firstTeam = apFo.tries[0].team; apFo.chainLeft = Math.max(0, state.players.filter((x) => x.team).length - 2); }
    const team = w === 'next' ? apFo.firstTeam : other(p.team);
    if (apFo.chainLeft-- <= 0) apFo.control = apFo.firstTeam;
    else chainNext = team;
  } else if (w) apFo.control = w;
  else {
    const opp = currentPlayer(state, other(p.team));
    apFo.expect = opp?.id || null;
    if (opp) buzz = { pid: opp.id, round: state.game.roundIndex };
    else apFo.control = p.team;
  }
  if (index >= 0 && apFo.control && !chainNext) {
    // Ta odpowiedź rozstrzyga pojedynek: bez „Czy ktoś da wyżej?”, tylko krótko, co jest na tablicy.
    dispatch({ type: 'REVEAL', index, team: p.team }, { speak: false });
    const a = state.round.answers[index];
    aiToken++;
    setHostLine({ id: 'fo-' + Date.now(), text: index === 0 ? `[excited] Jest ${a.text}! Najwyżej punktowana odpowiedź!` : `[excited] Jest ${a.text}! Pojedynek rozstrzygnięty!` }, { player: p.id });
  } else if (index < 0 && apFo.control && !chainNext) {
    // Pudło, które kończy pojedynek: bez „szansa dla rywali” – zaraz Karol ogłosi zwycięzcę i decyzję.
    dispatch({ type: 'STRIKE', team: p.team }, { speak: false });
    aiToken++;
    setHostLine({ id: 'fo-' + Date.now(), text: '[disappointed] Niestety, tego nie ma na tablicy.' }, { player: p.id });
  } else if (index >= 0) dispatch({ type: 'REVEAL', index, team: p.team }); else dispatch({ type: 'STRIKE', team: p.team });
  if (apFo.interrupted && apFo.expect && !apFo.control) {
    // Druga osoba ma prawo usłyszeć całe pytanie (nawet gdy pierwsza trafiła, ale nie najwyżej punktowaną).
    apFo.interrupted = false;
    const opp = state.players.find((x) => x.id === apFo.expect);
    apReadQuestion(`${opp?.name || ''}, posłuchaj całego pytania.`);
  }
  if (chainNext && !apFo.control) {
    dispatch({ type: 'NEXT_PLAYER', team: chainNext }, { speak: false, undoable: false });
    const np = currentPlayer(state, chainNext);
    if (np) {
      bumpStat('chains');
      apFo.expect = np.id;
      buzz = { pid: np.id, round: state.game.roundIndex };
      aiToken++;
      setHostLine({ id: 'chain-' + Date.now(), text: `${w === 'next' ? 'Pudło po obu stronach! ' : 'Nie ma! '}Pytanie przechodzi dalej. ${np.name}, drużyna ${teamName(chainNext)}, Twoja kolej!`, at: Date.now() }, { player: np.id });
    } else apFo.control = apFo.firstTeam;
  }
  sendPlayersState();
  apAfterChange();
}

/** Zwycięzca pojedynku decyduje na telefonie: gramy czy oddajemy pytanie (bez decyzji w 15 s: gramy). */
function apAskChoice() {
  const team = apFo.control;
  const winTry = [...apFo.tries].reverse().find((t) => t.team === team && t.points > 0);
  let p = state.players.find((x) => x.id === winTry?.pid) || currentPlayer(state, team);
  // Gdy pojedynek wygrał wirtualny gość, decyzja trafia na telefon kapitana – prawdziwego gracza.
  if (p?.bot) p = teamPlayers(state, team).find((x) => !x.bot) || p;
  if (!p) { apFo.final = team; apAfterChange(); return; }
  apFo.choice = { team, pid: p.id };
  const ri = state.game.roundIndex;
  apQuiet(() => {
    if (apFo?.round !== ri || apFo.final) return;
    aiToken++;
    setHostLine({ id: 'choice-' + Date.now(), text: `[excited] Pojedynek wygrywa drużyna ${teamName(team)}! Teraz drużyna decyduje: gracie dalej czy oddajecie pytanie rywalom?${p.bot ? '' : ` ${p.name}, wybierz na telefonie!`}`, at: Date.now() }, { player: p.id });
    apFo.choice.asked = true;
    sendPlayersState();
    apArm(15000, () => apDecide(true));
  }, 1400);
  sendPlayersState();
}

function apDecide(play) {
  if (!apFo?.choice || apFo.final) return;
  apClearDeadline();
  const team = play ? apFo.choice.team : other(apFo.choice.team);
  apFo.final = team;
  aiToken++;
  setHostLine({ id: 'decide-' + Date.now(), text: play ? `[excited] Gramy! Drużyna ${teamName(team)} przejmuje pytanie.` : `[surprised] Oddajemy! Drużyna ${teamName(team)}, pytanie jest wasze.`, at: Date.now() });
  sendPlayersState();
  apAfterChange();
}

/** Karol czyta pytanie jeszcze raz w całości; na ekranie pojawi się, gdy skończy. */
function apReadQuestion(prefix) {
  const r = state.round;
  if (!r) return;
  questionShown = -1;
  readingSince = Date.now();
  apReading = state.game.roundIndex;
  bumpStat('rereads');
  aiToken++;
  setHostLine({ id: 'q-' + Date.now(), text: `${prefix} Pytanie: ${r.question}`, reveal: 'question', at: Date.now() });
  clearTimeout(revealTimer);
  revealTimer = setTimeout(() => markQuestionShown(), (4500 + r.question.length * 85) * SPEECH_K);
  sendPlayersState();
}

function apTimeout() {
  const r = state.round;
  if (!r || r.phase === 'done') return;
  if (r.phase === 'faceoff') {
    const p = state.players.find((x) => x.id === apFo?.expect);
    if (p) apFaceoffAnswer(p, '');
    return;
  }
  setHostLine({ id: 'late-' + Date.now(), text: 'Czas minął!', at: Date.now() });
  const key = `${state.game.roundIndex}:${r.phase}:${r.strikes}`;
  apQuiet(() => {
    const r2 = state.round;
    if (r2 && `${state.game.roundIndex}:${r2.phase}:${r2.strikes}` === key) dispatch({ type: 'STRIKE' });
  }, 200);
}

function apNextRound() {
  const r = state.round;
  if (!r || r.phase !== 'done' || !['playing', 'roundEnd'].includes(state.game.status)) return;
  const step = nextStep(state);
  if (step === 'round' || step === 'tiebreak') return apReadyThen(() => startRound());
  if (step === 'finale') return startFinale();
  dispatch({ type: 'END_GAME' });
}

// ——— „Gotowy?” przed każdym pytaniem: telefony mogły zgasnąć ———
/** Para do najbliższego pojedynku (ta sama kolejność co w silniku: w każdej rundzie następna osoba z drużyny). */
function nextFaceoffPair() {
  const out = [];
  for (const t of ['A', 'B']) {
    const list = teamPlayers(state, t);
    if (!list.length) continue;
    // Jan 27.12: zapraszamy dokładnie tych, którzy zagrają pojedynek – ten sam wzór co w silniku (runda k = gracz nr k);
    // wcześniej liczyło się od miejsca kolejki z poprzedniej rundy i Karol wołał nie te osoby.
    const next = (state.game.roundIndex ?? -1) + 1;
    out.push(list[((next % list.length) + list.length) % list.length]);
  }
  return out;
}
function apReadyThen(fn) {
  if (apReady) return;
  const pair = nextFaceoffPair();
  const need = pair.map((p) => p.id);
  if (!need.length) return fn();
  apReady = { need, got: new Set(), fn };
  aiToken++;
  // Jan: Karol zapowiada rundy z mnożnikiem (×2, ×3) i dogrywkę.
  const ni = state.round ? state.game.roundIndex + 1 : 0;
  const mult = multiplierFor(state.settings, ni);
  const prevMult = ni > 0 ? multiplierFor(state.settings, ni - 1) : 1;
  const word = mult === 2 ? 'podwójnie' : mult === 3 ? 'potrójnie' : `razy ${mult}`;
  const multLine = ni >= state.settings.rounds ? `Dogrywka! Punkty liczymy ${word}! `
    : mult > 1 && mult !== prevMult ? `Uwaga! W tej rundzie punkty liczymy ${word}, razy ${mult}! ` : '';
  setHostLine({ text: `[excited] ${multLine}${pair.map((p) => p.name).join(', ')}, przygotujcie telefony! Kliknijcie „Gotowy” i posłuchajcie pytania!` }, { players: pair.map((p) => p.id) });
  sendPlayersState();
  clearTimeout(apReadyTimer);
  apReadyAt = Date.now() + 45000 * (FAST ? 0.3 : 1);
  apReadyTimer = setTimeout(apReadyGo, 45000 * (FAST ? 0.3 : 1) + CLOCK_GRACE); // ktoś nie odpowiada – gramy dalej
  clockChanged();
}
function apReadyMark(pid) {
  if (!apReady || !apReady.need.includes(pid)) return;
  apReady.got.add(pid);
  sendPlayersState();
  if (apReady.need.every((id) => apReady.got.has(id) || !state.players.some((p) => p.id === id))) apQuiet(apReadyGo, 300);
}
function apReadyGo() {
  clearTimeout(apReadyTimer);
  apReadyAt = 0;
  clockChanged();
  const r = apReady;
  if (!r) return;
  apReady = null;
  sendPlayersState();
  r.fn();
}

// ——— Finał ———
const FINPICK_MS = 35000;
function apFinPickStart() {
  const f = state.finale;
  const members = teamPlayers(state, f.team);
  const cap = stealCaptain(f.team);
  apFinPick = { team: f.team, pid: cap?.id, options: members.map((p) => ({ pid: p.id, name: p.name })), asked: false, done: false };
  // Dwie osoby albo mniej, albo kapitanem jest wirtualny gość: gra wybiera sama (najpierw prawdziwi gracze).
  if (members.length <= 2 || !cap || cap.bot) { apFinPickDone(f.players, true); return; }
  apQuiet(() => {
    if (!apFinPick || apFinPick.done) return;
    aiToken++;
    setHostLine({ id: 'finpick-' + Date.now(), text: `[excited] ${cap.name}, jesteś kapitanem! Wybierz na telefonie dwie osoby do finału, możesz też siebie. Pierwsza wybrana gra jako pierwsza!`, at: Date.now() }, { player: cap.id });
    apFinPick.asked = true;
    sendPlayersState();
    apArm(FINPICK_MS, () => apFinPickDone(state.finale?.players || [], true));
  }, 600);
}
function apFinPickDone(ids, auto = false) {
  if (!apFinPick || apFinPick.done || !state.finale) return;
  const team = new Set(teamPlayers(state, apFinPick.team).map((p) => p.id));
  const pick = [...new Set(ids)].filter((id) => team.has(id)).slice(0, 2);
  if (pick.length < Math.min(2, team.size)) return; // niepełny wybór z telefonu
  apFinPick.done = true;
  apClearDeadline();
  const names = pick.map((id) => state.players.find((p) => p.id === id)?.name).filter(Boolean);
  dispatch({ type: 'FINALE_PLAYERS', players: pick }, { speak: false, undoable: false });
  aiToken++;
  const who = names.length === 2 ? `W finale zagrają: ${names[0]} i ${names[1]}!` : `W finale gra ${names[0]}!`;
  setHostLine({ id: 'finals-' + Date.now(), text: `[excited] ${auto && apFinPick.asked ? 'Czas minął, wybieram sam. ' : ''}${who}`, at: Date.now() }, { players: pick });
  sendPlayersState();
  apFinale();
}

function apFinale() {
  const f = state.finale;
  if (!f || f.phase === 'done') { apFin = null; apClearDeadline(); return; }
  if (f.mode === 'teams') { apTDrive(); return; }
  if (f.phase === 'p1' && (!apFinPick || !apFinPick.done)) { if (!apFinPick) apFinPickStart(); return; }
  apF2Drive(); return; // nowy finał (Jan 24.12); poprzedni przebieg poniżej zostaje nieużywany
  // eslint-disable-next-line no-unreachable
  const p = finP();
  if (!apFin || apFin.key !== f.phase) apFin = { key: f.phase, left: f.times[p] || 15, ready: false, gateAsked: false, asked: false, clock: false, first: true, tries: 0, revealing: false };
  if (apFin.revealing) return;
  if (!apFin.ready) { if (!apFin.gateAsked) apFinGate(); return; }
  if (apFin.asked) return;
  // Kolejne pytanie bez odpowiedzi, po kolei; „dalej” pomija pytanie, a po piątym wracamy do pominiętych.
  const n = f.questions.length;
  let pending = -1;
  for (let k = apFin.first ? 0 : 1; k <= n; k++) { const i = (finQ + k) % n; if (!f.entries[p][i]) { pending = i; break; } }
  if (pending < 0 || (apFin.clock && Date.now() >= apFin.endsAt)) {
    apClearDeadline();
    const fin = apFin;
    apFinReveal(); // najpierw znacznik odsłaniania – zatrzymanie zegara poniżej wywołuje apFinale jeszcze raz
    if (fin === apFin) dispatch({ type: 'FINALE_TIMER', stop: true }, { undoable: false, speak: false });
    return;
  }
  const firstAsk = apFin.first;
  apFin.first = false;
  finQ = pending;
  apQuiet(apFinAsk, firstAsk ? 900 : 200); // po „Zaczynamy!” chwila oddechu, żeby pierwsze pytanie było dobrze słychać
}

// ——— Finał Jana (24.12): nikt nie wychodzi, obie osoby wpisują odpowiedzi naraz na telefonach, „Dalej” pomija pytanie.
// Gdy odpowiedź drugiej osoby powtarza pierwszą, kapitan dostaje 5 s na inną odpowiedź do tych pytań. ———
const F2_MS = 45000; // czas na wpisanie pięciu odpowiedzi
const F2_FIX_MS = 5000; // kapitan: poprawka powtórzeń
let apF2 = null; // { id, stage: gate|play|fix|reveal, asked, ready:Set, ans:[{},{}], done:[b,b], fix:{pid, qs, ans, done} }
function apF2Drive() {
  const f = state.finale;
  if (!f || f.phase === 'done') { apF2 = null; return; }
  if (!apF2 || apF2.id !== f.questions[0]?.id + ':' + f.players.join(',')) {
    if (f.phase !== 'p1') return; // stan z innej wersji finału
    apF2 = { id: f.questions[0]?.id + ':' + f.players.join(','), stage: 'gate', asked: false, ready: new Set(), ans: [{}, {}], done: [false, false], fix: null };
  }
  const name = (id) => state.players.find((x) => x.id === id)?.name || '';
  if (apF2.stage === 'gate') {
    for (const id of f.players) if (isBot(id)) apF2.ready.add(id);
    if (!apF2.asked) {
      if (apF2.queued) return;
      apF2.queued = true;
      apQuiet(() => {
        if (apF2?.stage !== 'gate') return;
        apF2.asked = true; // „Gotowy” pokazuje się dopiero, gdy Karol zaczyna tłumaczyć zasady
        const [n1, n2] = f.players.map(name);
        aiToken++;
        setHostLine({ id: 'f2gate-' + Date.now(), text: `[dramatically] Finał! ${n1}${n2 ? ` i ${n2}` : ''}, zostajecie oboje. Na telefonach dostaniecie pięć pytań. Wpisujcie odpowiedzi, a gdy nie wiecie, klikajcie „Dalej”, wrócicie do tego pytania. Macie ${Math.round(F2_MS / 1000)} sekund. Nie podglądajcie się nawzajem! Punkty obojga się sumują, a do wygranej potrzeba ${f.target} punktów. Jeśli odpowiedzi się powtórzą, kapitan dostanie pięć sekund na inną. Kliknijcie „Gotowy”!`, at: Date.now() });
        sendPlayersState();
        clearTimeout(apFinGateT);
        const remind = (n) => { apFinGateT = setTimeout(() => {
          if (apF2?.stage !== 'gate') return;
          if (n >= 6) { f.players.forEach((x) => apF2.ready.add(x)); apF2Drive(); return; }
          const wait = f.players.filter((x) => !apF2.ready.has(x)).map(name).join(' i ');
          aiToken++; setHostLine({ id: 'f2r-' + Date.now(), text: `${wait}, czekamy na „Gotowy” na telefonie!`, at: Date.now() });
          remind(n + 1);
        }, 40000 * (FAST ? 0.1 : 1)); };
        remind(0);
      }, 600);
      return;
    }
    if (f.players.every((x) => apF2.ready.has(x))) {
      clearTimeout(apFinGateT);
      if (Date.now() < speechBusyUntil) { apQuiet(() => apF2Drive(), 300); return; } // Karol kończy zasady, nie ucinamy go
      apF2.stage = 'play';
      aiToken++;
      setHostLine({ id: 'f2go-' + Date.now(), text: '[excited] Zaczynamy! Czas start!', at: Date.now() });
      dispatch({ type: 'FINALE_TIMER', seconds: Math.round(F2_MS / 1000) }, { undoable: false, speak: false });
      apArm(F2_MS, apF2TimeUp); // apArm sam skraca czas w trybie testowym
      sendPlayersState();
    }
    return;
  }
  if (apF2.stage === 'play' && apF2.done.every(Boolean)) { apF2TimeUp(); return; }
  if (apF2.stage === 'fix' && apF2.fix?.done) { apF2FixEnd(); }
}
function apF2TimeUp() {
  const f = state.finale;
  if (!apF2 || apF2.stage !== 'play' || !f) return;
  apClearDeadline();
  apF2.stage = 'judge';
  dispatch({ type: 'FINALE_TIMER', stop: true }, { undoable: false, speak: false });
  // Najpierw odpowiedzi pierwszej osoby, potem drugiej (powtórzenie silnik odrzuca).
  const dups = [];
  for (let p = 0; p < 2; p++) {
    f.questions.forEach((q, i) => {
      const text = apF2.ans[p][i];
      if (!text || SKIP.test(text)) { dispatch({ type: 'FINALE_ENTRY', player: p, q: i, ai: -1, text: '—' }, { speak: false, undoable: false }); return; }
      dispatch({ type: 'FINALE_ENTRY', player: p, q: i, ai: judgeFinale(text, q.answers), text }, { speak: false, undoable: false });
      if (p === 1 && !state.finale.entries[1][i]) dups.push(i);
    });
  }
  if (!dups.length) { apF2RevealAll(); return; }
  const cap = stealCaptain(f.team);
  apF2.stage = 'fix';
  apF2.fix = { pid: cap?.id || f.players[1], qs: dups, ans: {}, done: false };
  aiToken++;
  setHostLine({ id: 'f2dup-' + Date.now(), text: `[shouting] Było! ${dups.length > 1 ? `${dups.length} odpowiedzi się powtarzają` : 'Odpowiedź się powtarza'}. ${name0(apF2.fix.pid)}, kapitanie, masz pięć sekund na inną!`, at: Date.now() });
  sendPlayersState();
  apQuiet(() => {
    if (apF2?.stage !== 'fix') return;
    dispatch({ type: 'FINALE_TIMER', seconds: Math.round(F2_FIX_MS / 1000) }, { undoable: false, speak: false });
    apArm(F2_FIX_MS * (FAST ? 2 : 1) + 600, apF2FixEnd); // apArm skraca w teście (×0,3) – tam ok. 3 s, w grze 5,6 s
  }, 200);
  if (isBot(apF2.fix.pid)) setTimeout(() => { if (apF2?.stage === 'fix') { apF2.fix.qs.forEach((i) => { apF2.fix.ans[i] = botFinText(i); }); apF2.fix.done = true; apF2Drive(); } }, 1500);
}
const name0 = (id) => state.players.find((x) => x.id === id)?.name || '';

// Własny zegar finału drużynowego: wspólne apQuiet/apRevealLater bywają nadpisywane przez inne kwestie
let tTimer = null;
function tQuiet(fn, extra = 450, raw = false) {
  clearTimeout(tTimer);
  const tick = () => {
    if (!apStarted || state.game.paused || aiBusy > 0 || Date.now() < speechBusyUntil + extra * (raw ? 1 : WAIT_K)) { tTimer = setTimeout(tick, 150); return; }
    tTimer = null; fn();
  };
  tTimer = setTimeout(tick, 150);
}
// ——— Finał drużynowy (Jan 26.12): wszyscy wpisują odpowiedzi na telefonach, potem sprawdzamy pytanie po pytaniu A i B ———
function apTDrive() {
  const f = state.finale;
  if (f?.mode === 'teams' && f.phase === 'done' && ['wait', 'trophy', 'gp', 'mvp', 'team', 'special', 'stats', 'cover'].includes(f.awardShow) && !tAwarding) { apTAwards(); return; }
  if (!f || f.mode !== 'teams' || f.phase === 'done') return;
  if (!apF2 || apF2.mode !== 'teams' || apF2.id !== f.questions[0]?.id) {
    apF2 = { mode: 'teams', id: f.questions[0]?.id, stage: f.phase === 'play' ? 'gate' : 'reveal', ansBy: {}, doneSet: new Set(), q: f.revealed.findIndex((rv) => !rv.A || !rv.B), side: 'A' };
    if (apF2.q < 0) apF2.q = f.questions.length; else if (f.revealed[apF2.q].A) apF2.side = 'B';
  }
  if (apF2.stage === 'gate') {
    if (apF2.asked) return;
    apF2.asked = true;
    tQuiet(() => {
      if (apF2?.stage !== 'gate') return;
      const [A, B] = state.teams;
      aiToken++;
      setHostLine({ id: 'tgate-' + Date.now(), text: `[dramatically] Wielki finał! Gra każdy: drużyna ${A.name} kontra drużyna ${B.name}. Pięć pytań dostaniecie na telefonach, na tablicy ich nie pokazujemy, żeby nikt nie podglądał. Tablica pokaże za to, ile odpowiedzi wpisał już każdy z was. Macie ${f.seconds} sekund. Wpisujcie odpowiedzi, a gdy nie wiecie, klikajcie „Dalej”, wrócicie do tego pytania, jeśli starczy czasu. Każda trafiona odpowiedź liczy się dla drużyny raz, a gdy kilka osób wpisze to samo, punkty dzielimy między nie. Uwaga… start!`, at: Date.now() });
      sendPlayersState();
      tQuiet(() => {
        if (apF2?.stage !== 'gate') return;
        apF2.stage = 'play';
        dispatch({ type: 'FINALE_TIMER', seconds: f.seconds }, { undoable: false, speak: false });
        apArm(f.seconds * 1000, apTTimeUp);
        sendPlayersState();
      }, 300);
    }, 600);
    return;
  }
  if (apF2.stage === 'reveal' && !apF2.running) { apF2.running = true; tQuiet(apTRevealStep, 900); } // po odświeżeniu: dokończ sprawdzanie
}
function apTTimeUp() {
  const f = state.finale;
  if (!apF2 || apF2.mode !== 'teams' || apF2.stage !== 'play' || !f) return;
  apClearDeadline();
  apF2.stage = 'reveal';
  dispatch({ type: 'FINALE_TIMER', stop: true }, { undoable: false, speak: false });
  const answers = {};
  for (const pid of f.players) {
    const mine = apF2.ansBy[pid] || {};
    answers[pid] = f.questions.map((q, i) => { const text = mine[i]; return text && !SKIP.test(text) ? { text, ai: judgeFinale(text, q.answers) } : null; });
  }
  dispatch({ type: 'FINALE_T_ANSWERS', answers }, { undoable: false, speak: false });
  sendPlayersState();
  startAwardImages();
  aiToken++;
  setHostLine({ id: 'tstop-' + Date.now(), text: '[excited] Koniec czasu! Sprawdzamy odpowiedzi, pytanie po pytaniu.', at: Date.now() });
  apF2.q = 0; apF2.side = 'A'; apF2.running = true;
  tQuiet(apTRevealStep, 900);
}
function apTRevealStep() {
  const f = state.finale;
  if (!f || f.mode !== 'teams' || f.phase !== 'reveal' || apF2?.mode !== 'teams') return;
  const qi = apF2.q;
  if (qi >= f.questions.length) { apTEnd(); return; }
  const t = apF2.side;
  const tn = teamName(t);
  // przed odsłonięciem: Karol mówi, co drużyna wpisała
  const texts = [];
  for (const pid of f.players) {
    if (state.players.find((p) => p.id === pid)?.team !== t) continue;
    const a = state.finale.answers[pid]?.[qi];
    if (a && !texts.some((x) => normalizeText(x) === normalizeText(a.text))) texts.push(a.text);
  }
  const said = texts.length ? texts.slice(0, 4).map((x) => `„${x}”`).join(', ') + (texts.length > 4 ? ' i inne' : '') : '';
  const lead = t === 'A' ? `Pytanie ${qi + 1}: ${f.questions[qi].question} ` : '';
  aiToken++;
  setHostLine({ id: `trev-${qi}-${t}-` + Date.now(), text: `${lead}Drużyna ${tn}: ${said || 'brak odpowiedzi'}.`, at: Date.now() });
  tQuiet(() => {
    dispatch({ type: 'FINALE_T_REVEAL', q: qi, team: t }, { undoable: false, speak: false });
    const pts = tvView(state).finale.rows[qi][t]?.points || 0;
    aiToken++;
    const other = tvView(state).finale.rows[qi].A?.points || 0;
    let line;
    if (t === 'A') line = pts ? `[excited] ${pts} punktów dla drużyny ${tn}! Czy drużyna ${teamName('B')} to przebije?` : `[sighs] Zero punktów dla drużyny ${tn}. Drużyna ${teamName('B')} ma szansę!`;
    else line = (pts ? `[excited] ${pts} punktów dla drużyny ${tn}!` : `[sighs] Zero punktów dla drużyny ${tn}.`) + (pts > other ? ' To pytanie dla nich!' : pts < other ? ` To pytanie wygrywa drużyna ${teamName('A')}!` : pts ? ' Remis w tym pytaniu!' : '') + ' ' + tQuestionSummary(qi);
    setHostLine({ id: `tpts-${qi}-${t}-` + Date.now(), text: line, at: Date.now() });
    if (t === 'A') apF2.side = 'B'; else { apF2.side = 'A'; apF2.q = qi + 1; }
    tQuiet(apTRevealStep, 700);
  }, 500);
}
/** Podsumowanie pytania finału: kto najlepiej, a potem z napięciem najwyżej punktowana odpowiedź. */
function tQuestionSummary(qi) {
  const f = state.finale;
  const q = f.questions[qi];
  let best = 0; const who = [];
  for (const pid of f.players) {
    const a = f.answers[pid]?.[qi];
    if (!a?.points) continue;
    const name = state.players.find((p) => p.id === pid)?.name || '';
    if (a.points > best) { best = a.points; who.length = 0; who.push({ name, text: q.answers[a.ai].text }); } else if (a.points === best) who.push({ name, text: q.answers[a.ai].text });
  }
  const top = q.answers[0];
  const topBy = f.players.filter((pid) => f.answers[pid]?.[qi]?.ai === 0).map((pid) => state.players.find((p) => p.id === pid)?.name).filter(Boolean);
  let out = '';
  if (who.length && best < top.points) out += `Najlepiej w tym pytaniu: ${who.slice(0, 3).map((w) => w.name).join(', ')}, „${who[0].text}”, ${best} punktów. `;
  out += `A najwyżej punktowana odpowiedź to… [short pause] ${top.text}! ${top.points} punktów.`;
  out += topBy.length ? ` Trafił${topBy.length > 1 ? 'y' : ''} ją: ${topBy.slice(0, 4).join(', ')}. Brawo!` : ' Nikt jej nie wpisał!';
  return out;
}
let tAwarding = false;
function apTEnd() {
  dispatch({ type: 'FINALE_END' }, { undoable: false, speak: false });
  const f = state.finale;
  const { A, B } = f.totals;
  const win = f.winnerTeam;
  aiToken++;
  setHostLine({ id: 'tend-' + Date.now(), text: `[excited] Koniec finału! ${teamName('A')} ${A}, ${teamName('B')} ${B}. ${win ? `Wygrywa drużyna ${teamName(win)}!` : 'Remis!'}${f.awards ? ' A teraz chwila dla zwycięzców!' : ''}`, at: Date.now() });
  sendPlayersState();
  if (f.awards) {
    const t0 = Date.now();
    const go = () => awardImgs.pending.size && Date.now() - t0 < 20000 ? setTimeout(go, 500) : tQuiet(apTAwards, 600);
    go();
  }
}
// ——— Zdjęcia po finale (Jan 26.12): Grand Prix, MVP i 3 zdjęcia zwycięskiej drużyny z selfie graczy, przez Gemini w Workerze ———
const awardImgs = { game: null, items: {}, pending: new Set(), gifts: {}, streak: 1 };
const imgChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('familiada.swieta.awardimg') : null;
function startAwardImages() {
  const f = state.finale;
  if (!BRAIN || !f || f.mode !== 'teams' || !ai.enabled || state.settings.finale?.photos === false) return;
  const key = f.questions.map((q) => q.id).join(',');
  if (awardImgs.game === key) return;
  Object.assign(awardImgs, { game: key, items: {}, pending: new Set(), gifts: {}, streak: 1 });
  imgWaitSince = 0; imgWaitSaid = false;
  const out = finaleOutcome(state);
  const real = (pid) => { const p = state.players.find((x) => x.id === pid); return p && !p.bot && photos[pid] ? p : null; };
  const jobs = [];
  for (const k of ['gp', 'mvp']) { const p = out.awards && real(out.awards[k].id); if (p) jobs.push({ kind: k, people: [p], gift: [p.id] }); }
  // Jan 26.12 22:40: zamiast 3 zdjęć zwycięzców jedno zdjęcie obu drużyn (wygrani z pucharem, przegrani klaszczą),
  // na pełnym ekranie TV; każdy uczestnik dostaje je na telefon z datą i ksywkami.
  if (out.winnerTeam) {
    const lose = out.winnerTeam === 'A' ? 'B' : 'A';
    const humans = state.players.filter((p) => !p.bot);
    const inPhoto = [...humans.filter((p) => p.team === out.winnerTeam && real(p.id)), ...humans.filter((p) => p.team === lose && real(p.id))].slice(0, 12);
    awardImgs.streak = loseStreak(key, humans.filter((p) => p.team === lose).map((p) => p.id));
    const names = (t) => humans.filter((p) => p.team === t).map((p) => p.name).join(', ');
    const cap = { date: new Date().toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' }), win: names(out.winnerTeam), lose: names(lose), score: `${out.totals?.[out.winnerTeam] ?? ''}:${out.totals?.[lose] ?? ''}` };
    if (inPhoto.length) jobs.push({ kind: 'final', people: inPhoto, gift: humans.map((p) => p.id), extra: { win: out.winnerTeam, streak: awardImgs.streak }, cap });
  }
  for (const j of jobs) {
    awardImgs.pending.add(j.kind);
    ai.image(j.kind, j.people.map((p) => ({ team: p.team, photo: photos[p.id] })), undefined, j.extra).then((img) => {
      if (awardImgs.game !== key) return;
      awardImgs.pending.delete(j.kind);
      if (!img) return;
      awardImgs.items[j.kind] = img;
      imgChannel?.postMessage({ game: key, kind: j.kind, src: img.src });
      if (img.id) for (const pid of j.gift) (awardImgs.gifts[pid] ||= []).push({ kind: j.kind, id: img.id, ...(j.cap ? { cap: j.cap } : {}) });
      sendPlayersState();
    });
  }
}
function hasTeamImgs() { return !!awardImgs.items.final || awardImgs.pending.has('final'); }
let imgWaitSince = 0, imgWaitSaid = false;
// Seria porażek tej samej drużyny (te same osoby) w kolejnych rewanżach: 1 = pierwsza porażka.
const STREAK_KEY = 'familiada.swieta.losestreak.v1';
function loseStreak(gameKey, loserIds) {
  const who = [...loserIds].sort().join(',');
  let s = null;
  try { s = JSON.parse(localStorage.getItem(STREAK_KEY) || 'null'); } catch { /* brak */ }
  if (s && s.game === gameKey) return s.n;
  const n = s && who && s.who === who ? s.n + 1 : 1;
  try { localStorage.setItem(STREAK_KEY, JSON.stringify({ game: gameKey, who, n })); } catch { /* pełne */ }
  return n;
}
// Jan 26.12 wieczorem: najpierw finaliści (zdjęcie drużyny), po 10 s nagrody indywidualne, każda z żartem o lajkach.
const LIKE_JOKES = {
  team: [
    'Ta fotka trafi na lodówkę u każdej cioci w rodzinie!',
    'Uwaga, ta drużyna właśnie dorobiła się fanklubu. Serduszka już lecą!',
    'Spodziewajcie się lawiny lajków, a ciocia na pewno skomentuje: „Pięknie wyglądacie, dzieciaki!”',
    'Takiego zdjęcia grupowego nie powstydziłaby się żadna gwiazda Instagrama!',
  ],
  gp: [
    'Twoja ścianka na Facebooku i Instagramie właśnie zbiera nowe lajki i serduszka!',
    'Ten post ma już więcej serduszek niż pierogi cioci pochwał!',
    'Algorytm Instagrama właśnie dostał zadyszki.',
    'Szykuj telefon, bo powiadomienia o lajkach nie dadzą Ci dziś zasnąć!',
    'Wujek już pyta w komentarzach, czy ten puchar jest ze szczerego złota.',
  ],
  mvp: [
    'Ciocia już udostępnia to zdjęcie we wszystkich rodzinnych grupach!',
    'Serduszka lecą szybciej niż makowiec ze świątecznego stołu!',
    'Influencerzy w całej Polsce nerwowo sprawdzają swoje statystyki.',
    'Takiego wyniku w lajkach nie miał jeszcze nikt w tej rodzinie!',
    'Za chwilę zadzwonią z telewizji śniadaniowej. Odbierzesz?',
  ],
  end: [
    'I to by było na tyle! Oznaczajcie Karola na zdjęciach, a ja idę na pierniczka.',
    'Dziękuję za wspaniałą grę! Lajki zbierajcie, ale o rewanżu nie zapominajcie!',
    'Brawo wszyscy! Zdjęcia macie, serduszka się sypią, a ja lecę po kompot.',
    'Koniec na dziś! Pamiętajcie: najwięcej serduszek i tak zbiera ten, kto pozmywa po kolacji.',
  ],
};
const likeJoke = (k) => LIKE_JOKES[k][Math.floor(Math.random() * LIKE_JOKES[k].length)];
function awardOrder() { return ['trophy', ...(hasTeamImgs() ? ['team'] : []), 'gp', 'mvp', ...(specialAward() ? ['special'] : []), 'stats', 'cover']; }
// ——— Nagroda specjalna Karola (Jan 26.12): jedna na grę; Karol wybiera kategorię, która najlepiej pasuje do tego,
// co naprawdę wydarzyło się w grze, i mówi, za co (z cytatem odpowiedzi). ———
const qt = (t) => `„${t}”`;
function specialAward() {
  const f = state.finale;
  if (!f?.awards) return null;
  if (f.special) return f.special;
  const humans = state.players.filter((p) => !p.bot && p.team);
  if (!humans.length) return null;
  const st = (p) => state.stats[p.id] || {};
  const finHits = (p) => (f.answers?.[p.id] || []).filter((a) => a && a.ai >= 0).length;
  const lose = f.winnerTeam === 'A' ? 'B' : f.winnerTeam === 'B' ? 'A' : null;
  const finList = (p) => (f.answers?.[p.id] || []).filter((a) => a && a.ai >= 0 && a.text).slice(0, 5).map((a) => qt(a.text)).join(', ');
  const cands = [];
  const add = (p, score, cat) => { if (p && score > 0) cands.push({ p, score, star: p.id === f.awards.gp.id || p.id === f.awards.mvp.id, ...cat }); };
  const top = (fn) => humans.reduce((b, p) => (fn(p) > fn(b) ? p : b), humans[0]);
  // 1. Najbardziej z czapy
  { const p = humans.filter((x) => st(x).oddMiss).sort((a, b) => st(a).oddMiss.odd - st(b).oddMiss.odd)[0];
    if (p && st(p).oddMiss.odd < 0.3) add(p, 3 + (0.3 - st(p).oddMiss.odd) * 10, { icon: '🎩', title: 'Najbardziej z czapy', desc: 'Dostaje ją osoba, która dała najbardziej zaskakującą odpowiedź całej gry, taką, na którą nie wpadł nikt ze stu ankietowanych', why: st(p).oddMiss.q ? `Na pytanie ${qt(st(p).oddMiss.q)} padła odpowiedź ${qt(st(p).oddMiss.text)}` : `Padła odpowiedź ${qt(st(p).oddMiss.text)}`,
      line: `Za odpowiedź ${qt(st(p).oddMiss.text)}! [laughs] Stu ankietowanych o tym nie pomyślało, ale ${p.name} tak. To się nazywa kreatywność!` }); }
  // 2. Król lub królowa pudła
  { const p = top((x) => st(x).misses || 0); const n = st(p).misses || 0;
    if (n >= 3) add(p, n * 0.8, { icon: '🥔', title: 'Mistrz pudła', desc: 'To nagroda za wytrwałość: dla osoby, która najczęściej trafiała obok tablicy i mimo to grała dalej z uśmiechem', why: `Aż ${n} odpowiedzi obok tablicy, najwięcej przy całym stole`,
      line: `${n} razy obok tablicy, a zapał ani na chwilę nie zgasł! [laughs] Taka wytrwałość zasługuje na order. No, przynajmniej na pierniczka.` }); }
  // 3. Seria bez pudła
  { const p = top((x) => st(x).bestRun || 0); const n = st(p).bestRun || 0;
    if (n >= 3) add(p, n, { icon: '🔥', title: 'Seria jak z karabinu', desc: 'Dostaje ją osoba z najdłuższą serią trafień bez ani jednego pudła', why: `${n} odpowiedzi z rzędu i każda na tablicy, nikt inny nie zbliżył się do tego wyniku`,
      line: `${n} trafień z rzędu bez jednego pudła! Tablica nie nadążała się odsłaniać!` }); }
  // 4. Najszybsza ręka (Jan 27.12: zamiast „Złotego strzału”, który i tak trafiał do MVP)
  { const p = top((x) => buzzWins[x.id] || 0); const n = buzzWins[p.id] || 0;
    if (n >= 2) add(p, n * 1.6, { icon: '⚡', title: 'Najszybsza ręka', desc: 'Dostaje ją osoba, która w pojedynkach najczęściej pierwsza wcisnęła „Znam!”', why: `Aż ${n} razy pierwsza ręka w górze, szybciej niż rywale`,
      line: `${n} razy pierwsza przy przycisku! Refleks jak u bramkarza w rzutach karnych!` }); }
  // 5. Snajper
  { const p = humans.filter((x) => (st(x).hits || 0) >= 3 && !(st(x).misses)).sort((a, b) => st(b).hits - st(a).hits)[0];
    if (p) add(p, 4 + st(p).hits * 0.5, { icon: '🔭', title: 'Snajper', desc: 'Dostaje ją osoba, która ani razu nie spudłowała', why: `${st(p).hits} odpowiedzi w rundach, wszystkie na tablicy, zero pudeł`,
      line: `${st(p).hits} odpowiedzi i każda na tablicy! Ani jednego pudła. Proszę sprawdzić, czy ${p.name} nie ma przypadkiem wyników ankiety w kieszeni!` }); }
  // 6. Pewniak
  { const p = top((x) => st(x).tops || 0); const n = st(p).tops || 0;
    if (n >= 2) add(p, n * 1.5, { icon: '🥇', title: 'Czytam w myślach', desc: 'Dostaje ją osoba, która najczęściej trafiała w odpowiedź numer jeden na tablicy', why: `Aż ${n} razy od razu najwyżej punktowana odpowiedź`,
      line: `${n} razy prosto w najwyżej punktowaną odpowiedź! Ta osoba myśli dokładnie jak stu ankietowanych naraz.` }); }
  // 7. Łowca niszy
  { const p = humans.filter((x) => st(x).lowHit).sort((a, b) => st(a).lowHit.points - st(b).lowHit.points)[0]; const h = p && st(p).lowHit;
    if (h && h.points <= 6) add(p, 7 - h.points, { icon: '🔎', title: 'Łowca niszy', desc: 'Dostaje ją osoba, która odkryła najrzadszą odpowiedź z tablicy, tę z samego dołu', why: `Odpowiedź ${qt(h.text)} podało tylko ${h.points} na stu ankietowanych, a jednak trafiona`,
      line: `Odpowiedź, którą podało zaledwie ${h.points} na stu ankietowanych: ${qt(h.text)}! To jak igła w stogu siana.` }); }
  // 8. Bohater przegranych
  if (lose) { const ps = humans.filter((x) => x.team === lose); const p = ps.length && ps.reduce((b, x) => ((f.awards.scores?.[x.id]?.all || 0) > (f.awards.scores?.[b.id]?.all || 0) ? x : b), ps[0]);
    const pts = p && (f.awards.scores?.[p.id]?.all || 0);
    if (pts > 0) add(p, 2 + pts / 60, { icon: '🛡️', title: 'Bohater przegranych', desc: 'Dostaje ją najlepszy gracz drużyny, której dziś zabrakło szczęścia', why: `${pts} punktów dla drużyny ${teamName(lose)}, najwięcej w tej drużynie`,
      line: `Drużyna ${teamName(lose)} nie wygrała, ale ${pts} punktów od tej osoby to prawdziwa walka do końca! Szacunek!` }); }
  // 9. Finałowa rakieta
  { const p = top(finHits); const n = finHits(p);
    if (n >= 4) add(p, n, { icon: '🚀', title: 'Finałowa rakieta', desc: 'Dostaje ją osoba, która w finale pod presją zegara trafiła najwięcej odpowiedzi', why: `${n} trafień na 5 pytań finału${finList(p) ? `: ${finList(p)}` : ''}`,
      line: `W finale ${n} trafień na pięć pytań! Zegar tykał, a palce fruwały po klawiaturze jak natchnione!` }); }
  // 10. Nieustraszony
  { const tot = (x) => (st(x).hits || 0) + (st(x).misses || 0); const p = top(tot); const n = tot(p);
    if (n >= 6) add(p, n * 0.4, { icon: '🎤', title: 'Najodważniejszy przy mikrofonie', desc: 'Dostaje ją osoba, która najczęściej odważyła się odpowiadać w rundach', why: `${n} odpowiedzi w rundach, więcej niż ktokolwiek inny`,
      line: `${n} odpowiedzi w rundach! Kiedy inni jeszcze się zastanawiali, tu odpowiedź była już gotowa. Mikrofon się prawie przegrzał!` }); }
  if (!cands.length) return null;
  // Jan 27.12: nagroda Karola ma wyróżnić kogoś innego niż Grand Prix i MVP, jeśli tylko jest za co
  const pool = cands.some((c) => !c.star) ? cands.filter((c) => !c.star) : cands;
  const best = pool.sort((a, b) => b.score - a.score)[0];
  return { id: best.p.id, name: best.p.name, team: best.p.team, icon: best.icon, title: best.title, desc: best.desc, why: best.why, line: best.line };
}
/** Statystyki gry do planszy i gazety. */
function gameStats() {
  const humans = state.players.filter((p) => p.team);
  const st = (p) => state.stats[p.id] || {};
  const top = (fn) => humans.length ? humans.reduce((b, p) => (fn(p) > fn(b) ? p : b), humans[0]) : null;
  const hits = top((p) => st(p).hits || 0), run = top((p) => st(p).bestRun || 0), hit = top((p) => st(p).bestHit?.points || 0);
  return { hits: hits && { name: hits.name, n: st(hits).hits || 0 }, run: run && { name: run.name, n: st(run).bestRun || 0 }, best: hit && st(hit).bestHit ? { name: hit.name, ...st(hit).bestHit } : null };
}
/** Osobne plansze: zdjęcie finalistów, po 10 s Grand Prix, potem MVP, na końcu plansza końcowa. */
function apTAwards() {
  const f = state.finale;
  const aw = f?.awards;
  if (!aw || f.phase !== 'done') return;
  tAwarding = true;
  const order = awardOrder();
  const at = order.indexOf(f.awardShow);
  const next = f.awardShow === 'wait' || at < 0 ? order[0] : order[at + 1];
  if (!next) { // po ostatniej planszy: żartobliwe zakończenie i plansza końcowa
    aiToken++;
    setHostLine({ id: 'tend2-' + Date.now(), text: `[cheerful] ${likeJoke('end')}`, at: Date.now() });
    tQuiet(() => { tAwarding = false; dispatch({ type: 'FINALE_AWARD', show: 'done' }, { undoable: false, speak: false }); }, 800);
    return;
  }
  // Jan 27.12: zdjęcie ma się pojawić na TV – jeśli jeszcze się robi, Karol chwilę czeka (najwyżej ok. 45 s)
  const imgKind = next === 'team' ? 'final' : next === 'gp' || next === 'mvp' ? next : null;
  if (imgKind && awardImgs.pending.has(imgKind)) {
    if (!imgWaitSince) imgWaitSince = Date.now();
    if (Date.now() - imgWaitSince < 45000) {
      if (!imgWaitSaid) { imgWaitSaid = true; aiToken++; setHostLine({ id: 'timg-' + Date.now(), text: '[cheerful] Chwileczkę, nasz fotograf jeszcze wywołuje zdjęcia… Kto się uśmiechał, ten będzie pięknie wyglądał!', at: Date.now() }); }
      clearTimeout(tTimer); tTimer = setTimeout(apTAwards, 700);
      return;
    }
  }
  imgWaitSince = 0;
  if (next === 'team' && !awardImgs.items.final) { dispatch({ type: 'FINALE_AWARD', show: 'team' }, { undoable: false, speak: false }); return apTAwards(); }
  const sp = next === 'special' ? specialAward() : null;
  // Jan 26.12: przy nagrodach Karol buduje napięcie: kategoria i za co, a zwycięzca dopiero na końcu.
  const hide = ['gp', 'mvp', 'special'].includes(next);
  dispatch({ type: 'FINALE_AWARD', show: next, hidden: hide, ...(sp ? { special: sp } : {}) }, { undoable: false, speak: false });
  aiToken++;
  const reveal = (text, pid, wait = 2500) => tQuiet(() => {
    dispatch({ type: 'FINALE_AWARD', show: next, hidden: false, ...(sp ? { special: sp } : {}) }, { undoable: false, speak: false });
    aiToken++;
    setHostLine({ id: 'trv-' + next + Date.now(), text, at: Date.now() }, { players: [pid] });
    // Jan 26.12: post w Familiogramie ma trwać naprawdę długo, także w szybkim teście
    tQuiet(apTAwards, wait, wait > 5000);
  }, 700);
  if (next === 'trophy') {
    // Jan 26.12: wielkie wejście pucharu jak w finale ligi (klip z Flow, 8 s), dopiero potem zdjęcie i nagrody
    const t0 = Date.now();
    setHostLine({ id: 'ttr-' + Date.now(), text: `[excited] Proszę państwa, nadeszła chwila, na którą wszyscy czekali! [short pause] Oto on… Puchar Familiady Świątecznej!`, at: Date.now() });
    tQuiet(() => tQuiet(apTAwards, Math.max(300, 8600 - (Date.now() - t0)), true), 0);
  } else if (next === 'team') {
    const lose = f.winnerTeam === 'A' ? 'B' : 'A';
    const sk = awardImgs.streak >= 3 ? `[laughs] A drużyna ${teamName(lose)}… przegrywa trzeci raz z rzędu i już nie wytrzymała, polały się łzy! Chusteczki proszę!`
      : awardImgs.streak === 2 ? `[laughs] A drużyna ${teamName(lose)} przegrywa drugi raz z rzędu, stąd te kwaśne miny. Głowa do góry!`
        : `Brawa dla drużyny ${teamName(lose)} za walkę do końca!`;
    setHostLine({ id: 'tteam-' + Date.now(), text: `[excited] Oto pamiątkowe zdjęcie! Drużyna ${teamName(f.winnerTeam)} z pucharem! ${sk} ${likeJoke('team')} Każdy z Was znajdzie to zdjęcie na swoim telefonie.`, at: Date.now() });
    tQuiet(apTAwards, 12000);
  } else if (next === 'gp') {
    setHostLine({ id: 'tgp-' + Date.now(), text: `[dramatically] A teraz nagrody indywidualne! Pierwsza z nich to Grand Prix turnieju. Dostaje ją osoba, która zdobyła najwięcej punktów w samym finale. [short pause] Zwycięzca uzbierał ${aw.gp.points} punktów${aw.gp.hits ? `, ${aw.gp.hits} trafień na pięć pytań` : ''}${aw.gp.list?.length ? `: ${aw.gp.list.map(qt).join(', ')}` : ''}… [short pause] A Grand Prix zdobywa… [long pause]`, at: Date.now() });
    reveal(`[excited] ${aw.gp.name}! [laughs] ${likeJoke('gp')}`, aw.gp.id, awardImgs.items.gp ? 16000 : 2500);
  } else if (next === 'mvp') {
    setHostLine({ id: 'tmvp-' + Date.now(), text: `[dramatically] Kolejny tytuł: MVP, czyli najlepszy gracz całej gry. Liczą się punkty ze wszystkich rund i z finału razem, bez mnożników. [short pause] Ta osoba zebrała aż ${aw.mvp.points} punktów${aw.mvp.rounds != null ? `: ${aw.mvp.rounds} w rundach i ${aw.mvp.fin} w finale` : ''}${aw.mvp.hits ? `, ${aw.mvp.hits} trafień na tablicy` : ''}${aw.mvp.tops ? `, w tym ${aw.mvp.tops} razy odpowiedź numer jeden` : ''}… [short pause] Tytuł MVP otrzymuje… [long pause]`, at: Date.now() });
    reveal(`[excited] ${aw.mvp.name}! [laughs] ${likeJoke('mvp')}`, aw.mvp.id, awardImgs.items.mvp ? 16000 : 2500);
  } else if (next === 'special') {
    setHostLine({ id: 'tsp-' + Date.now(), text: `[dramatically] A teraz coś ode mnie: nagroda specjalna Karola! [short pause] W tej grze przyznaję ją w kategorii… ${sp.title}! [short pause] ${sp.desc}. [short pause] Dlaczego właśnie ta osoba? ${sp.why}. [short pause] Nagroda specjalna wędruje do… [long pause]`, at: Date.now() });
    reveal(`[excited] ${sp.name}! ${sp.line}`, sp.id);
  } else if (next === 'stats') {
    const g = gameStats();
    const bits = [g.hits?.n ? `najwięcej trafień: ${g.hits.name}, ${g.hits.n}` : '', g.best ? `najwyżej punktowana odpowiedź gry: ${qt(g.best.text)} za ${g.best.points} punktów, ${g.best.name}` : '', g.run?.n >= 2 ? `najdłuższa seria bez pudła: ${g.run.name}, ${g.run.n} z rzędu` : ''].filter(Boolean);
    setHostLine({ id: 'tst-' + Date.now(), text: bits.length ? `Kilka liczb na koniec. ${bits.join('. ')}.` : 'Kilka liczb na koniec!', at: Date.now() });
    tQuiet(apTAwards, 4000);
  } else if (next === 'cover') {
    setHostLine({ id: 'tcv-' + Date.now(), text: `[excited] Gorąca wiadomość! Jutrzejszy Kurier Świąteczny już wydrukowany. Na pierwszej stronie: drużyna ${teamName(f.winnerTeam)}!`, at: Date.now() });
    tQuiet(apTAwards, 9000);
  }
}
function apF2FixEnd() {
  const f = state.finale;
  if (!apF2 || apF2.stage !== 'fix' || !f) return;
  apClearDeadline();
  apF2.stage = 'judge';
  dispatch({ type: 'FINALE_TIMER', stop: true }, { undoable: false, speak: false });
  for (const i of apF2.fix.qs) {
    const text = apF2.fix.ans[i];
    if (text && !SKIP.test(text)) dispatch({ type: 'FINALE_ENTRY', player: 1, q: i, ai: judgeFinale(text, f.questions[i].answers), text }, { speak: false, undoable: false });
    if (!state.finale.entries[1][i]) dispatch({ type: 'FINALE_ENTRY', player: 1, q: i, ai: -1, text: text || '—' }, { speak: false, undoable: false });
  }
  apF2RevealAll();
}
function apF2RevealAll() {
  if (!apF2) return;
  apF2.stage = 'reveal';
  sendPlayersState();
  aiToken++;
  setHostLine({ id: 'f2rev-' + Date.now(), text: 'Sprawdzamy odpowiedzi!', at: Date.now() });
  const step = () => {
    const f = state.finale;
    if (!f || f.phase === 'done') return;
    const p = finP();
    const i = f.entries[p].findIndex((e) => e && !e.revealed);
    if (i >= 0) { dispatch({ type: 'FINALE_REVEAL', player: p, q: i }); apRevealLater(step, 900); return; }
    if (f.phase === 'p1') { dispatch({ type: 'FINALE_NEXT' }, { speak: false, undoable: false }); dispatch({ type: 'FINALE_SHOW_P1' }, { speak: false, undoable: false }); apRevealLater(step, 900); return; }
    dispatch({ type: 'FINALE_END' });
  };
  apRevealLater(step, 1200);
}
function botFinText(i) {
  const q = state.finale?.questions[i];
  const opts = q?.answers || [];
  return Math.random() < 0.6 && opts.length ? opts[Math.floor(Math.random() * Math.min(4, opts.length))].text : BOT_MISS[Math.floor(Math.random() * BOT_MISS.length)];
}

/** Zapowiedź tury finalisty i czekanie na „Gotowy” na jego telefonie. */
let apFinGateT = null;
function apFinGate() {
  const f = state.finale;
  const p = finP();
  const name = (id) => state.players.find((x) => x.id === id)?.name || '';
  const [n1, n2] = f.players.map(name);
  const me = f.players[p];
  const secs = f.times[p] || (p ? 20 : 15);
  const words = { 15: 'piętnaście', 20: 'dwadzieścia', 25: 'dwadzieścia pięć', 30: 'trzydzieści', 35: 'trzydzieści pięć' }[secs] || String(secs);
  let text;
  if (p === 0) {
    text = `[dramatically] ${n2 ? `${n2}, prosimy wyjść z pokoju, żeby nic nie słyszeć! ` : ''}${n1}, zasady są proste: pięć pytań i ${words} sekund. Czas rusza po pierwszym pytaniu. Mów odpowiedź i klikaj „Wyślij”. Nie znasz? Kliknij „Dalej”, wrócimy do tego pytania później. Gdy będziesz gotowy, kliknij „Gotowy” na telefonie!`;
  } else {
    const p1 = f.entries[0].reduce((s2, x) => s2 + (x?.points || 0), 0);
    const need = Math.max(0, f.target - p1);
    text = `[excited] ${n2}, wracaj do nas! Stań plecami do telewizora. Masz ${words} sekund, te same pytania, a powtórzona odpowiedź nie przejdzie. Do ${f.target} punktów brakuje ${need}. Kliknij „Gotowy” na telefonie!`;
  }
  apFin.gateAsked = true;
  apQuiet(() => {
    if (!apFin || apFin.ready) return;
    aiToken++;
    setHostLine({ id: 'fingate-' + Date.now(), text, at: Date.now() }, { player: me });
    sendPlayersState();
    clearTimeout(apFinGateT);
    // Jan 24.12: druga osoba nie słyszała pierwszego pytania – nie ruszamy sami po minucie. Przypomnienie co 40 s, start dopiero po „Gotowy”
    // (awaryjnie po 4 minutach, żeby gra nie stała wiecznie).
    const remind = (n) => { apFinGateT = setTimeout(() => {
      if (!apFin || apFin.ready) return;
      if (n >= 6) { apFinGo(); return; }
      aiToken++; setHostLine({ id: 'fingate-r-' + Date.now(), text: `${name(me)}, czekamy! Kliknij „Gotowy” na telefonie, kiedy będziesz na miejscu.`, at: Date.now() }, { player: me });
      remind(n + 1);
    }, 40000 * (FAST ? 0.1 : 1)); };
    remind(0);
  }, 600);
}
function apFinGo() {
  if (!apFin || apFin.ready || state.game.status !== 'finale') return;
  clearTimeout(apFinGateT);
  apFin.ready = true;
  // Druga osoba stoi plecami do TV: dopiero teraz widownia widzi odpowiedzi pierwszej.
  if (finP() === 1) dispatch({ type: 'FINALE_SHOW_P1' }, { undoable: false, speak: false });
  aiToken++;
  setHostLine({ id: 'fingo-' + Date.now(), text: '[excited] Zaczynamy!', at: Date.now() });
  sendPlayersState();
  apFinale();
}

function apFinAsk() {
  const f = state.finale;
  if (!f || f.phase === 'done' || !apFin || apFin.asked) return;
  const q = f.questions[finQ];
  apFin.asked = true;
  apFin.tries = 0;
  setHostLine({ id: 'fq-' + Date.now(), text: q.question, at: Date.now() }, { player: f.players[finP()] || null });
  sendPlayersState();
  if (apFin.clock) return;
  // Zegar rusza, gdy Karol naprawdę skończy czytać pierwsze pytanie, i potem biegnie bez przerwy.
  apQuiet(() => {
    if (!apFin?.ready || apFin.clock) return;
    apFin.clock = true;
    apFin.endsAt = Date.now() + apFin.left * 1000 * (FAST ? 0.3 : 1);
    dispatch({ type: 'FINALE_TIMER', seconds: Math.max(1, Math.ceil(apFin.left)) }, { undoable: false, speak: false });
    apArm(apFin.left * 1000, apFinTimeUp);
  }, 150);
}

const SKIP = /^(dalej|pas|pasuje|pasuję|nastepne|następne|następne pytanie|nastepne pytanie|nie wiem dalej|dalej prosze|dalej proszę)[.!]*$/i;
function apFinaleAnswer(p, text) {
  const f = state.finale;
  if (!f || f.phase === 'done' || !apFin?.asked || f.players[finP()] !== p.id) return false;
  if (SKIP.test(String(text).trim())) { apFin.asked = false; sendPlayersState(); apFinale(); return true; } // wrócimy do niego później
  showSaid(p, text);
  const q = f.questions[finQ];
  const ai = judgeFinale(text, q.answers);
  dispatch({ type: 'FINALE_ENTRY', player: finP(), q: finQ, ai, text });
  if (!state.finale.entries[finP()][finQ]) { apFin.tries++; sendPlayersState(); return true; } // „Było!” – inna odpowiedź na to samo pytanie
  apFin.asked = false;
  renderFinale();
  apFinale();
  return true;
}

function apFinTimeUp() {
  const f = state.finale;
  if (!f || f.phase === 'done' || !apFin) return;
  apFin.asked = false;
  apFin.endsAt = 0;
  clearTimeout(apTimer);
  const p = finP();
  f.entries[p].forEach((e, i) => { if (!e) dispatch({ type: 'FINALE_ENTRY', player: p, q: i, ai: -1, text: '—' }, { speak: false, undoable: false }); });
  dispatch({ type: 'FINALE_TIMER', stop: true }, { undoable: false, speak: false });
  setHostLine({ id: 'finlate-' + Date.now(), text: 'Czas minął! Sprawdzamy odpowiedzi.', at: Date.now() });
  apFinReveal();
}

let apRevealTimer = null;
/** Jak apQuiet, ale z własnym zegarem: inne kroki Karola nie mogą skasować odsłaniania finału. */
function apRevealLater(fn, extra) {
  clearTimeout(apRevealTimer);
  const tick = () => {
    if (!apStarted || state.game.paused || aiBusy > 0 || Date.now() < speechBusyUntil + extra * WAIT_K) { apRevealTimer = setTimeout(tick, 250); return; }
    fn();
  };
  apRevealTimer = setTimeout(tick, 250);
}
function apFinReveal() {
  if (!apFin || apFin.revealing) return;
  apFin.revealing = true;
  const step = () => {
    const f = state.finale;
    if (!f || f.phase === 'done') return;
    const p = finP();
    const i = f.entries[p].findIndex((e) => e && !e.revealed);
    if (i >= 0) { dispatch({ type: 'FINALE_REVEAL', player: p, q: i }); apRevealLater(step, 900); return; }
    if (f.phase === 'p1') { apFin = null; finQ = 0; dispatch({ type: 'FINALE_NEXT' }, { speak: false }); return; }
    dispatch({ type: 'FINALE_END' });
  };
  apRevealLater(step, 1200);
}

// ——— Migawka stanu na telefonach graczy (zmiana ekranu w trakcie gry) ———
function queueSnapshot() {
  if (snapTimer || !playersCh) return;
  snapTimer = setTimeout(() => {
    snapTimer = null;
    if (state.game.status === 'setup' && !interview) return;
    playersCh?.send({ t: 'snap', snap: { state, interview, finQ } });
  }, 700);
}

function brainSnapCheck(pid, meta) {
  if (!meta || Date.now() - snapAsked < 4000) return;
  if (state.game.status !== 'setup' || interview) return; // ten ekran już prowadzi grę
  if (!acceptSnapshot(meta)) return;
  if (Date.now() - meta.age <= (load(RESET_AT_KEY) || 0) + 1000) return; // kopia sprzed „Od nowa” / „Zakończ grę”
  snapAsked = Date.now();
  playersCh?.send({ t: 'needSnap', pid });
}

function brainAdoptSnap(snap) {
  const s = snap?.state;
  if (!s || !s.game || !Array.isArray(s.teams) || !Array.isArray(s.players)) return;
  if (state.game.status !== 'setup' || interview) return;
  const extra = state.players.filter((p) => !s.players.some((x) => x.id === p.id));
  state = { ...s, players: [...s.players, ...extra], rev: Math.max(s.rev || 0, state.rev) + 1 };
  undoStack = [];
  interview = snap.interview || null;
  if (interview) save(KEYS.interview, interview); else remove(KEYS.interview);
  finQ = Number(snap.finQ) || 0;
  apFo = null;
  apFin = null;
  apFinPick = state.finale ? { done: true } : null; // po zmianie ekranu finaliści już wybrani
  apSteal = null; apPre = null;
  buzz = null;
  if (state.game.status === 'playing' && state.round) questionShown = state.game.roundIndex;
  if (state.game.paused) state = reduce(state, { type: 'RESUME' }).state;
  persist();
  broadcast([], null);
  renderAll();
  toast('Przywrócono grę z telefonu gracza', 'ok');
  setHostLine({ id: 'back-' + Date.now(), text: 'Wracamy do gry! Wszystko zapamiętałem, gramy dalej.', at: Date.now() });
  if (interview) apQuiet(() => showStep(), 1200);
  else apAfterChange();
}

// ——— Telefon prowadzącego przejmuje grę od Karola / oddaje ją z powrotem ———
async function adoptFromKarol(msg) {
  const s = msg.state;
  if (!s?.game || !Array.isArray(s.players)) return;
  if (s.game.status === 'setup' && !s.players.length && !msg.interview) return; // Karol jeszcze nic nie prowadził – zostaje stan z telefonu
  state = { ...s, rev: Math.max(s.rev || 0, state.rev) + 1 };
  undoStack = [];
  interview = msg.interview || null;
  if (interview) save(KEYS.interview, interview); else remove(KEYS.interview);
  finQ = Number(msg.finQ) || 0;
  if (state.game.status === 'playing' && state.round) questionShown = state.game.roundIndex;
  if (msg.playersCode && msg.playersCode !== playersCh?.code) {
    playersCh?.close();
    playersCh = null;
    save(PLAYERS_CODE_KEY, msg.playersCode);
    await ensurePlayersChannel();
  }
  persist();
  broadcast([], null);
  renderAll();
  toast('Przejmujesz prowadzenie od Karola. Gra toczy się dalej.', 'ok', 6000);
}

function handBackToKarol() {
  if (!relay || !hub.status().relay) { toast('Najpierw połącz się z telewizorem.', 'err'); return; }
  relay.send({ t: 'handback', state, interview, finQ, playersCode: playersCh?.code || null });
  toast('Karol wraca do prowadzenia gry. Ten telefon odłącza się od TV.', 'ok', 6000);
  setTimeout(() => { hub.removePeer(relay); relay = null; remove(RELAY_KEY); renderConn(); renderSettings(); }, 1500);
}

// ———————————————————— Renderowanie ————————————————————
function teamName(id) { return state.teams.find((t) => t.id === id)?.name || id; }

function renderAll() {
  renderScores();
  renderGame();
  renderHost();
  renderTalk();
  renderPeople();
  renderSettings();
  if (!$('#tab-questions').hidden) renderQuestions();
}

function renderScores() {
  const r = state.round;
  state.teams.forEach((t) => {
    const k = t.id.toLowerCase();
    $(`#${k}-name`).textContent = t.name;
    $(`#${k}-score`).textContent = t.score;
    const controls = r && r.controlling === t.id;
    $(`#${k}-x`).textContent = controls && r.strikes ? '✕'.repeat(r.strikes) : '';
    $(`#${k}-player`).textContent = r && r.phase !== 'done' ? (currentPlayer(state, t.id)?.name ? '🎤 ' + currentPlayer(state, t.id).name : '') : '';
    const el = $(`.sc[data-team="${t.id}"]`);
    el.classList.toggle('active', !!(r && r.phase === 'play' && controls));
    el.classList.toggle('stealing', !!(r && r.phase === 'steal' && !controls));
  });
  const g = state.game;
  $('#round-label').textContent = g.status === 'finished' ? 'Koniec' : g.status === 'finale' ? 'FINAŁ' : g.roundIndex >= 0 ? (isTiebreak(state) ? 'Dogrywka' : `Pytanie ${g.roundIndex + 1}/${state.settings.rounds}`) + (r ? ` ×${r.multiplier}` : '') : 'Start';
  $('#bank').textContent = r ? r.bank : 0;
  $('#adj-a-name').textContent = state.teams[0].name;
  $('#adj-b-name').textContent = state.teams[1].name;
}

function phaseText() {
  const r = state.round;
  const g = state.game;
  if (g.status === 'finished') return state.finale ? (state.finale.won ? `🏆 ${teamName(state.finale.team)} wygrywa finał (${state.finale.total} pkt)!` : `Finał: ${state.finale.total} pkt – zabrakło do ${state.finale.target}`) : g.winner ? `🏆 Wygrywa ${teamName(g.winner)}!` : 'Remis!';
  if (g.status === 'finale') return state.finale.phase === 'p1' ? 'Finał – pierwsza osoba' : 'Finał – druga osoba';
  if (g.paused) return '⏸ Pauza';
  if (!r) return g.status === 'intro' ? 'Trwa rozmowa z uczestnikami' : '';
  if (r.phase === 'faceoff') return 'Pojedynek – stuknij trafioną odpowiedź, potem wybierz drużynę';
  if (r.phase === 'play') return `Gra: ${teamName(r.controlling)} · błędy ${r.strikes}/3`;
  if (r.phase === 'steal') return `Przejęcie! ${teamName(other(r.controlling))} ma jedną szansę`;
  if (r.phase === 'done') return r.awardedTo ? `${teamName(r.awardedTo)} +${r.awarded} pkt` : 'Runda bez punktów';
  return '';
}

function renderGame() {
  const g = state.game;
  const r = state.round;
  const inFinale = !!state.finale && (g.status === 'finale' || g.status === 'finished');
  renderFinale();
  const live = !inFinale && !!r && (g.status === 'playing' || g.status === 'roundEnd' || g.status === 'finished');
  $('#game-setup').hidden = live || inFinale;
  $('#game-live').hidden = !live;
  $('#phase-line').textContent = phaseText();

  if (!live) {
    const n = state.players.length;
    const a = state.players.filter((p) => p.team === 'A').length;
    const b = state.players.filter((p) => p.team === 'B').length;
    $('#setup-summary').textContent = n
      ? `Uczestnicy: ${n} (${teamName('A')}: ${a}, ${teamName('B')}: ${b}). Rund: ${state.settings.rounds}.`
      : 'Dodaj uczestników w zakładce „Osoby” – prowadzący pozna ich w rozmowie. Możesz też grać bez profili.';
    $('#btn-go-interview').textContent = g.status === 'intro' && interview ? 'Wróć do rozmowy' : 'Zacznij od rozmowy z uczestnikami';
  } else {
    $('#q-cat').textContent = CATEGORIES[r.category] || '';
    $('#q-id').textContent = r.qid;
    $('#q-text').textContent = r.question;
    $('#faceoff').hidden = r.phase !== 'faceoff';
    $$('#faceoff [data-control]').forEach((b) => { b.textContent = `Gra: ${teamName(b.dataset.control)}`; });
    $('#answers').innerHTML = r.answers.map((a, i) => `
      <li><button class="ans ${a.revealed ? 'revealed' : ''}" data-i="${i}" type="button" ${a.revealed ? 'aria-disabled="true"' : ''}>
        <span class="n">${a.revealed ? '✓' : i + 1}</span>
        <span class="t">${esc(a.text)}${a.synonyms?.length ? `<span class="syn">${esc(a.synonyms.slice(0, 6).join(', '))}</span>` : ''}</span>
        <span class="p">${a.points * r.multiplier}</span>
      </button></li>`).join('');
  }

  // pasek akcji
  const strikeBtn = $('#btn-strike');
  strikeBtn.disabled = !r || r.phase === 'done' || g.status === 'finished' || inFinale;
  strikeBtn.textContent = r?.phase === 'steal' ? '✕ Przejęcie nieudane' : '✕ Błąd';
  $('#btn-undo').disabled = !undoStack.length;
  const next = $('#btn-next');
  next.disabled = g.status === 'finished';
  if (g.status === 'finished') next.textContent = 'Koniec gry';
  else if (g.status === 'finale') next.textContent = state.finale.phase === 'p1' ? 'Druga osoba ▶' : '🏆 Wynik finału';
  else if (!r) next.textContent = 'Runda 1 ▶';
  else if (r.phase === 'done') next.textContent = { round: 'Następne pytanie ▶', tiebreak: 'Dogrywka ▶', finale: '🏆 Finał ▶', end: '🏆 Podsumowanie' }[nextStep(state)];
  else next.textContent = 'Koniec rundy';
  $('#btn-pause').textContent = g.paused ? '▶ Wznów' : '⏸ Pauza';
  $('#btn-replace').disabled = !r || r.phase === 'done' || r.answers.some((a) => a.revealed) || r.strikes > 0;
}

function renderHost() {
  $('#host-line').textContent = stripTags(state.host.line?.text) || 'Kwestie prowadzącego pojawią się tutaj i na ekranie TV.';
  $('#btn-mute').textContent = state.settings.voice.muted ? '🔇 Wyciszony' : '🔊 Głos';
}

function renderTalk() {
  sendPlayersState();
  const step = currentStep();
  $('#talk-progress').textContent = interview ? `krok ${interview.idx + 1}/${interview.steps.length}` : '';
  $('#btn-talk-start').textContent = interview ? 'Zacznij rozmowę od początku' : '▶ Zacznij rozmowę';
  $('#btn-talk-next').hidden = !interview;
  $('#btn-talk-back').hidden = !interview;
  $('#btn-talk-reroll').hidden = !interview;
  $('#btn-talk-replay').hidden = !interview;
  if (!interview || !step) {
    $('#talk-who').textContent = '';
    $('#talk-line').textContent = state.players.length ? `${HOST_NAME} czeka na sygnał.` : 'Dodaj uczestników w zakładce „Osoby”.';
    $('#talk-answer').hidden = true;
    return;
  }
  const p = step.pid ? state.players.find((x) => x.id === step.pid) : null;
  const labels = { opening: 'Powitanie', rules: 'Zasady', greet: 'Powitanie osoby', ask: 'Pytanie', present: 'Przedstawienie', teams: 'Drużyny', start: 'Start gry' };
  const fields = { name: 'imię', age: 'wiek', job: 'zajęcie', hobbies: 'pasje', followup: 'pytanie dodatkowe' };
  $('#talk-who').textContent = `${labels[step.kind]}${p ? ' · ' + p.name : ''}${step.field ? ' · ' + fields[step.field] : ''}`;
  $('#talk-line').textContent = stripTags(state.host.line?.text || '');
  $('#talk-answer').hidden = step.kind !== 'ask';
  $('#btn-talk-next').textContent = step.kind === 'start' ? 'Zaczynamy grę ▶' : step.kind === 'ask' && !interview.answered[interview.idx] ? 'Pomiń ▶' : 'Dalej ▶';
}

function playerDetails(p) {
  const bits = [];
  if (p.age) bits.push(`${p.age} l.`);
  if (p.job) bits.push(p.job);
  if (p.hobbies) bits.push(p.hobbies);
  if (p.taboo) bits.push(`🚫 ${p.taboo}`);
  return bits.length ? bits.join(' · ') : 'brak szczegółów – prowadzący zapyta';
}

function renderPeople() {
  renderPlayersJoin();
  $('#team-a').value = state.teams[0].name;
  $('#team-b').value = state.teams[1].name;
  const block = (id, title, list) => `
    <div class="team-block" style="--tc: ${id === 'A' ? 'var(--team-a)' : id === 'B' ? 'var(--team-b)' : 'var(--muted)'}">
      <h3>${esc(title)} (${list.length})</h3>
      ${list.map((p) => `
        <div class="person card">
          <div class="nm">${photos[p.id] ? `<img class="ph" src="${photos[p.id]}" alt="">` : ''}${p.phone ? '📱 ' : ''}${esc(p.name)}</div>
          <div class="det">${esc(playerDetails(p))}</div>
          <div class="acts">
            <button class="btn small ${p.team === 'A' ? 'on' : ''}" data-assign="A" data-id="${p.id}" type="button" title="${esc(teamName('A'))}">A</button>
            <button class="btn small ${p.team === 'B' ? 'on' : ''}" data-assign="B" data-id="${p.id}" type="button" title="${esc(teamName('B'))}">B</button>
            <button class="btn small" data-edit="${p.id}" type="button" aria-label="Edytuj">✎</button>
            <button class="btn small" data-del="${p.id}" type="button" aria-label="Usuń">🗑</button>
          </div>
        </div>`).join('') || '<div class="empty small">—</div>'}
    </div>`;
  const A = state.players.filter((p) => p.team === 'A');
  const B = state.players.filter((p) => p.team === 'B');
  const N = state.players.filter((p) => !p.team);
  $('#people-list').innerHTML = state.players.length
    ? block('A', teamName('A'), A) + block('B', teamName('B'), B) + (N.length ? block('', 'Bez drużyny', N) : '')
    : '<div class="empty">Nikogo jeszcze nie ma. Dodaj uczestników – imię wystarczy.</div>';
}

function renderAiStatus() {
  const el = $('#ai-status');
  if (!el) return;
  const s = state.settings.ai || {};
  if (!ai.url) { el.textContent = 'Pośrednik AI nie jest jeszcze skonfigurowany – Karol mówi z szablonów.'; return; }
  if (s.enabled === false) { el.textContent = 'Tryb AI wyłączony – Karol mówi z szablonów.'; return; }
  const l = ai.last;
  if (!l) el.textContent = 'Tryb AI włączony. Karol będzie układał kwestie na żywo.';
  else if (l.ok) el.textContent = `✅ AI działa (${l.provider}${l.model ? ' · ' + l.model : ''}).`;
  else el.textContent = `⚠️ AI nie odpowiedziało (${l.error}) – Karol mówi z szablonów.`;
}

async function aiTailorQuestions() {
  if (!state.players.length) return toast('Najpierw dodaj graczy (i ich zawody lub pasje).', 'err');
  const btn = $('#btn-ai-questions');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '⏳ Karol układa pytania…';
  try {
    const players = state.players.filter((p) => !p.anon).map((p) => ({ name: p.name, age: p.age, job: p.job, hobbies: p.hobbies, taboo: p.taboo }));
    const count = Math.max(6, Math.min(12, players.length + 4));
    const avoid = bank.all().filter((q) => q.ai).map((q) => q.question);
    const raw = await ai.questions({ players, count, avoid });
    const ids = [];
    let rejected = 0;
    let fixed = 0;
    const known = new Set(bank.all().map((q) => normalizeText(q.question)));
    for (const q of raw) {
      try {
        const cat = ['swieta', 'rodzina', 'jedzenie', 'szkola', 'zwierzeta', 'podroze', 'kultura', 'sport'].includes(q.category) ? q.category : 'rodzina';
        // Sprawdzenie sensowności: odpowiedzi w pytaniu, powtórzenia, mylące synonimy, punkty.
        const r = repairQuestion(q);
        if (!r.question || known.has(normalizeText(r.question.question))) { rejected++; console.info('[AI] odrzucone pytanie:', q.question, r.reason || 'powtórka'); continue; }
        if (r.fixes.length) { fixed++; console.info('[AI] poprawione:', r.question.question, r.fixes); }
        const saved = bank.upsert({ question: r.question.question, category: cat, answers: r.question.answers, ai: true });
        known.add(normalizeText(saved.question));
        ids.push(saved.id);
      } catch { rejected++; }
    }
    if (!ids.length) throw new Error('AI nie zwróciło poprawnych pytań.');
    const set = bank.saveSet('Pod graczy (AI) ' + new Date().toLocaleDateString('pl-PL'), ids);
    saveOverrides(bank.o);
    dispatch({ type: 'SET_SETTINGS', patch: { questionSource: 'set:' + set.id } }, { speak: false, undoable: false });
    toast(`Gotowe: ${ids.length} pytań pod graczy${fixed ? `, ${fixed} poprawionych` : ''}${rejected ? `, ${rejected} odrzuconych jako bez sensu` : ''}. Gra użyje ich jako pierwszych.`, 'ok');
  } catch (e) {
    toast('Nie udało się ułożyć pytań: ' + e.message, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = old;
    renderAiStatus();
    renderSettings();
  }
}

function renderSettings() {
  const s = state.settings;
  $('#handback-box').hidden = !(relay && hub.status().relay);
  $('#s-ai').checked = s.ai?.enabled !== false;
  $('#s-teams-after').checked = s.teamsAfterTalk !== false;
  $('#s-ai-url').value = s.ai?.url || '';
  $('#s-ai-url').placeholder = ai.url || 'https://familiada-ai.….workers.dev';
  renderAiStatus();
  $('#s-rounds').value = s.rounds;
  $('#s-mult').value = s.multipliers.join(',');
  $('#s-answers').value = (s.answerCounts || []).join(',');
  $('#s-target').value = s.target ?? 300;
  $('#s-finale').checked = !!s.finale?.enabled;
  $('#s-finmode').value = s.finale?.mode === 'duo' ? 'duo' : 'teams';
  $('#s-faceoff').checked = !!s.faceoff;
  $('#s-sfx').checked = s.sfx !== false;
  $('#s-voice-ai').checked = s.voice.ai !== false;
  $('#s-voice-quality').value = s.voice.qualityV2 === 'best' ? 'best' : 'flash';
  $('#s-voice-on').checked = !s.voice.muted;
  $('#s-music').checked = s.music?.on !== false;
  $('#s-music-vol').value = s.music?.volume ?? 0.35;
  $('#s-muted').checked = !!s.voice.muted;
  $('#s-rate').value = s.voice.rate;
  $('#s-rate-val').textContent = Number(s.voice.rate).toFixed(2);
  $('#s-vol').value = s.voice.volume ?? 1;
  $('#s-stun').checked = deviceSettings().stun;
}

// ——— Pytania ———
const selected = new Set();
function renderQuestions() {
  const src = $('#q-source');
  const sets = bank.o.sets;
  src.innerHTML = `<option value="random">Losowo z wybranych kategorii</option>${sets.map((s) => `<option value="set:${s.id}">Zestaw: ${esc(s.name)} (${s.ids.length})</option>`).join('')}`;
  src.value = state.settings.questionSource || 'random';
  if (src.value !== state.settings.questionSource) src.value = 'random';
  const cats = state.settings.categories || [];
  $('#q-cats').innerHTML = Object.entries(CATEGORIES).map(([k, v]) => `<label><input type="checkbox" data-cat="${k}" ${!cats.length || cats.includes(k) ? 'checked' : ''}> ${esc(v)}</label>`).join('');
  $('#q-cats').hidden = src.value !== 'random';

  const filter = $('#q-filter');
  if (!filter.options.length) filter.innerHTML = `<option value="">Wszystkie</option>${Object.entries(CATEGORIES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}<option value="custom">Własne</option>`;
  const term = $('#q-search').value.trim().toLowerCase();
  const fcat = filter.value;
  const used = new Set(state.game.usedQuestionIds);
  const list = bank.all().filter((q) => (!fcat || (fcat === 'custom' ? q.custom : q.category === fcat)) && (!term || q.question.toLowerCase().includes(term) || q.answers.some((a) => a.text.toLowerCase().includes(term))));
  $('#q-count').textContent = `${list.length} pytań${used.size ? ` · w tej grze użyto: ${used.size}` : ''}`;
  $('#q-list').innerHTML = list.slice(0, 400).map((q) => `
    <li class="${used.has(q.id) ? 'used' : ''}">
      <input type="checkbox" data-sel="${q.id}" ${selected.has(q.id) ? 'checked' : ''} aria-label="Zaznacz">
      <div><div class="qc">${esc(CATEGORIES[q.category] || '')}${q.custom ? ' · własne' : bank.o.edited[q.id] ? ' · zmienione' : ''}</div><div class="qq">${esc(q.question)}</div></div>
      <button class="btn small" data-qedit="${q.id}" type="button">✎</button>
    </li>`).join('');
  $('#q-sel-count').textContent = selected.size;
  $('#sets').innerHTML = sets.length ? sets.map((s) => `<li><span class="grow">${esc(s.name)} <span class="muted small">(${s.ids.length})</span></span><button class="btn small" data-set-use="${s.id}" type="button">Graj tym</button><button class="btn small" data-set-del="${s.id}" type="button">🗑</button></li>`).join('') : '<li class="muted small">Zaznacz pytania na liście i zapisz je jako zestaw – zagrasz nimi po kolei.</li>';
}

function openQuestion(q) {
  const f = $('#question-form');
  $('#qf-cat').innerHTML = Object.entries(CATEGORIES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  f.elements.id.value = q?.id || '';
  f.elements.custom.value = q?.custom ? '1' : (q ? '' : '1');
  f.elements.category.value = q?.category || 'swieta';
  f.elements.question.value = q?.question || '';
  const answers = q?.answers || [];
  $('#qf-answers').innerHTML = Array.from({ length: 6 }, (_, i) => {
    const a = answers[i] || {};
    return `<div class="qf-row"><input type="text" name="text${i}" placeholder="Odpowiedź ${i + 1}" value="${esc(a.text || '')}" maxlength="40"><input type="number" name="pts${i}" min="1" max="100" placeholder="pkt" value="${a.points || ''}"><input type="text" name="syn${i}" placeholder="synonimy, po przecinku" value="${esc((a.synonyms || []).join(', '))}"></div>`;
  }).join('');
  $('#question-title').textContent = q ? 'Edytuj pytanie' : 'Nowe pytanie';
  $('#qf-restore').hidden = !q || q.custom || !bank.o.edited[q.id];
  $('#qf-delete').hidden = !q;
  $('#dlg-question').showModal();
}

function saveQuestionForm(value) {
  const f = $('#question-form');
  const id = f.elements.id.value;
  if (value === 'restore') { bank.restore(id); saveOverrides(bank.o); toast('Przywrócono oryginał'); renderQuestions(); return; }
  if (value === 'delete') {
    if (!confirm('Usunąć to pytanie z gry? (Wbudowane pytanie można przywrócić, importując konfigurację lub czyszcząc dane.)')) return;
    bank.hide(id); saveOverrides(bank.o); toast('Usunięto pytanie'); renderQuestions(); return;
  }
  if (value !== 'save') return;
  const q = {
    id: id || null,
    custom: f.elements.custom.value === '1',
    category: f.elements.category.value,
    question: f.elements.question.value,
    answers: Array.from({ length: 6 }, (_, i) => ({ text: f.elements[`text${i}`].value, points: f.elements[`pts${i}`].value, synonyms: f.elements[`syn${i}`].value })),
  };
  try {
    bank.upsert(q);
    saveOverrides(bank.o);
    toast('Zapisano pytanie', 'ok');
    renderQuestions();
  } catch (e) {
    toast(e.message, 'err', 5000);
    $('#dlg-question').showModal();
  }
}

// ——— Osoby ———
function openPlayer(p) {
  const f = $('#player-form');
  f.reset();
  f.elements.id.value = p?.id || '';
  ['name', 'age', 'job', 'hobbies', 'trivia', 'taboo'].forEach((k) => { f.elements[k].value = p?.[k] ?? ''; });
  f.elements.team.value = p?.team || autoTeam();
  f.elements.team.options[1].textContent = teamName('A');
  f.elements.team.options[2].textContent = teamName('B');
  $('#player-title').textContent = p ? 'Edytuj osobę' : 'Nowa osoba';
  $('#dlg-player').showModal();
}

function autoTeam() {
  const a = state.players.filter((p) => p.team === 'A').length;
  const b = state.players.filter((p) => p.team === 'B').length;
  return a <= b ? 'A' : 'B';
}

function quickAdd(text, assign) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  let added = 0;
  for (const l of lines) {
    const [name, age, job, hobbies] = l.split(';').map((x) => x?.trim());
    if (!name) continue;
    dispatch({ type: 'UPSERT_PLAYER', player: sanitizePlayer({ name, age, job, hobbies, team: assign ? autoTeam() : null }) }, { speak: false, undoable: false });
    added++;
  }
  toast(`Dodano osób: ${added}`, 'ok');
}

// ——— Losowanie drużyn ———
let drawResult = null;
const AGE_SHORT = { kid: 'dziecko', teen: 'nastolatek', adult: 'dorosły', senior: 'senior', unknown: 'wiek ?' };

function openDraw() {
  if (state.players.length < 2) return toast('Dodaj co najmniej dwie osoby.', 'err');
  if (!['setup', 'intro'].includes(state.game.status)) return toast('Drużyny można losować tylko przed pierwszym pytaniem. Zacznij nową grę, żeby wylosować od nowa.', 'err');
  drawResult = null;
  $('#draw-pins').innerHTML = state.players.map((p) => `<label><input type="checkbox" value="${p.id}" ${p.team ? '' : 'disabled'}> 📌 ${esc(p.name)} ${p.team ? `<span class="tm">${esc(teamName(p.team))}</span>` : ''}</label>`).join('');
  const noAge = state.players.filter((p) => p.age == null).length;
  $('#draw-age-info').textContent = noAge ? `Bez podanego wieku: ${noAge} ${noAge === 1 ? 'osoba' : 'os.'} – te osoby też rozkładam po równo.` : '';
  $('#draw-a-name').textContent = teamName('A');
  $('#draw-b-name').textContent = teamName('B');
  $('#dlg-draw').showModal();
  rollDraw();
}

function rollDraw() {
  const pinned = $$('#draw-pins input:checked').map((i) => i.value);
  $$('#draw-pins label').forEach((l) => l.classList.toggle('on', l.querySelector('input').checked));
  drawResult = drawTeams(state.players, { mode: $('#draw-mode').value, pinned }, Math.random);
  const byId = new Map(state.players.map((p) => [p.id, p]));
  const li = (o) => { const p = byId.get(o.id); return `<li>${esc(p.name)} <small>${AGE_SHORT[ageGroupOf(p.age)]}</small></li>`; };
  const a = drawResult.order.filter((o) => o.team === 'A');
  const b = drawResult.order.filter((o) => o.team === 'B');
  $('#draw-a').innerHTML = a.map(li).join('');
  $('#draw-b').innerHTML = b.map(li).join('');
  $('#draw-result').hidden = false;
  $('#draw-note').textContent = Math.abs(a.length - b.length) > 1
    ? `Uwaga: ${a.length} na ${b.length} – za dużo osób przypiętych do jednej drużyny.`
    : 'Kolejność na liście to kolejność gry w drużynie. Nie pasuje? Losuj jeszcze raz.';
  $('#btn-draw-ok').disabled = false;
}

function confirmDraw() {
  if (!drawResult) return;
  if (dispatch({ type: 'DRAW_TEAMS', order: drawResult.order })) toast('Drużyny wylosowane – patrzcie na TV!', 'ok');
  drawResult = null;
}

// ——— Test dwóch mikrofonów (L/P) ———
let stereo = null;
async function fillInputs() {
  const sel = $('#st-device');
  const cur = sel.value;
  const ins = await listInputs().catch(() => []);
  sel.innerHTML = '<option value="">Domyślne</option>' + ins.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || 'Mikrofon ' + (i + 1))}</option>`).join('');
  sel.value = cur;
}
async function toggleStereoTest() {
  const btn = $('#btn-stereo');
  if (stereo) { stereo.stop(); stereo = null; btn.textContent = '▶ Test dwóch mikrofonów'; return; }
  try {
    stereo = await startStereoMeter($('#st-device').value, ({ l, r, channels, separated, mono, label }) => {
      $('#st-l').style.width = Math.round(l * 100) + '%';
      $('#st-r').style.width = Math.round(r * 100) + '%';
      const ch = channels == null ? 'nieznana liczba kanałów' : `${channels} ${channels === 1 ? 'kanał' : 'kanały'}`;
      $('#st-verdict').textContent = separated
        ? `✅ Kanały są rozdzielone (${ch}${label ? ', ' + label : ''}). Można przypisać mikrofony drużynom.`
        : mono
          ? `❌ Oba kanały są identyczne (${ch}) – telefon lub przeglądarka zlewa dźwięk do mono. Sprawdź tryb Split w RØDE albo użyj Chrome na Androidzie.`
          : `Mów do jednego nadajnika… (${ch}${label ? ', ' + label : ''})`;
    });
    btn.textContent = '⏹ Zatrzymaj test';
    fillInputs();
  } catch (e) {
    toast('Nie udało się otworzyć mikrofonu: ' + e.message, 'err');
  }
}

// ——— Tryb demo: przykładowa rodzina, bez wpisywania imion ———
const DEMO_FAMILY = [
  { name: 'Ciocia Zosia', age: 78, job: 'emerytowana nauczycielka', hobbies: 'pierogi, krzyżówki', team: 'A' },
  { name: 'Tomek', age: 41, job: 'kierowca autobusu', hobbies: 'wędkarstwo, piłka nożna', team: 'B' },
  { name: 'Halina', age: 44, job: 'pielęgniarka', hobbies: 'ogród, pieczenie ciast', team: 'A' },
  { name: 'Kuba', age: 15, job: 'uczeń', hobbies: 'gry komputerowe, deskorolka', team: 'B' },
  { name: 'Ania', age: 8, job: 'uczennica', hobbies: 'konie, rysowanie', team: 'A' },
  { name: 'Dziadek Henio', age: 81, job: 'emerytowany stolarz', hobbies: 'ogród, szachy', team: 'B' },
];
function startDemo({ ask = true } = {}) {
  const real = state.players.length && !state.players.every((p) => p.demo);
  if (ask && real && !confirm('Tryb demo zastąpi obecnych uczestników przykładową rodziną (6 osób). Kontynuować?')) return;
  for (const p of [...state.players]) dispatch({ type: 'REMOVE_PLAYER', pid: p.id }, { speak: false, undoable: false });
  dispatch({ type: 'SET_TEAMS', names: ['Renifery', 'Bałwanki'] }, { speak: false, undoable: false });
  for (const p of DEMO_FAMILY) dispatch({ type: 'UPSERT_PLAYER', player: sanitizePlayer(p) }, { speak: false, undoable: false });
  dispatch({ type: 'RESET_GAME', keepUsed: false }, { speak: false, undoable: false });
  interview = null; remove(KEYS.interview);
  showTab('game');
  startRound();
  toast('Demo: Renifery kontra Bałwanki – gramy!', 'ok');
}

// ——— Zakładki ———
function showTab(name) {
  $$('.tab').forEach((t) => { t.hidden = t.dataset.tab !== name; });
  $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.go === name));
  document.body.className = 'admin tab-' + name;
  sessionStorage.setItem('familiada.tab', name);
  if (name === 'questions') renderQuestions();
  scrollTo(0, 0);
}

// ———————————————————— Zdarzenia UI ————————————————————
function bindUi() {
  $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) showTab(b.dataset.go); });

  // Gra
  $('#btn-go-interview').addEventListener('click', () => (interview ? (showTab('talk'), showStep()) : startInterview()));
  $('#btn-go-round').addEventListener('click', (e) => guard(e.currentTarget) && startRound());
  $('#btn-next').addEventListener('click', (e) => guard(e.currentTarget, 800) && nextAction());
  $('#btn-strike').addEventListener('click', (e) => guard(e.currentTarget, 900) && strike());
  $('#btn-undo').addEventListener('click', (e) => guard(e.currentTarget, 400) && undo());
  $('#answers').addEventListener('click', (e) => {
    const b = e.target.closest('.ans');
    if (!b || b.classList.contains('revealed') || !guard(b, 1000)) return;
    reveal(Number(b.dataset.i));
  });
  $('#suggest').addEventListener('click', (e) => {
    const ok = e.target.closest('[data-reveal]');
    if (ok && guard(ok, 1000)) reveal(Number(ok.dataset.reveal));
    const no = e.target.closest('[data-strike]');
    if (no && guard(no, 900)) strike();
  });
  $('#answer-input').addEventListener('input', checkAnswer);
  $('#answer-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); checkAnswer(); } });
  $('#btn-mic').addEventListener('click', () => toggleMic($('#answer-input'), $('#btn-mic'), checkAnswer));
  $('#faceoff').addEventListener('click', (e) => { const b = e.target.closest('[data-control]'); if (b && guard(b)) dispatch({ type: 'SET_CONTROL', team: b.dataset.control }); });
  $$('.sc').forEach((b) => b.addEventListener('click', () => {
    if (state.round?.phase === 'faceoff' && guard(b)) dispatch({ type: 'SET_CONTROL', team: b.dataset.team });
  }));
  $('#btn-switch').addEventListener('click', (e) => guard(e.currentTarget) && dispatch({ type: 'SWITCH_TEAM' }));
  $('#btn-replace').addEventListener('click', (e) => {
    if (!guard(e.currentTarget)) return;
    const q = bank.pickNext(state.settings, state.game.usedQuestionIds);
    if (q) dispatch({ type: 'REPLACE_QUESTION', question: q });
  });
  $('#btn-next-a').addEventListener('click', () => dispatch({ type: 'NEXT_PLAYER', team: 'A' }, { speak: false }));
  $('#btn-next-b').addEventListener('click', () => dispatch({ type: 'NEXT_PLAYER', team: 'B' }, { speak: false }));
  $('#btn-award-a').addEventListener('click', (e) => guard(e.currentTarget) && dispatch({ type: 'AWARD', team: 'A' }));
  $('#btn-award-b').addEventListener('click', (e) => guard(e.currentTarget) && dispatch({ type: 'AWARD', team: 'B' }));
  $('#btn-reveal-rest').addEventListener('click', (e) => guard(e.currentTarget) && dispatch({ type: 'REVEAL_REST' }));
  $('#btn-pause').addEventListener('click', (e) => guard(e.currentTarget) && dispatch({ type: state.game.paused ? 'RESUME' : 'PAUSE' }));
  $$('[data-adj]').forEach((b) => b.addEventListener('click', () => guard(b, 250) && dispatch({ type: 'ADJUST_SCORE', team: b.dataset.adj, delta: Number(b.dataset.d) }, { speak: false })));
  $('#btn-end-game').addEventListener('click', () => { if (confirm('Zakończyć grę i pokazać podsumowanie?')) dispatch({ type: 'END_GAME' }); });
  $('#btn-new-game').addEventListener('click', () => {
    if (!confirm('Zacząć nową grę? Wyniki zostaną wyzerowane, uczestnicy zostają. Pytania z tej gry nie powtórzą się.')) return;
    dispatch({ type: 'RESET_GAME', keepUsed: true }, { speak: false });
    interview = null; remove(KEYS.interview);
  });

  // Prowadzący
  $('#btn-replay').addEventListener('click', () => hub.send({ t: 'replay' }));
  $('#btn-reroll').addEventListener('click', () => {
    const line = lastEvents.length ? lineForEvents(lastEvents) : null;
    if (line) setHostLine(line); else toast('Brak kwestii do zamiany');
  });
  $('#btn-mute').addEventListener('click', () => {
    dispatch({ type: 'SET_SETTINGS', patch: { voice: { muted: !state.settings.voice.muted } } }, { speak: false, undoable: false });
    if (state.settings.voice.muted) { hub.send({ t: 'stopSpeech' }); stopSpeaking(); }
  });

  // Rozmowa
  $('#btn-talk-start').addEventListener('click', startInterview);
  $('#btn-talk-next').addEventListener('click', (e) => guard(e.currentTarget, 500) && talkNext());
  $('#btn-talk-back').addEventListener('click', talkBack);
  $('#btn-talk-reroll').addEventListener('click', () => showStep(true));
  $('#btn-talk-replay').addEventListener('click', () => hub.send({ t: 'replay' }));
  $('#btn-talk-save').addEventListener('click', saveTalkAnswer);
  $('#talk-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveTalkAnswer(); });
  $('#btn-talk-mic').addEventListener('click', () => toggleMic($('#talk-input'), $('#btn-talk-mic')));
  $('#btn-talk-skip').addEventListener('click', () => {
    interview = null; remove(KEYS.interview);
    showTab('game');
    if (!state.round) startRound();
  });

  // Osoby
  const setTeams = () => dispatch({ type: 'SET_TEAMS', names: [$('#team-a').value || 'Drużyna A', $('#team-b').value || 'Drużyna B'] }, { speak: false, undoable: false });
  $('#team-a').addEventListener('change', setTeams);
  $('#team-b').addEventListener('change', setTeams);
  $('#btn-add-player').addEventListener('click', () => openPlayer(null));
  $('#btn-quick-add').addEventListener('click', () => { $('#quick-text').value = ''; $('#dlg-quick').showModal(); });
  $('#dlg-quick').addEventListener('close', () => { if ($('#dlg-quick').returnValue === 'ok') quickAdd($('#quick-text').value, $('#quick-assign').checked); });
  $('#btn-shuffle').addEventListener('click', openDraw);
  $('#btn-anon-add').addEventListener('click', () => {
    const n = Number.parseInt(prompt('Ile osób przedstawi się Karolowi w rozmowie? (imię podadzą sami)', '4'), 10);
    if (!(n > 0 && n <= 16)) return;
    const start = state.players.length;
    for (let i = 1; i <= n; i++) dispatch({ type: 'UPSERT_PLAYER', player: sanitizePlayer({ name: `Gracz ${start + i}`, anon: true, team: state.settings.teamsAfterTalk === false ? autoTeam() : null }) }, { speak: false, undoable: false });
    toast(`Dodano ${n} miejsc. W rozmowie Karol zapyta o imiona.`, 'ok');
  });
  $('#s-ai').addEventListener('change', (e) => dispatch({ type: 'SET_SETTINGS', patch: { ai: { enabled: e.target.checked } } }, { speak: false, undoable: false }));
  $('#s-ai-url').addEventListener('change', (e) => {
    const v = e.target.value.trim();
    if (v && !/^https:\/\//.test(v) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(v)) return toast('Adres musi zaczynać się od https://', 'err');
    dispatch({ type: 'SET_SETTINGS', patch: { ai: { url: v } } }, { speak: false, undoable: false });
  });
  $('#btn-ai-test').addEventListener('click', async () => {
    try { const h = await ai.health(); toast(`Pośrednik działa. Gemini: ${h.gemini ? 'tak' : 'brak klucza'}, OpenRouter: ${h.openrouter ? 'tak' : 'brak klucza'}.`, 'ok'); } catch (e) { toast('Brak połączenia z pośrednikiem: ' + e.message, 'err'); }
  });
  $('#btn-ai-questions').addEventListener('click', aiTailorQuestions);
  $('#btn-stereo').addEventListener('click', toggleStereoTest);
  $('#btn-handback').addEventListener('click', (e) => guard(e.currentTarget, 2000) && handBackToKarol());
  $('#btn-demo').addEventListener('click', () => startDemo());
  $('#s-teams-after').addEventListener('change', (e) => dispatch({ type: 'SET_SETTINGS', patch: { teamsAfterTalk: e.target.checked } }, { speak: false, undoable: false }));
  $('#btn-draw-roll').addEventListener('click', rollDraw);
  $('#draw-mode').addEventListener('change', rollDraw);
  $('#draw-pins').addEventListener('change', rollDraw);
  $('#dlg-draw').addEventListener('close', () => { if ($('#dlg-draw').returnValue === 'ok') confirmDraw(); else drawResult = null; });
  $('#player-form').addEventListener('submit', (e) => {
    if (e.submitter?.value !== 'save') return;
    const f = e.target;
    if (!f.elements.name.value.trim()) { e.preventDefault(); toast('Podaj imię lub pseudonim', 'err'); return; }
    const data = Object.fromEntries(new FormData(f));
    const player = sanitizePlayer({ ...data, id: data.id || undefined });
    dispatch({ type: 'UPSERT_PLAYER', player }, { speak: false });
    toast('Zapisano: ' + player.name, 'ok');
  });
  $('#people-list').addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const p = state.players.find((x) => x.id === (t.dataset.id || t.dataset.edit || t.dataset.del));
    if (!p) return;
    if (t.dataset.assign) dispatch({ type: 'UPSERT_PLAYER', player: { ...p, team: p.team === t.dataset.assign ? null : t.dataset.assign } }, { speak: false });
    if (t.dataset.edit) openPlayer(p);
    if (t.dataset.del && confirm(`Usunąć profil: ${p.name}?`)) dispatch({ type: 'REMOVE_PLAYER', pid: p.id }, { speak: false });
  });

  // Pytania
  $('#q-search').addEventListener('input', renderQuestions);
  $('#q-filter').addEventListener('change', renderQuestions);
  $('#q-source').addEventListener('change', (e) => dispatch({ type: 'SET_SETTINGS', patch: { questionSource: e.target.value } }, { speak: false, undoable: false }));
  $('#q-cats').addEventListener('change', () => {
    const cats = $$('#q-cats [data-cat]').filter((c) => c.checked).map((c) => c.dataset.cat);
    if (!cats.length) { toast('Zostaw co najmniej jedną kategorię', 'err'); renderQuestions(); return; }
    dispatch({ type: 'SET_SETTINGS', patch: { categories: cats.length === Object.keys(CATEGORIES).length ? [] : cats } }, { speak: false, undoable: false });
  });
  $('#q-list').addEventListener('change', (e) => {
    const id = e.target.dataset.sel;
    if (!id) return;
    if (e.target.checked) selected.add(id); else selected.delete(id);
    $('#q-sel-count').textContent = selected.size;
  });
  $('#q-list').addEventListener('click', (e) => { const b = e.target.closest('[data-qedit]'); if (b) openQuestion(bank.get(b.dataset.qedit)); });
  $('#btn-q-new').addEventListener('click', () => openQuestion(null));
  $('#dlg-question').addEventListener('close', () => saveQuestionForm($('#dlg-question').returnValue));
  $('#btn-q-set').addEventListener('click', () => {
    if (!selected.size) return toast('Zaznacz pytania na liście');
    const name = prompt('Nazwa zestawu:', 'Nasz zestaw');
    if (name === null) return;
    const set = bank.saveSet(name, [...selected]);
    saveOverrides(bank.o);
    selected.clear();
    toast(`Zapisano zestaw „${set.name}” (${set.ids.length})`, 'ok');
    renderQuestions();
  });
  $('#sets').addEventListener('click', (e) => {
    const use = e.target.closest('[data-set-use]');
    const del = e.target.closest('[data-set-del]');
    if (use) { dispatch({ type: 'SET_SETTINGS', patch: { questionSource: 'set:' + use.dataset.setUse } }, { speak: false, undoable: false }); toast('Gra użyje tego zestawu'); renderQuestions(); }
    if (del && confirm('Usunąć zestaw? (Pytania zostają.)')) {
      bank.deleteSet(del.dataset.setDel); saveOverrides(bank.o);
      if (state.settings.questionSource === 'set:' + del.dataset.setDel) dispatch({ type: 'SET_SETTINGS', patch: { questionSource: 'random' } }, { speak: false, undoable: false });
      renderQuestions();
    }
  });

  // Ustawienia
  const setS = (patch) => dispatch({ type: 'SET_SETTINGS', patch }, { speak: false, undoable: false });
  $('#s-rounds').addEventListener('change', (e) => {
    const n = Math.max(1, Math.min(12, Number.parseInt(e.target.value, 10) || 5));
    setS({ rounds: Math.max(n, state.game.roundIndex + 1) });
  });
  $('#s-mult').addEventListener('change', (e) => {
    const m = e.target.value.split(/[,; ]+/).map((x) => Number.parseInt(x, 10)).filter((x) => x > 0 && x < 10);
    setS({ multipliers: m.length ? m : [1] });
  });
  $('#s-answers').addEventListener('change', (e) => {
    const m = e.target.value.split(/[,; ]+/).map((x) => Number.parseInt(x, 10)).filter((x) => x >= 1 && x <= 6);
    setS({ answerCounts: m.length ? m : [6] });
  });
  $('#s-target').addEventListener('change', (e) => setS({ target: Math.max(0, Number.parseInt(e.target.value, 10) || 0) }));
  $('#s-finale').addEventListener('change', (e) => setS({ finale: { enabled: e.target.checked } }));
  $('#s-finmode').addEventListener('change', (e) => setS({ finale: { mode: e.target.value } }));
  $('#btn-classic').addEventListener('click', () => {
    const d = createInitialState().settings;
    setS({ rounds: d.rounds, multipliers: d.multipliers, answerCounts: d.answerCounts, target: d.target, finale: d.finale });
    toast('Przywrócono format klasyczny: 6/6/6/5/3, ×1 ×1 ×1 ×2 ×3, do 300 pkt, finał 200 pkt');
  });
  $('#s-faceoff').addEventListener('change', (e) => setS({ faceoff: e.target.checked }));
  $('#s-sfx').addEventListener('change', (e) => setS({ sfx: e.target.checked }));
  $('#s-voice-ai').addEventListener('change', (e) => setS({ voice: { ai: e.target.checked } }));
  $('#s-voice-quality').addEventListener('change', (e) => setS({ voice: { qualityV2: e.target.value, quality: e.target.value } }));
  $('#s-voice-on').addEventListener('change', (e) => { setS({ voice: { muted: !e.target.checked } }); if (!e.target.checked) { hub.send({ t: 'stopSpeech' }); stopSpeaking(); } });
  $('#s-music').addEventListener('change', (e) => setS({ music: { on: e.target.checked } }));
  $('#s-music-vol').addEventListener('change', (e) => setS({ music: { volume: Number(e.target.value) } }));
  $('#btn-test-tts').addEventListener('click', () => { if (!hub.send({ t: 'testSound' })) toast('TV nie jest połączony', 'err'); });
  $('#s-muted').addEventListener('change', (e) => { setS({ voice: { muted: e.target.checked } }); if (e.target.checked) { hub.send({ t: 'stopSpeech' }); stopSpeaking(); } });
  $('#s-rate').addEventListener('input', (e) => { $('#s-rate-val').textContent = Number(e.target.value).toFixed(2); });
  $('#s-rate').addEventListener('change', (e) => setS({ voice: { rate: Number(e.target.value) } }));
  $('#s-vol').addEventListener('change', (e) => setS({ voice: { volume: Number(e.target.value) } }));
  $('#btn-test-sound').addEventListener('click', () => { if (!hub.send({ t: 'testSound' })) toast('TV nie jest połączony', 'err'); });
  // Finał
  $('#fin-timer').addEventListener('click', finTimerToggle);
  $('#fin-input').addEventListener('input', finCheck);
  $('#fin-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finCheck(); } });
  $('#fin-mic').addEventListener('click', () => toggleMic($('#fin-input'), $('#fin-mic'), finCheck));
  $('#fin-suggest').addEventListener('click', (e) => {
    const b = e.target.closest('[data-fin-ai]');
    if (!b || !guard(b, 300)) return;
    const ai = Number(b.dataset.finAi);
    const q = state.finale.questions[finQ];
    finRecord(ai, ai >= 0 ? q.answers[ai].text : ($('#fin-input').value.trim() || '—'));
  });
  $('#fin-list').addEventListener('click', (e) => {
    const rv = e.target.closest('[data-fin-reveal]');
    if (rv) { const [pl, q] = rv.dataset.finReveal.split(':').map(Number); dispatch({ type: 'FINALE_REVEAL', player: pl, q }); return; }
    const row = e.target.closest('[data-fin-q]');
    if (row && state.finale?.phase !== 'done') { finQ = Number(row.dataset.finQ); renderFinale(); $('#fin-input').focus(); }
  });
  $('#fin-reveal-all').addEventListener('click', () => {
    const f = state.finale; if (!f) return;
    const p = f.phase === 'done' ? 1 : finP();
    f.entries[p].forEach((e, q) => { if (e && !e.revealed) dispatch({ type: 'FINALE_REVEAL', player: p, q }, { speak: q === f.entries[p].length - 1 }); });
  });
  $('#fin-skip').addEventListener('click', () => { finAdvance(); renderFinale(); });
  const setFinPlayers = () => dispatch({ type: 'FINALE_PLAYERS', players: [$('#fin-p1').value, $('#fin-p2').value] }, { speak: false, undoable: false });
  $('#fin-p1').addEventListener('change', setFinPlayers);
  $('#fin-p2').addEventListener('change', setFinPlayers);

  $('#btn-test-phone').addEventListener('click', () => {
    if (ttsStatus() !== 'ok') { toast('Ten telefon nie ma polskiego głosu syntezy mowy.', 'err'); return; }
    speakOnPhone({ text: 'Dzień dobry, tu Karol! Sprawdzam głos na telefonie.' }, true);
  });
  $('#s-voice-out').value = voiceOut();
  $('#s-voice-out').addEventListener('change', (e) => { saveDeviceSettings({ voiceOut: e.target.value }); renderVoiceInfo(); });
  onVoicesReady(renderVoiceInfo);
  $('#s-mic').addEventListener('change', async (e) => {
    if (e.target.checked) { e.target.checked = false; await askMicConsent(); } else saveDeviceSettings({ mic: null });
  });
  $('#btn-mic-install').addEventListener('click', async () => {
    toast('Pobieram model mowy…');
    const ok = await installLocalRecognition();
    toast(ok ? 'Model pobrany' : 'Nie udało się pobrać modelu', ok ? 'ok' : 'err');
    initMic();
  });
  $('#s-stun').addEventListener('change', (e) => saveDeviceSettings({ stun: e.target.checked }));
  $('#btn-open-tv').addEventListener('click', openLocalTv);
  $('#btn-scan-tv').addEventListener('click', openScanner);
  $('#btn-export').addEventListener('click', () => {
    const data = buildExport(state, bank.o);
    download(`familiada-konfiguracja-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 2));
  });
  $('#import-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = parseImport(await file.text());
      if (!confirm(`Zaimportować ${data.players.length} osób${data.questions ? ' oraz pytania i zestawy' : ''}? Obecni uczestnicy zostaną zastąpieni.`)) return;
      state.players.forEach((p) => dispatch({ type: 'REMOVE_PLAYER', pid: p.id }, { speak: false, undoable: false }));
      data.players.forEach((p) => dispatch({ type: 'UPSERT_PLAYER', player: sanitizePlayer(p) }, { speak: false, undoable: false }));
      if (data.teams.length) dispatch({ type: 'SET_TEAMS', names: data.teams.map((t) => t.name) }, { speak: false, undoable: false });
      if (data.settings) dispatch({ type: 'SET_SETTINGS', patch: data.settings }, { speak: false, undoable: false });
      if (data.questions?.version === 1) { bank.o = { ...bank.o, ...data.questions }; saveOverrides(bank.o); }
      toast('Zaimportowano konfigurację', 'ok');
    } catch (err) { toast(err.message, 'err', 5000); }
  });
  $('#btn-reset-history').addEventListener('click', () => {
    if (!confirm('Wyczyścić wyniki, historię rund i listę użytych pytań? Uczestnicy zostają.')) return;
    dispatch({ type: 'RESET_GAME', keepUsed: false }, { speak: false });
    undoStack = []; persist(); renderAll();
    interview = null; remove(KEYS.interview);
  });
  $('#btn-wipe').addEventListener('click', () => {
    if (!confirm('Usunąć WSZYSTKIE dane (profile, pytania własne, zestawy, stan gry) z tej przeglądarki?')) return;
    wipeAll();
    location.reload();
  });

  // Połączenie
  $('#conn-btn').addEventListener('click', () => { renderConn(); $('#dlg-conn').showModal(); });
  $('#btn-conn-close').addEventListener('click', () => $('#dlg-conn').close());
  $('#btn-conn-scan').addEventListener('click', () => { $('#dlg-conn').close(); openScanner(); });
  $('#btn-conn-local').addEventListener('click', () => { $('#dlg-conn').close(); openLocalTv(); });
  $('#btn-conn-paste').addEventListener('click', () => {
    const t = prompt('Wklej link lub kod z ekranu TV:');
    if (!t) return;
    $('#dlg-conn').close();
    const r = extractRoomCode(t);
    if (r) connectRelay(r); else acceptOfferCode(extractCode(t));
  });
  $('#btn-scan-close').addEventListener('click', closeScanner);
  $('#dlg-scan').addEventListener('close', () => { scanner?.stop(); scanner = null; });
  $('#btn-pair-close').addEventListener('click', () => $('#dlg-pair').close());
  $('#btn-copy-answer').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#answer-code').textContent); toast('Skopiowano kod'); } catch { toast('Zaznacz kod i skopiuj ręcznie', 'err'); }
  });
  $('#btn-share-answer').addEventListener('click', async () => {
    const text = $('#answer-code').textContent;
    if (navigator.share) { try { await navigator.share({ text }); } catch { /* anulowano */ } } else toast('Udostępnianie niedostępne – użyj „Kopiuj”.');
  });

  initMic();
}

if (BRAIN) setInterval(botTick, 400); // wirtualni goście – nic nie robi, gdy ich nie ma
boot();
