import test from 'node:test';
import assert from 'node:assert/strict';
import { finalePlayerPoints, teamQuestionPoints, finaleAwards } from '../../assets/js/core/engine.js';

const st = () => ({
  players: [{ id: 'a', name: 'A1', team: 'A' }, { id: 'b', name: 'A2', team: 'A' }, { id: 'c', name: 'A3', team: 'A' }, { id: 'd', name: 'B1', team: 'B' }],
  stats: {},
  finale: { mode: 'teams', players: ['a', 'b', 'c', 'd'], answers: {
    a: [{ ai: 1, points: 15 }, { ai: 0, points: 40 }], b: [{ ai: 1, points: 15 }, null], c: [{ ai: 1, points: 15 }, { ai: 2, points: 9 }], d: [{ ai: 1, points: 15 }, null] } },
});

test('ta sama odpowiedź w drużynie: drużyna raz, osoby po równo', () => {
  const s = st();
  assert.equal(teamQuestionPoints(s, 0, 'A'), 15);
  assert.equal(teamQuestionPoints(s, 1, 'A'), 49);
  assert.equal(finalePlayerPoints(s, 'a'), 45);
  assert.equal(finalePlayerPoints(s, 'b'), 5);
  assert.equal(finalePlayerPoints(s, 'c'), 14);
  assert.equal(finalePlayerPoints(s, 'd'), 15);
  assert.equal(finaleAwards(s).gp.id, 'a');
});
