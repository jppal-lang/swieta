// Lokalny zapis w przeglądarce (localStorage). Nic nie jest wysyłane na serwer.
import { renameOldDefaults } from './teamnames.js';
import { SCHEMA_VERSION, createInitialState } from './engine.js';

export const KEYS = {
  game: 'familiada.swieta.game.v1',
  undo: 'familiada.swieta.undo.v1',
  questions: 'familiada.swieta.questions.v1',
  interview: 'familiada.swieta.interview.v1',
  device: 'familiada.swieta.device.v1',
  tvCache: 'familiada.swieta.tvview.v1',
};

export const EXPORT_FORMAT = 'familiada-swieta-config';
export const EXPORT_VERSION = 1;

function ls() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function load(key, fallback = null) {
  const s = ls();
  if (!s) return fallback;
  try {
    const raw = s.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function save(key, value) {
  const s = ls();
  if (!s) return false;
  try { s.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

export function remove(key) { ls()?.removeItem(key); }

/** Migracja zapisanego stanu do bieżącej wersji schematu. */
export function migrateState(saved) {
  if (!saved || typeof saved !== 'object') return null;
  if (saved.v === SCHEMA_VERSION) {
    const base = createInitialState();
    const settings = { ...base.settings, ...saved.settings, voice: { ...base.settings.voice, ...(saved.settings?.voice || {}) }, finale: { ...base.settings.finale, ...(saved.settings?.finale || {}) }, ai: { ...base.settings.ai, ...(saved.settings?.ai || {}) }, music: { ...base.settings.music, ...(saved.settings?.music || {}) } };
    if (saved.settings?.formatV !== base.settings.formatV) {
      // starszy zapis: przechodzimy na klasyczny format (liczba odpowiedzi, mnożniki, próg 300, finał)
      for (const k of ['formatV', 'rounds', 'multipliers', 'answerCounts', 'target', 'finale']) settings[k] = structuredClone(base.settings[k]);
    }
    const out = { ...base, ...saved, settings };
    out.teams = renameOldDefaults(out.teams.map((t) => ({ ...t })));
    return out;
  }
  return null; // nieznana wersja — zaczynamy od nowa, nie psujemy gry
}

export function loadGame() { return migrateState(load(KEYS.game)); }
export function saveGame(state) { return save(KEYS.game, state); }

export function hasSavedGame() {
  const g = loadGame();
  if (!g) return null;
  return {
    players: g.players.length,
    status: g.game.status,
    round: g.game.roundIndex + 1,
    rounds: g.settings.rounds,
    teams: g.teams.map((t) => `${t.name}: ${t.score}`).join(' · '),
  };
}

export function buildExport(state, questionOverrides) {
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    teams: state.teams.map((t) => ({ id: t.id, name: t.name })),
    players: state.players,
    settings: state.settings,
    questions: questionOverrides || null,
  };
}

/** Zwraca {players, teams, settings, questions} lub rzuca błąd z czytelnym komunikatem. */
export function parseImport(json) {
  let data;
  try { data = typeof json === 'string' ? JSON.parse(json) : json; } catch { throw new Error('Plik nie jest poprawnym JSON-em.'); }
  if (!data || data.format !== EXPORT_FORMAT) throw new Error('To nie jest plik konfiguracji Familiady Świątecznej.');
  if (typeof data.version !== 'number' || data.version > EXPORT_VERSION) throw new Error('Plik pochodzi z nowszej wersji aplikacji.');
  if (!Array.isArray(data.players)) throw new Error('Brak listy uczestników w pliku.');
  return { players: data.players, teams: data.teams || [], settings: data.settings || null, questions: data.questions || null };
}

export function wipeAll() {
  Object.values(KEYS).forEach(remove);
}
