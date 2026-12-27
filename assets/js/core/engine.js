// Silnik rozgrywki: czysta funkcja reduce(state, action) -> { state, events }.
// Nie dotyka DOM ani sieci, dzięki czemu da się go testować w Node.

import { TEAM_NAMES } from './teamnames.js';

export const SCHEMA_VERSION = 1;
export const MAX_STRIKES = 3;
const DEDUPE_WINDOW = 30;

// Format klasyczny (regulamin teleturnieju): 5 pytań – 6/6/6/5/3 odpowiedzi, mnożniki ×1 ×1 ×1 ×2 ×3,
// dogrywka (×3, 3 odpowiedzi) aż któraś drużyna ma 300 pkt, potem finał na 200 pkt.
export const FORMAT_VERSION = 2;
export const DEFAULT_SETTINGS = {
  formatV: FORMAT_VERSION,
  rounds: 5,
  multipliers: [1, 1, 1, 2, 3],
  answerCounts: [6, 6, 6, 5, 3],
  target: 300, // 0 = bez progu (gra kończy się po ostatnim pytaniu)
  finale: { enabled: true, target: 200, times: [30, 35], questions: 5, mode: 'teams', teamSeconds: 35 }, // mode: 'teams' (Jan 26.12, drużyna na drużynę) albo 'duo' (dwie osoby)
  categories: [], // puste = wszystkie
  questionSource: 'random', // 'random' | 'set:<id>'
  faceoff: true,
  voice: { muted: false, rate: 1, volume: 1, ai: true, quality: 'flash' }, // quality: flash (domyślnie, taniej) | best; stare zapisane „best” nie obowiązuje – liczy się qualityV2 (ElevenLabs) // ai = lektor AI (głos z pośrednika), inaczej syntezator urządzenia
  sfx: true,
  music: { on: true, volume: 0.35 },
  ai: { enabled: true, url: '' },
  teamsAfterTalk: true, // Karol losuje drużyny po rozmowie ze wszystkimi // url pusty = adres domyślny z net/ai.js
};

export function createInitialState(overrides = {}) {
  return {
    v: SCHEMA_VERSION,
    rev: 0,
    teams: [
      { id: 'A', name: TEAM_NAMES[0], score: 0 },
      { id: 'B', name: TEAM_NAMES[1], score: 0 },
    ],
    players: [],
    settings: structuredClone(DEFAULT_SETTINGS),
    game: { status: 'setup', paused: false, roundIndex: -1, usedQuestionIds: [], history: [] },
    round: null,
    finale: null,
    stats: {},
    host: { line: null, used: [] },
    recentActionIds: [],
    ...overrides,
  };
}

export const other = (team) => (team === 'A' ? 'B' : 'A');

export function multiplierFor(settings, roundIndex) {
  const m = settings.multipliers || [];
  return m[roundIndex] ?? m[m.length - 1] ?? 1;
}

export function answersFor(settings, roundIndex) {
  const c = settings.answerCounts || [];
  const n = c[roundIndex] ?? c[c.length - 1] ?? 5;
  return Math.max(1, Math.min(8, n));
}

/** Ostatnie pytanie gry głównej albo dogrywka. */
export function isFinalRound(state, roundIndex = state.game.roundIndex) {
  return roundIndex >= state.settings.rounds - 1;
}
export const isTiebreak = (state, roundIndex = state.game.roundIndex) => roundIndex >= state.settings.rounds;

/**
 * Punkty odpowiedzi na tablicy zawsze sumują się do 100 (Jan: „pytają 100 osób”), także przy 5 i 3 odpowiedziach.
 * Proporcje zostają, kolejność malejąca, każda odpowiedź co najmniej 1 punkt, a pierwsza jest jednoznacznie najwyższa.
 * points: liczby w kolejności malejącej. Zwraca nową tablicę.
 */
export function pointsTo100(points) {
  const n = points.length;
  if (!n) return [];
  if (n === 1) return [100];
  const src = points.map((p) => Math.max(1, Number(p) || 1));
  const sum = src.reduce((x, y) => x + y, 0);
  const raw = src.map((p) => (p * 100) / sum);
  const out = raw.map((v) => Math.max(1, Math.floor(v)));
  let rest = 100 - out.reduce((x, y) => x + y, 0);
  const byFrac = raw.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(([, i]) => i);
  for (let k = 0; rest > 0; k++, rest--) out[byFrac[k % n]]++;
  for (let i = 0; rest < 0; i = (i + 1) % n) if (out[i] > 1) { out[i]--; rest++; }
  out.sort((a, b) => b - a);
  if (out[0] === out[1]) { // remis na górze: zwycięzca pojedynku musi być jednoznaczny
    const j = out.findLastIndex((v, i) => i > 0 && v > 1);
    if (j > 0) { out[0]++; out[j]--; out.sort((a, b) => b - a); }
  }
  return out;
}
const with100 = (list) => { const pts = pointsTo100(list.map((a) => a.points)); return list.map((a, i) => ({ ...a, points: pts[i] })); };

