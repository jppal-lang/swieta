import test from 'node:test';
import assert from 'node:assert/strict';
import { phraseScore } from '../../assets/js/core/normalize.js';
import { judgeFinale } from '../../assets/js/core/autopilot.js';

test('literówki zaliczone (Jan: iglo = igloo)', () => {
  for (const [a, b] of [['iglo', 'igloo'], ['krap', 'karp'], ['choimka', 'choinka'], ['prezęty', 'prezenty']]) assert.ok(phraseScore(a, b) >= 0.62, a);
  assert.equal(judgeFinale('iglo', [{ text: 'igloo', points: 40 }, { text: 'namiot', points: 20 }]), 0);
});
test('inne słowa nie zaliczone', () => {
  for (const [a, b] of [['kawa', 'kara'], ['kot', 'kod'], ['lis', 'las']]) assert.ok(phraseScore(a, b) < 0.62, a);
});
