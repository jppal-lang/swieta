// Karol prowadzi sam: czyste funkcje decyzyjne autopilota (bez DOM i sieci – łatwe do testów).
import { matchAnswer } from './normalize.js';

/** Próg pewności, od którego Karol sam uznaje odpowiedź (0.65 = „prawdopodobne”). */
export const ACCEPT_SCORE = 0.62;

/**
 * Ocena odpowiedzi gracza na tablicy rundy.
 * @returns {{index:number, already:boolean}} index ≥ 0 – trafienie w nieodsłoniętą; -1 – pudło
 */
export function judge(text, answers, min = ACCEPT_SCORE) {
  const t = String(text || '').trim();
  if (!t) return { index: -1, already: false };
  const m = matchAnswer(t, answers);
  const best = m[0];
  if (!best || best.score < min) return { index: -1, already: false };
  if (answers[best.index]?.revealed) {
    const open = m.find((s) => !answers[s.index].revealed && s.score >= min && s.score >= best.score - 0.05);
    return open ? { index: open.index, already: false } : { index: -1, already: true };
  }
  return { index: best.index, already: false };
}

/** Ocena w finale (lista odpowiedzi pytania finałowego). -1 = brak na liście. */
export function judgeFinale(text, answers, min = ACCEPT_SCORE) {
  const t = String(text || '').trim();
  if (!t) return -1;
  const best = matchAnswer(t, answers)[0];
  return best && best.score >= min ? best.index : -1;
}

/**
 * Pojedynek: kto przejmuje pytanie po odpowiedziach z pojedynku.
 * tries: [{team, points}] w kolejności odpowiedzi; top: najwyższa punktacja na tablicy.
 * @returns {'A'|'B'|null|'next'} null = czekamy na drugą odpowiedź, 'next' = obaj spudłowali
 */
export function faceoffWinner(tries, top) {
  if (!tries.length) return null;
  const [a, b] = tries;
  if (a.points > 0 && a.points >= top) return a.team;
  if (!b) return null;
  if (a.points === 0 && b.points === 0) return 'next';
  return b.points > a.points ? b.team : a.team;
}

/** Szacowany czas czytania kwestii przez lektora (ms) – zapas, gdy TV nie zgłosi końca mowy. */
export function speechMs(text) {
  return 1200 + String(text || '').length * 68;
}

/**
 * Czy nowy ekran (jeszcze w poczekalni) ma przejąć grę z migawki telefonu gracza.
 * meta: { rev, age (ms od odebrania na telefonie), status }
 */
export function acceptSnapshot(meta) {
  if (!meta || !Number.isFinite(meta.age) || !Number.isFinite(meta.rev)) return false;
  if (meta.age < 0 || meta.age > 12 * 3600e3) return false;
  return ['intro', 'playing', 'roundEnd', 'finale'].includes(meta.status);
}