/** Top-N odpowiedzi pytania (najwyżej punktowane), w kolejności od najwyższej; punkty przeliczone na 100. */
export function boardAnswers(q, n) {
  return with100([...q.answers].sort((a, b) => b.points - a.points).slice(0, n));
}

/** Co dalej po zakończonej rundzie: 'round' | 'tiebreak' | 'finale' | 'end'. */
export function nextStep(state) {
  const g = state.game;
  if (g.status === 'finished' || g.status === 'finale') return 'end';
  const [A, B] = state.teams;
  const target = Number(state.settings.target) || 0;
  const best = Math.max(A.score, B.score);
  // Jak w teleturnieju: kto pierwszy zdobędzie próg (300 pkt), wygrywa – także przed ostatnim pytaniem.
  if (target > 0 && best >= target && A.score !== B.score) return state.settings.finale?.enabled ? 'finale' : 'end';
  if (g.roundIndex + 1 < state.settings.rounds) return 'round';
  if (target > 0 && best < target) return 'tiebreak';
  if (A.score === B.score) return 'tiebreak';
  return state.settings.finale?.enabled ? 'finale' : 'end';
}

export function leadingTeam(state) {
  const [A, B] = state.teams;
  return A.score === B.score ? null : A.score > B.score ? 'A' : 'B';
}

/** Poziom humoru: 0 otwarcie/rozmowa, 1..3 rundy, 4 finał */
export function humorLevel(state) {
  const g = state.game;
  if (g.status === 'setup' || g.status === 'intro') return 0;
  if (g.status === 'finished') return 4;
  if (isFinalRound(state)) return 4;
  return Math.min(3, g.roundIndex + 1);
}

export function teamPlayers(state, teamId) {
  return state.players.filter((p) => p.team === teamId);
}

export function currentPlayer(state, teamId) {
  const list = teamPlayers(state, teamId);
  if (!list.length || !state.round) return null;
  const idx = (state.round.playerIdx?.[teamId] ?? 0) % list.length;
  return list[idx];
}

/** Finał drużynowy: punkty drużyny za pytanie – każda trafiona odpowiedź z tablicy liczy się raz. */
export function teamQuestionPoints(state, qi, team) {
  const f = state.finale;
  if (!f || f.mode !== 'teams') return 0;
  const seen = new Set();
  let sum = 0;
  for (const pid of f.players) {
    if (state.players.find((p) => p.id === pid)?.team !== team) continue;
    const a = f.answers[pid]?.[qi];
    if (a && a.ai >= 0 && !seen.has(a.ai)) { seen.add(a.ai); sum += a.points; }
  }
  return sum;
}
/** Punkty osoby w finale drużynowym (każdy dostaje punkty swojej odpowiedzi). */
export function finalePlayerPoints(state, pid) {
  const f = state.finale;
  if (!f || f.mode !== 'teams') return 0;
  // Jan 26.12: ta sama odpowiedź u kilku osób z drużyny = punkty dzielone po równo (drużyna dostaje je raz).
  const team = state.players.find((p) => p.id === pid)?.team;
  const mates = f.players.filter((id) => state.players.find((p) => p.id === id)?.team === team);
  const sum = (f.answers[pid] || []).reduce((s, a, qi) => {
    if (!a?.points || !(a.ai >= 0)) return s;
    const same = mates.filter((id) => f.answers[id]?.[qi]?.ai === a.ai).length || 1;
    return s + a.points / same;
  }, 0);
  return Math.round(sum);
}
/** Wynik finału drużynowego, liczony od razu po odpowiedziach (mózg zamawia wtedy zdjęcia). Remis rozstrzyga wynik gry. */
export function finaleOutcome(state) {
  const f = state.finale;
  const totals = { A: 0, B: 0 };
  f.questions.forEach((_, i) => { for (const tt of ['A', 'B']) totals[tt] += teamQuestionPoints(state, i, tt); });
  const sc = (id) => state.teams.find((t) => t.id === id)?.score || 0;
  const winnerTeam = totals.A === totals.B ? (sc('A') === sc('B') ? null : sc('A') > sc('B') ? 'A' : 'B') : totals.A > totals.B ? 'A' : 'B';
  return { totals, winnerTeam, awards: finaleAwards(state) };
}
/** Grand Prix (najwięcej w finale) i MVP (najwięcej w całej grze: rundy + finał). */
export function finaleAwards(state) {
  const f = state.finale;
  const ps = state.players.filter((p) => f?.players.includes(p.id));
  if (!ps.length) return null;
  // Jan 27.12: do nagród indywidualnych punkty bez mnożników rund i bez dzielenia w finale (każdy dostaje pełne punkty swojej odpowiedzi)
  const hitsF = (p) => (f.answers?.[p.id] || []).filter((a) => a && a.ai >= 0 && a.points > 0);
  const fin = (p) => hitsF(p).reduce((s, a) => s + a.points, 0);
  const rounds = (p) => { const st = state.stats[p.id]; return st ? st.raw ?? st.points ?? 0 : 0; };
  const all = (p) => rounds(p) + fin(p);
  const best = (fn) => ps.reduce((b, p) => (fn(p) > fn(b) ? p : b), ps[0]);
  const gp = best(fin);
  const mvp = best(all);
  return {
    gp: { id: gp.id, name: gp.name, team: gp.team, points: fin(gp), hits: hitsF(gp).length, list: hitsF(gp).slice(0, 5).map((a) => String(a.text || '').slice(0, 30)) },
    mvp: { id: mvp.id, name: mvp.name, team: mvp.team, points: all(mvp), rounds: rounds(mvp), fin: fin(mvp), hits: state.stats[mvp.id]?.hits || 0, tops: state.stats[mvp.id]?.tops || 0, finHits: hitsF(mvp).length },
    scores: Object.fromEntries(ps.map((p) => [p.id, { fin: fin(p), all: all(p) }])),
  };
}

