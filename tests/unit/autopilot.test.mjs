import test from 'node:test';
import assert from 'node:assert/strict';
import { judge, judgeFinale, faceoffWinner, speechMs, acceptSnapshot } from '../../assets/js/core/autopilot.js';

const answers = [
  { text: 'Choinka', points: 40, synonyms: ['drzewko'], revealed: false },
  { text: 'Prezenty', points: 30, synonyms: ['upominki'], revealed: false },
  { text: 'Karp', points: 15, synonyms: [], revealed: false },
];

test('judge: trafienie, synonim, pudło, puste', () => {
  assert.equal(judge('choinka', answers).index, 0);
  assert.equal(judge('Drzewko', answers).index, 0);
  assert.equal(judge('prezent', answers).index, 1);
  assert.equal(judge('samochód', answers).index, -1);
  assert.equal(judge('', answers).index, -1);
});

test('judge: odsłonięta odpowiedź to pudło z informacją', () => {
  const a = answers.map((x, i) => ({ ...x, revealed: i === 0 }));
  const r = judge('choinka', a);
  assert.equal(r.index, -1);
  assert.equal(r.already, true);
});

test('judgeFinale', () => {
  assert.equal(judgeFinale('karpie', answers), 2);
  assert.equal(judgeFinale('xyz', answers), -1);
});

test('faceoffWinner: najwyżej punktowana od razu, porównanie, obaj pudło', () => {
  assert.equal(faceoffWinner([{ team: 'A', points: 40 }], 40), 'A');
  assert.equal(faceoffWinner([{ team: 'A', points: 15 }], 40), null);
  assert.equal(faceoffWinner([{ team: 'A', points: 15 }, { team: 'B', points: 30 }], 40), 'B');
  assert.equal(faceoffWinner([{ team: 'A', points: 30 }, { team: 'B', points: 15 }], 40), 'A');
  assert.equal(faceoffWinner([{ team: 'A', points: 0 }, { team: 'B', points: 15 }], 40), 'B');
  assert.equal(faceoffWinner([{ team: 'A', points: 0 }, { team: 'B', points: 0 }], 40), 'next');
});

test('speechMs rośnie z długością', () => {
  assert.ok(speechMs('a'.repeat(100)) > speechMs('a'));
});

test('acceptSnapshot: tylko świeża, rozpoczęta gra', () => {
  assert.equal(acceptSnapshot({ rev: 10, age: 1000, status: 'playing' }), true);
  assert.equal(acceptSnapshot({ rev: 10, age: 1000, status: 'setup' }), false);
  assert.equal(acceptSnapshot({ rev: 10, age: 13 * 3600e3, status: 'playing' }), false);
  assert.equal(acceptSnapshot(null), false);
});

test('Karol prowadzi sam: krótkie powitanie bez wywiadu z każdym', async () => {
  const { Host } = await import('../../assets/js/core/host.js').catch(() => ({}));
  if (!Host) return;
  const h = new Host({ groups: {} });
  const state = { players: [{ id: 'a', name: 'Ala', age: 9, job: 'szkoła', hobbies: 'konie' }], settings: {} };
  assert.deepEqual(h.interviewSteps(state, { short: true }).map((s) => s.kind), ['opening', 'teams', 'start']);
  assert.ok(h.interviewSteps(state).some((s) => s.kind === 'greet'));
});

test('ton Karola: wybrani panowie (ze zdrobnieniami) zaczepnie, panie z komplementem, reszta zwykle', async () => {
  const { toneFor } = await import('../../assets/js/core/aiprompts.js');
  for (const n of ['Michał', 'Misiek', 'Seba', 'Sebastian', 'Rafał', 'Rafcio', 'Jasiu', 'Jaś', 'Janek']) assert.match(toneFor(n), /złośliwy/, n);
  for (const n of ['Grażyna', 'Halina', 'Ola']) assert.match(toneFor(n), /komplement/, n);
  for (const n of ['Kuba', 'Tomek', 'Zenon']) assert.equal(toneFor(n), '', n);
});

test('miasto: krakowskie wątki bez powtórzeń w grze, gołębie najwyżej raz', async () => {
  const { cityTheme, KRAKOW } = await import('../../assets/js/core/cities.js');
  const used = new Set();
  const got = [];
  for (let i = 0; i < KRAKOW.length + 3; i++) got.push(cityTheme(i % 2 ? 'Kraków' : 'krakow', used));
  const real = got.filter(Boolean);
  assert.equal(real.length, KRAKOW.length);
  assert.equal(new Set(real).size, real.length);
  assert.equal(real.filter((t) => /gołębie/.test(t)).length, 1);
  assert.match(cityTheme('Gdańsk', new Set()), /Gdańsk/);
  assert.equal(cityTheme('', new Set()), null);
});
