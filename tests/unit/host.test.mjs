import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Host, compileLibrary, playerVars } from '../../assets/js/core/host.js';
import { reduce, createInitialState } from '../../assets/js/core/engine.js';

const lib = JSON.parse(fs.readFileSync(new URL('../../data/host-lines.json', import.meta.url), 'utf8'));
let seed = 7;
const rng = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

function stateWith(players) {
  let s = createInitialState();
  for (const p of players) s = reduce(s, { type: 'UPSERT_PLAYER', player: p }).state;
  return s;
}

test('biblioteka: wszystkie kategorie używane w kodzie istnieją i są niepuste', () => {
  const c = compileLibrary(lib);
  const needed = ['opening', 'rules', 'greet', 'ask_age', 'ask_job', 'ask_hobbies', 'ask_followup', 'react_age_kid', 'react_age_teen', 'react_age_adult', 'react_job', 'react_hobby', 'react_followup', 'present_open', 'present_job', 'present_hobby', 'present_trivia', 'present_close', 'teams_intro', 'teams_intro_short', 'game_start', 'round_start', 'final_announce', 'control', 'switch_team', 'faceoff_hit', 'faceoff_miss', 'hit', 'hit_top', 'hit_hobby', 'hit_job', 'miss', 'miss2', 'miss_hobby', 'miss_job', 'steal_chance', 'steal_success', 'steal_fail', 'board_cleared', 'round_end', 'round_end_zero', 'reveal_rest', 'score_adjust', 'pause', 'resume', 'winner', 'consolation', 'draw'];
  for (const k of needed) assert.ok(c.lines[k]?.length, 'brak kategorii ' + k);
  const total = Object.values(c.lines).reduce((n, a) => n + a.length, 0) + c.jobs.reduce((n, g) => n + g.lines.length, 0) + c.hobbies.reduce((n, g) => n + g.lines.length, 0);
  assert.ok(total >= 250, 'za mało kwestii: ' + total);
  const ids = new Set();
  for (const arr of Object.values(c.lines)) for (const l of arr) { assert.ok(!ids.has(l.id)); ids.add(l.id); }
});

test('rozmowa pyta tylko o brakujące dane', () => {
  const host = new Host(lib, rng);
  const s = stateWith([
    { id: 'p1', name: 'Ania', team: 'A' },
    { id: 'p2', name: 'Tomek', age: 41, job: 'kierowca', hobbies: 'wędkarstwo', team: 'B' },
  ]);
  const steps = host.interviewSteps(s);
  const asks = (pid) => steps.filter((x) => x.kind === 'ask' && x.pid === pid).map((x) => x.field);
  assert.deepEqual(asks('p1'), ['age', 'job', 'hobbies']);
  assert.deepEqual(asks('p2'), ['followup'], 'pełny profil -> najwyżej jedno lekkie pytanie');
  assert.equal(steps[0].kind, 'opening');
  assert.equal(steps.at(-1).kind, 'start');
  assert.equal(steps.at(-2).kind, 'teams');
});

test('kwestie zwracają się po imieniu i nie zostawiają pustych zmiennych', () => {
  const host = new Host(lib, rng);
  const s = stateWith([{ id: 'p1', name: 'Ania', team: 'A' }]);
  for (let i = 0; i < 20; i++) {
    const l = host.lineForStep({ kind: 'greet', pid: 'p1' }, s);
    assert.ok(l.text.includes('Ania'));
    assert.ok(!/[{}]/.test(l.text));
  }
});

test('przedstawienie nie wymyśla faktów: bez zawodu i pasji nie ma o nich mowy', () => {
  const host = new Host(lib, rng);
  const s = stateWith([{ id: 'p1', name: 'Ania', team: 'A' }]);
  for (let i = 0; i < 15; i++) {
    const l = host.presentLine(s.players[0], s);
    assert.ok(l.text.includes('Ania'));
    assert.ok(!/zawód|pasj|hobby|ciekawostk|wolnym czasie|na co dzień/i.test(l.text), l.text);
  }
});

