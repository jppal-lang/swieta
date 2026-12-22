import test from 'node:test';
import assert from 'node:assert/strict';
import { pointsTo100, boardAnswers } from '../../assets/js/core/engine.js';
import { repairQuestion } from '../../assets/js/core/qcheck.js';
import fs from 'node:fs';

const sum = (a) => a.reduce((x, y) => x + y, 0);
const desc = (a) => a.every((v, i) => !i || v <= a[i - 1]);

test('punkty zawsze sumują się do 100, malejąco, bez zer, jednoznaczna pierwsza', () => {
  const cases = [[38, 22, 15, 10, 8, 7], [38, 22, 15, 10, 8], [38, 22, 15], [30, 30, 20], [50, 30, 20], [1, 1, 1, 1, 1], [90, 2, 1], [40, 25, 20, 10, 5, 4], [33, 33, 33]];
  for (const c of cases) {
    const out = pointsTo100(c);
    assert.equal(sum(out), 100, String(c));
    assert.ok(desc(out), String(out));
    assert.ok(out.every((v) => v >= 1), String(out));
    assert.ok(out[0] > out[1], 'remis na górze: ' + out);
  }
  assert.deepEqual(pointsTo100([50, 30, 20]), [50, 30, 20]);
});

test('każde pytanie z bazy daje na tablicy 100 punktów przy 6, 5 i 3 odpowiedziach', () => {
  const bank = JSON.parse(fs.readFileSync(new URL('../../data/questions.json', import.meta.url)));
  const list = Array.isArray(bank) ? bank : bank.questions;
  for (const q of list) for (const n of [6, 5, 3]) {
    const b = boardAnswers(q, n).map((a) => a.points);
    assert.equal(sum(b), 100, `${q.question} (${n})`);
    assert.ok(desc(b) && b[0] > b[1], `${q.question} (${n}): ${b}`);
  }
});

test('pytanie z AI dostaje punkty na 100', () => {
  const r = repairQuestion({ question: 'Co ludzie robią w szkole?', answers: [{ text: 'uczą się', points: 40 }, { text: 'jedzą drugie śniadanie', points: 20 }, { text: 'rozmawiają', points: 15 }, { text: 'grają w piłkę', points: 10 }, { text: 'śpią na lekcji', points: 5 }] });
  assert.ok(r.question, r.reason);
  assert.equal(sum(r.question.answers.map((a) => a.points)), 100);
});