function missStat(state, playerId, action) {
  bumpStat(state, playerId, 'misses');
  const st = state.stats[playerId];
  st.run = 0;
  const t = typeof action.text === 'string' ? action.text.trim().slice(0, 80) : '';
  // najbardziej „z czapy” pudło: najmniej podobne do czegokolwiek na tablicy
  if (t && (!st.oddMiss || (action.odd ?? 1) < st.oddMiss.odd)) st.oddMiss = { text: t, odd: action.odd ?? 1, q: String(state.round?.question || '').slice(0, 120) };
}
function bumpStat(state, playerId, key) {
  if (!playerId) return;
  const s = state.stats[playerId] || (state.stats[playerId] = { hits: 0, misses: 0, points: 0 });
  s[key] = (s[key] || 0) + 1;
}

function advancePlayer(state, teamId) {
  const n = teamPlayers(state, teamId).length;
  if (!n || !state.round) return;
  state.round.playerIdx[teamId] = ((state.round.playerIdx[teamId] ?? 0) + 1) % n;
}

function finishRound(state, team, events, reason) {
  const r = state.round;
  const amount = r.bank;
  if (team) {
    state.teams.find((t) => t.id === team).score += amount;
  }
  r.phase = 'done';
  r.awardedTo = team;
  r.awarded = amount;
  state.game.status = 'roundEnd';
  state.game.history.push({ round: state.game.roundIndex, qid: r.qid, team, points: amount, reason });
  events.push({ type: 'roundEnd', team, points: amount, reason });
}

/**
 * Akcje:
 *  START_GAME, START_INTRO, START_ROUND {question}, SET_CONTROL {team}, REVEAL {index},
 *  STRIKE, SWITCH_TEAM, NEXT_PLAYER {team}, AWARD {team|null}, REVEAL_REST,
 *  ADJUST_SCORE {team, delta}, PAUSE, RESUME, END_GAME, RESET_GAME,
 *  SET_TEAMS {names}, UPSERT_PLAYER {player}, REMOVE_PLAYER {pid}, SET_SETTINGS {patch}
 * Każda akcja może mieć `id` — powtórzone id (podwójne kliknięcie, ponowne wysłanie) jest ignorowane.
 */