test('reakcja na zawód z biblioteki słów kluczowych', () => {
  const host = new Host(lib, () => 0.1);
  const s = stateWith([{ id: 'p1', name: 'Ola', job: 'nauczycielka', team: 'A' }]);
  const l = host.reactToAnswer('job', 'nauczycielka', s.players[0], s);
  assert.ok(lib.jobs[0].l.includes(l.text), l.text);
});

test('tematy tabu: pole z tabu nie trafia do żartów', () => {
  const host = new Host(lib, rng);
  const p = { id: 'p1', name: 'Kuba', job: 'informatyk', hobbies: 'gry komputerowe', taboo: 'praca, informatyk', team: 'A' };
  const s = stateWith([p]);
  assert.equal(playerVars(s.players[0]).job, '');
  for (let i = 0; i < 15; i++) {
    const l = host.presentLine(s.players[0], s);
    assert.ok(!/informatyk/i.test(l.text), l.text);
  }
  assert.equal(host.keywordLine('job', 'informatyk', s.players[0], s), null);
});

test('humor narasta: w finale używane są kwestie z poziomu 4', () => {
  const host = new Host(lib, rng);
  const c = compileLibrary(lib);
  let s = createInitialState();
  s = reduce(s, { type: 'SET_SETTINGS', patch: { faceoff: false, rounds: 3 } }).state;
  const Q = { id: 'q', category: 'swieta', question: 'Q?', answers: [{ text: 'a', points: 50 }, { text: 'b', points: 20 }, { text: 'c', points: 10 }, { text: 'd', points: 5 }, { text: 'e', points: 3 }] };
  const levelOf = (cat, line) => c.lines[cat].find((x) => x.id === line.id)?.lvl;
  s = reduce(s, { type: 'START_ROUND', question: Q, team: 'A' }).state;
  assert.equal(levelOf('hit', host.pick('hit', s)), 1);
  s = reduce(s, { type: 'AWARD', team: 'A' }).state;
  s = reduce(s, { type: 'START_ROUND', question: { ...Q, id: 'q2' }, team: 'A' }).state;
  assert.equal(levelOf('hit', host.pick('hit', s)), 2);
  s = reduce(s, { type: 'AWARD', team: 'A' }).state;
  s = reduce(s, { type: 'START_ROUND', question: { ...Q, id: 'q3' }, team: 'A' }).state;
  assert.equal(levelOf('hit', host.pick('hit', s)), 4);
});

test('unikanie powtórzeń w jednej rozgrywce', () => {
  const host = new Host(lib, rng);
  let s = createInitialState();
  const seen = new Set();
  const n = compileLibrary(lib).lines.opening.length;
  for (let i = 0; i < n; i++) {
    const l = host.pick('opening', s);
    assert.ok(!seen.has(l.id), 'powtórzona kwestia przed wyczerpaniem puli');
    seen.add(l.id);
    s = reduce(s, { type: 'HOST_LINE', line: l }).state;
  }
  const again = host.pick('opening', s);
  assert.ok(seen.has(again.id), 'po wyczerpaniu wraca najdawniej użyta');
});

test('reakcje na zdarzenia gry nie zostawiają pustych zmiennych', () => {
  const host = new Host(lib, rng);
  let s = stateWith([{ id: 'a', name: 'Ania', hobbies: 'pieczenie', team: 'A' }, { id: 'b', name: 'Bartek', job: 'kucharz', team: 'B' }]);
  s = reduce(s, { type: 'SET_SETTINGS', patch: { faceoff: false } }).state;
  const Q = { id: 'q', category: 'swieta', question: 'Q?', answers: [{ text: 'a', points: 50 }, { text: 'b', points: 20 }, { text: 'c', points: 10 }, { text: 'd', points: 5 }, { text: 'e', points: 3 }] };
  const acts = [{ type: 'START_ROUND', question: Q, team: 'A' }, { type: 'REVEAL', index: 0 }, { type: 'STRIKE' }, { type: 'STRIKE' }, { type: 'STRIKE' }, { type: 'REVEAL', index: 1 }, { type: 'END_GAME' }];
  for (const a of acts) {
    const r = reduce(s, a);
    s = r.state;
    for (const ev of r.events) {
      const l = host.lineForEvent(ev, s);
      if (l) assert.ok(!/[{}]/.test(l.text), l.text);
    }
  }
});
