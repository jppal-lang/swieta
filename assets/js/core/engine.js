// Silnik rozgrywki: czysta funkcja reduce(state, action) -> { state, events }.
// Nie dotyka DOM ani sieci, dzięki czemu da się go testować w Node.

export const SCHEMA_VERSION = 1;
export const MAX_STRIKES = 3;
const DEDUPE_WINDOW = 30;

export const DEFAULT_SETTINGS = {
  rounds: 5,
  multipliers: [1, 1, 2, 2, 3],
  categories: [], // puste = wszystkie
  questionSource: 'random', // 'random' | 'set:<id>'
  faceoff: true,
  voice: { muted: false, rate: 1, volume: 1 },
  sfx: true,
};

export function createInitialState(overrides = {}) {
  return {
    v: SCHEMA_VERSION,
    rev: 0,
    teams: [
      { id: 'A', name: 'Bombki', score: 0 },
      { id: 'B', name: 'Pierniki', score: 0 },
    ],
    players: [],
    settings: structuredClone(DEFAULT_SETTINGS),
    game: { status: 'setup', paused: false, roundIndex: -1, usedQuestionIds: [], history: [] },
    round: null,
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

export function isFinalRound(state, roundIndex = state.game.roundIndex) {
  return roundIndex >= state.settings.rounds - 1;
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
 *  SET_TEAMS {names}, UPSERT_PLAYER {player}, REMOVE_PLAYER {id}, SET_SETTINGS {patch}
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
        answers: q.answers.slice(0, 5).map((a) => ({
          text: a.text, points: a.points, synonyms: a.synonyms || [], revealed: false, by: null,
        })),
        multiplier: multiplierFor(state.settings, g.roundIndex),
        phase: state.settings.faceoff && !startTeam ? 'faceoff' : 'play',
        controlling: startTeam || (state.settings.faceoff ? null : 'A'),
        strikes: 0,
        bank: 0,
        awardedTo: null,
        awarded: 0,
        playerIdx: { A: prev.round?.playerIdx?.A ?? 0, B: prev.round?.playerIdx?.B ?? 0 },
        lastHit: null,
      };
      if (prev.round) { advancePlayer(state, 'A'); advancePlayer(state, 'B'); }
      events.push({ type: 'roundStart', roundIndex: g.roundIndex, final: isFinalRound(state), multiplier: state.round.multiplier });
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
      r.answers = q.answers.slice(0, 5).map((a) => ({ text: a.text, points: a.points, synonyms: a.synonyms || [], revealed: false, by: null }));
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
      if (player) { bumpStat(state, player.id, 'hits'); state.stats[player.id].points += pts; }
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
        if (p) bumpStat(state, p.id, 'misses');
        events.push({ type: 'stealFail', team: stealer, playerId: p?.id || null });
        finishRound(state, r.controlling, events, 'stealFailed');
        break;
      }
      const p = currentPlayer(state, r.controlling);
      if (p) bumpStat(state, p.id, 'misses');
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

    case 'RESET_GAME': {
      state.teams.forEach((t) => { t.score = 0; });
      state.game = { status: 'setup', paused: false, roundIndex: -1, usedQuestionIds: action.keepUsed ? g.usedQuestionIds : [], history: [] };
      state.round = null;
      state.stats = {};
      state.host = { line: null, used: [] };
      events.push({ type: 'reset' });
      break;
    }

    case 'SET_TEAMS':
      (action.names || []).forEach((n, i) => { if (n && state.teams[i]) state.teams[i].name = String(n).slice(0, 30); });
      break;

    case 'UPSERT_PLAYER': {
      const p = sanitizePlayer(action.player);
      if (!p.name) throw new Error('Imię lub pseudonim jest wymagane.');
      const i = state.players.findIndex((x) => x.id === p.id);
      if (i >= 0) state.players[i] = { ...state.players[i], ...p };
      else state.players.push(p);
      break;
    }

    case 'REMOVE_PLAYER':
      state.players = state.players.filter((p) => p.id !== action.id);
      delete state.stats[action.id];
      break;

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
    hobbies: str(p.hobbies, 160),
    trivia: str(p.trivia, 200),
    taboo: str(p.taboo, 200),
    team: p.team === 'A' || p.team === 'B' ? p.team : null,
  };
}

function deepMerge(a, b) {
  if (Array.isArray(b) || typeof b !== 'object' || b === null) return b;
  const out = { ...(a || {}) };
  for (const [k, v] of Object.entries(b)) out[k] = (v && typeof v === 'object' && !Array.isArray(v)) ? deepMerge(out[k], v) : v;
  return out;
}

/** Widok dla ekranu TV: bez treści nieodsłoniętych odpowiedzi i bez danych z profili poza imieniem. */
export function tvView(state) {
  const r = state.round;
  return {
    rev: state.rev,
    teams: state.teams.map((t) => ({ id: t.id, name: t.name, score: t.score })),
    players: state.players.map((p) => ({ id: p.id, name: p.name, team: p.team })),
    game: {
      status: state.game.status,
      paused: state.game.paused,
      roundIndex: state.game.roundIndex,
      rounds: state.settings.rounds,
      final: state.game.roundIndex >= 0 && isFinalRound(state),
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
      answers: r.answers.map((a, i) => (a.revealed ? { n: i + 1, revealed: true, text: a.text, points: a.points * r.multiplier, by: a.by, free: !!a.free } : { n: i + 1, revealed: false })),
    },
    stats: state.game.status === 'finished' ? state.stats : null,
    host: state.host.line,
    voice: state.settings.voice,
    sfx: state.settings.sfx,
  };
}