export function reduce(prev, action) {
  if (action.id && prev.recentActionIds.includes(action.id)) {
    return { state: prev, events: [], ignored: 'duplicate' };
  }
  const state = structuredClone(prev);
  const events = [];
  const r = state.round;
  const g = state.game;
  let changed = true;

  switch (action.type) {
    case 'START_INTRO':
      g.status = 'intro';
      events.push({ type: 'intro' });
      break;

    case 'START_ROUND': {
      if (g.status === 'finished') { changed = false; break; }
      const q = action.question;
      if (!q || !Array.isArray(q.answers) || !q.answers.length) throw new Error('Brak pytania.');
      g.roundIndex += 1;
      g.status = 'playing';
      g.paused = false;
      if (!g.usedQuestionIds.includes(q.id)) g.usedQuestionIds.push(q.id);
      const startTeam = action.team || null;
      state.round = {
        qid: q.id,
        category: q.category,
        question: q.question,
        answers: boardAnswers(q, answersFor(state.settings, g.roundIndex)).map((a) => ({
          text: a.text, points: a.points, synonyms: a.synonyms || [], revealed: false, by: null,
        })),
        multiplier: multiplierFor(state.settings, g.roundIndex),
        tiebreak: isTiebreak(state),
        phase: state.settings.faceoff && !startTeam ? 'faceoff' : 'play',
        controlling: startTeam || (state.settings.faceoff ? null : 'A'),
        strikes: 0,
        bank: 0,
        awardedTo: null,
        awarded: 0,
        // Jan 26.12: pojedynek w rundzie k to gracz nr k z drużyny A i gracz nr k z B (kapitan z kapitanem, nr 2 z nr 2…);
        // przy nierównych drużynach mniejsza zaczyna kolejkę od nowa.
        playerIdx: { A: g.roundIndex % Math.max(1, teamPlayers(state, 'A').length), B: g.roundIndex % Math.max(1, teamPlayers(state, 'B').length) },
        lastHit: null,
      };
      events.push({ type: 'roundStart', roundIndex: g.roundIndex, final: isFinalRound(state), tiebreak: isTiebreak(state), multiplier: state.round.multiplier });
      break;
    }

    case 'REPLACE_QUESTION': {
      // Zmiana pytania przed pierwszą odpowiedzią (np. pytanie nie pasuje do towarzystwa)
      const q = action.question;
      if (!r || r.phase === 'done' || r.answers.some((a) => a.revealed) || r.strikes > 0 || !q) { changed = false; break; }
      if (!g.usedQuestionIds.includes(q.id)) g.usedQuestionIds.push(q.id);
      r.qid = q.id;
      r.category = q.category;
      r.question = q.question;
      r.answers = boardAnswers(q, answersFor(state.settings, g.roundIndex)).map((a) => ({ text: a.text, points: a.points, synonyms: a.synonyms || [], revealed: false, by: null }));
      r.bank = 0;
      events.push({ type: 'questionReplaced' });
      break;
    }

    case 'SET_CONTROL': {
      if (!r || r.phase === 'done') { changed = false; break; }
      r.controlling = action.team;
      if (r.phase === 'faceoff') r.phase = 'play';
      events.push({ type: 'control', team: action.team });
      break;
    }

    case 'REVEAL': {
      if (!r) { changed = false; break; }
      const a = r.answers[action.index];
      if (!a || a.revealed) { changed = false; break; }
      a.revealed = true;
      if (r.phase === 'done') {
        // odsłanianie po zakończeniu rundy — bez punktów
        a.by = null;
        a.free = true;
        events.push({ type: 'revealFree', index: action.index });
        break;
      }
      const pts = a.points * r.multiplier;
      const team = r.phase === 'steal' ? other(r.controlling) : r.phase === 'faceoff' ? (action.team || null) : r.controlling;
      a.by = team;
      r.bank += pts;
      const player = team ? currentPlayer(state, team) : null;
      if (player) {
        bumpStat(state, player.id, 'hits');
        const st = state.stats[player.id];
        st.points += pts;
        st.raw = (st.raw ?? 0) + a.points; // Jan 27.12: MVP liczy punkty bez mnożników rund
        // Jan 26.12: dane do nagrody specjalnej Karola i statystyk gry
        st.run = (st.run || 0) + 1; st.bestRun = Math.max(st.bestRun || 0, st.run);
        if (!st.bestHit || pts > st.bestHit.points) st.bestHit = { text: a.text, points: pts };
        if (Math.max(...r.answers.map((x) => x.points)) === a.points) st.tops = (st.tops || 0) + 1;
        if (!st.lowHit || a.points < st.lowHit.points) st.lowHit = { text: a.text, points: a.points };
      }
      const top = Math.max(...r.answers.map((x) => x.points)) === a.points;
      r.lastHit = { index: action.index, team, playerId: player?.id || null };
      events.push({ type: 'hit', index: action.index, team, points: pts, top, playerId: player?.id || null, phase: r.phase });
      if (r.phase === 'steal') {
        finishRound(state, team, events, 'steal');
      } else if (r.phase === 'play') {
        if (r.answers.every((x) => x.revealed)) finishRound(state, r.controlling, events, 'cleared');
        else if (player) advancePlayer(state, team);
      }
      break;
    }

    case 'STRIKE': {
      if (!r || r.phase === 'done') { changed = false; break; }
      if (r.phase === 'faceoff') {
        events.push({ type: 'faceoffMiss', team: action.team || null });
        break;
      }
      if (r.phase === 'steal') {
        const stealer = other(r.controlling);
        const p = currentPlayer(state, stealer);
        if (p) missStat(state, p.id, action);
        events.push({ type: 'stealFail', team: stealer, playerId: p?.id || null });
        finishRound(state, r.controlling, events, 'stealFailed');
        break;
      }
      const p = currentPlayer(state, r.controlling);
      if (p) missStat(state, p.id, action);
      r.strikes += 1;
      events.push({ type: 'strike', team: r.controlling, strikes: r.strikes, playerId: p?.id || null });
      if (r.strikes >= MAX_STRIKES) {
        r.phase = 'steal';
        events.push({ type: 'stealChance', team: other(r.controlling), bank: r.bank });
      } else if (p) advancePlayer(state, r.controlling);
      break;
    }

    case 'SWITCH_TEAM': {
      if (!r || r.phase === 'done' || r.phase === 'steal') { changed = false; break; }
      r.controlling = r.controlling ? other(r.controlling) : 'A';
      if (r.phase === 'faceoff') r.phase = 'play';
      events.push({ type: 'control', team: r.controlling, switched: true });
      break;
    }

    case 'NEXT_PLAYER': {
      if (!r) { changed = false; break; }
      advancePlayer(state, action.team);
      events.push({ type: 'nextPlayer', team: action.team });
      break;
    }

    case 'AWARD': {
      if (!r || r.phase === 'done') { changed = false; break; }
      finishRound(state, action.team || null, events, 'manual');
      break;
    }

    case 'REVEAL_REST': {
      if (!r) { changed = false; break; }
      if (r.phase !== 'done') finishRound(state, r.controlling, events, 'manual');
      let any = false;
      r.answers.forEach((a) => { if (!a.revealed) { a.revealed = true; a.free = true; any = true; } });
      if (any) events.push({ type: 'revealRest' });
      break;
    }

    case 'ADJUST_SCORE': {
      const t = state.teams.find((x) => x.id === action.team);
      const delta = Math.trunc(Number(action.delta) || 0);
      if (!t || !delta) { changed = false; break; }
      t.score = Math.max(0, t.score + delta);
      events.push({ type: 'scoreAdjust', team: action.team, delta });
      break;
    }

    case 'PAUSE': g.paused = true; events.push({ type: 'pause' }); break;
    case 'RESUME': g.paused = false; events.push({ type: 'resume' }); break;

    case 'END_GAME': {
      if (r && r.phase !== 'done') finishRound(state, r.controlling, events, 'manual');
      g.status = 'finished';
      g.paused = false;
      const [A, B] = state.teams;
      const winner = A.score === B.score ? null : A.score > B.score ? 'A' : 'B';
      g.winner = winner;
      events.push({ type: 'gameEnd', winner });
      break;
    }

    // ——— Finał ———
    case 'FINALE_START': {
      const qs = (action.questions || []).filter((q) => q && q.answers?.length);
      if (action.mode === 'teams') {
        // Finał drużynowy (Jan 26.12): grają wszyscy, każdy wpisuje odpowiedzi na telefonie, liczy się suma drużyny.
        if (qs.length < 1) throw new Error('Brak pytań do finału.');
        if (r && r.phase !== 'done') finishRound(state, r.controlling, events, 'manual');
        const fs = state.settings.finale || DEFAULT_SETTINGS.finale;
        qs.forEach((q) => { if (!g.usedQuestionIds.includes(q.id)) g.usedQuestionIds.push(q.id); });
        g.status = 'finale';
        state.finale = {
          mode: 'teams',
          team: null,
          players: state.players.filter((p) => p.team === 'A' || p.team === 'B').map((p) => p.id),
          questions: qs.map((q) => ({ id: q.id, question: q.question, answers: with100([...q.answers].sort((a, b) => b.points - a.points)).map((a) => ({ text: a.text, points: a.points, synonyms: a.synonyms || [] })) })),
          phase: 'play',
          seconds: Number(fs.teamSeconds) > 25 ? Number(fs.teamSeconds) : 35, // Jan 26.12 wieczorem: +10 s (zapisane 25 → 35)
          answers: {}, // pid → [{ text, ai, points } | null] × pytania
          revealed: qs.map(() => ({ A: false, B: false })),
          totals: { A: 0, B: 0 },
          timer: null,
          won: null,
          winnerTeam: null,
          awards: null,
          awardShow: null, // 'wait' | 'gp' | 'mvp' | 'done' – osobne plansze nagród po finale
          progress: {}, // pid → { n: ile odpowiedzi wpisanych, done }
          total: 0,
          target: 0,
        };
        events.push({ type: 'finaleStart', team: null, mode: 'teams' });
        break;
      }
      const team = action.team || leadingTeam(state);
      if (!team || qs.length < 1) throw new Error('Brak pytań do finału.');
      if (r && r.phase !== 'done') finishRound(state, r.controlling, events, 'manual');
      const fs = state.settings.finale || DEFAULT_SETTINGS.finale;
      qs.forEach((q) => { if (!g.usedQuestionIds.includes(q.id)) g.usedQuestionIds.push(q.id); });
      g.status = 'finale';
      g.winner = team;
      state.finale = {
        team,
        players: (action.players || []).slice(0, 2),
        questions: qs.map((q) => ({ id: q.id, question: q.question, answers: with100([...q.answers].sort((a, b) => b.points - a.points)).map((a) => ({ text: a.text, points: a.points, synonyms: a.synonyms || [] })) })),
        phase: 'p1',
        entries: [qs.map(() => null), qs.map(() => null)],
        target: fs.target ?? 200,
        times: fs.times && !['15,20', '20,25'].includes(String(fs.times)) ? fs.times : [30, 35], // Jan 24.12: wciąż za mało czasu – 30/35 s (stare ustawienia podnosimy)
        timer: null,
        total: 0,
        won: null,
      };
      events.push({ type: 'finaleStart', team });
      break;
    }

    case 'FINALE_T_ANSWERS': { // finał drużynowy: wszystkie odpowiedzi po czasie (mózg już je ocenił)
      const f = state.finale;
      if (!f || f.mode !== 'teams' || f.phase !== 'play') { changed = false; break; }
      const n = f.questions.length;
      for (const pid of f.players) {
        const list = action.answers?.[pid] || [];
        f.answers[pid] = Array.from({ length: n }, (_, qi) => {
          const a = list[qi];
          if (!a || !String(a.text || '').trim()) return null;
          const ai = Number.isInteger(a.ai) && a.ai >= 0 && f.questions[qi].answers[a.ai] ? a.ai : -1;
          return { text: String(a.text).trim().slice(0, 60), ai, points: ai >= 0 ? f.questions[qi].answers[ai].points : 0 };
        });
      }
      f.phase = 'reveal';
      f.timer = null;
      events.push({ type: 'finaleAnswers' });
      break;
    }

    case 'FINALE_T_PROGRESS': { // postęp gracza w finale drużynowym (TV pokazuje, pytań nie)
      const f = state.finale;
      if (!f || f.mode !== 'teams' || f.phase !== 'play' || !f.players.includes(action.player)) { changed = false; break; }
      const cur = (f.progress ||= {})[action.player] || { n: 0, done: false };
      const n = Math.max(0, Math.min(f.questions.length, Number(action.n) || 0));
      const done = !!action.done || cur.done;
      if (cur.n === n && cur.done === done) { changed = false; break; }
      f.progress[action.player] = { n, done };
      break;
    }

    case 'FINALE_AWARD': { // plansze nagród po finale: gp → mvp → done
      const f = state.finale;
      if (!f || f.mode !== 'teams' || f.phase !== 'done' || !['trophy', 'gp', 'mvp', 'team', 'special', 'stats', 'cover', 'done'].includes(action.show)) { changed = false; break; }
      f.awardShow = action.show;
      f.awardHidden = !!action.hidden; // Jan 26.12: zwycięzca ukryty, dopóki Karol go nie ogłosi
      if (action.special) f.special = action.special; // Jan 26.12: nagroda specjalna Karola (jedna na grę)
      events.push({ type: 'finaleAward', show: action.show });
      break;
    }

    case 'FINALE_T_REVEAL': {
      const f = state.finale;
      const qi = Number(action.q);
      const t = action.team === 'B' ? 'B' : 'A';
      if (!f || f.mode !== 'teams' || f.phase !== 'reveal' || !f.revealed[qi] || f.revealed[qi][t]) { changed = false; break; }
      f.revealed[qi][t] = true;
      f.totals = { A: 0, B: 0 };
      f.revealed.forEach((rv, i) => { for (const tt of ['A', 'B']) if (rv[tt]) f.totals[tt] += teamQuestionPoints(state, i, tt); });
      events.push({ type: 'finaleTReveal', q: qi, team: t, points: teamQuestionPoints(state, qi, t), totals: { ...f.totals } });
      break;
    }

    case 'FINALE_PLAYERS': {
      const f = state.finale;
      if (!f) { changed = false; break; }
      f.players = (action.players || []).slice(0, 2);
      break;
    }

    case 'FINALE_TIMER': {
      const f = state.finale;
      if (!f || f.phase === 'done') { changed = false; break; }
      const p = f.phase === 'p2' ? 1 : 0;
      f.timer = action.stop ? null : { id: (f.timer?.id || 0) + 1, seconds: Number(action.seconds) || (f.times?.[p] || f.seconds || 30) };
      events.push({ type: action.stop ? 'finaleTimerStop' : 'finaleTimer', seconds: f.timer?.seconds || 0 });
      break;
    }

    case 'FINALE_ENTRY': {
      const f = state.finale;
      const p = action.player === 1 ? 1 : 0;
      const qi = Number(action.q);
      if (!f || f.phase === 'done' || !f.questions[qi]) { changed = false; break; }
      const ai = Number.isInteger(action.ai) && action.ai >= 0 && f.questions[qi].answers[action.ai] ? action.ai : -1;
      if (p === 1 && ai >= 0 && f.entries[0][qi]?.ai === ai) {
        events.push({ type: 'finaleDuplicate', q: qi });
        break;
      }
      const text = String(action.text || (ai >= 0 ? f.questions[qi].answers[ai].text : '')).trim().slice(0, 60) || '—';
      f.entries[p][qi] = { text, ai, points: ai >= 0 ? f.questions[qi].answers[ai].points : 0, revealed: false };
      events.push({ type: 'finaleEntry', player: p, q: qi });
      break;
    }

    case 'FINALE_REVEAL': {
      const f = state.finale;
      const p = action.player === 1 ? 1 : 0;
      const e = f?.entries[p]?.[Number(action.q)];
      if (!e || e.revealed) { changed = false; break; }
      e.revealed = true;
      f.total = f.entries.flat().filter((x) => x?.revealed).reduce((s2, x) => s2 + x.points, 0);
      events.push({ type: 'finaleReveal', player: p, q: Number(action.q), points: e.points, total: f.total });
      break;
    }

    case 'FINALE_SHOW_P1': { // druga osoba stoi plecami do TV: widownia widzi odpowiedzi pierwszej
      const f = state.finale;
      if (!f || f.phase !== 'p2' || f.showP1) { changed = false; break; }
      f.showP1 = true;
      break;
    }

    case 'FINALE_NEXT': {
      const f = state.finale;
      if (!f || f.phase !== 'p1') { changed = false; break; }
      f.phase = 'p2';
      f.timer = null;
      const p1 = f.entries[0].reduce((s2, x) => s2 + (x?.points || 0), 0);
      events.push({ type: 'finaleSecond', need: Math.max(0, f.target - p1) });
      break;
    }

    case 'FINALE_END': {
      const f = state.finale;
      if (!f || f.phase === 'done') { changed = false; break; }
      if (f.mode === 'teams') {
        f.revealed.forEach((rv) => { rv.A = true; rv.B = true; });
        const out = finaleOutcome(state);
        f.totals = out.totals;
        const { A, B } = f.totals;
        f.winnerTeam = out.winnerTeam;
        f.total = Math.max(A, B);
        f.won = !!f.winnerTeam;
        f.awards = out.awards;
        f.awardShow = f.awards ? 'wait' : 'done'; // mózg pokazuje potem plansze gp → mvp → done
        f.phase = 'done';
        f.timer = null;
        g.winner = f.winnerTeam;
        g.status = 'finished';
        events.push({ type: 'finaleEnd', won: f.won, total: f.total, team: f.winnerTeam, mode: 'teams', totals: { A, B }, awards: f.awards });
        break;
      }
      f.entries.flat().forEach((x) => { if (x) x.revealed = true; });
      f.total = f.entries.flat().reduce((s2, x) => s2 + (x?.points || 0), 0);
      f.won = f.total >= f.target;
      f.phase = 'done';
      f.timer = null;
      g.status = 'finished';
      events.push({ type: 'finaleEnd', won: f.won, total: f.total, team: f.team });
      break;
    }

    case 'RESET_GAME': {
      state.teams.forEach((t) => { t.score = 0; });
      state.game = { status: 'setup', paused: false, roundIndex: -1, usedQuestionIds: action.keepUsed ? g.usedQuestionIds : [], history: [] };
      state.round = null;
      state.finale = null;
      state.stats = {};
      state.host = { line: null, used: action.keepUsed ? (state.host?.used || []) : [] }; // ci sami gracze: kwestie i żarty się nie powtarzają
      events.push({ type: 'reset' });
      break;
    }

    case 'SET_TEAMS':
      (action.names || []).forEach((n, i) => { if (n && state.teams[i]) state.teams[i].name = String(n).slice(0, 30); });
      break;

    case 'DRAW_TEAMS': {
      if (!['setup', 'intro'].includes(state.game.status)) throw new Error('Drużyny można losować tylko przed pierwszym pytaniem.');
      const order = (action.order || []).filter((o) => (o.team === 'A' || o.team === 'B') && state.players.some((p) => p.id === o.id));
      if (order.length < 2) throw new Error('Za mało osób do losowania.');
      const pos = new Map(order.map((o, i) => [o.id, i]));
      state.players = state.players
        .map((p) => (pos.has(p.id) ? { ...p, team: order[pos.get(p.id)].team } : p))
        .sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9));
      events.push({ type: 'teamsDraw', order: order.map((o) => ({ id: o.id, team: o.team })) });
      break;
    }

    case 'UPSERT_PLAYER': {
      const p = sanitizePlayer(action.player);
      if (!p.name) throw new Error('Imię lub pseudonim jest wymagane.');
      const i = state.players.findIndex((x) => x.id === p.id);
      if (i >= 0) { state.players[i] = { ...state.players[i], ...p }; if (!p.anon) delete state.players[i].anon; }
      else state.players.push(p);
      break;
    }

    case 'REMOVE_PLAYER': {
      // Gracza wskazuje `pid`. Pole `id` akcji służy do odsiewania powtórzeń – gdyby niosło id gracza,
      // drugie wyjście tej samej osoby (np. po powrocie do gry) zostałoby uznane za duplikat i zignorowane.
      const pid = action.pid;
      if (!state.players.some((p) => p.id === pid)) { changed = false; break; }
      state.players = state.players.filter((p) => p.id !== pid);
      delete state.stats[pid];
      break;
    }

    case 'SET_SETTINGS':
      state.settings = deepMerge(state.settings, action.patch || {});
      break;

    case 'HOST_LINE':
      state.host.line = action.line;
      if (action.line?.id) {
        const ids = action.line.parts || [action.line.id];
        state.host.used = [...state.host.used.filter((x) => !ids.includes(x)), ...ids].slice(-600);
      }
      break;

    default:
      throw new Error('Nieznana akcja: ' + action.type);
  }

  if (!changed) return { state: prev, events: [], ignored: 'noop' };
  if (action.id) state.recentActionIds = [...state.recentActionIds, action.id].slice(-DEDUPE_WINDOW);
  state.rev = prev.rev + 1;
  return { state, events };
}

