import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce, createInitialState, tvView, nextStep, answersFor, DEFAULT_SETTINGS } from '../../assets/js/core/engine.js';
import { migrateState } from '../../assets/js/core/storage.js';

const mkQ = (id, n = 6) => ({ id, category: 'swieta', question: 'Pytanie ' + id, answers: [30, 22, 18, 13, 10, 7].slice(0, n).map((points, i) => ({ text: `odp${i}`, points })).reverse() });

function run(state, ...actions) {
  let s = state; const ev = [];
  for (const a of actions) { const r = reduce(s, a); s = r.state; ev.push(...r.events); }
  return { s, ev };
}

test('format klasyczny: 6/6/6/5/3 odpowiedzi i mnożniki ×1 ×1 ×1 ×2 ×3', () => {
  let s = createInitialState();
  const counts = [], mult = [];
  for (let i = 0; i < 5; i++) {
    s = run(s, { type: 'START_ROUND', question: mkQ('q' + i), team: 'A' }, { type: 'AWARD', team: 'A' }).s;
    counts.push(s.round.answers.length); mult.push(s.round.multiplier);
  }
  assert.deepEqual(counts, [6, 6, 6, 5, 3]);
  assert.deepEqual(mult, [1, 1, 1, 2, 3]);
  assert.equal(answersFor(DEFAULT_SETTINGS, 7), 3, 'dogrywka: 3 odpowiedzi');
});

test('plansza bierze najwyżej punktowane odpowiedzi, posortowane', () => {
  const s = run(createInitialState(), { type: 'START_ROUND', question: mkQ('q'), team: 'A' }).s;
  const pts = s.round.answers.map((a) => a.points);
  assert.deepEqual(pts, [...pts].sort((a, b) => b - a));
  assert.equal(pts.reduce((x, y) => x + y, 0), 100, 'tablica: razem 100 punktów');
  assert.equal(pts[0], 30);
});

test('po 5 pytaniach: dogrywka, gdy nikt nie ma 300; finał, gdy ktoś ma', () => {
  let s = createInitialState();
  for (let i = 0; i < 5; i++) s = run(s, { type: 'START_ROUND', question: mkQ('q' + i), team: 'A' }, { type: 'AWARD', team: 'A' }).s;
  assert.equal(nextStep(s), 'tiebreak');
  s = run(s, { type: 'ADJUST_SCORE', team: 'A', delta: 300 }).s;
  assert.equal(nextStep(s), 'finale');
  const t = run(createInitialState(), { type: 'SET_SETTINGS', patch: { target: 0, finale: { enabled: false } } }).s;
  let u = t;
  for (let i = 0; i < 5; i++) u = run(u, { type: 'START_ROUND', question: mkQ('q' + i), team: 'B' }, { type: 'AWARD', team: 'B' }).s;
  assert.equal(nextStep(u), 'tiebreak', 'remis -> dogrywka');
  u = run(u, { type: 'ADJUST_SCORE', team: 'B', delta: 10 }).s;
  assert.equal(nextStep(u), 'end');
});

test('finał: dwie osoby, powtórzona odpowiedź, zasłanianie, wynik ≥ 200', () => {
  let s = run(createInitialState(), { type: 'ADJUST_SCORE', team: 'B', delta: 310 }).s;
  const qs = [1, 2, 3, 4, 5].map((i) => mkQ('f' + i));
  s = run(s, { type: 'FINALE_START', team: 'B', players: ['x', 'y'], questions: qs }).s;
  assert.equal(s.game.status, 'finale');
  // pierwsza osoba: najlepsze odpowiedzi (30 pkt) w 5 pytaniach = 150
  for (let q = 0; q < 5; q++) s = run(s, { type: 'FINALE_ENTRY', player: 0, q, ai: 0 }).s;
  s = run(s, { type: 'FINALE_REVEAL', player: 0, q: 0 }).s;
  assert.equal(tvView(s).finale.rows[0].p1.points, 30);
  assert.equal(tvView(s).finale.rows[1].p1.text, undefined, 'nieodsłonięta odpowiedź ukryta na TV');
  const next = run(s, { type: 'FINALE_NEXT' });
  s = next.s;
  assert.equal(next.ev.find((e) => e.type === 'finaleSecond').need, 50);
  assert.equal(tvView(s).finale.rows[0].p1.text, undefined, 'odpowiedzi 1. osoby zasłonięte w czasie gry 2. osoby');
  const dup = run(s, { type: 'FINALE_ENTRY', player: 1, q: 0, ai: 0 });
  assert.ok(dup.ev.some((e) => e.type === 'finaleDuplicate'));
  assert.equal(dup.s.finale.entries[1][0], null);
  s = run(s, { type: 'FINALE_ENTRY', player: 1, q: 0, ai: 1 }, { type: 'FINALE_ENTRY', player: 1, q: 1, ai: 1 }, { type: 'FINALE_ENTRY', player: 1, q: 2, text: 'coś', ai: -1 }, { type: 'FINALE_ENTRY', player: 1, q: 3, ai: 1 }).s;
  const end = run(s, { type: 'FINALE_END' });
  assert.equal(end.s.finale.total, 150 + 22 + 22 + 22);
  assert.equal(end.s.finale.won, true);
  assert.equal(end.s.game.status, 'finished');
  assert.ok(tvView(end.s).finale.rows.every((r) => !r.p1 || r.p1.text));
});

test('migracja starego zapisu przestawia na format klasyczny, zostawia głos', () => {
  const old = createInitialState();
  old.settings = { rounds: 5, multipliers: [1, 1, 2, 2, 3], voice: { muted: true, rate: 1.2, volume: 1 }, faceoff: true, sfx: true, categories: [], questionSource: 'random' };
  const m = migrateState(old);
  assert.deepEqual(m.settings.multipliers, [1, 1, 1, 2, 3]);
  assert.deepEqual(m.settings.answerCounts, [6, 6, 6, 5, 3]);
  assert.equal(m.settings.voice.muted, true);
  assert.equal(m.settings.finale.target, 200);
});