let pidCounter = 0;
export function newId(prefix = 'p') {
  pidCounter += 1;
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}${pidCounter}`;
}

export function sanitizePlayer(p = {}) {
  const str = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
  const age = p.age === '' || p.age == null ? null : Number.parseInt(p.age, 10);
  return {
    id: p.id || newId('p'),
    name: str(p.name, 40),
    age: Number.isFinite(age) && age > 0 && age < 120 ? age : null,
    job: str(p.job, 80),
    city: str(p.city, 60),
    hobbies: str(p.hobbies, 160),
    trivia: str(p.trivia, 200),
    taboo: str(p.taboo, 200),
    team: p.team === 'A' || p.team === 'B' ? p.team : null,
    ...(p.anon ? { anon: true } : {}),
    ...(p.phone ? { phone: true } : {}),
    ...(p.bot ? { bot: true } : {}),
  };
}

function deepMerge(a, b) {
  if (Array.isArray(b) || typeof b !== 'object' || b === null) return b;
  const out = { ...(a || {}) };
  for (const [k, v] of Object.entries(b)) out[k] = (v && typeof v === 'object' && !Array.isArray(v)) ? deepMerge(out[k], v) : v;
  return out;
}

function finaleView(state) {
  const f = state.finale;
  if (!f) return null;
  if (f.mode === 'teams') {
    const byTeam = (qi, t) => {
      const items = new Map();
      for (const pid of f.players) {
        const p = state.players.find((x) => x.id === pid);
        if (p?.team !== t) continue;
        const a = f.answers[pid]?.[qi];
        if (!a) continue;
        const k = a.ai >= 0 ? 'a' + a.ai : 'x' + a.text.toLowerCase();
        const it = items.get(k) || { text: a.ai >= 0 ? f.questions[qi].answers[a.ai].text : a.text, points: a.points, names: [] };
        it.names.push(p.name);
        items.set(k, it);
      }
      return [...items.values()].sort((x, y) => y.points - x.points);
    };
    return {
      mode: 'teams',
      phase: f.phase,
      timer: f.timer,
      seconds: f.seconds,
      answered: !!f.players?.some((pid) => f.answers?.[pid]),
      totals: f.totals,
      winnerTeam: f.winnerTeam,
      awards: f.phase === 'done' ? f.awards : null,
      awardShow: f.phase === 'done' ? f.awardShow || 'done' : null,
      special: f.phase === 'done' ? f.special || null : null,
      awardHidden: f.phase === 'done' ? !!f.awardHidden : false,
      progress: f.phase === 'play' ? f.players.map((pid) => {
        const p = state.players.find((x) => x.id === pid);
        return { id: pid, name: p?.name || '', team: p?.team, n: f.progress?.[pid]?.n || 0, done: !!f.progress?.[pid]?.done };
      }) : null,
      total: f.total,
      target: 0,
      names: [],
      rows: f.questions.map((q, i) => ({
        q: q.question,
        A: f.revealed[i].A ? { items: byTeam(i, 'A'), points: teamQuestionPoints(state, i, 'A') } : null,
        B: f.revealed[i].B ? { items: byTeam(i, 'B'), points: teamQuestionPoints(state, i, 'B') } : null,
        top: f.revealed[i].A && f.revealed[i].B ? q.answers.slice(0, 3).map((a) => ({ text: a.text, points: a.points })) : null,
      })),
    };
  }
  const name = (id) => state.players.find((p) => p.id === id)?.name || '';
  const cell = (e, hide) => (!e ? null : hide ? { filled: true } : e.revealed ? { text: e.text, points: e.points } : { filled: true });
  return {
    team: f.team,
    names: f.players.map(name),
    phase: f.phase,
    target: f.target,
    total: f.total,
    won: f.won,
    timer: f.timer,
    // podczas gry drugiej osoby odpowiedzi pierwszej są zasłonięte (jak w programie)
    rows: f.questions.map((q, i) => ({ q: q.question, p1: cell(f.entries[0][i], f.phase === 'p2' && !f.showP1), p2: cell(f.entries[1][i], false) })),
  };
}

/** Widok dla ekranu TV: bez treści nieodsłoniętych odpowiedzi i bez danych z profili poza imieniem. */
export function tvView(state) {
  const r = state.round;
  return {
    rev: state.rev,
    teams: state.teams.map((t) => ({ id: t.id, name: t.name, score: t.score })),
    players: state.players.map((p) => ({ id: p.id, name: p.name, team: p.team, ...(p.bot ? { bot: true } : {}) })),
    game: {
      status: state.game.status,
      paused: state.game.paused,
      roundIndex: state.game.roundIndex,
      rounds: state.settings.rounds,
      final: state.game.roundIndex >= 0 && isFinalRound(state),
      tiebreak: state.game.roundIndex >= 0 && isTiebreak(state),
      target: Number(state.settings.target) || 0,
      winner: state.game.winner ?? null,
      history: state.game.history,
    },
    round: r && {
      question: r.question,
      category: r.category,
      multiplier: r.multiplier,
      phase: r.phase,
      controlling: r.controlling,
      strikes: r.strikes,
      bank: r.bank,
      awardedTo: r.awardedTo,
      awarded: r.awarded,
      current: { A: currentPlayer(state, 'A')?.name || null, B: currentPlayer(state, 'B')?.name || null },
      currentId: { A: currentPlayer(state, 'A')?.id || null, B: currentPlayer(state, 'B')?.id || null },
      answers: r.answers.map((a, i) => (a.revealed ? { n: i + 1, revealed: true, text: a.text, points: a.points * r.multiplier, by: a.by, free: !!a.free } : { n: i + 1, revealed: false })),
    },
    finale: finaleView(state),
    finaleMode: state.settings.finale?.mode === 'duo' ? 'duo' : 'teams',
    stats: state.game.status === 'finished' ? state.stats : null,
    host: state.host.line,
    voice: { ...state.settings.voice, quality: state.settings.voice.qualityV2 === 'best' ? 'best' : 'flash', ai: state.settings.voice.ai !== false && state.settings.ai?.enabled !== false, aiUrl: state.settings.ai?.url || '' },
    sfx: state.settings.sfx,
    music: state.settings.music,
  };
}
